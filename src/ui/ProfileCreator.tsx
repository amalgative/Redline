import { useCallback, useEffect, useRef, useState } from "react";
import { useProfilesStore } from "../state/profilesStore";
import { useSettingsStore } from "../state/settingsStore";
import {
  ALL_PANEL_IDS,
  ALL_TOOL_GROUP_IDS,
  panelVisibility,
  toolGroupVisibility,
  type WorkspaceView,
} from "../engine/settings/rolePresets";
import { parseProfileFile, profileFileName } from "../engine/settings/profileRegistry";
import { discoverProfiles, exportProfile } from "../engine/settings/profileDiscovery";
import { profileRegistryDir } from "../ipc/commands";
import { ACTIVITY_PANELS } from "./panels/activityPanels";
import { TOOL_GROUPS } from "./toolList";
import { Select } from "./common/Select";
import { useT } from "./useT";

/**
 * The visual drag-and-drop **Profile Creator** of `Feature_list.md:19`:
 *
 *   > visual drag-and-drop Profile Creator UI (build, import, and export custom
 *   > layout views)
 *
 * Lives in Settings ▸ General ▸ Profiles, under the saved-snapshot rows that
 * were already there.
 *
 * ## ⚠⚠ DRAG IS NOT THE ONLY WAY TO MOVE A ROW, AND THAT IS DELIBERATE
 *
 * Every row carries a button that does what the drag does. Three reasons, and
 * the first is the one that matters:
 *
 * 1. **HTML5 drag-and-drop cannot be driven reliably from a probe.** Playwright
 *    synthesises mouse events; `dragstart`/`drop` are the browser's own, and a
 *    dispatched sequence does not produce them in Chromium. A drag-only editor
 *    is an editor **Rule 81 cannot gate**, and this repo's whole method is that
 *    a UI nothing drives is a UI nobody has seen work.
 * 2. Keyboard users cannot drag.
 * 3. A trackpad drag across two columns is a poor way to toggle twenty things.
 *
 * ▶ So the DRAG is the feature `Feature_list.md:19` asks for, and the BUTTON is
 * the same transition by another door. `probe-profiles.mjs` drives the buttons
 * and asserts the drag handles exist and are marked draggable.
 *
 * ## ⚠ What this edits
 *
 * A **layout view**, never the whole settings template — see
 * `engine/settings/rolePresets.ts` for why those are two different things and
 * why collapsing them would silently destroy a user's signature and custom
 * tools.
 */

type Zone = "in" | "out";

interface DragState {
  kind: "panel" | "group";
  id: string;
}

/** A blank view the user then fills in. */
function emptyDraft(): WorkspaceView {
  return {
    id: "",
    name: "",
    description: "",
    source: "file",
    layout: {
      activityPanels: panelVisibility(["files", "pages"]),
      activityPanelOrder: ["files", "pages"],
      toolGroups: toolGroupVisibility(["navigate"]),
      toolGroupOrder: ["navigate"],
      startupPanel: "none",
    },
  };
}

/**
 * ⚠ Labels come from `ACTIVITY_PANELS` and `TOOL_GROUPS`, never from a second
 * list written here. A panel renamed there renames here, and a panel that does
 * not exist has no label at all — which is how a stale id from an imported file
 * shows up as visibly wrong rather than as a plausible row.
 */
const panelLabel = (id: string) => ACTIVITY_PANELS.find((p) => p.id === id)?.label ?? id;
const groupLabel = (id: string) => TOOL_GROUPS.find((g) => g.id === id)?.label ?? id;

/** Slugify a name into something `IdSchema` will accept. */
function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function ProfileCreator() {
  const t = useT();
  const registry = useProfilesStore((s) => s.registry);
  const warnings = useProfilesStore((s) => s.registryWarnings);
  const activeViewId = useProfilesStore((s) => s.activeViewId);
  const liveLayout = useSettingsStore((s) => s.settings.layout);

  const [draft, setDraft] = useState<WorkspaceView>(emptyDraft);
  const [dir, setDir] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("");
  const [drag, setDrag] = useState<DragState | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  /**
   * ⚠⚠ **Discovery runs here and in `ProfileSelect`, and both go through the
   * same idempotent scan.** A boot hook in `App.tsx` would be the obvious home
   * and was not used: `App.tsx` is shared with other in-flight work, and a scan
   * on mount is enough — the picker and this panel are the only two surfaces a
   * discovered view can reach the user through.
   */
  useEffect(() => {
    let live = true;
    void (async () => {
      const reg = await discoverProfiles();
      if (!live) return;
      useProfilesStore.getState().setRegistry(reg.views, reg.warnings);
      setDir(await profileRegistryDir(false).catch(() => null));
    })();
    return () => {
      live = false;
    };
  }, []);

  const shown = (kind: "panel" | "group"): string[] =>
    kind === "panel" ? (draft.layout.activityPanelOrder ?? []) : (draft.layout.toolGroupOrder ?? []);

  const allIds = (kind: "panel" | "group"): readonly string[] =>
    kind === "panel" ? ALL_PANEL_IDS : ALL_TOOL_GROUP_IDS;

  /** Rewrite one axis of the draft from a new shown-order. */
  const setShown = useCallback((kind: "panel" | "group", order: string[]) => {
    setDraft((d) =>
      kind === "panel"
        ? { ...d, layout: { ...d.layout, activityPanels: panelVisibility(order), activityPanelOrder: order } }
        : { ...d, layout: { ...d.layout, toolGroups: toolGroupVisibility(order), toolGroupOrder: order } },
    );
  }, []);

  const add = (kind: "panel" | "group", id: string, before?: string) => {
    const order = shown(kind).filter((x) => x !== id);
    const at = before ? order.indexOf(before) : -1;
    if (at < 0) order.push(id);
    else order.splice(at, 0, id);
    setShown(kind, order);
  };

  const removeId = (kind: "panel" | "group", id: string) => {
    setShown(
      kind,
      shown(kind).filter((x) => x !== id),
    );
  };

  const onDropInto = (kind: "panel" | "group", zone: Zone, before?: string) => {
    if (!drag || drag.kind !== kind) return;
    if (zone === "in") add(kind, drag.id, before);
    else removeId(kind, drag.id);
    setDrag(null);
  };

  /* ── actions ───────────────────────────────────────────────────────────── */

  const startFrom = (id: string) => {
    const view = registry.find((v) => v.id === id);
    if (!view) return;
    setDraft({
      ...view,
      // ⚠ A COPY, not the view: a draft that kept the id would overwrite the
      // thing it was copied from on the next save, and for a built-in role that
      // save is refused — so the user would be editing something they can never
      // keep.
      id: view.source === "preset" ? "" : view.id,
      name: view.source === "preset" ? `${view.name} (copy)` : view.name,
      source: "file",
      path: view.source === "preset" ? undefined : view.path,
    });
    setStatus(`Started from ${view.name}.`);
  };

  const captureLive = () => {
    const panels = ALL_PANEL_IDS.filter((id) => liveLayout.activityPanels[id] !== false);
    const groups = ALL_TOOL_GROUP_IDS.filter((id) => liveLayout.toolGroups[id] !== false);
    setDraft((d) => ({
      ...d,
      layout: {
        ...d.layout,
        activityPanels: panelVisibility(panels),
        activityPanelOrder: [...panels],
        toolGroups: toolGroupVisibility(groups),
        toolGroupOrder: [...groups],
        startupPanel: liveLayout.startupPanel,
      },
    }));
    setStatus("Captured the workspace you have open.");
  };

  const finish = (): WorkspaceView | null => {
    const id = draft.id.trim() || slug(draft.name);
    if (!id || !draft.name.trim()) {
      setStatus("A view needs a name before it can be saved.");
      return null;
    }
    const clash = registry.find((v) => v.id === id);
    if (clash?.source === "preset") {
      setStatus(`"${id}" is a built-in role — choose another name.`);
      return null;
    }
    return { ...draft, id, name: draft.name.trim(), description: draft.description.trim() || "Custom workspace view." };
  };

  const doExport = async () => {
    const view = finish();
    if (!view) return;
    try {
      const path = await exportProfile(view);
      useProfilesStore.getState().upsertView({ ...view, path });
      setDraft((d) => ({ ...d, id: view.id, path }));
      setStatus(`Saved to ${path}`);
    } catch (e) {
      // ⚠ The error is SHOWN. A silent failure here is a user who thinks they
      // have a file and has not.
      setStatus(`Could not save: ${String(e)}`);
    }
  };

  const doApply = () => {
    const view = finish();
    if (!view) return;
    useProfilesStore.getState().upsertView(view);
    useProfilesStore.getState().applyView(view.id);
    setStatus(`Applied ${view.name}.`);
  };

  /**
   * Import a `.amedprofile` the user picked.
   *
   * ⚠ Through the SAME `parseProfileFile` the directory scan uses. An import
   * path with its own, looser validation is how a file the registry would refuse
   * gets in by the side door.
   */
  const doImport = async (file: File) => {
    const parsed = parseProfileFile(await file.text(), file.name);
    if (parsed.kind === "rejected") {
      setStatus(`Not imported — ${parsed.reason}`);
      return;
    }
    setDraft({ ...parsed.view, path: undefined });
    setStatus(`Imported ${file.name}. Save it to add it to your views.`);
  };

  /* ── rows ──────────────────────────────────────────────────────────────── */

  const row = (kind: "panel" | "group", id: string, zone: Zone) => {
    const label = kind === "panel" ? panelLabel(id) : groupLabel(id);
    return (
      <li
        key={id}
        className={`pv-item${drag?.id === id && drag.kind === kind ? " dragging" : ""}`}
        draggable
        onDragStart={() => setDrag({ kind, id })}
        onDragEnd={() => setDrag(null)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.stopPropagation();
          onDropInto(kind, zone, zone === "in" ? id : undefined);
        }}
        title="Drag to reorder, or between the two lists"
      >
        <span className="pv-grip" aria-hidden="true">
          ⠿
        </span>
        <span className="pv-label">{label}</span>
        <button
          className="tool pv-move"
          aria-label={zone === "in" ? `Remove ${label} from this view` : `Add ${label} to this view`}
          title={zone === "in" ? "Remove from this view" : "Add to this view"}
          onClick={() => (zone === "in" ? removeId(kind, id) : add(kind, id))}
        >
          {zone === "in" ? "→" : "←"}
        </button>
      </li>
    );
  };

  const axis = (kind: "panel" | "group", heading: string) => {
    const inView = shown(kind);
    const out = allIds(kind).filter((id) => !inView.includes(id));
    return (
      <div className="pv-axis">
        <h5>{heading}</h5>
        <div className="pv-cols">
          <div className="pv-col">
            <div className="pv-col-head">{t("profc.inView")}</div>
            <ul
              className="pv-list"
              aria-label={`${heading} in this view`}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => onDropInto(kind, "in")}
            >
              {inView.map((id) => row(kind, id, "in"))}
              {inView.length === 0 && <li className="pv-empty">{t("profc.dragHere")}</li>}
            </ul>
          </div>
          <div className="pv-col">
            <div className="pv-col-head">{t("profc.hidden")}</div>
            <ul
              className="pv-list"
              aria-label={`${heading} hidden`}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => onDropInto(kind, "out")}
            >
              {out.map((id) => row(kind, id, "out"))}
              {out.length === 0 && <li className="pv-empty">{t("profc.nothingHidden")}</li>}
            </ul>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="pv-creator">
      <h4>{t("profc.roles")}</h4>
      <p className="hint">{t("profc.rolesHint")}</p>

      <div className="pv-views">
        {registry.map((v) => (
          <div className={`frow pv-view-row${activeViewId === v.id ? " active" : ""}`} key={v.id}>
            <span className="pv-view-name">
              {v.name}
              <span className="pv-source">{v.source === "preset" ? t("profc.builtIn") : t("profc.file")}</span>
            </span>
            <span className="profile-actions">
              <button className="tool" onClick={() => useProfilesStore.getState().applyView(v.id)}>
                {t("profc.apply")}
              </button>
              <button className="tool" title="Copy into the editor below" onClick={() => startFrom(v.id)}>
                {t("profc.editCopy")}
              </button>
              {v.source !== "preset" && (
                <button
                  className="tool"
                  onClick={() => {
                    useProfilesStore.getState().deleteView(v.id);
                    setStatus(`Deleted ${v.name}.`);
                  }}
                >
                  {t("profc.delete")}
                </button>
              )}
            </span>
          </div>
        ))}
      </div>

      {warnings.length > 0 && (
        <ul className="pv-warnings" aria-label="Workspace view warnings">
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}

      <h4>{t("profc.creator")}</h4>
      <div className="frow">
        <input
          className="profile-name"
          type="text"
          placeholder={t("profc.viewName")}
          aria-label="Workspace view name"
          value={draft.name}
          onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
        />
        <button className="tool" onClick={captureLive} title="Fill the editor from the workspace you have open">
          {t("profc.captureCurrent")}
        </button>
      </div>
      <div className="frow">
        <span>{t("profc.opensWith")}</span>
        <Select
          value={draft.layout.startupPanel ?? "none"}
          ariaLabel="Drawer this view opens with"
          options={[
            { value: "none", label: t("profc.nothing") },
            { value: "pages", label: t("profc.pages") },
            { value: "bookmarks", label: t("profc.bookmarks") },
            { value: "layers", label: t("profc.layers") },
          ]}
          onChange={(v) => setDraft((d) => ({ ...d, layout: { ...d.layout, startupPanel: v } }))}
        />
      </div>

      {axis("panel", t("profc.panels"))}
      {axis("group", t("profc.toolGroups"))}

      <div className="frow pv-actions">
        <button className="tool" onClick={doApply}>
          {t("profc.apply")}
        </button>
        <button className="tool" onClick={() => void doExport()}>
          {t("profc.saveViews")}
        </button>
        <button className="tool" onClick={() => fileInput.current?.click()}>
          {t("profc.import")}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".amedprofile,application/json"
          className="pv-file"
          aria-label="Import a workspace view file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void doImport(f);
          }}
        />
      </div>

      {status && (
        <p className="hint pv-status" role="status">
          {status}
        </p>
      )}
      <p className="hint">
        {/*
          ⚠ BOTH branches name the extension. The browser one used to say only
          *"needs the desktop app"*, which tells a user what they cannot do and
          not what the feature IS — and left the one durable fact in this line
          (what a view file is called) reachable only on the desktop, where no
          probe runs.
        */}
        {dir
          ? `Views are read from ${dir} — drop a ${profileFileName("name")} file there and reopen Settings.`
          : `Saving a view to disk needs the desktop app; there it reads ${profileFileName("name")} files from the app's config folder.`}
      </p>
    </div>
  );
}
