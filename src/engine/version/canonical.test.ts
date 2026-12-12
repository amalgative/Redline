import { test } from "node:test";
import assert from "node:assert/strict";
import { PRECISION, canonicalJson, hashCanonical, sha256Hex } from "./canonical.ts";

/**
 * Canonical JSON + SHA-256, against `spec_hard.md` §H2.3.
 *
 * The property under test is never "the string looks right" — it is **two
 * values hash the same iff they are the same value**. Every test here is
 * written as a pair: the thing that must collide, and the thing that must not.
 * A canonicalizer that collapses too much is as broken as one that collapses
 * too little, and only the second kind is visible without the pairs.
 */

const HASH = /^[0-9a-f]{64}$/;

// ── The invariant everything else rests on ─────────────────────────────────

test("⚠ canonicalization is IDEMPOTENT — a restored blob re-commits to the same hash", async () => {
  const markup = {
    id: "m1",
    type: "polyline",
    page: 3,
    points: [
      { x: 0.1 + 0.2, y: 10 },
      { x: 4, y: -0 },
    ],
    style: { strokeColor: "#f00", strokeWidth: 1.5, dashScale: undefined },
    meta: { author: "dev" },
  };
  const once = canonicalJson(markup);
  const twice = canonicalJson(JSON.parse(once));
  const thrice = canonicalJson(JSON.parse(twice));
  assert.equal(twice, once);
  assert.equal(thrice, once);
  assert.equal(await hashCanonical(JSON.parse(once)), await hashCanonical(markup));
});

test("⚠ the output is checked by a DIFFERENT tool — JSON.parse — not by this emitter", () => {
  // The emitter writes the string by hand, so nothing about it is guaranteed to
  // be legal JSON. Parsing it back with the platform parser and comparing
  // structurally is the independent reader. This is what caught the sparse-array
  // bug: `[1,,3].map(…)` keeps the hole and `join` renders it as nothing, so the
  // emitter produced `[1,,3]`, which does not parse.
  const shapes: unknown[] = [
    {},
    [],
    [1, , 3], // eslint-disable-line no-sparse-arrays
    [[], [[]], [{ a: [] }]],
    { a: 1, b: [1, 2, { c: null }], d: "quote\" back\\slash\nnewline\ttab" },
    { "": "empty key", "10": 1, "2": 2, "é": "unicode", "\u0000": "nul" },
    { deep: { deep: { deep: { deep: { x: 0.1 + 0.2 } } } } },
    [true, false, null, 0, -0, 1e21, 1e-7],
    "just a string",
    42,
    true,
    null,
  ];
  for (const s of shapes) {
    const text = canonicalJson(s);
    const parsed = JSON.parse(text); // throws if the emitter wrote malformed JSON
    // Re-canonicalizing what the parser produced must land on the same string.
    assert.equal(canonicalJson(parsed), text, `not a fixed point: ${text}`);
  }
});

// ── Rule 1: sorted keys, and the seam that makes the order matter ──────────

test("§H2.3 rule 1 — keys are emitted in sorted order, at every depth", () => {
  assert.equal(
    canonicalJson({ z: 1, a: 2, m: { zz: 3, aa: 4 } }),
    '{"a":2,"m":{"aa":4,"zz":3},"z":1}',
  );
});

test("§H2.3 rule 1 — insertion order cannot change the output", async () => {
  const a = { id: "m1", page: 2, type: "cloud" };
  const b = { type: "cloud", id: "m1", page: 2 };
  const c = { page: 2, type: "cloud", id: "m1" };
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(canonicalJson(b), canonicalJson(c));
  assert.equal(await hashCanonical(a), await hashCanonical(c));
});

test("⚠⚠ rule 1 — integer-like keys sort as STRINGS, which a JSON.stringify rebuild does not do", () => {
  const pageMap = { "10": "a", "2": "b", id: "c" };
  // What the format's own rule asks for: the keys, sorted.
  assert.deepEqual(Object.keys(pageMap).sort(), ["10", "2", "id"]);
  assert.equal(canonicalJson(pageMap), '{"10":"a","2":"b","id":"c"}');

  // The shortcut — rebuild with sorted insertion, then stringify. It is
  // deterministic, so it dedups fine locally; it is simply NOT sorted, because
  // JS moves integer-like keys to the front numerically. The servers repo
  // reimplements this model (§H2.6 diff-upload), and an implementation that
  // sorts as strings would disagree with this on every page-keyed object.
  const rebuilt = JSON.stringify(
    Object.fromEntries(Object.keys(pageMap).sort().map((k) => [k, (pageMap as Record<string, string>)[k]])),
  );
  assert.equal(rebuilt, '{"2":"b","10":"a","id":"c"}');
  assert.notEqual(rebuilt, canonicalJson(pageMap), "the shortcut no longer differs — this guard is now decoration");
});

// ── Rule 2: fixed float precision ─────────────────────────────────────────

test("§H2.3 rule 2 — 0.1 + 0.2 and 0.3 are the same markup", async () => {
  assert.equal(0.1 + 0.2, 0.30000000000000004); // the noise this rule exists for
  assert.notEqual(String(0.1 + 0.2), String(0.3));
  assert.equal(canonicalJson({ x: 0.1 + 0.2 }), '{"x":0.3}');
  assert.equal(await hashCanonical({ x: 0.1 + 0.2 }), await hashCanonical({ x: 0.3 }));
});

test("§H2.3 rule 2 — a nudge-and-undo round trip does not fork the blob", async () => {
  // ⚠ The nudge distance matters and most do not reproduce: 100.5 + 0.1 - 0.1
  // is exactly 100.5, so the first version of this test proved nothing and its
  // own guard is what said so. 1.5 + 0.7 - 0.7 does leave noise.
  const before = { x: 1.5, y: 30.5 };
  const nudged = { x: before.x + 0.7, y: before.y + 2.3 };
  const back = { x: nudged.x - 0.7, y: nudged.y - 2.3 };
  assert.notEqual(back.x, before.x, "float noise no longer present — this example stopped exercising the rule");
  assert.notEqual(back.y, before.y, "float noise no longer present — this example stopped exercising the rule");
  assert.equal(await hashCanonical(back), await hashCanonical(before));
});

test("⚠ rule 2 rounds only noise — a real difference at drawing scale survives", async () => {
  // 1e-6 pt is ~0.35 nanometres; nothing a user, tool or importer produces is
  // anywhere near it. A change one order ABOVE the precision must not collapse.
  assert.notEqual(await hashCanonical({ x: 1 }), await hashCanonical({ x: 1 + 10 ** -PRECISION }));
  assert.notEqual(await hashCanonical({ x: 100.5 }), await hashCanonical({ x: 100.5001 }));
  assert.equal(canonicalJson({ x: 1234.567891 }), '{"x":1234.567891}');
  // Integers are untouched.
  assert.equal(canonicalJson({ page: 3, w: 14400 }), '{"page":3,"w":14400}');
});

test("rule 2 — negative zero canonicalizes to zero, and UNDERFLOW is what produces one", async () => {
  assert.ok(!Object.is(-0, 0)); // they are distinguishable in JS

  // ⚠ Two things this test pins that are NOT where you would expect them.
  // A literal -0 never reaches the rounding step's own normalization, because
  // `toFixed` has already flattened it; UNDERFLOW is what produces a -0. And
  // the collapse itself happens at emit — `JSON.stringify(-0)` is "0" — not in
  // `roundNumber`, which is why `roundNumber` carries no -0 branch. The
  // property below is real and worth pinning; the line you would write to
  // implement it is dead.
  assert.equal((-0).toFixed(PRECISION), "0.000000");
  assert.equal((-(10 ** -(PRECISION + 3))).toFixed(PRECISION), "-0.000000");
  assert.ok(Object.is(Number((-(10 ** -(PRECISION + 3))).toFixed(PRECISION)), -0));

  const tiny = -(10 ** -(PRECISION + 3)); // underflows to -0 on rounding
  assert.equal(canonicalJson({ y: tiny }), '{"y":0}');
  assert.equal(await hashCanonical({ y: tiny }), await hashCanonical({ y: 10 ** -(PRECISION + 3) }));
  assert.equal(await hashCanonical({ y: tiny }), await hashCanonical({ y: 0 }));
  assert.equal(canonicalJson({ y: -0 }), '{"y":0}');
});

// ── Rule 3: undefined is absent ───────────────────────────────────────────

test("§H2.3 rule 3 — an undefined property is the same markup as an absent one", async () => {
  assert.equal(canonicalJson({ a: 1, b: undefined }), '{"a":1}');
  assert.equal(await hashCanonical({ a: 1, b: undefined }), await hashCanonical({ a: 1 }));
  // …but an explicit null is a VALUE (fillColor: null means hollow) and is kept.
  assert.equal(canonicalJson({ a: 1, fillColor: null }), '{"a":1,"fillColor":null}');
  assert.notEqual(await hashCanonical({ fillColor: null }), await hashCanonical({}));
});

// ── Rule 4: non-finite numbers are refused, never written as null ──────────

test("⚠⚠ §H2.3 rule 4 — NaN and Infinity are REFUSED, because JSON.stringify writes them as null", () => {
  // The silent failure being prevented: a NaN coordinate would commit, restore
  // and render as a missing value, with no error at any point.
  assert.equal(JSON.stringify({ x: NaN }), '{"x":null}');
  assert.equal(JSON.stringify({ x: Infinity }), '{"x":null}');
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(() => canonicalJson({ x: bad }), /non-finite/);
  }
  assert.throws(() => canonicalJson([1, NaN]), /non-finite/);
});

test("values JSON cannot represent are refused rather than silently dropped", () => {
  assert.throws(() => canonicalJson({ f: () => 1 }), /Cannot canonicalize a function/);
  assert.throws(() => canonicalJson({ s: Symbol("x") }), /Cannot canonicalize a symbol/);
  assert.throws(() => canonicalJson({ n: 1n }), /Cannot canonicalize a bigint/);
  assert.throws(() => canonicalJson(undefined), /has no JSON representation/);
  // JSON.stringify drops all three from an object without a word.
  assert.equal(JSON.stringify({ f: () => 1, s: Symbol("x") }), "{}");
});

test("a self-referencing value is refused by name rather than blowing the stack", () => {
  const cyclic: Record<string, unknown> = { id: "m1" };
  cyclic.self = cyclic;
  assert.throws(() => canonicalJson(cyclic), /references itself/);
});

// ── Arrays ────────────────────────────────────────────────────────────────

test("array order is meaningful and is never sorted", async () => {
  const forward = { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] };
  const reversed = { points: [...forward.points].reverse() };
  assert.equal(canonicalJson(forward), '{"points":[{"x":0,"y":0},{"x":10,"y":0},{"x":10,"y":10}]}');
  assert.notEqual(await hashCanonical(forward), await hashCanonical(reversed));
});

test("an array hole or undefined element becomes null, exactly as JSON does", () => {
  assert.equal(canonicalJson([1, undefined, 3]), "[1,null,3]");
  // eslint-disable-next-line no-sparse-arrays
  assert.equal(canonicalJson([1, , 3]), "[1,null,3]");
  assert.equal(canonicalJson([]), "[]");
});

// ── Hashing ───────────────────────────────────────────────────────────────

test("⚠ sha256Hex matches the published NIST vectors — checked against a source outside this repo", async () => {
  // FIPS 180-4 / NIST CSRC example values. Verified against an implementation
  // that is not this one, per the rule about not grading your own homework.
  assert.equal(
    await sha256Hex(""),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  assert.equal(
    await sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(
    await sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
  );
});

test("sha256Hex hashes bytes and the equivalent UTF-8 string identically", async () => {
  assert.equal(await sha256Hex(new TextEncoder().encode("abc")), await sha256Hex("abc"));
  // Non-ASCII must go through UTF-8, not UTF-16.
  assert.equal(await sha256Hex("é"), await sha256Hex(new Uint8Array([0xc3, 0xa9])));
});

test("hashCanonical returns lowercase hex, and differs for values that differ", async () => {
  const h = await hashCanonical({ id: "m1", page: 1 });
  assert.match(h, HASH);
  assert.notEqual(h, await hashCanonical({ id: "m1", page: 2 }));
  assert.notEqual(h, await hashCanonical({ id: "m2", page: 1 }));
  assert.equal(h, await hashCanonical({ page: 1, id: "m1" }));
});

test("hashCanonical is the hash OF the canonical form, so the two can never drift apart", async () => {
  const v = { b: 2, a: 1 };
  assert.equal(await hashCanonical(v), await sha256Hex(canonicalJson(v)));
});

// ── The dedup property, stated as §H2.6's gate states it ──────────────────

test("⚠ §H2.6's gate in miniature — editing one markup of five changes exactly one hash", async () => {
  const scene = [1, 2, 3, 4, 5].map((n) => ({
    id: `m${n}`,
    type: "rect",
    page: 1,
    geo: { x0: n * 10, y0: 0, x1: n * 10 + 5, y1: 5 },
  }));
  const before = await Promise.all(scene.map(hashCanonical));

  const after = await Promise.all(
    scene.map((m, i) => hashCanonical(i === 2 ? { ...m, geo: { ...m.geo, x1: m.geo.x1 + 1 } } : m)),
  );

  const changed = before.filter((h, i) => h !== after[i]);
  assert.equal(changed.length, 1, "exactly one blob should be new");
  assert.equal(new Set([...before, ...after]).size, 6, "five shared blobs plus one new one");
});
