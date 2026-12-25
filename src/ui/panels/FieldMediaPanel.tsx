import { useMemo, useRef, useState } from "react";
import { useT } from "../useT";
import { PanelTitle } from "./PanelTitle";
import { formatSize } from "../../engine/attachments/attachments";
import { FlagsCommand } from "../../engine/commands/flagCommands";
import { history } from "../../engine/commands/history";
import { AddMarkupCommand, ModifyMarkupsCommand } from "../../engine/commands/markupCommands";
import { docRegistry } from "../../engine/documents/registry";
import { EMPTY_DOC_FLAGS, FLAG_DEFAULT_COLOR } from "../../engine/flags/flags";
import { buildDailyLogPdf } from "../../engine/flags/dailyLogReport";
import { saveJobsiteOfflinePack } from "../../engine/pwa/jobsiteOfflinePack";
import { collectPunchItems } from "../../engine/flags/punchList";
import { bus } from "../../ipc/bus";
import { resolvePageLabel } from "../../state/pageModelStore";
import { collectFieldMedia, filterFieldMedia, type FieldMediaItem, type FieldMediaKind } from "../../engine/scene/fieldMediaGallery";
import { newId, type FlagMarkup } from "../../engine/scene/markup";
import { formatAudioDuration, removeAudioFromMarkup } from "../../engine/scene/markupAudio";
import { addPhotoToMarkup, compressPhotoBlob, removePhotoFromMarkup, updatePhotoInMarkup } from "../../engine/scene/markupPhotos";
import { removeVideoFromMarkup } from "../../engine/scene/markupVideo";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { pickSaveAnyFile, writeFileBytes } from "../../ipc/commands";
import { currentAuthor } from "../../state/authorStore";
import { confirmAction } from "../../state/confirmStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { useFlagsStore } from "../../state/flagsStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { PhotoAnnotatorDialog } from "../PhotoAnnotatorDialog";
import { useModalEscape } from "../useModalEscape";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";

const EMPTY_FLAGS = EMPTY_DOC_FLAGS;

function decodeDataUrl(src: string): Uint8Array | null {
  const comma = src.indexOf(",");
  if (comma < 0) return null;
  const header = src.slice(0, comma);
  const body = src.slice(comma + 1);
  try {
    if (header.includes(";base64")) {
      const bin = atob(body);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new TextEncoder().encode(decodeURIComponent(body));
  } catch {
    return null;
  }
}

/**
 * Document-wide Field Media Gallery aggregating photos, voice notes, and video
 * clips attached across markups and flags, with capture, playback, and export.
 */
export function FieldMediaPanel(_props?: { api?: unknown }) {
  const tr = useT();
  const activeDoc = useDocumentsStore((s) => s.getActive());
  const docId = activeDoc?.id ?? null;
  const currentPage = activeDoc?.currentPage ?? 0;

  const docFlags = useFlagsStore((s) => (docId ? s.byDoc[docId] ?? EMPTY_FLAGS : EMPTY_FLAGS));
  const scene = useSceneStore((s) => (docId ? s.scenes[docId] : undefined));

  const [kindFilter, setKindFilter] = useState<"all" | FieldMediaKind>("all");
  const [pageOnly, setPageOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<FieldMediaItem | null>(null);
  const [annotating, setAnnotating] = useState<FieldMediaItem | null>(null);
  useModalEscape(preview !== null && annotating === null, () => setPreview(null));
  const [menu, setMenu] = useState<{ x: number; y: number; item: FieldMediaItem } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const allItems = useMemo(
    () => (docId ? collectFieldMedia(scene?.markups ?? [], docFlags.unlinked) : []),
    [docId, scene?.markups, docFlags.unlinked],
  );
  const visibleItems = useMemo(
    () =>
      filterFieldMedia(allItems, {
        kind: kindFilter,
        page: pageOnly ? currentPage : "all",
        query,
      }),
    [allItems, kindFilter, pageOnly, currentPage, query],
  );
  const totalBytes = useMemo(
    () => allItems.reduce((sum, item) => sum + item.approxBytes, 0),
    [allItems],
  );

  const revealItem = (item: FieldMediaItem) => {
    if (!docId) return;
    if (item.ownerType === "markup") {
      useSceneStore.getState().setSelection(docId, [item.ownerId]);
      const mk = scene?.markups.find((m) => m.id === item.ownerId);
      if (mk) {
        revealOnPage({ docId, page: item.page, mode: "inherit" });
        return;
      }
    }
    revealOnPage({ docId, page: item.page, mode: "inherit" });
  };

  const saveCopy = async (item: FieldMediaItem) => {
    const bytes = decodeDataUrl(item.src);
    if (!bytes) {
      setNote("Could not decode media bytes.");
      return;
    }
    const ext = item.kind === "photo" ? "jpg" : item.kind === "audio" ? "webm" : "mp4";
    const safeName = (item.label || item.kind).replace(/[^a-z0-9._-]+/gi, "_");
    const path = await pickSaveAnyFile(`${safeName}.${ext}`);
    if (!path) return;
    await writeFileBytes(path, bytes);
    setNote(`Saved ${safeName}.${ext}.`);
  };

  const deleteItem = async (item: FieldMediaItem) => {
    if (!docId) return;
    const ok = await confirmAction({
      message: `Remove ${item.kind} “${item.label}” from ${item.ownerTitle}?`,
      confirmLabel: "Remove",
    });
    if (!ok) return;

    if (item.ownerType === "markup") {
      const sc = sceneOf(useSceneStore.getState(), docId);
      const target = sc.markups.find((m) => m.id === item.ownerId);
      if (!target) return;
      const next =
        item.kind === "photo"
          ? removePhotoFromMarkup(target, item.id)
          : item.kind === "audio"
            ? removeAudioFromMarkup(target, item.id)
            : removeVideoFromMarkup(target, item.id);
      history.execute(new ModifyMarkupsCommand(docId, [target], [next]));
    } else {
      const flag = docFlags.unlinked.find((f) => f.id === item.ownerId);
      if (!flag) return;
      const updated =
        item.kind === "photo"
          ? removePhotoFromMarkup(flag, item.id)
          : item.kind === "audio"
            ? removeAudioFromMarkup(flag, item.id)
            : removeVideoFromMarkup(flag, item.id);
      const nextFlags = {
        ...docFlags,
        unlinked: docFlags.unlinked.map((f) => (f.id === flag.id ? updated : f)),
      };
      history.execute(
        new FlagsCommand(docId, "Remove flag media", () => useFlagsStore.getState().setDoc(docId, nextFlags)),
      );
    }
    if (preview?.id === item.id) setPreview(null);
  };

  const saveAnnotatedPhoto = (item: FieldMediaItem, dataUrl: string, width: number, height: number) => {
    if (!docId || item.kind !== "photo") return;
    if (item.ownerType === "markup") {
      const sc = sceneOf(useSceneStore.getState(), docId);
      const target = sc.markups.find((m) => m.id === item.ownerId);
      if (!target) return;
      const next = updatePhotoInMarkup(target, item.id, { src: dataUrl, width, height });
      history.execute(new ModifyMarkupsCommand(docId, [target], [next]));
    } else {
      const flag = docFlags.unlinked.find((f) => f.id === item.ownerId);
      if (!flag) return;
      const updated = updatePhotoInMarkup(flag, item.id, { src: dataUrl, width, height });
      const nextFlags = {
        ...docFlags,
        unlinked: docFlags.unlinked.map((f) => (f.id === flag.id ? updated : f)),
      };
      history.execute(
        new FlagsCommand(docId, "Annotate flag photo", () => useFlagsStore.getState().setDoc(docId, nextFlags)),
      );
    }
    if (preview?.id === item.id) {
      setPreview({ ...preview, src: dataUrl });
    }
    setNote(`Saved annotations on “${item.label}”.`);
  };

  const handlePhotoFiles = async (files: FileList | null) => {
    if (!docId || !files || files.length === 0) return;
    const file = files[0];
    if (!file) return;
    try {
      const photo = await compressPhotoBlob(file);
      const sc = sceneOf(useSceneStore.getState(), docId);
      const selId = sc.selection.length === 1 ? sc.selection[0] : null;
      const selected = selId ? sc.markups.find((m) => m.id === selId) : undefined;
      if (selected) {
        history.execute(new ModifyMarkupsCommand(docId, [selected], [addPhotoToMarkup(selected, photo)]));
        setNote(`Attached photo to ${selected.subject || selected.type}.`);
      } else {
        const sz = await docRegistry.get(docId)?.renderer.pageSize(currentPage).catch(() => null);
        const defaults = useSceneStore.getState().activeFlagDefaults;
        const baseFlag: FlagMarkup = {
          id: newId(),
          type: "flag",
          page: currentPage,
          layerId: sc.activeLayerId,
          author: currentAuthor(),
          createdAt: Date.now(),
          subject: "Field Flag",
          strokeColor: defaults.color ?? FLAG_DEFAULT_COLOR,
          fillColor: defaults.color ?? FLAG_DEFAULT_COLOR,
          strokeWidth: 1.5,
          strokeOpacity: 1,
          fillOpacity: 1,
          lineStyle: "solid",
          x: (sz?.width ?? 612) * 0.5,
          y: (sz?.height ?? 792) * 0.5,
          width: 22,
          height: 14,
          label: defaults.label || "Field Photo",
        };
        const withPhoto = addPhotoToMarkup(baseFlag, photo);
        history.execute(new AddMarkupCommand(docId, withPhoto));
        useSceneStore.getState().setSelection(docId, [withPhoto.id]);
        setNote(`Added Field Flag with photo on p.${currentPage + 1}.`);
      }
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      if (photoInputRef.current) photoInputRef.current.value = "";
    }
  };

  const openRowMenu = (e: React.MouseEvent, item: FieldMediaItem) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, item });
  };

  const rowMenuItems = (item: FieldMediaItem): ContextMenuItem[] => [
    { label: "Jump to Location", onClick: () => revealItem(item) },
    ...(item.kind !== "audio" ? [{ label: "Preview", onClick: () => setPreview(item) }] : []),
    ...(item.kind === "photo" ? [{ label: "Annotate Photo…", onClick: () => setAnnotating(item) }] : []),
    { label: "Save Copy…", onClick: () => void saveCopy(item) },
    { label: "Delete Media", separatorBefore: true, onClick: () => void deleteItem(item) },
  ];

  const bgMenu = usePanelMenu();
  const bgItems = [
    uiItem(
      "Add Site Photo…",
      "Opens a file input picker to compress and attach a field photo via ModifyMarkupsCommand or a new Field Flag.",
      () => photoInputRef.current?.click(),
      { disabled: !docId, title: docId ? "Attach a photo to the selected markup or drop a Field Flag" : "Open a document first" },
    ),
    uiItem(
      "Reset Gallery Filters",
      "Clears local Field Media Gallery kind, current-page, and search query filters in panel state.",
      () => {
        setKindFilter("all");
        setPageOnly(false);
        setQuery("");
      },
      { disabled: kindFilter === "all" && !pageOnly && !query, title: "Show all captured photos, audio notes, and videos" },
    ),
  ];

  return (
    <div className="panel" data-testid="field-media-panel" onContextMenu={bgMenu.open}>
      <div className="pnl-head">
        <span><PanelTitle id="panel.field-media" suffix={` (${allItems.length})`} /></span>
        <span className="pnl-flag-page">{allItems.length ? formatSize(totalBytes) : ""}</span>
      </div>
      <div className="pnl-body">
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          className="pnl-hidden-file"
          onChange={(e) => void handlePhotoFiles(e.target.files)}
        />
        <div className="pnl-btnrow pnl-btnrow--wrap">
          <button
            type="button"
            className="pnl-btn pnl-btn--sm"
            disabled={!docId}
            data-testid="fm-add-photo"
            onClick={() => photoInputRef.current?.click()}
          >
            + Add Photo…
          </button>
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            disabled={!docId}
            data-testid="media-daily-log-pdf"
            title="Export field photos and punch items to a dated Daily Log PDF"
            onClick={() => {
              if (!docId) return;
              void (async () => {
                const sc = sceneOf(useSceneStore.getState(), docId);
                const docName = useDocumentsStore.getState().documents.find((d) => d.id === docId)?.name ?? "Project";
                const bytes = await buildDailyLogPdf(sc.markups, docFlags.unlinked, {
                  project: docName,
                  date: new Date().toISOString().slice(0, 10),
                  inspector: currentAuthor(),
                  pageLabel: (p) => resolvePageLabel(docId, p, null),
                });
                bus.emit("document:openBytes", { name: "daily-log-report.pdf", bytes: new Uint8Array(bytes).buffer });
                setNote("Generated Field Daily Log PDF.");
              })();
            }}
          >
            Daily Log PDF
          </button>
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            disabled={!docId}
            data-testid="media-offline-pack-btn"
            title="Save the active PDF, markups, and punch items locally for offline field access"
            onClick={() => {
              if (!docId) return;
              void (async () => {
                const buf = docRegistry.get(docId)?.pdfBytes;
                if (!buf) {
                  setNote("Active PDF bytes unavailable for offline caching.");
                  return;
                }
                const sc = sceneOf(useSceneStore.getState(), docId);
                const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
                const punchCount = collectPunchItems(sc.markups).length;
                const saved = await saveJobsiteOfflinePack({
                  id: `jobsite:${docId}`,
                  name: doc?.name ?? "Sheet Set.pdf",
                  pageCount: doc?.pageCount ?? 1,
                  pdfBytes: buf,
                  markupsJson: JSON.stringify(sc.markups),
                  punchCount,
                });
                setNote(
                  `Saved Jobsite Offline Pack (${formatSize(saved.totalBytes)}, ${punchCount} punch item${punchCount === 1 ? "" : "s"}).`,
                );
              })();
            }}
          >
            Save Offline Pack
          </button>
          <button
            type="button"
            className={`pnl-btn2 pnl-btn2--sm${pageOnly ? " active on" : ""}`}
            disabled={!docId}
            onClick={() => setPageOnly((v) => !v)}
          >
            Page {currentPage + 1} Only
          </button>
        </div>

        <div className="ai-chip-row" data-testid="fm-filters">
          {(
            [
              ["all", "All"],
              ["photo", "Photos"],
              ["audio", "Audio"],
              ["video", "Video"],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={`ai-chip${kindFilter === k ? " ai-chip--active" : ""}`}
              data-testid={`fm-filter-${k}`}
              onClick={() => setKindFilter(k)}
            >
              {lbl}
            </button>
          ))}
        </div>

        <input
          type="text"
          className="att-search"
          placeholder={tr("media.searchPlaceholder")}
          aria-label="Search field media"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />

        {!docId ? (
          <p className="pnl-note">Open a document to browse site photos, voice notes, and field videos.</p>
        ) : visibleItems.length === 0 ? (
          <p className="pnl-note">
            {allItems.length === 0
              ? "No field media attached yet. Add a photo here or use Field Mode / Markup Properties."
              : "No field media matches the active filter."}
          </p>
        ) : (
          <ul className="fm-list" role="list">
            {visibleItems.map((item) => (
              <li
                key={`${item.ownerType}-${item.ownerId}-${item.id}`}
                className="fm-card"
                onContextMenu={(e) => openRowMenu(e, item)}
              >
                <div className="fm-thumb">
                  {item.kind === "photo" && (
                    <button type="button" className="fm-thumb-btn" onClick={() => setPreview(item)} title="Open photo preview">
                      <img className="fm-thumb-img" src={item.src} alt={item.label} />
                    </button>
                  )}
                  {item.kind === "video" && item.posterSrc && (
                    <button type="button" className="fm-thumb-btn" onClick={() => setPreview(item)} title="Play video clip">
                      <img className="fm-thumb-img" src={item.posterSrc} alt={item.label} />
                    </button>
                  )}
                  <div className="fm-meta">
                    <span className="pnl-flag-label">{item.label}</span>
                    <span className="pnl-flag-page">
                      {item.ownerTitle} · p.{item.page + 1} · {formatSize(item.approxBytes)}
                      {item.durationSec != null ? ` · ${formatAudioDuration(item.durationSec)}` : ""}
                    </span>
                  </div>
                </div>
                {item.kind === "audio" && (
                  <audio className="fm-audio" controls preload="metadata" src={item.src} />
                )}
                <div className="fm-actions">
                  <button type="button" className="tool" onClick={() => revealItem(item)}>
                    Jump
                  </button>
                  {item.kind !== "audio" && (
                    <button type="button" className="tool" onClick={() => setPreview(item)}>
                      Preview
                    </button>
                  )}
                  {item.kind === "photo" && (
                    <button
                      type="button"
                      className="tool"
                      data-testid="fm-annotate-photo"
                      onClick={() => setAnnotating(item)}
                    >
                      Annotate
                    </button>
                  )}
                  <button type="button" className="tool" onClick={() => void saveCopy(item)}>
                    Save…
                  </button>
                  <button type="button" className="tool" onClick={() => void deleteItem(item)}>
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {note && <p className="pnl-note" onClick={() => setNote(null)}>{note}</p>}
      </div>

      {preview && (
        <div className="modal-backdrop" onClick={() => setPreview(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label={preview.label} onClick={(e) => e.stopPropagation()}>
            <header className="modal-head">
              <strong>{preview.label}</strong>
              <span className="spacer" />
              {preview.kind === "photo" && (
                <button type="button" className="tool" onClick={() => setAnnotating(preview)}>
                  Annotate…
                </button>
              )}
              <button type="button" className="tool" onClick={() => setPreview(null)}>
                Close
              </button>
            </header>
            <div className="modal-body">
              {preview.kind === "photo" ? (
                <img className="att-preview-media" src={preview.src} alt={preview.label} />
              ) : preview.kind === "video" ? (
                <video className="att-preview-media" controls autoPlay src={preview.src} poster={preview.posterSrc} />
              ) : null}
            </div>
          </div>
        </div>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={rowMenuItems(menu.item)} onClose={() => setMenu(null)} />}
      <PhotoAnnotatorDialog
        open={annotating !== null}
        photoSrc={annotating?.src ?? ""}
        photoLabel={annotating?.label ?? "Site Photo"}
        onSave={(dataUrl, w, h) => {
          if (annotating) saveAnnotatedPhoto(annotating, dataUrl, w, h);
        }}
        onClose={() => setAnnotating(null)}
      />
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
