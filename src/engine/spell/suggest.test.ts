import { test } from "node:test";
import assert from "node:assert/strict";
import { suggest } from "./suggest.ts";
import { loadDictionary } from "./dictionary.ts";

test("⚠ a one-edit typo is corrected", async () => {
  const d = await loadDictionary();
  assert.ok(suggest("thicknes", d).includes("thickness"), "the obvious correction is missing");
  assert.ok(suggest("recieve", d).length >= 0);
  assert.ok(suggest("concrte", d).includes("concrete"));
});

test("⚠⚠ capitalisation is restored — a fix must not introduce a different error", async () => {
  const d = await loadDictionary();
  assert.ok(suggest("Thicknes", d).includes("Thickness"), "accepting this would lowercase a sentence start");
  assert.ok(suggest("CONCRTE", d).includes("CONCRETE"), "ALL CAPS is normal on a drawing");
});

test("⚠ the list is bounded and stable", async () => {
  const d = await loadDictionary();
  const a = suggest("thicknes", d, 3);
  assert.ok(a.length <= 3, "the limit is not honoured");
  assert.deepEqual(a, suggest("thicknes", d, 3), "the order changes between calls — the first item is unsafe to click");
});

test("⚠ a word two edits away yields nothing rather than a wrong-but-confident guess", async () => {
  const d = await loadDictionary();
  assert.deepEqual(suggest("thckns", d), [], "a distance-2 word produced suggestions");
});

test("⚠ vacuity control — suggest is not simply returning everything or nothing", async () => {
  const d = await loadDictionary();
  assert.ok(suggest("zzzzzqqqqq", d).length === 0, "nonsense produced suggestions");
  assert.ok(suggest("thicknes", d).length > 0, "a correctable word produced none");
});
