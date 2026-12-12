#!/usr/bin/env node
/**
 * **A U3D file to EMBED — and it is a file header and nothing else.**
 *
 * ## ⚠⚠⚠ WHAT THIS IS NOT, FIRST, BECAUSE IT IS THE PART THAT MATTERS
 *
 * This is **not a renderable U3D model.** It carries no mesh, no modifier
 * chain, no shader, no node. It is ECMA-363's **File Header Block** — the first
 * block of every U3D file — with one metadata pair, and then the file ends.
 *
 * ⚠ It cannot be anything more, and saying why is the honest half of the
 * `Feature_list.md:420` claim: **writing a U3D requires a U3D ENCODER**, which
 * `spec_hard.md` §H10.1 calls *"an own-product-sized project with almost no
 * reuse"* and which this codebase does not have and is not going to grow by
 * accident inside a fixture generator. What `embed.ts` does is carry bytes it
 * was handed. This file is a legal, minimal, structurally-correct set of such
 * bytes, and the thing it exercises is the CARRIAGE.
 *
 * ▶ So a test built on it can prove: the `/3D` annotation is shaped the way ISO
 * 32000-1 §13.6.2 specifies, the `/3DD` stream's `/Subtype` is `/U3D`, and every
 * byte handed in comes back out. It **cannot** prove Acrobat draws anything,
 * because there is nothing to draw. Do not let a later session read a green test
 * here as evidence about a viewer.
 *
 * ## Why a file header alone is still worth committing
 *
 * `embed.ts` classifies a model by its MAGIC before its extension, and the U3D
 * magic is the first four bytes of exactly this block (`0x00443355`, little
 * endian — `U3D\0`). A fixture named `.u3d` whose bytes were arbitrary would
 * test the extension path and leave the magic path dark, which is the half a
 * real file exercises. ⚠ `model3d.pdf`'s U3D payload is the ASCII string
 * `U3D-LIKE-PAYLOAD-…`, which does NOT carry the magic — deliberately, since
 * that fixture is about RETAINING an unknown blob. The two are different jobs.
 *
 * ## What it writes
 *
 *   fixtures/model-header.u3d  — the block above, ~100 bytes
 *
 *     node tools/make-u3d-fixture.mjs
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(ROOT, "fixtures/model-header.u3d");

/** ECMA-363 Table 9-8: the File Header Block's type. */
export const FILE_HEADER_BLOCK = 0x00443355;
/** Version -1 is what the standard names for a file with no declaration blocks. */
const VERSION = -1;
/** Base profile, no options. */
const PROFILE = 0x00000000;
/** ECMA-363 §9.4.1.1.5 — 106 is UTF-8. */
const UTF8 = 106;

const KEY = "Generator";
const VALUE = "make-u3d-fixture.mjs — ECMA-363 file header only, NO MESH";

const pad4 = (n) => (4 - (n % 4)) % 4;

/**
 * A U3D string: a `u16` character count followed by that many bytes.
 *
 * ⚠ The count is CHARACTERS, and with `/CharacterEncoding 106` a character is a
 * UTF-8 byte. Every character here is ASCII except the em dash, so the two
 * differ — and the byte length is the right answer for UTF-8. Asserted below
 * rather than argued about.
 */
function u3dString(s) {
  const body = Buffer.from(s, "utf8");
  const head = Buffer.alloc(2);
  head.writeUInt16LE(body.length, 0);
  return Buffer.concat([head, body]);
}

/** The File Header Block's DATA section — ECMA-363 §9.4.1.1. */
function headerData(fileSize) {
  const b = Buffer.alloc(24);
  b.writeInt32LE(VERSION, 0);
  b.writeUInt32LE(PROFILE, 4);
  b.writeUInt32LE(0, 8); // declarationSize — no declaration blocks follow
  b.writeBigUInt64LE(BigInt(fileSize), 12);
  b.writeUInt32LE(UTF8, 20);
  return b;
}

/** The block's META DATA section — a count and one key/value string pair. */
function metaData() {
  const count = Buffer.alloc(4);
  count.writeUInt32LE(1, 0);
  const attrs = Buffer.alloc(4);
  attrs.writeUInt32LE(0, 0); // 0 = the value is a string
  return Buffer.concat([count, attrs, u3dString(KEY), u3dString(VALUE)]);
}

function build() {
  const meta = metaData();
  const metaPadded = Buffer.concat([meta, Buffer.alloc(pad4(meta.length))]);
  // ⚠ `fileSize` is part of the data it measures, so the size is computed from
  // the fixed shapes rather than from the finished buffer — a chicken-and-egg
  // that a later reader will otherwise "fix" into a wrong number.
  const size = 12 /* block header */ + 24 /* data */ + metaPadded.length;
  const data = headerData(size);

  const head = Buffer.alloc(12);
  head.writeUInt32LE(FILE_HEADER_BLOCK, 0);
  head.writeUInt32LE(data.length, 4);
  head.writeUInt32LE(meta.length, 8);

  return Buffer.concat([head, data, metaPadded]);
}

/** The bytes, exactly as `fixtures/model-header.u3d` holds them. */
export const U3D_HEADER_BYTES = build();

/**
 * ⚠⚠ ASSERT WHAT WE CLAIM TO HAVE MADE — returns the problems, never throws.
 * `make-glb-fixture.mjs`'s discipline, and for the same reason: a generator that
 * does not check its own output is a fixture nobody can trust when a test using
 * it goes red.
 */
export function checkFixture() {
  const problems = [];
  const ok = (cond, what) => {
    if (!cond) problems.push(what);
  };
  const b = U3D_HEADER_BYTES;

  /* ⚠⚠ THE MAGIC IS THE WHOLE POINT OF THIS FIXTURE — `embed.ts` classifies on
     it, so a fixture without it would silently test the EXTENSION path instead
     and the magic path would be dark. */
  ok(b.length >= 12, "the file is shorter than a block header");
  ok(b.readUInt32LE(0) === FILE_HEADER_BLOCK, `block type is 0x${b.readUInt32LE(0).toString(16)}, not the File Header`);
  ok(
    b[0] === 0x55 && b[1] === 0x33 && b[2] === 0x44 && b[3] === 0x00,
    "the first four bytes are not `U3D\\0` — `classifyModel`'s magic check would miss it",
  );

  const dataSize = b.readUInt32LE(4);
  const metaSize = b.readUInt32LE(8);
  ok(dataSize === 24, `dataSize is ${dataSize}, not the 24 bytes a File Header Block's data is`);
  ok(12 + dataSize + metaSize + pad4(metaSize) === b.length, "the declared sizes do not sum to the file length");

  /* The data, read back OUT of the buffer rather than off the values that built
     it — an assertion against its own input measures nothing. */
  ok(b.readInt32LE(12) === VERSION, "version is not -1");
  ok(b.readUInt32LE(20) === 0, "declarationSize is not 0 — this file has no declaration blocks");
  ok(Number(b.readBigUInt64LE(24)) === b.length, `fileSize says ${b.readBigUInt64LE(24)}, the file is ${b.length}`);
  ok(b.readUInt32LE(32) === UTF8, "characterEncoding is not UTF-8 (106)");

  /* The metadata string really round-trips, counted in BYTES as UTF-8 needs. */
  {
    const at = 12 + dataSize;
    ok(b.readUInt32LE(at) === 1, "the metadata pair count is not 1");
    const keyLen = b.readUInt16LE(at + 8);
    ok(b.subarray(at + 10, at + 10 + keyLen).toString("utf8") === KEY, "the metadata key did not round-trip");
    const valAt = at + 10 + keyLen;
    const valLen = b.readUInt16LE(valAt);
    ok(b.subarray(valAt + 2, valAt + 2 + valLen).toString("utf8") === VALUE, "the metadata value did not round-trip");
    /* ⚠ The em dash is two UTF-8 bytes and one JS character. If these agreed,
       the fixture would not be exercising the distinction it documents. */
    ok(valLen !== VALUE.length, "the value has no multi-byte character — the UTF-8 length claim is untested");
  }

  /* ⚠ Said out loud, in the tool, because it is the claim most likely to be
     overstated later: there is no mesh here. */
  ok(b.length < 256, "this fixture has grown — a 'file header only' claim needs re-reading if it has a payload");

  return problems;
}

/* ── main ──────────────────────────────────────────────────────────────────── */

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const problems = checkFixture();
  if (problems.length) {
    console.error("REFUSING to write — the generator's own checks failed:");
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  const unchanged = existsSync(OUT) && Buffer.compare(readFileSync(OUT), U3D_HEADER_BYTES) === 0;
  writeFileSync(OUT, U3D_HEADER_BYTES);
  console.log(`${unchanged ? "unchanged" : "WROTE"} ${OUT} (${U3D_HEADER_BYTES.length} bytes)`);
}
