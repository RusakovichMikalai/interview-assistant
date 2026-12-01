import { beforeEach, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SettingsStore } from "../src/main/settings-store";
import { SecretStore, type Encryptor } from "../src/main/secret-store";
import { Profiles } from "../src/main/profiles";

// Task 11.5: profile CRUD in main; keys go to SecretStore and never come back out.
const enc: Encryptor = {
  isAvailable: () => true,
  encryptString: (p) => Buffer.from(`enc:${p}`, "utf8").reverse(),
  decryptString: (e) => Buffer.from(e).reverse().toString("utf8").replace(/^enc:/, ""),
};
const KEY = "sk-very-secret-123";

// Fake provider for the connection checks (11.5c): a URL containing a `failing` entry answers 401.
// `/models` answers `listed` (11.5d), or 404 while it is null.
let failing: string[] = [];
let listed: string[] | null = null;
let listCalls: string[] = [];
const fetchImpl = (async (url: string | URL) =>
  String(url).endsWith("/models")
    ? (listCalls.push(String(url)), listed ? Response.json({ data: listed.map((id) => ({ id })) }) : new Response("", { status: 404 }))
    : failing.some((f) => String(url).includes(f))
    ? new Response("bad key", { status: 401 })
    : new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "pong" } }] })}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      })) as typeof fetch;
const noCheck = <T extends { check?: unknown }>({ check: _c, ...rest }: T) => rest;

let dir: string;
let open: () => Promise<{ profiles: Profiles; secrets: SecretStore }>;

beforeEach(async () => {
  failing = [];
  listed = null;
  listCalls = [];
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "ia-profiles-"));
  open = async () => {
    const store = new SettingsStore(path.join(dir, "settings.json"));
    await store.load();
    const secrets = new SecretStore(path.join(dir, "secrets.json"), enc);
    return { profiles: new Profiles(store, secrets, { fetchImpl }), secrets };
  };
});

describe("Profiles (11.5)", () => {
  it("adds a profile with a key that survives a restart and never leaves main", async () => {
    const { profiles } = await open();
    const added = await profiles.add({ presetId: "deepseek", apiKey: ` ${KEY} ` });
    expect(added.profiles).toEqual([
      { id: expect.any(String), name: "DeepSeek", adapter: "openai-compatible", model: "deepseek-chat", active: false, primary: false },
    ]);
    expect(added.startBlocker).toMatch(/primary/);
    expect(JSON.stringify(added)).not.toContain(KEY);
    expect(await fs.readFile(path.join(dir, "settings.json"), "utf8")).not.toContain(KEY);
    const settled = await profiles.settled();

    const again = await open(); // restart: fresh stores over the same files
    expect(again.profiles.list()).toEqual(settled);
    const ref = JSON.parse(await fs.readFile(path.join(dir, "settings.json"), "utf8")).profiles[0].keyRef;
    expect(await again.secrets.get(ref)).toBe(KEY);
  });

  it("edits name and model, deletes the profile with its key and clears the primary", async () => {
    const { profiles, secrets } = await open();
    const { profiles: [p] } = await profiles.add({ presetId: "groq", apiKey: KEY });
    const ref = JSON.parse(await fs.readFile(path.join(dir, "settings.json"), "utf8")).profiles[0].keyRef;
    expect((await profiles.edit(p.id, { name: "Mine", model: "m2" })).profiles[0]).toMatchObject({ name: "Mine", model: "m2" });
    expect((await profiles.setActive(p.id, true)).profiles[0].primary).toBe(true);
    const gone = await profiles.remove(p.id);
    expect(gone.profiles).toEqual([]);
    expect(gone.startBlocker).toMatch(/primary/);
    expect(await secrets.get(ref)).toBeUndefined();
  });

  it("never changes a stored key on edit; a key changes only by delete and add (11.5f)", async () => {
    const { profiles, secrets } = await open();
    const { profiles: [p] } = await profiles.add({ presetId: "groq", apiKey: KEY });
    const ref = JSON.parse(await fs.readFile(path.join(dir, "settings.json"), "utf8")).profiles[0].keyRef;
    // A renderer that still sends a key is ignored.
    await profiles.edit(p.id, { name: "G", apiKey: "sk-new" } as never);
    expect(await secrets.get(ref)).toBe(KEY);
  });

  it("rejects bad renderer input", async () => {
    const { profiles } = await open();
    await expect(profiles.add({ presetId: "nope" })).rejects.toThrow(/unknown preset/);
    const { profiles: [p] } = await profiles.add({ presetId: "groq" });
    await expect(profiles.move(p.id, 2)).rejects.toThrow(/invalid move/);
    await expect(profiles.setPrimary(p.id)).rejects.toThrow(/active/);
    await expect(profiles.edit("missing", { name: "x" })).rejects.toThrow(/unknown profile/);
  });

  it("activates, picks the primary and reorders; all of it survives a restart (11.5b)", async () => {
    const { profiles } = await open();
    const { profiles: [a] } = await profiles.add({ presetId: "groq" });
    const { profiles: [, b] } = await profiles.add({ presetId: "ollama" });
    const { profiles: [, , c] } = await profiles.add({ presetId: "deepseek" });

    // The first profile turned on becomes primary; later ones are backups.
    let l = await profiles.setActive(b.id, true);
    expect(l.profiles.map((x) => [x.active, x.primary])).toEqual([[false, false], [true, true], [false, false]]);
    expect((await profiles.settled()).startBlocker).toBeUndefined();
    await profiles.setActive(c.id, true);
    l = await profiles.setPrimary(c.id);
    expect(l.profiles.map((x) => x.primary)).toEqual([false, false, true]);

    // Move c to the top; a move past the end is a no-op.
    await profiles.move(c.id, -1);
    l = await profiles.move(c.id, -1);
    expect(l.profiles.map((x) => x.id)).toEqual([c.id, a.id, b.id]);
    expect((await profiles.move(c.id, -1)).profiles.map((x) => x.id)).toEqual([c.id, a.id, b.id]);

    const again = await open(); // checks live in memory only
    const restarted = again.profiles.list();
    expect(restarted.profiles.map(noCheck)).toEqual(l.profiles.map(noCheck));
    expect(restarted.profiles.filter((x) => x.active).map((x) => x.check)).toEqual([{ state: "checking" }, { state: "checking" }]);

  });

  it("hands the primary to the nearest active profile below, else above; none left means no primary (11.5e)", async () => {
    const { profiles } = await open();
    const ids: string[] = [];
    for (const presetId of ["groq", "ollama", "deepseek", "cerebras"]) ids.push((await profiles.add({ presetId })).profiles.at(-1)!.id);
    const [a, b, c, d] = ids;
    const primary = (l: { profiles: { id: string; primary?: boolean }[] }) => l.profiles.find((x) => x.primary)?.id;
    for (const id of [a, b, d]) await profiles.setActive(id, true);
    await profiles.setPrimary(b);

    // below: c is inactive, so d takes it
    expect(primary(await profiles.setActive(b, false))).toBe(d);
    // none below d: the nearest active above (a)
    expect(primary(await profiles.setActive(d, false))).toBe(a);
    // a backup turned off leaves the primary alone
    await profiles.setActive(c, true);
    expect(primary(await profiles.setActive(c, false))).toBe(a);
    // no other active profile: no primary, Start blocked
    const l = await profiles.setActive(a, false);
    expect(primary(l)).toBeUndefined();
    expect(l.startBlocker).toMatch(/primary/);
  });

  it("Test reports an error as text instead of throwing", async () => {
    const { profiles } = await open();
    expect(await profiles.test("missing")).toEqual({ ok: false, error: "unknown profile missing" });
  });

  it("checks active profiles, blocks on the primary, warns on a backup (11.5c)", async () => {
    const { profiles } = await open();
    const { profiles: [o] } = await profiles.add({ presetId: "ollama" });
    const { profiles: [, d] } = await profiles.add({ presetId: "deepseek", apiKey: KEY });
    expect(o.check).toBeUndefined(); // inactive profiles are not checked on their own

    await profiles.setActive(o.id, true);
    let l = await profiles.setActive(d.id, true);
    expect(l.profiles[1].check).toEqual({ state: "checking" });
    expect(profiles.check(o.id).startBlocker).toMatch(/Checking/);
    l = await profiles.settled();
    expect(l.profiles.map((x) => x.check?.state)).toEqual(["ok", "ok"]);
    expect(l.startBlocker).toBeUndefined();
    expect(JSON.stringify(l)).not.toContain(KEY);

    // A re-check that fails: the backup warns and stays in the chain.
    failing = ["deepseek"];
    expect(profiles.check(d.id).profiles[1].check).toEqual({ state: "checking" });
    l = await profiles.settled();
    expect(l.profiles[1]).toMatchObject({ active: true, check: { state: "error" } });
    expect(l.startBlocker).toBeUndefined();
    expect(l.startWarning).toMatch(/DeepSeek/);
    // A name change keeps the result.
    expect((await profiles.edit(d.id, { name: "DS" })).profiles[1].check?.state).toBe("error");

    // "Test" re-runs the primary's check; a failed primary blocks with the way out.
    failing = ["11434"];
    expect(profiles.check(o.id).profiles[0].check).toEqual({ state: "checking" });
    l = await profiles.settled();
    expect(l.startBlocker).toMatch(/failed the connection check.*Pick another primary model or fix the key/);

    // Deactivating drops the result; activating checks again.
    l = await profiles.setActive(d.id, false);
    expect(l.profiles[1].check).toBeUndefined();
    expect((await profiles.setActive(d.id, true)).profiles[1].check).toEqual({ state: "checking" });
  });

  it("offers the provider's models, picks the first right after Add, never changes a chosen one (11.5d)", async () => {
    const { profiles } = await open();
    listed = ["deepseek-flash", "deepseek-v4-pro"];
    const added = await profiles.add({ presetId: "deepseek", apiKey: KEY });
    expect(added.pending).toBe(true);
    expect(added.profiles[0].model).toBe("deepseek-chat"); // the preset model until the list arrives
    let l = await profiles.settled();
    expect(l.pending).toBeUndefined();
    expect(l.profiles[0]).toMatchObject({ model: "deepseek-flash", models: ["deepseek-flash", "deepseek-v4-pro"] });
    expect(listCalls).toEqual(["https://api.deepseek.com/v1/models"]);

    // A chosen model survives later checks and a reordered list.
    const id = l.profiles[0].id;
    await profiles.edit(id, { model: "deepseek-v4-pro" });
    listed = ["deepseek-v5", "deepseek-flash"];
    await profiles.setActive(id, true);
    profiles.check(id);
    l = await profiles.settled();
    expect(l.profiles[0]).toMatchObject({ model: "deepseek-v4-pro", models: ["deepseek-v5", "deepseek-flash"], check: { state: "ok" } });
    expect(JSON.stringify(l)).not.toContain(KEY);
  });

  it("keeps free text and the check result when the list fails or is empty; no list for the subscription (11.5d)", async () => {
    const { profiles } = await open();
    const { profiles: [o] } = await profiles.add({ presetId: "ollama" });
    await profiles.setActive(o.id, true);
    let l = await profiles.settled();
    expect(l.profiles[0]).toMatchObject({ model: "llama3.1", check: { state: "ok" } });
    expect(l.profiles[0].models).toBeUndefined();

    listed = [];
    profiles.check(o.id);
    l = await profiles.settled();
    expect(l.profiles[0].models).toBeUndefined();
    expect(l.profiles[0].check?.state).toBe("ok");

    listCalls = [];
    await profiles.add({ presetId: "claude-subscription" });
    l = await profiles.settled();
    expect(l.profiles[1]).toMatchObject({ model: "claude-sonnet-5-5" });
    expect(listCalls).toEqual([]);
  });
});
