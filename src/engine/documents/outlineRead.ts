import { PDFDocument, PDFArray, PDFDict, PDFName, PDFRef, PDFString, PDFHexString, PDFNumber } from "pdf-lib";
import { nameTreePairs } from "./nameTree.ts";
import type { OutlineNode } from "../render/PdfRenderer";

/**
 * Read a document's `/Outlines` into the same `OutlineNode[]` the app already
 * uses — **from pdf-lib, with no renderer.**
 *
 * ## ⚠⚠ Why this exists when `renderer.getOutline()` already does it
 *
 * That one is pdf.js and needs a LIVE RENDERER, so it can only answer about a
 * document that is open. File ▸ Combine has to read the outline of every SOURCE
 * file — files that are never opened — and remap its page indices into the
 * combined document. Without this, Combine could offer only one bookmark per
 * file, which is what it shipped with and what its register row was Partial for.
 *
 * ⚠ It is deliberately NOT a second general outline reader: nothing else should
 * call it. The bookmarks PANEL must keep using `outlineState`, which layers the
 * user's unsaved edits over the document — see its header for the live defect
 * that caused.
 *
 * ## ⚠⚠⚠ WHAT A DESTINATION CAN BE, AND WHY THIS IS THE RISKY HALF
 *
 * A bookmark's target is written four different ways by real producers, and a
 * reader that handles only the first silently loses the rest — every bookmark
 * still appears, each one pointing at nothing, which looks like a working
 * outline until somebody clicks it:
 *   · `/Dest` as a direct array `[pageRef /XYZ …]`
 *   · `/Dest` as a NAME or STRING into `/Names /Dests` (a name TREE)
 *   · `/Dest` as a name into the legacy catalog `/Dests` DICTIONARY
 *   · no `/Dest` at all, and an `/A` action of `/S /GoTo` carrying `/D`
 * All four are resolved. Anything else yields `pageIndex: null`, which
 * `bakeOutlines` writes as a header bookmark rather than a dangling reference —
 * *"a bookmark that goes nowhere beats one that crashes a reader"*.
 */

/** ⚠ A malformed `/Next` chain can be circular; a reader that trusts it hangs. */
const MAX_SIBLINGS = 10_000;

function textOf(v: unknown): string | null {
  if (v instanceof PDFHexString || v instanceof PDFString) return v.decodeText();
  return null;
}

/**
 * Every named destination, from BOTH places a PDF keeps them.
 *
 * ⚠ Not `attachments.ts`'s `walkNameTree`: that one pushes only the VALUES at
 * odd indices because a filespec carries its own name, and here the key IS the
 * lookup. Same tree shape, different question.
 */
function namedDests(doc: PDFDocument): Map<string, unknown> {
  const out = new Map<string, unknown>();

  /* ⚠ The walk moved to `nameTree.ts`. This file's copy was the only one of the
     three that was cycle-safe from the start — it carried BOTH a `seen` set and
     a depth cap of 64 — and `attachments.ts`'s copy, which had neither,
     crashed. Sharing means the guard cannot be forgotten in a fourth copy. */
  const names = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  if (names) {
    for (const [key, value] of nameTreePairs(doc, names.get(PDFName.of("Dests")))) {
      if (!out.has(key)) out.set(key, value);
    }
  }

  /* ⚠ The pre-1.2 form, still written by plenty of tools: a plain dictionary on
     the catalog rather than a name tree. Read second so a name tree wins. */
  const legacy = doc.catalog.lookupMaybe(PDFName.of("Dests"), PDFDict);
  if (legacy) {
    for (const [k, v] of legacy.entries()) {
      const key = k.asString().replace(/^\//, "");
      if (!out.has(key)) out.set(key, v);
    }
  }
  return out;
}

/** The page a destination array points at, as an index, or null. */
function pageOfDest(doc: PDFDocument, dest: unknown, pageIndex: Map<string, number>): number | null {
  const d = doc.context.lookup(dest as PDFRef);
  /* ⚠ A named destination may resolve to a DICT with `/D`, not just an array —
     the form Acrobat writes when the destination carries extra keys. */
  const arr = d instanceof PDFDict ? doc.context.lookup(d.get(PDFName.of("D"))) : d;
  if (!(arr instanceof PDFArray) || arr.size() === 0) return null;
  const target = arr.get(0);
  if (target instanceof PDFRef) return pageIndex.get(String(target)) ?? null;
  /* ⚠ A destination may name the page by INDEX rather than by reference — legal,
     and what a producer writing a remote destination does. */
  if (target instanceof PDFNumber) {
    const i = target.asNumber();
    return Number.isInteger(i) && i >= 0 && i < pageIndex.size ? i : null;
  }
  return null;
}

/** Read the outline tree, or `[]` when the document has none. */
export function readOutline(doc: PDFDocument): OutlineNode[] {
  const root = doc.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  if (!root) return [];

  const pageIndex = new Map<string, number>();
  doc.getPages().forEach((p, i) => pageIndex.set(String(p.ref), i));
  const named = namedDests(doc);
  const visited = new Set<string>();

  const destOf = (item: PDFDict): number | null => {
    const direct = item.get(PDFName.of("Dest"));
    if (direct !== undefined) {
      const asText = textOf(doc.context.lookup(direct as PDFRef));
      const key = asText ?? (direct instanceof PDFName ? direct.asString().replace(/^\//, "") : null);
      if (key !== null && named.has(key)) return pageOfDest(doc, named.get(key), pageIndex);
      return pageOfDest(doc, direct, pageIndex);
    }
    const action = doc.context.lookup(item.get(PDFName.of("A")));
    if (action instanceof PDFDict) {
      const d = action.get(PDFName.of("D"));
      if (d === undefined) return null;
      const asText = textOf(doc.context.lookup(d as PDFRef));
      const key = asText ?? (d instanceof PDFName ? d.asString().replace(/^\//, "") : null);
      if (key !== null && named.has(key)) return pageOfDest(doc, named.get(key), pageIndex);
      return pageOfDest(doc, d, pageIndex);
    }
    return null;
  };

  const level = (firstRef: unknown, depth: number): OutlineNode[] => {
    const nodes: OutlineNode[] = [];
    if (depth > 64) return nodes;
    let cur = doc.context.lookup(firstRef as PDFRef);
    for (let n = 0; cur instanceof PDFDict && n < MAX_SIBLINGS; n++) {
      const self = String(firstRef);
      if (n === 0 && visited.has(self)) break;
      const title = textOf(doc.context.lookup(cur.get(PDFName.of("Title")))) ?? "";
      const flags = doc.context.lookup(cur.get(PDFName.of("F")));
      const f = flags instanceof PDFNumber ? flags.asNumber() : 0;
      const count = doc.context.lookup(cur.get(PDFName.of("Count")));
      const children = level(cur.get(PDFName.of("First")), depth + 1);
      nodes.push({
        title,
        pageIndex: destOf(cur),
        /* PDF 32000-1 §12.3.3 table 153: bit 1 italic, bit 2 bold. */
        italic: (f & 1) !== 0,
        bold: (f & 2) !== 0,
        ...(count instanceof PDFNumber && count.asNumber() < 0 ? { closed: true } : {}),
        children,
      });
      const next = cur.get(PDFName.of("Next"));
      if (next === undefined) break;
      const key = String(next);
      if (visited.has(key)) break; // ⚠ a circular /Next chain
      visited.add(key);
      cur = doc.context.lookup(next as PDFRef);
    }
    return nodes;
  };

  return level(root.get(PDFName.of("First")), 0);
}

/**
 * Re-point every destination through `map` (source page index → its index in the
 * combined document).
 *
 * ⚠⚠⚠ **A MAP, NOT A SHIFT, AND THE DIFFERENCE IS A WRONG SHEET RATHER THAN A
 * MISSING ONE.** Combine takes a page RANGE per file, so the pages that land are
 * not always `0..n` in order — ask for `[2, 0]` and source page 2 is combined
 * page 0. Shifting by a constant would then send every bookmark to a plausible
 * sheet that is not the one it names, on a drawing set where the whole purpose
 * of a bookmark is to find the right sheet. **Nothing downstream would
 * contradict it.**
 *
 * ⚠ A bookmark whose target page was NOT included becomes a header (`null`)
 * rather than being dropped: the title still tells the reader that section
 * exists, and `bakeOutlines` writes it with no destination rather than a
 * dangling reference.
 */
export function remapOutline(
  tree: readonly OutlineNode[],
  map: ReadonlyMap<number, number>,
): OutlineNode[] {
  return tree.map((n) => ({
    ...n,
    pageIndex: n.pageIndex === null ? null : map.get(n.pageIndex) ?? null,
    children: remapOutline(n.children ?? [], map),
  }));
}
