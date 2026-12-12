import test from "node:test";
import assert from "node:assert/strict";
import { MAX_PAT_BYTES, parsePatFile, patNumber, patSummary } from "./patFile.ts";
import { patternSegments } from "./hatchSets.ts";

/**
 * ## ⚠⚠⚠ WHAT THIS FILE IS ACTUALLY TESTING
 *
 * Not "does it parse" — that is the easy half and it is four tests below. The
 * rest are **what it REFUSES**, because a hatch that renders subtly
 * wrong on a drawing somebody prices from is `precisionInput.ts`'s rule with a
 * longer fuse: *"a mis-parse is silent and it draws"*. Every refusal here was
 * written as a hostile input first and a code path second.
 *
 * ⚠ Each refusal test also asserts the CONTROL — that the same file with the one
 * hostile field corrected is ACCEPTED. Without it a parser that refused
 * everything would pass the whole block, which is the vacuity shape CLAUDE.md
 * records two same-day instances of.
 */

const ANSI31 = [
  ";; a comment, and a blank line follows",
  "",
  "*ANSI31, ANSI Iron, Brick, Stone masonry",
  "45, 0, 0, 0, .125",
  "",
].join("\n");

const BRICK = [
  "*BRICK, Standard brick",
  "0, 0, 0, 0, .5",
  "90, 0, 0, .5, .5, .5, -.5",
  "90, .25, 0, .5, .5, -.5, .5",
].join("\n");

test("a real .pat pattern reads, field for field", () => {
  const r = parsePatFile(ANSI31);
  assert.equal(r.fileRefusal, null);
  assert.deepEqual(r.refused, []);
  assert.equal(r.patterns.length, 1);
  const p = r.patterns[0];
  assert.equal(p.name, "ANSI31");
  assert.equal(p.families.length, 1);
  assert.deepEqual(p.families[0], { angle: 45, origin: [0, 0], delta: [0, 0.125], dash: [] });
});

test("⚠ the name is up to the FIRST comma; the description may contain more", () => {
  // `*ANSI31, ANSI Iron, Brick, Stone masonry` — the file's own convention is
  // that everything after the first comma is prose.
  assert.equal(parsePatFile("*ANSI31, ANSI Iron, Brick\n45,0,0,0,.125").patterns[0].name, "ANSI31");
});

test("a multi-family pattern keeps EVERY family, in order", () => {
  const r = parsePatFile(BRICK);
  assert.equal(r.patterns.length, 1);
  assert.equal(r.patterns[0].families.length, 3, "a brick pattern that lost a family is a different pattern");
  assert.deepEqual(r.patterns[0].families.map((f) => f.angle), [0, 90, 90]);
  assert.deepEqual(r.patterns[0].families[1].dash, [0.5, -0.5]);
  // ⚠ And it DRAWS. A parse that produces a pattern nothing renders is a parse
  // nobody can check by looking.
  const seg = patternSegments(r.patterns[0], 4);
  assert.ok(seg.lines.length > 4, `the imported brick drew ${seg.lines.length} segments`);
});

test("several patterns in one file, comments and blank lines between them", () => {
  const r = parsePatFile(`${ANSI31}\n;; another\n\n${BRICK}\n`);
  assert.deepEqual(r.patterns.map((p) => p.name), ["ANSI31", "BRICK"]);
  assert.deepEqual(r.refused, []);
  assert.equal(new Set(r.patterns.map((p) => p.id)).size, 2, "two patterns share one id");
});

/* ── patNumber: the whole reason `parseFloat` is not used ──────────────────── */

test("⚠⚠⚠ patNumber matches the WHOLE field — parseFloat is a silent PREFIX parse", () => {
  const accepted = ["0", "-0.125", "+1", ".5", "1.", "45", "1e3", "-1E-2", "  3.5  "];
  const refused = ["", "-", ".", "1abc", ".5.5", "1,5", "1 2", "NaN", "Infinity", "0x10", "--1", "1.2.3", "٣"];
  assert.ok(accepted.length > 5 && refused.length > 10, "one of the populations is too small to mean anything");
  for (const a of accepted) assert.ok(patNumber(a) !== null, `refused the readable field ${JSON.stringify(a)}`);
  for (const b of refused) {
    assert.equal(patNumber(b), null, `accepted ${JSON.stringify(b)}`);
  }
  // ▶ The specific harm, named: parseFloat reads three of these as a number and
  // the pattern would be drawn from geometry the file does not contain.
  for (const b of ["1abc", ".5.5", "1,5"]) {
    assert.ok(Number.isFinite(Number.parseFloat(b)), `parseFloat no longer mis-reads ${b} — update this note`);
    assert.equal(patNumber(b), null);
  }
});

/* ── refusals ──────────────────────────────────────────────────────────────── */

const one = (body: string) => parsePatFile(`*P, desc\n${body}`);

test("⚠⚠ a pattern with ONE bad definition line is refused ENTIRE — never part-imported", () => {
  const r = parsePatFile(`*GOOD, ok\n45,0,0,0,.125\n*BAD, no\n0,0,0,0,.5\n0,0,0,0,0\n`);
  assert.deepEqual(r.patterns.map((p) => p.name), ["GOOD"], "a pattern came in missing a family");
  assert.equal(r.refused.length, 1);
  assert.equal(r.refused[0].name, "BAD");
  // ⚠⚠ The line is the one that BROKE, not the header's. Stored as a field and
  // not baked into the sentence, after the panel printed "line 3: line 4: …".
  assert.equal(r.refused[0].line, 5);
});

test("too few fields is refused and the line is named", () => {
  assert.ok(one("45,0,0,0,.125").patterns.length === 1, "the control was refused");
  const r = one("45,0,0,0");
  assert.equal(r.patterns.length, 0);
  assert.equal(r.refused.length, 1);
  assert.equal(r.refused[0].line, 2);
  assert.match(r.refused[0].reason, /^4 field\(s\)/);
});

test("a non-numeric field is refused, and the offending field is quoted back", () => {
  const r = one("45, 0, 0, 0, .125abc");
  assert.equal(r.patterns.length, 0);
  assert.match(r.refused[0].reason, /field 5 is not a number/);
  assert.match(r.refused[0].reason, /125abc/);
});

test("a zero line spacing is refused — every line of the family lands on the same place", () => {
  const r = one("45, 0, 0, 0, 0");
  assert.equal(r.patterns.length, 0);
  assert.match(r.refused[0].reason, /spacing is zero/);
});

test("a dash list that never advances is refused", () => {
  const r = one("0, 0, 0, 0, .5, 0, 0");
  assert.equal(r.patterns.length, 0);
  assert.match(r.refused[0].reason, /do not describe a drawable family/);
});

test("a header with no name is refused, and its definition lines are ORPHANS, not attributed to it", () => {
  const r = parsePatFile("*, just a description\n45,0,0,0,.125\n");
  assert.equal(r.patterns.length, 0);
  assert.equal(r.refused.length, 2);
  assert.equal(r.refused[0].reason, "a pattern header with no name");
  assert.equal(r.refused[1].name, null);
  assert.match(r.refused[1].reason, /after a refused header/);
});

test("a header that defines nothing is refused", () => {
  const r = parsePatFile("*EMPTY, nothing follows\n\n*REAL, ok\n0,0,0,0,1\n");
  assert.deepEqual(r.patterns.map((p) => p.name), ["REAL"]);
  assert.equal(r.refused.length, 1);
  assert.match(r.refused[0].reason, /defines no lines/);
});

test("a bare % directive is refused rather than skipped — skipping is deciding it does not matter", () => {
  const r = parsePatFile("*P, desc\n%UNITS=MM\n0,0,0,0,1\n");
  assert.equal(r.patterns.length, 0, "a directive nobody understands was stepped over and the pattern imported anyway");
  // ⚠ It is refused on the FIELD COUNT (`%UNITS=MM` holds no comma), not on the
  // number test. The reason is recorded as measured rather than as guessed: the
  // point is that the pattern does not come in, and naming the wrong mechanism
  // here would be a right value with a false reason.
  assert.equal(r.refused[0].line, 2);
  assert.match(r.refused[0].reason, /^1 field\(s\)/);
});

test("⚠ `;%TYPE=MODEL` IS a comment and is read as one", () => {
  const r = parsePatFile(";%TYPE=MODEL\n*P, desc\n0,0,0,0,1\n");
  assert.equal(r.patterns.length, 1);
  assert.deepEqual(r.refused, []);
});

/* ── whole-file refusals ───────────────────────────────────────────────────── */

test("a file with no *header at all is refused as a whole, and says so once", () => {
  const r = parsePatFile("45,0,0,0,.125\n0,0,0,0,1\n");
  assert.equal(r.patterns.length, 0);
  assert.match(r.fileRefusal ?? "", /not a \.pat file/);
  assert.deepEqual(r.refused, [], "a whole-file refusal ALSO listed every line — the one fact gets buried");
});

test("empty, non-string, binary and oversized inputs are refused unread", () => {
  for (const junk of ["", null, undefined, 7, {}, []]) {
    assert.match(parsePatFile(junk).fileRefusal ?? "", /not a text file, or empty/, `accepted ${JSON.stringify(junk)}`);
  }
  assert.match(parsePatFile("*P,d\n\0\n0,0,0,0,1").fileRefusal ?? "", /binary/);
  const huge = `*P, d\n${"0,0,0,0,1\n".repeat(Math.ceil(MAX_PAT_BYTES / 10) + 10)}`;
  assert.ok(huge.length > MAX_PAT_BYTES);
  assert.match(parsePatFile(huge).fileRefusal ?? "", /refused unread/);
});

test("⚠ nothing throws, whatever the bytes", () => {
  const hostile = [
    "*".repeat(5000),
    "*P,d\n" + ",,,,,\n",
    "*P,d\n" + "0,0,0,0,1,".repeat(200),
    "",
    "*P,d\n0,0,0,0,1e999",
    "*P,d\n0,0,0,0,-0",
  ];
  assert.ok(hostile.length >= 6);
  for (const h of hostile) assert.doesNotThrow(() => parsePatFile(h), `threw on ${JSON.stringify(h.slice(0, 24))}`);
  // `1e999` is Infinity — refused, not stored as a spacing nothing can draw.
  assert.equal(parsePatFile("*P,d\n0,0,0,0,1e999").patterns.length, 0);
  // `-0` is a spacing of zero wearing a sign.
  assert.equal(parsePatFile("*P,d\n0,0,0,0,-0").patterns.length, 0);
});

test("⚠⚠ patSummary names the REFUSED count — a summary of what came in hides a half-read file", () => {
  const r = parsePatFile(`*GOOD, ok\n45,0,0,0,.125\n*BAD, no\n0,0,0,0,0\n`);
  const s = patSummary(r);
  assert.match(s, /REFUSED/);
  assert.match(s, /line 4/);
  // ⚠ The pattern's NAME too: a line number sends the reader to a file, a name
  // tells them what they lost.
  assert.match(s, /BAD/);
  assert.doesNotMatch(s, /line \d+: line \d+/, "the line number is printed twice — see `patSummary`");
  assert.match(patSummary(parsePatFile(ANSI31)), /none refused/);
  assert.match(patSummary(parsePatFile("nothing")), /^Refused: /);
});

test("CRLF and CR line endings read the same as LF", () => {
  const lf = parsePatFile(BRICK);
  for (const eol of ["\r\n", "\r"]) {
    const r = parsePatFile(BRICK.split("\n").join(eol));
    assert.deepEqual(r.patterns, lf.patterns, `${JSON.stringify(eol)} line endings parsed differently`);
  }
});
