import { describe, expect, it, vi } from "vitest";
import { assembleRequest, buildPrefix, formatTurns, systemPrompt } from "../src/main/hints/prompt";
import { isFiller, parseMark } from "../src/main/hints/trigger";
import { SpeculativeStarter, type Cancelable } from "../src/main/hints/speculative";
import { LatencyLog } from "../src/main/hints/latency";
import { ManualTimers } from "../src/main/llm/timers";
import type { Turn } from "../src/shared/llm";

// --- 7.1 prompt assembly ---

describe("prompt assembly (7.1)", () => {
  it("includes the CV project in the cached prefix", () => {
    const prefix = buildPrefix({ cv: "Built a payments service called Orbit", vacancy: "Backend role" });
    expect(prefix).toContain("Orbit");
    expect(prefix).toContain("# Candidate CV");
    expect(prefix).toContain("# Vacancy");
  });

  it("omits the prefix when no context is loaded", () => {
    const req = assembleRequest({}, "en", [], "tell me about yourself");
    expect(req.prefix).toBeUndefined();
    expect(req.question).toBe("tell me about yourself");
  });

  it("sends the whole history, the language and the action marks (11.8g)", () => {
    const history = Array.from({ length: 15 }, (_, i) => ({ user: `Interviewer: q${i}`, reply: "NONE" }));
    const req = assembleRequest({ cv: "x" }, "ru", history, "Interviewer: q15");
    expect(req.history).toHaveLength(15);
    expect(req.prefix).toContain("x");
    expect(systemPrompt("ru")).toMatch(/Russian/);
    for (const m of ["HINT", "ADD", "DONE", "NONE"]) expect(req.system).toContain(m);
  });

  it("labels the new turns by role", () => {
    const turns: Turn[] = [
      { role: "interviewer", text: "привет" },
      { role: "candidate", text: "привет" },
    ];
    expect(formatTurns(turns)).toBe("Interviewer: привет\nCandidate: привет");
  });
});

// --- 7.2 trigger modes + NONE ---

describe("band does not change the hint (8.7)", () => {
  it("builds the request from context, language and turns only, with the normal bullet format", () => {
    // No band input exists: arity guards against a band-specific (shortened) variant creeping in.
    expect(assembleRequest.length).toBe(4);
    expect(systemPrompt.length).toBe(1);
    expect(assembleRequest({}, "en", [], "Why us?").system).toBe(systemPrompt("en"));
    expect(systemPrompt("en")).toContain("3 to 5 short bullet points");
  });
});

describe("action marks and filler (11.8g)", () => {
  it("holds the stream while it may still be a mark", () => {
    expect(parseMark("")).toBeNull();
    expect(parseMark("HI")).toBeNull();
    expect(parseMark("A")).toBeNull();
    expect(parseMark("NONE")).toBeNull();
    expect(parseMark("NONE", true)).toEqual({ mark: "NONE", body: "" });
    expect(parseMark("", true)).toEqual({ mark: "NONE", body: "" });
  });

  it("reads the mark and strips it from the body", () => {
    expect(parseMark("HINT\n- a")).toEqual({ mark: "HINT", body: "- a" });
    expect(parseMark("ADD: - b")).toEqual({ mark: "ADD", body: "- b" });
    expect(parseMark("DONE\n")).toEqual({ mark: "DONE", body: "" });
  });

  it("a reply without a mark is a hint", () => {
    expect(parseMark("- a closure")).toEqual({ mark: "HINT", body: "- a closure" });
    expect(parseMark("A closure is")).toEqual({ mark: "HINT", body: "A closure is" });
    expect(parseMark("HINTS are", true)).toEqual({ mark: "HINT", body: "HINTS are" });
  });

  it("skips only pure filler", () => {
    expect(isFiller("Угу.")).toBe(true);
    expect(isFiller("так, хорошо")).toBe(true);
    expect(isFiller("ok")).toBe(true);
    expect(isFiller("да")).toBe(false);
    expect(isFiller("привет, ты знаешь что-нибудь об Ангуляр")).toBe(false);
    expect(isFiller("хорошо, достаточно, переходим дальше")).toBe(false);
  });
});

// --- 7.3 speculative start ---

describe("speculative start (7.3)", () => {
  it("starts a request after 300 ms of silence", async () => {
    const timers = new ManualTimers();
    const onStart = vi.fn((): Cancelable => ({ cancel: vi.fn() }));
    const s = new SpeculativeStarter(timers, 300, onStart);
    s.onSilence();
    timers.advance(299);
    await Promise.resolve();
    expect(onStart).not.toHaveBeenCalled();
    timers.advance(1);
    await Promise.resolve();
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it("cancels the pending start when the interviewer resumes before 300 ms", async () => {
    const timers = new ManualTimers();
    const onStart = vi.fn((): Cancelable => ({ cancel: vi.fn() }));
    const s = new SpeculativeStarter(timers, 300, onStart);
    s.onSilence();
    timers.advance(200);
    s.onSpeech();
    timers.advance(200);
    await Promise.resolve();
    expect(onStart).not.toHaveBeenCalled();
  });

  it("aborts the in-flight request and discards its partial when speech resumes", async () => {
    const timers = new ManualTimers();
    const cancel = vi.fn();
    const onStart = vi.fn((): Cancelable => ({ cancel }));
    const s = new SpeculativeStarter(timers, 300, onStart);
    s.onSilence();
    timers.advance(300);
    await Promise.resolve(); // let the timer .then run
    expect(onStart).toHaveBeenCalledTimes(1);
    s.onSpeech();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

// --- 7.5 latency metric ---

describe("latency metric (7.5)", () => {
  it("records end-of-speech to first-token per hint and computes p50", () => {
    const timers = new ManualTimers();
    const log = new LatencyLog(timers);

    log.speechEnded("h1");
    timers.advance(1200);
    expect(log.firstToken("h1")).toBe(1200);

    log.speechEnded("h2");
    timers.advance(1600);
    log.firstToken("h2");

    log.speechEnded("h3");
    timers.advance(800);
    log.firstToken("h3");

    expect(log.entries()).toHaveLength(3);
    expect(log.p50()).toBe(1200); // median of 800,1200,1600
  });

  it("returns undefined for an unknown id", () => {
    const log = new LatencyLog(new ManualTimers());
    expect(log.firstToken("nope")).toBeUndefined();
  });
});
