// Entry of the notification window (task 8.13); main sends the share notice once
// and messages at any time.
import { createNotifier } from "./notify.js";

const el = document.getElementById("notify");
if (el) {
  const board = createNotifier(el);
  window.app?.on("share-notice", (n) => board.setDefault(n));
  window.app?.on("notify", (m) => board.show(m));
}
