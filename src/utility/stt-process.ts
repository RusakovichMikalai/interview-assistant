// STT utility process (task 5.1, design D3). Runs sherpa-onnx (T-one + Silero VAD)
// off the main process. Protocol with the parent:
//   in  {type:"ping"}                                   -> {type:"pong"}
//   in  {type:"start", modelDir, vadModel}              -> {type:"started"} | {type:"error", message}
//   in  {type:"audio", channel, pcm}  (16 kHz mono s16le) -> {type:"stt", channel, event}
//   in  {type:"flush"}  (end of session)                -> final events for open segments
// Audio is queued and drained interviewer-first (task 5.3), so under load the
// interviewer's finals are not delayed by the candidate channel.
import { loadSileroVad, loadTone } from "../main/stt/sherpa";
import { SttScheduler, type Channel } from "../main/stt/scheduler";
import { Segmenter, type SttEvent } from "../main/stt/stream";

const BYTES_PER_MS = 32; // 16 kHz * 2 bytes

interface Lane {
  segmenter: Segmenter;
  isSpeech: (pcm: Buffer) => boolean;
}

let lanes: Record<Channel, Lane> | null = null;
const scheduler = new SttScheduler();
const pending = new Map<string, Buffer>();
let nextId = 0;
let draining = false;

const post = (msg: object): void => process.parentPort?.postMessage(msg);
const emit = (channel: Channel, events: SttEvent[]): void => {
  for (const event of events) post({ type: "stt", channel, event });
};

function drain(): void {
  draining = false;
  if (!lanes) return;
  for (let job = scheduler.next(); job; job = scheduler.next()) {
    const pcm = pending.get(job.id)!;
    pending.delete(job.id);
    const lane = lanes[job.channel];
    emit(
      job.channel,
      lane.segmenter.push({ pcm, speech: lane.isSpeech(pcm), durationMs: pcm.length / BYTES_PER_MS }),
    );
  }
}

process.parentPort?.on("message", (e) => {
  const msg = e.data as {
    type?: string;
    modelDir?: string;
    vadModel?: string;
    channel?: Channel;
    pcm?: Uint8Array;
  };
  switch (msg?.type) {
    case "ping":
      post({ type: "pong" });
      return;
    case "start":
      try {
        const model = loadTone(msg.modelDir!);
        const lane = (): Lane => ({ segmenter: new Segmenter(model.stream()), isSpeech: loadSileroVad(msg.vadModel!) });
        lanes = { interviewer: lane(), candidate: lane() };
        post({ type: "started" });
      } catch (err) {
        post({ type: "error", message: String(err) });
      }
      return;
    case "audio": {
      if (!lanes || !msg.pcm || !msg.channel) return;
      const id = String(nextId++);
      pending.set(id, Buffer.from(msg.pcm.buffer, msg.pcm.byteOffset, msg.pcm.byteLength));
      scheduler.enqueue({ channel: msg.channel, id });
      // Drain after the current batch of messages so both lanes are queued before priority is applied.
      if (!draining) {
        draining = true;
        setImmediate(drain);
      }
      return;
    }
    case "flush":
      drain();
      if (lanes) for (const ch of ["interviewer", "candidate"] as const) emit(ch, lanes[ch].segmenter.flush());
      return;
  }
});

post({ type: "ready" });
