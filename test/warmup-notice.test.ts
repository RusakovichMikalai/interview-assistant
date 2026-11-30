// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { renderWarmupNotice, WARMUP_TEXT } from "../src/renderer/warmup-notice";

describe("warm-up notice (6.15)", () => {
  it("shows the notice with a warm-up action before warm-up", () => {
    const el = document.createElement("div");
    const onWarm = vi.fn();
    renderWarmupNotice(el, "cold", onWarm);
    expect(el.hidden).toBe(false);
    expect(el.textContent).toContain(WARMUP_TEXT.cold);
    el.querySelector("button")!.click();
    expect(onWarm).toHaveBeenCalledOnce();
  });

  it("shows progress without a button while warming", () => {
    const el = document.createElement("div");
    renderWarmupNotice(el, "warming", vi.fn());
    expect(el.textContent).toContain(WARMUP_TEXT.warming);
    expect(el.querySelector("button")).toBeNull();
  });

  it("hides after warm-up", () => {
    const el = document.createElement("div");
    renderWarmupNotice(el, "cold", vi.fn());
    renderWarmupNotice(el, "ready", vi.fn());
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
  });

  it("keeps a retry action after a failed warm-up", () => {
    const el = document.createElement("div");
    const onWarm = vi.fn();
    renderWarmupNotice(el, "failed", onWarm);
    expect(el.hidden).toBe(false);
    el.querySelector("button")!.click();
    expect(onWarm).toHaveBeenCalledOnce();
  });
});
