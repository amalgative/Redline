import { registerHooks } from "node:module";

/**
 * Let `node --test` load app modules that use Vite's `?url` import suffix.
 *
 * `PdfJsRenderer` does `import workerUrl from "pdfjs-dist/…/pdf.worker.min.mjs?url"`,
 * which Vite turns into a string at build time. Node has no such concept, so any
 * test that transitively reaches the renderer — including ones that only wanted a
 * page-model command — dies with "does not provide an export named 'default'".
 *
 * These hooks resolve any `?url` specifier to a module exporting an empty string.
 * Nothing under test uses the value: it only ever configures a pdf.js worker,
 * and the tests run pdf.js through its `legacy/` build, which doesn't need one.
 */
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith("?url")) {
      return { url: "data:text/javascript,export default %22%22;", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
