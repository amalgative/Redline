import { test } from "node:test";
import assert from "node:assert/strict";
import { detectFormFields } from "./formDetect.ts";
import type { TextRun } from "../render/PdfRenderer.ts";
import type { FormField } from "./forms.ts";

const run = (str: string, x: number, y: number, width = str.length * 6, height = 10): TextRun => ({
  str,
  x,
  y,
  width,
  height,
});

test("detectFormFields detects checkboxes, framed boxes, fill lines, and signature lines while skipping existing/occupied", () => {
  const existing: FormField[] = [
    {
      id: "ex1",
      name: "Already Linked",
      type: "text",
      page: 0,
      x: 120,
      y: 650,
      width: 140,
      height: 18,
      value: "",
      readOnly: false,
      required: false,
      hidden: false,
    },
  ];

  const textRuns: TextRun[] = [
    run("Name:", 40, 704),
    run("Already Linked:", 40, 654),
    run("Agree to Terms", 72, 603),
    run("Occupied Header", 130, 554),
    run("Authorized Signature", 120, 482),
    run("Date:", 40, 434),
    run("____________", 80, 432, 90, 10),
  ];

  const subpaths = [
    // Framed empty text box beside "Name:"
    { minX: 90, minY: 700, maxX: 260, maxY: 720 },
    // Duplicate/overlapping subpath over existing field -> should skip
    { minX: 120, minY: 650, maxX: 260, maxY: 668 },
    // Checkbox outline beside "Agree to Terms"
    { minX: 50, minY: 600, maxX: 62, maxY: 612 },
    // Box with printed text inside -> should skip
    { minX: 100, minY: 545, maxX: 260, maxY: 570 },
    // Signature horizontal line above/below "Authorized Signature"
    { minX: 120, minY: 500, maxX: 300, maxY: 501 },
  ];

  const out = detectFormFields({
    page: 0,
    pageWidth: 612,
    pageHeight: 792,
    textRuns,
    subpaths,
    existingFields: existing,
  });

  assert.equal(out.length, 4);
  assert.deepEqual(
    out.map((d) => [d.type, d.name]),
    [
      ["text", "Name"],
      ["checkbox", "Agree to Terms"],
      ["signature", "Authorized Signature"],
      ["text", "Date"],
    ],
  );
});

test("detectFormFields generates unique names when labels collide", () => {
  const textRuns: TextRun[] = [run("Item", 72, 702), run("Item", 72, 662)];
  const subpaths = [
    { minX: 50, minY: 700, maxX: 62, maxY: 712 },
    { minX: 50, minY: 660, maxX: 62, maxY: 672 },
  ];
  const out = detectFormFields({
    page: 0,
    pageWidth: 612,
    pageHeight: 792,
    textRuns,
    subpaths,
    existingFields: [],
  });
  assert.deepEqual(
    out.map((f) => f.name),
    ["Item", "Item 2"],
  );
});
