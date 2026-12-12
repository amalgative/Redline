import type { Command } from "./history";
import type { Layer, LayerId } from "../scene/layer";
import type { Markup } from "../scene/markup";
import { sceneOf, useSceneStore } from "../../state/sceneStore";

/**
 * Layer commands. Structural layer changes are undoable (invariant §4 — all
 * scene mutations route through the command bus) and round-trip via the scene
 * store's `layers`. Switching the ACTIVE layer is view state (like the active
 * tool / selection) and stays off the undo stack — see `setActiveLayer`.
 *
 * Each targets a specific document (docId) so one undo engine serves many docs.
 */

const layersOf = (docId: string): Layer[] =>
  sceneOf(useSceneStore.getState(), docId).layers;

/** Append a new layer; undo removes it. */
export class AddLayerCommand implements Command {
  readonly label = "Add layer";
  constructor(
    private readonly docId: string,
    private readonly layer: Layer,
  ) {}

  do(): void {
    const store = useSceneStore.getState();
    store.setLayers(this.docId, [...layersOf(this.docId), this.layer]);
    store.setActiveLayer(this.docId, this.layer.id);
  }

  undo(): void {
    const store = useSceneStore.getState();
    store.setLayers(
      this.docId,
      layersOf(this.docId).filter((l) => l.id !== this.layer.id),
    );
  }
}

/** Patch a layer's fields (name / visible / locked / printable / colorHint). */
export class UpdateLayerCommand implements Command {
  readonly label = "Update layer";
  private readonly before: Layer | undefined;

  constructor(
    private readonly docId: string,
    private readonly id: LayerId,
    private readonly patch: Partial<Omit<Layer, "id">>,
  ) {
    this.before = layersOf(docId).find((l) => l.id === id);
  }

  private apply(patch: Partial<Omit<Layer, "id">>): void {
    const store = useSceneStore.getState();
    store.setLayers(
      this.docId,
      layersOf(this.docId).map((l) => (l.id === this.id ? { ...l, ...patch } : l)),
    );
  }

  do(): void {
    this.apply(this.patch);
  }

  undo(): void {
    if (!this.before) return;
    this.apply(this.before);
  }
}

/**
 * Delete a layer; markups on it are reassigned to `reassignTo` (another layer id
 * or null = base document layer). Undo restores the layer AND the reassigned
 * markups' original layerId.
 */
export class DeleteLayerCommand implements Command {
  readonly label = "Delete layer";
  private readonly beforeLayers: Layer[];
  private readonly beforeActive: LayerId | null;
  private readonly movedIds: string[];

  constructor(
    private readonly docId: string,
    private readonly id: LayerId,
    private readonly reassignTo: LayerId | null,
  ) {
    const scene = sceneOf(useSceneStore.getState(), docId);
    this.beforeLayers = scene.layers;
    this.beforeActive = scene.activeLayerId;
    this.movedIds = scene.markups.filter((m) => m.layerId === id).map((m) => m.id);
  }

  do(): void {
    const store = useSceneStore.getState();
    const moved = new Set(this.movedIds);
    for (const m of sceneOf(store, this.docId).markups) {
      if (moved.has(m.id)) store.replaceMarkup(this.docId, { ...m, layerId: this.reassignTo });
    }
    store.setLayers(this.docId, layersOf(this.docId).filter((l) => l.id !== this.id));
    if (this.beforeActive === this.id) store.setActiveLayer(this.docId, this.reassignTo);
  }

  undo(): void {
    const store = useSceneStore.getState();
    store.setLayers(this.docId, this.beforeLayers);
    const moved = new Set(this.movedIds);
    for (const m of sceneOf(store, this.docId).markups) {
      if (moved.has(m.id)) store.replaceMarkup(this.docId, { ...m, layerId: this.id });
    }
    store.setActiveLayer(this.docId, this.beforeActive);
  }
}

/** Reorder the layer list (drag in the panel). Undo restores prior order. */
export class ReorderLayersCommand implements Command {
  readonly label = "Reorder layers";
  private readonly before: Layer[];

  constructor(
    private readonly docId: string,
    private readonly after: Layer[],
  ) {
    this.before = layersOf(docId);
  }

  do(): void {
    useSceneStore.getState().setLayers(this.docId, this.after);
  }

  undo(): void {
    useSceneStore.getState().setLayers(this.docId, this.before);
  }
}

/** Assign markups to a layer (or null). Undo restores each markup's old layerId. */
export class AssignMarkupsToLayerCommand implements Command {
  readonly label = "Assign to layer";
  private readonly before: Markup[];

  constructor(
    private readonly docId: string,
    ids: string[],
    private readonly layerId: LayerId | null,
  ) {
    const wanted = new Set(ids);
    this.before = sceneOf(useSceneStore.getState(), docId).markups.filter((m) => wanted.has(m.id));
  }

  do(): void {
    const store = useSceneStore.getState();
    for (const m of this.before) store.replaceMarkup(this.docId, { ...m, layerId: this.layerId });
  }

  undo(): void {
    const store = useSceneStore.getState();
    for (const m of this.before) store.replaceMarkup(this.docId, m);
  }
}
