import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { enrichAnnot, readAnnotDicts } from "../import/annotDicts.ts";
import { calloutBorderOff, markupsFromAnnots, type RawAnnot } from "../import/pdfAnnotImport.ts";
import { EMPTY_DOC_FLAGS } from "../flags/flags.ts";
import type { CalloutMarkup, Markup, RectangleMarkup } from "../scene/markup.ts";

/**
 * A CALLOUT'S LEADER THROUGH THE CONSULTANT ROUND TRIP — out as PDF annotations, back in.
 *
 * ⛔⛔ Two things about the leader had no home in the file, and both were recorded as
 * "deliberate gaps" rather than fixed (`calloutBorderWidth.test.ts`, 2026-09-28;
 * `HANDOFF.md`, 0.7.4: *"Found beside it and NOT fixed"*):
 *
 * 1. **Its COLOUR.** `leaderColor` is independent of the box outline, and absent means
 *    "use the outline's". No annotation key carried it, so a leader drawn deliberately in
 *    another colour came back matching the box — a silent RE-COLOURING, exactly what
 *    `xfdf.ts` says of the same field on the XFDF path, which has carried it since August.
 * 2. **Its WIDTH, when the outline is off.** `/BS /W` describes the box, and a box with its
 *    outline off writes 0 — so the width the LEADER is drawn at was not in the file, and
 *    came back as the model default, 2. The XFDF path was fixed for 0.7.4 (`0795bee1`).
 *
 * Both ride as private `/Amed*` keys now, the device every other model field without a
 * standard home uses. ⚠ A FOREIGN file has neither key and must read exactly as before:
 * that is the control in each test, and it is what the fallback (2, the outline's colour)
 * is for.
 *
 * ⚠ What this does NOT cover: a third-party editor that rewrites the annotation and drops
 * unknown keys returns the leader to the outline's colour and to width 2. Nothing in a
 * standard FreeText can carry either.
 */

const CALLOUT = {
  id: "c", page: 0, layerId: null, author: "t", createdAt: 0, subject: "Callout",
  type: "callout",
  strokeColor: "#ff0000", strokeWidth: 3, strokeOpacity: 1,
  leaderEnd: "none",
  fillColor: "#00ff00", fillOpacity: 1,
  lineStyle: "solid", dashScale: 1, noStroke: false,
  x: 150, y: 200, width: 160, height: 60,
  content: "", fontFamily: "Helvetica", fontSize: 12, textColor: "#111111",
  bold: false, italic: false, underline: false, align: "center", lineHeight: 1.2,
  leaders: [[{ page: 0, x: 40, y: 80 }]],
} as unknown as CalloutMarkup;

async function exported(m: Markup): Promise<Uint8Array> {
  const src = await PDFDocument.create();
  src.addPage([400, 400]);
  const sb = await src.save();
  const blank = sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.byteLength) as ArrayBuffer;
  return exportAnnotatedPdf(blank, [m], {
    flags: EMPTY_DOC_FLAGS, links: { places: [], hyperlinks: [] }, spaces: { spaces: [] }, markupOutput: "annotations",
  });
}

/** Re-import through the app's own pipeline. `strip` removes keys first, as a foreign editor would. */
async function reimport(bytes: Uint8Array, strip: string[] = []): Promise<Markup[]> {
  let data = bytes;
  if (strip.length) {
    const doc = await PDFDocument.load(bytes);
    let removed = 0;
    for (const page of doc.getPages()) {
      for (const a of page.node.Annots()?.asArray() ?? []) {
        const d = doc.context.lookup(a) as unknown as { delete(k: unknown): void; has(k: unknown): boolean };
        for (const k of strip) {
          const name = PDFName.of(k);
          if (d.has(name)) { d.delete(name); removed++; }
        }
      }
    }
    // ⚠ The control on the strip itself: a key that was never written cannot be "removed",
    // and a test that stripped nothing would pass for the wrong reason.
    assert.ok(removed > 0, `the strip removed nothing — ${strip.join(", ")} was not in the file`);
    data = await doc.save();
  }
  const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: data.slice() }).promise;
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const page = await doc.getPage(1);
  const raw = await page.getAnnotations({ intent: "display" });
  const view = page.view as number[];
  const annots = raw.map((a: Record<string, unknown>) => enrichAnnot(a, a.id ? dicts.get(a.id as string) : undefined));
  let n = 0;
  const { markups } = markupsFromAnnots(annots as never, 0, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => `m${n++}`,
    layerId: null,
  });
  await doc.loadingTask.destroy();
  return markups;
}

const one = async (m: Markup, strip: string[] = []) => {
  const back = await reimport(await exported(m), strip);
  assert.equal(back.length, 1, `one markup re-imported (${back.length})`);
  assert.equal(back[0].type, m.type);
  return back[0];
};

test("⛔⛔ a leader drawn in its OWN colour keeps it through a PDF round trip", async () => {
  const back = (await one({ ...CALLOUT, leaderColor: "#0000ff" } as Markup)) as CalloutMarkup;
  assert.equal(back.leaderColor, "#0000ff", "the leader's colour");
  assert.equal(back.strokeColor, "#ff0000", "…and the outline kept ITS colour — they are two fields");
});

test("⚠ a leader with no colour of its own stays that way — absent is 'use the outline's'", async () => {
  const back = (await one(CALLOUT as Markup)) as CalloutMarkup;
  // ⚠ Absent must stay absent: writing the outline's colour in would freeze the leader, so
  // recolouring the box afterwards would leave the leader behind.
  assert.equal(back.leaderColor, undefined);
  assert.ok(!("leaderColor" in back), "…not even as an own property");
});

test("⚠ a FOREIGN file (no /AmedLeaderColor) reads as before: the leader follows the outline", async () => {
  const back = (await one({ ...CALLOUT, leaderColor: "#0000ff" } as Markup, ["AmedLeaderColor"])) as CalloutMarkup;
  assert.equal(back.leaderColor, undefined);
});

test("⛔⛔ outline OFF: the LEADER keeps the width it was drawn at", async () => {
  const back = (await one({ ...CALLOUT, noStroke: true, strokeWidth: 5 } as Markup)) as CalloutMarkup;
  assert.equal(back.noStroke, true, "the outline is still off");
  assert.equal(back.strokeWidth, 5, "the leader's width — it was the model default, 2");
});

test("⚠ outline OFF in a FOREIGN file (no /AmedHiddenStrokeWidth) still falls back to 2", async () => {
  const back = (await one({ ...CALLOUT, noStroke: true, strokeWidth: 5 } as Markup, ["AmedHiddenStrokeWidth"])) as CalloutMarkup;
  assert.equal(back.noStroke, true);
  assert.equal(back.strokeWidth, 2, "nothing in a foreign FreeText says how wide its leader was");
});

/** Whether any annotation in the file carries `key` — read from the DICTIONARIES. */
async function annotHas(bytes: Uint8Array, key: string): Promise<boolean> {
  const doc = await PDFDocument.load(bytes);
  for (const page of doc.getPages()) {
    for (const a of page.node.Annots()?.asArray() ?? []) {
      if ((doc.context.lookup(a) as unknown as { has(k: unknown): boolean }).has(PDFName.of(key))) return true;
    }
  }
  return false;
}

test("⚠ an OUTLINED callout writes no hidden width — /BS /W already says it", async () => {
  const bytes = await exported({ ...CALLOUT, strokeWidth: 3 } as Markup);
  // ⚠ The key exists for the case /BS cannot express. Written always, it would be a second
  // copy of the width that a foreign editor changing /BS /W would leave contradicting it.
  assert.equal(await annotHas(bytes, "AmedHiddenStrokeWidth"), false, "the hidden-width key was written beside a real /BS /W");
  /*
   * ⚠⚠ THE CONTROL, and this test was VACUOUS without it. Its first version searched the
   * file's raw bytes for the key's name and found nothing — because annotation dictionaries
   * are written into compressed object streams, where NO key name is ever visible. It
   * passed with the key written on every markup (mutation-tested: it survived). So the
   * same reader must be shown to FIND the key where it is written.
   */
  const off = await exported({ ...CALLOUT, noStroke: true, strokeWidth: 3 } as Markup);
  assert.equal(await annotHas(off, "AmedHiddenStrokeWidth"), true, "the reader cannot see the key at all — the assertion above proves nothing");
  const back = (await reimport(bytes))[0] as CalloutMarkup;
  assert.equal(back.strokeWidth, 3);
  assert.equal(back.noStroke ?? false, false);
});

test("⚠ a stale hidden width never overrides a real outline", () => {
  // A foreign editor turned the outline back ON (/BS /W 1.5) and left our key behind.
  const a = { borderStyle: { width: 1.5 }, hiddenStrokeWidth: 9 } as unknown as RawAnnot;
  assert.deepEqual(calloutBorderOff(a), {}, "a drawn outline is the file's word on the width");
  // And a hidden width that is not a usable width is ignored, not trusted.
  for (const bad of [0, -3, Number.NaN, Number.POSITIVE_INFINITY, "5"]) {
    const off = calloutBorderOff({ borderStyle: { width: 0 }, hiddenStrokeWidth: bad } as unknown as RawAnnot);
    assert.deepEqual(off, { noStroke: true, strokeWidth: 2 }, `hiddenStrokeWidth ${String(bad)}`);
  }
  assert.deepEqual(
    calloutBorderOff({ borderStyle: { width: 0 }, hiddenStrokeWidth: 5 } as unknown as RawAnnot),
    { noStroke: true, strokeWidth: 5 },
  );
});

test("the same rule for a FILL-ONLY shape: its width survives the outline being off", async () => {
  const rect = {
    id: "r", page: 0, layerId: null, author: "t", createdAt: 0, subject: "Rectangle",
    type: "rectangle", x: 100, y: 100, width: 120, height: 80,
    strokeColor: "#ff0000", strokeWidth: 6, strokeOpacity: 1,
    fillColor: "#00ff00", fillOpacity: 1, lineStyle: "solid", noStroke: true,
  } as unknown as RectangleMarkup;
  const back = (await one(rect as Markup)) as RectangleMarkup;
  assert.equal(back.noStroke, true);
  assert.equal(back.strokeWidth, 6, "turning the outline back on restores the width it had, not 2");
  const foreign = (await one(rect as Markup, ["AmedHiddenStrokeWidth"])) as RectangleMarkup;
  assert.equal(foreign.strokeWidth, 2);
});

/* ── a save/reopen must be a FIXED POINT — for every shape, not only the ones a rule was written for ── */

const SHAPE_BASE = {
  page: 0, layerId: null, author: "t", createdAt: 0,
  strokeColor: "#ff0000", strokeOpacity: 1, fillColor: "#00ff00", fillOpacity: 1, lineStyle: "solid",
};
const PTS = [{ x: 60, y: 60 }, { x: 180, y: 60 }, { x: 120, y: 160 }];
const SHAPES: Record<string, Record<string, unknown>> = {
  rectangle: { x: 100, y: 100, width: 120, height: 80 },
  ellipse: { cx: 160, cy: 140, rx: 60, ry: 40, angle: 0 },
  polygon: { points: PTS },
  polyline: { points: PTS },
  pen: { points: PTS },
  line: { x1: 60, y1: 60, x2: 180, y2: 160 },
  arrow: { x1: 60, y1: 60, x2: 180, y2: 160 },
};

test("⛔⛔ outline OFF survives ONE save/reopen and then STAYS — a fixed point for every shape type", async () => {
  /*
   * ⚠⚠ The Linux host's finding, without its fixture. `revuFixtureDrift` on a real Revu file:
   * *"polyline.noStroke: true → undefined"* — a field the first import set and the next save
   * could not write back, because a polyline's outline IS the drawing and the exporter writes
   * its width regardless. The Mac has no file with a filled, zero-border PolyLine, so every
   * Mac run was green.
   *
   * The property is not "noStroke survives" — for an open path it must NOT be set at all. It
   * is that whatever the first import answers, saving and reopening THAT gives the same
   * answer: `import(export(x))` is a fixed point.
   * ⚠ Both ways a file can say "no border" are tried: our own `noStroke`, and a bare width
   * of 0 — which is how Revu's PolyLine arrived.
   */
  const seen: string[] = [];
  for (const [type, geo] of Object.entries(SHAPES)) {
    for (const [how, style] of [["noStroke", { noStroke: true, strokeWidth: 4 }], ["width 0", { strokeWidth: 0 }]] as const) {
      const m0 = { ...SHAPE_BASE, ...geo, ...style, id: `${type}-${how}`, type, subject: type } as unknown as Markup;
      const first = await one(m0);
      const second = await one(first);
      const pick = (m: Markup) => ({ noStroke: (m as { noStroke?: boolean }).noStroke, strokeWidth: m.strokeWidth, fillColor: (m as { fillColor?: string | null }).fillColor });
      assert.deepEqual(pick(second), pick(first), `${type} (${how}): a second save/reopen changed what the first one answered`);
      seen.push(`${type}/${how}:${String(pick(first).noStroke)}`);
    }
  }
  /*
   * ⚠ The CONTROL: the sweep must contain both answers, or "nothing changed" is true of a rule
   * that sets nothing. A closed, filled shape with no border IS fill-only; an open path never is.
   */
  for (const closed of ["rectangle", "ellipse", "polygon"]) {
    assert.ok(seen.includes(`${closed}/noStroke:true`) && seen.includes(`${closed}/width 0:true`), `${closed} did not come back fill-only: ${seen.filter((x) => x.startsWith(closed)).join(", ")}`);
  }
  for (const open of ["polyline", "pen", "line", "arrow"]) {
    assert.ok(seen.includes(`${open}/noStroke:undefined`) && seen.includes(`${open}/width 0:undefined`), `${open} is an open path — its outline IS the drawing — and it came back with noStroke set: ${seen.filter((x) => x.startsWith(open)).join(", ")}`);
  }
});
