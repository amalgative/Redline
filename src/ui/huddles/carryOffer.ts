/**
 * §63.10's OFFER — *"The offer appears where the copy is: on the open document, and again
 * the next time it is opened. The match is by content (the same PDF bytes), not by file
 * name."* `docs/COLLAB_PLAN.md` H1.8.
 *
 * When a document opens, its PDF hash is looked up in two places: the copy's own sidecar
 * links (recorded when its host uploaded it, and after each carry-back) and the documents
 * every remembered Huddle has been SEEN to hold (`HuddleEntry.docs`, recorded on upload and
 * on fetch). A match whose Huddle is FINISHED — and whose round this copy has not already
 * agreed with — becomes an offer on that document.
 *
 * ⚠⚠ Knowing a Huddle has finished can need the SERVER: someone who left before the host
 * finished never saw it happen. Owner, 2026-09-23: ask it in the background ONLY when
 * "Enable collaboration" is on — the same opt-in rule as every other dial-out here.
 * Otherwise the offer relies on what this computer last saw, which a live `huddleState`
 * keeps current while the person is in the Huddle.
 * ⚠ A background ask is a JOIN with the saved credentials; a Huddle with a password (never
 * saved) cannot be asked, and falls back to what was last seen.
 */

import { create } from "zustand";
import type { HuddleEntry } from "../../engine/settings/schema";
import { findHuddleLink, type HuddleLink } from "../../engine/huddle/huddleLinks";

export interface CarryOffer {
  huddleId: string;
  /** The document's id INSIDE the Huddle. */
  docId: string;
  docName: string;
  title: string;
  round: number;
}

export interface OfferCandidate {
  entry: HuddleEntry;
  docId: string;
  docName: string;
  link: HuddleLink | null;
}

/** Every (Huddle, document) this copy could be — by content hash, and by its sidecar links. */
export function offerCandidates(sha256: string, links: readonly HuddleLink[], entries: readonly HuddleEntry[]): OfferCandidate[] {
  const out = new Map<string, OfferCandidate>();
  for (const entry of entries) {
    for (const d of entry.docs) {
      if (d.sha256 !== sha256) continue;
      out.set(`${entry.huddleId}\u0000${d.docId}`, { entry, docId: d.docId, docName: d.name, link: findHuddleLink(links, entry.huddleId, d.docId) });
    }
  }
  /* A sidecar link names its Huddle even when this computer never recorded the hash —
     the host's copy, uploaded before hashes were kept. */
  for (const link of links) {
    const entry = entries.find((e) => e.huddleId === link.huddleId);
    const key = `${link.huddleId}\u0000${link.docId}`;
    if (!entry || out.has(key)) continue;
    out.set(key, { entry, docId: link.docId, docName: entry.docs.find((d) => d.docId === link.docId)?.name ?? link.docId, link });
  }
  return [...out.values()];
}

/** What is known about the Huddle now — from the server when it was asked, else the entry. */
export interface HuddleNow {
  state: string;
  round: number;
  title: string;
  /** Present when the server was asked: a document removed from the Huddle is not offered. */
  documents?: readonly { docId: string; status: string }[];
}

/** An offer, or null: finished, the document still in it, and a round this copy has not agreed with. */
export function offerFor(c: OfferCandidate, now: HuddleNow): CarryOffer | null {
  if (now.state !== "finished" || now.round < 1) return null;
  const doc = now.documents?.find((d) => d.docId === c.docId);
  if (now.documents && (!doc || doc.status === "removed")) return null;
  /* ⚠ Already compared with this round (a carry-back recorded it) → nothing to offer. */
  if (c.link && c.link.round >= now.round) return null;
  return { huddleId: c.entry.huddleId, docId: c.docId, docName: c.docName, title: now.title || c.entry.title, round: now.round };
}

/* ── the store: offers per LOCAL document ─────────────────────────────────── */

export const useCarryOfferStore = create<{ offers: Record<string, CarryOffer[]> }>(() => ({ offers: {} }));

export function setCarryOffers(localDocId: string, offers: CarryOffer[]): void {
  useCarryOfferStore.setState((s) => {
    const { [localDocId]: _old, ...rest } = s.offers;
    return { offers: offers.length ? { ...rest, [localDocId]: offers } : rest };
  });
}

/** "Not now", or the carry-back was done — gone until the document is next opened. */
export function dismissCarryOffer(localDocId: string, huddleId: string, docId: string): void {
  const cur = useCarryOfferStore.getState().offers[localDocId] ?? [];
  setCarryOffers(localDocId, cur.filter((o) => !(o.huddleId === huddleId && o.docId === docId)));
}
