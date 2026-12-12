import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Which batch operations take a page range — asked of the ENGINE and of the
 * DIALOG, and required to be the same answer.
 *
 * ⚠⚠ **This is the drift a hand-written list produces, and this repo has already
 * shipped it twice.** `BatchOp` says an op is scoped by giving it a `pages`
 * field; `BatchDialog` says so with `SCOPED`, a set of strings — and nothing in
 * TypeScript connects the two, because one is a type and the other is a value.
 * When Rotate and Stamp were the only scoped ops the dialog wrote them out as
 * `kind === "rotate" || kind === "stamp"` in three separate places; Crop and
 * Headers & Footers made it four. An op that gains a range in the engine and is
 * missed here gets no field, no validation and no preview, and looks exactly
 * like an op that was never meant to have one.
 *
 * ⚠ **Source-text assertions, deliberately.** There is no DOM in this suite and
 * a type cannot be read at runtime, so this parses both files. That is weaker
 * than pinning behaviour and is said out loud rather than implied — it is the
 * same idiom `batchPreview.test.ts` uses, and for the same reason.
 */

const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

/** The `kind`s of `BatchOp` members that carry a `pages` field. */
function scopedInEngine(): Set<string> {
  const code = src("../engine/batch/batch.ts");
  const at = code.indexOf("export type BatchOp =");
  assert.ok(at > 0, "BatchOp has gone — has the union moved or been renamed?");
  const decl = code.slice(at, code.indexOf("\n/** Where a batch stamp lands", at));
  assert.ok(decl.length > 200, "the BatchOp union was not found whole");
  const found = new Set<string>();
  // Each member is `{ kind: "x"; … }`, one per `| {`; comments between members
  // are skipped by keying off the brace.
  for (const member of decl.split(/\|\s*\{/).slice(1)) {
    const body = member.slice(0, member.indexOf("\n  |") + 1 || undefined);
    const kind = /kind:\s*"([a-z]+)"/i.exec(body)?.[1];
    if (!kind) continue;
    if (/\bpages\?:\s*string/.test(body)) found.add(kind);
  }
  return found;
}

/** The `BatchKind`s the dialog's `SCOPED` set names. */
function scopedInDialog(): Set<string> {
  const code = src("./BatchDialog.tsx");
  const line = /const SCOPED:[^=]*=\s*new Set<BatchKind>\(\[([^\]]*)\]\)/.exec(code);
  assert.ok(line, "SCOPED has gone from BatchDialog — the page range has no single source");
  return new Set([...line[1].matchAll(/"([a-z]+)"/gi)].map((m) => m[1]));
}

test("⚠⚠ the dialog offers a page range for exactly the ops the engine scopes", () => {
  const engine = [...scopedInEngine()].sort();
  const dialog = [...scopedInDialog()].sort();
  assert.ok(engine.length >= 4, `only ${engine.length} scoped ops parsed — has BatchOp's shape changed?`);
  assert.deepEqual(
    dialog,
    engine,
    "an op with `pages` in BatchOp and no entry in SCOPED gets no field, no validation and no preview",
  );
});

test("⚠ every scoped op actually renders the field, and says what IT does", () => {
  /**
   * `SCOPED` is what enables the range; `pagesField` is what puts it on screen.
   * A kind in the set with no call renders nothing, and `pageRange` stays blank
   * — which reads as "this operation has no range" rather than as a bug.
   *
   * ⚠ The verbs are checked for being DISTINCT because the hint used to derive
   * its present tense from the past one — `verb === "turned" ? "turns" :
   * "stamps"` — so a third op would have told the user it stamps. Four dialogs
   * in this same file already shipped a sentence naming an operation they do
   * not perform.
   */
  const code = src("./BatchDialog.tsx");
  const calls = [...code.matchAll(/pagesField\("([a-z]+)",\s*"([a-z]+)"\)/g)];
  assert.equal(calls.length, scopedInDialog().size, "one field per scoped op");
  const past = calls.map((m) => m[1]);
  const present = calls.map((m) => m[2]);
  assert.equal(new Set(past).size, past.length, `two ops share a verb: ${past.join(", ")}`);
  assert.equal(new Set(present).size, present.length, `two ops share a present tense: ${present.join(", ")}`);
  const field = /const pagesField = \(([^)]*)\) => \(([\s\S]*?)\n  \);/.exec(code);
  assert.ok(field, "pagesField has gone");
  assert.match(field[1], /verb:[^,]*,\s*present:/, "both tenses are parameters…");
  assert.match(field[2], /\{present\}/, "…and the hint renders the one it was given");
});

test("⚠⚠ Run is refused for settings that cannot produce a file, BEFORE the folder is chosen", () => {
  /**
   * Driven, with every header and footer slot blank: Run was live — measured
   * `(0,162,255)`, the same fill a live Run has anywhere else — the app asked
   * for an output folder, and only then said "0 of 2 files → 0 outputs, 2
   * failed". `isEmptyHeaderFooter` had the answer the whole time; the conductor
   * already refuses it up front for a model; and the preview panel was printing
   * the runner's own "no header or footer to draw" immediately above the button
   * that was still inviting the click.
   *
   * ⚠ The rule this shares with the page range, in that field's own words:
   * being told after the output folder has been chosen is being told too late.
   */
  const code = src("./BatchDialog.tsx");
  const canRun = /const canRun =([\s\S]*?);\n/.exec(code);
  assert.ok(canRun, "canRun has gone from BatchDialog");
  for (const guard of ["!rangeProblem", "!configProblem"]) {
    assert.match(canRun[1], new RegExp(guard.replace("!", "!\\s*")), `Run must be gated by ${guard}`);
  }
  const problem = /const configProblem =([\s\S]*?);\n/.exec(code);
  assert.ok(problem, "configProblem has gone");
  assert.match(problem[1], /isEmptyHeaderFooter\(hf\)/, "…and it must ask the engine, not re-implement the check");
  assert.match(code, /\{configProblem && <p className="hint warn">/, "the reason is shown, not merely enforced");

  /**
   * ⚠ And the line above Run must not describe a batch that has been refused.
   * With `all` in the range it read "Draw the header and footer on pages all."
   * — `describeOp` echoing a range that names no page — under the red line
   * explaining that it names no page. Photographed; true of Rotate and Stamp
   * since they took a range.
   */
  const summary = /<strong>\s*\{rangeProblem \|\| configProblem([\s\S]{0,400}?)<\/strong>/.exec(code);
  assert.ok(summary, "the confirmation line must ask whether the batch CAN run before describing it");
  assert.match(summary[1], /cannot run/, "…and say so when it cannot");
  assert.match(summary[1], /describeOp\(op\)/, "…while still describing the op when it can");
});

test("⚠⚠ the batch dialog can say every setting its op carries — including the two tokens", () => {
  /**
   * The op has carried `color`, `fontSize` and `margin` since headers existed,
   * and `user`/`title` since the batch runner did. `batch.headers` exposes all
   * five to a model; `HeaderFooterDialog` gives a person the first three for a
   * single document. This dialog offered six text slots and nothing else — so a
   * batch drew in whatever colour and size the seed happened to hold, baked
   * permanently into files that leave the app, with no control saying so.
   *
   * ⚠ `{user}` was the sharp one: with no field to fill it, a slot of `{user}`
   * resolved to "" on every page of every file — a run that wrote forty files
   * and drew nothing, which is only visible in the report because `headerNote`
   * counts ink.
   */
  const code = src("./BatchDialog.tsx");
  const section = code.slice(code.indexOf('{kind === "headers" && ('));
  assert.ok(section.length > 500, "the headers section of the dialog has moved");
  for (const [label, binding] of [
    ["Font size", "hf.fontSize"],
    ["Margin (pt)", "hf.margin"],
    ["Colour", "hf.color"],
    ["{user}", "hfUser"],
    ["{title}", "hfTitle"],
  ]) {
    assert.ok(section.includes(`<span>${label}</span>`) || section.includes(`<span>{"${label}"}</span>`),
      `the headers section has no ${label} control`);
    assert.ok(section.includes(`value={${binding}}`), `${label} is not bound to ${binding}`);
  }
  assert.match(code, /\.\.\.\(hfUser\.trim\(\) \? \{ user: hfUser\.trim\(\) \} : \{\}\)/, "…and user reaches the op");
  assert.match(code, /\.\.\.\(hfTitle\.trim\(\) \? \{ title: hfTitle\.trim\(\) \} : \{\}\)/, "…and title too");
});

test("⚠⚠ the seed's own page list never becomes an invisible range inside the visible one", () => {
  /**
   * `HeaderFooterConfig.pages` is the in-app feature's page scope, settable
   * through `header.apply`, and `slotsForPage` returns NOTHING for a page it
   * excludes. Seeded into a batch it would sit underneath the Pages field: the
   * field would say every page, the report would agree, and the sheets a config
   * written for another document happened to exclude would come out blank.
   */
  const code = src("./BatchDialog.tsx");
  const seed = /const \[hf, setHf\] = useState<HeaderFooterConfig>\(([\s\S]*?)\n  \);/.exec(code);
  assert.ok(seed, "the header config's seeding has changed shape");
  assert.match(seed[1], /pages: _seedPages/, "the seed must drop `pages` rather than carry it into the batch");
});

test("⚠ the range and the preview are gated by the same set, not by two lists", () => {
  /**
   * `canPreview` and `rangeProblem` were each their own `kind === "rotate" ||
   * kind === "stamp"`. Two lists of the same thing drift: an op added to one
   * gets a range it cannot preview, or a preview of a range the dialog never
   * validated — and an unvalidated range is what wrote forty unchanged files
   * and reported success.
   */
  const code = src("./BatchDialog.tsx");
  for (const name of ["canPreview", "rangeProblem"]) {
    const line = new RegExp(`const ${name} =([^;]*);`).exec(code);
    assert.ok(line, `${name} has gone from BatchDialog`);
    assert.match(line[1], /SCOPED\.has\(kind\)/, `${name} must ask SCOPED rather than list kinds itself`);
  }
});
