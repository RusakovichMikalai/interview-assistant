import type { LlmProfile, Settings } from "../shared/settings";
import type { SettingsStore } from "./settings-store";
import type { SecretStore } from "./secret-store";
import {
  addProfile,
  adapterFromProfile,
  profileFromPreset,
  removeProfile,
  startBlocker,
  testProfile,
  updateProfile,
  type AdapterDeps,
  type TestResult,
} from "./llm/presets";

// Profile CRUD behind the renderer IPC (task 11.5). Profiles persist through
// SettingsStore, API keys through SecretStore; nothing returned here carries a
// key, so a key typed in the renderer travels one way only (renderer -> main).

/** What the renderer sees of a profile: no key, only whether one is stored. */
export interface ProfileRow {
  id: string;
  name: string;
  adapter: LlmProfile["adapter"];
  model: string;
  active: boolean;
  primary: boolean;
  hasKey: boolean;
}

export interface ProfileList {
  /** In list order, which is the backup order of the chain (task 11.5b). */
  profiles: ProfileRow[];
  /** Why "Start interview" is disabled; absent when the chain can start. */
  startBlocker?: string;
}

export interface NewProfile {
  presetId: string;
  model?: string;
  apiKey?: string;
}

export interface ProfileEdit {
  name?: string;
  model?: string;
  /** New key; replaces the stored one. Empty keeps the stored key. */
  apiKey?: string;
}

const TEST_REQUEST = { system: "Answer in one word.", turns: [], question: "ping" };

export class Profiles {
  constructor(
    private readonly store: SettingsStore,
    private readonly secrets: SecretStore,
    private readonly deps: Omit<AdapterDeps, "apiKey"> = {},
  ) {}

  list(): ProfileList {
    const s = this.store.get();
    const blocker = startBlocker(s);
    return {
      profiles: s.profiles.map((p) => ({
        id: p.id,
        name: p.name,
        adapter: p.adapter,
        model: p.model ?? "",
        active: p.active,
        primary: p.active && p.id === s.primaryProfileId,
        hasKey: !!p.keyRef,
      })),
      ...(blocker ? { startBlocker: blocker } : {}),
    };
  }

  async add(input: NewProfile): Promise<ProfileList> {
    // Renderer input is untrusted: presetId is checked by profileFromPreset.
    const profile = profileFromPreset({ presetId: String(input?.presetId), model: str(input?.model) || undefined });
    const key = str(input.apiKey);
    if (key) {
      profile.keyRef = `profile-${profile.id}`;
      // Key first: a failed settings write leaves an orphan secret, never a dangling keyRef.
      await this.secrets.set(profile.keyRef, key);
    }
    return this.save({ profiles: addProfile(this.store.get().profiles, profile) });
  }

  async edit(id: string, patch: ProfileEdit): Promise<ProfileList> {
    const p = this.find(id);
    const next: Partial<LlmProfile> = {};
    if (patch?.name !== undefined) next.name = str(patch.name) || p.name;
    if (patch?.model !== undefined) next.model = str(patch.model) || undefined;
    const key = str(patch?.apiKey);
    if (key) {
      next.keyRef = p.keyRef ?? `profile-${p.id}`;
      await this.secrets.set(next.keyRef, key);
    }
    return this.save({ profiles: updateProfile(this.store.get().profiles, id, next) });
  }

  async remove(id: string): Promise<ProfileList> {
    const p = this.find(id);
    const s = this.store.get();
    const list = await this.save({
      profiles: removeProfile(s.profiles, id),
      primaryProfileId: s.primaryProfileId === id ? undefined : s.primaryProfileId,
    });
    if (p.keyRef) await this.secrets.delete(p.keyRef);
    return list;
  }

  /** Turn a profile on or off for the next interview. The first profile turned
   *  on becomes primary; turning the primary off leaves no primary until one is picked. */
  async setActive(id: string, on: boolean): Promise<ProfileList> {
    this.find(id);
    const s = this.store.get();
    const active = on === true;
    const primary = s.primaryProfileId;
    const nextPrimary = active
      ? primary && s.profiles.some((p) => p.id === primary && p.active) ? primary : id
      : primary === id ? undefined : primary;
    return this.save({ profiles: updateProfile(s.profiles, id, { active }), primaryProfileId: nextPrimary });
  }

  async setPrimary(id: string): Promise<ProfileList> {
    if (!this.find(id).active) throw new Error("only an active profile can be primary");
    return this.save({ primaryProfileId: id });
  }

  /** Move a profile one place up (-1) or down (1); the list order is the backup order. */
  async move(id: string, by: number): Promise<ProfileList> {
    if (by !== -1 && by !== 1) throw new Error(`invalid move ${String(by)}`);
    this.find(id);
    const list = [...this.store.get().profiles];
    const i = list.findIndex((p) => p.id === id);
    const j = i + by;
    if (j < 0 || j >= list.length) return this.list();
    [list[i], list[j]] = [list[j], list[i]];
    return this.save({ profiles: list });
  }

  /** "Test" button: one short request, time to first token or the error text. */
  async test(id: string): Promise<TestResult> {
    try {
      const p = this.find(id);
      const apiKey = p.keyRef ? await this.secrets.get(p.keyRef) : undefined;
      return await testProfile(adapterFromProfile(p, { ...this.deps, apiKey }), TEST_REQUEST);
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  private find(id: string): LlmProfile {
    const p = this.store.get().profiles.find((x) => x.id === id);
    if (!p) throw new Error(`unknown profile ${String(id)}`);
    return p;
  }

  // An explicit `primaryProfileId: undefined` clears it: normalizeSettings keeps only a string.
  private async save(patch: Partial<Pick<Settings, "profiles" | "primaryProfileId">>): Promise<ProfileList> {
    await this.store.save({ ...this.store.get(), ...patch });
    return this.list();
  }
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
