import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { FRAME_BYTES, startSessionAudio, type SttLink } from "../src/main/capture/session-audio";
import type { Recorder } from "../src/main/capture/linux";

function fakes() {
  const recs: { source: string; pcm: PassThrough; proc: EventEmitter; stopped: boolean }[] = [];
  const record = (source: string): Recorder => {
    const r = { source, pcm: new PassThrough(), proc: new EventEmitter(), stopped: false };
    recs.push(r);
    return { pcm: r.pcm, proc: r.proc as Recorder["proc"], stop: () => void (r.stopped = true) };
  };
  const bus = new EventEmitter();
  const posted: { type: string; channel?: string; pcm?: Buffer }[] = [];
  const stt: SttLink = {
    postMessage: (m) => void posted.push(m as (typeof posted)[number]),
    on: (e, fn) => bus.on(e, fn),
    off: (e, fn) => bus.off(e, fn),
  };
  return { recs, record, bus, posted, stt };
}

describe("session audio -> STT (11.8c)", () => {
  it("records system as interviewer and the chosen mic as candidate, in whole 20 ms frames", () => {
    const f = fakes();
    startSessionAudio({ stt: f.stt, micSource: "alsa_input.headset", onEvent: () => {}, onDead: () => {}, record: f.record });
    expect(f.recs.map((r) => r.source)).toEqual(["@DEFAULT_MONITOR@", "alsa_input.headset"]);
    f.recs[1].pcm.write(Buffer.alloc(FRAME_BYTES + 1)); // one frame + an odd byte held back
    f.recs[1].pcm.write(Buffer.alloc(FRAME_BYTES - 1));
    f.recs[0].pcm.write(Buffer.alloc(100));
    expect(f.posted.map((m) => [m.type, m.channel, m.pcm?.byteLength])).toEqual([
      ["audio", "candidate", FRAME_BYTES],
      ["audio", "candidate", FRAME_BYTES],
    ]);
  });

  it("sends silence for the muted mic and leaves system audio as is (11.10b)", () => {
    const f = fakes();
    let muted = true;
    startSessionAudio({ stt: f.stt, micSource: "m", micMuted: () => muted, onEvent: () => {}, onDead: () => {}, record: f.record });
    f.recs[1].pcm.write(Buffer.alloc(FRAME_BYTES, 7));
    f.recs[0].pcm.write(Buffer.alloc(FRAME_BYTES, 7));
    muted = false;
    f.recs[1].pcm.write(Buffer.alloc(FRAME_BYTES, 7));
    expect(f.posted.map((m) => [m.channel, Math.max(...m.pcm!)])).toEqual([
      ["candidate", 0],
      ["interviewer", 7],
      ["candidate", 7],
    ]);
  });

  it("routes STT events by channel and ignores other messages", () => {
    const f = fakes();
    const got: unknown[] = [];
    startSessionAudio({ stt: f.stt, micSource: "m", onEvent: (c, e) => got.push([c, e]), onDead: () => {}, record: f.record });
    f.bus.emit("message", { type: "stt", channel: "interviewer", event: { type: "final", text: "Расскажите о себе" } });
    f.bus.emit("message", { type: "stt", channel: "candidate", event: { type: "partial", text: "я" } });
    f.bus.emit("message", { type: "started" });
    expect(got).toEqual([
      ["interviewer", { type: "final", text: "Расскажите о себе" }],
      ["candidate", { type: "partial", text: "я" }],
    ]);
  });

  it("stop kills both recorders, flushes STT and still delivers the flushed finals", () => {
    vi.useFakeTimers();
    const f = fakes();
    const got: unknown[] = [];
    const dead: unknown[] = [];
    const stop = startSessionAudio({ stt: f.stt, micSource: "m", onEvent: (c, e) => got.push([c, e.text]), onDead: (c) => dead.push(c), record: f.record });
    stop();
    expect(f.recs.every((r) => r.stopped)).toBe(true);
    expect(f.posted.at(-1)).toEqual({ type: "flush" });
    f.recs[0].proc.emit("exit", null, "SIGTERM"); // our own kill is not a failure
    f.bus.emit("message", { type: "stt", channel: "interviewer", event: { type: "final", text: "конец" } });
    expect(got).toEqual([["interviewer", "конец"]]);
    vi.advanceTimersByTime(1000);
    f.bus.emit("message", { type: "stt", channel: "interviewer", event: { type: "final", text: "late" } });
    expect(got).toHaveLength(1);
    expect(dead).toEqual([]);
    vi.useRealTimers();
  });

  it("a recorder that dies mid-session is reported once", () => {
    const f = fakes();
    const dead: unknown[] = [];
    startSessionAudio({ stt: f.stt, micSource: "m", onEvent: () => {}, onDead: (c, r) => dead.push([c, r]), record: f.record });
    f.recs[1].proc.emit("error", new Error("spawn parecord ENOENT"));
    f.recs[1].proc.emit("exit", 1, null);
    f.recs[0].proc.emit("exit", 1, null);
    expect(dead).toEqual([
      ["candidate", "spawn parecord ENOENT"],
      ["interviewer", "exit code 1"],
    ]);
  });
});
