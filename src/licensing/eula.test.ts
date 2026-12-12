import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EULA } from "./eula.ts";

/**
 * **The consent gate rests on `EULA.sha256`, and until this file nothing checked
 * that it describes `EULA.markdown`.**
 *
 * ⚠⚠ `core/gate.ts` re-prompts when `accepted.sha256 !== eula.sha256` — that
 * comparison IS the mechanism by which a changed agreement reaches a user again.
 * But `eula.ts` is GENERATED and VENDORED from the licence repo, and its
 * `sha256` is a literal. Nothing recomputed it: not `npm test` (there were no
 * licensing tests at all), and not the hub's `tools/sync.mjs`, which copies the
 * file without hashing it.
 *
 * So the failure this closes is: the generator emits changed `markdown` with a
 * stale `sha256` — a partial write, a bad merge, or a hand edit despite the
 * banner — the gate compares equal, **nobody is re-prompted**, and testers stay
 * bound to text they were never shown. It fails silently and in the direction
 * that matters legally.
 *
 * ⚠ This became live rather than theoretical on 2026-08-19: Manage's EULA was
 * reworded that day specifically BECAUSE a sha256 change forces re-consent, and
 * Editor's hash was asserted unchanged as part of that. That whole argument
 * assumes the hash tracks the text. This is what makes the assumption checkable.
 *
 * ⚠ It does NOT pin the hash to a constant. A pinned value would have to be
 * edited on every legitimate EULA revision, and an assertion routinely updated
 * to make the suite pass is not a guard. This recomputes, so it stays true
 * across revisions and fails only on incoherence.
 */
test("⚠⚠ EULA.sha256 is the sha256 OF EULA.markdown, not a literal nobody checks", () => {
  const computed = createHash("sha256").update(EULA.markdown, "utf8").digest("hex");
  assert.equal(
    EULA.sha256,
    computed,
    "the declared hash does not describe the agreement text. gate.ts compares this field to decide " +
      "whether to re-prompt, so a stale value means a CHANGED AGREEMENT SHIPS WITHOUT RE-CONSENT. " +
      "Fix it in the licence repo and re-vendor — do not edit eula.ts here.",
  );
});

/**
 * ⛔ FROM 0.7.5 THE DOCUMENT IS THE LICENCE, NOT AN AGREEMENT (decided 2026-10-20: 0.7.5 ships
 * open source, with the agreement removed). The two tests that stood here asserted the AGREEMENT's
 * shape — non-ASCII present (so the hash's encoding mattered), "BETA TEST LICENSE AGREEMENT" in
 * the text. Neither holds for the Apache text, which is pure ASCII; what replaces them is stronger,
 * because the licence is a KNOWN file: its hash is the ASF's own published digest, so a truncated,
 * reflowed or substituted text fails here by value, not by a length floor.
 * ⚠ The hash above still recomputes rather than pins — that test stays true for any document.
 */
/** The ASF's own file, https://www.apache.org/licenses/LICENSE-2.0.txt — its well-known digest. */
const ASF_APACHE_SHA256 = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30";

test("⛔ the compiled-in document is Redline's OPEN licence — the ASF's Apache-2.0 text, byte for byte", () => {
  assert.equal(EULA.kind, "open", "Redline's document is not the open licence — re-sync src/licensing from amalgative-support");
  assert.equal(EULA.spdx, "Apache-2.0");
  assert.equal(EULA.sha256, ASF_APACHE_SHA256, "the text is not the ASF's Apache-2.0 file, unedited");
  assert.equal(Buffer.byteLength(EULA.markdown, "utf8"), 11358, "a truncated licence can still hash — this is the size of the real one");
  assert.doesNotMatch(EULA.markdown, /BETA TEST LICENSE AGREEMENT|All rights reserved/i, "the beta agreement is back");
  // ⚠ Renamed 2026-08-26: Amalgative Editor -> Amalgative Redline. This line is
  // the ONLY thing in this repo that would have caught vendoring the wrong
  // product's document, and it fired on the sync that renamed it — which is
  // the guard working, not the guard being in the way.
  assert.equal(EULA.product, "Amalgative Redline", "this is another product's licence");
});
