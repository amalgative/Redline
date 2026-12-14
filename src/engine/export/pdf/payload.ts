import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";
import { type Markup } from "../../scene/markup";
import type { Layer } from "../../scene/layer";
import { type DocCalibration, type ScaleCalibration } from "../../measure/calibration";
import type { PageOrigin } from "../../measure/pageOrigin";
import { EMPTY_DOC_FLAGS, parseDocFlags, type DocFlags } from "../../flags/flags";
import { EMPTY_DOC_LINKS, parseDocLinks, type DocLinks } from "../../links/links";
import { EMPTY_DOC_SPACES, parseDocSpaces, type DocSpaces } from "../../spaces/spaces";
import { EMPTY_STITCH, parseDocStitch, type DocStitch } from "../../pages/stitchDoc";
import { type HeaderFooterConfig } from "../../headers/headers";
import { type WatermarkConfig } from "../../watermark/watermark";
import { readAttachments } from "../../attachments/attachments";
import { sweepOrphans, transitiveClosure } from "../../documents/objectGraph";

/** Embedded-file name carrying the editable markup data for round-trip re-edit. */
export const MARKUPS_ATTACHMENT = "amalgative-markups.json";

/**
 * Current embedded-payload schema version. v1 was a bare `Markup[]`; v2 wraps it
 * in an envelope that also carries markup layers + the active layer; v3 adds the
 * panel-only flag state (unlinked flags have no markup to ride on); v4 adds the
 * XFDF passthrough vault. Readers still accept every older form (see
 * parseMarkupsPayload) — a pre-v4 document simply has an empty vault.
 */
export const MARKUPS_FORMAT_VERSION = 4;

export const EMPTY_CALIBRATION: DocCalibration = { regions: [], default: null, pages: {} };

/** The scene state that round-trips through a saved PDF. */
export interface MarkupsPayload {
  markups: Markup[];
  layers: Layer[];
  activeLayerId: string | null;
  /** Scale-calibration cascade (set default + per-page). */
  calibration: DocCalibration;
  /** Panel-only flag state: unlinked flags, panel text style, display order.
   *  Linked flags need nothing here — they ARE markups. */
  flags: DocFlags;
  /** Places + hyperlinks (Feature_list §1709-1740). Neither is a markup, so
   *  neither rides in `markups`. */
  links: DocLinks;
  /** Rooms/zones that auto-tag markups (Feature_list §137). Not markups either. */
  spaces: DocSpaces;
  /** Stitching regions, matchlines and pairings (§1742-1760). Not markups (see
   *  `pages/stitchDoc.ts`). ⚠ OPTIONAL, and no MARKUPS_FORMAT_VERSION bump:
   *  every file written before this key existed simply has no stitching, which
   *  `EMPTY_STITCH` already means. Bumping would make older files unreadable to
   *  buy nothing. */
  stitch?: DocStitch;
  /** Headers & Footers (§267-271). Optional — absent means none. */
  headerFooter?: HeaderFooterConfig | null;
  /**
   * The watermark drawn over every page it applies to.
   *
   * ⚠ Optional and no format-version bump, for the reason the sibling above
   * gives: a file written before this key simply has no watermark, which is what
   * its absence already means. Compatible in both directions.
   */
  watermark?: WatermarkConfig | null;
  /**
   * XFDF rule R5's passthrough vault: verbatim XML of annotations imported from
   * another tool that we have no model for.
   *
   * Persisted because the vault is worthless if it only lives for one session —
   * import someone's review XFDF, save, reopen, export, and their annotations
   * would be gone again. Not markups (we can't render or edit them), so a
   * sibling of `markups` like `flags` and `links`, not a field on one.
   */
  xfdfVault: string[];
}

/**
 * §43.1 — one saved origin, or null when it is not one.
 *
 * ⚠ ONE reader for both levels. It exists because there were two readings of the
 * same shape in this file — a validating one for pages and an unchecked cast for
 * regions — and the second is invisible until somebody's file is wrong.
 */
function readOrigin(v: unknown): PageOrigin | null {
  const o = v as { point?: { x?: unknown; y?: unknown }; angleDeg?: unknown } | null | undefined;
  if (!o || typeof o.point?.x !== "number" || typeof o.point?.y !== "number" || typeof o.angleDeg !== "number") {
    return null;
  }
  /* ⚠ NaN and Infinity are `typeof "number"`. A NaN origin does not throw — it
     makes every coordinate measured from it NaN, silently. */
  if (!Number.isFinite(o.point.x) || !Number.isFinite(o.point.y) || !Number.isFinite(o.angleDeg)) return null;
  return { point: { x: o.point.x, y: o.point.y }, angleDeg: o.angleDeg };
}

/** Read a saved calibration, accepting the new object OR the old per-page record. */
function readCalibration(o: Record<string, unknown>): DocCalibration {
  const c = o.calibration;
  if (c && typeof c === "object" && "pages" in (c as object)) {
    const dc = c as { default?: unknown; pages?: unknown; regions?: unknown; origins?: unknown };
    /*
     * §43.1 — page origins, keyed by page like `pages`.
     * ⚠⚠ This reader rebuilds the calibration FIELD BY FIELD, so a field it does not
     * name is DROPPED on every reopen: origins set, saved into the file, and gone the
     * next time it is opened. (Region origins always survived — a region is read
     * whole.) Only entries shaped like an origin are kept; a document that never had
     * any gets no `origins` key at all, as before.
     */
    const origins: Record<number, PageOrigin> = {};
    if (dc.origins && typeof dc.origins === "object") {
      for (const [k, v] of Object.entries(dc.origins as Record<string, unknown>)) {
        const o = readOrigin(v);
        if (o) origins[Number(k)] = o;
      }
    }
    /*
     * ⚠⚠ A REGION's origin goes through the SAME check, and it did not used to.
     * The line below read `dc.regions as DocCalibration["regions"]` — an unchecked
     * cast — so a page origin was validated and a Viewport's was taken on trust,
     * from the same file, one line apart. A region carrying `{point:{x:"0"},…}`
     * (a hand-edited `.amed`, a foreign writer, a truncated save) became NaN at
     * `toOriginCoords`, and NaN does not throw: the readout goes blank and every
     * typed coordinate inside that Viewport lands nowhere, with nothing refused.
     * ⚠ A bad origin drops the ORIGIN, never the region — the region carries a
     * SCALE, and losing that silently reverts real measurements to points, which
     * `hasCalibrationState` already records as the more expensive failure.
     */
    const regions = (Array.isArray(dc.regions) ? (dc.regions as DocCalibration["regions"]) : []).map((r) => {
      if (!("origin" in r)) return r;
      const o = readOrigin((r as { origin?: unknown }).origin);
      if (o) return { ...r, origin: o };
      const { origin: _bad, ...rest } = r;
      return rest as typeof r;
    });
    return {
      regions,
      default: (dc.default as ScaleCalibration | null) ?? null,
      pages: (dc.pages && typeof dc.pages === "object" ? dc.pages : {}) as Record<number, ScaleCalibration>,
      ...(Object.keys(origins).length ? { origins } : {}),
    };
  }
  // Legacy: a bare per-page record under `calibrations`.
  if (o.calibrations && typeof o.calibrations === "object") {
    return { regions: [], default: null, pages: o.calibrations as Record<number, ScaleCalibration> };
  }
  return { regions: [], default: null, pages: {} };
}

/** Normalize either the legacy bare `Markup[]` or a v2 envelope into a payload. */
export function parseMarkupsPayload(raw: unknown): MarkupsPayload | null {
  if (Array.isArray(raw)) {
    // Legacy v1: a bare markup array, no layer/calibration metadata.
    return {
      markups: raw as Markup[],
      layers: [],
      activeLayerId: null,
      calibration: EMPTY_CALIBRATION,
      flags: EMPTY_DOC_FLAGS,
      links: EMPTY_DOC_LINKS,
      spaces: EMPTY_DOC_SPACES,
      stitch: EMPTY_STITCH,
      xfdfVault: [],
    };
  }
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    if (Array.isArray(o.markups)) {
      return {
        markups: o.markups as Markup[],
        layers: Array.isArray(o.layers) ? (o.layers as Layer[]) : [],
        activeLayerId: typeof o.activeLayerId === "string" ? o.activeLayerId : null,
        calibration: readCalibration(o),
        // Absent before v3 — a pre-v3 document simply has no unlinked flags.
        flags: parseDocFlags(o.flags) ?? EMPTY_DOC_FLAGS,
        // Absent before links existed — an older document simply has none.
        links: parseDocLinks(o.links) ?? EMPTY_DOC_LINKS,
        spaces: parseDocSpaces(o.spaces) ?? EMPTY_DOC_SPACES,
        // ⚠⚠ This line was MISSING, and `App.tsx`'s reopen guards on
        // `payload?.stitch` — so the guard was permanently false, the restore
        // never ran, and the autosave wrote the empty store back over the file.
        // Opening a document destroyed its stitching. See `parseDocStitch`.
        stitch: parseDocStitch(o.stitch) ?? EMPTY_STITCH,
        // ⚠ No MARKUPS_FORMAT_VERSION bump for this key. The version is
        // INFORMATIONAL — nothing above reads it to decide what to parse, every
        // field is read defensively — so an optional new sibling is compatible
        // in both directions: an older build ignores it, and a newer one treats
        // its absence as "no headers". The owner has flagged format-version
        // churn as expensive to walk back, so it is not spent where it buys
        // nothing.
        headerFooter: (o.headerFooter as HeaderFooterConfig | undefined) ?? null,
        watermark: (o.watermark as WatermarkConfig | undefined) ?? null,
        // Absent before v4. Strings only — anything else in that slot is not
        // XML we wrote and must not be echoed back into an export.
        xfdfVault: Array.isArray(o.xfdfVault)
          ? (o.xfdfVault as unknown[]).filter((v): v is string => typeof v === "string")
          : [],
      };
    }
  }
  return null;
}

/**
 * Read the editable payload back out of PDF bytes — the inverse of
 * `attachPayload`, for callers that have a FILE and no store.
 *
 * ⚠⚠ Defect 31's Split half needs this and Extract does not: Extract runs inside
 * the app, where the six stores hold the live document, while a batch Split runs
 * on bytes that were never opened. Without a reader, "carry the page-indexed data
 * onto each part" has nothing to carry.
 *
 * ⚠ Goes through `readAttachments`, not a second name-tree walk. `attachments.ts`
 * already handles the two places a file spec can hide (page annotations and the
 * document name tree) and the escaped-NUL dedupe key; a private copy here is how
 * two readers come to disagree about the same file.
 *
 * Returns `null` for a file with no payload — the ordinary case for any PDF this
 * app did not write, and not an error.
 */
export async function readMarkupsPayload(bytes: Uint8Array): Promise<MarkupsPayload | null> {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const found = (await readAttachments(buf)).find((a) => a.name === MARKUPS_ATTACHMENT);
  if (!found) return null;
  try {
    return parseMarkupsPayload(JSON.parse(new TextDecoder().decode(found.bytes)));
  } catch {
    // ⚠ A payload we cannot parse is answered as "none", the same as absent.
    // Throwing here would fail a whole batch over one file's damaged attachment.
    return null;
  }
}

/** Embed the editable markup payload (v2 envelope) as a PDF attachment. */
/**
 * Unlink every `/EmbeddedFiles` entry with this name, returning what was
 * detached so the caller can sweep it.
 *
 * ⚠ Only the flat `/Names` array pdf-lib itself writes is walked. A file whose
 * name tree has intermediate `/Kids` nodes is left alone rather than half-
 * rewritten — the entry then survives and the duplicate returns, which is a
 * visible bug rather than a corrupted tree. `attachments.ts`'s `deleteAttachment`
 * has the full recursive walk for the case where that matters.
 */
function detachPayloadEntries(doc: PDFDocument): unknown[] {
  const detached: unknown[] = [];
  const names = doc.context.lookup(doc.catalog.get(PDFName.of("Names")));
  if (!(names instanceof PDFDict)) return detached;
  const ef = doc.context.lookup(names.get(PDFName.of("EmbeddedFiles")));
  if (!(ef instanceof PDFDict)) return detached;
  const arr = doc.context.lookup(ef.get(PDFName.of("Names")));
  if (!(arr instanceof PDFArray)) return detached;

  const keep: unknown[] = [];
  for (let i = 0; i + 1 < arr.size(); i += 2) {
    const key = arr.get(i);
    const spec = arr.get(i + 1);
    // ⚠ The key is a PDF string and is usually HEX (`<FEFF…>`) — comparing its
    // `toString()` never matches the plain name, which reads as "no duplicate
    // found" and leaves the bug in place.
    const text =
      key instanceof PDFHexString || key instanceof PDFString ? key.decodeText() : String(key);
    if (text === MARKUPS_ATTACHMENT) detached.push(spec);
    else keep.push(key, spec);
  }
  if (!detached.length) return detached;
  if (keep.length) ef.set(PDFName.of("Names"), doc.context.obj(keep as never));
  else names.delete(PDFName.of("EmbeddedFiles"));

  /**
   * ⚠⚠ **AND OUT OF `/AF`, OR THE SWEEP CANNOT COLLECT IT.** A filespec an
   * associated-files array still names is REACHABLE, so `sweepOrphans` correctly
   * refuses to remove it and the superseded payload stays in the file — with
   * `/AF` then growing by one per save, which is the same accumulation moved one
   * dictionary along. `attachments.ts`'s `deleteAttachment` records this exact
   * trap; measured here as `catalog /AF entries=2` after a single re-save while
   * the name tree correctly held one.
   */
  const ours = new Set(detached.map((d) => String(d)));
  for (const holder of [doc.catalog, ...doc.getPages().map((pg) => pg.node)]) {
    const afRaw = holder.get(PDFName.of("AF"));
    const af = afRaw ? doc.context.lookup(afRaw) : undefined;
    if (!(af instanceof PDFArray)) continue;
    const kept = af.asArray().filter((sp) => !ours.has(String(sp)));
    if (kept.length === af.size()) continue;
    // An empty `/AF` claims the document has associated files when it has none.
    if (kept.length) holder.set(PDFName.of("AF"), doc.context.obj(kept as never));
    else holder.delete(PDFName.of("AF"));
  }
  return detached;
}

/**
 * Write the editable-markup payload, REPLACING any copy already in the file.
 *
 * ⚠⚠⚠ **THIS USED TO APPEND, AND ON EVERY EXPORT.** `doc.attach()` pushes a new
 * entry; nothing removed the old one. Re-exporting a file this app had already
 * produced left **two `/EmbeddedFiles` entries with the identical key** — three
 * after the next save, one more each time. Measured 2026-09-07: 1 re-export → 2
 * raw entries, 2 re-exports → 3.
 *
 * ⚠⚠ **Two entries with the same key in a name tree is MALFORMED**, so which one
 * a reader returns is undefined by the spec. Ours returned the OLDEST — so a
 * re-export carrying a NEW watermark config wrote it into an entry nobody reads:
 * *the mark was drawn into the page and not recorded, which is a watermark the
 * app can no longer remove.* That contradicts this feature's own rule that a
 * stamp is CONFIGURATION and not baked content.
 *
 * ⚠ It hid behind a convenient result: reading the payload back after a
 * re-export returned the original markups, which looks like preservation. It was
 * the old entry winning, and the reader in `attachments.ts` DEDUPES by name, so
 * the instrument most likely to be reached for reports one attachment either
 * way. `wordlistCompleteness`-style, the guard for this counts RAW entries.
 *
 * ⚠ Existing files keep their accumulated duplicates until their next write,
 * which cleans them naturally. There is no migration and that is deliberate:
 * rewriting every file this app has produced is a separate decision.
 */
export async function attachPayload(doc: PDFDocument, p: MarkupsPayload): Promise<void> {
  const detached = detachPayloadEntries(doc);
  const payload: MarkupsPayload & { version: number } = { version: MARKUPS_FORMAT_VERSION, ...p };
  await doc.attach(new TextEncoder().encode(JSON.stringify(payload)), MARKUPS_ATTACHMENT, {
    mimeType: "application/json",
    description: "Amalgative editable markups",
  });
  /**
   * ⚠ Unlinking is not removing — pdf-lib's `save()` writes every indirect
   * object in the context, referenced or not, so the superseded filespec and its
   * stream would stay in the file and the byte cost would accumulate exactly as
   * the duplicate entries did. Swept the same way the outline rewrite above
   * sweeps its old tree.
   * ⚠ AFTER the attach, so the new entry is reachable and cannot be collected.
   */
  if (detached.length) sweepOrphans(doc, transitiveClosure(doc, detached));
}
