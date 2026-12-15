import { test } from "node:test";
import assert from "node:assert/strict";
import { incrementLabel } from "./stampVars.ts";
import { getSymbol, SYMBOLS } from "./symbols.ts";

test("incrementLabel advances numeric, zero-padded, prefixed, and alpha sequences", () => {
  assert.equal(incrementLabel("1"), "2");
  assert.equal(incrementLabel("01"), "02");
  assert.equal(incrementLabel("09"), "10");
  assert.equal(incrementLabel("101"), "102");
  assert.equal(incrementLabel("W1"), "W2");
  assert.equal(incrementLabel("RTU-9"), "RTU-10");
  assert.equal(incrementLabel("BM-1"), "BM-2");
  assert.equal(incrementLabel("A"), "B");
  assert.equal(incrementLabel("Z"), "AA");
  assert.equal(incrementLabel("AZ"), "BA");
});

test("incrementLabel respects slash-separated part selection and leaves fixed values alone", () => {
  assert.equal(incrementLabel("1 / A-101", "first"), "2 / A-101");
  assert.equal(incrementLabel("9/A-101", "first"), "10/A-101");
  assert.equal(incrementLabel("OFFICE / 101", "last"), "OFFICE / 102");
  assert.equal(incrementLabel("CONF / A", "last"), "CONF / B");

  // Non-sequence labels remain unchanged.
  assert.equal(incrementLabel("100'-0\""), "100'-0\"");
  assert.equal(incrementLabel("#5"), "#5");
  assert.equal(incrementLabel("100.00"), "100.00");
});

test("symbol catalog includes upgraded editable callouts and new dynamic stamps", () => {
  const detail = getSymbol("detail-bubble");
  assert.equal(detail?.hasLabel, true);
  assert.equal(detail?.defaultLabel, "1 / A-101");
  assert.equal(detail?.autoIncrement, true);
  assert.equal(detail?.incrementPart, "first");

  const keynote = getSymbol("keynote");
  assert.equal(keynote?.autoIncrement, true);

  const room = getSymbol("room-tag");
  assert.equal(room?.autoIncrement, true);
  assert.equal(room?.incrementPart, "last");

  for (const id of ["dyn-approved", "dyn-count", "dyn-alpha"]) {
    assert.ok(SYMBOLS.some((s) => s.id === id), `missing ${id}`);
  }
});
