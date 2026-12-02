// Session audio (task 11.8c): while in Interview both Linux channels are recorded
// with `parecord` and streamed to the STT utility process; its events come back
// per channel. System output is the interviewer, the mic chosen in 11.8b is the
// candidate. A recorder that dies mid-session is reported, not silently dropped.
// Linux records with parecord, macOS through the capture page (record option, 4.2); Windows comes with 4.1.

import type { Channel } from "../stt/scheduler";
import type { SttEvent } from "../stt/stream";
import { recordPcm, type Recorder } from "./linux";

/** The STT utility process as main sees it (Electron UtilityProcess fits). */
export interface SttLink {
  postMessage(msg: unknown): void;
  on(event: "message", fn: (msg: unknown) => void): unknown;
  off(event: "message", fn: (msg: unknown) => void): unknown;
}

export interface SessionAudioOptions {
  stt: SttLink;
  /** parecord source of the candidate mic (resolveMic). */
  micSource: string;
  onEvent(channel: Channel, event: SttEvent): void;
  /** A recorder ended while the session was running. */
  onDead(channel: Channel, reason: string): void;
  record?: (source: string) => Recorder;
  /** 11.10b: while true the candidate channel sends silence, so VAD ends the open segment. */
  micMuted?: () => boolean;
}

const SYSTEM_SOURCE = "@DEFAULT_MONITOR@";
/** 20 ms of 16 kHz s16le: the frame size the STT path is tested on, and always sample-aligned. */
export const FRAME_BYTES = 640;

/** Start both recorders; the returned stop kills them and flushes open STT segments. */
export function startSessionAudio(o: SessionAudioOptions): () => void {
  const record = o.record ?? recordPcm;
  let stopped = false;
  const listen = (msg: unknown): void => {
    const m = msg as { type?: string; channel?: Channel; event?: SttEvent };
    if (m?.type === "stt" && m.channel && m.event) o.onEvent(m.channel, m.event);
  };
  o.stt.on("message", listen);

  const sources: Record<Channel, string> = { interviewer: SYSTEM_SOURCE, candidate: o.micSource };
  const recorders = (Object.keys(sources) as Channel[]).map((channel) => {
    const rec = record(sources[channel]);
    let pending: Buffer = Buffer.alloc(0);
    rec.pcm.on("data", (chunk: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      const whole = pending.length - (pending.length % FRAME_BYTES);
      const mute = channel === "candidate" && !!o.micMuted?.();
      for (let off = 0; off < whole; off += FRAME_BYTES)
        // Copy: postMessage clones the whole ArrayBuffer behind a view (up to 64 KB per 640-byte frame).
        o.stt.postMessage({
          type: "audio",
          channel,
          pcm: mute ? new Uint8Array(FRAME_BYTES) : new Uint8Array(pending.subarray(off, off + FRAME_BYTES)),
        });
      pending = pending.subarray(whole);
    });
    // error and exit can both fire for one failure; report it once, and never after stop.
    let reported = false;
    const once = (reason: string): void => {
      if (reported || stopped) return;
      reported = true;
      o.onDead(channel, reason);
    };
    rec.proc.on("error", (e: Error) => once(e.message));
    rec.proc.on("exit", (code: number | null, signal: string | null) => once(signal ? `signal ${signal}` : `exit code ${code}`));
    return rec;
  });

  return () => {
    if (stopped) return;
    stopped = true;
    for (const r of recorders) r.stop();
    o.stt.postMessage({ type: "flush" });
    // Flushed finals arrive after this call; keep listening briefly so they reach the transcript.
    setTimeout(() => o.stt.off("message", listen), 1000);
  };
}
