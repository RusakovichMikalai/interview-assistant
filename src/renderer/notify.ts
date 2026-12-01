// Notification window in the Linux band (task 8.13). Shows the share notice by
// default; any message for the user (AI server not answering, an error, info)
// replaces it for ALERT_MS on a bright background, then the notice returns.
import { shareNoticeText, type ShareNotice } from "./share-notice.js";

export type NotifyLevel = "info" | "warning" | "error";
export interface NotifyMessage {
  text: string;
  level?: NotifyLevel;
}

export const ALERT_MS = 5000;

export interface Notifier {
  setDefault(n: ShareNotice): void;
  show(m: NotifyMessage): void;
}

export function createNotifier(el: HTMLElement): Notifier {
  let fallback = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const paint = (text: string, level?: NotifyLevel): void => {
    el.textContent = text;
    if (level) el.dataset.level = level;
    else delete el.dataset.level;
  };
  return {
    setDefault(n) {
      fallback = shareNoticeText(n);
      if (timer === undefined) paint(fallback);
    },
    show(m) {
      // A newer message replaces the shown one and restarts the countdown.
      clearTimeout(timer);
      paint(m.text, m.level ?? "warning");
      timer = setTimeout(() => {
        timer = undefined;
        paint(fallback);
      }, ALERT_MS);
    },
  };
}
