import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";
import { readAttachments } from "../../attachments/attachments";
import { sweepOrphans, transitiveClosure } from "../../documents/objectGraph";
import {
  EMPTY_CALIBRATION,
  MARKUPS_ATTACHMENT,
  MARKUPS_FORMAT_VERSION,
  parseMarkupsPayload,
  type MarkupsPayload,
} from "./payloadData";

export {
  EMPTY_CALIBRATION,
  MARKUPS_ATTACHMENT,
  MARKUPS_FORMAT_VERSION,
  parseMarkupsPayload,
  type MarkupsPayload,
};

/**
 * Read the editable payload back out of PDF bytes — the inverse of
 * `attachPayload`, for callers that have a FILE and no store.
 *
 * ⚠⚠ Defect 31's Split half needs this and Extract does not: Extract runs inside
 * the app, where the six stores hold the live document, while a batch Split runs
 * on bytes that were never opened. Without a reader, "carry the page-indexed data
 * onto each part" has nothing to carry.
 *
 * ⚠ Goes through `readAttachments`, not a second name-tree walk. `attachments.ts`
 * already handles the two places a file spec can hide (page annotations and the
 * document name tree) and the escaped-NUL dedupe key; a private copy here is how
 * two readers come to disagree about the same file.
 *
 * Returns `null` for a file with no payload — the ordinary case for any PDF this
 * app did not write, and not an error.
 */
export async function readMarkupsPayload(bytes: Uint8Array): Promise<MarkupsPayload | null> {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const found = (await readAttachments(buf)).find((a) => a.name === MARKUPS_ATTACHMENT);
  if (!found) return null;
  try {
    return parseMarkupsPayload(JSON.parse(new TextDecoder().decode(found.bytes)));
  } catch {
    // ⚠ A payload we cannot parse is answered as "none", the same as absent.
    // Throwing here would fail a whole batch over one file's damaged attachment.
    return null;
  }
}

/** Embed the editable markup payload (v2 envelope) as a PDF attachment. */
/**
 * Unlink every `/EmbeddedFiles` entry with this name, returning what was
 * detached so the caller can sweep it.
 *
 * ⚠ Only the flat `/Names` array pdf-lib itself writes is walked. A file whose
 * name tree has intermediate `/Kids` nodes is left alone rather than half-
 * rewritten — the entry then survives and the duplicate returns, which is a
 * visible bug rather than a corrupted tree. `attachments.ts`'s `deleteAttachment`
 * has the full recursive walk for the case where that matters.
 */
function detachPayloadEntries(doc: PDFDocument): unknown[] {
  const detached: unknown[] = [];
  const names = doc.context.lookup(doc.catalog.get(PDFName.of("Names")));
  if (!(names instanceof PDFDict)) return detached;
  const ef = doc.context.lookup(names.get(PDFName.of("EmbeddedFiles")));
  if (!(ef instanceof PDFDict)) return detached;
  const arr = doc.context.lookup(ef.get(PDFName.of("Names")));
  if (!(arr instanceof PDFArray)) return detached;

  const keep: unknown[] = [];
  for (let i = 0; i + 1 < arr.size(); i += 2) {
    const key = arr.get(i);
    const spec = arr.get(i + 1);
    // ⚠ The key is a PDF string and is usually HEX (`<FEFF…>`) — comparing its
    // `toString()` never matches the plain name, which reads as "no duplicate
    // found" and leaves the bug in place.
    const text =
      key instanceof PDFHexString || key instanceof PDFString ? key.decodeText() : String(key);
    if (text === MARKUPS_ATTACHMENT) detached.push(spec);
    else keep.push(key, spec);
  }
  if (!detached.length) return detached;
  if (keep.length) ef.set(PDFName.of("Names"), doc.context.obj(keep as never));
  else names.delete(PDFName.of("EmbeddedFiles"));

  /**
   * ⚠⚠ **AND OUT OF `/AF`, OR THE SWEEP CANNOT COLLECT IT.** A filespec an
   * associated-files array still names is REACHABLE, so `sweepOrphans` correctly
   * refuses to remove it and the superseded payload stays in the file — with
   * `/AF` then growing by one per save, which is the same accumulation moved one
   * dictionary along. `attachments.ts`'s `deleteAttachment` records this exact
   * trap; measured here as `catalog /AF entries=2` after a single re-save while
   * the name tree correctly held one.
   */
  const ours = new Set(detached.map((d) => String(d)));
  for (const holder of [doc.catalog, ...doc.getPages().map((pg) => pg.node)]) {
    const afRaw = holder.get(PDFName.of("AF"));
    const af = afRaw ? doc.context.lookup(afRaw) : undefined;
    if (!(af instanceof PDFArray)) continue;
    const kept = af.asArray().filter((sp) => !ours.has(String(sp)));
    if (kept.length === af.size()) continue;
    // An empty `/AF` claims the document has associated files when it has none.
    if (kept.length) holder.set(PDFName.of("AF"), doc.context.obj(kept as never));
    else holder.delete(PDFName.of("AF"));
  }
  return detached;
}

/**
 * Write the editable-markup payload, REPLACING any copy already in the file.
 *
 * ⚠⚠⚠ **THIS USED TO APPEND, AND ON EVERY EXPORT.** `doc.attach()` pushes a new
 * entry; nothing removed the old one. Re-exporting a file this app had already
 * produced left **two `/EmbeddedFiles` entries with the identical key** — three
 * after the next save, one more each time. Measured 2026-09-07: 1 re-export → 2
 * raw entries, 2 re-exports → 3.
 *
 * ⚠⚠ **Two entries with the same key in a name tree is MALFORMED**, so which one
 * a reader returns is undefined by the spec. Ours returned the OLDEST — so a
 * re-export carrying a NEW watermark config wrote it into an entry nobody reads:
 * *the mark was drawn into the page and not recorded, which is a watermark the
 * app can no longer remove.* That contradicts this feature's own rule that a
 * stamp is CONFIGURATION and not baked content.
 *
 * ⚠ It hid behind a convenient result: reading the payload back after a
 * re-export returned the original markups, which looks like preservation. It was
 * the old entry winning, and the reader in `attachments.ts` DEDUPES by name, so
 * the instrument most likely to be reached for reports one attachment either
 * way. `wordlistCompleteness`-style, the guard for this counts RAW entries.
 *
 * ⚠ Existing files keep their accumulated duplicates until their next write,
 * which cleans them naturally. There is no migration and that is deliberate:
 * rewriting every file this app has produced is a separate decision.
 */
export async function attachPayload(doc: PDFDocument, p: MarkupsPayload): Promise<void> {
  const detached = detachPayloadEntries(doc);
  const payload: MarkupsPayload & { version: number } = { version: MARKUPS_FORMAT_VERSION, ...p };
  await doc.attach(new TextEncoder().encode(JSON.stringify(payload)), MARKUPS_ATTACHMENT, {
    mimeType: "application/json",
    description: "Amalgative editable markups",
  });
  /**
   * ⚠ Unlinking is not removing — pdf-lib's `save()` writes every indirect
   * object in the context, referenced or not, so the superseded filespec and its
   * stream would stay in the file and the byte cost would accumulate exactly as
   * the duplicate entries did. Swept the same way the outline rewrite above
   * sweeps its old tree.
   * ⚠ AFTER the attach, so the new entry is reachable and cannot be collected.
   */
  if (detached.length) sweepOrphans(doc, transitiveClosure(doc, detached));
}
