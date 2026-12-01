import { describe, expect, it } from "vitest";
import { wavHeader, STT_FORMAT } from "../src/main/capture/linux";

describe("wav header (4.3 verify)", () => {
  it("writes a canonical 44-byte PCM header for the STT format", () => {
    const h = wavHeader(32000, STT_FORMAT); // 1 s of 16 kHz mono s16 = 32000 bytes
    expect(h.length).toBe(44);
    expect(h.toString("latin1", 0, 4)).toBe("RIFF");
    expect(h.toString("latin1", 8, 12)).toBe("WAVE");
    expect(h.toString("latin1", 36, 40)).toBe("data");
    expect(h.readUInt32LE(4)).toBe(36 + 32000); // RIFF size = 36 + data
    expect(h.readUInt16LE(20)).toBe(1); // PCM
    expect(h.readUInt16LE(22)).toBe(1); // mono
    expect(h.readUInt32LE(24)).toBe(16000); // rate
    expect(h.readUInt32LE(28)).toBe(16000 * 2); // byte rate = rate * blockAlign
    expect(h.readUInt16LE(32)).toBe(2); // block align = channels * bits/8
    expect(h.readUInt16LE(34)).toBe(16); // bits
    expect(h.readUInt32LE(40)).toBe(32000); // data length
  });
});
