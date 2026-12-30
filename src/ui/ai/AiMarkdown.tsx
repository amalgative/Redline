import { Fragment, useState, type ReactNode } from "react";
import { splitCitations, type AiCitation } from "../../engine/ai/aiCitations";
import { isNumericCell, markdownToCsv, parseMarkdownTableAt } from "../../engine/ai/markdownTableCsv";

function renderWithCitations(
  text: string,
  onCite: ((cite: AiCitation) => void) | undefined,
  keyRef: { k: number },
): ReactNode[] {
  if (!onCite) return [<Fragment key={keyRef.k++}>{text}</Fragment>];
  return splitCitations(text).map((seg) =>
    seg.type === "text" ? (
      <Fragment key={keyRef.k++}>{seg.text}</Fragment>
    ) : (
      <button
        key={keyRef.k++}
        type="button"
        className="ai-chip"
        data-testid={`ai-cite-${seg.cite.kind}`}
        title={
          seg.cite.kind === "sheet"
            ? `Jump to sheet ${seg.cite.sheet}`
            : `Select markup ${seg.cite.id}`
        }
        onClick={() => onCite(seg.cite)}
      >
        {seg.cite.label}
      </button>
    ),
  );
}

function renderInline(text: string, onCite?: (cite: AiCitation) => void): ReactNode[] {
  // Split inline code spans first so **bold** / *italic* inside code stay literal.
  const codeParts = text.split(/(`[^`]+`)/g);
  const out: ReactNode[] = [];
  const keyRef = { k: 0 };

  for (const part of codeParts) {
    if (!part) continue;
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      out.push(
        <code key={keyRef.k++} className="ai-md-code">
          {part.slice(1, -1)}
        </code>,
      );
      continue;
    }
    const tokens = part.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g);
    for (const tok of tokens) {
      if (!tok) continue;
      if (tok.startsWith("**") && tok.endsWith("**") && tok.length >= 4) {
        out.push(<strong key={keyRef.k++}>{renderWithCitations(tok.slice(2, -2), onCite, keyRef)}</strong>);
      } else if (tok.startsWith("*") && tok.endsWith("*") && tok.length >= 2) {
        out.push(<em key={keyRef.k++}>{renderWithCitations(tok.slice(1, -1), onCite, keyRef)}</em>);
      } else {
        out.push(...renderWithCitations(tok, onCite, keyRef));
      }
    }
  }
  return out;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="ai-md-pre-wrap">
      <div className="ai-md-pre-head">
        <span>{lang || "code"}</span>
        <button
          type="button"
          className="pnl-head-btn"
          onClick={() => {
            void navigator.clipboard?.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="ai-md-pre">{code}</pre>
    </div>
  );
}

/**
 * Lightweight zero-dependency Markdown renderer for AI assistant responses.
 * Produces pure React nodes (zero `dangerouslySetInnerHTML`).
 */
export function AiMarkdown({
  text,
  onCite,
  onClear,
}: {
  text: string;
  onCite?: (cite: AiCitation) => void;
  onClear?: () => void;
}) {
  const [copiedCsv, setCopiedCsv] = useState(false);
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    // Fenced code block ```lang
    if (line.trimStart().startsWith("```")) {
      const lang = line.trimStart().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith("```")) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(<CodeBlock key={key++} lang={lang} code={codeLines.join("\n")} />);
      continue;
    }

    // Blank line separator
    if (!line.trim()) {
      i++;
      continue;
    }

    // Headings #, ##, ###
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(line.trim());
    if (hMatch) {
      blocks.push(
        <div key={key++} className="ai-md-h">
          {renderInline(hMatch[2]!, onCite)}
        </div>,
      );
      i++;
      continue;
    }

    // Unordered list items
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={key++} className="ai-md-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, onCite)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list items
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol key={key++} className="ai-md-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, onCite)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // GFM pipe table
    const tbl = parseMarkdownTableAt(lines, i);
    if (tbl) {
      blocks.push(
        <div
          key={key++}
          style={{ minWidth: 0, maxWidth: "100%", width: "100%", overflowX: "auto", fontSize: "0.84em" }}
        >
          <table
            className="pnl-table"
            data-testid="ai-md-table"
            style={{ minWidth: "max-content" }}
          >
            <thead>
              <tr>
                {tbl.headers.map((h, ci) => {
                  const align = tbl.aligns[ci] ?? "left";
                  return (
                    <th
                      key={ci}
                      className={align === "right" ? "num" : undefined}
                      style={{
                        padding: "3px 5px",
                        whiteSpace: "nowrap",
                        ...(align === "center" ? { textAlign: "center" } : {}),
                      }}
                    >
                      {renderInline(h, onCite)}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {tbl.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => {
                    const align = tbl.aligns[ci] ?? "left";
                    const num = align === "right" || (align === "left" && isNumericCell(cell));
                    return (
                      <td
                        key={ci}
                        className={num ? "num" : undefined}
                        style={{
                          padding: "3px 5px",
                          whiteSpace: num ? "nowrap" : undefined,
                          ...(align === "center" ? { textAlign: "center" } : {}),
                        }}
                      >
                        {renderInline(cell, onCite)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      i = tbl.nextIndex;
      continue;
    }

    // Paragraph (join contiguous non-empty prose lines)
    const para: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !lines[i]!.trimStart().startsWith("```") &&
      !/^(#{1,3})\s+/.test(lines[i]!.trim()) &&
      !/^\s*([-*]|\d+\.)\s+/.test(lines[i]!) &&
      !parseMarkdownTableAt(lines, i)
    ) {
      para.push(lines[i]!);
      i++;
    }
    blocks.push(
      <p key={key++} className="ai-md-p">
        {renderInline(para.join(" "), onCite)}
      </p>,
    );
  }

  const csvText = onClear ? markdownToCsv(text) : null;
  return (
    <div className="ai-md" style={{ minWidth: 0, maxWidth: "100%" }}>
      {onClear && (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 4, marginBottom: 2 }}>
          {csvText && (
            <button
              type="button"
              className="pnl-head-btn"
              title="Copy table as CSV"
              onClick={() => {
                void navigator.clipboard?.writeText(csvText);
                setCopiedCsv(true);
                setTimeout(() => setCopiedCsv(false), 1400);
              }}
            >
              {copiedCsv ? "Copied" : "CSV"}
            </button>
          )}
          <button
            type="button"
            className="pnl-head-btn"
            aria-label="Clear result"
            title="Clear result"
            onClick={onClear}
          >
            ×
          </button>
        </div>
      )}
      {blocks}
    </div>
  );
}
