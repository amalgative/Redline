import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFRef, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { tokenize, operations } from "./contentTokens.ts";
import { applyRedactions } from "./applyRedactions.ts";
import { fixturePath } from "../testing/fixtures.ts";

/**
 * §179's path pass against the HARDEST INPUT THIS REPO OWNS.
 *
 * ⚠⚠ **`removePaths` had only ever seen constructed streams and small
 * fixtures.** Page 0 of the charles drive set is **398,683 `l` operators, 19,145
 * `f*` fills and 417,413 path points** in a 5 MB content stream, all under a
 * **0.24× scaling CTM** — and nothing had ever run the redaction pipeline over
 * it.
 *
 * ⚠ **The set has no text at all** (`BT`/`Tj`/`TJ` = 0): its lettering is drawn
 * as vector outlines. That is what makes it the path pass's exercise and nobody
 * else's — and it is why *"0 pages have extractable text"* must not be read as
 * *"the page is a scan"*. It is not; its 23 images are small strips.
 *
 * ## ⚠⚠ THE ORACLE IS GEOMETRIC, BECAUSE THERE IS NOTHING TO EXTRACT
 *
 * pdf.js reports no text here, so the proof used everywhere else in §179 is
 * silent on this page. Instead the content stream is replayed with the CTM
 * tracked, and every path point is put in user space: **the mark must contain
 * none of them afterwards, and the rest of the drawing must survive.**
 *
 * ⚠⚠ **AIM MATTERS, AND MY FIRST MARK MISSED.** A 400×300 mark placed by eye
 * reported `segmentsClipped: 0, subpathsDropped: 0` on a page with 398,683 line
 * operators, which reads exactly like a broken pass. **It was correct** — that
 * region of the sheet is blank; the ink sits around user (1200–1600, 1400–2400).
 * The mark below is aimed at the densest 200pt bin, and the BEFORE count is
 * asserted so a future fixture change cannot quietly make this vacuous again.
 */

const FIXTURE = fixturePath("2016.01.14 charles drive architectural set.pdf");
const present = existsSync(FIXTURE);

/**
 * The mark, in both spaces.
 *
 * ⚠ Page 0 is 1728×2592 at `/Rotate 270`, so canonical (cx, cy) → user
 * (cy, 2592 − cx). Both forms are written out because the redaction takes the
 * canonical one and the oracle needs the user one — deriving one from the other
 * inside the test would hide a transform error from the very check that should
 * catch it.
 */
const CANONICAL = { page: 0, x: 700, y: 1300, width: 200, height: 200 };
const USER = { x0: 1300, y0: 1692, x1: 1500, y1: 1892 };

/** Every path point of page 0, in user space, with the CTM tracked. */
function pathPoints(bytes: Uint8Array) {
  const ops = operations(tokenize(bytes));
  let m: readonly number[] = [1, 0, 0, 1, 0, 0];
  const stack: (readonly number[])[] = [];
  const mul = (a: readonly number[], b: readonly number[]) => [
    a[0]! * b[0]! + a[1]! * b[2]!, a[0]! * b[1]! + a[1]! * b[3]!,
    a[2]! * b[0]! + a[3]! * b[2]!, a[2]! * b[1]! + a[3]! * b[3]!,
    a[4]! * b[0]! + a[5]! * b[2]! + b[4]!, a[4]! * b[1]! + a[5]! * b[3]! + b[5]!,
  ];
  let inside = 0;
  let total = 0;
  for (const o of ops) {
    if (o.op === "q") stack.push(m);
    else if (o.op === "Q") m = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    else if (o.op === "cm") {
      const v = o.operands.map((t) => Number(t.value));
      if (v.length === 6 && v.every((n) => Number.isFinite(n))) m = mul(v, m);
    } else if (o.op === "m" || o.op === "l") {
      const x = Number(o.operands[0]?.value);
      const y = Number(o.operands[1]?.value);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const ux = m[0]! * x + m[2]! * y + m[4]!;
      const uy = m[1]! * x + m[3]! * y + m[5]!;
      total++;
      /* ⚠ Half a point inside the edge: a clipped segment legitimately ENDS on
         the boundary, and counting those would fail a correct redaction. */
      if (ux > USER.x0 + 0.5 && ux < USER.x1 - 0.5 && uy > USER.y0 + 0.5 && uy < USER.y1 - 0.5) inside++;
    }
  }
  return { inside, total };
}

async function pageZeroContent(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const ctx = doc.context;
  const R = (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const c = R(doc.getPage(0).node.get(PDFName.of("Contents")));
  const list = c instanceof PDFArray ? c.asArray().map(R) : c ? [c] : [];
  const parts = list.filter((s): s is PDFRawStream => s instanceof PDFRawStream).map((s) => decodePDFRawStream(s).decode());
  const buf = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
  let at = 0;
  for (const p of parts) { buf.set(p, at); at += p.length; buf[at++] = 0x0a; }
  return buf;
}

test("⚠⚠ 400,000 path points: the ink under the mark is GONE and the drawing survives", { skip: present ? false : `${FIXTURE} is not present` }, async () => {
  const src = new Uint8Array(readFileSync(FIXTURE));

  const before = pathPoints(await pageZeroContent(src));
  /* ⚠ Assert the BEFORE state, or a fixture change makes every check below
     vacuous — this is the mark-missed-the-ink failure, pinned. */
  assert.ok(before.total > 300_000, `page 0 should carry hundreds of thousands of path points, found ${before.total}`);
  assert.ok(before.inside > 5_000, `the mark must actually sit on dense ink, found ${before.inside} points inside it`);

  const r = await applyRedactions(src, [CANONICAL]);
  assert.equal(r.pagesApplied, 1, `refused: ${JSON.stringify(r.pages[0]?.refusals)}`);

  /*
   * ⚠ THE GEOMETRIC CLAIM FIRST, deliberately. The reported count is the
   * module's own arithmetic about itself; this is the independent statement, and
   * a no-op mutation should fail on THIS rather than on a counter. The first
   * ordering put the count check above and a no-op died on "0 dropped" without
   * the geometry ever being consulted.
   */
  const after = pathPoints(await pageZeroContent(r.bytes));
  assert.equal(after.inside, 0, `${after.inside} path points still sit under the mark`);

  assert.ok((r.pages[0]?.counts?.subpathsDropped ?? 0) > 100, `expected many filled subpaths dropped, got ${r.pages[0]?.counts?.subpathsDropped}`);

  /*
   * ⚠⚠ THE CONTROL, and on a drawing this dense it is the assertion that
   * matters. "No ink under the mark" is satisfied completely by deleting the
   * sheet — 400,000 points would vanish and nothing else here would notice.
   */
  assert.ok(
    after.total > before.total * 0.9,
    `THE CONTROL FAILED — ${before.total} points before, ${after.total} after; the redaction took the drawing with it`,
  );
});
