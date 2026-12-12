import { bus } from "../../ipc/bus";
import { docRegistry, replaceDocumentBytes } from "../documents/registry";
import { addFormField } from "./formWrite";
import type { FormFieldType } from "./forms";

/**
 * Arming the sheet to receive a form field (§587-599, §732).
 *
 * ⚠⚠ **THIS EXISTS BECAUSE TWO PANELS NOW OFFER PLACEMENT.** The Forms panel
 * places any of the seven types; the Signatures panel places a signature field
 * (`Feature_list.md:732` — *"Creates a signature field without trying to sign
 * it"*). Both arm the same `formfield` RegionPickTool and both would have heard
 * the same `forms:fieldPicked`, so with both panels open ONE drag wrote TWO
 * fields — and the second one silently, because the first refresh hides it.
 * The armed type is module state with exactly one subscriber, so a drag can
 * only ever place the field that was asked for.
 *
 * ⚠ The subscription is installed on ARM and torn down on the pick, rather than
 * living for the life of the app. A `formfield` drag that nobody armed places
 * nothing, which is the honest behaviour: the tool is reachable from the
 * toolbox, and a stray drag must not invent a text field.
 */

let armed: { docId: string; type: FormFieldType } | null = null;
let stop: (() => void) | null = null;

/** The type a drag on the sheet would place right now, or null. */
export function armedFieldType(): FormFieldType | null {
  return armed?.type ?? null;
}

export function disarmFieldPlacement(): void {
  armed = null;
  stop?.();
  stop = null;
}

/**
 * Place `type` on the next rectangle dragged on `docId`'s sheet.
 *
 * The caller still activates the `formfield` tool — this owns WHAT is placed,
 * the scene store owns what the pointer is doing.
 */
export function armFieldPlacement(docId: string, type: FormFieldType): void {
  // ⚠ **This teardown is a LEAK fix, not the double-write fix, and a mutant
  // deleting it cannot be killed — measured, not assumed.** What actually stops
  // two panels writing two fields is that there is ONE `armed` slot and the
  // handler reads it: a stale subscription that survives finds `armed` already
  // null and returns. Removing this line leaves behaviour identical and grows a
  // listener per arm, so it stays — labelled, rather than defended by a test
  // that would pass either way.
  disarmFieldPlacement();
  armed = { docId, type };
  stop = bus.on("forms:fieldPicked", ({ docId: pickedDoc, page, rect }) => {
    // ⚠⚠ Read the slot, then CLEAR it before writing. This is the line the
    // two-panel double-write rests on.
    const current = armed;
    // A drag on a different document is not this arm's drag. Left armed, so
    // switching tabs back and dragging still does what the user asked for.
    if (!current || pickedDoc !== current.docId) return;
    disarmFieldPlacement();
    void place(current.docId, current.type, page, rect);
  });
}

async function place(
  docId: string,
  type: FormFieldType,
  page: number,
  rect: { minX: number; minY: number; maxX: number; maxY: number },
): Promise<void> {
  const fail = (error: string) => bus.emit("forms:fieldPlaced", { docId, page, type, error });
  const width = Math.abs(rect.maxX - rect.minX);
  const height = Math.abs(rect.maxY - rect.minY);
  // ⚠ Same refusal the conductor action makes, and for the same reason: a
  // zero-area field is invisible, unclickable, and looks like the drag failed.
  // ⚠ Checked BEFORE the registry lookup — it is a question about the argument,
  // not about the document, and putting it second made it unreachable in a test
  // that has no document to register.
  if (width <= 0 || height <= 0) return fail("That rectangle has no area — drag a box for the field.");
  const rt = docRegistry.get(docId);
  if (!rt) return fail("That document is no longer open.");
  try {
    // ⚠ `addFormField` refuses on a signed document (§H6). The error is
    // FORWARDED, never swallowed: the whole point of the rule is that the user
    // is told adding a field would invalidate the signature.
    const r = await addFormField(rt.pdfBytes.slice(0), {
      type,
      page,
      x: Math.min(rect.minX, rect.maxX),
      y: Math.min(rect.minY, rect.maxY),
      width,
      height,
    });
    const bytes = r.bytes.buffer.slice(
      r.bytes.byteOffset,
      r.bytes.byteOffset + r.bytes.byteLength,
    ) as ArrayBuffer;
    // ⚠ ONE refresh path — this emits `document:bytesChanged`, which is what
    // both panels re-read on. A panel that also refreshed itself would read the
    // document twice for one change.
    await replaceDocumentBytes(docId, bytes);
    bus.emit("forms:fieldPlaced", { docId, page, type, name: r.name });
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}
