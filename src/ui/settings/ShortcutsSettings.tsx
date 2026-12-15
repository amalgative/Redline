import { useEffect, useMemo, useState } from "react";
import {
  assignableTools,
  chordFromEvent,
  chordIndex,
  conflictsWithExtras,
  effectiveChords,
  toolChords,
  type Chord,
} from "../../engine/input/keymap";
import { useSettingsStore } from "../../state/settingsStore";
import { confirmAction } from "../../state/confirmStore";

export function ShortcutsSettings() {
  const settings = useSettingsStore((s) => s.settings);

  /* ── Shortcuts editor ──────────────────────────────────────────────────── */
  // Sentinel capture id for the "add a shortcut" row; no tool id can be this.
  const ADD_ROW = " add";
  /**
   * ⚠ The binding being re-recorded, by id. A capture is MODAL to one row: a
   * global "recording" flag would let a second click arm a second row and the
   * next keypress would land on whichever the handler happened to read.
   */
  const [capturing, setCapturing] = useState<string | null>(null);
  const shortcutBindings = useMemo(() => toolChords(), []);
  const shortcutMap = useMemo(
    () => effectiveChords(shortcutBindings, settings.shortcuts),
    [shortcutBindings, settings.shortcuts],
  );
  /**
   * ⚠ The ADD row captures through the same modal `capturing` state as every
   * rebind row, under a sentinel id no tool can have. A second capture flag
   * would let two rows be armed at once, which is what `capturing` exists to
   * prevent.
   */
  const [addTool, setAddTool] = useState<string>("");
  const [addChord, setAddChord] = useState<Chord | null>(null);
  const extraShortcuts = settings.extraShortcuts;
  /** Every enabled tool, including the 18 that ship with no key of their own. */
  const assignable = useMemo(() => assignableTools(), []);
  const toolLabel = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of assignable) m.set(t.id, t.label);
    return m;
  }, [assignable]);
  const assignableGroups = useMemo(() => {
    const by = new Map<string, typeof assignable>();
    for (const t of assignable) {
      const list = by.get(t.group);
      if (list) list.push(t);
      else by.set(t.group, [t]);
    }
    return [...by.entries()];
  }, [assignable]);
  /** What already answers to the offered chord — `null` when it is free. */
  const addChordOwner = useMemo(() => {
    if (!addChord) return null;
    const id = chordIndex(shortcutBindings, settings.shortcuts, extraShortcuts).get(addChord);
    return id ? (toolLabel.get(id) ?? id) : null;
  }, [addChord, shortcutBindings, settings.shortcuts, extraShortcuts, toolLabel]);
  const shortcutConflicts = useMemo(
    () => conflictsWithExtras(shortcutBindings, settings.shortcuts, extraShortcuts),
    [shortcutBindings, settings.shortcuts, extraShortcuts],
  );
  /** Append one added shortcut. */
  const addExtraShortcut = (toolId: string, chord: Chord) =>
    useSettingsStore.getState().update((st) => ({
      ...st,
      extraShortcuts: [...st.extraShortcuts, { toolId, chord }],
    }));
  /** Drop the added shortcut at `index` — identity is positional, as stored. */
  const removeExtraShortcut = (index: number) =>
    useSettingsStore.getState().update((st) => ({
      ...st,
      extraShortcuts: st.extraShortcuts.filter((_, i) => i !== index),
    }));
  const resetAllShortcuts = async () => {
    if (
      await confirmAction({
        message: "Reset all custom and added shortcuts to defaults?",
        confirmLabel: "Reset",
      })
    ) {
      useSettingsStore.getState().update((st) => ({
        ...st,
        shortcuts: {},
        extraShortcuts: [],
      }));
    }
  };
  const hasCustomShortcuts = Object.keys(settings.shortcuts).length > 0 || extraShortcuts.length > 0;
  const shortcutGroups = useMemo(() => {
    const by = new Map<string, typeof shortcutBindings>();
    for (const b of shortcutBindings) {
      const list = by.get(b.group);
      if (list) list.push(b);
      else by.set(b.group, [b]);
    }
    return [...by.entries()];
  }, [shortcutBindings]);
  /**
   * Write one override, or clear it with `null`.
   *
   * ⚠⚠ Clearing DELETES the key rather than storing the default. Only the
   * differences are persisted, so a tool added in a later version arrives with
   * its own default instead of being frozen to today's.
   */
  const setShortcut = (id: string, chord: string | null) =>
    useSettingsStore.getState().update((st) => {
      const next = { ...st.shortcuts };
      if (chord) next[id] = chord;
      else delete next[id];
      return { ...st, shortcuts: next };
    });
  /**
   * ⚠⚠ Capture on the WINDOW, in the CAPTURE phase, while a row is armed.
   * `Viewport.tsx` binds tool activation to bare letters on `window`; without
   * this, pressing `R` to record a shortcut would also arm the Rectangle tool
   * behind the dialog. `stopPropagation` there is the whole point.
   */
  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setCapturing(null);
        return;
      }
      const chord = chordFromEvent(e);
      // ⚠ A modifier on its own is not a chord — keep listening rather than
      // recording `Shift` as somebody's shortcut.
      if (!chord) return;
      // ⚠ The ADD row records into a DRAFT, not into `shortcuts`: nothing is
      // stored until the tool is chosen and Add is pressed, so a stray keypress
      // while browsing cannot silently rebind anything.
      if (capturing === ADD_ROW) setAddChord(chord);
      else setShortcut(capturing, chord);
      setCapturing(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [capturing]);

  return (
    <section>
      {/*
        ⚠⚠⚠ This was a paragraph saying "a read-only reference for now;
        customization is planned" — and it named `keymap.md` as the
        source. **Nothing had ever read that file.** The keys the app
        actually fired lived in two hard-coded maps inside
        `Viewport.tsx`, a second copy of `toolList`'s own `key:` field,
        and they disagreed: Stamp advertised M and did nothing.
        ▶ `engine/input/keymap.ts` is the one source now, and this edits
        overrides on top of it.
      */}
      <p className="hint">
        Click a shortcut and press the keys you want (<strong>Esc</strong> cancels; <strong>↺</strong> restores default). Only your overrides are stored.
      </p>
      {hasCustomShortcuts && (
        <div className="frow">
          <span className="hint">
            {Object.keys(settings.shortcuts).length + extraShortcuts.length} custom shortcut override(s)
          </span>
          <button type="button" className="tool danger" onClick={() => void resetAllShortcuts()}>
            Reset all shortcuts…
          </button>
        </div>
      )}
      {shortcutConflicts.length > 0 && (
        /*
          ⚠⚠ Conflicts are REPORTED, never auto-resolved. Silently
          dropping one of two bindings leaves the user with a key that
          does something they did not choose — the same complaint as a
          key that does nothing, from the other direction.
          ⚠ `pnl-note err` — both classes already exist.
        */
        <p className="pnl-note err">
          {shortcutConflicts
            .map((c) => `${c.chord} is bound to ${c.ids.join(" and ")}`)
            .join("; ")}
          . The first one listed wins.
        </p>
      )}
      {/*
        ⚠⚠ ADDING is a different job from the rebinding below.
        `settings.shortcuts` is keyed by tool id, so it holds one chord
        per tool and cannot express a SECOND key; and `toolChords()`
        emits no row at all for a tool that ships without one — 18 of
        the 38 enabled tools, measured 2026-09-08, Highlight and Note
        among them. Neither was reachable from this panel.
      */}
      <h4>Add a shortcut</h4>
      <p className="hint">
        Give any tool an extra key — including the ones that ship without one. A tool can
        have several; each is listed below and can be removed.
      </p>
      <div className="frow">
        <select
          aria-label="Tool to assign a shortcut to"
          value={addTool}
          onChange={(e) => setAddTool(e.target.value)}
        >
          <option value="">Choose a tool…</option>
          {assignableGroups.map(([group, items]) => (
            <optgroup key={group} label={group}>
              {items.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <span className="act-reorder">
          <button
            type="button"
            className={`tool${addChord && addChordOwner ? " err" : ""}`}
            aria-label="Record the keys for the new shortcut"
            title={
              capturing === ADD_ROW
                ? "Press the keys you want, or Esc to cancel"
                : addChord
                  ? `Will bind ${addChord}`
                  : "Click, then press the keys you want"
            }
            onClick={() => setCapturing(capturing === ADD_ROW ? null : ADD_ROW)}
          >
            {capturing === ADD_ROW ? "Press keys…" : (addChord ?? "Press keys")}
          </button>
          <button
            type="button"
            className="act-move"
            /* ⚠ REFUSED rather than allowed-and-reported: an addition that
               collides would be a key the user just chose that does
               something else — the defect this module exists for. The
               note below names the owner, so it is fixable, not opaque. */
            disabled={!addTool || !addChord || !!addChordOwner}
            aria-label="Add this shortcut"
            onClick={() => {
              if (!addTool || !addChord || addChordOwner) return;
              addExtraShortcut(addTool, addChord);
              setAddChord(null);
              setAddTool("");
            }}
          >
            Add
          </button>
        </span>
      </div>
      {addChord && addChordOwner && (
        <p className="pnl-note err">
          {addChord} is already {addChordOwner}&rsquo;s. Pick a different key.
        </p>
      )}
      {extraShortcuts.length > 0 && (
        <div>
          <h4>Your added shortcuts</h4>
          {extraShortcuts.map((x, i) => (
            <div className="frow" key={`${x.toolId}-${x.chord}-${i}`}>
              <span>{toolLabel.get(x.toolId) ?? x.toolId}</span>
              <span className="act-reorder">
                <button type="button" className="tool" disabled aria-label={x.chord}>
                  {x.chord}
                </button>
                <button
                  type="button"
                  className="act-move"
                  aria-label={`Remove the ${x.chord} shortcut`}
                  onClick={() => removeExtraShortcut(i)}
                >
                  ✕
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
      <h4>Built-in shortcuts</h4>
      {shortcutGroups.map(([group, items]) => (
        <div key={group}>
          <h4>{group}</h4>
          {items.map((b) => {
            const chord = shortcutMap.get(b.id) ?? b.chord;
            const custom = chord !== b.chord;
            const clash = shortcutConflicts.some((c) => c.ids.includes(b.id));
            return (
              <div className="frow" key={b.id}>
                <span>{b.label}</span>
                <span className="act-reorder">
                  <button
                    type="button"
                    className={`tool${clash ? " err" : ""}`}
                    aria-label={`Change the shortcut for ${b.label}`}
                    title={
                      capturing === b.id
                        ? "Press the keys you want, or Esc to cancel"
                        : `Currently ${chord}${custom ? ` (default ${b.chord})` : ""}`
                    }
                    onClick={() => setCapturing(capturing === b.id ? null : b.id)}
                  >
                    {capturing === b.id ? "Press keys…" : chord}
                  </button>
                  <button
                    type="button"
                    className="act-move"
                    aria-label={`Reset ${b.label} to its default shortcut`}
                    disabled={!custom}
                    onClick={() => setShortcut(b.id, null)}
                  >
                    ↺
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}
