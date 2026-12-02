// @vitest-environment jsdom
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";

// 11.8g: the window jumps to a supplement only once its first line exists (the first chunk is often only "-").
it("scrolls to the first line of each supplement", async () => {
  history.replaceState(null, "", "/?view=interview&band=1");
  document.documentElement.innerHTML = readFileSync("src/renderer/index.html", "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
  const handlers: Record<string, (p: unknown) => void> = {};
  (window as unknown as { app: unknown }).app = { on: (c: string, f: (p: unknown) => void) => (handlers[c] = f), invoke: () => {}, platform: "linux", version: "x" };
  const scrolled: string[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.textContent ?? "");
  };
  await import("../src/renderer/renderer");
  const h = handlers.hint;
  h({ id: 1, delta: "- a\n- b", source: "s" });
  h({ id: 1, done: true });
  scrolled.length = 0;
  h({ id: 1, add: 2, delta: "-", source: "s" });
  expect(scrolled).toEqual([]);
  h({ id: 1, add: 2, delta: " c" });
  h({ id: 1, add: 2, delta: "\n- d" });
  expect(scrolled).toEqual(["+ c"]);
  h({ id: 2, done: true });
  h({ id: 1, add: 3, delta: "- e", source: "s" });
  expect(scrolled).toEqual(["+ c", "+ e"]);
  // Only the newest supplement's first line is highlighted, and a new hint clears it.
  const fresh = () => [...document.querySelectorAll("li.fresh")].map((li) => li.textContent);
  expect(fresh()).toEqual(["+ e"]);
  h({ id: 3, done: true });
  expect(fresh()).toEqual(["+ e"]);
  h({ id: 4, delta: "- new", source: "s" });
  expect(fresh()).toEqual([]);
});
