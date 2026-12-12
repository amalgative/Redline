// ⚠ VENDORED from amalgative-support/updater/src/ui/facts.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node updater/tools/sync.mjs "<this app>"
// Drift is caught by: node updater/tools/sync.mjs "<this app>" --check
import type { CSSProperties } from "react";

/**
 * The two-column facts grid both update surfaces use.
 *
 * ⚠⚠ **Inline, on tokens the consuming theme defines** (`--text-dim`), rather
 * than a class from `licensing.css`. That file is vendored from a different
 * module with its own release cadence, so borrowing a class from it would make
 * these panels' appearance change on somebody else's release — and it spells
 * its colour `--fg-dim`, which Draft's theme does not define at all.
 *
 * ⚠ **One copy, because there were two.** `UpdatePanel.tsx` and
 * `UpdatesSettings.tsx` each declared their own identical `FACTS`/`DT`/`DD`.
 * They never disagreed, but two definitions of one appearance is the shape that
 * eventually does — and the module is where the second copy stopped being free.
 */
/** `dd` carries a browser default margin that would break the grid's columns. */
export const DD: CSSProperties = { margin: 0 };
export const DT: CSSProperties = { color: "var(--text-dim)" };
export const FACTS: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "max-content 1fr",
  gap: "6px 16px",
  margin: "4px 0",
};

/**
 * ⚠⚠⚠ **THE CSS CONTRACT — undeclared until 2026-08-29, and a peer's guard is
 * what declared it.**
 *
 * These components style themselves with INLINE styles for anything specific to
 * them, but they use four of the host's classes for chrome:
 *
 * | class | used for | present in |
 * |---|---|---|
 * | `btn` | every button | Draft, Redline, Sequence |
 * | `hint` | secondary explanatory text | Draft, Redline, Sequence |
 * | `spacer` | the footer's flexible gap | Draft, Redline, Sequence |
 *
 * ⛔⛔ **THE AFFIRMING BUTTON'S CLASS IS NOT IN THAT LIST, AND THE FIRST VERSION
 * OF THIS FILE GOT IT WRONG IN AN INSTRUCTIVE WAY.**
 *
 * It declared `btn-primary` REQUIRED, because Draft uses it. Redline's className
 * guard had just gone red on the vendored file, and the obvious reading was
 * "Redline is missing a class". **It is not.** Redline's session measured it and
 * the two applications resolved the identical defect in OPPOSITE directions,
 * each recorded in its own `tokens.css`:
 *
 * | | `btn` | affirming |
 * |---|---|---|
 * | Draft (decided 2026-08-13) | NEUTRAL — elevated bg, border | `.btn.btn-primary`, accent fill |
 * | Redline (2026-08-26) | **ACCENT FILL** — borderless, weight 600 | `.btn` itself; `btn-primary` DELETED as a rule that "duplicated a rule that already applied" |
 *
 * ⚠⚠ **So `btn` ticks in all three and means the OPPOSITE thing in two of
 * them.** The tick was the defect, not the missing class. Measured: `btn-primary`
 * appears in zero Redline components outside this module — every affirming action
 * there, in eight dialogs, is a plain `btn`.
 *
 * ⚠ Declaring it required would have made the module permanently and correctly
 * red in a repository that had deliberately deleted it three days earlier. **That
 * is writing the assumption down rather than removing it.**
 *
 * ✅ So the affirming class is HOST-SUPPLIED, exactly as `text` is, and for
 * exactly the reason: an app with its own button language supplies it. Draft
 * passes `"btn btn-primary"`, Redline passes `"btn"`. Nobody adds CSS, nobody
 * reverses a documented design decision, and the module stops asserting a visual
 * vocabulary its hosts do not share. **Redline's session found this and the
 * design is theirs.**
 *
 * ⚠ **Deliberately NOT solved by shipping `updater.css`**, though `licence`
 * ships `licensing.css` and that would be the precedent. These four are the
 * HOST's chrome — a vendored stylesheet redefining `.btn` would override the
 * application's own buttons everywhere, which is the opposite of what a guest
 * module should do. `licensing.css` gets away with it because every class in it
 * is `lic-` prefixed and owned by that module.
 *
 * ⚠⚠ **A VENDORED COMMENT MUST NOT NAME A HOST'S FILE IN BACKTICKS**, and this
 * one did — twice. It named Redline's className test, Draft's own test-reference
 * guard went red on the next sync because that file exists in Redline and not in
 * Draft; the paragraph EXPLAINING the fix then quoted the same filename in
 * backticks and was caught again by the identical guard.
 *
 * Three repositories carry path-and-test-name guards, so a cross-repo reference
 * in a file synced to all of them needs a PERMANENT exemption in every one, for
 * ever. Naming the guard in prose says the same thing and costs nobody an
 * exemption.
 *
 * ⚠ So the contract is: **an app taking this module must define these four.**
 * Stated here rather than in a README because this is the file the components
 * import, and a contract in a document is one nobody reads at the moment it
 * matters.
 */
/**
 * ⚠⚠⚠ **A CLASS RESOLVING IN EVERY HOST IS NOT A CLASS MEANING THE SAME THING
 * IN EVERY HOST — and `btn` is the proof.**
 *
 * It resolves in all three, which is why the first version of this list ticked
 * it and moved on. But Draft's `.btn` is NEUTRAL and Redline's is an ACCENT
 * FILL, and the two apps reached that from the same starting point by opposite
 * routes: Draft folded `.tool`'s neutral look into `.btn` and put the accent on
 * `.btn-primary`; Redline kept `.tool` neutral and put the accent on `.btn`.
 * Same two visual roles, same source idiom, two spellings — **neither is wrong
 * and neither can be the module's assumption.**
 *
 * ⚠ So this list means *"these names resolve"*, NOT *"these names look alike"*.
 * Anything whose APPEARANCE the module depends on belongs on the host contract
 * instead, the way `affirmingButtonClass` and `text` do. A future component
 * assuming `.btn` means "neutral" repeats this exactly.
 */
export const REQUIRED_HOST_CLASSES = ["hint", "spacer"] as const;

/**
 * ⚠⚠ **`btn` LEFT THIS LIST once both button classes became host-supplied.**
 * Nothing in the module renders a literal `btn` any more — the affirming and
 * neutral classes both arrive as props, because their APPEARANCE is what the
 * module depends on and appearance is exactly what a name cannot promise.
 * `hint` and `spacer` stay: the module depends on them existing, not on any
 * particular look.
 */
