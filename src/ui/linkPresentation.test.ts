import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripComments } from "../engine/testing/stripComments.ts";

/**
 * **How a PDF's own links are PRESENTED — and two ways this app was wrong about
 * them.** Both reported by the owner on macOS, 2026-09-08, with a screenshot.
 *
 * ## ⚠⚠⚠ 1 · A BOX AROUND EVERY LINK
 *
 * `drawHyperlinks` painted a dashed outline and a wash over EVERY hyperlink on
 * every visible sheet, always. On a document whose links are ordinary body text
 * — a transcript, a spec full of cross-references — that is a box around every
 * blue phrase on the page.
 * ▶ Measured on his file: **six `/Link` annotations, every one carrying
 * `/Border [0 0 0]`** — a PDF saying, explicitly, *draw no border*. We drew one
 * anyway. The outline is an authoring affordance and now follows the cursor.
 *
 * ## ⚠⚠⚠ 2 · "6× Link … can't be selected or edited yet"
 *
 * The import banner named `/Link` among the annotations it could not make
 * editable. **The sentence was false about it**: `importDocumentLinks` runs on
 * every open and puts those six into the Links panel, listed and clickable. It
 * described the one annotation type this app handles BETTER than the rest.
 *
 * ⚠ Both are checked by SOURCE TEXT because neither can be rendered here — this
 * repo has no jsdom. `probe-links.mjs` drives the visible half.
 */

const src = (rel: string) => stripComments(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8"));
const VIEWPORT = src("./Viewport.tsx");
const APP = src("./App.tsx");

test("⚠⚠⚠ only the HOVERED link is outlined", () => {
  const at = VIEWPORT.indexOf("function drawHyperlinks(");
  assert.notEqual(at, -1, "drawHyperlinks is gone — this guard is measuring nothing");
  const body = VIEWPORT.slice(at, VIEWPORT.indexOf("\n  }", at));
  assert.ok(body.includes("strokeRect("), "the parse found no drawing at all");
  assert.match(
    body,
    /if \(!hovered\) return;/,
    "every link is outlined again — on a document whose links are body text that is a box around " +
      "every blue phrase, and the file's own /Border [0 0 0] asks for none",
  );
  assert.match(body, /h\.id !== hovered/, "the loop no longer restricts itself to the hovered link");
});

test("⚠ and the early return does not unbalance the canvas state", () => {
  /**
   * ⚠ The first version of this fix called `ctx.restore()` before its own
   * `ctx.save()`, which pops the CALLER's state — every later drawing on that
   * frame would inherit whatever was underneath.
   */
  const at = VIEWPORT.indexOf("function drawHyperlinks(");
  const body = VIEWPORT.slice(at, VIEWPORT.indexOf("\n  }", at));
  const saves = (body.match(/ctx\.save\(\)/g) ?? []).length;
  const restores = (body.match(/ctx\.restore\(\)/g) ?? []).length;
  assert.equal(saves, restores, `ctx.save() ${saves} vs ctx.restore() ${restores} in drawHyperlinks`);
  assert.ok(body.indexOf("ctx.save()") < body.indexOf("ctx.restore()"), "restore comes before save");
});

test("⚠⚠⚠ a PDF's own /Link annotations are NOT reported as un-editable", () => {
  /**
   * ⚠ Checked as a SET the sentence excludes, not by the absence of the word
   * "Link" — that word appears throughout this file, and an absence assertion
   * over it would be satisfied by deleting the wrong thing.
   */
  const at = APP.indexOf("HANDLED_ELSEWHERE");
  assert.notEqual(at, -1, "the exclusion set is gone — links are being reported as un-editable again");
  const decl = APP.slice(at, APP.indexOf("\n", APP.indexOf("new Set", at)));
  assert.match(decl, /"Popup"/, "Popup must stay excluded — it is a balloon, not an object on the sheet");
  assert.match(decl, /"Link"/, "Link is reported as un-editable while the Links panel edits it");
  // ⚠ And the sentence it gates is still the one being suppressed, so this test
  // cannot pass by the message having moved somewhere else.
  assert.match(APP, /can't be selected or edited yet/, "the report sentence is gone — re-point this guard");
});
