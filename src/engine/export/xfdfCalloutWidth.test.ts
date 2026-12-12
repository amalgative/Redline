import { test } from "node:test";
import assert from "node:assert/strict";
import { DOMParser } from "@xmldom/xmldom";
import { exportXfdf, parseXfdf } from "./xfdf.ts";
import { calloutDrawsBorder, calloutDrawsLeaders, type CalloutMarkup, type Markup } from "../scene/markup.ts";

/**
 * **A markup whose outline is off keeps its real width through XFDF — and a callout
 * keeps its LEADER.**
 *
 * 2026-10-01, cutting 0.7.4: `release.mjs` refused on the Linux host. `xfdfFixtureSweep`
 * reported `callout.strokeWidth: 2 → 0` on the four real callouts in `BB_test.pdf`.
 * `e0604b5f` had taught the PDF importer that a callout's `/BS /W 0` is
 * `{ noStroke: true, strokeWidth: 2 }` (outline off, leader drawn at the model default) and
 * made a width of 0 draw no leader. The XFDF path wrote `width="0"`, never wrote the real
 * width, and read the missing attribute back as 0 — so the leader vanished.
 *
 * ⚠⚠ **THIS FILE EXISTS BECAUSE THE SWEEP SKIPS WITHOUT ITS FIXTURE.** `BB_test.pdf` is on
 * the Linux host only, so every Mac run of the suite was green with that test among its 230
 * skips, and the probe gate — run twice over — cannot see a model round trip. Everything
 * here is synthetic and runs anywhere.
 */

const parser = new DOMParser() as unknown as { parseFromString(s: string, t: string): Document };

const callout = (style: Record<string, unknown>): Markup =>
  ({
    id: "c1", page: 0, layerId: null, author: "a", subject: "Callout", createdAt: 1,
    strokeColor: "#ff0000", strokeOpacity: 1, fillColor: "#ffffff", fillOpacity: 1, lineStyle: "solid",
    type: "callout", x: 100, y: 100, w: 120, h: 40, content: "hello",
    fontFamily: "Helvetica", fontSize: 12, textColor: "#111111", bold: false, italic: false, underline: false,
    align: "left", lineHeight: 1.2, leaders: [[{ x: 50, y: 50 }, { x: 100, y: 120 }]], leaderEnd: "arrow",
    ...style,
  }) as unknown as Markup;

const rect = (style: Record<string, unknown>): Markup =>
  ({
    id: "r1", page: 0, layerId: null, author: "a", subject: "Rectangle", createdAt: 1,
    strokeColor: "#ff0000", strokeOpacity: 1, fillColor: "#ffffff", fillOpacity: 1, lineStyle: "solid",
    type: "rectangle", x: 10, y: 10, w: 50, h: 30,
    ...style,
  }) as unknown as Markup;

type Styled = { type: string; strokeWidth: number; noStroke?: boolean };
function trip(m: Markup, edit: (xml: string) => string = (x) => x): { xml: string; back: Styled } {
  const res = exportXfdf([m]);
  assert.deepEqual(res.skipped, [], "the markup was not exportable at all");
  const xml = edit(res.xml);
  const out = parseXfdf(xml, { parser }).markups as unknown as Styled[];
  assert.equal(out.length, 1, `one markup in, ${out.length} out:\n${xml}`);
  return { xml, back: out[0]! };
}
/** A sidecar that never recorded the real width — foreign, or written before 0.7.4. */
const unrecorded = (xml: string) => xml.replace(/ amed:strokeWidth="[^"]*"/g, "");

test("⛔⛔ a callout imported as outline-off (noStroke, width 2) keeps its width — and its leader", () => {
  // The exact shape `calloutBorderOff` gives a Revu callout whose /BS /W is 0.
  const { xml, back } = trip(callout({ noStroke: true, strokeWidth: 2 }));
  assert.equal(back.type, "callout");
  assert.equal(back.strokeWidth, 2, `the width became ${back.strokeWidth} — the 0.7.4 cut's failure:\n${xml}`);
  assert.equal(back.noStroke, true);
  assert.equal(calloutDrawsLeaders(back as unknown as CalloutMarkup), true, "the leader would not be drawn");
  assert.equal(calloutDrawsBorder(back as unknown as CalloutMarkup), false, "the outline came back ON");
  // ⚠ The standard attribute still says 0 — another reader must see "no border".
  assert.match(xml, / width="0"/);
});

test("⚠ the real width survives whatever it is — not just the default", () => {
  assert.equal(trip(callout({ noStroke: true, strokeWidth: 5 })).back.strokeWidth, 5);
  assert.equal(trip(callout({ noStroke: true, strokeWidth: 0.75 })).back.strokeWidth, 0.75);
  // A non-callout too: `noStroke` hides the outline, it does not forget it.
  const r = trip(rect({ noStroke: true, strokeWidth: 4 })).back;
  assert.equal(r.strokeWidth, 4);
  assert.equal(r.noStroke, true);
});

test("⚠⚠ an EXPLICIT width of 0 on a callout stays 0 — that is 'no leader', and the user chose it", () => {
  const { xml, back } = trip(callout({ strokeWidth: 0 }));
  assert.match(xml, / amed:strokeWidth="0"/, "an explicit zero must be recorded, or it reads as 'never said'");
  assert.equal(back.strokeWidth, 0);
  assert.equal(calloutDrawsLeaders(back as unknown as CalloutMarkup), false);
});

test("⚠⚠ a callout at width 0 with NO recorded width is 'outline off', as from a PDF — the leader is kept", () => {
  // A foreign sidecar, or one written by 0.7.3: `width="0"` and nothing about the leader.
  for (const style of [{ noStroke: true, strokeWidth: 2 }, { strokeWidth: 0 }]) {
    const { xml, back } = trip(callout(style), unrecorded);
    assert.ok(!xml.includes("amed:strokeWidth"), "the control did not strip the attribute");
    assert.equal(back.strokeWidth, 2, `read literally as ${back.strokeWidth}: the leader is erased`);
    assert.equal(back.noStroke, true);
    assert.equal(calloutDrawsLeaders(back as unknown as CalloutMarkup), true);
  }
});

test("⚠ CONTROLS: a drawn outline is untouched, and the callout rule does not reach other types", () => {
  const c = trip(callout({ strokeWidth: 3 }));
  assert.equal(c.back.strokeWidth, 3);
  assert.equal(c.back.noStroke, undefined);
  assert.ok(!c.xml.includes("amed:strokeWidth"), "a visible outline needs no second attribute");

  // A rect at width 0 keeps 0 — `xfdfFixtureSweep`'s "strokeWidth survives both ways".
  assert.equal(trip(rect({ strokeWidth: 0 })).back.strokeWidth, 0);
  // …also when the file never recorded it: the default-2 rule is the CALLOUT's.
  assert.equal(trip(rect({ strokeWidth: 0 }), unrecorded).back.strokeWidth, 0);
  assert.equal(trip(rect({ noStroke: true, strokeWidth: 4 }), unrecorded).back.strokeWidth, 0, "an unrecorded hidden width reads as the file's width, as before");
});

test("⚠ outline off with a NON-ZERO `width` and nothing recorded keeps that width — absence is not zero", () => {
  // `Number(null)` is 0: left to `num`, a missing `amed:strokeWidth` read as 0 and the
  // fallback never fired. A file that says noStroke beside width="3" means 3.
  const flagged = (xml: string) => {
    assert.ok(xml.includes(' width="3"'), `the fixture did not write width="3":\n${xml}`);
    return xml.replace(' width="3"', ' width="3" amed:noStroke="true"');
  };
  const r = trip(rect({ strokeWidth: 3 }), flagged);
  assert.ok(!r.xml.includes("amed:strokeWidth"), "this case must carry no recorded width");
  assert.equal(r.back.noStroke, true);
  assert.equal(r.back.strokeWidth, 3, "the width beside an outline-off flag was read as 0");
  const c = trip(callout({ strokeWidth: 3 }), flagged).back;
  assert.equal(c.strokeWidth, 3, "a callout's stated width must not be replaced by the default");
});

test("a second trip changes nothing — the round trip is stable", () => {
  for (const style of [{ noStroke: true, strokeWidth: 2 }, { noStroke: true, strokeWidth: 5 }, { strokeWidth: 0 }, { strokeWidth: 3 }]) {
    const once = trip(callout(style)).back;
    const twice = trip(once as unknown as Markup).back;
    assert.equal(twice.strokeWidth, once.strokeWidth, JSON.stringify(style));
    assert.equal(twice.noStroke, once.noStroke, JSON.stringify(style));
  }
});
