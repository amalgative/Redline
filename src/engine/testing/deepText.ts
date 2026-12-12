import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";

/**
 * **Every scrap of text in a PDF's bytes** — the raw file, the DECODED contents
 * of every stream, and the serialised form of every other indirect object,
 * whether or not anything still references it.
 *
 * ⚠⚠ **This is the instrument §179 turns on, and the ONLY one that can see an
 * ORPHAN.** pdf.js reads the LIVE `/Contents` and the LIVE `/Annots`, so a
 * redaction that replaces a page's content stream while leaving the original
 * object in the file extracts perfectly clean — with every removed word still in
 * the file, one decompression away. A plain byte search cannot see it either,
 * because a real producer's streams are Flate-compressed.
 *
 * ## ⚠⚠⚠ WHY IT WALKS DICTIONARIES, AND WHAT THAT COST TO FIND
 *
 * It used to walk **streams only**, reaching a DICTIONARY solely through the raw
 * byte scan of the file — which works only while the file is saved
 * uncompressed. Measured 2026-09-01: with `useObjectStreams: true`, pdf-lib packs
 * non-stream objects into a compressed `/ObjStm` **and expands it on load**, so
 * the packed dictionary is absent from the raw bytes AND absent from the
 * enumeration. **Both halves of the instrument lost it in the same move**, and an
 * orphaned annotation carrying its words in `/Contents` read as clean.
 *
 * ⚠ That made `applyRedactions.ts`'s `useObjectStreams: false` load-bearing for a
 * reason nobody had written down. **Walking dictionaries removes the
 * dependency**: the orphan is now found whether or not the file is packed.
 *
 * ⚠ It was NARROW — real producers give an annotation an appearance stream that
 * paints the same words, and an appearance stream is a stream and is never
 * packed — so this is defence in depth rather than a live defect. The case it
 * closes is the DICT-ONLY orphan: text in `/Contents` or `/RC` with no stream
 * anywhere carrying it.
 *
 * ## ⚠ WHAT IT STILL CANNOT SEE, STATED SO NOBODY INFERS OTHERWISE
 *
 * Objects are serialised as **PDF syntax**, so a string is whatever the file
 * says it is. **Text written as UTF-16BE (a leading `þÿ` BOM) will not match a
 * plain ASCII search**, exactly as it does not in the raw byte scan. This
 * answers "are these bytes present"; it is not a text extractor.
 *
 * ⚠⚠ **ONE COPY, DELIBERATELY.** There were two — `applyRedactions.fixture` and
 * `formFixture` — identical but for whitespace, which is rule 47 waiting to
 * happen: strengthening one and not the other leaves the second silently blind.
 */
export interface DeepText {
  /** Everything, joined — search this. */
  text: string;
  /** Stream objects decoded. */
  streams: number;
  /** Non-stream indirect objects serialised. */
  objects: number;
}

export async function deepScan(bytes: Uint8Array): Promise<DeepText> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const parts: string[] = [Buffer.from(bytes).toString("latin1")];
  let streams = 0;
  let objects = 0;

  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      streams++;
      try {
        parts.push(Buffer.from(decodePDFRawStream(obj).decode()).toString("latin1"));
      } catch {
        /* an undecodable stream cannot be searched; it is still counted, so the
           floor below cannot be satisfied by failures alone */
      }
      continue;
    }
    /* ⚠ The half added 2026-09-01. `toString()` serialises the whole subtree —
       nested dicts, arrays and strings — which is what makes a dereferenced
       annotation's `/Contents` visible without the raw scan. */
    objects++;
    parts.push(obj.toString());
  }

  /*
   * ⚠⚠ TWO FLOORS, ONE PER HALF, AND THAT IS THE POINT. A single floor over the
   * total would be satisfied by either half alone — so the day the dictionary
   * walk breaks, a document full of streams would keep the check green and the
   * instrument would go quietly back to being stream-only.
   */
  if (streams === 0) {
    throw new Error("deepScan: no stream objects found — this instrument is measuring nothing");
  }
  if (objects === 0) {
    throw new Error(
      "deepScan: no non-stream objects found — the dictionary half is measuring nothing, and a " +
        "dict-only orphan would read as clean",
    );
  }
  return { text: parts.join("\n"), streams, objects };
}

/** {@link deepScan}'s text alone, for callers that only search it. */
export async function deepText(bytes: Uint8Array): Promise<string> {
  return (await deepScan(bytes)).text;
}
