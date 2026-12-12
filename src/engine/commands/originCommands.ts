import type { Command } from "./history";
import type { PageOrigin } from "../measure/pageOrigin";
import { useCalibrationStore } from "../../state/calibrationStore";

/** Which origin a command changes: a page's, or one Viewport's. */
export type OriginTarget = { page: number } | { regionId: string };

function currentOrigin(docId: string, target: OriginTarget): PageOrigin | null {
  const dc = useCalibrationStore.getState().ofDoc(docId);
  if ("regionId" in target) return dc.regions.find((r) => r.id === target.regionId)?.origin ?? null;
  return dc.origins?.[target.page] ?? null;
}

function writeOrigin(docId: string, target: OriginTarget, origin: PageOrigin | null): void {
  const store = useCalibrationStore.getState();
  if ("regionId" in target) store.setRegionOrigin(docId, target.regionId, origin);
  else store.setPageOrigin(docId, target.page, origin);
}

/**
 * §43.1.1 — set, move or clear an origin as ONE undoable step.
 *
 * ⚠ It captures only the ONE origin it changes, not the document's calibration.
 * `FlagsCommand` snapshots its whole store; doing that here would make undoing an
 * origin also undo any scale set since — a calibration the user never asked to lose.
 */
export class SetOriginCommand implements Command {
  readonly label: string;
  private readonly before: PageOrigin | null;

  constructor(
    private readonly docId: string,
    private readonly target: OriginTarget,
    private readonly next: PageOrigin | null,
  ) {
    this.before = currentOrigin(docId, target);
    this.label = next === null ? "Clear origin" : this.before === null ? "Set origin" : "Move origin";
  }

  get detail(): string {
    return "regionId" in this.target ? "viewport" : `page ${this.target.page + 1}`;
  }

  do(): void {
    writeOrigin(this.docId, this.target, this.next);
  }

  undo(): void {
    writeOrigin(this.docId, this.target, this.before);
  }
}
