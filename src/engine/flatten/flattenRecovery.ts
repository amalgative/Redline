import { PDFArray, PDFContentStream, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { readAttachments } from "../attachments/attachments";
import { sweepOrphans, transitiveClosure } from "../documents/objectGraph";
import { detachAttachmentEntries } from "../export/pdf/payload";
import type { Markup } from "../scene/markup";

/** Embedded JSON filename holding markups flattened with recovery enabled (§297). */
export const FLATTEN_RECOVERY_ATTACHMENT = "amalgative-flatten-recovery.json";

/** Content stream dictionary boolean marker tagging recoverable flattened streams. */
export const FLATTENED_STREAM_KEY = "AmalgativeFlattened";

interface FlattenRecoveryEnvelope {
  version: number;
  markups: Markup[];
}

function isFlattenedContentStream(doc: PDFDocument, ref: unknown): boolean {
  const obj = doc.context.lookup(ref as never);
  if (obj instanceof PDFRawStream || obj instanceof PDFContentStream) {
    return Boolean(obj.dict?.get(PDFName.of(FLATTENED_STREAM_KEY)));
  }
  return false;
}

/**
 * Read persisted flatten-recovery metadata embedded in `bytes`, if present.
 * Returns null for normal PDFs or permanently flattened PDFs.
 */
export async function readFlattenRecovery(
  bytes: ArrayBuffer,
): Promise<{ markups: Markup[]; count: number } | null> {
  const found = (await readAttachments(bytes)).find((a) => a.name === FLATTEN_RECOVERY_ATTACHMENT);
  if (!found) return null;
  try {
    const raw = JSON.parse(new TextDecoder().decode(found.bytes)) as Partial<FlattenRecoveryEnvelope>;
    if (!Array.isArray(raw?.markups) || raw.markups.length === 0) return null;
    return { markups: raw.markups, count: raw.markups.length };
  } catch {
    return null;
  }
}

/**
 * Persist recoverable flattened markups inside `doc`, replacing any prior
 * flatten-recovery attachment cleanly.
 */
export async function attachFlattenRecovery(doc: PDFDocument, markups: readonly Markup[]): Promise<void> {
  const detached = detachAttachmentEntries(doc, FLATTEN_RECOVERY_ATTACHMENT);
  if (markups.length > 0) {
    const body: FlattenRecoveryEnvelope = { version: 1, markups: [...markups] };
    await doc.attach(new TextEncoder().encode(JSON.stringify(body)), FLATTEN_RECOVERY_ATTACHMENT, {
      mimeType: "application/json",
      description: "Amalgative Redline flatten recovery metadata",
    });
  }
  if (detached.length) {
    sweepOrphans(doc, transitiveClosure(doc, detached));
  }
}

/**
 * Remove persisted flatten-recovery metadata and untag flattened streams
 * (used when a user commits an irreversible flatten with recovery turned off).
 */
export function stripFlattenRecovery(doc: PDFDocument): void {
  const detached = detachAttachmentEntries(doc, FLATTEN_RECOVERY_ATTACHMENT);
  const tagKey = PDFName.of(FLATTENED_STREAM_KEY);
  for (const page of doc.getPages()) {
    const contents = page.node.get(PDFName.of("Contents"));
    const refs =
      contents instanceof PDFArray
        ? contents.asArray()
        : contents
          ? [contents]
          : [];
    for (const ref of refs) {
      const obj = doc.context.lookup(ref as never);
      if (obj instanceof PDFRawStream || obj instanceof PDFContentStream) {
        obj.dict?.delete(tagKey);
      }
    }
  }
  if (detached.length) {
    sweepOrphans(doc, transitiveClosure(doc, detached));
  }
}

/**
 * Restore editable markups from a recoverable flattened PDF by stripping all
 * tagged `/AmalgativeFlattened` content streams and the recovery attachment.
 */
export async function unflattenPdfBytes(
  bytes: ArrayBuffer,
): Promise<{ bytes: Uint8Array; markups: Markup[] } | null> {
  const rec = await readFlattenRecovery(bytes);
  if (!rec) return null;

  const doc = await PDFDocument.load(bytes);
  const removedStreams: unknown[] = [];

  for (const page of doc.getPages()) {
    const contents = page.node.get(PDFName.of("Contents"));
    if (!contents) continue;
    const looked = doc.context.lookup(contents);
    if (looked instanceof PDFArray) {
      const keep: unknown[] = [];
      let changed = false;
      for (const ref of looked.asArray()) {
        if (isFlattenedContentStream(doc, ref)) {
          removedStreams.push(ref);
          changed = true;
        } else {
          keep.push(ref);
        }
      }
      if (changed) {
        if (keep.length > 0) page.node.set(PDFName.of("Contents"), doc.context.obj(keep as never));
        else page.node.delete(PDFName.of("Contents"));
      }
    } else if (isFlattenedContentStream(doc, contents)) {
      removedStreams.push(contents);
      page.node.delete(PDFName.of("Contents"));
    }
  }

  const detached = detachAttachmentEntries(doc, FLATTEN_RECOVERY_ATTACHMENT);
  const sweepTargets = [...detached, ...removedStreams];
  if (sweepTargets.length) {
    sweepOrphans(doc, transitiveClosure(doc, sweepTargets));
  }
  return { bytes: await doc.save(), markups: rec.markups };
}
