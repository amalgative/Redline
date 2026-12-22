/**
 * The Huddles panel — `spec.md` §63.5. "My Huddles", the open Huddle (its documents, its
 * people, and — for Manage and the host — the document manager), Start and Join.
 *
 * ⚠ Reads ONE session (`huddleSession.ts`'s store): the panel closing must not leave the
 * Huddle, exactly as `useCollabSession`'s lift records for the single-room case.
 * ⚠ What this panel HIDES by role, the server REFUSES by role. Hiding is courtesy.
 */

import { useRef, useState } from "react";
import { bus } from "../../ipc/bus";
import { useSettingsStore } from "../../state/settingsStore";
import { useServerAuthStore } from "../../state/serverAuthStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { mayTake, type DocumentStatus, type HuddleRole } from "../../ipc/huddleProtocol";
import {
  currentHuddleSession,
  dismissMergeReport,
  jumpToHuddleChatRef,
  leaveHuddle,
  openHuddleDocument,
  resolveLostEdit,
  retryHuddleSync,
  setFollowing,
  snapToPresenter,
  useHuddleStore,
} from "../huddleSession";
import { describeState } from "../useCollabSession";
import { buildCollabHandoffUrls } from "../../engine/interop/collabHandoff";
import { Select } from "../common/Select";
import { StartHuddleDialog } from "./StartHuddleDialog";
import { JoinHuddleDialog, type JoinPrefill } from "./JoinHuddleDialog";
import { InviteCard } from "./collabSetupHelpers";
import { FinishHuddleDialog } from "./FinishHuddleDialog";
import { InvitesSection } from "./InvitesSection";
import { HuddleChatSection } from "./HuddleChatSection";
import { CarryBackDialog } from "./CarryBackDialog";
import { HuddleDownloadsDialog } from "./HuddleDownloadsDialog";
import { ReopenHuddleDialog } from "./ReopenHuddleDialog";
import { AddDocumentsDialog } from "./AddDocumentsDialog";
import { confirmAction } from "../../state/confirmStore";
import { formatDownloadProgress, reusedNote, NAME_NOT_PROOF, STATUS_LABELS, docCountsLabel, entryStateLabel, forgetHuddle, hereLabel, hostLabel, lookingLabel, lostTo, mergeReportSentence, personProof, roleLabel, stateLabel } from "./huddlesModel";
import { create } from "zustand";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { Toggle } from "../common/Toggle";

/**
 * Start / Join, opened from anywhere — the panel's own buttons, and its background
 * right-click menu (which the host panel file owns, `CollabPanel.tsx`).
 */
type DialogRequest = null | { kind: "start" } | { kind: "join"; prefill?: JoinPrefill };
const useHuddlesDialog = create<{ dialog: DialogRequest }>(() => ({ dialog: null }));
export const openHuddlesDialog = (d: DialogRequest): void => useHuddlesDialog.setState({ dialog: d });

export function HuddlesPanel() {
  const collab = useSettingsStore((s) => s.settings.collab);
  const update = useSettingsStore((s) => s.update);
  const phase = useHuddleStore((s) => s.phase);
  const leftBecause = useHuddleStore((s) => (s.phase !== "in" ? s.problem : null));
  const dialog = useHuddlesDialog((s) => s.dialog);
  const setDialog = openHuddlesDialog;
  const [mineMenu, setMineMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const mineItems = (id: string): ContextMenuItem[] => {
    const h = collab.huddles.find((x) => x.huddleId === id);
    if (!h) return [];
    return [
      { label: "Open…", onClick: () => setDialog({ kind: "join", prefill: { server: h.server, code: h.code, identity: h.identity, ...(h.hostKey ? { hostKey: h.hostKey } : {}), ...(h.deviceToken ? { deviceToken: h.deviceToken } : {}) } }) },
      { label: "Copy join code", onClick: () => void navigator.clipboard?.writeText(h.code) },
      {
        label: "Copy Web Link",
        onClick: () =>
          void navigator.clipboard?.writeText(
            buildCollabHandoffUrls({ kind: "huddle", server: h.server, code: h.code }).webUrl,
          ),
      },
      {
        label: "Copy App Link",
        onClick: () =>
          void navigator.clipboard?.writeText(
            buildCollabHandoffUrls({ kind: "huddle", server: h.server, code: h.code }).appUrl,
          ),
      },
      { label: "Forget on this computer", separatorBefore: true, onClick: () => update((s) => ({ ...s, collab: forgetHuddle(s.collab, id) })) },
    ];
  };

  /* Servers this computer already knows — for the dialogs' address lists. (Saved rooms
     from before H1.9 still name servers a person used, so they are offered too.) */
  const authSessions = useServerAuthStore((s) => s.sessions);
  const servers = [
    ...new Set(
      [
        ...collab.huddles.map((h) => h.server),
        ...collab.planrooms.map((p) => p.server),
        ...collab.rooms.map((r) => r.url.replace(/^ws/i, "http")),
        ...(collab.pairedServers ?? []),
        ...Object.keys(authSessions),
      ].filter(Boolean),
    ),
  ];
  const signedInCount = Object.keys(authSessions).length;

  return (
    <div className="pnl-section" data-testid="huddles-panel">
      <div className="pnl-subhead">
        <span>Huddles</span>
        {phase !== "in" ? (
          <span className="pnl-btnrow pnl-btnrow--wrap">
            <button type="button" className="pnl-btn pnl-btn--sm" data-testid="huddle-open-start" onClick={() => setDialog({ kind: "start" })}>Start</button>
            <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="huddle-open-join" onClick={() => setDialog({ kind: "join" })}>Join</button>
          </span>
        ) : null}
      </div>

      {signedInCount > 0 ? (
        <p className="hint" data-testid="huddle-signed-in">
          Signed in: {Object.values(authSessions).map((s) => s.session.identity).join(", ")}
        </p>
      ) : null}
      {leftBecause ? <p className="pnl-note pnl-note--warn" data-testid="huddle-left-because">{leftBecause}</p> : null}
      {phase === "in" ? <OpenHuddle /> : (
        collab.huddles.length === 0 ? (
          <p className="pnl-empty-msg" data-testid="huddles-empty">No Huddles yet. Start one or join with a server and code.</p>
        ) : (
          <ul className="pnl-list" data-testid="huddles-mine">
            {collab.huddles.map((h) => (
              <li key={h.huddleId} className="huddle-row" data-testid="huddle-mine-row"
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMineMenu({ x: e.clientX, y: e.clientY, id: h.huddleId }); }}>
                <button
                  type="button"
                  className="pnl-linkbtn"
                  title={`${h.server} — ${roleLabel(h.role)}`}
                  onClick={() => setDialog({ kind: "join", prefill: { server: h.server, code: h.code, identity: h.identity, ...(h.hostKey ? { hostKey: h.hostKey } : {}), ...(h.deviceToken ? { deviceToken: h.deviceToken } : {}) } })}
                >
                  {h.title || h.huddleId}
                </button>
                {/* §63.9 — the server is named, because it is also where the drawings are. */}
                {/* §63.5 — "the host" is said only when it is KNOWN (`hostLabel`); a row never guesses one. */}
                <span className="hint" data-testid="huddle-mine-where">{[entryStateLabel(h), roleLabel(h.role), hostLabel(h), `on ${h.server.replace(/^https?:\/\//, "")}`].filter(Boolean).join(" · ")}</span>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="huddle-mine-more"
                  title="More actions"
                  aria-label={`More actions for ${h.title || h.huddleId}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    const r = e.currentTarget.getBoundingClientRect();
                    setMineMenu({ x: r.left, y: r.bottom + 2, id: h.huddleId });
                  }}
                >
                  ⋯
                </button>
                {/* §63.5 — ⚠ a count from the last time this person looked, and SAID to be one:
                    this row is not connected, so it is never presented as live. */}
                {h.here !== undefined ? (
                  <span className="hint huddle-row-detail" data-testid="huddle-mine-here" title={h.hereAt ? `Counted ${new Date(h.hereAt).toLocaleString()}` : undefined}>{hereLabel(h)}</span>
                ) : null}
              </li>
            ))}
          </ul>
        )
      )}

      {mineMenu ? <ContextMenu x={mineMenu.x} y={mineMenu.y} items={mineItems(mineMenu.id)} onClose={() => setMineMenu(null)} /> : null}
      {dialog?.kind === "start" ? <StartHuddleDialog servers={servers} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === "join" ? <JoinHuddleDialog servers={servers} prefill={dialog.prefill ?? {}} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

function OpenHuddle() {
  const huddle = useHuddleStore((s) => s.huddle);
  const control = useHuddleStore((s) => s.control);
  const rooms = useHuddleStore((s) => s.rooms);
  const opening = useHuddleStore((s) => s.opening);
  const problem = useHuddleStore((s) => s.problem);
  const setActive = useDocumentsStore((s) => s.setActiveDoc);
  const localDocs = useDocumentsStore((s) => s.documents);
  const [changeError, setChangeError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [carrying, setCarrying] = useState<{ docId: string; name: string } | null>(null);
  const [downloads, setDownloads] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<{ docId: string; value: string } | null>(null);
  const skipRenameBlurRef = useRef(false);
  const [docMenu, setDocMenu] = useState<{ x: number; y: number; docId: string } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [showInviteCard, setShowInviteCard] = useState(false);
  const savedCode = useSettingsStore(
    (s) => s.settings.collab.huddles.find((x) => x.huddleId === huddle?.huddleId)?.code ?? "",
  );

  if (!huddle) {
    return <p className="pnl-note" data-testid="huddle-connecting">{describeState(control)}</p>;
  }
  const role = huddle.role as HuddleRole;
  const manages = mayTake(role, "setDocumentStatus");
  const docs = [...huddle.documents].sort((a, b) => a.position - b.position);
  /* The host is proven by the host key (§A3.4), so only OTHER unverified names need it. */
  const notProofShown = huddle.attendees.some((a) => !a.verified && a.role !== "host");

  const change = async (docId: string, patch: { status?: DocumentStatus; position?: number; name?: string }) => {
    setChangeError(null);
    const r = await currentHuddleSession()?.updateDocument(docId, patch);
    if (r && !r.ok) setChangeError(r.message);
  };
  const move = (i: number, by: -1 | 1) => {
    const a = docs[i];
    const b = docs[i + by];
    if (!a || !b) return;
    void change(a.docId, { position: b.position }).then(() => change(b.docId, { position: a.position }));
  };

  const serverHost = currentHuddleSession()?.base.replace(/^https?:\/\//, "") ?? "its server";

  return (
    <div data-testid="huddle-open">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <p className="pnl-sub" data-testid="huddle-title" style={{ margin: 0 }}><strong>{huddle.title}</strong></p>
        {savedCode ? (
          <span className="pnl-btnrow">
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="huddle-copy-code"
              title="Copy join code"
              onClick={() => {
                void navigator.clipboard?.writeText(savedCode);
                setCopiedCode(true);
                setTimeout(() => setCopiedCode(false), 1500);
              }}
            >
              {copiedCode ? "Copied" : "Copy code"}
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="huddle-copy-weblink"
              title="Copy universal web handoff link"
              onClick={() => {
                const base = currentHuddleSession()?.base ?? "";
                const { webUrl } = buildCollabHandoffUrls({ kind: "huddle", server: base, code: savedCode });
                void navigator.clipboard?.writeText(webUrl);
              }}
            >
              Web Link
            </button>
            <button
              type="button"
              className={`pnl-btn2 pnl-btn2--sm${showInviteCard ? " active" : ""}`}
              data-testid="huddle-toggle-qr"
              onClick={() => setShowInviteCard((v) => !v)}
            >
              QR
            </button>
          </span>
        ) : null}
      </div>
      {showInviteCard && savedCode ? (
        <InviteCard kind="huddle" server={currentHuddleSession()?.base ?? ""} code={savedCode} />
      ) : null}
      <p className="hint" data-testid="huddle-state" title={`Stored on ${serverHost}`}>
        {`${stateLabel(huddle.state, huddle.purgeAt)} · Round ${huddle.round} · ${roleLabel(role)} · ${serverHost}`}
      </p>
      <PresenterSection role={role} />
      {(() => {
        const queuedTotal = Object.values(rooms).reduce((n, r) => n + (r.queuedCount ?? 0), 0);
        if (queuedTotal <= 0 && control.phase === "joined") return null;
        return (
          <>
            {/* ⚠ A dropped connection or queued offline markups are SAID — never silent. */}
            {control.phase !== "joined" ? (
              <p className="pnl-note pnl-note--warn" data-testid="huddle-connection">
                {describeState(control)}{" "}
                <button type="button" className="pnl-linkbtn" data-testid="huddle-retry-sync" onClick={() => retryHuddleSync()}>
                  Retry
                </button>
              </p>
            ) : null}
            {queuedTotal > 0 ? (
              <p className="pnl-note pnl-note--warn" data-testid="huddle-offline-queue">
                {`${queuedTotal} markup change${queuedTotal === 1 ? "" : "s"} queued offline — will sync automatically on reconnect.`}{" "}
                <button type="button" className="pnl-linkbtn" data-testid="huddle-sync-now" onClick={() => retryHuddleSync()}>
                  Sync now
                </button>
                {" · "}
                <button type="button" className="pnl-linkbtn" data-testid="huddle-inspect-queue" onClick={() => bus.emit("offlineQueue:open", undefined)}>
                  Inspect queue…
                </button>
              </p>
            ) : null}
          </>
        );
      })()}

      <div className="pnl-subhead"><span>Documents</span></div>
      {docs.length === 0 ? <p className="pnl-empty-msg">No documents in this Huddle yet.</p> : (
        <ul className="pnl-list" data-testid="huddle-docs">
          {docs.map((d) => {
            const room = rooms[d.docId];
            const busy = opening[d.docId];
            return (
              <li key={d.docId} className="huddle-row" data-testid="huddle-doc-row" data-doc={d.docId} data-status={d.status}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setDocMenu({ x: e.clientX, y: e.clientY, docId: d.docId }); }}>
                {renaming?.docId === d.docId ? (
                  <input
                    className="pnl-input"
                    data-testid="huddle-doc-rename-input"
                    aria-label={`New name for ${d.name}`}
                    autoFocus
                    value={renaming.value}
                    onChange={(e) => setRenaming({ docId: d.docId, value: e.target.value })}
                    onBlur={() => {
                      if (skipRenameBlurRef.current) {
                        skipRenameBlurRef.current = false;
                        return;
                      }
                      const name = renaming.value.trim();
                      setRenaming(null);
                      if (name && name !== d.name) void change(d.docId, { name });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        skipRenameBlurRef.current = true;
                        setRenaming(null);
                      }
                      if (e.key === "Enter") {
                        skipRenameBlurRef.current = true;
                        const name = renaming.value.trim();
                        setRenaming(null);
                        if (name && name !== d.name) void change(d.docId, { name });
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="pnl-linkbtn"
                    data-testid="huddle-doc-open"
                    disabled={d.status === "removed" && !manages}
                    onClick={() => (room ? setActive(room.localDocId) : void openHuddleDocument(d.docId, d.name))}
                  >
                    {d.name}
                  </button>
                )}
                <span className="hint" data-testid="huddle-doc-note">
                  {busy?.phase === "downloading" ? formatDownloadProgress(busy)
                    : busy?.phase === "failed" ? busy.message
                    : room ? `open${room.readOnly ? " — read-only" : ""} · ${room.peers.length + 1} here${reusedNote(room.reused)}`
                    /* ⚠ A manager already sees the status in the dropdown beside it — said once. */
                    : manages ? "" : STATUS_LABELS[d.status]}
                </span>
                {huddle.state === "finished" && d.status !== "removed" ? (
                  /* §63.10 — any attendee, any time before the Huddle is deleted. */
                  <button type="button" className="pnl-btn pnl-btn--sm" data-testid="huddle-doc-carry" onClick={() => setCarrying({ docId: d.docId, name: d.name })}>Bring into my copy…</button>
                ) : null}
                {manages ? (
                  <>
                    <Select<DocumentStatus>
                      value={d.status}
                      ariaLabel={`Status of ${d.name}`}
                      onChange={(s) => void change(d.docId, { status: s })}
                      options={(["open", "locked", "removed"] as const).map((s) => ({ value: s, label: STATUS_LABELS[s] }))}
                    />
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="huddle-doc-actions"
                      title="Document actions"
                      aria-label={`Actions for ${d.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        const r = e.currentTarget.getBoundingClientRect();
                        setDocMenu({ x: r.left, y: r.bottom + 2, docId: d.docId });
                      }}
                    >
                      ⋯
                    </button>
                  </>
                ) : null}
                {/* §63.5 — page count, markups, who is looking; its own line so a narrow panel stays readable. */}
                <span className="hint huddle-row-detail" data-testid="huddle-doc-counts">
                  {docCountsLabel(d, {
                    ...(localDocs.find((x) => (room && x.id === room.localDocId) || x.name === d.name)?.pageCount != null
                      ? { localPages: localDocs.find((x) => (room && x.id === room.localDocId) || x.name === d.name)!.pageCount }
                      : {}),
                    me: currentHuddleSession()?.identity ?? "",
                  })}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {/* §63.15 — the honest report after a disconnection, per document, until dismissed. */}
      {docs.map((d) => {
        const merge = rooms[d.docId]?.merge;
        if (!merge) return null;
        return (
          <div key={`merge-${d.docId}`} className="pnl-note" data-testid="huddle-merge-report" data-doc={d.docId}>
            <p>{`${d.name}: ${mergeReportSentence(merge)}`}</p>
            {merge.lost.length ? (
              <ul className="pnl-list">
                {merge.lost.map((l) => (
                  <li key={l.key} className="huddle-row" data-testid="huddle-merge-lost" data-key={l.key}>
                    <span>
                      {l.mine.kind === "delete" ? "You deleted a markup" : l.mine.kind === "layers" ? "Your layer list" : `Your ${(l.mine as { markup?: { subject?: string; type?: string } }).markup?.subject || "markup"}`}
                      {l.why === "later-change" ? ` — changed later by ${lostTo(l.by) ?? "someone else"}` : " — the server could not tell whose is newer"}
                    </span>
                    <button type="button" className="pnl-btn pnl-btn--sm" data-testid="huddle-merge-restore" onClick={() => resolveLostEdit(d.docId, l.key, "restore")}>
                      {l.mine.kind === "delete" ? "Delete it again" : "Restore mine"}
                    </button>
                    <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="huddle-merge-keep" onClick={() => resolveLostEdit(d.docId, l.key, "dismiss")}>Leave it</button>
                  </li>
                ))}
              </ul>
            ) : null}
            <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="huddle-merge-dismiss" onClick={() => dismissMergeReport(d.docId)}>Dismiss</button>
          </div>
        );
      })}
      {manages && huddle.state === "open" ? (
        <div className="pnl-btnrow">
          <button type="button" className="pnl-btn" data-testid="huddle-add-open" onClick={() => setAdding(true)}>Add documents…</button>
        </div>
      ) : null}
      {manages && docs.some((d) => d.status === "removed") ? (
        <p className="hint" data-testid="huddle-removed-note">Removed documents keep their markups until the Huddle is deleted. Set one back to Open to restore it.</p>
      ) : null}
      {changeError ? <p className="pnl-note pnl-note--warn" data-testid="huddle-change-error">{changeError}</p> : null}

      <div className="pnl-subhead"><span>People</span></div>
      {notProofShown ? (
        <p className="hint" data-testid="huddle-not-proof" title={NAME_NOT_PROOF}>
          Names are unverified — treat the join code like a meeting link.
        </p>
      ) : null}
      <ul className="pnl-list" data-testid="huddle-people">
        {huddle.attendees.map((a) => (
          <li key={a.name} className="huddle-row" data-testid="huddle-person">
            <span>{a.name}</span>
            <span className="hint">{roleLabel(a.role)}</span>
            {/* ⚠⚠ §63.9 — the badge IS the honesty; never hide it for "unverified". */}
            {(() => {
              const roleSrc = (a as unknown as { roleSource?: string }).roleSource;
              const isOidcGroup = roleSrc === "oidc-group" || roleSrc === "oidc_group";
              const badgeText =
                a.role === "host"
                  ? "Host key"
                  : isOidcGroup
                    ? "OIDC Group Role"
                    : a.verified
                      ? "Verified"
                      : "Unverified";
              return (
                <span
                  className={a.verified || a.role === "host" || isOidcGroup ? "huddle-badge-verified" : "huddle-badge-guest"}
                  data-testid="huddle-person-verified"
                  title={personProof(a.role, a.verified, roleSrc)}
                >
                  {badgeText}
                </span>
              );
            })()}
            {/* §63.5 — what they are looking at. */}
            {lookingLabel(a.looking, docs) ? (
              a.looking ? (
                <button
                  type="button"
                  className="pnl-linkbtn huddle-row-detail"
                  data-testid="huddle-person-looking"
                  title="Jump to attendee's current document and page"
                  onClick={() => void jumpToHuddleChatRef(a.looking!.docId, a.looking!.page)}
                >
                  {lookingLabel(a.looking, docs)}
                </button>
              ) : (
                <span className="hint huddle-row-detail" data-testid="huddle-person-looking">
                  {lookingLabel(a.looking, docs)}
                </span>
              )
            ) : null}
          </li>
        ))}
      </ul>

      {mayTake(role, "invite") && currentHuddleSession() ? (
        /* H1.7 — Manage and the host. ⚠ Hidden from View/Markup; the server refuses them anyway. */
        <InvitesSection session={currentHuddleSession()!} role={role} title={huddle.title} liveMode={huddle.mode} attendeeCount={huddle.attendees.length} notProofShown={notProofShown} />
      ) : null}

      <HuddleChatSection />

      {huddle.state === "finished" ? (
        /* §63.8 — every attendee, either form, produced here. */
        <div className="pnl-btnrow">
          <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="huddle-downloads-open" onClick={() => setDownloads(true)}>Downloads…</button>
        </div>
      ) : null}
      {problem ? <p className="pnl-note pnl-note--warn" data-testid="huddle-problem">{problem}</p> : null}
      {role === "host" ? (
        /* §63.7, §63.11 — the host's controls. ⚠ Offered to the host only; the server
           refuses everyone else regardless. */
        <div className="pnl-btnrow pnl-btnrow--wrap" data-testid="huddle-host-controls">
          {huddle.state === "open" || huddle.state === "finishing" ? (
            <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="huddle-finish-open" onClick={() => setFinishing(true)}>
              {huddle.state === "open" ? "Finish…" : "Resume finishing…"}
            </button>
          ) : null}
          {huddle.state === "finished" ? <RetentionControl purgeAt={huddle.purgeAt} onError={setChangeError} /> : null}
          {huddle.state === "finished" ? (
            <button type="button" className="pnl-btn pnl-btn--sm" data-testid="huddle-reopen" onClick={() => setReopening(true)}>Reopen for round {huddle.round + 1}…</button>
          ) : null}
          <button type="button" className="pnl-btn2 pnl-btn2--sm danger" data-testid="huddle-delete" onClick={() => void (async () => {
            const ok = await confirmAction({
              message: `Delete "${huddle.title}" now? Its drawings, markups, downloads and links are deleted for everyone, and cannot be brought back.`,
              confirmLabel: "Delete the Huddle",
            });
            if (!ok) return;
            const r = await currentHuddleSession()?.remove();
            if (r && !r.ok) setChangeError(r.message);
          })()}>Delete…</button>
        </div>
      ) : null}
      <div className="pnl-btnrow">
        <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="huddle-leave" onClick={() => leaveHuddle()}>Leave</button>
      </div>
      {docMenu ? (() => {
        const idx = docs.findIndex((x) => x.docId === docMenu.docId);
        const d = idx >= 0 ? docs[idx] : undefined;
        if (!d) return null;
        const room = rooms[d.docId];
        const items: ContextMenuItem[] = [
          { label: room ? "Show" : "Open", disabled: d.status === "removed" && !manages, onClick: () => (room ? setActive(room.localDocId) : void openHuddleDocument(d.docId, d.name)) },
          ...(huddle.state === "finished" && d.status !== "removed" ? [{ label: "Bring into my copy…", onClick: () => setCarrying({ docId: d.docId, name: d.name }) }] : []),
          ...(manages ? [
            { label: "Rename…", separatorBefore: true, onClick: () => setRenaming({ docId: d.docId, value: d.name }) },
            { label: "Move up", disabled: idx === 0, onClick: () => move(idx, -1) },
            { label: "Move down", disabled: idx === docs.length - 1, onClick: () => move(idx, 1) },
            ...(["open", "locked", "removed"] as const).filter((st) => st !== d.status).map((st) => ({ label: `Set to ${STATUS_LABELS[st]}`, onClick: () => void change(d.docId, { status: st }) })),
          ] : []),
        ];
        return <ContextMenu x={docMenu.x} y={docMenu.y} items={items} onClose={() => setDocMenu(null)} />;
      })() : null}
      {adding && currentHuddleSession() ? (
        <AddDocumentsDialog session={currentHuddleSession()!} huddle={huddle} onClose={() => setAdding(false)} />
      ) : null}
      {downloads && currentHuddleSession() ? (
        <HuddleDownloadsDialog session={currentHuddleSession()!} huddle={huddle} onClose={() => setDownloads(false)} />
      ) : null}
      {reopening && currentHuddleSession() ? (
        <ReopenHuddleDialog session={currentHuddleSession()!} huddle={huddle} onClose={() => setReopening(false)} />
      ) : null}
      {carrying && currentHuddleSession() ? (
        <CarryBackDialog session={currentHuddleSession()!} huddle={huddle} doc={carrying} onClose={() => setCarrying(null)} />
      ) : null}
      {finishing && currentHuddleSession() ? (
        <FinishHuddleDialog session={currentHuddleSession()!} huddle={huddle} onClose={() => setFinishing(false)} />
      ) : null}
    </div>
  );
}

/**
 * §63.8 — "the host can extend it while it is finished". The date runs from the finish,
 * so a new number of days moves it; "keep until I delete it" clears it.
 */
function RetentionControl({ purgeAt, onError }: { purgeAt: number | undefined; onError: (m: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [keep, setKeep] = useState(purgeAt === undefined);
  const [days, setDays] = useState("30");
  if (!open) return <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="huddle-retention-open" onClick={() => setOpen(true)}>Change delete date…</button>;
  const save = async () => {
    const r = await currentHuddleSession()?.setRetention(keep ? null : Math.max(1, Math.min(3650, Number.parseInt(days, 10) || 30)));
    if (r && !r.ok) { onError(r.message); return; }
    onError(null);
    setOpen(false);
  };
  return (
    <div className="pnl-section" data-testid="huddle-retention">
      <Toggle label="Keep until I delete it" checked={keep} onChange={setKeep} />
      {!keep ? (
        <label className="frow">
          <span>Delete after (days, from the finish)</span>
          <input className="pnl-input" data-testid="huddle-retention-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} />
        </label>
      ) : null}
      <div className="pnl-btnrow pnl-btnrow--wrap">
        <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => setOpen(false)}>Cancel</button>
        <button type="button" className="pnl-btn pnl-btn--sm" data-testid="huddle-retention-save" onClick={() => void save()}>Save</button>
      </div>
    </div>
  );
}

/**
 * §63.14 — the presenter, and following them. "A Huddle fact, shown to everyone": Manage and
 * the host choose it; the presenter sees how many follow; everyone else has one toggle.
 * ⚠ Following is never forced — nothing here moves anyone else's screen.
 */
function PresenterSection({ role }: { role: HuddleRole }) {
  const huddle = useHuddleStore((s) => s.huddle);
  const following = useHuddleStore((s) => s.following);
  const note = useHuddleStore((s) => s.followNote);
  const [problem, setProblem] = useState<string | null>(null);
  if (!huddle || huddle.state !== "open") return null;
  const p = huddle.presenter;
  const mine = currentHuddleSession()?.identity ?? "";
  const manages = mayTake(role, "setPresenter");
  const choose = async (who: string | null) => {
    const r = await currentHuddleSession()?.setPresenter(who);
    setProblem(r && !r.ok ? r.message : null);
  };
  const people = huddle.attendees.map((a) => a.name);
  return (
    <div className="pnl-section" data-testid="huddle-presenter">
      {p ? (
        p.name === mine ? (
          <p className="pnl-note" data-testid="huddle-presenting">
            {`You are presenting — ${p.followers === 1 ? "1 person is" : `${p.followers} people are`} following you.`}
          </p>
        ) : (
          <>
            <p className="hint" data-testid="huddle-presenter-name">{`${p.name} is presenting${p.page !== undefined ? ` — page ${p.page + 1}` : ""}.`}</p>
            <div data-testid="huddle-follow" className="pnl-row-wrap">
              <Toggle label={`Follow ${p.name}`} checked={following} onChange={(v) => void setFollowing(v).then((m) => setProblem(m))} />
              {following && (
                <>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    data-testid="huddle-follow-snap"
                    onClick={() => void snapToPresenter()}
                    title="Jump immediately to the presenter's sheet and cursor"
                  >
                    Snap
                  </button>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    data-testid="huddle-follow-stop"
                    onClick={() => void setFollowing(false).then((m) => setProblem(m))}
                  >
                    Stop
                  </button>
                </>
              )}
            </div>
          </>
        )
      ) : null}
      {note ? (
        <p className="pnl-note" data-testid="huddle-follow-note">
          {note}
          {p && p.name !== mine && !following ? <> <button type="button" className="pnl-linkbtn" data-testid="huddle-follow-again" onClick={() => void setFollowing(true).then((m) => setProblem(m))}>Follow again</button></> : null}
        </p>
      ) : null}
      {manages ? (
        <label className="frow">
          <span>Presenter</span>
          <Select<string>
            value={p?.name ?? ""}
            ariaLabel="Who is presenting"
            onChange={(v) => void choose(v === "" ? null : v)}
            options={[{ value: "", label: "Nobody" }, ...people.map((n) => ({ value: n, label: n === mine ? `${n} (you)` : n }))]}
          />
        </label>
      ) : null}
      {problem ? <p className="pnl-note pnl-note--warn" data-testid="huddle-presenter-problem">{problem}</p> : null}
    </div>
  );
}
