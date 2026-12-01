import { describe, expect, it } from "vitest";
import {
  ModeSelector,
  availableModes,
  hostPlatform,
  isAvailable,
  modeNote,
  unavailableReason,
  type Platform,
} from "../src/main/modes/availability";

describe("availability matrix (3.1)", () => {
  it("offers all four modes on Windows and macOS", () => {
    for (const p of ["win32", "darwin"] as Platform[]) {
      expect(availableModes(p)).toEqual(["all-in-one", "host", "viewer", "viewer-solo"]);
    }
  });

  it("offers all four modes on Linux X11, ALL-IN-ONE with a band note (3.3)", () => {
    expect(availableModes("linux")).toEqual(["all-in-one", "host", "viewer", "viewer-solo"]);
    expect(unavailableReason("all-in-one", "linux")).toBeUndefined();
    expect(modeNote("all-in-one", "linux")).toMatch(/capture-free band/);
    expect(modeNote("all-in-one", "win32")).toBeUndefined();
    expect(modeNote("host", "linux")).toBeUndefined();
  });

  it("hides ALL-IN-ONE on Linux Wayland but keeps the other three (3.3)", () => {
    expect(availableModes("linux-wayland")).toEqual(["host", "viewer", "viewer-solo"]);
    expect(isAvailable("host", "linux-wayland")).toBe(true);
  });

  it("explains why ALL-IN-ONE is unavailable on Wayland and suggests HOST + VIEWER", () => {
    const reason = unavailableReason("all-in-one", "linux-wayland");
    expect(reason).toMatch(/Wayland/);
    expect(reason).toMatch(/HOST \+ VIEWER/);
    expect(unavailableReason("all-in-one", "win32")).toBeUndefined();
  });
});

describe("host platform detection (3.3)", () => {
  it("passes Windows and macOS through", () => {
    expect(hostPlatform({}, "win32")).toBe("win32");
    expect(hostPlatform({}, "darwin")).toBe("darwin");
  });

  it("uses XDG_SESSION_TYPE on Linux when set", () => {
    expect(hostPlatform({ XDG_SESSION_TYPE: "x11" }, "linux")).toBe("linux");
    expect(hostPlatform({ XDG_SESSION_TYPE: "wayland", DISPLAY: ":0" }, "linux")).toBe("linux-wayland");
  });

  it("falls back to DISPLAY / WAYLAND_DISPLAY", () => {
    expect(hostPlatform({ DISPLAY: ":0" }, "linux")).toBe("linux");
    expect(hostPlatform({ DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" }, "linux")).toBe("linux-wayland");
    expect(hostPlatform({}, "linux")).toBe("linux-wayland");
  });
});

describe("mode lock during a session (3.1)", () => {
  it("changes mode when no session is running", () => {
    const sel = new ModeSelector("host", "win32");
    expect(sel.select("viewer")).toEqual({ ok: true });
    expect(sel.current).toBe("viewer");
  });

  it("refuses to change mode while a session runs and keeps the current mode", () => {
    const sel = new ModeSelector("host", "win32");
    sel.setSessionRunning(true);
    const res = sel.select("viewer");
    expect(res).toEqual({
      ok: false,
      reason: "session-running",
      message: "Stop the running session before changing the mode.",
    });
    expect(sel.current).toBe("host");
    expect(sel.locked).toBe(true);
  });

  it("allows the change again after the session stops", () => {
    const sel = new ModeSelector("host", "win32");
    sel.setSessionRunning(true);
    sel.select("viewer");
    sel.setSessionRunning(false);
    expect(sel.select("viewer").ok).toBe(true);
    expect(sel.current).toBe("viewer");
  });

  it("refuses an unavailable mode on this OS", () => {
    const sel = new ModeSelector("host", "linux-wayland");
    const res = sel.select("all-in-one");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("unavailable");
    expect(sel.current).toBe("host");
  });
});
