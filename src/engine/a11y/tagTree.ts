import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, type PDFObject, type PDFRef } from "pdf-lib";
import { pdfText, readPdfText } from "../pdfText";

export const STRUCT_TAG_ROLES = [
  "Document",
  "Part",
  "Sect",
  "Div",
  "H1",
  "H2",
  "H3",
  "P",
  "Figure",
  "Caption",
  "Table",
  "TR",
  "TH",
  "TD",
  "L",
  "LI",
  "Annot",
  "Link",
  "Span",
  "Artifact",
] as const;

export interface StructTagNode {
  path: string;
  index: number;
  role: string;
  depth: number;
  alt: string;
  title: string;
  childCount: number;
  pgIndex?: number;
}

export interface StructTagMove {
  path: string;
  direction: -1 | 1;
}

export interface StructTagAdd {
  parentPath: string;
  role: string;
  title?: string;
  alt?: string;
  pageIdx?: number;
}

export interface StructTagTreeEdits {
  roleEdits?: Readonly<Record<string, string>>;
  altEdits?: Readonly<Record<string, string>>;
  titleEdits?: Readonly<Record<string, string>>;
  moves?: readonly StructTagMove[];
  adds?: readonly StructTagAdd[];
  deletes?: readonly string[];
  artifacts?: readonly string[];
}

const MAX_TAG_NODES = 250;

function resolveChildren(ctx: PDFDocument["context"], kObj: PDFObject | undefined): PDFDict[] {
  if (!kObj) return [];
  const looked = ctx.lookup(kObj);
  if (looked instanceof PDFDict) return [looked];
  if (looked instanceof PDFArray) {
    const out: PDFDict[] = [];
    for (let i = 0; i < looked.size(); i++) {
      const item = ctx.lookup(looked.get(i));
      if (item instanceof PDFDict) out.push(item);
    }
    return out;
  }
  return [];
}

function isStructDict(obj: unknown): obj is PDFDict {
  return obj instanceof PDFDict && (obj.has(PDFName.of("S")) || obj.has(PDFName.of("K")));
}

function resolveStructChildren(ctx: PDFDocument["context"], dict: PDFDict): PDFDict[] {
  return resolveChildren(ctx, dict.get(PDFName.of("K"))).filter((d) => isStructDict(d));
}

function ensureParentKArray(doc: PDFDocument, parentDict: PDFDict): PDFArray {
  const kName = PDFName.of("K");
  const raw = parentDict.get(kName);
  const looked = raw ? doc.context.lookup(raw) : undefined;
  if (looked instanceof PDFArray) return looked;
  const arr = raw ? doc.context.obj([raw]) : doc.context.obj([]);
  parentDict.set(kName, arr);
  return arr;
}

function pageIndexByRefMap(doc: PDFDocument): Map<PDFRef, number> {
  const map = new Map<PDFRef, number>();
  doc.getPages().forEach((page, idx) => {
    map.set(page.ref, idx);
  });
  return map;
}

/**
 * Inspect `/StructTreeRoot` elements in pre-order depth-first sequence without
 * fabricating roles, descriptions, or conformance metadata.
 */
/** Return Figure / Formula / Form structure nodes that lack a non-empty `/Alt` description. */
export function auditMissingAltText(nodes: readonly StructTagNode[]): StructTagNode[] {
  return nodes.filter((n) => (n.role === "Figure" || n.role === "Formula" || n.role === "Form") && !n.alt.trim());
}

/** Audit PDF/UA heading hierarchy for skipped levels (e.g. H1 → H3) and empty headings. */
export function auditHeadingHierarchy(nodes: readonly StructTagNode[]): { path: string; role: string; reason: string }[] {
  const issues: { path: string; role: string; reason: string }[] = [];
  let prevLevel = 0;
  for (const n of nodes) {
    const m = /^H([1-6])$/.exec(n.role);
    if (!m) continue;
    const lvl = Number(m[1]);
    if (prevLevel > 0 && lvl > prevLevel + 1) {
      issues.push({
        path: n.path,
        role: n.role,
        reason: `Heading level skipped from H${prevLevel} to H${lvl}.`,
      });
    }
    if (!n.title.trim() && !n.alt.trim()) {
      issues.push({
        path: n.path,
        role: n.role,
        reason: `${n.role} heading has no title or /Alt text.`,
      });
    }
    prevLevel = lvl;
  }
  return issues;
}

/** Read structure tag nodes plus a flag indicating whether traversal hit `MAX_TAG_NODES`. */
export async function readStructTagTreeInfo(
  pdfBytes: Uint8Array | ArrayBuffer,
): Promise<{ nodes: StructTagNode[]; truncated: boolean }> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const root = doc.catalog.lookupMaybe(PDFName.of("StructTreeRoot"), PDFDict);
  if (!root) return { nodes: [], truncated: false };

  const pageRefs = pageIndexByRefMap(doc);
  const nodes: StructTagNode[] = [];
  const visited = new Set<PDFRef>();
  let truncated = false;

  const walk = (dict: PDFDict, path: string, depth: number) => {
    if (nodes.length >= MAX_TAG_NODES) {
      truncated = true;
      return;
    }
    const ref = doc.context.getObjectRef(dict);
    if (ref) {
      if (visited.has(ref)) return;
      visited.add(ref);
    }
    const children = resolveStructChildren(doc.context, dict);
    const sObj = dict.lookupMaybe(PDFName.of("S"), PDFName);
    if (sObj) {
      const role = sObj.asString().replace(/^\//, "");
      const alt = readPdfText(dict.get(PDFName.of("Alt"))) ?? "";
      const title = readPdfText(dict.get(PDFName.of("T"))) ?? "";
      const pgRaw = dict.get(PDFName.of("Pg"));
      const pgIndex = pgRaw ? pageRefs.get(pgRaw as PDFRef) : undefined;
      nodes.push({
        path,
        index: nodes.length,
        role,
        depth,
        alt,
        title,
        childCount: children.length,
        ...(pgIndex !== undefined ? { pgIndex } : {}),
      });
    }
    children.forEach((child, ci) => {
      const nextPath = path ? `${path}.${ci}` : String(ci);
      walk(child, nextPath, sObj ? depth + 1 : depth);
    });
  };

  const topChildren = resolveStructChildren(doc.context, root);
  topChildren.forEach((child, ci) => walk(child, String(ci), 0));
  return { nodes, truncated };
}

/**
 * Apply `/S` role renames, `/Alt` description edits, artifact markings, node
 * additions/deletions, and sibling `/K` reorder moves onto `/StructTreeRoot`
 * elements (never writes `pdfuaid:part`).
 */
export async function applyStructTagEdits(
  pdfBytes: Uint8Array | ArrayBuffer,
  edits: StructTagTreeEdits,
): Promise<{ bytes: Uint8Array; updatedCount: number }> {
  const roleEntries = Object.entries(edits.roleEdits ?? {}).filter(([, role]) => Boolean(role.trim()));
  const altEntries = Object.entries(edits.altEdits ?? {});
  const titleEntries = Object.entries(edits.titleEdits ?? {});
  const moves = edits.moves ?? [];
  const adds = (edits.adds ?? []).filter((a) => Boolean(a.role.trim()));
  const deletes = edits.deletes ?? [];
  const artifacts = edits.artifacts ?? [];

  if (
    roleEntries.length === 0 &&
    altEntries.length === 0 &&
    titleEntries.length === 0 &&
    moves.length === 0 &&
    adds.length === 0 &&
    deletes.length === 0 &&
    artifacts.length === 0
  ) {
    return { bytes: new Uint8Array(pdfBytes instanceof ArrayBuffer ? pdfBytes : pdfBytes.slice()), updatedCount: 0 };
  }

  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  if (doc.isEncrypted) {
    throw new Error("Encrypted PDFs must be decrypted before editing structure tags.");
  }

  let root = doc.catalog.lookupMaybe(PDFName.of("StructTreeRoot"), PDFDict);
  if (!root && adds.length > 0) {
    const newRoot = doc.context.obj({ Type: PDFName.of("StructTreeRoot"), K: doc.context.obj([]) });
    const rootRef = doc.context.register(newRoot);
    doc.catalog.set(PDFName.of("StructTreeRoot"), rootRef);
    const markInfo = doc.catalog.lookupMaybe(PDFName.of("MarkInfo"), PDFDict);
    if (markInfo) {
      markInfo.set(PDFName.of("Marked"), PDFBool.True);
    } else {
      doc.catalog.set(PDFName.of("MarkInfo"), doc.context.obj({ Marked: PDFBool.True }));
    }
    root = newRoot;
  }
  if (!root) {
    return { bytes: new Uint8Array(pdfBytes instanceof ArrayBuffer ? pdfBytes : pdfBytes.slice()), updatedCount: 0 };
  }

  const nodesByPath = new Map<string, PDFDict>();
  const visited = new Set<PDFRef>();
  const indexTree = (dict: PDFDict, path: string) => {
    const ref = doc.context.getObjectRef(dict);
    if (ref) {
      if (visited.has(ref)) return;
      visited.add(ref);
    }
    nodesByPath.set(path, dict);
    const children = resolveStructChildren(doc.context, dict);
    children.forEach((child, ci) => indexTree(child, path ? `${path}.${ci}` : String(ci)));
  };
  nodesByPath.set("", root);
  resolveStructChildren(doc.context, root).forEach((child, ci) => indexTree(child, String(ci)));

  let updatedCount = 0;

  for (const [path, rawRole] of roleEntries) {
    const dict = nodesByPath.get(path);
    const nextRole = rawRole.trim().replace(/^\//, "");
    if (!dict || !nextRole || !dict.has(PDFName.of("S"))) continue;
    const cur = dict.lookupMaybe(PDFName.of("S"), PDFName)?.asString().replace(/^\//, "");
    if (cur !== nextRole) {
      dict.set(PDFName.of("S"), PDFName.of(nextRole));
      updatedCount += 1;
    }
  }

  for (const [path, rawAlt] of altEntries) {
    const dict = nodesByPath.get(path);
    if (!dict || !dict.has(PDFName.of("S"))) continue;
    const curAlt = readPdfText(dict.get(PDFName.of("Alt"))) ?? "";
    const nextAlt = rawAlt.trim();
    if (curAlt === nextAlt) continue;
    if (nextAlt) {
      dict.set(PDFName.of("Alt"), pdfText(nextAlt));
    } else {
      dict.delete(PDFName.of("Alt"));
    }
    updatedCount += 1;
  }

  for (const [path, rawTitle] of titleEntries) {
    const dict = nodesByPath.get(path);
    if (!dict || !dict.has(PDFName.of("S"))) continue;
    const curTitle = readPdfText(dict.get(PDFName.of("T"))) ?? "";
    const nextTitle = rawTitle.trim();
    if (curTitle === nextTitle) continue;
    if (nextTitle) {
      dict.set(PDFName.of("T"), pdfText(nextTitle));
    } else {
      dict.delete(PDFName.of("T"));
    }
    updatedCount += 1;
  }

  for (const path of artifacts) {
    const dict = nodesByPath.get(path);
    if (!dict || !dict.has(PDFName.of("S"))) continue;
    const cur = dict.lookupMaybe(PDFName.of("S"), PDFName)?.asString().replace(/^\//, "");
    if (cur !== "Artifact") {
      dict.set(PDFName.of("S"), PDFName.of("Artifact"));
      updatedCount += 1;
    }
  }

  // Delete deeper paths before shallower ones so parent path prefixes remain valid.
  const sortedDeletes = [...new Set(deletes)].sort((a, b) => b.length - a.length);
  for (const path of sortedDeletes) {
    const targetDict = nodesByPath.get(path);
    const parts = path.split(".");
    const idx = Number(parts.pop());
    const parentDict = nodesByPath.get(parts.join("."));
    if (!targetDict || !parentDict || !Number.isInteger(idx)) continue;
    const kArr = ensureParentKArray(doc, parentDict);
    for (let ai = 0; ai < kArr.size(); ai++) {
      if (doc.context.lookup(kArr.get(ai)) === targetDict) {
        kArr.remove(ai);
        updatedCount += 1;
        break;
      }
    }
  }

  for (const add of adds) {
    const parentDict = nodesByPath.get(add.parentPath) ?? root;
    const parentRef = doc.context.getObjectRef(parentDict);
    const roleName = add.role.trim().replace(/^\//, "");
    if (!parentRef || !roleName) continue;
    const elem = doc.context.obj({
      Type: PDFName.of("StructElem"),
      S: PDFName.of(roleName),
      P: parentRef,
    });
    if (add.title?.trim()) elem.set(PDFName.of("T"), pdfText(add.title.trim()));
    if (add.alt?.trim()) elem.set(PDFName.of("Alt"), pdfText(add.alt.trim()));
    if (add.pageIdx !== undefined && add.pageIdx >= 0) {
      const page = doc.getPages()[add.pageIdx];
      if (page) elem.set(PDFName.of("Pg"), page.ref);
    }
    const elemRef = doc.context.register(elem);
    const kArr = ensureParentKArray(doc, parentDict);
    kArr.push(elemRef);
    updatedCount += 1;
  }

  for (const mv of moves) {
    const parts = mv.path.split(".");
    const idx = Number(parts.pop());
    const parentPath = parts.join(".");
    const parentDict = nodesByPath.get(parentPath);
    if (!parentDict || !Number.isInteger(idx)) continue;
    const kArr = ensureParentKArray(doc, parentDict);
    const slotIndices: number[] = [];
    for (let ai = 0; ai < kArr.size(); ai++) {
      if (isStructDict(doc.context.lookup(kArr.get(ai)))) slotIndices.push(ai);
    }
    const swapSlot = idx + mv.direction;
    if (idx < 0 || swapSlot < 0 || swapSlot >= slotIndices.length) continue;
    const arrA = slotIndices[idx]!;
    const arrB = slotIndices[swapSlot]!;
    const rawA = kArr.get(arrA);
    const rawB = kArr.get(arrB);
    kArr.set(arrA, rawB);
    kArr.set(arrB, rawA);
    updatedCount += 1;
  }

  return { bytes: await doc.save(), updatedCount };
}

/**
 * Reorder page-scoped `/StructElem` siblings under `/StructTreeRoot` to align with
 * the visual reading-order block titles/snippets supplied per page.
 */
export async function syncReadingOrderToTagTree(
  pdfBytes: Uint8Array | ArrayBuffer,
  pageOrders: Readonly<Record<number, readonly string[]>>,
): Promise<{ bytes: Uint8Array; movedCount: number }> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  if (doc.isEncrypted) {
    throw new Error("Encrypted PDFs must be decrypted before syncing reading order.");
  }
  const root = doc.catalog.lookupMaybe(PDFName.of("StructTreeRoot"), PDFDict);
  if (!root) {
    return { bytes: new Uint8Array(pdfBytes instanceof ArrayBuffer ? pdfBytes : pdfBytes.slice()), movedCount: 0 };
  }

  const pageRefs = pageIndexByRefMap(doc);
  const normalizeText = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  let movedCount = 0;

  const visitContainer = (parentDict: PDFDict) => {
    const kRaw = parentDict.get(PDFName.of("K"));
    const kArr = kRaw ? doc.context.lookup(kRaw) : undefined;
    if (!(kArr instanceof PDFArray)) return;

    const childSlots: { arrIdx: number; raw: PDFObject; dict: PDFDict; pageIdx: number | undefined; label: string }[] = [];
    for (let ai = 0; ai < kArr.size(); ai++) {
      const raw = kArr.get(ai);
      const looked = doc.context.lookup(raw);
      if (isStructDict(looked)) {
        const pgRaw = looked.get(PDFName.of("Pg"));
        const pgIdx = pgRaw ? pageRefs.get(pgRaw as PDFRef) : undefined;
        const label = normalizeText(
          readPdfText(looked.get(PDFName.of("T"))) || readPdfText(looked.get(PDFName.of("Alt"))) || "",
        );
        childSlots.push({ arrIdx: ai, raw, dict: looked, pageIdx: pgIdx, label });
      }
    }

    const CONTAINER_ROLES = new Set(["Document", "Part", "Art", "Sect", "Div", "BlockQuote", "TOC", "TOCI", "Index", "NonStruct"]);
    const pageGroups = new Map<number, typeof childSlots>();
    for (const slot of childSlots) {
      const roleName = slot.dict.lookupMaybe(PDFName.of("S"), PDFName)?.decodeText() ?? "";
      const isContainer = CONTAINER_ROLES.has(roleName);
      // Only fall back to page 0 for leaf/content elements (never structural containers lacking /Pg).
      const effectivePage = slot.pageIdx ?? (!isContainer && pageOrders[0]?.length ? 0 : undefined);
      if (effectivePage !== undefined && pageOrders[effectivePage]?.length) {
        const list = pageGroups.get(effectivePage) ?? [];
        list.push(slot);
        pageGroups.set(effectivePage, list);
      }
    }

    for (const [pageIdx, slots] of pageGroups) {
      if (slots.length < 2) continue;
      const blocks = pageOrders[pageIdx]!.map(normalizeText);
      const indexed = slots.map((slot, origPos) => {
        let rank = origPos;
        if (slot.label) {
          // Prefer exact match, then prefix match, then substring containment.
          let hit = blocks.findIndex((blk) => blk && blk === slot.label);
          if (hit < 0) hit = blocks.findIndex((blk) => blk && (blk.startsWith(slot.label) || slot.label.startsWith(blk)));
          if (hit < 0) hit = blocks.findIndex((blk) => blk && (blk.includes(slot.label) || slot.label.includes(blk)));
          if (hit >= 0) rank = hit;
        }
        return { slot, origPos, rank };
      });
      const sorted = indexed.slice().sort((a, b) => a.rank - b.rank || a.origPos - b.origPos);
      const changed = sorted.some((item, i) => item.origPos !== i);
      if (changed) {
        const targetArrIndices = slots.map((s) => s.arrIdx);
        sorted.forEach((item, i) => {
          kArr.set(targetArrIndices[i]!, item.slot.raw);
        });
        movedCount += sorted.filter((item, i) => item.origPos !== i).length;
      }
    }

    for (const slot of childSlots) visitContainer(slot.dict);
  };

  visitContainer(root);
  return { bytes: await doc.save(), movedCount };
}
