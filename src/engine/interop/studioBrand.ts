/**
 * Pure-TS importer for portable Amalgative Sequence `.ambrand.json` Studio Brand Kits.
 * Zero external dependencies. Mirrors `STUDIO_BRAND_BUNDLE_FORMAT` v1.
 */

export const STUDIO_BRAND_BUNDLE_FORMAT = "amalgative-sequence-brand-kit" as const;
export const STUDIO_BRAND_BUNDLE_VERSION = 1 as const;

export interface StudioBrandKit {
  firmName: string;
  subtitle: string;
  logoDataUrl: string;
  primaryAccent: string;
  secondaryAccent: string;
  defaultPageSize: string;
  titleBlockFooter: string;
}

const HEX6_RX = /^#[0-9a-fA-F]{6}$/;

/** Parse and validate a `.ambrand.json` bundle (or bare `StudioBrandKit` JSON). */
export function parseStudioBrandBundle(
  raw: string,
): { ok: true; brand: StudioBrandKit } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Could not parse brand kit file as valid JSON." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Brand kit file must be a JSON object." };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== undefined && obj.format !== STUDIO_BRAND_BUNDLE_FORMAT) {
    return { ok: false, error: `Unexpected brand kit format "${String(obj.format)}".` };
  }
  if (obj.version !== undefined && obj.version !== STUDIO_BRAND_BUNDLE_VERSION) {
    return { ok: false, error: `Unsupported brand kit version "${String(obj.version)}".` };
  }
  const candidate = obj.format === STUDIO_BRAND_BUNDLE_FORMAT ? obj.brand : obj;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { ok: false, error: "Brand kit bundle is missing a brand object." };
  }
  const b = candidate as Record<string, unknown>;
  const primary = typeof b.primaryAccent === "string" ? b.primaryAccent : "#2e7d32";
  const secondary = typeof b.secondaryAccent === "string" ? b.secondaryAccent : "#1f4e79";
  if (!HEX6_RX.test(primary) || !HEX6_RX.test(secondary)) {
    return { ok: false, error: "Brand kit accent colors must be #RRGGBB hex strings." };
  }
  return {
    ok: true,
    brand: {
      firmName: typeof b.firmName === "string" ? b.firmName : "",
      subtitle: typeof b.subtitle === "string" ? b.subtitle : "",
      logoDataUrl: typeof b.logoDataUrl === "string" ? b.logoDataUrl : "",
      primaryAccent: primary,
      secondaryAccent: secondary,
      defaultPageSize: typeof b.defaultPageSize === "string" ? b.defaultPageSize : "11x17 landscape",
      titleBlockFooter: typeof b.titleBlockFooter === "string" ? b.titleBlockFooter : "",
    },
  };
}
