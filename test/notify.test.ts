// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALERT_MS, createNotifier } from "../src/renderer/notify";

const SHARE = { ok: true as const, share: "IA-SHARE", avoid: "HDMI-A-0" };

describe("notification window (8.13)", () => {
  afterEach(() => vi.useRealTimers());

  it("shows the share notice by default", () => {
    const el = document.createElement("div");
    createNotifier(el).setDefault(SHARE);
    expect(el.textContent).toContain("WITHOUT the hint strip on top");
    expect(el.dataset.level).toBeUndefined();
  });

  it("shows a message on a bright background for 5 s, then the share notice again", () => {
    vi.useFakeTimers();
    const el = document.createElement("div");
    const n = createNotifier(el);
    n.setDefault(SHARE);
    n.show({ text: "AI server does not answer", level: "error" });
    expect(el.textContent).toBe("AI server does not answer");
    expect(el.dataset.level).toBe("error");
    vi.advanceTimersByTime(ALERT_MS - 1);
    expect(el.textContent).toBe("AI server does not answer");
    vi.advanceTimersByTime(1);
    expect(el.textContent).toContain("WITHOUT the hint strip on top");
    expect(el.dataset.level).toBeUndefined();
  });

  it("a newer message replaces the shown one and restarts the 5 s", () => {
    vi.useFakeTimers();
    const el = document.createElement("div");
    const n = createNotifier(el);
    n.setDefault(SHARE);
    n.show({ text: "first" });
    vi.advanceTimersByTime(3000);
    n.show({ text: "second", level: "info" });
    vi.advanceTimersByTime(ALERT_MS - 1);
    expect(el.textContent).toBe("second");
    vi.advanceTimersByTime(1);
    expect(el.textContent).toContain("IA-SHARE");
  });

  it("a share notice that arrives during a message waits until it ends", () => {
    vi.useFakeTimers();
    const el = document.createElement("div");
    const n = createNotifier(el);
    n.show({ text: "early" });
    n.setDefault(SHARE);
    expect(el.textContent).toBe("early");
    expect(el.dataset.level).toBe("warning");
    vi.advanceTimersByTime(ALERT_MS);
    expect(el.textContent).toContain("IA-SHARE");
  });
});
