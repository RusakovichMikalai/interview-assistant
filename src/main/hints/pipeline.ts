import type { Turn } from "../../shared/llm";
import type { Language } from "../../shared/settings";
import type { RunResult } from "../llm/router";
import type { Timers } from "../llm/timers";
import type { LatencyLog } from "./latency";
import { assembleRequest, type InterviewContext } from "./prompt";
import { SpeculativeStarter } from "./speculative";
import { HintTrigger, isNone, type TriggerMode } from "./trigger";

// Hint pipeline in main (task 11.7): transcript turns -> HintTrigger /
// SpeculativeStarter -> Router -> token deltas for the overlay. One hint runs at
// a time; a newer request replaces the running one. A reply that is still a
// prefix of "NONE" is held back, so a NONE answer never flashes on screen and
// the previous hint stays (answer-hints spec "Not a question").

/** Main -> overlay "hint" event. A hint starts with its first delta; discard
 *  drops a partial hint (cancelled or replaced), error replaces nothing. */
export interface HintEvent {
  id: number;
  delta?: string;
  /** Profile that serves the hint; sent with the first delta. */
  source?: string;
  done?: true;
  discard?: true;
  error?: string;
}

export interface PipelineOptions {
  router: { run(req: ReturnType<typeof assembleRequest>): Promise<RunResult> };
  timers: Timers;
  language: Language;
  context?: InterviewContext;
  mode?: TriggerMode;
  latency?: LatencyLog;
  send(e: HintEvent): void;
  onTurn(t: Turn): void;
}

const SPECULATIVE_MS = 300; // design D5

interface Live {
  id: number;
  question: string;
  cancelled: boolean;
  abort?: () => void;
}

export class HintPipeline {
  private readonly turns: Turn[] = [];
  private readonly trigger: HintTrigger;
  private readonly speculative: SpeculativeStarter;
  private live: Live | null = null;
  private seq = 0;
  /** Interviewer text of the open segment (STT partial), for the early start. */
  private partial = "";
  /** Question the early start asked for the open segment, if it asked. */
  private early = "";

  constructor(private readonly o: PipelineOptions) {
    // shortcut: fixed questions-only mode (no setting yet); add a General-tab choice when users ask for it.
    this.trigger = new HintTrigger(o.mode ?? "questions-only", (_r, q) => this.request(q));
    this.speculative = new SpeculativeStarter(o.timers, SPECULATIVE_MS, () => {
      const before = this.live;
      this.trigger.interviewerTurnFinished(this.partial);
      const started = this.live;
      if (started === before) return { cancel: () => {} }; // the trigger did not ask
      this.early = this.partial;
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
    if (t.role !== "interviewer") return;
    this.speculative.settle();
    const early = this.early;
    this.partial = this.early = "";
    // The early start already asked exactly this; keep its hint.
    if (early === t.text) return;
    this.trigger.interviewerTurnFinished(t.text);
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

  /** Hint hotkey: a request for the latest interviewer turn, in any mode. */
  hotkey(): void {
    const last = this.partial || [...this.turns].reverse().find((t) => t.role === "interviewer")?.text;
    if (last) this.trigger.hotkey(last);
  }

  /** Drop the running hint, if any (newer request, stop interview). */
  cancel(): void {
    const l = this.live;
    if (!l) return;
    this.live = null;
    l.cancelled = true;
    l.abort?.();
    this.o.send({ id: l.id, discard: true });
  }

  private async request(question: string): Promise<void> {
    this.cancel();
    const live: Live = { id: ++this.seq, question, cancelled: false };
    this.live = live;
    const key = String(live.id);
    this.o.latency?.speechEnded(key);
    // The question is the latest turn when it came from a finished turn; context is what came before it.
    const prior = this.turns.at(-1)?.text === question ? this.turns.slice(0, -1) : this.turns;
    try {
      // shortcut: a cancel before the first token cannot stop the router's wait; the request is aborted once it answers.
      const r = await this.o.router.run(assembleRequest(this.o.context ?? {}, this.o.language, prior, question));
      live.abort = r.abort;
      if (live.cancelled) return r.abort();
      let text = "";
      let shown = false;
      for await (const chunk of r.stream) {
        if (live.cancelled) return;
        text += chunk;
        if (!shown && "NONE".startsWith(text.trim().toUpperCase())) continue;
        if (!shown) this.first(live, text, r.source);
        else this.o.send({ id: live.id, delta: chunk });
        shown = true;
      }
      if (live.cancelled) return;
      if (!shown && !isNone(text)) this.first(live, text, r.source);
      this.o.send({ id: live.id, done: true });
    } catch (e) {
      if (live.cancelled) return;
      console.warn(`hint ${live.id} failed: ${(e as Error).message}`);
      this.o.send({ id: live.id, error: (e as Error).message });
    } finally {
      if (this.live === live) this.live = null;
    }
  }

  private first(live: Live, text: string, source: string): void {
    const ms = this.o.latency?.firstToken(String(live.id));
    if (ms !== undefined) console.info(`hint ${live.id} latency ${ms} ms (${source})`);
    this.o.send({ id: live.id, delta: text, source });
  }
}
