// Hidden capture page (task 4.2, macOS). main/capture/mac.ts loads it and calls
// startCapture/stopCapture through executeJavaScript; frames go back over IPC.
// System audio: getDisplayMedia, answered by main with a screen + `audio: 'loopback'`
// (CoreAudio Tap on macOS 14.2+); the video track is dropped at once.
// Mic: getUserMedia with Chromium's processing off (noise suppression cost STT words on Linux).

export interface CaptureSpec {
  id: number;
  kind: "system" | "mic";
  /** Mic deviceId; null = default mic. */
  deviceId?: string | null;
}

/** Why the system channel is silent: without the permission macOS hands out an already ended track. */
export const NO_SYSTEM_AUDIO =
  "system audio is not captured: allow Interview Assistant in System Settings > Privacy & Security > Screen & System Audio Recording, then restart it (macOS 14.2+ only)";

const running = new Map<number, () => void>();
const stopped = new Set<number>();

const ended = (id: number, reason: string): void => window.app?.send("capture-ended", id, reason);
// Stage trace for --capture-test: main collects the page console into report.txt, so a channel
// that never delivers shows where it stopped (permission prompt, suspended AudioContext, ...).
const trace = (id: number, msg: string): void => console.info(`[capture ${id}] ${msg}`);

async function startCapture(spec: CaptureSpec): Promise<void> {
  const { id } = spec;
  trace(id, `${spec.kind}: requesting stream`);
  try {
    const stream =
      spec.kind === "system"
        ? await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })
        : await navigator.mediaDevices.getUserMedia({
            audio: {
              ...(spec.deviceId ? { deviceId: { exact: spec.deviceId } } : {}),
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
            },
          });
    trace(id, `stream: ${stream.getAudioTracks().map((t) => `${t.label || "audio"} ${t.readyState}`).join(", ") || "no audio track"}`);
    for (const v of stream.getVideoTracks()) v.stop();
    let ctx: AudioContext | undefined;
    const stop = (): void => {
      running.delete(id);
      for (const t of stream.getTracks()) t.stop();
      void ctx?.close();
    };
    if (stopped.delete(id)) return stop(); // stopped while the permission prompt was open
    const track = stream.getAudioTracks()[0];
    const lost = spec.kind === "system" ? NO_SYSTEM_AUDIO : "microphone track ended";
    if (!track || track.readyState === "ended") return void (stop(), ended(id, lost));
    track.addEventListener("ended", () => void (stop(), ended(id, lost)));
    running.set(id, stop);
    ctx = new AudioContext({ sampleRate: 16000 });
    // A context created without a user gesture, or with no output device, may start suspended.
    await ctx.resume();
    trace(id, `AudioContext ${ctx.state} at ${ctx.sampleRate} Hz`);
    await ctx.audioWorklet.addModule("./capture-worklet.js");
    const node = new AudioWorkletNode(ctx, "pcm-frames", { channelCount: 1, channelCountMode: "explicit" });
    let first = true;
    node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
      if (first) trace(id, "first frame");
      first = false;
      window.app?.send("capture-pcm", id, new Uint8Array(e.data));
    };
    ctx.createMediaStreamSource(stream).connect(node);
    // The worklet writes no output, so this plays silence; it keeps the node pulled by the graph.
    node.connect(ctx.destination);
  } catch (e) {
    running.get(id)?.();
    trace(id, `failed: ${e instanceof Error ? e.name : "error"}`);
    ended(id, e instanceof Error ? `${e.name}: ${e.message}` : String(e));
  }
}

function stopCapture(id: number): void {
  const stop = running.get(id);
  if (stop) stop();
  else stopped.add(id);
}

Object.assign(window, { startCapture, stopCapture });
