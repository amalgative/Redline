import { test } from "node:test";
import assert from "node:assert/strict";
import { bootLoad, bootMessage, bootWarnings, mayOverwrite, type BootOutcome } from "./bootLoad.ts";
import { parseSettingsChecked } from "./schema.ts";

/**
 * **A file we could not READ must not be overwritten either.**
 *
 * ## ⚠⚠⚠ THE DEFECT, MEASURED BEFORE ANY OF THIS WAS WRITTEN
 *
 * `degradedLoad.test.ts` beside this file covers the case where the file parses
 * and the SCHEMA replaces values. That fix lived inside `App.tsx`'s `.then()`,
 * and the loader ended `.catch(() => {})`. So a **rejected** `settingsLoad()`
 * skipped the entire body: `settingsDegradedRef` stayed `false`, the autosave
 * suppression never fired, and 800 ms after the next preference change the
 * default template was written over the user's file.
 *
 * ⚠ That is the OPPOSITE of the case the September work protected. A file the
 * schema mangles is at least a file we read. A file that fails to READ is one
 * whose contents are entirely unknown — every reason to refuse applies more
 * strongly — and it was the one path with no protection at all.
 *
 * ## ⚠⚠ THE CONTROLS ARE HALF THIS FILE, FOR THE SAME REASON AS NEXT DOOR
 *
 * A suppression that fires too widely means **nobody's preferences ever
 * persist**, which is a worse bug than the one being fixed and wears the shape
 * of a fix. `absent` (a first run) and a clean file MUST stay writable, and the
 * two tests that assert it are not evidence of the fix — they are what stops the
 * fix from being one.
 */

/* ── the defect ────────────────────────────────────────────────────────────── */

test("⚠⚠⚠ THE DEFECT: a REJECTED read is `unreadable`, and the file must NOT be overwritten", async () => {
  const outcome = await bootLoad(
    () => Promise.reject(new Error("Permission denied (os error 13)")),
    () => assert.fail("parse must not run when the read failed"),
  );
  assert.equal(outcome.kind, "unreadable");
  assert.equal(
    mayOverwrite(outcome),
    false,
    "a read failure was treated as writable — this is the defect, restored",
  );
});

test("⚠⚠ `bootLoad` NEVER rejects — the classification IS the error channel", async () => {
  /**
   * ⚠ If it could reject, every caller would need a `.catch`, and the `.catch`
   * that swallows is exactly what this replaces. Both throwing paths, plus a
   * `read` that throws SYNCHRONOUSLY rather than returning a rejected promise.
   */
  const rejected = await bootLoad(() => Promise.reject(new Error("io")), () => ({ value: 1 }));
  assert.equal(rejected.kind, "unreadable");

  const thrownSync = await bootLoad(
    () => {
      throw new Error("thrown, not returned");
    },
    () => ({ value: 1 }),
  );
  assert.equal(thrownSync.kind, "unreadable", "a synchronous throw in `read` must classify, not escape");

  const badParse = await bootLoad(
    () => Promise.resolve("{ not json"),
    (raw) => ({ value: JSON.parse(raw) as unknown }),
  );
  assert.equal(badParse.kind, "unparseable");
  assert.equal(mayOverwrite(badParse), false);
});

test("⚠ the ERROR is carried, not discarded — it is the only thing that says WHY", async () => {
  const err = new Error("Input/output error (os error 5)");
  const outcome = await bootLoad(() => Promise.reject(err), () => ({ value: 1 }));
  assert.equal(outcome.kind === "unreadable" && outcome.error, err);
  const [line] = bootWarnings(outcome, "Settings");
  assert.match(line!, /os error 5/, `the OS reason vanished: ${line}`);
  assert.match(line!, /^settings: /, "subsystem prefix — App.tsx's existing console.warn convention");
});

/* ── the controls that stop the fix from being the worse bug ───────────────── */

test("⚠⚠ THE CONTROL: nothing on disk is `absent`, and a first run MUST still save", async () => {
  const outcome = await bootLoad(() => Promise.resolve(null), () => assert.fail("no parse on absent"));
  assert.equal(outcome.kind, "absent");
  assert.equal(mayOverwrite(outcome), true, "a first-run user would never persist a preference again");
  assert.equal(bootMessage(outcome, "Settings"), null, "an empty config dir is not an error to report");
  assert.deepEqual(bootWarnings(outcome, "Settings"), []);
});

test("⚠⚠ THE CONTROL: a clean file is writable and reports nothing", async () => {
  const clean = JSON.stringify({ theme: { preset: "dark" }, signature: { name: "A. Lockwood" } });
  const outcome = await bootLoad(() => Promise.resolve(clean), (raw) => {
    const { settings, replaced } = parseSettingsChecked(JSON.parse(raw));
    return { value: settings, replaced };
  });
  assert.equal(outcome.kind, "loaded");
  assert.deepEqual(outcome.kind === "loaded" ? outcome.replaced : null, []);
  assert.equal(mayOverwrite(outcome), true, "a clean file must autosave exactly as before");
  assert.equal(bootMessage(outcome, "Settings"), null);
  assert.deepEqual(bootWarnings(outcome, "Settings"), []);
});

test("⚠ an EMPTY string is `absent` — parity with the `if (!raw) return` this replaced", async () => {
  /**
   * ⚠ Pinned rather than assumed. Overwriting a zero-byte file destroys nothing,
   * so the cautious reading and the historical one agree here; if a later session
   * decides a truncated write deserves protection, this test makes that a
   * deliberate change instead of a drift nobody noticed.
   */
  const outcome = await bootLoad(() => Promise.resolve(""), () => assert.fail("no parse on empty"));
  assert.equal(outcome.kind, "absent");
  assert.equal(mayOverwrite(outcome), true);
});

/* ── the September case still holds, through the new seam ──────────────────── */

test("⚠ a DEGRADED parse still suppresses the write-back, and still names the field", async () => {
  const raw = JSON.stringify({ behavior: { spellUserWords: "not an array" } });
  const outcome = await bootLoad(() => Promise.resolve(raw), (r) => {
    const { settings, replaced } = parseSettingsChecked(JSON.parse(r));
    return { value: settings, replaced };
  });
  assert.equal(outcome.kind, "loaded");
  assert.ok(outcome.kind === "loaded" && outcome.replaced.length > 0);
  assert.equal(mayOverwrite(outcome), false);
  assert.match(bootMessage(outcome, "Settings")!, /behavior\.spellUserWords/);
  assert.match(bootMessage(outcome, "Settings")!, /was not overwritten/);
});

test("⚠ the banner names ONE field and counts the rest — it is geometry-checked at 800 px", () => {
  const many: BootOutcome<unknown> = {
    kind: "loaded",
    value: null,
    replaced: [
      { path: "signature.name", was: 1, now: "" },
      { path: "customTools", was: [], now: [] },
      { path: "theme.preset", was: 1, now: "light" },
    ],
  };
  const msg = bootMessage(many, "Settings")!;
  assert.match(msg, /3 values could not be read \(signature\.name, …\)/);
  assert.ok(msg.length < 120, `too long for probe-savebanner's 800 px assertion: ${msg.length}`);
  assert.equal(bootWarnings(many, "Settings").length, 3, "every replaced field reaches the console");
});

/* ── fail closed ───────────────────────────────────────────────────────────── */

test("⚠⚠ AN UNKNOWN OUTCOME REFUSES THE WRITE — the default arm fails CLOSED", () => {
  /**
   * ⚠ This is the arm that makes a `kind` added later safe by default. The
   * original defect read the other way round: everything not explicitly degraded
   * was writable, so the one unhandled state was the destructive one.
   */
  const future = { kind: "quarantined" } as unknown as BootOutcome<unknown>;
  assert.equal(mayOverwrite(future), false, "an unhandled outcome was treated as writable");
  assert.match(bootMessage(future, "Settings")!, /could not be read/);
});

test("⚠ `subject` reaches both channels — Profiles is not Settings", () => {
  const outcome: BootOutcome<unknown> = { kind: "unreadable", error: new Error("io") };
  assert.match(bootMessage(outcome, "Profiles")!, /^Profiles file could not be read/);
  assert.match(bootWarnings(outcome, "Profiles")[0]!, /^profiles: /);
});
