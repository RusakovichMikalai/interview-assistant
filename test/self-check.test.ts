import { describe, expect, it } from "vitest";
import { frameFromBgra, markerFraction, sourceByAspect, windowVisibleInCapture, type Frame, type Rgb } from "../src/main/invisibility/self-check";

const MARKER: Rgb = { r: 255, g: 0, b: 255 }; // magenta the window paints

function fill(width: number, height: number, c: Rgb): Frame {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = c.r;
    rgba[i * 4 + 1] = c.g;
    rgba[i * 4 + 2] = c.b;
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

describe("capture self-check (8.4)", () => {
  it("reports the window visible when protection is off (marker leaks into capture)", () => {
    const crop = fill(8, 8, MARKER);
    expect(windowVisibleInCapture(crop, MARKER)).toBe(true);
  });

  it("reports hidden when the crop shows the background, not the marker", () => {
    const crop = fill(8, 8, { r: 10, g: 10, b: 10 }); // desktop behind the excluded window
    expect(windowVisibleInCapture(crop, MARKER)).toBe(false);
  });

  it("matches within tolerance and measures the marker fraction", () => {
    const crop = fill(10, 10, { r: 250, g: 6, b: 250 }); // near-marker, within default tolerance 16
    expect(markerFraction(crop, MARKER)).toBe(1);
    expect(markerFraction(fill(10, 10, { r: 0, g: 0, b: 0 }), MARKER)).toBe(0);
  });

  it("ignores a handful of stray matching pixels below the floor", () => {
    const crop = fill(100, 100, { r: 0, g: 0, b: 0 });
    crop.rgba.set([255, 0, 255, 255], 0); // one magenta pixel out of 10000
    expect(windowVisibleInCapture(crop, MARKER)).toBe(false);
  });

  it("reorders a BGRA screen bitmap into an RGBA frame the detector reads", () => {
    // Two magenta pixels laid out BGRA (B,G,R,A): the detector must still see RED=255.
    const bgra = [255, 0, 255, 255, 255, 0, 255, 255];
    const frame = frameFromBgra(2, 1, bgra);
    expect([frame.rgba[0], frame.rgba[1], frame.rgba[2]]).toEqual([255, 0, 255]);
    expect(markerFraction(frame, MARKER)).toBe(1);
  });
});

describe("sourceByAspect (Linux band self-check, 8.8)", () => {
  const share = { width: 1920, height: 930 }; // HDMI-A-0 minus a 150 px band
  it("picks the IA-SHARE thumbnail among full monitors", () => {
    // Thumbnails fit inside 1920x930: full 16:9 monitors shrink to 1653x930.
    expect(sourceByAspect([{ width: 1653, height: 930 }, { width: 1920, height: 930 }, { width: 1653, height: 930 }], share)).toBe(1);
  });
  it("returns -1 when IA-SHARE is not listed", () => {
    expect(sourceByAspect([{ width: 1653, height: 930 }, { width: 0, height: 0 }], share)).toBe(-1);
  });
});
