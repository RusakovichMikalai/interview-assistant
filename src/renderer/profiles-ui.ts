// Provider-profile CRUD UI and "Test" button (llm-routing spec, task 6.1). Pure
// DOM painters plus callback wiring, matching overlay.ts / protection-badge.ts.
// The preset list and profile shape mirror src/main/llm/presets.ts and
// src/shared/settings.ts; they are restated here because the renderer tsconfig
// keeps src/main and src/shared out of its rootDir. The actual add/edit/delete
// persistence and the real "Test" request run in the main process over IPC
// (wired in integration, task group 11); this layer only paints and reports.

export interface ProfileView {
  id: string;
  name: string;
  /** Provider type label, e.g. "anthropic" / "openai-compatible". */
  type: string;
  model: string;
  /** A key is stored in main; the key itself never reaches the renderer. */
  hasKey?: boolean;
}

/** User-facing preset choices for the "Add" dropdown (mirrors PRESETS ids/labels). */
export const PRESET_CHOICES: readonly { id: string; label: string }[] = [
  { id: "claude", label: "Claude" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "groq", label: "Groq" },
  { id: "cerebras", label: "Cerebras" },
  { id: "openrouter", label: "OpenRouter" },
  { id: "ollama", label: "Ollama (local)" },
  { id: "custom", label: "Custom" },
];

export type TestResultView = { ok: true; ttftMs: number } | { ok: false; error: string };

export interface ProfileCallbacks {
  onEdit(id: string, patch: { name?: string; model?: string; apiKey?: string }): void;
  onTest(id: string): void;
  onDelete(id: string): void;
}

export interface AddInput {
  presetId: string;
  /** Empty string when the user leaves it to the preset default. */
  model: string;
  role: "fast" | "deep";
  /** Empty string when no key is entered (local Ollama). */
  apiKey: string;
}

/** Paint the "Add from preset" row (preset, model, role, API key) and wire it. */
export function renderAddRow(el: HTMLElement, onAdd: (input: AddInput) => void): void {
  const select = document.createElement("select");
  select.className = "preset";
  for (const c of PRESET_CHOICES) select.append(new Option(c.label, c.id));
  const model = document.createElement("input");
  model.className = "model";
  model.placeholder = "model (optional)";
  const role = document.createElement("select");
  role.className = "role";
  role.append(new Option("fast", "fast"), new Option("deep", "deep"));
  const key = document.createElement("input");
  key.className = "key";
  key.type = "password";
  key.placeholder = "API key";
  key.autocomplete = "off";
  const add = document.createElement("button");
  add.type = "button";
  add.className = "add";
  add.textContent = "Add";
  add.addEventListener("click", () => {
    onAdd({ presetId: select.value, model: model.value.trim(), role: role.value as AddInput["role"], apiKey: key.value.trim() });
    key.value = ""; // the key does not linger in the page
  });
  el.replaceChildren(select, model, role, key, add);
}

/** Paint one row per profile, each with inline name/model edit, a Test button
 *  (with a result slot) and a Delete button. */
export function renderProfileList(el: HTMLElement, profiles: ProfileView[], cb: ProfileCallbacks): void {
  el.replaceChildren(
    ...profiles.map((p) => {
      const row = document.createElement("div");
      row.className = "profile";
      row.dataset.id = p.id;

      const name = document.createElement("input");
      name.className = "name";
      name.value = p.name;
      name.addEventListener("change", () => cb.onEdit(p.id, { name: name.value }));

      const type = document.createElement("span");
      type.className = "type";
      type.textContent = p.type;

      const model = document.createElement("input");
      model.className = "model";
      model.value = p.model;
      model.addEventListener("change", () => cb.onEdit(p.id, { model: model.value }));

      // Replace-only key field: empty keeps the stored key, the typed one is cleared after sending.
      const key = document.createElement("input");
      key.className = "key";
      key.type = "password";
      key.autocomplete = "off";
      key.placeholder = p.hasKey ? "key saved, type to replace" : "API key";
      key.addEventListener("change", () => {
        const value = key.value.trim();
        key.value = "";
        if (value) cb.onEdit(p.id, { apiKey: value });
      });

      const test = document.createElement("button");
      test.type = "button";
      test.className = "test";
      test.textContent = "Test";
      test.addEventListener("click", () => cb.onTest(p.id));

      const result = document.createElement("span");
      result.className = "result";

      const del = document.createElement("button");
      del.type = "button";
      del.className = "delete";
      del.textContent = "Delete";
      del.addEventListener("click", () => cb.onDelete(p.id));

      row.append(name, type, model, key, test, result, del);
      return row;
    }),
  );
}

/** Paint the "Fallback model" picker and wire it. One shared fallback across both
 *  chains (matches buildRouter's shortcut); its presence turns on sticky fallback.
 *  onChange gets the chosen profile id, or undefined for the "(none)" option. */
export function renderFallbackSelect(
  el: HTMLElement,
  profiles: ProfileView[],
  current: string | undefined,
  onChange: (id: string | undefined) => void,
): void {
  const select = document.createElement("select");
  select.className = "fallback";
  const none = document.createElement("option");
  none.value = "";
  none.textContent = "(none)";
  select.append(none);
  for (const p of profiles) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    select.append(opt);
  }
  select.value = current ?? "";
  select.addEventListener("change", () => onChange(select.value || undefined));
  el.replaceChildren(select);
}

/** Show a profile's TTFT in ms, or the error text, in its row's result slot. */
export function renderTestResult(row: HTMLElement, result: TestResultView): void {
  const slot = row.querySelector<HTMLElement>(".result");
  if (!slot) return;
  slot.textContent = result.ok ? `${result.ttftMs} ms` : result.error;
  slot.dataset.ok = String(result.ok);
}
