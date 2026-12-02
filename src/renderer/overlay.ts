// Hint overlay rendering (answer-hints spec, task 7.4). Pure DOM painters for the
// live panes - the role-labelled transcript and the hint feed - plus the session-delete control.
// Session data lives on disk in SessionStore (main); delete here only asks the
// main process to erase it. Types mirror shared/llm.ts and hints/sessions.ts
// (the renderer tsconfig keeps src/main and src/shared out of its rootDir, so they
// are restated here, not imported).

import { parseEdges, renderDiagram } from "./diagram.js";

export type Role ="interviewer" | "candidate";
export interface Turn {
  role: Role;
  text: string;
}
export interface HintRecord {
  ts: number;
  source: string;
  bullets: string[];
}

/** User-facing role labels in the transcript. Swap upstream for a localized set. */
export const ROLE_LABEL: Record<Role, string> = {
  interviewer: "Interviewer",
  candidate: "You",
};

/** Paint the current hint as bullets. Called on every token chunk, so the bullets
 *  accumulated so far - including a partial last one - appear as they stream in.
 *  Lines inside a ```diagram fence (11.8f; unclosed while streaming) become one
 *  item holding the drawn diagram. */
export function renderBullets(el: HTMLElement, bullets: string[]): void {
  const items: HTMLElement[] = [];
  let diagram: string[] | null = null;
  const flush = (): void => {
    const edges = parseEdges(diagram ?? []);
    if (edges.length) {
      const li = document.createElement("li");
      li.className = "diagram";
      li.append(renderDiagram(edges));
      items.push(li);
    }
    diagram = null;
  };
  for (const b of bullets) {
    if (b.startsWith("```")) {
      if (diagram) flush();
      else if (/^```\s*diagram/i.test(b)) diagram = [];
      continue;
    }
    if (diagram) {
      diagram.push(b);
      continue;
    }
    const li = document.createElement("li");
    li.textContent = b;
    items.push(li);
  }
  flush();
  el.replaceChildren(...items);
}

/** Paint the live transcript, each turn tagged with its speaker's role label. */
export function renderTranscript(el: HTMLElement, turns: Turn[]): void {
  el.replaceChildren(
    ...turns.map((t) => {
      const row = document.createElement("div");
      row.className = "turn";
      row.dataset.role = t.role;
      const label = document.createElement("span");
      label.className = "role";
      label.textContent = ROLE_LABEL[t.role];
      const text = document.createElement("span");
      text.className = "text";
      text.textContent = t.text;
      row.append(label, text);
      return row;
    }),
  );
}

/** Paint the hint feed (11.8e), oldest first, one bullet list per hint. */
export function renderFeed(el: HTMLElement, hints: string[][]): void {
  el.replaceChildren(
    ...hints.map((h) => {
      const ul = document.createElement("ul");
      ul.className = "hint";
      renderBullets(ul, h);
      return ul;
    }),
  );
}

/** Wire a delete control to erase the session. onDelete asks the main process to
 *  remove the session's transcript, hints and audio from disk (SessionStore.delete). */
export function bindDelete(button: HTMLElement, sessionId: string, onDelete: (id: string) => void): void {
  button.addEventListener("click", () => onDelete(sessionId));
}
