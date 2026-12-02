// `--capture-test[=seconds]` (task 4.2 verify, also CI and a tester without a dev setup):
// record both channels for N seconds into WAV files, write report.txt next to them and quit.
// Runs the same Recorder path as the session (parecord on Linux, capture page on macOS).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RmsWindow } from "./levels";
import { DEFAULT_MIC, wavHeader, type Recorder } from "./linux";

const SYSTEM_SOURCE = "@DEFAULT_MONITOR@";

export interface ChannelResult {
  channel: "system" | "mic";
  file: string;
  seconds: number;
  /** RMS over the whole take, 0..1. */
  rms: number;
  error?: string;
}

export async function captureTest(record: (source: string) => Recorder, seconds: number, outDir: string): Promise<ChannelResult[]> {
  mkdirSync(outDir, { recursive: true });
  const takes = (["system", "mic"] as const).map((channel) => {
    const rec = record(channel === "system" ? SYSTEM_SOURCE : DEFAULT_MIC);
    const take = { channel, rec, chunks: [] as Buffer[], rms: new RmsWindow(), error: undefined as string | undefined };
    rec.pcm.on("data", (c: Buffer) => (take.chunks.push(c), take.rms.push(c)));
    rec.proc.on("error", (e: Error) => (take.error ??= e.message));
    rec.proc.on("exit", (code: number | null, signal: string | null) => (take.error ??= signal ? `signal ${signal}` : `exit code ${code}`));
    return take;
  });
  await new Promise((done) => setTimeout(done, seconds * 1000));
  // Stop first: a recorder killed by stop() reports exit, which is not a failure.
  const errors = takes.map((t) => t.error);
  for (const t of takes) t.rec.stop();
  return takes.map((t, i) => {
    const pcm = Buffer.concat(t.chunks);
    const file = join(outDir, `capture-test-${t.channel}.wav`);
    writeFileSync(file, Buffer.concat([wavHeader(pcm.length), pcm]));
    const r: ChannelResult = { channel: t.channel, file, seconds: pcm.length / 32000, rms: t.rms.take() };
    if (errors[i]) r.error = errors[i];
    return r;
  });
}

/** Human-readable report; `ok` = both channels delivered audio above the silence floor. */
export function captureReport(results: ChannelResult[], env: string): { ok: boolean; text: string } {
  const floor = 0.001;
  const lines = results.map((r) => {
    const verdict = r.error ? `FAIL (${r.error})` : r.seconds === 0 ? "FAIL (no audio data)" : r.rms < floor ? "SILENT" : "OK";
    return `${r.channel}: ${verdict}, ${r.seconds.toFixed(1)} s, rms ${r.rms.toFixed(4)}, ${r.file}`;
  });
  const ok = results.every((r) => !r.error && r.seconds > 0 && r.rms >= floor);
  return { ok, text: [`capture test ${ok ? "OK" : "FAILED"}: ${env}`, ...lines, ""].join("\n") };
}
