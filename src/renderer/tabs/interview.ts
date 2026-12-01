// Interview tab (pinned first): starts the interview; main switches the app state.
import type { ProfileList } from "../bridge.js";

/** Fired by the LLM tab after every profile change so this tab re-checks the chain. */
export const PROFILES_EVENT = "profiles-changed";

export const interviewTab = {
  id: "interview",
  title: "Interview",
  mount(el: HTMLElement): void {
    const start = document.createElement("button");
    start.type = "button";
    start.className = "start";
    start.textContent = "Start interview";
    start.addEventListener("click", () => void window.app?.invoke("start-interview"));
    // Task 11.5b: disabled with the reason while there is no startable model chain.
    const blocker = document.createElement("p");
    blocker.className = "start-blocker";
    blocker.setAttribute("role", "status");
    // Task 11.5c: a backup that failed its check is named here; start stays allowed.
    const warning = document.createElement("p");
    warning.className = "start-warning";
    warning.setAttribute("role", "status");
    const hint = document.createElement("p");
    hint.className = "muted";
    hint.textContent = "Stop the interview with Ctrl+Shift+E.";
    // shortcut: the last-session transcript needs a SessionStore IPC channel; add it when the hint pipeline is wired (11.7).
    const last = document.createElement("div");
    last.className = "last-session muted";
    last.textContent = "No previous session.";
    el.replaceChildren(start, blocker, warning, hint, last);

    const apply = (l: ProfileList): void => {
      start.disabled = !!l.startBlocker;
      blocker.textContent = l.startBlocker ?? "";
      warning.textContent = l.startWarning ?? "";
      // Without the LLM tab open nobody else waits for the checks main started.
      if (l.profiles.some((p) => p.check?.state === "checking")) void window.app?.invoke("profiles-settled").then(apply);
    };
    window.addEventListener(PROFILES_EVENT, (e) => apply((e as CustomEvent<ProfileList>).detail));
    void window.app?.invoke("profiles-list").then(apply);
  },
};
