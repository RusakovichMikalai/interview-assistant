import type { LlmProfile, Settings } from "../shared/settings";
import type { SettingsStore } from "./settings-store";
import type { SecretStore } from "./secret-store";
import {
  addProfile,
  adapterFromProfile,
  buildRouter,
  chainIds,
  profileFromPreset,
  removeProfile,
  startBlocker,
  startWarning,
  testProfile,
  updateProfile,
  type AdapterDeps,
  type CheckState,
  type TestResult,
} from "./llm/presets";
import { listModels } from "./llm/adapters/http";
import type { Router } from "./llm/router";
import type { Timers } from "./llm/timers";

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
  /** Connection check (task 11.5c); absent before the first check. */
  check?: CheckState;
  /** Model ids the provider listed (task 11.5d); absent when there is no list. */
  models?: string[];
}

export interface ProfileList {
  /** In list order, which is the backup order of the chain (task 11.5b). */
  profiles: ProfileRow[];
  /** Why "Start interview" is disabled; absent when the chain can start. */
  startBlocker?: string;
  /** Failed backups; shown under Start, never blocks it (task 11.5c). */
  startWarning?: string;
  /** A check or a model list request is still running; `settled()` returns the final list. */
  pending?: true;
}

export interface NewProfile {
  presetId: string;
  apiKey?: string;
}

export interface ProfileEdit {
  name?: string;
  model?: string;
}

const TEST_REQUEST = { system: "Answer in one word.", turns: [], question: "ping" };

export class Profiles {
  /** In memory: every app start checks again. A dropped entry makes a running check's result stale. */
  private readonly checks = new Map<string, CheckState>();
  private readonly running = new Set<Promise<unknown>>();
  /** Provider model lists, in memory like the checks (task 11.5d). */
  private readonly models = new Map<string, string[]>();
  /** Just added: the first listed model replaces the preset model once. */
  private readonly pickFirst = new Set<string>();

  constructor(
    private readonly store: SettingsStore,
    private readonly secrets: SecretStore,
    private readonly deps: Omit<AdapterDeps, "apiKey"> = {},
  ) {}

  /** Also starts the check of every active profile not checked yet (task 11.5c):
   *  this covers app start, activation and a model change. */
  list(): ProfileList {
    const s = this.store.get();
    for (const p of s.profiles) if (p.active && !this.checks.has(p.id)) void this.test(p.id);
    const blocker = startBlocker(s, this.checks);
    const warning = startWarning(s, this.checks);
    return {
      profiles: s.profiles.map((p) => ({
        id: p.id,
        name: p.name,
        adapter: p.adapter,
        model: p.model ?? "",
        active: p.active,
        primary: p.active && p.id === s.primaryProfileId,
        ...(this.checks.has(p.id) ? { check: this.checks.get(p.id) } : {}),
        ...(this.models.has(p.id) ? { models: this.models.get(p.id) } : {}),
      })),
      ...(blocker ? { startBlocker: blocker } : {}),
      ...(warning ? { startWarning: warning } : {}),
      ...(this.running.size ? { pending: true as const } : {}),
    };
  }

  async add(input: NewProfile): Promise<ProfileList> {
    // Renderer input is untrusted: presetId is checked by profileFromPreset.
    const profile = profileFromPreset({ presetId: String(input?.presetId) });
    const key = str(input.apiKey);
    if (key) {
      profile.keyRef = `profile-${profile.id}`;
      // Key first: a failed settings write leaves an orphan secret, never a dangling keyRef.
      await this.secrets.set(profile.keyRef, key);
    }
    await this.save({ profiles: addProfile(this.store.get().profiles, profile) });
    this.pickFirst.add(profile.id);
    this.loadModels(profile.id);
    return this.list();
  }

  async edit(id: string, patch: ProfileEdit): Promise<ProfileList> {
    const p = this.find(id);
    const next: Partial<LlmProfile> = {};
    if (patch?.name !== undefined) next.name = str(patch.name) || p.name;
    if (patch?.model !== undefined) next.model = str(patch.model) || undefined;
    // A new model checks the profile again.
    if ((patch?.model !== undefined && (next.model ?? "") !== (p.model ?? ""))) this.checks.delete(id);
    // A model the user typed or picked wins over the first listed one.
    if (patch?.model !== undefined) this.pickFirst.delete(id);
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
    this.checks.delete(id);
    this.models.delete(id);
    this.pickFirst.delete(id);
    return list;
  }

  /** Turn a profile on or off for the next interview. The first profile turned
   *  on becomes primary; turning the primary off leaves no primary until one is picked. */
  async setActive(id: string, on: boolean): Promise<ProfileList> {
    this.find(id);
    const s = this.store.get();
    const active = on === true;
    // Turning a profile on checks it again.
    if (!active) this.checks.delete(id);
    const primary = s.primaryProfileId;
    const i = s.profiles.findIndex((p) => p.id === id);
    // Turning the primary off hands the mark to the nearest active profile below, else above.
    const heir = () =>
      (s.profiles.slice(i + 1).find((p) => p.active) ?? s.profiles.slice(0, i).reverse().find((p) => p.active))?.id;
    const nextPrimary = active
      ? primary && s.profiles.some((p) => p.id === primary && p.active) ? primary : id
      : primary === id ? heir() : primary;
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

  /** "Test" button: check again now; the list comes back with the row "checking". */
  check(id: string): ProfileList {
    this.find(id);
    void this.test(id);
    return this.list();
  }

  /** The list once no check is running, for the renderer to repaint the results. */
  async settled(): Promise<ProfileList> {
    // list() may start new checks (a model picked from the list), so wait for those too.
    for (;;) {
      while (this.running.size) await Promise.all(this.running);
      const l = this.list();
      if (!l.pending) return l;
    }
  }

  /** One short request, time to first token or the error text; recorded as the check state. */
  async test(id: string): Promise<TestResult> {
    const mine: CheckState = { state: "checking" };
    if (this.store.get().profiles.some((x) => x.id === id)) this.checks.set(id, mine);
    this.loadModels(id);
    const run = this.runTest(id);
    this.running.add(run);
    try {
      const r = await run;
      // Dropped or replaced meanwhile (edit, deactivate, a newer check): the result is stale.
      if (this.checks.get(id) === mine) this.checks.set(id, r.ok ? { state: "ok", ttftMs: r.ttftMs } : { state: "error", error: r.error });
      return r;
    } finally {
      this.running.delete(run);
    }
  }

  /** Router over the active chain with each profile's key from SecretStore (task 11.6). */
  async router(timers: Timers): Promise<Router> {
    const s = this.store.get();
    const keys = new Map<string, string>();
    for (const id of chainIds(s)) {
      const ref = this.find(id).keyRef;
      const key = ref ? await this.secrets.get(ref) : undefined;
      if (key) keys.set(id, key);
    }
    return buildRouter(s, timers, { ...this.deps, keys });
  }

  private async runTest(id: string): Promise<TestResult> {
    try {
      const p = this.find(id);
      const apiKey = p.keyRef ? await this.secrets.get(p.keyRef) : undefined;
      const adapter = adapterFromProfile(p, { ...this.deps, apiKey });
      try {
        return await testProfile(adapter, TEST_REQUEST);
      } finally {
        // The subscription adapter keeps a warm `claude` process; a check must not leave it behind.
        (adapter as { dispose?: () => void }).dispose?.();
      }
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /** Fetch the provider's model ids in the background. A failed or empty list
   *  drops the choices (free text stays) and never touches the check result. */
  private loadModels(id: string): void {
    const p = this.store.get().profiles.find((x) => x.id === id);
    if (!p || p.adapter === "claude-subscription") return;
    const adapter = p.adapter;
    const run = (async () => {
      try {
        const apiKey = (p.keyRef ? await this.secrets.get(p.keyRef) : undefined) ?? "";
        const ids = await listModels(adapter, { apiKey, baseUrl: p.baseUrl, fetchImpl: this.deps.fetchImpl });
        if (!this.store.get().profiles.some((x) => x.id === id)) return;
        if (!ids.length) throw new Error("empty model list");
        this.models.set(id, ids);
        const cur = this.find(id);
        if (this.pickFirst.delete(id) && cur.model !== ids[0]) {
          this.checks.delete(id); // the new model is checked again if active
          await this.store.save({ ...this.store.get(), profiles: updateProfile(this.store.get().profiles, id, { model: ids[0] }) });
        }
      } catch {
        this.models.delete(id);
      } finally {
        this.pickFirst.delete(id);
      }
    })();
    this.running.add(run);
    void run.finally(() => this.running.delete(run));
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
