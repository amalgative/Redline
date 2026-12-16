/**
 * Pure-TypeScript RFC 3161 Timestamp Authority (TSA) client using `SubtleCrypto`.
 * Only sends the 32-byte SHA-256 digest (never the PDF). In browser contexts,
 * the target TSA URL must permit cross-origin requests (CORS) or route through
 * a CORS-enabled relay.
 */
import { concatBytes, decodeOid, derInt, derNull, derOctetString, derOid, derSeq, derTag, parseDerNode, type DerNode } from "./webAsn1";
import { pkiRelayEndpoint } from "./webPkiRelay";

const OID_SHA256 = "2.16.840.1.101.3.4.2.1";

function readStatusInt(node: DerNode | undefined): number {
  if (!node || node.content.length === 0) return -1;
  let v = 0;
  for (const b of node.content) v = (v << 8) | b;
  return v;
}

/** Build a DER-encoded RFC 3161 `TimeStampReq` for a 32-byte SHA-256 digest. */
export function buildTimeStampReq(digestSha256: Uint8Array): Uint8Array {
  if (digestSha256.length !== 32) {
    throw new Error(`Expected 32-byte SHA-256 digest for TSA request, got ${digestSha256.length}.`);
  }
  const nonceBytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
  nonceBytes[0] &= 0x7f;
  const nonce = derTag(0x02, nonceBytes);
  const messageImprint = derSeq(derSeq(derOid(OID_SHA256), derNull()), derOctetString(digestSha256));
  const certReqTrue = derTag(0x01, Uint8Array.of(0xff));
  return derSeq(derInt(1), messageImprint, nonce, certReqTrue);
}

/** Parse a DER-encoded RFC 3161 `TimeStampResp` and return the `TimeStampToken` CMS DER. */
export function parseTimeStampResp(der: Uint8Array): Uint8Array {
  const resp = parseDerNode(der, 0);
  if (resp.tag !== 0x30 || resp.children.length < 1) {
    throw new Error("Invalid RFC 3161 timestamp response.");
  }
  const statusInfo = resp.children[0];
  const status = readStatusInt(statusInfo.children[0]);
  if (status !== 0 && status !== 1) {
    let detail = "";
    const statusStrings = statusInfo.children[1];
    if (statusStrings && statusStrings.tag === 0x30) {
      detail = statusStrings.children
        .map((c) => new TextDecoder("utf-8", { fatal: false }).decode(c.content))
        .filter(Boolean)
        .join("; ");
    }
    throw new Error(detail ? `Timestamp server refused (${status}): ${detail}` : `Timestamp server refused request (status ${status}).`);
  }
  const token = resp.children[1];
  if (!token || token.tag !== 0x30) {
    throw new Error("Timestamp response granted without a TimeStampToken.");
  }
  return token.raw;
}

/** Parse embedded `TSTInfo` DER from an RFC 3161 `TimeStampToken` and return its `MessageImprint` hash OID + digest bytes. */
export function parseTstInfoImprint(tstInfoDer: Uint8Array): { digestAlgOid: string; hashedMessage: Uint8Array } | null {
  try {
    const seq = parseDerNode(tstInfoDer, 0);
    if (seq.tag !== 0x30 || seq.children.length < 3) return null;
    const messageImprint = seq.children[2];
    if (!messageImprint || messageImprint.tag !== 0x30 || messageImprint.children.length < 2) return null;
    const algNode = messageImprint.children[0];
    const hashNode = messageImprint.children[1];
    const digestAlgOid = algNode.children[0] ? decodeOid(algNode.children[0].content) : "";
    if (!digestAlgOid || hashNode.tag !== 0x04) return null;
    return { digestAlgOid, hashedMessage: concatBytes(hashNode.content) };
  } catch {
    return null;
  }
}

/**
 * Request an RFC 3161 timestamp token over a 32-byte SHA-256 digest via HTTP POST.
 */
export async function fetchWebTimestamp(
  tsaUrl: string,
  digestSha256: Uint8Array,
  fetchImpl: typeof fetch = globalThis.fetch,
  relayUrl?: string,
): Promise<Uint8Array> {
  const url = tsaUrl.trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Timestamp server URL must begin with http:// or https://.");
  }
  const endpoint = pkiRelayEndpoint(relayUrl, "tsa", url);
  const reqBody = buildTimeStampReq(digestSha256);
  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/timestamp-query",
        Accept: "application/timestamp-reply",
      },
      body: reqBody.buffer.slice(reqBody.byteOffset, reqBody.byteOffset + reqBody.byteLength) as ArrayBuffer,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof TypeError || /failed to fetch|cors|network/i.test(msg)) {
      throw new Error(
        "Could not reach the timestamp server from the browser (most public TSAs block browser CORS requests). Use a CORS-enabled TSA or relay URL, or sign in the desktop app.",
      );
    }
    throw new Error(`Timestamp request failed: ${msg}`);
  }
  if (!res.ok) {
    throw new Error(`Timestamp server returned HTTP ${res.status}.`);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  return parseTimeStampResp(buf);
}
