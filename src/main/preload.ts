import { contextBridge, ipcRenderer } from "electron";

// Typed IPC bridge (task 11.4). The renderer reaches main only through these
// allowlisted channels; anything else is rejected here, before it hits IPC.
// Runs in a sandboxed context, so the lists live inline (no local requires).
// Keep in sync with the ipcMain.handle calls in index.ts and Window.app in the renderer.
const INVOKE = new Set(["toggle-hide", "quit", "start-interview", "stop-interview", "settings-get", "settings-save", "hotkeys-get",
  "profiles-list", "profile-add", "profile-edit", "profile-delete", "profile-active", "profile-primary", "profile-move", "profile-test", "profiles-settled", "levels", "mic-list", "mic-select",
  // Dev builds only: main registers no handler when packaged (11.7).
  "dev-question"]);
// Hidden capture page (4.2) only; main ignores these from any other sender.
const SEND = new Set(["capture-pcm", "capture-ended"]);
const ON = new Set(["share-notice", "session-action", "notify", "protection", "warm-state", "hint", "transcript", "transcript-partial", "levels"]);

// Both windows (hints, notification) share this preload and the same object.
contextBridge.exposeInMainWorld("app", {
  version: process.env.npm_package_version ?? "0.1.0",
  platform: process.platform,
  invoke: (channel: string, ...args: unknown[]): Promise<unknown> =>
    INVOKE.has(channel) ? ipcRenderer.invoke(channel, ...args) : Promise.reject(new Error(`IPC channel not allowed: ${channel}`)),
  on: (channel: string, cb: (payload: unknown) => void): void => {
    if (!ON.has(channel)) throw new Error(`IPC channel not allowed: ${channel}`);
    // The event object is dropped: it carries the sender and must not reach the page.
    ipcRenderer.on(channel, (_e, payload) => cb(payload));
  },
  send: (channel: string, ...args: unknown[]): void => {
    if (!SEND.has(channel)) throw new Error(`IPC channel not allowed: ${channel}`);
    ipcRenderer.send(channel, ...args);
  },
});
