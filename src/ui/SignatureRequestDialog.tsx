import { useEffect, useRef, useState } from "react";
import { Select } from "./common/Select";
import {
  buildSigningAuditCertificatePdf,
  createSignatureRequest,
  decodeSigningPacketFragment,
  encodeSigningPacketFragment,
  formatSigReqChatRecord,
  nextEligibleSigners,
  parseSignatureRequestJson,
  recordSignerEvent,
  signRequestCanDischarge,
  type RoutingOrder,
  type SigReqFieldAssignment,
  type SignatureRequestEnvelope,
  type SignerAction,
} from "../engine/sign/signatureRequest";
import { readSignatureWidgets, type SignatureWidget } from "../engine/sign/signatures";
import { useSignatureRequestStore } from "../state/signatureRequestStore";
import { useServerAuthStore, tokenForServer } from "../state/serverAuthStore";
import { useSettingsStore } from "../state/settingsStore";
import { sha256Hex, serverBase } from "../ipc/huddleClient";
import { isServerServiceEnabled } from "../ipc/serverAuthClient";
import {
  createServerSignRequest,
  deleteServerSignRequest,
  fetchServerSignRequest,
  postServerSignRequestEvent,
} from "../ipc/signRequestsClient";
import { currentAuthor } from "../state/authorStore";
import { pickSaveAnyFile, pickSavePdf, writeFileBytes, hasTauri, openSuiteUrl } from "../ipc/commands";
import { bus } from "../ipc/bus";
import { shareUrl } from "../ipc/planroomClient";
import { buildCollabHandoffUrls, setPendingCollabHandoff } from "../engine/interop/collabHandoff";
import { buildRecordJobDeepLink } from "../engine/interop/recordBridge";
import { useProjectWorkspaceStore } from "../state/projectWorkspaceStore";
import { currentPlanroomSession, sendPlanroomChat, usePlanroomStore } from "./planroomSession";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";

interface Props {
  open: boolean;
  pdfBytes: Uint8Array | null;
  documentName: string;
  initialReqId?: string;
  initialSignerEmail?: string;
  initialSignerToken?: string;
  initialServer?: string;
  initialCode?: string;
  initialFileId?: string;
  initialRecordJobId?: string;
  initialRecordWorkspace?: string;
  onDone: (msg: string) => void;
  onError: (msg: string) => void;
  onClose: () => void;
}

export function SignatureRequestDialog({
  open,
  pdfBytes,
  documentName,
  initialReqId,
  initialSignerEmail,
  initialSignerToken,
  initialServer,
  initialCode,
  initialFileId,
  initialRecordJobId,
  initialRecordWorkspace,
  onDone,
  onError,
  onClose,
}: Props) {
  const tr = useT();
  const envelopes = useSignatureRequestStore((s) => s.envelopes);
  const manageKeys = useSignatureRequestStore((s) => s.manageKeys);
  const signerTokens = useSignatureRequestStore((s) => s.signerTokens);
  const signerUrls = useSignatureRequestStore((s) => s.signerUrls);
  const inboundTokens = useSignatureRequestStore((s) => s.inboundTokens);
  const addEnvelope = useSignatureRequestStore((s) => s.addEnvelope);
  const upsertEnvelope = useSignatureRequestStore((s) => s.upsertEnvelope);
  const recordEvent = useSignatureRequestStore((s) => s.recordEvent);
  const removeEnvelope = useSignatureRequestStore((s) => s.removeEnvelope);
  const setServerCredentials = useSignatureRequestStore((s) => s.setServerCredentials);
  const setInboundSignerToken = useSignatureRequestStore((s) => s.setInboundSignerToken);
  const clearServerCredentials = useSignatureRequestStore((s) => s.clearServerCredentials);
  const syncFromChat = useSignatureRequestStore((s) => s.syncFromChat);
  const serverInfos = useServerAuthStore((s) => s.infos);
  const pairedServers = useSettingsStore((s) => s.settings.collab.pairedServers);
  const planroomChat = usePlanroomStore((s) => s.chat);
  const importRef = useRef<HTMLInputElement>(null);

  const [tab, setTab] = useState<"create" | "track">(initialReqId ? "track" : "create");
  const [title, setTitle] = useState("");
  const [routingOrder, setRoutingOrder] = useState<RoutingOrder>("sequential");
  const [uploadPdfToPlanroom, setUploadPdfToPlanroom] = useState(true);
  const [sendInvites, setSendInvites] = useState(false);
  const [signers, setSigners] = useState<{ name: string; email: string; role: string }[]>([
    { name: "", email: "", role: "Architect" },
  ]);
  const [widgets, setWidgets] = useState<SignatureWidget[]>([]);
  const [fieldAssign, setFieldAssign] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);

  useModalEscape(open && !busy, onClose);

  useEffect(() => {
    if (!open) return;
    syncFromChat(planroomChat);
    if (typeof window !== "undefined" && window.location.hash.startsWith("#sigpkt=")) {
      const decoded = decodeSigningPacketFragment(window.location.hash);
      if (decoded) {
        upsertEnvelope(decoded);
        setTab("track");
      }
      try {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      } catch {
        /* ignore history errors in sandboxed contexts */
      }
    } else if (initialReqId) {
      setTab("track");
      if (initialSignerToken) setInboundSignerToken(initialReqId, initialSignerToken);
      if (initialServer) {
        void fetchServerSignRequest(initialServer, initialReqId).then((res) => {
          if (res.ok) {
            upsertEnvelope({
              ...res.value.envelope,
              ...(initialRecordJobId ? { recordJobId: initialRecordJobId } : {}),
              ...(initialRecordWorkspace ? { recordWorkspace: initialRecordWorkspace } : {}),
            });
          }
        });
      }
    } else {
      setTab("create");
    }
    setTitle(`Signature Request — ${documentName || "Document"}`);
    if (pdfBytes) {
      void readSignatureWidgets(pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength) as ArrayBuffer)
        .then((ws) => setWidgets(ws.filter((w) => !w.signed)))
        .catch(() => setWidgets([]));
    } else {
      setWidgets([]);
    }
  }, [open, pdfBytes, documentName, initialReqId, initialServer, initialSignerToken, initialRecordJobId, initialRecordWorkspace, planroomChat, syncFromChat, upsertEnvelope, setInboundSignerToken]);

  if (!open) return null;

  const signReqServer = (() => {
    const candidates = [
      currentPlanroomSession()?.base,
      initialServer ? serverBase(initialServer) : "",
      ...(pairedServers ?? []).map((u) => serverBase(u)),
      ...Object.keys(serverInfos),
    ].filter((u): u is string => Boolean(u));
    return candidates.find((u) => serverInfos[u]?.signRequests?.enabled === true && isServerServiceEnabled(serverInfos[u], "redline")) ?? null;
  })();

  const signerSigningUrl = (env: SignatureRequestEnvelope, signerId: string, email: string): string => {
    const serverLink = signerUrls[env.id]?.[signerId];
    if (serverLink) return serverLink;
    const base = buildCollabHandoffUrls({
      kind: "sign",
      server: env.server ?? "",
      code: env.planroomCode ?? "",
      ...(env.fileId ? { fileId: env.fileId } : {}),
      reqId: env.id,
      ...(email ? { signer: email } : {}),
    }).webUrl;
    if (!env.server && !env.planroomCode) {
      return `${base}#sigpkt=${encodeSigningPacketFragment(env)}`;
    }
    return base;
  };

  const refreshServerEnv = async (env: SignatureRequestEnvelope) => {
    if (!env.server) return;
    const res = await fetchServerSignRequest(env.server, env.id);
    if (res.ok) {
      upsertEnvelope(res.value.envelope);
      onDone(`Refreshed "${res.value.envelope.title}" from server.`);
    } else {
      onError(`Could not refresh from server: ${res.message}`);
    }
  };

  const projectManifest = useProjectWorkspaceStore((s) => s.manifest);
  const projectRecordAsset = projectManifest?.assets.find((a) => a.kind === "record-doc");
  const activeProjectRecordJobId =
    projectRecordAsset?.roomId || projectRecordAsset?.code || projectRecordAsset?.id || undefined;

  const handleSignerAction = async (env: SignatureRequestEnvelope, signerId: string, action: SignerAction) => {
    const signedSha256 = action === "signed" && pdfBytes ? await sha256Hex(pdfBytes) : undefined;
    if (env.server && serverInfos[serverBase(env.server)]?.signRequests?.enabled !== false && isServerServiceEnabled(serverInfos[serverBase(env.server)], "redline")) {
      const manageKey = manageKeys[env.id];
      const tok = signerTokens[env.id]?.[signerId] ?? inboundTokens[env.id];
      const bearer = tokenForServer(env.server) ?? undefined;
      if (manageKey || tok || bearer) {
        const res = await postServerSignRequestEvent({
          server: env.server,
          reqId: env.id,
          signerId,
          action,
          ...(signedSha256 ? { signedSha256 } : {}),
          ...(tok ? { token: tok } : {}),
          ...(manageKey ? { manageKey } : {}),
          ...(bearer ? { bearerToken: bearer } : {}),
        });
        if (res.ok) {
          upsertEnvelope({
            ...res.value.envelope,
            ...(env.recordJobId || initialRecordJobId ? { recordJobId: env.recordJobId || initialRecordJobId } : {}),
            ...(env.recordWorkspace || initialRecordWorkspace ? { recordWorkspace: env.recordWorkspace || initialRecordWorkspace } : {}),
          });
          if (currentPlanroomSession()) {
            void sendPlanroomChat(formatSigReqChatRecord(res.value.envelope), { tagCurrentPage: false });
          }
          return;
        }
        if (res.code === "not_current_signer" || res.code === "status_regression") {
          onError(res.message);
          void refreshServerEnv(env);
          return;
        }
        if (res.code === "forbidden") {
          onError(`Server rejected event (${res.message}).`);
          return;
        }
      }
    }
    const updated = recordSignerEvent(env, signerId, action, undefined, Date.now(), signedSha256);
    recordEvent(env.id, signerId, action, undefined, signedSha256);
    if (currentPlanroomSession()) {
      void sendPlanroomChat(formatSigReqChatRecord(updated), { tagCurrentPage: false });
    }
  };

  const handlePublishToServer = async () => {
    if (!pdfBytes || !signReqServer) {
      onError("Open a PDF document and connect to a server with Sign Requests enabled.");
      return;
    }
    const validSigners = signers.filter((s) => s.name.trim() && s.email.trim().includes("@"));
    if (validSigners.length === 0) {
      onError("Each server signer needs both a name and a valid email address.");
      return;
    }
    setBusy(true);
    try {
      const sess = currentPlanroomSession();
      let fileId: string | undefined;
      if (sess && uploadPdfToPlanroom) {
        const up = await sess.addFile("", documentName || "document.pdf", pdfBytes, {
          note: `Signature request: ${title || documentName}`,
        });
        if (up.ok) fileId = up.value.fileId;
      }
      const docSha = await sha256Hex(pdfBytes);
      const res = await createServerSignRequest({
        server: signReqServer,
        title: title.trim() || `Signature Request — ${documentName}`,
        documentName: documentName || "document.pdf",
        documentSha256: docSha,
        createdBy: currentAuthor(),
        routingOrder,
        signers: validSigners,
        ...(sess ? { planroomCode: sess.joinCode } : {}),
        ...(fileId ? { fileId } : {}),
        sendInvites,
        bearerToken: tokenForServer(signReqServer) ?? undefined,
      });
      if (!res.ok) {
        onError(res.message);
        return;
      }
      addEnvelope(res.value.envelope);
      setServerCredentials(res.value.envelope.id, {
        manageKey: res.value.manageKey,
        signerTokens: res.value.signerTokens,
        signerUrls: res.value.signerUrls,
      });
      const firstSigner = res.value.envelope.signers[0];
      const firstUrl = (firstSigner && res.value.signerUrls[firstSigner.id]) || res.value.shareUrl;
      await navigator.clipboard?.writeText(firstUrl).catch(() => {});
      setTab("track");
      onDone(`Published signature request "${res.value.envelope.title}" to ${signReqServer}.${sendInvites ? " Invites requested." : ""}`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteFromServer = async (env: SignatureRequestEnvelope) => {
    const manageKey = manageKeys[env.id];
    if (env.server && manageKey) {
      const res = await deleteServerSignRequest({
        server: env.server,
        reqId: env.id,
        manageKey,
        bearerToken: tokenForServer(env.server) ?? undefined,
      });
      if (!res.ok && res.code !== "not_found") {
        onError(`Server delete failed: ${res.message}`);
        return;
      }
    }
    clearServerCredentials(env.id);
    removeEnvelope(env.id);
  };

  const handleImportJson = async (file: File) => {
    try {
      const parsed = parseSignatureRequestJson(await file.text());
      if (!parsed) {
        onError("Invalid signature request package (.amsigreq.json).");
        return;
      }
      upsertEnvelope(parsed);
      setTab("track");
      onDone(`Imported signature request "${parsed.title}".`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCreate = async (postToPlanroom: boolean) => {
    if (!pdfBytes) {
      onError("Open a PDF document first.");
      return;
    }
    const validSigners = signers.filter((s) => s.name.trim() || s.email.trim());
    if (validSigners.length === 0) {
      onError("Add at least one signer name or email.");
      return;
    }
    setBusy(true);
    try {
      const sess = currentPlanroomSession();
      let fileId: string | undefined;
      let mintedShareUrl: string | undefined;
      if (postToPlanroom && sess && uploadPdfToPlanroom) {
        const up = await sess.addFile("", documentName || "document.pdf", pdfBytes, {
          note: `Signature request: ${title || documentName}`,
        });
        if (up.ok) {
          fileId = up.value.fileId;
          try {
            const sh = await sess.createShare({ fileId: up.value.fileId, version: up.value.version });
            if (sh.ok) mintedShareUrl = shareUrl(sess.base, sh.value);
          } catch {
            /* Share minting requires manage role; signing link still uses Plan Room code + fileId */
          }
        }
      }
      const assignments: SigReqFieldAssignment[] = widgets.map((w) => ({
        fieldName: w.fieldName,
        signerId: String((fieldAssign[w.fieldName] ?? 0) + 1),
      }));
      const env = await createSignatureRequest({
        title,
        documentName,
        pdfBytes,
        createdBy: currentAuthor(),
        routingOrder,
        signers: validSigners,
        fieldAssignments: assignments,
        ...(sess ? { server: sess.base, planroomCode: sess.joinCode } : {}),
        ...(fileId ? { fileId } : {}),
        ...(mintedShareUrl ? { shareUrl: mintedShareUrl } : {}),
      });
      // Map temporary field assignments cleanly onto generated signer IDs
      env.fieldAssignments = env.fieldAssignments.map((fa) => ({
        fieldName: fa.fieldName,
        signerId: env.signers[Number(fa.signerId) - 1]?.id ?? env.signers[0]!.id,
      }));
      addEnvelope(env);
      const firstUrl = signerSigningUrl(env, env.signers[0]?.id ?? "", env.signers[0]?.email ?? "");
      await navigator.clipboard?.writeText(firstUrl).catch(() => {});
      if (postToPlanroom && sess) {
        const err = await sendPlanroomChat(formatSigReqChatRecord(env), { tagCurrentPage: false });
        if (err) {
          onError(err);
          setTab("track");
          return;
        }
      }
      setTab("track");
      onDone(`Created signature request "${env.title}" (${env.signers.length} signer${env.signers.length === 1 ? "" : "s"}). Link copied.`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const exportAuditPdf = async (env: SignatureRequestEnvelope) => {
    setBusy(true);
    try {
      const out = await buildSigningAuditCertificatePdf(env, env.documentName === documentName ? pdfBytes : null);
      const outPath = await pickSavePdf(`${env.documentName.replace(/\.pdf$/i, "")}-signed-audit.pdf`);
      if (!outPath) return;
      await writeFileBytes(outPath, out, "application/pdf");
      onDone(`Saved signing audit certificate PDF to ${outPath}.`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const exportEnvelopeJson = async (env: SignatureRequestEnvelope) => {
    const outPath = await pickSaveAnyFile(`${env.id}.amsigreq.json`);
    if (!outPath) return;
    await writeFileBytes(outPath, new TextEncoder().encode(JSON.stringify(env, null, 2)), "application/json");
    onDone(`Exported signature request package to ${outPath}.`);
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal modal-wide modal-wide--auto"
        data-testid="sigreq-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("sigreq.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("sigreq.title")}</strong>
          <span className="hint">{documentName || "No active PDF"}</span>
        </header>
        <div className="modal-body dlg-body dlg-form">
          {!hasTauri() && initialReqId && (
            <div className="sigreq-card" data-testid="sigreq-open-desktop-banner">
              <div className="sigreq-row">
                <span>Viewing signing request in browser fallback.</span>
                <a
                  className="pnl-btn pnl-btn--sm"
                  href={buildCollabHandoffUrls({
                    kind: "sign",
                    server: initialServer ?? "",
                    code: initialCode ?? "",
                    ...(initialFileId ? { fileId: initialFileId } : {}),
                    reqId: initialReqId,
                    signer: initialSignerEmail,
                  }).appUrl}
                >
                  Open in Desktop App
                </a>
              </div>
            </div>
          )}
          <div className="pnl-btnrow pnl-btnrow--wrap" role="tablist" aria-label="Signature Request sections">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "create"}
              className={tab === "create" ? "tool active" : "tool"}
              data-testid="sigreq-tab-create"
              onClick={() => setTab("create")}
            >
              {tr("sigreq.createTab")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "track"}
              className={tab === "track" ? "tool active" : "tool"}
              data-testid="sigreq-tab-track"
              onClick={() => setTab("track")}
            >
              Track Envelopes ({envelopes.length})
            </button>
            <input
              ref={importRef}
              type="file"
              accept=".json,.amsigreq.json"
              className="pnl-hidden-file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void handleImportJson(file);
              }}
            />
            <button
              type="button"
              className="tool"
              data-testid="sigreq-import-btn"
              onClick={() => importRef.current?.click()}
            >
              {tr("sigreq.import")}
            </button>
            {pdfBytes && (
              <button
                type="button"
                className="tool"
                data-testid="sigreq-sign-now"
                onClick={() => {
                  const targetEnv = (initialReqId ? envelopes.find((e) => e.id === initialReqId) : undefined) ?? envelopes.find((e) => e.status !== "completed");
                  const nextSigner = targetEnv ? nextEligibleSigners(targetEnv)[0] : undefined;
                  onClose();
                  bus.emit("sign:open", {
                    ...(targetEnv
                      ? {
                          sigReqContext: {
                            reqId: targetEnv.id,
                            signerId: nextSigner?.id,
                            server: targetEnv.server,
                            signerEmail: initialSignerEmail ?? nextSigner?.email,
                            recordJobId: targetEnv.recordJobId ?? initialRecordJobId,
                            recordWorkspace: targetEnv.recordWorkspace ?? initialRecordWorkspace,
                          },
                        }
                      : {}),
                  });
                }}
              >
                {tr("sigreq.signNow")}
              </button>
            )}
          </div>

          {tab === "create" ? (
            <>
              <label className="frow">
                <span>Request Title</span>
                <input
                  type="text"
                  value={title}
                  data-testid="sigreq-title-input"
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <label className="frow">
                <span>Routing Order</span>
                <span data-testid="sigreq-routing-select">
                  <Select<RoutingOrder>
                    ariaLabel="Routing Order"
                    value={routingOrder}
                    onChange={(v) => setRoutingOrder(v)}
                    options={[
                      { value: "sequential", label: "Sequential (one after another)" },
                      { value: "parallel", label: "Parallel (all at once)" },
                    ]}
                  />
                </span>
              </label>

              <div className="sigreq-card">
                <div className="sigreq-row">
                  <strong>Signers ({signers.length})</strong>
                  <button
                    type="button"
                    className="tool"
                    data-testid="sigreq-add-signer"
                    onClick={() => setSigners((p) => [...p, { name: "", email: "", role: "Reviewer" }])}
                  >
                    + Add Signer
                  </button>
                </div>
                {signers.map((s, idx) => (
                  <div className="sigreq-signer-row" key={idx}>
                    <input
                      type="text"
                      placeholder={`Signer ${idx + 1} Name`}
                      value={s.name}
                      data-testid={`sigreq-signer-name-${idx}`}
                      onChange={(e) =>
                        setSigners((p) => p.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))
                      }
                    />
                    <input
                      type="email"
                      placeholder="Email"
                      value={s.email}
                      data-testid={`sigreq-signer-email-${idx}`}
                      onChange={(e) =>
                        setSigners((p) => p.map((x, i) => (i === idx ? { ...x, email: e.target.value } : x)))
                      }
                    />
                    <input
                      type="text"
                      placeholder="Role"
                      value={s.role}
                      onChange={(e) =>
                        setSigners((p) => p.map((x, i) => (i === idx ? { ...x, role: e.target.value } : x)))
                      }
                    />
                    <button
                      type="button"
                      className="pnl-btn pnl-btn--sm"
                      disabled={signers.length <= 1}
                      onClick={() => setSigners((p) => p.filter((_, i) => i !== idx))}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>

              {currentPlanroomSession() && (
                <label className="frow">
                  <span>Plan Room Sync</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <input
                      type="checkbox"
                      checked={uploadPdfToPlanroom}
                      onChange={(e) => setUploadPdfToPlanroom(e.target.checked)}
                    />
                    <span className="hint">Upload active PDF &amp; embed Plan Room code in signer links</span>
                  </span>
                </label>
              )}
              {widgets.length > 0 ? (
                <div className="sigreq-card">
                  <strong>Signature Fields ({widgets.length} unsigned)</strong>
                  {widgets.map((w) => (
                    <div className="sigreq-row" key={w.fieldName}>
                      <span>{w.fieldName} (p.{w.page + 1})</span>
                      <Select
                        ariaLabel={`Assign ${w.fieldName}`}
                        value={String(fieldAssign[w.fieldName] ?? 0)}
                        onChange={(v) =>
                          setFieldAssign((p) => ({ ...p, [w.fieldName]: Number(v) || 0 }))
                        }
                        options={signers.map((s, i) => ({
                          value: String(i),
                          label: s.name.trim() || `Signer ${i + 1}`,
                        }))}
                      />
                    </div>
                  ))}
                </div>
              ) : (
                <p className="hint">
                  No unsigned signature fields detected on this sheet yet; tracking works as document-level sign-off, or use Add Field first to bind specific boxes.
                </p>
              )}
            </>
          ) : envelopes.length === 0 ? (
            <div className="sigreq-card">
              <p className="hint">No signature requests created yet.</p>
              {initialServer && initialCode && (
                <button
                  type="button"
                  className="pnl-btn pnl-btn--sm"
                  data-testid="sigreq-join-planroom"
                  onClick={() => {
                    const target = {
                      kind: "sign" as const,
                      server: initialServer,
                      code: initialCode,
                      ...(initialFileId ? { fileId: initialFileId } : {}),
                      ...(initialReqId ? { reqId: initialReqId } : {}),
                      ...(initialSignerEmail ? { signer: initialSignerEmail } : {}),
                    };
                    setPendingCollabHandoff(target);
                    bus.emit("panel:open", { id: "collaboration" });
                    bus.emit("collab:handoff", target);
                    onClose();
                  }}
                >
                  Join Plan Room &amp; Sync Envelope
                </button>
              )}
            </div>
          ) : (
            <div style={{ display: "grid", gap: 8, maxHeight: 340, overflowY: "auto" }}>
              {envelopes.map((env) => {
                const eligibleIds = new Set(nextEligibleSigners(env).map((s) => s.id));
                const canDischarge = signRequestCanDischarge(env);
                const linkedRecordJobId = env.recordJobId ?? initialRecordJobId ?? activeProjectRecordJobId;
                const linkedRecordWorkspace = env.recordWorkspace ?? initialRecordWorkspace;
                return (
                  <div className="sigreq-card" key={env.id} data-testid={`sigreq-env-${env.id}`}>
                    <div className="sigreq-row">
                      <strong>{env.title}</strong>
                      <span className="pnl-btnrow">
                        {canDischarge && (
                          <span className="signoff-status signoff-status--approved" data-testid="sigreq-ready-discharge">
                            {tr("rec.readyToDischarge")}
                          </span>
                        )}
                        <span className={`signoff-status signoff-status--${env.status === "completed" ? "approved" : "pending"}`}>
                          {env.status}
                        </span>
                      </span>
                    </div>
                    <div className="hint">
                      {env.documentName} · {env.routingOrder} · SHA-256 {env.documentSha256.slice(0, 12)}…
                      {env.signedSha256 ? ` · Signed SHA-256 ${env.signedSha256.slice(0, 12)}…` : ""}
                      {env.planroomCode ? ` · Plan Room ${env.planroomCode}` : ""}
                      {linkedRecordJobId ? ` · Record Job ${linkedRecordJobId}` : ""}
                      {env.shareUrl ? " · Share link ready" : ""}
                    </div>
                    {env.signers.map((s) => {
                      const cls =
                        s.status === "signed"
                          ? "signoff-status signoff-status--approved"
                          : s.status === "declined"
                            ? "signoff-status signoff-status--revise"
                            : "signoff-status signoff-status--pending";
                      const highlighted = initialSignerEmail && s.email.toLowerCase() === initialSignerEmail.toLowerCase();
                      return (
                        <div className="sigreq-row" key={s.id}>
                          <span>
                            {s.order}. {s.name}{highlighted ? " (You)" : ""} · {s.email || s.role}
                          </span>
                          <span className="pnl-btnrow">
                            <span className={cls}>{s.status}</span>
                            {eligibleIds.has(s.id) && s.status !== "signed" && (
                              <>
                                <button
                                  type="button"
                                  className="pnl-btn pnl-btn--sm"
                                  onClick={() => void handleSignerAction(env, s.id, "viewed")}
                                >
                                  Viewed
                                </button>
                                {pdfBytes && (
                                  <button
                                    type="button"
                                    className="pnl-btn pnl-btn--sm"
                                    onClick={() => {
                                      onClose();
                                      bus.emit("sign:open", {
                                        sigReqContext: {
                                          reqId: env.id,
                                          signerId: s.id,
                                          server: env.server,
                                          signerEmail: s.email,
                                          recordJobId: linkedRecordJobId,
                                          recordWorkspace: linkedRecordWorkspace,
                                        },
                                      });
                                    }}
                                  >
                                    Sign PDF…
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="pnl-btn pnl-btn--sm"
                                  onClick={() => void handleSignerAction(env, s.id, "signed")}
                                >
                                  Mark Signed
                                </button>
                                <button
                                  type="button"
                                  className="pnl-btn pnl-btn--sm"
                                  data-testid="sigreq-decline-btn"
                                  onClick={() => void handleSignerAction(env, s.id, "declined")}
                                >
                                  {tr("sigreq.decline")}
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              className="pnl-btn pnl-btn--sm"
                              onClick={() => {
                                void navigator.clipboard?.writeText(signerSigningUrl(env, s.id, s.email));
                                onDone(`Copied universal signing link for ${s.name}.`);
                              }}
                            >
                              Copy Link
                            </button>
                          </span>
                        </div>
                      );
                    })}
                    <div className="pnl-btnrow">
                      <button type="button" className="tool" disabled={busy} onClick={() => void exportAuditPdf(env)}>
                        Save Audit Certificate PDF…
                      </button>
                      <button type="button" className="tool" disabled={busy} onClick={() => void exportEnvelopeJson(env)}>
                        Export .amsigreq.json…
                      </button>
                      {linkedRecordJobId && (
                        <button
                          type="button"
                          className="tool"
                          data-testid="sigreq-open-record"
                          onClick={() => {
                            const link = buildRecordJobDeepLink(linkedRecordJobId, {
                              server: env.server,
                              workspace: linkedRecordWorkspace,
                              label: env.title,
                            });
                            void openSuiteUrl(hasTauri() ? link.appUrl : (link.webOpenUrl || link.universalUrl));
                          }}
                        >
                          {tr("rec.openInRecord")}
                        </button>
                      )}
                      {env.server && (
                        <button
                          type="button"
                          className="tool"
                          data-testid="sigreq-server-refresh"
                          disabled={busy}
                          onClick={() => void refreshServerEnv(env)}
                        >
                          Refresh
                        </button>
                      )}
                      <button
                        type="button"
                        className="tool"
                        data-testid="sigreq-server-delete"
                        onClick={() => void handleDeleteFromServer(env)}
                      >
                        {env.server && manageKeys[env.id] ? "Delete on Server" : "Remove"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" disabled={busy} onClick={onClose}>
            {tr("sigreq.close")}
          </button>
          {tab === "create" && (
            <>
              {signReqServer && (
                <>
                  <label className="pnl-check">
                    <input
                      type="checkbox"
                      data-testid="sigreq-send-invites"
                      checked={sendInvites}
                      onChange={(e) => setSendInvites(e.target.checked)}
                    />
                    Email invites
                  </label>
                  <button
                    type="button"
                    className="tool"
                    data-testid="sigreq-server-publish"
                    disabled={busy || !pdfBytes}
                    onClick={() => void handlePublishToServer()}
                  >
                    Publish to Server
                  </button>
                </>
              )}
              {currentPlanroomSession() && (
                <button type="button" className="tool" disabled={busy} onClick={() => void handleCreate(true)}>
                  {tr("sigreq.postPlanroom")}
                </button>
              )}
              <button
                type="button"
                className="btn"
                data-testid="sigreq-create-submit"
                disabled={busy || !pdfBytes}
                onClick={() => void handleCreate(false)}
              >
                {tr("sigreq.send")}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
