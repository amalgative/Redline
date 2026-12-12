import { useEffect, useLayoutEffect, useRef, useState, useMemo } from "react";
import { applySettingsSearch, queryTerms, SUB_ATTR } from "./settingsSearch";
import { Toggle } from "./common/Toggle";
import { BACKGROUND_CHECK_HINT, DESKTOP_ONLY_COLLAB } from "./huddles/huddlesModel";
import { HuddleCacheSettings } from "./huddles/HuddleCacheSettings";
import { ACTIVITY_PANELS, isPanelEnabled, isPanelVisible } from "./panels/activityPanels";
import { LicensePanel } from "../licensing/ui/LicensePanel";
import { redlineHost } from "../licensing/redlineHost";
import { UpdatesSettings } from "../updater/ui/UpdatesSettings";
import {
  DEFAULT_SETTINGS,
  parseSettings,
  type AiConfig,
  type AppSettings,
  type DimensionStyle,
  type Edge,
  type LayoutSettings,
  type SignatureSettings,
  type StyleDefaults,
  type TextDefaults,
  type Units,
  type UserSettings,
} from "../engine/settings/schema";
import { useSettingsStore } from "../state/settingsStore";
import { toggleSnapKind } from "../engine/settings/snapToggle";
import {
  docusignBeginConnect,
  docusignCompleteConnect,
  docusignDisconnect,
  docusignRestore,
  docusignSession,
  type DocusignSession,
} from "../ipc/commands";
import { useProfilesStore } from "../state/profilesStore";
import { ProfileCreator } from "./ProfileCreator";
import { useSecretsStore } from "../state/secretsStore";
import {
  SECRETS_UNAVAILABLE_IN_BROWSER,
  hasTauri,
  pickOpenJson,
  pickSaveJson,
  readTextFile,
  writeTextFile,
} from "../ipc/commands";
import { Select } from "./common/Select";
import {
  SCALE_PRESETS,
  SCALE_GROUPS,
  PAPER_UNITS,
  scaleFromDefinition,
} from "../engine/measure/scalePresets";
import type { RealUnit } from "../engine/measure/units";
import {
  assignableTools,
  chordFromEvent,
  chordIndex,
  conflictsWithExtras,
  effectiveChords,
  toolChords,
  type Chord,
} from "../engine/input/keymap";
import { orderToolGroups } from "./toolList";
import { SYMBOL_GROUPS } from "../engine/symbols/symbols";
import { alphaLabel } from "../engine/symbols/stampVars";
import { TAKEOFF_GROUPS } from "../engine/toolbox/takeoffCatalog";
import { orderByKeys, setMaxRecents } from "../engine/toolbox/toolbox";
import { PanelIcon } from "./icons";
import {
  applySheetDisplay,
  sheetDisplayMode,
  SHEET_DISPLAY_LABELS,
  SHEET_DISPLAY_MODES,
  type SheetDisplayMode,
} from "./SheetDisplaySelect";
import {
  orderActivityPanels,
  isActivityPanelVisible,
} from "./panels/activityPanels";
import {
  resolveTheme,
  THEME_PRESETS,
  THEME_TOKENS,
  UI_SCALES,
  type ThemeColors,
  type ThemePreset,
} from "../theme/themes";
import { confirmAction } from "../state/confirmStore";
import { TOOL_DEFAULT_LINE_STYLE_OPTS } from "./lineStyles";
import { FontPicker } from "./FontPicker";

/** Ruler tick units — "Auto" is scale-aware, the rest are paper measurements. */
const RULER_UNITS: { value: UserSettings["behavior"]["rulerUnit"]; label: string }[] = [
  { value: "auto", label: "Auto (follow drawing scale)" },
  { value: "pt", label: "Points" },
  { value: "in", label: "Inches" },
  { value: "mm", label: "Millimetres" },
  { value: "cm", label: "Centimetres" },
];
/**
 * Two-level settings nav: top-level groups in the left rail, each with a strip of
 * sub-tabs. The content blocks below are keyed by sub-tab name (unique across the
 * whole tree).
 */
const SETTINGS_GROUPS: { group: string; subs: readonly string[] }[] = [
  { group: "General", subs: ["General", "Profiles", "Shortcuts", "Updates", "License", "About"] },
  { group: "Interface", subs: ["Theme", "Layout", "Toolbar", "Activity Bar", "Status Bar"] },
  { group: "Defaults", subs: ["Drawing", "Text", "Dimensions", "Units", "Measurement", "Scales", "Selection", "Grid & Snap", "Sketch to Scale"] },
  { group: "Tools", subs: ["Takeoff Hanger", "Stamp Collection", "Stamps", "Statuses", "Columns", "Signature"] },
  { group: "Connections", subs: ["AI", "MCP", "Collaboration", "Server"] },
  { group: "Advanced", subs: ["Developer"] },
];

/** Real-world units for the custom-scale entry's right-hand side. */
const REAL_UNIT_OPTS: { value: RealUnit; label: string }[] = [
  { value: "inch", label: "in" },
  { value: "foot", label: "ft" },
  { value: "yard", label: "yd" },
  { value: "mile", label: "mi" },
  { value: "millimeter", label: "mm" },
  { value: "centimeter", label: "cm" },
  { value: "meter", label: "m" },
  { value: "kilometer", label: "km" },
];
const EDGE_OPTIONS: { value: Edge; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "top", label: "Top" },
  { value: "bottom", label: "Bottom" },
];
/** Swap two list items (returns the same list if the target index is out of range). */
function swap<T>(list: T[], i: number, j: number): T[] {
  if (j < 0 || j >= list.length) return list;
  const a = [...list];
  [a[i], a[j]] = [a[j], a[i]];
  return a;
}
const STARTUP_OPTIONS: { value: "none" | "pages" | "bookmarks" | "layers"; label: string }[] = [
  { value: "none", label: "None" },
  { value: "pages", label: "Pages" },
  { value: "bookmarks", label: "Bookmarks" },
  { value: "layers", label: "Layers" },
];

/**
 * DocuSign — connect an account, and see which one — `spec_hard.md` §H6b.
 *
 * ## ⚠⚠ THE INTEGRATION KEY IS PUBLIC BY DESIGN, AND THIS FIELD SAYS SO
 *
 * In a PKCE flow the client ID ships in every desktop binary and anyone can read
 * it out; PKCE is what replaces the secret a desktop app cannot keep. A user who
 * thinks they are pasting a password will store it like one and be reluctant to
 * change it, so the sentence is part of the control.
 *
 * ## ⚠⚠⚠ WHAT THIS PANEL MUST SAY OUT LOUD
 *
 * - **Demo sends nothing to real people; production emails clients.** One
 *   checkbox, and both report success.
 * - **The connection lasts until the app closes.** Tokens live in the process
 *   only — §H6b.2 wants the OS keychain and there is no keychain binding in this
 *   build, and writing a bearer credential anywhere reachable would be worse
 *   than not writing it. A user who is not told this will read a lost connection
 *   as a bug.
 */
function DocusignSettings() {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const [session, setSession] = useState<DocusignSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    // ⚠ Failure is SILENT here and only here: in a browser build there is no
    // Tauri, and an error banner on a settings page the user merely opened
    // would report a missing capability as a fault.
    docusignSession().then(setSession).catch(() => setSession(null));
  }, []);

  /**
   * Bring back a connection saved in the OS keychain.
   *
   * ⚠⚠ **A BUTTON, NOT AN EFFECT.** Doing it when the panel opens would reach
   * DocuSign the moment a user looked at their settings — telling them when this
   * person sits down, which is exactly the privacy fact that makes revocation
   * checking a button rather than a side effect of opening a file.
   */
  const restore = async () => {
    setBusy(true);
    setNote(null);
    try {
      const s = await docusignRestore(settings.docusignIntegrationKey, settings.docusignProduction);
      setSession(s);
      setNote(
        s.connected
          ? `Reconnected to the saved ${s.environment} account.`
          : "There is no saved DocuSign connection for this environment.",
      );
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const connect = async () => {
    setBusy(true);
    setNote(null);
    try {
      const start = await docusignBeginConnect(
        settings.docusignIntegrationKey,
        settings.docusignProduction,
      );
      /* ⚠⚠ The SYSTEM browser. The user is typing a password for a signing
         service and belongs where the address bar and their password manager
         are; a consent screen inside our chrome is indistinguishable from one
         we drew. */
      await redlineHost.openExternal(start.url);
      setNote("Waiting for DocuSign in your browser…");
      const done = await docusignCompleteConnect();
      setSession(await docusignSession());
      setNote(`Connected to ${done.accountName} (${done.environment}).`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h4 style={{ margin: "16px 0 4px" }}>DocuSign</h4>
      <label className="frow">
        <span>Integration key</span>
        <input
          type="text"
          value={settings.docusignIntegrationKey}
          placeholder="from your DocuSign developer account"
          onChange={(e) => update((st) => ({ ...st, docusignIntegrationKey: e.target.value }))}
        />
      </label>
      <p className="hint" style={{ paddingTop: 4, paddingBottom: 8 }}>
        ⚠ This is a public client ID, not a password — it ships inside every copy of the app by
        design. Amalgative cannot create one for you: make it in a DocuSign developer account.
      </p>
      {/* ⚠⚠⚠ ONE CHECKBOX BETWEEN A TEST AND AN EMAIL TO A CLIENT, and both
          report success. Demo is the default and the sentence says why. */}
      <label className="frow">
        <span>Send from the production account</span>
        <input
          type="checkbox"
          checked={settings.docusignProduction}
          onChange={(e) => update((st) => ({ ...st, docusignProduction: e.target.checked }))}
        />
      </label>
      <p className="hint" style={{ paddingTop: 4, paddingBottom: 8 }}>
        Off, envelopes go to DocuSign’s demo environment and <strong>nobody is emailed</strong>.
        On, they go to real recipients. ⚠ A send is not recallable once it has gone.
      </p>
      <div className="btn-row">
        <button
          type="button"
          className="tool"
          disabled={busy || !settings.docusignIntegrationKey.trim()}
          title={
            settings.docusignIntegrationKey.trim()
              ? "Sign in to DocuSign in your browser"
              : "Enter an integration key first"
          }
          onClick={() => void connect()}
        >
          {session?.connected ? "Reconnect" : "Connect…"}
        </button>
        {/* ⚠ `id.untrust` taught this: a control that can only connect is not a
            control, and signing out on a shared machine is the case it is for. */}
        {/* ⚠ Enabled even when nothing is connected in THIS process: the point
            is to bring back a connection saved in the keychain from a previous
            run, which is precisely the case where `session.connected` is false. */}
        <button
          type="button"
          className="tool"
          disabled={busy || !settings.docusignIntegrationKey.trim()}
          title="Bring back a connection saved on this computer, without signing in again"
          onClick={() => void restore()}
        >
          Use saved connection
        </button>
        <button
          type="button"
          className="tool"
          disabled={busy || !session?.connected}
          title="Forget this connection, and remove the saved credential from this computer"
          onClick={() => void docusignDisconnect().then(setSession)}
        >
          Disconnect
        </button>
      </div>
      <p className="hint" style={{ paddingTop: 6 }}>
        {session?.connected
          ? `Connected — account ${session.accountId} (${session.environment}).`
          : "No DocuSign account is connected."}{" "}
        ⚠ The credential is kept in this computer’s keychain, never in a settings file — a token that
        can send envelopes must not travel with your settings. Disconnect removes it.
      </p>
      {note && (
        <p className="hint" style={{ paddingTop: 6 }}>
          {note}
        </p>
      )}
    </>
  );
}

export function SettingsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const setSettings = useSettingsStore((s) => s.setSettings);
  // ⚠ NAMES only — the panel knows WHETHER a provider has a key, never what it
  // is. See `state/secretsStore` for why (§H1.6 gate 5).
  const keyedProviders = useSecretsStore((s) => s.present);
  const secretsLoaded = useSecretsStore((s) => s.loaded);
  const setKey = useSecretsStore((s) => s.setKey);
  const clearKey = useSecretsStore((s) => s.clearKey);
  const [keyDraft, setKeyDraft] = useState("");
  const [keyStatus, setKeyStatus] = useState<string | null>(null);
  // Two-level nav: the active top-level group + the active sub-tab within it.
  const [group, setGroup] = useState<string>("General");
  const [sub, setSub] = useState<string>("General");
  /**
   * Search (owner, 2026-10-03). While a query is typed EVERY tab's content is rendered and
   * `settingsSearch.ts` hides the rows that do not match — see that file for why there is no
   * index of setting names. `is(name)` is what each tab's block asks instead of `sub === name`.
   */
  const [query, setQuery] = useState("");
  const terms = useMemo(() => queryTerms(query), [query]);
  const searching = terms.length > 0;
  const is = (name: string) => searching || sub === name;
  const groupOf = (name: string) => SETTINGS_GROUPS.find((g) => g.subs.includes(name))?.group ?? "";
  const goToSub = (name: string) => {
    setQuery("");
    setGroup(groupOf(name));
    setSub(name);
  };
  /** The heading over a tab's matches — and the way back to that tab. Nothing when not searching. */
  const tabHeading = (name: string) =>
    searching ? (
      <button type="button" className="settings-hit-sub" {...{ [SUB_ATTR]: `${groupOf(name)} ▸ ${name}` }} onClick={() => goToSub(name)} title="Open this tab">
        {groupOf(name)} ▸ {name}
      </button>
    ) : null;
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** Tabs with something showing, while searching — 0 is said in words. */
  const [hits, setHits] = useState<number | null>(null);
  // ⚠ After EVERY render, not on [terms]: a control changed from the results re-renders its
  // row, and React may add rows the last pass never saw. It only sets an attribute.
  useLayoutEffect(() => {
    const root = bodyRef.current;
    if (!root) return;
    const n = applySettingsSearch(root, terms);
    setHits((h) => (searching ? (h === n ? h : n) : null));
  });
  // The box has the keyboard when Settings opens: "type what you are looking for".
  useEffect(() => {
    if (open) setTimeout(() => searchRef.current?.focus(), 0);
    else setQuery("");
  }, [open]);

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
  const selectGroup = (name: string) => {
    const grp = SETTINGS_GROUPS.find((x) => x.group === name);
    if (!grp) return;
    setGroup(name);
    setSub(grp.subs[0]);
  };
  /* Is the Huddles panel in this build? Not in the browser build on beta/rc/release. */
  const huddlesHere = ACTIVITY_PANELS.some((p) => p.id === "collaboration" && isPanelVisible(p));
  const rawSubs = SETTINGS_GROUPS.find((x) => x.group === group)?.subs ?? [];
  // The Tools group's sub-tabs are user-reorderable (drag), persisted to
  // layout.toolsSubOrder; every other group keeps its natural order.
  const groupSubs = group === "Tools" ? orderByKeys(rawSubs, (s) => s, settings.layout.toolsSubOrder) : rawSubs;
  const [dragSub, setDragSub] = useState<string | null>(null);
  const dropSubBefore = (target: string) => {
    if (!dragSub || dragSub === target) return;
    const order = orderByKeys(rawSubs, (s) => s, settings.layout.toolsSubOrder);
    const without = order.filter((s) => s !== dragSub);
    const at = without.indexOf(target);
    without.splice(at, 0, dragSub);
    setLayout({ toolsSubOrder: without });
    setDragSub(null);
  };
  // Workspace profiles (named settings snapshots).
  const profiles = useProfilesStore((s) => s.profiles);
  const activeProfileId = useProfilesStore((s) => s.activeProfileId);
  const [newProfileName, setNewProfileName] = useState("");
  // "Add scale" form (Defaults ▸ Scales): a (paper) = (real) definition + name.
  const [scaleForm, setScaleForm] = useState({
    name: "",
    paperVal: "1",
    paperUnit: "inch",
    realVal: "1",
    realUnit: "foot" as RealUnit,
  });

  // Snapshot settings when the panel opens, so Cancel can revert.
  //
  // ⚠ **Secrets are NOT snapshotted any more, and Cancel does not revert a key.**
  // It cannot: the panel never holds the key, so there is nothing to restore.
  // Saving a key is deliberately its own explicit action with its own button,
  // and it takes effect immediately — which is why the button says "Save key"
  // rather than the field saving as you type.
  const snapshotRef = useRef<{ settings: UserSettings } | null>(null);
  useEffect(() => {
    if (open) {
      snapshotRef.current = { settings: useSettingsStore.getState().settings };
      // A stale draft from a previous opening must never be re-submitted.
      setKeyDraft("");
      setKeyStatus(null);
    }
  }, [open]);

  if (!open) return null;

  const cancel = () => {
    const snap = snapshotRef.current;
    if (snap) {
      useSettingsStore.getState().setSettings(snap.settings);
    }
    onClose();
  };

  const g = settings.toolDefaults.global;
  const t = settings.text;
  const d = settings.dimension;
  const sig = settings.signature;
  const u = settings.units;
  const ai = settings.ai;
  // ⚠ `secretsStore.has()` is OPTIMISTIC while unknown, which is right for
  // deciding whether to attempt a dispatch and wrong here: "No key saved"
  // printed before the answer has arrived is a statement, not a guess.
  const hasSavedKey = secretsLoaded && keyedProviders.includes(ai.provider);

  const setGlobal = (p: Partial<StyleDefaults>) =>
    update((s) => ({ ...s, toolDefaults: { ...s.toolDefaults, global: { ...s.toolDefaults.global, ...p } } }));
  // Effective measurement style = global merged with the `measure` override.
  const em = { ...g, ...settings.toolDefaults.measure } as StyleDefaults;
  const setMeasure = (p: Partial<StyleDefaults>) =>
    update((s) => ({ ...s, toolDefaults: { ...s.toolDefaults, measure: { ...s.toolDefaults.measure, ...p } } }));
  const setText = (p: Partial<TextDefaults>) => update((s) => ({ ...s, text: { ...s.text, ...p } }));
  const setDim = (p: Partial<DimensionStyle>) => update((s) => ({ ...s, dimension: { ...s.dimension, ...p } }));
  const setSig = (p: Partial<SignatureSettings>) => update((s) => ({ ...s, signature: { ...s.signature, ...p } }));
  const setUnits = (p: Partial<Units>) => update((s) => ({ ...s, units: { ...s.units, ...p } }));
  // Scale presets (Defaults ▸ Scales): hide/show built-ins, add/remove custom.
  const sp = settings.scalePresets;
  const toggleHiddenPreset = (id: string) =>
    update((s) => {
      const hidden = s.scalePresets.hidden.includes(id)
        ? s.scalePresets.hidden.filter((x) => x !== id)
        : [...s.scalePresets.hidden, id];
      return { ...s, scalePresets: { ...s.scalePresets, hidden } };
    });
  const removeCustomScale = (id: string) =>
    update((s) => ({
      ...s,
      scalePresets: { ...s.scalePresets, custom: s.scalePresets.custom.filter((c) => c.id !== id) },
    }));
  const addCustomScale = () => {
    const cal = scaleFromDefinition(
      Number(scaleForm.paperVal),
      scaleForm.paperUnit,
      Number(scaleForm.realVal),
      scaleForm.realUnit,
    );
    if (!cal) return;
    const name = scaleForm.name.trim() || `${scaleForm.paperVal} ${scaleForm.paperUnit} = ${scaleForm.realVal} ${scaleForm.realUnit}`;
    update((s) => ({
      ...s,
      scalePresets: {
        ...s.scalePresets,
        custom: [
          ...s.scalePresets.custom,
          { id: crypto.randomUUID(), name, scaleX: cal.scaleX, scaleY: cal.scaleY, unit: cal.unit, isAnisotropic: cal.isAnisotropic },
        ],
      },
    }));
    setScaleForm((f) => ({ ...f, name: "" }));
  };
  const setAi = (p: Partial<AiConfig>) => update((s) => ({ ...s, ai: { ...s.ai, ...p } }));
  const setApp = (p: Partial<AppSettings>) => update((s) => ({ ...s, app: { ...s.app, ...p } }));
  const setBehavior = (p: Partial<UserSettings["behavior"]>) =>
    update((s) => ({ ...s, behavior: { ...s.behavior, ...p } }));
  const setLayout = (p: Partial<LayoutSettings>) =>
    update((s) => ({ ...s, layout: { ...s.layout, ...p } }));
  // Move an activity-bar panel up/down. Materializes the full current order
  // (starting from the default when none is saved yet), swaps, and persists it.
  const moveActivityPanel = (id: string, dir: -1 | 1) => {
    const ids = orderActivityPanels(settings.layout.activityPanelOrder).map((p) => p.id);
    const i = ids.indexOf(id as (typeof ids)[number]);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setLayout({ activityPanelOrder: ids });
  };
  // Move a toolbar group up/down (same materialize-swap-persist as panels).
  const moveToolGroup = (id: string, dir: -1 | 1) => {
    const ids = orderToolGroups(settings.layout.toolGroupOrder).map((g) => g.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setLayout({ toolGroupOrder: ids });
  };
  const setStatuses = (fn: (list: string[]) => string[]) =>
    update((s) => ({ ...s, markupStatuses: fn(s.markupStatuses) }));
  const setCustomCols = (fn: (list: { id: string; name: string }[]) => { id: string; name: string }[]) =>
    update((s) => ({ ...s, markupCustomColumns: fn(s.markupCustomColumns) }));
  type ToolPanelKey = "toolbox" | "stampCollection";
  const setToolbox = (p: Partial<UserSettings["toolbox"]>) =>
    update((s) => ({ ...s, toolbox: { ...s.toolbox, ...p } }));
  const setStampCollection = (p: Partial<UserSettings["stampCollection"]>) =>
    update((s) => ({ ...s, stampCollection: { ...s.stampCollection, ...p } }));
  const setPanelPrefs = (panel: ToolPanelKey, p: Partial<UserSettings["toolbox"]>) =>
    panel === "toolbox" ? setToolbox(p) : setStampCollection(p);
  const setBates = (p: Partial<UserSettings["bates"]>) =>
    update((s) => ({ ...s, bates: { ...s.bates, ...p } }));
  const setCounters = (p: Partial<UserSettings["counters"]>) =>
    update((s) => ({ ...s, counters: { ...s.counters, ...p } }));
  const togglePanelSection = (panel: ToolPanelKey, key: string) =>
    update((s) => {
      const cur = s[panel].hiddenSections;
      const hidden = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key];
      return { ...s, [panel]: { ...s[panel], hiddenSections: hidden } };
    });
  // Reorder a panel's catalog categories (up/down over the current display order).
  const moveCategory = (panel: ToolPanelKey, cats: { key: string; label: string }[], key: string, dir: -1 | 1) => {
    const keys = orderByKeys(cats, (c) => c.key, settings[panel].categoryOrder).map((c) => c.key);
    const i = keys.indexOf(key);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= keys.length) return;
    [keys[i], keys[j]] = [keys[j], keys[i]];
    setPanelPrefs(panel, { categoryOrder: keys });
  };
  const HANGER_CATEGORIES = [
    { key: "default", label: "Default Tools" },
    ...TAKEOFF_GROUPS.map((g) => ({ key: `tko-${g.group}`, label: g.label })),
  ];
  const STAMP_CATEGORIES = SYMBOL_GROUPS.map((g) => ({ key: `sym-${g.group}`, label: g.label }));
  const removeCustomTool = (id: string) =>
    update((s) => ({ ...s, customTools: s.customTools.filter((t) => t.id !== id) }));

  /** Settings body shared by the Takeoff Hanger + Stamp Collection subs: view /
   *  size, category show-hide + reorder, and the panel's saved-tool list. */
  const renderToolPanelSettings = (
    panel: ToolPanelKey,
    cats: { key: string; label: string }[],
    cfg: { toolWord: string; addPath: string; symbolOnly: boolean; hasRecents?: boolean },
  ) => {
    const prefs = settings[panel];
    const orderedCats = orderByKeys(cats, (c) => c.key, prefs.categoryOrder);
    const owned = settings.customTools.filter((t) => (cfg.symbolOnly ? t.baseTool === "symbol" : t.baseTool !== "symbol"));
    return (
      <section>
        <label className="frow"><span>Default view</span>
          <Select<"symbol" | "detail">
            value={prefs.view}
            ariaLabel={`${cfg.toolWord} view`}
            onChange={(v) => setPanelPrefs(panel, { view: v })}
            options={[
              { value: "detail", label: "Detail (named rows)" },
              { value: "symbol", label: "Symbol (swatches)" },
            ]}
          /></label>
        <label className="frow"><span>{cfg.toolWord} size</span>
          <input type="number" min={20} max={64} step={2} value={prefs.iconSize}
            onChange={(e) => setPanelPrefs(panel, { iconSize: Math.max(20, Math.min(64, Number(e.target.value) || 32)) })}
          /></label>
        {/* §1826 Maximum Recents. ⚠ Rendered for the Takeoff Hanger ONLY — it is
            the one panel with a Recent Tools set, so on Stamp Collection this
            would be a control that governs nothing the user can see. ⚠ Goes
            through `setMaxRecents`, not `setPanelPrefs`, because lowering the cap
            has to trim the list already on screen. */}
        {cfg.hasRecents && (
          <label className="frow"><span>Maximum Recents</span>
            <input type="number" min={1} max={50} step={1} value={settings.toolbox.maxRecents}
              onChange={(e) => setMaxRecents(Number(e.target.value) || 12)}
            /></label>
        )}
        <h4>Categories</h4>
        <p className="hint">Show, hide, and reorder each catalog category. My {cfg.toolWord}s always show.</p>
        {orderedCats.map((sec, i, arr) => (
          <div className="frow" key={sec.key}>
            <span>{sec.label}</span>
            <span className="act-reorder">
              <button type="button" className="act-move" aria-label={`Move ${sec.label} up`}
                disabled={i === 0} onClick={() => moveCategory(panel, cats, sec.key, -1)}>↑</button>
              <button type="button" className="act-move" aria-label={`Move ${sec.label} down`}
                disabled={i === arr.length - 1} onClick={() => moveCategory(panel, cats, sec.key, 1)}>↓</button>
              <input type="checkbox" aria-label={`Show ${sec.label}`}
                checked={!prefs.hiddenSections.includes(sec.key)}
                onChange={() => togglePanelSection(panel, sec.key)} />
            </span>
          </div>
        ))}
        <h4>My {cfg.toolWord}s</h4>
        <p className="hint">
          {owned.length
            ? `${owned.length} saved. Add more from the ${cfg.addPath}. They travel with this settings template.`
            : `No saved ${cfg.toolWord.toLowerCase()}s yet — ${cfg.addPath}. They travel with this settings template.`}
        </p>
        {owned.map((t) => (
          <label className="frow" key={t.id}>
            <span>{t.name} <span className="hint">· {t.baseTool}</span></span>
            <button className="tool danger" onClick={() => removeCustomTool(t.id)}>Remove</button>
          </label>
        ))}
      </section>
    );
  };

  const themeColors = resolveTheme(settings.theme);
  const setThemePreset = (preset: ThemePreset) =>
    update((s) => ({ ...s, theme: { ...s.theme, preset, colors: THEME_PRESETS[preset] } }));
  const setThemeColor = (key: keyof ThemeColors, value: string) =>
    update((s) => {
      const base = s.theme.preset === "custom" ? s.theme.colors : THEME_PRESETS[s.theme.preset];
      return { ...s, theme: { ...s.theme, preset: "custom" as const, colors: { ...base, [key]: value } } };
    });

  const doReset = async () => {
    if (
      await confirmAction({
        message:
          "Reset ALL settings to their defaults? This replaces your customizations. You can still Cancel to undo before closing.",
        confirmLabel: "Reset",
      })
    ) {
      setSettings(DEFAULT_SETTINGS);
    }
  };

  const doExport = async () => {
    const path = await pickSaveJson("amalgative-settings.json");
    if (!path) return;
    await writeTextFile(path, JSON.stringify(useSettingsStore.getState().settings, null, 2));
  };
  const doImport = async () => {
    const path = await pickOpenJson();
    if (!path) return;
    try {
      setSettings(parseSettings(JSON.parse(await readTextFile(path))));
    } catch {
      /* malformed file — ignore, keep current settings */
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>Settings template</strong>
          <input
            ref={searchRef}
            type="search"
            className="settings-search"
            placeholder="Search settings"
            aria-label="Search settings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // The first Escape clears the search; only an empty box lets it reach the dialog.
              if (e.key === "Escape" && query) {
                e.stopPropagation();
                setQuery("");
              }
            }}
          />
        </header>

        <div className="modal-main">
          <nav className="tabbar-v">
            {SETTINGS_GROUPS.map((grp) => (
              <button
                key={grp.group}
                className={`tab${group === grp.group && !searching ? " active" : ""}`}
                onClick={() => {
                  setQuery("");
                  selectGroup(grp.group);
                }}
              >
                {grp.group}
              </button>
            ))}
          </nav>

          <div className="modal-body" ref={bodyRef}>
            {searching && hits === 0 && (
              <p className="hint" data-settings-nohits>
                No setting matches “{query.trim()}”.
              </p>
            )}
            {groupSubs.length > 1 && !searching && (
              <nav className="subtabbar" role="tablist" aria-label="Settings section">
                {groupSubs.map((name) => {
                  const reorderable = group === "Tools";
                  return (
                    <button
                      key={name}
                      role="tab"
                      aria-selected={sub === name}
                      className={`subtab${sub === name ? " active" : ""}${dragSub === name ? " dragging" : ""}`}
                      onClick={() => setSub(name)}
                      draggable={reorderable}
                      onDragStart={reorderable ? () => setDragSub(name) : undefined}
                      onDragOver={reorderable ? (e) => e.preventDefault() : undefined}
                      onDrop={reorderable ? () => dropSubBefore(name) : undefined}
                      onDragEnd={reorderable ? () => setDragSub(null) : undefined}
                      title={reorderable ? "Drag to reorder" : undefined}
                    >
                      {name}
                    </button>
                  );
                })}
              </nav>
            )}
            {tabHeading("General")}
            {is("General") && (
              <section>
                <label className="frow">
                  <span>Return to Select after drawing</span>
                  <input
                    type="checkbox"
                    checked={settings.behavior.revertToSelectAfterDraw}
                    onChange={(e) => setBehavior({ revertToSelectAfterDraw: e.target.checked })}
                  />
                </label>
                {/* §543. ⚠ The FEATURE is the toggle — it is named "Always Show
                    Reply Indicators" — so shipping the badge without a way to
                    turn it off would be building half the spec line. */}
                <label className="frow">
                  <span>Always show reply indicators</span>
                  <input
                    type="checkbox"
                    checked={settings.behavior.alwaysShowReplyIndicators}
                    onChange={(e) => setBehavior({ alwaysShowReplyIndicators: e.target.checked })}
                  />
                </label>
                <p className="hint">
                  Mark markups carrying a comment thread on the sheet, with a reply count you can
                  hover to preview. View-only — never saved into the file.
                </p>
                <label className="frow">
                  <span>Mouse-wheel zoom speed ({settings.behavior.wheelZoomSpeed.toFixed(2)}×)</span>
                  <input
                    type="range"
                    min={0.25}
                    max={20}
                    step={0.25}
                    value={settings.behavior.wheelZoomSpeed}
                    onChange={(e) => setBehavior({ wheelZoomSpeed: Number(e.target.value) })}
                  />
                </label>
                <label className="frow">
                  <span>Zoom on plain wheel (no Ctrl/Cmd)</span>
                  <input
                    type="checkbox"
                    checked={settings.behavior.wheelZoomNoModifier}
                    onChange={(e) => setBehavior({ wheelZoomNoModifier: e.target.checked })}
                  />
                </label>
                <p className="hint">
                  Higher zoom speed magnifies faster per wheel notch. With “zoom on plain wheel”
                  off, the wheel pans and Ctrl/Cmd+wheel zooms.
                </p>
                <label className="frow">
                  <span>Document auto-save (seconds, 0 = off)</span>
                  <input
                    type="number"
                    min={0}
                    max={600}
                    step={1}
                    value={settings.app.autoSaveInterval}
                    onChange={(e) => setApp({ autoSaveInterval: Number(e.target.value) })}
                  />
                </label>
                <p className="hint">
                  Auto-saves the open document (.amed) on this interval; 0 disables it
                  (manual save only). Your settings always save instantly regardless.
                </p>

                <h4>Template</h4>
                <div className="frow">
                  <span>Settings file</span>
                  <span className="btn-row">
                    <button className="tool" onClick={doExport}>Export…</button>
                    <button className="tool" onClick={doImport}>Import…</button>
                  </span>
                </div>
                <p className="hint">Reset to defaults lives under Advanced ▸ Developer.</p>
              </section>
            )}

            {tabHeading("Profiles")}
            {is("Profiles") && (
              <section>
                <p className="hint">
                  A profile is a saved snapshot of every setting (theme, layout,
                  toolbar / activity-bar arrangement, units, defaults…). Apply one to
                  switch your whole setup on the fly. Saving captures the current
                  settings; applying replaces them.
                </p>

                <h4>Saved profiles</h4>
                {profiles.length === 0 && (
                  <p className="hint">No profiles yet — save the current settings below.</p>
                )}
                {profiles.map((p) => (
                  <div className="frow profile-row" key={p.id}>
                    <input
                      className="profile-name"
                      type="text"
                      value={p.name}
                      aria-label={`Profile name for ${p.name}`}
                      onChange={(e) => useProfilesStore.getState().rename(p.id, e.target.value)}
                    />
                    {activeProfileId === p.id && <span className="profile-active">active</span>}
                    <span className="profile-actions">
                      <button className="tool" onClick={() => useProfilesStore.getState().apply(p.id)}>Apply</button>
                      <button className="tool" title="Overwrite with the current settings"
                        onClick={() => useProfilesStore.getState().overwrite(p.id)}>Update</button>
                      <button className="tool danger" onClick={() => useProfilesStore.getState().remove(p.id)}>Delete</button>
                    </span>
                  </div>
                ))}

                <h4>Save current settings</h4>
                <div className="frow">
                  <input
                    className="profile-name"
                    type="text"
                    placeholder="Profile name"
                    aria-label="New profile name"
                    value={newProfileName}
                    onChange={(e) => setNewProfileName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && newProfileName.trim()) {
                        useProfilesStore.getState().saveCurrent(newProfileName);
                        setNewProfileName("");
                      }
                    }}
                  />
                  <button
                    className="tool"
                    disabled={!newProfileName.trim()}
                    onClick={() => {
                      useProfilesStore.getState().saveCurrent(newProfileName);
                      setNewProfileName("");
                    }}
                  >
                    Save as new
                  </button>
                </div>

                {/*
                  ⚠ spec §23 / `Feature_list.md:17-19` — the five role workspaces,
                  the `.amedprofile` registry and the drag-and-drop Creator. A
                  SECOND axis, not more of the list above: a saved profile
                  replaces the whole settings template, a role view merges a
                  layout. `engine/settings/rolePresets.ts` carries the argument.
                */}
                <ProfileCreator />
              </section>
            )}

            {tabHeading("Statuses")}
            {is("Statuses") && (
              <section>
                <h4>Status options</h4>
                <p className="hint">
                  The review statuses available in the Markups List Status dropdown.
                  A “none” option (—) is always available. Changes apply live and
                  travel with this settings template.
                </p>
                {settings.markupStatuses.length === 0 && (
                  <p className="hint">No custom statuses — only “none” (—) is available.</p>
                )}
                {settings.markupStatuses.map((s, i, arr) => (
                  <div className="frow" key={i}>
                    <input
                      className="profile-name"
                      type="text"
                      value={s}
                      placeholder="Status name"
                      aria-label={`Status ${i + 1}`}
                      onChange={(e) => {
                        const v = e.target.value;
                        setStatuses((list) => list.map((x, j) => (j === i ? v : x)));
                      }}
                    />
                    <span className="act-reorder">
                      <button type="button" className="act-move" aria-label={`Move status ${i + 1} up`}
                        disabled={i === 0} onClick={() => setStatuses((list) => swap(list, i, i - 1))}>↑</button>
                      <button type="button" className="act-move" aria-label={`Move status ${i + 1} down`}
                        disabled={i === arr.length - 1} onClick={() => setStatuses((list) => swap(list, i, i + 1))}>↓</button>
                      <button
                        className="tool danger"
                        aria-label={`Remove status ${s || i + 1}`}
                        title="Remove"
                        onClick={() => setStatuses((list) => list.filter((_, j) => j !== i))}
                      >
                        ×
                      </button>
                    </span>
                  </div>
                ))}
                <div className="frow">
                  <span className="btn-row">
                    <button className="tool" onClick={() => setStatuses((list) => [...list, ""])}>
                      + Add status
                    </button>
                  </span>
                </div>
              </section>
            )}

            {tabHeading("Columns")}
            {is("Columns") && (
              <section>
                <h4>Custom columns</h4>
                <p className="hint">
                  Add your own columns to the Markups List. Each markup stores its
                  value for the column; double-click a cell in the list to edit it.
                  Toggle a column's visibility from the list's column chooser.
                </p>
                {settings.markupCustomColumns.length === 0 && (
                  <p className="hint">No custom columns yet.</p>
                )}
                {settings.markupCustomColumns.map((col, i, arr) => (
                  <div className="frow" key={col.id}>
                    <input
                      className="profile-name"
                      type="text"
                      value={col.name}
                      placeholder="Column name"
                      aria-label="Custom column name"
                      onChange={(e) => {
                        const name = e.target.value;
                        setCustomCols((list) => list.map((c) => (c.id === col.id ? { ...c, name } : c)));
                      }}
                    />
                    <span className="act-reorder">
                      <button type="button" className="act-move" aria-label={`Move column ${col.name || i + 1} up`}
                        disabled={i === 0} onClick={() => setCustomCols((list) => swap(list, i, i - 1))}>↑</button>
                      <button type="button" className="act-move" aria-label={`Move column ${col.name || i + 1} down`}
                        disabled={i === arr.length - 1} onClick={() => setCustomCols((list) => swap(list, i, i + 1))}>↓</button>
                      <button
                        className="tool danger"
                        aria-label={`Remove column ${col.name || "unnamed"}`}
                        title="Remove"
                        onClick={() => setCustomCols((list) => list.filter((c) => c.id !== col.id))}
                      >
                        ×
                      </button>
                    </span>
                  </div>
                ))}
                <div className="frow">
                  <span className="btn-row">
                    <button
                      className="tool"
                      onClick={() => setCustomCols((list) => [...list, { id: crypto.randomUUID(), name: "" }])}
                    >
                      + Add column
                    </button>
                  </span>
                </div>
              </section>
            )}

            {tabHeading("Theme")}
            {is("Theme") && (
              <section>
                <h4>Preset</h4>
                <div className="theme-presets">
                  {(["dark", "light", "oled"] as ThemePreset[]).map((p) => (
                    <button
                      key={p}
                      className={`tool${settings.theme.preset === p ? " active" : ""}`}
                      onClick={() => setThemePreset(p)}
                    >
                      {p === "oled" ? "OLED" : p[0].toUpperCase() + p.slice(1)}
                    </button>
                  ))}
                  {settings.theme.preset === "custom" && <span className="hint">Custom</span>}
                </div>
                <label className="frow">
                  <span>Sheet display</span>
                  <Select<SheetDisplayMode>
                    value={sheetDisplayMode(settings.behavior)}
                    ariaLabel="Sheet display"
                    options={SHEET_DISPLAY_MODES.map((m) => ({ value: m, label: SHEET_DISPLAY_LABELS[m] }))}
                    onChange={(v) => update((s) => ({ ...s, behavior: { ...s.behavior, ...applySheetDisplay(v) } }))}
                  />
                </label>
                <p className="hint">
                  Dim veils the whole viewport to cut glare; Invert renders the sheet dark to reduce eye
                  strain — markups keep their colours either way. View-only, never saved into the file.
                  Also on the menu bar and under View ▸ Sheet Display.
                </p>

                <h4>Viewport aids</h4>
                <label className="frow">
                  <span>Crosshair colour</span>
                  <input type="color" value={settings.behavior.crosshairColor}
                    onChange={(e) => setBehavior({ crosshairColor: e.target.value })} /></label>
                <label className="frow">
                  <span>Ruler units</span>
                  <Select<UserSettings["behavior"]["rulerUnit"]>
                    value={settings.behavior.rulerUnit}
                    ariaLabel="Ruler units"
                    options={RULER_UNITS}
                    onChange={(v) => setBehavior({ rulerUnit: v })}
                  />
                </label>
                <p className="hint">
                  Auto follows the drawing: a calibrated sheet reads in real units, an uncalibrated one in
                  points. Picking a unit measures the paper instead (72 pt = 1 in), ignoring scale.
                  Toggle the rulers and crosshair under View.
                </p>

                <h4>Interface size</h4>
                <label className="frow">
                  <span>Interface size</span>
                  <Select
                    value={String(settings.theme.scale ?? 1)}
                    ariaLabel="Interface size"
                    options={UI_SCALES.map((s) => ({ value: s.value, label: s.label }))}
                    onChange={(v) => update((s) => ({ ...s, theme: { ...s.theme, scale: Number(v) } }))}
                  />
                </label>
                <p className="hint">Scales the interface chrome (menus, panels, text). The PDF has its own zoom.</p>
                <label className="frow">
                  <span>Grab point size (px)</span>
                  {/* outline color is in the Colors list below ("Grab point outline") */}
                  <input type="number" min={2} max={12} step={1}
                    value={settings.theme.gripSize ?? 4}
                    onChange={(e) => update((s) => ({ ...s, theme: { ...s.theme, gripSize: Number(e.target.value) } }))} />
                </label>

                <h4>Colors</h4>
                {THEME_TOKENS.map(({ key, label }) => (
                  <label className="frow" key={key}>
                    <span>{label}</span>
                    <input
                      type="color"
                      value={themeColors[key]}
                      onChange={(e) => setThemeColor(key, e.target.value)}
                    />
                  </label>
                ))}
                <p className="hint">
                  Colors apply live across the app. Editing any color switches the preset to
                  “Custom”; pick a preset to reset. The theme travels with this settings template.
                </p>
              </section>
            )}

            {tabHeading("Layout")}
            {is("Layout") && (
              <section>
                    <h4>Interface element locations</h4>
                    <label className="frow"><span>Activity bar</span>
                      <Select<Edge> value={settings.layout.activityBar} ariaLabel="Activity bar position"
                        onChange={(v) => setLayout({ activityBar: v })} options={EDGE_OPTIONS} /></label>
                    <label className="frow"><span>Panels (Pages / Bookmarks / Layers)</span>
                      <Select<Edge> value={settings.layout.drawers} ariaLabel="Panels position"
                        onChange={(v) => setLayout({ drawers: v })} options={EDGE_OPTIONS} /></label>
                    <label className="frow"><span>Tool bar</span>
                      <Select<Edge> value={settings.layout.toolbar} ariaLabel="Tool bar position"
                        onChange={(v) => setLayout({ toolbar: v })} options={EDGE_OPTIONS} /></label>
                    <label className="frow"><span>Quick settings bar</span>
                      <Select<"top" | "bottom" | "left" | "right" | "off"> value={settings.layout.quickSettings} ariaLabel="Quick settings bar"
                        onChange={(v) => setLayout({ quickSettings: v })}
                        options={[
                          { value: "top", label: "Top" },
                          { value: "bottom", label: "Bottom" },
                          { value: "left", label: "Left" },
                          { value: "right", label: "Right" },
                          { value: "off", label: "Off" },
                        ]} /></label>
                    <label className="frow"><span>Always show quick settings bar</span>
                      <input type="checkbox" checked={settings.layout.quickSettingsAlways}
                        onChange={(e) => setLayout({ quickSettingsAlways: e.target.checked })} /></label>
                    <label className="frow"><span>Reserve its space when hidden (no layout jump)</span>
                      <input type="checkbox" checked={settings.layout.quickSettingsReserveSpace}
                        onChange={(e) => setLayout({ quickSettingsReserveSpace: e.target.checked })} /></label>
                    <p className="hint">
                      Where the interface rails and drawers dock. Drawers open just inside their
                      edge — between the rail and the document. The quick settings bar shows
                      context-sensitive style controls; "Always show" keeps it visible even with no
                      tool or selection active (it then edits the default style). "Reserve its space"
                      keeps its slot when it auto-hides so the activity bar, tool bar, and document
                      don't jump. Changes apply live.
                    </p>
              </section>
            )}

            {tabHeading("Status Bar")}
            {is("Status Bar") && (
              <section>
                    <h4>Status bar elements</h4>
                    {(
                      [
                        ["markupList", "Markups list toggle"],
                        ["viewport", "Viewport controls (page view · 1:1 · fit)"],
                        ["layout", "Layout & new view"],
                        ["pages", "Page navigation"],
                        ["zoom", "Zoom"],
                        ["snap", "Snapping on / off"],
                        ["scale", "Scale"],
                        ["cursorLocation", "Cursor location (x, y)"],
                        ["fileName", "Current file name"],
                      ] as const
                    ).map(([key, label]) => (
                      <label className="frow" key={key}>
                        <span>{label}</span>
                        <input
                          type="checkbox"
                          checked={settings.layout.statusBar[key]}
                          aria-label={`Show ${label} in the status bar`}
                          onChange={(e) =>
                            setLayout({ statusBar: { ...settings.layout.statusBar, [key]: e.target.checked } })
                          }
                        />
                      </label>
                    ))}
                    <p className="hint">
                      Show or hide each element of the footer status bar. The page navigation stays
                      centred; hidden elements simply drop out. Changes apply live.
                    </p>
              </section>
            )}

            {tabHeading("Toolbar")}
            {is("Toolbar") && (
              <section>
                    <label className="frow"><span>Columns</span>
                      <Select<"1" | "2"> value={String(settings.layout.toolbarColumns) as "1" | "2"} ariaLabel="Tool bar columns"
                        onChange={(v) => setLayout({ toolbarColumns: v === "2" ? 2 : 1 })}
                        options={[{ value: "1", label: "1 (single)" }, { value: "2", label: "2 (wide)" }]} /></label>
                    <p className="hint">Number of icons across the tool chest.</p>

                    <h4>Toolbar groups</h4>
                    {orderToolGroups(settings.layout.toolGroupOrder).map((g, i, arr) => (
                      <div className="frow" key={g.id}>
                        <span>{g.label}</span>
                        <span className="act-reorder">
                          <button type="button" className="act-move" aria-label={`Move ${g.label} up`}
                            disabled={i === 0} onClick={() => moveToolGroup(g.id, -1)}>↑</button>
                          <button type="button" className="act-move" aria-label={`Move ${g.label} down`}
                            disabled={i === arr.length - 1} onClick={() => moveToolGroup(g.id, 1)}>↓</button>
                          <input
                            type="checkbox"
                            aria-label={`Show ${g.label} on the toolbar`}
                            checked={settings.layout.toolGroups[g.id] !== false}
                            onChange={(e) =>
                              setLayout({
                                toolGroups: { ...settings.layout.toolGroups, [g.id]: e.target.checked },
                              })
                            }
                          />
                        </span>
                      </div>
                    ))}
                    <p className="hint">Show, hide, and reorder each tool group on the toolbar.</p>
              </section>
            )}

            {tabHeading("Activity Bar")}
            {is("Activity Bar") && (
              <section>
                    <label className="frow"><span>Open on startup</span>
                      <Select<"none" | "pages" | "bookmarks" | "layers">
                        value={settings.layout.startupPanel} ariaLabel="Panel to open on startup"
                        onChange={(v) => setLayout({ startupPanel: v })} options={STARTUP_OPTIONS} /></label>
                    <p className="hint">Which drawer opens automatically when the app launches.</p>

                    <h4>Panels</h4>
                    {orderActivityPanels(settings.layout.activityPanelOrder).map((p, i, arr) => (
                      <div className="frow" key={p.id}>
                        <span className="act-panel-name">
                          <PanelIcon id={p.id} />
                          {p.label}
                          {/* ⚠ Inline, not a tooltip: this row has the width for it, and
                              the house rule is that a disabled control states its reason
                              IN the panel rather than only on hover. The rail and the
                              Window menu use the same string in a tooltip because an icon
                              and a menu row have nowhere to put it. */}
                          {!isPanelEnabled(p) && <span className="hint"> — {p.reason}</span>}
                        </span>
                        <span className="act-reorder">
                          <button type="button" className="act-move" aria-label={`Move ${p.label} up`}
                            disabled={i === 0} onClick={() => moveActivityPanel(p.id, -1)}>↑</button>
                          <button type="button" className="act-move" aria-label={`Move ${p.label} down`}
                            disabled={i === arr.length - 1} onClick={() => moveActivityPanel(p.id, 1)}>↓</button>
                          <input
                            type="checkbox"
                            aria-label={`Show ${p.label} on the activity bar`}
                            checked={isActivityPanelVisible(settings.layout.activityPanels, p.id)}
                            onChange={(e) =>
                              setLayout({
                                activityPanels: {
                                  ...settings.layout.activityPanels,
                                  [p.id]: e.target.checked,
                                },
                              })
                            }
                          />
                        </span>
                      </div>
                    ))}
                    <p className="hint">
                      Show, hide, and reorder the panels on the activity-bar rail. Hidden
                      panels stay reachable from Window ▸ Panels.
                    </p>
              </section>
            )}

            {tabHeading("AI")}
            {is("AI") && (
              <section>
                <label className="frow"><span>Enable AI assistant</span>
                  <input type="checkbox" checked={ai.enabled} onChange={(e) => setAi({ enabled: e.target.checked })} /></label>
                <label className="frow"><span>Provider</span>
                  <Select<AiConfig["provider"]> value={ai.provider} ariaLabel="AI provider"
                    onChange={(v) => setAi({ provider: v })}
                    options={[
                      { value: "anthropic", label: "Anthropic (Claude)" },
                      { value: "openai", label: "OpenAI" },
                      { value: "gemini", label: "Google Gemini" },
                      { value: "ollama", label: "Ollama (local)" },
                      { value: "lmstudio", label: "LM Studio (local)" },
                      { value: "custom", label: "Custom" },
                    ]} /></label>
                <label className="frow"><span>Model</span>
                  <input type="text" value={ai.model} onChange={(e) => setAi({ model: e.target.value })} placeholder="e.g. claude-sonnet-5" /></label>
                <label className="frow"><span>Base URL</span>
                  <input type="text" value={ai.baseUrl} onChange={(e) => setAi({ baseUrl: e.target.value })} placeholder="local/custom endpoints, e.g. http://localhost:11434" /></label>
                {/* ⚠ WRITE-ONLY. The field never shows a stored key, because the
                    app never has one to show: it is written straight to Rust and
                    read back only as a name (§H1.6 gate 5). A password field
                    pre-filled with the real value is the pattern this replaces. */}
                <label className="frow"><span>API key</span>
                  <input
                    type="password"
                    value={keyDraft}
                    onChange={(e) => { setKeyDraft(e.target.value); setKeyStatus(null); }}
                    disabled={!hasTauri()}
                    placeholder={
                      !hasTauri()
                        ? "(desktop app only)"
                        : ai.provider === "ollama" || ai.provider === "lmstudio"
                          ? "(not required for local)"
                          : hasSavedKey
                            ? "a key is saved — type a new one to replace it"
                            : "sk-…"
                    }
                  /></label>
                {/* ⚠ `btn-row` and `tool` are EXISTING classes. This row first
                    used `className="row gap"`, which exists nowhere in
                    `tokens.css` — it type-checked, built, passed all five gates
                    and rendered the buttons colliding with the status text.
                    Nothing checks a className, and `tokens.css` is byte-shared
                    with Draft, so inventing one here would also mean a matching
                    commit in the other repo. */}
                <div className="frow">
                  <span className="hint">
                    {keyStatus
                      ?? (!secretsLoaded
                        ? "Checking…"
                        : hasSavedKey
                          ? "A key is saved for this provider."
                          : "No key saved for this provider.")}
                  </span>
                  <span className="btn-row">
                    <button
                      type="button"
                      className="tool"
                      disabled={!hasTauri() || !keyDraft.trim()}
                      onClick={() => {
                        void setKey(ai.provider, keyDraft)
                          .then(() => { setKeyDraft(""); setKeyStatus("Key saved."); })
                          .catch((e) => setKeyStatus(e instanceof Error ? e.message : String(e)));
                      }}
                    >Save key</button>
                    <button
                      type="button"
                      className="tool"
                      disabled={!hasTauri() || !hasSavedKey}
                      onClick={() => {
                        void clearKey(ai.provider)
                          .then(() => { setKeyDraft(""); setKeyStatus("Key removed."); })
                          .catch((e) => setKeyStatus(e instanceof Error ? e.message : String(e)));
                      }}
                    >Remove key</button>
                  </span>
                </div>
                <p className="hint">
                  {hasTauri()
                    ? "Keys are written straight to local storage on this machine and are never held by the app, never shown back, and never included in the exported settings template. Saving takes effect immediately — Cancel does not undo it."
                    : SECRETS_UNAVAILABLE_IN_BROWSER}
                </p>
              </section>
            )}

            {tabHeading("MCP")}
            {is("MCP") && (
              <section>
                <h4>MCP bridge</h4>
                <label className="frow"><span>Connect to MCP server</span>
                  <input
                    type="checkbox"
                    checked={ai.mcpBridge.enabled}
                    onChange={(e) => setAi({ mcpBridge: { ...ai.mcpBridge, enabled: e.target.checked } })}
                  /></label>
                <label className="frow"><span>MCP server URL</span>
                  <input
                    type="text"
                    value={ai.mcpBridge.url}
                    onChange={(e) => setAi({ mcpBridge: { ...ai.mcpBridge, url: e.target.value } })}
                    placeholder="ws://127.0.0.1:8787"
                  /></label>
                <p className="hint">
                  Lets an external AI client drive the app through the conductor's tools. Run the
                  server in <code>mcp-server/</code> and point your MCP client at it. Local only.
                </p>
              </section>
            )}

            {tabHeading("Units")}
            {is("Units") && (
              <section>
                <label className="frow"><span>Measurement system</span>
                  <Select<Units["system"]> value={u.system} ariaLabel="Measurement system"
                    onChange={(v) => setUnits({ system: v })}
                    options={[{ value: "imperial", label: "Imperial" }, { value: "metric", label: "Metric" }, { value: "pixel", label: "Pixel" }]} /></label>
                <label className="frow"><span>Imperial format</span>
                  <Select<Units["imperialUnit"]> value={u.imperialUnit} ariaLabel="Imperial format"
                    onChange={(v) => setUnits({ imperialUnit: v })}
                    options={[{ value: "feet-inches", label: "Feet + inches (12'-6\")" }, { value: "inches", label: "Inches" }, { value: "feet-decimal", label: "Decimal feet" }]} /></label>
                <label className="frow"><span>Metric unit</span>
                  <Select<Units["metricUnit"]> value={u.metricUnit} ariaLabel="Metric unit"
                    onChange={(v) => setUnits({ metricUnit: v })}
                    options={[{ value: "millimeter", label: "Millimeters" }, { value: "centimeter", label: "Centimeters" }, { value: "meter", label: "Meters" }, { value: "kilometer", label: "Kilometers" }]} /></label>
                <label className="frow"><span>Fraction precision</span>
                  <Select<string> value={String(u.fractionalPrecision)} ariaLabel="Fraction precision"
                    onChange={(v) => setUnits({ fractionalPrecision: Number(v) as Units["fractionalPrecision"] })}
                    options={[2, 4, 8, 16, 32, 64].map((d) => ({ value: String(d), label: `1/${d}"` }))} /></label>
                <label className="frow"><span>Decimal places</span>
                  <input type="number" min={0} max={6} value={u.decimalPlaces}
                    onChange={(e) => setUnits({ decimalPlaces: Math.max(0, Math.min(6, Number(e.target.value) || 0)) })} /></label>
                <label className="frow"><span>Show unit symbols</span>
                  <input type="checkbox" checked={u.showUnits} onChange={(e) => setUnits({ showUnits: e.target.checked })} /></label>
                <p className="hint">
                  Defaults for the measurement/takeoff engine (Phase 2). Fraction precision applies
                  to Feet + inches; decimal places to decimal &amp; metric styles.
                </p>
              </section>
            )}

            {tabHeading("Drawing")}
            {is("Drawing") && (
              <section>
                <p className="hint">Default style for new drawing markups (shapes, lines, pen).</p>
                <label className="frow"><span>Stroke color</span>
                  <input type="color" value={g.strokeColor} onChange={(e) => setGlobal({ strokeColor: e.target.value })} /></label>
                <label className="frow"><span>Stroke width (pt)</span>
                  <input type="number" min={0.25} step={0.25} value={g.strokeWidth} onChange={(e) => setGlobal({ strokeWidth: Number(e.target.value) })} /></label>
                <label className="frow"><span>Line style</span>
                  <Select<StyleDefaults["lineStyle"]> value={g.lineStyle} ariaLabel="Line style"
                    onChange={(v) => setGlobal({ lineStyle: v })}
                    options={TOOL_DEFAULT_LINE_STYLE_OPTS} /></label>
                <label className="frow"><span>Stroke opacity</span>
                  <input type="range" min={0} max={1} step={0.05} value={g.strokeOpacity} onChange={(e) => setGlobal({ strokeOpacity: Number(e.target.value) })} /></label>
                <label className="frow"><span>Fill</span>
                  <input type="checkbox" checked={g.fillColor !== null} onChange={(e) => setGlobal({ fillColor: e.target.checked ? "#ffff00" : null })} /></label>
                {g.fillColor !== null && (
                  <label className="frow"><span>Fill color</span>
                    <input type="color" value={g.fillColor} onChange={(e) => setGlobal({ fillColor: e.target.value })} /></label>
                )}
              </section>
            )}

            {tabHeading("Measurement")}
            {is("Measurement") && (
              <section>
                <h4>Measurement tools</h4>
                <p className="hint">
                  Defaults for takeoff markups (length, area, count, …) so they read distinctly
                  from annotations. Unset fields inherit the drawing defaults.
                </p>
                <label className="frow"><span>Stroke color</span>
                  <input type="color" value={em.strokeColor} onChange={(e) => setMeasure({ strokeColor: e.target.value })} /></label>
                <label className="frow"><span>Stroke width (pt)</span>
                  <input type="number" min={0.25} step={0.25} value={em.strokeWidth} onChange={(e) => setMeasure({ strokeWidth: Number(e.target.value) })} /></label>
                <label className="frow"><span>Line style</span>
                  <Select<StyleDefaults["lineStyle"]> value={em.lineStyle} ariaLabel="Measurement line style"
                    onChange={(v) => setMeasure({ lineStyle: v })}
                    options={TOOL_DEFAULT_LINE_STYLE_OPTS} /></label>
                <label className="frow"><span>Stroke opacity</span>
                  <input type="range" min={0} max={1} step={0.05} value={em.strokeOpacity} onChange={(e) => setMeasure({ strokeOpacity: Number(e.target.value) })} /></label>
                <label className="frow"><span>Fill (area)</span>
                  <input type="checkbox" checked={em.fillColor !== null} onChange={(e) => setMeasure({ fillColor: e.target.checked ? "#1e88e5" : null })} /></label>
                {em.fillColor !== null && (
                  <label className="frow"><span>Fill color</span>
                    <input type="color" value={em.fillColor} onChange={(e) => setMeasure({ fillColor: e.target.value })} /></label>
                )}
              </section>
            )}

            {tabHeading("Scales")}
            {is("Scales") && (
              <section>
                <h4>Scale presets</h4>
                <p className="hint">
                  The scales offered in the Measurements panel's Preset dropdown. Hide the ones you
                  don't use, and add your own common scales. Saved with your settings/profile.
                </p>
                <h4>Add a scale</h4>
                <label className="frow">
                  <span>Name (optional)</span>
                  <input
                    type="text"
                    placeholder='e.g. 1" = 30 mi'
                    value={scaleForm.name}
                    onChange={(e) => setScaleForm((f) => ({ ...f, name: e.target.value }))}
                  />
                </label>
                <label className="frow">
                  <span>Scale (paper = real)</span>
                  <span className="scale-def">
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={scaleForm.paperVal}
                      aria-label="Paper amount"
                      onChange={(e) => setScaleForm((f) => ({ ...f, paperVal: e.target.value }))}
                    />
                    <Select<string>
                      value={scaleForm.paperUnit}
                      ariaLabel="Paper unit"
                      onChange={(v) => setScaleForm((f) => ({ ...f, paperUnit: v }))}
                      options={PAPER_UNITS.map((u) => ({ value: u.value, label: u.label }))}
                    />
                    <span className="scale-eq">=</span>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={scaleForm.realVal}
                      aria-label="Real amount"
                      onChange={(e) => setScaleForm((f) => ({ ...f, realVal: e.target.value }))}
                    />
                    <Select<RealUnit>
                      value={scaleForm.realUnit}
                      ariaLabel="Real unit"
                      onChange={(v) => setScaleForm((f) => ({ ...f, realUnit: v }))}
                      options={REAL_UNIT_OPTS}
                    />
                  </span>
                </label>
                <button className="tool" onClick={addCustomScale}>＋ Add scale</button>

                {sp.custom.length > 0 && (
                  <>
                    <h4>My scales</h4>
                    {sp.custom.map((c) => (
                      <label className="frow" key={c.id}>
                        <span>{c.name}</span>
                        <button className="tool danger" onClick={() => removeCustomScale(c.id)}>Remove</button>
                      </label>
                    ))}
                  </>
                )}

                <h4>Built-in scales</h4>
                <p className="hint">Uncheck a scale to hide it from the Preset dropdown.</p>
                {SCALE_GROUPS.map((grp) => (
                  <div key={grp}>
                    <div className="scale-grouphdr">{grp}</div>
                    {SCALE_PRESETS.filter((p) => p.group === grp).map((p) => (
                      <label className="frow" key={p.id}>
                        <span>{p.label}</span>
                        <input
                          type="checkbox"
                          checked={!sp.hidden.includes(p.id)}
                          onChange={() => toggleHiddenPreset(p.id)}
                        />
                      </label>
                    ))}
                  </div>
                ))}
              </section>
            )}

            {tabHeading("Selection")}
            {is("Selection") && (
              <section>
                <h4>Marquee (rubber-band) select</h4>
                <p className="hint">
                  Drag on empty space with the Select tool to rubber-band select. By default
                  left→right selects only fully-enclosed markups (window); right→left selects
                  anything the box touches (crossing). Flip to swap those.
                </p>
                <label className="frow"><span>Window box colour (fully enclosed)</span>
                  <input type="color" value={settings.behavior.marqueeWindowColor}
                    onChange={(e) => setBehavior({ marqueeWindowColor: e.target.value })} /></label>
                <label className="frow"><span>Crossing box colour (anything touched)</span>
                  <input type="color" value={settings.behavior.marqueeCrossingColor}
                    onChange={(e) => setBehavior({ marqueeCrossingColor: e.target.value })} /></label>
                <label className="frow"><span>Flip drag direction (right→left = window)</span>
                  <input type="checkbox" checked={settings.behavior.marqueeFlip}
                    onChange={(e) => setBehavior({ marqueeFlip: e.target.checked })} /></label>
              </section>
            )}

            {tabHeading("Grid & Snap")}
            {is("Grid & Snap") && (
              <section>
                <h4>Grid</h4>
                <p className="hint">
                  The grid is a view aid drawn on the sheet — it never exports or prints.
                  Showing it and snapping to it are independent, so you can snap to an
                  invisible grid or show one purely as a visual reference. Spacing is paper
                  size, not drawing scale.
                </p>
                <label className="frow"><span>Show grid</span>
                  <input type="checkbox" checked={settings.behavior.showGrid}
                    onChange={(e) => setBehavior({ showGrid: e.target.checked })} /></label>
                <label className="frow"><span>Grid spacing</span>
                  <Select value={String(settings.behavior.gridSpacing)} ariaLabel="Grid spacing"
                    onChange={(v) => setBehavior({ gridSpacing: Number(v) })}
                    options={[
                      { value: "18", label: "1/4 in" },
                      { value: "36", label: "1/2 in" },
                      { value: "72", label: "1 in" },
                      { value: "14.17", label: "5 mm" },
                      { value: "28.35", label: "10 mm" },
                    ]} /></label>

                <h4>Snapping</h4>
                <p className="hint">
                  Snapping nudges new and moved geometry onto meaningful positions. Hold
                  <strong> Alt</strong> during a drag to ignore it for that one gesture.
                  Markup points win over the grid when both are in range.
                </p>
                <label className="frow"><span>Snap to grid</span>
                  <input type="checkbox" checked={settings.behavior.snapToGrid}
                    onChange={() => setBehavior(toggleSnapKind(settings.behavior, "grid"))} /></label>
                <label className="frow"><span>Snap to markups (ends · midpoints · centres · corners)</span>
                  <input type="checkbox" checked={settings.behavior.snapToMarkup}
                    onChange={() => setBehavior(toggleSnapKind(settings.behavior, "markup"))} /></label>
                <label className="frow"><span>Snap to PDF content (the drawing's own line ends and corners)</span>
                  <input type="checkbox" checked={settings.behavior.snapToContent}
                    onChange={() => setBehavior(toggleSnapKind(settings.behavior, "content"))} /></label>
                <p className="hint">
                  Content points are extracted from the sheet the first time you need them,
                  then cached per page — the first snap after opening a dense sheet may lag a
                  moment. A scanned (image-only) sheet has no vector geometry to offer.
                </p>
                <label className="frow"><span>Snap distance (screen pixels)</span>
                  <input type="number" min={2} max={40} step={1}
                    value={settings.behavior.snapTolerance}
                    onChange={(e) => setBehavior({ snapTolerance: Math.max(2, Number(e.target.value) || 10) })} /></label>
                <p className="hint">
                  Measured on screen, not on the sheet, so snapping behaves the same at every
                  zoom level instead of getting grabbier as you zoom out.
                </p>

              </section>
            )}

            {tabHeading("Sketch to Scale")}
            {is("Sketch to Scale") && (
              <section>
                <p className="hint">
                  Draw to exact dimensions by typing them. With a drawing tool mid-gesture, type a
                  length — <strong>12'-6"</strong>, <strong>10.5'</strong>, <strong>400mm</strong> — an
                  angle like <strong>@45</strong>, an offset like <strong>@10,5</strong>, or both
                  (<strong>12'-6" @30</strong>). A field opens beside the point you are drawing from;
                  Enter commits the exact next point and Escape closes it. The field shows the unit a
                  bare number means, and echoes what it understood before you commit.
                </p>
                <h4>Ortho</h4>
                <p className="hint">
                  Ortho constrains a typed segment to the nearest quarter turn, so a run of walls
                  stays square without aiming. Hold <strong>Shift</strong> to invert it for one
                  segment — with ortho off Shift constrains, and with ortho on Shift frees the angle,
                  so the mode is never something you have to come back here to escape. The field
                  shows which way it is set while you type, and can toggle it without losing what you
                  have typed.
                </p>
                <label className="frow"><span>Ortho (constrain typed segments to 90°)</span>
                  <input type="checkbox" checked={settings.sketchToScale.ortho}
                    onChange={(e) => update((st) => ({ ...st, sketchToScale: { ...st.sketchToScale, ortho: e.target.checked } }))} /></label>
              </section>
            )}

            {tabHeading("Text")}
            {is("Text") && (
              <section>
                <label className="frow"><span>Font</span>
                  {/* §62.2 — the same picker as Properties, over the computer's fonts. */}
                  <FontPicker value={t.fontFamily} onChange={(v) => setText({ fontFamily: v })} /></label>
                <label className="frow"><span>Size (pt)</span>
                  <input type="number" min={4} step={1} value={t.fontSize} onChange={(e) => setText({ fontSize: Number(e.target.value) })} /></label>
                <label className="frow"><span>Color</span>
                  <input type="color" value={t.color} onChange={(e) => setText({ color: e.target.value })} /></label>
                <label className="frow"><span>Bold</span>
                  <input type="checkbox" checked={t.bold} onChange={(e) => setText({ bold: e.target.checked })} /></label>
                <label className="frow"><span>Italic</span>
                  <input type="checkbox" checked={t.italic} onChange={(e) => setText({ italic: e.target.checked })} /></label>
                <label className="frow"><span>Underline</span>
                  <input type="checkbox" checked={t.underline} onChange={(e) => setText({ underline: e.target.checked })} /></label>
                <label className="frow"><span>Align</span>
                  <Select<TextDefaults["align"]> value={t.align} ariaLabel="Text align"
                    onChange={(v) => setText({ align: v })}
                    options={[{ value: "left", label: "Left" }, { value: "center", label: "Center" }, { value: "right", label: "Right" }]} /></label>
                <label className="frow"><span>Fit boxes to text</span>
                  <input type="checkbox" checked={t.fitToText} onChange={(e) => setText({ fitToText: e.target.checked })} /></label>
                <p className="hint">
                  A single click makes a box that grows to fit what you type. Click-drag draws a
                  fixed-size box that keeps its dimensions (text wraps to its width). Turn on
                  "Fit boxes to text" to make every box — including dragged ones — auto-size instead.
                </p>
              </section>
            )}

            {tabHeading("Dimensions")}
            {is("Dimensions") && (
              <section>
                <label className="frow"><span>Type</span>
                  <Select<DimensionStyle["dimensionType"]> value={d.dimensionType} ariaLabel="Dimension type"
                    onChange={(v) => setDim({ dimensionType: v })}
                    options={[{ value: "linear", label: "Linear" }, { value: "aligned", label: "Aligned" }, { value: "angular", label: "Angular" }, { value: "radial", label: "Radial" }, { value: "diameter", label: "Diameter" }]} /></label>
                <label className="frow"><span>Color</span>
                  <input type="color" value={d.color} onChange={(e) => setDim({ color: e.target.value })} /></label>
                <label className="frow"><span>Line width (pt)</span>
                  <input type="number" min={0.25} step={0.25} value={d.lineWidth} onChange={(e) => setDim({ lineWidth: Number(e.target.value) })} /></label>
                <label className="frow"><span>Terminator</span>
                  <Select<DimensionStyle["arrowStyle"]> value={d.arrowStyle} ariaLabel="Terminator"
                    onChange={(v) => setDim({ arrowStyle: v })}
                    options={[{ value: "arrow", label: "Arrow" }, { value: "tick", label: "Tick" }, { value: "dot", label: "Dot" }]} /></label>
                <label className="frow"><span>Units</span>
                  <Select<DimensionStyle["unitSystem"]> value={d.unitSystem} ariaLabel="Dimension units"
                    onChange={(v) => setDim({ unitSystem: v })}
                    options={[{ value: "auto", label: "Auto (global)" }, { value: "imperial", label: "Imperial" }, { value: "metric", label: "Metric" }, { value: "pixel", label: "Pixel" }]} /></label>
                {d.unitSystem === "imperial" && (
                  <label className="frow"><span>Imperial format</span>
                    <Select<DimensionStyle["imperialUnit"]> value={d.imperialUnit} ariaLabel="Imperial format"
                      onChange={(v) => setDim({ imperialUnit: v })}
                      options={[{ value: "feet-inches", label: "Feet + inches" }, { value: "inches", label: "Inches" }, { value: "feet-decimal", label: "Decimal feet" }]} /></label>
                )}
                {d.unitSystem === "metric" && (
                  <label className="frow"><span>Metric unit</span>
                    <Select<DimensionStyle["metricUnit"]> value={d.metricUnit} ariaLabel="Metric unit"
                      onChange={(v) => setDim({ metricUnit: v })}
                      options={[{ value: "millimeter", label: "Millimeters" }, { value: "centimeter", label: "Centimeters" }, { value: "meter", label: "Meters" }, { value: "kilometer", label: "Kilometers" }]} /></label>
                )}
                <label className="frow"><span>Precision (decimals)</span>
                  <input type="number" min={0} max={8} step={1} value={d.precision} onChange={(e) => setDim({ precision: Number(e.target.value) })} /></label>
                <label className="frow"><span>Show units</span>
                  <input type="checkbox" checked={d.showUnits} onChange={(e) => setDim({ showUnits: e.target.checked })} /></label>
              </section>
            )}

            {tabHeading("Signature")}
            {is("Signature") && (
              <section>
                <label className="frow"><span>Name</span>
                  <input type="text" value={sig.name} onChange={(e) => setSig({ name: e.target.value })} placeholder="Jane Doe" /></label>
                <label className="frow"><span>Title</span>
                  <input type="text" value={sig.title} onChange={(e) => setSig({ title: e.target.value })} placeholder="PE, Project Manager" /></label>
                {/*
                  §H6.6 — the second trust source, and ⚠⚠ THE FEATURE IS THE
                  TOGGLE. `settings.trustSystemRoots` shipped read-by-the-panel
                  and unreachable: the setting existed, the verdict changed with
                  it, and no user could touch it. That is the shape
                  `passwordStore.ts` records at the top of its own file — an
                  engine side finished and reachable only from a test, with
                  every gate reporting the capability healthy.

                  ⚠ The sentence is not decoration either. A firm that only
                  accepts certificates it has vetted needs to know this is ON,
                  and everybody needs to know WHAT the OS store vouches for: a
                  TLS root program audited for web servers, which is why Adobe
                  keeps a separate list for documents.
                */}
                <label className="frow">
                  <span>Also trust this computer’s root certificates</span>
                  <input
                    type="checkbox"
                    checked={settings.trustSystemRoots}
                    onChange={(e) => update((st) => ({ ...st, trustSystemRoots: e.target.checked }))}
                  />
                </label>
                <p className="hint" style={{ paddingTop: 4 }}>
                  Signatures are checked against the certificates you have trusted. With this on,
                  the operating system’s root certificates count too — that is how a drawing signed
                  with a commercial certificate is recognised. ⚠ Those roots are a web-server trust
                  list, not a document-signing one, so the Signatures panel always says which source
                  vouched for a signature.
                </p>
                <DocusignSettings />
              </section>
            )}

            {tabHeading("Takeoff Hanger")}
            {is("Takeoff Hanger") &&
              renderToolPanelSettings("toolbox", HANGER_CATEGORIES, {
                toolWord: "Tool",
                addPath: "Takeoff Hanger panel (select a markup ▸ Add selected to My Tools)",
                symbolOnly: false,
                hasRecents: true,
              })}

            {tabHeading("Stamp Collection")}
            {is("Stamp Collection") &&
              renderToolPanelSettings("stampCollection", STAMP_CATEGORIES, {
                toolWord: "Stamp",
                addPath: "Stamp Collection panel (select a placed stamp ▸ Add selected as stamp)",
                symbolOnly: true,
              })}

            {tabHeading("Stamps")}
            {is("Stamps") && (
              <section>
                <h4>Dynamic stamps</h4>
                <p className="hint">
                  Dynamic stamps live in the Stamp Collection panel under “Dynamic Stamps”. When placed,
                  their tokens resolve to text you can still edit: <code>{"{date}"}</code>,{" "}
                  <code>{"{time}"}</code>, <code>{"{datetime}"}</code>, <code>{"{user}"}</code>,{" "}
                  <code>{"{title}"}</code>, <code>{"{initials}"}</code>, <code>{"{file}"}</code>,{" "}
                  <code>{"{filestem}"}</code>, <code>{"{page}"}</code>, <code>{"{pages}"}</code>,{" "}
                  <code>{"{sheet}"}</code>, <code>{"{rev}"}</code>, <code>{"{bates}"}</code>,{" "}
                  <code>{"{count}"}</code>, and <code>{"{alpha}"}</code>. The
                  same tokens work in a composite stamp's text — so a saved detail callout can
                  auto-number itself.
                </p>

                <h4>Revision</h4>
                <p className="hint">
                  The value <code>{"{rev}"}</code> resolves to — typed once per issue, then stamped
                  across the set. <code>{"{sheet}"}</code> needs no setting: it reads the sheet's own
                  label (an override from the Pages panel, else the PDF's page label, else the page
                  number).
                </p>
                <label className="frow"><span>Revision <code>{"{rev}"}</code></span>
                  <input type="text" value={settings.stampVars.rev} placeholder="e.g. 3 or B"
                    onChange={(e) => update((s) => ({ ...s, stampVars: { ...s.stampVars, rev: e.target.value } }))} /></label>

                <h4>Bates numbering</h4>
                <p className="hint">
                  Sequential legal index for the <code>{"{bates}"}</code> stamp. Each stamp placed advances
                  the number.
                </p>
                <label className="frow"><span>Prefix</span>
                  <input type="text" value={settings.bates.prefix} placeholder="e.g. ABC-"
                    onChange={(e) => setBates({ prefix: e.target.value })} /></label>
                <label className="frow"><span>Suffix</span>
                  <input type="text" value={settings.bates.suffix}
                    onChange={(e) => setBates({ suffix: e.target.value })} /></label>
                <label className="frow"><span>Next number</span>
                  <input type="number" min={0} value={settings.bates.next}
                    onChange={(e) => setBates({ next: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /></label>
                <label className="frow"><span>Digits (zero-pad)</span>
                  <input type="number" min={1} max={12} value={settings.bates.digits}
                    onChange={(e) => setBates({ digits: Math.max(1, Math.min(12, Math.floor(Number(e.target.value) || 6))) })} /></label>
                <label className="frow"><span>Preview</span>
                  <span className="hint">
                    {`${settings.bates.prefix}${String(settings.bates.next).padStart(settings.bates.digits, "0")}${settings.bates.suffix}`}
                  </span></label>
                <button className="btn" onClick={() => setBates({ next: 1 })}>Reset counter to 1</button>

                <h4>Auto-increment counters</h4>
                <p className="hint">
                  A stamp (or composite-stamp text) whose text embeds <code>{"{count}"}</code> or{" "}
                  <code>{"{alpha}"}</code> advances the matching counter each time it's placed.
                </p>
                <label className="frow"><span>Next number <code>{"{count}"}</code></span>
                  <input type="number" min={0} value={settings.counters.count}
                    onChange={(e) => setCounters({ count: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /></label>
                <label className="frow"><span>Next letter <code>{"{alpha}"}</code></span>
                  <span className="hint">{alphaLabel(settings.counters.alpha)}</span></label>
                <div className="frow">
                  <button className="btn" onClick={() => setCounters({ count: 1 })}>Reset number</button>
                  <button className="btn" onClick={() => setCounters({ alpha: 0 })}>Reset letter to A</button>
                </div>
              </section>
            )}

            {tabHeading("Shortcuts")}
            {is("Shortcuts") && (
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
                  Click a shortcut and press the keys you want. <strong>Esc</strong> cancels;{" "}
                  <strong>Reset</strong> puts a tool back to its built-in key. Only your changes are
                  stored, so tools added in future arrive with their own defaults.
                </p>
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
            )}

            {/*
              ⚠ Was a "coming soon" placeholder with a disabled checkbox and button until
              the updater port (2026-09-14). The current version is part of the vendored
              read-out now ("Installed"), still DERIVED from redlineHost.build.
            */}
            {tabHeading("Updates")}
            {is("Updates") && <UpdatesSettings />}

            {tabHeading("License")}
            {is("License") && <LicensePanel host={redlineHost} />}
            {tabHeading("About")}
            {is("About") && (
              <section>
                {/*
                  ⚠ DERIVED, not typed. This file was the ONLY one in the UI that hardcoded
                  the product name — 13 other sites use the seam (`host.build.product`) across
                  LicenseGate, HelpDialogs, LicensePanel and MenuBar. These two survived the
                  Editor → Redline rename only because a human hand-edited them, which is luck
                  rather than a property. Same file, same habit as the hardcoded version two
                  panels up.
                */}
                <h4>{redlineHost.build.product}</h4>
                <p className="hint">
                  A desktop-first AEC PDF markup editor. ⚠ The build identity, expiry and accepted agreement are under
                  License, and under Help ▸ About — they live in one component so the two surfaces cannot disagree.
                </p>
              </section>
            )}

            {/* ⚠ The browser build hides the Huddles panel (`desktopOnly`), so these two tabs say
                where Huddles ARE rather than pointing at a panel that is not there. */}
            {tabHeading("Collaboration")}
            {(is("Collaboration") || is("Server")) && !huddlesHere && (
              <section data-testid="settings-collab-desktop-only">
                <p className="hint">{DESKTOP_ONLY_COLLAB}</p>
              </section>
            )}

            {is("Collaboration") && huddlesHere && (
              <section>
                <p className="hint">
                  Live review is a Huddle — several PDFs marked up together on a server your firm
                  runs. Start or join one from the Huddles panel; the Server tab has its one setting.
                </p>
                <HuddleCacheSettings />
              </section>
            )}

            {tabHeading("Server")}
            {is("Server") && huddlesHere && (
              <section data-testid="settings-collab">
                {/* H1.9 — the saved-rooms editor is gone from here and from the panel (§63.5:
                    the Huddles panel replaces it). What is left to configure is the one
                    switch, the SAME setting the panel shows, with the same words. */}
                <div data-testid="settings-collab-enabled">
                  <Toggle
                    label="Check my Huddles in the background"
                    checked={settings.collab.backgroundCheck}
                    onChange={(v) => update((s) => ({ ...s, collab: { ...s.collab, backgroundCheck: v } }))}
                  />
                  <p className="hint">{BACKGROUND_CHECK_HINT}</p>
                </div>
                <p className="hint">
                  Huddles live on a server your firm runs. Start or join one from the Huddles panel.
                </p>
              </section>
            )}

            {tabHeading("Developer")}
            {is("Developer") && (
              <section>
                <h4>Diagnostics</h4>
                <p className="hint">
                  Advanced / developer options — conductor + MCP diagnostics and data-folder tools
                  land here.
                </p>
                <div className="frow">
                  <span>Restore defaults</span>
                  <button className="tool danger" onClick={() => void doReset()}>Reset to defaults…</button>
                </div>
              </section>
            )}
          </div>
        </div>

        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={cancel}>Cancel</button>
          <button className="btn" onClick={onClose}>Done</button>
        </footer>
      </div>
    </div>
  );
}
