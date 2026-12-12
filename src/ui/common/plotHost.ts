import type { PlotInk } from "./plotDialogModel";

/**
 * What a plot dialog asks of the application it is running in — PORTABLE.
 *
 * ⚠⚠ **The host renders; the dialog composes.** This is the shape that let the
 * file chooser drop into `amalgative_editor` and typecheck on the first try:
 * every coupling arrives as an adapter, so the component belongs to no
 * application. Draft draws its sheet by walking `plotSheet`; the Editor decodes
 * a page image; Manage will do something else again. None of that is the
 * dialog's business.
 *
 * ⚠ **Separate from `plotDialogModel.ts` on purpose.** That file is pure rules
 * with no DOM in it and is the one meant to stay byte-identical across the
 * repos. This one names images and abort signals, which is a different kind of
 * thing and a different rate of change.
 */

/**
 * ⚠⚠ **EVERY WORD THE PLOT DIALOG SHOWS, SUPPLIED BY THE HOST.**
 *
 * These controls are PORTABLE — `plotDrift` holds each of them byte-identical
 * to Redline's copy — so they may import nothing outside `ui/common`, and a
 * string catalogue least of all. Same contract as `ChooserText` in
 * `FileChooser.tsx`: **required, no English defaults**, so TypeScript refuses a
 * host that has not supplied words rather than letting a surface go
 * half-translated with nothing reporting it.
 *
 * ⚠ It lives HERE, in the file that already names what the host provides, and
 * not in a new module — a new file in `ui/common` would not be in `plotDrift`'s
 * list and so would not be gated. **An ungated file beside gated ones is how the
 * two copies start to drift.**
 *
 * ⚠⚠ `stampField` and `stampCorner` are FUNCTIONS over the model's own unions
 * rather than one field each, because those two lists are what
 * `plotDialogModel.ts` enumerates. A flat field per value would be a second
 * list to keep in step with the first — the drift this repo has met with
 * `PRESET_LABELS` and `*_KEYWORDS`.
 */
/**
 * ⚠⚠⚠ **EVERY SENTENCE `plotDialogModel.ts` PRODUCES, SUPPLIED BY THE HOST.**
 *
 * That file is the pure-rules half — no DOM, byte-identical across the repos —
 * and it was writing ENGLISH PROSE: nine refusals, three scale descriptions,
 * six page-range errors, four setup descriptions, and **an English
 * pluralisation table for unit names**. A rule may be shared; a sentence is a
 * language's.
 *
 * ⚠ **SEPARATE from `PlotText`, and `PlotText` extends it.** The controls
 * already hold a `PlotText` and can pass it straight into a model function; but
 * a host's COMMAND LAYER calls `outputScaleProblem` with no dialog anywhere near
 * it — Draft's plot-set command does — and making a command build eighty-five
 * fields to get one refusal would be the reason nobody keys the next one.
 *
 * ⚠⚠ **That sentence NAMED A DRAFT FILE IN BACKTICKS and broke Redline**, whose
 * `sourceHygiene` guard refuses a comment describing a path that is not there.
 * A portable file is read in every repository that carries it, so **its prose
 * has to be true in all of them** — the same trap `plotStamp.ts` is in, where a
 * test it cites exists only in Draft.
 *
 * ⚠⚠ **EVERY FRAGMENT IS A WHOLE FIELD, and the joins come with it.** The old
 * code built `"… does not fit … " + at + ". Use larger paper…"` and
 * `over.join(" and ")`. **Word ORDER and CONJUNCTIONS are grammar** — a
 * language that puts the measurement last, or joins with something other than
 * " and ", cannot express itself through a template that has already decided.
 * So `doesNotFit` takes every part and returns the whole sentence.
 *
 * ⚠ **`measure` moved WHOLESALE.** `${n} ${n === 1 ? SINGULAR[unit] : unit}` is
 * an English rule, and the map beside it — inches→inch, feet→foot — is an
 * English dictionary. Neither can live in a file two applications share.
 */
export interface PlotModelText {
  /* outputScaleProblem */
  readonly unitMismatch: (sheetUnit: string, paperUnit: string) => string;
  readonly sheetHasNoSize: string;
  readonly paperHasNoSize: string;
  readonly scaleMustBePositive: string;
  /** ⚠ A FRAGMENT of `doesNotFit`, and the only one — it is a phrase, not a clause. */
  readonly atActualSize: string;
  readonly atScale: (scale: string) => string;
  readonly doesNotFit: (of: {
    readonly label: string;
    readonly w: number;
    readonly h: number;
    readonly unit: string;
    readonly pw: number;
    readonly ph: number;
    readonly paperUnit: string;
    readonly at: string;
  }) => string;

  /* plotOffsetProblem */
  readonly offsetMustBeNumber: string;
  /**
   * ⚠⚠ FOUR fields, not one `overEdge(amount, edge)`. The edge names were the
   * literals `"left"`, `"bottom"`, `"right"` and `"top"` — words — and handing
   * a host an English edge to translate is the `PRESET_LABELS` fault.
   */
  readonly overLeft: (amount: string) => string;
  readonly overBottom: (amount: string) => string;
  readonly overRight: (amount: string) => string;
  readonly overTop: (amount: string) => string;
  /** ⚠ The CONJUNCTION between two overflows. It was a hardcoded `" and "`. */
  readonly overJoin: string;
  readonly offsetCrops: (over: string) => string;

  /* describeOutputScale */
  readonly scaleActualSize: string;
  readonly scaleEnlarged: (factor: number) => string;
  readonly scaleReduced: (factor: number) => string;

  /** ⚠⚠ A length agreeing in number with its unit. See the note above. */
  readonly measure: (n: number, unit: string) => string;

  /* setupNameRefusal */
  readonly setupNeedsName: string;
  readonly setupNameTaken: (name: string) => string;

  /**
   * describeSetup — ⚠ the INK is passed, never appended: three whole
   * sentences per shape, chosen by `ink` (made three-way 2026-10-06; it was a
   * `monochrome` boolean choosing between two).
   */
  readonly setupMakesSheet: (sheetLabel: string, paperName: string, ink: PlotInk) => string;
  readonly setupSheetOwnSize: (sheetLabel: string, ink: PlotInk) => string;
  readonly setupOnPaper: (paper: string, scale: string, ink: PlotInk) => string;

  /* marginsRefusal */
  readonly marginNotNumber: string;
  readonly marginNegative: string;
  readonly marginLeavesNothing: string;
  readonly setupScaleActual: string;
  readonly setupScaleFit: string;
  readonly setupScaleFactor: (factor: number) => string;

  /* parsePageRange */
  readonly noSheetsToPlot: string;
  readonly emptyRangeIn: (text: string) => string;
  readonly notASheetNumber: (part: string) => string;
  readonly sheetDoesNotExist: (n: number, total: number) => string;
  readonly rangeOutside: (from: number, to: number, total: number) => string;
  readonly rangeBackwards: (from: number, to: number) => string;
}

export interface PlotText extends PlotModelText {
  /* PlotScaleControls */
  readonly paperSize: string;
  readonly paperToPlotOnto: string;
  readonly plotScale: string;
  readonly fitToPaper: string;
  readonly scaleLineweights: string;
  readonly choosePaperFirst: string;
  readonly noEffectAtActualSize: string;
  /**
   * ⚠⚠ **What the host calls "no paper change" — Draft says sheet, the Editor
   * says page.** It was a DEFAULT PARAMETER reading *"The sheet itself (actual
   * size)"* and Draft never passed it, so it was the first option in the paper
   * dropdown of a French dialog, in English.
   */
  readonly sheetItselfActualSize: string;
  /* ⚠ The four TOOLTIPS and four HINTS this control shows. Every one was a
     literal; a `title` reaches a drafter exactly as a label does. */
  readonly fitToPaperHint: string;
  readonly noOtherPaperToFitTo: string;
  readonly scaledToFillPaper: string;
  readonly actualSizeRuler: string;
  readonly scaleLineweightsHint: string;
  readonly nothingToScaleHint: string;
  /** ⚠ The ON-state warning. It is the reason `scaleLineweights` defaults off. */
  readonly lineweightsNotTrue: string;
  readonly lineweightsTrueWidth: string;

  /* PlotOffsetControls */
  readonly plotOffset: string;
  readonly centerThePlot: string;
  readonly centerThePlotHint: string;
  /**
   * ⚠⚠ **The axis labels carry a COLON, and the colon is the language's.**
   * French sets a space before it. Written as `X:` in the component these were
   * the one punctuation this repo has already been bitten by.
   */
  readonly offsetXLabel: string;
  readonly offsetYLabel: string;
  readonly plotOffsetX: string;
  readonly plotOffsetY: string;
  readonly centringDecidesOffset: string;
  /**
   * ⚠ TWO fields rather than one function over an edge NAME. "left" and
   * "bottom" are words, and a single `fromEdge(edge, unit)` would need the host
   * to translate an edge it was handed in English — the `PRESET_LABELS` fault.
   */
  readonly fromLeftEdge: (unit: string) => string;
  readonly fromBottomEdge: (unit: string) => string;
  readonly centredOnPaper: string;
  readonly measuredFromCorner: (unit: string) => string;

  /* PlotAreaControls */
  readonly whatToPlot: string;
  readonly whatToPlotLabel: string;
  readonly window: string;
  readonly plotArea: string;
  readonly dragARectangle: string;
  readonly noWindowPicked: string;
  readonly cancelThePick: string;
  readonly pickAnotherWindow: string;
  /**
   * The button that ARMS the rectangle pick, when Window is chosen and nothing
   * has been picked yet.
   *
   * ⚠⚠ **It read `Window<` — ruled a typo on 2026-08-28.** The stray
   * `<` had been on screen since the control was written and no test could see
   * it: a literal in a gated portable file is on no guard's list, and a guard
   * would not have called it prose anyway. **It took rendering the dialog and
   * reading it.**
   *
   * ⚠ It was carried across the migration VERBATIM rather than tidied on the
   * way, and that was the right order: correcting drafter-facing text is a
   * decision, not a translation's business. The key landed with the defect in
   * it, was raised, and is fixed here as its own change.
   *
   * ⚠ Separate from `window` — that one is the plot-area SELECT's option label.
   * The two are the same English word for two different things, which is why
   * they are two keys.
   */
  readonly pickWindow: string;

  /* PlotSetupControls */
  readonly pageSetup: string;
  readonly pageSetupName: string;
  readonly none: string;
  readonly add: string;
  readonly cancel: string;
  readonly save: string;
  readonly noPageSetups: string;
  readonly pageSetupTitle: string;
  /** ⚠ The host's word for its whole page, fed to `describeSetup`. */
  readonly theSheet: string;
  readonly forgetNamed: (name: string) => string;
  /**
   * The DEFAULT preset (added 2026-10-06). ⚠ `defaultMarked` is the LIST's
   * label for the default — a whole phrase, because where the mark goes and
   * what brackets it are the language's, not a suffix this file can append.
   */
  readonly defaultMarked: (name: string) => string;
  readonly setAsDefault: string;
  readonly isTheDefault: string;

  /* PlotPrintControls */
  readonly printer: string;
  readonly printerDefault: string;
  readonly nameLabel: string;
  readonly paperSource: string;
  readonly paperSourceLabel: string;
  readonly copies: string;
  readonly numberOfCopies: string;
  readonly sentAtScaleAbove: string;
  readonly printerPlotter: string;
  readonly noPrintersFound: string;

  /* PlotSheetsControl */
  readonly sheetsToPlot: string;
  readonly sheetsToPlotLabel: string;
  readonly sheetRangeHint: string;
  readonly all: string;
  readonly sheetsTitle: string;
  /**
   * ⚠⚠ **A FUNCTION, because it is a PLURAL and a list.** `${n} sheets — …` is
   * an English rule written into a portable file; a host with three plural
   * forms cannot express itself through a template. It takes the COUNT and the
   * already-joined names, so the joiner stays the host's too.
   */
  readonly sheetsChosen: (count: number, names: readonly string[]) => string;

  /* PlotInkControls */
  readonly plotStyleTable: string;
  readonly drawingOrientation: string;
  readonly portrait: string;
  readonly landscape: string;
  readonly orientationHint: string;
  readonly plotStyleTableTitle: string;
  readonly drawingOrientationTitle: string;
  readonly coloursFromTable: (name: string) => string;
  readonly plotsAsDrawingLooks: string;
  readonly noTablesInDrawing: string;
  /**
   * The pen-table list's two non-tables (added 2026-10-06): NO table on
   * purpose, and FOLLOW the host's default — with what following means now.
   */
  readonly plotAsDrawn: string;
  readonly followDefaultTable: string;
  readonly followsDefaultTable: (name: string) => string;
  readonly followsNoDefault: string;
  /**
   * PlotInkModeControls (added 2026-10-06). ⚠ `inkName` and `inkHint` are
   * FUNCTIONS over the model's own `PlotInk`, for `stampField`'s reason: a
   * flat field per ink would be a second list to keep in step with `PLOT_INKS`.
   */
  readonly inkTitle: string;
  readonly ink: string;
  readonly inkName: (ink: PlotInk) => string;
  readonly inkHint: (ink: PlotInk) => string;
  readonly plotLineweights: string;
  readonly lineweightsOffHint: string;

  /* PlotSectionRail */
  readonly sections: string;

  /* PlotPreviewSurface — ⚠ drawn on the CANVAS, so no DOM guard can see it. */
  readonly drawingThePreview: string;
  /**
   * ⚠⚠ **The sentence a thrown error becomes when it carries no message of its
   * own.** It was an English DEFAULT inside `renderFailure` until 2026-08-28 —
   * the last one left in `ui/common`, found by sweeping the folder to check a
   * heading that claimed there were none. Neither `jsxTextChildren` nor
   * `literalRenderedAttrs` could see it: it is a plain string in a `.ts` file,
   * and both guards exclude the gated files anyway.
   */
  readonly previewCouldNotBeDrawn: string;

  /* PlotStampControls — ⚠ FUNCTIONS over the model's unions, see above. */
  readonly stampCorner: (corner: string) => string;
  readonly stampField: (field: string) => string;
  readonly plotStampCorner: string;
  readonly plotStampTitle: string;
  readonly stampThisPlot: string;
  /** ⚠ The row for a field that HAS a value, and for one that has none. */
  readonly stampFieldRow: (label: string, value: string) => string;
  readonly stampFieldEmpty: (label: string) => string;
  readonly nothingAddedToPaper: string;
  readonly stampPrints: (preview: string) => string;
  readonly nothingTicked: string;
}

/** Anything a canvas can draw. A host may rasterise however it likes. */
export type PageImage = CanvasImageSource;

/**
 * What the dialog wants drawn, and the leash it comes on.
 *
 * ⚠⚠ **The `AbortSignal` is NOT optional.** Every option change and every zoom
 * notch re-renders, and the Editor holds a 57 MB fixture — without it the
 * decodes queue and whichever finishes last wins, which is Draft's own
 * stale-frame lesson arriving in a second application.
 */
export interface PageRenderRequest {
  /**
   * The rectangle to draw, **in the sheet's own units**.
   *
   * ⚠⚠ **A REGION, not the whole sheet, and that is what keeps the preview
   * honest at depth.** The dialog's own hint promises that "a hairline stays a
   * hairline however far you zoom" — a whole-sheet bitmap capped at some
   * texture size and then magnified breaks that promise silently, by making
   * every hairline fatter the closer a drafter looks. Asking for the visible
   * part at screen resolution needs no cap and no compromise.
   *
   * ⚠ The paper placement is already undone: the host is never told where its
   * sheet sits on a piece of ARCH-A paper, because that is the dialog's
   * arithmetic and having two of it is what put the sheet off the paper once.
   */
  readonly area: {
    readonly min: { readonly x: number; readonly y: number };
    readonly max: { readonly x: number; readonly y: number };
  };
  /** Render exactly that rectangle at this size, in device pixels. */
  readonly widthPx: number;
  readonly heightPx: number;
  readonly signal: AbortSignal;
}

/**
 * What the host produced — THREE facts, deliberately not one.
 *
 * ⚠⚠ **"Nothing to draw" and "it went wrong" must not arrive at the same grey
 * rectangle.** An empty sheet, a sheet that failed to load and a renderer that
 * threw are three different things to know, and a drafter told none of them is
 * left reading a blank page as a plot with nothing on it — which is exactly
 * what a plot with nothing on it looks like. The Editor's thumbnail shell
 * renders a null resolve and a genuine failure identically today; this is the
 * decision taken so that Draft's host cannot.
 *
 * ⚠ **Aborting is not one of them.** A superseded render is the DIALOG's
 * business: it holds the signal, it knows it moved on, and it ignores whatever
 * comes back rather than trusting a host to say so. A host that reported an
 * abort as a failure would flash an error on every zoom notch.
 */
export type PageRender =
  | {
      readonly kind: "drawn";
      readonly image: PageImage;
      /** The size it was actually rendered at — the dialog blits it to fit. */
      readonly widthPx: number;
      readonly heightPx: number;
    }
  | {
      readonly kind: "empty";
      /** ⚠ A sentence for the drafter, not a flag. "This sheet is empty." */
      readonly reason: string;
    }
  | {
      readonly kind: "failed";
      /** ⚠ Likewise, and it must say WHICH failure — the drafter can act on it. */
      readonly reason: string;
    };

/**
 * A named region of the page the host offers to plot.
 *
 * ⚠⚠ **NAMED, because "extents" is one application's word.** The usual CAD
 * list is Display / Extents / Layout / Window, and three of those mean nothing
 * outside a drafting program: Editor and Manage have pages, not layouts, and
 * nothing at all that is an extent. So the host supplies whatever regions it
 * has and what to call them, and **the dialog never learns what an extent
 * is** — it learns that there is a rectangle with a name on it.
 *
 * ⚠ `Window` is the one region the dialog owns, because it is the one that is
 * picked rather than known.
 */
export interface PlotArea {
  readonly id: string;
  readonly label: string;
  /** ⚠ A sentence the dialog SHOWS and never parses — it carries the host's units. */
  readonly detail?: string;
  /** Absent means the whole page. */
  readonly area?: {
    readonly min: { readonly x: number; readonly y: number };
    readonly max: { readonly x: number; readonly y: number };
  };
}

/** How the dialog asks for a page. ⚠ May reject; the dialog turns that into `failed`. */
export type PageRenderer = (request: PageRenderRequest) => Promise<PageRender>;

/**
 * The sentence a thrown error becomes, so a host cannot blank the dialog.
 *
 * ⚠⚠ **`fallback` is REQUIRED and has no default**, on this folder's standing
 * contract. It used to end `|| "The preview could not be drawn."` — a portable
 * module inventing an English sentence, which is the one thing `ui/common` is
 * defined by not doing.
 *
 * ⚠⚠ **ANY throw without a message of its own reaches it**, since 2026-08-28.
 * It used to be exactly two shapes — an `Error` with an empty `message`, and a
 * thrown empty string — because the code ended `: String(error)`, and
 * `String({})` is `"[object Object]"` while `String(null)` is `"null"`, both
 * TRUTHY. **It was ruled that the sentence wins**: `[object Object]` on a plot
 * canvas carries no information either, and the sentence at least translates.
 * `renderFailure.test.ts` holds the whole story.
 *
 * ⛔ **An ENGINE's exception is not a message either** (2026-10-20): a
 * `TypeError`, `RangeError` or any of the language's own classes carries
 * whatever the JavaScript engine says — *"Type error"* in one engine, a sentence
 * about `undefined` in another, in English whatever the drafter reads. It gets
 * the host's sentence, and the engine's text goes to the console, which is
 * where a report can still name the fault. A host's own `Error`, a thrown
 * string and a `DOMException` are the platform's or the host's words, and keep
 * them.
 */
export function renderFailure(error: unknown, fallback: string): PageRender {
  if (
    error instanceof TypeError ||
    error instanceof RangeError ||
    error instanceof SyntaxError ||
    error instanceof ReferenceError ||
    error instanceof EvalError ||
    error instanceof URIError
  ) {
    console.error(error);
    return { kind: "failed", reason: fallback };
  }
  /**
   * ⚠⚠ **Only an `Error`'s message or a thrown STRING is a message.** Anything
   * else falls back, and it used to be `String(error)` — which meant the
   * commonest non-`Error` throw put **`[object Object]`** on the plot canvas,
   * under a comment in `PlotPreviewSurface` promising the state "says what went
   * wrong". `String(null)` and `String(undefined)` were as bad and, being
   * truthy, the `||` below could never rescue any of them.
   *
   * ⚠ Found by WRITING THE TEST, not by reading: the first draft of
   * `renderFailure.test.ts` asserted a thrown `{}` reached the fallback. It did
   * not. It was ruled on 2026-08-28 that the sentence wins — `[object Object]`
   * carries no information either, and at least the sentence translates.
   */
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return { kind: "failed", reason: message || fallback };
}
