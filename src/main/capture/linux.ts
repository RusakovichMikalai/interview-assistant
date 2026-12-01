// Linux audio capture (audio-capture spec, task 4.3). Chromium/getUserMedia does
// not expose PipeWire monitor sources (spike 1.6), so the system-output channel
// is captured with the PipeWire/Pulse stack's own recorder spawned as a child
// process emitting raw PCM; the mic channel uses the same path. Design D2 asked
// for an N-API addon - a child-process recorder meets the same spec without the
// native build glue (see spike 1.6 note and D2 update).
// shortcut: whole-source capture only, no per-process (single-app) interviewer
// source; upgrade to a native libpipewire addon if that becomes a hard requirement.

import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { Readable } from "node:stream";

export interface PcmFormat {
  /** Samples per second. 16 kHz is what the STT process consumes (design D2). */
  rate: number;
  /** 1 = mono. */
  channels: number;
  /** Sample width; s16le only. */
  bits: 16;
}

export const STT_FORMAT: PcmFormat = { rate: 16000, channels: 1, bits: 16 };

/** A real capture input (not a sink monitor) the user can pick as the mic (task 11.8b). */
export interface InputSource {
  /** PulseAudio/PipeWire source name, passed to parecord. */
  name: string;
  /** Human-readable description for the dropdown. */
  label: string;
}

/** Inputs from `pactl list sources` run with LC_ALL=C (field labels are localized otherwise). */
export function parseInputs(text: string): InputSource[] {
  return text
    .split(/^Source #/m)
    .slice(1)
    .flatMap((block) => {
      const field = (key: string) => block.match(new RegExp(`^\\s*${key}: (.*)$`, "m"))?.[1].trim();
      const name = field("Name");
      // Sink monitors carry the sink name here; real inputs say n/a.
      if (!name || field("Monitor of Sink") !== "n/a") return [];
      return [{ name, label: field("Description") || name }];
    });
}

/** Current inputs; empty when pactl is missing or fails. */
export function listInputs(): Promise<InputSource[]> {
  return new Promise((resolve) =>
    execFile("pactl", ["list", "sources"], { env: { ...process.env, LC_ALL: "C" } }, (err, out) =>
      resolve(err ? [] : parseInputs(out)),
    ),
  );
}

export const DEFAULT_MIC = "@DEFAULT_SOURCE@";

export interface MicChoice {
  /** Source passed to parecord. */
  source: string;
  /** Device name shown with the meter and in the silent warning. */
  device: string;
  /** Saved source that is gone; capture fell back to the OS default. */
  missing?: string;
}

/** Saved mic (null = OS default) -> source to record; a vanished one falls back to the default. */
export function resolveMic(saved: string | null, inputs: InputSource[]): MicChoice {
  const fallback = { source: DEFAULT_MIC, device: "default microphone" };
  if (!saved) return fallback;
  const hit = inputs.find((i) => i.name === saved);
  return hit ? { source: hit.name, device: hit.label } : { ...fallback, missing: saved };
}

export interface Recorder {
  /** Raw headerless PCM (s16le, STT_FORMAT) from the source. */
  pcm: Readable;
  proc: ChildProcessWithoutNullStreams;
  /** Stop capture and release the source. */
  stop(): void;
}

/** Spawn `parecord` on a source, emitting raw PCM on stdout. */
export function recordPcm(source: string, fmt: PcmFormat = STT_FORMAT): Recorder {
  // parecord ships with the PipeWire/Pulse stack (pipewire-pulse); --raw omits
  // the WAV header, no file arg -> stdout.
  const proc = spawn("parecord", [
    `--device=${source}`,
    "--format=s16le",
    `--rate=${fmt.rate}`,
    `--channels=${fmt.channels}`,
    "--raw",
    // Small server buffer: data arrives every ~50 ms, not in multi-second blocks (meters, STT latency).
    "--latency-msec=50",
  ]);
  return { proc, pcm: proc.stdout, stop: () => void proc.kill("SIGTERM") };
}

/** Canonical 44-byte WAV header for PCM of this format and data length. */
export function wavHeader(dataLen: number, fmt: PcmFormat = STT_FORMAT): Buffer {
  const { rate, channels, bits } = fmt;
  const blockAlign = (channels * bits) / 8;
  const b = Buffer.alloc(44);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + dataLen, 4);
  b.write("WAVE", 8);
  b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); // PCM fmt chunk size
  b.writeUInt16LE(1, 20); // audioFormat = PCM
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * blockAlign, 28); // byte rate
  b.writeUInt16LE(blockAlign, 32);
  b.writeUInt16LE(bits, 34);
  b.write("data", 36);
  b.writeUInt32LE(dataLen, 40);
  return b;
}
