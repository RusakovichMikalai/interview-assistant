import { describe, expect, it } from "vitest";
import { DEFAULT_MIC, echoCancelConf, parseInputs, resolveMic, wavHeader, STT_FORMAT } from "../src/main/capture/linux";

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

// `LC_ALL=C pactl list sources` shape, trimmed to the fields the parser reads.
const LONG = `Source #47
\tState: RUNNING
\tName: virtual-call-mix.monitor
\tDescription: Monitor of Virtual call mix
\tMonitor of Sink: virtual-call-mix
Source #55
\tState: SUSPENDED
\tName: alsa_input.usb-Microsoft_Microsoft___LifeCam_HD-3000-02.mono-fallback
\tDescription: Microsoft LifeCam HD-3000 Mono
\tMonitor of Sink: n/a
Source #63
\tState: RUNNING
\tName: alsa_input.pci-0000_06_00.6.analog-stereo
\tDescription: Family 17h/19h HD Audio Controller Analog Stereo
\tMonitor of Sink: n/a
`;

describe("mic source choice (11.8b)", () => {
  it("lists real inputs only, with their descriptions", () => {
    expect(parseInputs(LONG)).toEqual([
      { name: "alsa_input.usb-Microsoft_Microsoft___LifeCam_HD-3000-02.mono-fallback", label: "Microsoft LifeCam HD-3000 Mono" },
      { name: "alsa_input.pci-0000_06_00.6.analog-stereo", label: "Family 17h/19h HD Audio Controller Analog Stereo" },
    ]);
    expect(parseInputs("")).toEqual([]);
  });

  it("records the saved mic, the OS default when none is saved, and falls back when it is gone", () => {
    const inputs = parseInputs(LONG);
    expect(resolveMic(null, inputs)).toEqual({ source: DEFAULT_MIC, device: "default microphone" });
    expect(resolveMic("alsa_input.pci-0000_06_00.6.analog-stereo", inputs)).toEqual({
      source: "alsa_input.pci-0000_06_00.6.analog-stereo",
      device: "Family 17h/19h HD Audio Controller Analog Stereo",
    });
    expect(resolveMic("alsa_input.unplugged", inputs)).toEqual({
      source: DEFAULT_MIC,
      device: "default microphone",
      missing: "alsa_input.unplugged",
    });
  });
});

describe("echo-cancel config (4.4)", () => {
  it("targets the chosen mic and uses the sink monitor as reference", () => {
    const c = echoCancelConf("alsa_input.usb-mic", "ia-aec-1");
    expect(c).toContain("monitor.mode = true");
    expect(c).toContain("webrtc.noise_suppression = false");
    expect(c).toContain('target.object = "alsa_input.usb-mic"');
    expect(c).toContain('node.name = "ia-aec-1"');
  });
  it("leaves the OS default mic untargeted so it follows the default", () => {
    expect(echoCancelConf(DEFAULT_MIC, "ia-aec-1")).not.toContain("target.object");
  });
});
