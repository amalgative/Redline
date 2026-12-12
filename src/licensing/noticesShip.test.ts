import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

import { NOTICES, LICENSE_TEXTS } from "../generated/notices";

/**
 * **A vendored asset that ships must carry its notice INTO THE APP.**
 *
 * ⚠⚠ **This exists because the word list shipped for two weeks with no notice
 * anywhere.** `build-wordlist.mjs` wrote SCOWL's and the affix file's licences
 * into `generated/wordlist.ts`'s header and that looked like compliance — the
 * text was right there in the file. **Vite's minifier strips comments**, so
 * neither reached `dist/`: measured 2026-08-27, absent from every shipped file,
 * while ~107k SCOWL-derived words shipped in the AppImage. SCOWL requires its
 * notice "in all copies"; the affix BSD requires the conditions AND the
 * disclaimer reproduced in binary form.
 *
 * ⚠ The lesson generalises past this asset: **a comment is not a deliverable.**
 * Anything a build must SHIP has to be asserted against what the build EMITS,
 * not against the source that was supposed to produce it. `bundle-audit.mjs`
 * makes the same check one layer down, against `dist/` itself.
 *
 * ⚠ These tests read `tools/vendored.json` rather than restating the texts. A
 * copy here would be a second place for them to drift, which is the shape of
 * the original defect: two records of one obligation, neither checked.
 */
const DECLARED: readonly {
  name: string;
  version?: string;
  license: string;
  shipsIn?: string;
  text: string;
  /** The written source offer — its shipped text gains a generated list (see below). */
  offer?: boolean;
}[] = JSON.parse(readFileSync("tools/vendored.json", "utf8")).vendored;

test("tools/vendored.json declares at least one asset, or this guard proves nothing", () => {
  // ⚠ A vacuity control. Every assertion below sweeps DECLARED, so an empty
  // list would make the whole file pass while guarding nothing at all.
  assert.ok(DECLARED.length > 0, "no vendored declarations — did the file lose its entries?");
});

test("⚠⚠ every vendored notice reaches the generated module the app renders", () => {
  for (const v of DECLARED) {
    const notice = NOTICES.find((n) => n.name === v.name);
    assert.ok(notice, `${v.name} is declared vendored but absent from NOTICES — it would ship unattributed`);
    assert.equal(notice.source, "vendored");
    assert.equal(notice.license, v.license);
    assert.notEqual(notice.textIndex, null, `${v.name} has no licence TEXT in the module; a name is not a notice`);
    if (v.offer) {
      // The written source offer ships its declared words FOLLOWED BY the list of libraries
      // it covers, which `tools/notices.mjs` generates from the copyleft entries — a typed
      // list would be one more thing to forget. `ocrCredits.test.ts` holds the list itself.
      assert.ok(
        LICENSE_TEXTS[notice.textIndex!]!.startsWith(`${v.text}\n\nLibraries (`),
        `${v.name}'s shipped text does not open with the declared offer followed by its list — regenerate with: npm run notices`,
      );
      continue;
    }
    assert.equal(
      LICENSE_TEXTS[notice.textIndex!],
      v.text,
      `${v.name}'s shipped text differs from tools/vendored.json — regenerate with: npm run notices`,
    );
  }
});

test("⚠ the affix licence ships its CONDITIONS and DISCLAIMER, not a one-line summary", () => {
  // The header this replaced said only "Copyright 1993, Geoff Kuenning ... (BSD)".
  // Clause 2 requires the conditions and the disclaimer in a BINARY
  // redistribution, so the summary would not have discharged it even unstripped.
  const affix = DECLARED.find((v) => /affix/i.test(v.name));
  assert.ok(affix, "the affix declaration is gone");
  const shipped = LICENSE_TEXTS[NOTICES.find((n) => n.name === affix.name)!.textIndex!];
  for (const required of [
    "Redistributions in binary form must reproduce the above copyright",
    "THIS SOFTWARE IS PROVIDED BY GEOFF KUENNING AND CONTRIBUTORS",
    "SUCH DAMAGE.",
  ]) {
    assert.ok(shipped.includes(required), `the affix notice is missing: ${required}`);
  }
});

test("⚠⚠ an asset that ships must be DECLARED — the word list is the one that was not", () => {
  const WORDLIST = "src/generated/wordlist.ts";
  // ⚠ Guarded on existence rather than assumed: the module is generated, and a
  // clone that has not run `npm run wordlist` legitimately has no such file.
  if (!existsSync(WORDLIST)) return;
  const covering = DECLARED.filter((v) => v.shipsIn === WORDLIST);
  assert.ok(
    covering.length >= 2,
    `${WORDLIST} ships ~107k SCOWL-derived words; both its notices must be declared, found ${covering.length}`,
  );
});
