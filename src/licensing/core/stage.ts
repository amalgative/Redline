// ⚠ VENDORED from amalgative-support/licence/src/core/stage.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
import type { Channel } from "./types.ts";

/**
 * How finished a feature is — the field that decides whether a stranger sees it.
 *
 * ⚠⚠ **This REPLACES a deliberate house convention, and the reasoning matters.**
 * All three apps render unfinished features *disabled with a reason* rather than
 * hidden. Sequence says why: *"a rail that hides what does not exist tells you
 * nothing about what the product will be, and a spec promise you can see on
 * screen is much harder to quietly drop than one buried in a document."*
 *
 * That is right, and its audience is **the developer**. It is a discipline aimed
 * inward, and it should stay. But the same screen says something else to a
 * stranger: twelve greyed icons is what a product looks like when it is not
 * ready, and "coming soon" on a screen somebody paid for is a roadmap commitment
 * with a date attached in the reader's head.
 *
 * So the inventory survives and gains an audience. `planned` entries keep their
 * `reason` and their spec reference and stay visible in a dev build — a
 * developer still sees the whole roadmap on the rail — while a release build
 * shows only what works.
 */
export type Stage =
  /** Built and finished. Visible everywhere. */
  | "shipped"
  /** Built enough to try. Visible in dev and beta, HIDDEN in release. */
  | "preview"
  /** Not built. Visible in dev only, so the inventory stays honest. */
  | "planned"
  /** Never visible outside a dev build. */
  | "internal";

/**
 * ⚠⚠ **Two INDEPENDENT questions, never one enum.**
 *
 * "Not built yet" and "not paid for" are completely different, and collapsing
 * them produces the worst outcome available: a paying customer told their
 * purchase is *coming soon*, or a trial user shown nothing to buy. Collaboration
 * is currently both — partly unbuilt, and the thing a licence unlocks — which is
 * exactly why it must not be one field.
 *
 * `stage` answers "does the code exist". Entitlement answers "may this user run
 * it", and arrives at GA; in beta nothing is gated on it.
 */
export interface Staged {
  readonly stage: Stage;
  /**
   * Why it is not available, for anything not `shipped`.
   *
   * ⚠ Required by the apps' own tests, and rightly: a greyed row that does not
   * say why is the worst kind — it names something the user wants, refuses it,
   * and offers nothing to do instead.
   */
  readonly reason?: string;
}

/** Is this feature visible at all, in a build on this channel? */
export function visible(stage: Stage, channel: Channel): boolean {
  if (stage === "shipped") return true;
  if (channel === "dev") return true;
  // `rc` is a release candidate: it must look like the release it is testing,
  // or the thing being tested is not the thing that ships.
  if (channel === "beta") return stage === "preview";
  return false;
}

/** Visible AND usable? A `planned` entry shows in dev but must not be clickable. */
export function enabled(stage: Stage, channel: Channel): boolean {
  return visible(stage, channel) && (stage === "shipped" || stage === "preview");
}

/** Should this carry a "Preview" badge? */
export function badged(stage: Stage, channel: Channel): boolean {
  return visible(stage, channel) && stage === "preview";
}

/**
 * Filter any list of staged things for a channel.
 *
 * ⚠ Hiding a rail icon is not enough on its own. A feature is hidden when EVERY
 * door to it is gone — the panel, the menu entry, the command id, the
 * keybinding, the settings section and the search index. Use this at each of
 * them; a command that is merely absent from a menu is still typeable.
 */
export function visibleIn<T extends Staged>(items: readonly T[], channel: Channel): T[] {
  return items.filter((i) => visible(i.stage, channel));
}
