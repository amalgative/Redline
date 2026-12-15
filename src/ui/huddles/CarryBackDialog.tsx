/**
 * Huddles ▸ a finished document ▸ "Bring the final markups into my copy" — `spec.md`
 * §63.10, `docs/COLLAB_PLAN.md` H1.8. The engine is `engine/huddle/carryBack.ts`; this is
 * choosing the copy, showing the plan, and recording the base.
 *
 * - ⚠ The copy is matched by CONTENT, not name (§63.10): each open document's PDF hash
 *   is offered to the server as `If-None-Match`, and a 304 means the same bytes — no
 *   download. The Huddle's own bound copies are not offered; they are the Huddle's.
 * - ⚠⚠ It never silently overwrites local work: the plan is shown BEFORE anything
 *   changes, conflicts stay local and are listed with one click each to take, and
 *   deletions made in the Huddle are listed, not applied.
 * - One undoable step. ⚠⚠ The base (what this copy now agrees with the Huddle on) is
 *   written by that SAME History row's do and un-written by its undo — see
 *   `CarryBackOptions.onDo`.
 * - ⚠ A copy with no sidecar (never saved) cannot keep a base: the carry-back still
 *   works, and says the next one will list everything again.
 */

import { useCallback, useEffect, useState } from "react";
import { useDocumentsStore } from "../../state/documentsStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { docRegistry } from "../../engine/documents/registry";
import { sha256Hex, type HuddleSession } from "../../ipc/huddleClient";
import type { HuddleStateFrame } from "../../ipc/huddleProtocol";
import { RoomSnapshotSchema, snapshotLayers, snapshotMarkups } from "../../ipc/collabProtocol";
import { planCarryBack, takeFromHuddle, type CarryBackPlan, type CarryBackSide } from "../../engine/huddle/carryBack";
import { baseOf, type HuddleLink } from "../../engine/huddle/huddleLinks";
import type { Markup } from "../../engine/scene/markup";
import { useHuddleStore } from "../huddleSession";
import { readHuddleLink, writeHuddleLink } from "./huddleLinkIo";
import { bringInAndRecord } from "./carryBackRun";
import { useModalEscape } from "../useModalEscape";

type Candidate = { id: string; name: string; match: "checking" | "same" | "different" };

const describe = (m: Markup): string =>
  `${m.subject || m.type} · page ${m.page + 1}${m.author ? ` · ${m.author}` : ""}`;

export function CarryBackDialog({ session, huddle, doc, onClose, preferTarget }: {
  session: HuddleSession; huddle: HuddleStateFrame; doc: { docId: string; name: string }; onClose: () => void;
  /** The copy the offer arose on (`CarryOfferBar`) — already matched, so chosen up front. */
  preferTarget?: string;
}) {
  useModalEscape(true, onClose);
  const documents = useDocumentsStore((s) => s.documents);
  const rooms = useHuddleStore((s) => s.rooms);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [target, setTarget] = useState<string | null>(preferTarget ?? null);
  const [huddleSide, setHuddleSide] = useState<CarryBackSide | null>(null);
  const [link, setLink] = useState<HuddleLink | null>(null);
  const [plan, setPlan] = useState<CarryBackPlan | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  /* Which open documents ARE this PDF — by content. */
  useEffect(() => {
    let live = true;
    const huddleCopies = new Set(Object.values(rooms).map((r) => r.localDocId));
    const mine = documents.filter((d) => !huddleCopies.has(d.id));
    setCandidates(mine.map((d) => ({ id: d.id, name: d.name, match: "checking" })));
    void (async () => {
      for (const d of mine) {
        const bytes = docRegistry.get(d.id)?.pdfBytes;
        const match: Candidate["match"] = bytes
          ? await session.fetchDocument(doc.docId, await sha256Hex(new Uint8Array(bytes))).then((r) => (r.ok && r.value.status === "unchanged" ? "same" : "different"), () => "different" as const)
          : "different";
        if (!live) return;
        setCandidates((cs) => cs.map((c) => (c.id === d.id ? { ...c, match } : c)));
      }
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per dialog: the list is a snapshot of what was open
  }, [session, doc.docId]);

  /* Exactly one match → chosen for you. */
  useEffect(() => {
    if (target || candidates.some((c) => c.match === "checking")) return;
    const same = candidates.filter((c) => c.match === "same");
    if (same.length === 1) setTarget(same[0]!.id);
  }, [candidates, target]);

  const amedPathOf = (id: string) => useDocumentsStore.getState().documents.find((d) => d.id === id)?.amedPath ?? null;

  /** (Re)plan against the copy as it is NOW — after every apply, take, or a stale refusal. */
  const replan = useCallback(async (id: string, side: CarryBackSide | null) => {
    let h = side;
    if (!h) {
      const snap = await session.finalSnapshot(doc.docId, huddle.round);
      const parsed = snap.ok ? RoomSnapshotSchema.safeParse(snap.value) : null;
      if (!parsed?.success) { setProblem(snap.ok ? "The Huddle's final markups could not be read." : snap.message); return; }
      h = { markups: snapshotMarkups(parsed.data, doc.docId), layers: snapshotLayers(parsed.data, doc.docId) };
      setHuddleSide(h);
    }
    const where = amedPathOf(id);
    const l = where ? await readHuddleLink(where, huddle.huddleId, doc.docId) : null;
    setLink(l);
    const scene = sceneOf(useSceneStore.getState(), id);
    setPlan(planCarryBack({ huddle: h, local: { markups: scene.markups, layers: scene.layers }, base: baseOf(l) }));
  }, [session, doc.docId, huddle.round, huddle.huddleId]);

  useEffect(() => { if (target) void replan(target, huddleSide); }, [target]); // eslint-disable-line react-hooks/exhaustive-deps

  const newLink = (): HuddleLink | null => huddleSide ? {
    server: session.base, huddleId: huddle.huddleId, docId: doc.docId, title: huddle.title, round: huddle.round, recordedAt: Date.now(),
    base: { markups: [...huddleSide.markups], layers: [...huddleSide.layers] },
  } : null;

  const record = (where: string, value: HuddleLink | null) => {
    void writeHuddleLink(where, { huddleId: huddle.huddleId, docId: doc.docId }, value)
      .catch((e: unknown) => setProblem(`Brought in, but the record of it could not be written (${e instanceof Error ? e.message : String(e)}) — the next carry-back will list everything.`));
  };

  const bringIn = () => {
    if (!target || !plan) return;
    const where = amedPathOf(target);
    const next = newLink();
    if (!next) return;
    /* ⚠ The base moves with the History row — see `carryBackRun.ts`. */
    const out = bringInAndRecord({ docId: target, plan, huddleTitle: huddle.title, where, next, previous: link, write: record });
    if (out.kind === "stale") { setMessage("Your copy changed since this list was made — it has been refreshed. Check it and try again."); void replan(target, huddleSide); return; }
    if (out.kind === "refused") { setMessage("Nothing was brought in — that copy is read-only."); return; }
    setMessage(out.kind === "applied"
      ? `${out.summary.label}.${where ? "" : " This copy has never been saved, so the next carry-back will list everything again."}`
      : "Nothing to bring in — your copy already has everything the Huddle does, apart from what is listed below.");
    void replan(target, huddleSide);
  };

  const take = (id: string) => {
    if (!target || !plan) return;
    const out = takeFromHuddle(target, plan, [id], { huddleTitle: huddle.title });
    setMessage(out.kind === "applied" ? `${out.summary.label}.` : out.kind === "stale" ? "Your copy changed since this list was made — it has been refreshed." : out.kind === "refused" ? "Nothing was taken — that copy is read-only." : null);
    void replan(target, huddleSide);
  };

  const pending = candidates.some((c) => c.match === "checking");
  const same = candidates.filter((c) => c.match === "same");
  const changes = plan ? plan.add.length + plan.update.length + plan.addLayers.length : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={`Bring the final markups into my copy — ${doc.name}`} data-testid="huddle-carry" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>{`Bring the final markups into my copy — ${doc.name}`}</strong></header>
        <div className="modal-body">
          {!target ? (
            pending ? <p className="hint" data-testid="huddle-carry-checking">Looking for your copy among the open documents…</p>
            : same.length === 0 ? (
              <p className="pnl-note" data-testid="huddle-carry-nocopy">
                {`Open your own copy of ${doc.name} first. It is recognized by its content — the same PDF — not by its name.`}
              </p>
            ) : (
              <ul className="pnl-list" data-testid="huddle-carry-choose">
                {same.map((c) => (
                  <li key={c.id} className="huddle-row">
                    <button type="button" className="pnl-linkbtn" data-testid="huddle-carry-target" onClick={() => setTarget(c.id)}>{c.name}</button>
                  </li>
                ))}
              </ul>
            )
          ) : plan ? (
            <div data-testid="huddle-carry-plan" data-baseline={plan.baseline}>
              <p className="hint" data-testid="huddle-carry-into">{`Into: ${candidates.find((c) => c.id === target)?.name ?? ""}`}</p>
              <p className="hint" data-testid="huddle-carry-baseline">
                {plan.baseline === "recorded"
                  ? `Compared with what this copy last agreed with the Huddle (${link && link.round > 0 ? `round ${link.round}` : "when it was uploaded"}).`
                  : "This copy has no record of this Huddle, so every difference is listed rather than decided — nothing of yours is replaced."}
              </p>
              <p data-testid="huddle-carry-summary">
                {changes === 0 ? "Nothing new to bring in."
                  : [plan.add.length ? `${plan.add.length} to add` : "", plan.update.length ? `${plan.update.length} to update` : "", plan.addLayers.length ? `${plan.addLayers.length} layer${plan.addLayers.length === 1 ? "" : "s"} to add` : ""].filter(Boolean).join(" · ")}
              </p>
              {plan.conflicts.length ? (
                <>
                  <div className="pnl-subhead"><span>{`Not brought in (${plan.conflicts.length}) — yours is kept`}</span></div>
                  <ul className="pnl-list" data-testid="huddle-carry-conflicts">
                    {plan.conflicts.map((c) => (
                      <li key={c.id} className="huddle-row" data-testid="huddle-carry-conflict" data-id={c.id} data-kind={c.kind}>
                        <span>{describe(c.huddle)}</span>
                        <span className="hint">{c.local ? "changed on both sides" : "you deleted it; the Huddle changed it"}</span>
                        <button type="button" className="pnl-btn pnl-btn--sm" data-testid="huddle-carry-take" onClick={() => take(c.id)}>Take the Huddle’s</button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              {plan.deletedInHuddle.length ? (
                <>
                  <div className="pnl-subhead"><span>{`Deleted in the Huddle (${plan.deletedInHuddle.length}) — kept here`}</span></div>
                  <ul className="pnl-list" data-testid="huddle-carry-deleted">
                    {plan.deletedInHuddle.map((d) => (
                      <li key={d.local.id} className="huddle-row" data-testid="huddle-carry-deleted-row" data-id={d.local.id}>
                        <span>{describe(d.local)}</span>
                        <button type="button" className="pnl-btn pnl-btn--sm" data-testid="huddle-carry-remove" onClick={() => take(d.local.id)}>Remove it too</button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              {plan.notInHuddle.length ? (
                <p className="hint" data-testid="huddle-carry-notinhuddle">
                  {`${plan.notInHuddle.length} of your markups are not in the Huddle — kept. With no record, whether the Huddle deleted them or never had them cannot be told.`}
                </p>
              ) : null}
            </div>
          ) : <p className="hint">Reading the Huddle’s final markups…</p>}
          {message ? <p className="pnl-note" data-testid="huddle-carry-message">{message}</p> : null}
          {problem ? <p className="pnl-note pnl-note--warn" data-testid="huddle-carry-problem">{problem}</p> : null}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" data-testid="huddle-carry-close" onClick={onClose}>Close</button>
          <button
            className="btn"
            data-testid="huddle-carry-go"
            disabled={!plan}
            title={!plan ? "Choose a matching copy first" : undefined}
            onClick={bringIn}
          >
            Bring in
          </button>
        </footer>
      </div>
    </div>
  );
}
