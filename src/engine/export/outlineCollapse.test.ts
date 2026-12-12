import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFDict, PDFName, PDFNumber, PDFArray } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { EMPTY_DOC_FLAGS } from "../flags/flags.ts";
import type { OutlineNode } from "../render/PdfRenderer.ts";

/**
 * §1453 **Save Collapse State** — a bookmark's open/closed state must survive
 * a save.
 *
 * ## Why `/Count` and not a flag
 *
 * PDF 32000-1 §12.3.3 carries the state in the **sign** of `/Count`: positive
 * means open and showing that many descendants, negative means CLOSED with the
 * magnitude being how many *would* show. So this is the rare field where the
 * same number is both arithmetic and a boolean, and getting the arithmetic
 * right is most of the work.
 *
 * ## The arithmetic that is easy to get wrong
 *
 * ⚠⚠ A parent's `/Count` is *"the number of rows the pane actually shows"*, so
 * a **collapsed child contributes only itself**. Counting its hidden
 * descendants anyway overstates every ancestor — and no reader recomputes
 * `/Count`, they all just trust it. That is asserted directly below rather
 * than inferred from the round trip, because a round trip through our own
 * reader would agree with our own wrong number.
 *
 * pdf.js is the independent oracle for the round trip: it reads `/Count` the
 * way Acrobat and Revu do.
 */

const node = (title: string, over: Partial<OutlineNode> = {}): OutlineNode => ({
  title, pageIndex: 0, bold: false, italic: false, children: [], ...over,
});

async function blank(pages = 3): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  const b = await doc.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

async function exportWith(bookmarks: OutlineNode[]): Promise<Uint8Array> {
  return exportAnnotatedPdf(await blank(), [], {
    flags: EMPTY_DOC_FLAGS,
    markupOutput: "annotations",
    bookmarks,
  });
}

/** Every outline dict in the file, keyed by title, with its raw /Count. */
async function countsByTitle(bytes: Uint8Array): Promise<Map<string, number>> {
  const doc = await PDFDocument.load(bytes);
  const out = new Map<string, number>();
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    const title = obj.get(PDFName.of("Title"));
    const count = obj.get(PDFName.of("Count"));
    if (title && count instanceof PDFNumber) {
      out.set(String(title).replace(/^\(|\)$/g, ""), count.asNumber());
    }
  }
  return out;
}

/** The outline as pdf.js reads it — the independent oracle. */
async function outlineOf(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const raw = await doc.getOutline();
  await doc.loadingTask.destroy();
  return raw as ({ title: string; count?: number; items?: unknown[] }[] | null);
}

// ── the sign ────────────────────────────────────────────────────────────────

test("§1453 — an OPEN parent writes a positive /Count", () => {
  return (async () => {
    const tree = [node("Parent", { children: [node("A"), node("B")] })];
    const counts = await countsByTitle(await exportWith(tree));
    assert.equal(counts.get("Parent"), 2);
  })();
});

test("§1453 — a COLLAPSED parent writes a NEGATIVE /Count of the same magnitude", () => {
  return (async () => {
    // The magnitude is what WOULD show, so it does not change when closing —
    // only the sign does.
    const tree = [node("Parent", { collapsed: true, children: [node("A"), node("B")] })];
    const counts = await countsByTitle(await exportWith(tree));
    assert.equal(counts.get("Parent"), -2);
  })();
});

test("⚠ a childless node gets NO /Count at all, collapsed or not", () => {
  return (async () => {
    // /Count is meaningless without children, and writing 0 would claim an
    // empty open subtree rather than a leaf.
    const counts = await countsByTitle(await exportWith([node("Leaf", { collapsed: true })]));
    assert.equal(counts.has("Leaf"), false);
  })();
});

// ── the arithmetic ──────────────────────────────────────────────────────────

test("⚠⚠ a COLLAPSED child contributes only ITSELF to its parent's count", () => {
  return (async () => {
    // Grandparent shows: Parent, plus Parent's two children — but Parent is
    // closed, so it shows only Parent. Counting the hidden two would overstate
    // every ancestor, and nothing recomputes /Count.
    const tree = [
      node("Grandparent", {
        children: [node("Parent", { collapsed: true, children: [node("A"), node("B")] })],
      }),
    ];
    const counts = await countsByTitle(await exportWith(tree));
    assert.equal(counts.get("Parent"), -2, "the closed node still records what it hides");
    assert.equal(counts.get("Grandparent"), 1, "the hidden grandchildren were counted anyway");
  })();
});

test("an OPEN child contributes itself AND its visible descendants", () => {
  return (async () => {
    // The control for the test above: same tree, nothing collapsed.
    const tree = [
      node("Grandparent", {
        children: [node("Parent", { children: [node("A"), node("B")] })],
      }),
    ];
    const counts = await countsByTitle(await exportWith(tree));
    assert.equal(counts.get("Grandparent"), 3);
  })();
});

// ── the round trip ──────────────────────────────────────────────────────────

test("⚠⚠ pdf.js reads the collapse state back — the state SURVIVES a save", () => {
  return (async () => {
    // The whole point of §1453. An independent reader must see it closed.
    const tree = [
      node("Closed", { collapsed: true, children: [node("A")] }),
      node("Open", { children: [node("B")] }),
    ];
    const raw = await outlineOf(await exportWith(tree));
    assert.ok(raw, "no outline was written at all");
    const byTitle = new Map(raw!.map((r) => [r.title, r]));
    assert.ok((byTitle.get("Closed")!.count ?? 0) < 0, "the closed bookmark came back open");
    assert.ok((byTitle.get("Open")!.count ?? 0) > 0, "the open bookmark came back closed");
  })();
});

test("⚠ children survive being collapsed — closing is not deleting", () => {
  return (async () => {
    const tree = [node("Closed", { collapsed: true, children: [node("A"), node("B")] })];
    const raw = await outlineOf(await exportWith(tree));
    assert.equal(raw![0].items?.length, 2, "collapsing dropped the children");
  })();
});

// ── §1516 the bookmark colour, /C ───────────────────────────────────────────

/**
 * A Structure's **Leaf Color** is only real if it survives a save. pdf.js is
 * again the independent oracle: it reads `/C` the way Acrobat and Revu do, so
 * a round trip through it is evidence about the FILE and not about our writer
 * agreeing with our own reader.
 */

/** The `/C` array of one outline dict, by title. */
async function colorOf(bytes: Uint8Array, title: string): Promise<number[] | null> {
  const doc = await PDFDocument.load(bytes);
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    const t = obj.get(PDFName.of("Title"));
    if (!t || String(t).replace(/^\(|\)$/g, "") !== title) continue;
    const c = obj.get(PDFName.of("C"));
    if (!c) return null;
    return (c as PDFArray).asArray().map((v) => (v as PDFNumber).asNumber());
  }
  return null;
}

test("§1516 — a bookmark's colour is written as /C in 0..1 components", () => {
  return (async () => {
    const bytes = await exportWith([node("Red", { color: "#ff0000" })]);
    assert.deepEqual(await colorOf(bytes, "Red"), [1, 0, 0]);
  })();
});

test("§1516 — the colour round-trips through pdf.js, the independent oracle", () => {
  return (async () => {
    // #c81e1e = 200, 30, 30.
    const bytes = await exportWith([node("Leaf", { color: "#c81e1e" })]);
    const raw = await outlineOf(bytes) as ({ title: string; color?: Uint8ClampedArray }[] | null);
    assert.ok(raw);
    const c = raw[0].color;
    assert.ok(c, "pdf.js reported no colour at all");
    assert.deepEqual([c[0], c[1], c[2]], [200, 30, 30]);
  })();
});

test("⚠⚠ a bookmark with NO colour writes NO /C — absent is not black", () => {
  // Writing [0 0 0] onto every bookmark would repaint the whole outline of any
  // document that never had colours, and it would do it on an ordinary Save.
  return (async () => {
    const bytes = await exportWith([node("Plain")]);
    assert.equal(await colorOf(bytes, "Plain"), null);
  })();
});

test("⚠ an unparseable colour is dropped rather than written as black", () => {
  return (async () => {
    const bytes = await exportWith([node("Bad", { color: "rebeccapurple" })]);
    assert.equal(await colorOf(bytes, "Bad"), null);
  })();
});

test("⚠ the colour is per NODE — a coloured leaf does not tint its parent", () => {
  return (async () => {
    const tree = [node("Parent", { children: [node("Kid", { color: "#00ff00" })] })];
    const bytes = await exportWith(tree);
    assert.deepEqual(await colorOf(bytes, "Kid"), [0, 1, 0]);
    assert.equal(await colorOf(bytes, "Parent"), null, "the parent was tinted");
  })();
});

/**
 * ⚠⚠⚠ **DELETING THE LAST BOOKMARK LEFT EVERY TITLE IN THE FILE.**
 * `bakeOutlines` dropped `/Outlines` from the catalogue and stopped — and
 * pdf-lib's `save()` writes every indirect object in the context, referenced or
 * not (measured 2026-09-02). So the outline items survived intact.
 *
 * ⚠⚠ **On a drawing set the titles ARE the content**: sheet names, revision
 * numbers, the client's name. A user who deletes the bookmarks before sending a
 * set out has removed them from every viewer and from nothing else.
 *
 * ⚠ Replacing the outline detaches the old items exactly as completely, so both
 * paths are checked. `outlineOf` and `countsByTitle` above cannot see this —
 * pdf.js reads the LIVE outline and `countsByTitle` walks objects but keys on
 * `/Count`, which a detached item still has. `deepText` is the instrument.
 */
test("⚠⚠⚠ clearing the bookmarks takes their TITLES out of the bytes", async () => {
  const { deepText } = await import("../testing/deepText.ts");
  const before = await exportWith([node("SECRET-SHEET-NAME-A-501")]);
  assert.ok((await deepText(before)).includes("SECRET-SHEET-NAME-A-501"), "vacuous fixture");

  const cleared = await exportAnnotatedPdf(
    (before.buffer.slice(before.byteOffset, before.byteOffset + before.byteLength) as ArrayBuffer),
    [],
    { flags: EMPTY_DOC_FLAGS, markupOutput: "annotations", bookmarks: [] },
  );
  assert.equal(await outlineOf(cleared), null, "the outline is still live");
  assert.equal(
    (await deepText(cleared)).includes("SECRET-SHEET-NAME-A-501"),
    false,
    "the deleted bookmark's title is still in the saved file",
  );
});

test("⚠⚠ REPLACING the bookmarks takes the old titles too, and keeps the new ones", async () => {
  const { deepText } = await import("../testing/deepText.ts");
  const before = await exportWith([node("OLD-SHEET-NAME-A-501")]);
  const replaced = await exportAnnotatedPdf(
    (before.buffer.slice(before.byteOffset, before.byteOffset + before.byteLength) as ArrayBuffer),
    [],
    { flags: EMPTY_DOC_FLAGS, markupOutput: "annotations", bookmarks: [node("NEW-SHEET-NAME-A-502")] },
  );
  const text = await deepText(replaced);
  assert.equal(text.includes("OLD-SHEET-NAME-A-501"), false, "the replaced title is still in the file");
  /* ⚠⚠ THE CONTROL: a sweep that took the whole outline would pass the line
     above and leave the document with no bookmarks at all. */
  assert.ok(text.includes("NEW-SHEET-NAME-A-502"), "the new outline was swept away with the old one");
  assert.deepEqual((await outlineOf(replaced))?.map((o) => o.title), ["NEW-SHEET-NAME-A-502"]);
});
