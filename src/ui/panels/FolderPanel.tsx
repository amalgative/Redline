import { useLinksStore } from "../../state/linksStore";
import { useT } from "../useT";
import { PanelTitle } from "./PanelTitle";
import { useSceneStore } from "../../state/sceneStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useShell } from "../shell/ShellContext";
import { useSessionStore } from "../../state/sessionStore";
import { useRecentFilesStore } from "../../state/recentFilesStore";
import { browserDirDisplayPath } from "../../ipc/browserFiles";
import { hasTauri, listDirectory, parentDirectory, pickFolder, type DirEntry } from "../../ipc/commands";
import { useSettingsStore } from "../../state/settingsStore";
import { useServerAuthStore } from "../../state/serverAuthStore";
import { fetchCloudMe, fetchCloudProjects, type CloudOrg, type CloudProject } from "../../ipc/cloudClient";
import {
  currentPlanroomSession,
  loadHistory,
  openPlanroomFile,
  refreshPlanroom,
  usePlanroomStore,
} from "../planroomSession";
import { openDocumentSource } from "../huddles/uploadToHuddle";
import { cloudDisplayPath, formatCloudPath, isCloudPath } from "../../engine/cloud/registry";
import { CloudConnectionsDialog } from "../CloudConnectionsDialog";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";

/**
 * Folder panel — Bluebeam's **File Access** panel (Feature_list.md §1652-1671).
 *
 * §1654 gives it three modes, and the panel switches between them rather than
 * showing one list:
 *  - **Recent Files** (§1656) — previously opened documents. Shared with
 *    File ▸ Open Recent via {@link useRecentFilesStore}, so the two can't drift.
 *  - **Explorer** (§1658) — browse local folders and open what's in them.
 *  - **File Exchange** (§1660) — listed DISABLED with its reason: it tracks
 *    markups through a third-party storage provider, which is an integration,
 *    not a file list.
 *
 * ⚠ **Explorer lists only documents and directories.** A project folder is full
 * of CAD backups, spreadsheets and `.DS_Store`; listing everything buries the
 * three drawings the user came for. Directories always show, so a folder holding
 * nothing openable is still navigable. The filter and the ordering live in Rust
 * (`commands::list_directory`) next to the read, and are unit-tested there —
 * including the case-insensitive sort, because the order the OS returns entries
 * in is filesystem-dependent and a set would otherwise list differently on two
 * machines.
 *
 * ⚠ **Desktop only.** The web build has no real paths, so Explorer says why
 * instead of offering a picker that cannot work.
 *
 * **Deliberate gaps, both stated rather than hidden:**
 * - **Reopen files from last session** (§1662) needs the set of open documents
 *   persisted across runs — a store and a settings key, not a file list.
 * - **Hyperlinking from the panel** (§1664-1671) — hover a row, then drag the
 *   link area on the open PDF. The pieces exist (the hyperlink tool and
 *   `RegionPickTool`), but it is a cross-panel interaction and its own change.
 */

type Mode = "recent" | "explorer" | "cloud";

export function FolderPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  useDockOrientation(api, wrapRef);
  const shell = useShell();
  const recent = useRecentFilesStore((s) => s.recent);
  const clear = useRecentFilesStore((s) => s.clear);
  const remove = useRecentFilesStore((s) => s.remove);

  const [mode, setMode] = useState<Mode>("recent");
  /**
   * The folder being browsed, seeded from the SESSION so it survives a restart.
   *
   * ⚠ Read once, as the initial value, rather than subscribed: the panel owns
   * this while it is open, and subscribing would fight the user mid-browse if
   * anything else ever wrote it.
   *
   * ⚠ Persisted in the session and NOT in `settings.json` — settings is the
   * portable exported template, and a machine-specific absolute path in it
   * would travel to another machine and point at nothing.
   */
  const [dir, setDir] = useState<string | null>(() => useSessionStore.getState().session.folderDir);
  const [parentDir, setParentDir] = useState<string | null>(null);
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  /** Recent rows and Explorer rows share a menu; `isDir` picks the verbs. */
  const [menu, setMenu] = useState<
    { x: number; y: number; path: string; name: string; isDir: boolean; recent: boolean } | null
  >(null);
  const [loading, setLoading] = useState(false);
  const cloudConnections = useSettingsStore((s) => s.settings.cloudConnections);
  const [selectedCloudId, setSelectedCloudId] = useState<string>(() => useSettingsStore.getState().settings.cloudConnections[0]?.id ?? "");
  const [cloudManageOpen, setCloudManageOpen] = useState(false);

  // X3: Amalgative Cloud & Plan Room sync state (direct Zustand slice refs only)
  const serverSessions = useServerAuthStore((s) => s.sessions);
  const planroomPhase = usePlanroomStore((s) => s.phase);
  const planroomSummary = usePlanroomStore((s) => s.summary);
  const planroomHistories = usePlanroomStore((s) => s.histories);
  const [cloudOrg, setCloudOrg] = useState<CloudOrg | null>(null);
  const [cloudProjects, setCloudProjects] = useState<CloudProject[]>([]);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<string | null>(null);
  const [cloudUploading, setCloudUploading] = useState(false);
  const [cloudUploadFolder, setCloudUploadFolder] = useState("");
  const [versionFileId, setVersionFileId] = useState("");
  const [versionNum, setVersionNum] = useState<number | null>(null);
  const [versionBusy, setVersionBusy] = useState(false);

  const serverSessionEntries = useMemo(() => Object.entries(serverSessions), [serverSessions]);
  const primaryServer = serverSessionEntries[0];
  const planroomFiles = planroomSummary?.files ?? null;
  const activeVersionHistory = versionFileId ? planroomHistories[versionFileId] : undefined;

  const refreshCloudProjects = useCallback(async () => {
    if (!primaryServer) {
      setCloudOrg(null);
      setCloudProjects([]);
      setCloudSyncStatus("Sign in to an Amalgative Cloud server in Collaboration to load projects.");
      return;
    }
    const [baseUrl, stored] = primaryServer;
    setCloudSyncStatus("Loading Cloud projects…");
    const [me, projects] = await Promise.all([
      fetchCloudMe(baseUrl, stored.token),
      fetchCloudProjects(baseUrl, stored.token),
    ]);
    if (me?.org) setCloudOrg(me.org);
    const list = projects.length > 0 ? projects : (me?.projects ?? []);
    setCloudProjects(list);
    setCloudSyncStatus(
      me
        ? `${me.org.displayName} · ${list.length} project${list.length === 1 ? "" : "s"}`
        : list.length > 0
          ? `${list.length} project${list.length === 1 ? "" : "s"}`
          : "No Cloud projects returned for this session.",
    );
  }, [primaryServer]);

  const handleUploadActiveToPlanroom = async () => {
    if (!activeDoc || planroomPhase !== "in" || cloudUploading) return;
    const pr = currentPlanroomSession();
    if (!pr) {
      setCloudSyncStatus("Join a Plan Room first to upload the active PDF.");
      return;
    }
    setCloudUploading(true);
    setCloudSyncStatus(`Preparing ${activeDoc.name}…`);
    try {
      const src = openDocumentSource(activeDoc);
      const bytes = await src.bytes();
      const targetFolder = cloudUploadFolder.trim();
      const res = await pr.addFile(targetFolder, src.name, bytes, {
        resumable: true,
        onProgress: (frac) => {
          setCloudSyncStatus(`Uploading ${src.name}… ${Math.round(frac * 100)}%`);
        },
      });
      if (!res.ok) {
        setCloudSyncStatus(`Upload failed: ${res.message}`);
        return;
      }
      await refreshPlanroom();
      setVersionFileId(res.value.fileId);
      setCloudSyncStatus(`Uploaded ${res.value.name} (v${res.value.version}).`);
    } catch (e) {
      setCloudSyncStatus(`Upload failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setCloudUploading(false);
    }
  };

  const handleSelectVersionFile = async (fileId: string) => {
    setVersionFileId(fileId);
    setVersionNum(null);
    if (!fileId) return;
    setVersionBusy(true);
    try {
      const err = await loadHistory(fileId);
      if (err) setCloudSyncStatus(err);
    } finally {
      setVersionBusy(false);
    }
  };

  const handleOpenSelectedVersion = async () => {
    if (!versionFileId || versionBusy) return;
    setVersionBusy(true);
    try {
      const ok = await openPlanroomFile(versionFileId, versionNum ?? undefined);
      setCloudSyncStatus(
        ok
          ? `Opened ${versionNum ? `v${versionNum}` : "latest version"} from Plan Room.`
          : "Could not open the selected Plan Room version.",
      );
    } finally {
      setVersionBusy(false);
    }
  };

  const browse = useCallback(async (path: string, quietIfExpired = false) => {
    setLoading(true);
    setError(null);
    try {
      const [rows, parent] = await Promise.all([listDirectory(path), parentDirectory(path)]);
      setEntries(rows);
      setParentDir(parent);
      setDir(path);
      // ⚠ Recorded only AFTER a successful listing. Remembering a folder that
      // failed to read would reinstate the same error on every launch, and the
      // panel would open broken with no way to tell why.
      useSessionStore.getState().setFolderDir(path);
    } catch (e) {
      if (quietIfExpired && path.startsWith("dir:")) {
        setDir(null);
        setParentDir(null);
        setEntries([]);
        useSessionStore.getState().setFolderDir(null);
      } else {
        // A folder that can't be read (permissions, an unmounted volume) reports
        // itself; the previous listing stays on screen rather than blanking.
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // Re-read when the user switches back to Explorer: a folder browsed a minute
  // ago may have gained the sheet they just exported into it.
  //
  // ⚠ Falls back to the SESSION when `dir` is still null. The initial value
  // above is read lazily at first render, but `sessionLoad()` is ASYNC — a
  // layout that restores this panel open at launch mounts it before hydration
  // lands, and it would then show "no folder" having just read one off disk.
  // Nothing here depends on the user being slower than a file read.
  useEffect(() => {
    if (mode !== "explorer") return;
    const target = dir ?? useSessionStore.getState().session.folderDir;
    if (target) void browse(target, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useEffect(() => {
    if (mode !== "cloud") return;
    const targetConn = selectedCloudId || cloudConnections[0]?.id || "";
    if (!targetConn) return;
    if (targetConn !== selectedCloudId) setSelectedCloudId(targetConn);
    if (!dir || !isCloudPath(dir)) {
      void browse(formatCloudPath(targetConn, "/"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, selectedCloudId, cloudConnections.length]);

  const up = async () => {
    if (!dir) return;
    const parent = parentDir ?? (await parentDirectory(dir));
    if (parent) void browse(parent);
  };

  const size = (bytes: number) =>
    bytes >= 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;

  // §1664 — a hyperlink is drawn ON a document, so the affordance needs one.
  const activeDocId = useDocumentsStore((st) => st.activeDocId);
  const documents = useDocumentsStore((st) => st.documents);
  const activeDoc = documents.find((d) => d.id === activeDocId);
  const openPaths = useMemo(
    () =>
      new Set(
        documents
          .flatMap((d) => [d.path, d.amedPath])
          .filter((p): p is string => !!p),
      ),
    [documents],
  );

  const activeFilePath = activeDoc?.amedPath ?? activeDoc?.path ?? null;

  const openCurrentFolder = async () => {
    if (!activeFilePath) return;
    const parent = await parentDirectory(activeFilePath);
    if (parent) void browse(parent);
  };

  /**
   * §1664 — arm a hyperlink that will point at this file.
   *
   * ⚠ Requires an open document: the link is drawn ON a PDF, and arming the
   * tool with nothing to draw on would leave the user in a mode that cannot
   * finish. The button says so rather than being silently inert.
   */
  /**
   * One menu for both modes.
   *
   * ⚠ "Remove from recent" is offered ONLY on a Recent row: an Explorer row's
   * file is on disk, and an item that looked like it deleted a file when it only
   * forgets it — or worse, that a user READ as deleting a file — is the wrong
   * thing to put in a file browser. Nothing here touches the filesystem.
   */
  const rowMenuItems = (m: { path: string; name: string; isDir: boolean; recent: boolean }): ContextMenuItem[] => {
    if (m.isDir) {
      return [{ label: "Open folder", onClick: () => void browse(m.path) }];
    }
    return [
      { label: "Open", onClick: () => shell.openRecent(m.path) },
      {
        label: `Link to ${m.name}…`,
        separatorBefore: true,
        onClick: () => linkTo(m.path, m.name),
        // Same reason the button gives: a hyperlink is drawn ON a document.
        disabled: !activeDocId,
      },
      ...(m.recent
        ? [
            { label: "Remove from recent", separatorBefore: true, onClick: () => remove(m.path) },
            { label: "Clear recent files", onClick: () => clear() },
          ]
        : []),
    ];
  };

  const linkTo = (path: string, name: string) => {
    if (!activeDocId) return;
    useLinksStore.getState().setPendingLinkFile({ path, name });
    useSceneStore.getState().setActiveTool("hyperlink");
  };

  const q = filter.trim().toLowerCase();
  const shownRecent = q ? recent.filter((r) => r.name.toLowerCase().includes(q)) : recent;
  const shownEntries = q ? entries.filter((e) => e.name.toLowerCase().includes(q)) : entries;

  return (
    <div ref={wrapRef} className="pnl-wrap">
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.files" /></span>
        {mode === "recent" && recent.length > 0 && (
          <button className="pnl-head-btn" onClick={() => clear()} title="Clear recent files">
            Clear
          </button>
        )}
      </div>

      {/* §1654 File Access toolbar */}
      <div className="pnl-toolbar">
        <button
          className={`tool${mode === "recent" ? " sel" : ""}`}
          onClick={() => {
            setMode("recent");
            setFilter("");
          }}
        >
          Recent
        </button>
        <button
          className={`tool${mode === "explorer" ? " sel" : ""}`}
          onClick={() => {
            setMode("explorer");
            setFilter("");
          }}
        >
          Explorer
        </button>
        <button
          className={`tool${mode === "cloud" ? " sel" : ""}`}
          onClick={() => {
            setMode("cloud");
            setFilter("");
          }}
        >
          Cloud / CDE
        </button>
      </div>

      {mode === "recent" ? (
        <>
          {recent.length >= 4 && (
            <div style={{ padding: "4px 8px 0" }}>
              <input
                className="pnl-inp"
                type="text"
                value={filter}
                placeholder={tr("folder.filterPlaceholder")}
                aria-label="Filter recent files"
                onChange={(e) => setFilter(e.target.value)}
              />
            </div>
          )}
          {recent.length === 0 ? (
            <div className="pnl-body pnl-body--center">
              <p className="pnl-empty-msg">No recent files.</p>
            </div>
          ) : shownRecent.length === 0 ? (
            <div className="pnl-body pnl-body--center">
              <p className="pnl-empty-msg">No matching files.</p>
            </div>
          ) : (
            <ul className="pnl-recent">
              {shownRecent.map((r) => (
                <li key={r.path} className="pnl-recent-row">
                  <button
                    className="pnl-recent-open"
                    title={r.path}
                    onClick={() => shell.openRecent(r.path)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu({ x: e.clientX, y: e.clientY, path: r.path, name: r.name, isDir: false, recent: true });
                    }}
                  >
                    {r.name}
                  </button>
                  <button
                    className="pnl-recent-x"
                    aria-label={`Link to ${r.name}`}
                    title={
                      activeDocId
                        ? `Link to ${r.name}`
                        : "Open a PDF to draw a link"
                    }
                    disabled={!activeDocId}
                    onClick={() => linkTo(r.path, r.name)}
                  >
                    <LinkSvg />
                  </button>
                  <button
                    className="pnl-recent-x"
                    aria-label={`Remove ${r.name} from recent`}
                    title="Remove from recent"
                    onClick={() => remove(r.path)}
                  >
                    <CloseSvg />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : mode === "cloud" ? (
        <>
          <div className="pnl-toolbar">
            <select
              className="pnl-search-scope"
              value={selectedCloudId}
              aria-label="Cloud connection"
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedCloudId(nextId);
                if (nextId) void browse(formatCloudPath(nextId, "/"));
              }}
            >
              {cloudConnections.length === 0 && <option value="">No connections…</option>}
              {cloudConnections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.kind})
                </option>
              ))}
            </select>
            <button className="tool" onClick={() => setCloudManageOpen(true)}>
              Manage…
            </button>
            <button
              className="tool"
              disabled={!dir || !parentDir || loading}
              title={!dir ? "Select a connection first" : !parentDir ? "Already at root folder" : "Parent folder"}
              onClick={() => void up()}
            >
              Up
            </button>
            <button
              className="tool"
              disabled={!dir || loading}
              title={dir ? "Refresh folder" : "Select a connection first"}
              onClick={() => { if (dir) void browse(dir); }}
            >
              Refresh
            </button>
          </div>
          {dir && isCloudPath(dir) && (
            <div className="pnl-subhead" title={cloudDisplayPath(dir, cloudConnections)}>
              <span className="pnl-path-text">{cloudDisplayPath(dir, cloudConnections)}</span>
              <span className="pnl-count">{entries.length}</span>
            </div>
          )}
          {error && (
            <p className="pnl-note err" onClick={() => setError(null)}>
              {error}
            </p>
          )}
          <details className="pnl-collapsible" data-testid="folder-cloud-sync" open>
            <summary className="pnl-subhead">
              <span>Amalgative Cloud &amp; Plan Room Sync</span>
              {cloudOrg && <span className="pnl-badge">{cloudOrg.displayName}</span>}
            </summary>
            <div className="pnl-toolbar">
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                disabled={!primaryServer}
                title={
                  primaryServer
                    ? "Fetch Cloud organization and project list"
                    : "Sign in to an Amalgative Cloud server in Collaboration first"
                }
                onClick={() => void refreshCloudProjects()}
              >
                Load Projects
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="folder-cloud-upload-btn"
                disabled={!activeDoc || planroomPhase !== "in" || cloudUploading}
                title={
                  !activeDoc
                    ? "Open a PDF document first"
                    : planroomPhase !== "in"
                      ? "Join a Plan Room in Collaboration to upload"
                      : cloudUploading
                        ? "Upload in progress"
                        : "Upload the active PDF using resumable chunked upload"
                }
                onClick={() => void handleUploadActiveToPlanroom()}
              >
                {cloudUploading ? "Uploading…" : "Upload Active PDF"}
              </button>
            </div>
            {planroomPhase === "in" && (
              <div className="pnl-toolbar">
                <input
                  type="text"
                  className="pnl-search-input"
                  value={cloudUploadFolder}
                  placeholder="Target folder (optional)"
                  aria-label="Plan Room upload target folder"
                  onChange={(e) => setCloudUploadFolder(e.target.value)}
                />
              </div>
            )}
            {planroomPhase === "in" && planroomFiles && planroomFiles.length > 0 && (
              <div className="pnl-toolbar" data-testid="folder-version-picker">
                <select
                  className="pnl-search-scope"
                  aria-label="Plan Room file for version history"
                  value={versionFileId}
                  onChange={(e) => void handleSelectVersionFile(e.target.value)}
                >
                  <option value="">Select file version…</option>
                  {planroomFiles.map((f) => (
                    <option key={f.fileId} value={f.fileId}>
                      {f.folder ? `${f.folder}/${f.name}` : f.name} (v{f.currentVersion})
                    </option>
                  ))}
                </select>
                {activeVersionHistory && activeVersionHistory.versions.length > 0 && (
                  <select
                    className="pnl-search-scope"
                    aria-label="Select version"
                    value={versionNum ?? activeVersionHistory.currentVersion}
                    onChange={(e) => setVersionNum(Number(e.target.value))}
                  >
                    {activeVersionHistory.versions.map((v) => (
                      <option key={v.version} value={v.version}>
                        v{v.version}{v.current ? " (current)" : ""} · {v.author}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="folder-version-open"
                  disabled={!versionFileId || versionBusy}
                  title={
                    !versionFileId
                      ? "Choose a Plan Room file first"
                      : versionBusy
                        ? "Loading version…"
                        : "Open selected version from Plan Room"
                  }
                  onClick={() => void handleOpenSelectedVersion()}
                >
                  Open
                </button>
              </div>
            )}
            {cloudProjects.length > 0 && (
              <div className="pnl-note">
                Projects: {cloudProjects.map((p) => p.name).join(", ")}
              </div>
            )}
            {cloudSyncStatus && (
              <div className="pnl-note" role="status" aria-live="polite">
                {cloudSyncStatus}
              </div>
            )}
          </details>
          {cloudConnections.length === 0 ? (
            <div className="pnl-body pnl-body--pad">
              <p className="pnl-lead">
                Add a WebDAV, S3, Google Drive, OneDrive/SharePoint, Dropbox, Procore, or Autodesk ACC connection via{" "}
                <strong>Manage…</strong>.
              </p>
            </div>
          ) : loading ? (
            <div className="pnl-body pnl-body--center">
              <p className="pnl-empty-msg">Reading…</p>
            </div>
          ) : entries.length === 0 ? (
            <div className="pnl-body pnl-body--center">
              <p className="pnl-empty-msg">No documents or subfolders.</p>
            </div>
          ) : (
            <ul className="pnl-recent">
              {shownEntries.map((e) => (
                <li key={e.path} className="pnl-recent-row">
                  <button
                    className="pnl-recent-open"
                    title={cloudDisplayPath(e.path, cloudConnections)}
                    onClick={() => (e.isDir ? void browse(e.path) : shell.openRecent(e.path))}
                  >
                    {e.isDir && <FolderSvg />}
                    {e.name}
                  </button>
                  {!e.isDir && openPaths.has(e.path) && <span className="pnl-badge">Open</span>}
                  {!e.isDir && <span className="pnl-flag-page">{size(e.size)}</span>}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <div className="pnl-toolbar">
            <button
              className="tool"
              title="Choose a folder to browse"
              onClick={() => void pickFolder().then((p) => { if (p) void browse(p); })}
            >
              Open Folder…
            </button>
            <button
              className="tool"
              disabled={!dir || !parentDir || loading}
              title={!dir ? "Open a folder first" : !parentDir ? "Already at top folder" : "Parent folder"}
              onClick={() => void up()}
            >
              Up
            </button>
            <button
              className="tool"
              disabled={!dir || loading}
              title={dir ? "Refresh folder" : "Open a folder first"}
              onClick={() => { if (dir) void browse(dir); }}
            >
              Refresh
            </button>
            <button
              className="tool"
              disabled={!dir || loading}
              title={dir ? "Auto-link sheet numbers across this folder" : "Open a folder first"}
              onClick={() => {
                if (!dir) return;
                useLinksStore.getState().setPendingAutoLink({ scope: "folder", folderPath: dir });
                if (!shell.isPanelOpen("links")) shell.togglePanel("links");
              }}
            >
              Auto-Link…
            </button>
            {hasTauri() && (
              <button
                className="tool"
                disabled={!activeFilePath || loading}
                title={activeFilePath ? "Open the current document's folder" : "Open a saved file first"}
                onClick={() => void openCurrentFolder()}
              >
                Current
              </button>
            )}
          </div>

          <>
            {dir && (
              <div className="pnl-subhead" title={browserDirDisplayPath(dir)}>
                <span className="pnl-path-text">{browserDirDisplayPath(dir)}</span>
                <span className="pnl-count">{entries.length}</span>
              </div>
            )}
            {entries.length > 0 && (
              <div className="pnl-toolbar">
                <input
                  className="pnl-search-input"
                  type="text"
                  value={filter}
                  placeholder="Filter folder…"
                  aria-label="Filter folder entries"
                  onChange={(e) => setFilter(e.target.value)}
                />
                {filter && (
                  <button type="button" className="tool" onClick={() => setFilter("")} aria-label="Clear filter" title="Clear filter">
                    ×
                  </button>
                )}
              </div>
            )}
            {error && (
              <p className="pnl-note err" onClick={() => setError(null)}>
                {error}
              </p>
            )}
            {!dir ? (
              <div className="pnl-body pnl-body--pad">
                <p className="pnl-lead">
                  Choose <strong>Open Folder…</strong> to browse PDFs, <code>.amed</code> projects, and subfolders.
                </p>
              </div>
            ) : loading ? (
              <div className="pnl-body pnl-body--center">
                <p className="pnl-empty-msg">Reading…</p>
              </div>
            ) : entries.length === 0 ? (
              <div className="pnl-body pnl-body--center">
                <p className="pnl-empty-msg">No documents or subfolders.</p>
              </div>
            ) : shownEntries.length === 0 ? (
              <div className="pnl-body pnl-body--center">
                <p className="pnl-empty-msg">No matching entries.</p>
              </div>
            ) : (
              <ul className="pnl-recent">
                {shownEntries.map((e) => (
                  <li key={e.path} className="pnl-recent-row">
                    <button
                      className="pnl-recent-open"
                      title={e.path}
                      onClick={() => (e.isDir ? void browse(e.path) : shell.openRecent(e.path))}
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        setMenu({
                          x: ev.clientX,
                          y: ev.clientY,
                          path: e.path,
                          name: e.name,
                          isDir: e.isDir,
                          recent: false,
                        });
                      }}
                    >
                      {e.isDir && <FolderSvg />}
                      {e.name}
                    </button>
                    {!e.isDir && openPaths.has(e.path) && <span className="pnl-badge">Open</span>}
                    {!e.isDir && <span className="pnl-flag-page">{size(e.size)}</span>}
                    {!e.isDir && (
                      <button
                        className="pnl-recent-x"
                        aria-label={`Link to ${e.name}`}
                        title={
                          activeDocId
                            ? `Link to ${e.name}`
                            : "Open a PDF to draw a link"
                        }
                        disabled={!activeDocId}
                        onClick={() => linkTo(e.path, e.name)}
                      >
                        <LinkSvg />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        </>
      )}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={rowMenuItems(menu)} onClose={() => setMenu(null)} />
      )}
      <CloudConnectionsDialog
        open={cloudManageOpen}
        onClose={() => setCloudManageOpen(false)}
        onSelectConnection={(id) => {
          setSelectedCloudId(id);
          setMode("cloud");
          void browse(formatCloudPath(id, "/"));
        }}
      />
    </div>
  );
}

function FolderSvg() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" style={{ marginRight: 5, flex: "0 0 auto" }}>
      <path d="M1.5 3.5h4.5l1.5 1.5h7v7.5h-13z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

function LinkSvg() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6.5 9.5l3-3M5 7l-1.5 1.5a2.1 2.1 0 0 0 3 3L8 10m0-4l1.5-1.5a2.1 2.1 0 0 1 3 3L11 9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function CloseSvg() {
  return (
    <svg width="10" height="10" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
