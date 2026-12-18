import { PDFArray, PDFDict, PDFDocument, PDFName, type PDFObject, type PDFRef } from "pdf-lib";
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
}

export interface StructTagMove {
  path: string;
  direction: -1 | 1;
}

export interface StructTagTreeEdits {
  roleEdits?: Readonly<Record<string, string>>;
  altEdits?: Readonly<Record<string, string>>;
  moves?: readonly StructTagMove[];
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

function resolveStructChildren(ctx: PDFDocument["context"], dict: PDFDict): PDFDict[] {
  return resolveChildren(ctx, dict.get(PDFName.of("K"))).filter(
    (d) => d.has(PDFName.of("S")) || d.has(PDFName.of("K")),
  );
}

/**
 * Inspect `/StructTreeRoot` elements in pre-order depth-first sequence without
 * fabricating roles, descriptions, or conformance metadata.
 */
export async function readStructTagTree(pdfBytes: Uint8Array | ArrayBuffer): Promise<StructTagNode[]> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const root = doc.catalog.lookupMaybe(PDFName.of("StructTreeRoot"), PDFDict);
  if (!root) return [];

  const nodes: StructTagNode[] = [];
  const visited = new Set<PDFRef>();

  const walk = (dict: PDFDict, path: string, depth: number) => {
    if (nodes.length >= MAX_TAG_NODES) return;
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
      nodes.push({
        path,
        index: nodes.length,
        role,
        depth,
        alt,
        title,
        childCount: children.length,
      });
    }
    children.forEach((child, ci) => {
      const nextPath = path ? `${path}.${ci}` : String(ci);
      walk(child, nextPath, sObj ? depth + 1 : depth);
    });
  };

  const topChildren = resolveStructChildren(doc.context, root);
  topChildren.forEach((child, ci) => walk(child, String(ci), 0));
  return nodes;
}

/**
 * Apply `/S` role renames, `/Alt` description edits, and sibling `/K` reorder
 * moves onto `/StructTreeRoot` elements (never writes `pdfuaid:part`).
 */
export async function applyStructTagEdits(
  pdfBytes: Uint8Array | ArrayBuffer,
  edits: StructTagTreeEdits,
): Promise<{ bytes: Uint8Array; updatedCount: number }> {
  const roleEntries = Object.entries(edits.roleEdits ?? {}).filter(([, role]) => Boolean(role.trim()));
  const altEntries = Object.entries(edits.altEdits ?? {});
  const moves = edits.moves ?? [];

  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const root = doc.catalog.lookupMaybe(PDFName.of("StructTreeRoot"), PDFDict);
  if (!root || (roleEntries.length === 0 && altEntries.length === 0 && moves.length === 0)) {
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

  for (const mv of moves) {
    const parts = mv.path.split(".");
    const idx = Number(parts.pop());
    const parentPath = parts.join(".");
    const parentDict = nodesByPath.get(parentPath);
    if (!parentDict || !Number.isInteger(idx)) continue;
    const kArr = parentDict.lookupMaybe(PDFName.of("K"), PDFArray);
    if (!kArr) continue;
    // Map structure-child ordinals onto actual indices inside parent's /K array.
    const slotIndices: number[] = [];
    for (let ai = 0; ai < kArr.size(); ai++) {
      const obj = doc.context.lookup(kArr.get(ai));
      if (obj instanceof PDFDict && (obj.has(PDFName.of("S")) || obj.has(PDFName.of("K")))) {
        slotIndices.push(ai);
      }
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
