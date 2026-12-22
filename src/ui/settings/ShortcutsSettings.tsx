import { useEffect, useMemo, useRef, useState } from "react";
import { parseShortcutsBundle, serializeShortcutsBundle } from "../../engine/settings/workspaceBundles";
import { pickSaveAnyFile, writeFileBytes } from "../../ipc/commands";
import {
  allBindings as getAllBindings,
  appCommandChords,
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

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/i.test(navigator.platform ?? "");

function formatChordForOs(chord: string): string {
  return IS_MAC ? chord.replace(/\bMod\+/g, "⌘").replace(/\bAlt\+/g, "⌥").replace(/\bShift\+/g, "⇧") : chord.replace(/\bMod\+/g, "Ctrl+");
}

const FIXED_SHORTCUTS: readonly { label: string; chord: string; group: string }[] = [
  { group: "View & Edit", label: "Undo / Redo", chord: "Mod+Z / Mod+Y" },
  { group: "View & Edit", label: "Zoom In / Out", chord: "Mod+= / Mod+-" },
  { group: "View & Edit", label: "Fit Page", chord: "Mod+0" },
  { group: "View & Edit", label: "Duplicate / Group / Ungroup", chord: "Mod+D / Mod+G / Mod+Shift+G" },
];

export function ShortcutsSettings() {
  const settings = useSettingsStore((s) => s.settings);
  const importKeysRef = useRef<HTMLInputElement | null>(null);
  const [bundleMsg, setBundleMsg] = useState<string | null>(null);

  /* ── Shortcuts editor ──────────────────────────────────────────────────── */
  // Sentinel capture id for the "add a shortcut" row; no tool id can be this.
  const ADD_ROW = " add";
  /**
   * ⚠ The binding being re-recorded, by id. A capture is MODAL to one row: a
   * global "recording" flag would let a second click arm a second row and the
   * next keypress would land on whichever the handler happened to read.
   */
  const [capturing, setCapturing] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const shortcutBindings = useMemo(() => toolChords(), []);
  const appBindings = useMemo(() => appCommandChords(), []);
  const combinedBindings = useMemo(() => getAllBindings(), []);
  const shortcutMap = useMemo(
    () => effectiveChords(combinedBindings, settings.shortcuts),
    [combinedBindings, settings.shortcuts],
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
    for (const a of appBindings) m.set(a.id, a.label);
    return m;
  }, [assignable, appBindings]);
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
    const id = chordIndex(combinedBindings, settings.shortcuts, extraShortcuts).get(addChord);
    return id ? (toolLabel.get(id) ?? id) : null;
  }, [addChord, combinedBindings, settings.shortcuts, extraShortcuts, toolLabel]);
  const shortcutConflicts = useMemo(
    () => conflictsWithExtras(combinedBindings, settings.shortcuts, extraShortcuts),
    [combinedBindings, settings.shortcuts, extraShortcuts],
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
      <div className="frow">
        <span>Filter shortcuts</span>
        <input
          type="text"
          className="pnl-inp"
          data-testid="shortcuts-filter"
          placeholder="Search tool name, group, or key…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <div className="pnl-btnrow pnl-btnrow--wrap">
        <button
          type="button"
          className="tool"
          data-testid="shortcuts-export-btn"
          onClick={() => {
            void (async () => {
              const target = await pickSaveAnyFile("redline-shortcuts.amkeys.json");
              if (!target) return;
              const json = serializeShortcutsBundle(settings.shortcuts, settings.extraShortcuts);
              await writeFileBytes(target, new TextEncoder().encode(json), "application/json");
              setBundleMsg("Exported shortcuts bundle (.amkeys.json).");
            })();
          }}
        >
          Export .amkeys.json
        </button>
        <button
          type="button"
          className="tool"
          data-testid="shortcuts-import-btn"
          onClick={() => importKeysRef.current?.click()}
        >
          Import .amkeys.json…
        </button>
        <input
          ref={importKeysRef}
          type="file"
          accept=".amkeys.json,.json,application/json"
          className="pnl-hidden-file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            void file.text().then((txt) => {
              const parsed = parseShortcutsBundle(txt);
              if (!parsed.ok) {
                setBundleMsg(parsed.error);
                return;
              }
              useSettingsStore.getState().update((s) => ({
                ...s,
                shortcuts: parsed.shortcuts,
                extraShortcuts: parsed.extraShortcuts,
              }));
              setBundleMsg(
                `Imported shortcuts${parsed.droppedCount ? ` (${parsed.droppedCount} dropped)` : ""}${parsed.conflictCount ? ` · ${parsed.conflictCount} conflict(s)` : ""}.`,
              );
            });
          }}
        />
        {hasCustomShortcuts && (
          <button type="button" className="tool danger" onClick={() => void resetAllShortcuts()}>
            Reset all shortcuts…
          </button>
        )}
      </div>
      {bundleMsg ? <p className="hint">{bundleMsg}</p> : null}
      {hasCustomShortcuts && (
        <div className="frow">
          <span className="hint">
            {Object.keys(settings.shortcuts).length + extraShortcuts.length} custom shortcut override(s)
          </span>
        </div>
      )}
      {shortcutConflicts.length > 0 && (
        <div className="pnl-note err" style={{ display: "grid", gap: 4 }}>
          {shortcutConflicts.map((c) => (
            <div key={c.chord} className="frow">
              <span>{`${formatChordForOs(c.chord)} is bound to ${c.ids.map((id) => toolLabel.get(id) ?? id).join(" and ")} (first wins)`}</span>
              <button
                type="button"
                className="tool"
                onClick={() => {
                  for (const id of c.ids.slice(1)) setShortcut(id, null);
                }}
              >
                Reset conflicting
              </button>
            </div>
          ))}
        </div>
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
                  {formatChordForOs(x.chord)}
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
      {(() => {
        const fq = filter.trim().toLowerCase();
        const filteredGroups = shortcutGroups
          .map(([group, items]) => {
            const matches = fq
              ? items.filter((b) => {
                  const chord = shortcutMap.get(b.id) ?? b.chord;
                  return (
                    b.label.toLowerCase().includes(fq) ||
                    group.toLowerCase().includes(fq) ||
                    chord.toLowerCase().includes(fq) ||
                    formatChordForOs(chord).toLowerCase().includes(fq)
                  );
                })
              : items;
            return [group, matches] as const;
          })
          .filter(([, items]) => items.length > 0);
        const filteredApp = fq
          ? appBindings.filter((b) => {
              const chord = shortcutMap.get(b.id) ?? b.chord;
              return (
                b.label.toLowerCase().includes(fq) ||
                b.group.toLowerCase().includes(fq) ||
                chord.toLowerCase().includes(fq) ||
                formatChordForOs(chord).toLowerCase().includes(fq)
              );
            })
          : appBindings;
        const filteredFixed = fq
          ? FIXED_SHORTCUTS.filter(
              (a) =>
                a.label.toLowerCase().includes(fq) ||
                a.group.toLowerCase().includes(fq) ||
                a.chord.toLowerCase().includes(fq) ||
                formatChordForOs(a.chord).toLowerCase().includes(fq),
            )
          : FIXED_SHORTCUTS;

        return (
          <>
            {filteredGroups.length === 0 && filteredApp.length === 0 && filteredFixed.length === 0 ? (
              <p className="hint">{`No shortcuts match “${filter.trim()}”.`}</p>
            ) : null}
            {filteredApp.length > 0 && (
              <div data-testid="shortcuts-app-commands">
                <h4>App &amp; Navigation (Rebindable)</h4>
                {filteredApp.map((b) => {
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
                          data-testid={`shortcut-btn-${b.id}`}
                          aria-label={`Change the shortcut for ${b.label}`}
                          title={
                            capturing === b.id
                              ? "Press the keys you want, or Esc to cancel"
                              : `Currently ${formatChordForOs(chord)}${custom ? ` (default ${formatChordForOs(b.chord)})` : ""}`
                          }
                          onClick={() => setCapturing(capturing === b.id ? null : b.id)}
                        >
                          {capturing === b.id ? "Press keys…" : formatChordForOs(chord)}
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
            )}
            {filteredGroups.map(([group, items]) => (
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
                              : `Currently ${formatChordForOs(chord)}${custom ? ` (default ${formatChordForOs(b.chord)})` : ""}`
                          }
                          onClick={() => setCapturing(capturing === b.id ? null : b.id)}
                        >
                          {capturing === b.id ? "Press keys…" : formatChordForOs(chord)}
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
            {filteredFixed.length > 0 && (
              <div>
                <h4>Fixed Edit &amp; Zoom</h4>
                {filteredFixed.map((a) => (
                  <div className="frow" key={a.label}>
                    <span>{a.label}</span>
                    <span className="hint">{formatChordForOs(a.chord)}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        );
      })()}
    </section>
  );
}
