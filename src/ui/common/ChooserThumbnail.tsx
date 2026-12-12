import { useEffect, useRef, useState } from "react";
import { offsetForCentre, viewCentre, type ViewCentre } from "./chooserZoom";

/**
 * A thumbnail for the file chooser's preview slot — the async plumbing, with no
 * idea what a file IS.
 *
 * ⚠⚠ **PORTABLE ON PURPOSE, like `FileChooser` itself.** `ChooserPreview` hands
 * the host a path and takes back a node, which is right — Draft previews a
 * drawing, the editor a PDF page, and neither belongs in a shared component.
 * But the part around it is identical in both: load, cancel when the selection
 * moves, show a placeholder, survive a file that cannot be read. That is what
 * this owns. A host supplies `render` and nothing else.
 *
 * ⚠ **`render` gets an `AbortSignal` and MUST honour it.** A chooser selection
 * changes on every arrow key; without cancellation a fast walk down a directory
 * leaves a queue of decodes racing to paint, and the LAST to finish wins rather
 * than the one you are looking at. The signal is also why this cannot be a bare
 * `useEffect` in each host.
 *
 * ⚠ **A failure renders as "no preview", never as an error.** A chooser must
 * stay usable over a directory holding one corrupt file; a thrown preview would
 * take the dialog down with it, and a red message would claim something is
 * wrong with a file the user may not even be trying to open.
 */
export interface ThumbnailText {
  readonly previewUnavailable: string;
  readonly noPreview: string;
  readonly previousPage: string;
  readonly nextPage: string;
  readonly previewZoom: string;
  readonly fit: string;
  /** ⚠ A FUNCTION — the host owns where the file-kind noun sits. */
  readonly noNamedPreview: (label: string) => string;
}

export function ChooserThumbnail({
  path,
  render,
  label,
  text,
}: {
  path: string;
  /**
   * Produce an object URL for one page of `path`, plus how many pages it has,
   * or null when there is nothing to show.
   *
   * ⚠ `pages` is what turns the flipper on. A host whose files have no pages
   * returns 1 and the controls stay hidden — no separate "does this paginate"
   * question for it to answer.
   */
  render: (path: string, signal: AbortSignal, page: number) => Promise<{ url: string; pages: number } | null>;
  /** What this kind of file is called, for the empty state — "PDF", "drawing". */
  label?: string;
  /**
   * ⚠⚠ **Every word this shows, supplied by the HOST.**
   *
   * This file is PORTABLE and `chooserDrift` holds it byte-identical to
   * Redline's copy, so it may import nothing outside `ui/common` — a catalogue
   * least of all. Same contract as `ChooserText` in `FileChooser.tsx`, and the
   * same rule: required, no English defaults, and the parameterised one is a
   * FUNCTION so the host owns word order.
   *
   * ⚠ `noNamedPreview` takes the `label` above, which is why it is a function:
   * *No PDF preview* in English is *Aucun aperçu PDF* in French, and the noun
   * moves. A `{label}` hole in a plain string would have fixed it in place.
   */
  text: ThumbnailText;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "shown" | "none" | "failed">("loading");
  /**
   * ⚠ Zoom lives HERE, in the portable shell, not in the host's renderer.
   * Re-rendering the source at each step would re-decode the file on every
   * drag of the slider — and this repo's own fixtures include a 57 MB set.
   * Scaling the already-rendered image costs nothing and is what a reader of
   * a thumbnail actually wants: a closer look, not a sharper one.
   */
  /**
   * ⚠ An EXPONENT, not a scale: the slider runs -2…2 and the scale is 2^z, so
   * **Fit sits in the MIDDLE of the travel** and there is as much room to zoom
   * OUT as in. A linear 1…4 put fit hard against the left stop, where "smaller"
   * was not reachable at all.
   */
  const [zoomExp, setZoomExp] = useState(0);
  const zoom = Math.pow(2, zoomExp);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  /**
   * ⚠⚠ THE SINGLE OWNER of the current object URL. It is revoked in exactly two
   * places — when a new one replaces it, and on unmount — and never in the
   * per-run cleanup.
   *
   * The previous version revoked here on every dep change, including `page`, so
   * flipping a page revoked the blob the mounted `<img src>` was still pointing
   * at: the ref and the state disagreed about who owned it and only the ref was
   * cleaned. One fact in two places, each reader locally correct.
   */
  const urlRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  /**
   * ⚠ Zoom about the CENTRE of what is on screen, not the top-left. Scaling the
   * image alone leaves the scroll offsets where they were, so zooming in walks
   * the view towards the corner and the thing being looked at slides away.
   *
   * ⚠⚠ **Two halves, and both are load-bearing.** The centre is taken by
   * whoever CHANGES the zoom, while the old size is still on screen; this
   * effect only puts it back. Measuring it here as well — which is what the
   * first version did — reads the new layout at both ends and cancels out.
   */
  const pendingCentre = useRef<ViewCentre | null>(null);
  const holdCentre = () => {
    const el = scrollRef.current;
    if (el) pendingCentre.current = viewCentre(el);
  };
  useEffect(() => {
    const el = scrollRef.current;
    const centre = pendingCentre.current;
    pendingCentre.current = null;
    if (!el || !centre) return;
    // After the browser has laid the scaled image out.
    const id = requestAnimationFrame(() => {
      const { left, top } = offsetForCentre(centre, el);
      el.scrollLeft = left;
      el.scrollTop = top;
    });
    return () => cancelAnimationFrame(id);
  }, [zoomExp]);

  // ⚠ Its own effect, keyed on `path` alone: folding this into the render
  // effect below would reset the page every time the page changed, so ‹ › could
  // never leave page 1.
  useEffect(() => {
    setPage(1);
    setPages(1);
    setZoomExp(0);
  }, [path]);

  useEffect(() => {
    const ac = new AbortController();
    // ⚠ "" is the host saying NOTHING IS SELECTED. Rendering nothing is the
    // caller's old behaviour and is what made the controls come and go; the
    // shell stays mounted and simply has no image.
    if (!path) {
      /**
       * ⚠⚠ **…and "no image" has to mean it.** This branch set the state and
       * left `url` alone, so the LAST file's page stayed on screen with nothing
       * selected — driven: a folder chooser walked out of a directory and went
       * on showing page 1 of a file in the one it had left. The comment above
       * already claimed the shell "simply has no image".
       *
       * ⚠ Revoked here as well, because this is the same handover the load path
       * does — the ref is the single owner and it is letting go, not merely
       * being superseded.
       */
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
      setUrl(null);
      setPages(1);
      setState("none");
      return () => ac.abort();
    }
    /**
     * ⚠ The previous image STAYS UP while the next decodes. Clearing it here is
     * what made the whole preview — image, pager and zoom bar — blink on every
     * page turn: the empty state has a different height, so the panel collapsed
     * and re-expanded between frames.
     */
    setState("loading");
    render(path, ac.signal, page)
      .then((next) => {
        if (ac.signal.aborted) {
          if (next) URL.revokeObjectURL(next.url);
          return;
        }
        // Revoke the OLD url at the moment the new one takes over, so nothing
        // is ever revoked while it is still on screen.
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        urlRef.current = next?.url ?? null;
        setUrl(next?.url ?? null);
        if (next) setPages(next.pages);
        setState(next ? "shown" : "none");
      })
      .catch(() => {
        /**
         * ⚠⚠ FAILED, and it must not read the same as "nothing to show". A null
         * resolve and a thrown render both used to render one grey rectangle,
         * so "this file has no preview" and "we could not draw it" were
         * indistinguishable — and the symptom that sent me looking here was
         * exactly that rectangle, with no way to tell which it meant.
         */
        if (!ac.signal.aborted) setState("failed");
      });
    // ⚠ Abort ONLY. Revoking here is what broke the page flip; ownership is the
    // ref's, settled above and on unmount.
    return () => ac.abort();
  }, [path, render, page]);

  // Unmount: the last owner lets go. ⚠ Its own effect with an empty dep list,
  // because a per-run cleanup cannot tell "superseded" from "gone".
  useEffect(
    () => () => {
      if (urlRef.current) {
        URL.revokeObjectURL(urlRef.current);
        urlRef.current = null;
      }
    },
    [],
  );

  return (
    <div className="filedlg-thumbwrap">
      {url ? (
        <div
          className="filedlg-thumbscroll"
          ref={scrollRef}
          onMouseDown={(ev) => {
            const el = scrollRef.current;
            if (!el) return;
            drag.current = { x: ev.clientX, y: ev.clientY, left: el.scrollLeft, top: el.scrollTop };
          }}
          onMouseMove={(ev) => {
            const el = scrollRef.current;
            const d = drag.current;
            if (!el || !d) return;
            // ⚠ Inverted: dragging right moves the PAPER right, which means
            // scrolling left. Grab-and-drag, not a scrollbar.
            el.scrollLeft = d.left - (ev.clientX - d.x);
            el.scrollTop = d.top - (ev.clientY - d.y);
          }}
          onMouseUp={() => (drag.current = null)}
          onMouseLeave={() => (drag.current = null)}
          style={{ cursor: zoomExp > 0 ? "grab" : "default" }}
        >
          <img className="filedlg-thumb" src={url} alt="" style={{ width: `${zoom * 100}%` }} />
        </div>
      ) : (
        <div className="filedlg-thumb filedlg-thumb--empty">
          {state === "loading"
            ? "…"
            : state === "failed"
              ? text.previewUnavailable
              : label
                ? text.noNamedPreview(label)
                : text.noPreview}
        </div>
      )}
        {/* ⚠ Both bars sit at the BOTTOM of the panel, under the image, so the
            page you are looking at is never pushed around by controls above it. */}
        <div className="filedlg-thumbbars">
          {/* ⚠ Always rendered, disabled when there is nowhere to go. Hiding
              it on `pages > 1` made the bar change height as files were
              clicked, which is the same flash by another route. */}
          {(
            <div className="filedlg-thumbpager">
              <button
                className="btn"
                disabled={page <= 1 || pages <= 1}
                aria-label={text.previousPage}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                ‹
              </button>
              {/* ⚠ Centred by a spacer either side, not by margin auto on the
                  count: the two arrows must stay pinned to the edges so their
                  position does not shift as "9 / 9" becomes "10 / 99". */}
              <span className="spacer" />
              <span className="filedlg-thumbcount">
                {page} / {pages}
              </span>
              <span className="spacer" />
              <button
                className="btn"
                disabled={page >= pages || pages <= 1}
                aria-label={text.nextPage}
                onClick={() => setPage((p) => Math.min(pages, p + 1))}
              >
                ›
              </button>
            </div>
          )}
          <div className="filedlg-zoom">
            <input
              type="range"
              aria-label={text.previewZoom}
              min={-2}
              max={2}
              step={0.25}
              value={zoomExp}
              onChange={(ev) => {
                holdCentre();
                setZoomExp(Number(ev.target.value));
              }}
            />
            {/* ⚠ Resets to fit, not to 100%: the thumbnail is already scaled to
                the panel, so "1" here means "the whole page", which is what
                somebody zoomed in is trying to get back to. */}
            <button
              className="btn"
              onClick={() => {
                holdCentre();
                setZoomExp(0);
              }}
              disabled={zoomExp === 0}
              title={text.fit}
            >
              {text.fit}
            </button>
          </div>
      </div>
    </div>
  );
}
