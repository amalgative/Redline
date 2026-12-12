import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument, PDFName, PDFArray, PDFRef, type PDFDict } from "pdf-lib";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { readAnnotDicts } from "../import/annotDicts.ts";
import type { Markup, MarkupType } from "../scene/markup.ts";

/**
 * `/NM` is the ONLY thing that stops a re-open duplicating our own markups.
 *
 * On open, `App.tsx`'s `importPdfAnnotations` reads the PDF's annotations as
 * editable markups and filters them with `if (!known.has(m.id))`, where `known`
 * is the id set from the embedded `amalgative-markups.json`. The id it compares
 * against comes from `/NM` (`annotDicts.readAnnotDicts` → `d.nm`). So an
 * annotation we wrote whose `/NM` is missing is not recognised as ours: it is
 * imported a second time and inserted ON TOP of the markup it duplicates.
 *
 * ⚠⚠ **This is not hypothetical, and it is not the export path's fault.**
 * Measured 2026-07-30 on `amalgative-all-tools-annotations.pdf` at the workspace
 * root: **13 of its 20 annotations carry no `/NM` at all**, and re-opening it
 * inserts **10 duplicate markups**. The cause is that the file had been re-saved
 * by **macOS Preview** (`/Producer (… Quartz PDFContext, AppendMode 1.1)`) —
 * Preview rewrites the annotation types it can edit and drops `/NM` and `/CA`
 * when it does. Extracting the file's FIRST revision (the bytes our own exporter
 * wrote, still present because Preview appended incrementally) shows `/NM` on
 * **20 of 20** and **zero** duplicates on re-import.
 *
 * So there are two separate facts, and only the first is testable here:
 *   1. **Our writer must put `/NM` on every annotation it writes.** That is this
 *      file. It is a cheap guard on a key whose absence is silent — nothing
 *      throws, the markup simply appears twice.
 *   2. A third-party editor CAN destroy it, and we currently have no fallback.
 *      That needs a dedupe design decision (geometry? `/Subj`?) and is recorded
 *      as an open question in `HANDOFF.md` rather than guessed at here — getting
 *      it wrong swallows a reviewer's genuinely-new annotation, which is worse
 *      than a duplicate.
 *
 * ⚠ The oracle is **pdf-lib**, not the reader that consumes `/NM` in production
 * (`readAnnotDicts`, hand-rolled). Reading the key back with the same code that
 * is supposed to find it would pass on a file where neither works.
 */

const ALL_TYPES: MarkupType[] = [
  "arc", "area", "arrow", "callout", "count", "ellipse", "flag", "highlight",
  "image", "legend", "length", "lengthdim", "line", "note", "pen", "polygon",
  "polylength", "polyline", "rectangle", "redaction", "symbol", "text",
];

/** A minimally-shaped markup of the given type, with a distinguishable id. */
function stub(type: MarkupType): Markup {
  return {
    id: `id-${type}`, page: 0, layerId: null, type,
    x: 40, y: 40, width: 120, height: 60,
    x1: 40, y1: 40, x2: 160, y2: 100, mx: 100, my: 70,
    cx: 100, cy: 70, rx: 50, ry: 25, angle: 0,
    points: [{ x: 40, y: 40 }, { x: 160, y: 40 }, { x: 100, y: 140 }],
    content: "hello", leaders: [], fontSize: 10, lineHeight: 1.2,
    textColor: "#000000", symbolId: "north-arrow",
    strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "test", createdAt: 0, subject: type,
  } as unknown as Markup;
}

async function blankPage(): Promise<ArrayBuffer> {
  const src = await PDFDocument.create();
  src.addPage([600, 400]);
  const sb = await src.save();
  return sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.byteLength) as ArrayBuffer;
}

/** Export `ms` as real annotations and return the written dicts, via pdf-lib. */
async function writtenAnnots(ms: Markup[]): Promise<{ subtype: string; nm: string | null }[]> {
  const out = await exportAnnotatedPdf(await blankPage(), ms, { markupOutput: "annotations" });
  const doc = await PDFDocument.load(out.slice());
  const page = doc.getPage(0);
  const raw = page.node.get(PDFName.of("Annots"));
  if (!raw) return [];
  const arr = (raw instanceof PDFRef ? doc.context.lookup(raw) : raw) as PDFArray;
  const res: { subtype: string; nm: string | null }[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const r = arr.get(i);
    const d = (r instanceof PDFRef ? doc.context.lookup(r) : r) as PDFDict;
    const nm = d.get(PDFName.of("NM"));
    // PDFString#toString() renders as "(value)"; take the inside.
    const s = nm ? nm.toString().replace(/^\((.*)\)$/s, "$1") : null;
    res.push({ subtype: String(d.get(PDFName.of("Subtype"))), nm: s });
  }
  return res;
}

test("⚠ the type list here matches the union — or this sweep tests a stale set", () => {
  // A source read, deliberately: a type added to `markup.ts` and not here would
  // silently stop being covered, which is how `markupBounds` and `markupPatch`
  // both grew a hole.
  const src = readFileSync(fileURLToPath(new URL("../scene/markup.ts", import.meta.url)), "utf8");
  const union = src.slice(src.indexOf("export type Markup ="), src.indexOf("export type MarkupType"));
  const names = [...union.matchAll(/\|\s*([A-Za-z]+)Markup/g)].map((m) => m[1].toLowerCase());
  assert.equal(names.length, ALL_TYPES.length, `union has ${names.length}, ALL_TYPES has ${ALL_TYPES.length}`);
  for (const n of names) assert.ok(ALL_TYPES.includes(n as MarkupType), `${n} missing from ALL_TYPES`);
});

test("⚠⚠ every annotation we write carries /NM, for every markup type", async () => {
  const missing: string[] = [];
  const wrong: string[] = [];
  let written = 0;
  for (const type of ALL_TYPES) {
    const m = stub(type);
    for (const a of await writtenAnnots([m])) {
      written++;
      if (a.nm == null) missing.push(`${type} (${a.subtype})`);
      else if (a.nm !== m.id) wrong.push(`${type}: /NM=${a.nm} but id=${m.id}`);
    }
  }
  assert.equal(missing.length, 0, `annotations written with NO /NM: ${missing.join(", ")}`);
  assert.equal(wrong.length, 0, `/NM does not match the markup id: ${wrong.join(", ")}`);
  // A floor, not an equality: if a type stops being written as an annotation at
  // all, the sweep above goes vacuous for it and this is what notices.
  assert.ok(written >= ALL_TYPES.length, `only ${written} annotations written for ${ALL_TYPES.length} types`);
});

test("⚠⚠ …and the reader that production dedupes with finds the SAME id back", async () => {
  // The end-to-end claim, through the real hand-rolled dictionary reader rather
  // than through pdf-lib: `readAnnotDicts` is what `importPdfAnnotations` uses,
  // so this is the pairing that actually prevents a duplicate.
  const ms = ALL_TYPES.map(stub);
  const out = await exportAnnotatedPdf(await blankPage(), ms, { markupOutput: "annotations" });
  const ab = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const found = new Set([...dicts.values()].map((d) => d.nm).filter(Boolean));
  const ids = new Set(ms.map((m) => m.id));
  const unrecognised = [...ids].filter((id) => !found.has(id));
  assert.equal(
    unrecognised.length, 0,
    `these markups would be re-imported as DUPLICATES on the next open: ${unrecognised.join(", ")}`,
  );
});
