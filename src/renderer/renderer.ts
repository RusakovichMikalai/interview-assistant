// Renderer entry for both app states (task 11.10): the Settings window shows the
// tab registry; the Interview hint window (?view=interview) shows only the hint
// view. Main owns the state and picks the view when it creates the window.
import { bindProtectionToggle, contentProtectionState, renderProtection } from "./protection-badge.js";
import { renderShareNotice } from "./share-notice.js";
import { TABS, buildTabs } from "./tabs/index.js";
import { renderWarmupNotice } from "./warmup-notice.js";
import { ADD_MARK, HintFeed } from "./hint-feed.js";
import { renderBullets, renderFeed, renderTranscript, type Turn } from "./overlay.js";

const params = new URLSearchParams(location.search);
const interview = params.get("view") === "interview";
// Band chat window (11.8e): transcript only, left of the hint window.
const chat = params.get("view") === "chat";

// Dev-only question input (11.7): in the overlay, or in its own window when the
// overlay sits in the Linux band, where the pointer barrier keeps the mouse out.
const dev = document.getElementById("dev-question") as HTMLFormElement | null;
if (dev && params.get("dev") === "1") {
  dev.hidden = false;
  dev.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const input = dev.elements.namedItem("q") as HTMLInputElement;
    if (input.value.trim()) void window.app?.invoke("dev-question", input.value.trim());
    input.value = "";
  });
}

const status = document.getElementById("status");
if (status) status.textContent = `Ready. v${window.app?.version ?? "?"}`;

// Task 8.11: the dock-type band window has no title bar, so quit lives here.
document.getElementById("quit")?.addEventListener("click", () => void window.app?.invoke("quit"));

if (interview || chat) {
  const view = document.getElementById("interview-view");
  if (view) view.hidden = false;
  if (chat) document.body.classList.add("chat");
  if (params.get("band") === "1") document.body.classList.add("band-hints");

  const protection = document.getElementById("protection");
  const toggle = document.getElementById("hideToggle") as HTMLButtonElement | null;
  // Unknown platform -> treat as unsupported, so the UI never falsely claims hidden.
  const platform = window.app?.platform ?? "";
  if (protection) {
    renderProtection(protection, contentProtectionState(platform, false));
    // Main owns the hide state (the hotkey flips it too), so the click asks main to
    // toggle and the badge paints what main actually applied (task 11.4).
    if (toggle) bindProtectionToggle(toggle, contentProtectionState(platform, false), () => void window.app?.invoke("toggle-hide"));
    window.app?.on("protection", (s) => renderProtection(protection, s));
  }

  // Linux capture-free band (task 8.6): main reports whether IA-SHARE was created
  // and which screen to share.
  const notice = document.getElementById("share-notice");
  if (notice) window.app?.on("share-notice", (n) => renderShareNotice(notice, n));

  // Subscription warm-up (task 11.6): main warms up on start and reports the state.
  const warmup = document.getElementById("warmup-notice");
  if (warmup) window.app?.on("warm-state", (s) => renderWarmupNotice(warmup, s.state, s.llm));

  // Hint stream (11.7, 11.8e): a feed of the last 10 hints. A chunk of the streaming hint
  // repaints only its own list; a new hint, discard or error repaints the feed.
  const feedEl = document.getElementById("hint-feed");
  const error = document.getElementById("hint-error");
  const feed = new HintFeed();
  let lastId = -1;
  let lastAdd = -1;
  // 11.8g: "+" lines the newest hint had before the streaming supplement; null once it is in view.
  let addFrom: number | null = null;
  // Index among the "+" lines of the newest supplement's first line: highlighted until the next hint.
  let fresh: number | null = null;
  const plusItems = (): Element[] =>
    [...(feedEl?.lastElementChild?.children ?? [])].filter((li) => li.textContent?.startsWith(ADD_MARK));
  window.app?.on("hint", (e) => {
    if (e.add !== undefined && e.add !== lastAdd) fresh = addFrom = plusItems().length;
    else if (e.delta !== undefined && e.add === undefined && e.id !== lastId) fresh = null;
    feed.apply(e);
    const hints = feed.feed;
    if (feedEl) {
      const last = feedEl.lastElementChild as HTMLElement | null;
      if (e.id === lastId && !e.discard && !e.error && last && hints.length === feedEl.childElementCount) renderBullets(last, hints.at(-1)!);
      else renderFeed(feedEl, hints);
      // 11.8d: a new hint jumps into view once; instant, smooth scroll does not run in the unfocused band.
      if (e.delta !== undefined && e.add === undefined && e.id !== lastId) (feedEl.lastElementChild as HTMLElement | null)?.scrollIntoView({ block: "start" });
      // 11.8g: a new supplement jumps into view once its first line exists; the first chunk is often only "-".
      // A repaint rebuilds the items, so the highlight is set again after each one.
      if (fresh !== null) plusItems()[fresh]?.classList.add("fresh");
      if (e.add !== undefined && addFrom !== null) {
        const first = plusItems()[addFrom];
        if (first) {
          first.scrollIntoView({ block: "start" });
          addFrom = null;
        }
      }
      feedEl.classList.toggle("closed", feed.lastClosed);
    }
    if (e.delta !== undefined && e.add === undefined) lastId = e.id;
    if (e.add !== undefined) lastAdd = e.add;
    if (error) {
      error.textContent = feed.error;
      error.hidden = !feed.error;
    }
  });
  const transcript = document.getElementById("transcript");
  const turns: Turn[] = [];
  // Partials (11.8c) show after the finished turns until their final arrives.
  const partials = new Map<Turn["role"], string>();
  const paint = (): void => {
    if (transcript) renderTranscript(transcript, [...turns, ...[...partials].map(([role, text]) => ({ role, text }))]);
    // The chat window follows the newest line: it never has focus and has no scroll hotkeys.
    const el = document.scrollingElement;
    if (chat && el) el.scrollTop = el.scrollHeight;
  };
  window.app?.on("transcript", (t) => {
    turns.push(t);
    paint();
  });
  window.app?.on("transcript-partial", (t) => {
    if (t.text) partials.set(t.role, t.text);
    else partials.delete(t.role);
    paint();
  });

  // Task 8.7: scroll hotkeys page through whatever does not fit (the band is only ~150 px tall).
  window.app?.on("session-action", (a) => {
    const el = document.scrollingElement;
    // Instant, not smooth: the band window never has focus and the smooth animation does not run there.
    if (el && (a === "scroll-up" || a === "scroll-down"))
      el.scrollTop += (a === "scroll-up" ? -0.2 : 0.2) * window.innerHeight;
    // 11.8f: only a diagram scrolls sideways - the lowest one at least partly in view.
    if (a === "scroll-left" || a === "scroll-right") {
      const box = [...document.querySelectorAll<HTMLElement>("li.diagram")]
        .filter((d) => {
          const r = d.getBoundingClientRect();
          return r.bottom > 0 && r.top < window.innerHeight;
        })
        .at(-1);
      if (box) box.scrollLeft += (a === "scroll-left" ? -0.2 : 0.2) * box.clientWidth;
    }
  });
} else if (params.get("view") !== "dev") {
  const view = document.getElementById("settings-view");
  const bar = document.getElementById("tabs");
  const panels = document.getElementById("tab-panels");
  document.body.classList.add("settings");
  if (view && bar && panels) {
    view.hidden = false;
    buildTabs(bar, panels, TABS);
  }
}

export {};
