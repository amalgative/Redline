import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { useModalEscape } from "./useModalEscape";
import { Select } from "./common/Select";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import { bus, type AppEvents } from "../ipc/bus";
import { hasTauri, idList, pickSavePdf, pkcs11Probe, type DigitalId, type Pkcs11ProbeResult } from "../ipc/commands";
import { loadPeStampTemplates, peStampSvgDataUrl, savePeStampTemplates, type PeSealStyle, type PeStampTemplate } from "../engine/sign/peStampTemplates";
import { diagnoseCertificate } from "../engine/sign/certDiagnostics";
import { docRegistry } from "../engine/documents/registry";
import { readSignatures, type SignatureInfo } from "../engine/sign/signatures";
import { scanFormFields } from "../engine/forms/formScan";
import type { FormField } from "../engine/forms/forms";
import { validateFormFields } from "../engine/forms/formValidation";
import { useFormsUiStore } from "../state/formsUiStore";
import {
  DEFAULT_APPEARANCE,
  buildSignAppearancePayload,
  drawAppearancePreview,
  formatDisplayDate,
  previewCanvasSize,
  templateToDraft,
  type AppearanceDraft,
  type GraphicLayout,
} from "../engine/sign/signAppearance";
import { armSignPlacement } from "../engine/sign/signPlacement";
import { newId } from "../engine/scene/markup";
import { useDocumentsStore } from "../state/documentsStore";
import { useSceneStore } from "../state/sceneStore";
import { useSettingsStore } from "../state/settingsStore";
import { ALL_FILES, requestFilePath } from "./common/fileDialogRequest";

const REASON_PRESETS = [
  "I am approving this document",
  "I have reviewed this document",
  "Issued for Construction",
  "Issued for Permit",
];

function stemOf(name: string): string {
  return name.replace(/\.pdf$/i, "").replace(/\.amed$/i, "") || "document";
}

function isNonZeroRect(r?: [number, number, number, number]): boolean {
  if (!r) return false;
  return Math.abs(r[2] - r[0]) > 1 && Math.abs(r[3] - r[1]) > 1;
}

export function SignDocumentDialog({
  open,
  request,
  onClose,
}: {
  open: boolean;
  request: AppEvents["sign:open"] | null;
  onClose: () => void;
}) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const activeDocName = useDocumentsStore((s) => (s.activeDocId ? s.getActive()?.name : null)) ?? "document.pdf";
  const settings = useSettingsStore((s) => s.settings);
  const savedGraphics = settings.signatures;
  const templates = settings.signatureAppearances;
  const configuredTsa = settings.timestampUrl;
  const desktop = hasTauri();

  const [ids, setIds] = useState<DigitalId[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [sigs, setSigs] = useState<SignatureInfo[]>([]);
  const [hasMarkups, setHasMarkups] = useState(false);

  const [mode, setMode] = useState<"field" | "placed" | "invisible">("invisible");
  const [targetField, setTargetField] = useState("");
  const [placed, setPlaced] = useState<{
    page: number;
    rect: [number, number, number, number];
    visualSize?: { w: number; h: number };
  } | null>(null);

  const [certify, setCertify] = useState("");
  const [reason, setReason] = useState("");
  const [location, setLocation] = useState("");
  const [useTsa, setUseTsa] = useState(true);
  const [pass, setPass] = useState("");

  const [templateId, setTemplateId] = useState("");
  const [draft, setDraft] = useState<AppearanceDraft>({ ...DEFAULT_APPEARANCE });
  const [saveTplName, setSaveTplName] = useState("");
  const [savingTpl, setSavingTpl] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [peTemplates, setPeTemplates] = useState<PeStampTemplate[]>(() => loadPeStampTemplates());
  const [peState, setPeState] = useState("WA");
  const [peLicense, setPeLicense] = useState("");
  const [peRegistrant, setPeRegistrant] = useState("");
  const [peDiscipline, setPeDiscipline] = useState("Professional Engineer");
  const [peExpiry, setPeExpiry] = useState("");
  const [peStyle, setPeStyle] = useState<PeSealStyle>("circular");
  const [peColor, setPeColor] = useState("#1e3a8a");
  const [pkResult, setPkResult] = useState<Pkcs11ProbeResult | null>(null);
  const [pkBusy, setPkBusy] = useState(false);
  const [missingReqFields, setMissingReqFields] = useState<FormField[]>([]);
  const [ignoreMissingReq, setIgnoreMissingReq] = useState(false);

  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const graphicImgRef = useRef<HTMLImageElement | null>(null);
  const mountedRef = useRef(true);
  const passInputRef = useRef<HTMLInputElement | null>(null);
  const [imgTick, setImgTick] = useState(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const reloadIds = async (isCancelled?: () => boolean) => {
    try {
      const list = await idList();
      if (isCancelled?.()) return;
      setIds(list);
      setSelectedId((prev) => (prev && list.some((d) => d.id === prev) ? prev : list[0]?.id ?? ""));
    } catch (e) {
      if (isCancelled?.()) return;
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalEscape(open && !busy, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return bus.on("digitalIds:changed", () => {
      void reloadIds();
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    setPass("");
    setBusy(false);
    setSavingTpl(false);
    setSaveTplName("");
    setUseTsa(Boolean(configuredTsa.trim()));
    setCertify(request?.certify ? "form-fill-and-annotate" : "");
    setMissingReqFields([]);
    setIgnoreMissingReq(false);

    // Apply explicit placement or target field synchronously so async signature
    // reading failures or slow parses never overwrite the user's chosen target.
    if (request?.placement) {
      setPlaced(request.placement);
      setMode("placed");
      setTargetField("");
    } else if (request?.targetField) {
      setMode("field");
      setTargetField(request.targetField);
      setPlaced(null);
    } else {
      setPlaced(null);
      setTargetField("");
      setMode("invisible");
    }

    const activeTpl = templates.find((t) => t.id === settings.activeSignatureAppearanceId) ?? templates[0];
    setTemplateId(activeTpl?.id ?? "");
    setDraft(templateToDraft(activeTpl));

    void reloadIds(() => cancelled);

    const docId = useDocumentsStore.getState().activeDocId;
    const rt = docId ? docRegistry.get(docId) : null;
    if (docId && rt) {
      setHasMarkups((useSceneStore.getState().scenes[docId]?.markups.length ?? 0) > 0);
      const docMeta = useDocumentsStore.getState().documents.find((d) => d.id === docId);
      const allPages = Array.from({ length: Math.max(0, docMeta?.pageCount ?? 0) }, (_, i) => i);
      void scanFormFields(docId, allPages)
        .then((flds) => {
          if (!cancelled) setMissingReqFields(validateFormFields(flds).missingRequired);
        })
        .catch(() => {
          if (!cancelled) setMissingReqFields([]);
        });
      void readSignatures(rt.pdfBytes.slice(0), settings.trustSystemRoots)
        .then((all) => {
          if (cancelled) return;
          setSigs(all);
          const unsigned = all.filter((s) => !s.signed);
          const signedAny = all.some((s) => s.signed);
          setCertify((prev) => (request?.certify && !signedAny ? prev || "form-fill-and-annotate" : ""));

          if (!request?.placement && !request?.targetField) {
            if (unsigned.length > 0) {
              setMode("field");
              setTargetField(unsigned[0].fieldName);
              setPlaced(null);
            } else {
              setMode("invisible");
              setTargetField("");
              setPlaced(null);
            }
          }
        })
        .catch(() => {
          if (cancelled) return;
          setSigs([]);
        });
    } else {
      setSigs([]);
      setHasMarkups(false);
    }

    return () => {
      cancelled = true;
    };
  }, [open, request, activeDocId]);

  const unsignedFields = useMemo(() => sigs.filter((s) => !s.signed), [sigs]);
  const signedFields = useMemo(() => sigs.filter((s) => s.signed), [sigs]);
  const alreadySigned = signedFields.length > 0;
  const alreadyCertified = signedFields.some((s) => !!s.certifies);
  const selectedIdentity = ids.find((d) => d.id === selectedId) ?? null;
  const selectedFieldObj = unsignedFields.find((f) => f.fieldName === targetField) ?? null;

  const isVisible =
    (mode === "placed" && placed !== null && isNonZeroRect(placed.rect)) ||
    (mode === "field" && selectedFieldObj !== null && isNonZeroRect(selectedFieldObj.rect));

  const targetBoxW =
    mode === "placed" && placed
      ? placed.visualSize?.w ?? Math.abs(placed.rect[2] - placed.rect[0])
      : mode === "field" && selectedFieldObj?.rect
        ? Math.abs(selectedFieldObj.rect[2] - selectedFieldObj.rect[0])
        : 0;
  const targetBoxH =
    mode === "placed" && placed
      ? placed.visualSize?.h ?? Math.abs(placed.rect[3] - placed.rect[1])
      : mode === "field" && selectedFieldObj?.rect
        ? Math.abs(selectedFieldObj.rect[3] - selectedFieldObj.rect[1])
        : 0;
  const previewSize = previewCanvasSize(targetBoxW, targetBoxH);

  const chosenGraphic = savedGraphics.find((g) => g.id === draft.graphicId) ?? null;

  useEffect(() => {
    if (!chosenGraphic?.src) {
      graphicImgRef.current = null;
      setImgTick((n) => n + 1);
      return;
    }
    const img = new Image();
    img.onload = () => {
      graphicImgRef.current = img;
      setImgTick((n) => n + 1);
    };
    img.onerror = () => {
      graphicImgRef.current = null;
      setImgTick((n) => n + 1);
    };
    img.src = chosenGraphic.src;
  }, [chosenGraphic?.src]);

  useEffect(() => {
    if (!open || !isVisible) return;
    const canvas = previewRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    drawAppearancePreview(ctx, canvas.width, canvas.height, {
      draft,
      signerName: selectedIdentity?.commonName || selectedIdentity?.subject || "Your Name",
      dn: selectedIdentity?.dn ?? "",
      dateText: formatDisplayDate(),
      reason: reason.trim(),
      location: location.trim(),
      graphicImg: graphicImgRef.current,
    });
  }, [
    open,
    isVisible,
    draft,
    selectedIdentity?.commonName,
    selectedIdentity?.subject,
    selectedIdentity?.dn,
    reason,
    location,
    imgTick,
    previewSize.width,
    previewSize.height,
  ]);

  if (!open) return null;

  const pickOnSheet = () => {
    if (!activeDocId) return;
    armSignPlacement(activeDocId, { certify: Boolean(certify) });
    useSceneStore.getState().setActiveTool("formfield");
    setPass("");
    onClose();
  };

  const applyTemplate = (id: string) => {
    setTemplateId(id);
    const tpl = templates.find((t) => t.id === id);
    setDraft(templateToDraft(tpl));
    useSettingsStore.getState().update((st) => ({ ...st, activeSignatureAppearanceId: id }));
  };

  const saveTemplate = () => {
    const label = saveTplName.trim() || "Custom Appearance";
    const id = newId();
    useSettingsStore.getState().update((st) => ({
      ...st,
      signatureAppearances: [...st.signatureAppearances, { ...draft, id, name: label }],
      activeSignatureAppearanceId: id,
    }));
    setTemplateId(id);
    setSaveTplName("");
    setSavingTpl(false);
  };

  const submit = async () => {
    if (!activeDocId || !selectedIdentity || !pass) return;
    setBusy(true);
    setError(null);
    try {
      const outputPath = desktop
        ? await requestFilePath({
            mode: "save",
            title: certify ? "Save certified PDF" : "Save signed PDF",
            formats: [{ label: "PDF", extensions: ["pdf"] }, ALL_FILES],
            defaultName: `${stemOf(activeDocName)}-signed.pdf`,
          })
        : await pickSavePdf(`${stemOf(activeDocName)}-signed.pdf`);
      if (!outputPath) {
        setBusy(false);
        return;
      }

      let appearancePayload = undefined;
      if (mode === "placed" && placed) {
        appearancePayload = await buildSignAppearancePayload({
          page: placed.page,
          rect: placed.rect,
          draft,
          graphicDataUrl: chosenGraphic?.src,
        });
      } else if (mode === "field" && selectedFieldObj && isNonZeroRect(selectedFieldObj.rect) && selectedFieldObj.rect) {
        appearancePayload = await buildSignAppearancePayload({
          page: selectedFieldObj.page ?? 0,
          rect: selectedFieldObj.rect,
          draft,
          graphicDataUrl: chosenGraphic?.src,
        });
      }

      const [pw, id, subject, why, loc, tsa, mdp, fld] = [
        pass,
        selectedIdentity.id,
        selectedIdentity.commonName || selectedIdentity.subject,
        reason.trim(),
        location.trim(),
        useTsa ? configuredTsa.trim() : "",
        alreadySigned || alreadyCertified ? "" : certify,
        mode === "field" && targetField ? targetField : undefined,
      ];
      setPass("");

      bus.emit("sign:document", {
        outputPath,
        id,
        passphrase: pw,
        name: subject,
        reason: why,
        location: loc,
        timestampUrl: tsa,
        certify: mdp,
        targetField: fld,
        appearance: appearancePayload,
        openAfter: true,
        ...(request?.sigReqContext ? { sigReqContext: request.sigReqContext } : {}),
        onDone: (err) => {
          if (!mountedRef.current) return;
          setBusy(false);
          if (err) {
            setError(err);
            requestAnimationFrame(() => passInputRef.current?.focus());
          } else {
            onClose();
          }
        },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const canSign = Boolean(
    activeDocId &&
      selectedIdentity &&
      pass.length > 0 &&
      (missingReqFields.length === 0 || ignoreMissingReq) &&
      (mode !== "field" || targetField) &&
      (mode !== "placed" || Boolean(placed)),
  );

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div
        ref={dialogRef}
        className="modal modal-wide"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={certify ? tr("dlg.sign.titleCertify") : tr("dlg.sign.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{certify ? tr("dlg.sign.titleCertify") : tr("dlg.sign.title")}</strong>
          <div className="btn-row">
            <button
              type="button"
              className="tool"
              disabled={busy}
              title="Place a quick visual Fill & Sign e-signature instead"
              onClick={() => {
                onClose();
                bus.emit("panel:open", { id: "signatures" });
              }}
            >
              Fill &amp; Sign…
            </button>
            <button
              type="button"
              className="tool"
              onClick={() => bus.emit("digitalIds:manage", {})}
              disabled={busy}
              title="Manage digital IDs and trusted certificates"
            >
              Manage IDs…
            </button>
          </div>
        </header>

        <div className="modal-body">
          {error && <p className="pnl-note err">{error}</p>}

          {alreadySigned && hasMarkups && (
            <p className="pnl-note--warn">
              This document is already signed. Signing appends an incremental signature to the saved PDF so
              previous signatures stay valid; unexported markups in the viewer cannot be baked into an already
              signed file.
            </p>
          )}

          {missingReqFields.length > 0 && (
            <div className="pnl-note pnl-note--warn" data-testid="sign-form-validation-warn">
              <p>
                <strong>
                  {missingReqFields.length} required form field{missingReqFields.length === 1 ? "" : "s"} still empty:
                </strong>{" "}
                {missingReqFields.slice(0, 4).map((f) => f.name).join(", ")}
                {missingReqFields.length > 4 ? ` (+${missingReqFields.length - 4} more)` : ""}
              </p>
              <div className="pnl-btnrow pnl-btnrow--wrap">
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  onClick={() => {
                    if (activeDocId && missingReqFields[0]) {
                      const ui = useFormsUiStore.getState();
                      ui.setSelectedField(activeDocId, missingReqFields[0].id);
                      ui.triggerRequiredPulse();
                    }
                    onClose();
                    bus.emit("panel:open", { id: "forms" });
                  }}
                >
                  Review Missing Fields
                </button>
                <label className="dlg-check">
                  <input
                    type="checkbox"
                    checked={ignoreMissingReq}
                    onChange={(e) => setIgnoreMissingReq(e.target.checked)}
                  />
                  <span>Sign anyway</span>
                </label>
              </div>
            </div>
          )}

          <section>
            <h4>1. Placement &amp; Target</h4>
            <div className="pnl-toolbar">
              {unsignedFields.length > 0 && (
                <button
                  type="button"
                  className={mode === "field" ? "tool sel" : "tool"}
                  onClick={() => setMode("field")}
                >
                  Existing field ({unsignedFields.length})
                </button>
              )}
              <button
                type="button"
                className={mode === "placed" ? "tool sel" : "tool"}
                onClick={placed ? () => setMode("placed") : pickOnSheet}
              >
                {placed ? `Box on page ${placed.page + 1}` : "Place on sheet…"}
              </button>
              {mode === "placed" && (
                <button type="button" className="tool" onClick={pickOnSheet}>
                  Redraw box…
                </button>
              )}
              <button
                type="button"
                className={mode === "invisible" ? "tool sel" : "tool"}
                onClick={() => setMode("invisible")}
              >
                Invisible signature
              </button>
            </div>

            {mode === "field" && unsignedFields.length > 0 && (
              <label className="frow">
                <span>Signature field</span>
                <Select
                  ariaLabel="Signature field"
                  value={targetField}
                  onChange={(v) => setTargetField(v)}
                  options={unsignedFields.map((f) => ({
                    value: f.fieldName,
                    label: `${f.fieldName}${f.page !== null ? ` (page ${f.page + 1})` : ""}${f.required ? " — required" : ""}`,
                  }))}
                />
              </label>
            )}

            {mode === "placed" && placed && (
              <p className="hint">
                Visible signature box on page {placed.page + 1} (
                {Math.round(placed.visualSize?.w ?? Math.abs(placed.rect[2] - placed.rect[0]))}×
                {Math.round(placed.visualSize?.h ?? Math.abs(placed.rect[3] - placed.rect[1]))} pt).
              </p>
            )}

            {mode === "invisible" && (
              <p className="pnl-note--warn">
                No visible signature box is placed — this will create an invisible signature. Click
                “Place on sheet…” above to draw a visible signature on the page.
              </p>
            )}
          </section>

          <section>
            <h4>2. Signing Identity &amp; Details</h4>
            {ids.length === 0 ? (
              <div className="frow">
                <span className="hint">No digital ID found {desktop ? "on this machine" : "in this browser"} yet.</span>
                <button type="button" className="tool" onClick={() => bus.emit("digitalIds:manage", {})}>
                  Create or Import ID…
                </button>
              </div>
            ) : (
              <label className="frow">
                <span>Sign as</span>
                <Select
                  ariaLabel="Sign as"
                  value={selectedId}
                  onChange={setSelectedId}
                  options={ids.map((d) => ({
                    value: d.id,
                    label: `${d.commonName || d.subject}${d.selfSigned ? " (self-signed)" : ""}`,
                  }))}
                />
              </label>
            )}
            {selectedIdentity?.dn && (
              <div className="frow">
                <span>DN</span>
                <span className="hint">{selectedIdentity.dn}</span>
              </div>
            )}
            {selectedIdentity && (
              <div className="frow">
                <span>Date &amp; time</span>
                <span className="hint">{formatDisplayDate()}</span>
              </div>
            )}

            <label className="frow">
              <span>Passphrase</span>
              <input
                ref={passInputRef}
                type="password"
                aria-label="Digital ID passphrase"
                placeholder="Enter passphrase for selected ID"
                value={pass}
                onChange={(e) => setPass(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && canSign && !busy) void submit();
                }}
              />
            </label>

            <label className="frow">
              <span>Signature type</span>
              <Select
                ariaLabel="Signature type"
                value={alreadySigned || alreadyCertified ? "" : certify}
                disabled={alreadySigned || alreadyCertified}
                title={
                  alreadyCertified
                    ? "Document is already certified"
                    : alreadySigned
                      ? "Certification must be the first signature on a document"
                      : "Sign normally or certify permissions"
                }
                onChange={(v) => setCertify(v)}
                options={[
                  { value: "", label: "Approval signature" },
                  { value: "no-changes", label: "Certify — no further changes allowed" },
                  { value: "form-fill", label: "Certify — allow form filling and signatures" },
                  { value: "form-fill-and-annotate", label: "Certify — allow form filling, signatures, and markups" },
                ]}
              />
            </label>

            <label className="frow">
              <span>Reason</span>
              <input
                type="text"
                list="redline-sign-reasons"
                placeholder="Optional (e.g. Issued for Construction)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <datalist id="redline-sign-reasons">
                {REASON_PRESETS.map((r) => (
                  <option key={r} value={r} />
                ))}
              </datalist>
            </label>

            <label className="frow">
              <span>Location</span>
              <input
                type="text"
                placeholder="Optional (e.g. City, State)"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
              />
            </label>

            {configuredTsa.trim() ? (
              <>
                <label className="frow check">
                  <input type="checkbox" checked={useTsa} onChange={(e) => setUseTsa(e.target.checked)} />
                  <span>Include trusted timestamp ({configuredTsa.trim()})</span>
                </label>
                {!desktop && useTsa && (
                  <p className="hint">Browser TSA requests require CORS headers on the server or a CORS-enabled relay.</p>
                )}
              </>
            ) : (
              <p className="hint">
                No timestamp authority configured (signing time will use this device’s clock). Set one in Manage IDs.
              </p>
            )}
          </section>

          {isVisible && (
            <section>
              <h4>3. Appearance</h4>
              <div className="frow">
                <span>Template</span>
                <span className="act-reorder">
                  <Select
                    ariaLabel="Signature template"
                    value={templateId}
                    onChange={(v) => applyTemplate(v)}
                    options={[
                      { value: "", label: "Standard Signature" },
                      ...templates.map((t) => ({ value: t.id, label: t.name })),
                    ]}
                  />
                  {!savingTpl ? (
                    <button type="button" className="tool" onClick={() => setSavingTpl(true)}>
                      Save template…
                    </button>
                  ) : (
                    <>
                      <input
                        type="text"
                        placeholder="Template name"
                        value={saveTplName}
                        onChange={(e) => setSaveTplName(e.target.value)}
                      />
                      <button type="button" className="tool" onClick={saveTemplate}>
                        Save
                      </button>
                      <button type="button" className="tool" onClick={() => setSavingTpl(false)}>
                        Cancel
                      </button>
                    </>
                  )}
                </span>
              </div>

              <label className="frow">
                <span>Graphic / Seal</span>
                <Select
                  ariaLabel="Graphic / Seal"
                  value={draft.graphicId}
                  onChange={(v) => setDraft((d) => ({ ...d, graphicId: v }))}
                  options={[
                    { value: "", label: "None (text only)" },
                    ...savedGraphics.map((g) => ({ value: g.id, label: g.label })),
                  ]}
                />
              </label>

              {draft.graphicId && (
                <label className="frow">
                  <span>Graphic layout</span>
                  <Select<GraphicLayout>
                    ariaLabel="Graphic layout"
                    value={draft.graphicLayout}
                    onChange={(v) => setDraft((d) => ({ ...d, graphicLayout: v }))}
                    options={[
                      { value: "left", label: "Graphic left, details right" },
                      { value: "top", label: "Graphic above details" },
                      { value: "background", label: "Watermark behind details" },
                      { value: "only", label: "Graphic only" },
                    ]}
                  />
                </label>
              )}

              <div className="dlg-card dlg-check-grid--3">
                <label className="dlg-check">
                  <input
                    type="checkbox"
                    checked={draft.showName}
                    onChange={(e) => setDraft((d) => ({ ...d, showName: e.target.checked }))}
                  />
                  <span>Name</span>
                </label>
                <label className="dlg-check">
                  <input
                    type="checkbox"
                    checked={draft.showDn}
                    onChange={(e) => setDraft((d) => ({ ...d, showDn: e.target.checked }))}
                  />
                  <span>Distinguished Name</span>
                </label>
                <label className="dlg-check">
                  <input
                    type="checkbox"
                    checked={draft.showDate}
                    onChange={(e) => setDraft((d) => ({ ...d, showDate: e.target.checked }))}
                  />
                  <span>Date &amp; time</span>
                </label>
                <label className="dlg-check">
                  <input
                    type="checkbox"
                    checked={draft.showReason}
                    onChange={(e) => setDraft((d) => ({ ...d, showReason: e.target.checked }))}
                  />
                  <span>Reason</span>
                </label>
                <label className="dlg-check">
                  <input
                    type="checkbox"
                    checked={draft.showLocation}
                    onChange={(e) => setDraft((d) => ({ ...d, showLocation: e.target.checked }))}
                  />
                  <span>Location</span>
                </label>
                <label className="dlg-check">
                  <input
                    type="checkbox"
                    checked={draft.showLabels}
                    onChange={(e) => setDraft((d) => ({ ...d, showLabels: e.target.checked }))}
                  />
                  <span>Field labels</span>
                </label>
                <label className="dlg-check">
                  <input
                    type="checkbox"
                    checked={draft.showBorder}
                    onChange={(e) => setDraft((d) => ({ ...d, showBorder: e.target.checked }))}
                  />
                  <span>Border</span>
                </label>
              </div>

              <div>
                <canvas
                  ref={previewRef}
                  width={previewSize.width}
                  height={previewSize.height}
                  aria-label="Live signature appearance preview"
                  style={{ display: "block", width: previewSize.width, maxWidth: "100%", height: "auto" }}
                />
              </div>
            </section>
          )}

          <details className="pnl-collapsible" data-testid="sign-appearance-studio">
            <summary className="pnl-subhead">Signature Appearance Studio &amp; PE Seals ({peTemplates.length})</summary>
            {(() => {
              const activeIdObj = ids.find((x) => x.id === selectedId);
              if (!activeIdObj) return null;
              const diag = diagnoseCertificate({
                notBefore: activeIdObj.notBefore,
                notAfter: activeIdObj.notAfter,
                chain: activeIdObj.chain,
                selfSigned: activeIdObj.selfSigned,
                issuer: activeIdObj.issuer,
                subject: activeIdObj.subject,
              });
              return (
                <p className="hint" data-testid="sign-id-diagnostics">
                  <strong>Certificate status:</strong> {diag.status} — {diag.summary}
                </p>
              );
            })()}
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <input type="text" className="asm-comp-unit" placeholder="State" value={peState} onChange={(e) => setPeState(e.target.value)} />
              <input type="text" className="asm-comp-name" placeholder="Discipline" value={peDiscipline} onChange={(e) => setPeDiscipline(e.target.value)} />
              <input type="text" className="asm-comp-name" placeholder="License # (e.g. PE-45102)" value={peLicense} onChange={(e) => setPeLicense(e.target.value)} />
              <input type="text" className="asm-comp-name" placeholder="Registrant name" value={peRegistrant} onChange={(e) => setPeRegistrant(e.target.value)} />
              <input type="text" className="asm-comp-unit" placeholder="Exp. (MM/YY)" value={peExpiry} onChange={(e) => setPeExpiry(e.target.value)} />
              <Select<PeSealStyle>
                value={peStyle}
                ariaLabel="PE seal style"
                onChange={setPeStyle}
                options={[
                  { value: "circular", label: "Circular" },
                  { value: "rectangular", label: "Rectangular" },
                ]}
              />
              <ColorField text={colorFieldText} allowNone={false} ariaLabel="PE seal color" value={peColor} onChange={(v) => v && setPeColor(v)} />
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                disabled={!peLicense.trim() || !peRegistrant.trim()}
                onClick={() => {
                  const tpl: PeStampTemplate = {
                    id: `pe-${Date.now().toString(36)}`,
                    name: `${peState.toUpperCase()} ${peLicense.trim()}`,
                    state: peState.trim() || "STATE",
                    discipline: peDiscipline.trim() || "Professional Engineer",
                    licenseNumber: peLicense.trim(),
                    registrantName: peRegistrant.trim(),
                    ...(peExpiry.trim() ? { expirationDate: peExpiry.trim() } : {}),
                    sealStyle: peStyle,
                    borderColor: peColor,
                    includeDateLine: true,
                  };
                  const next = [tpl, ...peTemplates].slice(0, 20);
                  setPeTemplates(next);
                  savePeStampTemplates(next);
                }}
              >
                Save Seal
              </button>
            </div>
            {peTemplates.length > 0 && (
              <div className="pnl-btnrow pnl-btnrow--wrap">
                {peTemplates.map((tpl) => {
                  const url = peStampSvgDataUrl(tpl);
                  return (
                    <div key={tpl.id} className="dlg-row-inline" style={{ gap: 4 }}>
                      <button
                        type="button"
                        className="tool"
                        title={`Use ${tpl.name} as signature graphic`}
                        onClick={() => setDraft((d) => ({ ...d, graphicDataUrl: url }))}
                      >
                        <img src={url} alt={tpl.name} width={40} height={40} />
                      </button>
                      <button
                        type="button"
                        className="tool"
                        aria-label={`Delete seal ${tpl.name}`}
                        onClick={() => {
                          const next = peTemplates.filter((x) => x.id !== tpl.id);
                          setPeTemplates(next);
                          savePeStampTemplates(next);
                        }}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </details>

          <details className="pnl-collapsible" data-testid="sign-pkcs11-tab">
            <summary className="pnl-subhead">Hardware Token (PKCS#11 / Smart Card)</summary>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                disabled={pkBusy}
                onClick={() => {
                  setPkBusy(true);
                  void pkcs11Probe()
                    .then((res) => setPkResult(res))
                    .finally(() => setPkBusy(false));
                }}
              >
                {pkBusy ? "Scanning…" : "Probe Hardware Tokens"}
              </button>
            </div>
            {pkResult && (
              <p className="hint">
                {pkResult.tokens.length > 0
                  ? `Detected ${pkResult.tokens.length} token(s): ${pkResult.tokens.map((t) => `${t.label} (${t.slot})`).join(", ")}`
                  : pkResult.reason || `No tokens inserted (${pkResult.discoveredModules.length} PKCS#11 module(s) found).`}
              </p>
            )}
          </details>
        </div>

        <footer className="modal-foot">
          <span className="dlg-foot-meta">Writes a signed copy and opens it immediately.</span>
          <span className="spacer" />
          <button type="button" className="tool" onClick={onClose} disabled={busy}>
            {tr("submittal.cancel")}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || !canSign}
            onClick={() => void submit()}
          >
            {busy ? tr("dlg.sign.running") : certify ? tr("dlg.sign.runCertify") : tr("dlg.sign.run")}
          </button>
        </footer>
      </div>
    </div>
  );
}
