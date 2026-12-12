/**
 * The operator names in a pdf.js operator list — **including paint operators
 * that pdf.js 6 hides inside `constructPath`.**
 *
 * ## ⚠⚠⚠ THE ORACLE MOVED, THE PRODUCT DID NOT
 *
 * pdf.js 4 emitted painting as its own entry: `constructPath` followed by
 * `fill`, `stroke`, `eoFill`… **pdf.js 6 folds the paint operator into
 * `constructPath`'s FIRST ARGUMENT** and emits no separate entry. Measured
 * 2026-09-06 on a plain filled rectangle:
 *
 *   v4  fnArray → …, constructPath, fill, …
 *   v6  fnArray → …, constructPath(args[0] = 22), …        22 === OPS.fill
 *
 * ⚠⚠ So a test asking *"is there a fill op"* by scanning `fnArray` reads
 * **false** against a document that fills perfectly well. On the pdf.js 6 branch
 * that broke **163 assertions across 17 files** — none of them a regression.
 *
 * ## ⚠⚠ WHY A SHARED HELPER, AND WHY IT MUST NOT SIMPLY GO GREEN
 *
 * 20 test files read `fnArray` and 11 built their own `OPS` name map, so one
 * upstream change broke them one by one. This is the single oracle that should
 * have existed.
 *
 * ⛔ **It reports the paint operator, it does not paper over its absence.** A
 * shape that stopped filling still comes back without `fill` — the danger in
 * "fixing" 163 failures is writing a helper that returns something reassuring,
 * which would absorb exactly the regression this upgrade might introduce.
 *
 * ⚠ It handles BOTH shapes on purpose: the same test must give the same answer
 * on pdf.js 4 and 6, or a bisect across the upgrade is meaningless.
 */

/** pdf.js's `OPS` map, narrowed to what this module needs. */
export interface PdfOps {
  readonly OPS: Record<string, number>;
}

export interface OperatorList {
  readonly fnArray: ArrayLike<number>;
  readonly argsArray: ArrayLike<unknown>;
}

/**
 * Every operator name in the list, with `constructPath`'s embedded paint
 * operator expanded to its own name directly after it.
 */
export function opNames(pdfjs: PdfOps, list: OperatorList): string[] {
  const byCode = new Map<number, string>();
  for (const [name, code] of Object.entries(pdfjs.OPS)) byCode.set(code, name);

  const out: string[] = [];
  for (let i = 0; i < list.fnArray.length; i++) {
    const name = byCode.get(list.fnArray[i]) ?? String(list.fnArray[i]);
    out.push(name);
    if (name !== "constructPath") continue;
    /*
     * ⚠ `args[0]` is the paint operator in pdf.js 6 and the path-op ARRAY in 4.
     * A number means the new shape; an array means the old one, where the paint
     * op arrived separately and needs nothing added here.
     */
    const first = (list.argsArray[i] as unknown[] | undefined)?.[0];
    if (typeof first === "number") {
      const paint = byCode.get(first);
      if (paint) out.push(paint);
    }
  }
  return out;
}

/** The distinct operator names, for tests that only ask "was this ever done". */
export const opSet = (pdfjs: PdfOps, list: OperatorList): Set<string> =>
  new Set(opNames(pdfjs, list));

/**
 * Coordinate arity per path opcode inside a pdf.js 6 subpath.
 *
 * ## ⚠ EVERY ROW HERE WAS MEASURED AGAINST pdf.js 4 ON THE SAME BYTES
 *
 * One PDF carrying area, cutout, ellipse, rectangle, polygon, line, arrow,
 * polyline, cloud and hatch was exported ONCE, written to disk, and read by
 * **4.10.38 and 6.3.289 in turn** — 44 `constructPath` calls each. The walker
 * below reproduces pdf.js 4's coordinate list on **44/44**.
 *
 * ⚠ Reading the same bytes is what makes this an oracle rather than two
 * exports agreeing: any difference is the READER, since the input is identical.
 *
 * | op | coords | what |
 * | --- | --- | --- |
 * | 0 | 2 | moveTo |
 * | 1 | 2 | lineTo |
 * | 2 | 6 | curveTo |
 * | 3 | 4 | quadraticCurveTo |
 * | 4 | 0 | closePath |
 *
 * ## ✅ CORROBORATED BY pdf.js ITSELF — a second instrument, pointed differently
 *
 * The table above was measured from OUTPUT. pdf.js 6 also carries the answer in
 * its SOURCE: an internal `DrawOPS` enum (`legacy/build/pdf.mjs:6568`) reading
 * `{moveTo:0, lineTo:1, curveTo:2, quadraticCurveTo:3, closePath:4}`, and
 * `makePathFromDrawOPS` (:8050) consuming exactly 2, 2, 6, 4 and 0 numbers.
 * **Every measured row matches**, and the library supplies the one row this
 * repo's fixtures never produced — `quadraticCurveTo`, which no shape we export
 * emits, so it could not have been measured here at all.
 *
 * ⚠ `DrawOPS` is INTERNAL — `OPS` is exported and it is not — so it cannot be
 * imported and this table cannot be replaced by it. It is corroboration, not a
 * source. If a future pdf.js renumbers these, the `opNames` round trip and
 * `pathCoords`'s unknown-opcode throw are what will say so.
 *
 * ## ⚠⚠ HOW `4: 0` ALMOST WENT IN AS A GUESS
 *
 * On the first run closePath was **terminal in all 6 of its occurrences**, so
 * nothing followed it and `slice()` past the end returned nothing: arities 0, 1,
 * 2 and 6 ALL reproduced pdf.js 4 on 29/29 paths. That reads like four-way
 * confirmation and is the opposite — a measurement that **cannot
 * distinguish**, which is this repo's oldest trap: *a mutation that misses the
 * path under test proves nothing and looks exactly like a guard that cannot
 * fail.*
 *
 * ▶ The probe had been given `voids:` — a field that does not exist; the real
 * one is `cutouts:`. So it silently exported areas with no holes, and a hole is
 * the ONLY thing that puts a second subpath after a close. Corrected, 2 of 9
 * occurrences became non-terminal and the four candidates separated at once:
 * **0 → 44/44, while 1, 2 and 6 each fail on exactly those 2 paths.**
 *
 * ⚠ The discriminating case was not found by re-reading. `pathCoords` threw on
 * a non-terminal close inside `centroidBake` and `bakeRotation`, which is why
 * the walker refuses unknown input instead of walking on with a guess.
 */
const PATH_ARITY: Record<number, number> = { 0: 2, 1: 2, 2: 6, 3: 4, 4: 0 };

/**
 * The coordinates of one `constructPath`, in both pdf.js shapes.
 *
 * ## ⚠⚠ THE ARGUMENT LAYOUT CHANGED, not just the paint operator
 *
 *   v4  args → [ opsArray, coordsArray, bbox ]      coords flat and separate
 *   v6  args → [ paintOp, [ subpath… ], bbox ]      opcode INTERLEAVED with
 *                                                    coordinates, one flat
 *                                                    array per subpath
 *
 * A test reading `args[1]` as a coordinate list gets, under v6, an array of
 * subpath arrays — and reports *"no path coordinates captured — this test is
 * vacuous"* while the path is drawn correctly.
 *
 * ⛔ **An unknown opcode THROWS rather than being skipped.** Walking an
 * interleaved array with a wrong arity silently yields plausible nonsense —
 * numbers that look like coordinates and are not. A test comparing two of those
 * could pass while measuring garbage, which is worse than failing.
 */
export function pathCoords(list: OperatorList, index: number): number[] {
  const args = list.argsArray[index] as unknown[];
  const second = args?.[1];
  if (!Array.isArray(second) && !ArrayBuffer.isView(second)) return [];

  // v4: a flat list of numbers.
  const flat = Array.from(second as ArrayLike<number>);
  if (flat.every((n) => typeof n === "number")) return flat.map(Number);

  // v6: an array of subpaths, each interleaving opcode + coordinates.
  const out: number[] = [];
  for (const sub of Array.from(second as ArrayLike<ArrayLike<number>>)) {
    const a = Array.from(sub).map(Number);
    let i = 0;
    while (i < a.length) {
      const op = a[i];
      const arity = PATH_ARITY[op];
      if (arity === undefined) {
        throw new Error(
          `pdfOps.pathCoords: unknown path opcode ${op} at ${i} in [${a.slice(0, 12).join(",")}…]. ` +
            "Walking on with a guessed arity would yield plausible nonsense — add the opcode to PATH_ARITY once its coordinate count is MEASURED.",
        );
      }
      out.push(...a.slice(i + 1, i + 1 + arity));
      i += 1 + arity;
    }
  }
  return out;
}

/** Every `constructPath` index in the list — the paths, in order. */
export function pathIndices(pdfjs: PdfOps, list: OperatorList): number[] {
  const code = pdfjs.OPS.constructPath;
  const out: number[] = [];
  for (let i = 0; i < list.fnArray.length; i++) if (list.fnArray[i] === code) out.push(i);
  return out;
}

/**
 * The colour a `setFillRGBColor` / `setStrokeRGBColor` carries, as `#rrggbb`.
 *
 * ## ⚠⚠ THE ENCODING CHANGED, and the old reading produced a PLAUSIBLE STRING
 *
 * Measured 2026-09-06, the same exported PDF read by both engines:
 *
 * | | `setFillRGBColor` args |
 * | --- | --- |
 * | 4.10.38 | `{"0":48,"1":96,"2":192}` — three 0-255 components |
 * | 6.3.289 | `["#3060c0"]` — one CSS colour string |
 *
 * Same colour, and `Object.values(args).join(",")` reads BOTH without throwing:
 * `"48,96,192"` on 4, `"#3060c0"` on 6. A test then asking whether any
 * component is `> 0` gets `Number("#3060c0")` → `NaN` → false, and reports
 * *"the highlight filled in black, not its own colour"* — naming a specific,
 * wrong, alarming cause. ⚠ Nothing about the export changed.
 *
 * ▶ This is the failure mode the repo's own note warns about from the other
 * side: a reader that cannot SEE looks exactly like the thing it reads being
 * broken, and here it even supplied a diagnosis.
 */
export function colorArg(args: unknown): string | null {
  const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

  // 6.x — a single CSS string. Normalised to lower case so the two agree.
  if (Array.isArray(args) && typeof args[0] === "string") {
    const s = args[0].trim().toLowerCase();
    const m = /^#([0-9a-f]{6})$/.exec(s);
    if (m) return `#${m[1]}`;
    const rgb = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(s);
    return rgb ? `#${hex(+rgb[1])}${hex(+rgb[2])}${hex(+rgb[3])}` : s;
  }

  // 4.x — three components, arriving as an array-like or a typed array.
  const vals = args == null ? [] : Object.values(args as object).filter((v) => typeof v === "number");
  if (vals.length < 3) return null;
  return `#${hex(vals[0] as number)}${hex(vals[1] as number)}${hex(vals[2] as number)}`;
}

/**
 * One name per `fnArray` entry — **index-aligned with `argsArray`.**
 *
 * ## ⚠⚠⚠ USE THIS, NOT `opNames`, WHENEVER YOU INDEX INTO `argsArray`
 *
 * `opNames` INSERTS the paint operator that pdf.js 6 folded into
 * `constructPath`, so its output is LONGER than `fnArray` and `names[i]` no
 * longer describes `argsArray[i]`. Both are correct; they answer different
 * questions:
 *
 * | | length | use for |
 * | --- | --- | --- |
 * | `opNames` | ≥ fnArray | counting ops — "how many strokes?" |
 * | `rawOpNames` | = fnArray | indexing — "what are the args of op i?" |
 *
 * ⚠ This is not hypothetical. Migrating `redaction.test.ts` to `opNames` while
 * it still did `names.map((n, i) => n === "setTextMatrix" ? args[i] : null)`
 * shifted every lookup past the first painted path, so the test compared the
 * WRONG operator's arguments — and its two vacuity guards still passed, because
 * something was captured; it was just the wrong something. `textBox.test.ts`
 * had the same defect and went GREEN with it.
 *
 * ▶ A green test after a mechanical migration is not evidence the migration was
 * right.
 */
export function rawOpNames(pdfjs: PdfOps, list: OperatorList): string[] {
  const byCode = new Map<number, string>();
  for (const [name, code] of Object.entries(pdfjs.OPS)) byCode.set(code, name);
  return Array.from(list.fnArray, (f) => byCode.get(f) ?? String(f));
}
