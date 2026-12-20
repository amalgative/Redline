import { useSettingsStore } from "../../state/settingsStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { cachedPageLabels, ensurePageLabels } from "../documents/registry";
import { resolvePageLabel } from "../../state/pageModelStore";

/**
 * Dynamic-stamp variable substitution. A stamp's `defaultLabel` may embed tokens
 * that resolve at PLACEMENT time to concrete text baked into the markup's label
 * (which stays editable afterward):
 *
 *   {date} {time} {datetime} {user} {title} {initials}
 *   {file} {filestem} {page} {pages} {sheet} {rev}  — pure, no side effects
 *                                                    (user/title from settings.signature,
 *                                                    file/pages/sheet from the open
 *                                                    document, rev from settings.stampVars).
 *   {bates} {count} {alpha}                         — auto-increment counters that
 *                                                    advance on commit (settings.bates,
 *                                                    settings.counters).
 *
 * Bates has two entry points: {@link peekBates} (read the next value without
 * advancing — for ghosts/previews) and {@link consumeBates} (format the next
 * value AND advance the counter — call once per committed stamp).
 */

const TOKEN_RE =
  /\{(date|time|datetime|user|title|initials|filestem|file|pages|page|sheet|rev|bates|count|alpha)\}|\{field:[^}]+\}|\{prompt:[^}]+\}/;

/** Whether a label embeds any dynamic token or prompted field placeholder. */
export function hasStampTokens(text: string | undefined | null): boolean {
  return !!text && TOKEN_RE.test(text);
}

/** Map of prompted field values keyed by field `id` or human `label`. */
export type StampFieldValues = Readonly<Record<string, string>>;

function replaceFieldTokens(text: string, fieldValues?: StampFieldValues, fallback?: (key: string) => string): string {
  return text
    .replace(/\{field:([^}]+)\}/g, (_m, rawId: string) => {
      const id = rawId.trim();
      if (fieldValues && Object.prototype.hasOwnProperty.call(fieldValues, id)) return fieldValues[id] ?? "";
      return fallback ? fallback(id) : `{field:${id}}`;
    })
    .replace(/\{prompt:([^}]+)\}/g, (_m, rawLabel: string) => {
      const label = rawLabel.trim();
      if (fieldValues && Object.prototype.hasOwnProperty.call(fieldValues, label)) return fieldValues[label] ?? "";
      return fallback ? fallback(label) : `{prompt:${label}}`;
    });
}

/** Whether a label embeds the Bates token specifically (needs a commit-time advance). */
export function hasBatesToken(text: string | undefined | null): boolean {
  return !!text && text.includes("{bates}");
}

const fmtDate = (d: Date) => d.toLocaleDateString();
const fmtTime = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function fmtBates(prefix: string, n: number, digits: number, suffix: string): string {
  return `${prefix}${String(Math.max(0, Math.floor(n))).padStart(digits, "0")}${suffix}`;
}

/** A 0-based index as a spreadsheet-style letter sequence: 0→A, 25→Z, 26→AA, … */
export function alphaLabel(n: number): string {
  let i = Math.max(0, Math.floor(n));
  let out = "";
  do {
    out = String.fromCharCode(65 + (i % 26)) + out;
    i = Math.floor(i / 26) - 1;
  } while (i >= 0);
  return out;
}

/** Initials from a full name: "Jane Q. Public" → "JQP" (empty if no name). */
function initialsOf(name: string): string {
  return name.split(/\s+/).filter(Boolean).map((w) => w[0]!.toUpperCase()).join("");
}

/** A filename without its extension: "sheet-A1.pdf" → "sheet-A1". */
function fileStem(name: string): string {
  return name.replace(/\.[^.]+$/, "");
}

/**
 * The current sheet label — a Pages-panel override if the user set one, else the
 * PDF's own page label (e.g. "A-101"), else the 1-based page number. Reads the
 * runtime's cached labels only, since substitution is synchronous; the cache is
 * warmed when the document opens, and a cold read still degrades to the page
 * number while kicking off the fetch for next time.
 */
function sheetLabel(docId: string | null, page: number): string {
  const labels = cachedPageLabels(docId);
  if (labels === undefined && docId) void ensurePageLabels(docId);
  return resolvePageLabel(docId, page, labels ?? null);
}

const peekRev = () => useSettingsStore.getState().settings.stampVars.rev;

/** The next Bates value formatted, without advancing the counter. */
export function peekBates(): string {
  const b = useSettingsStore.getState().settings.bates;
  return fmtBates(b.prefix, b.next, b.digits, b.suffix);
}

/** Format the next Bates value AND advance the stored counter. Call once per
 *  committed Bates stamp. */
export function consumeBates(): string {
  const st = useSettingsStore.getState();
  const b = st.settings.bates;
  const out = fmtBates(b.prefix, b.next, b.digits, b.suffix);
  st.update((s) => ({ ...s, bates: { ...s.bates, next: s.bates.next + 1 } }));
  return out;
}

const peekCount = () => String(useSettingsStore.getState().settings.counters.count);
const peekAlpha = () => alphaLabel(useSettingsStore.getState().settings.counters.alpha);

/**
 * Advance the auto-increment counters used by the given texts (once per placement,
 * whatever how many texts share a token) — call on commit. Handles {bates}, {count},
 * {alpha}. Returns nothing; the peeked values were already baked into the markup.
 */
export function consumeTokensIn(texts: (string | undefined | null)[]): void {
  const joined = texts.filter(Boolean).join(" ");
  if (joined.includes("{bates}")) consumeBates();
  const bumpCount = joined.includes("{count}");
  const bumpAlpha = joined.includes("{alpha}");
  if (bumpCount || bumpAlpha) {
    useSettingsStore.getState().update((s) => ({
      ...s,
      counters: {
        count: s.counters.count + (bumpCount ? 1 : 0),
        alpha: s.counters.alpha + (bumpAlpha ? 1 : 0),
      },
    }));
  }
}

export interface StampCtx {
  docId: string | null;
  /** 0-based page index (rendered +1). */
  page: number;
}

/**
 * Substitute the dynamic tokens in `text`. `batesValue` overrides the Bates token
 * (pass {@link consumeBates}'s result on commit; omit to peek for a preview).
 */
export function substituteStampTokens(
  text: string,
  ctx: StampCtx,
  batesValue?: string,
  fieldValues?: StampFieldValues,
): string {
  const now = new Date();
  const s = useSettingsStore.getState().settings;
  const user = s.signature.name || "user";
  const doc = ctx.docId ? useDocumentsStore.getState().documents.find((d) => d.id === ctx.docId) : null;
  const file = doc?.name ?? "";
  const replaced = text
    .replace(/\{datetime\}/g, `${fmtDate(now)} ${fmtTime(now)}`)
    .replace(/\{date\}/g, fmtDate(now))
    .replace(/\{time\}/g, fmtTime(now))
    .replace(/\{user\}/g, user)
    .replace(/\{title\}/g, s.signature.title || "")
    .replace(/\{initials\}/g, initialsOf(user))
    .replace(/\{filestem\}/g, fileStem(file))
    .replace(/\{file\}/g, file)
    .replace(/\{pages\}/g, String(doc?.pageCount ?? 0))
    .replace(/\{page\}/g, String(ctx.page + 1))
    .replace(/\{sheet\}/g, sheetLabel(ctx.docId, ctx.page))
    .replace(/\{rev\}/g, peekRev())
    .replace(/\{bates\}/g, batesValue ?? peekBates())
    .replace(/\{count\}/g, peekCount())
    .replace(/\{alpha\}/g, peekAlpha());
  return replaceFieldTokens(replaced, fieldValues);
}

/**
 * A doc-less preview substitution for swatches / library previews — shows sample
 * values so a dynamic stamp reads as real text rather than raw `{tokens}`.
 */
export function previewStampLabel(text: string | undefined, fieldValues?: StampFieldValues): string | undefined {
  if (!hasStampTokens(text)) return text ?? undefined;
  const now = new Date();
  const s = useSettingsStore.getState().settings;
  const user = s.signature.name || "User";
  const replaced = text!
    .replace(/\{datetime\}/g, `${fmtDate(now)} ${fmtTime(now)}`)
    .replace(/\{date\}/g, fmtDate(now))
    .replace(/\{time\}/g, fmtTime(now))
    .replace(/\{user\}/g, user)
    .replace(/\{title\}/g, s.signature.title || "Title")
    .replace(/\{initials\}/g, initialsOf(user) || "AB")
    .replace(/\{filestem\}/g, "file")
    .replace(/\{file\}/g, "file.pdf")
    .replace(/\{pages\}/g, "10")
    .replace(/\{page\}/g, "1")
    .replace(/\{sheet\}/g, "A-101")
    .replace(/\{rev\}/g, peekRev() || "Rev")
    .replace(/\{bates\}/g, peekBates())
    .replace(/\{count\}/g, peekCount())
    .replace(/\{alpha\}/g, peekAlpha());
  return replaceFieldTokens(replaced, fieldValues, (k) => `[${k}]`);
}

function incrementSegment(seg: string): string {
  const t = seg.trim();
  if (!t) return seg;
  // Do not increment decimal elevations ("100.00"), feet-inches ("100'-0\""),
  // or rebar designations ("#5").
  if (/\.\d+$/.test(t) || /['"]/.test(t) || /^#\d+$/.test(t)) return seg;

  const numMatch = /^(.*?)(\d+)$/.exec(t);
  if (numMatch) {
    const [, prefix, digits] = numMatch;
    const next = String(Number(digits) + 1).padStart(digits.length, "0");
    return `${prefix}${next}`;
  }

  if (/^[A-Z]{1,3}$/.test(t)) {
    let idx = 0;
    for (let i = 0; i < t.length; i++) idx = idx * 26 + (t.charCodeAt(i) - 64);
    return alphaLabel(idx);
  }

  return seg;
}

/**
 * Advance a placed stamp label to its next sequential value:
 * - `"1"` → `"2"`, `"01"` → `"02"`, `"W1"` → `"W2"`, `"RTU-9"` → `"RTU-10"`
 * - `"A"` → `"B"`, `"Z"` → `"AA"`
 * - For slash-separated stacked tags: `part = "first"` advances `"1 / A-101"` → `"2 / A-101"`;
 *   `part = "last"` advances `"OFFICE / 101"` → `"OFFICE / 102"`.
 */
export function incrementLabel(label: string, part: "first" | "last" = "last"): string {
  const slash = /^([^/]+?)(\s*\/\s*)(.+)$/.exec(label);
  if (slash) {
    const [, first, sep, rest] = slash;
    return part === "first"
      ? `${incrementSegment(first!)}${sep}${rest}`
      : `${first}${sep}${incrementSegment(rest!)}`;
  }
  return incrementSegment(label);
}
