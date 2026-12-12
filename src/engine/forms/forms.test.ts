import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { distinctFieldNames, orderByColumn, orderByRow, readFormFields, type FormField } from "./forms.ts";
import type { RawAnnot } from "../import/pdfAnnotImport.ts";

/**
 * Reading a PDF's interactive form fields (§1673-1706, phase 1).
 *
 * The fixtures are built with pdf-lib's real form API rather than hand-written
 * annotation objects, so the `/FT` + `/Ff` combinations under test are the ones
 * a real producer writes — which is the whole point, since the type mapping is
 * where this is easy to get wrong.
 */

const LETTER: { box: { x0: number; y0: number; x1: number; y1: number }; rotate: 0 } = {
  box: { x0: 0, y0: 0, x1: 612, y1: 792 },
  rotate: 0,
};

/** Read page 1's annotations the way the renderer's `getPageAnnotations` does. */
async function annotsOf(bytes: Uint8Array, pageNum = 1): Promise<RawAnnot[]> {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(pageNum);
  const raw = (await page.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
  await doc.loadingTask.destroy();
  return raw;
}

/** A one-page PDF carrying one of each field type the spec's toolbar names. */
async function formPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();

  form.createTextField("contract.name").addToPage(page, { x: 50, y: 700, width: 200, height: 20 });
  form.createCheckBox("contract.agree").addToPage(page, { x: 50, y: 660, width: 12, height: 12 });
  const radio = form.createRadioGroup("contract.tier");
  radio.addOptionToPage("basic", page, { x: 50, y: 620, width: 12, height: 12 });
  radio.addOptionToPage("premium", page, { x: 120, y: 620, width: 12, height: 12 });
  form.createDropdown("contract.state").addToPage(page, { x: 50, y: 580, width: 120, height: 20 });
  form.createOptionList("contract.tags").addToPage(page, { x: 50, y: 520, width: 120, height: 40 });
  form.createButton("contract.submit").addToPage("Submit", page, { x: 50, y: 470, width: 80, height: 22 });

  form.getDropdown("contract.state").setOptions(["CA", "NY", "TX"]);
  form.getTextField("contract.name").setText("Acme Corp");
  return doc.save();
}

test("each /FT + /Ff combination maps to the right one of the seven types", async () => {
  const fields = readFormFields(await annotsOf(await formPdf()), 0, LETTER);
  const byName = new Map<string, FormField[]>();
  for (const f of fields) {
    const l = byName.get(f.name);
    if (l) l.push(f); else byName.set(f.name, [f]);
  }
  assert.equal(byName.get("contract.name")![0].type, "text");
  assert.equal(byName.get("contract.agree")![0].type, "checkbox");
  // ⚠ `/Btn` covers three types. Reading /FT and stopping would call all of
  // these "button" and collapse the check box and radio group into it.
  assert.equal(byName.get("contract.tier")![0].type, "radio");
  assert.equal(byName.get("contract.state")![0].type, "dropdown");
  // `/Ch` splits on the Combo flag — a list box is the same /FT as a dropdown.
  assert.equal(byName.get("contract.tags")![0].type, "listbox");
  assert.equal(byName.get("contract.submit")![0].type, "button");
});

test("a radio group is several widgets sharing ONE field name", async () => {
  const fields = readFormFields(await annotsOf(await formPdf()), 0, LETTER);
  const tier = fields.filter((f) => f.name === "contract.tier");
  assert.equal(tier.length, 2, "both options are their own widget");
  // Which is why the panel counts distinct NAMES, not widgets: a user filling
  // this form sees one question, not two.
  assert.equal(distinctFieldNames(fields), 6);
  assert.equal(fields.length, 7);
});

test("values and choice options come through", async () => {
  const fields = readFormFields(await annotsOf(await formPdf()), 0, LETTER);
  assert.equal(fields.find((f) => f.name === "contract.name")!.value, "Acme Corp");
  assert.deepEqual(fields.find((f) => f.name === "contract.state")!.options, ["CA", "NY", "TX"]);
});

test("non-widget annotations are not form fields", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  doc.getForm().createTextField("only.one").addToPage(page, { x: 10, y: 10, width: 50, height: 20 });
  const fields = readFormFields(
    [...(await annotsOf(await doc.save())), { subtype: "Square", rect: [0, 0, 10, 10] } as RawAnnot],
    0,
    LETTER,
  );
  assert.equal(fields.length, 1);
});

test("a widget's rect maps into canonical space like every other geometry read", async () => {
  const bytes = await formPdf();
  const raw = (await annotsOf(bytes)).find((a) => a.fieldName === "contract.name")!;
  const r = raw.rect!;
  const flat = readFormFields(await annotsOf(bytes), 0, LETTER);
  const name = flat.find((f) => f.name === "contract.name")!;

  // Origin box, no rotation → canonical == user space (canonical is Y-UP), so
  // the field's rect passes through untouched. Compared against the ANNOTATION's
  // own rect rather than the numbers handed to pdf-lib, which inflates /Rect by
  // the border width — that is pdf-lib's business, not this mapping's.
  assert.deepEqual(
    { x: name.x, y: name.y, width: name.width, height: name.height },
    {
      x: Math.min(r[0], r[2]),
      y: Math.min(r[1], r[3]),
      width: Math.abs(r[2] - r[0]),
      height: Math.abs(r[3] - r[1]),
    },
  );

  // A non-origin CropBox must shift it by exactly the crop origin, or every
  // field the panel reveals lands in the wrong place — the defect that already
  // hit markup export, snap-to-content and Named Destinations.
  const cropped = readFormFields(await annotsOf(bytes), 0, {
    box: { x0: 20, y0: 30, x1: 600, y1: 780 },
    rotate: 0,
  });
  const c = cropped.find((f) => f.name === "contract.name")!;
  assert.deepEqual({ x: c.x, y: c.y }, { x: name.x - 20, y: name.y - 30 });
  assert.deepEqual({ w: c.width, h: c.height }, { w: name.width, h: name.height });
});

/* ── tab order (§1701) ───────────────────────────────────────────────────── */

const f = (id: string, x: number, y: number, w = 100, h = 20): FormField => ({
  id, name: id, type: "text", page: 0, x, y, width: w, height: h,
  value: "", readOnly: false, required: false, hidden: false,
});

test("Order Tabs by Row runs top to bottom, then left to right", () => {
  // ⚠ Canonical is Y-UP, so the TOP row has the greatest y. Sorting ascending
  // would give bottom-to-top tab order — almost right, and invisible until
  // someone tabs through a real form.
  const got = orderByRow([f("bottom-right", 300, 100), f("top-right", 300, 700), f("top-left", 50, 700), f("bottom-left", 50, 100)]);
  assert.deepEqual(got.map((x) => x.id), ["top-left", "top-right", "bottom-left", "bottom-right"]);
});

test("a row tolerates fields of different heights sitting on the same line", () => {
  // A 12pt check box beside a 20pt text box: their tops differ, so an exact
  // comparison puts each on its own row and the sort degenerates to top-to-bottom.
  const got = orderByRow([
    f("right", 300, 702, 100, 12),
    f("left", 50, 700, 100, 20),
  ]);
  assert.deepEqual(got.map((x) => x.id), ["left", "right"]);
});

test("Order Tabs by Column runs left to right, then top to bottom", () => {
  const got = orderByColumn([f("r-bottom", 300, 100), f("l-bottom", 50, 100), f("l-top", 50, 700), f("r-top", 300, 700)]);
  assert.deepEqual(got.map((x) => x.id), ["l-top", "l-bottom", "r-top", "r-bottom"]);
});

test("the sorts never drop or duplicate a field", () => {
  const input = [f("a", 10, 700), f("b", 200, 690), f("c", 10, 400), f("d", 200, 100)];
  for (const sorted of [orderByRow(input), orderByColumn(input)]) {
    assert.deepEqual([...sorted.map((x) => x.id)].sort(), ["a", "b", "c", "d"]);
  }
  // And neither mutates its input — the panel keeps the PDF's own order around
  // as "Unspecified" (§1704).
  assert.deepEqual(input.map((x) => x.id), ["a", "b", "c", "d"]);
});
