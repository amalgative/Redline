/**
 * §63.10's carry-back BASE — what this copy last agreed on with each Huddle it has
 * been in. `docs/COLLAB_PLAN.md` H1.8; the owner's decision of 2026-09-23: recorded in
 * the file's `.amed` sidecar **when the host uploads it** and **after every carry-back**.
 * A copy that was never uploaded has no link, and every difference is listed
 * (`carryBack.ts`'s "no base" rule — safe, not clever).
 *
 * Stored under the sidecar's own `huddle` key (`amedSaveHuddle`), NOT in the markups
 * envelope — see `amed_save_huddle` in `src-tauri/src/commands/mod.rs` for why.
 *
 * ⚠ One link per (Huddle, document): a copy uploaded to two Huddles, or carried back
 * from two, keeps a base for each, because each Huddle is its own history.
 * ⚠ Parsing is LENIENT per entry: one damaged link drops that link (its carry-back
 * becomes "no base", which lists more and overwrites nothing), never the rest.
 */

import type { Layer } from "../scene/layer";
import type { Markup } from "../scene/markup";
import type { CarryBackSide } from "./carryBack";

export interface HuddleLink {
  server: string;
  huddleId: string;
  /** The document's id INSIDE the Huddle (the wire docId), not a local document id. */
  docId: string;
  title: string;
  /** The round whose final snapshot this base is; `0` = recorded at the host's upload. */
  round: number;
  recordedAt: number;
  base: { markups: Markup[]; layers: Layer[] };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const hasId = (v: unknown): boolean => isObj(v) && typeof v.id === "string";

function linkOf(v: unknown): HuddleLink | null {
  if (!isObj(v)) return null;
  const { server, huddleId, docId, title, round, recordedAt, base } = v;
  if (typeof server !== "string" || typeof huddleId !== "string" || typeof docId !== "string") return null;
  if (typeof round !== "number" || !Number.isInteger(round) || round < 0) return null;
  if (!isObj(base) || !Array.isArray(base.markups) || !Array.isArray(base.layers)) return null;
  if (!base.markups.every(hasId) || !base.layers.every(hasId)) return null;
  return {
    server, huddleId, docId,
    title: typeof title === "string" ? title : "",
    round,
    recordedAt: typeof recordedAt === "number" ? recordedAt : 0,
    base: { markups: base.markups as Markup[], layers: base.layers as Layer[] },
  };
}

/** The sidecar's `huddle` value → its links. `null`, garbage or a non-array → none. */
export function parseHuddleLinks(raw: string | null): HuddleLink[] {
  if (!raw) return [];
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(v)) return [];
  return v.map(linkOf).filter((l): l is HuddleLink => l !== null);
}

export const serializeHuddleLinks = (links: readonly HuddleLink[]): string => JSON.stringify(links);

export const findHuddleLink = (links: readonly HuddleLink[], huddleId: string, docId: string): HuddleLink | null =>
  links.find((l) => l.huddleId === huddleId && l.docId === docId) ?? null;

/** `links` with `link` replacing any for the same (Huddle, document) — or, given `null`, removing it. */
export function withHuddleLink(links: readonly HuddleLink[], key: { huddleId: string; docId: string }, link: HuddleLink | null): HuddleLink[] {
  const rest = links.filter((l) => !(l.huddleId === key.huddleId && l.docId === key.docId));
  return link ? [...rest, link] : rest;
}

/** A link's base, in the shape `planCarryBack` takes. */
export const baseOf = (link: HuddleLink | null): CarryBackSide | null => (link ? { markups: link.base.markups, layers: link.base.layers } : null);
