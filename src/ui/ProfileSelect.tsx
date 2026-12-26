import { useEffect } from "react";
import { useProfilesStore } from "../state/profilesStore";
import { promptAction } from "../state/promptStore";
import { discoverProfiles } from "../engine/settings/profileDiscovery";
import { Select } from "./common/Select";
import { ViewIcon } from "./icons";
import { useT } from "./useT";

const SAVE_PROFILE = "__save_profile__";
/** ⚠ Prefixed so a role view's id can never collide with a saved profile's UUID. */
const VIEW_PREFIX = "view:";

/**
 * Workspace-profile quick-switch (lives at the far right of the menu bar).
 *
 * ## ⚠⚠ TWO KINDS OF ENTRY, AND THEY ARE NOT THE SAME THING
 *
 * - A **role workspace** (spec §23, `Feature_list.md:17-19`) merges a LAYOUT:
 *   which panels and tool groups are on screen. The five built-in roles are
 *   always here; the `.amedprofile` registry adds whatever the user dropped into
 *   the config directory.
 * - A **saved profile** is a snapshot of the WHOLE workspace (settings, open
 *   side panel, drawer width, and Markups List layout), and applying one
 *   restores everything — theme, signature, custom tools, and panel layout.
 *
 * ⚠ They are listed apart, with the roles first, because one is reversible by
 * picking another role and the other is not. `engine/settings/rolePresets.ts`
 * holds the full argument for why they were not merged into one list.
 *
 * The sentinel option prompts for a profile name via `promptAction` and saves
 * the current workspace as a new profile.
 */
export function ProfileSelect() {
  const t = useT();
  const profiles = useProfilesStore((s) => s.profiles);
  const registry = useProfilesStore((s) => s.registry);
  const activeProfileId = useProfilesStore((s) => s.activeProfileId);
  const activeViewId = useProfilesStore((s) => s.activeViewId);
  const activeProfile = profiles.find((p) => p.id === activeProfileId);
  const activeView = registry.find((v) => v.id === activeViewId);

  /**
   * ⚠ Scan the registry once, when the menu bar mounts.
   *
   * `App.tsx` would be the conventional home for a boot hook and is deliberately
   * not used: the scan cannot fail (`discoverProfiles` never rejects — the five
   * presets are the fallback), and this component plus the Profile Creator are
   * the only two surfaces a discovered view reaches a user through. Keeping it
   * here also keeps the feature out of a file three other things are editing.
   */
  useEffect(() => {
    let live = true;
    void discoverProfiles().then((reg) => {
      if (live) useProfilesStore.getState().setRegistry(reg.views, reg.warnings);
    });
    return () => {
      live = false;
    };
  }, []);

  const onPick = (id: string) => {
    if (id === SAVE_PROFILE) {
      void promptAction({
        title: t("profsel.saveTitle"),
        message: t("profsel.saveMsg"),
        label: t("profsel.nameLabel"),
        initial: `Profile ${profiles.length + 1}`,
        confirmLabel: t("profsel.save"),
      }).then((name) => {
        if (name && name.trim()) useProfilesStore.getState().saveCurrent(name);
      });
      return;
    }
    if (id.startsWith(VIEW_PREFIX)) {
      useProfilesStore.getState().applyView(id.slice(VIEW_PREFIX.length));
      return;
    }
    useProfilesStore.getState().apply(id);
  };

  /**
   * ⚠ The trigger names the SAVED profile when there is one, and falls back to
   * the role. A saved profile replaced every setting the role's layout sits on
   * top of, so it is the larger claim about what the user is looking at.
   */
  const label = activeProfile?.name ?? activeView?.name ?? t("profsel.label");

  return (
    <Select
      value={activeProfile ? activeProfileId! : activeView ? `${VIEW_PREFIX}${activeView.id}` : ""}
      buttonLabel={
        <span className="sb-profile-label">
          <ViewIcon id="profiles" />
          {label}
        </span>
      }
      tooltip={t("profsel.aria")}
      tooltipPlacement="bottom"
      ariaLabel={t("profsel.aria")}
      options={[
        ...registry.map((v) => ({ value: `${VIEW_PREFIX}${v.id}`, label: v.name })),
        ...profiles.map((p) => ({ value: p.id, label: p.name })),
        { value: SAVE_PROFILE, label: t("profsel.saveCurrent") },
      ]}
      onChange={onPick}
    />
  );
}
