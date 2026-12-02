// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { bindDelete, renderBullets, renderFeed, renderTranscript, ROLE_LABEL } from "../src/renderer/overlay";

describe("hint overlay (7.4)", () => {
  it("renders the current hint as bullets and reflects streaming updates", () => {
    const ul = document.createElement("ul");
    renderBullets(ul, ["first point", "second"]);
    expect([...ul.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["first point", "second"]);

    // A later token chunk grows the list and extends the last (partial) bullet.
    renderBullets(ul, ["first point", "second one", "third"]);
    expect([...ul.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "first point",
      "second one",
      "third",
    ]);
  });

  it("labels each transcript turn with its role", () => {
    const el = document.createElement("div");
    renderTranscript(el, [
      { role: "interviewer", text: "Tell me about X" },
      { role: "candidate", text: "Sure" },
    ]);
    const rows = [...el.querySelectorAll(".turn")];
    expect(rows.map((r) => (r as HTMLElement).dataset.role)).toEqual(["interviewer", "candidate"]);
    expect(rows.map((r) => r.querySelector(".role")?.textContent)).toEqual([
      ROLE_LABEL.interviewer,
      ROLE_LABEL.candidate,
    ]);
    expect(rows.map((r) => r.querySelector(".text")?.textContent)).toEqual(["Tell me about X", "Sure"]);
  });

  it("renders the hint feed, one list per hint, oldest first (11.8e)", () => {
    const el = document.createElement("div");
    renderFeed(el, [["a", "b"], ["c"]]);
    const lists = [...el.querySelectorAll("ul.hint")];
    expect(lists.map((u) => [...u.querySelectorAll("li")].map((li) => li.textContent))).toEqual([["a", "b"], ["c"]]);
  });

  it("asks to delete the session when the delete control is clicked", () => {
    const button = document.createElement("button");
    const onDelete = vi.fn();
    bindDelete(button, "sess-42", onDelete);
    button.click();
    expect(onDelete).toHaveBeenCalledWith("sess-42");
  });
});
