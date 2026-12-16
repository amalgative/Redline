/**
 * Browser-native RFC 6960 OCSP, RFC 5280 CRL, and AIA `caIssuers` certificate
 * chain fetcher & verifier for Amalgative Redline Web.
 *
 * Uses only public endpoints (direct CORS or user-configured PKI CORS relay).
 * Cryptographic verification runs 100% locally via WebCrypto.
 */
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  decodePDFRawStream,
} from "pdf-lib";
import type { RevocationReport } from "../../ipc/commands";
import {
  asArrayBuffer,
  bytesEqual,
  bytesToHex,
  decodeDerTime,
  decodeOid,
  derNull,
  derOctetString,
  derOid,
  derSeq,
  parseDerNode,
  parseX509Cert,
  pemDecode,
  type DerNode,
  type ParsedX509,
} from "./webAsn1";
import { extractCmsCerts, verifySignatureWithCert } from "./webCms";
import { webTrustedCertDers } from "./webIdStore";
import { fieldNameOf } from "./webPdfSign";
import { pkiRelayEndpoint } from "./webPkiRelay";

const OID_SHA1 = "1.3.14.3.2.26";
const OID_SHA256 = "2.16.840.1.101.3.4.2.1";
const OID_OCSP_BASIC = "1.3.6.1.5.5.7.48.1.1";
const OID_EKU_OCSP_SIGNING = "1.3.6.1.5.5.7.3.9";
const OID_SIGNED_DATA = "1.2.840.113549.1.7.2";

const MAX_OCSP_BYTES = 512 * 1024;
const MAX_AIA_BYTES = 512 * 1024;
const MAX_CRL_BYTES = 5 * 1024 * 1024;
const MAX_AIA_HOPS = 4;

export interface OcspVerifyResult {
  status: "good" | "revoked" | "unknown";
  detail: string;
  revokedAt: number | null;
  responderCertDers: Uint8Array[];
}

export interface CrlVerifyResult {
  status: "good" | "revoked" | "unknown";
  detail: string;
  revokedAt: number | null;
}

export interface WebRevocationVriEntry {
  vriKey: string;
  certs: Uint8Array[];
  ocsps: Uint8Array[];
  crls: Uint8Array[];
}

export interface WebRevocationBundle {
  reports: RevocationReport[];
  material: {
    certs: Uint8Array[];
    ocsps: Uint8Array[];
    crls: Uint8Array[];
    perSigVri: WebRevocationVriEntry[];
  };
  gaps: string[];
}

async function sha1Bytes(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-1", asArrayBuffer(data)));
}

function spkiKeyBits(cert: ParsedX509): Uint8Array {
  const spki = parseDerNode(cert.spkiRaw, 0);
  const bitStr = spki.children[1];
  if (!bitStr || bitStr.tag !== 0x03 || bitStr.content.length < 2) {
    throw new Error("Certificate SPKI is missing subjectPublicKey BIT STRING.");
  }
  return bitStr.content.subarray(1);
}

function serialContentBytes(serialRaw: Uint8Array): Uint8Array {
  try {
    return parseDerNode(serialRaw, 0).content;
  } catch {
    return serialRaw;
  }
}

async function readResponseCapped(res: Response, maxBytes: number, label: string): Promise<Uint8Array> {
  const lenHdr = res.headers.get("content-length");
  if (lenHdr && Number(lenHdr) > maxBytes) {
    throw new Error(`${label} response exceeds ${maxBytes} bytes.`);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw new Error(`${label} response exceeds ${maxBytes} bytes.`);
  }
  return buf;
}

/** Build a DER-encoded RFC 6960 `OCSPRequest` using SHA-1 CertID. */
export async function buildOcspRequest(leaf: ParsedX509, issuer: ParsedX509): Promise<Uint8Array> {
  const issuerNameHash = await sha1Bytes(issuer.subjectRaw);
  const issuerKeyHash = await sha1Bytes(spkiKeyBits(issuer));
  const certId = derSeq(
    derSeq(derOid(OID_SHA1), derNull()),
    derOctetString(issuerNameHash),
    derOctetString(issuerKeyHash),
    leaf.serialRaw,
  );
  const singleRequest = derSeq(certId);
  const tbsRequest = derSeq(derSeq(singleRequest));
  return derSeq(tbsRequest);
}

/**
 * Parse and cryptographically verify an RFC 6960 DER `OCSPResponse`.
 * Rejects tampered/unverifiable signatures by returning `"unknown"` (never `"good"`).
 */
export async function parseAndVerifyOcspResponse(
  respDer: Uint8Array,
  leaf: ParsedX509,
  issuer: ParsedX509,
): Promise<OcspVerifyResult> {
  if (respDer.length === 0 || respDer.length > MAX_OCSP_BYTES) {
    return { status: "unknown", detail: "OCSP response empty or exceeds size limit.", revokedAt: null, responderCertDers: [] };
  }
  let outer: DerNode;
  try {
    outer = parseDerNode(respDer, 0);
  } catch (e) {
    return {
      status: "unknown",
      detail: `Malformed OCSP ASN.1 (${e instanceof Error ? e.message : String(e)}).`,
      revokedAt: null,
      responderCertDers: [],
    };
  }
  if (outer.tag !== 0x30 || outer.children.length < 1) {
    return { status: "unknown", detail: "Invalid OCSPResponse structure.", revokedAt: null, responderCertDers: [] };
  }
  const statusByte = outer.children[0].content[0];
  if (outer.children[0].tag !== 0x0a || statusByte !== 0) {
    return {
      status: "unknown",
      detail: `OCSP responder returned status code ${statusByte ?? "?"}.`,
      revokedAt: null,
      responderCertDers: [],
    };
  }
  const respBytesWrap = outer.children[1];
  const respBytesSeq = respBytesWrap?.tag === 0xa0 ? respBytesWrap.children[0] : undefined;
  if (!respBytesSeq || respBytesSeq.tag !== 0x30 || respBytesSeq.children.length < 2) {
    return { status: "unknown", detail: "OCSPResponse missing ResponseBytes.", revokedAt: null, responderCertDers: [] };
  }
  if (decodeOid(respBytesSeq.children[0].content) !== OID_OCSP_BASIC) {
    return { status: "unknown", detail: "Unsupported OCSP responseType (not BasicOCSPResponse).", revokedAt: null, responderCertDers: [] };
  }
  const octet = respBytesSeq.children[1];
  if (octet.tag !== 0x04) {
    return { status: "unknown", detail: "BasicOCSPResponse is not encapsulated in OCTET STRING.", revokedAt: null, responderCertDers: [] };
  }

  let basic: DerNode;
  try {
    basic = parseDerNode(octet.content, 0);
  } catch {
    return { status: "unknown", detail: "Could not decode BasicOCSPResponse.", revokedAt: null, responderCertDers: [] };
  }
  if (basic.tag !== 0x30 || basic.children.length < 3) {
    return { status: "unknown", detail: "Truncated BasicOCSPResponse.", revokedAt: null, responderCertDers: [] };
  }

  const tbs = basic.children[0];
  const sigAlg = basic.children[1];
  const sigBits = basic.children[2];
  const certsWrap = basic.children[3];
  const sigAlgOid = sigAlg.children[0] ? decodeOid(sigAlg.children[0].content) : "";
  const sigBytes = sigBits.content.length > 0 ? sigBits.content.subarray(1) : new Uint8Array(0);

  const embeddedResponderCerts: ParsedX509[] = [];
  if (certsWrap?.tag === 0xa0 && certsWrap.children[0]?.tag === 0x30) {
    for (const cNode of certsWrap.children[0].children) {
      try {
        embeddedResponderCerts.push(parseX509Cert(cNode.raw));
      } catch {
        // Ignore malformed responder cert
      }
    }
  }

  // Parse tbsResponseData fields
  if (tbs.tag !== 0x30 || tbs.children.length < 3) {
    return { status: "unknown", detail: "Malformed OCSP ResponseData.", revokedAt: null, responderCertDers: [] };
  }
  let idx = 0;
  if (tbs.children[0].tag === 0xa0) idx = 1; // Optional version [0]
  const responderIdNode = tbs.children[idx++];
  idx++; // producedAt
  const responsesSeq = tbs.children[idx];
  if (!responsesSeq || responsesSeq.tag !== 0x30) {
    return { status: "unknown", detail: "OCSP ResponseData missing SingleResponse list.", revokedAt: null, responderCertDers: [] };
  }

  // Build candidate trusted responders: direct issuer or delegated responder signed by issuer with id-kp-OCSPSigning
  const authorizedResponders: ParsedX509[] = [issuer];
  const validDelegatedDers: Uint8Array[] = [];
  for (const rc of embeddedResponderCerts) {
    if (bytesEqual(rc.der, issuer.der)) continue;
    const hasOcspsign = rc.ekuOids?.includes(OID_EKU_OCSP_SIGNING) ?? false;
    if (!hasOcspsign || !bytesEqual(rc.issuerRaw, issuer.subjectRaw)) continue;
    const checkDel = await verifySignatureWithCert(issuer, rc.sigAlgOid, rc.sigAlgOid, rc.signatureBytes, rc.tbsRaw);
    if (checkDel.valid) {
      authorizedResponders.push(rc);
      validDelegatedDers.push(rc.der);
    }
  }

  // Prefer the responder matching responderID hint
  const orderedResponders = [...authorizedResponders];
  if (responderIdNode?.tag === 0xa1 && responderIdNode.children[0]) {
    const targetName = responderIdNode.children[0].raw;
    orderedResponders.sort((a, b) => Number(bytesEqual(b.subjectRaw, targetName)) - Number(bytesEqual(a.subjectRaw, targetName)));
  } else if (responderIdNode?.tag === 0xa2 && responderIdNode.children[0]?.tag === 0x04) {
    const targetKeyHash = responderIdNode.children[0].content;
    const hashes = await Promise.all(
      orderedResponders.map(async (c) => {
        try {
          return bytesEqual(await sha1Bytes(spkiKeyBits(c)), targetKeyHash);
        } catch {
          return false;
        }
      }),
    );
    const hitIdx = hashes.findIndex(Boolean);
    if (hitIdx > 0) {
      const [hit] = orderedResponders.splice(hitIdx, 1);
      orderedResponders.unshift(hit);
    }
  }

  let verified = false;
  for (const cand of orderedResponders) {
    const sigRes = await verifySignatureWithCert(cand, sigAlgOid, sigAlgOid, sigBytes, tbs.raw);
    if (sigRes.valid) {
      verified = true;
      break;
    }
  }
  if (!verified) {
    return {
      status: "unknown",
      detail: "OCSP response signature could not be verified against the issuer or an authorized OCSP responder.",
      revokedAt: null,
      responderCertDers: [],
    };
  }

  const leafSerial = serialContentBytes(leaf.serialRaw);
  const expectedIssuerNameSha1 = await sha1Bytes(issuer.subjectRaw);
  const expectedIssuerKeySha1 = await sha1Bytes(spkiKeyBits(issuer));
  const expectedIssuerNameSha256 = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", asArrayBuffer(issuer.subjectRaw)));
  const expectedIssuerKeySha256 = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", asArrayBuffer(spkiKeyBits(issuer))));

  for (const sr of responsesSeq.children) {
    if (sr.tag !== 0x30 || sr.children.length < 3) continue;
    const cid = sr.children[0];
    if (cid.tag !== 0x30 || cid.children.length < 4) continue;
    const cidAlg = cid.children[0].children[0] ? decodeOid(cid.children[0].children[0].content) : "";
    const cidName = cid.children[1].content;
    const cidKey = cid.children[2].content;
    const cidSerial = cid.children[3].content;
    if (!bytesEqual(cidSerial, leafSerial)) continue;
    const hashMatches =
      cidAlg === OID_SHA256
        ? bytesEqual(cidName, expectedIssuerNameSha256) && bytesEqual(cidKey, expectedIssuerKeySha256)
        : cidAlg === OID_SHA1
          ? bytesEqual(cidName, expectedIssuerNameSha1) && bytesEqual(cidKey, expectedIssuerKeySha1)
          : false;
    if (!hashMatches) continue;

    const certStatus = sr.children[1];
    if (certStatus.tag === 0x80) {
      return {
        status: "good",
        detail: "OCSP responder verified Good.",
        revokedAt: null,
        responderCertDers: validDelegatedDers,
      };
    }
    if (certStatus.tag === 0xa1 || certStatus.tag === 0x81) {
      let revokedAt: number | null = null;
      if (certStatus.tag === 0xa1 && certStatus.children[0]) {
        revokedAt = decodeDerTime(certStatus.children[0]) ?? null;
      }
      return {
        status: "revoked",
        detail: revokedAt
          ? `Revoked on ${new Date(revokedAt).toISOString().slice(0, 10)} (verified OCSP).`
          : "OCSP responder reports certificate is REVOKED.",
        revokedAt,
        responderCertDers: validDelegatedDers,
      };
    }
    if (certStatus.tag === 0x82) {
      return {
        status: "unknown",
        detail: "OCSP responder does not recognize this certificate.",
        revokedAt: null,
        responderCertDers: validDelegatedDers,
      };
    }
  }

  return {
    status: "unknown",
    detail: "OCSP response did not contain a matching CertID entry.",
    revokedAt: null,
    responderCertDers: validDelegatedDers,
  };
}

/** Parse and verify a DER X.509 CRL against `issuer` and look up `leaf.serialRaw`. */
export async function parseAndVerifyCrl(
  crlDer: Uint8Array,
  leaf: ParsedX509,
  issuer: ParsedX509,
): Promise<CrlVerifyResult> {
  if (crlDer.length === 0 || crlDer.length > MAX_CRL_BYTES) {
    return { status: "unknown", detail: "CRL is empty or exceeds 5 MB limit.", revokedAt: null };
  }
  let root: DerNode;
  try {
    root = parseDerNode(crlDer, 0);
  } catch (e) {
    return {
      status: "unknown",
      detail: `Malformed CRL ASN.1 (${e instanceof Error ? e.message : String(e)}).`,
      revokedAt: null,
    };
  }
  if (root.tag !== 0x30 || root.children.length < 3) {
    return { status: "unknown", detail: "Invalid X.509 CertificateList structure.", revokedAt: null };
  }
  const tbs = root.children[0];
  const sigAlg = root.children[1];
  const sigBits = root.children[2];
  if (tbs.tag !== 0x30 || tbs.children.length < 4) {
    return { status: "unknown", detail: "Malformed TBSCertList.", revokedAt: null };
  }
  let idx = 0;
  if (tbs.children[0].tag === 0x02) idx = 1; // Optional version v2
  idx++; // signature AlgorithmIdentifier
  const crlIssuer = tbs.children[idx++];
  if (!crlIssuer || !bytesEqual(crlIssuer.raw, issuer.subjectRaw)) {
    return { status: "unknown", detail: "CRL issuer does not match certificate issuer.", revokedAt: null };
  }

  const sigAlgOid = sigAlg.children[0] ? decodeOid(sigAlg.children[0].content) : "";
  const sigBytes = sigBits.content.length > 0 ? sigBits.content.subarray(1) : new Uint8Array(0);
  const sigRes = await verifySignatureWithCert(issuer, sigAlgOid, sigAlgOid, sigBytes, tbs.raw);
  if (!sigRes.valid) {
    return {
      status: "unknown",
      detail: "CRL signature could not be verified against the issuer certificate.",
      revokedAt: null,
    };
  }

  // Skip thisUpdate and optional nextUpdate
  if (tbs.children[idx] && (tbs.children[idx].tag === 0x17 || tbs.children[idx].tag === 0x18)) idx++;
  if (tbs.children[idx] && (tbs.children[idx].tag === 0x17 || tbs.children[idx].tag === 0x18)) idx++;

  const revokedSeq = tbs.children[idx];
  const leafSerial = serialContentBytes(leaf.serialRaw);
  if (revokedSeq && revokedSeq.tag === 0x30) {
    for (const entry of revokedSeq.children) {
      if (entry.tag !== 0x30 || entry.children.length < 2) continue;
      if (bytesEqual(entry.children[0].content, leafSerial)) {
        const revokedAt = decodeDerTime(entry.children[1]) ?? null;
        return {
          status: "revoked",
          detail: revokedAt
            ? `Revoked on ${new Date(revokedAt).toISOString().slice(0, 10)} (verified CRL).`
            : "Certificate serial is listed on the verified CRL.",
          revokedAt,
        };
      }
    }
  }

  return { status: "good", detail: "Verified CRL does not list this certificate as revoked.", revokedAt: null };
}

function decodeCertPayload(bytes: Uint8Array): ParsedX509[] {
  const out: ParsedX509[] = [];
  if (bytes.length === 0) return out;
  if (bytes[0] === 0x30) {
    try {
      const node = parseDerNode(bytes, 0);
      if (node.tag === 0x30 && node.children.length >= 2 && node.children[0].tag === 0x06 && decodeOid(node.children[0].content) === OID_SIGNED_DATA) {
        const signedData = node.children[1]?.children[0];
        const certsWrap = signedData?.children.find((c) => c.tag === 0xa0);
        if (certsWrap) {
          for (const cNode of certsWrap.children) {
            try {
              out.push(parseX509Cert(cNode.raw));
            } catch {
              // Skip invalid cert in certs-only PKCS#7
            }
          }
        }
      } else {
        out.push(parseX509Cert(bytes));
      }
    } catch {
      // Fall through to PEM check
    }
    if (out.length > 0) return out;
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  for (const blk of pemDecode(text)) {
    if (blk.label.includes("CERTIFICATE")) {
      try {
        out.push(parseX509Cert(blk.der));
      } catch {
        // Ignore corrupt PEM certificate
      }
    }
  }
  return out;
}

/**
 * Follow AIA `caIssuers` URLs (up to 4 hops, 512 KB cap per fetch) to populate
 * missing intermediate CA certificates for `leaf`.
 */
export async function fetchAiaChain(
  leaf: ParsedX509,
  knownCerts: ParsedX509[],
  opts: { relayUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<ParsedX509[]> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const pool: ParsedX509[] = [];
  const addUnique = (c: ParsedX509) => {
    if (!pool.some((x) => bytesEqual(x.der, c.der))) pool.push(c);
  };
  for (const k of knownCerts) addUnique(k);
  addUnique(leaf);

  const visited = new Set<string>();
  let current: ParsedX509 | undefined = leaf;

  for (let hop = 0; hop < MAX_AIA_HOPS && current && !current.selfSigned; hop++) {
    const existingParent = pool.find((c) => !bytesEqual(c.der, current!.der) && bytesEqual(c.subjectRaw, current!.issuerRaw));
    if (existingParent) {
      current = existingParent;
      continue;
    }
    const urls = current.caIssuerUrls ?? [];
    let fetchedParent: ParsedX509 | undefined;
    for (const rawUrl of urls) {
      if (visited.has(rawUrl)) continue;
      visited.add(rawUrl);
      try {
        const endpoint = pkiRelayEndpoint(opts.relayUrl, "aia", rawUrl);
        const res = await fetchImpl(endpoint, { method: "GET" });
        if (!res.ok) continue;
        const payload = await readResponseCapped(res, MAX_AIA_BYTES, "AIA caIssuers");
        for (const parsed of decodeCertPayload(payload)) {
          addUnique(parsed);
          if (!fetchedParent && bytesEqual(parsed.subjectRaw, current.issuerRaw)) {
            fetchedParent = parsed;
          }
        }
      } catch {
        // Ignore individual AIA URL failure and try next
      }
      if (fetchedParent) break;
    }
    if (!fetchedParent) break;
    current = fetchedParent;
  }

  return pool;
}

function pushUniqueBytes(list: Uint8Array[], item: Uint8Array) {
  if (!list.some((x) => bytesEqual(x, item))) list.push(item);
}

function readExistingDssCerts(doc: PDFDocument): ParsedX509[] {
  const out: ParsedX509[] = [];
  const dss = doc.catalog.lookupMaybe(PDFName.of("DSS"), PDFDict);
  const certsArr = dss?.lookupMaybe(PDFName.of("Certs"), PDFArray);
  if (!certsArr) return out;
  for (let i = 0; i < certsArr.size(); i++) {
    const item = certsArr.lookup(i);
    if (item instanceof PDFRawStream) {
      try {
        out.push(parseX509Cert(decodePDFRawStream(item).decode()));
      } catch {
        // Skip invalid stream
      }
    }
  }
  return out;
}

/**
 * Perform browser-native OCSP (with CRL fallback only on `unknown`/unreachable)
 * and AIA chain completion across all signed fields in `pdf`, collecting raw
 * DER validation artifacts for `/DSS` LTV embedding.
 */
export async function checkWebRevocation(
  pdf: ArrayBuffer,
  opts: { relayUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<WebRevocationBundle> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const bytes = new Uint8Array(pdf);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });

  const trustedPool: ParsedX509[] = [];
  for (const d of webTrustedCertDers()) {
    try {
      trustedPool.push(parseX509Cert(d));
    } catch {
      // Skip invalid stored cert
    }
  }
  for (const d of readExistingDssCerts(doc)) trustedPool.push(d);

  const reports: RevocationReport[] = [];
  const allCerts: Uint8Array[] = [];
  const allOcsps: Uint8Array[] = [];
  const allCrls: Uint8Array[] = [];
  const perSigVri: WebRevocationVriEntry[] = [];
  const gaps: string[] = [];
  const seen = new Set<string>();

  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const w = annots.lookup(i);
      if (!(w instanceof PDFDict)) continue;
      const parent = w.lookup(PDFName.of("Parent"));
      const ft = w.lookup(PDFName.of("FT")) ?? (parent instanceof PDFDict ? parent.lookup(PDFName.of("FT")) : undefined);
      if (String(ft) !== "/Sig") continue;
      const name = fieldNameOf(w) || `(unnamed #${seen.size + 1})`;
      if (seen.has(name)) continue;
      seen.add(name);

      const holder = w.has(PDFName.of("V")) ? w : parent instanceof PDFDict ? parent : w;
      const v = holder.lookupMaybe(PDFName.of("V"), PDFDict);
      if (!v) continue;

      const subFilter = String(v.lookup(PDFName.of("SubFilter")) ?? "").replace(/^\//, "");
      if (subFilter === "ETSI.RFC3161") continue;

      const contentsObj = v.lookup(PDFName.of("Contents"));
      if (!(contentsObj instanceof PDFHexString || contentsObj instanceof PDFString)) continue;
      const cmsRawPadded = contentsObj.asBytes();
      const cmsInfo = extractCmsCerts(cmsRawPadded);
      if (!cmsInfo) {
        reports.push({
          field: name,
          status: "unknown",
          detail: "Could not read signer certificate from signature CMS payload.",
          revokedAt: null,
          source: "",
        });
        gaps.push(`${name}: missing signer certificate`);
        continue;
      }

      const vriKey = bytesToHex(await sha1Bytes(cmsRawPadded)).toUpperCase();
      const vriCerts: Uint8Array[] = [];
      const vriOcsps: Uint8Array[] = [];
      const vriCrls: Uint8Array[] = [];

      const { signerCert, certs } = cmsInfo;
      const chainPool = await fetchAiaChain(signerCert, [...certs, ...trustedPool], opts);
      for (const c of chainPool) {
        pushUniqueBytes(allCerts, c.der);
        pushUniqueBytes(vriCerts, c.der);
      }

      if (signerCert.selfSigned) {
        reports.push({
          field: name,
          status: "unknown",
          detail: "Self-signed certificate — no CA issuer or revocation authority.",
          revokedAt: null,
          source: "",
        });
        gaps.push(`${name}: self-signed certificate has no CA revocation authority`);
        perSigVri.push({ vriKey, certs: vriCerts, ocsps: vriOcsps, crls: vriCrls });
        continue;
      }

      const issuer = chainPool.find((c) => !bytesEqual(c.der, signerCert.der) && bytesEqual(c.subjectRaw, signerCert.issuerRaw));
      if (!issuer) {
        reports.push({
          field: name,
          status: "unknown",
          detail: "Issuer certificate not embedded or reachable via AIA caIssuers.",
          revokedAt: null,
          source: "",
        });
        gaps.push(`${name}: missing issuer CA certificate`);
        perSigVri.push({ vriKey, certs: vriCerts, ocsps: vriOcsps, crls: vriCrls });
        continue;
      }

      let finalReport: RevocationReport | null = null;
      const ocspUrls = signerCert.ocspUrls ?? [];
      if (ocspUrls.length > 0) {
        const reqDer = await buildOcspRequest(signerCert, issuer);
        for (const ocspUrl of ocspUrls) {
          try {
            const endpoint = pkiRelayEndpoint(opts.relayUrl, "ocsp", ocspUrl);
            const res = await fetchImpl(endpoint, {
              method: "POST",
              headers: {
                "Content-Type": "application/ocsp-request",
                Accept: "application/ocsp-response",
              },
              body: asArrayBuffer(reqDer),
            });
            if (!res.ok) continue;
            const respDer = await readResponseCapped(res, MAX_OCSP_BYTES, "OCSP");
            const checked = await parseAndVerifyOcspResponse(respDer, signerCert, issuer);
            if (checked.status !== "unknown") {
              pushUniqueBytes(allOcsps, respDer);
              pushUniqueBytes(vriOcsps, respDer);
              for (const rcDer of checked.responderCertDers) {
                pushUniqueBytes(allCerts, rcDer);
                pushUniqueBytes(vriCerts, rcDer);
              }
              finalReport = {
                field: name,
                status: checked.status,
                detail: checked.detail,
                revokedAt: checked.revokedAt,
                source: "ocsp",
              };
              break;
            }
          } catch {
            // Try next OCSP responder or fall back to CRL below
          }
        }
      }

      // Fall back to CRL ONLY when OCSP returned "unknown" or could not be reached
      if (!finalReport || finalReport.status === "unknown") {
        const crlUrls = signerCert.crlUrls ?? [];
        for (const crlUrl of crlUrls) {
          try {
            const endpoint = pkiRelayEndpoint(opts.relayUrl, "crl", crlUrl);
            const res = await fetchImpl(endpoint, { method: "GET" });
            if (!res.ok) continue;
            const crlDer = await readResponseCapped(res, MAX_CRL_BYTES, "CRL");
            const checked = await parseAndVerifyCrl(crlDer, signerCert, issuer);
            if (checked.status !== "unknown") {
              pushUniqueBytes(allCrls, crlDer);
              pushUniqueBytes(vriCrls, crlDer);
              finalReport = {
                field: name,
                status: checked.status,
                detail: checked.detail,
                revokedAt: checked.revokedAt,
                source: "crl",
              };
              break;
            }
          } catch {
            // Try next CRL distribution point
          }
        }
      }

      if (!finalReport) {
        const noUrls = ocspUrls.length === 0 && (signerCert.crlUrls?.length ?? 0) === 0;
        finalReport = {
          field: name,
          status: "unknown",
          detail: noUrls
            ? "Certificate specifies neither an OCSP responder nor a CRL distribution point."
            : "Could not obtain a verified OCSP or CRL response (check CORS / PKI relay URL in Settings).",
          revokedAt: null,
          source: "",
        };
        gaps.push(`${name}: ${finalReport.detail}`);
      } else if (finalReport.status === "revoked") {
        gaps.push(`${name}: certificate is REVOKED`);
      }

      reports.push(finalReport);
      perSigVri.push({ vriKey, certs: vriCerts, ocsps: vriOcsps, crls: vriCrls });
    }
  }

  return {
    reports,
    material: { certs: allCerts, ocsps: allOcsps, crls: allCrls, perSigVri },
    gaps,
  };
}
