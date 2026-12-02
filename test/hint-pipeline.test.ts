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

// Feed a whole reply into stream i and let the pipeline consume it.
async function reply(t: ReturnType<typeof setup>, i: number, ...chunks: string[]) {
  await tick();
  for (const c of chunks) t.streams[i].push(c);
  t.streams[i].end();
  await tick();
  await tick();
}

describe("HintPipeline (11.7, 11.8g)", () => {
  it("streams a HINT without its mark, then done", async () => {
    const t = setup();
    t.p.turn({ role: "interviewer", text: "привет, ты знаешь что-нибудь об Ангуляр" });
    await reply(t, 0, "HI", "NT\n- a fn", " with scope");
    expect(t.reqs[0].question).toBe("Interviewer: привет, ты знаешь что-нибудь об Ангуляр");
    expect(t.reqs[0].history).toEqual([]);
    expect(t.events).toEqual([
      { id: 1, delta: "- a fn", source: "p1" },
      { id: 1, delta: " with scope" },
      { id: 1, done: true },
    ]);
  });

  it("holds back a NONE reply", async () => {
    const t = setup();
    t.p.turn({ role: "interviewer", text: "Why?" });
    await reply(t, 0, "NO", "NE");
    expect(t.events).toEqual([{ id: 1, done: true }]);
  });

  it("filler starts no request but goes to the model with the next turn", async () => {
    const t = setup();
    t.p.turn({ role: "interviewer", text: "угу" });
    await tick();
    expect(t.reqs).toHaveLength(0);
    t.p.turn({ role: "candidate", text: "я работал с React" });
    await tick();
    expect(t.reqs[0].question).toBe("Interviewer: угу\nCandidate: я работал с React");
  });

  it("sends the history and only the new turns; candidate turns ask too", async () => {
    const t = setup();
    t.p.turn({ role: "interviewer", text: "Q1?" });
    await reply(t, 0, "HINT\n- a");
    t.p.turn({ role: "candidate", text: "answer" });
    await tick();
    expect(t.reqs[1].question).toBe("Candidate: answer");
    expect(t.reqs[1].history).toEqual([{ user: "Interviewer: Q1?", reply: "HINT\n- a" }]);
  });

  it("queues turns during a running reply instead of cancelling it", async () => {
    const t = setup();
    t.p.turn({ role: "interviewer", text: "One?" });
    await tick();
    t.streams[0].push("HINT\n- one");
    await tick();
    t.p.turn({ role: "interviewer", text: "ну, в общих чертах" });
    t.p.turn({ role: "candidate", text: "ладно, расскажу" });
    await tick();
    expect(t.reqs).toHaveLength(1);
    expect(t.aborts()).toBe(0);
    await reply(t, 0, " more");
    expect(t.events.filter((e) => e.discard)).toHaveLength(0);
    expect(t.reqs).toHaveLength(2);
    expect(t.reqs[1].question).toBe("Interviewer: ну, в общих чертах\nCandidate: ладно, расскажу");
  });

  it("ADD extends the active hint; DONE closes it; a late ADD is dropped", async () => {
    const t = setup();
    t.p.turn({ role: "interviewer", text: "RxJS?" });
    await reply(t, 0, "HINT\n- streams");
    t.p.turn({ role: "candidate", text: "это потоки" });
    await reply(t, 1, "ADD\n- unsubscribe");
    expect(t.events).toContainEqual({ id: 1, add: 2, delta: "- unsubscribe", source: "p1" });
    t.p.turn({ role: "interviewer", text: "достаточно, переходим дальше" });
    await reply(t, 2, "DONE");
    expect(t.events).toContainEqual({ id: 1, closed: true });
    t.p.turn({ role: "candidate", text: "ещё скажу про операторы" });
    await reply(t, 3, "ADD\n- late");
    expect(t.events.filter((e) => e.delta === "- late")).toHaveLength(0);
  });

  it("a supplement is unlimited while its question is current", async () => {
    const t = setup();
    t.p.turn({ role: "interviewer", text: "Q?" });
    await reply(t, 0, "HINT\n- a");
    for (let i = 1; i <= 3; i++) {
      t.p.turn({ role: "candidate", text: `part ${i}` });
      await reply(t, i, `ADD\n- x${i}`);
    }
    expect(t.events.filter((e) => e.add !== undefined && e.id === 1)).toHaveLength(3);
  });

  it("a failed request leaves its turns for the next one and does not retry by itself", async () => {
    const t = setup();
    t.p.turn({ role: "interviewer", text: "Why?" });
    await tick();
    t.streams[0].fail(new Error("boom"));
    await tick();
    await tick();
    expect(t.events).toEqual([{ id: 1, error: "boom" }]);
    expect(t.reqs).toHaveLength(1);
    t.p.turn({ role: "interviewer", text: "Hello?" });
    await tick();
    expect(t.reqs[1].question).toBe("Interviewer: Why?\nInterviewer: Hello?");
  });

  it("the hotkey cancels the running reply and asks for a hint now", async () => {
    const t = setup();
    t.p.hotkey(); // nothing to ask yet
    expect(t.reqs).toHaveLength(0);
    t.p.turn({ role: "interviewer", text: "Let us start." });
    await tick();
    t.streams[0].push("HINT\n- x");
    await tick();
    t.p.hotkey();
    await tick();
    expect(t.aborts()).toBe(1);
    expect(t.events).toContainEqual({ id: 1, discard: true });
    expect(t.reqs[1].question).toContain("Interviewer: Let us start.");
    expect(t.reqs[1].question).toContain("hint hotkey");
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
    expect(t.reqs[0].question).toBe("Interviewer: How does GC work?");
    t.p.speech();
    expect(t.aborts()).toBe(1);
    expect(t.events).toEqual([{ id: 1, discard: true }]);
  });

  it("a final turn equal to the early start keeps it and is not sent twice", async () => {
    const t = setup();
    t.p.silence("How does GC work?");
    t.timers.advance(300);
    await tick();
    t.p.turn({ role: "interviewer", text: "How does GC work?" });
    await reply(t, 0, "HINT\n- gc");
    expect(t.reqs).toHaveLength(1);
    expect(t.aborts()).toBe(0);
    t.p.turn({ role: "candidate", text: "mark and sweep" });
    await tick();
    expect(t.reqs[1].question).toBe("Candidate: mark and sweep");
  });
});
