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

let dir: string;
let open: () => Promise<{ profiles: Profiles; secrets: SecretStore }>;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "ia-profiles-"));
  open = async () => {
    const store = new SettingsStore(path.join(dir, "settings.json"));
    await store.load();
    const secrets = new SecretStore(path.join(dir, "secrets.json"), enc);
    return { profiles: new Profiles(store, secrets), secrets };
  };
});

describe("Profiles (11.5)", () => {
  it("adds a profile with a key that survives a restart and never leaves main", async () => {
    const { profiles } = await open();
    const added = await profiles.add({ presetId: "deepseek", apiKey: ` ${KEY} ` });
    expect(added.profiles).toEqual([
      { id: expect.any(String), name: "DeepSeek", adapter: "openai-compatible", model: "deepseek-chat", active: false, primary: false, hasKey: true },
    ]);
    expect(added.startBlocker).toMatch(/primary/);
    expect(JSON.stringify(added)).not.toContain(KEY);
    expect(await fs.readFile(path.join(dir, "settings.json"), "utf8")).not.toContain(KEY);

    const again = await open(); // restart: fresh stores over the same files
    expect(again.profiles.list()).toEqual(added);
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

  it("replaces the key on edit, keeps it when the field is empty, and adds one to a keyless profile", async () => {
    const { profiles, secrets } = await open();
    const { profiles: [p] } = await profiles.add({ presetId: "groq", apiKey: KEY });
    const ref = async () => JSON.parse(await fs.readFile(path.join(dir, "settings.json"), "utf8")).profiles[0].keyRef;
    const r1 = await ref();
    expect(JSON.stringify(await profiles.edit(p.id, { apiKey: " sk-new " }))).not.toContain("sk-new");
    expect(await ref()).toBe(r1);
    expect(await secrets.get(r1)).toBe("sk-new");
    await profiles.edit(p.id, { apiKey: "  " });
    expect(await secrets.get(r1)).toBe("sk-new");

    const { profiles: [, o] } = await profiles.add({ presetId: "ollama" });
    expect(o.hasKey).toBe(false);
    expect((await profiles.edit(o.id, { apiKey: "k2" })).profiles[1].hasKey).toBe(true);
    expect(await secrets.get(`profile-${o.id}`)).toBe("k2");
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
    expect(l.startBlocker).toBeUndefined();
    await profiles.setActive(c.id, true);
    l = await profiles.setPrimary(c.id);
    expect(l.profiles.map((x) => x.primary)).toEqual([false, false, true]);

    // Move c to the top; a move past the end is a no-op.
    await profiles.move(c.id, -1);
    l = await profiles.move(c.id, -1);
    expect(l.profiles.map((x) => x.id)).toEqual([c.id, a.id, b.id]);
    expect((await profiles.move(c.id, -1)).profiles.map((x) => x.id)).toEqual([c.id, a.id, b.id]);

    const again = await open();
    expect(again.profiles.list()).toEqual(l);

    // Turning the primary off leaves no primary until one is picked.
    l = await again.profiles.setActive(c.id, false);
    expect(l.profiles.some((x) => x.primary)).toBe(false);
    expect(l.startBlocker).toMatch(/primary/);
  });

  it("Test reports an error as text instead of throwing", async () => {
    const { profiles } = await open();
    expect(await profiles.test("missing")).toEqual({ ok: false, error: "unknown profile missing" });
  });
});
