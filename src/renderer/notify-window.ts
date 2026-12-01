// Entry of the notification window (task 8.13); main sends the share notice once
// and messages at any time.
import { createNotifier, type NotifyMessage } from "./notify.js";
import type { ShareNotice } from "./share-notice.js";

declare global {
  interface Window {
    notifyApp?: { onShareNotice(cb: (n: ShareNotice) => void): void; onNotify(cb: (m: NotifyMessage) => void): void };
  }
}

const el = document.getElementById("notify");
if (el) {
  const board = createNotifier(el);
  window.notifyApp?.onShareNotice((n) => board.setDefault(n));
  window.notifyApp?.onNotify((m) => board.show(m));
}
