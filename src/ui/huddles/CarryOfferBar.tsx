/**
 * §63.10's offer, ON the open document: *"Bring the final markups into my copy."* Shown in
 * the message row under the menu bar, for the ACTIVE document, when `carryOfferWatch.ts`
 * found a finished Huddle this copy belongs to. "Not now" dismisses it until the document
 * is next opened — which is exactly when it comes back.
 *
 * ⚠ Opening the dialog may JOIN the Huddle over HTTP (with the saved credentials) to read
 * its final markups — a click is the person asking. It does not ENTER the Huddle: no rooms,
 * no presence. If this computer is already in that Huddle, that session is used.
 */

import { lazy, Suspense, useState } from "react";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { HuddleSession, joinHuddle } from "../../ipc/huddleClient";
import type { HuddleStateFrame } from "../../ipc/huddleProtocol";
import { currentHuddleSession, useHuddleStore } from "../huddleSession";
import { dismissCarryOffer, useCarryOfferStore, type CarryOffer } from "./carryOffer";
import { credentialsOf } from "./carryOfferWatch";
const CarryBackDialog = lazy(() =>
  import("./CarryBackDialog").then((m) => ({ default: m.CarryBackDialog })),
);

type Opened = { session: HuddleSession; frame: HuddleStateFrame; offer: CarryOffer; localDocId: string };

export function CarryOfferBar() {
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const offer = useCarryOfferStore((s) => (activeDocId ? s.offers[activeDocId]?.[0] : undefined));
  const bound = useHuddleStore((s) => Object.values(s.rooms).some((r) => r.localDocId === activeDocId));
  const [opened, setOpened] = useState<Opened | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const go = async (o: CarryOffer, localDocId: string) => {
    setProblem(null);
    const live = currentHuddleSession();
    const liveFrame = useHuddleStore.getState().huddle;
    if (live && live.huddleId === o.huddleId && liveFrame) { setOpened({ session: live, frame: liveFrame, offer: o, localDocId }); return; }
    const entry = useSettingsStore.getState().settings.collab.huddles.find((h) => h.huddleId === o.huddleId);
    if (!entry) { setProblem("This computer no longer remembers that Huddle."); return; }
    setBusy(true);
    const creds = credentialsOf(entry);
    const r = await joinHuddle(entry.server, creds).catch((e: unknown) => ({ ok: false as const, status: 0, reason: "network", message: `Could not reach ${entry.server}: ${e instanceof Error ? e.message : String(e)}` }));
    setBusy(false);
    if (!r.ok) { setProblem(r.message); return; }
    if (r.value.kind !== "joined") { setProblem("The Huddle asks for a verification code — open it from the Huddles panel."); return; }
    const j = r.value.join;
    const frame = {
      t: "huddleState", huddleId: j.huddleId, title: j.title, state: j.state, round: j.round, role: j.role,
      mode: "invite", documents: j.documents, attendees: [],
    } as HuddleStateFrame;
    setOpened({ session: new HuddleSession(entry.server, creds, j), frame, offer: o, localDocId });
  };

  return (
    <>
      {offer && activeDocId && !bound ? (
        <div className="menubar-msgrow" data-testid="carry-offer" data-huddle={offer.huddleId} data-doc={offer.docId}>
          <span className="menubar-notice">
            {`This drawing was reviewed in the Huddle “${offer.title}”, which has finished (round ${offer.round}).`}
          </span>
          <button type="button" className="pnl-btn pnl-btn--sm" data-testid="carry-offer-go" disabled={busy} onClick={() => void go(offer, activeDocId)}>
            {busy ? "Connecting…" : "Bring the final markups into my copy…"}
          </button>
          <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="carry-offer-dismiss" onClick={() => dismissCarryOffer(activeDocId, offer.huddleId, offer.docId)}>Not now</button>
          {problem ? <span className="menubar-error" data-testid="carry-offer-problem">{problem}</span> : null}
        </div>
      ) : null}
      {opened ? (
        <Suspense fallback={null}>
          <CarryBackDialog
            session={opened.session}
            huddle={opened.frame}
            doc={{ docId: opened.offer.docId, name: opened.offer.docName }}
            preferTarget={opened.localDocId}
            onClose={() => { dismissCarryOffer(opened.localDocId, opened.offer.huddleId, opened.offer.docId); setOpened(null); }}
          />
        </Suspense>
      ) : null}
    </>
  );
}
