import { test } from "node:test";
import assert from "node:assert/strict";
import { DOMParser } from "@xmldom/xmldom";
import { exportXfdf, parseXfdf } from "./xfdf.ts";
import type { CalloutMarkup, Markup, TextMarkup } from "../scene/markup.ts";
import type { TextSpan } from "../scene/textSpan.ts";

/**
 * XFDF fidelity for per-run typography (`scene/textSpan.ts`) — rule **R6**,
 * `export → import → export` stable.
 *
 * ⚠⚠ **The characters ride in `<contents>` and the STYLING rides in
 * `amed:spans`, and that split is the point.** A foreign reader that drops our
 * namespace still gets the whole text, in the box style, which is exactly what
 * it got before spans existed — rule R1's benefit, and the reason the overlay is
 * an overlay. What must not happen is the two disagreeing: `<contents>` saying
 * one thing and our sidecar reconstructing another.
 */

const parser = new DOMParser() as unknown as { parseFromString(s: string, t: string): Document };

const base = {
  page: 0,
  layerId: null,
  author: "tester",
  createdAt: Date.UTC(2026, 8, 19, 12, 0, 0),
  subject: "Text Box",
  strokeColor: "#ff3b30",
  strokeWidth: 2,
  strokeOpacity: 0.8,
  fillColor: null,
  fillOpacity: 0.2,
  lineStyle: "solid" as const,
};

const SPANS: TextSpan[] = [
  { text: "one", bold: true, textColor: "#00ff00" },
  { text: " two", fontSize: 24 },
  { text: " three", underline: true, strike: true, fontFamily: "Courier" },
];

const textBox = (over: Partial<TextMarkup> = {}): TextMarkup =>
  ({
    ...base, id: "t1", type: "text",
    x: 40, y: 40, width: 200, height: 60,
    content: "one two three", fontFamily: "Helvetica", fontSize: 12, textColor: "#112233",
    bold: false, italic: false, underline: false, align: "left", lineHeight: 1.15,
    ...over,
  }) as TextMarkup;

const roundTrip = (m: Markup): Markup =>
  parseXfdf(exportXfdf([m]).xml, { parser }).markups[0];

test("⚠⚠ a text box's runs survive the round trip intact", () => {
  const back = roundTrip(textBox({ spans: SPANS })) as TextMarkup;
  assert.equal(back.content, "one two three", "the characters must come from <contents>");
  assert.deepEqual(back.spans, SPANS);
});

test("⚠⚠ a CALLOUT's runs survive too — its text box is a text box", () => {
  const c = {
    ...base, id: "c1", type: "callout", subject: "Callout",
    x: 40, y: 40, width: 200, height: 60,
    content: "one two three", fontFamily: "Helvetica", fontSize: 12, textColor: "#112233",
    bold: false, italic: false, underline: false, align: "left", lineHeight: 1.15,
    leaders: [[{ x: 10, y: 10 }]], spans: SPANS,
  } as unknown as CalloutMarkup;
  const back = roundTrip(c) as CalloutMarkup;
  assert.equal(back.type, "callout");
  assert.deepEqual(back.spans, SPANS);
});

test("⚠ a UNIFORM box writes NO `amed:spans` key — existing output is unchanged", () => {
  const xml = exportXfdf([textBox()]).xml;
  assert.ok(!xml.includes("amed:spans"), xml);
  // …and one whose overlay says nothing the box style does not.
  const restated = exportXfdf([textBox({ spans: [{ text: "one two three" }] })]).xml;
  assert.ok(!restated.includes("amed:spans"), restated);
  assert.equal((roundTrip(textBox()) as TextMarkup).spans, undefined);
});

test("⚠⚠ R1 — a reader that drops `amed:` still gets the WHOLE text, in the box style", () => {
  // The degrade this design exists to make safe: strip our namespace and what is
  // left is valid XFDF whose `<contents>` is the complete string.
  const xml = exportXfdf([textBox({ spans: SPANS })]).xml;
  const stripped = xml.replace(/ amed:[\w-]+="[^"]*"/g, "");
  assert.ok(!stripped.includes("amed:spans"));
  const back = parseXfdf(stripped, { parser }).markups[0] as TextMarkup;
  assert.equal(back.content, "one two three");
  assert.equal(back.spans, undefined);
});

test("⚠⚠ `<contents>` WINS — a sidecar that disagrees is re-fitted, never trusted over the text", () => {
  // Hand-edit the exported XML so the sidecar describes a longer string than the
  // contents. The import must reconstruct the CONTENTS, not the sidecar's idea
  // of them; otherwise a file could render text nobody typed.
  const xml = exportXfdf([textBox({ spans: SPANS })]).xml
    .replace("<contents>one two three</contents>", "<contents>one</contents>");
  const back = parseXfdf(xml, { parser }).markups[0] as TextMarkup;
  assert.equal(back.content, "one");
  assert.equal((back.spans ?? []).map((s) => s.text).join(""), "one");
});

test("⚠ R6 — export → import → export is byte-stable with runs present", () => {
  const first = exportXfdf([textBox({ spans: SPANS })]).xml;
  const second = exportXfdf(parseXfdf(first, { parser }).markups).xml;
  assert.equal(second, first);
  // Anti-vacuity: the thing under test is actually in the bytes.
  assert.ok(first.includes("amed:spans"), "the fixture carries no spans at all");
});
