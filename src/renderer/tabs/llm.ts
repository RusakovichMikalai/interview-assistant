// LLM tab: provider profiles (task 6.1) persisted in main over IPC (task 11.5).
// Main returns the profile list after every change; no call returns an API key.
import type { ProfileList } from "../bridge.js";
import { renderAddRow, renderFallbackSelect, renderProfileList, renderTestResult, type ProfileView } from "../profiles-ui.js";

export const llmTab = {
  id: "llm",
  title: "LLM",
  mount(el: HTMLElement): void {
    const addRow = document.createElement("div");
    addRow.id = "profiles-add";
    const list = document.createElement("div");
    list.id = "profiles-list";
    const fallbackLabel = document.createElement("label");
    fallbackLabel.textContent = "Fallback model ";
    const fallback = document.createElement("span");
    fallback.id = "profiles-fallback";
    fallbackLabel.append(fallback);
    const status = document.createElement("div");
    status.className = "profiles-status muted";
    status.setAttribute("role", "status");
    el.replaceChildren(addRow, list, fallbackLabel, status);

    const app = window.app;
    if (!app) return;
    const fail = (e: Error): void => {
      status.textContent = `Not saved: ${e.message}`;
    };
    const show = (l: ProfileList): void => {
      status.textContent = "";
      const views: ProfileView[] = l.profiles.map((p) => ({ id: p.id, name: p.name, type: `${p.adapter} (${p.role})`, model: p.model, hasKey: p.hasKey }));
      renderProfileList(list, views, {
        onEdit: (id, patch) => void app.invoke("profile-edit", id, patch).then(show, fail),
        onDelete: (id) => void app.invoke("profile-delete", id).then(show, fail),
        onTest: (id) => {
          const row = list.querySelector<HTMLElement>(`.profile[data-id="${CSS.escape(id)}"]`);
          void app.invoke("profile-test", id).then((r) => row && renderTestResult(row, r));
        },
      });
      renderFallbackSelect(fallback, views, l.fallbackProfileId, (id) => void app.invoke("profile-fallback", id).then(show, fail));
    };
    renderAddRow(addRow, (input) =>
      void app.invoke("profile-add", { ...input, model: input.model || undefined, apiKey: input.apiKey || undefined }).then(show, fail),
    );
    void app.invoke("profiles-list").then(show);
  },
};
