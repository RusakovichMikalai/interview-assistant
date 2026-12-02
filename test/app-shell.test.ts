// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { AppShell } from "../src/main/app-state";
import { TABS, buildTabs, type Tab } from "../src/renderer/tabs/index";
import { hotkeysTab } from "../src/renderer/tabs/hotkeys";
import { DEFAULT_BINDINGS, HOTKEY_ACTIONS } from "../src/main/invisibility/hotkeys";

// Task 11.10: app states in main and the tab registry of the Settings window.
describe("settings lock", () => {
  it("runs a settings call in Settings and rejects it in Interview before it saves", () => {
    const shell = new AppShell();
    const save = vi.fn((v: number) => v * 2);
    const guarded = shell.lockedInInterview(save);
    expect(guarded(2)).toBe(4);
    shell.state = "interview";
    expect(() => guarded(3)).toThrow(/locked during an interview/);
    expect(save).toHaveBeenCalledTimes(1);
    shell.state = "settings";
    expect(guarded(5)).toBe(10);
  });
});

describe("tab registry", () => {
  const els = () => [document.createElement("nav"), document.createElement("div")] as const;

  it("puts the Interview tab first, then LLM, Audio, General and Hotkeys", () => {
    expect(TABS.map((t) => t.id)).toEqual(["interview", "llm", "audio", "general", "hotkeys"]);
  });

  it("lists every hotkey action with its key and an explanation (11.10a)", async () => {
    const el = document.createElement("div");
    window.app = { invoke: vi.fn(async () => DEFAULT_BINDINGS) } as unknown as typeof window.app;
    hotkeysTab.mount(el);
    await vi.waitFor(() => expect(el.querySelectorAll("tbody tr").length).toBe(HOTKEY_ACTIONS.length));
    const rows = [...el.querySelectorAll<HTMLTableRowElement>("tbody tr")].map((r) => [...r.cells].map((c) => c.textContent));
    expect(rows[0][0]).toMatch(/^(Ctrl|Cmd)\+Shift\+Space$/);
    // Every action has its own explanation, not the raw action id fallback.
    rows.forEach(([, what], i) => expect(what).not.toBe(Object.keys(DEFAULT_BINDINGS)[i]));
    window.app = undefined as unknown as typeof window.app;
  });

  it("builds one tab and panel per entry, opens the first and mounts others on first open", () => {
    const [bar, panels] = els();
    const mounts = { a: vi.fn(), b: vi.fn() };
    const tabs: Tab[] = [
      { id: "a", title: "A", mount: mounts.a },
      { id: "b", title: "B", mount: mounts.b },
    ];
    buildTabs(bar, panels, tabs);
    expect([...bar.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["A", "B"]);
    expect(mounts.a).toHaveBeenCalledTimes(1);
    expect(mounts.b).not.toHaveBeenCalled();
    const [pa, pb] = panels.querySelectorAll("section");
    expect([pa.hidden, pb.hidden]).toEqual([false, true]);

    (bar.querySelector('[data-tab="b"]') as HTMLButtonElement).click();
    (bar.querySelector('[data-tab="a"]') as HTMLButtonElement).click();
    (bar.querySelector('[data-tab="b"]') as HTMLButtonElement).click();
    expect(mounts.b).toHaveBeenCalledTimes(1);
    expect(mounts.a).toHaveBeenCalledTimes(1);
    expect([pa.hidden, pb.hidden]).toEqual([true, false]);
    expect(bar.querySelector('[data-tab="b"]')!.getAttribute("aria-selected")).toBe("true");
  });

  it("shows an added registry entry after the Interview tab", () => {
    const [bar, panels] = els();
    buildTabs(bar, panels, [...TABS, { id: "extra", title: "Extra", mount: () => {} }]);
    const ids = [...bar.querySelectorAll("button")].map((b) => b.dataset.tab);
    expect(ids[0]).toBe("interview");
    expect(ids.at(-1)).toBe("extra");
    expect(panels.querySelector('[data-tab="interview"] button.start')?.textContent).toBe("Start interview");
  });
});
