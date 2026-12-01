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
  /** In the next interview's chain (task 11.5b). */
  active?: boolean;
  /** Starts the chain; only an active profile can be primary. */
  primary?: boolean;
  /** Connection check from main (task 11.5c). */
  check?: CheckView;
}

/** User-facing preset choices for the "Add" dropdown (mirrors PRESETS ids/labels). */
export const PRESET_CHOICES: readonly { id: string; label: string }[] = [
  { id: "claude-subscription", label: "Claude subscription" },
  { id: "claude-haiku", label: "Claude Haiku (API)" },
  { id: "claude-sonnet", label: "Claude Sonnet (API)" },
  { id: "claude-opus", label: "Claude Opus (API)" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "groq", label: "Groq" },
  { id: "cerebras", label: "Cerebras" },
  { id: "openrouter", label: "OpenRouter" },
  { id: "ollama", label: "Ollama (local)" },
  { id: "custom", label: "Custom" },
];

/** Shown when the subscription preset is picked: it runs the user's own `claude` CLI. */
export const SUBSCRIPTION_NOTICE = "Only for Claude Pro/Max subscription owners. Needs the \"claude\" program installed and signed in. No key needed.";

export type CheckView = { state: "checking" } | { state: "ok"; ttftMs: number } | { state: "error"; error: string };

export interface ProfileCallbacks {
  onEdit(id: string, patch: { name?: string; model?: string; apiKey?: string }): void;
  onTest(id: string): void;
  onDelete(id: string): void;
  onActive(id: string, on: boolean): void;
  onPrimary(id: string): void;
  /** -1 moves the profile up the list (earlier in the chain), 1 down. */
  onMove(id: string, by: -1 | 1): void;
}

export interface AddInput {
  presetId: string;
  /** Empty string when the user leaves it to the preset default. */
  model: string;
  /** Empty string when no key is entered (local Ollama). */
  apiKey: string;
}

/** Paint the "Add from preset" row (preset, model, API key) and wire it. */
export function renderAddRow(el: HTMLElement, onAdd: (input: AddInput) => void): void {
  const select = document.createElement("select");
  select.className = "preset";
  for (const c of PRESET_CHOICES) select.append(new Option(c.label, c.id));
  const model = document.createElement("input");
  model.className = "model";
  model.placeholder = "model (optional)";
  const key = document.createElement("input");
  key.className = "key";
  key.type = "password";
  key.placeholder = "API key";
  key.autocomplete = "off";
  const add = document.createElement("button");
  add.type = "button";
  add.className = "add";
  add.textContent = "Add";
  const notice = document.createElement("p");
  notice.className = "preset-notice muted";
  const sync = (): void => {
    const sub = select.value === "claude-subscription";
    notice.textContent = sub ? SUBSCRIPTION_NOTICE : "";
    notice.hidden = !sub;
    key.hidden = sub;
    if (sub) key.value = "";
  };
  select.addEventListener("change", sync);
  sync();
  add.addEventListener("click", () => {
    onAdd({ presetId: select.value, model: model.value.trim(), apiKey: key.hidden ? "" : key.value.trim() });
    key.value = ""; // the key does not linger in the page
  });
  el.replaceChildren(select, model, key, add, notice);
}

/** Paint one row per profile in chain order, each with move up/down buttons, an
 *  "active" checkbox, a primary radio (active profiles only), inline name/model/key
 *  edit, a Test button (with a result slot) and a Delete button. */
export function renderProfileList(el: HTMLElement, profiles: ProfileView[], cb: ProfileCallbacks): void {
  el.replaceChildren(
    ...profiles.map((p, i) => {
      const row = document.createElement("div");
      row.className = "profile";
      row.dataset.id = p.id;

      const button = (cls: string, text: string, label: string, onClick: () => void, disabled = false): HTMLButtonElement => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = cls;
        b.textContent = text;
        b.title = label;
        b.setAttribute("aria-label", label);
        b.disabled = disabled;
        b.addEventListener("click", onClick);
        return b;
      };
      const up = button("up", "\u2191", "Move up", () => cb.onMove(p.id, -1), i === 0);
      const down = button("down", "\u2193", "Move down", () => cb.onMove(p.id, 1), i === profiles.length - 1);

      const active = document.createElement("input");
      active.type = "checkbox";
      active.className = "active";
      active.checked = !!p.active;
      active.title = "Use in the next interview";
      active.setAttribute("aria-label", `Active: ${p.name}`);
      active.addEventListener("change", () => cb.onActive(p.id, active.checked));

      const primary = document.createElement("input");
      primary.type = "radio";
      primary.name = "profile-primary";
      primary.className = "primary";
      primary.checked = !!p.primary;
      primary.disabled = !p.active;
      primary.title = "Primary model";
      primary.setAttribute("aria-label", `Primary: ${p.name}`);
      primary.addEventListener("change", () => primary.checked && cb.onPrimary(p.id));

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
      key.hidden = p.type === "claude-subscription"; // signs in through the CLI, never a key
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
      paintCheck(result, p.check);

      const del = button("delete", "Delete", `Delete ${p.name}`, () => cb.onDelete(p.id));

      row.append(up, down, active, primary, name, type, model, key, test, result, del);
      return row;
    }),
  );
}

/** "checking…", a green "✓ checked" (TTFT in the tooltip) or the error text; empty before a check. */
function paintCheck(slot: HTMLElement, check: CheckView | undefined): void {
  slot.textContent = !check ? "" : check.state === "checking" ? "checking\u2026" : check.state === "ok" ? "\u2713 checked" : check.error;
  slot.title = check?.state === "ok" ? `${check.ttftMs} ms to first token` : "";
  if (check) slot.dataset.state = check.state;
}
