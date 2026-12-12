import test from "node:test";
import assert from "node:assert/strict";
import { cssFontFamily } from "./cssFamily.ts";

test("⚠⚠ a single family is QUOTED, so names with digits and punctuation parse", () => {
  assert.equal(cssFontFamily("Font Awesome 5"), '"Font Awesome 5"');
  assert.equal(cssFontFamily("St. Ryde"), '"St. Ryde"');
  assert.equal(cssFontFamily("Arial"), '"Arial"');
  assert.equal(cssFontFamily('Odd "Name"\\'), '"Odd \\"Name\\"\\\\"', "quotes and backslashes escaped");
});

test("a stack or an already-quoted value passes through untouched — documents saved before §62", () => {
  assert.equal(cssFontFamily("Courier New, monospace"), "Courier New, monospace");
  assert.equal(cssFontFamily('"Helvetica Neue"'), '"Helvetica Neue"');
});

test("an empty family is still a usable value", () => {
  assert.equal(cssFontFamily(""), "sans-serif");
  assert.equal(cssFontFamily("  "), "sans-serif");
});
