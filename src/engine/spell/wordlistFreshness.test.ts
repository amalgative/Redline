import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

import { VERSION } from "../../version";

/**
 * **The generated word list must still agree with what generates it.**
 *
 * ⚠⚠ **It did not, for a day, and nothing could see it.** `wordlist.ts` was
 * generated at 10:31 on 2026-08-26; the rename to Amalgative Redline landed at
 * **17:02** the same day. `build-wordlist.mjs` was corrected, the artefact was
 * not, and the committed file went on saying *"Amalgative Editor's spell
 * checker"* — through a rename that was verified source → tests → bundle →
 * binary → UI, and through fifteen green commits after it.
 *
 * ⚠ **Nothing regenerates this file and nothing compared it to its generator.**
 * `multipage.pdf` has exactly that check (`fixtures.test.ts` re-runs its
 * generator and diffs the bytes); this 1 MB module had none, because
 * regenerating it needs a hunspell dictionary that a clone may not have.
 *
 * ⚠⚠ **So this checks the HEADER, which is the part that actually went stale,
 * and needs no dictionary at all.** The words come from `en_US.dic` and cannot
 * be re-derived here; the product name, the licence notices and the declared
 * count all can. A guard that needs a dictionary is a guard that gets skipped.
 *
 * ⚠ Every value is DERIVED — `VERSION.product` (itself written by
 * `version-sync` from `tauri.conf.json`), the texts in `tools/vendored.json`,
 * and the payload in the file itself. Nothing here is a remembered literal,
 * which is the whole reason the stale name survived: a hardcoded string agrees
 * with itself for ever. See `licensing/noticesShip.test.ts` for the other half.
 */
const WORDLIST = "src/generated/wordlist.ts";
const raw = existsSync(WORDLIST) ? readFileSync(WORDLIST, "utf8") : null;

/**
 * ⚠ Guarded on existence rather than assumed. The module is generated and
 * gitignored in no clone today, but a tree that has not run `npm run wordlist`
 * legitimately has no such file, and failing there would be a false alarm about
 * the wrong thing.
 */
const header = raw ? raw.slice(0, raw.indexOf("export const WORDS")) : "";

test("the word list exists and this guard has something to read", () => {
  // ⚠ A vacuity control: every assertion below short-circuits on a null `raw`,
  // so without this the file would pass green while checking nothing.
  assert.ok(raw, `${WORDLIST} is missing — run: npm run wordlist`);
  assert.ok(header.length > 0, "no header found before the WORDS export");
});

test("⚠⚠ the generated header names the CURRENT product, not the one it was built under", () => {
  if (!raw) return;
  assert.ok(
    header.includes(VERSION.product),
    `${WORDLIST}'s header does not name "${VERSION.product}". It was generated before a rename ` +
      `and nothing regenerates it. Run: npm run wordlist`,
  );
  // ⚠ The specific corpse, named: this is what the file actually said, and a
  // rename that leaves it behind must fail rather than merely not-pass.
  assert.ok(
    !header.includes("Amalgative Editor"),
    `${WORDLIST}'s header still carries the pre-2026-08-26 product name.`,
  );
});

test("⚠ every vendored notice in the header matches tools/vendored.json verbatim", () => {
  if (!raw) return;
  const declared: readonly { name: string; shipsIn?: string; text: string }[] = JSON.parse(
    readFileSync("tools/vendored.json", "utf8"),
  ).vendored;
  const mine = declared.filter((v) => v.shipsIn === WORDLIST);
  assert.ok(mine.length > 0, "tools/vendored.json declares no notice for the word list");
  for (const v of mine) {
    for (const line of v.text.split("\n").map((l) => l.trim()).filter((l) => l.length > 24)) {
      assert.ok(
        header.includes(line),
        `${WORDLIST}'s header has drifted from tools/vendored.json — missing: ${JSON.stringify(line.slice(0, 50))}. ` +
          `Run: npm run wordlist`,
      );
    }
  }
});

test("⚠ the count the header states matches the words the file actually carries", () => {
  if (!raw) return;
  const stated = /(\d+) words, expanded from/.exec(header);
  assert.ok(stated, "the header no longer states a word count");
  // ⚠ Counted off the payload rather than by importing it: the module is ~1 MB
  // and building a 107k Set to check a number would cost the suite real time.
  // The payload is ONE JSON string literal, so its separators are escaped.
  const payload = raw.slice(raw.indexOf("export const WORDS"));
  const actual = (payload.match(/\\n/g)?.length ?? 0) + 1;
  assert.equal(
    actual,
    Number(stated[1]),
    "the header's word count disagrees with the payload — the file was hand-edited or half-regenerated",
  );
});
