import { PDFDocument, PDFRef } from "pdf-lib";
import { pdfText } from "../pdfText";
import type { ScaleCalibration } from "../measure/calibration";
import { UNIT_SYMBOL, UNIT_TO_METERS, type RealUnit } from "../measure/units";

/**
 * The PDF `/Measure` dictionary — `spec_interop.md` §5.1.
 *
 * ⚠⚠ **THIS IS A FIX, NOT AN ENHANCEMENT.** `pdfAnnots.ts` already writes
 * `/IT /LineDimension`, `/PolyLineDimension` and `/PolygonDimension` — the
 * measurement INTENT — with no `/Measure` beside it. §5.1 names that exact state
 * as the one `docs/XFDF_CONFORMANCE.md` refuses to enter on the XFDF side,
 * because *"an intent WITHOUT a scale is worse than neither: the reader
 * recognises a dimension and confidently displays a value computed in default
 * units, i.e. a wrong number on a takeoff."* So adding `/Measure` does not
 * introduce a new claim — it **retires an existing unbacked one**.
 *
 * ⚠ The structure below is transcribed from Revu's own output (fixture object
 * 135), not inferred from the standard — which is the bar §5.1 sets, and the
 * reason the PDF path can proceed where the XFDF path deliberately holds back.
 *
 * ⚠ **Shared, never duplicated per annotation.** Revu references one object from
 * all 21 measurements on a sheet (`135 0 R`), and §5.1 requires the same.
 * {@link MeasureDicts} caches by scale so a 90-sheet set writes one dictionary
 * per distinct calibration rather than one per markup.
 */

/** `/D` under `/F /F` is a fraction denominator; these are the ones we support. */
const FRACTION_DENOMINATORS = new Set([2, 4, 8, 16, 32, 64]);

/** Area unit symbol for a length unit, matching Revu's `(sf)` convention. */
const AREA_SYMBOL: Record<RealUnit, string> = {
  inch: "si",
  foot: "sf",
  yard: "sy",
  mile: "sq mi",
  millimeter: "mm²",
  centimeter: "cm²",
  meter: "m²",
  kilometer: "km²",
};

/** Volume unit symbol, matching Revu's `(cu ft)`. */
const VOLUME_SYMBOL: Record<RealUnit, string> = {
  inch: "cu in",
  foot: "cu ft",
  yard: "cu yd",
  mile: "cu mi",
  millimeter: "mm³",
  centimeter: "cm³",
  meter: "m³",
  kilometer: "km³",
};

/** A stable key for "same scale, same display" — what sharing is keyed on. */
export function measureKey(c: ScaleCalibration): string {
  return [c.scaleX, c.scaleY, c.unit, c.fractionalPrecision ?? "", c.isAnisotropic].join("|");
}

/**
 * The human-readable ratio Revu puts in `/R`, e.g. `1 in = 1 ft`.
 *
 * ⚠ Descriptive only — no reader computes from it, and Revu's own is a loose
 * string (`1 in = 1 ft' in"`). Ours states the same fact without the artefacts.
 */
export function ratioText(c: ScaleCalibration): string {
  // scaleX is real units per POINT; 72 points make an inch of paper.
  const perInch = c.scaleX * 72;
  const rounded = Math.abs(perInch - Math.round(perInch)) < 1e-6 ? String(Math.round(perInch)) : perInch.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return `1 in = ${rounded} ${c.unit}`;
}

/**
 * Build the `/Measure` dictionary for one calibration and register it.
 *
 * ⚠ `/C` on `/X` is real-world units per PDF point — **exactly**
 * `ScaleCalibration.scaleX`, with no conversion. That equivalence is stated in
 * `annotDicts.readMeasureScale`, which is the importer this inverts; keeping the
 * two symmetrical is what makes a round trip reproduce the same scale.
 */
export function buildMeasureDict(out: PDFDocument, c: ScaleCalibration): PDFRef {
  const u = UNIT_SYMBOL[c.unit];
  const den = c.fractionalPrecision;
  const fractional = den !== undefined && FRACTION_DENOMINATORS.has(den);

  /**
   * ⚠ `/F` selects how `/D` is read (ISO 32000-1 Table 96): under `/F /F` it is
   * a fraction DENOMINATOR, under `/F /D` a decimal precision. Writing the
   * wrong pair is how a reader renders `4'-4 15/16"` for a sheet that says
   * `4'-5"` — the defect the importer already records having been bitten by.
   */
  // ⚠⚠ `/U`, `/SS` and `/PS` are TEXT STRINGS, and `/F` is a NAME. pdf-lib's
  // `context.obj()` turns every JS string into a **name**, so writing them
  // plainly produced `/U /'` where Revu writes `/U (')` — structurally wrong,
  // and exactly the kind of thing a lenient reader accepts and a strict one
  // does not. Caught by this module's own gate; wrap the strings explicitly.
  /**
   * ⚠⚠ **THE FRACTION PAIR IS FOR LINEAR FORMATS ONLY (`/X` and `/D`).**
   * Measured across every `/Measure` object in the fixture, without exception:
   *
   * ```
   *   X[0] F=/F D=4    D[0] F=/F D=4    D[1] F=/F D=4     ← linear
   *   A[0] F=-  D=100  T[0] F=-  D=100  V[0] F=-  D=100   ← area, angle, volume
   * ```
   *
   * Revu omits `/F` entirely on area, angle and volume and uses `/D 100`.
   * The first version of this writer applied `/F /F /D 4` to all six, which
   * tells a reader to display an **area in quarter fractions**. Found by
   * diffing against Revu's own dictionary rather than against the prose that
   * describes it.
   *
   * ⚠ Omitting `/F` is not the same as writing `/F /D`: ISO 32000-1 makes `/D`
   * the default, so omission matches Revu byte for byte where a spelled-out
   * `/F /D` would not.
   */
  const numberFormat = (
    unit: string,
    conv: number,
    opts: { linear?: boolean; extra?: Record<string, unknown> } = {},
  ) =>
    out.context.obj({
      Type: "NumberFormat",
      U: pdfText(unit),
      C: conv,
      ...(fractional && opts.linear ? { F: "F", D: den } : { D: 100 }),
      FD: true,
      SS: pdfText(""),
      ...(opts.extra ?? {}),
    });

  // ⚠ The two-element /D — feet AND inches, with /SS(-) as the separator — is
  // how Revu produces `4'-5"`. Only meaningful when the sheet's unit is feet;
  // a metric sheet gets a single format, as Revu does.
  const distance =
    c.unit === "foot"
      ? [
          numberFormat("'", 1, { linear: true, extra: { PS: pdfText(""), SS: pdfText("-") } }),
          numberFormat('"', 12, { linear: true, extra: { PS: pdfText("") } }),
        ]
      : [numberFormat(u, 1, { linear: true, extra: { PS: pdfText("") } })];

  return out.context.register(
    out.context.obj({
      Type: "Measure",
      Subtype: "RL",
      R: pdfText(ratioText(c)),
      // Real units per point along X. /Y is only written when the two differ —
      // an isotropic sheet with a redundant /Y invites a reader to treat it as
      // anisotropic.
      X: [numberFormat(u, c.scaleX, { linear: true })],
      ...(c.isAnisotropic ? { Y: [numberFormat(u, c.scaleY, { linear: true })] } : {}),
      D: distance,
      A: [numberFormat(AREA_SYMBOL[c.unit], 1)],
      // Degrees, exactly as Revu writes it (\260 is the degree sign).
      T: [numberFormat("°", 1, { extra: { PS: pdfText("") } })],
      V: [numberFormat(VOLUME_SYMBOL[c.unit], 1)],
      // Metres per point — the conversion a reader uses to reach SI.
      TargetUnitConversion: c.scaleX * UNIT_TO_METERS[c.unit],
    }),
  );
}

/**
 * A per-export cache so one `/Measure` object serves every annotation that
 * shares a scale (§5.1's "shared, not per-annotation-duplicated").
 */
export class MeasureDicts {
  private readonly cache = new Map<string, PDFRef>();
  constructor(private readonly out: PDFDocument) {}

  /** The shared ref for this calibration, building it on first use. */
  refFor(c: ScaleCalibration | null | undefined): PDFRef | undefined {
    if (!c || !Number.isFinite(c.scaleX) || c.scaleX <= 0) return undefined;
    const key = measureKey(c);
    let ref = this.cache.get(key);
    if (!ref) {
      ref = buildMeasureDict(this.out, c);
      this.cache.set(key, ref);
    }
    return ref;
  }

  /** How many distinct dictionaries were written — asserted by the gate. */
  get size(): number {
    return this.cache.size;
  }
}

/**
 * Markup types that carry a measurement, and so want a `/Measure`.
 *
 * ⚠ Kept as a set rather than inferred from "does it have an `/IT`", because
 * `count` carries `/IT /PolygonCount` and IS a measurement, while a plain
 * `polygon` carries no intent and is not one.
 */
export const MEASURED_TYPES: ReadonlySet<string> = new Set([
  "length",
  "lengthdim",
  "polylength",
  "area",
  "count",
]);

/**
 * Does this markup's QUANTITY depend on the sheet's scale?
 *
 * ⚠⚠ **This is the §5.1 test, and it is not the same question as "is it a
 * measurement".** §5.1 is about a value that cannot be computed without a scale,
 * so the two measurements that need no scale are exempt from both halves of the
 * rule — they neither need a `/Measure` nor lose their `/IT` without one:
 *
 * - a **count**: "3 doors" is three doors at any scale, and Revu writes
 *   `/IT /PolygonCount` in uncalibrated files too;
 * - an **angle**: `measurement.ts`'s `interpretedMeasurement` says it outright —
 *   *"It is a ratio of lengths, so it needs no calibration — an angle is the
 *   same at any scale."*
 *
 * ⚠ A **diameter** and a **radius** are NOT exempt. The same function multiplies
 * both by `scaleX`, so they are dimensions in exactly §5.1's sense — and they
 * are `ellipse` / `polygon` / `polyline` carrying `measureAs`, which is why a
 * check on {@link MEASURED_TYPES} alone missed them and left them asserting a
 * dimension with no scale behind it at EVERY calibration, not just an
 * uncalibrated one.
 */
export function quantityNeedsScale(m: { type: string; measureAs?: string }): boolean {
  if (m.measureAs) return m.measureAs === "diameter" || m.measureAs === "radius";
  return MEASURED_TYPES.has(m.type) && m.type !== "count";
}

/**
 * Should this markup get a `/Measure` dictionary at all?
 *
 * ⚠ Wider than {@link quantityNeedsScale} by exactly one case: a **count**,
 * which does not need a scale but is still a measurement Revu writes one for.
 * The pairing the retirement enforces is "intent iff dictionary", so anything
 * that keeps its `/IT` uncalibrated must be outside that pairing, not inside it
 * with a dictionary it does not need.
 */
export function wantsMeasureDict(m: { type: string; measureAs?: string }): boolean {
  return MEASURED_TYPES.has(m.type) || quantityNeedsScale(m);
}
