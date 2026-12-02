// Typed view of the preload bridge (task 11.4). Channel names must match the
// allowlists in src/main/preload.ts; the preload rejects any other channel.
import type { ContentProtection } from "./protection-badge.js";
import type { NotifyMessage } from "./notify.js";
import type { ShareNotice } from "./share-notice.js";
import type { CheckView } from "./profiles-ui.js";
import type { WarmState } from "./warmup-notice.js";
import type { HintEvent } from "./hint-feed.js";
import type { Turn } from "./overlay.js";
import type { ChannelState } from "./precheck-ui.js";

/** General-tab settings (task 11.10); restates the fields of shared/settings.ts. */
export type UsageMode = "all-in-one" | "host" | "viewer" | "viewer-solo";
export type Language = "ru" | "en";
export interface GeneralSettings {
  mode: UsageMode;
  language: Language;
}

/** Mic dropdown of the Audio tab (task 11.8b). selected null = OS default input. */
export interface MicList {
  inputs: { name: string; label: string }[];
  selected: string | null;
  /** Saved source that is not connected now; capture uses the OS default. */
  missing?: string;
}

/** Profile as main shows it (task 11.5): never the key, only whether one is stored. */
export interface ProfileRow {
  id: string;
  name: string;
  adapter: string;
  model: string;
  active: boolean;
  primary: boolean;
  /** Connection check (task 11.5c); absent before the first check. */
  check?: CheckView;
  /** Model ids the provider listed (task 11.5d). */
  models?: string[];
}
export interface ProfileList {
  profiles: ProfileRow[];
  /** Why "Start interview" is disabled; absent when the chain can start (task 11.5b). */
  startBlocker?: string;
  /** Failed backups; shown under Start, never blocks it (task 11.5c). */
  startWarning?: string;
  /** A check or model list request still runs; "profiles-settled" returns the final list. */
  pending?: true;
}
export interface NewProfile {
  presetId: string;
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
  /** action -> Electron accelerator, as main registers them. */
  "hotkeys-get": [[], Record<string, string>];
  // Rejected by main while in Interview (app-shell spec).
  "settings-save": [[Partial<GeneralSettings>], GeneralSettings];
  "profiles-list": [[], ProfileList];
  // Starts a check and returns at once with the row "checking" (task 11.5c).
  "profile-test": [[string], ProfileList];
  /** Resolves once no check is running. */
  "profiles-settled": [[], ProfileList];
  // Profile changes are rejected in Interview too.
  "profile-add": [[NewProfile], ProfileList];
  "profile-edit": [[string, { name?: string; model?: string }], ProfileList];
  "profile-delete": [[string], ProfileList];
  "profile-active": [[string, boolean], ProfileList];
  "profile-primary": [[string], ProfileList];
  "profile-move": [[string, -1 | 1], ProfileList];
  // Dev builds only (11.7): a typed interviewer turn while STT is not wired.
  "dev-question": [[string], void];
  // Audio tab meters on/off (11.8); levels arrive on the "levels" event.
  levels: [[boolean], void];
  "mic-list": [[], MicList];
  // Rejected in Interview, like the other settings.
  "mic-select": [[string | null], MicList];
};

/** channel -> payload of a main-to-renderer event. */
export type OnMap = {
  "share-notice": ShareNotice;
  "session-action": string;
  notify: NotifyMessage;
  protection: ContentProtection;
  "warm-state": { state: WarmState; llm: string };
  hint: HintEvent;
  transcript: Turn;
  /** Open STT segment of a speaker (11.8c); empty text clears it. */
  "transcript-partial": Turn;
  levels: ChannelState[];
};

/** Capture page -> main (task 4.2): s16le 16 kHz frames of a recorder id, or why it stopped. */
export type SendMap = {
  "capture-pcm": [id: number, frame: Uint8Array];
  "capture-ended": [id: number, reason: string];
};

declare global {
  interface Window {
    app?: {
      version: string;
      platform: string;
      invoke<K extends keyof InvokeMap>(channel: K, ...args: InvokeMap[K][0]): Promise<InvokeMap[K][1]>;
      on<K extends keyof OnMap>(channel: K, cb: (payload: OnMap[K]) => void): void;
      /** Fire-and-forget to main; only the hidden capture page (4.2) uses it. */
      send<K extends keyof SendMap>(channel: K, ...args: SendMap[K]): void;
    };
  }
}
