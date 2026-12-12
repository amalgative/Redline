import { useEffect, useRef, useState } from "react";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { history } from "../../engine/commands/history";
import { AddMarkupsCommand } from "../../engine/commands/markupCommands";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { newId, type Markup } from "../../engine/scene/markup";
import {
  DEFAULT_SEARCH_OPTIONS,
  runSearch,
  type SearchHit,
  type SearchRun,
} from "../../engine/search/textSearch";
import { boxFromHitRect, redactionFields } from "../../engine/redaction/redactionMark";
import { currentAuthor } from "../../state/authorStore";

/**
 * Search and Redact — find a term, STEP THROUGH the hits, mark the ones you
 * mean, and let the existing Apply do the destroying.
 *
 * ## ⚠⚠ WHY IT STEPS INSTEAD OF OFFERING A "REDACT EVERYTHING" BUTTON
 *
 * Redaction is the one action in this product that cannot be undone — the panel
 * beside this says so permanently, and `applyRedactions` rewrites the file. A
 * search for "Smith" matches the client you meant AND the engineer who signed
 * the drawing, and a bulk redact would take both with one click and no way back.
 * ▶ So the default gesture is: reveal a hit on the sheet, look at it, mark it.
 * "Redact all" is offered too — with forty hits already reviewed, refusing to
 * bulk-apply is just obstruction — but it is the second button, not the first.
 *
 * ⚠⚠ **Marking is NOT destroying, and this deliberately stops short of Apply.**
 * Everything here produces ordinary redaction marks in the same queue the two
 * drawing gestures fill; they are reviewable, deletable and undoable, and the
 * one existing confirmation still stands between them and the file. A "search
 * and purge" that skipped that step would be the most dangerous button in the
 * application.
 *
 * ⚠ PAGE TEXT ONLY. `searchMarkups` is off: a markup's text is not in the
 * content stream, so "redacting" it is a different operation (delete the markup)
 * and Apply would report content removed from a place it never existed.
 */
export function SearchRedact({ activeDocId }: { activeDocId: string | null }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [idx, setIdx] = useState(0);
  const [searching, setSearching] = useState(false);
  const [ran, setRan] = useState(false);
  /** Hit ids already marked, so stepping shows progress and Redact All skips them. */
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const runRef = useRef<SearchRun | null>(null);

  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined) ?? EMPTY_SCENE);
  const pageCount = useDocumentsStore(
    (s) => s.documents.find((d) => d.id === activeDocId)?.pageCount ?? 0,
  );

  // ⚠ A run outlives this component if the panel is closed mid-search; cancel it
  // rather than leave it appending hits into a dead setState.
  useEffect(() => () => runRef.current?.cancel(), []);

  // ⚠ A different document invalidates every hit — the rects are that document's
  // geometry. Keeping them would offer to redact page 3 of a file nobody opened.
  useEffect(() => {
    runRef.current?.cancel();
    setHits([]);
    setIdx(0);
    setMarked(new Set());
    setRan(false);
  }, [activeDocId]);

  const reveal = (h: SearchHit) => {
    useDocumentsStore.getState().setActiveDoc(h.docId);
    revealOnPage({ docId: h.docId, page: h.page, rect: h.bounds, mode: "center" });
  };

  const find = () => {
    if (!activeDocId || !query.trim() || pageCount <= 0) return;
    runRef.current?.cancel();
    setHits([]);
    setIdx(0);
    setMarked(new Set());
    setSearching(true);
    setRan(false);
    const targets = [{ docId: activeDocId, pages: Array.from({ length: pageCount }, (_, i) => i) }];
    const opts = { ...DEFAULT_SEARCH_OPTIONS, searchPages: true, searchMarkups: false };
    let first = true;
    runRef.current = runSearch(query, opts, targets, {
      onHits: (hs) => {
        // ⚠ `source === "page"` only, belt and braces with `searchMarkups: false`.
        const page = hs.filter((h) => h.source === "page" && h.rects.length > 0);
        if (!page.length) return;
        setHits((prev) => [...prev, ...page]);
        // Reveal the first hit as soon as one exists, so the panel is useful
        // before the whole document has been scanned.
        if (first) {
          first = false;
          reveal(page[0]);
        }
      },
      onProgress: () => {},
      onDone: () => {
        setSearching(false);
        setRan(true);
      },
    });
  };

  const go = (next: number) => {
    if (!hits.length) return;
    const i = ((next % hits.length) + hits.length) % hits.length;
    setIdx(i);
    reveal(hits[i]);
  };

  /**
   * Mark `list` and remember them.
   *
   * ⚠ ONE undoable step for the whole call, so "Redact all" is one Undo rather
   * than forty — and a single Add is still its own step.
   * ⚠⚠ A hit straddling two text runs reports SEVERAL rects; each becomes its own
   * box. Merging them into a bounding rect would cover the gap between columns,
   * and Apply deletes what a mark covers.
   */
  const mark = (list: SearchHit[], label: string) => {
    if (!activeDocId || !list.length) return;
    const author = currentAuthor();
    const marks: Markup[] = [];
    for (const h of list) {
      for (const r of h.rects) {
        const box = boxFromHitRect(h.page, r);
        if (!box) continue;
        marks.push({
          id: newId(),
          layerId: scene.activeLayerId,
          author,
          createdAt: Date.now(),
          ...redactionFields(box),
        } as Markup);
      }
    }
    if (!marks.length) return;
    history.execute(new AddMarkupsCommand(activeDocId, marks, label));
    setMarked((prev) => {
      const next = new Set(prev);
      for (const h of list) next.add(h.id);
      return next;
    });
  };

  const current = hits[idx];
  const unmarked = hits.filter((h) => !marked.has(h.id));

  const addCurrent = () => {
    if (!current) return;
    mark([current], "Search and redact");
    // Step to the next hit that is not yet marked — the review keeps moving.
    const from = idx + 1;
    const nextI = hits.findIndex((h, i) => i >= from && !marked.has(h.id) && h.id !== current.id);
    if (nextI >= 0) go(nextI);
  };

  return (
    <div className="pnl-section">
      <div className="pnl-toolbar">
        <input
          type="text"
          aria-label="Text to search for and redact"
          placeholder="Find text to redact…"
          value={query}
          disabled={!activeDocId}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") find();
          }}
        />
        <button
          className="tool"
          onClick={find}
          disabled={!activeDocId || !query.trim() || searching}
          title="Find every occurrence in this document — nothing is marked yet"
        >
          {searching ? "Searching…" : "Find"}
        </button>
      </div>

      {ran && hits.length === 0 && (
        <p className="pnl-note">
          No matches for “{query}”. ⚠ A scanned page has no text layer until it is OCR’d, so
          a term can be visible on the sheet and still not be findable here.
        </p>
      )}

      {hits.length > 0 && (
        <>
          <div className="pnl-toolbar">
            <button className="tool" onClick={() => go(idx - 1)} aria-label="Previous match">
              ‹
            </button>
            <span className="pnl-count" aria-live="polite">
              {idx + 1} of {hits.length}
              {searching ? "…" : ""}
            </span>
            <button className="tool" onClick={() => go(idx + 1)} aria-label="Next match">
              ›
            </button>
          </div>
          {current && (
            <p className="pnl-note">
              Page {current.page + 1}: …{current.snippet}…
              {marked.has(current.id) ? " — marked" : ""}
            </p>
          )}
          <div className="pnl-toolbar">
            <button
              className="tool"
              onClick={addCurrent}
              disabled={!current || marked.has(current.id)}
              title="Mark THIS match for redaction — Apply Redactions is what removes it"
            >
              Add Redaction
            </button>
            {/* ⚠ Says how many, and says "remaining": with some already marked,
                "Redact all" would otherwise read as if it were about to double up. */}
            <button
              className="tool"
              onClick={() => mark(unmarked, "Search and redact (all)")}
              disabled={unmarked.length === 0}
              title="Mark every remaining match — still only marks; Apply is what removes them"
            >
              Redact all {unmarked.length} remaining
            </button>
          </div>
        </>
      )}
    </div>
  );
}
