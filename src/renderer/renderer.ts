// Renderer entry for both app states (task 11.10): the Settings window shows the
// tab registry; the Interview hint window (?view=interview) shows only the hint
// view. Main owns the state and picks the view when it creates the window.
import { bindProtectionToggle, contentProtectionState, renderProtection } from "./protection-badge.js";
import { renderShareNotice } from "./share-notice.js";
import { TABS, buildTabs } from "./tabs/index.js";
import { renderWarmupNotice } from "./warmup-notice.js";

const interview = new URLSearchParams(location.search).get("view") === "interview";

const status = document.getElementById("status");
if (status) status.textContent = `Ready. v${window.app?.version ?? "?"}`;

// Task 8.11: the dock-type band window has no title bar, so quit lives here.
document.getElementById("quit")?.addEventListener("click", () => void window.app?.invoke("quit"));

if (interview) {
  const view = document.getElementById("interview-view");
  if (view) view.hidden = false;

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

  // Task 8.7: scroll hotkeys page through whatever does not fit (the band is only ~150 px tall).
  // Other session actions reach the hint pipeline in 11.7.
  window.app?.on("session-action", (a) => {
    const el = document.scrollingElement;
    // Instant, not smooth: the band window never has focus and the smooth animation does not run there.
    if (el && (a === "scroll-up" || a === "scroll-down"))
      el.scrollTop += (a === "scroll-up" ? -0.4 : 0.4) * window.innerHeight;
  });
} else {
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
