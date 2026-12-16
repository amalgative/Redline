import { useEffect, useMemo, useReducer, useState } from "react";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import {
  addAttachment,
  deleteAttachment,
  filterAttachments,
  formatSize,
  isInternalAttachment,
  isSaveable,
  readAttachments,
  unsaveableReason,
  type PdfAttachment,
} from "../../engine/attachments/attachments";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { hasTauri, openAttachmentTemp, pickAnyFile, pickSaveAnyFile, readFileBytes, writeFileBytes } from "../../ipc/commands";
import { bus } from "../../ipc/bus";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";
import { confirmAction } from "../../state/confirmStore";
import { useModalEscape } from "../useModalEscape";

/**
 * File Attachments (Feature_list.md §1109-1121).
 *
 * §1110: "lists any attachments saved in the current document. Select a file,
 * then use the tools … to open, save, or delete it."
 *
 * These were already SURVIVING a round trip (rule R5 keeps annotations we can't
 * model), but they were invisible: present in the file, unreachable from the
 * app. This is the "get them back out" half.
 *
 * ⚠ Read from BOTH places a PDF keeps an attachment — the `/Names
 * /EmbeddedFiles` tree and `/FileAttachment` annotations — see
 * `engine/attachments/attachments.ts`.
 *
 * **Open** (§1112) writes a sanitized non-executable temporary copy on desktop
 * and opens it in the OS default application (disabled in the web preview,
 * where no OS launcher is available).
 *
 * Add New (§1119) and Delete (§1121) write the document's embedded-file tree and
 * then swap the document's bytes, exactly as Flatten does — the renderer reloads
 * and the page caches drop, so a `/FileAttachment` pin that was deleted stops
 * being drawn.
 */
export function FileAttachments({ docId, standalone = false }: { docId: string | null; standalone?: boolean }) {
  const [items, setItems] = useState<PdfAttachment[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; att: PdfAttachment } | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [showInternal, setShowInternal] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [preview, setPreview] = useState<{ name: string; kind: "image" | "text"; url?: string; text?: string } | null>(null);
  useModalEscape(preview !== null, () => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
    setPreview(null);
  });

  /**
   * ⚠⚠ Re-read whenever the document's bytes change, not only when this panel
   * changes them. `attachment.add` from the conductor embeds a real file and
   * left this list reading "This document has no attachments." — the same
   * defect measured on File Properties and Forms. ⚠ Not reproduced in the
   * browser, because `attachment.add` reads from disk and so needs the desktop
   * app; it is the identical shape and shares the one refresh path.
   */
  const [reloadKey, reload] = useReducer((n: number) => n + 1, 0);
  useEffect(
    () => bus.on("document:bytesChanged", (e) => { if (e.docId === docId) reload(); }),
    [docId],
  );

  useEffect(() => {
    if (!docId) { setItems(null); return; }
    const rt = docRegistry.get(docId);
    if (!rt) { setItems(null); return; }
    let cancelled = false;
    // Re-read from the document's CURRENT bytes rather than caching: a save or a
    // flatten replaces them, and a stale list would offer a file that moved.
    readAttachments(rt.pdfBytes.slice(0))
      .then((a) => { if (!cancelled) setItems(a); })
      .catch(() => { if (!cancelled) setItems([]); });
    return () => { cancelled = true; };
  }, [docId, reloadKey]);

  /**
   * Swap the open document's bytes after a write, the same way Flatten does.
   *
   * ⚠ The renderer must reload and the page caches must drop, or a deleted
   * `/FileAttachment` pin keeps being drawn from the stale raster — the file
   * would be gone and its icon still on the sheet.
   */
  const applyBytes = async (next: Uint8Array) => {
    if (!docId) return;
    const bytes = next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer;
    // ⚠ ONE refresh path: this emits `document:bytesChanged` and the effect
    // above re-reads. See File Properties for why the panel no longer refreshes
    // itself as well.
    await replaceDocumentBytes(docId, bytes);
  };

  /** §1119 — embed a file chosen from disk. */
  const addNew = async () => {
    if (!docId) return;
    setNote(null);
    const path = await pickAnyFile();
    if (!path) return;
    const rt = docRegistry.get(docId);
    if (!rt) return;
    setBusy(true);
    try {
      const raw = new Uint8Array(await readFileBytes(path));
      const name = path.split(/[\\/]/).pop() || "attachment";
      await applyBytes(await addAttachment(rt.pdfBytes.slice(0), { name, bytes: raw }));
      setNote(`Attached ${name} — save to keep.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** §1121 — remove an attachment from the document. */
  const remove = async (a: PdfAttachment) => {
    if (!docId) return;
    const rt = docRegistry.get(docId);
    if (!rt) return;
    // Destructive and not undoable through the command stack (it rewrites the
    // document's bytes, not the scene), so it asks first.
    if (!(await confirmAction({
      message: `Remove “${a.name}” from this document?`,
      confirmLabel: "Remove",
    }))) return;
    setNote(null);
    setBusy(true);
    try {
      await applyBytes(await deleteAttachment(rt.pdfBytes.slice(0), a.name));
      setNote(`Removed ${a.name} — save to keep.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const save = async (a: PdfAttachment) => {
    setNote(null);
    const path = await pickSaveAnyFile(a.name);
    if (!path) return;
    try {
      await writeFileBytes(path, a.bytes);
      setNote(`Saved ${a.name}.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };

  const openAttachment = async (a: PdfAttachment) => {
    setNote(null);
    if (!hasTauri() || !isSaveable(a) || busy) return;
    try {
      await openAttachmentTemp(a.name, a.bytes);
      setNote(`Opened ${a.name} in default application.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };

  const canPreview = (a: PdfAttachment): boolean => {
    if (!isSaveable(a)) return false;
    const lower = a.name.toLowerCase();
    const mime = a.mime.toLowerCase();
    return (
      mime.startsWith("image/") ||
      mime.startsWith("text/") ||
      mime.includes("json") ||
      mime.includes("xml") ||
      /\.(png|jpe?g|gif|webp|svg|txt|md|json|csv|xml|log|yaml|yml)$/i.test(lower)
    );
  };

  const previewAttachment = (a: PdfAttachment) => {
    if (!canPreview(a)) return;
    const lower = a.name.toLowerCase();
    const isImg = a.mime.toLowerCase().startsWith("image/") || /\.(png|jpe?g|gif|webp|svg)$/i.test(lower);
    if (isImg) {
      const mime = a.mime || (lower.endsWith(".svg") ? "image/svg+xml" : lower.endsWith(".jpg") || lower.endsWith(".jpeg") ? "image/jpeg" : "image/png");
      const copy = new Uint8Array(a.bytes.byteLength);
      copy.set(a.bytes);
      const url = URL.createObjectURL(new Blob([copy], { type: mime }));
      setPreview({ name: a.name, kind: "image", url });
      return;
    }
    const text = new TextDecoder().decode(a.bytes);
    setPreview({ name: a.name, kind: "text", text });
  };

  const attachDroppedFiles = async (fileList: FileList) => {
    if (!docId || busy || fileList.length === 0) return;
    const rt = docRegistry.get(docId);
    if (!rt) return;
    setBusy(true);
    setNote(null);
    try {
      let current = new Uint8Array(rt.pdfBytes.slice(0));
      let added = 0;
      for (const file of Array.from(fileList)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        current = new Uint8Array(await addAttachment(current.buffer, { name: file.name, bytes, mime: file.type || undefined }));
        added++;
      }
      await applyBytes(current);
      setNote(`Attached ${added} file${added === 1 ? "" : "s"} — save to keep.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const internalCount = useMemo(
    () => (items ?? []).filter((a) => isInternalAttachment(a.name)).length,
    [items],
  );
  const visibleItems = useMemo(
    () => (items === null ? null : filterAttachments(items, { query, includeInternal: showInternal })),
    [items, query, showInternal],
  );

  if (!docId) return null;

  /**
   * The row menu. ⚠ Every disabled item carries the same REASON string its
   * button carries — `unsaveableReason`'s account of an attachment whose bytes we
   * could not read. (Until 2026-09-14 it also said "needs the desktop app"; every
   * action here now works in a browser — `pickAnyFile` / `readFileBytes` answer
   * with browser file paths, see `ipc/browserFiles.ts`.) A greyed item with no
   * explanation is the thing this panel already goes out of its way to avoid.
   */
  const rowMenuItems = (a: PdfAttachment): ContextMenuItem[] => [
    {
      label: "Open",
      onClick: () => void openAttachment(a),
      disabled: !hasTauri() || !isSaveable(a) || busy,
      title: !hasTauri()
        ? "Opening attachments in their default app requires the desktop app"
        : (unsaveableReason(a) ?? "Open in the default application"),
    },
    {
      label: "Preview",
      onClick: () => previewAttachment(a),
      disabled: !canPreview(a),
      title: canPreview(a) ? "Preview image or text attachment in app" : "In-app preview supports images and plain text files",
    },
    {
      label: "Save a copy…",
      separatorBefore: true,
      onClick: () => void save(a),
      disabled: !isSaveable(a),
      // ⚠ `unsaveableReason` is about THIS attachment (bytes we could not read) —
      // the only reason left to refuse, now that a browser can save a copy too.
      title:
        unsaveableReason(a) ?? "Save a copy outside the PDF",
    },
    {
      label: "Delete",
      onClick: () => void remove(a),
      disabled: busy,
      title: "Remove this file from the document",
    },
    {
      label: "Add New…",
      separatorBefore: true,
      onClick: () => void addNew(),
      disabled: busy,
      title: "Embed a file from disk",
    },
  ];

  /**
   * The BACKGROUND menu — one verb, on a section that says "This document has no
   * attachments" far more often than it lists any.
   *
   * ⚠ It is disabled exactly when the button is (while busy). It used to refuse
   * outside the desktop app, for want of a file dialog; a browser picks the file
   * now (2026-09-14).
   */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    uiItem(
      "Attach…",
      "`addNew` opens the file picker (the desktop dialog, or the browser's) and reports into the section's own note. " +
        "`attachment.add` takes bytes that have already been read — it is the action " +
        "for a caller that HAS the file, not for a drafter who has to choose one.",
      () => void addNew(),
      {
        disabled: busy,
        title: "Embed a file from disk",
      },
    ),
  ];

  const selAtt = visibleItems?.find((a, i) => `${a.name}-${i}` === sel) ?? null;

  return (
    <section className="pnl-section" onContextMenu={bgMenu.open}>
      {!standalone && <div className="pnl-subhead">File Attachments</div>}
      {standalone && (
        <>
          <div
            className={`att-dropzone${dropActive ? " att-dropzone--active" : ""}`}
            data-testid="attachments-dropzone"
            onDragOver={(e) => {
              e.preventDefault();
              setDropActive(true);
            }}
            onDragLeave={() => setDropActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDropActive(false);
              if (e.dataTransfer?.files?.length) {
                void attachDroppedFiles(e.dataTransfer.files);
              }
            }}
          >
            Drop files here to embed inside this PDF
          </div>
          <div className="att-toolbar">
            <input
              type="text"
              className="att-search"
              placeholder="Filter attachments…"
              aria-label="Filter attachments"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {internalCount > 0 && (
              <label className="att-toggle">
                <input
                  type="checkbox"
                  checked={showInternal}
                  onChange={(e) => setShowInternal(e.target.checked)}
                />
                <span>Show internal Redline payloads ({internalCount})</span>
              </label>
            )}
          </div>
        </>
      )}
      {visibleItems === null ? (
        <p className="pnl-note">Reading…</p>
      ) : visibleItems.length === 0 ? (
        <p className="pnl-note">{items && items.length > 0 ? "No matching user attachments." : "No attachments."}</p>
      ) : (
        <ul className="pnl-flags" role="list">
          {visibleItems.map((a, i) => {
            return (
              <li key={`${a.name}-${i}`}>
                <button
                  className={`pnl-flag-row${sel === `${a.name}-${i}` ? " sel" : ""}`}
                  onClick={() => {
                    setSel(`${a.name}-${i}`);
                    // An annotation-sourced attachment is a pin on a page — go there.
                    if (a.page != null) {
                      revealOnPage({ docId, page: a.page, mode: "inherit" });
                    }
                  }}
                  onDoubleClick={() => void openAttachment(a)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setSel(`${a.name}-${i}`);
                    setMenu({ x: e.clientX, y: e.clientY, att: a });
                  }}
                  title={a.description || a.name}
                >
                  <span className="pnl-flag-label">{a.name}</span>
                  <span className="pnl-flag-page">
                    {isSaveable(a) ? formatSize(a.bytes.length) : "—"}
                    {a.page != null ? ` · p. ${a.page + 1}` : ""}
                  </span>
                </button>
                {/**
                 * ⚠⚠ **The three buttons that used to sit here are GONE, and the
                 * filename is why.** `.pnl-flags li` is a flex row, so an
                 * unshrinkable strip of Open / Save… / Delete took the width and
                 * `.pnl-flag-label` — which ellipsises — collapsed to NOTHING.
                 * Photographed in the built app: a freshly attached `notes.txt`
                 * showed as `6 B · Open · Save… · Delete`, with no way to tell
                 * which file the row was about. The size stayed only because it
                 * is `flex: 0 0 auto`.
                 *
                 * ⚠ Nothing was lost: the row's context menu already carries the
                 * same three actions, and it now carries their REASONS too
                 * (`ContextMenuItem.title`, added for this). ⚠ It is also what
                 * every other panel here does — `FlagsPanel`, `LinksPanel`,
                 * `SpacesPanel` and `FormsPanel` all put row actions in the menu
                 * and none of them has a per-row button strip. This panel was
                 * the only one, and it was the only one that lost its label.
                 */}
              </li>
            );
          })}
        </ul>
      )}
      <div className="pnl-btnrow" style={{ flexWrap: "wrap" }}>
        <button
          className="tool"
          disabled={busy}
          title="Embed a file from disk"
          onClick={() => void addNew()}
        >
          Attach…
        </button>
        <button
          className="tool"
          disabled={!selAtt || !hasTauri() || !isSaveable(selAtt) || busy}
          title={
            !selAtt
              ? "Select an attachment first"
              : !hasTauri()
                ? "Opening attachments requires the desktop app"
                : (unsaveableReason(selAtt) ?? "Open selected attachment")
          }
          onClick={() => { if (selAtt) void openAttachment(selAtt); }}
        >
          Open
        </button>
        <button
          className="tool"
          disabled={!selAtt || !canPreview(selAtt) || busy}
          title={!selAtt ? "Select an attachment first" : canPreview(selAtt) ? "Preview attachment in app" : "In-app preview supports images and text files"}
          onClick={() => { if (selAtt) previewAttachment(selAtt); }}
        >
          Preview
        </button>
        <button
          className="tool"
          disabled={!selAtt || !isSaveable(selAtt)}
          title={!selAtt ? "Select an attachment first" : (unsaveableReason(selAtt) ?? "Save a copy outside the PDF")}
          onClick={() => { if (selAtt) void save(selAtt); }}
        >
          Save…
        </button>
        <button
          className="tool"
          disabled={!selAtt || busy}
          title={!selAtt ? "Select an attachment first" : "Remove selected attachment"}
          onClick={() => { if (selAtt) void remove(selAtt); }}
        >
          Delete
        </button>
      </div>
      {note && <p className="pnl-note" onClick={() => setNote(null)}>{note}</p>}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={rowMenuItems(menu.att)} onClose={() => setMenu(null)} />
      )}
      {preview && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (preview.url) URL.revokeObjectURL(preview.url);
            setPreview(null);
          }}
        >
          <div className="modal" role="dialog" aria-modal="true" aria-label={`Preview ${preview.name}`} onClick={(e) => e.stopPropagation()}>
            <header className="modal-head">
              <strong>{preview.name}</strong>
              <span className="spacer" />
              <button
                type="button"
                className="tool"
                onClick={() => {
                  if (preview.url) URL.revokeObjectURL(preview.url);
                  setPreview(null);
                }}
              >
                Close
              </button>
            </header>
            <div className="modal-body">
              {preview.kind === "image" && preview.url ? (
                <img className="att-preview-media" src={preview.url} alt={preview.name} />
              ) : (
                <pre className="att-preview-text">{preview.text ?? ""}</pre>
              )}
            </div>
          </div>
        </div>
      )}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </section>
  );
}
