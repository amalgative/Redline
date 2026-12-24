import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../useT";
import { PanelTitle } from "./PanelTitle";
import { diagnoseCertificate } from "../../engine/sign/certDiagnostics";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useSceneStore } from "../../state/sceneStore";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { checkRevocation, hasTauri, type RevocationReport } from "../../ipc/commands";
import { bus } from "../../ipc/bus";
import {
  readDocumentSecurityStore,
  readSignatures,
  type DocumentSecurityStoreSummary,
  type SignatureInfo,
  type SignatureStatus,
  verdict,
} from "../../engine/sign/signatures";
import { signedRefusal } from "../../engine/forms/formValues";
import { armFieldPlacement } from "../../engine/forms/fieldPlacement";
import { armSignPlacement, disarmSignPlacement } from "../../engine/sign/signPlacement";
import { deleteFormField, renameFormField, setFieldRequired } from "../../engine/forms/formWrite";
import { usePermissions } from "./usePermissions";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { MySignatures } from "./MySignatures";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";
import { confirmAction } from "../../state/confirmStore";

/** One line of plain English per state. ⚠ Never claims unconditional validity in prose. */
function describe(status: SignatureStatus): { label: string; detail: string; tone: "ok" | "warn" | "info" } {
  switch (status.state) {
    case "valid":
      return { label: "Verified", detail: `Signed by ${status.signer}.`, tone: "ok" };
    case "invalid-digest":
      return { label: "Does not match", detail: "The signed bytes have changed.", tone: "warn" };
    case "invalid-signature":
      return {
        label: "Signature does not verify",
        detail: `The document is unchanged, but this signature was not made by the certificate it names (${status.signer}).`,
        tone: "warn",
      };
    case "modified-after":
      return {
        label: "Changed after signing",
        detail: "The file was added to after this signature was applied, so it no longer covers the whole document.",
        tone: "warn",
      };
    case "untrusted-issuer":
      return { label: "Issuer not in a trusted list", detail: `Signed by ${status.signer}.`, tone: "info" };
    case "expired":
      return { label: "Certificate expired", detail: `Signed by ${status.signer}.`, tone: "warn" };
    case "revoked":
      return { label: "Certificate revoked", detail: `Signed by ${status.signer}.`, tone: "warn" };
    case "unsupported":
      return { label: "Not verified", detail: status.reason, tone: "info" };
  }
}

const fmt = (ms?: number) => (ms ? new Date(ms).toLocaleString() : "—");

export function SignaturesPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);

  const perms = usePermissions(activeDocId);
  const formsDenied = perms.reasonFor("fillForms");
  const setActiveTool = useSceneStore((st) => st.setActiveTool);
  const trustSystemRoots = useSettingsStore((st) => st.settings.trustSystemRoots);

  const [sigs, setSigs] = useState<SignatureInfo[]>([]);
  const [dss, setDss] = useState<DocumentSecurityStoreSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revocation, setRevocation] = useState<Map<string, RevocationReport>>(new Map());
  const [note, setNote] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ field: string; draft: string } | null>(null);
  const [fillSignOpen, setFillSignOpen] = useState(() => !hasTauri());
  const [menu, setMenu] = useState<
    { x: number; y: number; field: string; required: boolean; page: number | null } | null
  >(null);

  useEffect(() => setRevocation(new Map()), [activeDocId]);

  const refresh = useCallback(async () => {
    if (!activeDocId) {
      setSigs([]);
      setDss(null);
      return;
    }
    const rt = docRegistry.get(activeDocId);
    if (!rt) {
      setSigs([]);
      setDss(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const [nextSigs, nextDss] = await Promise.all([
        readSignatures(rt.pdfBytes.slice(0), trustSystemRoots),
        readDocumentSecurityStore(rt.pdfBytes.slice(0)),
      ]);
      setSigs(nextSigs);
      setDss(nextDss);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSigs([]);
      setDss(null);
    } finally {
      setBusy(false);
    }
  }, [activeDocId, trustSystemRoots]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    setNote(null);
    setRenaming(null);
  }, [activeDocId]);

  useEffect(() => bus.on("document:bytesChanged", () => void refresh()), [refresh]);
  useEffect(() => bus.on("signatures:changed", () => void refresh()), [refresh]);
  useEffect(() => bus.on("digitalIds:changed", () => void refresh()), [refresh]);

  useEffect(() => {
    const off = bus.on("forms:fieldPlaced", (e) => {
      if (e.docId !== activeDocId || e.type !== "signature") return;
      setBusy(false);
      setNote(e.error ?? `Added ${e.name}. Click it on the sheet or press Sign… to sign.`);
    });
    return off;
  }, [activeDocId]);

  const signed = sigs.filter((s) => s.signed);
  const unsigned = sigs.filter((s) => !s.signed);
  const desktop = hasTauri();
  const desktopOnlyReason = desktop
    ? undefined
    : "OS root certificates and DocuSign require the desktop app. Web revocation checks, timestamps, and LTV use CORS-enabled CA/TSA endpoints or a configured PKI CORS Relay URL in Settings.";

  /**
   * ⚠⚠ **Built by the engine (`signedRefusal`), never duplicated in prose.**
   */
  const refusalFor = (what: string): string | null =>
    formsDenied ?? (signed.length ? signedRefusal(signed.map((s) => ({ name: s.fieldName })), what) : null);

  const addDenied = refusalFor("Adding a field");

  const applyBytes = async (next: Uint8Array) => {
    if (!activeDocId) return;
    const bytes = next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer;
    await replaceDocumentBytes(activeDocId, bytes);
  };

  const write = async (job: (pdf: ArrayBuffer) => Promise<Uint8Array>, ok: string) => {
    if (!activeDocId) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    setBusy(true);
    setNote(null);
    try {
      await applyBytes(await job(rt.pdfBytes.slice(0)));
      setNote(ok);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const goToPage = (page: number) => {
    if (!activeDocId) return;
    useDocumentsStore.getState().setCurrentPage(activeDocId, page);
    revealOnPage({ docId: activeDocId, page, mode: "fitPage" });
  };

  const placeField = () => {
    if (!activeDocId) return;
    disarmSignPlacement();
    setNote("Drag a rectangle on the sheet to place an unsigned signature field.");
    armFieldPlacement(activeDocId, "signature");
    setActiveTool("formfield");
  };

  const placeAndSign = () => {
    if (!activeDocId) return;
    setNote("Drag a rectangle on the sheet where you want your signature to appear.");
    armSignPlacement(activeDocId);
    setActiveTool("formfield");
  };

  const commitRename = async () => {
    const r = renaming;
    if (!r) return;
    setRenaming(null);
    if (!r.draft.trim() || r.draft.trim() === r.field) return;
    await write((pdf) => renameFormField(pdf, r.field, r.draft.trim()), `Renamed to ${r.draft.trim()}.`);
  };

  const removeField = async (name: string) => {
    if (
      !(await confirmAction({
        message: `Delete the signature field “${name}”?`,
        confirmLabel: "Delete",
      }))
    )
      return;
    await write((pdf) => deleteFormField(pdf, name), `Deleted ${name}.`);
  };

  const rowMenuItems = (field: string, required: boolean, page: number | null): ContextMenuItem[] => [
    {
      label: "Sign this field…",
      onClick: () => bus.emit("sign:open", { targetField: field }),
      disabled: busy || !activeDocId,
    },
    {
      label: "Go to field",
      onClick: () => page !== null && goToPage(page),
      disabled: page === null,
    },
    {
      label: "Rename…",
      separatorBefore: true,
      onClick: () => setRenaming({ field, draft: field }),
      disabled: busy || !!refusalFor("Renaming a field"),
    },
    {
      label: "Delete field",
      onClick: () => {
        setMenu(null);
        void removeField(field);
      },
      disabled: busy || !!refusalFor("Deleting a field"),
    },
    {
      label: required ? "Not required" : "Required",
      separatorBefore: true,
      onClick: () =>
        void write(
          (pdf) => setFieldRequired(pdf, field, !required),
          `${field} is ${!required ? "now required" : "no longer required"}.`,
        ),
      disabled: busy || !!refusalFor("Changing a field's flags"),
    },
  ];

  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    uiItem(
      "Sign Document…",
      "Opens SignDocumentDialog for interactive signing — requires a user-typed passphrase and save target, so signing is deliberately not a conductor action.",
      () => bus.emit("sign:open", {}),
      { disabled: !activeDocId || busy },
    ),
    uiItem(
      "Add Signature Field",
      "`placeField` arms field PLACEMENT — sets the panel note, calls `armFieldPlacement`, and activates `formfield`.",
      placeField,
      {
        disabled: !activeDocId || busy || !!addDenied,
        title: addDenied ?? "Drag a rectangle on the sheet to place a signature field",
      },
    ),
    uiItem(
      "Manage Digital IDs…",
      "Open the Digital IDs, Trusted Certificates, Appearances, and Timestamp dialog.",
      () => bus.emit("digitalIds:manage", {}),
      {},
    ),
    uiItem(
      "Request Signatures…",
      "Opens SignatureRequestDialog to configure multi-signer routing, generate universal signing links, and export a Signing Audit Certificate PDF.",
      () => bus.emit("sigreq:open", {}),
      { disabled: !activeDocId || busy },
    ),
  ];

  const fillSignSection = (
    <div className="pnl-section">
      <button
        type="button"
        className="pnl-disclosure"
        aria-expanded={fillSignOpen}
        onClick={() => setFillSignOpen((v) => !v)}
      >
        <span className="pnl-disclosure-caret">{fillSignOpen ? "▾" : "▸"}</span>
        <span>E-Signature (Fill &amp; Sign)</span>
        <span className="pnl-disclosure-summary">{fillSignOpen ? "Hide" : "Type, draw, or import"}</span>
      </button>
      {fillSignOpen && <MySignatures />}
    </div>
  );

  return (
    <div className="pnl-wrap" ref={wrapRef}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.signatures" /></span>
        <span className="pnl-count">
          {signed.length} signed{unsigned.length ? ` · ${unsigned.length} awaiting` : ""}
        </span>
      </div>

      <div className="pnl-toolbar">
        <button
          className={!activeDocId || busy ? "tool" : "tool active"}
          disabled={!activeDocId || busy}
          title={
            !activeDocId
              ? "Open a document to sign it"
              : unsigned.length > 0
                ? "Sign an unsigned signature field"
                : "Drag a visible signature box on the sheet to sign"
          }
          onClick={() => (unsigned.length > 0 ? bus.emit("sign:open", {}) : placeAndSign())}
        >
          Sign…
        </button>
        <button
          className="tool"
          disabled={!activeDocId || busy || !!addDenied}
          title={addDenied ?? "Drag a rectangle on the sheet to place a signature field"}
          onClick={placeField}
        >
          Add Field
        </button>
        <button
          className="tool"
          onClick={() => bus.emit("digitalIds:manage", {})}
          title="Manage Digital IDs, trusted certs, appearances, and TSA"
        >
          Manage IDs…
        </button>
        <button
          className="tool"
          disabled={busy || !activeDocId || !signed.length}
          title="Check online (OCSP/CRL) whether certificates were revoked"
          onClick={() => {
            const rt = activeDocId ? docRegistry.get(activeDocId) : null;
            if (!rt) return;
            setBusy(true);
            setError(null);
            void checkRevocation(rt.pdfBytes.slice(0), trustSystemRoots)
              .then((rs) => setRevocation(new Map(rs.map((r) => [r.field, r]))))
              .catch((e) => setError(e instanceof Error ? e.message : String(e)))
              .finally(() => setBusy(false));
          }}
        >
          Check revocation
        </button>
        {desktop && (
          <button
            className="tool"
            disabled={busy || !activeDocId}
            title="Send document via DocuSign…"
            onClick={() => bus.emit("docusign:open", {})}
          >
            DocuSign…
          </button>
        )}
        <button
          className="tool"
          data-testid="sig-request-btn"
          disabled={busy || !activeDocId}
          title="Assign multi-signer signature requests and generate a Completion Audit Certificate PDF"
          onClick={() => bus.emit("sigreq:open", {})}
        >
          {tr("sig.request")}
        </button>
        <span className="pnl-grow" />
        <button className="tool" onClick={() => void refresh()} disabled={busy || !activeDocId}>
          {busy ? "Reading…" : tr("sig.refresh")}
        </button>
      </div>

      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        {error && <div className="pnl-note err">{error}</div>}
        {addDenied && <div className="pnl-note err">{addDenied}</div>}
        {note && (
          <div className="pnl-note" onClick={() => setNote(null)}>
            {note}
          </div>
        )}

        {!desktop && fillSignSection}

        {!activeDocId && <div className="pnl-empty-msg">Open a document to sign or inspect signatures.</div>}

        {activeDocId && !busy && !sigs.length && !error && (
          <div className="pnl-section">
            <div className="pnl-subhead">{tr("sig.certSigning")}</div>
            <p className="pnl-note">
              Sign or certify this PDF with a Digital ID, or add signature fields for others.
            </p>
            <div className="pnl-toolbar">
              <button
                className="tool active"
                title="Draw a signature box on the sheet and sign it"
                onClick={placeAndSign}
              >
                Place &amp; Sign Box…
              </button>
              <button
                className="tool"
                title="Sign without a visible signature box"
                onClick={() => bus.emit("sign:open", {})}
              >
                Sign Invisible…
              </button>
            </div>
          </div>
        )}

        {signed.length > 0 && (
          <div className="pnl-note">
            Verifies signature bytes and trusted certificate chains. Click{" "}
            <strong>Check revocation</strong> to check online if a certificate was revoked —
            otherwise a key reported stolen still verifies.
          </div>
        )}

        {signed.map((s) => {
          const answer = revocation.get(s.fieldName);
          const status = answer
            ? verdict({
                byteRange: s.byteRange,
                bytesAfter: s.bytesAfter,
                subFilter: s.subFilter,
                signer: s.signer,
                signedAt: s.signedAt,
                certifies: s.certifies,
                crypto: s.crypto,
                revocation: { status: answer.status, revokedAt: answer.revokedAt },
              })
            : s.status;
          const d = describe(status);
          const unasked = answer?.status === "unknown" ? answer.detail : null;
          return (
            <div className="pnl-section" key={s.fieldName}>
              <div className="pnl-subhead">
                <span>{s.signer || s.fieldName}</span>
                <span className={`pnl-sig-badge pnl-sig-badge--${d.tone}`}>{d.label}</span>
              </div>
              <div className="pnl-lead">{d.detail}</div>
              {unasked && (
                <div className="pnl-lead">Revocation unknown: {unasked}.</div>
              )}
              <div className="pnl-kv">
                <span>Field</span>
                <span>{s.fieldName}</span>
              </div>
              {s.page !== null && (
                <div className="pnl-kv">
                  <span>Page</span>
                  <span>
                    <button className="pnl-linkbtn" onClick={() => goToPage(s.page!)}>
                      {s.page + 1}
                    </button>
                  </span>
                </div>
              )}
              <div className="pnl-kv">
                <span>Signed</span>
                <span>{fmt(s.signedAt)}</span>
              </div>
              {s.reason && (
                <div className="pnl-kv">
                  <span>Reason</span>
                  <span>{s.reason}</span>
                </div>
              )}
              {s.location && (
                <div className="pnl-kv">
                  <span>Location</span>
                  <span>{s.location}</span>
                </div>
              )}
              {s.certifies && (
                <div className="pnl-kv">
                  <span>Certifies</span>
                  <span>
                    {s.certifies === "no-changes"
                      ? "no changes allowed"
                      : s.certifies === "form-fill"
                        ? "form fill-in only"
                        : "form fill-in and annotation"}
                  </span>
                </div>
              )}
              {(answer?.source || (s.crypto && (s.crypto.trustedVia || s.crypto.timestamped)) || s.subFilter) && (
                <details className="pnl-details">
                  <summary>Certificate details</summary>
                  {answer && answer.source !== "" && answer.status !== "unknown" && (
                    <div className="pnl-kv">
                      <span>Checked via</span>
                      <span>{answer.source === "ocsp" ? "OCSP" : "CRL"}</span>
                    </div>
                  )}
                  {s.crypto?.timestamped && (
                    <div className="pnl-kv">
                      <span>Timestamp</span>
                      <span>RFC 3161</span>
                    </div>
                  )}
                  {s.crypto && s.crypto.trustedVia !== "" && (
                    <div className="pnl-kv">
                      <span>Trusted via</span>
                      <span
                        title={
                          s.crypto.trustedVia === "explicit"
                            ? "Certificate explicitly trusted in Manage IDs"
                            : "OS system root certificate store"
                        }
                      >
                        {s.crypto.trustedVia === "explicit" ? "Trusted cert list" : "OS root store"}
                      </span>
                    </div>
                  )}
                  {s.subFilter && (
                    <div className="pnl-kv">
                      <span>Format</span>
                      <span>{s.subFilter}</span>
                    </div>
                  )}
                  {s.crypto && (() => {
                    const diag = diagnoseCertificate({
                      notBefore: s.crypto.notBefore,
                      notAfter: s.crypto.notAfter,
                      chain: s.crypto.chain,
                      selfSigned: s.crypto.selfSigned,
                      issuer: s.crypto.issuer,
                      subject: s.crypto.signer,
                    });
                    return (
                      <div className="pnl-kv" data-testid="sig-cert-diagnostics">
                        <span>Certificate</span>
                        <span title={diag.summary}>{diag.status} — {diag.summary}</span>
                      </div>
                    );
                  })()}
                </details>
              )}
            </div>
          );
        })}

        {unsigned.length > 0 && (
          <div className="pnl-section">
            <div className="pnl-subhead">
              <span>Awaiting signature ({unsigned.length})</span>
            </div>
            <ul className="pnl-flags" role="list">
              {unsigned.map((s) => (
                <li key={s.fieldName}>
                  {renaming?.field === s.fieldName ? (
                    <input
                      className="pnl-inp pnl-grow"
                      autoFocus
                      value={renaming.draft}
                      aria-label={`Rename ${s.fieldName}`}
                      onChange={(e) => setRenaming({ field: s.fieldName, draft: e.target.value })}
                      onBlur={() => void commitRename()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void commitRename();
                        if (e.key === "Escape") setRenaming(null);
                      }}
                    />
                  ) : (
                    <button
                      className="pnl-flag-row"
                      title={s.page !== null ? `Go to page ${s.page + 1}` : "Not placed on a page"}
                      onClick={() => s.page !== null && goToPage(s.page)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setMenu({
                          x: e.clientX,
                          y: e.clientY,
                          field: s.fieldName,
                          required: s.required,
                          page: s.page,
                        });
                      }}
                    >
                      <span className="pnl-flag-label">{s.fieldName}</span>
                      {s.required && (
                        <span className="pnl-search-src" title="Required">
                          req
                        </span>
                      )}
                      <span className="pnl-flag-page">{s.page !== null ? `p. ${s.page + 1}` : "—"}</span>
                    </button>
                  )}
                  <button
                    className="tool"
                    disabled={busy || !activeDocId}
                    title={`Sign into “${s.fieldName}”`}
                    onClick={() => bus.emit("sign:open", { targetField: s.fieldName })}
                  >
                    Sign…
                  </button>
                  <button
                    className="tool"
                    aria-label={`Actions for ${s.fieldName}`}
                    title="Field actions (Required, Rename, Delete)"
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setMenu({
                        x: r.left,
                        y: r.bottom,
                        field: s.fieldName,
                        required: s.required,
                        page: s.page,
                      });
                    }}
                  >
                    ⋯
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {dss && (
          <div className="pnl-section">
            <div className="pnl-subhead">
              <span>Long-Term Validation (/DSS)</span>
            </div>
            <div className="pnl-kv">
              <span>Embedded certs</span>
              <span>{dss.certs}</span>
            </div>
            <div className="pnl-kv">
              <span>OCSP responses</span>
              <span>{dss.ocsps}</span>
            </div>
            <div className="pnl-kv">
              <span>CRLs</span>
              <span>{dss.crls}</span>
            </div>
            {dss.vri > 0 && (
              <div className="pnl-kv">
                <span>VRI entries</span>
                <span>{dss.vri}</span>
              </div>
            )}
          </div>
        )}
        {desktop ? fillSignSection : (
          <div className="pnl-section">
            <div className="pnl-subhead">{tr("sig.desktopOnly")}</div>
            <p className="pnl-note">{desktopOnlyReason}</p>
          </div>
        )}
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={rowMenuItems(menu.field, menu.required, menu.page)}
          onClose={() => setMenu(null)}
        />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
