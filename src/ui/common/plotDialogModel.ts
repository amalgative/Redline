/**
 * The rules a plot dialog runs on, with no dialog and no application in them.
 *
 * ⚠⚠ **PORTABLE** (`portable.test.ts`). The plot surface is meant to be
 * usable by Editor and Manage, and the file chooser is the precedent: it dropped
 * into `amalgative_editor` and typechecked on the first try because every
 * coupling arrives as an adapter. Nothing here may know what a Drawing, a
 * Layout, a viewport or a PDF is.
 *
 * ⚠⚠ **THE SAFETY-CRITICAL FIGURE LIVES HERE ON PURPOSE.** An AEC drawing is
 * measured off the paper. A dialog that rescales a sheet still produces output
 * that LOOKS right, and a takeoff done off that print is wrong by a percentage
 * nobody can see — so the output scale is computed and formatted in ONE place
 * that both hosts share. A host supplying it as prose would be two formatters of
 * one number, each locally correct, which is the defect class this pair of repos
 * has now hit three times.
 */

import type { PlotModelText } from "./plotHost";
import type { PlotPlacement } from "./plotCamera";
import type { PlotStamp } from "./plotStamp";

/**
 * ⚠⚠⚠ **A UNIT IS TWO THINGS AND THIS FILE USED TO CARRY ONE FIELD FOR BOTH.**
 *
 * `unit` was COMPARED — `page.unit !== paper.unit` decides whether a plot is
 * refused at all — **and interpolated into the refusal it produces**. One field,
 * two jobs, and the second one quietly required it to be a word a drafter can
 * read. It was not: it is `UnitSettings`' stored token, so a French dialog said
 * *"9 inches au-delà du bord droit"* and the header read *"36 × 24 inches"*.
 *
 * ⚠ **Splitting it is what makes both sides safe.** `unit` can now be anything
 * the host compares by — it is never shown — and `unitName` can be translated
 * without any chance of changing what the comparison decides. The old comment
 * on this field said *"compared, not merely displayed"*, which was the collision
 * being noticed and written down rather than fixed.
 *
 * ⛔ **A host that passes the same string for both re-merges them silently.**
 * Draft's guard is `unitIsNotRendered.test.ts`; it has no counterpart here
 * because this file cannot know what a host's tokens look like.
 */
export interface PlotPage {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  /**
   * ⚠ IDENTITY. Compared against the paper's, never shown. A host may use
   * whatever it stores — Draft passes `UnitSettings.baseUnit`.
   */
  readonly unit: string;
  /** ⚠ DISPLAY. What a drafter reads inside a sentence: `inches`, `pouces`. */
  readonly unitName: string;
}

/** A piece of paper to plot onto. ⚠ Same two-field split as `PlotPage`. */
export interface PaperSize {
  readonly width: number;
  readonly height: number;
  /** ⚠ IDENTITY — compared against the sheet's, never shown. */
  readonly unit: string;
  /** ⚠ DISPLAY. */
  readonly unitName: string;
}

/**
 * How big the output is relative to the sheet.
 *
 * ⚠⚠ **`actual` is the only dimensionally exact one, and it is the DEFAULT.**
 * `fit` exists because it was asked for, and because a check plot on A4 is a
 * real thing drafters want; it is never what a dialog opens on. See
 * `PLOT_SESSION_PROMPT.md`.
 */
export type ScaleMode =
  | { readonly kind: "actual" }
  | { readonly kind: "fit" }
  | { readonly kind: "custom"; readonly factor: number };

/** The mode a dialog opens on. ⚠ Exported so no host can pick a different one. */
export const DEFAULT_SCALE_MODE: ScaleMode = { kind: "actual" };

/**
 * ⚠⚠ **`outputScale`, never `scale`.** A plot has TWO scales and both are
 * numbers, so nothing but the name will keep a host from passing the wrong one:
 *
 * - **OUTPUT scale** — paper in, paper out. This one. What §H3.3 measures.
 * - **DRAWING scale** — what a distance on the sheet MEANS (`1/4" = 1'-0"`).
 *   The host's, and prose suits it.
 *
 * A dialog reporting `1:4` for a quarter-scale drawing printed at actual size
 * reads perfectly plausibly and ruins a takeoff.
 */
export interface OutputScale {
  /** Paper units out per paper unit in. Exactly 1 is actual size. */
  readonly factor: number;
  /** Whether the sheet fits the paper at this factor. */
  readonly fits: boolean;
  /** Whether a ruler on the output agrees with the sheet's own scale bar. */
  readonly exact: boolean;
}

/**
 * Why this sheet cannot be plotted onto this paper as asked, or null.
 *
 * ⚠⚠ **A sheet too big for the paper REFUSES rather than shrinking.** Silently
 * fitting is the whole failure this module exists to prevent: the drafter asked
 * for actual size, the output looks right, and it is not.
 *
 * ⚠ **Mismatched units are refused too.** Comparing 297 millimetres to 24 inches
 * as bare numbers makes an A3 sheet look eleven times too big for an ARCH-C
 * sheet of paper — or, worse in the other direction, makes something enormous
 * look like it fits. The host converts; this refuses to guess.
 */
export function outputScaleProblem(
  page: PlotPage,
  paper: PaperSize,
  mode: ScaleMode = DEFAULT_SCALE_MODE,
  text: PlotModelText,
): string | null {
  // ⚠ COMPARED on the token, REPORTED with the names. Two different fields.
  if (page.unit !== paper.unit) return text.unitMismatch(page.unitName, paper.unitName);
  if (!(page.width > 0) || !(page.height > 0)) return text.sheetHasNoSize;
  if (!(paper.width > 0) || !(paper.height > 0)) return text.paperHasNoSize;
  if (mode.kind === "custom" && !(mode.factor > 0)) return text.scaleMustBePositive;

  const scale = outputScaleFor(page, paper, mode);
  if (scale.fits) return null;
  const at =
    mode.kind === "actual" ? text.atActualSize : text.atScale(describeOutputScale(scale, text));
  return text.doesNotFit({
    label: page.label,
    w: round(page.width),
    h: round(page.height),
    unit: page.unitName,
    pw: round(paper.width),
    ph: round(paper.height),
    paperUnit: paper.unitName,
    at,
  });
}

/**
 * Why this OFFSET puts the plot off the paper, or null (added 2026-08-12).
 *
 * ⚠⚠ **An offset is the quietest way to push a title block off the page.** The
 * sheet still fits — `outputScaleProblem` is satisfied and says nothing — and
 * the plot is simply moved until part of it is past the edge, where the media
 * box silently crops it. A drafter reads the preview as "the drawing is a bit
 * to the right" rather than "the right-hand inch will not be printed", because
 * a crop at the paper's edge looks exactly like the paper's edge.
 *
 * ⚠ It REPORTS rather than clamps. Clamping to the largest offset that fits
 * would quietly disagree with the number in the box, which is the same class of
 * lie as fitting a sheet that was asked for at actual size.
 *
 * ⚠ Centred cannot overflow by offsetting, so it is not checked here — a sheet
 * too big for its paper is `outputScaleProblem`'s to refuse, and saying it twice
 * in two wordings is two messages for one fault.
 */
export function plotOffsetProblem(
  page: PlotPage,
  paper: PaperSize,
  placement: PlotPlacement,
  mode: ScaleMode = DEFAULT_SCALE_MODE,
  text: PlotModelText,
): string | null {
  if (placement.centered) return null;
  if (page.unit !== paper.unit) return null;
  const { offsetX, offsetY } = placement;
  if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) {
    return text.offsetMustBeNumber;
  }
  // ⚠ Negative is a real request — off the top or left, to lose a margin the
  // drawing does not need — so it is refused for OVERFLOWING, not for its sign.
  const factor = outputScaleFor(page, paper, mode).factor;
  const w = page.width * factor;
  const h = page.height * factor;
  const overRight = offsetX + w - paper.width;
  const overTop = offsetY + h - paper.height;
  const over: string[] = [];
  const by = (n: number) => text.measure(round(n), paper.unit);
  if (offsetX < -EPSILON) over.push(text.overLeft(by(-offsetX)));
  if (offsetY < -EPSILON) over.push(text.overBottom(by(-offsetY)));
  if (overRight > EPSILON) over.push(text.overRight(by(overRight)));
  if (overTop > EPSILON) over.push(text.overTop(by(overTop)));
  if (!over.length) return null;
  return text.offsetCrops(over.join(text.overJoin));
}

/** What one paper unit of the sheet becomes on the output. */
export function outputScaleFor(
  page: PlotPage,
  paper: PaperSize,
  mode: ScaleMode = DEFAULT_SCALE_MODE,
): OutputScale {
  const factor =
    mode.kind === "actual"
      ? 1
      : mode.kind === "custom"
        ? mode.factor
        : fitFactor(page, paper);
  return {
    factor,
    fits: page.width * factor <= paper.width + EPSILON && page.height * factor <= paper.height + EPSILON,
    // ⚠ Not `mode.kind === "actual"`. A CUSTOM factor of exactly 1 is actual
    // size and must read as such, or a drafter who types 1 is told their
    // dimensionally exact plot is not one.
    exact: Math.abs(factor - 1) < EPSILON,
  };
}

/**
 * The largest factor that fits, ⚠ **never enlarging**.
 *
 * A small sheet blown up to fill big paper is not what "fit to paper" means to
 * anyone, and it would make a check plot measure larger than the drawing.
 */
function fitFactor(page: PlotPage, paper: PaperSize): number {
  if (!(page.width > 0) || !(page.height > 0)) return 1;
  return Math.min(1, paper.width / page.width, paper.height / page.height);
}

/**
 * The one rendering of the one number.
 *
 * ⚠ **Actual size says so in words as well as in figures.** `1:1` is what a
 * drafter checks for, and the words are what stops the other modes reading as
 * near enough — `1:1.06` at a glance is `1:1`.
 */
export function describeOutputScale(
  scale: OutputScale,
  text: PlotModelText,
): string {
  if (scale.exact) return text.scaleActualSize;
  if (scale.factor > 1) return text.scaleEnlarged(round(scale.factor));
  return text.scaleReduced(round(1 / scale.factor));
}

const EPSILON = 1e-9;

/**
 * ⚠⚠ **A LENGTH AGREEING IN NUMBER WITH ITS UNIT LEFT THIS FILE, 2026-08-28.**
 *
 * It was `${n} ${n === 1 ? SINGULAR[unit] : unit}` with a map beside it —
 * inches→inch, feet→foot, metres→metre. **That is an English rule and an
 * English dictionary, in a file two applications hold byte-identical.** It is
 * `PlotModelText.measure` now, and each host brings its own.
 *
 * ⚠ The reason it existed is still worth keeping: *"1 inches"* is what the
 * obvious version prints, and it was on screen — found by DRIVING, not by a
 * test, because every assertion about that sentence was about the number and
 * the edge. The map, and the argument for a map rather than a trailing-`s`
 * rule, moved with it.
 */

/** Sizes read as sizes rather than as floating-point noise. */
const round = (n: number): number => Math.round(n * 100) / 100;

/**
 * A named PAGE SETUP — every answer this dialog asks for, under one name.
 *
 * ⚠⚠ **Portable as DATA, host-owned as STORAGE** (decided 2026-08-12). The record
 * is plain and travels; where it lives does not. Draft keeps these in the
 * `.amdr` because that is what "saved in the drawing" means here, and the Editor
 * has no drawing to put them in — so the LIST and the two writes come from the
 * host and nothing in this file knows what a file is. ⚠ In `PlotSetupControls`
 * they are the `setups` prop (an array, not a call) with `onApply`, `onSave` and
 * `onDelete`; Draft's host answers them in `PlotPreview.tsx`. **This line used to
 * name `setups()`, `saveSetup` and `deleteSetup`, none of which has ever
 * existed** — and in a file the other two applications are meant to take
 * verbatim, a wrong contract name is a wrong contract in three places.
 *
 * ⚠ **The paper is a NAME, not a size.** The papers a host offers are its own
 * list, and a setup that stored `12 × 9` would silently stop meaning ARCH-A the
 * day a host spelled its papers differently — while a name that no longer
 * resolves is a thing the dialog can say out loud.
 *
 * ⚠ **`areaId` is the host's own region id and is NOT interpreted here.** The
 * dialog does not know what an extent is; see `PlotArea`.
 */
export interface PlotSettings {
  /**
   * ⚠⚠ **What the paper NAME means — and this field exists because the two
   * readings look identical and do opposite things** (decided 2026-08-12).
   *
   * - `"sheet"` — the sheet itself IS this paper. Applying the setup re-sizes
   *   the page, which is what page setups do in other CAD programs and what
   *   a drafter changing how a set issues means.
   * - `"plot"` — plot ONTO this paper and leave the sheet alone. What a
   *   half-size check plot means.
   *
   * A setup that could not tell them apart would resize a 36 × 24 sheet down to
   * ARCH-A the first time anyone re-ran their check plot, leaving the border
   * and title block hanging off a page a quarter of their size — and it would
   * look, from the list, exactly like the setup they wanted.
   */
  readonly paperIs: "sheet" | "plot";
  /** ⚠ Absent means "the page is the sheet", which is the default that matters. */
  readonly paperName?: string;
  readonly scaleMode: ScaleMode;
  readonly areaId: string;
  /**
   * ⚠⚠ **LEGACY, and READ ONLY THROUGH `plotInkOf`** (decided 2026-10-06).
   *
   * This was the whole ink answer until `ink` replaced the checkbox with three
   * ways. It stays REQUIRED because 0.6.5's reader requires it — a setup
   * written without it is DROPPED there, whole — and every writer here sets it
   * with `withInk`, so it always reads `ink !== "color"`. A record that holds
   * both is answered by `ink`; one that holds only this (every setup saved
   * before 2026-10-06) is MONO when true and COLOUR when false.
   */
  readonly monochrome: boolean;
  /**
   * The INK the plot is made in: COLOUR, GREY or MONO (added 2026-10-06).
   *
   * ⚠ OPTIONAL, and absent means "whatever `monochrome` says" — see
   * `plotInkOf`, which is the only reader. GREY plots every colour as its
   * luminance; MONO plots it black. Neither touches a MASK or an image: a mask
   * is paper, and an image is a picture rather than ink.
   */
  readonly ink?: PlotInk;
  /**
   * Plot lineweights at all (added 2026-10-06).
   *
   * ⚠ OPTIONAL and TRUE by default — every setup saved before this existed
   * plotted its weights. FALSE plots every line at `PLOT_HAIRLINE_POINTS`,
   * whatever weight the object, its layer or a pen table gives it, and never
   * scales that with `scaleLineweights`. Read it with `plotsLineweights`.
   */
  readonly lineweights?: boolean;
  /**
   * The PRINTER a preset sends to, by the host's own queue id (added
   * 2026-10-06). ⚠ Absent means the host's default printer. A name that no
   * longer resolves is the host's to say out loud, as a paper name is.
   */
  readonly printer?: string;
  /** How many copies. ⚠ Absent means one. A whole number, at least one. */
  readonly copies?: number;
  /**
   * The paper TRAY, as the printer's own value. ⚠ Absent means the printer's
   * default tray — naming the default explicitly is not the same request on
   * every driver, which is why "absent" and "the default's name" differ.
   */
  readonly tray?: string;
  /**
   * The non-printing BORDER of the sheet ("bleed", added 2026-10-06), in the
   * sheet's own paper units.
   *
   * ⚠⚠ **Enforced, not decorative.** The plot CLIPS to the rectangle inside it
   * and the plot report counts what was cut, so a title block laid past it is
   * said rather than lost. The sheet shows it as a dashed, non-printing frame.
   *
   * ⚠ OPTIONAL, and absent means NO margin — the whole sheet prints, which is
   * what every sheet did before this existed.
   */
  readonly margins?: PlotMargins;
  /**
   * The PEN TABLE this preset plots through — a plot style table's name,
   * colour-dependent or named (added 2026-10-06).
   *
   * ⚠ Absent means "no opinion": the drawing's default pen table applies. The
   * EMPTY string means NONE on purpose — plot as drawn even where the drawing
   * has a default. `undefined` cannot mean both, and the difference is a sheet
   * that plots in colour when the drafter asked it to.
   */
  readonly penTable?: string;
  /**
   * Where on the paper the plot sits (added 2026-08-12).
   *
   * ⚠ OPTIONAL, and absent means CENTRED — so every setup saved before offsets
   * existed reads exactly as it did, and a `.amdr` written by an older build
   * opens without a migration.
   */
  readonly placement?: PlotPlacement;
  /**
   * Scale lineweights with the plot scale (added 2026-08-12).
   *
   * ⚠ OPTIONAL and FALSE by default, for the same compatibility reason and for
   * a safety one: a lineweight is the one quantity on a drawing that means
   * something absolute, so the setting that leaves them alone is the one a
   * missing field has to mean.
   */
  readonly scaleLineweights?: boolean;
  /**
   * The picked WINDOW's rectangle, in the host's paper units (added
   * 2026-08-12).
   *
   * ⚠⚠ **Without it a setup could NAME the window and not carry it**, so a set
   * re-running a windowed check plot fell back to the whole sheet — `plotSet`
   * still says so out loud, which is the only reason it was not silent. A
   * drafter who set up a cropped detail plot could not issue it as part of a
   * set at all.
   *
   * ⚠ **PAPER coordinates, not model** (chosen over dropping it on
   * re-size). The rectangle is a region of the PAGE, so if the geometry under
   * it moves the window stays put and frames whatever is there now —
   * predictable, and the same thing other CAD programs store. It also means a
   * NAMED setup carrying a window applies that same page region to every sheet
   * that issues under it, which is what a named setup is for; the dialog's own
   * freshly picked window stays keyed to one sheet, and those are different
   * things.
   *
   * ⚠ OPTIONAL, and absent means "no rectangle was stored" — the older
   * behaviour, note and all. A required field would fail every `.amdr` written
   * before this existed.
   */
  readonly window?: PlotWindow;
  /**
   * §13.1a's PLOT STAMP (added 2026-08-14).
   *
   * ⚠ A setup is where this belongs rather than on the drawing: an office's
   * "check print" setup stamps and its "issue" setup does not, which is most of
   * why anyone names a setup at all.
   *
   * ⚠ OPTIONAL, and absent means NO STAMP — the same rule `placement`,
   * `scaleLineweights` and `window` each follow, and for the same reason: a
   * `.amdr` written before this existed must issue byte-identically.
   */
  readonly stamp?: PlotStamp;
}

/**
 * A rectangle of the PAGE, in the host's own paper units.
 *
 * ⚠ Flat rather than `{min, max}` points: this is the portable model, which may
 * not import the engine's `Point`, and a shape defined twice is a shape that
 * drifts. The one place that needs the engine's `PaperRect` converts.
 */
export interface PlotWindow {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/**
 * The same answers with a NAME on them — one of the drawing's library.
 *
 * ⚠⚠ **A sheet can carry settings WITHOUT a name** (decided 2026-08-12, choosing
 * the usual CAD "Apply to Layout" alongside the named library). In other CAD
 * programs each layout holds an anonymous page setup and a named one can be
 * applied over it; splitting the record this way is what lets Draft hold both
 * without a second shape for the same five answers.
 */
export interface PlotSetup extends PlotSettings {
  readonly name: string;
  /**
   * The drawing's DEFAULT preset (added 2026-10-06): what a new sheet issues
   * under and what the dialog opens on for a sheet with nothing of its own.
   *
   * ⚠⚠ **A flag ON THE ROW rather than a name held beside the list**, because
   * this row is what §18's log carries (`pageSetup`): a default held anywhere
   * else would be a choice one drafter made and no collaborator ever heard of.
   * The cost is that two rows CAN both carry it — two drafters each choosing a
   * default, merged — and `defaultSetup` answers that deterministically: the
   * FIRST flagged in the drafter's own list order. Every writer here clears
   * the others (`markDefault`).
   *
   * ⚠ Written only when TRUE. Absent on every setup saved before 2026-10-06,
   * which is "no default", the old behaviour.
   */
  readonly default?: boolean;
}

/**
 * COLOUR, GREY or MONO — the three inks a plot can be made in (added
 * 2026-10-06, replacing the monochrome checkbox).
 *
 * ⚠ US spelling, as every canonical token here is. The words a drafter READS
 * come from the host's catalogue, where en-GB says Colour and Grey.
 */
export type PlotInk = "color" | "gray" | "mono";

/** Every ink, in the order a control offers them. */
export const PLOT_INKS: readonly PlotInk[] = ["color", "gray", "mono"];

/**
 * The ink a record plots in.
 *
 * ⚠⚠ **THE ONE READER.** `ink` wins when present; otherwise the legacy
 * `monochrome` decides, which is how every setup saved before 2026-10-06 reads
 * exactly as it did. A caller reading `monochrome` directly would plot a GREY
 * preset in colour.
 */
export function plotInkOf(settings: { readonly ink?: PlotInk; readonly monochrome?: boolean }): PlotInk {
  if (settings.ink && (PLOT_INKS as readonly string[]).includes(settings.ink)) return settings.ink;
  return settings.monochrome ? "mono" : "color";
}

/**
 * The same record in another ink — ⚠ **the one WRITER**, which keeps the
 * legacy `monochrome` in step so a build that reads only that field (0.6.5)
 * plots without colour whenever this one does.
 *
 * ⚠ GREY writes `monochrome: true`. An older build cannot plot grey, and of
 * the two things it CAN do, black is nearer a drafter's reason for choosing
 * grey — no colour ink — than full colour is.
 */
export function withInk<T extends PlotSettings>(settings: T, ink: PlotInk): T {
  return { ...settings, ink, monochrome: ink !== "color" };
}

/** Whether this record plots lineweights. ⚠ Absent is TRUE — see the field. */
export const plotsLineweights = (settings: { readonly lineweights?: boolean }): boolean =>
  settings.lineweights !== false;

/**
 * The width EVERY line plots at when lineweights are OFF, in POINTS: a
 * quarter of a point, 0.088 mm (decided 2026-10-06).
 *
 * ⚠ It is the width a 0-weight line already plots at — the plot's hairline,
 * about two dots on a 600 dpi printer — so OFF means "every line as thin as
 * this plot ever draws one", rather than a fourth number for the same idea.
 * ⚠ Never scaled by `scaleLineweights`: a hairline halved is a line the
 * device may not draw at all.
 */
export const PLOT_HAIRLINE_POINTS = 0.25;

/** The drawing's DEFAULT preset, or undefined — ⚠ the FIRST flagged, in list order. */
export function defaultSetup(setups: readonly PlotSetup[]): PlotSetup | undefined {
  return setups.find((s) => s.default === true);
}

/**
 * The list with exactly ONE default — the one called `name` — or none when
 * `name` is undefined or names nothing.
 *
 * ⚠ Every OTHER row loses its flag, so a list this produced can never hold
 * two. ⚠ A row's flag is DELETED rather than set false, so a setup that is
 * not the default carries no field about it — the same sparseness every
 * optional answer here keeps.
 */
export function markDefault(setups: readonly PlotSetup[], name: string | undefined): PlotSetup[] {
  const target = findSetup(setups, name);
  return setups.map((s) => {
    const { default: _was, ...rest } = s;
    void _was;
    return s === target ? { ...rest, default: true } : rest;
  });
}

/**
 * The list with `setup` saved into it — added, or replacing the one of that
 * name, case-insensitively.
 *
 * ⚠⚠ **Replacing KEEPS the default flag** when the incoming record does not
 * say (`default` undefined): a dialog's "save over" writes the answers on
 * screen, and those never include whether this is the default — so saving
 * over the default preset must not quietly leave the drawing with none.
 * `default: false` is how a caller says "not the default" on purpose.
 *
 * ⚠ A record that arrives flagged takes the flag off every other row.
 */
export function withSavedSetup(setups: readonly PlotSetup[], setup: PlotSetup): PlotSetup[] {
  const name = setup.name.trim();
  const at = setups.findIndex((s) => s.name.toLowerCase() === name.toLowerCase());
  const kept = at >= 0 && setup.default === undefined && setups[at]!.default === true;
  const { default: flagged, ...rest } = setup;
  const stored: PlotSetup = { ...rest, name, ...(kept || flagged ? { default: true } : {}) };
  const next = [...setups];
  if (at >= 0) next[at] = stored;
  else next.push(stored);
  return stored.default ? markDefault(next, name) : next;
}

/**
 * A sheet's non-printing border, in its own paper units.
 *
 * ⚠ Four sides rather than one number: a title block strip on the right, a
 * binding edge on the left. Zero on a side is no margin there.
 */
export interface PlotMargins {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** The same margin on all four sides. */
export const uniformMargins = (all: number): PlotMargins => ({
  top: all,
  right: all,
  bottom: all,
  left: all,
});

/** Whether a margin leaves the whole sheet printable. */
export const noMargins = (m: PlotMargins | undefined): boolean =>
  !m || (m.top <= 0 && m.right <= 0 && m.bottom <= 0 && m.left <= 0);

/**
 * The PRINTABLE rectangle of a `width` × `height` sheet — what is inside its
 * margins — in the sheet's own coordinates, origin at the lower left.
 *
 * ⚠ Absent margins return the whole sheet, so a caller never branches on
 * whether a sheet has any.
 */
export function printableRect(
  width: number,
  height: number,
  margins: PlotMargins | undefined,
): PlotWindow {
  if (!margins) return { minX: 0, minY: 0, maxX: width, maxY: height };
  return {
    minX: margins.left,
    minY: margins.bottom,
    maxX: width - margins.right,
    maxY: height - margins.top,
  };
}

/**
 * Why these margins cannot go on a `width` × `height` sheet, or null.
 *
 * ⚠⚠ **A margin that leaves nothing printable is REFUSED**, not clamped. A
 * border wider than the sheet would clip the whole plot to nothing, and a blank
 * page that looks like a printer fault is the worst way to find that out.
 */
export function marginsRefusal(
  margins: PlotMargins,
  width: number,
  height: number,
  text: Pick<PlotModelText, "marginNotNumber" | "marginNegative" | "marginLeavesNothing">,
): string | null {
  const sides = [margins.top, margins.right, margins.bottom, margins.left];
  if (sides.some((n) => !Number.isFinite(n))) return text.marginNotNumber;
  if (sides.some((n) => n < 0)) return text.marginNegative;
  if (margins.left + margins.right >= width - EPSILON || margins.top + margins.bottom >= height - EPSILON) {
    return text.marginLeavesNothing;
  }
  return null;
}

/**
 * Why this name cannot be given to a NEW setup, or null.
 *
 * ⚠ **Case-insensitive**, like every other name in this pair of applications:
 * a drafter with `Issue set` and `ISSUE SET` in one list has two things they
 * cannot tell apart, and the one they pick is whichever the sort put first.
 */
export function setupNameRefusal(
  setups: readonly PlotSetup[],
  name: string,
  text: PlotModelText,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return text.setupNeedsName;
  const clash = findSetup(setups, trimmed);
  return clash ? text.setupNameTaken(clash.name) : null;
}

/** The setup that name means, whatever case it was typed in. */
export function findSetup(
  setups: readonly PlotSetup[],
  name: string | undefined,
): PlotSetup | undefined {
  if (!name) return undefined;
  const target = name.trim().toLowerCase();
  return setups.find((s) => s.name.toLowerCase() === target);
}

/**
 * One line describing what a setup will do, for the list a drafter picks from.
 *
 * ⚠ **It names the SCALE in words when it is not actual size.** A setup is
 * applied without opening what is inside it, so a "Half-size check" that fits
 * to paper has to say so where it is chosen — not once it has already printed.
 */
export function describeSetup(
  setup: PlotSettings,
  sheetLabel: string,
  text: PlotModelText,
): string {
  // ⚠ A setup that RE-SIZES says so first. It is the only kind that changes the
  // drawing rather than the plot, and a drafter picking from a list has to know
  // that before they pick rather than after.
  const ink = plotInkOf(setup);
  if (setup.paperIs === "sheet") {
    return setup.paperName
      ? text.setupMakesSheet(sheetLabel, setup.paperName, ink)
      : text.setupSheetOwnSize(sheetLabel, ink);
  }
  const paper = setup.paperName ?? sheetLabel;
  const scale =
    setup.scaleMode.kind === "actual"
      ? text.setupScaleActual
      : setup.scaleMode.kind === "fit"
        ? text.setupScaleFit
        : text.setupScaleFactor(round(setup.scaleMode.factor));
  return text.setupOnPaper(paper, scale, ink);
}

/**
 * Which sheets `1-3,7,12-` names, one-based, in the order given.
 *
 * ⚠⚠ **A pure rule with its own tests**, and the reason is that an off-by-one
 * here prints the wrong sheet and nobody finds out until it is plotted — by
 * which point it is on paper, in somebody's hand. The same class as
 * `fileDialogModel.ts`'s, kept out of a component for the same reason.
 *
 * ⚠ **Empty means EVERY page**, which is what a blank range box means to
 * everyone who has ever used one.
 *
 * ⚠ **Duplicates are kept and order is preserved.** `3,1,3` prints three sheets
 * in that order: a drafter who typed a page twice meant it, and silently
 * deduplicating would hand back a stack that does not match what they asked for.
 */
export function parsePageRange(
  input: string,
  total: number,
  text: PlotModelText,
): { readonly pages: readonly number[] } | { readonly error: string } {
  const trimmed = input.trim();
  if (!trimmed) return { pages: Array.from({ length: total }, (_, i) => i + 1) };
  if (!(total > 0)) return { error: text.noSheetsToPlot };

  const pages: number[] = [];
  for (const rawPart of trimmed.split(",")) {
    const part = rawPart.trim();
    if (!part) return { error: text.emptyRangeIn(trimmed) };

    const dash = part.indexOf("-");
    if (dash < 0) {
      const n = whole(part);
      if (n === null) return { error: text.notASheetNumber(part) };
      if (n < 1 || n > total) return { error: text.sheetDoesNotExist(n, total) };
      pages.push(n);
      continue;
    }

    // ⚠ `12-` means "to the end" and `-3` means "from the start", which is what
    // every print dialog does. Neither is an error and both are easy to drop.
    const left = part.slice(0, dash).trim();
    const right = part.slice(dash + 1).trim();
    const from = left ? whole(left) : 1;
    const to = right ? whole(right) : total;
    if (from === null) return { error: text.notASheetNumber(left) };
    if (to === null) return { error: text.notASheetNumber(right) };
    if (from < 1 || to > total) return { error: text.rangeOutside(from, to, total) };
    // ⚠ Backwards is refused rather than reversed. `7-3` is a typo far more
    // often than a request, and printing three sheets in reverse silently is
    // not something a drafter can see until the stack is in their hand.
    if (from > to) return { error: text.rangeBackwards(from, to) };
    for (let n = from; n <= to; n++) pages.push(n);
  }
  return { pages };
}

/** A whole positive number, or null. ⚠ Rejects `1.5`, `1e3`, `+1` and `  `. */
function whole(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : null;
}
