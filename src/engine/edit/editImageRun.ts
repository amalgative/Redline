import { PDFDocument } from "pdf-lib";
import { docRegistry, replaceDocumentBytes } from "../documents/registry";
import { useEditImageStore } from "../../state/editImageStore";
import {
  deletePageImage,
  insertPageImage,
  listPageImages,
  replacePageImage,
  transformPageImage,
  type ImageRect,
  type PageImageItem,
} from "./pageImages";

const load = (bytes: ArrayBuffer) =>
  PDFDocument.load(bytes.slice(0), { updateMetadata: false, ignoreEncryption: true });

export interface EncodedPdfImage {
  bytes: Uint8Array;
  mime: "image/png" | "image/jpeg";
  width: number;
  height: number;
}

/**
 * Scan and store placed `/Image` XObjects for `(docId, page)`.
 */
export async function scanDocumentImages(docId: string, page: number): Promise<PageImageItem[]> {
  const rt = docRegistry.get(docId);
  if (!rt) {
    useEditImageStore.getState().setPageImages(docId, page, []);
    return [];
  }
  const doc = await load(rt.pdfBytes);
  const items = listPageImages(doc, page);
  useEditImageStore.getState().setPageImages(docId, page, items);
  return items;
}

async function commitPdfChange(
  docId: string,
  page: number,
  before: ArrayBuffer,
  doc: PDFDocument,
  what: string,
  selectByName?: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const saved = await doc.save();
  const nextBuf = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength) as ArrayBuffer;
  useEditImageStore.getState().setRecovery(docId, { bytes: before.slice(0), what });
  await replaceDocumentBytes(docId, nextBuf);
  const items = await scanDocumentImages(docId, page);
  if (selectByName) {
    const match = items.find((im) => im.ref.name === selectByName);
    if (match) useEditImageStore.getState().setSelectedId(match.id);
  }
  return { ok: true };
}

export async function runDeletePageImage(
  docId: string,
  item: PageImageItem,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const rt = docRegistry.get(docId);
  if (!rt) return { ok: false, message: "That document is not open." };
  const store = useEditImageStore.getState();
  store.setBusy(true);
  store.setError(null);
  try {
    const before = rt.pdfBytes;
    const doc = await load(before);
    const res = deletePageImage(doc, item.ref);
    if (!res.ok) {
      store.setError(res.reason);
      return { ok: false, message: res.reason };
    }
    return await commitPdfChange(
      docId,
      item.ref.page,
      before,
      doc,
      `delete image (${item.pixelWidth}×${item.pixelHeight})`,
    );
  } finally {
    useEditImageStore.getState().setBusy(false);
  }
}

export async function runReplacePageImage(
  docId: string,
  item: PageImageItem,
  imageBytes: Uint8Array,
  mime: "image/png" | "image/jpeg",
  opts: { preserveAspect?: boolean } = {},
): Promise<{ ok: true } | { ok: false; message: string }> {
  const rt = docRegistry.get(docId);
  if (!rt) return { ok: false, message: "That document is not open." };
  const store = useEditImageStore.getState();
  store.setBusy(true);
  store.setError(null);
  try {
    const before = rt.pdfBytes;
    const doc = await load(before);
    const res = await replacePageImage(doc, item.ref, imageBytes, mime, opts);
    if (!res.ok) {
      store.setError(res.reason);
      return { ok: false, message: res.reason };
    }
    return await commitPdfChange(docId, item.ref.page, before, doc, `replace image /${item.ref.name}`, res.newName);
  } finally {
    useEditImageStore.getState().setBusy(false);
  }
}

export async function runTransformPageImage(
  docId: string,
  item: PageImageItem,
  nextRect: ImageRect,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const rt = docRegistry.get(docId);
  if (!rt) return { ok: false, message: "That document is not open." };
  const store = useEditImageStore.getState();
  store.setBusy(true);
  store.setError(null);
  try {
    const before = rt.pdfBytes;
    const doc = await load(before);
    const res = transformPageImage(doc, item.ref, nextRect);
    if (!res.ok) {
      store.setError(res.reason);
      return { ok: false, message: res.reason };
    }
    return await commitPdfChange(docId, item.ref.page, before, doc, `move/resize image /${item.ref.name}`);
  } finally {
    useEditImageStore.getState().setBusy(false);
  }
}

export async function runInsertPageImage(
  docId: string,
  page: number,
  imageBytes: Uint8Array,
  mime: "image/png" | "image/jpeg",
  rect: ImageRect,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const rt = docRegistry.get(docId);
  if (!rt) return { ok: false, message: "That document is not open." };
  const store = useEditImageStore.getState();
  store.setBusy(true);
  store.setError(null);
  try {
    const before = rt.pdfBytes;
    const doc = await load(before);
    const res = await insertPageImage(doc, page, imageBytes, mime, rect);
    if (!res.ok) {
      store.setError(res.reason);
      return { ok: false, message: res.reason };
    }
    return await commitPdfChange(docId, page, before, doc, `insert image on p.${page + 1}`);
  } finally {
    useEditImageStore.getState().setBusy(false);
  }
}

export async function undoImageEdit(docId: string, currentPage: number): Promise<string | null> {
  const store = useEditImageStore.getState();
  const rec = store.recoveryOf(docId);
  if (!rec) return null;
  await replaceDocumentBytes(docId, rec.bytes.slice(0));
  store.clearRecovery(docId);
  if (store.docId === docId) {
    await scanDocumentImages(docId, currentPage);
  }
  return rec.what;
}

/**
 * Decode an uploaded image `File` into PNG or JPEG bytes plus pixel dimensions
 * ready for `pdf-lib` embedding.
 */
export async function decodeImageFileForPdf(file: File): Promise<EncodedPdfImage> {
  const buf = await file.arrayBuffer();
  const raw = new Uint8Array(buf);
  const isPng =
    raw.length >= 8 &&
    raw[0] === 0x89 &&
    raw[1] === 0x50 &&
    raw[2] === 0x4e &&
    raw[3] === 0x47;
  const isJpg = raw.length >= 3 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff;

  const bmp = await createImageBitmap(file);
  const width = bmp.width;
  const height = bmp.height;
  if (isPng || isJpg) {
    bmp.close();
    return { bytes: raw, mime: isPng ? "image/png" : "image/jpeg", width, height };
  }

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bmp.close();
    throw new Error("Could not create canvas to encode image.");
  }
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Image encoding failed"))), "image/png"),
  );
  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    mime: "image/png",
    width,
    height,
  };
}
