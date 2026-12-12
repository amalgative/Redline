import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The document autosave must watch EVERY store its envelope writes.
 *
 * ⚠⚠ It did not, and the gap lost work silently. `markupsEnvelope` reads six
 * stores; the autosave effect subscribed to `useSceneStore` alone. So a change
 * confined to Spaces, Flags, Links, Calibration or Stitching **never reached the
 * `.amed` at all** — it was written only if a scene change happened to follow,
 * and closing a document tears all six stores down (`onDidRemovePanel`) without
 * saving first.
 *
 * ✅ Measured in the built app on 2026-08-13: a Space renamed in the panel still
 * read its OLD name in the `.amed` eight seconds later (the interval is 5);
 * selecting a markup — a scene change, nothing to do with Spaces — flushed it
 * within five; closing and reopening without that scene change lost the rename,
 * with no warning and no dirty indicator.
 *
 * ⚠ **Nothing in TypeScript connects these two lists.** The envelope is an
 * object literal and the subscriptions are an array of calls; adding a store to
 * one and not the other compiles, runs, and quietly stops persisting that
 * store. That is the same shape as `panelWiring.test.ts`'s silent whitelists and
 * `batchScope.test.ts`'s dialog-versus-type list, and it is why this is pinned
 * by SOURCE TEXT rather than by importing `App.tsx` — importing it pulls in
 * dockview, React and the whole shell.
 *
 * ⚠ The parse is asserted non-vacuous below. A regex that silently matched
 * nothing would make the comparison pass while measuring nothing — the failure
 * mode this repo keeps paying for.
 */

const APP = readFileSync(fileURLToPath(new URL("./App.tsx", import.meta.url)), "utf8");

/** The brace/bracket-matched slice that starts at `from`'s opener. */
function balanced(source: string, from: number, open: "{" | "["): string {
  const close = open === "{" ? "}" : "]";
  const start = source.indexOf(open, from);
  assert.notEqual(start, -1, `no ${open} after index ${from}`);
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    if (source[i] === open) depth++;
    else if (source[i] === close && --depth === 0) return source.slice(start, i + 1);
  }
  assert.fail(`unbalanced ${open} from index ${start}`);
}

/** Store hook names matched by `re` inside `slice`, deduplicated and sorted. */
const storesIn = (slice: string, re: RegExp): string[] =>
  [...new Set([...slice.matchAll(re)].map((m) => m[1]))].sort();

function envelopeStores(): string[] {
  const at = APP.indexOf("function markupsEnvelope(");
  assert.notEqual(at, -1, "markupsEnvelope not found in App.tsx");
  // ⚠ The body's `{`, which is the first brace AFTER the parameter list — the
  // signature carries none, so searching from `at` is safe here and the
  // non-vacuity check below is what would say otherwise.
  return storesIn(balanced(APP, at, "{"), /\b(use[A-Z]\w*Store)\s*\.getState\(\)/g);
}

function subscribedStores(): string[] {
  const at = APP.indexOf("const unsubs = [");
  assert.notEqual(at, -1, "the autosave subscription list not found in App.tsx");
  return storesIn(balanced(APP, at, "["), /\b(use[A-Z]\w*Store)\s*\.subscribe\(/g);
}

test("the autosave parse finds something — neither list is vacuously empty", () => {
  // Six stores today: scene, calibration, flags, links, spaces, stitch.
  //
  // ⚠ The envelope is pinned as a FLOOR and the subscriptions only as NON-EMPTY,
  // and the asymmetry is deliberate: a DELETED subscription is exactly what this
  // file exists to catch, and it must fail the next test — which names the store
  // and what is lost — rather than this one, which would only say "fewer than
  // six". A first mutation run failed both, and a suite that reports the wrong
  // test is a suite that sends the next reader to the wrong place.
  assert.ok(envelopeStores().length >= 6, `envelope stores: ${envelopeStores().join(", ")}`);
  assert.ok(subscribedStores().length >= 1, `subscribed stores: ${subscribedStores().join(", ")}`);
  assert.ok(envelopeStores().includes("useSpacesStore"), "useSpacesStore should be in the envelope");
});

test("⚠⚠ the autosave subscribes to EVERY store markupsEnvelope writes", () => {
  const envelope = envelopeStores();
  const subscribed = new Set(subscribedStores());
  const unwatched = envelope.filter((s) => !subscribed.has(s));
  assert.deepEqual(
    unwatched,
    [],
    `${unwatched.join(", ")} ${unwatched.length === 1 ? "is" : "are"} written into the .amed ` +
      `envelope but nothing schedules a save when ${unwatched.length === 1 ? "it changes" : "they change"}. ` +
      `A change confined to ${unwatched[0] ?? "that store"} is lost when the document closes.`,
  );
});

test("⚠ and subscribes to nothing the envelope does not write", () => {
  // The other direction is not a data-loss bug, but a subscription to a store
  // the envelope ignores writes the .amed on a change it cannot contain — an
  // I/O per keystroke somewhere else in the app, for a file that did not alter.
  const envelope = new Set(envelopeStores());
  const spurious = subscribedStores().filter((s) => !envelope.has(s));
  assert.deepEqual(spurious, [], `${spurious.join(", ")} schedules a save it cannot affect`);
});
