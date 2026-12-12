import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { embeddingOf, extractFace, faceOffsets, postScriptName, tables } from "./sfnt.ts";
import { prepareFace } from "./prepareFace.ts";

/**
 * `spec.md` §62.3 — what export reads from a font file before embedding it.
 *
 * ⚠ REAL fonts, not only synthetic bytes: pdfjs-dist ships LiberationSans (SIL OFL,
 * fsType 0 — measured). The collection below is built from two of them, so the
 * extraction is checked against faces whose every table is known.
 */

const font = (name: string) =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`../../../node_modules/pdfjs-dist/standard_fonts/${name}`, import.meta.url))));
const REGULAR = font("LiberationSans-Regular.ttf");
const BOLD = font("LiberationSans-Bold.ttf");

/** A copy of `d` with OS/2 fsType set to `fs`. */
function withFsType(d: Uint8Array, fs: number): Uint8Array {
  const out = d.slice();
  const os2 = tables(out, 0)!.find((t) => t.tag === "OS/2")!;
  out[os2.offset + 8] = fs >> 8;
  out[os2.offset + 9] = fs & 0xff;
  return out;
}

/** A `.ttc` holding `faces`, each with its table offsets rebased into the file. */
function collection(faces: Uint8Array[]): Uint8Array {
  const header = 12 + 4 * faces.length;
  const starts: number[] = [];
  let at = header;
  for (const f of faces) {
    starts.push(at);
    at += f.length;
  }
  const out = new Uint8Array(at);
  const v = new DataView(out.buffer);
  out.set([0x74, 0x74, 0x63, 0x66, 0, 1, 0, 0], 0); // "ttcf", version 1.0
  v.setUint32(8, faces.length);
  starts.forEach((s, i) => v.setUint32(12 + 4 * i, s));
  faces.forEach((f, i) => {
    out.set(f, starts[i]);
    const n = (f[4] << 8) | f[5];
    for (let k = 0; k < n; k++) {
      const r = starts[i] + 12 + 16 * k + 8;
      v.setUint32(r, v.getUint32(r) + starts[i]);
    }
  });
  return out;
}

test("⚠ the fixtures are real fonts, read correctly", () => {
  assert.ok(REGULAR.length > 100_000 && BOLD.length > 100_000, "LiberationSans read as nothing");
  assert.deepEqual(faceOffsets(REGULAR), [0]);
  assert.equal(tables(REGULAR, 0)!.length, 19);
  assert.equal(postScriptName(REGULAR, 0), "LiberationSans");
  assert.equal(postScriptName(BOLD, 0), "LiberationSans-Bold");
});

test("⚠⚠ fsType decides embedding — each bit, and the least restrictive wins", () => {
  const cases: [number, boolean, boolean, string][] = [
    [0x0000, true, false, "installable"],
    [0x0002, false, false, "restricted license"],
    [0x0004, true, false, "preview & print"],
    [0x0008, true, false, "editable"],
    [0x0006, true, false, "restricted AND preview & print — the wider wins"],
    [0x000a, true, false, "restricted AND editable — the wider wins"],
    [0x0104, true, true, "no subsetting: embed whole"],
    [0x0200, false, false, "bitmap embedding only — outlines may not go in"],
  ];
  for (const [fs, embeddable, noSubset, why] of cases) {
    assert.deepEqual(embeddingOf(withFsType(REGULAR, fs), 0), { embeddable, noSubset }, why);
  }
});

test("a font with no OS/2 table is installable, as the OpenType spec says", () => {
  const d = REGULAR.slice();
  const os2Record = tables(d, 0)!.findIndex((t) => t.tag === "OS/2");
  const r = 12 + 16 * os2Record;
  d.set([0x78, 0x78, 0x78, 0x78], r); // rename the record: the table is now "xxxx"
  assert.deepEqual(embeddingOf(d, 0), { embeddable: true, noSubset: false });
});

test("⚠ a CUT-OFF file is unreadable, never 'no OS/2, so installable'", () => {
  const restricted = withFsType(REGULAR, 0x0002);
  assert.equal(embeddingOf(restricted.subarray(0, 40), 0), null, "a directory that runs off the end");
  assert.deepEqual(faceOffsets(new Uint8Array(4)), []);
});

test("⚠⚠ each face of a collection is its own: offsets, names, permissions", () => {
  const ttc = collection([REGULAR, withFsType(BOLD, 0x0002)]);
  const offsets = faceOffsets(ttc);
  assert.equal(offsets.length, 2);
  assert.equal(postScriptName(ttc, offsets[0]), "LiberationSans");
  assert.equal(postScriptName(ttc, offsets[1]), "LiberationSans-Bold");
  assert.deepEqual(embeddingOf(ttc, offsets[0]), { embeddable: true, noSubset: false });
  assert.deepEqual(embeddingOf(ttc, offsets[1]), { embeddable: false, noSubset: false }, "the restricted face is the second");
});

test("⚠⚠ a face extracted from a collection is a standalone font with its OWN table bytes", () => {
  const ttc = collection([REGULAR, BOLD]);
  for (const [i, original] of [REGULAR, BOLD].entries()) {
    const face = extractFace(ttc, i)!;
    assert.deepEqual([...face.subarray(0, 4)], [0, 1, 0, 0], "an sfnt, not a collection");
    assert.deepEqual(faceOffsets(face), [0]);
    const got = tables(face, 0)!;
    const want = tables(original, 0)!;
    assert.equal(got.length, want.length);
    for (const [k, t] of got.entries()) {
      const o = want[k];
      assert.equal(t.tag, o.tag);
      assert.equal(t.checksum, o.checksum, `${t.tag} checksum copied`);
      assert.equal(t.offset % 4, 0, `${t.tag} long-aligned`);
      assert.deepEqual(face.subarray(t.offset, t.offset + t.length), original.subarray(o.offset, o.offset + o.length), `face ${i} ${t.tag} bytes`);
    }
    assert.equal(postScriptName(face, 0), postScriptName(original, 0));
  }
  assert.equal(extractFace(ttc, 2), null, "there is no third face");
});

test("⚠ a collection cut off inside its table DATA extracts as nothing, not as a font padded with zeros", () => {
  // Directories intact, the last face's glyphs missing — a partial download, a
  // damaged file. Copying past the end would hand fontkit tables of zeros.
  const ttc = collection([REGULAR, BOLD]);
  const cut = ttc.subarray(0, ttc.length - 50_000);
  assert.ok(faceOffsets(cut).length === 2, "the directories still read — the cut is in the data");
  assert.notEqual(extractFace(cut, 0), null, "CONTROL: the first face is whole and extracts");
  assert.equal(extractFace(cut, 1), null);
});

test("a single font comes back unchanged, and has only face 0", () => {
  assert.equal(extractFace(REGULAR, 0), REGULAR);
  assert.equal(extractFace(REGULAR, 1), null);
});

/* ── prepareFace: which face, and whether it may go in ───────────────────── */

test("⚠⚠ a face named by PostScript name is found INSIDE a collection — the web preview's only handle", () => {
  const ttc = collection([REGULAR, BOLD]);
  const bold = prepareFace({ bytes: ttc, postScriptName: "LiberationSans-Bold" });
  assert.ok(!("fallback" in bold), "found");
  if (!("fallback" in bold)) assert.equal(postScriptName(bold.bytes, 0), "LiberationSans-Bold", "the BOLD face, not face 0");
  const byIndex = prepareFace({ bytes: ttc, index: 0 });
  if (!("fallback" in byIndex)) assert.equal(postScriptName(byIndex.bytes, 0), "LiberationSans", "the desktop's index wins when given");
});

test("⚠ a PostScript name no face carries is UNREADABLE — never silently face 0, another weight", () => {
  const ttc = collection([REGULAR, BOLD]);
  assert.deepEqual(prepareFace({ bytes: ttc, postScriptName: "LiberationSans-Black" }), { fallback: "unreadable" });
});

test("prepareFace: restricted refuses, no-subset embeds whole, and a standalone font passes through", () => {
  assert.deepEqual(prepareFace({ bytes: withFsType(REGULAR, 0x0002), index: 0 }), { fallback: "restricted" });
  const whole = prepareFace({ bytes: withFsType(REGULAR, 0x0100), index: 0 });
  assert.equal("fallback" in whole ? null : whole.subset, false, "fsType 0x0100 → embedded whole");
  const plain = prepareFace({ bytes: REGULAR });
  assert.equal("fallback" in plain ? null : plain.subset, true);
  assert.deepEqual(prepareFace({ bytes: new Uint8Array(3) }), { fallback: "unreadable" });
});
