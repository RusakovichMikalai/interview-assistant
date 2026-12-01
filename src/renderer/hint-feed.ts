// Overlay side of the hint stream (task 11.7): folds main's "hint" events into
// the current hint and the session history. Mirrors HintEvent of
// src/main/hints/pipeline.ts (restated: the renderer rootDir excludes src/main).
import type { HintRecord } from "./overlay.js";

export interface HintEvent {
  id: number;
  delta?: string;
  source?: string;
  done?: true;
  discard?: true;
  error?: string;
}

const BULLET = /^\s*(?:[-*•]|\d+[.)])\s*/;

/** Model reply -> bullets: one per line, list markers stripped, blank lines dropped. */
export function parseBullets(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.replace(BULLET, "").trim())
    .filter(Boolean);
}

export class HintFeed {
  /** Finished hints, oldest first. */
  readonly history: HintRecord[] = [];
  /** Last request failure; cleared by the next hint that shows. */
  error = "";
  private live: { id: number; text: string; source: string } | null = null;

  apply(e: HintEvent): void {
    if (e.error) {
      this.error = e.error;
      this.live = null;
      return;
    }
    if (e.discard) {
      if (this.live?.id === e.id) this.live = null;
      return;
    }
    if (e.delta !== undefined) {
      if (this.live?.id !== e.id) this.live = { id: e.id, text: "", source: e.source ?? "" };
      this.live.text += e.delta;
      this.error = "";
    }
    // A done without a live hint was a NONE reply: the previous hint stays.
    if (e.done && this.live?.id === e.id) {
      this.history.push({ ts: Date.now(), source: this.live.source, bullets: parseBullets(this.live.text) });
      this.live = null;
    }
  }

  /** Bullets on screen: the streaming hint, else the last finished one. */
  get current(): string[] {
    if (this.live) return parseBullets(this.live.text);
    return this.history.at(-1)?.bullets ?? [];
  }

  /** History below the current hint (the last finished one is on top while nothing streams). */
  get earlier(): HintRecord[] {
    return this.live ? this.history : this.history.slice(0, -1);
  }
}
