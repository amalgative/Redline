import { forgetDoc } from "./unsaved.ts";
import { forgetVersionStore } from "../version/storeCache.ts";

/**
 * Drop the ENGINE-side state a closed document leaves behind.
 *
 * ## ⚠⚠⚠ WHY THIS IS A FUNCTION AND NOT TWO LINES IN `App.tsx`
 *
 * The close handler in `App.tsx` drops thirteen kinds of per-document state —
 * thumbnails, renderers, the registry, scene, calibration, flags, links,
 * spaces, xfdf vault, page model, unsaved tracking, save health, the documents
 * store. It did **not** drop the version store, and `forgetVersionStore` had no
 * caller anywhere in the product: `amedStore`'s `stores` map grew by one entry
 * per document opened and was never pruned.
 *
 * ⚠ Found 2026-09-06 by `tools/door-census.mjs`, while considering it for an
 * exemption on the strength of "For tests" in its doc comment. The rest of that
 * sentence reads *"and for closing a document"*.
 *
 * ## ⛔ RULE 81 CANNOT BE SATISFIED BY A PROBE HERE, AND THAT IS MEASURED
 *
 * A version store is only ever created for a document WITH a `.amed` sidecar:
 * `versionPathFor` **throws** when `amedPath` is null, and every other call site
 * passes `doc.amedPath`. The probe harness opens through the file input, which
 * is `openBytes` — `amedPath: null`, and the browser build has no sidecar at
 * all (`probe-closeguard.mjs` says so in its own header). **So no canvas probe
 * can reach this path.**
 *
 * ▶ Rather than ship an unverifiable line inside a UI event handler, the
 * decision lives here where a unit test can drive it. `App.tsx` calls this and
 * nothing else. That converts "trust the call site" into "prove the function,
 * then read one line".
 *
 * ⚠⚠ **I claimed here that the call site could not be verified. That was
 * wrong.** `src/ui/closeGuardWiring.test.ts` already scans `App.tsx`'s source
 * for this handler's wiring — it is how the save-health `forget` is pinned —
 * and it failed the moment `forgetDoc(docId)` was replaced, which is how the
 * mechanism was found at all. It now also requires the `amedPath` argument AND
 * that the path is read BEFORE `removeDocument` takes the row away; reading it
 * after would pass `null` every time and the leak would return silently, with
 * every test in THIS file still passing.
 *
 * ▶ So the split is: this file's tests prove the FUNCTION, and the wiring test
 * proves the HANDLER still calls it. Neither alone would have caught the
 * original defect.
 */
export function forgetDocumentState(doc: { id: string; amedPath: string | null }): void {
  forgetDoc(doc.id);
  // ⚠ Guarded: `forgetVersionStore()` with no argument clears the cache for
  // EVERY open document. Closing one tab must not empty another's.
  if (doc.amedPath) forgetVersionStore(doc.amedPath);
}
