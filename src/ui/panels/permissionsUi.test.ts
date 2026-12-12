import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PERMISSION_BITS, refusalReason, type Capability } from "../../engine/security/permissions.ts";

/**
 * §H7.2's UI half: *"Grey the controls with a stated reason ('the author
 * disallowed copying'), never silently no-op."*
 *
 * ⚠ The thing worth guarding is not that a control is disabled — it is that
 * the **tooltip and the engine's refusal are the SAME SENTENCE**. Two
 * independently-worded messages for one condition drift, and then the tooltip
 * says one thing while the error says another. Both come from `refusalReason`.
 */

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const FORMS = read("./FormsPanel.tsx");
const PROPS = read("./FileProperties.tsx");
const HOOK = read("./usePermissions.ts");

test("⚠ the scan is not vacuous — the panels really were read", () => {
  assert.ok(FORMS.length > 2000 && PROPS.length > 1000 && HOOK.length > 500);
  assert.match(FORMS, /usePermissions/, "FormsPanel does not consult permissions at all");
  assert.match(PROPS, /usePermissions/, "FileProperties does not consult permissions at all");
});

test("⚠⚠ the disabled control's TOOLTIP is the engine's own refusal sentence", () => {
  // `formsDenied` IS `perms.reasonFor("fillForms")`, which is `refusalReason`.
  // Nothing in the panel writes its own wording.
  assert.match(FORMS, /const formsDenied = perms\.reasonFor\("fillForms"\)/);
  assert.match(FORMS, /title=\{formsDenied \?\?/, "the tooltip must fall back to the refusal sentence");
  assert.match(HOOK, /reasonFor: \(cap\) => \(isAllowed\(permissions, cap\) \? undefined : refusalReason\(cap\)\)/);
});

test("⚠ the control is DISABLED, not merely explained", () => {
  assert.match(FORMS, /disabled=\{!activeDocId \|\| busy \|\| !!formsDenied\}/);
  assert.match(FORMS, /disabled=\{busy \|\| !!formsDenied\}/, "the per-field delete must be disabled too");
});

test("⚠ the reason is stated IN THE PANEL, not only on hover", () => {
  // A user who never hovers would otherwise see only dead buttons.
  assert.match(FORMS, /\{formsDenied && <p className="pnl-note err">\{formsDenied\}<\/p>\}/);
});

test("⚠⚠ FormsPanel uses `allows`/`reasonFor`, never the raw fillForms BIT", () => {
  // Table 22's second door: bit 6 (annotate) permits form filling as well, so
  // reading the bit would disable the panel on documents the author allowed.
  assert.ok(
    !/permissions\.fillForms/.test(FORMS),
    "FormsPanel reads the raw bit — it must go through `allows`, which honours the second door",
  );
});

test("⚠ File Properties reports restrictions SEPARATELY from encryption", () => {
  // Encrypted and restricted are different questions: an encrypted file can
  // allow everything and an unencrypted one can be unrestricted.
  assert.match(PROPS, /The author restricted this document/);
  assert.match(PROPS, /The author placed no restrictions/);
  assert.match(PROPS, /perms\.loaded/, "it must not report anything before the answer arrives");
});

test("every capability has a user-facing label — no identifiers leak into the panel", () => {
  const labels = PROPS.slice(PROPS.indexOf("CAPABILITY_LABEL"), PROPS.indexOf("export function FileProperties"));
  for (const cap of Object.keys(PERMISSION_BITS) as Capability[]) {
    assert.match(labels, new RegExp(`${cap}:`), `${cap} has no label`);
  }
  // The labels are prose, not code names.
  assert.match(labels, /copying text and graphics/);
  assert.match(labels, /full-resolution printing/);
});

test("⚠⚠ the hook is OPTIMISTIC while loading — the engine is the enforcement", () => {
  // Defaulting to "restricted" would grey every control on every document for
  // a frame, which reads as a broken app. The worst case of the other default
  // is a briefly-enabled control whose press hits `assertAllowed` anyway.
  assert.match(HOOK, /useState<Permissions>\(\{ \.\.\.ALL_ALLOWED \}\)/);
  assert.match(HOOK, /The UI is the courtesy;\s*\n\s*\* the engine is the enforcement/);
});

test("⚠ a late answer for a PREVIOUS document cannot grey the current one", () => {
  assert.match(HOOK, /let cancelled = false/);
  assert.match(HOOK, /if \(!cancelled\)/);
  assert.match(HOOK, /return \(\) => \{\s*\n\s*cancelled = true;/);
});

test("the refusal sentences the UI shows are the ones the engine produces", () => {
  // Sanity: `refusalReason` really yields a showable sentence for the two
  // capabilities the UI currently gates on.
  for (const cap of ["fillForms", "copy"] as Capability[]) {
    const r = refusalReason(cap);
    assert.ok(r.length > 40);
    assert.match(r, /author of this document disallowed/);
  }
});

test("⚠⚠ usePermissions is called ABOVE every early return — a hook after one UNMOUNTS THE APP", () => {
  // Measured, not theoretical: placed after `if (!docId || !props) return null`
  // this hook ran on some renders and not others, React detected the changed
  // hook order, and the whole app unmounted — `root` empty, every gate green.
  // Same class as the zustand selector that took <App> down on mount.
  for (const [file, src] of [["FileProperties.tsx", PROPS], ["FormsPanel.tsx", FORMS]] as const) {
    const hook = src.indexOf("usePermissions(");
    // The CALL, not the import line.
    const call = src.indexOf("usePermissions(", src.indexOf("export function"));
    assert.ok(hook !== -1 && call !== -1, `${file}: no usePermissions call found`);
    const body = src.slice(src.indexOf("export function"), call);
    const earlyReturn = /\n\s*if\s*\([^)]*\)\s*return\b/.exec(body);
    assert.equal(
      earlyReturn,
      null,
      `${file}: usePermissions is called AFTER an early return ("${earlyReturn?.[0].trim()}") — ` +
        `React will unmount the app when the branch flips`,
    );
  }
});

/* ── §H6: the SAME house rule, applied to the signed-document refusal ─────── */

const SIGS = read("./SignaturesPanel.tsx");

test("⚠ the Signatures scan is not vacuous — the panel really was read", () => {
  assert.ok(SIGS.length > 2000);
  assert.match(SIGS, /usePermissions/, "SignaturesPanel does not consult permissions at all");
  assert.match(SIGS, /armFieldPlacement/, "SignaturesPanel cannot place a field at all");
});

test("⚠⚠ the §H6 refusal sentence comes from the ENGINE, not written again in the panel", () => {
  // `signedRefusal` builds the one sentence four write paths throw. A panel
  // that phrased its own tooltip would promise one refusal while the engine
  // threw another — the same drift `refusalReason` exists to prevent.
  assert.match(SIGS, /import \{ signedRefusal \}/);
  assert.ok(
    !/would invalidate the signature/.test(SIGS),
    "the panel hand-writes the refusal wording instead of asking the engine for it",
  );
});

test("⚠ Add Signature Field is DISABLED with that sentence as its tooltip", () => {
  assert.match(SIGS, /disabled=\{!activeDocId \|\| busy \|\| !!addDenied\}/);
  assert.match(SIGS, /title=\{addDenied \?\?/, "the tooltip must fall back to the refusal sentence");
});

test("⚠ the signed-document reason is stated IN the Signatures panel, not only on hover", () => {
  assert.match(SIGS, /\{addDenied && <div className="pnl-note err">\{addDenied\}<\/div>\}/);
});

test("⚠⚠ the placement refusal is SHOWN, never swallowed — the error rides the outcome event", () => {
  // §H6's rule is only worth anything if the user is told why nothing happened.
  assert.match(SIGS, /setNote\(e\.error \?\?/);
  assert.match(FORMS, /setNote\(e\.error \?\?/);
});

/**
 * ⚠⚠ **INVERTED 2026-09-09 (rule 17)** — it pinned *"Nothing here has been
 * checked cryptographically"*, which verification made false.
 *
 * ⚠ The DOUBLE GUARD is the point and it is kept: this is asserted here as well
 * as in `panelWiring.test.ts` because adding form fields must not be able to
 * weaken the sentence that keeps this panel honest (§H6.4). Only the sentence
 * changed; the reason for guarding it did not.
 */
test("⚠⚠ the panel still says what it does NOT check", () => {
  assert.match(SIGS, /revoked/i, "the revocation caveat is gone");
  assert.match(SIGS, /chain/i, "the chain-building caveat is gone");
  // ⚠ "Verified" is a LABEL for a checked signature and is legitimate now.
  // What must never appear is an unconditional claim in prose.
  assert.ok(
    !/\bthis signature is valid\b/i.test(SIGS),
    "the panel must never assert validity in prose — only as a label for a checked one",
  );
});
