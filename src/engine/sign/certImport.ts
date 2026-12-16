import {
  decodeOid,
  parseDerNode,
  parseX509Cert,
  pemDecode,
  pemEncode,
  type ParsedX509,
} from "./webAsn1";

const OID_SIGNED_DATA = "1.2.840.113549.1.7.2";

export type CertPayloadFormat = "pem" | "der" | "pkcs7";

export interface ExtractedCertBundle {
  certs: ParsedX509[];
  pemBundle: string;
  format: CertPayloadFormat;
}

export type SignatureImportClassification =
  | { kind: "pem-with-key" }
  | ({ kind: "public-cert-only" } & ExtractedCertBundle)
  | { kind: "pkcs12" }
  | { kind: "unknown" };

/**
 * Extract one or more X.509 certificates from PEM ASCII (.cer/.crt/.pem),
 * binary DER (.cer/.der — single or concatenated), or DER PKCS#7 (.p7b/.p7c),
 * returning parsed certificates alongside a normalized `-----BEGIN CERTIFICATE-----`
 * PEM bundle accepted by both desktop and web trust stores.
 */
export function extractCertificatesFromBytes(bytes: Uint8Array): ExtractedCertBundle {
  if (bytes.length === 0) {
    throw new Error("Certificate file is empty.");
  }

  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 128));
  if (head.includes("-----BEGIN ")) {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const certs: ParsedX509[] = [];
    for (const blk of pemDecode(text)) {
      if (!blk.label.toUpperCase().includes("CERTIFICATE")) continue;
      certs.push(parseX509Cert(blk.der));
    }
    if (certs.length === 0) {
      throw new Error("No valid X.509 CERTIFICATE blocks were found in this file.");
    }
    return {
      certs,
      pemBundle: certs.map((c) => pemEncode("CERTIFICATE", c.der)).join("\n"),
      format: "pem",
    };
  }

  if (bytes[0] === 0x30) {
    const first = parseDerNode(bytes, 0);
    // DER PKCS#7 SignedData certs-only (.p7b / .p7c)
    if (
      first.tag === 0x30 &&
      first.children.length >= 2 &&
      first.children[0].tag === 0x06 &&
      decodeOid(first.children[0].content) === OID_SIGNED_DATA
    ) {
      const signedData = first.children[1]?.children[0];
      const certsWrap = signedData?.children.find((c) => c.tag === 0xa0);
      const certs: ParsedX509[] = [];
      for (const node of certsWrap?.children ?? []) {
        try {
          certs.push(parseX509Cert(node.raw));
        } catch {
          // Skip invalid embedded certificate inside PKCS#7 bag
        }
      }
      if (certs.length === 0) {
        throw new Error("PKCS#7 (.p7b/.p7c) container contains no readable certificates.");
      }
      return {
        certs,
        pemBundle: certs.map((c) => pemEncode("CERTIFICATE", c.der)).join("\n"),
        format: "pkcs7",
      };
    }

    // One or more concatenated DER X.509 certificates (.cer / .der)
    const certs: ParsedX509[] = [];
    let offset = 0;
    while (offset < bytes.length) {
      if (bytes[offset] !== 0x30) break;
      const node = parseDerNode(bytes, offset);
      certs.push(parseX509Cert(node.raw));
      offset += node.raw.length;
    }
    if (certs.length > 0 && offset === bytes.length) {
      return {
        certs,
        pemBundle: certs.map((c) => pemEncode("CERTIFICATE", c.der)).join("\n"),
        format: "der",
      };
    }
  }

  throw new Error("Unsupported certificate format. Provide a valid .cer, .crt, .pem, .der, or .p7b/.p7c file.");
}

/**
 * Inspect bytes selected in the Digital ID import flow so public-cert-only files
 * (.cer/.crt/.der) can be handled explicitly instead of failing deep in PKCS#12 parsing.
 */
export function classifySignatureImportBytes(bytes: Uint8Array): SignatureImportClassification {
  if (bytes.length === 0) return { kind: "unknown" };
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const blocks = pemDecode(text);
  const hasPrivateKey = blocks.some((b) => b.label.toUpperCase().includes("PRIVATE KEY"));
  if (hasPrivateKey) {
    return { kind: "pem-with-key" };
  }
  try {
    const bundle = extractCertificatesFromBytes(bytes);
    return { kind: "public-cert-only", ...bundle };
  } catch {
    // Not a standalone public certificate bundle
  }
  if (bytes[0] === 0x30) {
    return { kind: "pkcs12" };
  }
  return { kind: "unknown" };
}

/** Normalize a PEM or binary DER private key file into PEM text for pairing with a .cer file. */
export function normalizePrivateKeyPem(bytes: Uint8Array): string {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const keyBlock = pemDecode(text).find((b) => b.label.toUpperCase().includes("PRIVATE KEY"));
  if (keyBlock) {
    return pemEncode(keyBlock.label.toUpperCase(), keyBlock.der);
  }
  if (bytes[0] === 0x30) {
    parseDerNode(bytes, 0);
    return pemEncode("PRIVATE KEY", bytes);
  }
  throw new Error("Selected file does not contain a valid PEM or DER private key.");
}
