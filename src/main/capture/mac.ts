// macOS audio capture (task 4.2, design D2 Windows/macOS revision). No native addon:
// Electron 39+ Chromium captures system audio through the CoreAudio Tap API on
// macOS 14.2+ when a display-media request is answered with `audio: 'loopback'`;
// the mic comes from getUserMedia. Both run in a hidden capture page
// (renderer/capture.html) that resamples to 16 kHz s16 and sends frames over IPC;
// here they become the same Recorder shape the Linux parecord path gives, so
// levels and session audio need no change.
// shortcut: whole-system loopback only (no per-app interviewer source) and no mic
// echo cancellation (Chromium's AEC cancels only its own playback); headphones are
// recommended instead. Upgrade to a Process Tap addon if per-app capture is required.

import { BrowserWindow, desktopCapturer, ipcMain, session } from "electron";
import { EventEmitter } from "node:events";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { DEFAULT_MIC, type Recorder } from "./linux";

/** Source name the session and levels use for system output (same string as on Linux). */
export const SYSTEM_SOURCE = "@DEFAULT_MONITOR@";

interface Live {
  pcm: PassThrough;
  proc: EventEmitter;
}

let page: BrowserWindow | undefined;
let ready: Promise<void> | undefined;
const live = new Map<number, Live>();
/** Capture page console (stage trace), for --capture-test's report. */
export const captureTrace: string[] = [];
// Also into the console, so the tester's main.log (11.10c) carries it during a real session.
const note = (m: string): void => {
  captureTrace.push(m);
  console.info(`capture: ${m}`);
};
let nextId = 1;

function capturePage(preload: string): Promise<void> {
  if (page && !page.isDestroyed() && ready) return ready;
  // Answer the page's getDisplayMedia with a screen plus loopback audio; the page drops the video at once.
  session.defaultSession.setDisplayMediaRequestHandler((_req, callback) => {
    void desktopCapturer.getSources({ types: ["screen"] }).then(
      (s) => {
        note(`display-media request: ${s.length} screen source(s)`);
        callback(s[0] ? { video: s[0], audio: "loopback" } : {});
      },
      (e: Error) => {
        note(`display-media request: getSources failed: ${e.message}`);
        callback({});
      },
    );
  });
  page = new BrowserWindow({
    show: false,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      // A hidden page is throttled otherwise, and the AudioContext must start without a click.
      backgroundThrottling: false,
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  page.webContents.on("console-message", (e) => note(e.message));
  ready = page.loadFile(path.join(__dirname, "..", "..", "renderer", "capture.html"));
  page.on("closed", () => {
    page = ready = undefined;
    for (const [id] of live) ended(id, "capture page closed");
  });
  return ready;
}

function ended(id: number, reason: string): void {
  const l = live.get(id);
  if (!l) return;
  live.delete(id);
  note(`[capture ${id}] ended: ${reason}`);
  l.proc.emit("error", new Error(reason));
  l.pcm.end();
}

// The capture page is the only sender of these channels (preload SEND allowlist).
ipcMain.on("capture-pcm", (e, id: number, frame: Uint8Array) => {
  if (e.sender !== page?.webContents) return;
  live.get(id)?.pcm.write(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
});
ipcMain.on("capture-ended", (e, id: number, reason: string) => {
  if (e.sender === page?.webContents) ended(id, String(reason));
});

/** Recorder for a source: SYSTEM_SOURCE = loopback, DEFAULT_MIC = default mic, else a mic deviceId. */
export function recordMac(source: string, preload = path.join(__dirname, "..", "preload.js")): Recorder {
  const id = nextId++;
  const l: Live = { pcm: new PassThrough(), proc: new EventEmitter() };
  live.set(id, l);
  const spec = source === SYSTEM_SOURCE ? { id, kind: "system" } : { id, kind: "mic", deviceId: source === DEFAULT_MIC ? null : source };
  void capturePage(preload)
    // userGesture = true: getDisplayMedia and AudioContext may require a user activation.
    .then(() => page?.webContents.executeJavaScript(`startCapture(${JSON.stringify(spec)})`, true))
    .catch((err: Error) => ended(id, err.message));
  return {
    pcm: l.pcm,
    proc: l.proc,
    stop: () => {
      if (!live.delete(id)) return;
      l.pcm.end();
      if (page && !page.isDestroyed()) void page.webContents.executeJavaScript(`stopCapture(${id})`).catch(() => {});
    },
  };
}
