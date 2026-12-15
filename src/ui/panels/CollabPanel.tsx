import { useSettingsStore } from "../../state/settingsStore";
import { Toggle } from "../common/Toggle";
import { PanelMenu, usePanelMenu } from "./panelMenu";
import type { ContextMenuItem } from "../common/ContextMenu";
import { HuddlesPanel, openHuddlesDialog } from "../huddles/HuddlesPanel";
import { useHuddleStore } from "../huddleSession";
import { BACKGROUND_CHECK_HINT } from "../huddles/huddlesModel";

/**
 * The Huddles panel's host — `spec.md` §63.5, `docs/COLLAB_PLAN.md` H1.9: *"Replaces
 * today's Collaboration panel and its list of saved rooms."* The panel id stays
 * `collaboration` (saved layouts name it); its label is "Huddles".
 *
 * ⚠⚠ H1.9 (owner, 2026-09-23) DROPPED the saved-rooms list and its editor, here and in
 * Settings ▸ Server. The single-room session underneath (`useCollabSession.ts`) is NOT
 * deleted by this change: the canvas cursors and the Markups List's displaced badge still
 * read its store. Its four probes were ported to Huddles in the same step
 * (`probe-collabpanel`, `probe-h127-tworoom`, `probe-collab-reconnect`) or retired with the
 * reason (`probe-cloud-ticket` — cloud Huddles are not in 0.7.3, §63.9). The rooms list's
 * history — why it was `preview`, what each probe discharged — is in git at the commit
 * before H1.9 and in `HANDOFF*.md`; it is not repeated here because none of it describes
 * code that still exists.
 *
 * ⚠ The switch: `collab.enabled` used to mean "the client may dial at all". Huddles dial
 * only when the person acts, so its ONE remaining job is the background ask of §63.10's
 * offer (`huddles/carryOfferWatch.ts`) — and it is labelled as exactly that (owner,
 * 2026-09-23). Off by default: a feature that dials out on its own is opt-in. ⚠ It is
 * stored as `collab.backgroundCheck`, a NEW key, so a 0.7.2 tick of the old switch does
 * not carry into the new meaning (owner, 2026-09-23 — see the schema).
 */
export function CollabPanel() {
  const enabled = useSettingsStore((s) => s.settings.collab.backgroundCheck);
  const update = useSettingsStore((s) => s.update);
  const phase = useHuddleStore((s) => s.phase);
  /* The background is a menu surface too (`panelMenu.test.ts`): Start and Join are what a
     person wants from an empty panel. */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    { label: "Start a Huddle…", onClick: () => openHuddlesDialog({ kind: "start" }) },
    { label: "Join a Huddle…", onClick: () => openHuddlesDialog({ kind: "join" }) },
  ];

  return (
    <div className="pnl-body pnl-body--pad" data-testid="collab-panel" onContextMenu={bgMenu.open}>
      <HuddlesPanel />
      {phase !== "in" ? (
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
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
