import { TOOL_GROUPS, isEnabled } from "../../ui/toolList";

/**
 * Keyboard bindings — **one source, so what the app advertises and what it does
 * cannot differ.**
 *
 * ## ⚠⚠⚠ THEY DID DIFFER, AND THAT IS WHY THIS EXISTS
 *
 * The tool keys were written down TWICE: `ui/toolList.ts`'s `key:` field (shown
 * in every tooltip and in the tool list) and two hard-coded maps inside
 * `Viewport.tsx`'s keydown handler (what actually fires). Diffed on 2026-09-08:
 *
 *     stamp   toolList = "M"   Viewport = (nothing)
 *
 * **The Stamp tool has advertised a shortcut that does nothing.** No test could
 * see it — each copy is perfectly self-consistent, and nothing compared them.
 * `keymap.md` calls itself the *"single source of truth for keyboard
 * shortcuts"*; three comments cite it and **no code or test has ever read it**.
 *
 * ▶ `toolChords()` DERIVES from `TOOL_GROUPS`. A tool's key is declared once, in
 * the place that already displays it, and the handler asks this module.
 *
 * ## The chord format
 *
 * Canonical text: modifiers in the fixed order `Mod`, `Alt`, `Shift`, then the
 * key, joined by `+` — `"V"`, `"Shift+F"`, `"Mod+Shift+S"`.
 *
 * ⚠ **`Mod`, not `Ctrl` or `Cmd`.** `keymap.md`'s own modifier philosophy is
 * that the edit/file modifier is Ctrl on Linux and Windows and Cmd on macOS;
 * storing the platform's spelling would make a settings file non-portable
 * between machines, and `settings/schema.ts` exists to be portable across them.
 *
 * ⚠ The KEY is upper-cased, so a binding does not depend on whether Shift was
 * held when it was recorded. `Shift` is carried as a modifier instead — the
 * distinction `keymap.md` draws between the bare-letter draw tools and the
 * Shift+letter measure tools depends on exactly that.
 */

/** A normalised chord, e.g. `"V"`, `"Shift+F"`, `"Mod+Shift+S"`. */
export type Chord = string;

/** One bindable thing. `id` is what fires; `label`/`group` are for the editor. */
export interface Binding {
  id: string;
  label: string;
  group: string;
  /** The built-in chord, before any user override. */
  chord: Chord;
}

const MOD_ALIASES: Record<string, string> = {
  mod: "Mod",
  ctrl: "Mod",
  control: "Mod",
  cmd: "Mod",
  meta: "Mod",
  "⌘": "Mod",
  "^": "Mod",
  alt: "Alt",
  option: "Alt",
  "⌥": "Alt",
  shift: "Shift",
  "⇧": "Shift",
};

/** Keys whose canonical name is a word rather than a character. */
const NAMED: Record<string, string> = {
  del: "Delete",
  delete: "Delete",
  esc: "Escape",
  escape: "Escape",
  enter: "Enter",
  return: "Enter",
  space: "Space",
  tab: "Tab",
  backspace: "Backspace",
};

/**
 * Parse any spelling of a chord into the canonical one, or `null` if it is not
 * a chord at all.
 *
 * ⚠ Accepts the app's existing spellings — `"⇧F"` from `toolList`, `"Ctrl+S"`,
 * `"Mod+Shift+S"`, `"Del"` — because they are what is already written down and
 * a parser that rejected them would mean rewriting the very lists it is meant to
 * read from.
 * ⚠ Returns `null` rather than throwing: this parses user input from the
 * settings editor as well as our own literals, and a bad chord there is a thing
 * to refuse and report, not an exception.
 */
export function normalizeChord(raw: string): Chord | null {
  if (!raw) return null;
  // ⚠ The glyph prefixes (`⇧F`) carry no `+`, so split them out first.
  let s = raw.trim();
  const mods = new Set<string>();
  for (const glyph of ["⇧", "⌘", "⌥", "^"]) {
    while (s.startsWith(glyph)) {
      mods.add(MOD_ALIASES[glyph]!);
      s = s.slice(glyph.length);
    }
  }
  /**
   * ⚠ `+` is a real key and also the separator. A chord that is nothing but the
   * separator can only mean the key, so it is taken literally; `Mod++` and
   * anything else containing it as a component is genuinely ambiguous and is
   * refused below rather than guessed at.
   */
  const parts = s === "+" ? ["+"] : s.split("+").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const key = parts.pop()!;
  for (const p of parts) {
    const m = MOD_ALIASES[p.toLowerCase()];
    if (!m) return null; // an unknown modifier is not a chord we can honour
    mods.add(m);
  }
  const named = NAMED[key.toLowerCase()];
  // ⚠ A multi-character key that is not a known name is refused. "Ctrl+Foo" is
  // a typo, and binding it would produce a shortcut nothing can ever press.
  if (!named && key.length !== 1) return null;
  const canonical = named ?? key.toUpperCase();
  const order = ["Mod", "Alt", "Shift"].filter((m) => mods.has(m));
  return [...order, canonical].join("+");
}

/**
 * The chord a keyboard event represents.
 *
 * ⚠ `metaKey` counts as `Mod` alongside `ctrlKey`, so one stored binding works
 * on both platforms — the reason chords store `Mod` rather than a spelling.
 * ⚠ A press of a modifier BY ITSELF is not a chord: holding Shift would
 * otherwise resolve to `Shift+SHIFT` and could match a binding.
 */
export function chordFromEvent(e: {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}): Chord | null {
  if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return null;
  const mods: string[] = [];
  if (e.ctrlKey || e.metaKey) mods.push("Mod");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  const named = NAMED[e.key.toLowerCase()];
  const key = named ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  return [...mods, key].join("+");
}

/**
 * Every TOOL binding, derived from `TOOL_GROUPS`.
 *
 * ⚠ Enabled tools only — a "coming soon" placeholder with a key would occupy a
 * chord nothing can use and show a conflict against a tool that works.
 * ⚠ A `key` that does not parse is DROPPED and reported by
 * `keymap.test.ts`, not silently coerced: a binding nobody can press is worse
 * than an absent one, because the tooltip still advertises it — which is the
 * defect this module was written for.
 */
export function toolChords(): Binding[] {
  const out: Binding[] = [];
  for (const g of TOOL_GROUPS) {
    for (const t of g.tools) {
      if (!isEnabled(t) || !t.key) continue;
      const chord = normalizeChord(t.key);
      if (!chord) continue;
      out.push({ id: t.id, label: t.label, group: g.label, chord });
    }
  }
  return out;
}

const APP_COMMAND_SPECS: readonly { id: string; label: string; group: string; key: string }[] = [
  { id: "app:newPdf", label: "New PDF", group: "File & Navigation", key: "Mod+N" },
  { id: "app:open", label: "Open PDF", group: "File & Navigation", key: "Mod+O" },
  { id: "app:save", label: "Save Document", group: "File & Navigation", key: "Mod+S" },
  { id: "app:saveAs", label: "Save As", group: "File & Navigation", key: "Mod+Shift+S" },
  { id: "app:print", label: "Print Document", group: "File & Navigation", key: "Mod+P" },
  { id: "app:find", label: "Find Text", group: "File & Navigation", key: "Mod+F" },
  { id: "app:jumpToSheet", label: "Jump to Sheet", group: "File & Navigation", key: "Mod+J" },
  { id: "app:commandPalette", label: "Command Palette", group: "File & Navigation", key: "Mod+K" },
  { id: "app:settings", label: "Settings", group: "File & Navigation", key: "Mod+," },
  { id: "app:nextUnresolved", label: "Next Unresolved Issue", group: "File & Navigation", key: "Alt+]" },
  { id: "app:previousUnresolved", label: "Previous Unresolved Issue", group: "File & Navigation", key: "Alt+[" },
];

/** Built-in rebindable application & navigation command shortcuts. */
export function appCommandChords(): Binding[] {
  const out: Binding[] = [];
  for (const spec of APP_COMMAND_SPECS) {
    const chord = normalizeChord(spec.key);
    if (!chord) continue;
    out.push({ id: spec.id, label: spec.label, group: spec.group, chord });
  }
  return out;
}

/** Combined list of all default rebindable bindings (tools + app commands). */
export function allBindings(): Binding[] {
  return [...toolChords(), ...appCommandChords()];
}

/** Resolve which rebindable app command a keyboard event triggers, honoring `settings.shortcuts`. */
export function appCommandIdForEvent(
  e: {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  },
  overrides: Readonly<Record<string, string>> = {},
): string | null {
  const chord = chordFromEvent(e);
  if (!chord) return null;
  const eff = effectiveChords(appCommandChords(), overrides);
  const direct = idForChord(eff, chord);
  if (direct) return direct;
  // Keep Mod+Shift+P as a non-conflicting secondary alias for Command Palette.
  if (chord === "Mod+Shift+P") return "app:commandPalette";
  return null;
}

/**
 * The effective chord for each binding id, with user overrides applied.
 *
 * ⚠ An override whose chord does not parse is IGNORED, leaving the default in
 * place. A settings file that has been hand-edited into nonsense must not be
 * able to unbind a tool silently — `settings/schema.ts`'s domain note says a
 * preference degrades to its default, and this is that.
 */
export function effectiveChords(
  bindings: readonly Binding[],
  overrides: Readonly<Record<string, string>> = {},
): Map<string, Chord> {
  const out = new Map<string, Chord>();
  for (const b of bindings) {
    const raw = overrides[b.id];
    const custom = raw ? normalizeChord(raw) : null;
    out.set(b.id, custom ?? b.chord);
  }
  return out;
}

/**
 * Chords bound to more than one thing.
 *
 * ⚠⚠ Reported rather than resolved. Two actions on one chord is a state the
 * user can reach in the editor, and silently dropping one of them would leave
 * them with a key that does something they did not choose — the same complaint
 * as the Stamp key that did nothing, from the other direction.
 */
export function conflicts(effective: ReadonlyMap<string, Chord>): { chord: Chord; ids: string[] }[] {
  const byChord = new Map<Chord, string[]>();
  for (const [id, chord] of effective) {
    const list = byChord.get(chord);
    if (list) list.push(id);
    else byChord.set(chord, [id]);
  }
  return [...byChord.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([chord, ids]) => ({ chord, ids: [...ids].sort() }))
    .sort((a, b) => a.chord.localeCompare(b.chord));
}

/**
 * The id bound to `chord`, or `null`.
 *
 * ⚠ First wins, and the order is the caller's. With a conflict present this is
 * arbitrary-but-stable; `conflicts()` is what tells the user, and this never
 * silently picks a different one between presses.
 */
export function idForChord(effective: ReadonlyMap<string, Chord>, chord: Chord | null): string | null {
  if (!chord) return null;
  for (const [id, c] of effective) if (c === chord) return id;
  return null;
}

/**
 * A shortcut the USER added, on top of whatever a tool ships with.
 *
 * ⚠ `chord` is stored in the same portable `Mod+Shift+S` spelling as
 * `settings.shortcuts` — see this file's header on why not `Ctrl`/`Cmd`.
 */
export interface ExtraShortcut {
  toolId: string;
  chord: Chord;
}

/**
 * Every enabled tool, whether or not it ships with a key — what the "assign a
 * shortcut" picker offers.
 *
 * ⚠⚠ **Deliberately a WIDER set than {@link toolChords}.** That function skips a
 * tool with no `key`, which is right for an editor that REBINDS defaults and
 * wrong for one that ADDS them: measured 2026-09-08, **18 of the 38 enabled
 * tools ship no key at all** — Highlight, Note, Callout, Select Redact and
 * Eraser among them — so the rebinding editor could not reach half the toolbox.
 */
export function assignableTools(): { id: string; label: string; group: string }[] {
  const out: { id: string; label: string; group: string }[] = [];
  for (const g of TOOL_GROUPS) {
    for (const t of g.tools) {
      if (!isEnabled(t)) continue;
      out.push({ id: t.id, label: t.label, group: g.label });
    }
  }
  return out;
}

/**
 * Chord → the tool it fires: defaults and overrides first, then the user's
 * additions. **This is what a key handler should ask.**
 *
 * ## ⚠⚠ WHY THIS EXISTS BESIDE `effectiveChords`
 *
 * `effectiveChords` is `id → chord`, which holds exactly ONE chord per tool.
 * That is the right shape for the rebinding editor — one row, one key — and it
 * makes a second chord for the same tool inexpressible. Reversing the map is
 * what lets many chords reach one tool, so the two coexist: the editor displays
 * from `effectiveChords`, the handler resolves through this.
 *
 * ⚠ An extra whose chord is ALREADY bound is skipped rather than allowed to
 * displace the default. The editor refuses to create one (it names what owns the
 * chord), so in practice this only fires for a hand-edited settings file, and
 * {@link conflictsWithExtras} reports it so the state is visible rather than
 * silent. Silently overriding would be the "Stamp key that did nothing" defect
 * from the other direction — the one this module exists to prevent.
 */
export function chordIndex(
  bindings: readonly Binding[],
  overrides: Readonly<Record<string, string>> = {},
  extras: readonly ExtraShortcut[] = [],
): Map<Chord, string> {
  const out = new Map<Chord, string>();
  for (const [id, chord] of effectiveChords(bindings, overrides)) {
    if (!out.has(chord)) out.set(chord, id);
  }
  for (const x of extras) {
    const chord = normalizeChord(x.chord);
    if (!chord || out.has(chord)) continue;
    out.set(chord, x.toolId);
  }
  return out;
}

/**
 * Conflicts across defaults, overrides AND the user's additions.
 *
 * ⚠ Reported, never resolved — the same decision {@link conflicts} records. A
 * collision is a state a hand-edited file can reach, and the editor shows it
 * rather than quietly dropping one side.
 */
export function conflictsWithExtras(
  bindings: readonly Binding[],
  overrides: Readonly<Record<string, string>> = {},
  extras: readonly ExtraShortcut[] = [],
): { chord: Chord; ids: string[] }[] {
  const byChord = new Map<Chord, string[]>();
  const add = (chord: Chord, id: string) => {
    const list = byChord.get(chord);
    if (list) {
      if (!list.includes(id)) list.push(id);
    } else byChord.set(chord, [id]);
  };
  for (const [id, chord] of effectiveChords(bindings, overrides)) add(chord, id);
  for (const x of extras) {
    const chord = normalizeChord(x.chord);
    if (chord) add(chord, x.toolId);
  }
  return [...byChord.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([chord, ids]) => ({ chord, ids: [...ids].sort() }))
    .sort((a, b) => a.chord.localeCompare(b.chord));
}

/**
 * Returns the primary user-visible shortcut string for a tool, combining
 * built-in defaults, user overrides (`settings.shortcuts`), and user-added
 * `extraShortcuts` for tools with no built-in key.
 */
export function displayShortcutForTool(
  toolId: string,
  bindings: readonly Binding[],
  overrides: Readonly<Record<string, string>> = {},
  extras: readonly ExtraShortcut[] = [],
): string | undefined {
  const effective = effectiveChords(bindings, overrides).get(toolId);
  if (effective) return effective;
  for (const x of extras) {
    if (x.toolId !== toolId) continue;
    const norm = normalizeChord(x.chord);
    if (norm) return norm;
  }
  return undefined;
}
