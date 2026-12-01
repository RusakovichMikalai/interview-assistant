// App states (app-shell spec, design D9, task 11.10). Main owns the state; the
// renderer only shows it. Settings-changing IPC handlers are wrapped in
// `lockedInInterview` so a stray renderer call cannot change settings mid-call.

export type AppState = "settings" | "interview";

export class AppShell {
  state: AppState = "settings";

  /** Wrap a settings-changing handler: it throws while the app is in Interview,
   *  before the handler runs, so nothing is saved. */
  lockedInInterview<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    return (...args) => {
      if (this.state === "interview") throw new Error("Settings are locked during an interview");
      return fn(...args);
    };
  }
}
