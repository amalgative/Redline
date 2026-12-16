import { PDFDocument, PDFDict, PDFName, PDFArray, PDFString, PDFHexString, PDFNumber } from "pdf-lib";
import { parsePdfDate } from "../pdfDate";
import { verifySignatures, type CryptoFindings } from "../../ipc/commands";

/**
 * §H6 Phase 1 — reading what a document's signatures DECLARE.
 *
 * ⚠⚠ **THIS DOES NOT VERIFY ANY SIGNATURE, AND MUST NEVER CLAIM TO.** Verifying
 * a signature means extracting the PKCS#7 from `/Contents`, hashing the two
 * `/ByteRange` spans and validating a certificate chain — §H6.2's Rust path,
 * which does not exist. §H6.4 puts the rule plainly: *"Claiming a good
 * signature is bad is the worst error this subsystem can make."* So everything
 * here is structural, and anything that would need cryptography reports
 * `unsupported` with a reason that says so.
 *
 * ⚠ What CAN be established without crypto is more than it sounds:
 * - who the signer says they are, and when they say they signed (`/Name`, `/M`)
 * - whether the document was **changed after signing** — `/ByteRange` names the
 *   bytes the signature covers, so bytes past its end are, by construction, a
 *   later incremental update. That is §H6.4's `modified-after`, and it is a
 *   fact about the file rather than an opinion about a key.
 * - whether we could verify it at all, from `/SubFilter`.
 *
 * ⚠ A signature FIELD is not a signature (`ROADMAP.md`: the FHES set carries
 * twelve signature widgets). Unsigned fields are returned too, flagged, because
 * "this document is waiting for three signatures" is the other half of the
 * question the panel is asked.
 */

/** §H6.3 — the `/DocMDP` permission level a certifying signature asserts. */
export type DocMdpLevel = "no-changes" | "form-fill" | "form-fill-and-annotate";

/**
 * §H6.4's model, verbatim.
 *
 * ⚠ The four verdicts a user cares about must stay DISTINCT (§H6.3): collapsing
 * "I don't trust this CA" into "invalid" is what makes signature UIs useless.
 * Nothing in this module can currently produce `valid`, `invalid-digest`,
 * `untrusted-issuer`, `expired` or `revoked` — they are declared here because
 * the panel is built against the whole model, not against today's subset.
 */
export type SignatureStatus =
  | { state: "valid"; signer: string; signedAt: number; certifies?: DocMdpLevel }
  | { state: "invalid-digest" }
  /**
   * ⚠⚠ **ADDED 2026-09-09 WHEN VERIFICATION LANDED, BECAUSE THE UNION COULD NOT
   * SAY IT.** The digest can match while the signature does not verify: the
   * bytes are the ones that were signed, and the key in the certificate did not
   * make the signature. Reporting that as `invalid-digest` would tell a reader
   * their document was edited when it was not.
   *
   * ▶ Two different failures, two different sentences: `invalid-digest` means
   * *the document changed*, this means *the signature is not the signer's*.
   */
  | { state: "invalid-signature"; signer: string }
  | { state: "modified-after"; revision: number }
  | { state: "untrusted-issuer"; signer: string; chain: string[] }
  | { state: "expired" | "revoked"; signer: string; at: number }
  | { state: "unsupported"; reason: string };

export interface SignatureInfo {
  /** Fully-qualified field name, as `form.listFields` reports it. */
  fieldName: string;
  /** Zero-based page the widget sits on, or null if it is not on one. */
  page: number | null;
  /**
   * The widget's `/Rect`, `[x0, y0, x1, y1]` in PDF points — **Y-up, in the
   * page's own space** — when it has one.
   *
   * ⚠ Carried so a caller can say WHERE the signature goes without re-reading
   * the file. `spec_hard.md` §H6b's DocuSign send uses these as the tab
   * positions: *"place the field where the signature belongs, then send"*.
   * ⚠⚠ It is the widget's rect as written, NOT relative to the CropBox — the
   * flip to a top-left origin needs the CropBox and happens at the boundary
   * that needs it, once (`docusign/envelope.rs`).
   */
  rect?: [number, number, number, number];
  /** `/V` present — i.e. an actual signature dictionary, not an empty widget. */
  signed: boolean;
  /**
   * `/Ff` bit 2 — this field must be signed before the form is complete.
   *
   * ⚠ Reported so the panel can SHOW and TOGGLE it. "Which of these three
   * blocks actually has to be signed" is a question about an unexecuted
   * document, and it is answerable without any cryptography at all.
   */
  required: boolean;
  /** `/Name` — what the signer CLAIMS. Unverified by definition. */
  signer?: string;
  /** `/M`, epoch ms. */
  signedAt?: number;
  reason?: string;
  location?: string;
  contactInfo?: string;
  /** `/SubFilter`, e.g. `adbe.pkcs7.detached`. */
  subFilter?: string;
  /** Present when this signature CERTIFIES the document (`/DocMDP`). */
  certifies?: DocMdpLevel;
  /** `/ByteRange`, as written. */
  byteRange?: [number, number, number, number];
  /** Bytes in the file after the end of the covered range. 0 = covers the file. */
  bytesAfter?: number;
  status: SignatureStatus;
  /**
   * What the cryptographic check established, when it ran.
   *
   * ⚠ Carried so a caller can RECOMPUTE the status with a later answer — a
   * revocation check arrives after this read, and the ordering that turns
   * findings into one sentence lives in `verdict()` and must not be reproduced
   * anywhere else.
   */
  crypto?: CryptoFindings;
}

/**
 * `/SubFilter` values a real verifier would be expected to handle.
 *
 * ⚠⚠ **A MISSING ENTRY CHANGES THE WORDING, NEVER THE VERDICT** — and that is
 * the property worth knowing before anyone edits this list. Both branches at
 * the use site return `state: "unsupported"`; the set only decides whether the
 * reason names the format or says this build could not check it. No
 * signature can be reported as valid, or as invalid, because of what is in here.
 *
 * ⚠ Audited 2026-08-04 as part of a sweep of this repo's allow-lists, most of
 * which turned out to carry a claim that was wrong or unverifiable. This one is
 * accurate against ISO 32000's set and, more importantly, cannot do harm if it
 * ever stops being — which is why it needs no guard while the others did.
 */
const KNOWN_SUBFILTERS = new Set([
  "adbe.pkcs7.detached",
  "adbe.pkcs7.sha1",
  "adbe.x509.rsa_sha1",
  "ETSI.CAdES.detached",
  "ETSI.RFC3161",
]);

const str = (v: unknown): string | undefined => {
  if (v instanceof PDFString || v instanceof PDFHexString) return v.decodeText();
  return undefined;
};

/**
 * ⚠ Re-exported, not defined here. This function used to live in this file and
 * was the ONLY correct copy of three — see `../pdfDate.ts` for what the other
 * two cost. Kept exported because `signatures.test.ts` and callers name it here.
 */
export { parsePdfDate };
export type { CryptoFindings };


function docMdpOf(sig: PDFDict): DocMdpLevel | undefined {
  const refs = sig.lookup(PDFName.of("Reference"));
  if (!(refs instanceof PDFArray)) return undefined;
  for (let i = 0; i < refs.size(); i++) {
    const r = refs.lookup(i);
    if (!(r instanceof PDFDict)) continue;
    if (String(r.lookup(PDFName.of("TransformMethod"))) !== "/DocMDP") continue;
    const params = r.lookup(PDFName.of("TransformParams"));
    const p = params instanceof PDFDict ? params.lookup(PDFName.of("P")) : undefined;
    const n = p instanceof PDFNumber ? p.asNumber() : 2;
    return n === 1 ? "no-changes" : n === 3 ? "form-fill-and-annotate" : "form-fill";
  }
  return undefined;
}

/** Fully-qualified name, walking `/Parent` exactly as `formValues` does. */
function fieldNameOf(w: PDFDict): string {
  const parts: string[] = [];
  let cur: PDFDict | undefined = w;
  const seen = new Set<PDFDict>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const t = str(cur.lookup(PDFName.of("T")));
    if (t) parts.unshift(t);
    const p: unknown = cur.lookup(PDFName.of("Parent"));
    cur = p instanceof PDFDict ? p : undefined;
  }
  return parts.join(".");
}

export interface SignatureWidget {
  fieldName: string;
  page: number;
  rect?: [number, number, number, number];
  signed: boolean;
  required: boolean;
}

/**
 * Fast, pure-JS widget scan of `/FT /Sig` annotations across all pages.
 * Does NOT run cryptographic verification — intended for viewport overlays
 * and signature-count badges without triggering Rust `pdf_verify`.
 */
export async function readSignatureWidgets(pdf: ArrayBuffer): Promise<SignatureWidget[]> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const out: SignatureWidget[] = [];
  const pages = doc.getPages();
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const annots = pages[pageIndex].node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const w = annots.lookup(i);
      if (!(w instanceof PDFDict)) continue;
      const parent = w.lookup(PDFName.of("Parent"));
      const ft = w.lookup(PDFName.of("FT")) ?? (parent instanceof PDFDict ? parent.lookup(PDFName.of("FT")) : undefined);
      if (String(ft) !== "/Sig") continue;
      const holder = w.has(PDFName.of("V")) ? w : parent instanceof PDFDict ? parent : w;
      const name = fieldNameOf(w) || `(unnamed #${out.length + 1})`;
      const ffRaw =
        w.lookup(PDFName.of("Ff")) ?? (parent instanceof PDFDict ? parent.lookup(PDFName.of("Ff")) : undefined);
      const required = ffRaw instanceof PDFNumber ? (ffRaw.asNumber() & 2) !== 0 : false;
      const rectRaw = w.lookup(PDFName.of("Rect"));
      const rect: [number, number, number, number] | undefined =
        rectRaw instanceof PDFArray && rectRaw.size() === 4
          ? (Array.from({ length: 4 }, (_, k) => {
              const n = rectRaw.lookup(k);
              return n instanceof PDFNumber ? n.asNumber() : 0;
            }) as [number, number, number, number])
          : undefined;
      const v = holder.lookup(PDFName.of("V"));
      const signed = v instanceof PDFDict;
      out.push({ fieldName: name, page: pageIndex, ...(rect ? { rect } : {}), signed, required });
    }
  }
  return out;
}

export interface DocumentSecurityStoreSummary {
  certs: number;
  ocsps: number;
  crls: number;
  vri: number;
}

/**
 * Inspect whether the PDF carries an embedded `/Root /DSS` Document Security
 * Store (long-term validation material) and count its entries offline.
 */
export async function readDocumentSecurityStore(pdf: ArrayBuffer): Promise<DocumentSecurityStoreSummary | null> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const dss = doc.catalog.lookupMaybe(PDFName.of("DSS"), PDFDict);
  if (!dss) return null;
  const certs = dss.lookupMaybe(PDFName.of("Certs"), PDFArray)?.size() ?? 0;
  const ocsps = dss.lookupMaybe(PDFName.of("OCSPs"), PDFArray)?.size() ?? 0;
  const crls = dss.lookupMaybe(PDFName.of("CRLs"), PDFArray)?.size() ?? 0;
  const vri = dss.lookupMaybe(PDFName.of("VRI"), PDFDict)?.entries().length ?? 0;
  return { certs, ocsps, crls, vri };
}

/**
 * Every signature field in the document, signed or not.
 *
 * ⚠ Scans the PAGES rather than only `/AcroForm`, for the reason `formValues.ts`
 * records: a document whose catalog form is an empty dictionary can still carry
 * twelve real signatures hanging off the page annotations. "No catalog form" is
 * not "no signatures".
 */
export async function readSignatures(
  pdf: ArrayBuffer,
  /**
   * ⚠ Threaded through rather than read from the settings store, because this
   * is the ENGINE: it must be callable from a test, from the conductor and from
   * the panel without any of them standing a store up first.
   */
  trustSystemRoots = true,
): Promise<SignatureInfo[]> {
  const fileLength = pdf.byteLength;
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const out = new Map<string, SignatureInfo>();
  /*
   * ⚠⚠ **A FAILED CHECK LEAVES THE MAP EMPTY, AND EMPTY MEANS "NOT CHECKED".**
   * `verdict` turns an absent finding into `unsupported`, never into a bad
   * signature — §H6.4's named worst error is calling a good signature bad, and a
   * browser build or a Rust-side refusal must not be able to do it by accident.
   *
   * ⚠ One call for the whole document rather than one per field: the Rust side
   * parses the file once, and asking per field would re-parse it per signature.
   */
  const findings = new Map<string, CryptoFindings>();
  try {
    for (const f of await verifySignatures(pdf, trustSystemRoots)) findings.set(f.field, f);
  } catch {
    // Reported as "not checked" by every row, which is what it is.
  }
  const pages = doc.getPages();

  const rawSigned: Array<{
    name: string;
    pageIndex: number | null;
    rect?: [number, number, number, number];
    required: boolean;
    signer?: string;
    signedAt?: number;
    reason?: string;
    location?: string;
    contactInfo?: string;
    subFilter?: string;
    certifies?: DocMdpLevel;
    byteRange?: [number, number, number, number];
    bytesAfter?: number;
  }> = [];

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const annots = pages[pageIndex].node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const w = annots.lookup(i);
      if (!(w instanceof PDFDict)) continue;
      const parent = w.lookup(PDFName.of("Parent"));
      const ft = w.lookup(PDFName.of("FT")) ?? (parent instanceof PDFDict ? parent.lookup(PDFName.of("FT")) : undefined);
      if (String(ft) !== "/Sig") continue;

      const holder = w.has(PDFName.of("V")) ? w : parent instanceof PDFDict ? parent : w;
      const name = fieldNameOf(w) || `(unnamed #${out.size + rawSigned.length + 1})`;
      if (out.has(name) || rawSigned.some((s) => s.name === name)) continue;

      // ⚠ `/Ff` is inheritable, so a widget in a /Kids array carries it on the
      // parent field — the same walk `/FT` needs one block up.
      const ffRaw =
        w.lookup(PDFName.of("Ff")) ?? (parent instanceof PDFDict ? parent.lookup(PDFName.of("Ff")) : undefined);
      const required = ffRaw instanceof PDFNumber ? (ffRaw.asNumber() & 2) !== 0 : false;

      /*
       * ⚠ Read from the WIDGET, never the parent: a field with several widgets
       * has one rect per widget and the parent has none. This walk sees each
       * widget already, so the rect belongs to the row it is building.
       */
      const rectRaw = w.lookup(PDFName.of("Rect"));
      const rect: [number, number, number, number] | undefined =
        rectRaw instanceof PDFArray && rectRaw.size() === 4
          ? (Array.from({ length: 4 }, (_, k) => {
              const n = rectRaw.lookup(k);
              return n instanceof PDFNumber ? n.asNumber() : 0;
            }) as [number, number, number, number])
          : undefined;

      const v = holder.lookup(PDFName.of("V"));
      if (!(v instanceof PDFDict)) {
        out.set(name, {
          fieldName: name,
          page: pageIndex,
          ...(rect ? { rect } : {}),
          signed: false,
          required,
          status: { state: "unsupported", reason: "This field has not been signed yet." },
        });
        continue;
      }

      const brRaw = v.lookup(PDFName.of("ByteRange"));
      let byteRange: [number, number, number, number] | undefined;
      if (brRaw instanceof PDFArray && brRaw.size() === 4) {
        const n = [0, 1, 2, 3].map((k) => {
          const x = brRaw.lookup(k);
          return x instanceof PDFNumber ? x.asNumber() : NaN;
        });
        if (n.every(Number.isFinite)) byteRange = n as [number, number, number, number];
      }
      const coveredEnd = byteRange ? byteRange[2] + byteRange[3] : undefined;
      // ⚠ Trailing whitespace/newline after %%EOF is normal, so a few slack
      // bytes are not "a later revision". Anything larger genuinely is.
      const bytesAfter = coveredEnd === undefined ? undefined : Math.max(0, fileLength - coveredEnd);

      rawSigned.push({
        name,
        pageIndex,
        ...(rect ? { rect } : {}),
        required,
        signer: str(v.lookup(PDFName.of("Name"))),
        signedAt: parsePdfDate(str(v.lookup(PDFName.of("M")))),
        reason: str(v.lookup(PDFName.of("Reason"))),
        location: str(v.lookup(PDFName.of("Location"))),
        contactInfo: str(v.lookup(PDFName.of("ContactInfo"))),
        subFilter: String(v.lookup(PDFName.of("SubFilter")) ?? "").replace(/^\//, "") || undefined,
        certifies: docMdpOf(v),
        byteRange,
        bytesAfter,
      });
    }
  }

  // Incremental countersigning, timestamping, or /DSS LTV updates leave earlier
  // signatures ending before EOF while the latest signature/timestamp covers EOF.
  const hasCoveringTail = rawSigned.some(
    (s) => s.bytesAfter !== undefined && s.bytesAfter <= EOF_SLACK,
  );
  for (const s of rawSigned) {
    const followedBySignature =
      hasCoveringTail && s.bytesAfter !== undefined && s.bytesAfter > EOF_SLACK;
    const crypto = findings.get(s.name);
    out.set(s.name, {
      fieldName: s.name,
      page: s.pageIndex,
      ...(s.rect ? { rect: s.rect } : {}),
      signed: true,
      required: s.required,
      signer: s.signer,
      signedAt: s.signedAt,
      reason: s.reason,
      location: s.location,
      contactInfo: s.contactInfo,
      subFilter: s.subFilter,
      certifies: s.certifies,
      byteRange: s.byteRange,
      bytesAfter: s.bytesAfter,
      crypto,
      status: verdict({
        byteRange: s.byteRange,
        bytesAfter: s.bytesAfter,
        followedBySignature,
        subFilter: s.subFilter,
        signer: s.signer,
        signedAt: s.signedAt,
        certifies: s.certifies,
        crypto,
      }),
    });
  }
  return [...out.values()];
}

/** Slack after `%%EOF` that is formatting, not a revision. */
const EOF_SLACK = 32;

/**
 * The only verdicts reachable without cryptography.
 *
 * ⚠ Order matters, and this order is deliberate. `modified-after` is checked
 * BEFORE the "we cannot verify" fallback because it is the one adverse fact we
 * can actually prove — reporting a changed document as merely "unverified"
 * would bury the single thing a reader most needs to know.
 */
export function verdict(s: {
  byteRange?: [number, number, number, number];
  bytesAfter?: number;
  followedBySignature?: boolean;
  subFilter?: string;
  signer?: string;
  signedAt?: number;
  certifies?: DocMdpLevel;
  crypto?: CryptoFindings;
  /**
   * A revocation answer, when one has been asked for.
   *
   * ⚠⚠ Absent means NOBODY ASKED, which is not the same as "not revoked" — and
   * neither is `unknown`. Only `revoked` changes the verdict here; the other two
   * leave it alone and the panel says separately what was established.
   */
  revocation?: { status: "good" | "revoked" | "unknown"; revokedAt: number | null };
}): SignatureStatus {
  if (!s.byteRange) {
    return { state: "unsupported", reason: "The signature has no /ByteRange, so what it covers cannot be established." };
  }
  if (!s.followedBySignature && s.bytesAfter !== undefined && s.bytesAfter > EOF_SLACK) {
    // revision 1 = the document as this signature covered it.
    return { state: "modified-after", revision: 1 };
  }
  if (s.subFilter && !KNOWN_SUBFILTERS.has(s.subFilter)) {
    return { state: "unsupported", reason: `Signature format ${s.subFilter} is not one this build can read.` };
  }
  /*
   * ⚠⚠ NO FINDINGS = NO VERDICT. In a browser build, or when the Rust side
   * refused, we are back to what the bytes alone say — and that is "we did not
   * check", never "invalid". §H6.4's named worst error is the other wording.
   */
  if (!s.crypto) {
    return {
      state: "unsupported",
      reason: "This build could not check the signature cryptographically, so it is neither confirmed nor rejected.",
    };
  }
  const c = s.crypto;
  if (c.unsupported) return { state: "unsupported", reason: c.unsupported };
  /*
   * ⚠⚠⚠ **THE ORDER IS THE DESIGN.** Each step answers a different question and
   * the first adverse one wins, hardest fact first:
   *
   *   1. Did the DOCUMENT change?      → the reader's most urgent question
   *   2. Was the signature the SIGNER'S? → forgery, not editing
   *   3. Was the CERTIFICATE valid then? → a dated fact about the key
   *   4. Do we KNOW the signer?          → ⚠ NOT an adverse fact, and last
   *
   * ▶ Putting trust anywhere but last would render every self-signed identity —
   * the ordinary case — as though something were wrong with the signature.
   */
  if (!c.digestMatches) return { state: "invalid-digest" };
  if (!s.followedBySignature && !c.coversWholeDocument) return { state: "modified-after", revision: 1 };
  if (!c.signatureValid) return { state: "invalid-signature", signer: c.signer || (s.signer ?? "") };
  /*
   * ⚠⚠ **REVOKED RANKS ABOVE EXPIRED AND ABOVE IDENTITY, AND BELOW THE
   * DOCUMENT CHECKS.** A revoked certificate is a fact about the KEY: the
   * signature really was made by it and its owner has since disowned it. That
   * is worse news than an expiry (which is routine and often fine for a
   * signature made while valid) and worse than an unknown issuer (which is not
   * adverse at all) — but it is not evidence the document changed, so the two
   * checks above still come first.
   * ⚠ Only `revoked` acts. `unknown` deliberately does NOT downgrade anything:
   * failing to reach a responder is not evidence against a signature.
   */
  if (s.revocation?.status === "revoked") {
    return { state: "revoked", signer: c.signer, at: s.revocation.revokedAt ?? 0 };
  }
  if (c.expired || c.notYetValid) {
    return { state: "expired", signer: c.signer, at: s.signedAt ?? 0 };
  }
  if (!c.trusted) {
    // ⚠ The chain we can actually show is the issuer, and only that. Inventing a
    // path we did not build would be a claim about trust we cannot support.
    return { state: "untrusted-issuer", signer: c.signer, chain: c.selfSigned ? [] : [c.issuer] };
  }
  return { state: "valid", signer: c.signer, signedAt: s.signedAt ?? 0, ...(s.certifies ? { certifies: s.certifies } : {}) };
}
