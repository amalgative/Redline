import { newId, type MarkupPhoto } from "./markup";

export interface PhotoOwner {
  photos?: MarkupPhoto[];
}

export function addPhotoToMarkup<T extends PhotoOwner>(markup: T, photo: MarkupPhoto): T {
  const prev = markup.photos ?? [];
  return { ...markup, photos: [...prev, photo] };
}

export function removePhotoFromMarkup<T extends PhotoOwner>(markup: T, photoId: string): T {
  const prev = markup.photos;
  if (!prev?.length) return markup;
  const next = prev.filter((p) => p.id !== photoId);
  if (next.length === 0) {
    const copy = { ...markup };
    delete copy.photos;
    return copy;
  }
  return { ...markup, photos: next };
}

export function updatePhotoCaption<T extends PhotoOwner>(markup: T, photoId: string, caption: string): T {
  const prev = markup.photos;
  if (!prev?.length) return markup;
  const trimmed = caption.trim();
  const next = prev.map((p) => {
    if (p.id !== photoId) return p;
    if (!trimmed) {
      const copy = { ...p };
      delete copy.caption;
      return copy;
    }
    return { ...p, caption: trimmed };
  });
  return { ...markup, photos: next };
}

export function updatePhotoInMarkup<T extends PhotoOwner>(
  markup: T,
  photoId: string,
  patch: Partial<Pick<MarkupPhoto, "src" | "caption" | "width" | "height">>,
): T {
  const prev = markup.photos;
  if (!prev?.length) return markup;
  const next = prev.map((p) => (p.id === photoId ? { ...p, ...patch } : p));
  return { ...markup, photos: next };
}

/** Downscale and JPEG-compress a photo blob/file before attaching to a markup. */
export async function compressPhotoBlob(
  blob: Blob,
  maxDim = 1200,
  quality = 0.82,
): Promise<MarkupPhoto> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not load photo."));
      el.src = url;
    });
    const nw = Math.max(1, img.naturalWidth || img.width);
    const nh = Math.max(1, img.naturalHeight || img.height);
    const scale = Math.min(1, maxDim / Math.max(nw, nh));
    const width = Math.max(1, Math.round(nw * scale));
    const height = Math.max(1, Math.round(nh * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable.");
    ctx.drawImage(img, 0, 0, width, height);
    return {
      id: newId(),
      src: canvas.toDataURL("image/jpeg", quality),
      takenAt: Date.now(),
      width,
      height,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}
