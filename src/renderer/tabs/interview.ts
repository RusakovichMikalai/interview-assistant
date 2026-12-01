// Interview tab (pinned first): starts the interview; main switches the app state.
export const interviewTab = {
  id: "interview",
  title: "Interview",
  mount(el: HTMLElement): void {
    const start = document.createElement("button");
    start.type = "button";
    start.className = "start";
    start.textContent = "Start interview";
    start.addEventListener("click", () => void window.app?.invoke("start-interview"));
    const hint = document.createElement("p");
    hint.className = "muted";
    hint.textContent = "Stop the interview with Ctrl+Shift+E.";
    // shortcut: the last-session transcript needs a SessionStore IPC channel; add it when the hint pipeline is wired (11.7).
    const last = document.createElement("div");
    last.className = "last-session muted";
    last.textContent = "No previous session.";
    el.replaceChildren(start, hint, last);
  },
};
