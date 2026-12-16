import { Fragment, useState, type ReactNode } from "react";

function renderInline(text: string): ReactNode[] {
  // Split inline code spans first so **bold** / *italic* inside code stay literal.
  const codeParts = text.split(/(`[^`]+`)/g);
  const out: ReactNode[] = [];
  let key = 0;

  for (const part of codeParts) {
    if (!part) continue;
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      out.push(
        <code key={key++} className="ai-md-code">
          {part.slice(1, -1)}
        </code>,
      );
      continue;
    }
    const tokens = part.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g);
    for (const tok of tokens) {
      if (!tok) continue;
      if (tok.startsWith("**") && tok.endsWith("**") && tok.length >= 4) {
        out.push(<strong key={key++}>{tok.slice(2, -2)}</strong>);
      } else if (tok.startsWith("*") && tok.endsWith("*") && tok.length >= 2) {
        out.push(<em key={key++}>{tok.slice(1, -1)}</em>);
      } else {
        out.push(<Fragment key={key++}>{tok}</Fragment>);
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
export function AiMarkdown({ text }: { text: string }) {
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
          {renderInline(hMatch[2]!)}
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
            <li key={idx}>{renderInline(item)}</li>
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
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ol>,
      );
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
      !/^\s*([-*]|\d+\.)\s+/.test(lines[i]!)
    ) {
      para.push(lines[i]!);
      i++;
    }
    blocks.push(
      <p key={key++} className="ai-md-p">
        {renderInline(para.join(" "))}
      </p>,
    );
  }

  return <div className="ai-md">{blocks}</div>;
}
