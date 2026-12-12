// ⚠ VENDORED from amalgative-support/licence/src/ui/EulaView.tsx - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
import { DEFAULT_LICENSE_TEXT, type LicenseText } from "../core/text.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseMarkdown, type Block, type Inline } from "./markdown.ts";

function Spans({ spans }: { spans: Inline[] }) {
  return (
    <>
      {spans.map((s, i) => {
        switch (s.kind) {
          case "strong":
            return <strong key={i}>{s.text}</strong>;
          case "em":
            return <em key={i}>{s.text}</em>;
          case "code":
            return <code key={i}>{s.text}</code>;
          default:
            return <span key={i}>{s.text}</span>;
        }
      })}
    </>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case "heading": {
      const H = (["h1", "h2", "h3"] as const)[block.level - 1]!;
      return <H className="eula-h"><Spans spans={block.spans} /></H>;
    }
    case "paragraph":
      return <p className="eula-p"><Spans spans={block.spans} /></p>;
    case "rule":
      return <hr className="eula-rule" />;
    case "list": {
      const L = block.ordered ? "ol" : "ul";
      return (
        <L className="eula-list">
          {block.items.map((item, i) => (
            <li key={i}><Spans spans={item} /></li>
          ))}
        </L>
      );
    }
  }
}

export interface EulaViewProps {
  readonly markdown: string;
  /** Fires once the reader reaches the end. Omit when reading is not required. */
  readonly onReachedEnd?: () => void;
  /** Extra content pinned under the text — e.g. the acceptance footer. */
  readonly footer?: React.ReactNode;
  /** ⚠ The words around the agreement. Defaults to English; see `core/text.ts`. */
  readonly text?: LicenseText;
  /**
   * ⚠ An open product's LICENCE: shown as the plain text it is, verbatim, named by `label`
   * (the licence's name). Licence texts are not Markdown — Apache-2.0's appendix carries
   * `[yyyy]` and a GPL's numbered clauses would be re-flowed into lists — so they are never
   * parsed as one (`spec.md` §6.7).
   */
  readonly plain?: { readonly label: string };
}

/**
 * The agreement, scrollable, with honest end-of-document tracking.
 *
 * ⚠ **`onReachedEnd` must also fire when the text is SHORTER than the box.** A
 * scroll listener alone never fires in that case, so the checkbox would stay
 * disabled forever and the app would be unenterable. That is the failure mode of
 * every scroll-to-agree implementation, and it only appears on a large monitor —
 * which is not where it gets tested.
 */
export function EulaView({ markdown, onReachedEnd, footer, text = DEFAULT_LICENSE_TEXT, plain }: EulaViewProps) {
  const blocks = useMemo(() => (plain ? [] : parseMarkdown(markdown)), [markdown, plain]);
  const ref = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(false);

  const check = useCallback(() => {
    const el = ref.current;
    if (!el || atEnd) return;
    // 4px of slack: sub-pixel layout and OS scaling mean scrollTop rarely lands
    // exactly on the bottom, and "you must scroll to the end" should not mean
    // "you must fight the scrollbar".
    const done = el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
    if (done) {
      setAtEnd(true);
      onReachedEnd?.();
    }
  }, [atEnd, onReachedEnd]);

  useEffect(() => {
    check();
  }, [check, blocks]);

  return (
    <div className="eula-wrap">
      <div
        className="eula-scroll"
        ref={ref}
        onScroll={check}
        tabIndex={0}
        role="document"
        aria-label={plain ? plain.label : text.agreementAria}
      >
        {plain ? (
          <pre className="eula-plain">{markdown}</pre>
        ) : (
          blocks.map((b, i) => <BlockView key={i} block={b} />)
        )}
        {/* ⚠ `aria-hidden`, so it is decoration rather than a string a reader
            is given — which is why it is not in `LicenseText`. */}
        <div className="eula-end" aria-hidden="true">
          {plain ? "— end of license —" : "— end of agreement —"}
        </div>
      </div>
      {footer}
    </div>
  );
}
