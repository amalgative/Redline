import type { ColorFieldText } from "./common/ColorField";

/**
 * ⚠⚠ **Redline's words for the portable colour swatch.**
 *
 * `ColorField` is carried by both applications and may import nothing outside
 * `ui/common` — a string catalogue least of all. Draft supplies these from its
 * catalogue, memoised on the language; Redline has no i18n layer yet, so they
 * are LITERALS. **When Redline gains one, only this object changes.**
 *
 * ⚠ It lives in a module of its own rather than beside one caller, which is the
 * only way it differs from `THUMBNAIL_TEXT` in `App.tsx`: four files render a
 * `ColorField` and there are **fourteen** call sites between them, so a
 * constant belonging to any one of them would be imported by the other three.
 *
 * ⚠ Count it, do not read it:
 * `grep -rc '<ColorField' src/ui/ --include=*.tsx | grep -v ':0'`.
 * Draft's exemption note said *four Redline call sites* (it meant four FILES),
 * and this comment said *eleven* — counted off a truncated `grep -A 10`. Both
 * were written by someone looking straight at the output.
 *
 * ⚠ `customAria` is a FUNCTION because the host owns word order — English puts
 * the adjective first and French puts it last, and agrees it with the noun.
 * ⚠ It reads *Custom Fill colour* where it used to read *Fill colour custom*;
 * the old order was a template glued together inside the portable component,
 * and it was poor English in both applications.
 */
export const COLOR_FIELD_TEXT: ColorFieldText = {
  none: "None",
  custom: "Custom…",
  customAria: (label) => `Custom ${label}`,
};
