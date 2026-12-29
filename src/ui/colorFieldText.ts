import { useMemo } from "react";
import type { ColorFieldText } from "./common/ColorField";
import { useT } from "./useT";

/**
 * ⚠⚠ **Redline's words for the portable colour swatch.**
 *
 * `ColorField` is carried by both applications and may import nothing outside
 * `ui/common` — a string catalogue least of all. Draft supplies these from its
 * catalogue, memoised on the language; Redline provides both the static English
 * constant (for non-React/legacy callers) and `useColorFieldText()` bound to
 * the active UI locale across all 20 supported languages.
 *
 * ⚠ `customAria` is a FUNCTION because the host owns word order — English puts
 * the adjective first and French puts it last, and agrees it with the noun.
 */
export const COLOR_FIELD_TEXT: ColorFieldText = {
  none: "None",
  custom: "Custom…",
  customAria: (label) => `Custom ${label}`,
};

/** Memoised, locale-aware `<ColorField>` labels bound to `useT()`. */
export function useColorFieldText(): ColorFieldText {
  const tr = useT();
  return useMemo<ColorFieldText>(
    () => ({
      none: tr("colorField.none"),
      custom: tr("colorField.custom"),
      customAria: (label) => tr("colorField.customAria", { label }),
    }),
    [tr],
  );
}
