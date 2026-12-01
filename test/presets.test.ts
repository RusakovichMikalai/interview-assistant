import { describe, expect, it } from "vitest";
import {
  PRESETS,
  addProfile,
  adapterFromProfile,
  buildRouter,
  chainIds,
  findPreset,
  profileFromPreset,
  removeProfile,
  startBlocker,
  testProfile,
  updateProfile,
} from "../src/main/llm/presets";
import { DEFAULT_SETTINGS, type LlmProfile, type Settings } from "../src/shared/settings";
import { ManualTimers } from "../src/main/llm/timers";
import type { LlmAdapter, StreamSession } from "../src/shared/llm";

const req = { system: "s", turns: [], question: "q" };

function okAdapter(chunks: string[]): LlmAdapter {
  return {
    profileId: "p",
    kind: "openai-compatible",
    start(): StreamSession {
      async function* gen() {
        for (const c of chunks) yield c;
      }
      return { tokens: gen(), abort() {} };
    },
  };
}

function errAdapter(msg: string): LlmAdapter {
  return {
    profileId: "p",
    kind: "anthropic",
    start(): StreamSession {
      async function* gen(): AsyncIterableIterator<string> {
        throw new Error(msg);
      }
      return { tokens: gen(), abort() {} };
    },
  };
}

describe("presets (6.1)", () => {
  it("offers the required providers", () => {
    const ids = PRESETS.map((p) => p.id);
    expect(ids).toEqual(["claude-haiku", "claude-sonnet", "claude-opus", "deepseek", "groq", "cerebras", "openrouter", "ollama", "custom"]);
  });

  it("seeds a DeepSeek profile with its base URL and an editable model", () => {
    const p = profileFromPreset({ presetId: "deepseek", keyRef: "k1" });
    expect(p.adapter).toBe("openai-compatible");
    expect(p.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(p.model).toBe("deepseek-chat");
    expect(p.keyRef).toBe("k1");
    expect(p.id).toMatch(/[0-9a-f-]{36}/);
  });

  it("uses an explicit model over the preset default", () => {
    const p = profileFromPreset({ presetId: "ollama", model: "qwen2.5" });
    expect(p.model).toBe("qwen2.5");
    expect(p.baseUrl).toBe("http://localhost:11434/v1");
  });

  it("gives the Anthropic preset no base URL", () => {
    expect(findPreset("claude-haiku")!.baseUrl).toBeUndefined();
    expect(profileFromPreset({ presetId: "claude-haiku" }).baseUrl).toBeUndefined();
  });

  it("rejects an unknown preset", () => {
    expect(() => profileFromPreset({ presetId: "nope" })).toThrow(/unknown preset/);
  });
});

describe("profile CRUD (6.1)", () => {
  const a: LlmProfile = { id: "a", name: "A", adapter: "anthropic", active: true };
  const b: LlmProfile = { id: "b", name: "B", adapter: "openai-compatible", active: false };

  it("adds, updates and removes without mutating the input", () => {
    const list = addProfile([a], b);
    expect(list).toEqual([a, b]);

    const renamed = updateProfile(list, "a", { name: "A2", id: "hack" } as never);
    expect(renamed.find((p) => p.id === "a")!.name).toBe("A2");
    expect(renamed.find((p) => p.id === "a")!.id).toBe("a"); // id is not patchable

    expect(removeProfile(list, "a")).toEqual([b]);
    expect(list).toEqual([a, b]); // original untouched
  });
});

describe("test profile TTFT (6.1)", () => {
  it("returns the time to first token in ms", async () => {
    let i = 0;
    const now = () => [0, 450][i++];
    expect(await testProfile(okAdapter(["hi", "there"]), req, now)).toEqual({ ok: true, ttftMs: 450 });
  });

  it("returns the error text on failure", async () => {
    expect(await testProfile(errAdapter("boom"), req)).toEqual({ ok: false, error: "boom" });
  });

  it("reports an empty response", async () => {
    expect(await testProfile(okAdapter([]), req)).toEqual({ ok: false, error: "empty response" });
  });
});

describe("adapterFromProfile (6.1 extension point)", () => {
  const base = { id: "p", name: "n" as const };
  it("builds an adapter for each kind, carrying the profile id", () => {
    const anth = adapterFromProfile({ ...base, adapter: "anthropic", model: "claude-haiku-5-5" }, { apiKey: "k" });
    expect(anth.kind).toBe("anthropic");
    expect(anth.profileId).toBe("p");
    const oai = adapterFromProfile({ ...base, adapter: "openai-compatible", baseUrl: "http://x/v1", model: "m" }, { apiKey: "k" });
    expect(oai.kind).toBe("openai-compatible");
    const sub = adapterFromProfile({ ...base, adapter: "claude-subscription" }, { spawn: () => { throw new Error("no spawn in test"); } });
    expect(sub.kind).toBe("claude-subscription");
  });
  it("rejects a subscription profile without a spawn fn", () => {
    expect(() => adapterFromProfile({ ...base, adapter: "claude-subscription" })).toThrow(/spawn/);
  });
  it("every preset's adapter kind is dispatchable", () => {
    for (const p of PRESETS) {
      const profile = profileFromPreset({ presetId: p.id, model: p.model || "m" });
      expect(() => adapterFromProfile(profile, { apiKey: "k", spawn: () => { throw new Error("x"); } })).not.toThrow();
    }
  });
});

describe("single chain (11.5b)", () => {
  const noSpawn = () => { throw new Error("no spawn in test"); };
  const prof = (id: string, active: boolean, adapter: LlmProfile["adapter"] = "openai-compatible"): LlmProfile =>
    ({ id, name: id, adapter, active, ...(adapter === "openai-compatible" ? { baseUrl: "http://x/v1", model: "m" } : {}) });
  const settings = (profiles: LlmProfile[], primaryProfileId?: string): Settings => ({ ...DEFAULT_SETTINGS, profiles, primaryProfileId });

  it("puts the primary first, then the other active profiles in list order", () => {
    const s = settings([prof("a", true), prof("off", false), prof("sub", true, "claude-subscription"), prof("c", true)], "sub");
    expect(chainIds(s)).toEqual(["sub", "a", "c"]);
    expect(buildRouter(s, new ManualTimers(), { spawn: noSpawn }).chainProfileIds()).toEqual(["sub", "a", "c"]);
  });

  it("has no chain without an active primary", () => {
    expect(chainIds(settings([prof("a", true)]))).toEqual([]);
    expect(chainIds(settings([prof("a", false)], "a"))).toEqual([]);
  });

  it("names why the interview cannot start", () => {
    expect(startBlocker(settings([prof("a", true)]))).toMatch(/primary/);
    expect(startBlocker(settings([prof("sub", true, "claude-subscription"), prof("b", false)], "sub"))).toMatch(/backup/);
    expect(startBlocker(settings([prof("sub", true, "claude-subscription"), prof("b", true)], "sub"))).toBeUndefined();
    expect(startBlocker(settings([prof("a", true)], "a"))).toBeUndefined();
  });
});
