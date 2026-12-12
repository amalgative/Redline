/**
 * PROBE — does `<appearance>` appear on anything but `<stamp>`?
 *
 * ⚠⚠ **This settles `docs/XFDF_CONFORMANCE.md` R2, which is currently blocked
 * on a question nobody here can answer.** R2 says "every markup exports an
 * `<appearance>` AP stream", and four out-of-spec resolutions end "…render via
 * AP". Secondary sources put `<appearance>` under `<stamp>` ONLY. If they are
 * right, R2 is not achievable for our Tier A types and those four resolutions
 * rest on a mechanism that does not exist for the element they name.
 *
 * ⚠ **Why this probe and not a hand-written test file.** The obvious move is to
 * write a `<square>` with an `<appearance>` and open it in Revu. But the
 * encoding is exactly what is uncertain — so a square that renders plain would
 * not distinguish "the element is not allowed there" from "I encoded it wrong",
 * and the wrong conclusion is the expensive one. Reading what **Revu itself
 * writes** has no such ambiguity: whatever it emits is by definition what the
 * format supports and what its own importer accepts.
 *
 * ## How to run it
 *
 * 1. In Revu, open any drawing with markups on it — a rectangle, a cloud, a
 *    measurement, a stamp. The more types the better.
 * 2. File ▸ Export ▸ Markups to XFDF (or Markup List ▸ export). Save anywhere.
 * 3. `node tools/xfdf-probe/analyze.mjs <that file>.xfdf`
 *
 * Acrobat's XFDF export works the same way and is worth doing too — if the two
 * disagree, that is itself the answer about what is safe to rely on.
 *
 * ## What the answer means
 *
 * - `<appearance>` on `<square>` / `<polyline>` / `<freetext>` → **R2 is
 *   achievable as written.** Proceed, and the remaining question is only the
 *   engineering one recorded in the conformance doc (reusing
 *   `pdfAnnots.ts`'s builder means a throwaway `PDFDocument` per export).
 * - `<appearance>` on `<stamp>` only → **R2 must be rewritten.** Tier C
 *   (count / symbol / flag / redaction) can still have real artwork, which is a
 *   genuine win. Tier A cannot, and does not need it: those ARE standard
 *   annotation types, so a conforming reader draws them from their own
 *   semantics. The four resolutions that say "render via AP" need a different
 *   sentence.
 * - No `<appearance>` anywhere → inconclusive. Revu may simply not export
 *   appearances by default; check its export dialog for an option before
 *   concluding anything.
 *
 * ⚠ This is a PROBE, not a test. It reads a file the owner supplies and prints
 * what it finds; nothing here runs in `npm test` — `npm test` only collects
 * `src/**\/*.test.ts`. That is precisely why the scanner **self-tests on every
 * run** against known-answer inputs (see `SELF_TEST`) and refuses to print a
 * verdict if any of them fail. A probe whose answer will be used to rewrite a
 * spec rule has to be able to show its own working; an unguarded scanner bug
 * here would arrive looking exactly like a finding.
 */
import { readFileSync } from "node:fs";

/**
 * Element name → how many carry a direct `<appearance>` child.
 *
 * ⚠ Counted by walking tags rather than with one regex per element: an
 * `<appearance>` can sit anywhere inside an annotation's subtree, and a regex
 * anchored on `<square[^>]*>[\s\S]*?<appearance` would happily match across a
 * whole document and report every element as carrying one. That is the
 * false-positive this file exists to avoid producing — `SELF_TEST` case 2 is
 * exactly that document, and pins the answer at "stamp only".
 */
export function scan(src) {
  const counts = new Map();
  const withAp = new Map();
  const stack = [];
  const tag = /<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/g;
  let m;
  while ((m = tag.exec(src))) {
    const [, close, name, attrs, selfClose] = m;
    if (close) {
      stack.pop();
      continue;
    }
    // `<square rect="…"/>` and the sloppier `<square rect="…" />` both close
    // themselves; neither may push a frame the document will never pop.
    const empty = selfClose === "/" || attrs.trimEnd().endsWith("/");
    if (name === "appearance") {
      // The nearest enclosing element is the one that owns it.
      const owner = stack[stack.length - 1];
      if (owner) withAp.set(owner, (withAp.get(owner) ?? 0) + 1);
      if (!empty) {
        // ⚠ SKIP the payload rather than walk it. An appearance carries an
        // encoded PDF stream; if any byte of it looks like `<x…>` the walker
        // would push a frame nothing closes and every element after it would be
        // attributed to the wrong parent. Nothing inside is of interest anyway.
        const end = src.indexOf("</appearance>", tag.lastIndex);
        if (end !== -1) tag.lastIndex = end + "</appearance>".length;
      }
      continue;
    }
    counts.set(name, (counts.get(name) ?? 0) + 1);
    if (!empty) stack.push(name);
  }
  return { counts, withAp };
}

const ANNOTS = new Set([
  "square", "circle", "line", "polyline", "polygon", "ink", "freetext",
  "text", "stamp", "highlight", "underline", "strikeout", "squiggly", "caret",
  "fileattachment", "sound", "movie", "widget", "screen", "printermark",
  "trapnet", "watermark", "redact",
]);

/** Annotation elements carrying a direct `<appearance>`, sorted. */
export function carriers(src) {
  return [...scan(src).withAp.keys()].filter((k) => ANNOTS.has(k)).sort();
}

/* ── self-test ────────────────────────────────────────────────────────────────
 *
 * ⚠⚠ Known-answer inputs, run before any real file is reported on. Each case
 * is a way the scanner could be wrong while still printing a confident verdict.
 */
const SELF_TEST = [
  {
    why: "the plain positive — a direct child is attributed to its own element",
    xml: `<annots><square rect="1,2,3,4"><appearance>QQ==</appearance></square></annots>`,
    want: ["square"],
  },
  {
    why: "⚠ THE REGEX TRAP — an appearance LATER in the document is not the square's",
    xml: `<annots><square rect="1,2,3,4"/><stamp><appearance>QQ==</appearance></stamp></annots>`,
    want: ["stamp"],
  },
  {
    why: "a self-closing <appearance/> must not pop its owner and shift everything after it",
    xml: `<annots><square><appearance/></square><circle/><stamp/></annots>`,
    want: ["square"],
  },
  {
    why: "an appearance nested DEEPER belongs to its immediate parent, not the annotation",
    xml: `<annots><square><resources><appearance>QQ==</appearance></resources></square></annots>`,
    want: [],
  },
  {
    why: "⚠ a payload containing angle brackets must not derail the walk",
    xml: `<annots><stamp><appearance>&lt;&lt; /Type /XObject &gt;&gt; <q x="1"></appearance></stamp><square/><circle><appearance/></circle></annots>`,
    want: ["circle", "stamp"],
  },
  {
    why: "the honest negative — no appearances means no carriers, not an empty parse",
    xml: `<annots><square rect="1,2,3,4"/><polyline/></annots>`,
    want: [],
  },
];

function selfTest() {
  const failed = [];
  for (const c of SELF_TEST) {
    const got = carriers(c.xml);
    if (JSON.stringify(got) !== JSON.stringify(c.want)) {
      failed.push(`  ✗ ${c.why}\n      want [${c.want}] got [${got}]`);
    }
  }
  // …and the negative case must not be passing because the parse saw nothing.
  const { counts } = scan(SELF_TEST[5].xml);
  if (counts.get("square") !== 1 || counts.get("polyline") !== 1) {
    failed.push("  ✗ the scanner found no annotation elements at all — every case above is vacuous");
  }
  return failed;
}

const failures = selfTest();
if (failures.length) {
  console.error("⚠⚠ THE SCANNER FAILED ITS OWN KNOWN-ANSWER CASES. No verdict printed.\n");
  console.error(failures.join("\n"));
  console.error("\nFix tools/xfdf-probe/analyze.mjs before trusting anything it says about R2.");
  process.exit(3);
}

const path = process.argv[2];
if (path === "--self-test") {
  console.log(`✅ scanner self-test: ${SELF_TEST.length}/${SELF_TEST.length} known-answer cases pass`);
  process.exit(0);
}
if (!path) {
  console.error("usage: node tools/xfdf-probe/analyze.mjs <file.xfdf>");
  console.error("       node tools/xfdf-probe/analyze.mjs --self-test");
  console.error("       (export markups from Revu or Acrobat first — see this file's header)");
  process.exit(2);
}

const xml = readFileSync(path, "utf8");
const { counts, withAp } = scan(xml);

console.log(`\n=== ${path}`);
console.log(`(scanner self-test: ${SELF_TEST.length}/${SELF_TEST.length} known-answer cases pass)\n`);
const annotRows = [...counts].filter(([n]) => ANNOTS.has(n)).sort();
if (!annotRows.length) {
  console.log("No annotation elements found. Is this an XFDF markup export?");
  process.exit(1);
}
console.log("element        count   with <appearance>");
for (const [name, n] of annotRows) {
  console.log(`${name.padEnd(14)} ${String(n).padStart(5)}   ${String(withAp.get(name) ?? 0).padStart(5)}`);
}

const found = [...withAp.keys()].filter((k) => ANNOTS.has(k)).sort();
console.log("");
if (!found.length) {
  console.log("⚠ NO <appearance> anywhere — INCONCLUSIVE.");
  console.log("  Check the exporter's options; it may not emit appearances by default.");
} else if (found.length === 1 && found[0] === "stamp") {
  console.log("⚠⚠ <appearance> ONLY on <stamp>.");
  console.log("  R2 must be rewritten: Tier A cannot carry an AP, and does not need one —");
  console.log("  those are standard types a conforming reader draws from its own semantics.");
  console.log("  Tier C (count/symbol/flag/redaction) CAN, and that is a real win.");
} else {
  console.log(`✅ <appearance> on: ${found.join(", ")}`);
  console.log("  R2 is achievable as written. What remains is the engineering note in");
  console.log("  docs/XFDF_CONFORMANCE.md — reusing pdfAnnots.ts's builder needs a");
  console.log("  throwaway PDFDocument per export, which makes exportXfdf async.");
}

/* ── the encoding, if there is one to look at ─────────────────────────────── */

const first = /<appearance([^>]*)>([\s\S]{0,80})/.exec(xml);
if (first) {
  // ⚠ Cut at the closing tag. Without this a short payload runs straight into
  // the NEXT element and the preview shows a sibling annotation as if it were
  // part of the encoding — misleading in exactly the place you are squinting.
  const payload = first[2].split("</appearance>")[0].trim();
  console.log(`\nfirst <appearance> attributes: ${first[1].trim() || "(none)"}`);
  console.log(`payload starts: ${JSON.stringify(payload.slice(0, 60))}`);
  console.log("⚠ Compare against what pdfAnnots.ts's buildAppearance produces before");
  console.log("  assuming the payload is a bare stream — it may be a whole XObject.");
}
