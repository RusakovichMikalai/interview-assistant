// Tab registry of the Settings window (app-shell spec, design D9, task 11.10).
// A tab is one entry here plus its own module; the shell below never changes.
// The Interview tab is first and pinned.
import { interviewTab } from "./interview.js";
import { llmTab } from "./llm.js";
import { audioTab } from "./audio.js";
import { generalTab } from "./general.js";
import { hotkeysTab } from "./hotkeys.js";

export interface Tab {
  id: string;
  title: string;
  /** Paints the tab into its panel. Called once, on the first open. */
  mount(el: HTMLElement): void;
}

export const TABS: readonly Tab[] = [interviewTab, llmTab, audioTab, generalTab, hotkeysTab];

/** Build the tab bar and panels; the first tab opens. Panels mount lazily, so a
 *  tab nobody opens costs nothing. Returns the selector for programmatic switching. */
export function buildTabs(bar: HTMLElement, panels: HTMLElement, tabs: readonly Tab[]): (id: string) => void {
  bar.setAttribute("role", "tablist");
  const mounted = new Set<string>();
  const buttons = tabs.map((t) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "tab");
    b.dataset.tab = t.id;
    b.textContent = t.title;
    b.addEventListener("click", () => select(t.id));
    return b;
  });
  const boxes = tabs.map((t) => {
    const p = document.createElement("section");
    p.setAttribute("role", "tabpanel");
    p.dataset.tab = t.id;
    p.hidden = true;
    return p;
  });
  bar.replaceChildren(...buttons);
  panels.replaceChildren(...boxes);

  function select(id: string): void {
    tabs.forEach((t, i) => {
      const on = t.id === id;
      buttons[i].setAttribute("aria-selected", String(on));
      boxes[i].hidden = !on;
      if (on && !mounted.has(id)) {
        mounted.add(id);
        t.mount(boxes[i]);
      }
    });
  }
  if (tabs[0]) select(tabs[0].id);
  return select;
}
