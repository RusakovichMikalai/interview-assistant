import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildRouter } from "../src/main/llm/presets";
import { ManualTimers } from "../src/main/llm/timers";
import { InterviewSession, type WarmState } from "../src/main/session";
import { SettingsStore } from "../src/main/settings-store";
import { SecretStore, type Encryptor } from "../src/main/secret-store";
import { Profiles } from "../src/main/profiles";
import { DEFAULT_SETTINGS, type LlmProfile, type Settings } from "../src/shared/settings";
import { flush, spawner } from "./fake-claude";

// Task 11.6: session start builds the Router from the active chain; the warm-up
// notice drives the subscription adapter's warm-up (cold -> warming -> ready / failed).
const sub: LlmProfile = { id: "sub", name: "sub", adapter: "claude-subscription", active: true };
const api: LlmProfile = { id: "api", name: "api", adapter: "openai-compatible", baseUrl: "http://x/v1", model: "m", active: true };
const settings = (profiles: LlmProfile[]): Settings => ({ ...DEFAULT_SETTINGS, profiles, primaryProfileId: profiles[0].id });

const sse = (text: string) =>
  new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
const okFetch = (async () => sse("pong")) as typeof fetch;

function subSession(chain: LlmProfile[] = [sub, api], fetchImpl: typeof fetch = okFetch) {
  const sp = spawner();
  const states: WarmState[] = [];
  const heads: string[] = [];
  const s = new InterviewSession(buildRouter(settings(chain), new ManualTimers(), { spawn: sp.spawn, fetchImpl }), (st, h) => {
    states.push(st);
    heads.push(h);
  });
  return { sp, states, heads, s };
}
// Finishes the ping on the newest CLI child (a failed one may have been replaced).
const pingDone = (sp: ReturnType<typeof spawner>) => {
  const c = sp.children.at(-1)!;
  c.emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } } });
  c.emit({ type: "result", subtype: "success", is_error: false, result: "ok" });
};

describe("InterviewSession warm-up (11.6)", () => {
  it("goes cold -> warming -> ready with a fake CLI", async () => {
    const { sp, states, s } = subSession();
    expect(s.router.chainProfileIds()).toEqual(["sub", "api"]);
    expect(s.warmState).toBe("cold");
    const w = s.warmUp();
    await flush();
    expect(s.warmState).toBe("warming");
    pingDone(sp);
    await w;
    expect(states).toEqual(["warming", "ready"]);
    await s.warmUp(); // ready: no second ping
    expect(sp.children[0].writes).toHaveLength(1);
  });

  it("fails over to the next profile when the subscription head fails the start check", async () => {
    const { sp, states, heads, s } = subSession();
    const w = s.warmUp();
    await flush();
    sp.children[0].emit({ type: "result", is_error: true, result: "Not logged in · Please run /login" });
    await w;
    expect(states.at(-1)).toBe("ready");
    expect(heads.at(-1)).toBe("api");
    expect(s.router.head()).toBe("api");
  });

  it("reports failed when the whole chain fails, then retries", async () => {
    const { sp, states, s } = subSession([sub]);
    const w = s.warmUp();
    await flush();
    sp.children[0].emit({ type: "result", is_error: true, result: "Not logged in · Please run /login" });
    await w;
    expect(states).toEqual(["warming", "failed"]);
    const retry = s.warmUp();
    await flush();
    expect(s.warmState).toBe("warming");
    expect(sp.count).toBe(2); // logged out: the retry spawns a fresh CLI
    pingDone(sp);
    await retry;
    expect(s.warmState).toBe("ready");
  });

  it("checks an API primary with one request at start", async () => {
    let status = 401;
    const fetchImpl = (async () => (status === 200 ? sse("pong") : new Response("bad key", { status }))) as typeof fetch;
    const states: WarmState[] = [];
    const s = new InterviewSession(buildRouter(settings([api]), new ManualTimers(), { fetchImpl }), (st) => states.push(st));
    expect(s.warmState).toBe("cold");
    await s.warmUp();
    expect(states).toEqual(["warming", "failed"]);
    status = 200;
    await s.warmUp(); // the retry
    expect(states).toEqual(["warming", "failed", "warming", "ready"]);
  });

  it("drops state changes after dispose", async () => {
    const { sp, states, s } = subSession();
    const w = s.warmUp();
    await flush();
    s.dispose();
    pingDone(sp);
    await w;
    expect(states).toEqual(["warming"]);
  });
});

describe("Router head (11.6)", () => {
  it("reports the new head after a failover in a turn", async () => {
    const api2: LlmProfile = { ...api, id: "api2", name: "api2", baseUrl: "http://y/v1" };
    const fetchImpl = (async (url: string | URL) => (String(url).startsWith("http://x") ? new Response("down", { status: 500 }) : sse("hi"))) as typeof fetch;
    const router = buildRouter(settings([api, api2]), new ManualTimers(), { fetchImpl });
    const heads: string[] = [];
    router.onHeadChange = (h) => heads.push(h);
    const r = await router.run({ system: "s", turns: [], question: "q" });
    for await (const _ of r.stream) void _;
    expect(r.source).toBe("api2");
    expect(heads).toEqual(["api2"]);
    expect(router.head()).toBe("api2");
  });
});

describe("Profiles.router (11.6)", () => {
  it("builds the chain with each profile's own stored key", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ia-session-"));
    const store = new SettingsStore(path.join(dir, "settings.json"));
    await store.load();
    const enc: Encryptor = { isAvailable: () => true, encryptString: (p) => Buffer.from(p), decryptString: (e) => Buffer.from(e).toString() };
    const auth: string[] = [];
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      auth.push(new Headers(init?.headers).get("authorization") ?? "");
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "hi" } }] })}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    }) as typeof fetch;
    const profiles = new Profiles(store, new SecretStore(path.join(dir, "secrets.json"), enc), { fetchImpl });
    const { profiles: [p] } = await profiles.add({ presetId: "groq", apiKey: "k-groq" });
    await profiles.setActive(p.id, true);
    await profiles.settled();
    auth.length = 0;
    const router = await profiles.router(new ManualTimers());
    expect(router.chainProfileIds()).toEqual([p.id]);
    const r = await router.run({ system: "s", turns: [], question: "q" });
    for await (const _ of r.stream) void _;
    expect(auth).toContain("Bearer k-groq");
  });
});
