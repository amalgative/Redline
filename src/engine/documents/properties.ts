import { PDFDict, PDFDocument, PDFName } from "pdf-lib";

/**
 * Document Properties (Feature_list.md §237, §1123-1124).
 *
 * §1124: "The File Properties section shows several standard metadata fields for
 * the current PDF. These fields can be edited." §237 adds that the dialog also
 * reports "security settings".
 *
 * The editable half is the PDF's Info dictionary; the security half is READ-ONLY
 * here and says so, because reporting an encryption state we cannot change is
 * useful, while a control that pretends to change it would not be.
 */

/** The fields §1124 calls standard, plus the two dates every viewer shows. */
export interface DocumentProperties {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  /** Read-only: the application that produced the original file. */
  creator: string;
  /** Read-only: the library that wrote the bytes. */
  producer: string;
  /** ISO strings, or "" when the file records none. */
  created: string;
  modified: string;
}

/** What §237 calls "security settings" — reported, never edited here. */
export interface DocumentSecurity {
  encrypted: boolean;
  /**
   * The `/Encrypt` `/Filter` name, verbatim, or null when unencrypted.
   *
   * ⚠⚠ **`encrypted` alone cannot tell a password from a rights-management
   * system, and §H11.3 requires Document Properties to distinguish them — "one
   * line each, neither claiming more than it knows".** They are wildly
   * different situations: one is a password away from opening, the other cannot
   * be opened by this application at all.
   */
  handler: string | null;
  /** True only for `/Standard` — the handler §H7 can open with a password. */
  standardHandler: boolean;
  pageCount: number;
  /** Bytes of the file as it currently stands. */
  size: number;
}

export const EMPTY_PROPERTIES: DocumentProperties = {
  title: "", author: "", subject: "", keywords: "",
  creator: "", producer: "", created: "", modified: "",
};

const iso = (d: Date | undefined): string => {
  if (!d || Number.isNaN(d.getTime())) return "";
  return d.toISOString();
};

/**
 * Read a document's properties.
 *
 * ⚠ Every getter is wrapped. pdf-lib throws on a malformed Info entry rather
 * than returning undefined, and one bad date in a consultant's file would
 * otherwise take the whole dialog down instead of showing the seven fields that
 * parsed cleanly.
 */
export async function readProperties(
  bytes: ArrayBuffer,
): Promise<{ props: DocumentProperties; security: DocumentSecurity }> {
  /**
   * ⚠⚠ **`ignoreEncryption` here is INSPECTION ONLY, and without it this
   * function could never report an encrypted file at all.** pdf-lib throws on
   * an encrypted document unless told not to, so `security.encrypted` was
   * unreachable except when false — Document Properties has never once been
   * able to say "Encrypted: yes". Found building §H11.3, which requires this
   * panel to tell a password handler from a rights-management one, and cannot
   * while the read throws.
   *
   * ⚠⚠ **Nothing is ever written from this document, and that is the whole
   * safety argument.** `encryption.ts` states the rule: `ignoreEncryption` loads
   * with every content stream STILL ENCRYPTED, so anything saved from it is a
   * plausible-looking corrupt file. `writeProperties` below therefore does NOT
   * pass it and still refuses an encrypted file — do not "make them
   * consistent".
   */
  const doc = await PDFDocument.load(bytes, {
    ignoreEncryption: true,
    updateMetadata: false,
    throwOnInvalidObject: false,
  });
  const get = <T>(fn: () => T, fallback: T): T => {
    try {
      return fn() ?? fallback;
    } catch {
      return fallback;
    }
  };
  return {
    props: {
      title: get(() => doc.getTitle(), "") || "",
      author: get(() => doc.getAuthor(), "") || "",
      subject: get(() => doc.getSubject(), "") || "",
      keywords: get(() => doc.getKeywords(), "") || "",
      creator: get(() => doc.getCreator(), "") || "",
      producer: get(() => doc.getProducer(), "") || "",
      created: iso(get(() => doc.getCreationDate(), undefined)),
      modified: iso(get(() => doc.getModificationDate(), undefined)),
    },
    security: {
      encrypted: doc.isEncrypted,
      // ⚠ Read from the document already loaded here rather than through
      // `securityHandlerOf`, which would parse the same bytes a second time.
      ...handlerOf(doc),
      pageCount: doc.getPageCount(),
      size: bytes.byteLength,
    },
  };
}

/** Which fields §1124 lets a user edit. Creator, Producer and the dates are the
 *  file's own record of how it was made, and rewriting them would be a lie. */
export type EditableField = "title" | "author" | "subject" | "keywords";
export const EDITABLE_FIELDS: EditableField[] = ["title", "author", "subject", "keywords"];

/**
 * Write the editable fields back, returning new bytes.
 *
 * ⚠ **The modification date is set, and the creation date is not.** Editing the
 * title changes the file, which is what `/ModDate` means; overwriting
 * `/CreationDate` would erase when the drawing was actually issued — a fact the
 * file is the only record of.
 *
 * ⚠ An empty string CLEARS the field rather than being skipped. "Remove the
 * author" is a thing a user does before sending a set out, and a writer that
 * ignored blanks would silently refuse it.
 */
export async function writeProperties(
  bytes: ArrayBuffer,
  props: Pick<DocumentProperties, EditableField>,
): Promise<Uint8Array> {
  // ⚠⚠ NO `ignoreEncryption` — see `readProperties`. This one SAVES, and saving
  // a document loaded that way produces a file of plausible size whose pages
  // are noise. An encrypted file must fail here, loudly.
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  doc.setTitle(props.title ?? "");
  doc.setAuthor(props.author ?? "");
  doc.setSubject(props.subject ?? "");
  doc.setKeywords((props.keywords ?? "").split(/[,;]\s*/).filter(Boolean));
  doc.setModificationDate(new Date());
  return doc.save();
}

/**
 * The security handler's name, off an already-loaded document.
 *
 * ⚠ Mirrors `encryption.securityHandlerOf`, which does the same read from raw
 * bytes for the paths that have not loaded the document yet. Two readers of one
 * dictionary rather than one shared one, because the alternative is parsing a
 * 60 MB file twice on every Properties open — but they must agree, so both
 * treat an unreadable `/Encrypt` as NON-standard and a test pins the pair.
 */
function handlerOf(doc: PDFDocument): { handler: string | null; standardHandler: boolean } {
  if (!doc.isEncrypted) return { handler: null, standardHandler: false };
  try {
    const enc = doc.context.lookup(doc.context.trailerInfo.Encrypt);
    const raw = enc instanceof PDFDict ? enc.get(PDFName.of("Filter")) : undefined;
    const handler = raw ? String(raw).replace(/^\//, "") : null;
    return { handler, standardHandler: handler === "Standard" };
  } catch {
    return { handler: null, standardHandler: false };
  }
}

/** Human file size for the security block. */
export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** A date as a person reads it, or "—" when the file records none. */
export function formatDate(isoString: string): string {
  if (!isoString) return "—";
  const d = new Date(isoString);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}
