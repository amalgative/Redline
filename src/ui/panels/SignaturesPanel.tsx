import { useCallback, useEffect, useRef, useState } from "react";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useSceneStore } from "../../state/sceneStore";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { checkRevocation, hasTauri, type RevocationReport } from "../../ipc/commands";
import { bus } from "../../ipc/bus";
import { readSignatures, type SignatureInfo, type SignatureStatus, verdict } from "../../engine/sign/signatures";
import { signedRefusal } from "../../engine/forms/formValues";
import { armFieldPlacement } from "../../engine/forms/fieldPlacement";
import { armSignPlacement, disarmSignPlacement } from "../../engine/sign/signPlacement";
import { deleteFormField, renameFormField, setFieldRequired } from "../../engine/forms/formWrite";
import { usePermissions } from "./usePermissions";
import { Toggle } from "../common/Toggle";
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
  const wrapRef = useRef<HTMLDivElement>(null);
  useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);

  const perms = usePermissions(activeDocId);
  const formsDenied = perms.reasonFor("fillForms");
  const setActiveTool = useSceneStore((st) => st.setActiveTool);
  const trustSystemRoots = useSettingsStore((st) => st.settings.trustSystemRoots);

  const [sigs, setSigs] = useState<SignatureInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revocation, setRevocation] = useState<Map<string, RevocationReport>>(new Map());
  const [note, setNote] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ field: string; draft: string } | null>(null);
  const [fillSignOpen, setFillSignOpen] = useState(false);
  const [menu, setMenu] = useState<
    { x: number; y: number; field: string; required: boolean; page: number | null } | null
  >(null);

  useEffect(() => setRevocation(new Map()), [activeDocId]);

  const refresh = useCallback(async () => {
    if (!activeDocId) {
      setSigs([]);
      return;
    }
    const rt = docRegistry.get(activeDocId);
    if (!rt) {
      setSigs([]);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setSigs(await readSignatures(rt.pdfBytes.slice(0), trustSystemRoots));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSigs([]);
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
  const desktopReason = desktop
    ? undefined
    : "Cryptographic signing, verification, Digital IDs, and DocuSign require the Amalgative Redline desktop app.";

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
      disabled: !desktop || busy || !activeDocId,
      title: desktopReason,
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
      onClick: () => void removeField(field),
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
      "Opens SignDocumentDialog for interactive signing — requires a user-typed passphrase and native save dialog, so signing is deliberately not a conductor action.",
      () => bus.emit("sign:open", {}),
      { disabled: !desktop || !activeDocId || busy, title: desktopReason },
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
      { disabled: !desktop, title: desktopReason },
    ),
  ];

  return (
    <div className="pnl-wrap" ref={wrapRef}>
      <div className="pnl-toolbar">
        <button
          className="tool active"
          disabled={!desktop || !activeDocId || busy}
          title={
            desktopReason ??
            (activeDocId
              ? "Sign or certify this document into a new PDF (supports visible boxes, seals, and existing fields)"
              : "Open a document to sign it")
          }
          onClick={() => bus.emit("sign:open", {})}
        >
          Sign…
        </button>
        <button
          className="tool"
          disabled={!activeDocId || busy || !!addDenied}
          title={addDenied ?? "Drag a rectangle on the sheet to place a signature field"}
          onClick={placeField}
        >
          Add Signature Field
        </button>
        <button
          className="pnl-btn pnl-btn--sm"
          disabled={!desktop}
          title={desktopReason ?? "Manage your digital IDs, trusted certificates, appearance templates, and timestamp authority"}
          onClick={() => bus.emit("digitalIds:manage", {})}
        >
          Manage IDs…
        </button>
        <button
          className="pnl-btn pnl-btn--sm"
          disabled={!desktop || busy || !activeDocId || !signed.length}
          title={desktopReason ?? "Ask each signer's certificate authority whether the certificate has been revoked. This contacts them over the network."}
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
        <button
          className="pnl-btn pnl-btn--sm"
          disabled={!desktop || busy || !activeDocId}
          title={desktopReason ?? "Send this drawing to DocuSign for signature. You will see what is being sent, and to whom, before anything goes."}
          onClick={() => bus.emit("docusign:open", {})}
        >
          Send…
        </button>
        <button className="pnl-btn pnl-btn--sm" onClick={() => void refresh()} disabled={busy || !activeDocId}>
          {busy ? "Reading…" : "Refresh"}
        </button>
        <span className="pnl-grow" />
        <span className="pnl-count">
          {signed.length} signed{unsigned.length ? ` · ${unsigned.length} awaiting` : ""}
        </span>
      </div>

      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        {!desktop && (
          <div className="pnl-note">
            {desktopReason} Visual Fill &amp; Sign stamps below work in the browser.
          </div>
        )}
        {error && <div className="pnl-note err">{error}</div>}
        {addDenied && <div className="pnl-note err">{addDenied}</div>}
        {note && (
          <div className="pnl-note" onClick={() => setNote(null)}>
            {note}
          </div>
        )}

        {!activeDocId && <div className="pnl-empty-msg">Open a document to sign it or inspect its signatures.</div>}

        {activeDocId && !busy && !sigs.length && !error && (
          <div className="pnl-section">
            <div className="pnl-subhead">No signatures yet</div>
            <p className="pnl-note">
              Click <strong>Sign…</strong> to sign or certify this document, draw a signature box on the sheet, or use{" "}
              <strong>Add Signature Field</strong> to place fields for others.
            </p>
            <div className="pnl-toolbar">
              <button
                className="tool active"
                disabled={!desktop}
                title={desktopReason ?? "Draw a signature box on the sheet and sign it"}
                onClick={placeAndSign}
              >
                Place &amp; Sign Box…
              </button>
              <button
                className="tool"
                disabled={!desktop}
                title={desktopReason ?? "Sign without a visible signature box"}
                onClick={() => bus.emit("sign:open", {})}
              >
                Sign Invisible…
              </button>
            </div>
          </div>
        )}

        {signed.length > 0 && (
          <div className="pnl-note">
            Signatures are checked against the bytes they cover, the certificate that made them, and
            the chain up to any certificate you have chosen to trust. Whether a certificate was
            later <strong>revoked</strong> is checked only when you press{" "}
            <strong>Check revocation</strong> — it contacts the certificate authority, so it is
            never done for you. Until you do, a signature can be cryptographically sound and still
            have been made with a key its owner reported stolen.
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
                <span>{d.label}</span>
              </div>
              <div className="pnl-lead">{d.detail}</div>
              {unasked && (
                <div className="pnl-lead">
                  Revocation could not be established — {unasked}. That is not the same as “not revoked”.
                </div>
              )}
              {answer && answer.source !== "" && answer.status !== "unknown" && (
                <div className="pnl-kv">
                  <span>Checked via</span>
                  <span>
                    {answer.source === "ocsp"
                      ? "the certificate authority’s responder (OCSP)"
                      : "the authority’s published revocation list (CRL)"}
                  </span>
                </div>
              )}
              {s.crypto && s.crypto.trustedVia !== "" && (
                <div className="pnl-kv">
                  <span>Trusted via</span>
                  <span>
                    {s.crypto.trustedVia === "explicit"
                      ? "a certificate you chose to trust"
                      : "this computer\u2019s root store (a web-server trust list, not a document one)"}
                  </span>
                </div>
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
              {s.subFilter && (
                <div className="pnl-kv">
                  <span>Format</span>
                  <span>{s.subFilter}</span>
                </div>
              )}
            </div>
          );
        })}

        {unsigned.length > 0 && (
          <div className="pnl-section">
            <div className="pnl-subhead">
              <span>Awaiting signature ({unsigned.length})</span>
              <span>Click Sign… or click box on sheet</span>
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
                    title={`Sign into “${s.fieldName}” with a digital ID`}
                    onClick={() => bus.emit("sign:open", { targetField: s.fieldName })}
                  >
                    Sign…
                  </button>
                  <Toggle
                    inline
                    label=""
                    ariaLabel={`${s.fieldName} required`}
                    checked={s.required}
                    disabled={busy || !!refusalFor("Changing a field's flags")}
                    title={
                      refusalFor("Changing a field's flags") ??
                      "Required — this field must be signed before the form is complete"
                    }
                    onChange={(next) =>
                      void write(
                        (pdf) => setFieldRequired(pdf, s.fieldName, next),
                        `${s.fieldName} is ${next ? "now required" : "no longer required"}.`,
                      )
                    }
                  />
                  <button
                    className="tool"
                    disabled={busy || !!refusalFor("Renaming a field")}
                    title={refusalFor("Renaming a field") ?? "Rename this field"}
                    onClick={() => setRenaming({ field: s.fieldName, draft: s.fieldName })}
                  >
                    Rename
                  </button>
                  <button
                    className="tool"
                    disabled={busy || !!refusalFor("Deleting a field")}
                    title={refusalFor("Deleting a field") ?? "Delete this field"}
                    onClick={() => void removeField(s.fieldName)}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="pnl-section">
          <button
            type="button"
            className="pnl-disclosure"
            aria-expanded={fillSignOpen}
            onClick={() => setFillSignOpen((v) => !v)}
          >
            <span className="pnl-disclosure-caret">{fillSignOpen ? "▾" : "▸"}</span>
            <span>Fill &amp; Sign (Visual Stamp)</span>
            <span className="pnl-disclosure-summary">{fillSignOpen ? "Hide" : "Saved graphics"}</span>
          </button>
          {fillSignOpen && <MySignatures />}
        </div>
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
