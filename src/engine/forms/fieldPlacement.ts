import { bus } from "../../ipc/bus";
import { resolvePageEntry, SELF_SOURCE, usePageModelStore } from "../../state/pageModelStore";
import { useSceneStore } from "../../state/sceneStore";
import { docRegistry, replaceDocumentBytes } from "../documents/registry";
import { disarmSignPlacement } from "../sign/signPlacement";
import { addFormField, addRadioOption } from "./formWrite";
import type { FormFieldType } from "./forms";

type ArmedTarget =
  | { kind: "field"; docId: string; type: FormFieldType }
  | { kind: "radioOption"; docId: string; fieldName: string };

let armed: ArmedTarget | null = null;
let stop: (() => void) | null = null;

/** The type a drag on the sheet would place right now, or null. */
export function armedFieldType(): FormFieldType | null {
  return armed?.kind === "field" ? armed.type : armed?.kind === "radioOption" ? "radio" : null;
}

export function disarmFieldPlacement(): void {
  armed = null;
  stop?.();
  stop = null;
}

function listenPicked(): void {
  stop = bus.on("forms:fieldPicked", ({ docId: pickedDoc, page, rect }) => {
    // ⚠⚠ Read the slot, then CLEAR it before writing. This is the line the
    // two-panel double-write rests on.
    const current = armed;
    // A drag on a different document is not this arm's drag. Left armed, so
    // switching tabs back and dragging still does what the user asked for.
    if (!current || pickedDoc !== current.docId) return;
    disarmFieldPlacement();
    useSceneStore.getState().setActiveTool("select");
    void place(current, page, rect);
  });
}

/**
 * Place `type` on the next rectangle dragged on `docId`'s sheet.
 *
 * The caller still activates the `formfield` tool — this owns WHAT is placed,
 * the scene store owns what the pointer is doing.
 */
export function armFieldPlacement(docId: string, type: FormFieldType): void {
  // ⚠ Teardown prevents duplicate listeners; mutual disarm keeps formfield and
  // signPlacement from firing on the same drag.
  disarmFieldPlacement();
  disarmSignPlacement();
  armed = { kind: "field", docId, type };
  listenPicked();
}

/** Place an additional radio button option belonging to `fieldName` on the next drag. */
export function armRadioOptionPlacement(docId: string, fieldName: string): void {
  disarmFieldPlacement();
  disarmSignPlacement();
  armed = { kind: "radioOption", docId, fieldName };
  listenPicked();
}

async function place(
  target: ArmedTarget,
  page: number,
  rect: { minX: number; minY: number; maxX: number; maxY: number },
): Promise<void> {
  const { docId } = target;
  const eventType: FormFieldType = target.kind === "field" ? target.type : "radio";
  const fail = (error: string) => bus.emit("forms:fieldPlaced", { docId, page, type: eventType, error });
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
  const hasModel = usePageModelStore.getState().countOf(docId) > 0;
  const entry = hasModel ? resolvePageEntry(docId, page) : undefined;
  if (hasModel && (!entry || entry.blank || entry.source !== SELF_SOURCE)) {
    return fail("Form fields can only be placed on original PDF pages — save the document first.");
  }
  const srcPage = entry?.sourceIndex ?? page;
  try {
    // ⚠ `addFormField` / `addRadioOption` refuse on a signed document (§H6).
    const box = {
      page: srcPage,
      x: Math.min(rect.minX, rect.maxX),
      y: Math.min(rect.minY, rect.maxY),
      width,
      height,
    };
    const r =
      target.kind === "field"
        ? await addFormField(rt.pdfBytes.slice(0), { type: target.type, ...box })
        : await addRadioOption(rt.pdfBytes.slice(0), target.fieldName, box);
    const label = target.kind === "field" ? (r as { name: string }).name : `${target.fieldName} (${(r as { optionName: string }).optionName})`;
    const bytes = r.bytes.buffer.slice(
      r.bytes.byteOffset,
      r.bytes.byteOffset + r.bytes.byteLength,
    ) as ArrayBuffer;
    // ⚠ ONE refresh path — this emits `document:bytesChanged`, which is what
    // both panels re-read on. A panel that also refreshed itself would read the
    // document twice for one change.
    await replaceDocumentBytes(docId, bytes);
    bus.emit("forms:fieldPlaced", { docId, page, type: eventType, name: label });
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}
