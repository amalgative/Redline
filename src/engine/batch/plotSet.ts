import { matchSheetSize, sheetSizeById } from "../pages/sheetSizes";
import type { MediaSize, PrintScaling } from "../print/job";
import type { WatermarkConfig } from "../watermark/watermark";

export type PlotRoutingMode = "auto-size" | "half-size" | "fit-letter" | "actual";
export type PlotStampProfile = "none" | "for-construction" | "bid-set" | "preliminary" | "record-set";

export interface PlotRoutePlan {
  detectedSizeName: string;
  targetMedia: MediaSize;
  scaling: PrintScaling;
}

const sizeToMedia = (id: string): MediaSize => {
  const s = sheetSizeById(id) ?? sheetSizeById("letter")!;
  return { name: s.name, widthPt: s.width, heightPt: s.height };
};

/**
 * Compute paper-size-aware Plot Set routing for a sheet using `matchSheetSize`.
 * `half-size` routes ARCH D -> ARCH B (12x18"), ANSI D -> Tabloid (11x17"), ARCH E -> ARCH C (18x24").
 */
export function planPlotSetRouting(
  pageDims: { width: number; height: number },
  routing: PlotRoutingMode,
): PlotRoutePlan {
  const matched = matchSheetSize(pageDims.width, pageDims.height, 6);
  const detectedSizeName = matched?.name ?? `${(pageDims.width / 72).toFixed(1)}×${(pageDims.height / 72).toFixed(1)}"`;

  if (routing === "fit-letter") {
    const media = sizeToMedia("letter");
    return { detectedSizeName, targetMedia: media, scaling: { mode: "fit", media } };
  }
  if (routing === "half-size") {
    const halfId =
      matched?.id === "arch-e"
        ? "arch-c"
        : matched?.id === "arch-d"
          ? "arch-b"
          : matched?.id === "arch-c"
            ? "arch-a"
            : matched?.id === "ansi-e" || matched?.id === "ansi-d"
              ? "tabloid"
              : matched?.id === "a0"
                ? "a2"
                : matched?.id === "a1"
                  ? "a3"
                  : "tabloid";
    const media = sizeToMedia(halfId);
    return { detectedSizeName, targetMedia: media, scaling: { mode: "fit", media } };
  }
  if (routing === "auto-size" && matched) {
    const media: MediaSize = { name: matched.name, widthPt: matched.width, heightPt: matched.height };
    return { detectedSizeName, targetMedia: media, scaling: { mode: "actual" } };
  }
  const fallback: MediaSize = matched
    ? { name: matched.name, widthPt: matched.width, heightPt: matched.height }
    : { name: "Custom", widthPt: pageDims.width, heightPt: pageDims.height };
  return { detectedSizeName, targetMedia: fallback, scaling: { mode: "actual" } };
}

/** Return a diagonal issue watermark config for a Plot Set stamp profile (or `null` for none). */
export function watermarkConfigForPlotProfile(profile: PlotStampProfile): WatermarkConfig | null {
  const base: Omit<WatermarkConfig, "text" | "color"> = {
    rotation: 45,
    fontSize: 56,
    opacity: 0.22,
  };
  switch (profile) {
    case "for-construction":
      return { ...base, text: "FOR CONSTRUCTION", color: "#b91c1c" };
    case "bid-set":
      return { ...base, text: "BID SET", color: "#1d4ed8" };
    case "preliminary":
      return { ...base, text: "PRELIMINARY — NOT FOR CONSTRUCTION", color: "#c2410c", fontSize: 40 };
    case "record-set":
      return { ...base, text: "RECORD SET", color: "#047857" };
    default:
      return null;
  }
}
