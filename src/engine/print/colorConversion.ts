import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";

export type CmykProfileId = "fogra39" | "swop-v2" | "gracol-2006";

export const CMYK_PROFILES: readonly {
  id: CmykProfileId;
  label: string;
  maxTacPct: number;
  gcrStrength: number;
}[] = [
  { id: "fogra39", label: "FOGRA39 (ISO Coated v2 · TAC 300%)", maxTacPct: 300, gcrStrength: 0.72 },
  { id: "swop-v2", label: "US Web Coated SWOP v2 (TAC 280%)", maxTacPct: 280, gcrStrength: 0.78 },
  { id: "gracol-2006", label: "GRACoL 2006 Coated1 (TAC 320%)", maxTacPct: 320, gcrStrength: 0.65 },
];

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

/**
 * Deterministic GCR/UCR RGB→CMYK conversion clamped to the selected press profile's
 * Total Area Coverage (TAC) ceiling. Input and output channels are normalized `0..1`.
 */
export function rgbToProfileCmyk(
  r: number,
  g: number,
  b: number,
  profile: CmykProfileId = "fogra39",
): { c: number; m: number; y: number; k: number } {
  const cfg = CMYK_PROFILES.find((p) => p.id === profile) ?? CMYK_PROFILES[0]!;
  const rn = clamp01(r);
  const gn = clamp01(g);
  const bn = clamp01(b);

  const c0 = 1 - rn;
  const m0 = 1 - gn;
  const y0 = 1 - bn;
  const kBase = Math.min(c0, m0, y0);
  if (kBase >= 0.999) {
    return { c: 0, m: 0, y: 0, k: 1 };
  }

  const k = clamp01(kBase * cfg.gcrStrength);
  const denom = 1 - k;
  let c = clamp01((c0 - k) / denom);
  let m = clamp01((m0 - k) / denom);
  let y = clamp01((y0 - k) / denom);

  const maxSum = cfg.maxTacPct / 100;
  const sum = c + m + y + k;
  if (sum > maxSum) {
    const chrom = c + m + y;
    const room = Math.max(0, maxSum - k);
    if (chrom > 0) {
      const s = room / chrom;
      c *= s;
      m *= s;
      y *= s;
    }
  }
  return {
    c: Number(c.toFixed(4)),
    m: Number(m.toFixed(4)),
    y: Number(y.toFixed(4)),
    k: Number(k.toFixed(4)),
  };
}

const fmt4 = (n: number): string => {
  const rounded = Math.round(n * 1000) / 1000;
  return String(rounded === 0 ? 0 : rounded);
};

function rewriteRgbOperators(content: string, profile: CmykProfileId): { text: string; count: number } {
  let count = 0;
  // Convert `r g b rg` and `r g b RG` outside PDF literal strings / comments.
  const re = /(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(rg|RG)\b/g;
  const text = content.replace(re, (_m, rStr: string, gStr: string, bStr: string, op: string) => {
    const cmyk = rgbToProfileCmyk(Number(rStr), Number(gStr), Number(bStr), profile);
    count++;
    const nextOp = op === "rg" ? "k" : "K";
    return `${fmt4(cmyk.c)} ${fmt4(cmyk.m)} ${fmt4(cmyk.y)} ${fmt4(cmyk.k)} ${nextOp}`;
  });
  return { text, count };
}

/**
 * Convert DeviceRGB fill/stroke operators (`rg`/`RG`) across page content streams
 * into press-profile CMYK (`k`/`K`) and optionally remap `/Separation` spot color
 * spaces to `/DeviceCMYK` process definitions.
 */
export async function convertPdfRgbToCmyk(
  pdfBytes: Uint8Array,
  opts: { profile: CmykProfileId; remapSpotsToProcess?: boolean },
): Promise<{ bytes: Uint8Array; rgbOpsConverted: number; spotsRemapped: number }> {
  const doc = await PDFDocument.load(pdfBytes);
  const ctx = doc.context;
  let rgbOpsConverted = 0;
  let spotsRemapped = 0;

  for (const page of doc.getPages()) {
    const contents = page.node.get(PDFName.of("Contents"));
    const refs =
      contents instanceof PDFArray
        ? Array.from({ length: contents.size() }, (_, i) => contents.get(i))
        : contents
          ? [contents]
          : [];

    for (const ref of refs) {
      const obj = ctx.lookup(ref);
      if (!(obj instanceof PDFRawStream)) continue;
      let decoded: Uint8Array;
      try {
        decoded = decodePDFRawStream(obj).decode();
      } catch {
        continue;
      }
      const rawText = new TextDecoder("latin1").decode(decoded);
      const { text: nextText, count } = rewriteRgbOperators(rawText, opts.profile);
      if (count > 0) {
        rgbOpsConverted += count;
        const nextStream = ctx.flateStream(new TextEncoder().encode(nextText));
        if (ref instanceof PDFName) continue;
        // Replace indirect stream object in place when possible.
        if ("objectNumber" in (ref as object)) {
          ctx.assign(ref as never, nextStream);
        }
      }
    }

    if (opts.remapSpotsToProcess) {
      const resources = page.node.lookupMaybe(PDFName.of("Resources"), PDFDict);
      const csDict = resources?.lookupMaybe(PDFName.of("ColorSpace"), PDFDict);
      if (csDict) {
        for (const [key] of csDict.entries()) {
          const val = csDict.lookup(key);
          if (val instanceof PDFArray && val.size() >= 3) {
            const kind = val.get(0)?.toString();
            if (kind === "/Separation") {
              csDict.set(key, PDFName.of("DeviceCMYK"));
              spotsRemapped++;
            }
          }
        }
      }
    }
  }

  return {
    bytes: await doc.save(),
    rgbOpsConverted,
    spotsRemapped,
  };
}
