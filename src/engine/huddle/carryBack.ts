import type { Layer, LayerId } from "../scene/layer";
import type { Markup, MarkupId } from "../scene/markup";
import { history as appHistory, type Command, type History } from "../commands/history";
import { sceneOf, useSceneStore } from "../../state/sceneStore";

/**
 * §63.10 — **carrying a finished Huddle's markups back into your own copy.**
 * `docs/COLLAB_PLAN.md` H1.8, the ENGINE half: a merge plan and one undoable
 * apply. No UI, no HTTP — the caller fetches the round's final snapshot
 * (servers docs/HUDDLE.md §A5.1: `GET …/final?round=n` serves the frozen
 * RoomSnapshot verbatim), reads one document out of it with `snapshotMarkups` /
 * `snapshotLayers` at the WIRE docId, and hands the result here beside the
 * local scene it wants to merge into.
 *
 * ## ⚠⚠⚠ "CHANGED LOCALLY" CANNOT BE READ OFF A MARKUP — IT NEEDS A BASELINE
 *
 * §63.10 keeps the local markup *"where the same markup … has been changed
 * locally since it was last synced"*. Nothing in the data says that:
 *
 * - `Markup` carries `createdAt` and **no modification time** (`MarkupMeta` in
 *   `engine/scene/markup.ts`; the only `modifiedAt` is on a `Reply`, and it is
 *   the PDF's `/M`, kept for fidelity and interpreted by nothing).
 * - The final snapshot carries **no per-markup stamps** — the RoomSnapshot is
 *   `markups[docId] = Markup[]` plus a room-wide `clock`. The Lamport stamps
 *   live on ops, which the snapshot does not keep.
 *
 * ▶ **So "changed" is decided THREE-WAY, against a {@link CarryBackInput.base}
 * the caller supplies: the markups (and layers) this copy last agreed with the
 * Huddle on.** A markup is "changed locally" when the copy's version differs
 * from the base's, and "changed in the Huddle" when the snapshot's does.
 * Equality is STRUCTURAL ({@link sameMarkup}), not by reference — a markup that
 * crossed the wire is a new object with the same content, and one that lost an
 * `undefined`-valued key in JSON is the same markup.
 *
 * ⚠⚠ **Nothing records that base yet**, and this file does not pretend to. The
 * two honest sources are (a) the final snapshot of the LAST carry-back of this
 * Huddle into this copy, and (b) the room state the copy held when it left the
 * Huddle (collabSync's baseline, if a caller persists it). Both are the
 * caller's to keep.
 *
 * ⚠⚠ **Without a base, this fails SAFE, not clever.** Every markup present on
 * both sides with different content is a CONFLICT (the copy keeps its own and
 * the Huddle's is listed), because with no ancestor there is no telling which
 * side moved — and §63.10's first rule is *"it never silently overwrites local
 * work"*. The cost is a longer *"Not brought in"* list, which is a click each;
 * the alternative cost is somebody's edit gone.
 *
 * ## THE RULES, per markup id (L = the copy, H = the Huddle, B = the base)
 *
 * | L | H | B | result |
 * |---|---|---|---|
 * | = H | = L | any | nothing — already the same |
 * | ✓ | ✓ | = L | **update** — only the Huddle changed it |
 * | ✓ | ✓ | = H | nothing — only the copy changed it; the local edit stands |
 * | ✓ | ✓ | differs from both | **conflict** `both-changed` — local stays, H listed |
 * | ✓ | ✓ | absent (base given) | **conflict** `no-common-ancestor` |
 * | ✓ | ✓ | no base at all | **conflict** `no-baseline` |
 * | — | ✓ | = H | nothing — the copy deleted it and the Huddle did not touch it |
 * | — | ✓ | ≠ H | **conflict** `deleted-here-changed-there` — the deletion stands, H listed |
 * | — | ✓ | absent / no base | **add** |
 * | ✓ | — | ✓ | **listed** in `deletedInHuddle`, NEVER removed (§63.10) |
 * | ✓ | — | absent (base given) | nothing — the copy added it after the base |
 * | ✓ | — | no base at all | **listed** in `notInHuddle` — deleted there or never there, unknowable |
 *
 * ⚠ The third row goes further than §63.10's literal text, which lists the
 * Huddle's version whenever the local one "has been changed locally". Where the
 * Huddle did NOT change it, the Huddle's version is the base — listing it would
 * offer a revert of the user's own edit dressed as a Huddle change. A conflict
 * here means BOTH sides moved.
 *
 * ⚠⚠ **Markups deleted in the Huddle are LISTED, NOT DELETED** — §63.10
 * verbatim, and the reason is the same rule: a deletion somebody else made is
 * not a reason to remove the copy's markup silently. {@link takeFromHuddle}
 * removes one when the user asks.
 *
 * ## LAYERS
 *
 * - A Huddle layer the copy lacks is ADDED when a markup being brought in
 *   references it (or the markup would arrive on a layer that does not exist),
 *   or when it is new in the Huddle (not in the base; with no base, every such
 *   layer counts as new). Appended after the copy's own, in the Huddle's order.
 * - ⚠ **The copy's own layers are never renamed, reordered, re-flagged or
 *   removed.** On the wire layers are whole-list LWW, so there is no per-layer
 *   history to three-way merge, and a layer's visible / locked / printable are
 *   how THIS person looks at THEIR copy. A Huddle rename of a shared layer is
 *   therefore not carried back, and not listed either — a stated limit.
 *
 * ## ⚠⚠ ONE UNDOABLE STEP, ON THE APP'S OWN HISTORY
 *
 * {@link applyCarryBack} executes ONE `Command` on the document `History`
 * (the singleton by default), labelled per §63.10 — *"Brought in 143 markups
 * from Huddle 'Level 2 coordination'"*. Its `undo()` is ID-SCOPED on
 * `markupReconcile.ts`'s discipline: it removes exactly the ids it added,
 * restores exactly the objects it replaced, and removes exactly the layers it
 * appended, all from arrays DERIVED FROM THE CURRENT SCENE — never a snapshot
 * written back, which would delete anything that arrived in between.
 * Nothing touches the file on disk; the scene store is marked by the edit like
 * any other, and the file changes on save.
 *
 * ⚠ The selection is deliberately left alone. Selecting 143 imported markups
 * would make the next keypress act on all of them.
 *
 * ## ⚠ A PLAN CAN GO STALE, AND APPLYING A STALE ONE WOULD BE THE OVERWRITE
 *
 * The UI shows a plan and the user clicks later. If they edited a markup in
 * between, an `update` built on the old version would silently replace their
 * new edit — exactly what §63.10 forbids. So apply RE-CHECKS every id it would
 * touch against the live scene and refuses the whole plan (`stale`, naming the
 * ids) rather than applying part of it. Re-planning is pure and cheap.
 *
 * ## ⛔ WHAT THE DATA CANNOT HONOUR (stated, not papered over)
 *
 * - With no base, a markup the user DELETED locally that the Huddle still has is
 *   indistinguishable from one the copy never had, so it comes back as an
 *   `add`. The deletion is visible in the undo and the markup can be deleted
 *   again; nothing is lost, but the copy is not what the user left.
 * - Groups and connectors (`groupId`, `endAttach`) are per-markup fields, so a
 *   conflict can leave a group half from each side.
 * - A brought-in markup whose layer is in NEITHER side's list keeps its
 *   `layerId`; `effectiveHidden` already treats an unknown layer as visible.
 * - The final snapshot's tombstones (servers `markupTombstones`, persistence
 *   only and not mirrored in `collabProtocol.ts`) would let `notInHuddle` be
 *   split into "deleted there" and "never there" without a base. Not read here.
 */

/* ── inputs ──────────────────────────────────────────────────────────────── */

/** One side of the merge — a document's markups and layers. */
export interface CarryBackSide {
  markups: readonly Markup[];
  layers: readonly Layer[];
}

export interface CarryBackInput {
  /** The round's FINAL snapshot of this document, read at the wire docId. */
  huddle: CarryBackSide;
  /** The user's copy, as its scene holds it now. */
  local: CarryBackSide;
  /**
   * What this copy and the Huddle last agreed on. ⚠ `null`/absent means NO base
   * is known, and every disagreement becomes a conflict — see the header.
   */
  base?: CarryBackSide | null;
}

/* ── the plan ────────────────────────────────────────────────────────────── */

export type ConflictKind =
  /** Both sides changed it since the base. */
  | "both-changed"
  /** The copy deleted it; the Huddle changed it. The deletion stands. */
  | "deleted-here-changed-there"
  /** A base was given but did not hold this id, and the two sides differ. */
  | "no-common-ancestor"
  /** No base was given, and the two sides differ. */
  | "no-baseline";

/** A markup NOT brought in — the copy keeps its own, the Huddle's is offered. */
export interface CarryBackConflict {
  id: MarkupId;
  kind: ConflictKind;
  /** What the copy keeps. `null` = the copy deleted it. */
  local: Markup | null;
  /** The Huddle's version — {@link takeFromHuddle} brings it in. */
  huddle: Markup;
}

/** A markup the Huddle deleted and the copy still has. Listed, never removed. */
export interface DeletedInHuddle {
  local: Markup;
  /** Whether the copy changed it since the base. */
  changedLocally: boolean;
}

export interface CarryBackPlan {
  /** In the Huddle, not in the copy — brought in, in the Huddle's order. */
  add: Markup[];
  /** The Huddle changed it and the copy did not — replaced in place. */
  update: { before: Markup; after: Markup }[];
  /** Huddle layers the copy gains. */
  addLayers: Layer[];
  /** *"Not brought in"* (§63.10). */
  conflicts: CarryBackConflict[];
  /** Deleted in the Huddle, still in the copy — LISTED (§63.10), not removed. */
  deletedInHuddle: DeletedInHuddle[];
  /**
   * Only with no base: in the copy, not in the Huddle, and whether the Huddle
   * deleted it or never had it cannot be told. Kept; listed for the UI to say so.
   */
  notInHuddle: Markup[];
  /** Ids on both sides that already agree. */
  unchanged: number;
  /** Whether a base decided "changed", or its absence made every difference a conflict. */
  baseline: "recorded" | "none";
  /** The Huddle's layer list, kept so taking a conflict can bring its layer too. */
  huddleLayers: readonly Layer[];
}

/* ── equality ────────────────────────────────────────────────────────────── */

/**
 * JSON with sorted keys, so key ORDER does not make two markups differ and an
 * `undefined`-valued key reads as absent — which is what it becomes on the wire.
 */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => {
    if (x && typeof x === "object" && !Array.isArray(x)) {
      const o = x as Record<string, unknown>;
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(o).sort()) sorted[k] = o[k];
      return sorted;
    }
    return x;
  });
}

/** Same content, whatever the object identity or key order. */
function same(a: unknown, b: unknown): boolean {
  return a === b || canonical(a) === canonical(b);
}

/* ── planning ────────────────────────────────────────────────────────────── */

/** Build the merge plan. Pure: reads its inputs, writes nothing. */
export function planCarryBack(input: CarryBackInput): CarryBackPlan {
  const { huddle, local } = input;
  const base = input.base ?? null;
  const L = new Map(local.markups.map((m) => [m.id, m]));
  const H = new Map(huddle.markups.map((m) => [m.id, m]));
  const B = base ? new Map(base.markups.map((m) => [m.id, m])) : null;

  const plan: CarryBackPlan = {
    add: [],
    update: [],
    addLayers: [],
    conflicts: [],
    deletedInHuddle: [],
    notInHuddle: [],
    unchanged: 0,
    baseline: base ? "recorded" : "none",
    huddleLayers: huddle.layers,
  };

  /* The Huddle's side, in the Huddle's order — so `add` lands in that order. */
  for (const h of huddle.markups) {
    const l = L.get(h.id);
    const b = B?.get(h.id);
    if (l) {
      if (same(l, h)) {
        plan.unchanged += 1;
      } else if (!B) {
        plan.conflicts.push({ id: h.id, kind: "no-baseline", local: l, huddle: h });
      } else if (!b) {
        plan.conflicts.push({ id: h.id, kind: "no-common-ancestor", local: l, huddle: h });
      } else if (same(l, b)) {
        plan.update.push({ before: l, after: h });
      } else if (same(h, b)) {
        /* Only the copy moved: its edit stands, and there is nothing to list —
           the Huddle's version IS the base. See the header's table. */
      } else {
        plan.conflicts.push({ id: h.id, kind: "both-changed", local: l, huddle: h });
      }
      continue;
    }
    /* Not in the copy. */
    if (b) {
      if (!same(h, b)) plan.conflicts.push({ id: h.id, kind: "deleted-here-changed-there", local: null, huddle: h });
      /* else: deleted here, untouched there — the deletion stands, unlisted. */
      continue;
    }
    plan.add.push(h);
  }

  /* The copy's side: what the Huddle does not have. ⚠ Never removed. */
  for (const l of local.markups) {
    if (H.has(l.id)) continue;
    if (!B) {
      plan.notInHuddle.push(l);
      continue;
    }
    const b = B.get(l.id);
    if (b) plan.deletedInHuddle.push({ local: l, changedLocally: !same(l, b) });
    /* else: added in the copy after the base — the copy's own, unlisted. */
  }

  /* Layers: add the Huddle's that the copy lacks, when needed or new. */
  const localLayerIds = new Set(local.layers.map((l) => l.id));
  const baseLayerIds = base ? new Set(base.layers.map((l) => l.id)) : null;
  const needed = new Set<LayerId>();
  for (const m of plan.add) if (m.layerId) needed.add(m.layerId);
  for (const u of plan.update) if (u.after.layerId) needed.add(u.after.layerId);
  for (const layer of huddle.layers) {
    if (localLayerIds.has(layer.id)) continue;
    const isNew = !baseLayerIds || !baseLayerIds.has(layer.id);
    if (isNew || needed.has(layer.id)) plan.addLayers.push(layer);
  }

  return plan;
}

/* ── the one command ─────────────────────────────────────────────────────── */

interface Changes {
  add: readonly Markup[];
  update: readonly { before: Markup; after: Markup }[];
  /** Only {@link takeFromHuddle} removes — a Huddle deletion the user took. */
  remove: readonly Markup[];
  addLayers: readonly Layer[];
}

/**
 * The whole carry-back as ONE history entry.
 *
 * ⚠⚠ Every write is derived from the CURRENT scene, and `undo()` touches only
 * the ids `do()` touched (`markupReconcile.ts`'s rule): a remote op or a
 * colleague's markup that arrived in between is left exactly where it is.
 * ⚠ A removed markup is put back at the INDEX it held, so an undo of a take
 * restores z-order too, not merely membership.
 */
class CarryBackCommand implements Command {
  /** Recorded by each `do()`, read by the matching `undo()`. */
  private removedAt: { index: number; markup: Markup }[] = [];
  private layersAdded: LayerId[] = [];

  /** The copy it edits — what the History's read-only guard judges. */
  get targetDocId(): string { return this.docId; }

  constructor(
    private readonly docId: string,
    readonly label: string,
    readonly detail: string | undefined,
    private readonly changes: Changes,
    private readonly hooks: { onDo?: () => void; onUndo?: () => void } = {},
  ) {}

  do(): void {
    const store = useSceneStore.getState();
    const scene = sceneOf(store, this.docId);
    const removeIds = new Set(this.changes.remove.map((m) => m.id));
    const updates = new Map(this.changes.update.map((u) => [u.after.id, u.after]));

    this.removedAt = [];
    const next: Markup[] = [];
    scene.markups.forEach((m, index) => {
      if (removeIds.has(m.id)) {
        this.removedAt.push({ index, markup: m });
        return;
      }
      next.push(updates.get(m.id) ?? m);
    });
    next.push(...this.changes.add);
    store.setMarkups(this.docId, next);
    if (removeIds.size > 0) store.setSelection(this.docId, scene.selection.filter((id) => !removeIds.has(id)));

    const have = new Set(scene.layers.map((l) => l.id));
    const fresh = this.changes.addLayers.filter((l) => !have.has(l.id));
    this.layersAdded = fresh.map((l) => l.id);
    if (fresh.length > 0) store.setLayers(this.docId, [...scene.layers, ...fresh]);
    this.hooks.onDo?.();
  }

  undo(): void {
    const store = useSceneStore.getState();
    const scene = sceneOf(store, this.docId);
    const added = new Set(this.changes.add.map((m) => m.id));
    const befores = new Map(this.changes.update.map((u) => [u.before.id, u.before]));

    const next: Markup[] = scene.markups.filter((m) => !added.has(m.id)).map((m) => befores.get(m.id) ?? m);
    /* Ascending, so each earlier re-insert has already shifted what follows. */
    for (const { index, markup } of [...this.removedAt].sort((a, b) => a.index - b.index)) {
      next.splice(Math.min(index, next.length), 0, markup);
    }
    store.setMarkups(this.docId, next);

    if (this.layersAdded.length > 0) {
      const drop = new Set(this.layersAdded);
      store.setLayers(this.docId, scene.layers.filter((l) => !drop.has(l.id)));
    }
    this.hooks.onUndo?.();
  }
}

/* ── applying ────────────────────────────────────────────────────────────── */

export interface CarryBackOptions {
  /** The Huddle's title, for the History row. */
  huddleTitle: string;
  /** Defaults to the app's document history. */
  history?: History;
  /**
   * ⚠⚠ Run on EVERY do and undo of the apply's one History row (so on redo too) —
   * where the caller records, and un-records, the base this copy now agrees with the
   * Huddle on. Recorded outside the row, a ⌘Z would leave the new base behind and the
   * next carry-back would read every undone markup as "deleted here" and never offer
   * it again. Only {@link applyCarryBack} calls them; taking a listed version does not
   * move the base.
   */
  onDo?: () => void;
  onUndo?: () => void;
}

/** What the UI shows after an apply. */
export interface CarryBackSummary {
  added: number;
  updated: number;
  layersAdded: number;
  /** *"Not brought in"* — each with both versions. */
  conflicts: CarryBackConflict[];
  /** Deleted in the Huddle and KEPT here (§63.10: listed, not deleted). */
  deletedInHuddle: DeletedInHuddle[];
  notInHuddle: Markup[];
  /** The History row's text. */
  label: string;
}

export type CarryBackOutcome =
  | { kind: "applied"; summary: CarryBackSummary }
  /** Nothing to change — and so NO History row, which would invite a ⌘Z that undoes something else. */
  | { kind: "nothing"; summary: CarryBackSummary }
  /** The copy moved since the plan was made. Nothing was written; re-plan. */
  | { kind: "stale"; ids: MarkupId[] }
  /** ⚠ The History refused it (the copy is read-only — a Huddle document). Nothing ran. */
  | { kind: "refused" };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function carryLabel(verb: string, markups: number, layers: number, title: string): string {
  const what = markups > 0 || layers === 0 ? plural(markups, "markup") : plural(layers, "layer");
  return `${verb} ${what} from Huddle '${title}'`;
}

/**
 * Ids whose live version no longer matches what the plan assumed.
 * `expect` maps an id to the version the plan saw, `null` meaning "absent".
 */
function staleIds(docId: string, expect: Map<MarkupId, Markup | null>): MarkupId[] {
  const live = new Map(sceneOf(useSceneStore.getState(), docId).markups.map((m) => [m.id, m]));
  const out: MarkupId[] = [];
  for (const [id, want] of expect) {
    const have = live.get(id) ?? null;
    if (want === null ? have !== null : have === null || !same(have, want)) out.push(id);
  }
  return out;
}

/**
 * Apply a plan to the document `docId` as ONE undoable step.
 *
 * ⚠ Refuses a stale plan outright — see the header. ⚠ A plan with nothing to
 * add or update pushes no History row.
 */
export function applyCarryBack(docId: string, plan: CarryBackPlan, opts: CarryBackOptions): CarryBackOutcome {
  const label = carryLabel("Brought in", plan.add.length + plan.update.length, plan.addLayers.length, opts.huddleTitle);
  const summary: CarryBackSummary = {
    added: plan.add.length,
    updated: plan.update.length,
    layersAdded: plan.addLayers.length,
    conflicts: plan.conflicts,
    deletedInHuddle: plan.deletedInHuddle,
    notInHuddle: plan.notInHuddle,
    label,
  };

  const expect = new Map<MarkupId, Markup | null>();
  for (const m of plan.add) expect.set(m.id, null);
  for (const u of plan.update) expect.set(u.before.id, u.before);
  const stale = staleIds(docId, expect);
  if (stale.length > 0) return { kind: "stale", ids: stale };

  if (plan.add.length === 0 && plan.update.length === 0 && plan.addLayers.length === 0) {
    return { kind: "nothing", summary };
  }

  const detail = [
    plan.add.length ? `${plan.add.length} added` : "",
    plan.update.length ? `${plan.update.length} updated` : "",
    plan.conflicts.length ? `${plan.conflicts.length} not brought in` : "",
  ].filter(Boolean).join(", ") || undefined;

  const ran = (opts.history ?? appHistory).execute(
    new CarryBackCommand(docId, label, detail, {
      add: plan.add,
      update: plan.update,
      remove: [],
      addLayers: plan.addLayers,
    }, { ...(opts.onDo ? { onDo: opts.onDo } : {}), ...(opts.onUndo ? { onUndo: opts.onUndo } : {}) }),
  );
  /* ⚠⚠ Asked, not assumed: "Brought in 2 markups" was once reported for an apply the
     read-only guard had refused, and the copy was unchanged. */
  return ran ? { kind: "applied", summary } : { kind: "refused" };
}

/**
 * Take the Huddle's version of listed markups — §63.10's *"one click each to
 * take it"*. `ids` name entries of `plan.conflicts` (the Huddle's version
 * replaces or restores the copy's) and of `plan.deletedInHuddle` (the copy's
 * markup is removed, as the Huddle did). One undoable step for however many
 * ids; unknown ids are ignored.
 *
 * ⚠ Stale-checked like {@link applyCarryBack}: taking a version over a local
 * edit the plan never saw would be the silent overwrite again.
 */
export function takeFromHuddle(
  docId: string,
  plan: CarryBackPlan,
  ids: readonly MarkupId[],
  opts: CarryBackOptions,
): CarryBackOutcome {
  const wanted = new Set(ids);
  const add: Markup[] = [];
  const update: { before: Markup; after: Markup }[] = [];
  const remove: Markup[] = [];
  const expect = new Map<MarkupId, Markup | null>();

  for (const c of plan.conflicts) {
    if (!wanted.has(c.id)) continue;
    expect.set(c.id, c.local);
    if (c.local) update.push({ before: c.local, after: c.huddle });
    else add.push(c.huddle);
  }
  for (const d of plan.deletedInHuddle) {
    if (!wanted.has(d.local.id)) continue;
    expect.set(d.local.id, d.local);
    remove.push(d.local);
  }

  const stale = staleIds(docId, expect);
  if (stale.length > 0) return { kind: "stale", ids: stale };

  const localLayerIds = new Set(sceneOf(useSceneStore.getState(), docId).layers.map((l) => l.id));
  const needed = new Set([...add, ...update.map((u) => u.after)].map((m) => m.layerId).filter((x): x is string => !!x));
  const addLayers = plan.huddleLayers.filter((l) => needed.has(l.id) && !localLayerIds.has(l.id));

  const n = add.length + update.length + remove.length;
  const label = carryLabel("Took", n, addLayers.length, opts.huddleTitle);
  const summary: CarryBackSummary = {
    added: add.length,
    updated: update.length,
    layersAdded: addLayers.length,
    conflicts: plan.conflicts.filter((c) => !wanted.has(c.id)),
    deletedInHuddle: plan.deletedInHuddle.filter((d) => !wanted.has(d.local.id)),
    notInHuddle: plan.notInHuddle,
    label,
  };
  if (n === 0) return { kind: "nothing", summary };

  const detail = remove.length ? `${remove.length} removed as the Huddle did` : undefined;
  const ran = (opts.history ?? appHistory).execute(new CarryBackCommand(docId, label, detail, { add, update, remove, addLayers }));
  return ran ? { kind: "applied", summary } : { kind: "refused" };
}
