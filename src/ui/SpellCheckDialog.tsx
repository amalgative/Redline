import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { useModalEscape } from "./useModalEscape";
import { checkSpelling, shiftAfterEdit, type Misspelling, type SpellTarget } from "../engine/spell/check";
import { loadDictionary, setUserWords } from "../engine/spell/dictionary";
import { suggest } from "../engine/spell/suggest";

/**
 * §356 / §358 — **Check Spelling**, as a walker: one mistake at a time, with
 * Ignore, Ignore All, Add to Dictionary and Change.
 *
 * ⚠ The shape is the owner's call (2026-08-26): Acrobat's and Revu's users
 * expect a menu item that walks them through, not a report they have to
 * reconcile by hand.
 *
 * ⚠⚠ **§360 is not here and is not an oversight.** Spell-checking the PDF's own
 * page content was decided against — its results are bounded by content-layer
 * extraction quality nothing has measured. `engine/spell/check.ts` carries the
 * reasoning and `sourceHygiene`'s UNBUILT registry carries the claim.
 */
interface Props {
  open: boolean;
  /**
   * Recomputed each time the dialog opens — see the effect below.
   *
   * ⚠ Async because form fields are read by `scanFormFields`, which walks the
   * document's annotations per page.
   */
  collect: () => Promise<SpellTarget[]>;
  onClose: () => void;
  /** Reveal the thing carrying this mistake. */
  onNavigate: (ownerId: string) => void;
  /** Replace `[start,end)` of the owner's text. Returns false if it could not. */
  onChange: (ownerId: string, start: number, end: number, replacement: string) => boolean;
  /** Persist a word the user accepts, so the next run does not ask again. */
  onAddWord: (word: string) => void;
  /**
   * Write corrected FORM FIELD values — all of them, once.
   *
   * ⚠⚠ **Field corrections BATCH; markup corrections do not, and the asymmetry
   * is not an inconsistency.** A markup edit is one undoable
   * `ModifyMarkupsCommand`. A field write goes through `setFieldValues`, which
   * **rewrites the document's bytes and reloads the renderer** — doing that per
   * word, inside a walker, would reload the document under the user between one
   * mistake and the next, and invalidate the very scan driving the list.
   *
   * ⚠ Returns a message to show, or null. Every outcome is reported: a form
   * fill that quietly skipped a field looks exactly like one that worked.
   */
  onApplyFields: (values: Record<string, string>) => Promise<string | null>;
  /** Words the user has already added. */
  userWords: readonly string[];
}

export function SpellCheckDialog({ open, collect, onClose, onNavigate, onChange, onAddWord, onApplyFields, userWords }: Props) {
  const tr = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [hits, setHits] = useState<Misspelling[]>([]);
  const [index, setIndex] = useState(0);
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const [replacement, setReplacement] = useState("");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [scanned, setScanned] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  /**
   * Current text per target, and the field ones that changed.
   *
   * ⚠ The dialog holds the text because a second correction in the same field
   * must splice into the FIRST correction's result, not into the original. A
   * `Record<name, text>` accumulated this way is also exactly what
   * `setFieldValues` wants at the end.
   */
  const [textOf, setTextOf] = useState<Record<string, string>>({});
  const [pendingFields, setPendingFields] = useState<Record<string, string>>({});

  /**
   * Run the check each time the dialog OPENS.
   *
   * ⚠⚠ **Not `useState(...)` and not a one-shot mount effect.** This dialog
   * stays mounted with `open` toggling, so a check run at first mount would
   * report the document as it was when the app started — every later markup
   * invisible, and the panel confidently reporting "no mistakes". `PrintDialog`
   * and `ExportFormatDialog` both carry this same fix and its scar: the second
   * one was written with the bug hours after the first was fixed for it.
   */
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setBusy(true);
    setIgnored(new Set());
    setIndex(0);
    setNote(null);
    setPendingFields({});
    void (async () => {
      setUserWords(userWords);
      const targets = await collect();
      if (cancelled) return;
      setScanned(targets.length);
      setTextOf(Object.fromEntries(targets.map((t) => [t.id, t.text])));
      const found = await checkSpelling(targets);
      if (cancelled) return;
      setHits(found);
      setBusy(false);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /**
   * ⚠ Ignored words are filtered at RENDER time rather than spliced out of
   * `hits`. Splicing would shift every later index under the cursor, so
   * "Ignore All" on a common word would skip past unrelated mistakes — the
   * kind of off-by-N a user reads as the tool losing their place.
   */
  const live = useMemo(() => hits.filter((h) => !ignored.has(h.text.toLowerCase())), [hits, ignored]);
  const current = live[index] ?? null;

  useEffect(() => {
    if (!current) {
      setSuggestions([]);
      setReplacement("");
      return;
    }
    let cancelled = false;
    void loadDictionary().then((d) => {
      if (cancelled) return;
      const s = suggest(current.text, d);
      setSuggestions(s);
      setReplacement(s[0] ?? current.text);
    });
    onNavigate(current.ownerId);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.ownerId, current?.start, current?.text]);

  const advance = useCallback(() => setIndex((i) => i + 1), []);

  /** `field:<name>` targets are written in one batch when the dialog closes. */
  const isField = (ownerId: string) => ownerId.startsWith("field:");

  const applyChange = () => {
    if (!current || !replacement.trim()) return;

    const before = textOf[current.ownerId] ?? "";
    const next = before.slice(0, current.start) + replacement + before.slice(current.end);

    if (isField(current.ownerId)) {
      // ⚠ Queued, not written. See `onApplyFields` for why a field write cannot
      // fire per word.
      const name = current.ownerId.slice("field:".length);
      setPendingFields((prev) => ({ ...prev, [name]: next }));
      setTextOf((prev) => ({ ...prev, [current.ownerId]: next }));
    } else {
      const ok = onChange(current.ownerId, current.start, current.end, replacement);
      if (!ok) return;
      setTextOf((prev) => ({ ...prev, [current.ownerId]: next }));
    }
    /**
     * ⚠⚠ **The edit moves every later offset in the SAME text.** Replacing
     * `thicknes` (8) with `thickness` (9) shifts everything after it by one, so
     * a later mistake in the same note would be corrected one character off —
     * silently, producing a new misspelling while fixing one. Shift the rest of
     * this owner's hits by the delta rather than re-running the whole check,
     * which would lose the user's place.
     */
    setHits((prev) => shiftAfterEdit(prev, current, replacement));
    advance();
  };

  const applyChangeAll = () => {
    if (!current || !replacement.trim()) return;
    const word = current.text.toLowerCase();
    // Apply backwards per owner so offsets remain valid across multiple hits in the same string.
    const matches = hits
      .filter((h) => h.text.toLowerCase() === word)
      .sort((a, b) => (a.ownerId === b.ownerId ? b.start - a.start : 0));
    const nextTexts = { ...textOf };
    const nextPending = { ...pendingFields };
    for (const h of matches) {
      const curText = nextTexts[h.ownerId] ?? "";
      const replaced = curText.slice(0, h.start) + replacement + curText.slice(h.end);
      if (isField(h.ownerId)) {
        const name = h.ownerId.slice("field:".length);
        nextTexts[h.ownerId] = replaced;
        nextPending[name] = replaced;
      } else if (onChange(h.ownerId, h.start, h.end, replacement)) {
        nextTexts[h.ownerId] = replaced;
      }
    }
    setTextOf(nextTexts);
    setPendingFields(nextPending);
    setHits((prev) => prev.filter((h) => h.text.toLowerCase() !== word));
    setIndex(0);
  };

  /**
   * ⚠⚠ Flush the queued field corrections on the way out — including on Cancel.
   *
   * A user who corrected three field values and pressed Cancel meant "stop
   * asking", not "throw away the three corrections I already accepted". Every
   * one of them was an explicit Change. ⚠ Markup corrections are already in the
   * undo stack by this point, so discarding the field ones would make the two
   * halves of one walk behave differently.
   */
  const closeAndFlush = () => {
    const values = pendingFields;
    if (!Object.keys(values).length) {
      onClose();
      return;
    }
    setBusy(true);
    void onApplyFields(values)
      .then((msg) => {
        setPendingFields({});
        setNote(msg);
        setBusy(false);
        if (!msg) onClose();
      })
      /*
       * ⚠⚠ **A REJECTION MUST STILL SAY SOMETHING.** This used to be
       * `.catch(() => setBusy(false))` — it stopped the spinner and nothing
       * else: no note, `pendingFields` still queued, `onClose()` never called.
       * The user presses Close, the dialog visibly does nothing, and they are
       * told nothing — the same shape as autosave's `() => {}`, in a path whose
       * SUCCESS branch three lines up already sets a note.
       *
       * ⚠ It names the CONSEQUENCE, not the failure: the corrections are still
       * queued and the dialog stays open, so "not written" is the part that
       * tells somebody the work is not lost and not saved either.
       *
       * ⛔ **UNREACHABLE FROM TODAY'S ONLY CALLER, and that is why coverage
       * flagged it.** `App.tsx`'s `onApplyFields` returns `Promise<string|null>`
       * and catches internally — every `await` in it sits inside its own `try`,
       * so it RESOLVES with the message and the `.then` above handles the error
       * path. This branch is defence against a future caller that lets a
       * rejection escape, not a live defect. **Undriven because unreachable, not
       * because untested** — asking "does the code run" before "does the bug
       * happen" is what separates those, and only the second is worth a probe.
       */
      /*
       * ⚠⚠ NOT REACHABLE FROM A PROBE, recorded 2026-09-01 after the coverage
       * report flagged it as an undriven failure path. Reaching it needs the
       * WRITE to fail, which nothing a driven UI can cause. It stays because a
       * write that silently did nothing while the dialog said it had finished
       * is the failure this whole message exists to prevent — and the wording
       * is load-bearing: it tells the user the corrections are STILL QUEUED,
       * i.e. that their work was not lost.
       */
      .catch((e) => {
        setNote(
          `The corrections were not written — ${e instanceof Error ? e.message : String(e)}. ` +
            "They are still queued here.",
        );
        setBusy(false);
      });
  };

  useModalEscape(open && !busy, closeAndFlush, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  if (!open) return null;

  const done = !busy && !current;
  const queued = Object.keys(pendingFields).length;

  /**
   * ⚠⚠ **The class names here are the app's, not invented ones.** The first
   * version of this file used `dlg-backdrop` / `dlg` / `dlg-title` / `dlg-note`
   * — **none of which exist in `theme/tokens.css`** — so the dialog typechecked,
   * unit-tested green, and would have rendered as unstyled inline content with
   * no backdrop and no layering. Every other dialog in this app uses
   * `modal-backdrop` / `modal` / `modal-head` / `modal-body` / `modal-foot`,
   * with `hint` for prose and `frow` for a labelled field. Copy a neighbour;
   * a class name is not something to guess.
   */
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && current && replacement.trim()) applyChange();
  };

  return (
    <div className="modal-backdrop" onClick={closeAndFlush}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.spell.title")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <header className="modal-head">
          <strong>{tr("dlg.spell.title")}</strong>
        </header>

        <div className="modal-body">
          {busy && (
            <p className="hint">
              Checking {scanned} item{scanned === 1 ? "" : "s"}…
            </p>
          )}

          {note && <p className="hint">{note}</p>}

          {queued > 0 && !busy && (
            <p className="hint">
              {queued} form field{queued === 1 ? "" : "s"} will be written when you close — a field
              write rewrites the document, so they are applied together rather than one at a time.
            </p>
          )}

          {done && (
            <p className="hint">
              {hits.length === 0
                ? `No misspellings found in ${scanned} item${scanned === 1 ? "" : "s"}.`
                : "Finished — every remaining mistake was ignored or corrected."}
            </p>
          )}

          {current && (
            <>
              <p className="hint">
                <strong>{current.ownerLabel}</strong>{" "}
                <span className="pnl-count">{isField(current.ownerId) ? "Form Field" : "Markup"}</span> — not in dictionary:
              </p>
              <p>
                <strong style={{ fontSize: "1.15em" }}>{current.text}</strong>
              </p>
              <label className="frow">
                <span>Change to</span>
                <input
                  value={replacement}
                  onChange={(e) => setReplacement(e.target.value)}
                  spellCheck={false}
                  autoFocus
                />
              </label>
              {suggestions.length > 0 ? (
                <p className="hint">
                  Suggestions:{" "}
                  {suggestions.map((sg) => (
                    <button
                      key={sg}
                      className="tool"
                      style={{ marginRight: 4 }}
                      onClick={() => setReplacement(sg)}
                      aria-label={`Use ${sg}`}
                    >
                      {sg}
                    </button>
                  ))}
                </p>
              ) : (
                <p className="hint">No suggestions — type a replacement.</p>
              )}
            </>
          )}
        </div>

        <footer className="modal-foot">
          <span className="spacer" />
          {current && (
            <>
              <button className="tool" onClick={advance}>
                Ignore
              </button>
              <button
                className="tool"
                onClick={() => {
                  setIgnored((prev) => new Set(prev).add(current.text.toLowerCase()));
                  setIndex(0);
                }}
              >
                Ignore All
              </button>
              <button
                className="tool"
                onClick={() => {
                  onAddWord(current.text);
                  setIgnored((prev) => new Set(prev).add(current.text.toLowerCase()));
                  setIndex(0);
                }}
              >
                Add to Dictionary
              </button>
              <button className="tool" data-testid="spell-change-all" onClick={applyChangeAll} disabled={!replacement.trim()}>
                Change All
              </button>
              <button className="btn" onClick={applyChange} disabled={!replacement.trim()}>
                Change
              </button>
            </>
          )}
          <button className="tool" onClick={closeAndFlush}>
            {done ? "Close" : "Cancel"}
          </button>
        </footer>
      </div>
    </div>
  );
}
