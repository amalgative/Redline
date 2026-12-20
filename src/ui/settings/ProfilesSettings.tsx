import { useState } from "react";
import { confirmAction } from "../../state/confirmStore";
import { STARTER_WORKSPACE_PRESETS, useProfilesStore, type Profile } from "../../state/profilesStore";
import type { PanelId } from "../shell/ShellContext";
import { TOGGLEABLE } from "../shell/dockLayout";
import { ProfileCreator } from "../ProfileCreator";

function describeProfileApply(p: Profile): string {
  const ws = p.workspace;
  if (!ws) return "Apply saved settings";
  const panels = ws.openPanels
    .map((id) => (id in TOGGLEABLE ? TOGGLEABLE[id as PanelId].title : id))
    .join(", ");
  const parts = [
    panels ? `Panels: ${panels}` : "No side panels open",
    ws.markupsCollapsed ? "Markups List collapsed" : `Markups List ${ws.markupsHeight}px`,
  ];
  return `Apply saved workspace (${parts.join(" · ")})`;
}

/** Saved full-workspace profiles & `.amedprofile` role workspace creator. */
export function ProfilesSettings() {
  const profiles = useProfilesStore((s) => s.profiles);
  const activeProfileId = useProfilesStore((s) => s.activeProfileId);
  const [newProfileName, setNewProfileName] = useState("");

  return (
    <section>
      <p className="hint">
        Profiles store a complete workspace snapshot (settings, open side panels, drawer width, and Markups List columns/layout) for instant switching.
      </p>

      <h4>Saved profiles</h4>
      {profiles.length === 0 && (
        <p className="hint">No profiles yet — save the current workspace below.</p>
      )}
      {profiles.map((p) => (
        <div className="frow profile-row" key={p.id}>
          <input
            className="profile-name"
            type="text"
            value={p.name}
            aria-label={`Profile name for ${p.name}`}
            onChange={(e) => useProfilesStore.getState().rename(p.id, e.target.value)}
          />
          {activeProfileId === p.id && <span className="profile-active">active</span>}
          <span className="profile-actions">
            <button className="tool" title={describeProfileApply(p)}
              onClick={() => useProfilesStore.getState().apply(p.id)}>Apply</button>
            <button className="tool" title="Overwrite with the current workspace"
              onClick={() => useProfilesStore.getState().overwrite(p.id)}>Update</button>
            <button
              type="button"
              className="tool danger"
              onClick={async () => {
                if (
                  await confirmAction({
                    message: `Delete profile “${p.name || "Untitled"}”?`,
                    confirmLabel: "Delete",
                  })
                ) {
                  useProfilesStore.getState().remove(p.id);
                }
              }}
            >
              Delete
            </button>
          </span>
        </div>
      ))}

      <h4>Starter workspace presets</h4>
      <p className="hint">
        Save and apply a ready-made multi-panel layout tailored to your workflow.
      </p>
      <div className="pnl-btnrow pnl-btnrow--wrap" data-testid="starter-workspace-presets">
        {STARTER_WORKSPACE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="tool"
            data-testid={`starter-profile-${preset.id}`}
            title={preset.description}
            onClick={() => useProfilesStore.getState().saveStarterPreset(preset.id)}
          >
            + {preset.name}
          </button>
        ))}
      </div>

      <h4>Save current workspace</h4>
      <div className="frow">
        <input
          className="profile-name"
          type="text"
          placeholder="Profile name"
          aria-label="New profile name"
          value={newProfileName}
          onChange={(e) => setNewProfileName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && newProfileName.trim()) {
              useProfilesStore.getState().saveCurrent(newProfileName);
              setNewProfileName("");
            }
          }}
        />
        <button
          className="tool"
          disabled={!newProfileName.trim()}
          onClick={() => {
            useProfilesStore.getState().saveCurrent(newProfileName);
            setNewProfileName("");
          }}
        >
          Save as new
        </button>
      </div>

      {/*
        ⚠ spec §23 / `Feature_list.md:17-19` — the five role workspaces,
        the `.amedprofile` registry and the drag-and-drop Creator. A
        SECOND axis, not more of the list above: a saved profile
        replaces the whole settings template, a role view merges a
        layout. `engine/settings/rolePresets.ts` carries the argument.
      */}
      <ProfileCreator />
    </section>
  );
}
