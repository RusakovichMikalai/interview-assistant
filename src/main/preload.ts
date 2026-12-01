import { contextBridge, ipcRenderer } from "electron";

// Minimal, safe bridge. The API surface grows as renderer features land.
// Runs in a sandboxed context, so it exposes primitives only (no local requires);
// the renderer derives views such as capture-protection state from these.
contextBridge.exposeInMainWorld("app", {
  version: process.env.npm_package_version ?? "0.1.0",
  platform: process.platform,
  // shortcut: one fixed channel; folds into the allowlisted invoke/on bridge in 11.4.
  onShareNotice: (cb: (notice: unknown) => void) => ipcRenderer.on("share-notice", (_e, n) => cb(n)),
  quit: () => ipcRenderer.send("quit-app"),
  // shortcut: same fixed-channel form as onShareNotice; folds into the 11.4 bridge.
  onSessionAction: (cb: (action: string) => void) => ipcRenderer.on("session-action", (_e, a) => cb(a)),
});

// Notification window (8.13). Same preload for both windows; each page uses its own object.
contextBridge.exposeInMainWorld("notifyApp", {
  onShareNotice: (cb: (notice: unknown) => void) => ipcRenderer.on("share-notice", (_e, n) => cb(n)),
  onNotify: (cb: (m: unknown) => void) => ipcRenderer.on("notify", (_e, m) => cb(m)),
});
