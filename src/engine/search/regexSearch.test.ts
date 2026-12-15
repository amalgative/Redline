import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SEARCH_OPTIONS, matchRunsForPage, searchRegex } from "./textSearch.ts";

test("searchRegex supports regex mode for PII patterns and rejects invalid syntax", () => {
  const emailRe = searchRegex("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}", {
    ...DEFAULT_SEARCH_OPTIONS,
    regex: true,
  });
  assert.ok(emailRe);
  const runs = [{ str: "Contact test.user@example.com or 123-45-6789", x: 0, y: 0, width: 200, height: 12 }];
  const hits = matchRunsForPage("doc1", 0, runs, emailRe);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.match, "test.user@example.com");

  const ssnRe = searchRegex("\\b\\d{3}-\\d{2}-\\d{4}\\b", {
    ...DEFAULT_SEARCH_OPTIONS,
    regex: true,
  });
  assert.ok(ssnRe);
  const ssnHits = matchRunsForPage("doc1", 0, runs, ssnRe);
  assert.equal(ssnHits.length, 1);
  assert.equal(ssnHits[0]!.match, "123-45-6789");

  const bad = searchRegex("[unclosed", { ...DEFAULT_SEARCH_OPTIONS, regex: true });
  assert.equal(bad, null);
});

test("matchRunsForPage terminates cleanly on zero-width regexes", () => {
  const zw = searchRegex("a*", { ...DEFAULT_SEARCH_OPTIONS, regex: true });
  assert.ok(zw);
  const runs = [{ str: "abc", x: 0, y: 0, width: 30, height: 12 }];
  const hits = matchRunsForPage("doc1", 0, runs, zw);
  assert.ok(hits.length >= 1);
});
