// Live levels for the pre-interview check (task 11.8): both Linux channels are
// recorded with `parecord` (linux.ts) and their RMS goes to the Audio tab meters
// over IPC every tick. The PulseAudio/PipeWire default names follow whatever
// output and mic the user picked in the OS, so no source listing is needed.
// shortcut: Linux only and the OS default devices; per-channel device choice and
// Windows/macOS levels come with their capture addons.

import { recordPcm, type Recorder } from "./linux";
import type { ChannelKind, ChannelState } from "./precheck";

const SOURCES: Record<ChannelKind, { source: string; device: string }> = {
  system: { source: "@DEFAULT_MONITOR@", device: "default output" },
  mic: { source: "@DEFAULT_SOURCE@", device: "default microphone" },
};

/** Running sum of squares over s16le PCM chunks; a chunk may split a sample. */
export class RmsWindow {
  private sum = 0;
  private n = 0;
  private carry: number | undefined;

  push(chunk: Buffer): void {
    let buf = chunk;
    if (this.carry !== undefined) {
      buf = Buffer.concat([Buffer.from([this.carry]), chunk]);
      this.carry = undefined;
    }
    const end = buf.length - (buf.length % 2);
    for (let i = 0; i < end; i += 2) {
      const s = buf.readInt16LE(i) / 32768;
      this.sum += s * s;
    }
    this.n += end / 2;
    if (end < buf.length) this.carry = buf[end];
  }

  /** RMS since the last take, 0..1; 0 when no sample arrived. Resets the window. */
  take(): number {
    const level = this.n ? Math.sqrt(this.sum / this.n) : 0;
    this.sum = this.n = 0;
    return level;
  }
}

/** Record both channels and send their levels every `tickMs` until stopped. */
export function startLevels(send: (channels: ChannelState[]) => void, tickMs = 100, record = recordPcm): () => void {
  const meters = (Object.keys(SOURCES) as ChannelKind[]).map((kind) => {
    const win = new RmsWindow();
    const rec: Recorder = record(SOURCES[kind].source);
    rec.pcm.on("data", (c: Buffer) => win.push(c));
    // parecord missing or the source gone: the level stays 0 and the tab shows the silent warning.
    rec.proc.on("error", () => {});
    return { kind, win, rec };
  });
  const timer = setInterval(
    () => send(meters.map((m) => ({ kind: m.kind, device: SOURCES[m.kind].device, level: m.win.take() }))),
    tickMs,
  );
  return () => {
    clearInterval(timer);
    for (const m of meters) m.rec.stop();
  };
}
