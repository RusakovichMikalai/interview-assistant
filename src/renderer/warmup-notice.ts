// Pre-interview warm-up notice for the subscription path (llm-routing spec,
// task 6.15). The first turn of a `claude -p` process pays CLI start plus a cold
// API call (~2.2 s to first token vs 0.6-0.9 s warm), so main warms the session
// as the interview starts and the notice next to the title shows the progress
// and, once done, that the session is warm. The notice has no button: the
// pointer barrier keeps the mouse out of the band (task 8.8), so a failed
// warm-up is retried with the hint hotkey.

export type WarmState = "cold" | "warming" | "ready" | "failed";

export const WARMUP_TEXT: Record<WarmState, string> = {
  cold: "The session is not warmed up yet",
  warming: "Warming up the session…",
  ready: "✓ Session ready",
  failed: "Start check failed: check the connection or the Claude CLI login, then press the hint hotkey (Ctrl+Shift+Space) to retry",
};

/** Paint the notice into `el`; the state class colors it. `llm` names the
 *  profile that takes the next turn and changes on a failover. */
export function renderWarmupNotice(el: HTMLElement, state: WarmState, llm = ""): void {
  el.hidden = false;
  el.className = state;
  if (!llm) return void (el.textContent = WARMUP_TEXT[state]);
  // The name sits in its own span: it is painted gray, the state keeps its color.
  const name = document.createElement("span");
  name.className = "llm";
  name.textContent = `${llm}: `;
  const text = WARMUP_TEXT[state].replace(/^✓ /, "");
  el.replaceChildren(...(state === "ready" ? ["✓ "] : []), name, text);
}
