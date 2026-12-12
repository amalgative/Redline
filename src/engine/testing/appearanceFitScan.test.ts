import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import { FIXTURE_DIR, missingFixtures } from "./fixtures.ts";

/**
 * `tools/fixture-scan/appearance-fit.mjs` — the tool that decides whether a
 * candidate PDF is the file `docs/REDACTION_FIXTURES_WANTED.md` item 4 asks for.
 *
 * ⚠⚠⚠ **THIS TEST EXISTS BECAUSE THE TOOL WAS WRONG THE FIRST TIME, IN THE
 * DIRECTION THAT WASTES SOMEBODY'S AFTERNOON.** It tested a skew as
 * `|b| > 0 && |c| > 0`, which is true of ANY rotation — so it reported
 * `FHES_Bid_Set_Drawings.pdf` as the file we are asking for, when the ask's own
 * census records those twelve streams as 90° ROTATIONS and warns that a quarter
 * turn is exactly where this codebase's errors have cancelled before. A scanner
 * that says "found it" about a file that proves nothing is worse than no
 * scanner.
 *
 * ⚠ The five cases below are the discrimination, not coverage: three must be
 * FOUND and two must be REFUSED, and it is the refusals that carry the meaning.
 */

const TOOL = join("tools", "fixture-scan", "appearance-fit.mjs");

async function annotPdf(rect: number[], bbox: number[], m: number[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const ctx = doc.context;
  const st = ctx.stream("0 0 1 rg 10 10 30 30 re f\n", {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Form"),
    BBox: ctx.obj(bbox),
    Matrix: ctx.obj(m),
    Resources: ctx.obj({}),
  });
  page.node.set(
    PDFName.of("Annots"),
    ctx.obj([
      ctx.register(
        ctx.obj({
          Type: PDFName.of("Annot"),
          Subtype: PDFName.of("Square"),
          Rect: ctx.obj(rect),
          F: PDFNumber.of(4),
          AP: ctx.obj({ N: ctx.register(st) }),
        }),
      ),
    ]),
  );
  return doc.save();
}

/** Run the tool on one file. ⚠ Exit 0 = useful, 1 = not, 2 = setup failure. */
function scan(path: string): { code: number; out: string } {
  try {
    const out = execFileSync("node", [TOOL, path], { encoding: "utf8" });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string };
    return { code: err.status ?? -1, out: err.stdout ?? "" };
  }
}

const SQUARE = [50, 50, 150, 150];
const BOX = [0, 0, 100, 100];
const CASES = [
  { name: "a non-square FIT — /Rect twice as wide as the BBox", rect: [50, 50, 250, 150], bbox: BOX, m: [1, 0, 0, 1, 0, 0], useful: true },
  { name: "a SKEWED /Matrix", rect: SQUARE, bbox: BOX, m: [1, 0, 0.5, 1, 0, 0], useful: true },
  { name: "an OBLIQUE rotation", rect: SQUARE, bbox: BOX, m: [Math.cos(0.4), Math.sin(0.4), -Math.sin(0.4), Math.cos(0.4), 0, 0], useful: true },
  /*
   * ⚠⚠⚠ **TWO CASES THAT TRIP EXACTLY ONE SIGNAL EACH, AND THEY ARE WHY THE
   * OTHERS ARE NOT ENOUGH.** Every case above fires two or three flags at once —
   * a rotated square also has a fit scale, a doubled /Rect is also anisotropic —
   * so a mutant that removes ONE signal is still caught by the others and
   * survives. Measured: deleting the oblique-rotation test, and deleting the fit
   * scale test, both survived until these two existed.
   */
  {
    name: "ONLY an oblique rotation — /Rect sized to the rotated bounds, so the fit is 1:1",
    rect: [0, 0, 131.0479, 131.0479], bbox: BOX,
    m: [Math.cos(0.4), Math.sin(0.4), -Math.sin(0.4), Math.cos(0.4), 0, 0], useful: true,
  },
  {
    name: "ONLY an isotropic fit scale — /Rect twice the BBox in BOTH axes",
    rect: [0, 0, 200, 200], bbox: BOX, m: [1, 0, 0, 1, 0, 0], useful: true,
  },

  /* ⚠⚠ The two that must be REFUSED. */
  { name: "⚠⚠ a QUARTER TURN — where fitting the corners and fitting their bounds AGREE", rect: SQUARE, bbox: BOX, m: [0, -1, 1, 0, 0, 0], useful: false },
  { name: "⚠⚠ an identity — what every appearance stream in this repo already is", rect: SQUARE, bbox: BOX, m: [1, 0, 0, 1, 0, 0], useful: false },
] as const;

test("⚠⚠⚠ the item-4 scanner finds what would exercise the fitting, and REFUSES what would not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "amed-apfit-"));
  try {
    for (const c of CASES) {
      const path = join(dir, `${c.name.replace(/\W+/g, "-").slice(0, 40)}.pdf`);
      writeFileSync(path, await annotPdf([...c.rect], [...c.bbox], [...c.m]));
      const { code, out } = scan(path);
      assert.equal(
        code,
        c.useful ? 0 : 1,
        `${c.name}: expected ${c.useful ? "USEFUL" : "not useful"}, tool said ${code}\n${out}`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * ⚠⚠ The anti-vacuity floor. Every assertion above is about a GENERATED file; if
 * the tool could not read a real one it would report 0 streams and every
 * "not useful" verdict would be true for the wrong reason.
 */
/* ⚠ Its 392 is a census of the WHOLE fixture set, so any absent member makes the
   floor fail for the wrong reason — it FAILED in CI and on this Mac before
   2026-09-14. Skipped then, naming what is missing. And it reads FIXTURE_DIR, so
   AMED_FIXTURES is honoured like everywhere else; it hardcoded "fixtures". */
const missing = missingFixtures();
const NO_FIXTURE_SET = missing.length
  ? `${missing.length} fixture(s) absent (${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ", …" : ""}) — the census needs the whole set`
  : undefined;

test("⚠⚠ the scanner actually reads this repo's own fixtures — 0 useful is a MEASUREMENT", { skip: NO_FIXTURE_SET }, () => {
  const { code, out } = scan(FIXTURE_DIR);
  assert.equal(code, 1, `expected "nothing useful here", got ${code}\n${out}`);
  const m = out.match(/(\d+) appearance stream\(s\) examined/);
  assert.ok(m, `the tool printed no census:\n${out}`);
  assert.ok(
    Number(m[1]) > 300,
    `only ${m?.[1]} appearance streams examined — the ask's census says 392, so the scanner is not reading them`,
  );
});
