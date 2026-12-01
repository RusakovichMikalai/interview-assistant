// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderShareNotice } from "../src/renderer/share-notice";

describe("share IA-SHARE notice (8.6)", () => {
  it("tells which screen to share and which never to share, dismissible", () => {
    const el = document.createElement("div");
    el.hidden = true;
    renderShareNotice(el, { ok: true, share: "IA-SHARE", avoid: "HDMI-A-0" });
    expect(el.hidden).toBe(false);
    // Pickers show "Screen N", not the name, so the notice describes the preview (8.9).
    expect(el.textContent).toContain("WITHOUT the hint strip on top");
    expect(el.textContent).toContain('"IA-SHARE"');
    expect(el.textContent).toContain('Never share the screen with the hint strip on top ("HDMI-A-0")');
    el.querySelector("button")!.click();
    expect(el.hidden).toBe(true);
  });

  it("keeps a refusal visible and says the window is not hidden", () => {
    const el = document.createElement("div");
    renderShareNotice(el, { ok: false, message: "Pick the monitor under the camera in settings first." });
    expect(el.textContent).toContain("NOT hidden");
    expect(el.textContent).toContain("Pick the monitor");
    expect(el.querySelector("button")).toBeNull();
  });
});
