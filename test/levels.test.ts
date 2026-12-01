import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { RmsWindow, startLevels } from "../src/main/capture/levels";
import type { Recorder } from "../src/main/capture/linux";

const s16 = (...v: number[]) => {
  const b = Buffer.alloc(v.length * 2);
  v.forEach((x, i) => b.writeInt16LE(x, i * 2));
  return b;
};

describe("live levels (11.8)", () => {
  it("RMS over s16le chunks, a split sample kept, reset on take", () => {
    const w = new RmsWindow();
    const b = s16(16384, -16384); // +-0.5
    w.push(b.subarray(0, 3)); // second sample split across chunks
    w.push(b.subarray(3));
    expect(w.take()).toBeCloseTo(0.5);
    expect(w.take()).toBe(0);
  });

  it("records the chosen mic, sends both channels each tick and stops both recorders", () => {
    vi.useFakeTimers();
    const recs: { source: string; pcm: PassThrough; stopped: boolean }[] = [];
    const record = (source: string): Recorder => {
      const r = { source, pcm: new PassThrough(), stopped: false };
      recs.push(r);
      return { pcm: r.pcm, proc: new EventEmitter() as Recorder["proc"], stop: () => void (r.stopped = true) };
    };
    const sent: unknown[] = [];
    const stop = startLevels((c) => sent.push(c), { source: "alsa_input.headset", device: "Headset" }, 100, record);
    expect(recs.map((r) => r.source)).toEqual(["@DEFAULT_MONITOR@", "alsa_input.headset"]);
    recs[1].pcm.write(s16(16384));
    vi.advanceTimersByTime(100);
    expect(sent).toEqual([
      [
        { kind: "system", device: "default output", level: 0 },
        { kind: "mic", device: "Headset", level: 0.5 },
      ],
    ]);
    stop();
    vi.advanceTimersByTime(300);
    expect(sent).toHaveLength(1);
    expect(recs.every((r) => r.stopped)).toBe(true);
    vi.useRealTimers();
  });
});
