import { useEffect, useState } from "react";
import { moveInList, type CombineOptions } from "../engine/documents/combine";
import { useModalEscape } from "./useModalEscape";

/**
 * File ▸ Combine — the stapler (`Feature_list.md:438`, `:758`).
 *
 * ⚠⚠ **THE ORDER IS THE FEATURE, NOT A DETAIL.** `Feature_list.md:1188` lists
 * *"rearrange the file order"* first, and the engine takes the sources exactly as
 * given for that reason. A dialog that only counted the files — which is what
 * `BatchDialog` does, correctly, because order is meaningless there — would make
 * the one thing this operation is for unreachable.
 *
 * ⚠ **The destination is asked for BEFORE the work**, in the caller. `App.tsx`
 * states the rule for every batch here: *"cancelling must cost nothing, and
 * asking after a long run would strand the results."*
 *
 * ⚠ Inline styles only where no class exists. `ui/classNames.test.ts` requires
 * every rendered class to resolve to a rule, and it exists because a dialog once
 * shipped with EIGHT invented names and rendered unstyled.
 */

interface Props {
  open: boolean;
  /** Paths chosen so far. ⚠ The DIALOG owns their order once it is open. */
  files: readonly string[];
  busy?: boolean;
  error?: string | null;
  /** Opens the app's own multi-file chooser; resolves to what was picked. */
  onPickFiles: () => Promise<string[]>;
  onClose: () => void;
  onCombine: (files: string[], options: CombineOptions) => void;
}

const baseName = (p: string): string => p.split(/[\\/]/).pop() || p;

export function CombineDialog({ open, files, busy, error, onPickFiles, onClose, onCombine }: Props) {
  const [list, setList] = useState<string[]>([]);
  const [bookmarks, setBookmarks] = useState(true);
  const [attachments, setAttachments] = useState(true);
  const [layers, setLayers] = useState(true);

  /* ⚠ Seeded when the dialog OPENS, not on every render: the user's arrangement
     must survive a re-render caused by anything else on the page. */
  useEffect(() => {
    if (open) setList([...files]);
  }, [open, files]);

  useModalEscape(open && !busy, onClose);

  if (!open) return null;

  /* ⚠ The rule lives in the engine (`moveInList`) because rearranging IS the
     operation. ⚠ The reason first given — "`pickDocuments()` returns [] in a
     browser build, so no probe can get a row into this list" — stopped being true
     on 2026-09-14: a browser picks PDFs now (`ipc/browserFiles.ts`). The engine is
     still the right home; the probe can reach the list too. */
  const move = (i: number, by: -1 | 1) => setList(moveInList(list, i, by));

  const add = () => {
    void onPickFiles().then((picked) => {
      /* ⚠ APPENDED, and duplicates are kept. Combining the same file twice is a
         real thing to want (a cover sheet at both ends), so silently
         de-duplicating would refuse a legitimate arrangement. */
      if (picked.length) setList((cur) => [...cur, ...picked]);
    });
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Combine PDFs" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>Combine PDFs</strong>
        </header>
        <div className="modal-body">
          <label className="frow">
            <span>Files</span>
            <button className="tool" onClick={add} disabled={busy}>Add PDFs…</button>
          </label>

          {list.length === 0 ? (
            <p className="hint">No files chosen yet. They are combined in the order shown here.</p>
          ) : (
            <ol style={{ margin: "6px 0", padding: 0, listStyle: "none", maxHeight: 220, overflowY: "auto" }}>
              {list.map((path, i) => (
                <li key={`${path}:${i}`} className="frow" title={path}>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {i + 1}. {baseName(path)}
                  </span>
                  <span style={{ display: "flex", gap: 4 }}>
                    <button className="tool" aria-label={`Move ${baseName(path)} up`}
                      disabled={busy || i === 0} onClick={() => move(i, -1)}>↑</button>
                    <button className="tool" aria-label={`Move ${baseName(path)} down`}
                      disabled={busy || i === list.length - 1} onClick={() => move(i, 1)}>↓</button>
                    <button className="tool" aria-label={`Remove ${baseName(path)}`}
                      disabled={busy} onClick={() => setList(list.filter((_, k) => k !== i))}>✕</button>
                  </span>
                </li>
              ))}
            </ol>
          )}

          <label className="frow"><span>Include bookmarks</span>
            <input type="checkbox" checked={bookmarks} disabled={busy}
              onChange={(e) => setBookmarks(e.target.checked)} /></label>
          <label className="frow"><span>Include attachments</span>
            <input type="checkbox" checked={attachments} disabled={busy}
              onChange={(e) => setAttachments(e.target.checked)} /></label>
          <label className="frow"><span>Merge layers</span>
            <input type="checkbox" checked={layers} disabled={busy}
              onChange={(e) => setLayers(e.target.checked)} /></label>
          <p className="hint">
            {/* ⚠ Says what MERGE LAYERS actually does. Two files that both have a
                layer called "Existing" keep two separate layers — merging them by
                NAME would silently unify layers that mean different things, and
                nothing afterwards would show that it had happened. */}
            Bookmarks adds one per file. Layers from every file stay switchable; two files with a
            layer of the same name keep both, because a shared name does not make them the same
            layer. Form fields are always kept.
          </p>
          {/* ⚠ `.error` rather than `.hint` with an inline colour: `.hint` declares
              its own colour, and overriding it inline is the dead-declaration
              defect `ui/inlineOverridesClass.test.ts` exists to catch — which it
              did, on this line, the first time this dialog ran. */}
          {error && <p className="error">{error}</p>}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose} disabled={busy}>Cancel</button>
          <button
            className="btn"
            disabled={busy || list.length === 0}
            title={busy ? "Combining PDFs…" : list.length === 0 ? "Add at least one PDF first" : undefined}
            onClick={() => onCombine(list, { bookmarks, attachments, layers })}
          >
            {busy ? "Combining…" : `Combine ${list.length || ""}`.trim()}
          </button>
        </footer>
      </div>
    </div>
  );
}
