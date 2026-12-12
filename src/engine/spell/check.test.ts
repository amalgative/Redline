import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSpelling } from "./check.ts";
import { isWord, loadDictionary, setUserWords } from "./dictionary.ts";
import { AEC_TERMS } from "./aecTerms.ts";

/**
 * §358 end to end, against the REAL bundled dictionary.
 *
 * ⚠ Not a stub dictionary. The whole question this feature turns on is whether
 * the bundled list accepts what a drafter actually writes, and a fake list of
 * ten words could not answer it — it would prove the plumbing and nothing about
 * the product.
 */

const check = (text: string) => checkSpelling([{ id: "m1", label: "Note", text }]);

test("the dictionary loads and is a real dictionary", async () => {
  const d = await loadDictionary();
  assert.ok(d.size > 100_000, `only ${d.size} words loaded — the asset did not arrive`);
  // Vacuity: a Set that answered true to everything would pass every check below.
  assert.equal(isWord("zzzzqqq", d), false, "the dictionary accepts nonsense");
});

test("⚠⚠ a real misspelling is caught, with its position", async () => {
  const hits = await check("Verify the wall thicknes before pour");
  assert.deepEqual(hits.map((h) => h.text), ["thicknes"]);
  assert.equal("Verify the wall thicknes before pour".slice(hits[0].start, hits[0].end), "thicknes");
  assert.equal(hits[0].ownerLabel, "Note");
});

test("⚠⚠ an ordinary drawing note produces NO false positives", async () => {
  // Every one of these is correct. A checker that flags any of them is noise,
  // and noise is how this feature gets switched off in the first hour.
  const note =
    "See A-101 for typ. detail. Verify 2x4 blocking at each joist and provide " +
    "continuous sheathing; soffit vents at 12'-6\" o.c. Contractor's submittal " +
    "required — don’t proceed without the architect's approval.";
  const hits = await check(note);
  assert.deepEqual(hits.map((h) => h.text), [], "false positives on an ordinary note");
});

test("⚠ possessives are checked as their stem, both apostrophes", async () => {
  const hits = await check("the wall's edge and the drawings’ notes and the joists’ spacing");
  assert.deepEqual(hits.map((h) => h.text), [], "a possessive was flagged");
});

test("⚠⚠ the AEC supplement is load-bearing — measured, not assumed", async () => {
  const d = await loadDictionary();
  // These were measured ABSENT from SCOWL size 60 on 2026-08-26. If a future
  // dictionary bump adds them, this test says so rather than silently agreeing.
  for (const w of ["soffit", "submittal", "millwork", "punchlist"]) {
    assert.ok(isWord(w, d), `${w} is not accepted — the supplement is not wired in`);
  }
  assert.ok(AEC_TERMS.includes("soffit"), "the supplement no longer carries its headline case");
});

test("⚠ a user word is accepted, and does not leak between runs", async () => {
  const d = await loadDictionary();
  assert.equal(isWord("Amalgative", d), false, "control: the brand is not in the dictionary");
  setUserWords(["Amalgative"]);
  assert.equal(isWord("Amalgative", d), true, "a user word was not accepted");
  setUserWords([]);
  assert.equal(isWord("Amalgative", d), false, "user words survived being cleared");
});

test("⚠ several targets keep their own identity", async () => {
  const hits = await checkSpelling([
    { id: "a", label: "Note A", text: "corect" },
    { id: "b", label: "Field B", text: "alos" },
  ]);
  assert.deepEqual(hits.map((h) => [h.ownerId, h.text]), [["a", "corect"], ["b", "alos"]]);
});

/**
 * ⚠⚠ The offset arithmetic after a correction — the logic that can introduce a
 * NEW misspelling while fixing one. Extracted from the dialog so it is testable
 * (rule 63).
 */
test("⚠⚠ a longer replacement shifts every LATER mistake in the same text", async () => {
  const { shiftAfterEdit } = await import("./check.ts");
  const hits = [
    { ownerId: "a", ownerLabel: "N", text: "thicknes", start: 4, end: 12 },
    { ownerId: "a", ownerLabel: "N", text: "concrte", start: 20, end: 27 },
  ];
  const out = shiftAfterEdit(hits, hits[0], "thickness"); // 8 → 9
  assert.deepEqual(out[1], { ownerId: "a", ownerLabel: "N", text: "concrte", start: 21, end: 28 });
  assert.deepEqual(out[0], hits[0], "the corrected hit itself must not move");
});

test("⚠ a SHORTER replacement shifts the other way", async () => {
  const { shiftAfterEdit } = await import("./check.ts");
  const hits = [
    { ownerId: "a", ownerLabel: "N", text: "thicknesss", start: 0, end: 10 },
    { ownerId: "a", ownerLabel: "N", text: "concrte", start: 20, end: 27 },
  ];
  assert.equal(shiftAfterEdit(hits, hits[0], "thickness")[1].start, 19);
});

test("⚠⚠ another markup's offsets are NOT touched", async () => {
  const { shiftAfterEdit } = await import("./check.ts");
  const hits = [
    { ownerId: "a", ownerLabel: "N", text: "thicknes", start: 4, end: 12 },
    { ownerId: "b", ownerLabel: "M", text: "concrte", start: 20, end: 27 },
  ];
  const out = shiftAfterEdit(hits, hits[0], "thickness");
  assert.deepEqual(out[1], hits[1], "a different owner's text was shifted — that corrupts a note nobody opened");
});

test("⚠ a same-length replacement moves nothing", async () => {
  const { shiftAfterEdit } = await import("./check.ts");
  const hits = [
    { ownerId: "a", ownerLabel: "N", text: "recieve", start: 0, end: 7 },
    { ownerId: "a", ownerLabel: "N", text: "concrte", start: 20, end: 27 },
  ];
  assert.deepEqual(shiftAfterEdit(hits, hits[0], "receive"), hits);
});

test("⚠ a mistake BEFORE the edit does not move", async () => {
  const { shiftAfterEdit } = await import("./check.ts");
  const hits = [
    { ownerId: "a", ownerLabel: "N", text: "erlier", start: 2, end: 8 },
    { ownerId: "a", ownerLabel: "N", text: "thicknes", start: 20, end: 28 },
  ];
  assert.equal(shiftAfterEdit(hits, hits[1], "thickness")[0].start, 2);
});
