/**
 * `for await (… of readableStream)` — the one WebKit does not have.
 *
 * ## ⚠⚠⚠ THE PRODUCT SHIPS ON AN ENGINE NO PROBE IN THIS REPO DRIVES
 *
 * Measured 2026-09-08, on the owner's build, in the real app, against his own
 * `testing01.pdf`. Text Select, Highlight and Text Redaction all did nothing.
 * They did nothing for ONE reason, and it is not any of the four things three
 * previous sessions fixed:
 *
 *     TypeError: undefined is not a function (near '...s of t...')
 *       getTextContent@tauri://localhost/assets/index-….js
 *       renderTextLayer@tauri://localhost/assets/index-….js
 *
 * pdf.js 6's `PDFPageProxy.getTextContent()` is, in the shipped bundle:
 *
 *     const t = this.streamTextContent(e), i = { items: [], … };
 *     for await (const s of t) …            // ← the "…s of t…" the error names
 *
 * `streamTextContent()` returns a **ReadableStream**, and `for await … of` needs
 * `ReadableStream.prototype[Symbol.asyncIterator]`. Chromium has it. Firefox has
 * it. **Shipping WebKit does not** — it is still unimplemented in Safari and so
 * in the WKWebView this app embeds, and in WebKitGTK on Linux. So the property
 * is `undefined`, calling it is the TypeError, `getTextContent()` rejects, and
 * the text layer is built with **zero spans**. There is nothing to select, which
 * is why every text tool fails together rather than one of them failing.
 *
 * ## ⚠⚠ WHY FOUR ROUNDS OF BROWSER MEASUREMENT ALL SAID "FINE"
 *
 * The defect is invisible to every instrument this repo has. Measured the same
 * day, same file, same app, all four green — 47 spans, a real drag selecting
 * real text:
 *
 *   | build              | Chromium | Playwright WebKit |
 *   |--------------------|----------|-------------------|
 *   | dev server         | ✅       | ✅                |
 *   | production `dist/` | ✅       | ✅                |
 *
 * ⚠⚠ **Playwright's WebKit passing is the trap, and it is worth understanding
 * before trusting it again.** It is built from WebKit TRUNK, where the feature
 * exists behind development flags; the WKWebView macOS actually hands a Tauri
 * app is SHIPPING WebKit, where it does not. So "I tested it in WebKit" is not
 * the same claim as "I tested it in the product", and on this bug the two
 * answers were opposite. `tools/canvas-drive/` drives Chromium only, so the
 * whole 40-probe suite is blind to this class by construction — and adding a
 * WebKit engine there would NOT have caught this one.
 *
 * ▶ The guard that does work is the unit test beside this file, which asserts
 * the polyfill behaves when the native property is absent. It does not need a
 * browser at all, which is exactly why it can be trusted.
 *
 * ## Why a polyfill rather than rewriting the call
 *
 * The `for await` is inside pdf.js, not in our code — we call `getTextContent()`
 * and it iterates internally. We could avoid it by driving
 * `streamTextContent().getReader()` ourselves, but that reimplements a pdf.js
 * method against its internals and would have to be redone at every bump.
 * ⚠ pdf.js 6.3.289 has **two** `for await` sites over streams (`pdf.mjs` 16040
 * and 25641); only one survives tree-shaking into our bundle today, and which
 * one that is is not ours to decide. The polyfill covers both, and every future
 * one.
 *
 * ⚠ It is spec-shaped on purpose — `return()` cancels the stream, as
 * `ReadableStream.prototype.values()` does — so that when WebKit does ship the
 * real thing, removing this file is a no-op rather than a behaviour change.
 */

/** The async-iterator factory, written out so the test can call it directly. */
function makeAsyncIterator<R>(stream: ReadableStream<R>): AsyncIterableIterator<R> {
  const reader = stream.getReader();
  return {
    next: () => reader.read() as Promise<IteratorResult<R>>,
    /**
     * ⚠ CANCELS, matching the spec's `values()` with `preventCancel: false`.
     * `break`ing out of a `for await` must not leave the underlying stream —
     * and, here, the pdf.js worker feeding it — running with nobody reading.
     */
    async return(value?: unknown) {
      await reader.cancel();
      reader.releaseLock();
      return { done: true, value } as IteratorResult<R>;
    },
    async throw(e?: unknown) {
      await reader.cancel();
      reader.releaseLock();
      throw e;
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}

/**
 * Install the polyfill if — and only if — the engine lacks it.
 *
 * Idempotent, and a no-op on Chromium. Returns whether it installed, so the
 * test can assert both branches and a caller could log which engine it is on.
 */
export function installReadableStreamAsyncIterator(): boolean {
  if (typeof ReadableStream === "undefined") return false;
  const proto = ReadableStream.prototype as unknown as Record<PropertyKey, unknown>;
  if (typeof proto[Symbol.asyncIterator] === "function") return false;

  // `values()` is the spec's own name for it; pdf.js uses the well-known symbol,
  // but anything reaching for `.values()` should find the same function.
  proto[Symbol.asyncIterator] = function (this: ReadableStream<unknown>) {
    return makeAsyncIterator(this);
  };
  if (typeof proto.values !== "function") proto.values = proto[Symbol.asyncIterator];
  return true;
}

/** Exported for the test — the iterator itself, independent of the install. */
export const __testing = { makeAsyncIterator };
