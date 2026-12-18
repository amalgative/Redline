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
  searchRegex,
  type SearchHit,
  type SearchRun,
} from "../../engine/search/textSearch";
import { boxFromHitRect, redactionFields } from "../../engine/redaction/redactionMark";
import { currentAuthor } from "../../state/authorStore";
import {
  REDACT_PATTERN_PRESETS,
  loadCustomRedactPresets,
  saveCustomRedactPresets,
  type RedactPatternPreset,
} from "../../engine/redaction/redactPresets";
import { Select } from "../common/Select";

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
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWords, setWholeWords] = useState(false);
  const [regex, setRegex] = useState(false);
  const [regexError, setRegexError] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [idx, setIdx] = useState(0);
  const [searching, setSearching] = useState(false);
  const [ran, setRan] = useState(false);
  /** Hit ids already marked, so stepping shows progress and bulk mark skips them. */
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  /** Hit ids checked for batch marking (every incoming hit defaults to checked). */
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [customPresets, setCustomPresets] = useState<RedactPatternPreset[]>(() => loadCustomRedactPresets());
  const runRef = useRef<SearchRun | null>(null);

  const presetOptions = [
    { value: "", label: "Pattern preset…" },
    ...REDACT_PATTERN_PRESETS.map((p) => ({ value: p.pattern, label: p.label })),
    ...customPresets.map((p) => ({ value: p.pattern, label: `${p.label} ★` })),
  ];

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
    setChecked(new Set());
    setRegexError(null);
    setRan(false);
  }, [activeDocId]);

  const reveal = (h: SearchHit) => {
    useDocumentsStore.getState().setActiveDoc(h.docId);
    revealOnPage({ docId: h.docId, page: h.page, rect: h.bounds, mode: "center" });
  };

  const findWith = (q = query, useRegex = regex) => {
    if (!activeDocId || !q.trim() || pageCount <= 0) return;
    const opts = {
      ...DEFAULT_SEARCH_OPTIONS,
      searchPages: true,
      searchMarkups: false,
      caseSensitive,
      wholeWords,
      regex: useRegex,
    };
    if (useRegex && !searchRegex(q, opts)) {
      setRegexError("Invalid regular expression.");
      return;
    }
    setRegexError(null);
    runRef.current?.cancel();
    setHits([]);
    setIdx(0);
    setMarked(new Set());
    setChecked(new Set());
    setSearching(true);
    setRan(false);
    const targets = [{ docId: activeDocId, pages: Array.from({ length: pageCount }, (_, i) => i) }];
    let first = true;
    runRef.current = runSearch(q, opts, targets, {
      onHits: (hs) => {
        // ⚠ `source === "page"` only, belt and braces with `searchMarkups: false`.
        const page = hs.filter((h) => h.source === "page" && h.rects.length > 0);
        if (!page.length) return;
        setHits((prev) => [...prev, ...page]);
        setChecked((prev) => {
          const next = new Set(prev);
          for (const h of page) next.add(h.id);
          return next;
        });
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

  const find = () => findWith();

  const go = (next: number) => {
    if (!hits.length) return;
    const i = ((next % hits.length) + hits.length) % hits.length;
    setIdx(i);
    reveal(hits[i]);
  };

  const toggleChecked = (id: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /**
   * Mark `list` and remember them.
   *
   * ⚠ ONE undoable step for the whole call, so "Mark checked" is one Undo rather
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
  const checkedUnmarked = unmarked.filter((h) => checked.has(h.id));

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
          placeholder={regex ? "Find pattern (regex)…" : "Find text to redact…"}
          value={query}
          disabled={!activeDocId}
          onChange={(e) => {
            setQuery(e.target.value);
            if (regexError) setRegexError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") find();
          }}
        />
        {query && (
          <button
            className="tool"
            onClick={() => {
              runRef.current?.cancel();
              setQuery("");
              setHits([]);
              setIdx(0);
              setMarked(new Set());
              setChecked(new Set());
              setRegexError(null);
              setRan(false);
            }}
            aria-label="Clear search"
            title="Clear"
          >
            ×
          </button>
        )}
        <button
          className="tool"
          onClick={find}
          disabled={!activeDocId || !query.trim() || searching}
          title="Find occurrences in this document"
        >
          {searching ? "Searching…" : "Find"}
        </button>
      </div>

      <div className="pnl-btnrow" style={{ flexWrap: "wrap", alignItems: "center", marginTop: 4 }}>
        <label className="pnl-check">
          <input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} />
          Case
        </label>
        <label className="pnl-check">
          <input type="checkbox" checked={wholeWords} onChange={(e) => setWholeWords(e.target.checked)} />
          Word
        </label>
        <label className="pnl-check">
          <input
            type="checkbox"
            checked={regex}
            onChange={(e) => {
              setRegex(e.target.checked);
              setRegexError(null);
            }}
          />
          Regex
        </label>
        <Select<string>
          value=""
          ariaLabel="PII pattern presets"
          options={presetOptions}
          onChange={(v) => {
            if (!v) return;
            setQuery(v);
            setRegex(true);
            setRegexError(null);
            if (activeDocId && pageCount > 0) findWith(v, true);
          }}
        />
        {query.trim() && (
          <button
            type="button"
            className="tool"
            data-testid="redact-save-preset"
            title="Save current pattern as a reusable redaction preset"
            onClick={() => {
              const pat = query.trim();
              if (!pat || presetOptions.some((o) => o.value === pat)) return;
              const next: RedactPatternPreset[] = [
                ...customPresets,
                { id: `custom-${Date.now().toString(36)}`, label: pat.slice(0, 20), pattern: pat },
              ];
              setCustomPresets(next);
              saveCustomRedactPresets(next);
            }}
          >
            Save Preset
          </button>
        )}
      </div>

      {regexError && <p className="pnl-note err">{regexError}</p>}

      {ran && hits.length === 0 && (
        <p className="pnl-note">
          No matches found. Scanned pages require OCR first.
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
            {unmarked.length > 1 && (
              <>
                <span style={{ flex: 1 }} />
                <button
                  type="button"
                  className="tool"
                  onClick={() => setChecked(new Set(hits.map((h) => h.id)))}
                  title="Check all hits"
                >
                  All
                </button>
                <button
                  type="button"
                  className="tool"
                  onClick={() => setChecked(new Set())}
                  title="Uncheck all hits"
                >
                  None
                </button>
              </>
            )}
          </div>
          <ul className="pnl-list" role="list" style={{ maxHeight: 200, overflowY: "auto" }}>
            {hits.map((h, i) => {
              const isMarked = marked.has(h.id);
              const isCur = i === idx;
              return (
                <li
                  key={h.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    fontWeight: isCur ? 600 : undefined,
                  }}
                >
                  <input
                    type="checkbox"
                    aria-label={`Select match on page ${h.page + 1}: ${h.match}`}
                    checked={isMarked ? false : checked.has(h.id)}
                    disabled={isMarked}
                    onChange={() => toggleChecked(h.id)}
                  />
                  <button
                    type="button"
                    className="pnl-linkbtn"
                    style={{ textAlign: "left", flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}
                    onClick={() => go(i)}
                    title={`Page ${h.page + 1}: ${h.snippet}`}
                  >
                    p. {h.page + 1}: {h.snippet}
                  </button>
                  {isMarked && <span className="hint" title="Marked for redaction">✓</span>}
                </li>
              );
            })}
          </ul>
          <div className="pnl-toolbar">
            <button
              className="tool"
              onClick={addCurrent}
              disabled={!current || marked.has(current.id)}
              title="Mark this match for redaction (Apply removes it)"
            >
              Mark
            </button>
            <button
              className="tool"
              onClick={() => mark(checkedUnmarked, "Search and redact (checked)")}
              disabled={checkedUnmarked.length === 0}
              title="Mark checked matches for redaction (Apply removes them)"
            >
              Mark checked ({checkedUnmarked.length})
            </button>
          </div>
        </>
      )}
    </div>
  );
}
