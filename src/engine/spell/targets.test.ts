import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FIELDS, allTargets, formFieldTargets, markupTargets } from "./targets.ts";
import type { Markup } from "../scene/markup.ts";
import type { FormField } from "../forms/forms.ts";

const m = (o: Record<string, unknown>) => o as unknown as Markup;
const f = (o: Partial<FormField>) => ({ id: "i", name: "n", type: "text", page: 0, x: 0, y: 0, width: 1, height: 1, value: "", ...o }) as FormField;

test("text, callout and note bodies are collected", () => {
  const t = markupTargets([
    m({ id: "a", type: "text", content: "alpha" }),
    m({ id: "b", type: "callout", content: "beta" }),
    m({ id: "c", type: "note", content: "gamma" }),
  ]);
  assert.deepEqual(t.map((x) => x.text), ["alpha", "beta", "gamma"]);
});

test("a flag's and a symbol's label are collected", () => {
  const t = markupTargets([m({ id: "f", type: "flag", label: "RFI" }), m({ id: "s", type: "symbol", label: "keynote" })]);
  assert.deepEqual(t.map((x) => x.text), ["RFI", "keynote"]);
});

/**
 * ⚠⚠ The entry that would go missing silently. `comments` is on BaseMarkup, so
 * a rectangle carries one — and a collector that walked only the obviously
 * text-bearing types would skip every markup comment in the document while
 * looking like it worked.
 */
test("⚠⚠ a comment on a NON-text markup is collected", () => {
  const t = markupTargets([m({ id: "r", type: "rectangle", comments: "chekc this" })]);
  assert.deepEqual(t.map((x) => x.text), ["chekc this"]);
  assert.match(t[0].label, /comment/, "the walker must be able to say WHERE the text is");
});

test("⚠ one target per FIELD — offsets are meaningless against merged text", () => {
  const t = markupTargets([m({ id: "x", type: "callout", content: "body", comments: "aside" })]);
  assert.deepEqual(t.map((x) => x.id), ["x:content", "x:comments"]);
});

test("⚠ empty and whitespace-only text produce nothing to ask about", () => {
  assert.deepEqual(markupTargets([m({ id: "a", type: "note", content: "" }), m({ id: "b", type: "note", content: "   " })]), []);
});

test("⚠⚠ a form field's VALUE is checked and its NAME is not", () => {
  const t = formFieldTargets([f({ name: "emp_addr_1", value: "Springfeild" })]);
  assert.deepEqual(t.map((x) => x.text), ["Springfeild"], "the value must be checked");
  assert.ok(!t.some((x) => x.text.includes("emp_addr_1")),
    "the field NAME was queued — a machine identifier is not prose, and the user cannot correct it without breaking the form");
});

test("⚠ a radio group shares one name and one answer — asked about once", () => {
  const t = formFieldTargets([
    f({ id: "w1", name: "grade", value: "concrte" }),
    f({ id: "w2", name: "grade", value: "concrte" }),
  ]);
  assert.equal(t.length, 1, "the walker would ask about the same answer twice");
});

/**
 * ⚠⚠ The guard that makes the whitelist maintainable: every string-typed field
 * a markup can carry must be listed here or deliberately excluded. Without it,
 * adding a text field to the model silently removes it from spell checking.
 */
test("⚠⚠ no string field on the markup model is missing from FIELDS by accident", () => {
  const src = readFileSync(fileURLToPath(new URL("../scene/markup.ts", import.meta.url)), "utf8");
  const declared = new Set([...src.matchAll(/^\s{2}(\w+)\??:\s*string;/gm)].map((x) => x[1]));
  assert.ok(declared.size > 5, `parsed only ${declared.size} string fields — the regex missed the model`);

  /** Not prose: identifiers, colours, enum-ish values, and machine data. */
  const NOT_PROSE = new Set([
    "id", "layerId", "author", "subject", "groupId", "status", "strokeColor", "fillColor",
    "textColor", "labelColor", "labelBg", "leaderColor", "fontFamily", "src", "symbolId",
    "symbolSrc", "manualText", "overlayText", "labelComment", "space", "place", "url",
    "name", "type", "createdAt", "modifiedAt", "date", "style", "unit",
    // ⚠ Surfaced by this guard on its first run, 2026-08-26, and each decided
    // rather than swept in:
    "inReplyTo", // a reply's parent ID — an identifier
    "frameShape", // a callout frame name, an enum kept open for round-tripping
    "mimeType", // audio/video clip MIME type — machine identifier
    "posterSrc", // base64 JPEG poster thumbnail on MarkupVideo — machine data URL
    "number", // structured punch item sequence code (e.g. P-01)
    "trade", // AEC punch discipline classification (e.g. Electrical, Mechanical)
    "assignee", // person/subcontractor name assigned to a punch item
    "dueDate", // ISO YYYY-MM-DD punch due date string
    "assemblyId", // parametric takeoff assembly identifier
    "bimElementId", // linked 3D BIM element identifier
    "bimPinId", // linked 3D issue pin identifier
    "bimViewpointId", // linked 3D BCF viewpoint identifier
    "costCode", // estimating cost code / CSI identifier (not prose)
    // ⚠⚠ `coveredText` is PROSE, and is still excluded: it is the page text a
    // redaction covers, captured from the content layer (§350). It is not
    // authored here and cannot be corrected here — flagging a typo in the
    // drawing's own text, inside a redaction mark, is a finding nobody can act
    // on. §360 is where page content would be checked, and it is unbuilt by
    // decision.
    "coveredText",
  ]);
  // ⚠⚠ `text` (`Reply.text`) and `caption` (`MarkupPhoto.caption`) are BOTH
  // authored prose collected by `markupTargets` inside nested arrays (`replies` /
  // `photos`) — accounted for there, not in top-level FIELDS.
  assert.ok(declared.has("text"), "the model no longer declares Reply.text — re-check markupTargets");
  assert.ok(declared.has("caption"), "the model no longer declares MarkupPhoto.caption — re-check markupTargets");
  const unaccounted = [...declared]
    .filter((d) => d !== "text" && d !== "caption") // collected via `replies` and `photos`
    .filter((d) => !NOT_PROSE.has(d) && !(FIELDS as readonly string[]).includes(d));
  assert.deepEqual(unaccounted, [],
    "these string fields are neither checked nor listed as non-prose — decide which, " +
      "because an unlisted text field is silently never spell-checked");
});

test("markups come before form fields — a drafter is looking at the markups", () => {
  const t = allTargets([m({ id: "a", type: "note", content: "x" })], [f({ name: "z", value: "y" })]);
  assert.deepEqual(t.map((x) => x.id), ["a:content", "field:z"]);
});

/**
 * ⚠⚠ **The gap the whitelist guard actually found**, pinned so it cannot come
 * back. Reply threads ship (§543), each reply carries authored `text`, and the
 * first version of `markupTargets` walked only the markup's own string fields —
 * so every word anyone typed in a comment thread was invisible to the checker
 * while it reported cleanly.
 */
test("⚠⚠ reply text is collected — a nested array is invisible to a field sweep", () => {
  const t = markupTargets([
    m({ id: "r1", type: "rectangle", subject: "Wall", replies: [
      { id: "a", text: "verify thicknes here" },
      { id: "b", text: "agreed" },
    ] }),
  ]);
  assert.deepEqual(t.map((x) => x.text), ["verify thicknes here", "agreed"]);
  assert.deepEqual(t.map((x) => x.id), ["r1:reply:a", "r1:reply:b"]);
  assert.match(t[0].label, /reply/, "the walker must be able to say the text is in a reply");
});

test("⚠ a review-status reply carries no words and is not queued", () => {
  // `Reply.text` is empty on a reply that only records "Accepted"; asking a user
  // to spell-check an empty string is a bug that looks like a stray entry.
  const t = markupTargets([m({ id: "r2", type: "rectangle", replies: [{ id: "s", text: "", status: "Accepted" }] })]);
  assert.deepEqual(t, []);
});

test("⚠ a markup with no thread contributes nothing extra", () => {
  const t = markupTargets([m({ id: "r3", type: "note", content: "body" })]);
  assert.deepEqual(t.map((x) => x.id), ["r3:content"]);
});

test("photo captions are collected for spell checking", () => {
  const withPhoto = m({
    id: "phm",
    type: "rectangle",
    photos: [{ id: "p1", src: "data:image/jpeg;base64,AA", takenAt: 1, width: 10, height: 10, caption: "Crackd beam" }],
  });
  const t = markupTargets([withPhoto]);
  assert.deepEqual(
    t.map((x) => [x.id, x.text]),
    [["phm:photo:p1", "Crackd beam"]],
  );
});
