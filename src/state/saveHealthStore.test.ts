import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { useSaveHealthStore, saveFailureMessage, saveFailureTooltip } from "./saveHealthStore";

/**
 * ⚠⚠ **Autosave's rejection handler was `() => {}`** — measured 2026-08-28 in
 * the release AppImage with the sidecar on a read-only path. Nine seconds of
 * failing ticks, no banner, no marker, nothing. This module is where the
 * condition now lives; `closeGuardWiring.test.ts` proves it is reached.
 */

const S = () => useSaveHealthStore.getState();
beforeEach(() => useSaveHealthStore.setState({ failures: {} }));

test("a document nobody has written is not failing", () => {
  assert.equal(S().reasonFor("doc"), null);
});

test("⚠ a failure is recorded WITH ITS REASON, verbatim", () => {
  S().fail("doc", "unable to open database file");
  assert.equal(
    S().reasonFor("doc"),
    "unable to open database file",
    "the reason is being replaced with a house sentence — a read-only share and a full disk " +
      "send a person to different places and this store cannot tell which it has",
  );
});

test("⚠⚠ the FIRST failure announces; the repeats do not — this is the anti-nagging rule", () => {
  assert.equal(S().fail("doc", "boom"), true, "the first failure of a run must announce");
  assert.equal(S().fail("doc", "boom"), false, "a repeat is announcing again — this nags every tick");
  assert.equal(S().fail("doc", "boom"), false, "…and again");
});

test("⚠ a repeat with a DIFFERENT reason updates the text but still does not announce", () => {
  S().fail("doc", "first");
  assert.equal(S().fail("doc", "second"), false, "re-interrupting to amend the wording is still nagging");
  assert.equal(S().reasonFor("doc"), "second", "the stored reason is stale — the tooltip would lie");
});

test("⚠⚠ a write that RESOLVES clears the condition, and the next failure announces again", () => {
  S().fail("doc", "boom");
  S().clear("doc");
  assert.equal(S().reasonFor("doc"), null, "a successful write left the failure marker standing");
  assert.equal(
    S().fail("doc", "boom"),
    true,
    "a document that recovered and failed again is not announcing — the person was last told " +
      "everything was fine",
  );
});

test("⚠ one document's failure is not another's", () => {
  S().fail("a", "boom");
  assert.equal(S().reasonFor("b"), null, "a failure is leaking across documents");
  S().clear("a");
  S().fail("b", "other");
  assert.equal(S().reasonFor("a"), null);
  assert.equal(S().reasonFor("b"), "other");
});

test("⚠ clearing something that was not failing is a no-op, and does not churn the store", () => {
  const before = S().failures;
  S().clear("never-failed");
  assert.equal(S().failures, before, "clear() replaced the map with an equal one — every tab re-renders");
});

test("⚠⚠ a closed document is FORGOTTEN, so a reused id cannot inherit a marker", () => {
  S().fail("doc", "boom");
  S().forget("doc");
  assert.equal(
    S().reasonFor("doc"),
    null,
    "a closed document's failure survives — the next document to take that id would claim, on its " +
      "tab, that a file on disk could not be written",
  );
});

test("⚠ the banner names the CONSEQUENCE, not only the failure", () => {
  const m = saveFailureMessage("failcase.pdf", "unable to open database file");
  assert.match(m, /"failcase\.pdf"/, "the banner does not say WHICH document");
  assert.match(m, /unable to open database file/, "the banner drops the reason");
  assert.match(
    m,
    /only in memory/,
    '"could not save" alone reads as a transient hiccup; the part that tells somebody not to close ' +
      "the document is that the work exists nowhere else",
  );
});

test("⚠⚠ the CONSEQUENCE comes before the name — the banner is cut, and the tail is what goes", () => {
  const m = saveFailureMessage("failcase.pdf", "unable to open database file");
  const clause = m.indexOf("only in memory");
  const name = m.indexOf('"failcase.pdf"');
  const reason = m.indexOf("unable to open database file");
  assert.ok(clause >= 0 && name >= 0 && reason >= 0, `a part went missing: ${m}`);
  assert.ok(
    clause < name && clause < reason,
    "the banner is still ellipsised at the app's 800px minWidth — 124 of 136 characters, measured " +
      "2026-08-30 in its own row — so whatever is last is what the user never reads. The consequence " +
      `must lead. ⚠ Before the row it was far worse (0 of 136 at 800px, 53 at the 1280px default), ` +
      `which is the history, not the current margin. Got: ${m}`,
  );
  assert.ok(
    m.slice(0, 40).includes("only in memory"),
    "the consequence must survive the first ~40 characters. ⚠ The justification CHANGED on " +
      "2026-08-30 and the budget did not: 40 was 'roughly all the 1280px default window can show', " +
      "which the own row made false — 1280px now shows all 136. It is kept as a HEADROOM budget " +
      "instead. 800px shows ~124, so a reason string ~12 characters longer than the one measured " +
      "starts eating the tail, and only a clause that leads comfortably survives that. Widening " +
      `this number needs a re-drive at 800px, not an argument. Got: ${JSON.stringify(m.slice(0, 40))}`,
  );
});

test("⚠ the tooltip drops the name — the tab already says which document it is", () => {
  const t = saveFailureTooltip("disk I/O error");
  assert.match(t, /disk I\/O error/);
  assert.match(t, /only in memory/);
  assert.ok(!t.includes('"'), `the tooltip is quoting a name it does not need: ${t}`);
});
