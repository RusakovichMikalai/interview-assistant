// Hint decision (11.8g, answer-hints spec "Hint decision by the model"): the model
// sees the whole conversation and starts every reply with an action mark. No regex
// decides whether a turn is a question; only pure filler skips a request.

export type Mark = "HINT" | "ADD" | "DONE" | "NONE";

const MARKS: Mark[] = ["HINT", "ADD", "DONE", "NONE"];

/** The reply's mark and the text after it; null while the stream may still be
 *  a mark's prefix. A reply without a mark is a HINT (the model ignored the format). */
export function parseMark(text: string, ended = false): { mark: Mark; body: string } | null {
  const t = text.trimStart();
  if (ended && !t) return { mark: "NONE", body: "" };
  for (const m of MARKS) {
    if (t.startsWith(m) && (t.length > m.length || ended)) {
      // "HINTS" or "ADDITIONALLY" is text, not a mark.
      if (/\p{L}/u.test(t[m.length] ?? "")) continue;
      return { mark: m, body: t.slice(m.length).replace(/^[\s:]+/, "") };
    }
    if (!ended && m.startsWith(t)) return null;
  }
  return { mark: "HINT", body: text };
}

const FILLER = new Set(
  "угу ага ммм мм хм эм так ок окей хорошо понятно ясно отлично супер ладно okay ok yeah yep right sure fine great hmm um uh mhm"
    .split(" "),
);

/** A turn of only filler words ("угу", "так, хорошо") starts no request; it still goes
 *  to the model with the next one. "да"/"нет" are answers, not filler. */
export function isFiller(text: string): boolean {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  return words.length <= 3 && words.every((w) => FILLER.has(w));
}
