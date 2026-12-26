import { useEffect, useRef, useState } from "react";
import { parseStudioBrandBundle } from "../engine/interop/studioBrand";
import {
  formatSubmittalPackageForReview,
  formatSubmittalTransmittalNote,
  parseSubmittalPackageZip,
  type ParsedSubmittalPackage,
} from "../engine/interop/submittalPackage";
import { useAiPanelStore } from "../state/aiPanelStore";
import {
  OM_CATEGORY_LABELS,
  buildSubmittalPackage,
  type OmBinderCategory,
  type SubmittalItem,
} from "../engine/documents/submittalPackage";
import {
  SUBMITTAL_REVIEW_PRESETS,
  type SubmittalReviewAction,
} from "../engine/symbols/submittalStamps";
import { Select } from "./common/Select";
import { currentAuthor } from "../state/authorStore";
import { pickSavePdf, writeFileBytes } from "../ipc/commands";
import { sha256Hex } from "../ipc/huddleClient";
import { uploadMailShare } from "../ipc/resumableUpload";
import { useServerAuthStore } from "../state/serverAuthStore";
import { bus } from "../ipc/bus";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";

interface Props {
  open: boolean;
  initialMode?: "submittal" | "om-turnover";
  onDone: (msg: string) => void;
  onError: (msg: string) => void;
  onClose: () => void;
}

const OM_CATEGORY_OPTIONS: { value: OmBinderCategory; label: string }[] = (
  Object.entries(OM_CATEGORY_LABELS) as [OmBinderCategory, string][]
).map(([value, label]) => ({ value, label }));

export function SubmittalBuilderDialog({ open, initialMode = "submittal", onDone, onError, onClose }: Props) {
  const tr = useT();
  const [binderMode, setBinderMode] = useState<"submittal" | "om-turnover">(initialMode);
  const [projectTitle, setProjectTitle] = useState("Project Submittal Package");
  const [submittalNumber, setSubmittalNumber] = useState("01");
  const [preparedBy, setPreparedBy] = useState(() => currentAuthor() || "");
  const [includeCover, setIncludeCover] = useState(true);
  const [includeToc, setIncludeToc] = useState(true);
  const [includeFooters, setIncludeFooters] = useState(true);
  const [includeBookmarks, setIncludeBookmarks] = useState(true);
  const [includeTransmittal, setIncludeTransmittal] = useState(false);
  const [txTo, setTxTo] = useState("");
  const brandInputRef = useRef<HTMLInputElement>(null);
  const draftZipInputRef = useRef<HTMLInputElement>(null);
  const [draftSummary, setDraftSummary] = useState<ParsedSubmittalPackage | null>(null);
  const [txContract, setTxContract] = useState("");
  const [txAction, setTxAction] = useState<SubmittalReviewAction>("approved-as-noted");
  const [txComments, setTxComments] = useState("");
  const [buildingName, setBuildingName] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [includeReturnToToc, setIncludeReturnToToc] = useState(true);
  const [items, setItems] = useState<SubmittalItem[]>([]);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useModalEscape(open && !busy, onClose);

  useEffect(() => {
    if (open) setBinderMode(initialMode);
  }, [open, initialMode]);

  if (!open) return null;

  const dialogTitle = binderMode === "om-turnover" ? "Build O&M Turnover Binder" : tr("submittal.title");

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const next: SubmittalItem[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i]!;
      const bytes = new Uint8Array(await f.arrayBuffer());
      next.push({
        name: f.name,
        title: f.name.replace(/\.[^.]+$/, ""),
        specSection: "",
        bytes,
      });
    }
    setItems((prev) => [...prev, ...next]);
  };

  const moveItem = (idx: number, delta: -1 | 1) => {
    setItems((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved!);
      return copy;
    });
  };

  const updateItem = (idx: number, patch: Partial<SubmittalItem>) => {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };

  const removeItem = (idx: number) => {
    setItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const runBuild = async (mode: "open" | "save" | "share") => {
    if (items.length === 0 || busy) return;
    setBusy(true);
    try {
      const result = await buildSubmittalPackage({
        projectTitle,
        submittalNumber,
        preparedBy,
        binderMode,
        includeCover,
        includeToc,
        includeFooters,
        includeBookmarks,
        ...(includeTransmittal
          ? {
              transmittal: {
                includeTransmittalCover: true,
                to: txTo,
                from: preparedBy,
                contractNo: txContract,
                reviewAction: txAction,
                reviewerName: preparedBy,
                reviewerComments: txComments,
              },
            }
          : {}),
        ...(binderMode === "om-turnover"
          ? {
              omMetadata: {
                buildingName,
                ownerName,
                includeReturnToTocLinks: includeReturnToToc,
              },
            }
          : {}),
        items,
      });
      const safeName = `${(projectTitle || "submittal").replace(/[^a-zA-Z0-9._-]+/g, "_")}.pdf`;
      if (mode === "open") {
        const ab = result.bytes.buffer.slice(
          result.bytes.byteOffset,
          result.bytes.byteOffset + result.bytes.byteLength,
        ) as ArrayBuffer;
        bus.emit("document:openBytes", { name: safeName, bytes: ab });
        onDone(
          `Built submittal package (${result.pageCount} pages, ${result.linksCreated} TOC links) and opened ${safeName}.`,
        );
        onClose();
      } else if (mode === "share") {
        const authState = useServerAuthStore.getState();
        const match = Object.entries(authState.sessions).find(
          ([srv]) => authState.infos[srv]?.mailIntegration?.mailShares,
        );
        if (!match) {
          onError("Sign in to an Amalgative Server with Mail Share enabled to create a 14-day link.");
          return;
        }
        const sha256 = await sha256Hex(result.bytes);
        const res = await uploadMailShare({
          baseUrl: match[0],
          bearerToken: match[1].token,
          name: safeName,
          bytes: result.bytes,
          sha256,
        });
        if (!res.ok) {
          onError(res.message);
          return;
        }
        void navigator.clipboard?.writeText(res.value.downloadUrl);
        onDone(`Uploaded ${safeName} — 14-day download link copied to clipboard.`);
        onClose();
      } else {
        const path = await pickSavePdf(safeName);
        if (!path) return;
        await writeFileBytes(path, result.bytes);
        onDone(`Saved submittal package (${result.pageCount} pages, ${result.linksCreated} TOC links).`);
        onClose();
      }
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div
        className="modal modal-wide modal-wide--auto"
        data-testid="submittal-builder-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={dialogTitle}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{dialogTitle}</strong>
        </header>
        <div className="modal-body dlg-body dlg-form">
          <div className="pnl-sig-tabs" role="tablist" aria-label="Binder mode">
            <button
              type="button"
              role="tab"
              aria-selected={binderMode === "submittal"}
              className={`tool${binderMode === "submittal" ? " sel" : ""}`}
              data-testid="binder-mode-submittal"
              onClick={() => setBinderMode("submittal")}
            >
              Submittal Package
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={binderMode === "om-turnover"}
              className={`tool${binderMode === "om-turnover" ? " sel" : ""}`}
              data-testid="binder-mode-om"
              onClick={() => setBinderMode("om-turnover")}
            >
              O&amp;M Turnover Binder
            </button>
            <input
              ref={brandInputRef}
              type="file"
              accept=".json,.ambrand.json"
              className="sr-only"
              data-testid="submittal-brand-input"
              onChange={(ev) => {
                const f = ev.target.files?.[0];
                ev.target.value = "";
                if (!f) return;
                void f.text().then((raw) => {
                  const res = parseStudioBrandBundle(raw);
                  if (!res.ok) {
                    onError(res.error);
                    return;
                  }
                  if (res.brand.firmName) setPreparedBy(res.brand.firmName);
                  if (res.brand.titleBlockFooter && !txComments.trim()) setTxComments(res.brand.titleBlockFooter);
                });
              }}
            />
            <input
              ref={draftZipInputRef}
              type="file"
              accept=".zip"
              className="sr-only"
              data-testid="submittal-draft-zip-input"
              onChange={(ev) => {
                const f = ev.target.files?.[0];
                ev.target.value = "";
                if (!f) return;
                void f.arrayBuffer().then(async (buf) => {
                  try {
                    const pkg = await parseSubmittalPackageZip(new Uint8Array(buf));
                    setDraftSummary(pkg);
                    if (pkg.manifest.projectName) setProjectTitle(pkg.manifest.projectName);
                    if (pkg.manifest.projectNumber) setSubmittalNumber(pkg.manifest.projectNumber);
                    if (!txComments.trim()) setTxComments(formatSubmittalTransmittalNote(pkg));
                    if (pkg.bundledPdfs.length > 0) {
                      setItems((prev) => [
                        ...prev,
                        ...pkg.bundledPdfs.map((p) => ({
                          name: p.name,
                          title: p.name.replace(/\.pdf$/i, ""),
                          specSection: "",
                          bytes: p.bytes,
                        })),
                      ]);
                    }
                    const pdfSuffix =
                      pkg.bundledPdfs.length > 0
                        ? `, queued ${pkg.bundledPdfs.length} PDF${pkg.bundledPdfs.length === 1 ? "" : "s"}`
                        : "";
                    const schedCount = Object.keys(pkg.scheduleCounts).length;
                    const schedSuffix = schedCount > 0 ? `, ${schedCount} schedule${schedCount === 1 ? "" : "s"}` : "";
                    const pkgLabel = pkg.packageKind === "cd-set" ? "CD Set" : "submittal package";
                    onDone(
                      `Loaded ${pkgLabel} "${pkg.manifest.projectName || f.name}" (${pkg.sheets.length} sheet${pkg.sheets.length === 1 ? "" : "s"}, ${pkg.manifest.counts.specItems} spec item${pkg.manifest.counts.specItems === 1 ? "" : "s"}${schedSuffix}${pdfSuffix}).`,
                    );
                  } catch (e) {
                    onError(e instanceof Error ? e.message : String(e));
                  }
                });
              }}
            />
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="submittal-draft-zip-import"
              style={{ marginInlineStart: "auto" }}
              onClick={() => draftZipInputRef.current?.click()}
            >
              {tr("submittal.importDraftZip")}
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="submittal-brand-import"
              onClick={() => brandInputRef.current?.click()}
            >
              Import .ambrand
            </button>
          </div>
          {draftSummary && (
            <div className="pnl-note pnl-row-wrap" data-testid="submittal-draft-summary">
              <span>
                {draftSummary.packageKind === "cd-set" ? tr("submittal.draftCdSet") : "Draft package"}:{" "}
                <strong>{draftSummary.manifest.projectName || "Untitled"}</strong>
                {" · "}
                {draftSummary.sheets.length} sheet{draftSummary.sheets.length === 1 ? "" : "s"}
                {" · "}
                {draftSummary.manifest.counts.elements} element{draftSummary.manifest.counts.elements === 1 ? "" : "s"}
                {Object.keys(draftSummary.scheduleCounts).length > 0
                  ? ` · ${tr("submittal.schedulesCount", { count: Object.keys(draftSummary.scheduleCounts).length })}`
                  : ""}
                {draftSummary.specBook
                  ? ` · .amspec (${draftSummary.specBook.items.length} item${draftSummary.specBook.items.length === 1 ? "" : "s"})`
                  : ""}
                {draftSummary.finishScheduleCsv ? " · finish schedule" : ""}
                {draftSummary.bundledPdfs.length > 0
                  ? ` · ${draftSummary.bundledPdfs.length} PDF${draftSummary.bundledPdfs.length === 1 ? "" : "s"} queued`
                  : ""}
              </span>
              {draftSummary.specBook && (
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="submittal-draft-crosscheck-btn"
                  style={{ marginInlineStart: "auto" }}
                  onClick={() => {
                    const review = formatSubmittalPackageForReview(draftSummary);
                    const aiStore = useAiPanelStore.getState();
                    aiStore.setSpecInput(
                      `${draftSummary.manifest.projectName || "Draft"} (.amspec)`,
                      review.text,
                    );
                    bus.emit("panel:open", { id: "ai" });
                    void aiStore.runSpecCrossCheck();
                    onClose();
                  }}
                >
                  {tr("submittal.crossCheckSpec")}
                </button>
              )}
            </div>
          )}
          <label className="frow">
            <span>Project Title</span>
            <input
              type="text"
              data-testid="submittal-project-input"
              value={projectTitle}
              onChange={(e) => setProjectTitle(e.target.value)}
            />
          </label>
          <label className="frow">
            <span>Submittal No.</span>
            <input
              type="text"
              data-testid="submittal-number-input"
              value={submittalNumber}
              onChange={(e) => setSubmittalNumber(e.target.value)}
            />
          </label>
          <label className="frow">
            <span>Prepared By</span>
            <input
              type="text"
              data-testid="submittal-author-input"
              value={preparedBy}
              onChange={(e) => setPreparedBy(e.target.value)}
            />
          </label>

          <div className="dlg-section">
            <div className="dlg-check-grid">
              <label className="dlg-check">
                <input type="checkbox" checked={includeCover} onChange={(e) => setIncludeCover(e.target.checked)} />
                <span>Cover Sheet</span>
              </label>
              <label className="dlg-check">
                <input type="checkbox" checked={includeToc} onChange={(e) => setIncludeToc(e.target.checked)} />
                <span>Clickable TOC</span>
              </label>
              <label className="dlg-check">
                <input type="checkbox" checked={includeFooters} onChange={(e) => setIncludeFooters(e.target.checked)} />
                <span>Page Footers</span>
              </label>
              <label className="dlg-check">
                <input
                  type="checkbox"
                  checked={includeBookmarks}
                  onChange={(e) => setIncludeBookmarks(e.target.checked)}
                />
                <span>Outline Bookmarks</span>
              </label>
              <label className="dlg-check">
                <input
                  type="checkbox"
                  data-testid="submittal-transmittal-toggle"
                  checked={includeTransmittal}
                  onChange={(e) => setIncludeTransmittal(e.target.checked)}
                />
                <span>Transmittal Cover Sheet</span>
              </label>
              {binderMode === "om-turnover" && (
                <label className="dlg-check">
                  <input
                    type="checkbox"
                    checked={includeReturnToToc}
                    onChange={(e) => setIncludeReturnToToc(e.target.checked)}
                  />
                  <span>Return-to-TOC Links</span>
                </label>
              )}
            </div>
          </div>

          {includeTransmittal && (
            <div className="dlg-card" data-testid="submittal-transmittal-card">
              <label className="frow">
                <span>To</span>
                <input type="text" value={txTo} placeholder="Architect / Owner / GC" onChange={(e) => setTxTo(e.target.value)} />
              </label>
              <label className="frow">
                <span>Contract No.</span>
                <input type="text" value={txContract} placeholder="Optional contract ID" onChange={(e) => setTxContract(e.target.value)} />
              </label>
              <label className="frow">
                <span>Review Action</span>
                <Select<SubmittalReviewAction>
                  value={txAction}
                  ariaLabel="Review Action"
                  onChange={setTxAction}
                  options={SUBMITTAL_REVIEW_PRESETS.map((p) => ({ value: p.action, label: p.label }))}
                />
              </label>
              <label className="frow">
                <span>Comments</span>
                <input type="text" value={txComments} placeholder="Optional reviewer note" onChange={(e) => setTxComments(e.target.value)} />
              </label>
            </div>
          )}

          {binderMode === "om-turnover" && (
            <div className="dlg-card" data-testid="om-metadata-card">
              <label className="frow">
                <span>Building / Facility</span>
                <input type="text" value={buildingName} placeholder="Facility name" onChange={(e) => setBuildingName(e.target.value)} />
              </label>
              <label className="frow">
                <span>Owner</span>
                <input type="text" value={ownerName} placeholder="Owner organization" onChange={(e) => setOwnerName(e.target.value)} />
              </label>
            </div>
          )}

          <div className="dlg-card">
            <div className="sigreq-row">
              <strong>Submittal Sections ({items.length})</strong>
              <button
                type="button"
                className="tool"
                data-testid="submittal-add-files"
                onClick={() => fileInputRef.current?.click()}
              >
                + Add Files…
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.html,.csv,.dxf,.svg"
                className="pnl-hidden-file"
                onChange={(e) => {
                  void handleFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </div>

            {items.length === 0 ? (
              <p className="hint">Add PDFs, images, text specs, DXF, or SVG sheets to assemble into a submittal binder.</p>
            ) : (
              items.map((it, idx) => (
                <div className="sigreq-signer-row" key={`${it.name}-${idx}`}>
                  <input
                    type="text"
                    placeholder="Spec (e.g. 23 05 00)"
                    value={it.specSection ?? ""}
                    onChange={(e) => updateItem(idx, { specSection: e.target.value })}
                  />
                  <input
                    type="text"
                    placeholder="Section title"
                    value={it.title}
                    onChange={(e) => updateItem(idx, { title: e.target.value })}
                  />
                  {binderMode === "om-turnover" && (
                    <Select<OmBinderCategory>
                      value={it.category ?? "om-manual"}
                      ariaLabel="O&M Category"
                      onChange={(cat) => updateItem(idx, { category: cat })}
                      options={OM_CATEGORY_OPTIONS}
                    />
                  )}
                  <button
                    type="button"
                    className="tool"
                    disabled={idx === 0}
                    title="Move up"
                    onClick={() => moveItem(idx, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="tool"
                    disabled={idx === items.length - 1}
                    title="Move down"
                    onClick={() => moveItem(idx, 1)}
                  >
                    ↓
                  </button>
                  <button type="button" className="tool" title="Remove" onClick={() => removeItem(idx)}>
                    ×
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
        <footer className="modal-foot">
          <span className="dlg-foot-meta">{items.length} file(s) queued</span>
          <span className="spacer" />
          <button type="button" className="tool" disabled={busy} onClick={onClose}>
            {tr("submittal.cancel")}
          </button>
          <button
            type="button"
            className="tool"
            data-testid="submittal-save-btn"
            disabled={busy || items.length === 0}
            onClick={() => void runBuild("save")}
          >
            {tr("submittal.save")}
          </button>
          <button
            type="button"
            className="tool"
            data-testid="submittal-share-btn"
            disabled={busy || items.length === 0}
            title="Upload submittal package as a 14-day expiring Mail Share link"
            onClick={() => void runBuild("share")}
          >
            Share Link (14d)
          </button>
          <button
            type="button"
            className="btn"
            data-testid="submittal-open-btn"
            disabled={busy || items.length === 0}
            onClick={() => void runBuild("open")}
          >
            {busy ? tr("submittal.building") : tr("submittal.open")}
          </button>
        </footer>
      </div>
    </div>
  );
}
