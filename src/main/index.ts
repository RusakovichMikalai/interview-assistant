import { app, BrowserWindow, globalShortcut, ipcMain, utilityProcess, type UtilityProcess } from "electron";
import * as path from "node:path";
import { SettingsStore } from "./settings-store";
import { applyContentProtection } from "./invisibility/protection";
import { applyWindowFlags } from "./invisibility/window-flags";
import { ShareBand, bandBarriers, bandWindowBounds, reserveBand, shareNotice, type BandResult } from "./invisibility/share-band";
import { holdBarriers, type BarrierHandle } from "./invisibility/x11-barrier";
import { hostPlatform } from "./modes/availability";
import { DEFAULT_BINDINGS, registerHotkeys, type HotkeyAction } from "./invisibility/hotkeys";
import { CAPTURE_MARKER, captureShowsWindow } from "./invisibility/capture-probe";

// Entry for the Electron main process. Owns the hint window, the settings store
// and the STT utility process. This is skeleton wiring; features land in later
// tasks.

let sttProc: UtilityProcess | null = null;
// Linux-only capture-free band; started/stopped with the interview session (11.6).
const shareBand = process.platform === "linux" ? new ShareBand() : null;
// Pointer barrier (8.12): an X connection of its own, lives as long as the band.
let barrier: BarrierHandle | undefined;

function createWindow(band?: BandResult): BrowserWindow {
  // In the Linux band the window is frameless and pinned to the band bounds, so
  // no title bar or resize can push it into the shared IA-SHARE area (task 8.6).
  // shortcut: xrandr pixels used as Electron DIP; correct only at scale factor 1, convert via screen.getAllDisplays() if HiDPI is needed.
  const inBand = band?.ok ? bandWindowBounds(band.monitor, band.band) : undefined;
  const win = new BrowserWindow({
    ...(inBand ?? { width: 420, height: 560 }),
    // The compositor (Muffin/Mutter) skips the drop shadow only for ARGB windows; the shadow otherwise
    // spills below the band into IA-SHARE and shows on the receiving side (8.6 Chrome check).
    ...(inBand
      ? { frame: false, resizable: false, maxHeight: inBand.height, transparent: true, hasShadow: false, alwaysOnTop: true,
          // Dock type: the window manager exempts docks from the work area, otherwise it pushes the
          // window below its own strut (8.10 manual check).
          type: "dock" }
      : {}),
    show: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  void win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  // Panel-like band (8.10): maximized windows on the camera monitor start below the band.
  // X11 native handle is the window XID (unsigned long, low 32 bits are the id).
  if (band?.ok && !reserveBand(win.getNativeWindowHandle().readUInt32LE(0), band.monitor, band.band))
    console.warn("xprop failed: maximized windows will cover the band area");
  // Transparent window needs an opaque page, otherwise the hint text floats over whatever is behind.
  // Larger font (8.7): the band is read at a glance under the camera.
  if (inBand) win.webContents.on("did-finish-load", () => void win.webContents.insertCSS("html { background: #fff; } body { font-size: 16px; line-height: 1.35; }"));
  if (band) win.webContents.once("did-finish-load", () => win.webContents.send("share-notice", shareNotice(band)));
  if (band?.ok) win.webContents.once("did-finish-load", () => void bandSelfCheck(win, band.monitor.width, band.monitor.height - band.band));
  return win;
}

// Linux self-check (8.8): paint the marker for a moment, grab IA-SHARE through
// desktopCapturer and warn in the share notice if the window leaked into it.
async function bandSelfCheck(win: BrowserWindow, width: number, height: number): Promise<void> {
  const { r, g, b } = CAPTURE_MARKER;
  const key = await win.webContents.insertCSS(`html, body { background: rgb(${r},${g},${b}) !important; }`);
  let visible: boolean | undefined;
  try {
    await new Promise((done) => setTimeout(done, 300)); // let the compositor paint the marker
    visible = await captureShowsWindow(CAPTURE_MARKER, { width, height });
  } finally {
    await win.webContents.removeInsertedCSS(key);
  }
  // shortcut: a missing IA-SHARE source only logs; surface it in the UI if users hit it.
  if (visible === undefined) console.warn("self-check: no IA-SHARE capture source found");
  else if (visible)
    win.webContents.send("share-notice", { ok: false, message: "Self-check: the window shows in IA-SHARE." });
}

// Focus-free global hotkeys (task 8.3). toggle-hide and toggle-click-through act
// on the window here and drive the low-visibility flags (task 8.2); the hint and
// chain/scroll actions route to the hint pipeline, assembled in integration
// (group 11), so they are stubbed until then.
function registerSessionHotkeys(win: BrowserWindow, inBand = false): void {
  const vis = { hidden: false, clickThrough: false };
  const reapply = (): void => {
    applyContentProtection(win, process.platform, vis.hidden);
    // The band window is always low-visibility (on top, off the taskbar): it must stay above the call.
    applyWindowFlags(win, vis.hidden || inBand, { clickThrough: vis.clickThrough });
  };
  reapply();

  // shortcut: pipeline-bound actions no-op until group 11 wires the hint pipeline.
  const pipeline = (action: HotkeyAction) => () => win.webContents.send("session-action", action);

  const failed = registerHotkeys(globalShortcut, DEFAULT_BINDINGS, {
    hint: pipeline("hint"),
    "chain-fast": pipeline("chain-fast"),
    "chain-deep": pipeline("chain-deep"),
    "scroll-up": pipeline("scroll-up"),
    "scroll-down": pipeline("scroll-down"),
    "toggle-hide": () => {
      // Linux band (8.8): hints stay visible at all times by user choice, so there is nothing to hide.
      if (inBand) return;
      vis.hidden = !vis.hidden;
      reapply();
    },
    "toggle-click-through": () => {
      vis.clickThrough = !vis.clickThrough;
      reapply();
    },
    quit: () => app.quit(),
  });
  if (failed.length) console.warn(`hotkeys refused by OS (conflict): ${failed.join(", ")}`);
}

function startSttProcess(): void {
  // Separate OS process keeps heavy STT work off the UI thread (see design D3).
  sttProc = utilityProcess.fork(path.join(__dirname, "..", "utility", "stt-process.js"));
}

app.whenReady().then(async () => {
  const store = new SettingsStore(path.join(app.getPath("userData"), "settings.json"));
  await store.load();
  shareBand?.clearLeftover();

  startSttProcess();
  // shortcut: the band starts with the app in ALL-IN-ONE on Linux X11 until session start lands in main (11.6), which moves this there.
  const s = store.get();
  const band = shareBand && s.mode === "all-in-one" && hostPlatform() === "linux" ? shareBand.start(s.shareBand) : undefined;
  if (band?.ok)
    holdBarriers(bandBarriers(band.monitor, band.band), { onLost: (r) => console.warn(`pointer barrier lifted (${r}), the mouse can enter the band`) }).then(
      (h) => (barrier = h),
      (e: Error) => console.warn(`pointer barrier failed, the mouse can enter the band: ${e.message}`),
    );
  registerSessionHotkeys(createWindow(band), band?.ok ?? false);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) registerSessionHotkeys(createWindow());
  });
});

// Close button (8.11); will-quit below removes IA-SHARE.
ipcMain.on("quit-app", () => app.quit());

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  barrier?.close();
  shareBand?.stop();
});

app.on("window-all-closed", () => {
  sttProc?.kill();
  if (process.platform !== "darwin") app.quit();
});
