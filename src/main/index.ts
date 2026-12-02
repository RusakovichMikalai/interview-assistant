import { app, BrowserWindow, globalShortcut, ipcMain, utilityProcess, type UtilityProcess } from "electron";
import { writeFileSync } from "node:fs";
import * as path from "node:path";
import { SettingsStore } from "./settings-store";
import { applyContentProtection } from "./invisibility/protection";
import type { ContentProtection } from "../shared/invisibility";
import { applyWindowFlags } from "./invisibility/window-flags";
import { ShareBand, bandBarriers, bandWindowBounds, chatWindowBounds, notifyWindowBounds, reserveBand, shareNotice, type BandResult, type Bounds, type ShareNotice } from "./invisibility/share-band";
import { holdBarriers, type BarrierHandle } from "./invisibility/x11-barrier";
import { hostPlatform } from "./modes/availability";
import { DEFAULT_BINDINGS, registerHotkeys, type HotkeyAction } from "./invisibility/hotkeys";
import { CAPTURE_MARKER, captureShowsWindow } from "./invisibility/capture-probe";
import { AppShell } from "./app-state";
import { normalizeSettings, type Settings } from "../shared/settings";
import { SecretStore, electronEncryptor } from "./secret-store";
import { Profiles, type NewProfile, type ProfileEdit } from "./profiles";
import { realClaudeSpawn } from "./llm/adapters/claude-subscription";
import { realTimers } from "./llm/timers";
import { InterviewSession, type WarmState } from "./session";
import { HintPipeline } from "./hints/pipeline";
import { LatencyLog } from "./hints/latency";
import { startLevels } from "./capture/levels";
import { listInputs, recordPcm, resolveMic, startEchoCancel, type MicChoice, type Recorder } from "./capture/linux";
import { captureTrace, recordMac } from "./capture/mac";
import { startSessionAudio } from "./capture/session-audio";
import { captureReport, captureTest } from "./capture/capture-test";
import { startFileLog } from "./file-log";
import { modelsDir } from "./stt/models";

// Entry for the Electron main process. Owns the hint window, the settings store
// and the STT utility process. This is skeleton wiring; features land in later
// tasks.

let sttProc: UtilityProcess | null = null;
// Linux-only capture-free band; started/stopped with the interview session (11.6).
const shareBand = process.platform === "linux" ? new ShareBand() : null;
// Pointer barrier (8.12): an X connection of its own, lives as long as the band.
let barrier: BarrierHandle | undefined;
// Notification window in the band (8.13); undefined without the band.
let notifyWin: BrowserWindow | undefined;
// Chat window in the band (11.8e): transcript only, left of the hints; undefined without the band.
let chatWin: BrowserWindow | undefined;
// Dev builds only (11.7): question input outside the band, which the mouse cannot enter.
let devWin: BrowserWindow | undefined;
// Hide toggle of the current hint window; the renderer button reaches it over IPC (11.4).
let toggleHide: (() => ContentProtection) | undefined;
// App shell (11.10): the framed Settings window, and the hint window while in Interview.
const shell = new AppShell();
let store: SettingsStore | undefined;
let profiles: Profiles | undefined;
let settingsWin: BrowserWindow | undefined;
let interviewWin: BrowserWindow | undefined;
// Router + subscription warm-up of the running interview (11.6).
let session: InterviewSession | undefined;
// Transcript turns -> hint stream into the interview window (11.7).
let hints: HintPipeline | undefined;
// Audio tab meters (11.8): the tab asks for levels while it is shown; capture runs only in Settings.
let levelsWanted = false;
let stopLevels: (() => void) | undefined;
// Mic the meters record (11.8b); refreshed from settings and the live source list by mic-list/mic-select.
let mic: MicChoice = resolveMic(null, []);
// Session audio -> STT -> hints (11.8c); stops with the interview and flushes STT.
let stopSessionAudio: (() => void) | undefined;
// 11.10b: candidate mic muted by hotkey; read per audio chunk, reset at each interview start.
let micMuted = false;
// Capture per OS: parecord on Linux (4.3), the hidden Chromium capture page on macOS (4.2).
const captureOs = process.platform === "linux" || process.platform === "darwin";
const record: (source: string) => Recorder = process.platform === "darwin" ? (s) => recordMac(s) : recordPcm;
function syncLevels(): void {
  const run = levelsWanted && shell.state === "settings" && captureOs && !!settingsWin && !settingsWin.isDestroyed();
  if (run && !stopLevels) {
    const win = settingsWin!;
    stopLevels = startLevels((c) => !win.isDestroyed() && win.webContents.send("levels", c), mic, 100, record);
  } else if (!run && stopLevels) {
    stopLevels();
    stopLevels = undefined;
  }
}

const webPreferences = () => ({ preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false });

function createSettingsWindow(): BrowserWindow {
  const win = new BrowserWindow({ width: 720, height: 560, show: true, webPreferences: webPreferences() });
  // No File/Edit/View menu bar on Linux/Windows; macOS keeps its global menu (Cmd+Q, copy/paste).
  if (process.platform !== "darwin") win.removeMenu();
  void win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  return win;
}

// Hint window of the Interview state: the band window on Linux, the compact overlay elsewhere.
// A new window, not the Settings one: band flags (frameless, dock, transparent) are fixed at creation.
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
    webPreferences: webPreferences(),
  });
  // band=1 (11.8e): the transcript lives in the chat window, the hint window shows only hints.
  void win.loadFile(path.join(__dirname, "..", "renderer", "index.html"), { query: { view: "interview", ...(inBand ? { band: "1" } : app.isPackaged ? {} : { dev: "1" }) } });
  // Panel-like band (8.10): maximized windows on the camera monitor start below the band.
  // X11 native handle is the window XID (unsigned long, low 32 bits are the id).
  if (band?.ok && !reserveBand(win.getNativeWindowHandle().readUInt32LE(0), band.monitor, band.band))
    console.warn("xprop failed: maximized windows will cover the band area");
  // Transparent window needs an opaque page, otherwise the hint text floats over whatever is behind.
  // Larger font (8.7): the band is read at a glance under the camera.
  if (inBand) win.webContents.on("did-finish-load", () => void win.webContents.insertCSS(BAND_CSS));
  // In the band the share notice lives in the notification window (8.13); a refusal stays here.
  if (band?.ok) {
    notifyWin = createNotifyWindow(notifyWindowBounds(band.monitor, band.band, inBand!), shareNotice(band));
    chatWin = createBandSideWindow(chatWindowBounds(band.monitor, band.band, inBand!));
    void chatWin.loadFile(path.join(__dirname, "..", "renderer", "index.html"), { query: { view: "chat" } });
    chatWin.webContents.on("did-finish-load", () => void chatWin?.webContents.insertCSS(BAND_CSS));
  }
  else if (band) win.webContents.once("did-finish-load", () => win.webContents.send("share-notice", shareNotice(band)));
  if (band?.ok) win.webContents.once("did-finish-load", () => void bandSelfCheck(win, band.monitor.width, band.monitor.height - band.band));
  return win;
}

// Transparent band windows need an opaque page; larger font (8.7): the band is read at a glance under the camera.
const BAND_CSS = "html { background: #fff; } body { font-size: 16px; line-height: 1.35; }";

// Unfocusable band window beside the hints (notifications 8.13, chat 11.8e), same band flags.
function createBandSideWindow(bounds: Bounds): BrowserWindow {
  const w = new BrowserWindow({
    ...bounds,
    frame: false, resizable: false, maxHeight: bounds.height, transparent: true, hasShadow: false, alwaysOnTop: true, type: "dock",
    focusable: false, show: true,
    webPreferences: webPreferences(),
  });
  applyWindowFlags(w, true);
  return w;
}

// Notification window (8.13): band window right of the hints.
function createNotifyWindow(bounds: Bounds, notice: ShareNotice): BrowserWindow {
  const w = createBandSideWindow(bounds);
  void w.loadFile(path.join(__dirname, "..", "renderer", "notify.html"));
  w.webContents.once("did-finish-load", () => w.webContents.send("share-notice", notice));
  return w;
}

/** Any message for the user (AI server down, an error, info): shown in the
 *  notification window for 5 s; without the band it only reaches the log. */
export function notify(text: string, level: "info" | "warning" | "error" = "warning"): void {
  console.warn(text);
  const w = notifyWin;
  if (!w || w.isDestroyed()) return;
  const send = (): void => w.webContents.send("notify", { text, level });
  if (w.webContents.isLoading()) w.webContents.once("did-finish-load", send);
  else send();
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
  else if (visible) notify("Self-check: the hint window shows in IA-SHARE. Share the other monitor.", "error");
}

// Focus-free global hotkeys (task 8.3). toggle-hide and toggle-click-through act
// on the window here and drive the low-visibility flags (task 8.2); the hint
// hotkey asks the hint pipeline (11.7), scroll actions move the overlay page.
function registerSessionHotkeys(win: BrowserWindow, inBand = false): void {
  // Off the band the overlay starts hidden from capture (Windows/macOS, app-shell spec).
  const vis = { hidden: !inBand, clickThrough: false };
  const reapply = (): ContentProtection => {
    const state = applyContentProtection(win, process.platform, vis.hidden);
    // The band window is always low-visibility (on top, off the taskbar): it must stay above the call.
    applyWindowFlags(win, vis.hidden || inBand, { clickThrough: vis.clickThrough });
    // The badge paints what was applied, whichever side (hotkey or button) flipped it.
    win.webContents.send("protection", state);
    return state;
  };
  reapply();
  toggleHide = () => {
    // Linux band (8.8): hints stay visible at all times by user choice, so there is nothing to hide.
    if (!inBand) vis.hidden = !vis.hidden;
    return reapply();
  };

  const scroll = (action: HotkeyAction) => () => win.webContents.send("session-action", action);

  const failed = registerHotkeys(globalShortcut, DEFAULT_BINDINGS, {
    // The hint hotkey also retries a failed warm-up; warmUp is a no-op once warming or ready.
    hint: () => {
      void session?.warmUp();
      hints?.hotkey();
    },
    "scroll-up": scroll("scroll-up"),
    "scroll-down": scroll("scroll-down"),
    "scroll-left": scroll("scroll-left"),
    "scroll-right": scroll("scroll-right"),
    "toggle-hide": () => void toggleHide?.(),
    "toggle-click-through": () => {
      vis.clickThrough = !vis.clickThrough;
      reapply();
    },
    "toggle-mic": () => {
      micMuted = !micMuted;
      notify(micMuted ? "Microphone off: your speech is not transcribed" : "Microphone on", "info");
    },
    "stop-interview": stopInterview,
    quit: () => app.quit(),
  });
  if (failed.length) notify(`Hotkeys taken by another app: ${failed.join(", ")}`);
}

function startSttProcess(): void {
  // Separate OS process keeps heavy STT work off the UI thread (see design D3).
  const proc = utilityProcess.fork(path.join(__dirname, "..", "utility", "stt-process.js"));
  sttProc = proc;
  const models = modelsDir(app.isPackaged, process.resourcesPath, app.getAppPath());
  proc.once("spawn", () =>
    proc.postMessage({ type: "start", modelDir: path.join(models, "sherpa-onnx-streaming-t-one-russian-2025-09-08"), vadModel: path.join(models, "silero_vad.onnx") }),
  );
  proc.on("message", (m: { type?: string; message?: string }) => {
    if (m?.type === "error") notify(`Speech recognition failed to start: ${m.message}`, "error");
  });
}

// Transcript goes to the band chat window (11.8e), else to the hint window.
function toTranscript(win: BrowserWindow, channel: string, payload: unknown): void {
  const w = chatWin ?? win;
  if (!w.isDestroyed()) w.webContents.send(channel, payload);
}

// Linux/macOS: both channels -> STT; interviewer finals ask for hints, candidate finals become context.
async function startAudio(win: BrowserWindow): Promise<void> {
  if (!captureOs || !sttProc || !store) return;
  // shortcut: macOS records the default mic only (no device list); add enumerateDevices from the capture page if users need a choice.
  mic = resolveMic(store.get().micSource, process.platform === "linux" ? await listInputs() : []);
  if (interviewWin !== win) return; // stopped while the sources were listed
  if (mic.missing) notify(`Saved microphone "${mic.missing}" is not connected; using the system default.`);
  // Task 4.4: speaker echo of the interviewer must not reach the candidate channel.
  const aec = process.platform === "linux" ? await startEchoCancel(mic.source) : null;
  if (interviewWin !== win) return void aec?.stop();
  if (!aec) notify("Echo cancellation is unavailable: use headphones, or the interviewer may be transcribed as you.");
  const toWin = (channel: string, payload: unknown) => toTranscript(win, channel, payload);
  micMuted = false;
  const stopAudio = startSessionAudio({
    stt: sttProc,
    record,
    micMuted: () => micMuted,
    micSource: aec?.source ?? mic.source,
    onEvent: (role, e) => {
      if (e.type === "partial") return void toWin("transcript-partial", { role, text: e.text });
      toWin("transcript-partial", { role, text: "" });
      if (!e.text) return;
      console.info(`stt ${role}: ${e.text}`);
      hints?.turn({ role, text: e.text });
    },
    onDead: (role, reason) =>
      notify(`${role === "interviewer" ? "System audio" : "Microphone"} capture stopped (${reason}): no transcript from it`, "error"),
  });
  stopSessionAudio = () => {
    stopAudio();
    aec?.stop();
  };
}

// "Start interview" (app-shell spec): band, IA-SHARE, barrier and session hotkeys on Linux
// ALL-IN-ONE, the capture-protected overlay elsewhere; the Settings window hides.
async function startInterview(): Promise<void> {
  if (shell.state === "interview" || !store || !profiles) return;
  const s = store.get();
  // The renderer disables the button too; this guards a stray call (tasks 11.5b, 11.5c).
  const blocker = profiles.list().startBlocker;
  if (blocker) throw new Error(blocker);
  shell.state = "interview"; // set before the await: a second click returns above
  console.info(`interview start: mode ${s.mode}, language ${s.language}`);
  syncLevels();
  let sess: InterviewSession;
  // The notice names the profile that takes the next turn: name and model (11.6).
  const warmState = (state: WarmState, head: string) => {
    const p = s.profiles.find((x) => x.id === head);
    return { state, llm: p ? (p.model ? `${p.name} (${p.model})` : p.name) : head };
  };
  try {
    sess = new InterviewSession(await profiles.router(realTimers), (st, head) => {
      if (interviewWin && !interviewWin.isDestroyed()) interviewWin.webContents.send("warm-state", warmState(st, head));
    });
  } catch (e) {
    shell.state = "settings";
    syncLevels();
    throw e;
  }
  // Stopped while the keys were read: drop the session, raise nothing.
  if (shell.state !== "interview") return sess.dispose();
  session = sess;
  // The band blocks the mouse, so warm-up starts here, not from a button (11.6).
  void sess.warmUp();
  const band = shareBand && s.mode === "all-in-one" && hostPlatform() === "linux" ? shareBand.start(s.shareBand) : undefined;
  const win = createWindow(band);
  interviewWin = win;
  const toWin = (channel: string, payload: unknown) => !win.isDestroyed() && win.webContents.send(channel, payload);
  hints = new HintPipeline({
    router: sess.router,
    timers: realTimers,
    language: s.language,
    latency: new LatencyLog(realTimers),
    send: (e) => toWin("hint", e),
    onTurn: (t) => toTranscript(win, "transcript", t),
  });
  // Initial notice once the page listens; later changes go through the session callback.
  win.webContents.once("did-finish-load", () => win.webContents.send("warm-state", warmState(sess.warmState, sess.router.head())));
  if (band?.ok)
    holdBarriers(bandBarriers(band.monitor, band.band), { onLost: (r) => notify(`Pointer barrier lifted (${r}): the mouse can enter the band`) }).then(
      // A barrier that arrives after stop (or for an older session) is dropped at once.
      (h) => (interviewWin === win ? (barrier = h) : h.close()),
      (e: Error) => notify(`Pointer barrier failed, the mouse can enter the band: ${e.message}`),
    );
  registerSessionHotkeys(win, band?.ok ?? false);
  void startAudio(win);
  if (band?.ok && !app.isPackaged) {
    devWin = new BrowserWindow({ width: 480, height: 160, title: "Dev question", webPreferences: webPreferences() });
    devWin.removeMenu();
    void devWin.loadFile(path.join(__dirname, "..", "renderer", "index.html"), { query: { view: "dev", dev: "1" } });
  }
  settingsWin?.hide();
}

// Stop-interview hotkey: everything startInterview raised goes down, Settings comes back.
function stopInterview(): void {
  if (shell.state !== "interview") return;
  console.info("interview stop");
  globalShortcut.unregisterAll();
  toggleHide = undefined;
  stopSessionAudio?.();
  stopSessionAudio = undefined;
  hints?.cancel();
  hints = undefined;
  session?.dispose();
  session = undefined;
  barrier?.close();
  barrier = undefined;
  shareBand?.stop();
  // Settings shows first, so closing the hint windows never leaves the app windowless.
  (settingsWin && !settingsWin.isDestroyed() ? settingsWin : (settingsWin = createSettingsWindow())).show();
  shell.state = "settings";
  syncLevels();
  for (const w of [notifyWin, chatWin, interviewWin, devWin]) if (w && !w.isDestroyed()) w.destroy();
  notifyWin = chatWin = interviewWin = devWin = undefined;
}

// Task 4.2 verify: `--capture-test[=seconds]` records both channels into ~/ia-capture-test and quits
// (exit 0 only when both delivered audio). Home root, not Desktop: no extra macOS folder prompt.
const captureTestArg = process.argv.find((a) => a === "--capture-test" || a.startsWith("--capture-test="));

app.whenReady().then(async () => {
  // 11.10c: a tester sends this one file (macOS: ~/Library/Logs/Interview Assistant/main.log).
  startFileLog(app.getPath("logs"));
  process.on("unhandledRejection", (e) => console.error("unhandled rejection:", e));
  console.info(`start: ${app.getName()} ${app.getVersion()}, ${process.platform} ${process.arch} ${process.getSystemVersion()}, electron ${process.versions.electron}, packaged ${app.isPackaged}`);
  if (captureTestArg) {
    const seconds = Number(captureTestArg.split("=")[1]) || 10;
    const dir = path.join(app.getPath("home"), "ia-capture-test");
    // 5.5: the bundled models must load in the packaged app too.
    startSttProcess();
    const stt = new Promise<string>((done) => {
      const timer = setTimeout(() => done("no answer in 30 s"), 30_000);
      sttProc?.on("message", (m: { type?: string; message?: string }) => {
        if (m?.type !== "started" && m?.type !== "error") return;
        clearTimeout(timer);
        done(m.type === "started" ? "started" : `error: ${m.message}`);
      });
    });
    const { ok, text } = captureReport(await captureTest(record, seconds, dir), `${process.platform} ${process.getSystemVersion()} electron ${process.versions.electron}`);
    const sttState = await stt;
    const full = `${text}stt: ${sttState}\n${captureTrace.length ? `trace:\n${captureTrace.join("\n")}\n` : ""}`;
    writeFileSync(path.join(dir, "report.txt"), full);
    console.log(full);
    return app.exit(ok && sttState === "started" ? 0 : 1);
  }
  store = new SettingsStore(path.join(app.getPath("userData"), "settings.json"));
  await store.load();
  profiles = new Profiles(store, new SecretStore(path.join(app.getPath("userData"), "secrets.json"), electronEncryptor()), { spawn: realClaudeSpawn() });
  shareBand?.clearLeftover();

  startSttProcess();
  settingsWin = createSettingsWindow();
  // Manual check of 8.13: IA_NOTIFY_TEST=1 npm start, then Start interview, shows info, warning
  // and error in turn, 1 s of share notice between them.
  if (process.env.IA_NOTIFY_TEST)
    (["info", "warning", "error"] as const).forEach((level, i) =>
      setTimeout(() => notify(`Test ${level} message`, level), 3000 + i * 6000),
    );

  app.on("activate", () => {
    // Not getAllWindows(): the hidden macOS capture page (4.2) is a window too.
    if (shell.state === "settings" && (!settingsWin || settingsWin.isDestroyed())) settingsWin = createSettingsWindow();
  });
});

// Renderer calls (11.4): exactly the INVOKE allowlist of preload.ts.
ipcMain.handle("toggle-hide", () => toggleHide?.());
// Close button (8.11); will-quit below removes IA-SHARE.
ipcMain.handle("quit", () => app.quit());
ipcMain.handle("start-interview", () => startInterview());
// Same as the stop-interview hotkey; lets the e2e test (and a later overlay button) leave Interview.
ipcMain.handle("stop-interview", () => stopInterview());
ipcMain.handle("settings-get", () => store?.get());
ipcMain.handle("hotkeys-get", () => DEFAULT_BINDINGS);
// Settings-changing calls are rejected in Interview (app-shell spec). Only the General
// fields are taken from the renderer; normalizeSettings drops invalid values.
ipcMain.handle(
  "settings-save",
  shell.lockedInInterview(async (_e: unknown, patch: Partial<Pick<Settings, "mode" | "language">>) => {
    if (!store) throw new Error("Settings are not loaded yet");
    const cur = store.get();
    await store.save(normalizeSettings({ ...cur, mode: patch?.mode ?? cur.mode, language: patch?.language ?? cur.language }));
    return store.get();
  }),
);

// Profiles (11.5): no handler returns a key; changes are locked in Interview like settings-save.
const loaded = (): Profiles => {
  if (!profiles) throw new Error("Settings are not loaded yet");
  return profiles;
};
ipcMain.handle("profiles-list", () => loaded().list());
ipcMain.handle("profile-test", (_e, id: string) => loaded().check(id));
ipcMain.handle("profiles-settled", () => loaded().settled());
ipcMain.handle("profile-add", shell.lockedInInterview((_e: unknown, input: NewProfile) => loaded().add(input)));
ipcMain.handle("profile-edit", shell.lockedInInterview((_e: unknown, id: string, patch: ProfileEdit) => loaded().edit(id, patch)));
ipcMain.handle("profile-delete", shell.lockedInInterview((_e: unknown, id: string) => loaded().remove(id)));
ipcMain.handle("profile-active", shell.lockedInInterview((_e: unknown, id: string, on: boolean) => loaded().setActive(id, on)));
ipcMain.handle("profile-primary", shell.lockedInInterview((_e: unknown, id: string) => loaded().setPrimary(id)));
// Dev-only question input (11.7): types an interviewer turn while STT (5.1) is not wired.
// Packaged builds register no handler, so the call fails even if a page sends it.
if (!app.isPackaged) ipcMain.handle("dev-question", (_e, text: string) => void hints?.turn({ role: "interviewer", text: String(text) }));
// Audio tab meters (11.8): on while the tab is shown, off when it hides.
ipcMain.handle("levels", (_e, on: boolean) => {
  levelsWanted = on === true;
  syncLevels();
});
// Mic choice (11.8b): the dropdown lists live inputs; a saved source that is gone records the OS default.
async function micList(): Promise<{ inputs: { name: string; label: string }[]; selected: string | null; missing?: string }> {
  const saved = store?.get().micSource ?? null;
  const inputs = process.platform === "linux" ? await listInputs() : [];
  const next = resolveMic(saved, inputs);
  if (next.source !== mic.source) {
    stopLevels?.();
    stopLevels = undefined;
  }
  mic = next;
  syncLevels();
  return { inputs, selected: saved, ...(next.missing ? { missing: next.missing } : {}) };
}
ipcMain.handle("mic-list", () => micList());
ipcMain.handle(
  "mic-select",
  shell.lockedInInterview(async (_e: unknown, source: string | null) => {
    if (!store) throw new Error("Settings are not loaded yet");
    await store.save({ ...store.get(), micSource: typeof source === "string" && source ? source : null });
    return micList();
  }),
);
ipcMain.handle("profile-move", shell.lockedInInterview((_e: unknown, id: string, by: number) => loaded().move(id, by)));

app.on("will-quit", () => {
  stopLevels?.();
  stopSessionAudio?.();
  globalShortcut.unregisterAll();
  session?.dispose();
  barrier?.close();
  shareBand?.stop();
});

app.on("window-all-closed", () => {
  sttProc?.kill();
  if (process.platform !== "darwin") app.quit();
});
