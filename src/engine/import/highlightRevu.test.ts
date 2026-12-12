import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { PDFDocument, PDFDict, PDFName } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { enrichAnnot, readAnnotDicts } from "./annotDicts.ts";
import { markupsFromAnnots, type RawAnnot } from "./pdfAnnotImport.ts";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { hasWash } from "../render/MarkupRenderer.ts";
import type { Markup } from "../scene/markup.ts";
import { fixtureAbsent, BB_TOOLS } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent. */
const NO_FIX = fixtureAbsent(BB_TOOLS);

/**
 * **Revu's Highlight TOOL — and why it is not a `/Highlight` annotation.**
 *
 * ⚠⚠ Revu writes a highlight as **`/Ink`** with **`/BS /W 12`** and
 * **`/BM /Multiply`**: a fat freehand marker stroke that multiplies against the
 * sheet. We imported the geometry and the 12 pt width and **dropped the blend**,
 * so a consultant's highlight arrived as an OPAQUE yellow band **over the words
 * it was meant to mark** — the same defect the wash layer was built to fix for
 * our own highlight, arriving through the import instead.
 *
 * ⚠ The coverage matrix recorded this as *"geometry survives, the blend does
 * not"* and left it: it was one of six tools with no Revu-authored evidence at
 * the time. `BB_tools.pdf` is that evidence.
 *
 * ⚠ It stays a `pen`, deliberately. Revu's highlight is FREEHAND and ours is a
 * box — importing it as our `highlight` type would square off a marker stroke.
 * The blend is a style property (`MarkupStyle.blend`), not a type.
 */

async function importAll(path: string): Promise<Markup[]> {
  const b = new Uint8Array(readFileSync(path));
  const dicts = await readAnnotDicts(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)
    .catch(() => new Map());
  const doc = await pdfjs.getDocument({ data: b.slice() }).promise;
  const out: Markup[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const view = page.view as number[];
    const raw = (await page.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
    const en = raw.map((a) => {
      const d = a.id ? dicts.get(a.id) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en, p - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `p${p}m${n++}`,
      layerId: null,
    });
    out.push(...markups);
  }
  await doc.loadingTask.destroy();
  return out;
}

const highlights = (ms: Markup[]) =>
  ms.filter((m) => /highlight/i.test((m as { subject?: string }).subject ?? ""));

test("⚠⚠ Revu's Highlight keeps its MULTIPLY blend — it used to import opaque", { skip: NO_FIX }, async () => {
  const ms = await importAll(BB_TOOLS);
  const hs = highlights(ms);
  assert.ok(hs.length >= 2, `found ${hs.length} Revu highlights — the fixture is not what this test measures`);
  for (const h of hs) {
    const m = h as unknown as { type: string; blend?: string; strokeWidth: number };
    // ⚠ A `pen`, not our `highlight`: Revu's is freehand and ours is a box.
    assert.equal(m.type, "pen", "Revu's freehand highlight was squared off into a box");
    assert.equal(m.blend, "multiply", "the /BM blend was dropped — the highlight will hide the words it marks");
    // The marker WIDTH is what makes it read as a highlighter rather than a pen.
    assert.equal(m.strokeWidth, 12, `stroke width ${m.strokeWidth} — Revu writes /BS /W 12 for its Highlight tool`);
  }
});

test("⚠⚠ …and it lands on the WASH layer, or multiply degenerates to opaque", { skip: NO_FIX }, async () => {
  /**
   * ⚠ The blend alone is not enough. On the screen's markup layer the
   * destination is TRANSPARENT, and multiply against nothing is source-over —
   * which is exactly how our own highlight came out flatly opaque before
   * `CanvasStack` grew a wash layer. `hasWash` is what routes it.
   */
  const hs = highlights(await importAll(BB_TOOLS));
  for (const h of hs) assert.equal(hasWash(h), true, "a multiply markup that is not on the wash layer paints opaque");
  // ⚠ Control: something with no blend must NOT be routed there, or every
  // markup lands on a layer that composites against the page.
  const plain = (await importAll(BB_TOOLS)).find((m) => !(m as { blend?: string }).blend && m.type !== "highlight");
  assert.ok(plain, "no unblended markup in the fixture — the control is vacuous");
  assert.equal(hasWash(plain!), false, `${plain!.type} was routed to the wash layer with no blend`);
});

test("⚠⚠ the blend survives OUR OWN save, as the standard /BM Revu reads", { skip: NO_FIX }, async () => {
  /**
   * ⚠ Written as `/BM`, not an `/Amed*` key: a Revu highlight we import and save
   * back must still be a multiply marker TO REVU. A private key would make it
   * opaque on the way out exactly as the missing read made it opaque coming in.
   */
  const h = highlights(await importAll(BB_TOOLS))[0];
  assert.ok(h, "no highlight to round-trip");

  const base = await PDFDocument.create();
  base.addPage([612, 792]);
  const blank = await base.save();
  const out = await exportAnnotatedPdf(
    blank.buffer.slice(blank.byteOffset, blank.byteOffset + blank.byteLength) as ArrayBuffer,
    [{ ...h, page: 0 } as Markup], { markupOutput: "annotations" },
  );

  const written = await PDFDocument.load(out);
  const a = written.getPages()[0].node.Annots()!.lookup(0, PDFDict)!;
  assert.equal(String(a.lookup(PDFName.of("BM"))), "/Multiply", "we wrote no /BM — Revu will read it back opaque");

  const tmp = `${process.env.TMPDIR ?? "/tmp"}/amed-highlight-${process.pid}.pdf`;
  writeFileSync(tmp, out);
  const back = await importAll(tmp);
  assert.equal((back[0] as unknown as { blend?: string })?.blend, "multiply", "our own save lost the blend");
});

/* ── the BAKE, which had no blend at all ─────────────────────────────────── */

/**
 * ⚠⚠ **`exportPdf.ts` said "pdf-lib has no multiply blend" IN A COMMENT, and it
 * was false.** `BlendMode.Multiply` is on every pdf-lib draw option. The claim
 * was doing real work: the canvas multiplies — that is what `CanvasStack`'s wash
 * layer is FOR — while the content bake laid flat alpha, so **a highlight at
 * `fillOpacity: 1` showed the text through on screen and hid it completely in
 * the saved file.**
 *
 * ⚠ Not only Revu's: OUR OWN `highlight` type had the same gap, which is what
 * made this a parity fix rather than an import fix. The screen is the reference
 * — it is what the drafter drew against — and the file was the one disagreeing.
 *
 * ⚠ Found by RENDERING the flattened output. Every test was green.
 */
async function bakedGraphicsStates(ms: Markup[]): Promise<string[]> {
  const base = await PDFDocument.create();
  base.addPage([612, 792]);
  const blank = await base.save();
  const out = await exportAnnotatedPdf(
    blank.buffer.slice(blank.byteOffset, blank.byteOffset + blank.byteLength) as ArrayBuffer,
    ms, { markupOutput: "content" },
  );
  const doc = await PDFDocument.load(out);
  const res = doc.getPages()[0].node.Resources() as PDFDict | undefined;
  const ref = res?.get(PDFName.of("ExtGState"));
  const eg = ref ? doc.context.lookup(ref) : undefined;
  if (!(eg instanceof PDFDict)) return [];
  return [...eg.entries()].map(([, v]) => String(doc.context.lookup(v)).replace(/\s+/g, " "));
}

const PEN = {
  page: 0, layerId: null, type: "pen", subject: "Highlight",
  strokeColor: "#ffff00", strokeWidth: 26, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid", author: "t", createdAt: 0,
  points: [{ x: 95, y: 712 }, { x: 390, y: 712 }],
};

test("⚠⚠ a blended markup bakes an ExtGState with /BM /Multiply", async () => {
  const states = await bakedGraphicsStates([{ ...PEN, id: "h", blend: "multiply" } as unknown as Markup]);
  assert.ok(
    states.some((s) => s.includes("/BM /Multiply")),
    `no multiply blend reached the content stream: ${states.join(" | ") || "(no ExtGState at all)"}`,
  );
});

test("⚠ …and an UNBLENDED one does not — the control", async () => {
  // Without this, "some ExtGState mentions Multiply" would pass on a bake that
  // blended everything, which is a different defect wearing the same green tick.
  const states = await bakedGraphicsStates([{ ...PEN, id: "h" } as unknown as Markup]);
  assert.ok(
    !states.some((s) => s.includes("/BM")),
    `an unblended markup baked a blend anyway: ${states.join(" | ")}`,
  );
});

test("⚠⚠ OUR OWN highlight bakes multiply too — it used to hide the text it marked", async () => {
  /**
   * ⚠ At `fillOpacity: 1` the old bake was an opaque yellow box. The canvas has
   * always multiplied, so this is the screen/file divergence family, and the
   * file was the side that was wrong.
   */
  const hl = {
    page: 0, layerId: null, id: "hl", type: "highlight", subject: "Highlight",
    x: 92, y: 530, width: 300, height: 34, noStroke: true,
    strokeColor: "#ffff00", strokeWidth: 1, strokeOpacity: 1,
    fillColor: "#ffff00", fillOpacity: 1, lineStyle: "solid", author: "t", createdAt: 0,
  } as unknown as Markup;
  const states = await bakedGraphicsStates([hl]);
  assert.ok(
    states.some((s) => s.includes("/BM /Multiply")),
    `our own highlight bakes no blend: ${states.join(" | ") || "(no ExtGState at all)"}`,
  );
});
