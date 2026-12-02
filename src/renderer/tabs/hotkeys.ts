// Hotkeys tab (task 11.10a): read-only list of the global hotkeys. Keys come from
// main (`hotkeys-get`), so the table always matches what is registered; only the
// explanations live here.

const WHAT: Record<string, string> = {
  hint: "Ask for a hint now; also retries a failed model warm-up",
  "scroll-up": "Scroll the hint up",
  "scroll-down": "Scroll the hint down",
  "scroll-left": "Scroll a wide diagram left",
  "scroll-right": "Scroll a wide diagram right",
  "toggle-hide": "Hide or show the hint window (does nothing in the Linux band)",
  "toggle-click-through": "Let mouse clicks pass through the hint window, or stop that",
  "toggle-mic": "Mute or unmute your microphone for the transcript (the call itself is not affected)",
  "stop-interview": "Stop the interview and return to Settings",
  quit: "Quit the app",
};

const MAC = /Mac/.test(navigator.platform);

/** "CommandOrControl+Shift+Up" -> "Ctrl+Shift+Up" (Cmd on macOS). */
const pretty = (accel: string): string => accel.replace("CommandOrControl", MAC ? "Cmd" : "Ctrl");

export const hotkeysTab = {
  id: "hotkeys",
  title: "Hotkeys",
  mount(el: HTMLElement): void {
    const table = document.createElement("table");
    table.createTHead().insertRow().append(
      ...["Keys", "Action"].map((t) => Object.assign(document.createElement("th"), { textContent: t })),
    );
    const body = table.createTBody();
    const note = document.createElement("p");
    note.className = "muted";
    note.textContent = "Global hotkeys: they work during the interview without taking focus from the call window.";
    el.replaceChildren(note, table);

    void window.app?.invoke("hotkeys-get").then((bindings) => {
      for (const [action, accel] of Object.entries(bindings)) {
        const row = body.insertRow();
        row.insertCell().append(Object.assign(document.createElement("kbd"), { textContent: pretty(accel) }));
        row.insertCell().textContent = WHAT[action] ?? action;
      }
    });
  },
};
