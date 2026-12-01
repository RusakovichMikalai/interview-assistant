// Audio tab: pre-interview check (task 4.5); live levels arrive with capture IPC (11.8).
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
    // shortcut: placeholder channels at level 0 until capture IPC is wired (11.8). Zero is honest: nothing is captured yet.
    const channels: ChannelState[] = [
      { kind: "system", device: "default", level: 0 },
      { kind: "mic", device: "default", level: 0 },
    ];
    renderMeters(meters, channels);
    renderWarnings(warnings, silentWarnings(channels));
  },
};
