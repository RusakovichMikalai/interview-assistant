import { describe, expect, it } from "vitest";
import { HintFeed, parseBullets } from "../src/renderer/hint-feed";

describe("parseBullets (11.7)", () => {
  it("strips list markers and blank lines", () => {
    expect(parseBullets("- one\n\n* two\n• three\n1. four\n2) five\nplain")).toEqual(["one", "two", "three", "four", "five", "plain"]);
  });
});

describe("HintFeed (11.7)", () => {
  it("streams, finishes, then keeps the hint on NONE and discard", () => {
    const f = new HintFeed();
    f.apply({ id: 1, delta: "- a", source: "p1" });
    f.apply({ id: 1, delta: "b\n- c" });
    expect(f.current).toEqual(["ab", "c"]);
    f.apply({ id: 1, done: true });
    expect(f.current).toEqual(["ab", "c"]);
    expect(f.earlier).toEqual([]);
    f.apply({ id: 2, done: true }); // NONE reply
    expect(f.current).toEqual(["ab", "c"]);
    f.apply({ id: 3, delta: "- x" });
    expect(f.current).toEqual(["x"]);
    expect(f.earlier).toHaveLength(1);
    f.apply({ id: 3, discard: true });
    expect(f.current).toEqual(["ab", "c"]);
  });

  it("shows an error until the next hint", () => {
    const f = new HintFeed();
    f.apply({ id: 1, error: "down" });
    expect(f.error).toBe("down");
    f.apply({ id: 2, delta: "- ok" });
    expect(f.error).toBe("");
  });
});
