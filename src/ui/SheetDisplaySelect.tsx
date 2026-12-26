import { useSettingsStore } from "../state/settingsStore";
import { Select } from "./common/Select";
import { ViewIcon } from "./icons";
import { useT } from "./useT";

/**
 * **Sheet display** (Feature_list.md §537-543 — the **Dimmer**) — the single
 * control over how the sheet is presented on screen: Normal, a black veil at
 * three strengths (glare), or dark sheets (smart-invert). Dim and Invert are
 * mutually exclusive *by construction*: both settings only ever move through
 * `applySheetDisplay`, so there is one writer and no sync guard. View-only —
 * nothing here is saved into the file.
 *
 * ⚠⚠ **This file carried NO `§` citation until 2026-08-06, and that alone put a
 * shipped feature on the backlog.** The spec sweep looked for §537's Dimmer,
 * found no citation and no symbol called `dimmer`, and filed it as a gap
 * (`TODO.md` F9). It was here the whole time, under `screenDim`.
 *
 * `PROJECT_STATE.md` §8.3 requires a stated GAP to carry its `§` and a reason,
 * so nobody reads a panel as finished. §8.6 proves the mirror: **an uncited
 * built feature is invisible to a spec sweep and comes back filed as missing.**
 * Cite what you build, not only what you skip.
 *
 * ⚠ The section number comes from F9's own `§` column (the sweep was right about
 * WHICH section asks for a dimmer and wrong about whether we had one), not from
 * reading `Feature_list.md` — it is gitignored and absent from a fresh clone.
 */
export type SheetDisplayMode = "normal" | "dim25" | "dim50" | "dim75" | "invert";

/** Veil opacity behind each dim mode (0 = no veil). */
const DIM: Record<SheetDisplayMode, 0 | 0.25 | 0.5 | 0.75> = {
  normal: 0,
  dim25: 0.25,
  dim50: 0.5,
  dim75: 0.75,
  invert: 0,
};

export const SHEET_DISPLAY_LABELS: Record<SheetDisplayMode, string> = {
  normal: "Normal",
  dim25: "Dim 25%",
  dim50: "Dim 50%",
  dim75: "Dim 75%",
  invert: "Invert",
};

export const SHEET_DISPLAY_MODES: SheetDisplayMode[] = ["normal", "dim25", "dim50", "dim75", "invert"];

/** The mode a behavior block currently represents (invert wins if both were set
 *  by a stale settings file). */
export function sheetDisplayMode(b: { invertPageColors: boolean; screenDim: number }): SheetDisplayMode {
  if (b.invertPageColors) return "invert";
  if (b.screenDim >= 0.75) return "dim75";
  if (b.screenDim >= 0.5) return "dim50";
  if (b.screenDim >= 0.25) return "dim25";
  return "normal";
}

/** The behavior patch for a mode — the ONLY place these two fields are written. */
export function applySheetDisplay(mode: SheetDisplayMode): {
  invertPageColors: boolean;
  screenDim: 0 | 0.25 | 0.5 | 0.75;
} {
  return { invertPageColors: mode === "invert", screenDim: DIM[mode] };
}

/** Set the sheet-display mode on the settings store. */
export function setSheetDisplay(mode: SheetDisplayMode): void {
  useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, ...applySheetDisplay(mode) } }));
}

const SHEET_DISPLAY_KEYS: Record<SheetDisplayMode, "shdisp.normal" | "shdisp.dim25" | "shdisp.dim50" | "shdisp.dim75" | "shdisp.invert"> = {
  normal: "shdisp.normal",
  dim25: "shdisp.dim25",
  dim50: "shdisp.dim50",
  dim75: "shdisp.dim75",
  invert: "shdisp.invert",
};

/** Menu-bar quick-switch (left of the theme dropdown). */
export function SheetDisplaySelect() {
  const t = useT();
  const mode = useSettingsStore((s) => sheetDisplayMode(s.settings.behavior));

  return (
    <Select
      value={mode}
      buttonLabel={
        <span className="sb-profile-label">
          <ViewIcon id="darkSheets" />
          {t(SHEET_DISPLAY_KEYS[mode])}
        </span>
      }
      tooltip={t("shdisp.tooltip")}
      tooltipPlacement="bottom"
      ariaLabel={t("shdisp.aria")}
      options={SHEET_DISPLAY_MODES.map((m) => ({ value: m, label: t(SHEET_DISPLAY_KEYS[m]) }))}
      onChange={(v) => setSheetDisplay(v)}
    />
  );
}
