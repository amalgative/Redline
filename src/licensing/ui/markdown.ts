// ⚠ VENDORED from amalgative-support/licence/src/ui/markdown.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
/**
 * The smallest markdown reader that renders the agreements correctly.
 *
 * ⚠ **No dependency, deliberately.** The agreements use headings, paragraphs,
 * bold, italic, horizontal rules and two kinds of list — about eighty lines of
 * parser. Pulling a markdown library into three applications for that is not a
 * trade any of them would make elsewhere, and it would be a third-party parser
 * standing between a user and a legal document.
 *
 * ⚠ **Parses to a TOKEN TREE, not to HTML.** Nothing here produces a string that
 * anything would need `dangerouslySetInnerHTML` to render, so there is no path
 * from the agreement text to injected markup — and the parser stays testable with
 * no DOM.
 */

export type Inline =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "strong"; readonly text: string }
  | { readonly kind: "em"; readonly text: string }
  | { readonly kind: "code"; readonly text: string };

export type Block =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3; readonly spans: Inline[] }
  | { readonly kind: "paragraph"; readonly spans: Inline[] }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: Inline[][] }
  | { readonly kind: "rule" };

/**
 * Split one line into spans. `**bold**`, `*italic*`, `` `code` ``.
 *
 * ⚠ Order matters: `**` must be tried before `*`, or every bold marker parses as
 * two empty italics.
 */
export function parseInline(line: string): Inline[] {
  const out: Inline[] = [];
  const re = /\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`/g;
  let last = 0;
  for (const m of line.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ kind: "text", text: line.slice(last, at) });
    if (m[1] !== undefined) out.push({ kind: "strong", text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: "em", text: m[2] });
    else if (m[3] !== undefined) out.push({ kind: "code", text: m[3] });
    last = at + m[0].length;
  }
  if (last < line.length) out.push({ kind: "text", text: line.slice(last) });
  return out.length ? out : [{ kind: "text", text: "" }];
}

const ORDERED = /^(\d+)\.\s+(.*)$/;
const BULLET = /^[-*]\s+(.*)$/;
const HEADING = /^(#{1,3})\s+(.*)$/;

export function parseMarkdown(md: string): Block[] {
  const blocks: Block[] = [];
  const lines = md.replace(/\r\n/g, "\n").split("\n");

  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push({ kind: "paragraph", spans: parseInline(paragraph.join(" ").trim()) });
    paragraph = [];
  };
  const flushList = () => {
    if (!list) return;
    blocks.push({ kind: "list", ordered: list.ordered, items: list.items.map(parseInline) });
    list = null;
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
  };

  for (const raw of lines) {
    const line = raw.trimEnd();

    if (line.trim() === "") {
      flushAll();
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      flushAll();
      blocks.push({ kind: "rule" });
      continue;
    }

    const h = HEADING.exec(line);
    if (h) {
      flushAll();
      blocks.push({ kind: "heading", level: h[1]!.length as 1 | 2 | 3, spans: parseInline(h[2]!) });
      continue;
    }

    const ol = ORDERED.exec(line);
    if (ol) {
      flushParagraph();
      if (!list || !list.ordered) {
        flushList();
        list = { ordered: true, items: [] };
      }
      list.items.push(ol[2]!);
      continue;
    }

    const ul = BULLET.exec(line);
    if (ul) {
      flushParagraph();
      if (!list || list.ordered) {
        flushList();
        list = { ordered: false, items: [] };
      }
      list.items.push(ul[1]!);
      continue;
    }

    // A continuation line inside a list item belongs to that item, not to a new
    // paragraph — otherwise a wrapped restriction splits in two mid-sentence.
    if (list) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    paragraph.push(line.trim());
  }
  flushAll();
  return blocks;
}

/** Plain text of a block tree — used by the tests and by "copy to clipboard". */
export function blocksToText(blocks: Block[]): string {
  const inline = (spans: Inline[]) => spans.map((s) => s.text).join("");
  return blocks
    .map((b) => {
      switch (b.kind) {
        case "heading":
          return inline(b.spans);
        case "paragraph":
          return inline(b.spans);
        case "list":
          return b.items.map((i, n) => `${b.ordered ? `${n + 1}.` : "-"} ${inline(i)}`).join("\n");
        case "rule":
          return "---";
      }
    })
    .join("\n\n");
}
