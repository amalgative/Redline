/**
 * Huddles ▸ Start a Huddle — `spec.md` §63.2, one dialog.
 *
 * Two phases in one surface: the FORM (where, who may join, what it is called, which
 * documents), then the RESULT (per-document upload progress, a retry for a document that
 * failed without restarting the Huddle, and the join code and host key shown once).
 *
 * ⚠ The host key is kept by the app (`settings.collab.huddles`) the moment the Huddle
 * exists — BEFORE any upload — so a failed upload can never lose the one thing that makes
 * this computer the host.
 */

import { useMemo, useRef, useState } from "react";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { sessionForServer, tokenForServer, useServerAuthStore } from "../../state/serverAuthStore";
import { describeCloudCapabilities } from "../../ipc/serverAuthClient";
import { pickDocuments } from "../../ipc/commands";
import { HuddleSession, createHuddle, docIdFor, joinHuddle, serverBase } from "../../ipc/huddleClient";
import { buildCollabHandoffUrls, readSavedGuestName, saveGuestName } from "../../engine/interop/collabHandoff";
import { enterHuddle } from "../huddleSession";
import { diskSource, openDocumentSource, uploadToHuddle, type UploadSource } from "./uploadToHuddle";
import { Toggle } from "../common/Toggle";
import { Select } from "../common/Select";
import { CLOUD_NOT_AVAILABLE, HOST_KEY_NOTE, HUDDLE_CODE_WARNING, rememberHuddle, uploadSummary, type UploadRow } from "./huddlesModel";
import { InviteCard, LanServerScanner, generateSessionPassword, loadSavedHostCode, saveHostCode } from "./collabSetupHelpers";
import { useModalEscape } from "../useModalEscape";

type Source = UploadSource;

export function StartHuddleDialog({ onClose, servers }: { onClose: () => void; servers: readonly string[] }) {
  const documents = useDocumentsStore((s) => s.documents);
  const update = useSettingsStore((s) => s.update);

  const [server, setServer] = useState(servers[0] ?? "");
  const [hostCode, setHostCode] = useState(() => (servers[0] ? loadSavedHostCode(servers[0]) : ""));
  const [title, setTitle] = useState("");
  const [identity, setIdentity] = useState(() => (servers[0] ? sessionForServer(servers[0])?.identity ?? readSavedGuestName() : readSavedGuestName()));
  const [mode, setMode] = useState<"invite" | "open">("invite");
  const [openRole, setOpenRole] = useState<"view" | "markup">("markup");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [keep, setKeep] = useState(false);
  const [days, setDays] = useState("30");

  const applyServer = (next: string) => {
    setServer(next);
    if (next.trim()) {
      const savedCode = loadSavedHostCode(next);
      if (savedCode) setHostCode(savedCode);
      const sessId = sessionForServer(next)?.identity;
      if (!identity.trim() && sessId) setIdentity(sessId);
    }
  };
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [disk, setDisk] = useState<Source[]>([]);

  const [busy, setBusy] = useState(false);
  useModalEscape(!busy, onClose);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [made, setMade] = useState<{ code: string; hostKey: string; session: HuddleSession } | null>(null);
  const serverInfo = useServerAuthStore((s) => (server.trim() ? s.infos[serverBase(server)] : undefined));
  const cloudCaps = describeCloudCapabilities(serverInfo);
  /** Each row's source, by docId — what Retry re-reads. */
  const sourceOf = useRef(new Map<string, Source>());

  const sources: Source[] = useMemo(() => [
    ...documents.filter((d) => picked[d.id]).map(openDocumentSource),
    ...disk,
  ], [documents, picked, disk]);

  const retentionDays = keep ? null : Math.max(1, Math.min(3650, Number.parseInt(days, 10) || 30));
  const problem =
    !server.trim() ? "Choose the server the Huddle lives on — there is no Huddle without one."
    : !title.trim() ? "Give the Huddle a title."
    : !identity.trim() ? "Say who you are — it is shown to everyone who joins."
    : null;

  const chooseFiles = async () => {
    const paths = await pickDocuments();
    setDisk((cur) => [
      ...cur,
      ...paths.map(diskSource),
    ]);
  };

  /** Upload ONE row — used by the first pass and by Retry alike. */
  const uploadRow = (s: HuddleSession, row: UploadRow, src: Source) =>
    uploadToHuddle(s, row, src, title.trim(), (patch) => setRows((rs) => rs.map((r) => (r.docId === row.docId ? { ...r, ...patch } : r))));

  const start = async () => {
    if (problem) return;
    setBusy(true);
    setError(null);
    const base = serverBase(server);
    const created = await createHuddle(base, {
      title: title.trim(), identity: identity.trim(), mode, openRole,
      ...(hostCode.trim() ? { hostCode: hostCode.trim() } : {}),
      ...(password ? { password } : {}),
      retentionDays,
    }).catch((e: unknown) => ({ ok: false as const, status: 0, reason: "network", message: `Could not reach ${base}: ${e instanceof Error ? e.message : String(e)}` }));
    if (!created.ok) { setError(created.message); setBusy(false); return; }
    const { huddleId, code, hostKey } = created.value;
    if (hostCode.trim()) saveHostCode(base, hostCode.trim());
    saveGuestName(identity.trim());
    const creds = { code, identity: identity.trim(), hostKey, ...(password ? { password } : {}) };
    /* ⚠ Saved NOW, before any upload — see the header. */
    update((st) => ({ ...st, collab: rememberHuddle(st.collab, {
      huddleId, server: base, title: title.trim(), code, identity: identity.trim(), hostKey, deviceToken: "", role: "host", state: "open", lastJoinedAt: Date.now(),
    }) }));
    const authToken = tokenForServer(base) ?? undefined;
    const j = await joinHuddle(base, creds, undefined, authToken);
    if (!j.ok || j.value.kind !== "joined") { setError(j.ok ? "The server asked for a verification code for the host." : j.message); setBusy(false); return; }
    const session = new HuddleSession(base, creds, j.value.join, undefined, authToken);
    enterHuddle(session, identity.trim());
    setMade({ code, hostKey, session });

    const taken: string[] = [];
    const planned = sources.map((src) => {
      const docId = docIdFor(src.name, taken);
      taken.push(docId);
      return { row: { docId, name: src.name, phase: "waiting" as const, progress: 0 }, src };
    });
    sourceOf.current = new Map(planned.map((p) => [p.row.docId, p.src]));
    setRows(planned.map((p) => p.row));
    for (const p of planned) await uploadRow(session, p.row, p.src);
    setBusy(false);
  };

  const retry = (row: UploadRow) => {
    const src = sourceOf.current.get(row.docId);
    if (made && src) void uploadRow(made.session, row, src);
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal modal--huddle" role="dialog" aria-modal="true" aria-label="Start a Huddle" data-testid="huddle-start" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>Start a Huddle</strong></header>
        {made === null ? (
          <div className="modal-body">
            <p className="hint" data-testid="huddle-cloud-note">
              {cloudCaps.length > 0 ? `Cloud enabled: ${cloudCaps.join(" · ")}` : CLOUD_NOT_AVAILABLE}
            </p>
            <label className="frow">
              <span>Server</span>
              <input className="pnl-input" data-testid="huddle-start-server" list="huddle-servers" value={server} placeholder="review.firm.example:8788" onChange={(e) => applyServer(e.target.value)} />
              <datalist id="huddle-servers">{servers.map((s) => <option key={s} value={s} />)}</datalist>
            </label>
            <LanServerScanner knownUrls={servers} compact autoScan={!server.trim()} onPick={applyServer} />
            <p className="hint">A Huddle lives on a server; the room join code is generated automatically by the server when you click Start.</p>
            <label className="frow">
              <span>Host code</span>
              <input className="pnl-input" type="password" data-testid="huddle-start-hostcode" value={hostCode} placeholder="admin secret (optional)" onChange={(e) => setHostCode(e.target.value)} />
            </label>
            <p className="hint">Only needed if your server admin configured a host-authorization secret; remembered per server.</p>
            <label className="frow">
              <span>Title</span>
              <input className="pnl-input" data-testid="huddle-start-title" autoFocus value={title} placeholder="Level 2 coordination, Rev C" onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="frow">
              <span>Your name</span>
              <input className="pnl-input" data-testid="huddle-start-identity" value={identity} placeholder="you@firm.example" onChange={(e) => setIdentity(e.target.value)} />
            </label>

            <div className="frow"><span>Documents</span></div>
            <div data-testid="huddle-start-docs">
              {documents.length === 0 && disk.length === 0 ? <p className="hint">No documents open. Choose files, or open some first.</p> : null}
              {documents.map((d) => (
                <Toggle key={d.id} label={d.name} checked={!!picked[d.id]} onChange={(v) => setPicked((p) => ({ ...p, [d.id]: v }))} />
              ))}
              {disk.map((d) => <p key={d.key} className="hint" data-testid="huddle-start-diskfile">{d.name}</p>)}
              <button type="button" className="tool" data-testid="huddle-start-choose" onClick={() => void chooseFiles()}>Choose files…</button>
            </div>

            <details className="pnl-collapsible" data-testid="huddle-start-advanced">
              <summary className="pnl-subhead">Advanced options</summary>
              <label className="frow">
                <span>Who may join</span>
                <Select<"invite" | "open">
                  value={mode}
                  ariaLabel="Who may join"
                  onChange={setMode}
                  options={[
                    { value: "invite", label: "People I invite by email" },
                    { value: "open", label: "Anyone with the code" },
                  ]}
                />
              </label>
              {mode === "open" ? (
                <label className="frow">
                  <span>They can</span>
                  <Select<"view" | "markup">
                    value={openRole}
                    ariaLabel="Open-mode role"
                    onChange={setOpenRole}
                    options={[{ value: "markup", label: "Mark up" }, { value: "view", label: "View only" }]}
                  />
                </label>
              ) : null}
              <label className="frow">
                <span>Password</span>
                <span className="dlg-row-inline dlg-grow">
                  <input className="pnl-input dlg-grow" type={showPassword ? "text" : "password"} data-testid="huddle-start-password" value={password} placeholder="optional" onChange={(e) => setPassword(e.target.value)} />
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    data-testid="huddle-start-gen-password"
                    onClick={() => {
                      setPassword(generateSessionPassword());
                      setShowPassword(true);
                    }}
                  >
                    Generate
                  </button>
                </span>
              </label>
              <Toggle label="Keep until I delete it" checked={keep} onChange={setKeep} />
              {!keep ? (
                <label className="frow">
                  <span>Delete after (days)</span>
                  <input className="pnl-input" data-testid="huddle-start-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} />
                </label>
              ) : null}
            </details>
            {problem ? <p className="hint" data-testid="huddle-start-problem">{problem}</p> : null}
            {error ? <p className="pnl-note pnl-note--warn" data-testid="huddle-start-error">{error}</p> : null}
          </div>
        ) : (
          <div className="modal-body" data-testid="huddle-start-result">
            <label className="frow">
              <span>Join code</span>
              <code data-testid="huddle-start-code">{made.code}</code>
              <button type="button" className="tool" data-testid="huddle-start-copycode" onClick={() => void navigator.clipboard?.writeText(made.code)}>Copy</button>
              <button
                type="button"
                className="tool"
                data-testid="huddle-start-copyweb"
                onClick={() =>
                  void navigator.clipboard?.writeText(
                    buildCollabHandoffUrls({ kind: "huddle", server: serverBase(server), code: made.code }).webUrl,
                  )
                }
              >
                Copy Web Link
              </button>
            </label>
            <p className="pnl-note pnl-note--warn">{HUDDLE_CODE_WARNING}</p>
            <label className="frow">
              <span>Host key</span>
              <code data-testid="huddle-start-hostkey">{made.hostKey}</code>
              <button type="button" className="tool" data-testid="huddle-start-copykey" onClick={() => void navigator.clipboard?.writeText(made.hostKey)}>Copy</button>
            </label>
            <p className="hint">{HOST_KEY_NOTE}</p>
            <InviteCard kind="huddle" server={serverBase(server)} code={made.code} />
            <ul className="pnl-list" data-testid="huddle-start-uploads">
              {rows.map((r) => (
                <li key={r.docId} className="huddle-row" data-testid="huddle-start-upload" data-phase={r.phase}>
                  <span>{r.name}</span>
                  <span className="hint">
                    {r.phase === "uploading" ? `${Math.round(r.progress * 100)}%` : r.phase === "done" ? "uploaded" : r.phase === "failed" ? r.message : "waiting"}
                  </span>
                  {r.phase === "failed" ? (
                    <button type="button" className="tool" data-testid="huddle-start-retry" onClick={() => retry(r)}>Retry</button>
                  ) : null}
                </li>
              ))}
            </ul>
            <p className="hint" data-testid="huddle-start-summary">{uploadSummary(rows)}</p>
          </div>
        )}
        <footer className="modal-foot">
          <span className="spacer" />
          {made === null ? (
            <>
              <button className="tool" onClick={onClose} disabled={busy}>Cancel</button>
              <button
                className="btn"
                data-testid="huddle-start-go"
                onClick={() => void start()}
                disabled={busy || problem !== null}
                title={busy ? "Starting…" : problem ?? undefined}
              >
                {busy ? "Starting…" : "Start"}
              </button>
            </>
          ) : (
            <button className="btn" data-testid="huddle-start-done" onClick={onClose} disabled={busy}>Done</button>
          )}
        </footer>
      </div>
    </div>
  );
}
