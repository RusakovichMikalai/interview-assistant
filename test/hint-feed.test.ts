import { describe, expect, it } from "vitest";
import { ADD_MARK, FEED_SIZE, HintFeed, parseBullets } from "../src/renderer/hint-feed";

describe("parseBullets (11.7)", () => {
  it("strips list markers and blank lines", () => {
    expect(parseBullets("- one\n\n* two\n• three\n1. four\n2) five\nplain")).toEqual(["one", "two", "three", "four", "five", "plain"]);
  });
});

describe("HintFeed (11.7)", () => {
  it("streams, finishes, skips NONE and drops a discarded hint", () => {
    const f = new HintFeed();
    f.apply({ id: 1, delta: "- a", source: "p1" });
    f.apply({ id: 1, delta: "b\n- c" });
    expect(f.feed).toEqual([["ab", "c"]]);
    f.apply({ id: 1, done: true });
    expect(f.feed).toEqual([["ab", "c"]]);
    f.apply({ id: 2, done: true }); // NONE reply
    expect(f.feed).toEqual([["ab", "c"]]);
    f.apply({ id: 3, delta: "- x" });
    expect(f.feed).toEqual([["ab", "c"], ["x"]]);
    f.apply({ id: 3, discard: true });
    expect(f.feed).toEqual([["ab", "c"]]);
  });

  it("holds at most 10 hints; the 11th drops the oldest from the window, not from history (11.8e)", () => {
    const f = new HintFeed();
    for (let id = 1; id <= 10; id++) f.apply({ id, delta: `- h${id}`, done: true });
    expect(f.feed).toHaveLength(FEED_SIZE);
    f.apply({ id: 11, delta: "- h11" });
    expect(f.feed).toHaveLength(FEED_SIZE);
    expect(f.feed[0]).toEqual(["h2"]);
    expect(f.feed.at(-1)).toEqual(["h11"]);
    expect(f.history).toHaveLength(10);
  });

  it("shows an error until the next hint", () => {
    const f = new HintFeed();
    f.apply({ id: 1, error: "down" });
    expect(f.error).toBe("down");
    f.apply({ id: 2, delta: "- ok" });
    expect(f.error).toBe("");
  });

  it("appends supplements under their hint and dims a closed hint (11.8g)", () => {
    const f = new HintFeed();
    f.apply({ id: 1, delta: "- a", source: "p1" });
    f.apply({ id: 1, done: true });
    f.apply({ id: 1, add: 2, delta: "- b", source: "p1" });
    f.apply({ id: 2, done: true });
    f.apply({ id: 1, add: 3, delta: "- c" });
    expect(f.feed).toEqual([["a", `${ADD_MARK}b`, `${ADD_MARK}c`]]);
    expect(f.lastClosed).toBe(false);
    f.apply({ id: 1, closed: true });
    expect(f.lastClosed).toBe(true);
    f.apply({ id: 5, delta: "- new" });
    expect(f.lastClosed).toBe(false);
  });
});
