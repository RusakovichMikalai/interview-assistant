// Linux-only capture-free band (capture-invisibility spec, task 8.5). Creates an
// X11 logical monitor `IA-SHARE` that covers the camera monitor minus a top band,
// so the candidate shares `IA-SHARE` and the hint window in the band stays out of
// the capture. xrandr runs synchronously: it takes a few ms, runs only at session
// start/end, and the sync form also works inside Electron's synchronous will-quit.
import { execFileSync } from "node:child_process";
import type { ShareBandSettings } from "../../shared/settings";

export const SHARE_MONITOR = "IA-SHARE";

/** Runs `xrandr <args>` and returns stdout; throws when xrandr fails or is missing. */
export type XrandrRun = (args: string[]) => string;

export const realXrandr: XrandrRun = (args) => execFileSync("xrandr", args, { encoding: "utf8", timeout: 5000 });

export interface Monitor {
  name: string;
  width: number;
  height: number;
  /** Physical size in mm, kept so the logical monitor reports a sane DPI. */
  mmWidth: number;
  mmHeight: number;
  x: number;
  y: number;
}

// ` 0: +*DisplayPort-0 1920/532x1080/300+0+0  DisplayPort-0`
const MONITOR_LINE = /^\s*\d+:\s+[+*]*(\S+)\s+(\d+)\/(\d+)x(\d+)\/(\d+)\+(-?\d+)\+(-?\d+)/;

/** Parse `xrandr --listactivemonitors` output. */
export function parseMonitors(out: string): Monitor[] {
  const list: Monitor[] = [];
  for (const line of out.split("\n")) {
    const m = MONITOR_LINE.exec(line);
    if (!m) continue;
    const [, name, w, mmw, h, mmh, x, y] = m;
    list.push({ name, width: +w, height: +h, mmWidth: +mmw, mmHeight: +mmh, x: +x, y: +y });
  }
  return list;
}

/** Args for `xrandr --setmonitor` that cover `mon` minus a top band of `band` px. */
export function setMonitorArgs(mon: Monitor, band: number): string[] {
  const h = mon.height - band;
  const mmh = Math.round((mon.mmHeight * h) / mon.height);
  return ["--setmonitor", SHARE_MONITOR, `${mon.width}/${mon.mmWidth}x${h}/${mmh}+${mon.x}+${mon.y + band}`, "none"];
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Default hint window width in the band: narrow so the eyes stay near the camera. */
export const BAND_WINDOW_WIDTH = 500;

/** Hint window bounds inside the band: centered horizontally on the camera
 *  monitor, as tall as the band and never wider than the monitor. */
export function bandWindowBounds(mon: Monitor, band: number, width = BAND_WINDOW_WIDTH): Bounds {
  const w = Math.min(width, mon.width);
  return { x: mon.x + Math.round((mon.width - w) / 2), y: mon.y, width: w, height: band };
}

/** Chat window (11.8e): transcript only, left of the hint window, cut at the monitor's left edge. */
export function chatWindowBounds(mon: Monitor, band: number, hint: Bounds, width = NOTIFY_WINDOW_WIDTH): Bounds {
  const x = Math.max(mon.x, hint.x - width);
  return { x, y: mon.y, width: hint.x - x, height: band };
}

export const NOTIFY_WINDOW_WIDTH = 400;

/** Notification window bounds (8.13): in the band right next to the hint window,
 *  as tall as the band, cut at the right edge of the camera monitor. */
export function notifyWindowBounds(mon: Monitor, band: number, hint: Bounds, width = NOTIFY_WINDOW_WIDTH): Bounds {
  const x = hint.x + hint.width;
  return { x, y: mon.y, width: Math.max(0, Math.min(width, mon.x + mon.width - x)), height: band };
}

/** _NET_WM_STRUT_PARTIAL values (left, right, top, bottom, then start/end pairs) that
 *  reserve the band as a top screen-edge strut across the camera monitor only, so
 *  maximized windows there start below the band (task 8.10). Top struts count from
 *  the root window top, so the camera monitor must touch it (y = 0 on side-by-side setups). */
export function bandStrut(mon: Monitor, band: number): number[] {
  return [0, 0, mon.y + band, 0, 0, 0, 0, 0, mon.x, mon.x + mon.width - 1, 0, 0];
}

export function strutArgs(xid: number, mon: Monitor, band: number): string[] {
  return ["-id", String(xid), "-f", "_NET_WM_STRUT_PARTIAL", "32c", "-set", "_NET_WM_STRUT_PARTIAL", bandStrut(mon, band).join(", ")];
}

export type XpropRun = (args: string[]) => void;
const realXprop: XpropRun = (args) => void execFileSync("xprop", args, { timeout: 5000 });

/** Reserve the band on the hint window. The strut lives on the window, so the window
 *  manager drops it when the window closes; no explicit removal is needed. */
export function reserveBand(xid: number, mon: Monitor, band: number, run: XpropRun = realXprop): boolean {
  try {
    run(strutArgs(xid, mon, band));
    return true;
  } catch {
    return false;
  }
}

/** One XFixes pointer barrier in root coordinates; `directions` is the XFixes mask of
 *  motions the barrier lets through (PositiveX 1, PositiveY 2, NegativeX 4, NegativeY 8). */
export interface Barrier {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  directions: number;
}

/** Barriers that keep the cursor out of the band (task 8.12): the bottom edge stops
 *  upward motion, so the cursor rests on the top row of IA-SHARE; the side edges stop
 *  entry from a neighbor monitor. Each barrier lets the cursor leave the band. */
export function bandBarriers(mon: Monitor, band: number): Barrier[] {
  const bottom = mon.y + band;
  const right = mon.x + mon.width;
  return [
    { x1: mon.x, y1: bottom, x2: right, y2: bottom, directions: 2 },
    { x1: mon.x, y1: mon.y, x2: mon.x, y2: bottom, directions: 4 },
    { x1: right, y1: mon.y, x2: right, y2: bottom, directions: 1 },
  ];
}

/** Notice payload for the renderer after the band was set up (or refused). */
export type ShareNotice = { ok: true; share: string; avoid: string } | { ok: false; message: string };

export function shareNotice(res: BandResult): ShareNotice {
  return res.ok ? { ok: true, share: SHARE_MONITOR, avoid: res.monitor.name } : { ok: false, message: res.message };
}

export type BandResult =
  | { ok: true; monitor: Monitor; band: number }
  | { ok: false; message: string };

export class ShareBand {
  private active = false;

  constructor(private readonly run: XrandrRun = realXrandr) {}

  get isActive(): boolean {
    return this.active;
  }

  /** Physical monitors, without `IA-SHARE` itself. Empty when xrandr is unavailable. */
  monitors(): Monitor[] {
    try {
      return parseMonitors(this.run(["--listactivemonitors"])).filter((m) => m.name !== SHARE_MONITOR);
    } catch {
      return [];
    }
  }

  /** Remove `IA-SHARE` left by a crashed run. Returns true when one was removed. */
  clearLeftover(): boolean {
    try {
      const left = parseMonitors(this.run(["--listactivemonitors"])).some((m) => m.name === SHARE_MONITOR);
      if (left) this.run(["--delmonitor", SHARE_MONITOR]);
      return left;
    } catch {
      return false;
    }
  }

  /** Create `IA-SHARE` on the configured camera monitor at session start. */
  start(cfg: ShareBandSettings): BandResult {
    let all: Monitor[];
    try {
      all = parseMonitors(this.run(["--listactivemonitors"]));
    } catch {
      return { ok: false, message: "xrandr is not available: the capture-free band cannot be created. Use HOST + VIEWER." };
    }
    if (!cfg.monitor) return { ok: false, message: "Pick the monitor under the camera in settings first." };
    const mon = all.find((m) => m.name === cfg.monitor);
    if (!mon) return { ok: false, message: `Monitor ${cfg.monitor} is not connected. Pick the monitor under the camera in settings.` };
    if (cfg.height <= 0 || cfg.height >= mon.height) {
      return { ok: false, message: `Band height must be between 1 and ${mon.height - 1} px.` };
    }
    try {
      if (all.some((m) => m.name === SHARE_MONITOR)) this.run(["--delmonitor", SHARE_MONITOR]);
      this.run(setMonitorArgs(mon, cfg.height));
    } catch (e) {
      return { ok: false, message: `xrandr refused to create ${SHARE_MONITOR}: ${(e as Error).message}` };
    }
    this.active = true;
    return { ok: true, monitor: mon, band: cfg.height };
  }

  /** Remove `IA-SHARE` at session end or app quit. Safe to call when not active. */
  stop(): void {
    if (!this.active) return;
    this.active = false;
    try {
      this.run(["--delmonitor", SHARE_MONITOR]);
    } catch {
      // Already gone (user removed it, X restarted); the next start clears leftovers anyway.
    }
  }
}
