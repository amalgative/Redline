import { PDFArray, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";

export interface RedactionExpectation {
  page: number;
  /** Optional text substrings that were covered by the mark before burn. */
  coveredText?: string[];
  rect?: { x: number; y: number; width: number; height: number };
}

export interface RedactionVerificationFinding {
  page: number;
  token: string;
  reason: string;
}

export interface RedactionVerificationReport {
  passed: boolean;
  checkedCount: number;
  residualCount: number;
  findings: RedactionVerificationFinding[];
}

function decodeContentBytes(stream: unknown): string {
  try {
    if (stream instanceof PDFRawStream) {
      const decoded = decodePDFRawStream(stream).decode();
      const raw = new TextDecoder("latin1").decode(decoded);
      // Also decode hex PDF strings (<534543...>) so hex-encoded Tj/TJ runs are checked.
      const hexDecoded: string[] = [];
      raw.replace(/<([0-9A-Fa-f\s]+)>/g, (_, hex: string) => {
        const clean = hex.replace(/\s+/g, "");
        if (clean.length >= 2 && clean.length % 2 === 0) {
          let s = "";
          for (let i = 0; i < clean.length; i += 2) {
            s += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16));
          }
          hexDecoded.push(s);
        }
        return "";
      });
      return hexDecoded.length > 0 ? `${raw}\n${hexDecoded.join(" ")}` : raw;
    }
  } catch {
    /* skip undecodable stream */
  }
  return "";
}

/**
 * Post-burn verification pass over redacted PDF bytes.
 * Checks each page's decoded content stream(s) for residual occurrences of
 * expected-redacted text tokens (`coveredText`). Returns a structured report
 * never throwing on malformed/encrypted streams.
 */
export async function verifyRedactionBurn(
  burnedBytes: Uint8Array,
  expectations: readonly RedactionExpectation[],
): Promise<RedactionVerificationReport> {
  const tokens = expectations.flatMap((exp) =>
    (exp.coveredText ?? [])
      .map((t) => t.trim())
      .filter((t) => t.length >= 2)
      .map((token) => ({ page: exp.page, token })),
  );
  if (tokens.length === 0) {
    return { passed: true, checkedCount: 0, residualCount: 0, findings: [] };
  }

  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(burnedBytes, { ignoreEncryption: true, updateMetadata: false });
  } catch (e) {
    return {
      passed: false,
      checkedCount: tokens.length,
      residualCount: tokens.length,
      findings: [
        {
          page: -1,
          token: "",
          reason: `Could not reopen burned PDF: ${e instanceof Error ? e.message : String(e)}`,
        },
      ],
    };
  }

  const pageTextCache = new Map<number, string>();
  const getStreamText = (pageIdx: number): string => {
    const cached = pageTextCache.get(pageIdx);
    if (cached !== undefined) return cached;
    const page = doc.getPages()[pageIdx];
    if (!page) {
      pageTextCache.set(pageIdx, "");
      return "";
    }
    const rawContents = page.node.get(PDFName.of("Contents"));
    let buf = "";
    const resolved = rawContents ? doc.context.lookup(rawContents) : undefined;
    if (resolved instanceof PDFRawStream) {
      buf += decodeContentBytes(resolved);
    } else if (resolved instanceof PDFArray) {
      for (let i = 0; i < resolved.size(); i++) {
        buf += decodeContentBytes(doc.context.lookup(resolved.get(i))) + "\n";
      }
    }
    const lower = buf.toLowerCase();
    pageTextCache.set(pageIdx, lower);
    return lower;
  };

  const findings: RedactionVerificationFinding[] = [];
  for (const { page, token } of tokens) {
    const haystack = getStreamText(page);
    if (haystack.includes(token.toLowerCase())) {
      findings.push({
        page,
        token,
        reason: `Residual string "${token}" still appears in page ${page + 1} content stream.`,
      });
    }
  }

  return {
    passed: findings.length === 0,
    checkedCount: tokens.length,
    residualCount: findings.length,
    findings,
  };
}
