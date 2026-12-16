import { useEffect, useState } from "react";
import { useSettingsStore } from "../../state/settingsStore";
import { Toggle } from "../common/Toggle";
import { PanelMenu, usePanelMenu } from "./panelMenu";
import type { ContextMenuItem } from "../common/ContextMenu";
import { HuddlesPanel, openHuddlesDialog } from "../huddles/HuddlesPanel";
import { useHuddleStore } from "../huddleSession";
import { BACKGROUND_CHECK_HINT } from "../huddles/huddlesModel";
import { PlanroomView, openPlanroomDialog } from "../planroom/PlanroomView";
import { refreshPlanroom, usePlanroomStore } from "../planroomSession";
import { mayTakePlanroom } from "../../ipc/planroomProtocol";
import { ServerAccountSection } from "../settings/ServerAccountSection";

type CollabTab = "huddles" | "planroom" | "server";

/**
 * The Collaboration panel host — unifies Huddles, Plan Room, and Server Account
 * into one tabbed collaboration panel (`id: "collaboration"`, visible on both
 * desktop and web builds).
 */
export function CollabPanel() {
  const enabled = useSettingsStore((s) => s.settings.collab.backgroundCheck);
  const update = useSettingsStore((s) => s.update);
  const huddlePhase = useHuddleStore((s) => s.phase);
  const huddleUnread = useHuddleStore((s) => s.chatUnread);
  const planroomPhase = usePlanroomStore((s) => s.phase);
  const planroomRole = usePlanroomStore((s) => s.summary?.role);
  const planroomUnread = usePlanroomStore((s) => s.chatUnread);

  const [tab, setTab] = useState<CollabTab>(() =>
    planroomPhase === "in" && huddlePhase !== "in" ? "planroom" : "huddles",
  );

  // Auto-focus the tab whose session just entered "in" state.
  useEffect(() => {
    if (huddlePhase === "in" && planroomPhase !== "in") setTab("huddles");
  }, [huddlePhase, planroomPhase]);
  useEffect(() => {
    if (planroomPhase === "in" && huddlePhase !== "in") setTab("planroom");
  }, [planroomPhase, huddlePhase]);

  const isHttpsWeb =
    typeof window !== "undefined" && window.location?.protocol === "https:";

  /* The background is a menu surface too (`panelMenu.test.ts`). */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] =
    tab === "planroom"
      ? planroomPhase === "in"
        ? [
            ...(planroomRole && mayTakePlanroom(planroomRole, "addFile")
              ? [{ label: "Add files…", onClick: () => openPlanroomDialog({ kind: "add", folder: "/" }) }]
              : []),
            ...(planroomRole && mayTakePlanroom(planroomRole, "editFolders")
              ? [{ label: "New folder…", onClick: () => openPlanroomDialog({ kind: "newFolder", parent: "/" }) }]
              : []),
            { label: "Refresh", onClick: () => void refreshPlanroom() },
          ]
        : [
            { label: "Create a Plan Room…", onClick: () => openPlanroomDialog({ kind: "create" }) },
            { label: "Join a Plan Room…", onClick: () => openPlanroomDialog({ kind: "join" }) },
          ]
      : [
          { label: "Start a Huddle…", onClick: () => openHuddlesDialog({ kind: "start" }) },
          { label: "Join a Huddle…", onClick: () => openHuddlesDialog({ kind: "join" }) },
          { label: "Create a Plan Room…", separatorBefore: true, onClick: () => { setTab("planroom"); openPlanroomDialog({ kind: "create" }); } },
          { label: "Join a Plan Room…", onClick: () => { setTab("planroom"); openPlanroomDialog({ kind: "join" }); } },
        ];

  return (
    <div className="pnl-body pnl-body--pad" data-testid="collab-panel" onContextMenu={bgMenu.open}>
      <div className="pnl-sig-tabs" role="tablist" aria-label="Collaboration sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "huddles"}
          className={tab === "huddles" ? "tool active" : "tool"}
          data-testid="collab-tab-huddles"
          onClick={() => setTab("huddles")}
        >
          <span>Huddles</span>
          {huddleUnread > 0 ? <span className="pnl-badge">{huddleUnread > 99 ? "99+" : huddleUnread}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "planroom"}
          className={tab === "planroom" ? "tool active" : "tool"}
          data-testid="collab-tab-planroom"
          onClick={() => setTab("planroom")}
        >
          <span>Plan Room</span>
          {planroomUnread > 0 ? <span className="pnl-badge">{planroomUnread > 99 ? "99+" : planroomUnread}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "server"}
          className={tab === "server" ? "tool active" : "tool"}
          data-testid="collab-tab-server"
          onClick={() => setTab("server")}
        >
          Server
        </button>
      </div>

      {tab === "huddles" ? (
        <>
          <HuddlesPanel />
          {huddlePhase !== "in" ? (
            <div className="pnl-section" data-testid="collab-enabled">
              {/* ⚠ The explanation is a HINT LINE, not the toggle's `note`: a note never shrinks,
                  so a sentence ran out of the panel (found by the support site's screenshots). */}
              <Toggle
                label="Check my Huddles in the background"
                checked={enabled}
                onChange={(v) => update((s) => ({ ...s, collab: { ...s.collab, backgroundCheck: v } }))}
              />
              <p className="hint">{BACKGROUND_CHECK_HINT}</p>
            </div>
          ) : null}
        </>
      ) : null}

      {tab === "planroom" ? (
        <div data-testid="planroom-host">
          <PlanroomView />
        </div>
      ) : null}

      {tab === "server" ? (
        <div className="pnl-section" data-testid="collab-server-tab">
          {isHttpsWeb ? (
            <p className="hint">
              Web browsers connect to HTTPS (https:// / wss://) Amalgative Servers. To reach an http:// LAN server, use the desktop app.
            </p>
          ) : null}
          <ServerAccountSection />
        </div>
      ) : null}

      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
