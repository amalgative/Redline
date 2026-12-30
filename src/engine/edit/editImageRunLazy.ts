import type { EncodedPdfImage } from "./editImageRun";
import type { ImageRect, PageImageItem } from "./pageImages";

const loadMod = () => import("./editImageRun");

export type { EncodedPdfImage };

export async function scanDocumentImages(docId: string, page: number): Promise<PageImageItem[]> {
  return (await loadMod()).scanDocumentImages(docId, page);
}

export async function runDeletePageImage(
  ...args: Parameters<typeof import("./editImageRun").runDeletePageImage>
): ReturnType<typeof import("./editImageRun").runDeletePageImage> {
  return (await loadMod()).runDeletePageImage(...args);
}

export async function runReplacePageImage(
  ...args: Parameters<typeof import("./editImageRun").runReplacePageImage>
): ReturnType<typeof import("./editImageRun").runReplacePageImage> {
  return (await loadMod()).runReplacePageImage(...args);
}

export async function runTransformPageImage(
  docId: string,
  item: PageImageItem,
  nextRect: ImageRect,
): ReturnType<typeof import("./editImageRun").runTransformPageImage> {
  return (await loadMod()).runTransformPageImage(docId, item, nextRect);
}

export async function runInsertPageImage(
  ...args: Parameters<typeof import("./editImageRun").runInsertPageImage>
): ReturnType<typeof import("./editImageRun").runInsertPageImage> {
  return (await loadMod()).runInsertPageImage(...args);
}

export async function decodeImageFileForPdf(file: File): Promise<EncodedPdfImage> {
  return (await loadMod()).decodeImageFileForPdf(file);
}
