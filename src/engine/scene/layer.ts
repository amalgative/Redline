/**
 * Markup layer model. A layer groups markups for organization + bulk
 * show/hide/lock. Flat for now (spec §layers wants a nested OCG tree later; the
 * markup→layer binding is a single `layerId` string, so a flat list is the
 * natural first cut — mirrors how Bookmarks shipped read-only before CRUD).
 *
 * Layer show/hide/lock COMPOSE over the per-markup `hidden`/`locked` flags
 * (plan handoff): layer-hidden OR markup-hidden → not drawn; layer-locked OR
 * markup-locked → not editable. See effectiveHidden/effectiveLocked below.
 */
import type { Markup } from "./markup";

export type LayerId = string;

export interface Layer {
  id: LayerId;
  name: string;
  /** Layer-level visibility. false → every markup on the layer is hidden. */
  visible: boolean;
  /** Layer-level lock. true → every markup on the layer is non-editable. */
  locked: boolean;
  /** Included when flattening/printing (Phase 5 print subsystem honors this). */
  printable: boolean;
  /** Optional UI swatch to visually group related layers in the panel. */
  colorHint?: string;
}

export const newLayerId = (): LayerId => crypto.randomUUID();

/** Name every document seeds its first layer with. */
export const DEFAULT_LAYER_NAME = "Layer 1";

/** Build a fresh layer with sensible defaults. */
export function makeLayer(name: string, id: LayerId = newLayerId()): Layer {
  return { id, name, visible: true, locked: false, printable: true };
}

/** The default single layer a new/legacy document starts with. */
export function defaultLayers(): Layer[] {
  return [makeLayer(DEFAULT_LAYER_NAME)];
}

/** Index a layer list by id for O(1) lookups in hot paths. */
export function layerMap(layers: Layer[]): Map<LayerId, Layer> {
  const m = new Map<LayerId, Layer>();
  for (const l of layers) m.set(l.id, l);
  return m;
}

/**
 * Effective visibility gate: a markup is hidden if its own `hidden` flag is set
 * OR its layer is not visible. Markups with no layer (or an unknown layerId)
 * fall through to their own flag only (base-document layer is always visible).
 */
export function effectiveHidden(m: Markup, byId: Map<LayerId, Layer>): boolean {
  if (m.hidden) return true;
  if (m.layerId == null) return false;
  const layer = byId.get(m.layerId);
  return layer ? !layer.visible : false;
}

/**
 * Effective lock gate: a markup is locked if its own `locked` flag is set OR its
 * layer is locked. Same fall-through as effectiveHidden for unlayered markups.
 */
export function effectiveLocked(m: Markup, byId: Map<LayerId, Layer>): boolean {
  if (m.locked) return true;
  if (m.layerId == null) return false;
  const layer = byId.get(m.layerId);
  return layer ? layer.locked : false;
}
