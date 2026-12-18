import { useEffect, useState } from "react";
import {
  buildSigningAuditCertificatePdf,
  createSignatureRequest,
  formatSigReqChatRecord,
  nextEligibleSigners,
  type RoutingOrder,
  type SigReqFieldAssignment,
  type SignatureRequestEnvelope,
} from "../engine/sign/signatureRequest";
import { readSignatureWidgets, type SignatureWidget } from "../engine/sign/signatures";
import { useSignatureRequestStore } from "../state/signatureRequestStore";
import { currentAuthor } from "../state/authorStore";
import { pickSaveAnyFile, pickSavePdf, writeFileBytes, hasTauri } from "../ipc/commands";
import { buildCollabHandoffUrls } from "../engine/interop/collabHandoff";
import { currentPlanroomSession, sendPlanroomChat, usePlanroomStore } from "./planroomSession";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";

interface Props {
  open: boolean;
  pdfBytes: Uint8Array | null;
  documentName: string;
  initialReqId?: string;
  initialSignerEmail?: string;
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
  onDone,
  onError,
  onClose,
}: Props) {
  const tr = useT();
  const envelopes = useSignatureRequestStore((s) => s.envelopes);
  const addEnvelope = useSignatureRequestStore((s) => s.addEnvelope);
  const recordEvent = useSignatureRequestStore((s) => s.recordEvent);
  const removeEnvelope = useSignatureRequestStore((s) => s.removeEnvelope);
  const syncFromChat = useSignatureRequestStore((s) => s.syncFromChat);
  const planroomChat = usePlanroomStore((s) => s.chat);

  const [tab, setTab] = useState<"create" | "track">(initialReqId ? "track" : "create");
  const [title, setTitle] = useState("");
  const [routingOrder, setRoutingOrder] = useState<RoutingOrder>("sequential");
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
    if (initialReqId) setTab("track");
    else setTab("create");
    setTitle(`Signature Request — ${documentName || "Document"}`);
    if (pdfBytes) {
      void readSignatureWidgets(pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength) as ArrayBuffer)
        .then((ws) => setWidgets(ws.filter((w) => !w.signed)))
        .catch(() => setWidgets([]));
    } else {
      setWidgets([]);
    }
  }, [open, pdfBytes, documentName, initialReqId, planroomChat, syncFromChat]);

  if (!open) return null;

  const signerSigningUrl = (env: SignatureRequestEnvelope, email: string): string =>
    buildCollabHandoffUrls({
      kind: "sign",
      server: "",
      code: "",
      reqId: env.id,
      ...(email ? { signer: email } : {}),
    }).webUrl;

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
      });
      // Map temporary field assignments cleanly onto generated signer IDs
      env.fieldAssignments = env.fieldAssignments.map((fa) => ({
        fieldName: fa.fieldName,
        signerId: env.signers[Number(fa.signerId) - 1]?.id ?? env.signers[0]!.id,
      }));
      addEnvelope(env);
      const firstUrl = signerSigningUrl(env, env.signers[0]?.email ?? "");
      await navigator.clipboard?.writeText(firstUrl).catch(() => {});
      if (postToPlanroom && currentPlanroomSession()) {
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
        className="modal modal-wide"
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
        <div className="modal-body" style={{ display: "grid", gap: 10 }}>
          {!hasTauri() && initialReqId && (
            <div className="sigreq-card" data-testid="sigreq-open-desktop-banner">
              <div className="sigreq-row">
                <span>Viewing signing request in browser fallback.</span>
                <a
                  className="pnl-btn pnl-btn--sm"
                  href={buildCollabHandoffUrls({
                    kind: "sign",
                    server: "",
                    code: "",
                    reqId: initialReqId,
                    signer: initialSignerEmail,
                  }).appUrl}
                >
                  Open in Desktop App
                </a>
              </div>
            </div>
          )}
          <div className="pnl-btnrow" role="tablist" aria-label="Signature Request sections">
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
                <select
                  value={routingOrder}
                  data-testid="sigreq-routing-select"
                  onChange={(e) => setRoutingOrder(e.target.value as RoutingOrder)}
                >
                  <option value="sequential">Sequential (one after another)</option>
                  <option value="parallel">Parallel (all at once)</option>
                </select>
              </label>

              <div className="sigreq-card">
                <div className="sigreq-row">
                  <strong>Signers ({signers.length})</strong>
                  <button
                    type="button"
                    className="pnl-btn pnl-btn--sm"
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

              {widgets.length > 0 ? (
                <div className="sigreq-card">
                  <strong>Signature Fields ({widgets.length} unsigned)</strong>
                  {widgets.map((w) => (
                    <div className="sigreq-row" key={w.fieldName}>
                      <span>{w.fieldName} (p.{w.page + 1})</span>
                      <select
                        value={String(fieldAssign[w.fieldName] ?? 0)}
                        onChange={(e) =>
                          setFieldAssign((p) => ({ ...p, [w.fieldName]: Number(e.target.value) || 0 }))
                        }
                      >
                        {signers.map((s, i) => (
                          <option key={i} value={String(i)}>
                            {s.name.trim() || `Signer ${i + 1}`}
                          </option>
                        ))}
                      </select>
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
            <p className="hint">No signature requests created yet.</p>
          ) : (
            <div style={{ display: "grid", gap: 8, maxHeight: 340, overflowY: "auto" }}>
              {envelopes.map((env) => {
                const eligibleIds = new Set(nextEligibleSigners(env).map((s) => s.id));
                return (
                  <div className="sigreq-card" key={env.id} data-testid={`sigreq-env-${env.id}`}>
                    <div className="sigreq-row">
                      <strong>{env.title}</strong>
                      <span className={`signoff-status signoff-status--${env.status === "completed" ? "approved" : "pending"}`}>
                        {env.status}
                      </span>
                    </div>
                    <div className="hint">
                      {env.documentName} · {env.routingOrder} · SHA-256 {env.documentSha256.slice(0, 12)}…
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
                                  onClick={() => recordEvent(env.id, s.id, "viewed")}
                                >
                                  Viewed
                                </button>
                                <button
                                  type="button"
                                  className="pnl-btn pnl-btn--sm"
                                  onClick={() => recordEvent(env.id, s.id, "signed")}
                                >
                                  Mark Signed
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              className="pnl-btn pnl-btn--sm"
                              onClick={() => {
                                void navigator.clipboard?.writeText(signerSigningUrl(env, s.email));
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
                      <button type="button" className="tool" onClick={() => removeEnvelope(env.id)}>
                        Remove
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
