import {
  AdapterError,
  LimitError,
  type Health,
  type LlmAdapter,
  type LlmRequest,
  type StreamSession,
} from "../../shared/llm";
import type { Timers } from "./timers";

// LLM router: health tracking and sequential sticky failover along one ordered
// chain. See design D6 and the llm-routing spec. Pure logic; all I/O is behind
// the injected adapters and timers.

export interface RouterOptions {
  chain: LlmAdapter[]; // [primary, backup, ...] in list order, length >= 1
  timers: Timers;
  limitedDefaultMs?: number; // LIMITED window when no reset time is given
  downCooldownMs?: number; // DOWN deprioritization before background retry
  slowThresholdMs?: number; // TTFT above this benches the profile after the turn
  abortThresholdMs?: number; // no first token by this -> same-turn failover
}

export interface RunResult {
  /** Profile id that produced the shown hint. */
  source: string;
  /** Health of the configured primary at dispatch time (for the overlay). */
  primaryHealth: Health;
  stream: AsyncIterable<string>;
}

interface HState {
  limitedUntil: number;
  slowUntil: number;
  downUntil: number;
}

type First =
  | { kind: "token"; chunk: string }
  | { kind: "error"; err: Error };

const RANK: Record<Health, number> = { OK: 0, SLOW: 1, LIMITED: 2, DOWN: 3 };

export class Router {
  private readonly o: Required<RouterOptions>;
  private readonly state = new Map<string, HState>();
  /** Profiles benched by a trigger; sink to the back of the chain until the
   *  process restarts (spec "Sequential failover along the chain"). */
  private readonly benched = new Set<string>();
  private lastHead: string;
  /** Called when the profile that takes the next turn changes (failover); the overlay names it. */
  onHeadChange?: (profileId: string) => void;

  constructor(options: RouterOptions) {
    this.o = {
      limitedDefaultMs: 15 * 60_000,
      downCooldownMs: 30_000,
      slowThresholdMs: 5_000,
      abortThresholdMs: 10_000,
      ...options,
    };
    if (this.o.chain.length < 1) throw new Error("the chain needs a primary profile");
    this.lastHead = this.o.chain[0].profileId;
  }

  /** Profile that takes the next turn: the head of the health-sorted chain. */
  head(): string {
    return this.activeOrder()[0].profileId;
  }

  /** Bench a profile that failed outside a turn (the start check, task 11.6). */
  bench(profileId: string, err: Error): void {
    this.markError(profileId, err);
    this.benched.add(profileId);
    this.headMaybeChanged();
  }

  /** Profile ids in configured order (diagnostics and tests). */
  chainProfileIds(): string[] {
    return this.o.chain.map((a) => a.profileId);
  }

  /** Chain adapters in configured order (session warm-up and dispose, task 11.6). */
  adapters(): readonly LlmAdapter[] {
    return this.o.chain;
  }

  health(profileId: string): Health {
    const s = this.st(profileId);
    const now = this.o.timers.now();
    if (s.downUntil > now) return "DOWN";
    if (s.limitedUntil > now) return "LIMITED";
    if (s.slowUntil > now) return "SLOW";
    return "OK";
  }

  /** Refuse to start when a subscription primary has no backup. */
  assertStartable(): void {
    if (this.o.chain[0].kind === "claude-subscription" && this.o.chain.length < 2) {
      throw new Error("subscription primary requires a backup profile");
    }
  }

  async run(req: LlmRequest): Promise<RunResult> {
    this.assertStartable();
    const primaryHealth = this.health(this.o.chain[0].profileId);
    const winner = await this.execute(this.activeOrder(), req);
    return { source: winner.source, primaryHealth, stream: winner.stream };
  }

  // --- internals ---

  private st(id: string): HState {
    let s = this.state.get(id);
    if (!s) {
      s = { limitedUntil: 0, slowUntil: 0, downUntil: 0 };
      this.state.set(id, s);
    }
    return s;
  }

  /** Stable health sort: OK before SLOW before LIMITED/DOWN, chain order among
   *  equals. A benched profile sinks below every non-benched one. */
  private activeOrder(): LlmAdapter[] {
    const rank = (id: string): number => (this.benched.has(id) ? 99 : RANK[this.health(id)]);
    return this.o.chain
      .map((a, i) => ({ a, i, rank: rank(a.profileId) }))
      .sort((x, y) => x.rank - y.rank || x.i - y.i)
      .map((e) => e.a);
  }

  private markError(id: string, err: Error): void {
    const s = this.st(id);
    const now = this.o.timers.now();
    if (err instanceof LimitError) {
      s.limitedUntil = err.resetAt ?? now + this.o.limitedDefaultMs;
    } else {
      s.downUntil = now + this.o.downCooldownMs; // restored by background retry after cooldown
    }
  }

  // Sequential, no hedging. The head keeps the current turn when it answers in
  // time; a trigger (error, no token by the abort threshold, a warning, or TTFT
  // over the slow threshold) benches it for the rest of the session, so the
  // next turn starts on the next profile in list order.
  private async execute(
    order: LlmAdapter[],
    req: LlmRequest,
  ): Promise<{ source: string; stream: AsyncIterable<string> }> {
    if (order.length === 0) throw new AdapterError("no available profile");
    const head = order[0];
    const t0 = this.o.timers.now();
    const session = head.start(req);
    const first = pullFirst(session);
    const timer = this.o.timers.sleep(this.o.abortThresholdMs);

    const raced = await Promise.race([
      first.then((f) => ({ t: "first" as const, f })),
      timer.promise.then(() => ({ t: "timeout" as const })),
    ]);

    if (raced.t === "first") {
      timer.cancel();
      if (raced.f.kind === "token") {
        const ttft = this.o.timers.now() - t0;
        return {
          source: head.profileId,
          stream: this.streamThenBench(head.profileId, raced.f.chunk, session, ttft),
        };
      }
      // Error before the abort threshold: same-turn failover, bench the head.
      this.bench(head.profileId, raced.f.err);
      return this.execute(order.slice(1), req);
    }

    // No token by the abort threshold: drop it, bench it, fail over same-turn.
    session.abort();
    this.bench(head.profileId, new AdapterError("no first token within abort threshold"));
    return this.execute(order.slice(1), req);
  }

  /** Stream the head's answer, then bench it if a warning was seen or the first
   *  token was slower than the slow threshold. Benching after the stream also
   *  catches a warning that arrives mid-answer. */
  private async *streamThenBench(
    id: string,
    first: string,
    session: StreamSession,
    ttft: number,
  ): AsyncIterable<string> {
    yield first;
    for await (const c of session.tokens) yield c;
    if (ttft > this.o.slowThresholdMs) this.st(id).slowUntil = Infinity; // SLOW for the session, like the bench
    if (ttft > this.o.slowThresholdMs || session.warned) this.benched.add(id);
    this.headMaybeChanged();
  }

  // shortcut: a LIMITED/DOWN window that expires by time is noticed only at the next bench or turn end.
  private headMaybeChanged(): void {
    const h = this.head();
    if (h === this.lastHead) return;
    this.lastHead = h;
    this.onHeadChange?.(h);
  }
}

async function pullFirst(s: StreamSession): Promise<First> {
  try {
    const r = await s.tokens.next();
    if (r.done) return { kind: "error", err: new AdapterError("empty stream") };
    return { kind: "token", chunk: r.value };
  } catch (e) {
    return { kind: "error", err: e as Error };
  }
}
