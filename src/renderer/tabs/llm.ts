// LLM tab: provider-profile CRUD UI (task 6.1); profile IPC lands in 11.5.
import { renderAddRow, renderProfileList, type ProfileView } from "../profiles-ui.js";

export const llmTab = {
  id: "llm",
  title: "LLM",
  mount(el: HTMLElement): void {
    const addRow = document.createElement("div");
    addRow.id = "profiles-add";
    const list = document.createElement("div");
    list.id = "profiles-list";
    el.replaceChildren(addRow, list);
    const profiles: ProfileView[] = [];
    renderProfileList(list, profiles, { onEdit() {}, onTest() {}, onDelete() {} });
    // shortcut: no persistence yet; real add builds a profile via main's profileFromPreset over IPC (11.5).
    renderAddRow(addRow, () => {});
  },
};
