/**
 * The guard for the WebKit text-selection defect of 2026-09-08.
 *
 * ⚠⚠ **THIS TEST EXISTS BECAUSE NO BROWSER PROBE CAN CATCH THE BUG.** Chromium
 * has `ReadableStream.prototype[Symbol.asyncIterator]`, so `tools/canvas-drive/`
 * is green either way; Playwright's WebKit is built from trunk and ALSO has it,
 * so even adding a WebKit engine to the harness would stay green. Only the
 * shipping WKWebView/WebKitGTK the product actually runs on lacks it.
 *
 * ▶ So the property under test is not "does selection work in a browser" — it is
 * "does our iterator behave when the native one is ABSENT", which is checkable
 * in Node with no engine at all. Deleting the native property for the duration
 * of a test is what makes the real engine reproducible here.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  __testing,
  installReadableStreamAsyncIterator,
} from "./readableStreamAsyncIterator.ts";

const { makeAsyncIterator } = __testing;

/** A stream of the given chunks, like `streamTextContent()` hands pdf.js. */
function streamOf<T>(chunks: T[]): ReadableStream<T> {
  return new ReadableStream<T>({
    start(c) {
      for (const chunk of chunks) c.enqueue(chunk);
      c.close();
    },
  });
}

/** Run `body` with the native async-iterator hidden, then always restore it. */
async function withoutNativeAsyncIterator(body: () => Promise<void>): Promise<void> {
  const proto = ReadableStream.prototype as unknown as Record<PropertyKey, unknown>;
  const had = Object.prototype.hasOwnProperty.call(proto, Symbol.asyncIterator);
  const saved = Object.getOwnPropertyDescriptor(proto, Symbol.asyncIterator);
  const savedValues = Object.getOwnPropertyDescriptor(proto, "values");
  delete proto[Symbol.asyncIterator];
  delete proto.values;
  try {
    await body();
  } finally {
    delete proto[Symbol.asyncIterator];
    delete proto.values;
    if (had && saved) Object.defineProperty(proto, Symbol.asyncIterator, saved);
    if (savedValues) Object.defineProperty(proto, "values", savedValues);
  }
}

test("the iterator yields every chunk in order", async () => {
  const seen: number[] = [];
  for await (const v of makeAsyncIterator(streamOf([1, 2, 3]))) seen.push(v);
  assert.deepEqual(seen, [1, 2, 3]);
});

test("pdf.js's own getTextContent shape works through it", async () => {
  // The exact accumulation `getTextContent()` performs over `streamTextContent()`.
  const out: { items: string[]; styles: Record<string, unknown>; lang: string | null } = {
    items: [],
    styles: Object.create(null),
    lang: null,
  };
  const chunks = [
    { items: ["a", "b"], styles: { s1: 1 }, lang: "en" },
    { items: ["c"], styles: { s2: 2 }, lang: null },
  ];
  for await (const s of makeAsyncIterator(streamOf(chunks))) {
    out.lang ??= s.lang;
    Object.assign(out.styles, s.styles);
    out.items.push(...s.items);
  }
  assert.deepEqual(out.items, ["a", "b", "c"]);
  assert.equal(out.lang, "en");
  assert.deepEqual({ ...out.styles }, { s1: 1, s2: 2 });
});

test("breaking out cancels the stream rather than leaving the worker feeding it", async () => {
  let cancelled = false;
  const stream = new ReadableStream<number>({
    start(c) {
      c.enqueue(1);
      c.enqueue(2);
    },
    cancel() {
      cancelled = true;
    },
  });
  for await (const v of makeAsyncIterator(stream)) {
    assert.equal(v, 1);
    break; // invokes the iterator's return()
  }
  assert.equal(cancelled, true, "return() must cancel, as the spec's values() does");
});

test("a stream error surfaces rather than ending the loop quietly", async () => {
  const boom = new Error("stream blew up");
  const stream = new ReadableStream<number>({
    start(c) {
      c.error(boom);
    },
  });
  await assert.rejects(async () => {
    for await (const _ of makeAsyncIterator(stream)) void _;
  }, /stream blew up/);
});

test("install() is a no-op when the engine already has it (Chromium, Node)", () => {
  // Node's ReadableStream has the property, so this is the real no-op branch.
  const before = (ReadableStream.prototype as unknown as Record<PropertyKey, unknown>)[
    Symbol.asyncIterator
  ];
  assert.equal(installReadableStreamAsyncIterator(), false);
  assert.equal(
    (ReadableStream.prototype as unknown as Record<PropertyKey, unknown>)[Symbol.asyncIterator],
    before,
    "an engine that has it must be left completely alone",
  );
});

test("WEBKIT: without the native property, for-await fails — and install() fixes it", async () => {
  await withoutNativeAsyncIterator(async () => {
    // ⚠ First assert the DEFECT reproduces, so this test is a change from a known
    // state rather than a claim. This is the exact TypeError the owner's build threw.
    await assert.rejects(
      async () => {
        for await (const _ of streamOf([1, 2, 3]) as unknown as AsyncIterable<number>) void _;
      },
      (e: unknown) => e instanceof TypeError,
      "with no async-iterator, for-await over a ReadableStream must throw TypeError",
    );

    assert.equal(installReadableStreamAsyncIterator(), true, "it must install when absent");

    const seen: number[] = [];
    for await (const v of streamOf([1, 2, 3]) as unknown as AsyncIterable<number>) seen.push(v);
    assert.deepEqual(seen, [1, 2, 3], "after install, pdf.js's for-await works");

    // Installing twice must not wrap or double-install.
    assert.equal(installReadableStreamAsyncIterator(), false);
  });
});
