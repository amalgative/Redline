import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parseMarkupsPayload } from "../export/exportPdf.ts";
import { fixtureAbsent, BB_TEST_AMED, BB_TEST, FHES, FHES_AMED } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_AMED = fixtureAbsent(BB_TEST_AMED);

/**
 * **A REAL `.amed` sidecar, opened and read.**
 *
 * ⚠⚠ **The handover said for weeks that "nothing exercises a real `.amed`", and
 * carried it as BLOCKED.** The reasoning was that the sidecar is opened through
 * a Tauri IPC command (`ipc/commands.ts`), so reading one needs Rust. That is
 * true of the app's READER and was mistaken for the FORMAT being unreachable —
 * the file is an ordinary SQLite database, and Node 22 ships `node:sqlite`
 * unflagged. Nothing was blocking this except the claim that it was blocked.
 *
 * ⚠ Draft 36 hit the identical shape the same day: an item called unverifiable
 * in three handovers, which turned out to be verifiable in the browser because
 * only one of its three calls actually needed Tauri. Their phrasing is the one
 * worth keeping — **a blocked item is a claim, and claims rot.**
 *
 * ⚠ This does NOT test the Rust reader, which still needs a toolchain nobody on
 * this machine has. It tests the CONTRACT: what the desktop app wrote is a
 * schema we recognise, an embedded PDF that is really the source document, and a
 * markup payload our own parser accepts. A drift on either side breaks it.
 */

function openSidecar(): DatabaseSync {
  return new DatabaseSync(BB_TEST_AMED, { readOnly: true });
}

const value = (db: DatabaseSync, key: string): string | undefined => {
  const row = db.prepare("SELECT value FROM config WHERE key = ?").get(key) as { value?: unknown } | undefined;
  return typeof row?.value === "string" ? row.value : undefined;
};

test("⚠⚠ a real .amed opens, and carries the schema the app expects", { skip: NO_AMED }, () => {
  const db = openSidecar();
  try {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[])
      .map((r) => r.name);
    // ⚠ MEASURED from the real file, not from the Rust source: `config` and
    // `schema_version`. A table added or renamed on the Rust side without the
    // TS side knowing shows up here.
    assert.deepEqual(names, ["config", "schema_version"], `unexpected tables: ${names.join(", ")}`);
    const v = db.prepare("SELECT version FROM schema_version").all() as { version: number }[];
    assert.equal(v.length, 1, "schema_version should hold exactly one row");
    assert.equal(v[0].version, 1, "the sidecar schema version moved — the reader must be checked against it");
  } finally {
    db.close();
  }
});

test("⚠⚠ its markup payload is read by OUR parser — the contract, not just the bytes", { skip: NO_AMED }, () => {
  /**
   * ⚠ The point of the whole test. A sidecar whose payload our parser rejects is
   * a document that opens empty, and nothing anywhere else would catch it: the
   * round-trip tests all build their payload in the same process that reads it.
   * This one was written by the DESKTOP APP, on another day, through Rust.
   */
  const db = openSidecar();
  try {
    const raw = value(db, "markups");
    assert.ok(raw, "no `markups` row — the sidecar carries no payload at all");
    const parsed = parseMarkupsPayload(JSON.parse(raw));
    assert.ok(parsed, "our own parser REJECTED a payload the app wrote");
    assert.ok(parsed.markups.length > 50,
      `only ${parsed.markups.length} markups came back from a 75 KB payload — the parse is degrading silently`);
    // ⚠ Non-vacuity with teeth: the markups must be real, not empty shells.
    assert.ok(parsed.markups.every((m) => typeof m.id === "string" && m.id.length > 0), "a markup came back with no id");
    /**
     * ⚠⚠ **THE REASON HERE USED TO BE FALSE.** It read *"every markup came back
     * the same type — that is a parse failure, not a document"*, and the 79 MB
     * `FHES_Bid_Set_Drawings.amed` refuted it: when it was first read it held
     * **49 markups, every one a `highlight`**, written by the owner, and
     * perfectly healthy (he has added to it since — see its own test). A real
     * document can absolutely be all one type, and this heuristic would have
     * reported one as a broken parse.
     *
     * The ASSERTION still stands — but as a fact about THIS file, whose 74
     * markups span 16 types, not as a rule about documents. `fhesSidecar`
     * below asserts the opposite shape on the other file, deliberately.
     */
    assert.ok(
      new Set(parsed.markups.map((m) => m.type)).size > 5,
      "BB_test.amed's 74 markups span 16 types — a collapse to one here means the type discriminant stopped surviving",
    );
  } finally {
    db.close();
  }
});

test("⚠⚠ the embedded PDF is the SOURCE DOCUMENT, byte for byte", { skip: NO_AMED || fixtureAbsent(BB_TEST) }, () => {
  // ⚠ The sidecar carries the PDF base64-encoded in `config`. If that is ever a
  // re-save rather than the original, every hash-addressed thing built on it
  // (§H2's content addressing, the `pdf_hash` refusal) is reasoning about a file
  // the user never had.
  const db = openSidecar();
  try {
    const b64 = value(db, "pdf");
    assert.ok(b64, "no `pdf` row — the sidecar embeds no document");
    const embedded = Buffer.from(b64, "base64");
    assert.equal(embedded.subarray(0, 5).toString("latin1"), "%PDF-", "the embedded blob is not a PDF");
    const source = readFileSync(BB_TEST);
    assert.equal(
      createHash("sha256").update(embedded).digest("hex"),
      createHash("sha256").update(source).digest("hex"),
      `the embedded PDF (${embedded.length} bytes) is not byte-identical to BB_test.pdf (${source.length} bytes)`,
    );
  } finally {
    db.close();
  }
});

/* ── the 79 MB one: what a working file actually looks like ──────────────── */

/**
 * **`FHES_Bid_Set_Drawings.amed` — 79 380 480 bytes, and nothing had opened it.**
 *
 * ⚠⚠ The note this closes said *"the 79 MB `.amed` is still untested and is the
 * only half of this note still standing"*, carried for weeks. The file was on
 * disk the whole time; what was missing was a symlink and a test. ⚠ **A blocked
 * item is a claim, and claims rot** — and this is the second half of the same
 * claim the 217 KB sidecar already broke.
 *
 * ⚠ Why size is its own test and not a bigger version of the last one: the whole
 * 59 MB PDF is base64-encoded into a **single SQLite `config` row** (79 170 204
 * characters). Nothing else in this repo moves a payload of that shape, and the
 * failure it would catch — a truncation, a `TEXT` limit, an encoding that
 * survives 200 KB and not 79 MB — is invisible at fixture scale.
 *
 * ⚠ The SIZE and the embedded PDF's hash are pinned deliberately, the way
 * `FHES_Bid_Set_Drawings.pdf`'s 86 pages and 12 signatures are. A fixture can be PRESENT
 * and be the wrong file, which this repo has already paid for once — see
 * `testing/fixtures.ts`.
 * ⚠⚠ **The MARKUP COUNT is not pinned any more, and the difference is who changes it.** The
 * owner WORKS in this project; every time he does, the sidecar's markups change and its
 * embedded PDF does not. A pin on the first kind of number fails on correct code the next
 * time he opens his own file — it did, 2026-10-03.
 */
const NO_FHES_AMED = fixtureAbsent(FHES_AMED);

function openFhes(): DatabaseSync {
  return new DatabaseSync(FHES_AMED, { readOnly: true });
}

test("⚠⚠ a 79 MB .amed opens, with the SAME schema as the 217 KB one", { skip: NO_FHES_AMED }, () => {
  // The schema does not vary with size — which is worth asserting rather than
  // assuming, because a writer that switched strategy above some threshold
  // would produce a file the reader could not open and nothing would say so.
  /**
   * ⚠ The SIZE is asserted first, and it is the identity pin. Every other claim
   * in this test holds of the 217 KB sidecar too — mutation-checked by pointing
   * `FHES_AMED` at `BB_test.amed`, which left this test green while the three
   * below went red. Without this line the test would be about "some `.amed`",
   * and the whole point of the file is that it is a big one.
   */
  assert.ok(
    statSync(FHES_AMED).size > 79_000_000,
    `${FHES_AMED} is ${statSync(FHES_AMED).size} bytes — that is not the 79 MB project this test is about`,
  );
  const db = openFhes();
  try {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[])
      .map((r) => r.name);
    assert.deepEqual(names, ["config", "schema_version"], `unexpected tables: ${names.join(", ")}`);
    assert.equal((db.prepare("SELECT version FROM schema_version").get() as { version: number }).version, 1);
    // ⚠ NO version-control tables. `db/version`'s commits/tags/blobs (16 Rust
    // tests) appear only once something has been committed; this project has a
    // sidecar and no history, which is the ordinary state and not a defect.
    assert.ok(!names.includes("commits"), "this file has history — the note below about an uncommitted project is stale");
  } finally {
    db.close();
  }
});

test("⚠⚠ the whole 59 MB bid set survives base64 through one SQLite row", { skip: NO_FHES_AMED || fixtureAbsent(FHES) }, () => {
  /**
   * The assertion the size is FOR. 79 170 204 base64 characters decode to
   * 59 377 653 bytes, and the sha256 must equal the source PDF's — not merely
   * "starts with %PDF" and not merely the right length, because a truncation at
   * a 4-byte boundary satisfies both.
   */
  const db = openFhes();
  try {
    const b64 = value(db, "pdf");
    assert.ok(b64, "no `pdf` row — the sidecar embeds no document");
    assert.ok(b64.length > 79_000_000, `the payload is only ${b64.length} characters — it was truncated`);
    const embedded = Buffer.from(b64, "base64");
    const source = readFileSync(FHES);
    assert.equal(
      createHash("sha256").update(embedded).digest("hex"),
      createHash("sha256").update(source).digest("hex"),
      `the embedded PDF (${embedded.length} bytes) is not byte-identical to the source (${source.length} bytes)`,
    );
  } finally {
    db.close();
  }
});

test("⚠⚠ every markup the FHES sidecar holds comes back from the parser — counted independently, type by type", { skip: NO_FHES_AMED }, () => {
  /**
   * ⚠⚠ **This test pinned a NUMBER in a file the owner works in, and paid for it.** It read
   * *"49 markups, EVERY ONE a highlight"* and asserted the literal 49 three times. On
   * 2026-10-03 the owner opened this document, imported its own markups onto a layer and
   * measured three things; the file became 98 highlights, 2 lengths and 1 area, the test
   * went red on the only host that has the file, and `main` stayed red there for three days
   * with no code wrong anywhere. Owner, 2026-10-06: **"check the property, not the number"**.
   *
   * What the 49 was standing in for, now asserted directly:
   *
   * 1. **The parser returns every markup the source holds.** The control is an INDEPENDENT
   *    count off the raw JSON text, by type, not a second reading through the parser. If
   *    `parseMarkupsPayload` silently dropped every markup it did not recognise, a short
   *    list would be exactly what a broken parse looks like — and only counting the
   *    discriminants in the source string can tell the two apart. ⚠ Compared PER TYPE: a
   *    parser that dropped the two lengths and double-counted two highlights has the right
   *    total.
   * 2. **The file is still the one this is about** — a highlight-heavy project. It was once
   *    ALL highlights, which is what refuted the heuristic in the BB_test above (*"every
   *    markup the same type is a parse failure"*); that it is no longer all one type takes
   *    nothing away from that, and the floor here is the original 49, which only grows.
   * 3. **Ids are distinct and pages are real** — see below.
   *
   * ⚠ The 79 MB size pin and the PDF's sha256 above stay pinned: those are properties of a
   * payload he does not edit by using the app. A markup count is not.
   */
  const db = openFhes();
  try {
    const raw = value(db, "markups");
    assert.ok(raw, "no `markups` row");

    const inSource = new Map<string, number>();
    for (const m of raw.matchAll(/"type":"([a-z]+)"/g)) inSource.set(m[1], (inSource.get(m[1]) ?? 0) + 1);
    // ⚠ SIZE first: an empty source and an empty parse agree with each other perfectly.
    assert.ok((inSource.get("highlight") ?? 0) >= 49, `the raw payload holds ${inSource.get("highlight") ?? 0} highlights — this file had 49 the day it was first read and has only been added to`);

    const parsed = parseMarkupsPayload(JSON.parse(raw));
    assert.ok(parsed, "our own parser REJECTED a payload the app wrote");
    const byType = new Map<string, number>();
    for (const m of parsed.markups) byType.set(m.type, (byType.get(m.type) ?? 0) + 1);
    const sorted = (m: Map<string, number>) => [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    assert.deepEqual(sorted(byType), sorted(inSource), "the parser did not return every markup the source holds, type for type");
    assert.equal(new Set(parsed.markups.map((m) => m.id)).size, parsed.markups.length, "two markups came back sharing an id");

    // ⚠ Pages are real indices, not zeros from a field that failed to parse — a payload with
    // every markup on page 0 passes every assertion above. The bid set has 86 sheets, the
    // markups have always been spread over several of them, and none can be off the end.
    const pages = new Set(parsed.markups.map((m) => m.page));
    assert.ok(pages.size >= 6, `markups landed on ${pages.size} page(s) — they were on 6 the day this was written`);
    assert.ok(Math.max(...pages) > 0 && Math.min(...pages) >= 0 && Math.max(...pages) < 86, `pages ${Math.min(...pages)}…${Math.max(...pages)} of an 86-sheet set`);
    assert.ok(parsed.markups.every((m) => Number.isInteger(m.page)), "a markup's page is not a whole number");
  } finally {
    db.close();
  }
});

test("⚠ its imported hyperlinks are in the sidecar — the PDF's own /Link annotations, saved", { skip: NO_FHES_AMED }, () => {
  /**
   * ⚠ Never asserted against a real file before. `link.list`'s tests build their
   * links in the process that reads them; these were imported from the bid set's
   * own `/Link` annotations (`fromPdf: true`), carried through the desktop app,
   * and written to SQLite by Rust. A link subsystem that survives its own
   * round-trip test and not a save is exactly the gap the `.amed` note existed
   * to close.
   */
  const db = openFhes();
  try {
    const parsed = parseMarkupsPayload(JSON.parse(value(db, "markups")!));
    assert.ok(parsed, "the payload did not parse");
    const links = (parsed as { links?: { hyperlinks?: { fromPdf?: boolean; action?: { kind?: string } }[] } }).links;
    assert.ok(links?.hyperlinks?.length, "the sidecar carries no hyperlinks — the bid set's own links were lost on save");
    assert.ok(
      links.hyperlinks.every((h) => h.fromPdf === true),
      "a hyperlink here should be one the PDF already had — `fromPdf` is what says so",
    );
    assert.ok(
      links.hyperlinks.some((h) => h.action?.kind === "jumpPage"),
      "no link jumps to a page — a sheet index that stopped parsing looks exactly like this",
    );
  } finally {
    db.close();
  }
});
