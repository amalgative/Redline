import type { CryptoFindings } from "../../ipc/commands";
import {
  asArrayBuffer,
  bytesEqual,
  concatBytes,
  decodeOid,
  derExplicit,
  derImplicitSeq,
  derInt,
  derNull,
  derOctetString,
  derOid,
  derSeq,
  derSet,
  derTag,
  derUtcTime,
  parseDerNode,
  parseX509Cert,
  sha256,
  type DerNode,
  type ParsedX509,
} from "./webAsn1";
import { parseTstInfoImprint } from "./webTimestamp";

const OID_DATA = "1.2.840.113549.1.7.1";
const OID_TST_INFO = "1.2.840.113549.1.9.16.1.4";
const OID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_SHA1 = "1.3.14.3.2.26";
const OID_SHA256 = "2.16.840.1.101.3.4.2.1";
const OID_SHA384 = "2.16.840.1.101.3.4.2.2";
const OID_SHA512 = "2.16.840.1.101.3.4.2.3";
const OID_RSA = "1.2.840.113549.1.1.1";
const OID_RSA_SHA1 = "1.2.840.113549.1.1.5";
const OID_RSA_SHA1_ALT = "1.3.14.3.2.29";
const OID_RSA_SHA256 = "1.2.840.113549.1.1.11";
const OID_RSA_SHA384 = "1.2.840.113549.1.1.12";
const OID_RSA_SHA512 = "1.2.840.113549.1.1.13";
const OID_EC_PUBLIC = "1.2.840.10045.2.1";
const OID_ECDSA_SHA256 = "1.2.840.10045.4.3.2";
const OID_ECDSA_SHA384 = "1.2.840.10045.4.3.3";
const OID_P256 = "1.2.840.10045.3.1.7";
const OID_P384 = "1.3.132.0.34";

const OID_CONTENT_TYPE = "1.2.840.113549.1.9.3";
const OID_MESSAGE_DIGEST = "1.2.840.113549.1.9.4";
const OID_SIGNING_TIME = "1.2.840.113549.1.9.5";
const OID_TIMESTAMP_TOKEN = "1.2.840.113549.1.9.16.2.14";

export function hashForOid(oid: string): "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512" | null {
  switch (oid) {
    case OID_SHA1:
    case OID_RSA_SHA1:
    case OID_RSA_SHA1_ALT:
      return "SHA-1";
    case OID_SHA256:
    case OID_RSA_SHA256:
    case OID_ECDSA_SHA256:
      return "SHA-256";
    case OID_SHA384:
    case OID_RSA_SHA384:
    case OID_ECDSA_SHA384:
      return "SHA-384";
    case OID_SHA512:
    case OID_RSA_SHA512:
      return "SHA-512";
    default:
      return null;
  }
}

/** Build a DER detached RFC 5652 CMS SignedData blob (`/SubFilter /adbe.pkcs7.detached`). */
export async function buildCmsSignedData(opts: {
  digestSha256: Uint8Array;
  certDer: Uint8Array;
  chainDers?: Uint8Array[];
  privateKey: CryptoKey;
  signingTime: Date;
  fetchTimestampToken?: (sigDigestSha256: Uint8Array) => Promise<Uint8Array>;
}): Promise<Uint8Array> {
  const parsed = parseX509Cert(opts.certDer);
  const sha256Alg = derSeq(derOid(OID_SHA256), derNull());

  const attrContentType = derSeq(derOid(OID_CONTENT_TYPE), derSet(derOid(OID_DATA)));
  const attrSigningTime = derSeq(derOid(OID_SIGNING_TIME), derSet(derUtcTime(opts.signingTime)));
  const attrMessageDigest = derSeq(derOid(OID_MESSAGE_DIGEST), derSet(derOctetString(opts.digestSha256)));

  // Sign over canonical universal SET OF encoding (tag 0x31), embed as [0] IMPLICIT (tag 0xA0).
  const signedAttrsSet = derSet(attrContentType, attrSigningTime, attrMessageDigest);
  const signedAttrsContent = parseDerNode(signedAttrsSet).content;
  const signedAttrsImplicit = derTag(0xa0, signedAttrsContent);

  const signature = new Uint8Array(
    await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", opts.privateKey, asArrayBuffer(signedAttrsSet)),
  );

  let unsignedAttrsImplicit: Uint8Array | null = null;
  if (opts.fetchTimestampToken) {
    const sigDigest = await sha256(signature);
    const tokenDer = await opts.fetchTimestampToken(sigDigest);
    unsignedAttrsImplicit = derImplicitSeq(1, derSeq(derOid(OID_TIMESTAMP_TOKEN), derSet(tokenDer)));
  }

  const sid = derSeq(parsed.issuerRaw, parsed.serialRaw);
  const sigAlg = derSeq(derOid(OID_RSA), derNull());
  const signerInfo = unsignedAttrsImplicit
    ? derSeq(derInt(1), sid, sha256Alg, signedAttrsImplicit, sigAlg, derOctetString(signature), unsignedAttrsImplicit)
    : derSeq(derInt(1), sid, sha256Alg, signedAttrsImplicit, sigAlg, derOctetString(signature));

  const signedData = derSeq(
    derInt(1),
    derSet(sha256Alg),
    derSeq(derOid(OID_DATA)),
    derImplicitSeq(0, opts.certDer, ...(opts.chainDers ?? [])),
    derSet(signerInfo),
  );

  return derSeq(derOid(OID_SIGNED_DATA), derExplicit(0, signedData));
}

function derEcdsaToP1363(derSig: Uint8Array, coordLen: number): Uint8Array | null {
  try {
    const seq = parseDerNode(derSig);
    if (seq.tag !== 0x30 || seq.children.length !== 2) return null;
    const out = new Uint8Array(coordLen * 2);
    for (let idx = 0; idx < 2; idx++) {
      let c = seq.children[idx].content;
      while (c.length > coordLen && c[0] === 0) c = c.subarray(1);
      if (c.length > coordLen) return null;
      out.set(c, idx * coordLen + (coordLen - c.length));
    }
    return out;
  } catch {
    return null;
  }
}

export async function verifySignatureWithCert(
  cert: ParsedX509,
  sigAlgOid: string,
  digestOid: string,
  sigBytes: Uint8Array,
  data: Uint8Array,
): Promise<{ valid: boolean; unsupported?: string }> {
  const hash = hashForOid(sigAlgOid) ?? hashForOid(digestOid);
  if (!hash) {
    return { valid: false, unsupported: `Signature algorithm ${sigAlgOid || digestOid} is not supported in browser verification.` };
  }

  if (cert.spkiAlgOid === OID_RSA || sigAlgOid === OID_RSA || sigAlgOid.startsWith("1.2.840.113549.1.1.")) {
    try {
      const key = await globalThis.crypto.subtle.importKey(
        "spki",
        asArrayBuffer(cert.spkiRaw),
        { name: "RSASSA-PKCS1-v1_5", hash },
        false,
        ["verify"],
      );
      const valid = await globalThis.crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        key,
        asArrayBuffer(sigBytes),
        asArrayBuffer(data),
      );
      return { valid };
    } catch (e) {
      return {
        valid: false,
        unsupported: `Could not verify RSA key (${e instanceof Error ? e.message : String(e)}).`,
      };
    }
  }

  if (cert.spkiAlgOid === OID_EC_PUBLIC) {
    const curve =
      cert.spkiCurveOid === OID_P256
        ? { namedCurve: "P-256" as const, coordLen: 32 }
        : cert.spkiCurveOid === OID_P384
          ? { namedCurve: "P-384" as const, coordLen: 48 }
          : null;
    if (!curve) {
      return { valid: false, unsupported: "Unsupported EC curve for browser verification." };
    }
    const rawSig = derEcdsaToP1363(sigBytes, curve.coordLen);
    if (!rawSig) return { valid: false };
    try {
      const key = await globalThis.crypto.subtle.importKey(
        "spki",
        asArrayBuffer(cert.spkiRaw),
        { name: "ECDSA", namedCurve: curve.namedCurve },
        false,
        ["verify"],
      );
      const valid = await globalThis.crypto.subtle.verify(
        { name: "ECDSA", hash },
        key,
        asArrayBuffer(rawSig),
        asArrayBuffer(data),
      );
      return { valid };
    } catch (e) {
      return {
        valid: false,
        unsupported: `Could not verify EC key (${e instanceof Error ? e.message : String(e)}).`,
      };
    }
  }

  return { valid: false, unsupported: `Public key algorithm ${cert.spkiAlgOid} is not supported in browser verification.` };
}

async function isCertTrusted(
  leaf: ParsedX509,
  embeddedCerts: ParsedX509[],
  trustedDers: Uint8Array[],
  extraCertDers: Uint8Array[] = [],
): Promise<boolean> {
  if (trustedDers.length === 0) return false;
  const trustedParsed: ParsedX509[] = [];
  for (const d of trustedDers) {
    try {
      const p = parseX509Cert(d);
      if (bytesEqual(p.der, leaf.der)) return true;
      trustedParsed.push(p);
    } catch {
      // Skip malformed trusted entry
    }
  }
  const pool: ParsedX509[] = [...embeddedCerts];
  for (const d of extraCertDers) {
    try {
      const p = parseX509Cert(d);
      if (!pool.some((x) => bytesEqual(x.der, p.der))) pool.push(p);
    } catch {
      // Skip malformed pool entry
    }
  }

  const verifyChild = async (child: ParsedX509, parent: ParsedX509): Promise<boolean> => {
    if (!bytesEqual(child.issuerRaw, parent.subjectRaw)) return false;
    const res = await verifySignatureWithCert(parent, child.sigAlgOid, child.sigAlgOid, child.signatureBytes, child.tbsRaw);
    return res.valid && !res.unsupported;
  };

  let frontier: ParsedX509[] = [leaf];
  const visited: ParsedX509[] = [leaf];
  for (let hop = 0; hop < 6 && frontier.length > 0; hop++) {
    const next: ParsedX509[] = [];
    for (const cur of frontier) {
      for (const tp of trustedParsed) {
        if (bytesEqual(cur.der, tp.der) || (await verifyChild(cur, tp))) return true;
      }
      for (const cand of pool) {
        if (visited.some((v) => bytesEqual(v.der, cand.der))) continue;
        if (await verifyChild(cur, cand)) {
          visited.push(cand);
          next.push(cand);
        }
      }
    }
    frontier = next;
  }
  return false;
}

function failFindings(overrides: Partial<Omit<CryptoFindings, "field" | "coversWholeDocument" | "bytesAfter">>): Omit<CryptoFindings, "field" | "coversWholeDocument" | "bytesAfter"> {
  return {
    digestMatches: false,
    signatureValid: false,
    signer: "",
    issuer: "",
    selfSigned: false,
    trusted: false,
    expired: false,
    notYetValid: false,
    timestamped: false,
    unsupported: null,
    trustedVia: "",
    ...overrides,
  };
}

/** Extract embedded X.509 certificates and primary SignerInfo certificate from a CMS SignedData blob. */
export function extractCmsCerts(cmsDer: Uint8Array): { signerCert: ParsedX509; certs: ParsedX509[] } | null {
  let contentInfo: DerNode;
  try {
    contentInfo = parseDerNode(cmsDer, 0);
  } catch {
    return null;
  }
  if (contentInfo.tag !== 0x30 || contentInfo.children.length < 2) return null;
  if (decodeOid(contentInfo.children[0].content) !== OID_SIGNED_DATA) return null;
  const signedData = contentInfo.children[1]?.children[0];
  if (!signedData || signedData.tag !== 0x30 || signedData.children.length < 4) return null;

  const certs: ParsedX509[] = [];
  let signerInfosNode: DerNode | null = null;
  for (const child of signedData.children) {
    if (child.tag === 0xa0) {
      for (const cNode of child.children) {
        try {
          certs.push(parseX509Cert(cNode.raw));
        } catch {
          // Ignore non-cert entries
        }
      }
    }
    if (child.tag === 0x31) signerInfosNode = child;
  }

  const sidNode = signerInfosNode?.children[0]?.children[1];
  let signerCert: ParsedX509 | undefined;
  if (sidNode?.tag === 0x30 && sidNode.children.length >= 2) {
    const sidIssuer = sidNode.children[0].raw;
    const sidSerial = sidNode.children[1].raw;
    signerCert = certs.find((c) => bytesEqual(c.issuerRaw, sidIssuer) && bytesEqual(c.serialRaw, sidSerial));
  } else if (sidNode?.tag === 0x80) {
    signerCert = certs.find((c) => c.ski && bytesEqual(c.ski, sidNode.content));
  }
  if (!signerCert && certs.length === 1) signerCert = certs[0];
  if (!signerCert) return null;
  return { signerCert, certs };
}

/**
 * Verify a PDF detached PKCS#7 / CMS signature (or RFC 3161 `/DocTimeStamp`)
 * locally using WebCrypto against user-imported trusted certificates and `/DSS`.
 */
export async function verifyCmsSignature(opts: {
  cmsDer: Uint8Array;
  coveredBytes: Uint8Array;
  trustedCertDers: Uint8Array[];
  extraCertDers?: Uint8Array[];
  isDocTimeStamp?: boolean;
}): Promise<Omit<CryptoFindings, "field" | "coversWholeDocument" | "bytesAfter">> {
  let contentInfo: DerNode;
  try {
    // Strip trailing zero-padding from fixed /Contents reservation by parsing exactly one TLV.
    contentInfo = parseDerNode(opts.cmsDer, 0);
  } catch (e) {
    return failFindings({ unsupported: `Could not parse signature ASN.1 (${e instanceof Error ? e.message : String(e)}).` });
  }

  if (contentInfo.tag !== 0x30 || contentInfo.children.length < 2) {
    return failFindings({ unsupported: "Unrecognized CMS ContentInfo wrapper." });
  }
  if (decodeOid(contentInfo.children[0].content) !== OID_SIGNED_DATA) {
    return failFindings({ unsupported: "Signature is not CMS SignedData." });
  }
  const signedData = contentInfo.children[1].children[0];
  if (!signedData || signedData.tag !== 0x30 || signedData.children.length < 4) {
    return failFindings({ unsupported: "Malformed CMS SignedData." });
  }

  const encapInfo = signedData.children[2];
  const encapOid = encapInfo?.children[0] ? decodeOid(encapInfo.children[0].content) : "";
  const isTstToken = opts.isDocTimeStamp || encapOid === OID_TST_INFO;
  let tstInfoBytes: Uint8Array | null = null;
  if (isTstToken) {
    const eContent = encapInfo?.children[1]?.children[0];
    if (eContent && eContent.tag === 0x04) {
      tstInfoBytes = eContent.content;
    }
  }

  const certs: ParsedX509[] = [];
  let signerInfosNode: DerNode | null = null;
  for (const child of signedData.children) {
    if (child.tag === 0xa0) {
      for (const cNode of child.children) {
        try {
          certs.push(parseX509Cert(cNode.raw));
        } catch {
          // Ignore non-cert CRL/attribute entries inside CertificateSet
        }
      }
    }
    if (child.tag === 0x31) {
      signerInfosNode = child;
    }
  }

  const signerInfo = signerInfosNode?.children[0];
  if (!signerInfo || signerInfo.tag !== 0x30 || signerInfo.children.length < 5) {
    return failFindings({ unsupported: "CMS SignedData contains no SignerInfo." });
  }

  const children = signerInfo.children;
  const sidNode = children[1];
  const digestAlgNode = children[2];
  const digestAlgOid = digestAlgNode.children[0] ? decodeOid(digestAlgNode.children[0].content) : "";
  const webHash = hashForOid(digestAlgOid);
  if (!webHash) {
    return failFindings({ unsupported: `Digest algorithm ${digestAlgOid} is not supported in browser verification.` });
  }

  // Locate optional [0] signedAttrs, signatureAlgorithm SEQUENCE, signature OCTET STRING, optional [1] unsignedAttrs
  let idx = 3;
  let signedAttrsNode: DerNode | null = null;
  if (children[idx]?.tag === 0xa0) {
    signedAttrsNode = children[idx++];
  }
  const sigAlgNode = children[idx++];
  const sigOctetNode = children[idx++];
  const unsignedAttrsNode = children[idx]?.tag === 0xa1 ? children[idx] : null;
  if (!sigAlgNode || !sigOctetNode) {
    return failFindings({ unsupported: "SignerInfo is missing signature fields." });
  }
  const sigAlgOid = sigAlgNode.children[0] ? decodeOid(sigAlgNode.children[0].content) : "";

  let signerCert: ParsedX509 | undefined;
  if (sidNode.tag === 0x30 && sidNode.children.length >= 2) {
    const sidIssuer = sidNode.children[0].raw;
    const sidSerial = sidNode.children[1].raw;
    signerCert = certs.find((c) => bytesEqual(c.issuerRaw, sidIssuer) && bytesEqual(c.serialRaw, sidSerial));
  } else if (sidNode.tag === 0x80) {
    signerCert = certs.find((c) => c.ski && bytesEqual(c.ski, sidNode.content));
  }
  if (!signerCert && certs.length === 1) signerCert = certs[0];
  if (!signerCert) {
    return failFindings({ unsupported: "Signer certificate is not embedded in the CMS blob." });
  }

  let digestMatches = false;
  let signedInput = opts.coveredBytes;
  if (isTstToken) {
    if (!tstInfoBytes) {
      return failFindings({
        signer: signerCert.subjectCn,
        issuer: signerCert.issuerCn,
        selfSigned: signerCert.selfSigned,
        unsupported: "Document timestamp token is missing embedded TSTInfo.",
      });
    }
    const imprint = parseTstInfoImprint(tstInfoBytes);
    const tstHash = imprint ? hashForOid(imprint.digestAlgOid) : null;
    if (!imprint || !tstHash) {
      return failFindings({
        signer: signerCert.subjectCn,
        issuer: signerCert.issuerCn,
        selfSigned: signerCert.selfSigned,
        unsupported: "Document timestamp TSTInfo uses an unsupported digest algorithm.",
      });
    }
    const docDigest = new Uint8Array(await globalThis.crypto.subtle.digest(tstHash, asArrayBuffer(opts.coveredBytes)));
    const docDigestOk = bytesEqual(imprint.hashedMessage, docDigest);

    let tstAttrOk = docDigestOk;
    if (signedAttrsNode) {
      let embeddedDigest: Uint8Array | null = null;
      for (const attr of signedAttrsNode.children) {
        if (attr.children.length < 2) continue;
        if (decodeOid(attr.children[0].content) === OID_MESSAGE_DIGEST) {
          const val = attr.children[1].children[0];
          if (val && val.tag === 0x04) embeddedDigest = val.content;
        }
      }
      const tstDigest = new Uint8Array(await globalThis.crypto.subtle.digest(webHash, asArrayBuffer(tstInfoBytes)));
      tstAttrOk = docDigestOk && !!embeddedDigest && bytesEqual(embeddedDigest, tstDigest);
      signedInput = concatBytes(Uint8Array.of(0x31), signedAttrsNode.raw.subarray(1));
    } else {
      signedInput = tstInfoBytes;
    }
    digestMatches = tstAttrOk;
  } else {
    const computedDigest = new Uint8Array(
      await globalThis.crypto.subtle.digest(webHash, asArrayBuffer(opts.coveredBytes)),
    );
    if (signedAttrsNode) {
      let embeddedDigest: Uint8Array | null = null;
      for (const attr of signedAttrsNode.children) {
        if (attr.children.length < 2) continue;
        if (decodeOid(attr.children[0].content) === OID_MESSAGE_DIGEST) {
          const val = attr.children[1].children[0];
          if (val && val.tag === 0x04) embeddedDigest = val.content;
        }
      }
      if (!embeddedDigest) {
        return failFindings({
          signer: signerCert.subjectCn,
          issuer: signerCert.issuerCn,
          selfSigned: signerCert.selfSigned,
          unsupported: "Signed attributes do not contain a messageDigest.",
        });
      }
      digestMatches = bytesEqual(embeddedDigest, computedDigest);
      // Re-tag [0] IMPLICIT as universal SET OF (0x31)
      signedInput = concatBytes(Uint8Array.of(0x31), signedAttrsNode.raw.subarray(1));
    } else {
      digestMatches = true;
    }
  }

  const sigCheck = await verifySignatureWithCert(
    signerCert,
    sigAlgOid,
    digestAlgOid,
    sigOctetNode.content,
    signedInput,
  );
  if (sigCheck.unsupported) {
    return failFindings({
      signer: signerCert.subjectCn,
      issuer: signerCert.issuerCn,
      selfSigned: signerCert.selfSigned,
      digestMatches,
      unsupported: sigCheck.unsupported,
    });
  }

  let timestamped = isTstToken;
  if (!timestamped && unsignedAttrsNode) {
    for (const attr of unsignedAttrsNode.children) {
      if (attr.children[0] && decodeOid(attr.children[0].content) === OID_TIMESTAMP_TOKEN) {
        timestamped = true;
      }
    }
  }

  const now = Date.now();
  const expired = signerCert.notAfter > 0 && now > signerCert.notAfter;
  const notYetValid = signerCert.notBefore > 0 && now < signerCert.notBefore;
  const trusted = await isCertTrusted(signerCert, certs, opts.trustedCertDers, opts.extraCertDers ?? []);

  return {
    digestMatches,
    signatureValid: sigCheck.valid,
    signer: signerCert.subjectCn,
    issuer: signerCert.issuerCn,
    selfSigned: signerCert.selfSigned,
    trusted,
    expired,
    notYetValid,
    timestamped,
    unsupported: null,
    trustedVia: trusted ? "explicit" : "",
    ...(signerCert.notBefore > 0 ? { notBefore: signerCert.notBefore } : {}),
    ...(signerCert.notAfter > 0 ? { notAfter: signerCert.notAfter } : {}),
    ...(certs.length > 0 ? { chain: certs.map((c) => c.subjectCn || c.issuerCn || "Cert") } : {}),
  };
}
