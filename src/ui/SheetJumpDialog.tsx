import { useEffect, useMemo, useReducer, useState } from "react";
import { currentOutline } from "../engine/bookmarks/outlineState";
import { docRegistry, ensurePageLabels } from "../engine/documents/registry";
import { buildSheetJumpIndex, filterSheetJump } from "../engine/documents/sheetJump";
import { bus } from "../ipc/bus";
import { useDocumentsStore } from "../state/documentsStore";
import { resolvePageLabel, usePageModelStore } from "../state/pageModelStore";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function SheetJumpDialog({ open, onClose }: Props) {
  useModalEscape(open, onClose);
  const t = useT();
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const doc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId) ?? null);
  const setCurrentPage = useDocumentsStore((s) => s.setCurrentPage);
  const pageModel = usePageModelStore((s) => s.modelOf(activeDocId));
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [, bump] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!open || !activeDocId) return;
    setQuery("");
    setCursor(doc ? doc.currentPage : 0);
    void ensurePageLabels(activeDocId).then(() => bump());
    void currentOutline(activeDocId).then(() => bump()).catch(() => {});
  }, [open, activeDocId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const off1 = bus.on("pages:changed", (e) => {
      if (e.docId === activeDocId) bump();
    });
    const off2 = bus.on("bookmarks:changed", (e) => {
      if (e.docId === activeDocId) bump();
    });
    const off3 = bus.on("document:bytesChanged", (e) => {
      if (e.docId === activeDocId) bump();
    });
    return () => {
      off1();
      off2();
      off3();
    };
  }, [activeDocId]);

  const entries = useMemo(() => {
    if (!doc) return [];
    const rt = docRegistry.get(doc.id);
    return buildSheetJumpIndex(
      doc.pageCount,
      (i) => resolvePageLabel(doc.id, i, rt?.pageLabels),
      rt?.outline,
    );
  }, [doc, pageModel]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => filterSheetJump(entries, query), [entries, query]);
  const safeCursor = Math.min(Math.max(0, cursor), Math.max(0, filtered.length - 1));

  useEffect(() => {
    if (query.trim()) setCursor(0);
  }, [query]);

  if (!open || !doc) return null;

  const commit = (pageIndex: number) => {
    setCurrentPage(doc.id, pageIndex);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal sjump-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("jump.title")}
        data-testid="sheet-jump-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sjump-head">
          <input
            type="text"
            className="sjump-input"
            data-testid="sheet-jump-input"
            autoFocus
            value={query}
            placeholder={t("jump.placeholder")}
            aria-label={t("jump.placeholder")}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setCursor((c) => Math.min(filtered.length - 1, c + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setCursor((c) => Math.max(0, c - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                const hit = filtered[safeCursor];
                if (hit) commit(hit.pageIndex);
              }
            }}
          />
        </div>
        <div className="sjump-list" role="listbox">
          {filtered.length === 0 ? (
            <p className="hint" style={{ padding: "8px 12px" }}>
              {t("jump.empty")}
            </p>
          ) : (
            filtered.slice(0, 100).map((item, idx) => (
              <button
                key={item.pageIndex}
                type="button"
                role="option"
                aria-selected={idx === safeCursor}
                className={`sjump-row${idx === safeCursor ? " active" : ""}`}
                data-testid="sheet-jump-row"
                onClick={() => commit(item.pageIndex)}
              >
                <span className="sjump-label">{item.label}</span>
                <span className="sjump-meta">
                  {item.bookmarks.length > 0
                    ? `${item.bookmarks[0]} · p.${item.pageNumber}`
                    : `p.${item.pageNumber}`}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
