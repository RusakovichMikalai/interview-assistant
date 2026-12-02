// Focus-free global hotkeys for in-session actions (capture-invisibility spec,
// task 8.3). globalShortcut registers an OS-level accelerator, so a press never
// moves focus away from the call window - the whole point of this layer. The
// action set, default accelerators and validation are pure data; registration is
// a thin wrapper over electron globalShortcut, injected so the mapping can be
// unit-tested without Electron.

export type HotkeyAction =
  | "hint"
  | "scroll-up"
  | "scroll-down"
  | "scroll-left"
  | "scroll-right"
  | "toggle-hide"
  | "toggle-click-through"
  | "toggle-mic"
  | "stop-interview"
  | "quit";

export const HOTKEY_ACTIONS: readonly HotkeyAction[] = [
  "hint",
  "scroll-up",
  "scroll-down",
  "scroll-left",
  "scroll-right",
  "toggle-hide",
  "toggle-click-through",
  "toggle-mic",
  "stop-interview",
  "quit",
];

export type HotkeyBindings = Record<HotkeyAction, string>;

export const DEFAULT_BINDINGS: HotkeyBindings = {
  hint: "CommandOrControl+Shift+Space",
  "scroll-up": "CommandOrControl+Shift+Up",
  "scroll-down": "CommandOrControl+Shift+Down",
  // 11.8f: sideways scroll of a diagram wider than the hint window.
  "scroll-left": "CommandOrControl+Shift+Left",
  "scroll-right": "CommandOrControl+Shift+Right",
  "toggle-hide": "CommandOrControl+Shift+H",
  "toggle-click-through": "CommandOrControl+Shift+T",
  // 11.10b: X, not M - Ctrl+Shift+M is the Teams mute and a global binding would steal it.
  "toggle-mic": "CommandOrControl+Shift+X",
  // App shell (11.10): back to the Settings state; the band is mouse-free, so it needs a key.
  "stop-interview": "CommandOrControl+Shift+E",
  // Linux band (8.12): the pointer barrier keeps the mouse off the close button, so quit needs a key.
  quit: "CommandOrControl+Shift+Q",
};

/** Reasons a binding map is unusable: an action with no accelerator, or two
 *  actions sharing one (the OS silently fails the second register). */
export function validateBindings(bindings: HotkeyBindings): string[] {
  const errors: string[] = [];
  const seen = new Map<string, HotkeyAction>();
  for (const action of HOTKEY_ACTIONS) {
    const accel = bindings[action];
    if (!accel) {
      errors.push(`missing binding for ${action}`);
      continue;
    }
    const other = seen.get(accel);
    if (other) errors.push(`duplicate accelerator ${accel} for ${action} and ${other}`);
    else seen.set(accel, action);
  }
  return errors;
}

export interface GlobalShortcut {
  register(accelerator: string, callback: () => void): boolean;
  unregisterAll(): void;
}

/** Register every action's accelerator. Throws on invalid bindings rather than
 *  register a broken subset. Returns the accelerators the OS refused (usually a
 *  conflict with another app), so the caller can warn the user. */
export function registerHotkeys(
  gs: GlobalShortcut,
  bindings: HotkeyBindings,
  handlers: Record<HotkeyAction, () => void>,
): string[] {
  const errors = validateBindings(bindings);
  if (errors.length) throw new Error(`invalid hotkey bindings: ${errors.join("; ")}`);
  const failed: string[] = [];
  for (const action of HOTKEY_ACTIONS) {
    const accel = bindings[action];
    if (!gs.register(accel, handlers[action])) failed.push(accel);
  }
  return failed;
}
