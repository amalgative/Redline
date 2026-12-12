import { test } from "node:test";
import assert from "node:assert/strict";
import { readStep, refsOf, scalarOf, stringOf } from "./step.ts";

/**
 * **ISO 10303-21, the tokeniser — and its REFUSALS, which are the product.**
 *
 * ⚠⚠ Same posture as `gltf.test.ts`: anyone can check that a valid file parses.
 * §H10.1's whole design is that we say honestly what we cannot do, so *"this is
 * not a STEP file"* and *"the file ends inside a section"* are behaviours with
 * users, not error paths. Each is driven here, and each has a CONTROL asserting
 * the opposite case so no assertion can pass by vacuity.
 *
 * ⚠ Nothing here knows what an `IfcWall` is. That is `ifc.test.ts`, and the
 * division is deliberate: a syntax defect and a schema defect must not be able
 * to masquerade as one another.
 */

const bytes = (s: string) => new TextEncoder().encode(s);

/** A minimal well-formed file, with `body` as the DATA section. */
const file = (body: string) =>
  bytes(
    `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t','',(''),(''),'','','');\n` +
      `FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`,
  );

const read = (body: string) => {
  const r = readStep(file(body));
  assert.ok(r.ok, r.ok ? "" : r.reason);
  return r.file;
};

/* ── the shape of a record ─────────────────────────────────────────────────── */

test("a record's id, type and positional attributes come out in order", () => {
  const f = read("#42=IFCWALL('3vB2YO$',#5,'Basic Wall',$,*);");
  const e = f.entities.get(42);
  assert.ok(e, "#42 was not read at all");
  assert.equal(e.type, "IFCWALL");
  assert.equal(e.id, 42);
  assert.equal(stringOf(e.attrs[0]), "3vB2YO$");
  assert.deepEqual(e.attrs[1], { kind: "ref", id: 5 });
  assert.equal(stringOf(e.attrs[2]), "Basic Wall");
  assert.equal(e.attrs[3].kind, "unset");
  // ⚠ `$` and `*` are DIFFERENT tokens — unset versus derived-in-a-subtype. A
  // reader that folds them together loses the distinction on every real file.
  assert.equal(e.attrs[4].kind, "derived");
});

test("⚠ nested lists, refs and inline typed values all survive the walk", () => {
  const f = read("#1=IFCX((#2,#3),IFCLABEL('deep'),(1,(2.5,-3.E2)),.TRUE.,.U.);");
  const e = f.entities.get(1)!;
  assert.deepEqual(refsOf(e.attrs[0]), [2, 3]);
  assert.equal(scalarOf(e.attrs[1]), "deep", "a typed value must unwrap to its single scalar");
  const outer = e.attrs[2];
  assert.equal(outer.kind, "list");
  assert.equal(outer.kind === "list" && outer.items[1].kind, "list", "the nested list collapsed");
  assert.equal(scalarOf(e.attrs[3]), true);
  // ⚠ `.U.` is LOGICAL's third state and is NOT false. It stays a string so a
  // caller cannot mistake "unknown" for a decided answer.
  assert.equal(scalarOf(e.attrs[4]), "U");
});

test("⚠ a real exponent form — `1.E-05` — is a number, not a refusal", () => {
  const f = read("#1=IFCX(1.E-05,-3.,+4,2.5e3);");
  assert.deepEqual(
    f.entities.get(1)!.attrs.map((a) => scalarOf(a)),
    [1e-5, -3, 4, 2500],
  );
});

/* ── the traps that make a line-based reader look like a tokeniser ─────────── */

test("⚠⚠ `''` is an ESCAPED QUOTE, not the end of the string", () => {
  // A scanner that stops at the first `'` truncates the name AND miscounts the
  // attributes, so the refusal lands several attributes later in the wrong place.
  const f = read("#1=IFCX('Owner''s Suite','after');");
  const e = f.entities.get(1)!;
  assert.equal(stringOf(e.attrs[0]), "Owner's Suite");
  assert.equal(e.attrs.length, 2, "the escaped quote split one attribute into several");
  assert.equal(stringOf(e.attrs[1]), "after");
});

test("⚠ the `\\X2\\…\\X0\\` and `\\S\\` control directives are decoded", () => {
  const f = read("#1=IFCX('Mur b\\X2\\00E9\\X0\\ton','\\X\\41','caf\\S\\i');");
  const e = f.entities.get(1)!;
  assert.equal(stringOf(e.attrs[0]), "Mur béton");
  assert.equal(stringOf(e.attrs[1]), "A");
  assert.equal(stringOf(e.attrs[2]), "café", "\\S\\ adds 128 to the following character");
});

test("⚠ an UNRECOGNISED directive is left verbatim rather than dropped", () => {
  // A name silently missing characters looks correct and is not; one with a
  // stray `\Q\` in it is visibly odd and can be reported.
  const f = read("#1=IFCX('a\\Q\\b');");
  assert.equal(stringOf(f.entities.get(1)!.attrs[0]), "a\\Q\\b");
});

test("⚠⚠ a comment containing an APOSTROPHE does not open a string literal", () => {
  /* This is not hypothetical: `make-ifc-fixture.mjs`'s own checker had exactly
     this bug, blanked twenty lines of a correct file, and reported nine
     unrelated structural faults. The parser skips a comment as a unit between
     tokens and never enters string mode inside one. */
  const f = read("/* the file's own case */\n#1=IFCX('kept');\n#2=IFCY('also kept');");
  assert.equal(f.entities.size, 2, "records after a comment with an apostrophe were swallowed");
  assert.equal(stringOf(f.entities.get(2)!.attrs[0]), "also kept");
});

test("⚠ a comment INSIDE an attribute list is skipped too", () => {
  const f = read("#1=IFCX('a',/* why */ #2,'b');");
  assert.equal(f.entities.get(1)!.attrs.length, 3);
});

test("a record split across lines is one record", () => {
  const f = read("#1=IFCWALL(\n  'name',\n  $,\n  #2\n);");
  assert.equal(f.entities.get(1)!.attrs.length, 3);
});

test("⚠ a COMPLEX instance — `#5=(A(…)B(…))` — is read, not refused", () => {
  // Rare in IFC and legal. A parser that refuses one refuses the whole file.
  const f = read("#5=(IFCA('x')IFCB(#6,2));");
  const e = f.entities.get(5)!;
  assert.equal(e.type, "IFCA");
  assert.equal(e.also?.length, 1);
  assert.equal(e.also?.[0].type, "IFCB");
});

/* ── refusals, each with a control ─────────────────────────────────────────── */

test("⚠⚠ bytes that are not STEP are REFUSED, with a reason naming why", () => {
  const r = readStep(bytes("{\"asset\":{\"version\":\"2.0\"}}"));
  assert.ok(!r.ok, "a glTF JSON document was read as a STEP file");
  assert.match(r.reason, /not a STEP physical file/);
});

test("the CONTROL — the same wrapper around valid bytes is accepted", () => {
  // Without this, the refusal above could be a reader that refuses everything.
  assert.ok(readStep(file("#1=IFCX('ok');")).ok);
});

test("⚠ a file that ends inside a section is refused, not silently truncated", () => {
  const r = readStep(bytes("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCX('a');\n"));
  assert.ok(!r.ok);
  assert.match(r.reason, /ENDSEC/);
});

test("⚠ a file with no DATA section is refused", () => {
  const r = readStep(bytes("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nEND-ISO-10303-21;\n"));
  assert.ok(!r.ok);
  assert.match(r.reason, /no DATA section/);
});

test("⚠ an unterminated string is refused rather than swallowing the rest", () => {
  const r = readStep(file("#1=IFCX('never closed);"));
  assert.ok(!r.ok);
  assert.match(r.reason, /unterminated|ends inside/);
});

test("⚠⚠ it NEVER THROWS — a fuzz of truncations all return a refusal or a file", () => {
  /* Every caller is a UI reacting to a file a user chose. A parser that throws
     turns a bad file into a blank panel with nothing to say. ⚠ The assertion is
     on the POPULATION as well as the outcome: a loop over an empty range would
     pass silently (`CLAUDE.md`'s vacuity rule). */
  const whole = new TextDecoder().decode(file("#1=IFCWALL('a''b',#2,(1,2.5),.T.);\n#2=IFCX($,*);"));
  let checked = 0;
  for (let cut = 1; cut < whole.length; cut++) {
    const r = readStep(bytes(whole.slice(0, cut)));
    assert.equal(typeof r.ok, "boolean");
    if (!r.ok) assert.ok(r.reason.length > 0, `a refusal at ${cut} carried no reason`);
    checked++;
  }
  assert.ok(checked > 200, `only ${checked} truncations were tried — the fuzz is not exercising anything`);
});

/* ── things a real file does that must not stop the read ───────────────────── */

test("⚠ a DUPLICATE instance id is WARNED about, and the first wins", () => {
  // Silently taking the last would make the tree depend on file order in a way
  // nobody could see.
  const f = read("#1=IFCA('first');\n#1=IFCB('second');");
  assert.equal(f.entities.get(1)!.type, "IFCA");
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0], /#1 is declared more than once/);
});

test("the CONTROL — a file with no duplicates warns about nothing", () => {
  assert.deepEqual(read("#1=IFCA('a');\n#2=IFCB('b');").warnings, []);
});

test("the HEADER records are kept, in file order", () => {
  const f = read("#1=IFCX($);");
  assert.deepEqual(
    f.header.map((h) => h.type),
    ["FILE_DESCRIPTION", "FILE_NAME", "FILE_SCHEMA"],
  );
});

test("⚠ `refsOf` answers for a bare ref and for a list of refs alike", () => {
  // A SET attribute is a list, but a writer is entitled to give a bare ref where
  // the schema says one element. A caller must never have to branch on which.
  const f = read("#1=IFCX(#2,(#3,#4),$,'text');");
  const e = f.entities.get(1)!;
  assert.deepEqual(refsOf(e.attrs[0]), [2]);
  assert.deepEqual(refsOf(e.attrs[1]), [3, 4]);
  assert.deepEqual(refsOf(e.attrs[2]), []);
  assert.deepEqual(refsOf(e.attrs[3]), [], "a string must not be mistaken for a reference");
});
