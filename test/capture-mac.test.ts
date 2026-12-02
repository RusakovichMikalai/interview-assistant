import { beforeAll, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { Recorder } from "../src/main/capture/linux";

// Task 4.2: macOS capture runs in a hidden Chromium page; only the parts around it run here.

describe("capture worklet (16 kHz float -> 20 ms s16 frames)", () => {
  type Proc = { port: { postMessage: (b: ArrayBuffer) => void }; process(i: Float32Array[][]): boolean };
  let make: () => Proc;
  beforeAll(() => {
    let Cls: new () => Proc = class {} as never;
    const src = readFileSync(join(__dirname, "../src/renderer/capture-worklet.js"), "utf8");
    class AudioWorkletProcessor {
      port = { postMessage: (_b: ArrayBuffer) => {} };
    }
    new Function("AudioWorkletProcessor", "registerProcessor", src)(AudioWorkletProcessor, (_n: string, c: typeof Cls) => (Cls = c));
    make = () => new Cls();
  });

  it("posts one 640-byte frame per 320 samples, clamped, keeping the remainder", () => {
    const p = make();
    const out: Int16Array[] = [];
    p.port.postMessage = (b) => void out.push(new Int16Array(b));
    const block = new Float32Array(128).fill(0.5);
    block[0] = 2; // clipped
    block[1] = -1;
    for (let i = 0; i < 3; i++) expect(p.process([[block]])).toBe(true); // 384 samples
    expect(out).toHaveLength(1);
    expect(out[0].byteLength).toBe(640);
    expect([out[0][0], out[0][1], out[0][2]]).toEqual([32767, -32768, 16383]);
    for (let i = 0; i < 2; i++) p.process([[block]]); // 640 samples total
    expect(out).toHaveLength(2);
  });

  it("keeps running with no input connected", () => {
    expect(make().process([[]])).toBe(true);
    expect(make().process([])).toBe(true);
  });
});

const electron = vi.hoisted(() => {
  const { EventEmitter } = require("node:events") as typeof import("node:events");
  const ipcOn = new Map<string, (e: unknown, ...a: unknown[]) => void>();
  const js: string[] = [];
  const page = Object.assign(new EventEmitter(), {
    webContents: { executeJavaScript: async (code: string) => void js.push(code), on: () => {} },
    isDestroyed: () => false,
    loadFile: async () => {},
  });
  return { ipcOn, js, page, handler: undefined as unknown };
});
vi.mock("electron", () => ({
  BrowserWindow: function () {
    return electron.page;
  },
  desktopCapturer: { getSources: async () => [{ id: "screen:1" }] },
  ipcMain: { on: (ch: string, fn: (e: unknown, ...a: unknown[]) => void) => electron.ipcOn.set(ch, fn) },
  session: { defaultSession: { setDisplayMediaRequestHandler: (h: unknown) => (electron.handler = h) } },
}));

describe("macOS recorder over the capture page", () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("starts the page with the source kind and turns its frames into PCM", async () => {
    const { recordMac } = await import("../src/main/capture/mac");
    const sys = recordMac("@DEFAULT_MONITOR@", "preload.js");
    const mic = recordMac("@DEFAULT_SOURCE@", "preload.js");
    await tick();
    expect(electron.js).toEqual([`startCapture({"id":1,"kind":"system"})`, `startCapture({"id":2,"kind":"mic","deviceId":null})`]);
    // The display-media answer pairs a screen with loopback audio.
    const cb = vi.fn();
    (electron.handler as (r: unknown, c: unknown) => void)({}, cb);
    await tick();
    expect(cb).toHaveBeenCalledWith({ video: { id: "screen:1" }, audio: "loopback" });

    const got: Buffer[] = [];
    sys.pcm.on("data", (c: Buffer) => got.push(c));
    const frame = new Uint8Array([1, 2, 3, 4]);
    electron.ipcOn.get("capture-pcm")!({ sender: electron.page.webContents }, 1, frame);
    electron.ipcOn.get("capture-pcm")!({ sender: "other page" }, 1, frame); // ignored
    expect(Buffer.concat(got)).toEqual(Buffer.from([1, 2, 3, 4]));

    // Ended track (no permission) -> error on the recorder, once.
    const err = vi.fn();
    mic.proc.on("error", err);
    electron.ipcOn.get("capture-ended")!({ sender: electron.page.webContents }, 2, "no permission");
    electron.ipcOn.get("capture-ended")!({ sender: electron.page.webContents }, 2, "again");
    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0][0].message).toBe("no permission");

    sys.stop();
    await tick();
    expect(electron.js.at(-1)).toBe("stopCapture(1)");
  });
});

describe("--capture-test", () => {
  it("writes a WAV per channel and fails a channel that ended or stayed empty", async () => {
    const { captureTest, captureReport } = await import("../src/main/capture/capture-test");
    const record = (source: string): Recorder => {
      const pcm = new PassThrough();
      const proc = new EventEmitter();
      setTimeout(() => {
        if (source === "@DEFAULT_MONITOR@") proc.emit("error", new Error("no permission"));
        else pcm.write(Buffer.from(new Int16Array(1600).fill(8000).buffer)); // 0.1 s
      }, 5);
      return { pcm, proc, stop: () => void proc.emit("exit", null, "SIGTERM") };
    };
    const dir = mkdtempSync(join(tmpdir(), "ia-ct-"));
    const results = await captureTest(record, 0.05, dir);
    expect(results.map((r) => [r.channel, r.error, r.seconds])).toEqual([
      ["system", "no permission", 0],
      ["mic", undefined, 0.1],
    ]);
    const wav = readFileSync(join(dir, "capture-test-mic.wav"));
    expect(wav.length).toBe(44 + 3200);
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    const rep = captureReport(results, "test");
    expect(rep.ok).toBe(false);
    expect(rep.text).toMatch(/system: FAIL \(no permission\)/);
    expect(rep.text).toMatch(/mic: OK, 0.1 s/);
    expect(captureReport([{ ...results[1], channel: "system" }, results[1]], "t").ok).toBe(true);
  });
});
