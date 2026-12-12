/**
 * The runtime half of `carryOffer.ts`: when a document OPENS, look for §63.10 offers on it.
 * Subscribed at module load (as `state/readOnlyStore.ts` is) to the documents list, so
 * every open route is covered — the file menu, a drop, "Open With", a Huddle fetch — without
 * a line in `App.tsx`'s open path.
 *
 * ⚠ A Huddle's OWN bound copy is never offered its own markups: the bar filters those at
 * render time, because the binding lands just after the document appears.
 */

import { useDocumentsStore } from "../../state/documentsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { docRegistry } from "../../engine/documents/registry";
import { amedLoadHuddle } from "../../ipc/commands";
import { joinHuddle, sha256Hex } from "../../ipc/huddleClient";
import type { JoinHuddleRequest } from "../../ipc/huddleProtocol";
import type { HuddleEntry } from "../../engine/settings/schema";
import { parseHuddleLinks } from "../../engine/huddle/huddleLinks";
import { offerCandidates, offerFor, setCarryOffers, type CarryOffer, type HuddleNow } from "./carryOffer";
import { noteHuddle } from "./huddlesModel";

/** The saved credentials as a join request — ⚠ no password (never saved), no one-time code. */
export const credentialsOf = (e: HuddleEntry): JoinHuddleRequest => ({
  code: e.code, identity: e.identity,
  ...(e.hostKey ? { hostKey: e.hostKey } : {}),
  ...(e.deviceToken ? { verification: e.deviceToken } : {}),
});

async function nowOf(e: HuddleEntry, ask: boolean): Promise<HuddleNow> {
  const last: HuddleNow = { state: e.state, round: e.round, title: e.title };
  if (!ask || e.state === "purged" || !e.code || !e.identity) return last;
  const r = await joinHuddle(e.server, credentialsOf(e)).catch(() => null);
  if (!r) return last;
  if (!r.ok) {
    if (r.reason === "purged" || r.status === 410) {
      useSettingsStore.getState().update((st) => ({ ...st, collab: noteHuddle(st.collab, e.huddleId, { state: "purged" }) }));
      return { ...last, state: "purged" };
    }
    return last;
  }
  if (r.value.kind !== "joined") return last;
  const j = r.value.join;
  /* §63.5 — this background join (only ever made with the switch on) also learns who is
     there; My Huddles shows it as "when you last looked", which this is. */
  useSettingsStore.getState().update((st) => ({ ...st, collab: noteHuddle(st.collab, e.huddleId, { state: j.state, round: j.round, ...(j.othersHere !== undefined ? { here: { count: j.othersHere, at: Date.now() } } : {}) }) }));
  return { state: j.state, round: j.round, title: j.title, documents: j.documents };
}

/** Find the offers for one open document and put them in the store. */
export async function checkCarryOffers(localDocId: string): Promise<CarryOffer[]> {
  const bytes = docRegistry.get(localDocId)?.pdfBytes;
  const doc = useDocumentsStore.getState().documents.find((d) => d.id === localDocId);
  const { huddles, backgroundCheck: enabled } = useSettingsStore.getState().settings.collab;
  if (!bytes || !doc || huddles.length === 0) return [];
  const sha = await sha256Hex(new Uint8Array(bytes));
  const links = doc.amedPath ? parseHuddleLinks(await amedLoadHuddle(doc.amedPath).catch(() => null)) : [];
  const offers: CarryOffer[] = [];
  const asked = new Map<string, HuddleNow>();
  for (const c of offerCandidates(sha, links, huddles)) {
    let now = asked.get(c.entry.huddleId);
    if (!now) { now = await nowOf(c.entry, enabled); asked.set(c.entry.huddleId, now); }
    const o = offerFor(c, now);
    if (o) offers.push(o);
  }
  /* Still open? A document closed while the server was being asked gets nothing. */
  if (useDocumentsStore.getState().documents.some((d) => d.id === localDocId)) setCarryOffers(localDocId, offers);
  return offers;
}

let seen = new Set(useDocumentsStore.getState().documents.map((d) => d.id));
useDocumentsStore.subscribe((s) => {
  const ids = new Set(s.documents.map((d) => d.id));
  for (const id of ids) if (!seen.has(id)) void checkCarryOffers(id).catch(() => {});
  /* A closed document takes its offers with it. */
  for (const id of seen) if (!ids.has(id)) setCarryOffers(id, []);
  seen = ids;
});
