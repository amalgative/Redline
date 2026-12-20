import { test } from "node:test";
import assert from "node:assert/strict";
import { AEC_TERMS } from "./aecTerms.ts";

test("AEC_TERMS are strictly lowercase and include core AEC/MEP/structural abbreviations", () => {
  assert.ok(AEC_TERMS.length >= 160, `expected >= 160 terms, got ${AEC_TERMS.length}`);
  for (const term of AEC_TERMS) {
    assert.equal(term, term.toLowerCase(), `term must be lowercase: ${term}`);
    assert.ok(term.length >= 2, `term too short: ${term}`);
  }
  const set = new Set(AEC_TERMS);
  for (const req of ["gfci", "vav", "rtu", "nfpa", "ibc", "ashrae", "epdm", "tpo", "firestop", "unistrut", "bioswale"]) {
    assert.ok(set.has(req), `missing expected term: ${req}`);
  }
});
