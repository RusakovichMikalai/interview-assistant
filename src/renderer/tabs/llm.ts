// LLM tab: provider profiles (task 6.1) persisted in main over IPC (task 11.5),
// ordered into one chain with active flags and a primary (task 11.5b). Main
// returns the profile list after every change; no call returns an API key.
import type { ProfileList } from "../bridge.js";
import { renderAddRow, renderProfileList, type ProfileView } from "../profiles-ui.js";
import { PROFILES_EVENT } from "./interview.js";

export const llmTab = {
  id: "llm",
  title: "LLM",
  mount(el: HTMLElement): void {
    const addRow = document.createElement("div");
    addRow.id = "profiles-add";
    const list = document.createElement("div");
    list.id = "profiles-list";
    const legend = document.createElement("p");
    legend.className = "muted";
    legend.textContent = "Checked models join the next interview: the primary answers first, the others back it up in list order.";
    const status = document.createElement("div");
    status.className = "profiles-status muted";
    status.setAttribute("role", "status");
    el.replaceChildren(addRow, legend, list, status);

    const app = window.app;
    if (!app) return;
    const fail = (e: Error): void => {
      status.textContent = `Not saved: ${e.message}`;
    };
    // Main starts connection checks on its own (task 11.5c); repaint once they finish.
    const show = (l: ProfileList): void => {
      paint(l);
      if (l.profiles.some((p) => p.check?.state === "checking")) void app.invoke("profiles-settled").then(show);
    };
    const paint = (l: ProfileList): void => {
      status.textContent = "";
      window.dispatchEvent(new CustomEvent(PROFILES_EVENT, { detail: l }));
      const views: ProfileView[] = l.profiles.map((p) => ({
        id: p.id,
        name: p.name,
        type: p.adapter,
        model: p.model,
        hasKey: p.hasKey,
        active: p.active,
        primary: p.primary,
        check: p.check,
      }));
      renderProfileList(list, views, {
        onEdit: (id, patch) => void app.invoke("profile-edit", id, patch).then(show, fail),
        onDelete: (id) => void app.invoke("profile-delete", id).then(show, fail),
        onActive: (id, on) => void app.invoke("profile-active", id, on).then(show, fail),
        onPrimary: (id) => void app.invoke("profile-primary", id).then(show, fail),
        onMove: (id, by) => void app.invoke("profile-move", id, by).then(show, fail),
        onTest: (id) => void app.invoke("profile-test", id).then(show, fail),
      });
    };
    renderAddRow(addRow, (input) =>
      void app.invoke("profile-add", { ...input, model: input.model || undefined, apiKey: input.apiKey || undefined }).then(show, fail),
    );
    void app.invoke("profiles-list").then(show);
  },
};
