import { describe, expect, it } from "vitest";
import {
  claudeSubscriptionAdapter,
  subscriptionArgs,
  subscriptionEnv,
  SUBSCRIPTION_MODEL,
} from "../src/main/llm/adapters/claude-subscription";
import { AdapterError, LimitError, type LlmRequest } from "../src/shared/llm";
import { flush, spawner } from "./fake-claude";

const REQ: LlmRequest = { system: "s", question: "q?" };

// Real `claude -p` stream-json event shapes (captured in spike 1.4).
const assistantText = (text: string) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const textDelta = (text: string) => ({
  type: "stream_event",
  event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
});
const resultDone = () => ({ type: "result", subtype: "success", is_error: false, result: "ok" });

async function collect(tokens: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const t of tokens) out.push(t);
  return out;
}

describe("subscriptionArgs (6.3)", () => {
  it("forces the default non-thinking model by default", () => {
    const args = subscriptionArgs();
    expect(SUBSCRIPTION_MODEL).toBe("claude-sonnet-5-5");
    expect(args).toContain("--verbose"); // required for -p stream-json output
    const i = args.indexOf("--model");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(args[i + 1]).toBe(SUBSCRIPTION_MODEL);
  });
  it("overrides the model and appends extra args", () => {
    expect(subscriptionArgs("claude-haiku-5-5", ["--foo"])).toEqual(
      expect.arrayContaining(["--model", "claude-haiku-5-5", "--foo"]),
    );
  });
  it("streams partial messages (token deltas)", () => {
    expect(subscriptionArgs()).toContain("--include-partial-messages");
  });
  it("omits --model when the model is empty (CLI default)", () => {
    expect(subscriptionArgs("")).not.toContain("--model");
  });
});

describe("subscriptionEnv (6.3)", () => {
  it("drops ANTHROPIC_API_KEY and keeps the rest", () => {
    const env = subscriptionEnv({ ANTHROPIC_API_KEY: "secret", PATH: "/usr/bin", HOME: "/home/x" });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/home/x");
  });
});

describe("claude-subscription adapter (6.3)", () => {
  it("sends the full context once, then only new turns; an abort resends it (11.8g)", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    const text = (i: number) => JSON.parse(sp.children[0].writes[i]).message.content[0].text as string;
    const turn = async (req: LlmRequest) => {
      const s = a.start(req);
      await flush();
      sp.children[0].emit(resultDone());
      await collect(s.tokens);
    };
    await turn({ system: "SYS", prefix: "CV", history: [], question: "Interviewer: q1" });
    expect(text(0)).toContain("SYS");
    expect(text(0)).toContain("CV");
    const h1 = [{ user: "Interviewer: q1", reply: "NONE" }];
    await turn({ system: "SYS", prefix: "CV", history: h1, question: "Candidate: a1" });
    expect(text(1)).toBe("Candidate: a1");
    // Aborted turn: the process holds an unknown state, so the next one carries everything.
    const h2 = [...h1, { user: "Candidate: a1", reply: "NONE" }];
    a.start({ system: "SYS", history: h2, question: "Interviewer: q2" }).abort();
    await turn({ system: "SYS", history: h2, question: "Interviewer: q3" });
    expect(text(3)).toContain("SYS");
    expect(text(3)).toContain("Candidate: a1");
    expect(text(3)).toContain("Interviewer: q3");
  });

  it("streams text events of a warm turn and forwards the request", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    const s = a.start(REQ);
    await flush();
    sp.children[0].emit(assistantText("Hel"));
    sp.children[0].emit(assistantText("lo"));
    sp.children[0].emit(resultDone());
    expect(await collect(s.tokens)).toEqual(["Hel", "lo"]);
    expect(sp.count).toBe(1); // warm: one process
    const sent = JSON.parse(sp.children[0].writes[0]);
    expect(sent.message.content[0].text).toContain("q?");
  });

  it("streams deltas in order and drops the final whole message (6.14)", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    const s = a.start(REQ);
    await flush();
    sp.children[0].emit(textDelta("Hel"));
    sp.children[0].emit(textDelta("lo"));
    sp.children[0].emit(assistantText("Hello")); // the CLI repeats the full text at the end
    sp.children[0].emit(resultDone());
    expect(await collect(s.tokens)).toEqual(["Hel", "lo"]);
  });

  it("reuses the same warm process for a second turn", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });

    const s1 = a.start(REQ);
    await flush();
    sp.children[0].emit(assistantText("a"));
    sp.children[0].emit(resultDone());
    expect(await collect(s1.tokens)).toEqual(["a"]);

    const s2 = a.start(REQ);
    await flush();
    sp.children[0].emit(assistantText("b"));
    sp.children[0].emit(resultDone());
    expect(await collect(s2.tokens)).toEqual(["b"]);
    expect(sp.count).toBe(1);
  });

  it("ignores thinking-only and allowed rate-limit events, streams only text", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    const s = a.start(REQ);
    await flush();
    sp.children[0].emit({ type: "assistant", message: { content: [{ type: "thinking", thinking: "..." }] } });
    sp.children[0].emit({ type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: 1795796400 } });
    sp.children[0].emit(assistantText("hi"));
    sp.children[0].emit(resultDone());
    expect(await collect(s.tokens)).toEqual(["hi"]);
  });

  it("treats an allowed_warning rate-limit event as served, not a hard limit", async () => {
    // Regression: the real CLI emits status "allowed_warning" when a window
    // fills up but the turn still completes. It must not fail the turn.
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    const s = a.start(REQ);
    await flush();
    sp.children[0].emit({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", resetsAt: 1796032800 } });
    sp.children[0].emit(assistantText("hi"));
    sp.children[0].emit(resultDone());
    expect(await collect(s.tokens)).toEqual(["hi"]);
  });

  it("maps a rate_limit_event (status != allowed) to LimitError with ms resetAt", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    const s = a.start(REQ);
    await flush();
    sp.children[0].emit({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 42 } });
    await expect(collect(s.tokens)).rejects.toSatisfy(
      (e: unknown) => e instanceof LimitError && e.resetAt === 42000,
    );
  });

  it("surfaces allowed_warning as a non-fatal warned flag without ending the turn (6.12)", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    const s = a.start(REQ);
    await flush();
    expect(s.warned).toBe(false);
    sp.children[0].emit({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", resetsAt: 99 } });
    sp.children[0].emit(assistantText("still here"));
    sp.children[0].emit(resultDone());
    expect(await collect(s.tokens)).toEqual(["still here"]); // turn served, not aborted
    expect(s.warned).toBe(true);
  });

  it("detects a logged-out CLI and refuses the next turn without respawning", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    const s = a.start(REQ);
    await flush();
    sp.children[0].emit({ type: "result", is_error: true, result: "Please run /login to authenticate" });
    await expect(collect(s.tokens)).rejects.toBeInstanceOf(AdapterError);

    // Second turn short-circuits; no new process is spawned.
    const s2 = a.start(REQ);
    await expect(collect(s2.tokens)).rejects.toThrow(/not logged in/);
    expect(sp.count).toBe(1);
  });

  it("drops the synthetic assistant error line so it never reaches the hint (spike 1.4)", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    const s = a.start(REQ);
    await flush();
    // Captured live from a logged-out `claude -p` (CLI 2.1.332).
    const text = "Not logged in · Please run /login";
    sp.children[0].emit({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text }] }, error: "authentication_failed" });
    sp.children[0].emit({ type: "result", subtype: "success", is_error: true, result: text, api_error_status: null });
    const got: string[] = [];
    await expect((async () => { for await (const t of s.tokens) got.push(t); })()).rejects.toBeInstanceOf(AdapterError);
    expect(got).toEqual([]);
  });

  it("restarts the process after an unexpected exit", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    const s1 = a.start(REQ);
    await flush();
    sp.children[0].exit(); // crash mid-turn
    await expect(collect(s1.tokens)).rejects.toThrow(/exited/);
    await flush();
    expect(sp.count).toBe(2); // respawned warm

    const s2 = a.start(REQ);
    await flush();
    sp.children[1].emit(assistantText("back"));
    sp.children[1].emit(resultDone());
    expect(await collect(s2.tokens)).toEqual(["back"]);
  });
});

describe("claude-subscription warm-up (6.15)", () => {
  it("sends one ping turn, discards its reply, then reports warm", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    expect(a.warm).toBe(false);
    const w = a.warmUp();
    await flush();
    expect(sp.children[0].writes).toHaveLength(1);
    sp.children[0].emit(textDelta("ok"));
    sp.children[0].emit(resultDone());
    await w;
    expect(a.warm).toBe(true);
    await a.warmUp(); // already warm: no second ping
    expect(sp.children[0].writes).toHaveLength(1);
  });

  it("a hint started during warm-up waits and never receives ping text", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    const w = a.warmUp();
    const s = a.start(REQ);
    await flush();
    expect(sp.children[0].writes).toHaveLength(1); // hint not sent yet
    sp.children[0].emit(textDelta("ok"));
    sp.children[0].emit(resultDone());
    await w;
    await flush();
    expect(sp.children[0].writes).toHaveLength(2);
    expect(JSON.parse(sp.children[0].writes[1]).message.content[0].text).toContain("q?");
    sp.children[0].emit(textDelta("hint"));
    sp.children[0].emit(resultDone());
    expect(await collect(s.tokens)).toEqual(["hint"]);
  });

  it("rejects when the ping hits a login error", async () => {
    const sp = spawner();
    const a = claudeSubscriptionAdapter({ profileId: "sub", spawn: sp.spawn });
    const w = a.warmUp();
    await flush();
    sp.children[0].emit({ type: "result", is_error: true, result: "Not logged in · Please run /login" });
    await expect(w).rejects.toThrow(AdapterError);
    expect(a.warm).toBe(false);
  });
});
