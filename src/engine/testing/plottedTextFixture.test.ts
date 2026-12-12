/**
 * `fixtures/plotted-text.pdf` — the committed, GENERATED text fixture that
 * `probe-highlighttarget.mjs` drives.
 *
 * ⚠⚠ Guards the committed file drifting from its generator, and pins the
 * STRUCTURE the probe depends on — a tidy of the generator that lost either
 * would leave the probe green without the defect's trap in front of it:
 *  - many runs, each ending in `T*` (pdf.js `hasEOL` → a `<br>` in the layer);
 *  - position in the CTM around an IDENTITY `Tm`, the plotter's form;
 *  - the title block BEFORE the notes heading in stream order.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { PLOTTED_TEXT_PDF } from "./fixtures";
import { DECOY, TARGET, buildPlottedText, runs } from "../../../tools/make-plotted-text-fixture.mjs";

test("the committed fixture is present — it ships with the source", () => {
  assert.ok(existsSync(PLOTTED_TEXT_PDF), `${PLOTTED_TEXT_PDF} is committed and must never be absent`);
});

test("⚠⚠ the committed bytes still match what the generator produces", async () => {
  const onDisk = readFileSync(PLOTTED_TEXT_PDF);
  const fresh = Buffer.from(await buildPlottedText());
  assert.ok(
    fresh.equals(onDisk),
    "regenerating produces different bytes — re-run `node tools/make-plotted-text-fixture.mjs` and commit it",
  );
});

test("⚠ the generator is byte-deterministic across runs", async () => {
  const a = Buffer.from(await buildPlottedText());
  const b = Buffer.from(await buildPlottedText());
  assert.ok(a.equals(b), "two runs of the generator disagree — something in it is not pinned");
});

/** The page's content stream(s), inflated. */
function contentText(): string {
  const bytes = readFileSync(PLOTTED_TEXT_PDF);
  const src = bytes.toString("latin1");
  let out = "";
  for (let at = src.indexOf("stream"); at >= 0; at = src.indexOf("stream", at + 6)) {
    if (src.slice(at - 3, at) === "end") continue;
    const start = at + (src[at + 6] === "\r" ? 8 : 7);
    const end = src.indexOf("endstream", start);
    try {
      out += inflateSync(bytes.subarray(start, end)).toString("latin1");
    } catch {
      /* not a Flate stream (a font program, say) */
    }
  }
  return out;
}

test("⚠⚠ the plotter's structure: many runs, every one cm-placed, identity Tm, ending in T*", () => {
  const text = contentText();
  const bt = (text.match(/\bBT\b/g) ?? []).length;
  assert.ok(bt >= 100, `${bt} text objects — the trap needs a stack of <br>s, want ≥ 100`);
  assert.equal(bt, runs().length, "one BT per generated run");
  const tstar = (text.match(/\bT\*/g) ?? []).length;
  assert.equal(tstar, bt, "every run ends in T* — that is what makes pdf.js emit a <br> after it");
  const identityTm = (text.match(/\b1 0 0 1 0 0 Tm\b/g) ?? []).length;
  assert.equal(identityTm, bt, "every Tm is the identity — the position must come from the CTM");
  assert.ok(text.includes(`1 0 0 1 ${TARGET.x} ${TARGET.y} cm`), "the heading is placed by its cm");
});

test("the title block comes BEFORE the notes heading in stream order", () => {
  const order = runs().map((r) => r.str);
  const d = order.indexOf(DECOY.str);
  const t = order.indexOf(TARGET.str);
  assert.ok(d >= 0 && t >= 0, "both runs are generated");
  assert.ok(d < t, `decoy at ${d}, target at ${t} — the DOM-index answer must name the title block`);
});
