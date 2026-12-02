// Audio-thread half of the capture page (task 4.2). The AudioContext runs at 16 kHz,
// so Chromium has already resampled and (channelCount 1) downmixed the input; this
// turns 128-sample float blocks into 20 ms s16 frames (320 samples, 640 bytes, the
// STT frame size) and transfers each to the page. Plain JS: it is loaded by
// audioWorklet.addModule, outside the renderer TypeScript build.
const FRAME = 320;

class PcmFrames extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Int16Array(FRAME);
    this.n = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === FRAME) {
        this.port.postMessage(this.buf.buffer, [this.buf.buffer]);
        this.buf = new Int16Array(FRAME);
        this.n = 0;
      }
    }
    return true;
  }
}

registerProcessor("pcm-frames", PcmFrames);
