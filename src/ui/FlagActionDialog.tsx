import { useEffect, useRef, useState } from "react";
import { Select } from "./common/Select";
import { useT } from "./useT";
import { useModalEscape } from "./useModalEscape";
import {
  FLAG_ACTION_DEFERRED,
  FLAG_ACTION_LABELS,
  type FlagAction,
  type FlagActionKind,
  type FlagRect,
  type FlagView,
} from "../engine/flags/flags";
import { useLinksStore } from "../state/linksStore";
import { useSpacesStore } from "../state/spacesStore";
import { useDocumentsStore } from "../state/documentsStore";

/**
 * Flag Action dialog (Feature_list.md §1614-1641) — unlinked flags only. A
 * linked flag's action is fixed to "jump to the flag's location" and cannot be
 * edited (§1615), so the panel never opens this for one.
 *
 * All six spec actions are listed. Jump to Place and Jump to Space are shown
 * DISABLED with the reason: they select from Places/Spaces, whole subsystems
 * this editor hasn't built. Listing them disabled keeps the gap visible rather
 * than quietly shipping five of six.
 */

const KINDS: FlagActionKind[] = ["jumpPage", "jumpPlace", "jumpSpace", "snapshot", "hyperlink", "openFile"];

interface Props {
  flag: FlagView | null;
  /** Heading for the dialog ("Flag Action" or "Link Action"). */
  dialogTitle?: string;
  /** Pages in the document, for the Jump to Page bound. */
  pageCount: number;
  /** A rectangle just dragged with Get Rectangle, awaiting this dialog. */
  pickedRect: { page: number; rect: FlagRect } | null;
  /** Arm the snapshot-region tool: the dialog closes, the user drags, and the
   *  app reopens it with `pickedRect` set. */
  onGetRectangle: () => void;
  onClose: () => void;
  onApply: (a: FlagAction) => void;
}

export function FlagActionDialog({ flag, dialogTitle, pageCount, pickedRect, onGetRectangle, onClose, onApply }: Props) {
  const tr = useT();
  const heading = dialogTitle ?? tr("dlg.flagAction.title");
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [kind, setKind] = useState<FlagActionKind>("jumpPage");
  const [page, setPage] = useState("1");
  const [zoom, setZoom] = useState<NonNullable<FlagAction["zoom"]>>("inherit");
  const [url, setUrl] = useState("");
  const [path, setPath] = useState("");
  const [rect, setRect] = useState<{ page: number; rect: FlagRect } | null>(null);
  const [place, setPlace] = useState("");
  const [space, setSpace] = useState("");
  // Places are named anchors from the Links panel; an action stores the NAME
  // (§1725), so the dropdown is over names.
  const places = useLinksStore((s) => s.ofDoc(useDocumentsStore.getState().activeDocId).places);
  const spaces = useSpacesStore((s) => s.ofDoc(useDocumentsStore.getState().activeDocId).spaces);

  useEffect(() => {
    if (!flag) return;
    const a = flag.action;
    setKind(a.kind === "location" ? "jumpPage" : a.kind);
    setPage(String((a.page ?? flag.page) + 1));
    setZoom(a.zoom ?? "inherit");
    setUrl(a.url ?? "");
    setPath(a.path ?? "");
    setRect(a.rect ? { page: a.page ?? flag.page, rect: a.rect } : null);
    setPlace(a.place ?? "");
    setSpace(a.space ?? "");
  }, [flag]);

  // A rectangle dragged via Get Rectangle arrives after the dialog reopens.
  useEffect(() => {
    if (pickedRect) {
      setKind("snapshot");
      setRect(pickedRect);
    }
  }, [pickedRect]);

  useModalEscape(!!flag, onClose, { capture: true });

  useEffect(() => {
    if (!flag) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [flag]);

  if (!flag) return null;

  const pageNum = Math.min(Math.max(1, Math.floor(Number(page) || 1)), Math.max(1, pageCount));
  const deferred = FLAG_ACTION_DEFERRED[kind];
  const valid =
    !deferred &&
    (kind === "jumpPage" ||
      (kind === "jumpPlace" && !!place) ||
      (kind === "jumpSpace" && !!space) ||
      (kind === "snapshot" && !!rect) ||
      (kind === "hyperlink" && url.trim().length > 0) ||
      (kind === "openFile" && path.trim().length > 0));

  const submit = () => {
    if (!valid) return;
    const a: FlagAction = { kind };
    if (kind === "jumpPage") {
      a.page = pageNum - 1;
      a.zoom = zoom;
    } else if (kind === "snapshot" && rect) {
      a.page = rect.page;
      a.rect = rect.rect;
    } else if (kind === "jumpPlace") {
      a.place = place;
    } else if (kind === "jumpSpace") {
      a.space = space;
    } else if (kind === "hyperlink") {
      a.url = url.trim();
    } else if (kind === "openFile") {
      a.path = path.trim();
    }
    onApply(a);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{heading}</strong>
          <span className="hint">{flag.title}</span>
        </header>
        <div className="modal-body">
          <label className="frow">
            <span>Action</span>
            <Select<FlagActionKind>
              value={kind}
              ariaLabel="Action"
              onChange={(v) => setKind(v)}
              options={KINDS.map((k) => ({
                value: k,
                disabled: !!FLAG_ACTION_DEFERRED[k],
                label: `${FLAG_ACTION_LABELS[k]}${FLAG_ACTION_DEFERRED[k] ? " — not available" : ""}`,
              }))}
            />
          </label>

          {deferred && <p className="hint">{deferred}</p>}

          {kind === "jumpPage" && (
            <>
              <label className="frow">
                <span>Page</span>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, pageCount)}
                  value={page}
                  onChange={(e) => setPage(e.target.value)}
                />
              </label>
              <label className="frow">
                <span>Scale</span>
                <Select<typeof zoom>
                  value={zoom}
                  ariaLabel="Scale"
                  onChange={(v) => setZoom(v)}
                  options={[
                    { value: "inherit", label: "Inherit Zoom" },
                    { value: "fitPage", label: "Fit Page" },
                    { value: "actualSize", label: "Actual Size" },
                    { value: "fitWidth", label: "Fit Width" },
                  ]}
                />
              </label>
              <p className="hint">Jumps to the target page within this document.</p>
            </>
          )}

          {kind === "jumpPlace" && (
            <>
              <label className="frow">
                <span>Place</span>
                <Select
                  value={place}
                  ariaLabel="Place"
                  disabled={!places.length}
                  onChange={(v) => setPlace(v)}
                  options={[
                    { value: "", label: places.length ? "Choose a Place…" : "No Places defined" },
                    ...places.map((p) => ({ value: p.name, label: p.name })),
                  ]}
                />
              </label>
              <p className="hint">
                {places.length
                  ? "Stored by NAME — moving the Place keeps this working, renaming it breaks it."
                  : "Define Places in the Links panel first."}
              </p>
            </>
          )}

          {kind === "jumpSpace" && (
            <>
              <label className="frow">
                <span>Space</span>
                <Select
                  value={space}
                  ariaLabel="Space"
                  disabled={!spaces.length}
                  onChange={(v) => setSpace(v)}
                  options={[
                    { value: "", label: spaces.length ? "Choose a Space…" : "No Spaces defined" },
                    ...spaces.map((s) => ({ value: s.name, label: s.name })),
                  ]}
                />
              </label>
              <p className="hint">
                {spaces.length
                  ? "If that Space is deleted this becomes a Snapshot View of its area, rather than breaking."
                  : "Draw Spaces in the Spaces panel first."}
              </p>
            </>
          )}

          {kind === "snapshot" && (
            <>
              <div className="frow">
                <span>Rectangle</span>
                <button className="tool" onClick={onGetRectangle}>
                  Get Rectangle…
                </button>
              </div>
              <p className="hint">
                {rect
                  ? `Set on page ${rect.page + 1} — ${Math.round(rect.rect.maxX - rect.rect.minX)} × ${Math.round(
                      rect.rect.maxY - rect.rect.minY,
                    )} pt.`
                  : "Choose Get Rectangle, then drag the area on the sheet to zoom to."}
              </p>
            </>
          )}

          {kind === "hyperlink" && (
            <label className="frow">
              <span>Hyperlink</span>
              <input
                type="text"
                placeholder="https://…"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && submit()}
              />
            </label>
          )}

          {kind === "openFile" && (
            <>
              <label className="frow">
                <span>Open File</span>
                <input
                  type="text"
                  placeholder="/path/to/sheet.pdf"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && submit()}
                />
              </label>
              <p className="hint">
                Opens a PDF in this editor. Relative-path storage isn't implemented — the full path is
                saved.
              </p>
            </>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          <button className="btn" onClick={submit} disabled={!valid}>OK</button>
        </footer>
      </div>
    </div>
  );
}
