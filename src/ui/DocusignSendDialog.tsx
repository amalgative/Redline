import { useEffect, useRef, useState } from "react";
import { useModalEscape } from "./useModalEscape";
import {
  docusignDownload,
  docusignSend,
  docusignSession,
  docusignSignInApp,
  docusignStatus,
  hasTauri,
  pickSavePdf,
  type DocusignSession,
} from "../ipc/commands";
import { signersForAssignments, type FieldAssignment } from "../engine/sign/docusignTabs";
import { readSignatures, type SignatureInfo } from "../engine/sign/signatures";
import { useSettingsStore } from "../state/settingsStore";

/**
 * Send this drawing for signature — `spec_hard.md` §H6b.1's confirmation.
 *
 * ## ⚠⚠⚠ THIS DIALOG *IS* THE SAFETY MECHANISM
 *
 * §H6b.1 requires an explicit confirmation naming the **file**, the
 * **recipients** and the **destination** before a drawing leaves the machine.
 * Neither `docusign_send` nor `docusignSend` can verify that happened — which is
 * exactly why nothing in this feature is a conductor action. **The only caller
 * is this component**, and there is no registry entry for anything else to
 * reach.
 *
 * So the confirmation is not a courtesy prompt to be streamlined away later. It
 * is the whole of the mechanism, and the three facts it names are the three a
 * sender can get wrong:
 *
 * - **which file** — the open document, by name;
 * - **who receives it** — every address, listed, not summarised as a count;
 * - **where it goes** — demo emails nobody, production emails clients, and
 *   ⚠⚠ both report success.
 *
 * ## ⚠⚠ THE FIELDS ARE THE TABS
 *
 * `Feature_list.md:732` *Add Signature Field* already lets a user drag the box
 * where a signature belongs, so no new placement gesture is invented here: one
 * unsigned field, one recipient. A document with no unsigned signature fields
 * cannot be sent, and the dialog says so rather than offering a Send that would
 * deliver a drawing with nothing to sign.
 */
export function DocusignSendDialog({
  open,
  pdf,
  fileName,
  onClose,
}: {
  open: boolean;
  pdf: ArrayBuffer | null;
  fileName: string;
  onClose: () => void;
}) {
  const production = useSettingsStore((s) => s.settings.docusignProduction);
  const [session, setSession] = useState<DocusignSession | null>(null);
  const [fields, setFields] = useState<SignatureInfo[]>([]);
  const [rows, setRows] = useState<Record<string, { email: string; name: string; signInApp: boolean }>>({});
  const [subject, setSubject] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  /** ⚠ Who was sent as a CAPTIVE recipient, in send order — the index is their
   *  identity to DocuSign and must match what `docusignSend` used. */
  const [captives, setCaptives] = useState<{ index: number; email: string; name: string }[]>([]);
  const [signOutcome, setSignOutcome] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  /** ⚠ The confirmation is a SECOND step, never the first click. */
  const [confirming, setConfirming] = useState(false);
  const desktop = hasTauri();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useModalEscape(open && !busy, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    if (!open || !pdf) return;
    setError(null);
    setSent(null);
    setCaptives([]);
    setSignOutcome(null);
    setStatus(null);
    setConfirming(false);
    setSubject(`Please sign ${fileName}`);
    if (!desktop) {
      setSession(null);
    } else {
      docusignSession().then(setSession).catch(() => setSession(null));
    }
    readSignatures(pdf.slice(0))
      .then((all) => {
        // ⚠ UNSIGNED only. Sending on a block somebody already signed either
        // invalidates their signature or asks for a second one in the same box.
        const open_ = all.filter((f) => !f.signed && f.page !== null && f.rect);
        setFields(open_);
        setRows(Object.fromEntries(open_.map((f) => [f.fieldName, { email: "", name: "", signInApp: false }])));
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [open, pdf, fileName]);

  if (!open) return null;

  const assignments: FieldAssignment[] = fields
    .map((f) => ({ fieldName: f.fieldName, ...rows[f.fieldName] }))
    .filter((r) => r.email.trim() !== "" && r.name.trim() !== "");

  const send = async () => {
    if (!pdf) return;
    setBusy(true);
    setError(null);
    try {
      const signers = await signersForAssignments(pdf.slice(0), assignments);
      const id = await docusignSend({
        pdf: pdf.slice(0),
        fileName,
        subject,
        signers,
        // ⚠⚠ What the user CONFIRMED, not what the session happens to be. Rust
        // refuses if the connected account is the other environment — the
        // difference between a test and an email to a client is silent.
        productionSend: production,
      });
      setSent(id);
      setConfirming(false);
      // ⚠ Captured from the SAME array that was sent, by position, because the
      // position is what the captive recipient's identity was built from.
      setCaptives(
        signers
          .map((s, index) => ({ index, email: s.email, name: s.name, captive: s.signInApp === true }))
          .filter((s) => s.captive)
          .map(({ index, email, name }) => ({ index, email, name })),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  const ready = desktop && session?.connected === true && assignments.length > 0 && fields.length > 0;

  const downloadCompleted = async () => {
    if (!sent) return;
    setBusy(true);
    setError(null);
    try {
      const base = fileName.replace(/\.pdf$/i, "") || "document";
      const documentPath = await pickSavePdf(`${base}-signed.pdf`);
      if (!documentPath) return;
      const certificatePath = /\.pdf$/i.test(documentPath)
        ? documentPath.replace(/\.pdf$/i, "-certificate.pdf")
        : `${documentPath}-certificate.pdf`;
      await docusignDownload({ envelopeId: sent, documentPath, certificatePath });
      setStatus("Saved signed PDF and Certificate of Completion.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Send for signature"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>Send for signature</strong>
        </header>

        <div className="modal-body">
          {!desktop ? (
            <p className="hint">
              Sending documents through DocuSign requires the Amalgative Redline desktop app.
            </p>
          ) : !session?.connected ? (
            <p className="hint">
              No DocuSign account is connected. Connect one in Settings ▸ Tools ▸ Signature first.
            </p>
          ) : null}
          {fields.length === 0 && !error && (
            <p className="hint">
              This document has no unsigned signature fields. Use <strong>Add Signature Field</strong> in the
              Signatures panel to place one where each signature belongs — that box becomes the place DocuSign
              asks them to sign.
            </p>
          )}

          {fields.length > 0 && (
            <>
              <label className="frow">
                <span>Subject</span>
                <input type="text" value={subject} onChange={(e) => setSubject(e.target.value)} />
              </label>
              {fields.map((f) => (
                <div key={f.fieldName} className="pnl-section">
                  <div className="pnl-subhead">
                    {f.fieldName}
                    {f.page !== null && ` — page ${f.page + 1}`}
                  </div>
                  <label className="frow">
                    <span>Name</span>
                    <input
                      type="text"
                      value={rows[f.fieldName]?.name ?? ""}
                      onChange={(e) =>
                        setRows((r) => ({ ...r, [f.fieldName]: { ...r[f.fieldName], name: e.target.value } }))
                      }
                    />
                  </label>
                  <label className="frow">
                    <span>Email</span>
                    <input
                      type="email"
                      value={rows[f.fieldName]?.email ?? ""}
                      onChange={(e) =>
                        setRows((r) => ({ ...r, [f.fieldName]: { ...r[f.fieldName], email: e.target.value } }))
                      }
                    />
                  </label>
                  {/* ⚠⚠ §H6b.5 — a recipient who signs in the app and one who is
                      emailed are DIFFERENT OBJECTS to DocuSign, and cannot be
                      converted once the envelope has gone. So this is chosen
                      here, before sending, and not afterwards. */}
                  <label className="frow">
                    <span>Signs in this app</span>
                    <input
                      type="checkbox"
                      checked={rows[f.fieldName]?.signInApp ?? false}
                      onChange={(e) =>
                        setRows((r) => ({
                          ...r,
                          [f.fieldName]: { ...r[f.fieldName], signInApp: e.target.checked },
                        }))
                      }
                    />
                  </label>
                </div>
              ))}
            </>
          )}

          {/* ⚠⚠⚠ THE CONFIRMATION — the file, the recipients and the destination,
              in one place, before anything leaves the machine. */}
          {confirming && (
            <div className="pnl-section">
              <p>
                Send <strong>{fileName}</strong> to {assignments.length}{" "}
                {assignments.length === 1 ? "person" : "people"}:
              </p>
              <ul>
                {assignments.map((a) => (
                  <li key={a.fieldName}>
                    {a.name} — {a.email}
                    {a.signInApp ? " (signs in this app)" : " (emailed a link)"}
                  </li>
                ))}
              </ul>
              <p className={production ? "hint warn" : "hint"}>
                {production
                  ? "⚠ This is the PRODUCTION account — these people will be emailed. A sent envelope cannot be recalled."
                  : "This is the demo environment: the envelope is created and nobody is emailed."}
              </p>
            </div>
          )}

          {sent && <p className="hint">Sent. DocuSign envelope {sent}.</p>}
          {sent &&
            captives.map((c) => (
              <div className="frow" key={c.index}>
                <span>
                  {c.name} signs here
                </span>
                <button
                  type="button"
                  className="tool"
                  disabled={busy}
                  onClick={() =>
                    void (async () => {
                      setBusy(true);
                      setSignOutcome(null);
                      try {
                        const event = await docusignSignInApp({
                          envelopeId: sent,
                          email: c.email,
                          name: c.name,
                          recipientIndex: c.index,
                        });
                        /* ⚠⚠ `signing_complete` is the ONLY event that means
                           signed. Reporting `cancel` or `session_timeout` as
                           success would tell a firm somebody had signed a
                           drawing they had not. */
                        setSignOutcome(
                          event === "signing_complete"
                            ? `${c.name} signed.`
                            : `${c.name} did not sign — DocuSign reported “${event || "the window closed"}”.`,
                        );
                      } catch (e) {
                        setSignOutcome(e instanceof Error ? e.message : String(e));
                      } finally {
                        setBusy(false);
                      }
                    })()
                  }
                >
                  Sign now…
                </button>
              </div>
            ))}
          {signOutcome && <p className="hint">{signOutcome}</p>}
          {/* ⚠ Status is a BUTTON. A background poll would tell DocuSign when
              this user is at their desk. */}
          {sent && (
            <div className="frow">
              <span>Has it been signed?</span>
              <button
                type="button"
                className="tool"
                disabled={busy}
                onClick={() =>
                  void (async () => {
                    setBusy(true);
                    try {
                      const st = await docusignStatus(sent);
                      /* ⚠⚠ DocuSign's own word, not a paraphrase — and the
                         per-recipient lines, because "delivered" for the
                         envelope says nothing about who has actually signed. */
                      setStatus(
                        `${st.status}${st.recipients.length ? ` — ${st.recipients.join("; ")}` : ""}`,
                      );
                    } catch (e) {
                      setStatus(e instanceof Error ? e.message : String(e));
                    } finally {
                      setBusy(false);
                    }
                  })()
                }
              >
                Check status
              </button>
              <button
                type="button"
                className="tool"
                disabled={busy}
                onClick={() => void downloadCompleted()}
                title="Download the completed signed PDF and DocuSign Certificate of Completion"
              >
                Download Signed + Certificate…
              </button>
            </div>
          )}
          {status && <p className="hint">{status}</p>}
          {error && <p className="hint warn">{error}</p>}
        </div>

        <div className="btn-row">
          {/* ⚠ Cancel first, matching every other dialog here: a stray Return
              landing where the previous button was must not send. */}
          <button type="button" className="tool" onClick={onClose} disabled={busy}>
            {sent ? "Close" : "Cancel"}
          </button>
          {!sent &&
            (confirming ? (
              <button type="button" className="tool" disabled={busy} onClick={() => void send()}>
                {production ? "Send to recipients" : "Send to demo"}
              </button>
            ) : (
              <button
                type="button"
                className="tool"
                disabled={!ready || busy}
                title={
                  session?.connected
                    ? assignments.length === 0
                      ? "Give every signature field a name and an email address"
                      : "Review before sending"
                    : "Connect a DocuSign account in Settings first"
                }
                onClick={() => setConfirming(true)}
              >
                Review…
              </button>
            ))}
        </div>
      </div>
    </div>
  );
}
