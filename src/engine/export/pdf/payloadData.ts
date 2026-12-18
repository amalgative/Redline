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
import { sanitizeModel3DState, type Model3DPersistedState } from "../../model3d/section";
import type { QuantitySnapshot } from "../../measure/quantityAudit";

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
  /** Stitching regions, matchlines and pairings (§1742-1760). Not markups. */
  stitch?: DocStitch;
  /** Headers & Footers (§267-271). Optional — absent means none. */
  headerFooter?: HeaderFooterConfig | null;
  /** Watermark configuration. Optional — absent means none. */
  watermark?: WatermarkConfig | null;
  /** Persisted 3D viewpoints, section cuts, and camera mode keyed by model label. */
  model3d?: Model3DPersistedState;
  /** XFDF rule R5 passthrough vault: verbatim XML of unknown annotations. */
  xfdfVault: string[];
  /** Historical quantity baselines captured manually or before slip-sheeting. */
  quantitySnapshots?: QuantitySnapshot[];
}

function readOrigin(v: unknown): PageOrigin | null {
  const o = v as { point?: { x?: unknown; y?: unknown }; angleDeg?: unknown } | null | undefined;
  if (!o || typeof o.point?.x !== "number" || typeof o.point?.y !== "number" || typeof o.angleDeg !== "number") {
    return null;
  }
  if (!Number.isFinite(o.point.x) || !Number.isFinite(o.point.y) || !Number.isFinite(o.angleDeg)) return null;
  return { point: { x: o.point.x, y: o.point.y }, angleDeg: o.angleDeg };
}

/** Read a saved calibration, accepting the new object OR the old per-page record. */
function readCalibration(o: Record<string, unknown>): DocCalibration {
  const c = o.calibration;
  if (c && typeof c === "object" && "pages" in (c as object)) {
    const dc = c as { default?: unknown; pages?: unknown; regions?: unknown; origins?: unknown };
    const origins: Record<number, PageOrigin> = {};
    if (dc.origins && typeof dc.origins === "object") {
      for (const [k, v] of Object.entries(dc.origins as Record<string, unknown>)) {
        const orig = readOrigin(v);
        if (orig) origins[Number(k)] = orig;
      }
    }
    const regions = (Array.isArray(dc.regions) ? (dc.regions as DocCalibration["regions"]) : []).map((r) => {
      if (!("origin" in r)) return r;
      const orig = readOrigin((r as { origin?: unknown }).origin);
      if (orig) return { ...r, origin: orig };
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
  if (o.calibrations && typeof o.calibrations === "object") {
    return { regions: [], default: null, pages: o.calibrations as Record<number, ScaleCalibration> };
  }
  return { regions: [], default: null, pages: {} };
}

/** Normalize either the legacy bare `Markup[]` or a v2+ envelope into a payload. */
export function parseMarkupsPayload(raw: unknown): MarkupsPayload | null {
  if (Array.isArray(raw)) {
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
        flags: parseDocFlags(o.flags) ?? EMPTY_DOC_FLAGS,
        links: parseDocLinks(o.links) ?? EMPTY_DOC_LINKS,
        spaces: parseDocSpaces(o.spaces) ?? EMPTY_DOC_SPACES,
        stitch: parseDocStitch(o.stitch) ?? EMPTY_STITCH,
        headerFooter: (o.headerFooter as HeaderFooterConfig | undefined) ?? null,
        watermark: (o.watermark as WatermarkConfig | undefined) ?? null,
        model3d: sanitizeModel3DState(o.model3d),
        xfdfVault: Array.isArray(o.xfdfVault)
          ? (o.xfdfVault as unknown[]).filter((v): v is string => typeof v === "string")
          : [],
        ...(Array.isArray(o.quantitySnapshots) && o.quantitySnapshots.length
          ? { quantitySnapshots: o.quantitySnapshots as QuantitySnapshot[] }
          : {}),
      };
    }
  }
  return null;
}
