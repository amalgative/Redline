import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ANTHROPIC_VERSION } from "./anthropic.ts";

/**
 * The `anthropic-version` header is declared TWICE, in two languages, and only
 * one of them ships.
 *
 * ## ⚠⚠⚠ THE DRIFT IS INVISIBLE FROM EITHER SIDE
 *
 * `src/engine/ai/providers/anthropic.ts` exports `anthropicHeaders()`, built
 * from `ANTHROPIC_VERSION`. It is unit-tested and **has no caller** — found by
 * `tools/door-census.mjs` on 2026-09-05, not by anyone reading the file.
 *
 * The headers the product actually sends are assembled in **Rust**:
 * `src-tauri/src/ai/mod.rs`'s `auth_headers`, with the version as a **hardcoded
 * literal**.
 *
 * ▶▶ So bumping `ANTHROPIC_VERSION` here turns every TypeScript test green while
 * **the request over the wire is unchanged**. Neither side can see the other,
 * which is this repo's "two instruments pointed the same way" family crossing a
 * language boundary. ▶ the owner chose a parity test over deleting either copy,
 * 2026-09-05.
 *
 * ## ⚠⚠ WHY THIS READS RUST TEXT, which is not something else here does
 *
 * There is no shared artefact to compare against — the Rust literal is inside a
 * `match` arm, and generating one from the other would be a build step for two
 * short strings. Reading the file is cruder and it FAILS LOUDLY when the shape
 * changes, which is the behaviour that matters: a parity check that silently
 * stops finding the literal would be worse than no check at all, so the
 * "did we find it" assertion below is separate from the "do they match" one.
 *
 * ⚠ `cargo` is NOT in `npm test` (it needs a distrobox), so this is the only
 * gate that sees both sides at once.
 */

const RUST = fileURLToPath(
  new URL("../../../../src-tauri/src/ai/mod.rs", import.meta.url),
);

test("⚠⚠ the anthropic-version literal in Rust matches ANTHROPIC_VERSION", () => {
  const src = readFileSync(RUST, "utf8");
  const m = src.match(/\("anthropic-version",\s*"([^"]+)"/);
  /*
   * ⚠ The vacuity check FIRST and on its own line. If the Rust file is
   * reformatted and this regex stops matching, the comparison below would have
   * nothing to compare and could pass forever — a parity test that has quietly
   * stopped reading one of its two sides.
   */
  assert.ok(m, `no anthropic-version literal found in ${RUST} — this test is no longer reading Rust`);
  assert.equal(
    m[1],
    ANTHROPIC_VERSION,
    `Rust sends "${m[1]}" and TypeScript declares "${ANTHROPIC_VERSION}". ` +
      "The Rust literal is what actually ships; the TS constant is not called by anything.",
  );
});

test("⚠ …and Rust still sends x-api-key for Anthropic — the credential name", () => {
  // ⚠ Its own comment: "each provider names its credential differently, and
  // getting it wrong is a 401 that looks like a bad key". Worth pinning beside
  // the version, since both live in the same `match` arm and move together.
  const src = readFileSync(RUST, "utf8");
  assert.match(src, /\("x-api-key",/, "the Anthropic credential header is no longer x-api-key");
});
