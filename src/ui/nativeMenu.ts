/**
 * The macOS menu bar, RENDERED FROM the in-window menu tree — never a copy of it.
 *
 * ## ⚠⚠⚠ THE WHOLE POINT IS THAT THERE IS STILL ONE DEFINITION
 *
 * macOS wants an app's menus in the system bar, and this app shipped Tauri's
 * STOCK default there — File / Edit / View / Window / Help, none of them this
 * product's commands — while the real menus lived inside the window. Two menu
 * bars, one hollow.
 *
 * The tempting fix is to declare the menus again in Rust. **That is the defect
 * this codebase keeps rediscovering**: `toolList.ts`'s `key:` and `Viewport`'s
 * keymap were two copies that disagreed, and Stamp advertised a shortcut that
 * did nothing for as long as nobody compared them. A second menu declaration
 * would be that failure with every label, every disabled rule and every
 * checkmark in it.
 *
 * ▶ So `MenuBar.tsx`'s `menus` stays the one definition and this SERIALISES it.
 * Rust builds the bar (`appmenu.rs`) and echoes back the id of whatever was
 * chosen; the action never leaves this side.
 *
 * ⚠ The platform gate is HERE, at the call site — Windows and Linux simply never
 * call it and keep the in-window bar, which is their convention.
 */
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isPopoutWindow } from "./shell/popout";

/** Is this the macOS build? ⚠ Same test `MenuBar.tsx` already uses for ⌘ vs Ctrl. */
export function isMac(): boolean {
  return typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("mac");
}

/** Are we inside the Tauri shell at all? The browser build has no native bar. */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** The shape `appmenu.rs` deserialises. */
export interface NativeItem {
  id: string;
  label: string;
  accelerator?: string;
  enabled: boolean;
  /** Present only for CHECK rows — `undefined` means an ordinary row. */
  checked?: boolean;
  separatorBefore: boolean;
  children: NativeItem[];
}
export interface NativeMenu {
  label: string;
  items: NativeItem[];
}

/** What the in-window menu gives us. Structural, so `MenuBar` need not export its type. */
interface SourceItem {
  label: string;
  shortcut?: string;
  action?: () => void;
  disabled?: boolean;
  checked?: boolean;
  separatorBefore?: boolean;
  header?: boolean;
  children?: SourceItem[];
}
interface SourceMenu {
  label: string;
  items: SourceItem[];
}

/**
 * `"⌘+Shift+S"` / `"Ctrl+O"` → Tauri's `"CmdOrCtrl+Shift+S"`.
 *
 * ⚠ `CmdOrCtrl`, not `Cmd`: the same portability reason `keymap.ts` stores `Mod`
 * rather than a platform's spelling. ⚠ Returns `undefined` for anything it does
 * not fully understand — a WRONG accelerator is worse than none, because the
 * menu would then advertise a key that does something else.
 */
export function toAccelerator(shortcut: string | undefined): string | undefined {
  if (!shortcut) return undefined;
  const parts = shortcut.split("+").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return undefined;
  const out: string[] = [];
  const key = parts.pop() as string;
  for (const p of parts) {
    const l = p.toLowerCase();
    if (p === "⌘" || l === "cmd" || l === "ctrl" || l === "mod" || l === "command") out.push("CmdOrCtrl");
    else if (p === "⇧" || l === "shift") out.push("Shift");
    else if (p === "⌥" || l === "alt" || l === "option") out.push("Alt");
    else return undefined; // an unknown modifier — say nothing rather than guess
  }
  // A single printable key or a named one. Anything longer is not a key name.
  const k = key.length === 1 ? key.toUpperCase() : key;
  if (!/^[A-Za-z0-9]$/.test(k) && !/^(F\d{1,2}|Enter|Escape|Space|Tab|Delete|Backspace|Up|Down|Left|Right|Plus|Minus|,)$/i.test(k)) {
    return undefined;
  }
  return [...out, k].join("+");
}

/**
 * `&` is a MNEMONIC marker to the native menu library, and a single one is eaten.
 *
 * ⚠ Measured in the built app: "Headers & Footers" arrived in the macOS bar as
 * "Headers  Footers". `&&` is the escape for a literal ampersand. ⚠ Applied only
 * on the way to the NATIVE menu — the in-window menu renders labels verbatim and
 * would show the doubled character.
 */
export function escapeMnemonic(label: string): string {
  return label.replace(/&/g, "&&");
}

/**
 * Serialise the tree, collecting the actions by id.
 *
 * ⚠ Ids are the LABEL PATH (`"Document/Rotate/Rotate Page Clockwise"`), so they
 * are stable across rebuilds and readable in a log. A duplicate path would make
 * one row run the other's action, so a counter disambiguates — silently sharing
 * an id is exactly the class of bug this module exists to avoid.
 */
export function serialiseMenus(menus: readonly SourceMenu[]): {
  tree: NativeMenu[];
  actions: Map<string, () => void>;
} {
  const actions = new Map<string, () => void>();
  const used = new Set<string>();
  const idFor = (path: string) => {
    let id = path;
    let n = 2;
    while (used.has(id)) id = `${path}#${n++}`;
    used.add(id);
    return id;
  };

  const walk = (items: readonly SourceItem[], prefix: string): NativeItem[] => {
    const out: NativeItem[] = [];
    for (const it of items) {
      // ⚠ A header is a non-clickable caption in the in-window menu. macOS has no
      // such row, and rendering it as a disabled item would look like a broken
      // command, so it becomes a separator instead.
      if (it.header) {
        out.push({ id: "", label: "", enabled: false, separatorBefore: true, children: [] });
        continue;
      }
      const path = prefix ? `${prefix}/${it.label}` : it.label;
      const kids = it.children ? walk(it.children, path) : [];
      const id = kids.length ? path : idFor(path);
      if (!kids.length && it.action && !it.disabled) actions.set(id, it.action);
      out.push({
        id,
        label: escapeMnemonic(it.label),
        accelerator: toAccelerator(it.shortcut),
        // ⚠ A row with no action is not clickable even when not `disabled` —
        // enabling it would give macOS a live row that does nothing.
        enabled: !it.disabled && (kids.length > 0 || !!it.action),
        ...(it.checked === undefined ? {} : { checked: it.checked }),
        separatorBefore: !!it.separatorBefore,
        children: kids,
      });
    }
    return out;
  };

  const tree = menus.map((m) => ({ label: m.label, items: walk(m.items, m.label) }));
  return { tree, actions };
}

let lastJson = "";
/** Set once `set_app_menu` has actually succeeded — see `useNativeMenuBar`. */
let installed = false;
const watchers = new Set<(v: boolean) => void>();
let actionsRef = new Map<string, () => void>();
let listening = false;

/**
 * Push `menus` to the native bar, and route clicks back.
 *
 * ⚠ Diffed against the last push: this is called on every React render of the
 * menu bar, and rebuilding an NSMenu on each keystroke would flicker the bar and
 * burn the main thread. Only a CHANGED tree crosses the boundary.
 */
export async function syncNativeMenu(
  menus: readonly SourceMenu[],
  onSettings?: () => void,
): Promise<void> {
  if (!isMac() || !isTauri()) return;
  const { tree, actions } = serialiseMenus(menus);
  actionsRef = actions;

  if (!listening) {
    listening = true;
    await listen<string>("native-menu", (e) => {
      const id = e.payload;
      if (id === "app:settings") {
        onSettingsRef?.();
        return;
      }
      // ⚠ A missing id is not an error worth throwing: the menu can outlive a
      // rebuild by a frame, and a click landing in that gap should do nothing
      // rather than crash the app.
      actionsRef.get(id)?.();
    });
  }
  onSettingsRef = onSettings ?? onSettingsRef;

  const json = JSON.stringify(tree);
  if (json === lastJson) return;
  lastJson = json;
  if (isPopoutWindow()) return;
  try {
    await invoke("set_app_menu", { menus: tree });
    if (!installed) {
      installed = true;
      for (const w of watchers) w(true);
    }
  } catch (e) {
    /*
     * ⚠⚠ Reported, not thrown, AND `installed` stays false — which is what keeps
     * the in-window menu bar on screen. A native menu that failed to build must
     * not leave the user with no menus at all; the app falls back to exactly
     * what Windows and Linux do.
     * ⚠ `lastJson` is cleared so the next render RETRIES rather than diffing
     * against a tree that was never actually installed.
     */
    lastJson = "";
    console.error("native menu could not be built — keeping the in-window bar:", e);
  }
}

let onSettingsRef: (() => void) | undefined;

/**
 * True once the system menu bar is CONFIRMED to hold the menus, so the in-window
 * titles can stop rendering.
 *
 * ## ⚠⚠ IT IS "INSTALLED", NOT "IS macOS", AND THE DIFFERENCE IS THE FALLBACK
 *
 * Hiding the in-window titles on the platform check alone means a native menu
 * that failed to build leaves the user with **no menus at all** — every command
 * in the app unreachable, from one `invoke` rejection. So the titles stay until
 * `set_app_menu` has actually returned, and any failure simply leaves them
 * showing: the app degrades to exactly what it does on Windows and Linux, which
 * is a working product.
 *
 * ⚠ Subscribed rather than read once, because the confirmation arrives one tick
 * AFTER the first render — a plain read would latch `false` for the session.
 */
export function useNativeMenuBar(): boolean {
  const [on, setOn] = useState(installed);
  useEffect(() => {
    if (installed) {
      setOn(true);
      return;
    }
    watchers.add(setOn);
    return () => void watchers.delete(setOn);
  }, []);
  return on;
}
