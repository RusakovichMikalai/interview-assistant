// Typed view of the preload bridge (task 11.4). Channel names must match the
// allowlists in src/main/preload.ts; the preload rejects any other channel.
import type { ContentProtection } from "./protection-badge.js";
import type { NotifyMessage } from "./notify.js";
import type { ShareNotice } from "./share-notice.js";
import type { TestResultView } from "./profiles-ui.js";

/** General-tab settings (task 11.10); restates the fields of shared/settings.ts. */
export type UsageMode = "all-in-one" | "host" | "viewer" | "viewer-solo";
export type Language = "ru" | "en";
export interface GeneralSettings {
  mode: UsageMode;
  language: Language;
}

/** Profile as main shows it (task 11.5): never the key, only whether one is stored. */
export type ProfileRole = "fast" | "deep";
export interface ProfileRow {
  id: string;
  name: string;
  adapter: string;
  model: string;
  role: ProfileRole;
  hasKey: boolean;
}
export interface ProfileList {
  profiles: ProfileRow[];
  fallbackProfileId?: string;
}
export interface NewProfile {
  presetId: string;
  role: ProfileRole;
  model?: string;
  /** Goes to main's SecretStore; no call returns it. */
  apiKey?: string;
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
  "profiles-list": [[], ProfileList];
  "profile-test": [[string], TestResultView];
  // Profile changes are rejected in Interview too.
  "profile-add": [[NewProfile], ProfileList];
  "profile-edit": [[string, { name?: string; model?: string; apiKey?: string }], ProfileList];
  "profile-delete": [[string], ProfileList];
  "profile-fallback": [[string | undefined], ProfileList];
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
