import { describe, expect, it } from "vitest";
import { ShareBand, bandBarriers, bandStrut, bandWindowBounds, chatWindowBounds, notifyWindowBounds, reserveBand, strutArgs, parseMonitors, setMonitorArgs, shareNotice, type XrandrRun } from "../src/main/invisibility/share-band";
import { normalizeSettings } from "../src/shared/settings";

const TWO = `Monitors: 2
 0: +*DisplayPort-0 1920/532x1080/300+0+0  DisplayPort-0
 1: +HDMI-A-0 1920/532x1080/300+1920+0  HDMI-A-0
`;
const WITH_SHARE = TWO.replace("Monitors: 2", "Monitors: 3") + " 2: IA-SHARE 1920/532x930/258+1920+150  none\n";

/** Fake xrandr: records calls, answers --listactivemonitors with `list()`. */
function fake(list: () => string, fail?: (args: string[]) => boolean) {
  const calls: string[][] = [];
  const run: XrandrRun = (args) => {
    calls.push(args);
    if (fail?.(args)) throw new Error("xrandr: not found");
    return args[0] === "--listactivemonitors" ? list() : "";
  };
  return { run, calls, mutations: () => calls.filter((c) => c[0] !== "--listactivemonitors") };
}

describe("xrandr monitor parsing and args (8.5)", () => {
  it("parses physical and logical monitors", () => {
    const m = parseMonitors(WITH_SHARE);
    expect(m.map((x) => x.name)).toEqual(["DisplayPort-0", "HDMI-A-0", "IA-SHARE"]);
    expect(m[1]).toEqual({ name: "HDMI-A-0", width: 1920, height: 1080, mmWidth: 532, mmHeight: 300, x: 1920, y: 0 });
  });

  it("builds --setmonitor for the camera monitor minus the top band", () => {
    const hdmi = parseMonitors(TWO)[1];
    expect(setMonitorArgs(hdmi, 150)).toEqual(["--setmonitor", "IA-SHARE", "1920/532x930/258+1920+150", "none"]);
  });
});

describe("ShareBand lifecycle (8.5)", () => {
  it("creates IA-SHARE at start and removes it at stop", () => {
    const x = fake(() => TWO);
    const band = new ShareBand(x.run);
    const res = band.start({ monitor: "HDMI-A-0", height: 150 });
    expect(res.ok).toBe(true);
    expect(band.isActive).toBe(true);
    band.stop();
    band.stop(); // idempotent
    expect(x.mutations()).toEqual([
      ["--setmonitor", "IA-SHARE", "1920/532x930/258+1920+150", "none"],
      ["--delmonitor", "IA-SHARE"],
    ]);
    expect(band.isActive).toBe(false);
  });

  it("replaces a leftover IA-SHARE on start", () => {
    const x = fake(() => WITH_SHARE);
    new ShareBand(x.run).start({ monitor: "HDMI-A-0", height: 150 });
    expect(x.mutations()[0]).toEqual(["--delmonitor", "IA-SHARE"]);
    expect(x.mutations()[1][0]).toBe("--setmonitor");
  });

  it("clears a leftover from a crashed run on app start, and nothing otherwise", () => {
    const left = fake(() => WITH_SHARE);
    expect(new ShareBand(left.run).clearLeftover()).toBe(true);
    expect(left.mutations()).toEqual([["--delmonitor", "IA-SHARE"]]);
    const clean = fake(() => TWO);
    expect(new ShareBand(clean.run).clearLeftover()).toBe(false);
    expect(clean.mutations()).toEqual([]);
  });

  it("refuses without a picked monitor, with an unknown one, or a bad height", () => {
    const x = fake(() => TWO);
    const band = new ShareBand(x.run);
    expect(band.start({ monitor: null, height: 150 })).toMatchObject({ ok: false, message: /Pick the monitor/ });
    expect(band.start({ monitor: "VGA-1", height: 150 })).toMatchObject({ ok: false, message: /not connected/ });
    expect(band.start({ monitor: "HDMI-A-0", height: 1080 })).toMatchObject({ ok: false, message: /between 1 and 1079/ });
    expect(x.mutations()).toEqual([]);
    expect(band.isActive).toBe(false);
  });

  it("reports missing xrandr and suggests HOST + VIEWER", () => {
    const x = fake(() => TWO, () => true);
    const band = new ShareBand(x.run);
    expect(band.start({ monitor: "HDMI-A-0", height: 150 })).toMatchObject({ ok: false, message: /HOST \+ VIEWER/ });
    expect(band.clearLeftover()).toBe(false);
    expect(band.monitors()).toEqual([]);
  });

  it("lists physical monitors for the settings picker without IA-SHARE", () => {
    expect(new ShareBand(fake(() => WITH_SHARE).run).monitors().map((m) => m.name)).toEqual(["DisplayPort-0", "HDMI-A-0"]);
  });
});

describe("share band settings (8.5)", () => {
  it("defaults to no monitor and a 150 px band, and keeps valid saved values", () => {
    expect(normalizeSettings({}).shareBand).toEqual({ monitor: null, height: 150 });
    expect(normalizeSettings({ shareBand: { monitor: "HDMI-A-0", height: 120 } }).shareBand).toEqual({ monitor: "HDMI-A-0", height: 120 });
    expect(normalizeSettings({ shareBand: { monitor: "", height: -5 } }).shareBand).toEqual({ monitor: null, height: 150 });
  });
});

describe("hint window in the band (8.6)", () => {
  const hdmi = parseMonitors(TWO)[1];

  it("centers a 500 px window under the camera, as tall as the band", () => {
    expect(bandWindowBounds(hdmi, 150)).toEqual({ x: 1920 + 710, y: 0, width: 500, height: 150 });
  });

  it("never gets wider than the monitor", () => {
    expect(bandWindowBounds({ ...hdmi, width: 400 }, 150)).toEqual({ x: 1920, y: 0, width: 400, height: 150 });
  });

  it("stays out of IA-SHARE: bottom edge equals the IA-SHARE top edge", () => {
    const b = bandWindowBounds(hdmi, 150);
    const share = setMonitorArgs(hdmi, 150)[2]; // 1920/532x930/258+1920+150
    expect(b.y + b.height).toBe(Number(share.split("+")[2]));
  });

  it("puts the 400 px notification window right of the hint window, as tall as the band (8.13)", () => {
    const hint = bandWindowBounds(hdmi, 150);
    expect(notifyWindowBounds(hdmi, 150, hint)).toEqual({ x: 1920 + 1210, y: 0, width: 400, height: 150 });
  });

  it("cuts the notification window at the monitor's right edge", () => {
    const narrow = { ...hdmi, width: 1000 }; // hint at 1920+250..1920+750, 250 px left
    expect(notifyWindowBounds(narrow, 150, bandWindowBounds(narrow, 150))).toEqual({ x: 1920 + 750, y: 0, width: 250, height: 150 });
  });

  it("puts the 400 px chat window left of the hint window, cut at the monitor's left edge (11.8e)", () => {
    expect(chatWindowBounds(hdmi, 150, bandWindowBounds(hdmi, 150))).toEqual({ x: 1920 + 310, y: 0, width: 400, height: 150 });
    const narrow = { ...hdmi, width: 1000 };
    expect(chatWindowBounds(narrow, 150, bandWindowBounds(narrow, 150))).toEqual({ x: 1920, y: 0, width: 250, height: 150 });
  });

  it("builds the notice payload from the band result", () => {
    const x = fake(() => TWO);
    expect(shareNotice(new ShareBand(x.run).start({ monitor: "HDMI-A-0", height: 150 }))).toEqual({
      ok: true,
      share: "IA-SHARE",
      avoid: "HDMI-A-0",
    });
    expect(shareNotice({ ok: false, message: "m" })).toEqual({ ok: false, message: "m" });
  });
});

describe("band as a panel (8.10)", () => {
  const hdmi = parseMonitors(TWO)[1];

  it("reserves the top band on the camera monitor span only", () => {
    expect(bandStrut(hdmi, 150)).toEqual([0, 0, 150, 0, 0, 0, 0, 0, 1920, 3839, 0, 0]);
  });

  it("sets the strut on the window through xprop", () => {
    const calls: string[][] = [];
    expect(reserveBand(0x4a00003, hdmi, 150, (a) => void calls.push(a))).toBe(true);
    expect(calls).toEqual([strutArgs(0x4a00003, hdmi, 150)]);
    expect(calls[0]).toEqual(["-id", String(0x4a00003), "-f", "_NET_WM_STRUT_PARTIAL", "32c", "-set", "_NET_WM_STRUT_PARTIAL", "0, 0, 150, 0, 0, 0, 0, 0, 1920, 3839, 0, 0"]);
  });

  it("reports a missing xprop instead of throwing", () => {
    expect(reserveBand(1, hdmi, 150, () => { throw new Error("ENOENT"); })).toBe(false);
  });
});

describe("pointer barrier (8.12)", () => {
  const hdmi = parseMonitors(TWO)[1];

  it("blocks the band bottom edge upwards and both side edges inwards", () => {
    expect(bandBarriers(hdmi, 150)).toEqual([
      { x1: 1920, y1: 150, x2: 3840, y2: 150, directions: 2 },
      { x1: 1920, y1: 0, x2: 1920, y2: 150, directions: 4 },
      { x1: 3840, y1: 0, x2: 3840, y2: 150, directions: 1 },
    ]);
  });
});
