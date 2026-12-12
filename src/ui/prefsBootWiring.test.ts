import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripComments } from "../engine/testing/stripComments.ts";

/**
 * The four persisted-preference files — `settings.json`, `profiles.json`,
 * `recent.json`, `session.json` — must not be overwritten with what a failed
 * load left behind.
 *
 * ⚠ It was two when this file was written, on the day the settings defect was
 * closed. The list is here rather than derived because there is nothing to
 * derive it FROM: a boot loader is an effect in a component, and nothing in
 * TypeScript connects `recentLoad` to `recentSave`. **A file added to one and
 * not the other compiles, runs, and quietly persists an empty store over the
 * user's own** — the same silent-whitelist shape as `autosaveWiring.test.ts`'s
 * store list and `batchScope.test.ts`'s dialog-versus-type list.
 *
 * ## ⚠⚠⚠ WHY THIS IS PINNED BY SOURCE TEXT
 *
 * `engine/settings/bootLoad.test.ts` proves the DECISIONS: a rejected read is
 * `unreadable`, `mayOverwrite` refuses it, and the two controls keep the refusal
 * from meaning "nobody's preferences ever save". None of that is worth anything
 * if `App.tsx` does not route through it — and **`App()` is rendered by no test
 * in this tree**, so nothing else here can tell.
 *
 * ⚠⚠ That gap is not hypothetical; it is the exact history of this defect. The
 * September fix put the right rule in the right place INSIDE `.then()` and left
 * `.catch(() => {})` beneath it, so the one path with no protection was the one
 * where the file exists and could not be read. A unit test of the rule would
 * have passed on every day the bug was live.
 *
 * ⚠ Comments are stripped with `engine/testing/stripComments.ts` and NOT by
 * regex — this file's own doc comments quote `settingsLoad()` and
 * `profilesLoad()`, which is precisely the text the absence assertion below
 * looks for. The strip is asserted non-vacuous first, because an absence
 * assertion over a lossy stripper reports clean over source it never saw.
 */

const APP = readFileSync(fileURLToPath(new URL("./App.tsx", import.meta.url)), "utf8");
const CODE = stripComments(APP);

/** The brace-matched slice that starts at the first `{` at or after `from`. */
function balanced(source: string, from: number): string {
  const start = source.indexOf("{", from);
  assert.notEqual(start, -1, `no { after index ${from}`);
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  assert.fail(`unbalanced { from index ${start}`);
}

/**
 * The body of the `store.subscribe(…)` callback that encloses `write`.
 *
 * ⚠ Anchored on the WRITE and walked backwards, not on the subscribe: there are
 * four `useSettingsStore.subscribe(` calls in `App.tsx` and only one of them
 * persists anything. Anchoring on the first would have measured the theme
 * applier and passed no matter what the autosave did.
 */
function writeBackBody(write: string, store: string): string {
  const at = CODE.indexOf(write);
  assert.notEqual(at, -1, `${write} not found in App.tsx`);
  const sub = CODE.lastIndexOf(`${store}.subscribe(`, at);
  assert.notEqual(sub, -1, `no enclosing ${store}.subscribe( before ${write}`);
  const body = balanced(CODE, sub);
  assert.ok(body.includes(write), `the enclosing ${store}.subscribe( body does not contain ${write}`);
  return body;
}

/* ── non-vacuity, first ────────────────────────────────────────────────────── */

test("the parse finds all four write-backs and the strip did not eat the file", () => {
  /**
   * ⚠ Every assertion below is an ABSENCE or a containment over `CODE`. If the
   * stripper desynchronised — it does not parse regex literals, and says so —
   * `CODE` would be a truncated file in which everything is absent and every
   * later test passes while measuring nothing.
   */
  assert.ok(CODE.length > APP.length * 0.5, `stripComments removed ${100 - Math.round((CODE.length / APP.length) * 100)}% of App.tsx`);
  assert.ok(CODE.includes("export default function App()"), "the component itself is gone from the stripped source");
  assert.ok(writeBackBody("settingsSave(", "useSettingsStore").length > 100);
  assert.ok(writeBackBody("profilesSave(", "useProfilesStore").length > 100);
  assert.ok(writeBackBody("recentSave(", "useRecentFilesStore").length > 100);
  assert.ok(writeBackBody("sessionSave(", "useSessionStore").length > 100);
  assert.ok(CODE.includes("bootLoad("), "nothing in App.tsx calls bootLoad at all");
});

/* ── the guard ─────────────────────────────────────────────────────────────── */

test("⚠⚠⚠ neither preference file is loaded WITHOUT the classifier", () => {
  /**
   * A bare `settingsLoad()` is the defect: its rejection has to be handled at
   * the call site, and the handler that was there converted it into silence.
   * Passing the loader INTO `bootLoad` is what makes the rejection a value
   * nobody can accidentally discard.
   *
   * ⚠ **Deliberately strict, and measured to be.** Mutating the call to
   * `bootLoad(async () => await settingsLoad(), …)` fails this test, and that
   * wrapper is harmless. It is refused anyway: telling a harmless wrapper from a
   * swallowing one is exactly the judgement this guard exists to remove, and
   * `bootLoad(settingsLoad, …)` is one character shorter than the thing it
   * rejects.
   */
  for (const [loader, file] of [
    ["settingsLoad", "settings.json"],
    ["profilesLoad", "profiles.json"],
    ["recentLoad", "recent.json"],
    ["sessionLoad", "session.json"],
  ] as const) {
    assert.ok(
      !new RegExp(`\\b${loader}\\s*\\(`).test(CODE),
      `${loader}() is called directly in App.tsx. A rejected load is then handled at the ` +
        `call site, which is how the default template came to be written over ${file}. ` +
        `Pass it to bootLoad(${loader}, …) instead.`,
    );
    assert.ok(
      CODE.includes(`bootLoad(${loader},`),
      `${loader} is not passed to bootLoad — nothing classifies a failed read of ${file}`,
    );
  }
});

test("⚠⚠⚠ and NO boot loader swallows its own rejection one layer down", () => {
  /**
   * ⚠⚠⚠ **THIS IS THE LAYER THE REST OF THIS FILE COULD NOT SEE, AND ONE LOADER
   * WAS SWALLOWING THERE.** `sessionLoad` in `ipc/commands.ts` ended
   * `.catch(() => null)`, so a failed `session_load` arrived at `bootLoad` as
   * `null` — classified `absent`, a first run — and `mayOverwrite` said yes.
   * **The guard above was in place, correct, and inert**, because the failure had
   * been converted to a plausible answer before it reached the thing checking
   * for failures. `settingsLoad`, `profilesLoad` and `recentLoad` never had it,
   * which is why one fix worked for three files and did nothing for the fourth.
   *
   * ▶ Found by reading `commands.ts` while doing something else, not by any
   * guard. **Two instruments pointed at the same LAYER agree with each other**;
   * the audit's grep, this file's source checks and `bootLoad`'s own tests were
   * all above the swallow.
   *
   * ⚠ The loader names are read out of `App.tsx`'s `bootLoad(…)` calls rather
   * than listed, so a fifth persisted file is covered the moment it is wired.
   */
  const loaders = [...CODE.matchAll(/bootLoad\(\s*(\w+)\s*,/g)].map((m) => m[1]!);
  assert.ok(
    loaders.length >= 4,
    `only ${loaders.length} bootLoad(...) call(s) found in App.tsx — the parse broke`,
  );
  const ipc = stripComments(
    readFileSync(fileURLToPath(new URL("../ipc/commands.ts", import.meta.url)), "utf8"),
  );
  assert.ok(ipc.includes("export async function settingsLoad"), "the strip ate ipc/commands.ts");

  const swallowing: string[] = [];
  for (const name of loaders) {
    const at = ipc.indexOf(`export async function ${name}(`);
    assert.notEqual(at, -1, `${name} is passed to bootLoad but not defined in ipc/commands.ts`);
    const body = ipc.slice(at, ipc.indexOf("\n}", at));
    if (/\.catch\(/.test(body)) swallowing.push(name);
  }
  assert.deepEqual(
    swallowing,
    [],
    `${swallowing.join(", ")} catches its own rejection, so bootLoad sees \`null\` — which it ` +
      `classifies as ABSENT, a first run, and the write-back is NOT suppressed. The guard above ` +
      `is then correct and inert.`,
  );
});

test("⚠⚠ every write-back is gated on its own degraded flag", () => {
  const cases = [
    { write: "settingsSave(", store: "useSettingsStore", ref: "settingsDegradedRef", file: "settings.json" },
    { write: "profilesSave(", store: "useProfilesStore", ref: "profilesDegradedRef", file: "profiles.json" },
    { write: "recentSave(", store: "useRecentFilesStore", ref: "recentDegradedRef", file: "recent.json" },
    { write: "sessionSave(", store: "useSessionStore", ref: "sessionDegradedRef", file: "session.json" },
  ];
  for (const c of cases) {
    const body = writeBackBody(c.write, c.store);
    assert.ok(
      body.includes(`${c.ref}.current`),
      `the ${c.write.slice(0, -1)} subscription does not read ${c.ref}, so a boot that could not ` +
        `read ${c.file} is written over 800 ms after the next change.`,
    );
    // ⚠ The order is load-bearing: a check AFTER the write is not a check.
    assert.ok(
      body.indexOf(`${c.ref}.current`) < body.indexOf(c.write),
      `${c.ref} is read AFTER ${c.write} in the same body — the save has already been scheduled`,
    );
  }
});

test("⚠⚠ a degraded flag is only ever set from `mayOverwrite`, never by hand", () => {
  /**
   * ⚠ This is the arm that catches the ORIGINAL shape coming back. The flag used
   * to be set by hand, inside one branch of the `.then()`, once per case somebody
   * had thought of — and the case nobody had thought of was the destructive one.
   * `mayOverwrite` fails closed; a hand-written `= true` in one branch does not
   * make the other branches safe.
   */
  const assignments = [...CODE.matchAll(/\b(\w*DegradedRef)\.current\s*=\s*([^;]+);/g)];
  assert.ok(assignments.length >= 4, `found ${assignments.length} degraded-flag assignments, expected at least 4`);
  for (const [, ref, rhs] of assignments) {
    assert.ok(
      rhs!.includes("mayOverwrite("),
      `${ref}.current = ${rhs!.trim()} — set by hand rather than from mayOverwrite(). ` +
        `Every outcome the hand-written branch does not name stays writable, which is the defect.`,
    );
  }
});
