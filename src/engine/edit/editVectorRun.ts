import { docRegistry, replaceDocumentBytes } from "../documents/registry";
import { useEditVectorStore } from "../../state/editVectorStore";
import {
  computeAlignDeltas,
  computeDistributeDeltas,
  deletePageVector,
  deletePageVectors,
  duplicatePageVector,
  duplicatePageVectors,
  listPageVectors,
  listVectorNodes,
  editVectorNode,
  splitVectorSegment,
  snapVectorPoint,
  transformPageVector,
  transformPageVectors,
  type PageVectorBox,
  type PageVectorObject,
  type TransformVectorOptions,
  type VectorAlignMode,
  type VectorDistributeAxis,
} from "./pageVectors";

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

/** Scan and store top-level vector path objects for `(docId, page)`. */
export async function scanDocumentVectors(docId: string, page: number): Promise<PageVectorObject[]> {
  const rt = docRegistry.get(docId);
  if (!rt) {
    useEditVectorStore.getState().setPageVectors(docId, page, []);
    return [];
  }
  const items = await listPageVectors(new Uint8Array(rt.pdfBytes), page);
  useEditVectorStore.getState().setPageVectors(docId, page, items);
  return items;
}

async function applyVectorMutation(
  docId: string,
  page: number,
  what: string,
  run: (before: Uint8Array) => Promise<Uint8Array>,
  reselectId?: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const rt = docRegistry.get(docId);
  if (!rt) return { ok: false, message: "That document is not open." };
  const store = useEditVectorStore.getState();
  store.setBusy(true);
  store.setError(null);
  try {
    const before = rt.pdfBytes;
    const out = await run(new Uint8Array(before));
    useEditVectorStore.getState().setRecovery(docId, { bytes: before.slice(0), what });
    await replaceDocumentBytes(docId, toArrayBuffer(out));
    await scanDocumentVectors(docId, page);
    if (reselectId) useEditVectorStore.getState().setSelectedId(reselectId);
    return { ok: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    useEditVectorStore.getState().setError(msg);
    return { ok: false, message: msg };
  } finally {
    useEditVectorStore.getState().setBusy(false);
  }
}

export async function runMovePageVector(
  docId: string,
  vector: PageVectorObject,
  dxPt: number,
  dyPt: number,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (Math.abs(dxPt) < 0.25 && Math.abs(dyPt) < 0.25) return { ok: true };
  return applyVectorMutation(
    docId,
    vector.page,
    `move vector (${vector.paintOp})`,
    (bytes) => transformPageVector(bytes, vector.page, vector.id, { dxPt, dyPt }),
  );
}

export async function runTransformPageVector(
  docId: string,
  vector: PageVectorObject,
  nextBox: PageVectorBox,
): Promise<{ ok: true } | { ok: false; message: string }> {
  return applyVectorMutation(
    docId,
    vector.page,
    `resize vector (${vector.paintOp})`,
    (bytes) => transformPageVector(bytes, vector.page, vector.id, { nextBox }),
  );
}

export async function runDuplicatePageVector(
  docId: string,
  vector: PageVectorObject,
  dxPt = 12,
  dyPt = -12,
): Promise<{ ok: true } | { ok: false; message: string }> {
  return applyVectorMutation(
    docId,
    vector.page,
    `duplicate vector (${vector.paintOp})`,
    (bytes) => duplicatePageVector(bytes, vector.page, vector.id, dxPt, dyPt),
  );
}

export async function runStylePageVector(
  docId: string,
  vector: PageVectorObject,
  style: Pick<TransformVectorOptions, "strokeHex" | "fillHex" | "lineWidth" | "opacity" | "dashPattern">,
): Promise<{ ok: true } | { ok: false; message: string }> {
  return applyVectorMutation(
    docId,
    vector.page,
    `restyle vector (${vector.paintOp})`,
    (bytes) => transformPageVector(bytes, vector.page, vector.id, style),
    vector.id,
  );
}

export async function runDeletePageVector(
  docId: string,
  vector: PageVectorObject,
): Promise<{ ok: true } | { ok: false; message: string }> {
  return applyVectorMutation(
    docId,
    vector.page,
    `delete vector (${vector.paintOp})`,
    (bytes) => deletePageVector(bytes, vector.page, vector.id),
  );
}

export async function runMovePageVectors(
  docId: string,
  vectors: readonly PageVectorObject[],
  dxPt: number,
  dyPt: number,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (vectors.length === 0 || (Math.abs(dxPt) < 0.25 && Math.abs(dyPt) < 0.25)) return { ok: true };
  if (vectors.length === 1) return runMovePageVector(docId, vectors[0]!, dxPt, dyPt);
  return applyVectorMutation(
    docId,
    vectors[0]!.page,
    `move ${vectors.length} vectors`,
    (bytes) => transformPageVectors(bytes, vectors[0]!.page, vectors.map((v) => ({ id: v.id, opts: { dxPt, dyPt } }))),
  );
}

export async function runStylePageVectors(
  docId: string,
  vectors: readonly PageVectorObject[],
  style: Pick<TransformVectorOptions, "strokeHex" | "fillHex" | "lineWidth" | "opacity" | "dashPattern">,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (vectors.length === 0) return { ok: true };
  if (vectors.length === 1) return runStylePageVector(docId, vectors[0]!, style);
  return applyVectorMutation(
    docId,
    vectors[0]!.page,
    `restyle ${vectors.length} vectors`,
    (bytes) => transformPageVectors(bytes, vectors[0]!.page, vectors.map((v) => ({ id: v.id, opts: style }))),
  );
}

export async function runDeletePageVectors(
  docId: string,
  vectors: readonly PageVectorObject[],
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (vectors.length === 0) return { ok: true };
  if (vectors.length === 1) return runDeletePageVector(docId, vectors[0]!);
  return applyVectorMutation(
    docId,
    vectors[0]!.page,
    `delete ${vectors.length} vectors`,
    (bytes) => deletePageVectors(bytes, vectors[0]!.page, vectors.map((v) => v.id)),
  );
}

export async function runDuplicatePageVectors(
  docId: string,
  vectors: readonly PageVectorObject[],
  dxPt = 12,
  dyPt = -12,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (vectors.length === 0) return { ok: true };
  if (vectors.length === 1) return runDuplicatePageVector(docId, vectors[0]!, dxPt, dyPt);
  return applyVectorMutation(
    docId,
    vectors[0]!.page,
    `duplicate ${vectors.length} vectors`,
    (bytes) => duplicatePageVectors(bytes, vectors[0]!.page, vectors.map((v) => v.id), dxPt, dyPt),
  );
}

export async function runAlignPageVectors(
  docId: string,
  vectors: readonly PageVectorObject[],
  mode: VectorAlignMode,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const deltas = computeAlignDeltas(vectors, mode);
  if (deltas.size === 0) return { ok: true };
  return applyVectorMutation(
    docId,
    vectors[0]!.page,
    `align ${vectors.length} vectors (${mode})`,
    (bytes) =>
      transformPageVectors(
        bytes,
        vectors[0]!.page,
        [...deltas.entries()].map(([id, d]) => ({ id, opts: { dxPt: d.dx, dyPt: d.dy } })),
      ),
  );
}

export async function runDistributePageVectors(
  docId: string,
  vectors: readonly PageVectorObject[],
  axis: VectorDistributeAxis,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const deltas = computeDistributeDeltas(vectors, axis);
  if (deltas.size === 0) return { ok: true };
  return applyVectorMutation(
    docId,
    vectors[0]!.page,
    `distribute ${vectors.length} vectors (${axis})`,
    (bytes) =>
      transformPageVectors(
        bytes,
        vectors[0]!.page,
        [...deltas.entries()].map(([id, d]) => ({ id, opts: { dxPt: d.dx, dyPt: d.dy } })),
      ),
  );
}

export async function undoVectorEdit(docId: string): Promise<string | null> {
  const rec = useEditVectorStore.getState().recoveryOf(docId);
  if (!rec) return null;
  await replaceDocumentBytes(docId, rec.bytes.slice(0));
  useEditVectorStore.getState().clearRecovery(docId);
  const page = useEditVectorStore.getState().page;
  await scanDocumentVectors(docId, page);
  return rec.what;
}

/** Split the second segment of a selected vector (or its midpoint if 2 nodes) in place. */
export async function runSplitSelectedVector(
  docId: string,
  vector: PageVectorObject,
): Promise<{ ok: true } | { ok: false; message: string }> {
  return applyVectorMutation(docId, vector.page, "split vector segment", async (bytes) => {
    const nodes = await listVectorNodes(bytes, vector.page, vector.id);
    if (nodes.length < 2) return bytes;
    return splitVectorSegment(bytes, vector.page, vector.id, 1, 0.5);
  });
}

/** Snap the selected vector's first anchor vertex to the active grid spacing. */
export async function runSnapVectorNodes(
  docId: string,
  vector: PageVectorObject,
  gridPt = 12,
): Promise<{ ok: true } | { ok: false; message: string }> {
  return applyVectorMutation(docId, vector.page, "snap vector node to grid", async (bytes) => {
    const nodes = await listVectorNodes(bytes, vector.page, vector.id);
    if (nodes.length === 0) return bytes;
    const first = nodes[0]!;
    const snapped = snapVectorPoint({ x: first.x, y: first.y }, { gridPt });
    return editVectorNode(bytes, vector.page, vector.id, 0, { x: snapped.x, y: snapped.y });
  });
}
