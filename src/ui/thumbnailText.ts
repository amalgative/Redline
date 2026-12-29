import { useMemo } from "react";
import type { ThumbnailText } from "./common/ChooserThumbnail";
import { useT } from "./useT";

/**
 * Redline's words for the portable `ChooserThumbnail` component.
 *
 * `ChooserThumbnail` is byte-identity gated against Draft's copy (`chooserDrift`
 * in both repos), so it may import nothing outside `ui/common`. Redline exports
 * both the static English fallback and `useThumbnailText()` bound to `useT()`
 * across all 20 supported languages.
 */
export const THUMBNAIL_TEXT: ThumbnailText = {
  previewUnavailable: "Preview unavailable",
  noPreview: "No preview",
  previousPage: "Previous page",
  nextPage: "Next page",
  previewZoom: "Preview zoom",
  fit: "Fit",
  noNamedPreview: (label) => `No ${label} preview`,
};

/** Memoised, locale-aware `<ChooserThumbnail>` labels bound to `useT()`. */
export function useThumbnailText(): ThumbnailText {
  const tr = useT();
  return useMemo<ThumbnailText>(
    () => ({
      previewUnavailable: tr("thumb.previewUnavailable"),
      noPreview: tr("thumb.noPreview"),
      previousPage: tr("thumb.previousPage"),
      nextPage: tr("thumb.nextPage"),
      previewZoom: tr("thumb.previewZoom"),
      fit: tr("thumb.fit"),
      noNamedPreview: (label) => tr("thumb.noNamedPreview", { label }),
    }),
    [tr],
  );
}
