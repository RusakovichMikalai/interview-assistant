import type { LlmAdapter } from "../shared/llm";
import type { Router } from "./llm/router";
import { testProfile } from "./llm/presets";

// Interview session in main (task 11.6): the Router over the active chain, plus
// the start check that the overlay notice shows. A subscription head is warmed
// up (warm `claude` process); an API head gets one short request, so a key
// revoked since the LLM tab check shows up at once. A failed head is benched and
// the next profile is checked, like a failover in a turn. The notice names the
// head and follows every later failover.

/** Same values as the renderer's warm-up notice (src/renderer/warmup-notice.ts). */
export type WarmState = "cold" | "warming" | "ready" | "failed";

type Warmable = LlmAdapter & { warmUp(): Promise<void>; readonly warm: boolean };
const isWarmable = (a: LlmAdapter): a is Warmable => typeof (a as Partial<Warmable>).warmUp === "function";

const PING = { system: "Answer in one word.", turns: [], question: "ping" };

export class InterviewSession {
  private state: WarmState;
  private disposed = false;

  constructor(
    readonly router: Router,
    private readonly onWarmState: (s: WarmState, head: string) => void,
  ) {
    const p = this.headAdapter;
    this.state = isWarmable(p) && p.warm ? "ready" : "cold";
    router.onHeadChange = () => this.set(this.state);
  }

  get warmState(): WarmState {
    return this.state;
  }

  /** Checks the head, failing over down the chain; "failed" only when every
   *  profile failed, so the notice offers a retry. A subscription further down
   *  the chain is warmed quietly for a later failover. */
  async warmUp(): Promise<void> {
    if (this.state === "warming" || this.state === "ready") return;
    const first = this.headAdapter;
    for (const a of this.router.adapters()) if (a !== first && isWarmable(a) && !a.warm) a.warmUp().catch(() => {});
    this.set("warming");
    const tried = new Set<string>();
    for (let p = first; !tried.has(p.profileId); p = this.headAdapter) {
      tried.add(p.profileId);
      try {
        await check(p);
        return this.set("ready");
      } catch (e) {
        console.warn(`start check of ${p.profileId} failed: ${(e as Error).message}`);
        if (this.disposed) return;
        this.router.bench(p.profileId, e as Error);
      }
    }
    this.set("failed");
  }

  /** Stops the adapters' processes (the warm `claude` child); later state changes are dropped. */
  dispose(): void {
    this.disposed = true;
    for (const a of this.router.adapters()) (a as { dispose?: () => void }).dispose?.();
  }

  private get headAdapter(): LlmAdapter {
    const id = this.router.head();
    return this.router.adapters().find((a) => a.profileId === id)!;
  }

  private set(s: WarmState): void {
    if (this.disposed) return;
    this.state = s;
    this.onWarmState(s, this.router.head());
  }
}

async function check(a: LlmAdapter): Promise<void> {
  if (isWarmable(a)) return a.warmUp();
  const r = await testProfile(a, PING);
  if (!r.ok) throw new Error(r.error);
}
