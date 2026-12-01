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
    const hint = document.createElement("p");
    hint.className = "muted";
    hint.textContent = "Stop the interview with Ctrl+Shift+E.";
    // shortcut: the last-session transcript needs a SessionStore IPC channel; add it when the hint pipeline is wired (11.7).
    const last = document.createElement("div");
    last.className = "last-session muted";
    last.textContent = "No previous session.";
    el.replaceChildren(start, blocker, hint, last);

    const apply = (l: ProfileList): void => {
      start.disabled = !!l.startBlocker;
      blocker.textContent = l.startBlocker ?? "";
    };
    window.addEventListener(PROFILES_EVENT, (e) => apply((e as CustomEvent<ProfileList>).detail));
    void window.app?.invoke("profiles-list").then(apply);
  },
};
