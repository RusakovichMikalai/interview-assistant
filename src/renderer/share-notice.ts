// "Share IA-SHARE" notice for the Linux capture-free band (task 8.6). Shown at
// session start: which screen to share and which one never to share, or why the
// band could not be created. Mirrors ShareNotice in main/invisibility/share-band.

export type ShareNotice = { ok: true; share: string; avoid: string } | { ok: false; message: string };

export function shareNoticeText(n: ShareNotice): string {
  return n.ok
    ? `In the call, share the screen "${n.share}" (or the other monitor). Never share "${n.avoid}": it shows this window.`
    : `The window is NOT hidden from screen sharing. ${n.message}`;
}

export function renderShareNotice(el: HTMLElement, n: ShareNotice): void {
  const text = document.createElement("span");
  text.textContent = shareNoticeText(n);
  const nodes: HTMLElement[] = [text];
  // A refusal stays until fixed; the share instruction can be dismissed once read.
  if (n.ok) {
    const ok = document.createElement("button");
    ok.type = "button";
    ok.textContent = "OK";
    ok.addEventListener("click", () => {
      el.hidden = true;
      el.replaceChildren();
    });
    nodes.push(ok);
  }
  el.replaceChildren(...nodes);
  el.hidden = false;
}
