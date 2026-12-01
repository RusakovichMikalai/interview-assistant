// Typed view of the preload bridge (task 11.4). Channel names must match the
// allowlists in src/main/preload.ts; the preload rejects any other channel.
import type { ContentProtection } from "./protection-badge.js";
import type { NotifyMessage } from "./notify.js";
import type { ShareNotice } from "./share-notice.js";

/** General-tab settings (task 11.10); restates the fields of shared/settings.ts. */
export type UsageMode = "all-in-one" | "host" | "viewer" | "viewer-solo";
export type Language = "ru" | "en";
export interface GeneralSettings {
  mode: UsageMode;
  language: Language;
}

/** channel -> [args, result] of a renderer-to-main call. */
export type InvokeMap = {
  "toggle-hide": [[], ContentProtection];
  quit: [[], void];
  "start-interview": [[], void];
  "stop-interview": [[], void];
  "settings-get": [[], GeneralSettings];
  // Rejected by main while in Interview (app-shell spec).
  "settings-save": [[Partial<GeneralSettings>], GeneralSettings];
};

/** channel -> payload of a main-to-renderer event. */
export type OnMap = {
  "share-notice": ShareNotice;
  "session-action": string;
  notify: NotifyMessage;
  protection: ContentProtection;
};

declare global {
  interface Window {
    app?: {
      version: string;
      platform: string;
      invoke<K extends keyof InvokeMap>(channel: K, ...args: InvokeMap[K][0]): Promise<InvokeMap[K][1]>;
      on<K extends keyof OnMap>(channel: K, cb: (payload: OnMap[K]) => void): void;
    };
  }
}
