import { describe, expect, it } from "vitest";
import type { LlmRequest } from "../src/shared/llm";
import { ManualTimers } from "../src/main/llm/timers";
import { HintPipeline, type HintEvent } from "../src/main/hints/pipeline";

// A stream the test feeds by hand: push chunks, then end or fail it.
function manualStream() {
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  let failure: Error | null = null;
  const poke = () => {
    wake?.();
    wake = null;
  };
  return {
    push: (c: string) => (queue.push(c), poke()),
    end: () => ((ended = true), poke()),
    fail: (e: Error) => ((failure = e), poke()),
    async *iter(): AsyncIterable<string> {
      for (;;) {
        if (queue.length) yield queue.shift()!;
        else if (failure) throw failure;
        else if (ended) return;
        else await new Promise<void>((r) => (wake = r));
      }
    },
  };
}

function setup() {
  const timers = new ManualTimers();
  const events: HintEvent[] = [];
  const reqs: LlmRequest[] = [];
  const streams: ReturnType<typeof manualStream>[] = [];
  let aborts = 0;
  const p = new HintPipeline({
    router: {
      run: async (req) => {
        reqs.push(req);
        const s = manualStream();
        streams.push(s);
        return { source: "p1", primaryHealth: "OK", stream: s.iter(), abort: () => aborts++ };
      },
    },
    timers,
    language: "en",
    send: (e) => events.push(e),
    onTurn: () => {},
  });
  return { p, timers, events, reqs, streams, aborts: () => aborts };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("HintPipeline (11.7)", () => {
  it("streams deltas for a question turn, then done", async () => {
    const t = setup();
    t.p.turn({ role: "candidate", text: "hello" });
    t.p.turn({ role: "interviewer", text: "What is a closure?" });
    await tick();
    expect(t.reqs[0].question).toBe("What is a closure?");
    expect(t.reqs[0].turns).toEqual([{ role: "candidate", text: "hello" }]);
    t.streams[0].push("- a fn");
    t.streams[0].push(" with scope");
    t.streams[0].end();
    await tick();
    expect(t.events).toEqual([
      { id: 1, delta: "- a fn", source: "p1" },
      { id: 1, delta: " with scope" },
      { id: 1, done: true },
    ]);
  });

  it("holds back a NONE reply", async () => {
    const t = setup();
    t.p.turn({ role: "interviewer", text: "Why?" });
    await tick();
    t.streams[0].push("NO");
    t.streams[0].push("NE");
    t.streams[0].end();
    await tick();
    expect(t.events).toEqual([{ id: 1, done: true }]);
  });

  it("sends no request for a non-question turn; the hotkey asks for it", async () => {
    const t = setup();
    t.p.hotkey(); // nothing to ask yet
    t.p.turn({ role: "interviewer", text: "Let us start." });
    await tick();
    expect(t.reqs).toHaveLength(0);
    t.p.hotkey();
    await tick();
    expect(t.reqs[0].question).toBe("Let us start.");
  });

  it("a newer request discards the running one", async () => {
    const t = setup();
    t.p.turn({ role: "interviewer", text: "One?" });
    await tick();
    t.streams[0].push("- one");
    await tick();
    t.p.turn({ role: "interviewer", text: "Two?" });
    await tick();
    expect(t.aborts()).toBe(1);
    expect(t.events).toContainEqual({ id: 1, discard: true });
    t.streams[0].push("late");
    t.streams[0].end();
    await tick();
    expect(t.events.filter((e) => e.id === 1 && e.delta === "late")).toHaveLength(0);
  });

  it("early start after 300 ms of silence; speech discards it", async () => {
    const t = setup();
    t.p.silence("How does GC work?");
    t.timers.advance(299);
    await tick();
    expect(t.reqs).toHaveLength(0);
    t.timers.advance(1);
    await tick();
    expect(t.reqs).toHaveLength(1);
    t.p.speech();
    expect(t.aborts()).toBe(1);
    expect(t.events).toEqual([{ id: 1, discard: true }]);
  });

  it("a final turn equal to the early start keeps it", async () => {
    const t = setup();
    t.p.silence("How does GC work?");
    t.timers.advance(300);
    await tick();
    t.p.turn({ role: "interviewer", text: "How does GC work?" });
    await tick();
    expect(t.reqs).toHaveLength(1);
    expect(t.aborts()).toBe(0);
  });

  it("an error reaches the overlay", async () => {
    const t = setup();
    t.p.turn({ role: "interviewer", text: "Why?" });
    await tick();
    t.streams[0].fail(new Error("boom"));
    await tick();
    expect(t.events).toEqual([{ id: 1, error: "boom" }]);
  });
});
