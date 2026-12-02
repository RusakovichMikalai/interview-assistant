import { join } from "node:path";
import type { Recognizer } from "./stream";

// sherpa-onnx binding for task 5.1 (design D3): RU T-one streaming CTC model and
// Silero VAD. Loaded only inside the STT utility process. One model in memory is
// shared by both channels; each channel gets its own stream and its own VAD state.

interface OnlineStream {
  acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void;
  inputFinished(): void;
}
interface OnlineRecognizer {
  createStream(): OnlineStream;
  isReady(s: OnlineStream): boolean;
  decode(s: OnlineStream): void;
  getResult(s: OnlineStream): { text: string };
}
interface Vad {
  acceptWaveform(samples: Float32Array): void;
  isDetected(): boolean;
  isEmpty(): boolean;
  pop(): void;
}
interface Sherpa {
  OnlineRecognizer: new (config: object) => OnlineRecognizer;
  Vad: new (config: object, bufferSizeInSeconds: number) => Vad;
}

const sherpa = (): Sherpa => require("sherpa-onnx-node") as Sherpa;

/** Capture PCM is 16 kHz mono s16le (STT_FORMAT); sherpa wants float samples in [-1, 1]. */
export function toFloat(pcm: Buffer): Float32Array {
  const out = new Float32Array(pcm.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = pcm.readInt16LE(i * 2) / 32768;
  return out;
}

/** 600 ms of silence: longer than one T-one chunk plus its lookahead. */
const TAIL_PADDING = new Float32Array(16000 * 0.6);
const LEAD_IN = new Float32Array(16000 * 0.3);

export interface StreamingModel {
  /** A fresh recognition stream for one channel. */
  stream(): Recognizer;
}

/**
 * T-one (sherpa-onnx-streaming-t-one-russian-*): `dir` holds model.onnx and tokens.txt.
 * The model runs at 8 kHz; sherpa resamples the 16 kHz input internally.
 */
export function loadTone(dir: string, numThreads = 1): StreamingModel {
  const rec = new (sherpa().OnlineRecognizer)({
    featConfig: { sampleRate: 8000, featureDim: 80 },
    modelConfig: {
      toneCtc: { model: join(dir, "model.onnx") },
      tokens: join(dir, "tokens.txt"),
      numThreads,
      provider: "cpu",
      debug: 0,
    },
    decodingMethod: "greedy_search",
    enableEndpoint: 0, // endpointing is the Segmenter's job
  });
  return {
    stream(): Recognizer {
      // A fresh T-one stream drops the first word unless ~300 ms of silence precede it.
      const fresh = (): OnlineStream => {
        const st = rec.createStream();
        st.acceptWaveform({ samples: LEAD_IN, sampleRate: 16000 });
        return st;
      };
      let s = fresh();
      const decode = (): void => {
        while (rec.isReady(s)) rec.decode(s);
      };
      return {
        accept(frame) {
          s.acceptWaveform({ samples: toFloat(frame), sampleRate: 16000 });
          decode();
        },
        partial: () => rec.getResult(s).text.trim(),
        finalize() {
          // Flush the chunk still buffered inside the model: without tail padding and
          // inputFinished() the last word's tail stays undecoded, and reset() would
          // carry it into the next segment ("оборуд" | "ования").
          s.acceptWaveform({ samples: TAIL_PADDING, sampleRate: 16000 });
          s.inputFinished();
          decode();
          const text = rec.getResult(s).text.trim();
          s = fresh(); // a finished stream takes no more input
          return text;
        },
      };
    },
  };
}

/**
 * Silero VAD for one channel: feed a PCM frame, get "is speech now".
 * minSilenceDuration is short so the Segmenter's endpoint silence alone decides
 * when a segment ends (it is what the 500 ms final budget is tuned on).
 */
export function loadSileroVad(model: string): (pcm: Buffer) => boolean {
  const vad = new (sherpa().Vad)(
    {
      sileroVad: { model, threshold: 0.5, minSilenceDuration: 0.1, minSpeechDuration: 0.1, windowSize: 512 },
      sampleRate: 16000,
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    },
    30,
  );
  return (pcm) => {
    vad.acceptWaveform(toFloat(pcm));
    while (!vad.isEmpty()) vad.pop(); // segments are unused; drop them so the buffer never fills
    return vad.isDetected();
  };
}
