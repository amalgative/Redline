import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterCommands,
  nextSelectionIndex,
  parsePageJumpQuery,
  recordRecentCommand,
  scoreCommand,
  type PaletteCommand,
} from "./commandPaletteModel.ts";

const cmd = (overrides: Partial<PaletteCommand>): PaletteCommand => ({
  id: "test",
  label: "Test",
  category: "File",
  run: () => {},
  ...overrides,
});

test("empty query returns commands in original order up to limit", () => {
  const list = [cmd({ id: "a", label: "First" }), cmd({ id: "b", label: "Second" }), cmd({ id: "c", label: "Third" })];
  assert.deepEqual(filterCommands(list, "", 2).map((x) => x.id), ["a", "b"]);
  assert.deepEqual(filterCommands(list, "   ", 10).map((x) => x.id), ["a", "b", "c"]);
});

test("empty query pins recently used commands first in MRU order", () => {
  const list = [cmd({ id: "a", label: "First" }), cmd({ id: "b", label: "Second" }), cmd({ id: "c", label: "Third" })];
  assert.deepEqual(filterCommands(list, "", 10, ["c", "a", "missing"]).map((x) => x.id), ["c", "a", "b"]);
});

test("exact and prefix label matches outrank substring and keyword matches", () => {
  const list = [
    cmd({ id: "kw", label: "Settings", keywords: ["zoom"] }),
    cmd({ id: "sub", label: "Reset Zoom" }),
    cmd({ id: "prefix", label: "Zoom In" }),
    cmd({ id: "exact", label: "Zoom" }),
  ];
  assert.deepEqual(filterCommands(list, "zoom").map((x) => x.id), ["exact", "prefix", "sub", "kw"]);
});

test("multi-word queries match across category, label, and keywords and reject partial misses", () => {
  const list = [
    cmd({ id: "layers", label: "Layers", category: "Panel" }),
    cmd({ id: "ocr", label: "Recognize Text (OCR)…", category: "Document", keywords: ["scan", "tesseract"] }),
    cmd({ id: "bookmarks", label: "Bookmarks", category: "Panel" }),
  ];
  assert.deepEqual(filterCommands(list, "panel lay").map((x) => x.id), ["layers"]);
  assert.deepEqual(filterCommands(list, "scan ocr").map((x) => x.id), ["ocr"]);
  assert.deepEqual(filterCommands(list, "panel ocr"), []);
});

test("disabled commands remain visible on match but rank below equal enabled commands", () => {
  const dis = cmd({ id: "dis", label: "Save", disabled: true, disabledReason: "Open a document first" });
  const ena = cmd({ id: "ena", label: "Save" });
  assert.ok(scoreCommand(dis, "save") > 0);
  assert.deepEqual(filterCommands([dis, ena], "save").map((x) => x.id), ["ena", "dis"]);
});

test("nextSelectionIndex wraps cleanly and handles empty lists", () => {
  assert.equal(nextSelectionIndex(0, -1, 0), 0);
  assert.equal(nextSelectionIndex(0, -1, 5), 4);
  assert.equal(nextSelectionIndex(4, 1, 5), 0);
  assert.equal(nextSelectionIndex(2, 1, 5), 3);
});

test("parsePageJumpQuery resolves page numbers, clamps out-of-range values, and matches sheet labels", () => {
  const labels = ["Cover", "A-101", "A-102", "S-201"];
  assert.equal(parsePageJumpQuery(":5", 0, labels), null);
  assert.equal(parsePageJumpQuery("zoom", 4, labels), null);
  assert.deepEqual(parsePageJumpQuery(":2", 4, labels), { page: 1, label: "Page 2 (A-101)" });
  assert.deepEqual(parsePageJumpQuery("page 99", 4, labels), { page: 3, label: "Page 4 (S-201)" });
  assert.deepEqual(parsePageJumpQuery("p 1", 4), { page: 0, label: "Page 1" });
  assert.deepEqual(parsePageJumpQuery(":a-102", 4, labels), { page: 2, label: "Page 3 (A-102)" });
});

test("recordRecentCommand deduplicates and caps history", () => {
  let h: string[] = [];
  h = recordRecentCommand(h, "a", 3);
  h = recordRecentCommand(h, "b", 3);
  h = recordRecentCommand(h, "c", 3);
  h = recordRecentCommand(h, "a", 3);
  assert.deepEqual(h, ["a", "c", "b"]);
  h = recordRecentCommand(h, "d", 3);
  assert.deepEqual(h, ["d", "a", "c"]);
});
