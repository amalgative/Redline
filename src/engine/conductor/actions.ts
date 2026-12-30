import { registerCoreActions } from "./actions/core";
import { registerPageActions } from "./actions/pages";
import { registerMarkupActions } from "./actions/markups";
import { registerNavigationActions } from "./actions/navigation";
import { registerSetsAndBatchActions } from "./actions/setsAndBatch";
import { registerBatchActions } from "./actions/batchActions";
import { registerExportActions } from "./actions/exportActions";
import { registerDocumentAndExportActions } from "./actions/documentAndExport";
import { registerVdcActions } from "./actions/vdcActions";

/**
 * The concrete action set registered on the conductor (spec §33/§61). Reads are
 * pure queries of serializable state; mutations route through the command bus so
 * everything AI does stays undoable. All geometry is CANONICAL PDF points, Y-up,
 * origin bottom-left (plan.md §3) — the same space the tools and exporter use.
 *
 * `docId` defaults to the active document everywhere, so a caller can drive the
 * foreground doc without tracking ids.
 */

let registered = false;

export function registerConductorActions(): void {
  if (registered) return;
  registered = true;
  registerCoreActions();
  registerPageActions();
  registerMarkupActions();
  registerNavigationActions();
  registerSetsAndBatchActions();
  registerBatchActions();
  registerExportActions();
  registerDocumentAndExportActions();
  registerVdcActions();
}
