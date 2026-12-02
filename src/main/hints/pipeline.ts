import type { Exchange, Turn } from "../../shared/llm";
import type { Language } from "../../shared/settings";
import type { RunResult } from "../llm/router";
import type { Timers } from "../llm/timers";
import type { LatencyLog } from "./latency";
import { assembleRequest, formatTurns, type InterviewContext } from "./prompt";
import { SpeculativeStarter } from "./speculative";
import { isFiller, parseMark, type Mark } from "./trigger";

// Hint pipeline in main (tasks 11.7, 11.8g): transcript turns -> Router -> token
// deltas for the overlay. The model keeps the whole conversation (`history`) and
// after every finished turn of either side (filler skipped) replies with a mark:
// HINT (new hint), ADD (supplement to the active hint), DONE (dim it) or NONE.
// The mark is held back, so it never flashes on screen. One request runs at a
// time; turns that finish meanwhile wait and go together after it (a remark
// never kills a running hint). The hotkey and the early start still cancel.

/** Main -> overlay "hint" event. A hint starts with its first delta; discard
 *  drops a partial hint (cancelled or replaced), error replaces nothing. */
export interface HintEvent {
  id: number;
  delta?: string;
  /** Profile that serves the hint; sent with the first delta. */
  source?: string;
  /** The delta is a supplement to hint `id`; the number is the supplement's own request id. */
  add?: number;
  /** The topic of hint `id` is closed: dim it. */
  closed?: true;
  done?: true;
  discard?: true;
  error?: string;
}

export interface PipelineOptions {
  router: { run(req: ReturnType<typeof assembleRequest>): Promise<RunResult> };
  timers: Timers;
  language: Language;
  context?: InterviewContext;
  latency?: LatencyLog;
  send(e: HintEvent): void;
  onTurn(t: Turn): void;
}

const SPECULATIVE_MS = 300; // design D5

const HOTKEY_NOTE = "(The candidate pressed the hint hotkey: reply HINT with a hint for the latest interviewer question.)";

interface Live {
  id: number;
  question: string;
  /** Turns this request covers: `sent` moves here when it succeeds. */
  upto: number;
  /** The open interviewer segment sent by the early start. */
  partial?: string;
  cancelled: boolean;
  abort?: () => void;
  mark?: Mark;
  /** Body length already sent to the overlay. */
  shown: number;
}

export class HintPipeline {
  private readonly turns: Turn[] = [];
  /** Requests and replies the model has seen, oldest first. */
  private readonly history: Exchange[] = [];
  /** Turns already in `history`. */
  private sent = 0;
  private readonly speculative: SpeculativeStarter;
  private live: Live | null = null;
  private seq = 0;
  /** Hint a supplement may extend: the newest HINT until DONE closes it. */
  private active: number | null = null;
  /** Interviewer text of the open segment (STT partial), for the early start. */
  private partial = "";
  /** Segment the early start asked for, while it runs or after it succeeded. */
  private early = "";

  constructor(private readonly o: PipelineOptions) {
    this.speculative = new SpeculativeStarter(o.timers, SPECULATIVE_MS, () => {
      if (this.live || !this.partial) return { cancel: () => {} }; // busy: the final turn queues
      const partial = this.partial;
      void this.request({ partial });
      const started = this.live;
      this.early = partial;
      return {
        cancel: () => {
          this.early = "";
          if (this.live === started) this.cancel();
        },
      };
    });
  }

  /** A finished turn (STT final, or the dev question input). */
  turn(t: Turn): void {
    this.turns.push(t);
    this.o.onTurn(t);
    if (t.role === "interviewer") {
      this.speculative.settle();
      const early = this.early;
      this.partial = this.early = "";
      // The early start already sent exactly this turn.
      if (early && early === t.text) {
        if (this.live?.partial === early) this.live.upto = this.turns.length;
        else this.sent = this.turns.length;
        return;
      }
    }
    if (!isFiller(t.text)) this.next();
  }

  /** VAD: the interviewer speaks again; an early start is dropped. */
  speech(): void {
    this.speculative.onSpeech();
  }

  /** VAD: the interviewer paused; partial is the open segment's text so far. */
  silence(partial: string): void {
    this.partial = partial;
    this.speculative.onSilence();
  }

  /** Hint hotkey: a hint for the latest interviewer turn now, in any state. */
  hotkey(): void {
    if (!this.partial && !this.turns.some((t) => t.role === "interviewer")) return;
    this.cancel();
    void this.request({ partial: this.partial || undefined, hotkey: true });
  }

  /** Drop the running request, if any (hotkey, interviewer resumes, stop interview). */
  cancel(): void {
    const l = this.live;
    if (!l) return;
    this.live = null;
    l.cancelled = true;
    l.abort?.();
    if (this.active === l.id) this.active = null;
    // shortcut: a cut supplement stays as far as it streamed; discard would drop its whole hint.
    if (l.mark !== "ADD") this.o.send({ id: l.id, discard: true });
  }

  /** Start a request for the waiting turns unless one runs (it calls back when done). */
  private next(): void {
    if (this.live) return;
    if (this.turns.slice(this.sent).some((t) => !isFiller(t.text))) void this.request({});
  }

  private async request(opts: { partial?: string; hotkey?: boolean }): Promise<void> {
    const fresh = this.turns.slice(this.sent);
    if (opts.partial) fresh.push({ role: "interviewer", text: opts.partial });
    const question = [formatTurns(fresh), opts.hotkey ? HOTKEY_NOTE : ""].filter(Boolean).join("\n\n");
    const live: Live = { id: ++this.seq, question, upto: this.turns.length, partial: opts.partial, cancelled: false, shown: 0 };
    this.live = live;
    this.o.latency?.speechEnded(String(live.id));
    let ok = false;
    try {
      // shortcut: a cancel before the first token cannot stop the router's wait; the request is aborted once it answers.
      const r = await this.o.router.run(assembleRequest(this.o.context ?? {}, this.o.language, [...this.history], question));
      live.abort = r.abort;
      if (live.cancelled) return r.abort();
      let text = "";
      for await (const chunk of r.stream) {
        if (live.cancelled) return;
        text += chunk;
        const m = parseMark(text);
        if (m) this.show(live, m.mark, m.body, r.source);
      }
      if (live.cancelled) return;
      const m = parseMark(text, true)!;
      this.show(live, m.mark, m.body, r.source);
      const dropped = m.mark === "ADD" && live.shown === 0 && m.body ? " (dropped: no active hint)" : "";
      console.info(`hint ${live.id} ${m.mark}${dropped} <- ${question.replace(/\n/g, " | ")}`);
      this.o.send({ id: live.id, done: true });
      this.history.push({ user: question, reply: text.trim() });
      this.sent = live.upto;
      ok = true;
    } catch (e) {
      if (live.cancelled) return;
      if (live.partial === this.early) this.early = ""; // the final turn must go to the model itself
      console.warn(`hint ${live.id} failed: ${(e as Error).message}`);
      this.o.send({ id: live.id, error: (e as Error).message });
    } finally {
      if (this.live === live) this.live = null;
      // After a failure the turns wait for the next one, so a lasting error cannot loop.
      if (ok) this.next();
    }
  }

  /** Apply the reply's mark once, then forward the new part of its body. */
  private show(live: Live, mark: Mark, body: string, source: string): void {
    if (!live.mark) {
      live.mark = mark;
      if (mark === "DONE" && this.active !== null) {
        this.o.send({ id: this.active, closed: true });
        this.active = null;
      }
    }
    const delta = body.slice(live.shown);
    if (!delta) return;
    if (live.mark === "HINT") {
      if (live.shown === 0) {
        this.active = live.id;
        this.first(live, { id: live.id, delta, source });
      } else this.o.send({ id: live.id, delta });
    } else if (live.mark === "ADD") {
      // A supplement only extends the current question's hint; a late one is dropped.
      if (this.active === null) return;
      this.first(live, { id: this.active, add: live.id, delta, ...(live.shown === 0 ? { source } : {}) });
    } else return; // DONE / NONE: anything after the mark is never shown
    live.shown = body.length;
  }

  private first(live: Live, e: HintEvent): void {
    if (live.shown === 0) {
      const ms = this.o.latency?.firstToken(String(live.id));
      if (ms !== undefined) console.info(`hint ${live.id} latency ${ms} ms (${e.source ?? ""})`);
    }
    this.o.send(e);
  }
}
