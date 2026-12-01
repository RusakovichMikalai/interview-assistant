import type { LlmProfile, ProfileRole, Settings } from "../shared/settings";
import type { SettingsStore } from "./settings-store";
import type { SecretStore } from "./secret-store";
import {
  addProfile,
  adapterFromProfile,
  profileFromPreset,
  removeProfile,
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
  role: ProfileRole;
  hasKey: boolean;
}

export interface ProfileList {
  profiles: ProfileRow[];
  fallbackProfileId?: string;
}

export interface NewProfile {
  presetId: string;
  role: ProfileRole;
  model?: string;
  apiKey?: string;
}

export interface ProfileEdit {
  name?: string;
  model?: string;
  /** New key; replaces the stored one. Empty keeps the stored key. */
  apiKey?: string;
}

const ROLES: ProfileRole[] = ["fast", "deep"];
const TEST_REQUEST = { system: "Answer in one word.", turns: [], question: "ping" };

export class Profiles {
  constructor(
    private readonly store: SettingsStore,
    private readonly secrets: SecretStore,
    private readonly deps: Omit<AdapterDeps, "apiKey"> = {},
  ) {}

  list(): ProfileList {
    const s = this.store.get();
    return {
      profiles: s.profiles.map((p) => ({ id: p.id, name: p.name, adapter: p.adapter, model: p.model ?? "", role: p.role, hasKey: !!p.keyRef })),
      ...(s.fallbackProfileId ? { fallbackProfileId: s.fallbackProfileId } : {}),
    };
  }

  async add(input: NewProfile): Promise<ProfileList> {
    // Renderer input is untrusted: role is checked here, presetId by profileFromPreset.
    if (!ROLES.includes(input?.role)) throw new Error(`invalid role ${String(input?.role)}`);
    const profile = profileFromPreset({ presetId: String(input.presetId), role: input.role, model: str(input.model) || undefined });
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
      fallbackProfileId: s.fallbackProfileId === id ? undefined : s.fallbackProfileId,
    });
    if (p.keyRef) await this.secrets.delete(p.keyRef);
    return list;
  }

  async setFallback(id: string | undefined): Promise<ProfileList> {
    if (id !== undefined) this.find(id);
    return this.save({ fallbackProfileId: id });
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

  // An explicit `fallbackProfileId: undefined` clears it: normalizeSettings keeps only a string.
  private async save(patch: Partial<Pick<Settings, "profiles" | "fallbackProfileId">>): Promise<ProfileList> {
    await this.store.save({ ...this.store.get(), ...patch });
    return this.list();
  }
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
