import { AdapterError, LimitError, type LlmAdapter, type LlmRequest, type StreamSession } from "../../../shared/llm";

// `claude-subscription` adapter: a warm `claude -p` stream-json child process that
// bills the user's Claude subscription, never the API. The spawn env drops
// ANTHROPIC_API_KEY so the CLI cannot silently fall back to paid API billing
// (spec 6.3 "no silent API billing"). Turns are serial (one hint at a time), so
// a single process is reused warm and restarted if it crashes.
//
// Wire shapes captured in spike 1.4 (openspec .../spikes/1.4.md): input is one
// stream-json `user` message line; output is `assistant` messages (text in
// content items), a terminal `result` event, and proactive `rate_limit_event`s
// carrying `resetsAt` (epoch SECONDS) per window.
//
// The process keeps the conversation (11.8g): the first hint message carries the
// system text, prefix and the session history so far; later ones carry only the
// new question while the process holds exactly `req.history`. A respawn, an
// aborted or failed turn resends the whole context once.

/** Minimal child-process surface, injectable so tests use a fake CLI. */
export interface ChildProc {
  writeLine(line: string): void;
  /** One decoded output line (without the trailing newline) at a time. */
  lines: AsyncIterableIterator<string>;
  kill(): void;
}

/** `model` overrides the spawner's default model (the profile's model, task 11.5c). */
export type SpawnFn = (model?: string) => ChildProc;

export interface SubscriptionConfig {
  profileId: string;
  spawn: SpawnFn;
  /** Passed to the CLI as --model; undefined keeps the spawner's default. */
  model?: string;
  /** Max automatic respawns after an unexpected exit before giving up. */
  restartLimit?: number;
}

type Event =
  | { type: "text"; text: string }
  | { type: "limit"; resetAt?: number }
  | { type: "warning" }
  | { type: "delta"; text: string }
  | { type: "error"; message: string }
  | { type: "login_required" }
  | { type: "done" }
  | { type: "other" };

/** `full`: the process lacks the context, so send system, prefix and history too. */
function encodeRequest(req: LlmRequest, full: boolean): string {
  const context = full ? [req.prefix, req.system].filter(Boolean).join("\n\n") : "";
  const history = full ? (req.history ?? []).map((x) => `${x.user}\n\nYour reply: ${x.reply}`).join("\n\n") : "";
  const text = [context, history, req.question].filter(Boolean).join("\n\n");
  return JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
}

function decodeEvent(line: string): Event {
  let ev: {
    type?: string;
    message?: { content?: Array<{ type?: string; text?: string }> };
    event?: { delta?: { type?: string; text?: string } };
    rate_limit_info?: { status?: string; resetsAt?: number };
    error?: string;
    is_error?: boolean;
    result?: unknown;
    api_error_status?: unknown;
  };
  try {
    ev = JSON.parse(line);
  } catch {
    return { type: "other" };
  }
  switch (ev.type) {
    case "stream_event": {
      // --include-partial-messages: a token delta, streamed as the model writes.
      const d = ev.event?.delta;
      return d?.type === "text_delta" && d.text ? { type: "delta", text: d.text } : { type: "other" };
    }
    case "assistant": {
      // CLI-side errors arrive first as a synthetic message carrying `error`; the
      // `result` that follows reports them, so the text must not become a hint.
      if (ev.error) return { type: "other" };
      const text = (ev.message?.content ?? [])
        .filter((c) => c?.type === "text" && c.text)
        .map((c) => c.text)
        .join("");
      return text ? { type: "text", text } : { type: "other" };
    }
    case "rate_limit_event": {
      const info = ev.rate_limit_info;
      // `allowed` and `allowed_warning` both mean the request was served (a
      // warning just reports the window is filling up). Only a non-allowed
      // status (rejected/blocked/etc.) is a hard limit that kills the turn.
      if (info?.status && !info.status.startsWith("allowed")) {
        // resetsAt is epoch seconds; LimitError.resetAt is epoch ms.
        const resetAt = typeof info.resetsAt === "number" ? info.resetsAt * 1000 : undefined;
        return { type: "limit", resetAt };
      }
      // `allowed_warning` means the window is filling up: served now, but a
      // non-fatal signal for the router to bench the primary (spec 6.12).
      if (info?.status === "allowed_warning") return { type: "warning" };
      return { type: "other" };
    }
    case "result": {
      if (ev.is_error) {
        const msg = String(ev.result ?? ev.api_error_status ?? "subscription error");
        if (/login|logged in|authenticat|unauthor|credential/i.test(msg)) return { type: "login_required" };
        return { type: "error", message: msg };
      }
      return { type: "done" };
    }
    default:
      return { type: "other" };
  }
}

/** Single-producer / single-consumer queue feeding one turn's token stream. */
class TurnSink {
  /** Set when a non-fatal throttle warning arrived during this turn. */
  warned = false;
  /** Set once a delta arrived; the final whole `assistant` message then repeats it. */
  streamed = false;
  /** History length the process holds once this turn completes; undefined for a request without history. */
  after?: number;
  private q: Array<{ v: string } | { err: Error } | { done: true }> = [];
  private waiter: (() => void) | null = null;

  push(v: string): void {
    this.q.push({ v });
    this.wake();
  }
  fail(err: Error): void {
    this.q.push({ err });
    this.wake();
  }
  end(): void {
    this.q.push({ done: true });
    this.wake();
  }
  private wake(): void {
    const w = this.waiter;
    this.waiter = null;
    w?.();
  }
  async *stream(): AsyncGenerator<string> {
    for (;;) {
      while (this.q.length) {
        const it = this.q.shift()!;
        if ("done" in it) return;
        if ("err" in it) throw it.err;
        yield it.v;
      }
      await new Promise<void>((res) => (this.waiter = res));
    }
  }
}

class ClaudeSubscription implements LlmAdapter {
  readonly kind = "claude-subscription" as const;
  readonly profileId: string;
  private readonly spawn: SpawnFn;
  private readonly model?: string;
  private readonly restartLimit: number;
  private child: ChildProc | null = null;
  private active: TurnSink | null = null;
  private restarts = 0;
  /** Exchanges of the session history the process holds; -1 = unknown, send the full context. */
  private held = -1;
  private loggedOut = false;
  /** True once a turn completed on the current process (CLI start + cold API call paid). */
  private warmed = false;
  /** In-flight warm-up ping; hint turns wait for it so its events never reach a hint. */
  private warming: Promise<void> | null = null;

  constructor(cfg: SubscriptionConfig) {
    this.profileId = cfg.profileId;
    this.spawn = cfg.spawn;
    this.model = cfg.model;
    this.restartLimit = cfg.restartLimit ?? 3;
  }

  get warm(): boolean {
    return this.warmed;
  }

  /** Spawn the process and run one discarded ping turn, so the first real hint
   *  skips CLI start and the cold API call (design D7). Rejects if the ping fails. */
  warmUp(): Promise<void> {
    if (this.warmed) return Promise.resolve();
    if (!this.warming) {
      // Retry from the warm-up notice: the user may have logged in since, so start a fresh process.
      if (this.loggedOut) {
        this.loggedOut = false;
        this.dispose();
      }
      const s = this.send(WARMUP_REQUEST);
      this.warming = (async () => {
        for await (const _ of s.tokens) void _; // reply discarded
      })().finally(() => (this.warming = null));
    }
    return this.warming;
  }

  start(req: LlmRequest): StreamSession {
    if (this.loggedOut) return failSession(new AdapterError("claude CLI not logged in"));
    if (!this.warming) return this.send(req);
    // Defer behind the warm-up ping: one process serves one turn at a time.
    const sink = new TurnSink();
    let aborted = false;
    const begin = (): void => {
      if (aborted) sink.end();
      else this.send(req, sink);
    };
    void this.warming.then(begin, begin);
    return {
      tokens: sink.stream(),
      abort: () => {
        aborted = true;
        if (this.active === sink) this.active = null;
      },
      get warned() {
        return sink.warned;
      },
    };
  }

  /** Write one turn to the warm process; events stream into `sink`. */
  private send(req: LlmRequest, sink = new TurnSink()): StreamSession {
    if (this.loggedOut) {
      sink.fail(new AdapterError("claude CLI not logged in"));
    } else {
      try {
        this.ensureChild();
        this.active = sink;
        const n = req.history?.length;
        this.child!.writeLine(encodeRequest(req, n === undefined || this.held !== n));
        // Unknown until the turn completes: an abort or failure leaves a half turn in the process.
        this.held = -1;
        sink.after = n === undefined ? undefined : n + 1;
      } catch (e) {
        sink.fail(new AdapterError(`cannot start subscription process: ${(e as Error).message}`));
      }
    }
    return {
      tokens: sink.stream(),
      abort: () => {
        if (this.active === sink) this.active = null;
      },
      get warned() {
        return sink.warned;
      },
    };
  }

  /** Stop the warm process (e.g. on app quit). */
  dispose(): void {
    this.child?.kill();
    this.child = null;
    this.held = -1;
  }

  private ensureChild(): void {
    if (this.child) return;
    this.child = this.spawn(this.model);
    void this.pump(this.child);
  }

  private async pump(child: ChildProc): Promise<void> {
    try {
      for await (const line of child.lines) {
        const ev = decodeEvent(line);
        if (ev.type === "login_required") {
          this.loggedOut = true;
          this.active?.fail(new AdapterError("claude CLI not logged in"));
          this.active = null;
          continue;
        }
        if (!this.active) continue;
        switch (ev.type) {
          case "delta":
            this.active.streamed = true;
            this.active.push(ev.text);
            break;
          case "text":
            if (!this.active.streamed) this.active.push(ev.text);
            break;
          case "warning":
            // Served, but the primary is near its limit: flag the turn so the
            // router benches it afterwards. Does not end the stream.
            this.active.warned = true;
            break;
          case "limit": {
            const s = this.active;
            this.active = null;
            s.fail(new LimitError("subscription limit reached", ev.resetAt));
            break;
          }
          case "error": {
            const s = this.active;
            this.active = null;
            s.fail(new AdapterError(ev.message));
            break;
          }
          case "done": {
            const s = this.active;
            this.active = null;
            this.warmed = true;
            if (s.after !== undefined) this.held = s.after;
            s.end();
            break;
          }
          default:
            break;
        }
      }
    } catch (e) {
      this.active?.fail(new AdapterError(`subscription stream error: ${(e as Error).message}`));
      this.active = null;
    }
    // Stream ended: the process exited; a respawn starts cold.
    if (this.child === child) this.child = null;
    this.warmed = false;
    this.held = -1;
    if (this.active) {
      const s = this.active;
      this.active = null;
      s.fail(new AdapterError("subscription process exited mid-turn"));
      if (this.restarts < this.restartLimit) {
        this.restarts += 1;
        this.ensureChild(); // warm again for the next turn
      }
    }
  }
}

/** Tiny warm-up turn: short reply, minimal quota. */
const WARMUP_REQUEST: LlmRequest = { system: "", question: "Reply with one word: ok" };

export function claudeSubscriptionAdapter(
  cfg: SubscriptionConfig,
): LlmAdapter & { dispose(): void; warmUp(): Promise<void>; readonly warm: boolean } {
  return new ClaudeSubscription(cfg);
}

/** Spawn env with ANTHROPIC_API_KEY removed, so the CLI cannot bill the API. */
export function subscriptionEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.ANTHROPIC_API_KEY;
  return env;
}

// Force an explicit model on the subscription path. `claude -p` defaults to
// opus-5-5 with extended thinking (spike 1.4: TTFT p50 ~3160 ms) - far too slow
// for live hints. With thinking off, sonnet and haiku have the SAME warm TTFT
// (spike 1.4 re-run: p50 189 vs 194 ms, p90 604 vs 599 ms over 4 warm turns) -
// first-token latency is network/CLI bound, not model-bound. So the choice is
// quality vs subscription-quota burn, not speed: default to sonnet for better
// hint quality at equal latency; override to "claude-haiku-5-5" to conserve quota,
// or "" to let the CLI pick its default.
export const SUBSCRIPTION_MODEL = "claude-sonnet-5-5";

/** CLI args for a `-p` stream-json subscription turn, with the model forced. */
export function subscriptionArgs(model: string = SUBSCRIPTION_MODEL, extraArgs: string[] = []): string[] {
  // --verbose is required by the CLI for `-p` with stream-json output.
  // --include-partial-messages streams token deltas; without it the CLI emits the
  // whole message at completion, so first text waits for the full answer (~4 s).
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--include-partial-messages"];
  if (model) args.push("--model", model);
  return [...args, ...extraArgs];
}

/** Real spawn: a warm `claude -p` stream-json process, API key dropped from env. */
export function realClaudeSpawn(command = "claude", model = SUBSCRIPTION_MODEL, extraArgs: string[] = []): SpawnFn {
  return (m = model) => {
    // Lazy require keeps node:child_process out of the renderer/test import graph.
    const { spawn } = require("node:child_process") as typeof import("node:child_process");
    const { createInterface } = require("node:readline") as typeof import("node:readline");
    const child = spawn(command, subscriptionArgs(m, extraArgs), { env: subscriptionEnv(), stdio: ["pipe", "pipe", "inherit"] });
    const rl = createInterface({ input: child.stdout });
    return {
      writeLine: (line) => void child.stdin.write(line + "\n"),
      lines: rl[Symbol.asyncIterator]() as AsyncIterableIterator<string>,
      kill: () => void child.kill(),
    };
  };
}

function failSession(err: Error): StreamSession {
  return {
    tokens: (async function* () {
      throw err;
    })(),
    abort: () => {},
  };
}
