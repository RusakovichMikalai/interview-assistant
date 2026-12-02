// Overlay side of the hint stream (task 11.7): folds main's "hint" events into
// the current hint and the session history. Mirrors HintEvent of
// src/main/hints/pipeline.ts (restated: the renderer rootDir excludes src/main).
import type { HintRecord } from "./overlay.js";

export interface HintEvent {
  id: number;
  delta?: string;
  source?: string;
  /** The delta is a supplement to hint `id` (11.8g); the number is the supplement's request id. */
  add?: number;
  /** The topic of hint `id` is closed: dim it. */
  closed?: true;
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

/** Hints the window holds at once (11.8e): the 11th drops the oldest. */
export const FEED_SIZE = 10;

/** Prefix of supplement bullets (11.8g): "can add" under the hint they extend. */
export const ADD_MARK = "+ ";

interface Entry {
  id: number;
  ts: number;
  source: string;
  text: string;
  /** Supplements, each starting on a new line. */
  extra: string;
  /** Request id of the supplement streaming into `extra`. */
  addId?: number;
}

export class HintFeed {
  /** Last request failure; cleared by the next hint that shows. */
  error = "";
  /** Hint whose topic the model closed (11.8g); only the newest one matters for dimming. */
  closedId: number | null = null;
  private readonly entries: Entry[] = [];
  /** Id of the hint still streaming, the last entry. */
  private liveId: number | null = null;

  apply(e: HintEvent): void {
    if (e.error) {
      this.error = e.error;
      this.dropLive();
      return;
    }
    if (e.discard) {
      if (this.liveId === e.id) this.dropLive();
      return;
    }
    if (e.closed) this.closedId = e.id;
    if (e.delta !== undefined) {
      if (e.add !== undefined) {
        const h = this.entries.find((x) => x.id === e.id);
        if (!h) return;
        if (h.addId !== e.add) h.extra += "\n";
        h.addId = e.add;
        h.extra += e.delta;
      } else {
        if (this.liveId !== e.id) {
          this.liveId = e.id;
          this.entries.push({ id: e.id, ts: Date.now(), source: e.source ?? "", text: "", extra: "" });
        }
        this.entries.at(-1)!.text += e.delta;
      }
      this.error = "";
    }
    // A done without a live hint was a NONE, DONE or supplement reply: the previous hint stays.
    if (e.done && this.liveId === e.id) this.liveId = null;
  }

  /** Finished hints, oldest first. */
  get history(): HintRecord[] {
    return this.entries.filter((h) => h.id !== this.liveId).map((h) => ({ ts: h.ts, source: h.source, bullets: bullets(h) }));
  }

  /** Hints on screen (11.8e), oldest first: the finished ones plus the streaming one,
   *  at most FEED_SIZE; older hints leave the window but stay in history. */
  get feed(): string[][] {
    return this.entries.slice(-FEED_SIZE).map(bullets);
  }

  /** True when the newest hint's topic is closed. */
  get lastClosed(): boolean {
    return this.closedId !== null && this.closedId === this.entries.at(-1)?.id;
  }

  private dropLive(): void {
    if (this.liveId !== null && this.entries.at(-1)?.id === this.liveId) this.entries.pop();
    this.liveId = null;
  }
}

function bullets(h: Entry): string[] {
  return [...parseBullets(h.text), ...parseBullets(h.extra).map((b) => ADD_MARK + b)];
}
