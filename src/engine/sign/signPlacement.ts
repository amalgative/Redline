import { PDFDocument } from "pdf-lib";
import { bus } from "../../ipc/bus";
import { docRegistry } from "../documents/registry";
import { canonicalToUser, type PdfBox, type Quarter } from "../export/pageTransform";
import { disarmFieldPlacement } from "../forms/fieldPlacement";
import { useSceneStore } from "../../state/sceneStore";

/**
 * Arm the sheet to drag-place a visible digital signature directly (opening the
 * Sign Document modal pre-filled with the dragged page/rect), without adding an
 * unsigned form field first.
 *
 * Reuses the `formfield` region-pick tool and mutually disarms `fieldPlacement`
 * so one drag never writes both a blank field and a signature dialog.
 */

let armed: { docId: string; certify?: boolean } | null = null;
let stop: (() => void) | null = null;

export function disarmSignPlacement(): void {
  armed = null;
  stop?.();
  stop = null;
}

export function armSignPlacement(docId: string, opts: { certify?: boolean } = {}): void {
  disarmFieldPlacement();
  disarmSignPlacement();
  armed = { docId, certify: opts.certify };
  stop = bus.on("forms:fieldPicked", ({ docId: pickedDoc, page, rect }) => {
    const current = armed;
    if (!current || pickedDoc !== current.docId) return;
    disarmSignPlacement();
    void handlePicked(current.docId, page, rect, current.certify);
  });
}

async function handlePicked(
  docId: string,
  page: number,
  rect: { minX: number; minY: number; maxX: number; maxY: number },
  certify?: boolean,
): Promise<void> {
  const width = Math.abs(rect.maxX - rect.minX);
  const height = Math.abs(rect.maxY - rect.minY);
  if (width <= 2 || height <= 2) return;
  const rt = docRegistry.get(docId);
  if (!rt) return;

  try {
    const doc = await PDFDocument.load(rt.pdfBytes.slice(0), {
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
    const pg = doc.getPages()[page];
    if (!pg) return;
    const view = pg.getCropBox();
    const box: PdfBox = { x0: view.x, y0: view.y, x1: view.x + view.width, y1: view.y + view.height };
    const rot = ((((pg.getRotation().angle % 360) + 360) % 360) as Quarter);
    const m = canonicalToUser(box, rot);
    const x0 = Math.min(rect.minX, rect.maxX);
    const y0 = Math.min(rect.minY, rect.maxY);
    const x1 = x0 + width;
    const y1 = y0 + height;
    const a = { x: m[0] * x0 + m[2] * y0 + m[4], y: m[1] * x0 + m[3] * y0 + m[5] };
    const b = { x: m[0] * x1 + m[2] * y1 + m[4], y: m[1] * x1 + m[3] * y1 + m[5] };
    const pdfRect: [number, number, number, number] = [
      Math.min(a.x, b.x),
      Math.min(a.y, b.y),
      Math.max(a.x, b.x),
      Math.max(a.y, b.y),
    ];
    useSceneStore.getState().setActiveTool("select");
    bus.emit("sign:open", { placement: { page, rect: pdfRect }, certify });
  } catch {
    // Ignore invalid PDF parse on cancelled drag
  }
}
