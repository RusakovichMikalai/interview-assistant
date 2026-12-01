// Audio tab: pre-interview check (task 4.5) with live levels from main (task 11.8)
// and the mic source choice (task 11.8b).
import type { MicList } from "../bridge.js";
import { renderMeters, renderWarnings, silentWarnings, type ChannelState } from "../precheck-ui.js";

const DEFAULT = "";

export const audioTab = {
  id: "audio",
  title: "Audio",
  mount(el: HTMLElement): void {
    const mic = document.createElement("select");
    mic.name = "mic";
    const micLabel = document.createElement("label");
    micLabel.append("Microphone ", mic);
    const notice = document.createElement("p");
    notice.className = "muted";
    notice.setAttribute("role", "status");
    const meters = document.createElement("div");
    meters.id = "precheck-meters";
    const warnings = document.createElement("ul");
    warnings.id = "precheck-warnings";
    el.replaceChildren(micLabel, notice, meters, warnings);

    const showMics = (list: MicList): void => {
      mic.replaceChildren(
        new Option("System default", DEFAULT),
        ...list.inputs.map((i) => new Option(i.label, i.name)),
      );
      mic.value = list.missing ? DEFAULT : (list.selected ?? DEFAULT);
      notice.textContent = list.missing ? `Saved microphone "${list.missing}" is not connected; using the system default.` : "";
    };
    const fail = (e: Error): void => void (notice.textContent = `Microphone not changed: ${e.message}`);
    // Refresh on focus too: a headset plugged in after mount shows up without reopening the tab.
    const refresh = (): void => void window.app?.invoke("mic-list").then(showMics, fail);
    refresh();
    mic.addEventListener("focus", refresh);
    mic.addEventListener("change", () => {
      window.app?.invoke("mic-select", mic.value || null).then(showMics, fail);
    });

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
