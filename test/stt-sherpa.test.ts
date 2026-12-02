import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadSileroVad, loadTone } from "../src/main/stt/sherpa";
import { Segmenter, type SttEvent } from "../src/main/stt/stream";

// Real-model check for task 5.1 on recorded audio. Models are not in git (137 MB);
// the test skips when models/ is absent. STT_WAV=<file> runs it on another mono WAV.
const TONE = "models/sherpa-onnx-streaming-t-one-russian-2025-09-08";
const VAD = "models/silero_vad.onnx";
const have = existsSync(`${TONE}/model.onnx`) && existsSync(VAD);

/** PCM s16le data of a mono WAV, upsampled to 16 kHz by sample repetition when it is 8 kHz. */
function wav16k(path: string): Buffer {
  const b = readFileSync(path);
  const rate = b.readUInt32LE(24);
  const data = b.indexOf("data", 12);
  const pcm = b.subarray(data + 8, data + 8 + b.readUInt32LE(data + 4));
  if (rate === 16000) return pcm;
  if (rate !== 8000) throw new Error(`unsupported rate ${rate}`);
  const out = Buffer.alloc(pcm.length * 2);
  for (let i = 0; i < pcm.length; i += 2) pcm.copy(out, i * 2, i, i + 2), pcm.copy(out, i * 2 + 2, i, i + 2);
  return out;
}

describe.skipIf(!have)("sherpa T-one + Silero (5.1, recorded audio)", () => {
  it("emits partials and a final; final work after the endpoint stays well inside 500 ms", () => {
    const model = loadTone(TONE);
    const seg = new Segmenter(model.stream());
    const isSpeech = loadSileroVad(VAD);
    const FRAME = 640; // 20 ms
    const pcm = Buffer.concat([wav16k(process.env.STT_WAV ?? `${TONE}/0.wav`), Buffer.alloc(32 * 2000)]); // + 2 s silence: crosses the 700 ms endpoint
    const events: SttEvent[] = [];
    let finalCostMs = 0;
    const start = performance.now();
    for (let off = 0; off < pcm.length; off += FRAME) {
      const frame = pcm.subarray(off, off + FRAME);
      const t = performance.now();
      const out = seg.push({ pcm: frame, speech: isSpeech(frame), durationMs: frame.length / 32 });
      if (out.some((e) => e.type === "final")) finalCostMs = Math.max(finalCostMs, performance.now() - t);
      events.push(...out);
    }
    events.push(...seg.flush());
    const finals = events.filter((e) => e.type === "final").map((e) => e.text);
    const rtf = (performance.now() - start) / (pcm.length / 32);
    console.log("finals:", finals, "final frame cost ms:", finalCostMs.toFixed(1), "RTF:", rtf.toFixed(3));
    expect(events.some((e) => e.type === "partial")).toBe(true);
    expect(finals.join(" ").length).toBeGreaterThan(5);
    // Final latency = VAD hangover (100) + endpoint silence (700) + this cost.
    expect(finalCostMs).toBeGreaterThan(0); // the endpoint fired, not flush()
    expect(finalCostMs).toBeLessThan(100);
  });
});
