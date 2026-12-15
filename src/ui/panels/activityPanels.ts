import type { PanelIconId } from "../icons";
import { VERSION } from "../../version";
import { visible as stageVisible, enabled as stageEnabled, badged as stageBadged, type Stage } from "../../licensing/core/stage.ts";
import type { Channel } from "../../licensing/core/types.ts";

/**
 * Canonical activity-bar panel list (owner-ordered, spec §2.0 / §23 role
 * workspaces). Single source of truth shared by the ActivityBar rail and the
 * Window ▸ Activity Bar menu so the two never drift.
 *
 * ⚠⚠ **`stage` replaced `enabled: boolean` on 2026-08-18, because a boolean
 * cannot answer the question a BETA BUILD asks.** The old rule — unfinished
 * panels render disabled with a reason — is a discipline aimed at developers,
 * and for them it is right: a rail that hides what does not exist tells you
 * nothing about what the product will be. To a stranger the same rail is twelve
 * greyed icons, which is what a product looks like when it is not ready, and
 * "coming soon" on a screen somebody paid for is a roadmap commitment with a
 * date attached in the reader's head.
 *
 * So the inventory survives and gains an audience:
 *   shipped  — everywhere
 *   preview  — dev + beta, badged; HIDDEN in release
 *   planned  — dev only, disabled, with its reason intact
 *   internal — dev only
 *
 * A developer still sees the whole roadmap on the rail. `isPanelVisible` and
 * `isPanelEnabled` resolve it against this build's channel.
 */
export interface ActivityPanelDef {
  id: PanelIconId;
  label: string;
  stage: Stage;
  /**
   * ⚠⚠ **BUILT, AND DELIBERATELY NOT IN THIS RELEASE — the owner's "defer to 1.1".**
   * A deferred panel keeps its real `stage` in the DEV channel (so the work stays
   * reachable and its probes keep running) and resolves as `planned` — hidden —
   * on beta, rc and release. See {@link effectiveStage}.
   *
   * ⚠ Why a field here and not a new `Stage`: `licensing/core/stage.ts` is
   * VENDORED from `amalgative-support/licence` (*"DO NOT EDIT HERE"*), and that
   * hub is shared by three products. `planned` cannot express this on its own —
   * `enabled(planned, dev)` is false, so a built panel marked `planned` would be
   * unclickable in the dev server too. This composes the vendored rules
   * unchanged. If a second product needs "deferred", it belongs in the hub.
   *
   * The value names the release it is deferred to, so the reason is not lost.
   */
  deferred?: string;
  /**
   * ⚠⚠ **HIDDEN IN THE BROWSER BUILD — owner, 2026-09-23.** redline.amalgative.com is an
   * https page, and an https page cannot reach the `http://` server on a firm's network that
   * a Huddle or a Plan Room lives on, so a web tester would meet a panel that can never
   * connect. Like {@link deferred} it never acts on the DEV channel — the dev server is a
   * plain browser too, and hiding the panel there would take its probes with it — and on
   * beta, rc and release it resolves as `planned` (hidden) unless the host is the desktop
   * app. The value says why, so the reason is not lost.
   * ⚠ This is the OPPOSITE of the 2026-09-14 web rule for single commands (*"visible,
   * disabled, and SAY 'desktop app'"*) — for a whole panel whose every control needs a
   * server, the owner chose hidden.
   */
  desktopOnly?: string;
  /**
   * Why a disabled panel is disabled — shown on the rail icon and the Window
   * menu row.
   *
   * ⚠⚠ **Required for every entry that is not `shipped`, and a test enforces it.**
   * Both surfaces previously said only *"coming soon"* (the rail) or nothing at
   * all (the menu), so four greyed icons were indistinguishable from four broken
   * ones — the user cannot tell "not built" from "clicked it and nothing
   * happened". This codebase already applies the opposite rule elsewhere: the
   * Folder panel's disabled button names the command that fixes it, and
   * `permissionsUi.test.ts` asserts a disabled control's tooltip IS the engine's
   * own refusal sentence.
   *
   * ⚠ Say what it WILL be or what it needs, never just that it is missing —
   * "not built yet" alone is the generic message this replaced.
   * ⚠ Lower-case, and NO leading dash: every surface already renders
   * `<label> — <reason>`, so a reason starting with its own dash reads
   * "Collaboration — Not built yet — live collaboration…". Caught on screen,
   * not by any test.
   */
  reason?: string;
}

export const ACTIVITY_PANELS: ActivityPanelDef[] = [
  { id: "files", label: "Folder", stage: "shipped" },
  { id: "pages", label: "Pages", stage: "shipped" },
  { id: "bookmarks", label: "Bookmarks", stage: "shipped" },
  { id: "layers", label: "Layers", stage: "shipped" },
  { id: "ai", label: "AI", stage: "shipped" },
  { id: "flags", label: "Flags", stage: "shipped" },
  { id: "forms", label: "Forms", stage: "shipped" },
  { id: "links", label: "Links", stage: "shipped" },
  { id: "measurements", label: "Measurements", stage: "shipped" },
  { id: "properties", label: "Properties", stage: "shipped" },
  { id: "redaction", label: "Redaction", stage: "shipped" },
  { id: "search", label: "Search", stage: "shipped" },
  { id: "sets", label: "Sets", stage: "shipped" },
  { id: "signatures", label: "Signatures", stage: "shipped" },
  { id: "spaces", label: "Spaces", stage: "shipped" },
  { id: "stitching", label: "Stitching", stage: "shipped" },
  /**
   * ⚠⚠ **`preview`, NOT `shipped` — "built enough to try, HIDDEN in release".**
   * The panel dials, mints ops and rosters, and all four modules under it are
   * tested. **No two-client session has ever been proven** — that is §H12.7's
   * gate and it needs the server product running. Marking this `shipped` would
   * put *"live collaboration works"* in the Command Register on nobody's
   * evidence.
   */
  /**
   * ⚠⚠ **THE REASON WAS FALSE AND THE STATUS WAS RIGHT, WHICH IS THE WORST
   * COMBINATION.** It said *"a two-client session is unproven"*; one has been
   * proven since 2026-09-10 — `probe-h127-tworoom.mjs`, 12/12, inside the
   * suite, including a live drag. `register-gaps.mjs` keys `unbuilt` off
   * `p.stage !== "shipped"`, so the Register row stays `signposted` either way —
   * and it would have carried a sentence contradicting the evidence.
   * ▶ Every remaining reason is a CLOUD reason. On self-hosted the gate is
   * fully passed; promoting the stage is a shipping decision about what one
   * flag covering two deployments should claim, not an engineering one.
   */
  /**
   * Huddles (`collaboration`) — self-hosted collaboration (`spec.md` §63).
   * Graduated to `shipped`; remains `desktopOnly` so HTTPS web builds hide it
   * (`https://` cannot reach a firm's `http://` LAN Huddle server).
   */
  {
    id: "collaboration",
    label: "Huddles",
    stage: "shipped",
    desktopOnly: "an https page cannot reach a Huddle server on your firm's network",
  },
  /**
   * Plan Room (`planroom`) — self-hosted Plan Rooms (`spec.md` §64) including
   * in-place check-in slip-sheet, compare, and markup impact flagging (§64.8–§64.9).
   * Graduated to `shipped`; remains `desktopOnly` for the same HTTPS constraint.
   */
  {
    id: "planroom",
    label: "Plan Room",
    stage: "shipped",
    desktopOnly: "an https page cannot reach a Plan Room server on your firm's network",
  },
  { id: "toolbox", label: "Takeoff Hanger", stage: "shipped" },
  { id: "stamp-collection", label: "Stamp Collection", stage: "shipped" },
  { id: "version-control", label: "Version Control", stage: "shipped" },
  /**
   * 3D Model (`3d-model`) — glTF/GLB WebGL viewport + canvas→tree raycast picking,
   * IFC hierarchy + Pset tree, drag-to-place & 3D window persistence, U3D 3D PDF
   * creation, and honest PRC/U3D reporting (`spec_hard.md` §H10).
   */
  {
    id: "3d-model",
    label: "3D Model",
    stage: "shipped",
  },
  { id: "audit-log", label: "History", stage: "shipped" },
  /**
   * **Palettes (`color-palettes`) — promoted to `shipped`.**
   *
   * Colour palettes (2026-09-20), `Feature_list.md` §725 custom line styles
   * (`lineStyleSets.ts` / `lineStylePath.ts` / `lineStyleChoices.ts`) and §796
   * custom hatch patterns + `.pat` import (`hatchSets.ts` / `patFile.ts` /
   * `hatchChoices.ts`) now ship end-to-end across the UI pickers, canvas
   * renderers, and PDF/XFDF export.
   */
  { id: "color-palettes", label: "Palettes", stage: "shipped" },
];

/**
 * Apply a user-defined id order to {@link ACTIVITY_PANELS}. Listed ids come
 * first (in the given order); any panel not in the list keeps its natural order
 * after them (so new panels appear even if the saved order predates them).
 * Empty order → the default list unchanged.
 */
export function orderActivityPanels(order: readonly string[]): ActivityPanelDef[] {
  /**
   * ⚠⚠ **The channel filter lives HERE, at the single producer.** The rail and
   * the Window ▸ Activity Bar menu both read this one function — which is why
   * this file exists at all ("so the two never drift") — so filtering here is
   * what closes BOTH doors at once. Filtering in the rail alone would hide an
   * icon while leaving the same panel openable from the menu.
   */
  const shown = ACTIVITY_PANELS.filter((p) => isPanelVisible(p)); // ⚠ not point-free — see visiblePanels()
  if (!order.length) return shown;
  const byId = new Map(shown.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const out: ActivityPanelDef[] = [];
  for (const id of order) {
    const p = byId.get(id as PanelIconId);
    if (p && !seen.has(id)) {
      out.push(p);
      seen.add(id);
    }
  }
  for (const p of shown) if (!seen.has(p.id)) out.push(p);
  return out;
}

/** Whether a panel shows on the activity-bar rail (absent id → visible). */
export function isActivityPanelVisible(
  vis: Record<string, boolean>,
  id: string,
): boolean {
  return vis[id] !== false;
}


/**
 * The channel a PANEL is gated against in this build.
 *
 * ## ⚠⚠⚠ THE DEV SERVER WAS A BETA BUILD, SO "VISIBLE IN DEV ONLY" MEANT "NEVER"
 *
 * This was `VERSION.channel`, which `version.json` sets to `"beta"` — and the
 * Vite dev server reads the same file. So there was no `dev` channel anywhere at
 * runtime: `stage.ts`'s *"Not built. Visible in dev only, so the inventory stays
 * honest"* could not happen, and a panel could not be hidden from testers while
 * staying usable to the person building it. Found 2026-09-13 when the owner
 * deferred Collaboration to 1.1 and asked for it hidden from 1.0 betas; fixed on
 * the owner's call to make the dev server a real `dev` channel.
 *
 * ⚠⚠ **FOR PANEL GATING ONLY, deliberately.** `redlineHost.ts` hands
 * `VERSION.channel` to the licensing core too, and changing what licensing sees
 * in the dev server would move the expiry and EULA behaviour that the probes
 * drive there. That is not what was asked, and it stays `VERSION.channel`.
 *
 * ⚠ `import.meta.env` is undefined under `node --test`, so this reads it through
 * optional chaining: unit tests resolve to `VERSION.channel`, exactly as before,
 * and pass an explicit channel where they mean to test one.
 */
export function panelChannel(): Channel {
  const env = (import.meta as { env?: { DEV?: boolean } }).env;
  return env?.DEV === true ? "dev" : VERSION.channel;
}

/**
 * The stage that governs a panel on a channel — its own, unless it is DEFERRED
 * and this is not the dev channel, in which case `planned`: hidden on beta, rc
 * and release, by the vendored rules, unmodified.
 */
export function effectiveStage(p: ActivityPanelDef, channel: Channel, desktop: boolean = isDesktopHost()): Stage {
  if (channel === "dev") return p.stage;
  return p.deferred || (p.desktopOnly && !desktop) ? "planned" : p.stage;
}

/**
 * Is this the desktop app (Tauri) rather than a browser? ⚠ Inlined rather than importing
 * `hasTauri` from `ipc/commands.ts`: this module is loaded by `tools/surface.mjs` under
 * bare node, and the IPC module drags in the Tauri API.
 */
export function isDesktopHost(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Is this panel shown at all in this build?
 *
 * ⚠ A release build simply does not have the panels that are not finished — no
 * greyed icons, no "coming soon". `channel` is a parameter so the rule can be
 * tested on every channel; callers leave it to {@link panelChannel}.
 */
export function isPanelVisible(p: ActivityPanelDef, channel: Channel = panelChannel(), desktop: boolean = isDesktopHost()): boolean {
  return stageVisible(effectiveStage(p, channel, desktop), channel);
}

/** Shown AND clickable. A `planned` panel is visible in dev but never openable. */
export function isPanelEnabled(p: ActivityPanelDef, channel: Channel = panelChannel(), desktop: boolean = isDesktopHost()): boolean {
  return stageEnabled(effectiveStage(p, channel, desktop), channel);
}

/** Should this carry a "Preview" badge? */
export function isPanelPreview(p: ActivityPanelDef, channel: Channel = panelChannel(), desktop: boolean = isDesktopHost()): boolean {
  return stageBadged(effectiveStage(p, channel, desktop), channel);
}

/** The panels this build shows, in order. */
export function visiblePanels(): ActivityPanelDef[] {
  /* ⚠ Not `.filter(isPanelVisible)` — `filter` passes the INDEX as the second
     argument, which would arrive as `channel` and be neither `dev` nor a real
     channel. A default parameter is only safe when nothing fills it. */
  return ACTIVITY_PANELS.filter((p) => isPanelVisible(p));
}
