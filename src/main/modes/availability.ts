import type { UsageMode } from "../../shared/settings";

// Usage-mode availability and the session lock (usage-modes spec, tasks 3.1, 3.3).
// On Linux X11 ALL-IN-ONE hides the hint window with the capture-free band
// (`xrandr --setmonitor`, capture-invisibility, Linux only). Wayland has no
// xrandr logical monitors, so ALL-IN-ONE is not offered there. The mode is
// changeable only while no interview session is running.

/** `linux` means an X11 session; `linux-wayland` a session where the band cannot be created. */
export type Platform = "win32" | "darwin" | "linux" | "linux-wayland";

const ALL_MODES: readonly UsageMode[] = ["all-in-one", "host", "viewer", "viewer-solo"];

export function isAvailable(mode: UsageMode, platform: Platform): boolean {
  return !(mode === "all-in-one" && platform === "linux-wayland");
}

export function availableModes(platform: Platform): UsageMode[] {
  return ALL_MODES.filter((m) => isAvailable(m, platform));
}

/** Hint explaining why a mode is not selectable on this OS, or undefined if it is. */
export function unavailableReason(mode: UsageMode, platform: Platform): string | undefined {
  if (mode === "all-in-one" && platform === "linux-wayland") {
    return "ALL-IN-ONE is unavailable in a Linux Wayland session: the hint window cannot be hidden from screen capture. Use HOST + VIEWER instead, or log in to an X11 session.";
  }
  return undefined;
}

/** Extra description shown next to a selectable mode, or undefined if none. */
export function modeNote(mode: UsageMode, platform: Platform): string | undefined {
  if (mode === "all-in-one" && platform === "linux") {
    return "The hint window is hidden by the capture-free band: it sits in a strip under the camera, and you share the IA-SHARE screen that leaves this strip out.";
  }
  return undefined;
}

export type SelectResult =
  | { ok: true }
  | { ok: false; reason: "session-running" | "unavailable"; message: string };

export class ModeSelector {
  private sessionRunning = false;

  constructor(
    private mode: UsageMode,
    private readonly platform: Platform,
  ) {}

  get current(): UsageMode {
    return this.mode;
  }

  /** True while a session is running, when the mode cannot be changed. */
  get locked(): boolean {
    return this.sessionRunning;
  }

  /** Modes the selector may offer on this OS. */
  options(): UsageMode[] {
    return availableModes(this.platform);
  }

  setSessionRunning(running: boolean): void {
    this.sessionRunning = running;
  }

  select(mode: UsageMode): SelectResult {
    if (this.sessionRunning) {
      return { ok: false, reason: "session-running", message: "Stop the running session before changing the mode." };
    }
    if (!isAvailable(mode, this.platform)) {
      return { ok: false, reason: "unavailable", message: unavailableReason(mode, this.platform) ?? "Mode not available on this OS." };
    }
    this.mode = mode;
    return { ok: true };
  }
}

/** The current host platform, for wiring the selector in the main process. */
export function hostPlatform(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Platform {
  if (platform !== "linux") return platform as Platform;
  // shortcut: session type from env only; the xrandr binary itself is checked when the band is created (8.5).
  const x11 = env.XDG_SESSION_TYPE ? env.XDG_SESSION_TYPE === "x11" : !!env.DISPLAY && !env.WAYLAND_DISPLAY;
  return x11 ? "linux" : "linux-wayland";
}
