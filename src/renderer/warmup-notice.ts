// Pre-interview warm-up notice for the subscription path (llm-routing spec,
// task 6.15). The first turn of a `claude -p` process pays CLI start plus a cold
// API call (~2.2 s to first token vs 0.6-0.9 s warm), so the overlay asks the
// user to warm the session before the interview. The notice stays until the
// warm-up ping completes; a failed warm-up keeps it visible with a retry.

export type WarmState = "cold" | "warming" | "ready" | "failed";

export const WARMUP_TEXT: Record<Exclude<WarmState, "ready">, string> = {
  cold: "Warm up the session before the interview",
  warming: "Warming up the session…",
  failed: "Warm-up failed, check the Claude CLI login and retry",
};

/** Paint the notice into `el`; `onWarm` runs the warm-up (adapter.warmUp via IPC). */
export function renderWarmupNotice(el: HTMLElement, state: WarmState, onWarm: () => void): void {
  el.hidden = state === "ready";
  if (state === "ready") return el.replaceChildren();
  const text = document.createElement("span");
  text.textContent = WARMUP_TEXT[state];
  const nodes: HTMLElement[] = [text];
  if (state !== "warming") {
    const btn = document.createElement("button");
    btn.textContent = state === "failed" ? "Retry" : "Warm up";
    btn.addEventListener("click", onWarm);
    nodes.push(btn);
  }
  el.replaceChildren(...nodes);
}
