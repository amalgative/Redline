import { REAL_UNIT_BY_SYMBOL, convertLength, type RealUnit } from "./units";
import type { Point } from "../scene/markup";
import type { ScaleCalibration } from "./calibration";
import { fromOriginCoords, originRefusal, type PageOrigin } from "./pageOrigin";

/**
 * §138 / `spec.md` §43.0 — **Sketch to Scale: precision keyboard input.**
 *
 * Text the user types mid-gesture → an exact next vertex. §43.0 specifies the
 * grammar (`12'-6"`, `@45`, `@10,5`, `d=12'`), the projection maths and an ortho
 * override; `docs/SKETCH_TO_SCALE_COST.md` measures what existed and what did
 * not, and carries the owner's 2026-09-01 ruling that the input surface is a field at
 * the cursor.
 *
 * ⚠⚠⚠ **THE HAZARD THAT SHAPES EVERY DECISION BELOW: A MIS-PARSE IS SILENT AND
 * IT DRAWS.** Reading `12'-6"` as 12.6 feet is 1.2 inches wrong on a partition
 * wall somebody builds from — no exception, no red mark, a line of exactly the
 * kind the user asked for and the wrong length. So **anything ambiguous is
 * REFUSED WITH A REASON rather than guessed**, which is the same rule
 * `parseArguments` follows for tool calls and the same one `REAL_UNIT_BY_SYMBOL`
 * states for unknown symbols ("leave it uncalibrated rather than guess a scale —
 * a wrong scale silently mis-states every quantity").
 */

/** One decoded precision command. */
export type PrecisionDrawInput =
  /**
   * A distance, a direction, or both.
   *
   * ⚠ Either half may be absent because §43.0 lists them as separate inputs —
   * `12'-6"` alone (carry on in the current direction) and `@45` alone (lock the
   * direction, drag for length). {@link precisionSchema} enforces that at least
   * one is present; a command with neither is not a command.
   */
  | { kind: "polar"; distance: number | null; unit: RealUnit | null; angleDeg: number | null }
  /** `@10,5` — a relative offset in the active unit. Components may carry their own
   *  unit and a sign (`@12',-3m`); both are converted to `unit` when parsed. */
  | { kind: "offset"; dx: number; dy: number; unit: RealUnit }
  /**
   * `10,20` — §43.1: a point measured from the page's ORIGIN, along its axes.
   * ⚠ Converted to `unit` component by component, like an offset, and SIGNED:
   * `-5,10` is left of the origin, which a distance could never be.
   */
  | { kind: "absolute"; x: number; y: number; unit: RealUnit }
  /** `d=12'` / `r=5m`. */
  | { kind: "circle"; of: "diameter" | "radius"; value: number; unit: RealUnit };

export type PrecisionParse =
  | { ok: true; input: PrecisionDrawInput }
  /** ⚠ A REASON, not a boolean: this text is shown to the user, who is mid-draw
   *  and needs to know what to retype rather than that "it didn't work". */
  | { ok: false; reason: string };

/*
 * ⚠⚠ FEET AND INCHES FIRST, AND THE `-` IS A SEPARATOR — NOT A MINUS.
 * `12'-6"` is twelve feet six inches. Every other reading of that string is a
 * plausible number: 12.6 feet (out by 1.2 inches), 6 feet (out by half), or 11.5
 * feet if the dash is taken as subtraction. This is the single most likely
 * silent error in the whole feature, which is why it is matched before anything
 * else and why the inch mark is optional but the FOOT mark is not.
 */
const FEET_INCHES = /^(\d+(?:\.\d+)?)\s*'\s*-?\s*(\d+(?:\.\d+)?)\s*"?$/;
/** `10.5'`, `3.8m`, `400mm`, `6"` — a number welded to a unit symbol. */
const VALUE_UNIT = /^(\d+(?:\.\d+)?)\s*(['"]|[a-zA-Z]+)$/;
/** A bare number: the active unit, which the caller MUST be showing. */
const BARE = /^(\d+(?:\.\d+)?)$/;
const ANGLE = /^-?\d+(?:\.\d+)?(?:\s*(?:°|deg))?$/i;
const stripAngleUnit = (s: string) => s.replace(/\s*(?:°|deg)$/i, "");

/**
 * Parse one distance in isolation.
 *
 * `fallback` is the unit a BARE number means. ⚠ It is required rather than
 * optional so no caller can accidentally parse `400` against an assumed unit —
 * the whole point is that the field displays the unit it will use.
 */
export type DistanceParse =
  | { ok: true; value: number; unit: RealUnit }
  | { ok: false; reason: string };

/**
 * ⚠ Zero is refused with the others.
 *
 * It parses, it projects, and it lands the next point exactly on the last one —
 * where every `make*` helper quietly returns null for the degenerate geometry.
 * The gesture is then CANCELLED with nothing drawn and nothing said: measured
 * on `line`, `length` and `rectangle`, all three committed no markup and lost
 * the first point with it. A refusal costs one sentence and keeps the anchor.
 */
function zeroChecked(value: number, unit: RealUnit): DistanceParse {
  if (!(value > 0)) return { ok: false, reason: "A distance must be more than zero." };
  return { ok: true, value, unit };
}

export function parseDistance(raw: string, fallback: RealUnit): DistanceParse {
  return parseLength(raw, fallback, false);
}

/**
 * The length grammar, with zero allowed or not.
 *
 * ⚠ One body for both, because two copies of the feet-and-inches rule would be two
 * places for `12'-6"` to go wrong. A DISTANCE refuses zero (it draws nothing and
 * loses the anchor — see {@link zeroChecked}); a COORDINATE needs it, since `0,5`
 * is a perfectly good point on the origin's Y axis.
 */
function parseLength(raw: string, fallback: RealUnit, allowZero: boolean): DistanceParse {
  const zeroChecked_ = (value: number, unit: RealUnit): DistanceParse =>
    allowZero && value === 0 ? { ok: true, value, unit } : zeroChecked(value, unit);
  const text = raw.trim();
  if (!text) return { ok: false, reason: "Type a distance, for example 12'-6\" or 400mm." };

  /* ⚠ Rejected before the patterns run, because a leading minus would otherwise
     be silently dropped by regexes that do not allow it and reappear as a
     POSITIVE distance drawn in the opposite direction from the one intended. */
  if (text.startsWith("-")) {
    return { ok: false, reason: "A distance cannot be negative — use an angle to change direction." };
  }

  const fi = FEET_INCHES.exec(text);
  if (fi) {
    const inches = Number(fi[2]);
    /* ⚠ 6" is half a foot; 14" is not a legal architectural entry and almost
       always means the typist meant 1'-2". Refused rather than normalised,
       because normalising would accept `12'-18"` as 13'-6" — a value the user
       never wrote. */
    if (inches >= 12) {
      return { ok: false, reason: `Inches must be under 12 — write ${Math.floor(Number(fi[1]) + inches / 12)}'-${(inches % 12).toString()}" instead.` };
    }
    return zeroChecked_(Number(fi[1]) + inches / 12, "foot");
  }

  const vu = VALUE_UNIT.exec(text);
  if (vu) {
    const unit = REAL_UNIT_BY_SYMBOL[vu[2]] ?? REAL_UNIT_BY_SYMBOL[vu[2].toLowerCase()];
    /* ⚠ An unrecognised unit is REFUSED, never treated as a bare number. Falling
       back would read `400furlongs` as 400 of whatever the active unit is. */
    if (!unit) return { ok: false, reason: `"${vu[2]}" is not a unit this drawing knows.` };
    return zeroChecked_(Number(vu[1]), unit);
  }

  const bare = BARE.exec(text);
  if (bare) return zeroChecked_(Number(bare[1]), fallback);

  /* ⚠ `12-6` lands here and MUST. It reads as feet-and-inches to one person and
     as subtraction to another, and there is no mark to settle it. */
  return { ok: false, reason: `"${text}" is not a distance — try 12'-6", 10.5', 400mm or a plain number.` };
}

/**
 * One coordinate component: SIGNED, zero allowed, any unit — returned in `fallback`.
 *
 * ⚠⚠ The sign is taken off HERE and nowhere else. `parseDistance` refuses a leading
 * minus on purpose (for a distance it would silently flip the direction), so a
 * coordinate must not simply call it and hope; and it must not let the length
 * grammar see the minus either, or `-12'-6"` would meet the rule that the dash in a
 * feet-and-inches value is a separator.
 */
export function parseCoordinate(raw: string, fallback: RealUnit): DistanceParse {
  const text = raw.trim();
  if (!text) return { ok: false, reason: "A coordinate is two values: x,y — for example 10,20." };
  const negative = text.startsWith("-");
  const body = negative ? text.slice(1).trim() : text;
  if (body.startsWith("-")) return { ok: false, reason: `"${text}" has two minus signs.` };
  const d = parseLength(body, fallback, true);
  if (!d.ok) return d;
  const inFallback = convertLength(d.value, d.unit, fallback);
  return { ok: true, value: negative && inFallback !== 0 ? -inFallback : inFallback, unit: fallback };
}

/** Why a first vertex cannot take a relative form, in one place (the field shows it too). */
export const NO_PREVIOUS_POINT_REASON =
  "There is no previous point yet — click the first point, or type it from the origin like 10,20.";

/** Why an absolute coordinate needs an origin — §43.1.2: never read as relative. */
export const NO_ORIGIN_REASON =
  "This page has no origin — use Set Origin first, then type a point like 10,20.";

/**
 * Parse one typed precision command.
 *
 * @param fallback the unit a bare number means — the field must display it.
 */
export function parsePrecisionInput(raw: string, fallback: RealUnit): PrecisionParse {
  const text = raw.trim().replace(/\s+/g, " ");
  if (!text) return { ok: false, reason: "Type a distance, an angle like @45, or an offset like @10,5." };

  // d=12' / r=5m
  const circle = /^([dr])\s*=\s*(.+)$/i.exec(text);
  if (circle) {
    const d = parseDistance(circle[2], fallback);
    if (!d.ok) return d;
    return {
      ok: true,
      input: { kind: "circle", of: circle[1].toLowerCase() === "d" ? "diameter" : "radius", value: d.value, unit: d.unit },
    };
  }

  /*
   * ── §43.1.2: Draft spec §1.1's forms, added to §43.0's (owner, 2026-09-16) ──
   * ⚠ Each is matched on a character §43.0 never accepted (`<`, or a comma with no
   * `@`), so none of them can change what an existing entry means — measured before
   * this was written: every one of these strings was REFUSED by the parser above.
   */
  const lt = text.indexOf("<");
  if (lt !== -1) {
    if (lt === 0) {
      // `<45` — the angle override: this direction, for the NEXT point only.
      const ang = text.slice(1).trim();
      if (!ANGLE.test(ang)) return { ok: false, reason: `"${text}" is not an angle — try <45 or <-90.` };
      return { ok: true, input: { kind: "polar", distance: null, unit: null, angleDeg: Number(stripAngleUnit(ang)) } };
    }
    if (text.startsWith("@")) {
      // `@10<45` — a distance at an angle, from the previous vertex.
      const dist = text.slice(1, lt).trim();
      const ang = text.slice(lt + 1).trim();
      if (!ang) return { ok: false, reason: `Type the angle after the <, for example @${dist || "10"}<45.` };
      if (!ANGLE.test(ang)) return { ok: false, reason: `"<${ang}" is not an angle — try @10<45.` };
      const d = parseDistance(dist, fallback);
      if (!d.ok) return d;
      return { ok: true, input: { kind: "polar", distance: d.value, unit: d.unit, angleDeg: Number(stripAngleUnit(ang)) } };
    }
    /* ⚠ `10<45` is AutoCAD's ABSOLUTE polar — ten units from the origin — and it is
       in neither Draft's spec nor this one. Refused with the form that IS meant,
       rather than guessed in either direction. */
    return { ok: false, reason: `A distance at an angle is written @${text} — from the previous point.` };
  }

  if (!text.includes("@") && text.includes(",")) {
    /*
     * `10,20` — §43.1's absolute coordinate, from the page's origin.
     * ⚠⚠ THE DECIMAL COMMA. Where a comma is the decimal mark, `10,5` means ten and
     * a half — refused before this branch existed, and now a POINT. The text cannot
     * say which was meant, so the field must show "point 10, 5 from origin" before
     * Enter commits it (§43.1.2). This parser can only make the reading explicit.
     */
    const parts = text.split(",");
    if (parts.length !== 2) return { ok: false, reason: "A coordinate is two values: x,y — for example 10,20." };
    const x = parseCoordinate(parts[0], fallback);
    if (!x.ok) return x;
    const y = parseCoordinate(parts[1], fallback);
    if (!y.ok) return y;
    return { ok: true, input: { kind: "absolute", x: x.value, y: y.value, unit: fallback } };
  }

  const at = text.indexOf("@");
  const distancePart = at === -1 ? text : text.slice(0, at).trim();
  const anglePart = at === -1 ? "" : text.slice(at + 1).trim();

  if (at !== -1 && anglePart.includes(",")) {
    /*
     * ⚠⚠ A COMMA MEANS OFFSET AND A DOT MEANS ANGLE, AND THE TWO ARE ONE
     * KEYSTROKE APART. `@10,5` is "10 across, 5 up"; `@10.5` is "ten and a half
     * degrees". Anyone who types decimals with a comma — most of Europe — means
     * the second and gets the first. It cannot be guessed from the text, so the
     * decision is recorded here and the field must show which was understood.
     * ⚠ A distance BEFORE an offset is meaningless (the offset already carries
     * the length), so it is refused rather than ignored.
     */
    if (distancePart) return { ok: false, reason: "An offset like @10,5 already sets the distance — remove the length before it." };
    const parts = anglePart.split(",");
    if (parts.length !== 2) return { ok: false, reason: "An offset is two numbers: @10,5." };
    const [dx, dy] = parts.map((p) => parseCoordinate(p, fallback));
    if (!dx.ok || !dy.ok) return { ok: false, reason: `"@${anglePart}" is not an offset — try @10,5 or @12',-3m.` };
    return { ok: true, input: { kind: "offset", dx: dx.value, dy: dy.value, unit: fallback } };
  }

  let angleDeg: number | null = null;
  if (at !== -1) {
    if (!ANGLE.test(anglePart)) return { ok: false, reason: `"@${anglePart}" is not an angle — try @45 or @-90.` };
    angleDeg = Number(anglePart);
  }

  let distance: number | null = null;
  let unit: RealUnit | null = null;
  if (distancePart) {
    const d = parseDistance(distancePart, fallback);
    if (!d.ok) return d;
    distance = d.value;
    unit = d.unit;
  }

  /* ⚠ Neither half present cannot happen through the branches above (an empty
     string returns early), but the union permits it, so the invariant is
     enforced where it is stated rather than trusted. */
  if (distance === null && angleDeg === null) {
    return { ok: false, reason: "Type a distance, an angle like @45, or both: 12'-6\" @30." };
  }
  return { ok: true, input: { kind: "polar", distance, unit, angleDeg } };
}

/* ── §43.0 step 2: coordinate vector projection ───────────────────────────── */


/**
 * Why an uncalibrated sheet is refused, in one place.
 *
 * ⚠ Exported because the FIELD must be able to say it before Enter is pressed —
 * it can see that no calibration resolved without calling this module at all,
 * and a second wording of the same refusal is a second thing to keep true.
 */
export const NO_SCALE_REASON =
  "This sheet has no scale yet — set one before drawing to exact dimensions.";

/** Snap an angle to the nearest 90°, for §43.0's ortho override. */
export function orthoAngle(deg: number): number {
  return Math.round(deg / 90) * 90;
}

/**
 * ⚠⚠ `angleDeg` is **the angle actually used**, after ortho and after falling
 * back to the direction being drawn — not the one that was typed. It exists so
 * the field can echo what will HAPPEN rather than what was understood: with
 * ortho on, `12' @45` draws at 90°, and a field that says *"at 45°"* is telling
 * the user something the tool is about to contradict. Null for an offset, which
 * names its displacement outright and involves no angle.
 */
export type ProjectResult =
  | { ok: true; point: Point; angleDeg: number | null }
  | { ok: false; reason: string };

export interface ProjectOptions {
  /** §43.0: "if ortho is enabled, snap angles to the nearest 90-degree increment". */
  ortho?: boolean;
  /**
   * The direction to use when the command names a distance and no angle —
   * degrees, canonical CCW from +x. Typically the angle of the segment being
   * dragged, so `12'-6"` means "this far, the way I am already pointing".
   */
  currentAngleDeg?: number;
  /**
   * §43.1: the origin in force where the point lands — the region's, else the page's.
   * ⚠ Absent means NO origin, and then every form behaves exactly as §43.0 did; an
   * absolute coordinate is refused rather than measured from somewhere invented.
   */
  origin?: PageOrigin | null;
}

/**
 * The next vertex a precision command describes.
 *
 * ⚠ §43.0 names the signature `projectNextPoint(lastPoint, commandString,
 * calibration)`, so a STRING is accepted — but a parsed {@link
 * PrecisionDrawInput} is too, because parsing and projecting fail for entirely
 * different reasons and a caller showing the user a message needs to know
 * which. Passing a string is the spec's shape; passing an input is the one the
 * UI will use.
 *
 * ⚠⚠ **ANISOTROPIC SCALES ARE THE TRAP HERE.** `ScaleCalibration` carries
 * `scaleX` and `scaleY` separately (civil profiles are plotted stretched), and
 * they are REAL UNITS PER PDF POINT. Converting the distance once with a single
 * scale and then splitting it by cos/sin draws the right LENGTH in the wrong
 * SHAPE on any such sheet — and reports the length correctly afterwards, so
 * nothing downstream contradicts it. The real displacement is resolved into its
 * axes FIRST and each axis converted with its own scale.
 */
export function projectNextPoint(
  last: Point | null,
  command: string | PrecisionDrawInput,
  cal: ScaleCalibration,
  fallbackUnit: RealUnit,
  opts: ProjectOptions = {},
): ProjectResult {
  let input: PrecisionDrawInput;
  if (typeof command === "string") {
    const p = parsePrecisionInput(command, fallbackUnit);
    if (!p.ok) return p;
    input = p.input;
  } else {
    input = command;
  }

  /* ⚠ A zero or missing scale means the sheet is UNCALIBRATED. Projecting
     anyway would divide by zero and produce Infinity, or silently treat one
     PDF point as one real unit — a drawing at 1:1 that nobody asked for. */
  if (!(cal.scaleX > 0) || !(cal.scaleY > 0)) {
    return { ok: false, reason: NO_SCALE_REASON };
  }

  /** Real units along each axis → PDF points, each with its own scale. */
  const toPoints = (realX: number, realY: number, unit: RealUnit): Point => ({
    x: convertLength(realX, unit, cal.unit) / cal.scaleX,
    y: convertLength(realY, unit, cal.unit) / cal.scaleY,
  });

  if (input.kind === "circle") {
    /* ⚠ Refused rather than fudged into a point. A diameter describes a SHAPE,
       not a next vertex, and returning `last` offset by a radius would be a
       plausible-looking answer to a question that was not asked. The ellipse
       tool is where this belongs, and it does not exist yet. */
    return { ok: false, reason: "A diameter or radius sets a circle's size — it does not place the next point." };
  }

  const origin = opts.origin ?? null;
  if (origin) {
    const why = originRefusal(origin, cal);
    if (why) return { ok: false, reason: why };
  }

  if (input.kind === "absolute") {
    if (!origin) return { ok: false, reason: NO_ORIGIN_REASON };
    const point = fromOriginCoords(
      { x: convertLength(input.x, input.unit, cal.unit), y: convertLength(input.y, input.unit, cal.unit) },
      origin,
      cal,
    );
    return { ok: true, point, angleDeg: null };
  }

  /* ⚠ Every form below is measured FROM the previous vertex. With none, it has no
     meaning — and `{0,0}` standing in for one would place a point in the page corner. */
  if (last === null) return { ok: false, reason: NO_PREVIOUS_POINT_REASON };

  /** The origin's rotation: typed directions and offsets run along ITS axes (§43.1.2). */
  const rot = origin ? origin.angleDeg : 0;

  if (input.kind === "offset") {
    const r = (rot * Math.PI) / 180;
    const d = toPoints(
      input.dx * Math.cos(r) - input.dy * Math.sin(r),
      input.dx * Math.sin(r) + input.dy * Math.cos(r),
      input.unit,
    );
    return { ok: true, point: { x: last.x + d.x, y: last.y + d.y }, angleDeg: null };
  }

  /*
   * ⚠⚠⚠ **NO DIRECTION IS REFUSED, NOT DEFAULTED.** This line read
   * `?? opts.currentAngleDeg ?? 0` and the `0` is DUE EAST — a segment of
   * exactly the length the user asked for, pointing somewhere nobody chose,
   * with no exception and no red mark. It is the same silent wrong answer this
   * module refuses `@abc` for ("must not become 0° — that draws due east"),
   * reached from the other side, and it shipped: the caller passed no
   * `currentAngleDeg` at all while the field told the user the segment would go
   * *"along the current direction"*.
   */
  const angle = input.angleDeg ?? opts.currentAngleDeg ?? null;
  if (angle === null && input.distance !== null) {
    return {
      ok: false,
      reason: "There is no direction yet — move the cursor to aim, or type an angle like @45.",
    };
  }
  /* ⚠ A TYPED angle is measured from the origin's +X; the cursor's direction is
     already a PAGE angle. Ortho snaps to the ORIGIN's axes — on a rotated origin,
     "square" means square to the grid the user set, not to the paper edge. With no
     origin `rot` is 0 and this is exactly §43.0's arithmetic. */
  const local = input.angleDeg !== null ? input.angleDeg : angle !== null ? angle - rot : 0;
  const deg = (opts.ortho ? orthoAngle(local) : local) + rot;

  if (input.distance === null) {
    /* An angle with no distance locks the DIRECTION; there is no next point to
       compute until a length arrives. Said plainly so a caller cannot mistake
       "no point" for "the point is `last`". */
    return { ok: false, reason: "That sets the direction — type a distance to place the point." };
  }

  const rad = (deg * Math.PI) / 180;
  const unit = input.unit ?? fallbackUnit;
  const d = toPoints(input.distance * Math.cos(rad), input.distance * Math.sin(rad), unit);
  return { ok: true, point: { x: last.x + d.x, y: last.y + d.y }, angleDeg: deg };
}

/**
 * Is ortho in force for this segment?
 *
 * ⚠⚠ **Shift INVERTS the mode; it does not enable it.** With ortho off, Shift
 * constrains — the behaviour every drawing app has. With ortho ON, Shift must
 * FREE the angle, or the mode is a trap the user has to open Settings to escape
 * mid-gesture. That is AutoCAD's rule and it is the reason this is an XOR rather
 * than an OR: an OR reads identically in the common case (ortho off) and is
 * wrong in exactly the case the user is most stuck.
 */
export function effectiveOrtho(setting: boolean, shiftHeld: boolean): boolean {
  return setting !== shiftHeld;
}
