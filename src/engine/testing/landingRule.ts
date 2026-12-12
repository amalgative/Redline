/**
 * **THE LANDING RULE — how a change to a PORTABLE file crosses from one repo to
 * the other.** Printed by every gate that holds a file byte-identical to Draft.
 *
 * ## Why it is a module and not a sentence in each gate
 *
 * Adopted by the owner on 2026-09-11, and on 2026-09-13 it was found in **one of the
 * two repos only**: Draft's `portableDrift.test.ts` carried it (`91adf191`),
 * Redline carried it nowhere. A rule whose whole subject is keeping two repos in
 * step, living in one of them, is the asymmetry it exists to name — and the
 * relay that carried the approval here could not act on it, correctly, because a
 * peer session's word is not the owner's. The owner confirmed it directly on
 * 2026-09-13 and asked for it mirrored.
 *
 * ⚠⚠ **Redline has FIVE assertions that can print it, across three files**
 * (`portableDrift`, `plotDrift`, `chooserDrift` ×3), against Draft's one. Five
 * pasted copies is how one of them gets reworded alone — CLAUDE.md's copies
 * rule — so there is one text here, and `landingRule.test.ts` fails if a gate
 * that pins a file byte-identical to Draft stops printing it.
 * ⚠⚠⚠ **And the count was WRONG when this was first written — "four".** The
 * guard went red on its very first run: `chooserDrift` has THREE such gates,
 * and `fileDialogRequest.ts`'s had been missed. The copies rule, caught by the
 * instrument built to enforce it, before it was committed.
 *
 * ⚠ The PROCEDURE is word-for-word Draft's, so a red gate in either repo tells
 * the reader the same thing. Change it in both, as a landing.
 *
 * ⚠⚠ **ONE DELIBERATE DEPARTURE, AND IT IS A NUMBER.** Draft's text ends its
 * second bullet *"…which is how the two copies of FileChooser.tsx came to differ
 * by 630 lines."* Measured 2026-09-13 against Draft's `origin/main` `0e28c566`:
 * **839 changed lines** (`diff | grep -c '^[<>]'`). And Redline's own
 * `chooserDrift.test.ts` records ~429 of an earlier difference as DELIBERATE —
 * divergence 3, the footer layout, the owner's taste — not as something
 * forgotten. So the figure is stale in both repos, and the example is contested
 * as an instance of the bullet it illustrates. A hand-written count inside a
 * message printed by four gates is exactly what CLAUDE.md says belongs in a
 * command instead; it was left out rather than updated.
 * ▶ **Owed in Draft**, as a landing: drop or re-measure the 630.
 */
export const LANDING_RULE = [
  "⛔⛔ A DIFFERENCE HERE IS EXPECTED, BRIEFLY, DURING A DELIBERATE CHANGE. The owner adopted the landing rule on",
  "2026-09-11 and it is the procedure now, not a proposal:",
  "",
  "    Two commits naming each other. The SECOND repo's gate is EXPECTED red between them.",
  "",
  "So a red here means one of two things, and they are not the same:",
  "  · a landing is in flight — find the commit in the OTHER repo that names this one, and land the",
  "    matching half. The window is meant to be short and is meant to be red.",
  "  · nobody is landing anything — then a change was made to a PORTABLE control in one repo and",
  "    forgotten in the other, which is how two copies of one control drift apart unnoticed.",
  "",
  "⚠ Do NOT 'fix' this by copying bytes across without the paired commit: the rule exists so that the",
  "two halves can be found from either side afterwards. And do not delete the gate — an UNGATED file is",
  "not a free one, it is one nothing will tell you about.",
].join("\n");
