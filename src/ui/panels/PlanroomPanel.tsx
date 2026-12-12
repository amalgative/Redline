import { PanelMenu, usePanelMenu } from "./panelMenu";
import type { ContextMenuItem } from "../common/ContextMenu";
import { PlanroomView, openPlanroomDialog } from "../planroom/PlanroomView";
import { refreshPlanroom, usePlanroomStore } from "../planroomSession";
import { mayTakePlanroom } from "../../ipc/planroomProtocol";

/**
 * The Plan Room panel's host — `spec.md` §64, `docs/COLLAB_PLAN.md` Phase P1. Its rows and
 * their menus live in `planroom/PlanroomView.tsx`, `huddles/HuddlesPanel.tsx`'s layout for the
 * same reason: the panel is several dialogs and a session, and `panels/` holds the host.
 *
 * ⚠ The background is a menu surface too (`panelMenu.test.ts`): outside a Plan Room, Create
 * and Join are what a person wants from an empty panel; inside one, adding files and a new
 * folder at the top — the verbs that act without a row.
 */
export function PlanroomPanel() {
  const phase = usePlanroomStore((s) => s.phase);
  const role = usePlanroomStore((s) => s.summary?.role);
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = phase === "in"
    ? [
        ...(role && mayTakePlanroom(role, "addFile") ? [{ label: "Add files…", onClick: () => openPlanroomDialog({ kind: "add", folder: "/" }) }] : []),
        ...(role && mayTakePlanroom(role, "editFolders") ? [{ label: "New folder…", onClick: () => openPlanroomDialog({ kind: "newFolder", parent: "/" }) }] : []),
        { label: "Refresh", onClick: () => void refreshPlanroom() },
      ]
    : [
        { label: "Create a Plan Room…", onClick: () => openPlanroomDialog({ kind: "create" }) },
        { label: "Join a Plan Room…", onClick: () => openPlanroomDialog({ kind: "join" }) },
      ];

  return (
    <div className="pnl-body pnl-body--pad" data-testid="planroom-host" onContextMenu={bgMenu.open}>
      <PlanroomView />
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
