// General tab: usage mode and language, saved through main (rejected in Interview).
import type { GeneralSettings } from "../bridge.js";

const MODES: [GeneralSettings["mode"], string][] = [
  ["all-in-one", "All-in-one"],
  ["host", "Host"],
  ["viewer", "Viewer"],
  ["viewer-solo", "Viewer solo"],
];
const LANGS: [GeneralSettings["language"], string][] = [
  ["ru", "Russian"],
  ["en", "English"],
];

function select(name: string, label: string, options: [string, string][]): [HTMLLabelElement, HTMLSelectElement] {
  const s = document.createElement("select");
  s.name = name;
  s.append(...options.map(([value, text]) => new Option(text, value)));
  const l = document.createElement("label");
  l.append(`${label} `, s);
  return [l, s];
}

export const generalTab = {
  id: "general",
  title: "General",
  mount(el: HTMLElement): void {
    const [modeLabel, mode] = select("mode", "Usage mode", MODES);
    const [langLabel, language] = select("language", "Language", LANGS);
    const save = document.createElement("button");
    save.type = "button";
    save.className = "save";
    save.textContent = "Save";
    const status = document.createElement("span");
    status.className = "save-status muted";
    status.setAttribute("role", "status");
    el.replaceChildren(modeLabel, langLabel, save, status);

    const show = (s: GeneralSettings): void => {
      mode.value = s.mode;
      language.value = s.language;
    };
    void window.app?.invoke("settings-get").then(show);
    save.addEventListener("click", () => {
      const patch = { mode: mode.value, language: language.value } as GeneralSettings;
      window.app?.invoke("settings-save", patch).then(
        (s) => {
          show(s);
          status.textContent = "Saved.";
        },
        (e: Error) => (status.textContent = `Not saved: ${e.message}`),
      );
    });
  },
};
