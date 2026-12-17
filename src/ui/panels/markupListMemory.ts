import { useLayoutStore } from "../../state/layoutStore";
import { useSettingsStore } from "../../state/settingsStore";

/**
 * The Markups List reopens as it was left (owner, 2026-10-06: **"Yes, always reopen as I left
 * it"** — columns, their order, the sort and the grouping, whether or not they were ever
 * saved as a view).
 *
 * The list's arrangement lives in `layoutStore`, which is session-only by design. This keeps
 * a copy in settings (`markupListArrangement`), which is what reaches the disk, and puts it
 * back once at start.
 *
 * ## ⚠⚠ The order of three things is the whole design
 *
 * 1. **Nothing is written before the saved settings have arrived.** Settings load a moment
 *    after the app starts; until then the store holds DEFAULTS. Writing the list's default
 *    arrangement into settings in that window would put a default on top of what the person
 *    had — and the autosave would then make it permanent. `settings.hydrated` is the app
 *    saying "what you see in the store is what was on disk".
 * 2. **The kept arrangement is put back ONCE**, the moment that flag turns true.
 * 3. **Only then** does a change to the list write itself to settings.
 *
 * ⚠ **The search text is NOT kept.** A filter left in the search box would hide rows at the
 * next start with nothing on screen to say why. A saved VIEW carries its search, because
 * there the person asked for it by name.
 *
 * ⚠ A change that arrives from OUTSIDE — a workspace profile applied, settings imported — is
 * put on the list as well: the profile carries the list's arrangement like every other
 * setting. `lastWritten` is how our own write is told apart from somebody else's.
 */
export interface KeptArrangement {
  colVis: Record<string, boolean>;
  colOrder: string[];
  sortCol: string | null;
  sortDir: 1 | -1;
  groupBy: string | null;
  colWidths?: Record<string, number>;
}

type LayoutSlice = ReturnType<typeof useLayoutStore.getState>;

const liveOf = (s: LayoutSlice): KeptArrangement => ({
  colVis: { ...s.markupColVis },
  colOrder: [...s.markupColOrder],
  sortCol: s.markupsSortCol,
  sortDir: s.markupsSortCol === null ? 1 : s.markupsSortDir,
  groupBy: s.markupsGroupBy,
  ...(Object.keys(s.markupColWidths).length ? { colWidths: { ...s.markupColWidths } } : {}),
});

const keyOf = (a: KeptArrangement): string =>
  JSON.stringify([
    Object.entries(a.colVis).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)),
    a.colOrder,
    a.sortCol,
    a.sortCol === null ? 1 : a.sortDir,
    a.groupBy,
    Object.entries(a.colWidths ?? {}).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)),
  ]);

/** Do two arrangements show the same list? */
export const sameKept = (a: KeptArrangement, b: KeptArrangement): boolean => keyOf(a) === keyOf(b);

/**
 * Start keeping the list's arrangement. Returns the function that stops it.
 * Call once, when the app starts — before or after settings arrive, it does not matter.
 */
export function startMarkupListMemory(): () => void {
  let restored = false;
  let lastWritten: KeptArrangement | null = null;

  const onSettings = () => {
    const st = useSettingsStore.getState();
    if (!st.hydrated) return;
    const kept = st.settings.markupListArrangement;
    if (!restored) {
      restored = true;
      if (kept) useLayoutStore.getState().applyMarkupArrangement(kept);
      return;
    }
    // Somebody else replaced the settings (a profile, an import): the list follows.
    if (kept && kept !== lastWritten && !sameKept(kept, liveOf(useLayoutStore.getState()))) {
      useLayoutStore.getState().applyMarkupArrangement(kept);
    }
  };

  const onLayout = (s: LayoutSlice) => {
    if (!restored) return; // rule 1 and rule 3
    const now = liveOf(s);
    const kept = useSettingsStore.getState().settings.markupListArrangement;
    if (kept ? sameKept(kept, now) : sameKept(now, EMPTY)) return;
    lastWritten = now;
    useSettingsStore.getState().update((st) => ({ ...st, markupListArrangement: now }));
  };

  onSettings();
  const offSettings = useSettingsStore.subscribe(onSettings);
  const offLayout = useLayoutStore.subscribe(onLayout);
  return () => {
    offSettings();
    offLayout();
  };
}

/** The list as it is with nothing chosen. Never written over "nothing kept" — there is nothing to keep. */
const EMPTY: KeptArrangement = { colVis: {}, colOrder: [], sortCol: null, sortDir: 1, groupBy: null };
