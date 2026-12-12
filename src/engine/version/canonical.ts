/**
 * Canonical JSON + SHA-256 — the addressing layer under §H2's commit store.
 * (`spec_hard.md` §H2.3.)
 *
 * §H2.3 makes this a **hard requirement**, and says why in one sentence:
 * *"without it, re-serializing an unchanged markup produces a different hash
 * and dedup silently stops working."* That failure is the quiet kind this
 * codebase keeps finding — nothing errors, every commit succeeds, and the
 * `blobs` table simply grows by the whole markup count on every commit instead
 * of by the number of markups that actually changed. The gate in §H2.6 exists
 * to catch exactly that: `blobs` must grow by **1 per commit, not by the markup
 * count**.
 *
 * Canonicalization is four rules, and the interesting thing about each is what
 * goes wrong when it is missing:
 *
 * 1. **Keys are emitted in sorted order** — and emitted by hand, not by
 *    `JSON.stringify`. ⚠ See `canonicalJson` for why building a key-sorted
 *    object and stringifying it does NOT work.
 * 2. **Numbers are rounded to a fixed precision** (`PRECISION` decimals), so
 *    `0.1 + 0.2` and `0.3` are the same markup. Without it a nudge-and-undo
 *    leaves a markup that is visually identical, semantically identical, and a
 *    different blob for ever.
 * 3. **`undefined` properties are dropped**, matching both JSON's own semantics
 *    and the markup model's "absent = default" idiom. `{ dashScale: undefined }`
 *    and `{}` are the same markup, and must hash the same or the first save
 *    after any code that assigns an explicit `undefined` re-uploads everything.
 * 4. **Non-finite numbers are refused.** ⚠ `JSON.stringify(NaN)` is `"null"` —
 *    a NaN coordinate would be committed as `null`, restore as `null`, and
 *    render as nothing. Refusing is the only way that fails loudly.
 *
 * The invariant that ties them together, and the one worth testing hardest:
 * **canonicalization is idempotent.** `canonical(JSON.parse(canonical(x)))`
 * must equal `canonical(x)`, because a checkout restores the *canonical* blob
 * and re-committing it unchanged must not produce a new hash.
 */

/**
 * Decimal places kept on every number.
 *
 * Six is far below anything expressible: geometry is in PDF points, so 1e-6 pt
 * is ~0.35 nanometres, while the float noise this exists to erase lives around
 * 1e-17. Anything a user, a tool or an importer can produce survives untouched.
 *
 * ⚠ Changing this changes every hash in every existing `.amed`. It is part of
 * the on-disk format, not a tuning knob — a change here needs a schema version
 * bump, or old commits stop deduping against new ones.
 */
export const PRECISION = 6;

/** Round to `PRECISION` decimals, deterministically, normalizing `-0` to `0`. */
function roundNumber(n: number): number {
  if (!Number.isFinite(n)) {
    throw new Error(
      `Cannot canonicalize the non-finite number ${String(n)}: JSON.stringify would write it as null, ` +
        `so it would be committed, restored and rendered as a missing value with no error anywhere.`,
    );
  }
  // `toFixed` is used rather than `Math.round(n * 1e6) / 1e6` because the
  // multiply overflows precision on large coordinates. Its own rounding is
  // quirky at exact halves (`1.005.toFixed(2)` is `"1.00"`), which does not
  // matter here: canonicalization needs to be DETERMINISTIC, not correctly
  // rounded. The same input always yields the same output.
  return Number(n.toFixed(PRECISION));
  //
  // ⚠ There is deliberately NO `r === 0 ? 0 : r` here, and the reason is worth
  // keeping so it is not "fixed" back in. Underflow really does produce a `-0`
  // — `(-1e-9).toFixed(6)` is `"-0.000000"` — but the only consumer of this
  // value is `JSON.stringify`, which emits `-0` as `0` already. A normalization
  // line here is dead: deleting it changes no output and fails no test, which is
  // how it was found. If a caller ever uses `roundNumber` OUTSIDE the emitter,
  // that caller has to collapse `-0` itself, because this does not.
}

/**
 * Serialize `value` to canonical JSON: sorted keys, fixed float precision,
 * `undefined` dropped, no insignificant whitespace.
 *
 * ⚠⚠ **The keys are written by this function, not by `JSON.stringify`, and
 * that is deliberate.** The usual shortcut — rebuild each object with its keys
 * inserted in sorted order, then `JSON.stringify` it — is *deterministic*, so
 * it dedups correctly within this codebase and passes every test written
 * against the markup model. What it is not is **sorted**: JavaScript enumerates
 * integer-like keys numerically and ahead of every string key, whatever order
 * they were inserted in, so `{"2":…,"10":…,"id":…}` comes out `2,10,id` where
 * the sort asked for `10,2,id`.
 *
 * That only costs something at the seam, and §H2 has one:
 * `amalgative_servers/docs/VERSIONING.md` §4 shares this canonical-JSON
 * + SHA-256 model so a local commit publishes as a **diff-upload** rather than
 * a re-upload (§H2.6). A second implementation, in another language, following
 * the rule as written, sorts those keys as strings — and then every hash the
 * client offers is one the server has never seen. The failure is silent and
 * looks like nothing at all: the upload just contains everything, every time.
 * Any object with numeric-looking keys reaches this — a page map, a layer
 * index, anything keyed by page number.
 *
 * @throws on a non-finite number, or a value JSON cannot represent
 *   (`function`, `symbol`, `bigint`) — dropping those silently is how a field
 *   goes missing without anything to grep for.
 */
export function canonicalJson(value: unknown): string {
  const out = encode(value, new Set());
  if (out === undefined) {
    throw new Error("Cannot canonicalize `undefined` as a whole value; it has no JSON representation.");
  }
  return out;
}

/** Returns `undefined` for values JSON omits (an `undefined` property). */
function encode(v: unknown, seen: Set<object>): string | undefined {
  if (v === null) return "null";

  switch (typeof v) {
    case "undefined":
      return undefined;
    case "boolean":
      return v ? "true" : "false";
    case "number":
      return JSON.stringify(roundNumber(v));
    case "string":
      return JSON.stringify(v);
    case "bigint":
    case "function":
    case "symbol":
      throw new Error(`Cannot canonicalize a ${typeof v}; JSON has no representation for it.`);
  }

  const obj = v as object;
  // A cycle would otherwise recurse until the stack dies, with a message that
  // says nothing about which markup was at fault.
  if (seen.has(obj)) throw new Error("Cannot canonicalize a value that references itself.");
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      // Array order is meaningful (a polyline's vertices) and is never sorted.
      // A hole or an `undefined` element becomes `null`, exactly as JSON does.
      //
      // ⚠ Indexed deliberately rather than with `Array#map`. `map` SKIPS holes
      // and preserves them in its result, so `[1,,3].map(…)` is still sparse and
      // `join(",")` renders the hole as nothing at all — `[1,,3]`, which is not
      // JSON and does not parse. Found by the round-trip test, not by reading.
      const items: string[] = [];
      for (let i = 0; i < obj.length; i++) items.push(encode(obj[i], seen) ?? "null");
      return `[${items.join(",")}]`;
    }
    const parts: string[] = [];
    for (const key of Object.keys(obj).sort()) {
      const encoded = encode((obj as Record<string, unknown>)[key], seen);
      if (encoded === undefined) continue; // rule 3: an undefined property is an absent property
      parts.push(`${JSON.stringify(key)}:${encoded}`);
    }
    return `{${parts.join(",")}}`;
  } finally {
    seen.delete(obj);
  }
}

/** Lowercase hex SHA-256 of a UTF-8 string or a byte array. */
export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  // `crypto.subtle` is present in the Tauri webview and in Node ≥20, so this is
  // one implementation for the app, the tests and any headless probe — no
  // dependency, which is §H2's whole claim to being the cheapest section.
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The content address of a value: SHA-256 of its canonical JSON.
 *
 * This is the `blobs.hash` of a markup and the `commits.hash` of a commit body.
 * Two values hash the same **iff** they canonicalize the same, which is the
 * property the whole store rests on.
 */
export async function hashCanonical(value: unknown): Promise<string> {
  return sha256Hex(canonicalJson(value));
}
