// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  PRESET_CHOICES,
  renderAddRow,
  renderProfileList,
  SUBSCRIPTION_NOTICE,
  type ProfileView,
} from "../src/renderer/profiles-ui";

const profiles: ProfileView[] = [
  { id: "a", name: "Claude", type: "anthropic", model: "claude-haiku-5-5" },
  { id: "b", name: "Local", type: "openai-compatible", model: "llama3.1" },
];
const noop = { onActive() {}, onPrimary() {}, onMove() {} };

describe("profile CRUD UI (6.1)", () => {
  it("offers the preset choices in the add dropdown and reports the chosen preset + model", () => {
    const el = document.createElement("div");
    const onAdd = vi.fn();
    renderAddRow(el, onAdd);
    expect([...el.querySelectorAll("select.preset option")].map((o) => (o as HTMLOptionElement).value)).toEqual(
      PRESET_CHOICES.map((c) => c.id),
    );
    const select = el.querySelector("select.preset") as HTMLSelectElement;
    select.value = "deepseek";
    select.dispatchEvent(new Event("change"));
    (el.querySelector("input.model") as HTMLInputElement).value = "  deepseek-chat  ";
    const key = el.querySelector("input.key") as HTMLInputElement;
    expect(key.type).toBe("password");
    key.value = " sk-1 ";
    (el.querySelector("button.add") as HTMLButtonElement).click();
    // trimmed; the key field is cleared after Add
    expect(onAdd).toHaveBeenCalledWith({ presetId: "deepseek", model: "deepseek-chat", apiKey: "sk-1" });
    expect(key.value).toBe("");
  });

  it("paints a row per profile with its name, type and model", () => {
    const el = document.createElement("div");
    renderProfileList(el, profiles, { ...noop, onEdit() {}, onTest() {}, onDelete() {} });
    const rows = [...el.querySelectorAll(".profile")];
    expect(rows.map((r) => (r as HTMLElement).dataset.id)).toEqual(["a", "b"]);
    expect(rows.map((r) => (r.querySelector(".name") as HTMLInputElement).value)).toEqual(["Claude", "Local"]);
    expect(rows.map((r) => r.querySelector(".type")?.textContent)).toEqual(["anthropic", "openai-compatible"]);
    expect(rows.map((r) => (r.querySelector(".model") as HTMLInputElement).value)).toEqual([
      "claude-haiku-5-5",
      "llama3.1",
    ]);
  });

  it("sends a typed replacement key once and clears the field; empty sends nothing", () => {
    const el = document.createElement("div");
    const onEdit = vi.fn();
    renderProfileList(el, [{ ...profiles[0], hasKey: true }, profiles[1]], { ...noop, onEdit, onTest() {}, onDelete() {} });
    const [k1, k2] = [...el.querySelectorAll("input.key")] as HTMLInputElement[];
    expect([k1.type, k1.placeholder, k2.placeholder]).toEqual(["password", "key saved, type to replace", "API key"]);
    k1.value = " sk-2 ";
    k1.dispatchEvent(new Event("change"));
    expect(onEdit).toHaveBeenCalledWith("a", { apiKey: "sk-2" });
    expect(k1.value).toBe("");
    k2.dispatchEvent(new Event("change"));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("reports an inline name or model edit for the right profile", () => {
    const el = document.createElement("div");
    const onEdit = vi.fn();
    renderProfileList(el, profiles, { ...noop, onEdit, onTest() {}, onDelete() {} });
    const row = el.querySelector('.profile[data-id="b"]')!;
    const model = row.querySelector(".model") as HTMLInputElement;
    model.value = "qwen2.5";
    model.dispatchEvent(new Event("change"));
    expect(onEdit).toHaveBeenCalledWith("b", { model: "qwen2.5" });
    const name = row.querySelector(".name") as HTMLInputElement;
    name.value = "Ollama";
    name.dispatchEvent(new Event("change"));
    expect(onEdit).toHaveBeenCalledWith("b", { name: "Ollama" });
  });

  it("fires test and delete for the clicked profile", () => {
    const el = document.createElement("div");
    const onTest = vi.fn();
    const onDelete = vi.fn();
    renderProfileList(el, profiles, { ...noop, onEdit() {}, onTest, onDelete });
    (el.querySelector('.profile[data-id="a"] .test') as HTMLButtonElement).click();
    expect(onTest).toHaveBeenCalledWith("a");
    (el.querySelector('.profile[data-id="a"] .delete') as HTMLButtonElement).click();
    expect(onDelete).toHaveBeenCalledWith("a");
  });

  it("reports active, primary and moves; primary needs active, ends cannot move (11.5b)", () => {
    const el = document.createElement("div");
    const cb = { onEdit() {}, onTest() {}, onDelete() {}, onActive: vi.fn(), onPrimary: vi.fn(), onMove: vi.fn() };
    renderProfileList(el, [{ ...profiles[0], active: true, primary: true }, profiles[1]], cb);
    const [a, b] = [...el.querySelectorAll<HTMLElement>(".profile")];
    const q = <T extends HTMLElement>(row: HTMLElement, sel: string) => row.querySelector(sel) as T;

    expect([q<HTMLInputElement>(a, "input.active").checked, q<HTMLInputElement>(a, "input.primary").checked]).toEqual([true, true]);
    expect(q<HTMLInputElement>(b, "input.primary").disabled).toBe(true);
    expect([q<HTMLButtonElement>(a, "button.up").disabled, q<HTMLButtonElement>(b, "button.down").disabled]).toEqual([true, true]);

    const act = q<HTMLInputElement>(b, "input.active");
    act.checked = true;
    act.dispatchEvent(new Event("change"));
    expect(cb.onActive).toHaveBeenCalledWith("b", true);
    const prim = q<HTMLInputElement>(b, "input.primary");
    prim.disabled = false;
    prim.checked = true;
    prim.dispatchEvent(new Event("change"));
    expect(cb.onPrimary).toHaveBeenCalledWith("b");
    q<HTMLButtonElement>(b, "button.up").click();
    q<HTMLButtonElement>(a, "button.down").click();
    expect(cb.onMove.mock.calls).toEqual([["b", -1], ["a", 1]]);
  });

  it("shows checking, a green checked or the error text (11.5c)", () => {
    const el = document.createElement("div");
    const views: ProfileView[] = [
      { ...profiles[0], check: { state: "checking" } },
      { ...profiles[1], check: { state: "ok", ttftMs: 420 } },
      { id: "c", name: "Bad", type: "openai-compatible", model: "m", check: { state: "error", error: "401 unauthorized" } },
      { id: "d", name: "New", type: "openai-compatible", model: "m" },
    ];
    renderProfileList(el, views, { ...noop, onEdit() {}, onTest() {}, onDelete() {} });
    const slots = [...el.querySelectorAll<HTMLElement>(".result")];
    expect(slots.map((r) => r.textContent)).toEqual(["checking\u2026", "\u2713 checked", "401 unauthorized", ""]);
    expect(slots.map((r) => r.dataset.state)).toEqual(["checking", "ok", "error", undefined]);
    expect(slots[1].title).toBe("420 ms to first token");
  });

  it("marks the subscription owners-only and asks no key for it (11.5c)", () => {
    const el = document.createElement("div");
    const onAdd = vi.fn();
    renderAddRow(el, onAdd);
    const select = el.querySelector("select.preset") as HTMLSelectElement;
    const key = el.querySelector("input.key") as HTMLInputElement;
    const notice = el.querySelector(".preset-notice") as HTMLElement;
    expect(PRESET_CHOICES.filter((c) => c.id.startsWith("claude-")).map((c) => c.label)).toEqual([
      "Claude subscription", "Claude Haiku (API)", "Claude Sonnet (API)", "Claude Opus (API)",
    ]);
    select.value = "claude-subscription";
    select.dispatchEvent(new Event("change"));
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toBe(SUBSCRIPTION_NOTICE);
    expect(SUBSCRIPTION_NOTICE).toMatch(/Pro\/Max/);
    expect(key.hidden).toBe(true);
    (el.querySelector("button.add") as HTMLButtonElement).click();
    expect(onAdd).toHaveBeenCalledWith({ presetId: "claude-subscription", model: "", apiKey: "" });
    select.value = "deepseek";
    select.dispatchEvent(new Event("change"));
    expect([notice.hidden, key.hidden]).toEqual([true, false]);

    renderProfileList(el, [{ id: "s", name: "Sub", type: "claude-subscription", model: "" }], { ...noop, onEdit() {}, onTest() {}, onDelete() {} });
    expect(el.querySelector<HTMLInputElement>("input.key")!.hidden).toBe(true);
  });
});
