import { test } from "node:test";
import assert from "node:assert/strict";
import { hyperlinksFromUrlHits, normalizeUrl, urlPattern } from "./urlLinks.ts";
import type { SearchHit } from "../search/textSearch.ts";
import type { Hyperlink } from "./links.ts";

/**
 * Create Hyperlinks from URLs (§569).
 *
 * The risk this feature carries is FALSE POSITIVES, not misses: a wrong link is
 * an invisible clickable region sitting on the drawing that navigates away when
 * someone tries to select text under it. So most of these tests are about what
 * must NOT become a link.
 */

const found = (text: string): string[] => text.match(urlPattern()) ?? [];

test("plain URLs are found", () => {
  assert.deepEqual(found("See https://example.com/spec for details"), ["https://example.com/spec"]);
  assert.deepEqual(found("visit www.acme.co.uk today"), ["www.acme.co.uk"]);
  assert.deepEqual(found("http://a.example/x?y=1&z=2#frag"), ["http://a.example/x?y=1&z=2#frag"]);
});

test("several on one line are found separately", () => {
  assert.deepEqual(found("https://a.example and https://b.example"), [
    "https://a.example",
    "https://b.example",
  ]);
});

test("trailing sentence punctuation is not part of the URL", () => {
  // A URL at the end of a sentence collects a full stop that isn't its.
  assert.deepEqual(found("See https://example.com/spec."), ["https://example.com/spec"]);
  assert.deepEqual(found("(see www.example.com)"), ["www.example.com"]);
  assert.deepEqual(found("https://example.com/a, https://example.com/b"), [
    "https://example.com/a",
    "https://example.com/b",
  ]);
});

test("drawing text that merely LOOKS like a host is not linked", () => {
  // The reason the pattern demands a scheme or `www.`: a sheet is full of dotted
  // abbreviations, and linking them puts dead clickable regions on the drawing.
  for (const s of ["DETAIL.A", "SECT.B4", "REV.03", "A-101.dwg", "see sheet M2.1", "1.5"]) {
    assert.deepEqual(found(s), [], `must not link ${JSON.stringify(s)}`);
  }
});

test("a bare domain is deliberately NOT linked", () => {
  // Conservative by choice — see URL_PATTERN's note. If this ever changes it
  // should be a deliberate decision, not a regex tweak, so it is pinned here.
  assert.deepEqual(found("contact acme.com for info"), []);
});

test("a scheme-less match gets one, or the browser treats it as a relative path", () => {
  assert.equal(normalizeUrl("www.example.com"), "https://www.example.com");
  assert.equal(normalizeUrl("https://example.com"), "https://example.com");
  assert.equal(normalizeUrl("HTTP://example.com"), "HTTP://example.com");
});

// ── hit → hyperlink ──────────────────────────────────────────────────────────

let n = 0;
const id = () => `h${++n}`;

const hit = (over: Partial<SearchHit> = {}): SearchHit => ({
  id: "s1",
  docId: "d",
  page: 2,
  source: "page",
  match: "https://example.com",
  snippet: "",
  snippetStart: 0,
  snippetEnd: 0,
  rects: [],
  bounds: { minX: 10, minY: 20, maxX: 110, maxY: 32 },
  ...over,
});

test("a hit becomes a hyperlink on its own page with the URL as its title", () => {
  n = 0;
  const { links } = hyperlinksFromUrlHits([hit()], [], id);
  assert.equal(links.length, 1);
  assert.deepEqual(links[0], {
    id: "h1",
    page: 2,
    x: 10,
    y: 20,
    width: 100,
    height: 12,
    action: { kind: "hyperlink", url: "https://example.com" },
    title: "https://example.com",
  });
});

test("running it twice does not stack a second link on the same words", () => {
  n = 0;
  const first = hyperlinksFromUrlHits([hit()], [], id);
  const second = hyperlinksFromUrlHits([hit()], first.links, id);
  assert.equal(second.links.length, 0, "nothing new created");
  assert.equal(second.duplicates, 1, "and it is reported rather than silent");
});

test("two identical URLs in DIFFERENT places both get links", () => {
  n = 0;
  const { links } = hyperlinksFromUrlHits(
    [hit(), hit({ bounds: { minX: 10, minY: 200, maxX: 110, maxY: 212 } })],
    [],
    id,
  );
  assert.equal(links.length, 2, "same address, two occurrences, two links");
});

test("the same rect on a DIFFERENT page is not a duplicate", () => {
  n = 0;
  const existing: Hyperlink[] = [
    { id: "x", page: 5, x: 10, y: 20, width: 100, height: 12, action: { kind: "hyperlink", url: "u" } },
  ];
  const { links } = hyperlinksFromUrlHits([hit()], existing, id);
  assert.equal(links.length, 1);
});

test("a URL inside a MARKUP is skipped, not anchored to the page", () => {
  // A markup's text moves with the markup; a hyperlink rect does not. Linking it
  // would leave the link behind the first time the markup is dragged.
  n = 0;
  const { links } = hyperlinksFromUrlHits([hit({ source: "markup", markupId: "m1" })], [], id);
  assert.equal(links.length, 0);
});

test("a degenerate rect is skipped rather than made unclickable", () => {
  n = 0;
  const { links } = hyperlinksFromUrlHits(
    [hit({ bounds: { minX: 10, minY: 20, maxX: 10, maxY: 20 } })],
    [],
    id,
  );
  assert.equal(links.length, 0);
});
