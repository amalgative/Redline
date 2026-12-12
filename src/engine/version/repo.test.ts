import { test } from "node:test";
import assert from "node:assert/strict";
import type { Markup } from "../scene/markup.ts";
import {
  CURRENT_SCHEMA_VERSION,
  MemoryVersionStore,
  PdfMismatchError,
  SchemaVersionError,
  checkout,
  commitMarkups,
  diffCommits,
  hashPdf,
  headCommit,
  sheetHash,
  listCommits,
  tagCommit,
  type Commit,
  type CommitEntry,
} from "./repo.ts";
import { canonicalJson } from "./canonical.ts";

/**
 * The `.amed` commit store, against `spec_hard.md` §H2.3–§H2.6.
 *
 * §H2.6 states the gate as measurements rather than prose, so those are the
 * tests, close to verbatim:
 *
 *   > on `BB_test.pdf`, three commits with one markup edited between each —
 *   > `blobs` row count grows by **1 per commit, not by the markup count**;
 *   > diff reports exactly 1 modified and 0 added/deleted; checkout of commit 1
 *   > restores byte-identical markup JSON; checkout after a slip-sheet
 *   > **refuses** and names the expected sheet.
 *
 * The real-file half of that gate lives in `repoReal.test.ts`, which runs it on
 * the actual 76 markups of `BB_test.pdf`. This file pins the model.
 */

const PDF_A = "a".repeat(64); // stand-in content hashes; the real ones come from hashPdf
const PDF_B = "b".repeat(64);

/**
 * ⚠ Every field is a pure function of `(id, x)` — nothing here may come from a
 * counter or a clock. The first version used `created: 1000 + seq++`, so
 * `rect("m1", 0)` produced a DIFFERENT markup each time it was called, and four
 * tests that depended on "the same markup twice" failed. The bug was in the
 * probe, not the store, and it is exactly the shape a content-addressed test
 * suite is most vulnerable to: an incidental field makes every blob unique and
 * the dedup being tested silently never happens.
 */
function rect(id: string, x: number): Markup {
  return {
    id,
    type: "rectangle",
    page: 0,
    layerId: null,
    geo: { box: { x0: x, y0: 0, x1: x + 10, y1: 10 } },
    style: {
      strokeColor: "#ff0000",
      strokeWidth: 1,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 1,
      lineStyle: "solid",
    },
    meta: { author: "dev", created: 1000, subject: "Rectangle" },
  } as unknown as Markup;
}

const base = (n: number) => [rect("m1", 0), rect("m2", 20), rect("m3", 40)].slice(0, n);

async function commit(
  store: MemoryVersionStore,
  markups: Markup[],
  message: string,
  extra: Partial<Parameters<typeof commitMarkups>[1]> = {},
) {
  return commitMarkups(store, {
    markups,
    pdfHash: PDF_A,
    message,
    author: "dev",
    timestamp: 1_700_000_000_000 + store.blobCount,
    ...extra,
  });
}

// ── §H2.6's gate, stated as the spec states it ────────────────────────────

test("⚠⚠ §H2.6 GATE — three commits, one markup edited between each: blobs grow by 1, not by markup count", async () => {
  const store = new MemoryVersionStore();
  const markups = base(3);

  const c1 = await commit(store, markups, "initial");
  assert.equal(c1.blobsWritten, 3, "the first commit stores all three");
  assert.equal(store.blobCount, 3);

  const edited1 = markups.map((m, i) => (i === 1 ? rect("m2", 25) : m));
  const c2 = await commit(store, edited1, "move m2");
  assert.equal(c2.blobsWritten, 1, "only the changed markup is a new blob");
  assert.equal(store.blobCount, 4);

  const edited2 = edited1.map((m, i) => (i === 1 ? rect("m2", 30) : m));
  const c3 = await commit(store, edited2, "move m2 again");
  assert.equal(c3.blobsWritten, 1);
  assert.equal(store.blobCount, 5);

  // The anti-case: snapshot-per-commit (spec.md §25) would have stored 9.
  assert.notEqual(store.blobCount, 9);
  assert.equal(c3.entryCount, 3, "every commit still contains all three markups");
});

test("⚠ §H2.6 GATE — the diff reports exactly 1 modified and 0 added/deleted", async () => {
  const store = new MemoryVersionStore();
  const markups = base(3);
  const c1 = await commit(store, markups, "initial");
  const c2 = await commit(store, markups.map((m, i) => (i === 1 ? rect("m2", 25) : m)), "move m2");

  const d = await diffCommits(store, c1.commit.hash, c2.commit.hash);
  assert.equal(d.modified.length, 1);
  assert.equal(d.added.length, 0);
  assert.equal(d.deleted.length, 0);
  assert.equal(d.modified[0].before.id, "m2");
  assert.notDeepEqual(d.modified[0].before, d.modified[0].after);
});

test("⚠ §H2.6 GATE — checkout of commit 1 restores byte-identical markup JSON", async () => {
  const store = new MemoryVersionStore();
  const markups = base(3);
  const c1 = await commit(store, markups, "initial");
  await commit(store, markups.map((m, i) => (i === 1 ? rect("m2", 25) : m)), "move m2");

  const restored = await checkout(store, c1.commit.hash, { currentPdfHash: PDF_A });
  assert.equal(restored.length, 3);
  assert.deepEqual(
    restored.map(canonicalJson),
    markups.map(canonicalJson),
    "restored markups are not byte-identical to what was committed",
  );
});

test("⚠⚠ §H2.6 GATE — checkout after a slip sheet REFUSES and names the sheet it expected", async () => {
  const store = new MemoryVersionStore();
  const c1 = await commit(store, base(3), "before the slip sheet");

  // The base PDF is replaced under the markups — exactly what §378 does.
  await assert.rejects(
    () => checkout(store, c1.commit.hash, { currentPdfHash: PDF_B }),
    (err: unknown) => {
      assert.ok(err instanceof PdfMismatchError);
      assert.equal(err.expectedPdfHash, PDF_A);
      assert.equal(err.actualPdfHash, PDF_B);
      assert.equal(err.expectedAt, c1.commit.version);
      assert.match(err.message, /v0\.00\.001/, "the refusal must name the commit");
      assert.match(err.message, /wrong drawing/);
      return true;
    },
  );

  // …and it is the user's call, not ours.
  const forced = await checkout(store, c1.commit.hash, { currentPdfHash: PDF_B, force: true });
  assert.equal(forced.length, 3);
});

test("⚠ the refusal names where the LIVE sheet belongs, when a commit matches it", async () => {
  const store = new MemoryVersionStore();
  const c1 = await commit(store, base(3), "on sheet A");
  const c2 = await commit(store, base(2), "on sheet B", { pdfHash: PDF_B });

  await assert.rejects(
    () => checkout(store, c1.commit.hash, { currentPdfHash: PDF_B }),
    (err: unknown) => {
      assert.ok(err instanceof PdfMismatchError);
      assert.match(err.message, new RegExp(`sheet open now matches ${c2.commit.version.replace(/\./g, "\\.")}`));
      return true;
    },
  );
});

test("the refusal says so plainly when NO commit matches the live sheet", async () => {
  const store = new MemoryVersionStore();
  const c1 = await commit(store, base(3), "on sheet A");
  await assert.rejects(
    () => checkout(store, c1.commit.hash, { currentPdfHash: PDF_B }),
    /No commit in this history was made against the sheet open now/,
  );
});

// ── Versions, parents, linear history ─────────────────────────────────────

test("the first commit is v0.00.001 with no parent; each next follows the tip", async () => {
  const store = new MemoryVersionStore();
  const c1 = await commit(store, base(1), "one");
  assert.equal(c1.commit.version, "v0.00.001");
  assert.equal(c1.commit.parentHash, null);

  const c2 = await commit(store, base(2), "two");
  assert.equal(c2.commit.version, "v0.00.002");
  assert.equal(c2.commit.parentHash, c1.commit.hash);

  const c3 = await commit(store, base(3), "three", { bump: "minor" });
  assert.equal(c3.commit.version, "v0.01.000");
  assert.equal(c3.commit.parentHash, c2.commit.hash);

  assert.equal((await headCommit(store))?.hash, c3.commit.hash);
  assert.deepEqual((await listCommits(store)).map((c) => c.version), ["v0.00.001", "v0.00.002", "v0.01.000"]);
});

test("⚠ the tip is found by NUMERIC version order, not by insertion or string order", async () => {
  const store = new MemoryVersionStore();
  // ⚠ Zero-padding makes a string sort AGREE with a numeric one at the same
  // width — v0.00.009 < v0.00.010 < v0.00.012 lexically as well as numerically.
  // The first version of this test walked to v0.00.012 and asserted the lexical
  // max was v0.00.009; it is not, and the test was wrong rather than the code.
  // The orders only diverge once a component EXCEEDS its padding, so this walks
  // the minor past 99 (§H2.2 rule 2: v0.99 → v0.100, no carry).
  let last: Commit | null = null;
  for (let i = 0; i < 101; i++) {
    last = (await commit(store, base((i % 3) + 1), `c${i}`, { bump: "minor" })).commit;
  }
  assert.equal(last?.version, "v0.101.000");
  assert.equal((await headCommit(store))?.version, "v0.101.000");

  // Now the orders genuinely disagree, so the assertion means something.
  const versions = (await store.listCommits()).map((c) => c.version);
  assert.equal([...versions].sort().pop(), "v0.99.000", "example stopped distinguishing the two orders");
  assert.notEqual([...versions].sort().pop(), last?.version);

  // …and the listing is in numeric order end to end.
  const listed = (await listCommits(store)).map((c) => c.version);
  assert.equal(listed[0], "v0.01.000");
  assert.equal(listed[listed.length - 1], "v0.101.000");
  assert.equal(listed[98], "v0.99.000");
  assert.equal(listed[99], "v0.100.000");
});

test("headCommit and listCommits on an empty store are null and []", async () => {
  const store = new MemoryVersionStore();
  assert.equal(await headCommit(store), null);
  assert.deepEqual(await listCommits(store), []);
});

// ── The commit hash covers the CONTENT ────────────────────────────────────

test("⚠⚠ two commits with identical metadata but different content get different hashes", async () => {
  // If the hash covered only the metadata, these would collide on the `hash`
  // PRIMARY KEY and the second commit would be lost or rejected.
  const s1 = new MemoryVersionStore();
  const s2 = new MemoryVersionStore();
  const fixed = { pdfHash: PDF_A, message: "same", author: "dev", timestamp: 1 };

  const a = await commitMarkups(s1, { markups: base(3), ...fixed });
  const b = await commitMarkups(s2, { markups: base(2), ...fixed });
  assert.equal(a.commit.version, b.commit.version, "same version — only the content differs");
  assert.notEqual(a.commit.hash, b.commit.hash);
});

test("the commit hash is stable across markup ORDER — the same content is the same commit", async () => {
  const s1 = new MemoryVersionStore();
  const s2 = new MemoryVersionStore();
  const fixed = { pdfHash: PDF_A, message: "same", author: "dev", timestamp: 1 };
  const ms = base(3);
  const a = await commitMarkups(s1, { markups: ms, ...fixed });
  const b = await commitMarkups(s2, { markups: [...ms].reverse(), ...fixed });
  assert.equal(a.commit.hash, b.commit.hash);
});

test("committing the same markups twice writes zero new blobs", async () => {
  const store = new MemoryVersionStore();
  await commit(store, base(3), "one");
  const again = await commit(store, base(3), "no changes, new message");
  assert.equal(again.blobsWritten, 0);
  assert.equal(again.entryCount, 3);
  assert.equal(store.blobCount, 3);
});

// ── Refusals ──────────────────────────────────────────────────────────────

test("⚠ duplicate markup ids are refused — commit_entries would drop them silently", async () => {
  const store = new MemoryVersionStore();
  await assert.rejects(
    () => commit(store, [rect("m1", 0), rect("m1", 50), rect("m2", 20)], "dupes"),
    /appear more than once/,
  );
  assert.equal(store.blobCount, 0, "nothing was written");
});

test("⚠ a blob from a NEWER schema is refused, not parsed with its unknown fields dropped", async () => {
  const store = new MemoryVersionStore();
  const c = await commit(store, base(2), "from the future", {
    schemaVersion: CURRENT_SCHEMA_VERSION + 1,
  });
  await assert.rejects(
    () => checkout(store, c.commit.hash, { currentPdfHash: PDF_A }),
    (err: unknown) => {
      assert.ok(err instanceof SchemaVersionError);
      assert.equal(err.blobSchema, CURRENT_SCHEMA_VERSION + 1);
      assert.match(err.message, /silently drop every field/);
      return true;
    },
  );
});

test("⚠ an OLDER schema is refused too, because no migration chain exists in this tree", async () => {
  const store = new MemoryVersionStore();
  const c = await commit(store, base(2), "from the past", { schemaVersion: CURRENT_SCHEMA_VERSION - 1 });
  await assert.rejects(
    () => checkout(store, c.commit.hash, { currentPdfHash: PDF_A }),
    (err: unknown) => {
      assert.ok(err instanceof SchemaVersionError);
      assert.match(err.message, /no migration to schema/);
      return true;
    },
  );
});

test("⚠ a missing blob fails the whole checkout rather than restoring fewer markups", async () => {
  // A partial restore is indistinguishable from a commit that genuinely had
  // fewer markups — the silent class of failure this codebase keeps finding.
  const store = new MemoryVersionStore();
  const c = await commit(store, base(3), "three");
  const broken: typeof store = Object.create(store);
  broken.getBlobs = async (hashes: string[]) => {
    const all = await MemoryVersionStore.prototype.getBlobs.call(store, hashes);
    const first = [...all.keys()][0];
    all.delete(first);
    return all;
  };
  await assert.rejects(
    () => checkout(broken, c.commit.hash, { currentPdfHash: PDF_A }),
    /history is incomplete; nothing was restored/,
  );
});

test("checkout and diff of an unknown commit name the hash rather than returning empty", async () => {
  const store = new MemoryVersionStore();
  const c = await commit(store, base(1), "one");
  await assert.rejects(() => checkout(store, "nope", { currentPdfHash: PDF_A }), /No commit nope/);
  await assert.rejects(() => diffCommits(store, c.commit.hash, "nope"), /No commit nope/);
  await assert.rejects(() => diffCommits(store, "nope", c.commit.hash), /No commit nope/);
});

test("a commit hash cannot be written twice", async () => {
  const store = new MemoryVersionStore();
  const c = await commit(store, base(1), "one");
  const entries: CommitEntry[] = await store.getEntries(c.commit.hash);
  await assert.rejects(() => store.putCommit(c.commit, entries, []), /already exists/);
});

// ── Diff, in full ─────────────────────────────────────────────────────────

test("§H2.4 — added, deleted and modified are each reported, with their markups", async () => {
  const store = new MemoryVersionStore();
  const c1 = await commit(store, [rect("keep", 0), rect("gone", 20), rect("edit", 40)], "one");
  const c2 = await commit(store, [rect("keep", 0), rect("edit", 45), rect("new", 60)], "two");

  const d = await diffCommits(store, c1.commit.hash, c2.commit.hash);
  assert.deepEqual(d.added.map((m) => m.id), ["new"]);
  assert.deepEqual(d.deleted.map((m) => m.id), ["gone"]);
  assert.deepEqual(d.modified.map((m) => m.before.id), ["edit"]);
  assert.equal(d.modified[0].after.id, "edit");
  // The markups come back WHOLE, not as ids — compared against the committed
  // form rather than by poking at a field, since `Markup` is a union and not
  // every member has `geo` (which is what `tsc -p tsconfig.test.json` said, and
  // `npm run typecheck` did not: neither typecheck subsumes the other).
  assert.equal(canonicalJson(d.added[0]), canonicalJson(rect("new", 60)));
  assert.equal(canonicalJson(d.deleted[0]), canonicalJson(rect("gone", 20)));
  assert.equal(canonicalJson(d.modified[0].before), canonicalJson(rect("edit", 40)));
  assert.equal(canonicalJson(d.modified[0].after), canonicalJson(rect("edit", 45)));
});

test("§H2.4 — a diff of a commit against itself is empty in all three lists", async () => {
  const store = new MemoryVersionStore();
  const c = await commit(store, base(3), "one");
  const d = await diffCommits(store, c.commit.hash, c.commit.hash);
  assert.deepEqual(d, { added: [], deleted: [], modified: [] });
});

test("§H2.4 — the diff is directional: A→B added is B→A deleted", async () => {
  const store = new MemoryVersionStore();
  const c1 = await commit(store, base(2), "two");
  const c2 = await commit(store, base(3), "three");
  const forward = await diffCommits(store, c1.commit.hash, c2.commit.hash);
  const backward = await diffCommits(store, c2.commit.hash, c1.commit.hash);
  assert.deepEqual(forward.added.map((m) => m.id), ["m3"]);
  assert.deepEqual(backward.deleted.map((m) => m.id), ["m3"]);
  assert.equal(forward.deleted.length, 0);
  assert.equal(backward.added.length, 0);
});

test("⚠ a markup that MOVED and back between two commits is not reported as modified", async () => {
  // The blobHash inequality is the whole comparison, and canonicalization has
  // already answered the float-tolerance question — so this is free.
  const store = new MemoryVersionStore();
  const c1 = await commit(store, base(3), "one");
  await commit(store, base(3).map((m, i) => (i === 0 ? rect("m1", 5) : m)), "moved");
  const c3 = await commit(store, base(3), "moved back");
  const d = await diffCommits(store, c1.commit.hash, c3.commit.hash);
  assert.deepEqual(d, { added: [], deleted: [], modified: [] });
});

// ── Tags ──────────────────────────────────────────────────────────────────

test("tags name a commit, and an unknown commit or blank name is refused", async () => {
  const store = new MemoryVersionStore();
  const c = await commit(store, base(1), "one");
  await tagCommit(store, "  Issued for Construction  ", c.commit.hash);
  assert.deepEqual(await store.listTags(), [{ name: "Issued for Construction", commitHash: c.commit.hash }]);
  await assert.rejects(() => tagCommit(store, "x", "nope"), /No commit nope/);
  await assert.rejects(() => tagCommit(store, "   ", c.commit.hash), /needs a name/);
});

// ── hashPdf ───────────────────────────────────────────────────────────────

test("hashPdf distinguishes two different sheets and matches itself", async () => {
  const a = await hashPdf(new Uint8Array([1, 2, 3]));
  const b = await hashPdf(new Uint8Array([1, 2, 4]));
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, b);
  assert.equal(a, await hashPdf(new Uint8Array([1, 2, 3])));
});

// ── sheetHash — the guard's actual coverage ───────────────────────────────

test("⚠⚠ REPLACE PAGES is caught — it changes the page model, NOT the bytes", async () => {
  // The bug this exists for: `hashPdf(rt.pdfBytes)` alone is blind to
  // `ReplacePagesCommand`, which swaps which source fills a logical page in the
  // MODEL and never touches the bytes. A checkout after it would have seen a
  // matching hash and put every markup over the new drawing.
  const bytes = new Uint8Array([1, 2, 3]);
  const before = [
    { source: "self", sourceIndex: 0, rotate: 0 },
    { source: "self", sourceIndex: 1, rotate: 0 },
  ];
  // Exactly what ReplacePagesCommand does: same page, different source content.
  const after = [
    { source: "self", sourceIndex: 0, rotate: 0 },
    { source: "aux-1", sourceIndex: 4, rotate: 0 },
  ];

  assert.equal(await hashPdf(bytes), await hashPdf(bytes), "the BYTES are identical — that is the trap");
  assert.notEqual(
    await sheetHash(bytes, before),
    await sheetHash(bytes, after),
    "sheetHash must notice a replaced page",
  );
});

test("⚠ page ORDER is part of the sheet identity — a reorder moves markups too", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const a = [
    { source: "self", sourceIndex: 0, rotate: 0 },
    { source: "self", sourceIndex: 1, rotate: 0 },
  ];
  const reordered = [a[1], a[0]];
  assert.notEqual(await sheetHash(bytes, a), await sheetHash(bytes, reordered));
});

test("sheetHash is stable for an unchanged sheet, and notices changed BYTES", async () => {
  const pages = [{ source: "self", sourceIndex: 0, rotate: 0 }];
  const a = new Uint8Array([1, 2, 3]);
  const b = new Uint8Array([1, 2, 4]);
  assert.equal(await sheetHash(a, pages), await sheetHash(a, [{ ...pages[0] }]), "rebuilt entries hash the same");
  assert.notEqual(await sheetHash(a, pages), await sheetHash(b, pages), "changed bytes still caught");
});

test("⚠ rotation counts, and a page id does NOT", async () => {
  const bytes = new Uint8Array([9]);
  const base = { source: "self", sourceIndex: 0, rotate: 0 };
  assert.notEqual(await sheetHash(bytes, [base]), await sheetHash(bytes, [{ ...base, rotate: 90 }]));
  // An `id` is reassigned by operations that change nothing a markup sits on,
  // so it is deliberately not part of the identity — including it would refuse
  // checkouts for no reason. Extra properties are ignored.
  const withId = { ...base, id: "page-abc" } as unknown as Parameters<typeof sheetHash>[1][number];
  assert.equal(await sheetHash(bytes, [base]), await sheetHash(bytes, [withId]));
});
