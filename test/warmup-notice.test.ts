// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderWarmupNotice, WARMUP_TEXT } from "../src/renderer/warmup-notice";

// No buttons: the band keeps the mouse out (8.8), so warm-up runs on start (11.6).
describe("warm-up notice (6.15, 11.6)", () => {
  it("shows progress without a button while warming", () => {
    const el = document.createElement("div");
    renderWarmupNotice(el, "warming");
    expect(el.hidden).toBe(false);
    expect(el.textContent).toBe(WARMUP_TEXT.warming);
    expect(el.querySelector("button")).toBeNull();
  });

  it("says the session is warm after warm-up", () => {
    const el = document.createElement("div");
    renderWarmupNotice(el, "warming");
    renderWarmupNotice(el, "ready");
    expect(el.hidden).toBe(false);
    expect(el.textContent).toBe(WARMUP_TEXT.ready);
    expect(el.className).toBe("ready");
  });

  it("names the LLM before session ready", () => {
    const el = document.createElement("div");
    renderWarmupNotice(el, "ready", "Groq (llama-3.1-8b-instant)");
    expect(el.textContent).toBe("✓ Groq (llama-3.1-8b-instant): Session ready");
    expect(el.querySelector(".llm")!.textContent).toBe("Groq (llama-3.1-8b-instant): ");
    renderWarmupNotice(el, "warming", "DeepSeek");
    expect(el.textContent).toBe("DeepSeek: " + WARMUP_TEXT.warming);
  });

  it("tells how to retry a failed warm-up", () => {
    const el = document.createElement("div");
    renderWarmupNotice(el, "failed");
    expect(el.hidden).toBe(false);
    expect(el.textContent).toContain("hint hotkey");
    expect(el.querySelector("button")).toBeNull();
  });
});
