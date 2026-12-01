// Audio tab: pre-interview check (task 4.5) with live levels from main (task 11.8).
import { renderMeters, renderWarnings, silentWarnings, type ChannelState } from "../precheck-ui.js";

export const audioTab = {
  id: "audio",
  title: "Audio",
  mount(el: HTMLElement): void {
    const meters = document.createElement("div");
    meters.id = "precheck-meters";
    const warnings = document.createElement("ul");
    warnings.id = "precheck-warnings";
    el.replaceChildren(meters, warnings);
    const paint = (channels: ChannelState[]) => {
      renderMeters(meters, channels);
      renderWarnings(warnings, silentWarnings(channels));
    };
    // Level 0 until the first tick: nothing is captured yet.
    paint([
      { kind: "system", device: "default output", level: 0 },
      { kind: "mic", device: "default microphone", level: 0 },
    ]);
    window.app?.on("levels", paint);
    // Capture runs only while the tab is on screen: a hidden panel stops the recorders in main.
    new IntersectionObserver(([e]) => void window.app?.invoke("levels", e.isIntersecting)).observe(el);
  },
};
