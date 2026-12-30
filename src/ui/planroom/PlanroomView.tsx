/**
 * The Plan Room panel — `spec.md` §64. "My Plan Rooms", and the open Plan Room: its folder
 * tree, each file with its CURRENT version and its check-out ("Checked out by … since …",
 * §64.3), each file's history newest first with a superseded version unmistakable (§64.5),
 * and the actions each role may take.
 *
 * ⚠ Reads ONE session (`planroomSession.ts`'s store): closing the panel does not leave.
 * ⚠ What this panel HIDES by role, the server REFUSES by role (`PLANROOM_ACTIONS`, one table
 * for both). Hiding is courtesy; the server's sentence is shown when it refuses anyway.
 * ⚠ §63.9: every name here is a typed claim on a self-hosted server, and the panel says so;
 * the server — and on it, the folder — is named, because that is where the drawings are.
 */

import { Suspense, lazy, useState } from "react";
import { openPlanroomDialog, usePlanroomDialog, type PlanroomDialog } from "./planroomDialogStore";
export { openPlanroomDialog, type PlanroomDialog };
import { useT } from "../useT";
import { bus } from "../../ipc/bus";
import { useSettingsStore } from "../../state/settingsStore";
import { useServerAuthStore, tokenForServer } from "../../state/serverAuthStore";
import { isServerServiceEnabled } from "../../ipc/serverAuthClient";
import { buildPlanroomRecordBlobRef, syncPlanroomBlobToRecord } from "../../engine/interop/recordBridge";
import { docRegistry } from "../../engine/documents/registry";
import { useDocumentsStore } from "../../state/documentsStore";
import { confirmAction } from "../../state/confirmStore";
import { hasTauri, openSuiteUrl, pickSaveAnyFile, pickSavePdf, writeFileBytes } from "../../ipc/commands";
import { saveOfflineFieldPack } from "../../engine/pwa/offlineFieldPack";
import { saveJobsiteOfflinePack } from "../../engine/pwa/jobsiteOfflinePack";
import {
  buildDraftHandoffUrls,
  buildDraftPickupPackage,
  carryOpenPickupsToRevision,
  dedupeCarriedPickups,
  formatDraftPickupsChatRecord,
  isOpenPickupMarkup,
  parseDraftPickupsFromChatMessages,
} from "../../engine/interop/draftPickups";
import { readMarkupsPayload } from "../../engine/export/exportPdf";
import { buildCollabHandoffUrls } from "../../engine/interop/collabHandoff";
import {
  DISCIPLINES,
  buildSignoffCoverPdf,
  formatSignoffChatRecord,
  parseSignoffFromChatMessages,
  type SignoffDiscipline,
  type SignoffStatus,
} from "../../engine/interop/disciplineSignoff";
import { useSceneStore } from "../../state/sceneStore";
import { AddMarkupsCommand } from "../../engine/commands/markupCommands";
import { history as cmdHistory } from "../../engine/commands/history";
import { mayTakePlanroom, type PlanroomFileSummary, type PlanroomRole } from "../../ipc/planroomProtocol";
import {
  closePlanroomFile,
  currentPlanroomSession,
  dismissPlanroomMerge,
  fetchVersionBytes,
  leavePlanroom,
  loadHistory,
  openPlanroomFile,
  refreshPlanroom,
  retryPlanroomSync,
  sendPlanroomChat,
  usePlanroomStore,
} from "../planroomSession";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { formatDownloadProgress, mergeReportSentence } from "../huddles/huddlesModel";
import { InviteCard } from "../huddles/collabSetupHelpers";
import type { PlanroomJoinPrefill } from "./PlanroomJoinDialogs";
const CreatePlanroomDialog = lazy(() =>
  import("./PlanroomJoinDialogs").then((m) => ({ default: m.CreatePlanroomDialog })),
);
const JoinPlanroomDialog = lazy(() =>
  import("./PlanroomJoinDialogs").then((m) => ({ default: m.JoinPlanroomDialog })),
);
const AddFilesDialog = lazy(() =>
  import("./PlanroomFileDialogs").then((m) => ({ default: m.AddFilesDialog })),
);
const BreakLockDialog = lazy(() =>
  import("./PlanroomFileDialogs").then((m) => ({ default: m.BreakLockDialog })),
);
const CheckInDialog = lazy(() =>
  import("./PlanroomFileDialogs").then((m) => ({ default: m.CheckInDialog })),
);
const CheckOutDialog = lazy(() =>
  import("./PlanroomFileDialogs").then((m) => ({ default: m.CheckOutDialog })),
);
const MoveFileDialog = lazy(() =>
  import("./PlanroomFileDialogs").then((m) => ({ default: m.MoveFileDialog })),
);
const MoveFolderDialog = lazy(() =>
  import("./PlanroomFileDialogs").then((m) => ({ default: m.MoveFolderDialog })),
);
const PlanroomPromptDialog = lazy(() =>
  import("./PlanroomFileDialogs").then((m) => ({ default: m.PlanroomPromptDialog })),
);
const PlanroomShareDialog = lazy(() =>
  import("./PlanroomShareDialog").then((m) => ({ default: m.PlanroomShareDialog })),
);
const PlanroomHuddleDialog = lazy(() =>
  import("./PlanroomHuddleDialog").then((m) => ({ default: m.PlanroomHuddleDialog })),
);
import { PlanroomPeopleSection, PlanroomSettingsSection } from "./PlanroomPeople";
import { PlanroomChatSection } from "./PlanroomChatSection";
import {
  PLANROOM_NAME_NOT_PROOF,
  checkoutLine,
  fastPdfPageCount,
  flattenTree,
  folderIsEmpty,
  forgetPlanroom,
  formatDate,
  humanBytes,
  markupSetLine,
  planroomRoleLabel,
  sameIdentity,
  storedAtLine,
  versionStatus,
} from "./planroomModel";

export function PlanroomView() {
  const collab = useSettingsStore((s) => s.settings.collab);
  const update = useSettingsStore((s) => s.update);
  const phase = usePlanroomStore((s) => s.phase);
  const problem = usePlanroomStore((s) => (s.phase !== "in" ? s.problem : null));
  const dialog = usePlanroomDialog((s) => s.dialog);
  const [mineMenu, setMineMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const authSessions = useServerAuthStore((s) => s.sessions);
  const servers = [...new Set([...collab.planrooms.map((p) => p.server), ...collab.huddles.map((h) => h.server), ...(collab.pairedServers ?? []), ...Object.keys(authSessions)].filter(Boolean))];
  const signedInCount = Object.keys(authSessions).length;
  const prefillOf = (id: string): PlanroomJoinPrefill | null => {
    const p = collab.planrooms.find((x) => x.planroomId === id);
    return p ? { server: p.server, code: p.code, identity: p.identity, ...(p.hostKey ? { hostKey: p.hostKey } : {}) } : null;
  };
  const mineItems = (id: string): ContextMenuItem[] => {
    const pre = prefillOf(id);
    if (!pre) return [];
    return [
      { label: "Open…", onClick: () => openPlanroomDialog({ kind: "join", prefill: pre }) },
      { label: "Copy join code", onClick: () => void navigator.clipboard?.writeText(pre.code ?? "") },
      {
        label: "Copy Web Link",
        onClick: () => {
          const { webUrl } = buildCollabHandoffUrls({
            kind: "planroom",
            server: pre.server ?? "",
            code: pre.code ?? "",
          });
          void navigator.clipboard?.writeText(webUrl);
        },
      },
      {
        label: "Copy App Link",
        onClick: () => {
          const { appUrl } = buildCollabHandoffUrls({
            kind: "planroom",
            server: pre.server ?? "",
            code: pre.code ?? "",
          });
          void navigator.clipboard?.writeText(appUrl);
        },
      },
      { label: "Forget on this computer", separatorBefore: true, onClick: () => update((s) => ({ ...s, collab: forgetPlanroom(s.collab, id) })) },
    ];
  };

  return (
    <div className="pnl-section" data-testid="planroom-panel">
      <div className="pnl-subhead">
        <span>Plan Rooms</span>
        {phase !== "in" ? (
          <span className="pnl-btnrow pnl-btnrow--wrap">
            <button type="button" className="pnl-btn pnl-btn--sm" data-testid="planroom-open-create" onClick={() => openPlanroomDialog({ kind: "create" })}>Create</button>
            <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-open-join" onClick={() => openPlanroomDialog({ kind: "join" })}>Join</button>
          </span>
        ) : null}
      </div>
      {signedInCount > 0 ? (
        <p className="hint" data-testid="planroom-signed-in">
          Signed in: {Object.values(authSessions).map((s) => s.session.identity).join(", ")}
        </p>
      ) : null}
      {problem ? <p className="pnl-note pnl-note--warn" data-testid="planroom-left-because">{problem}</p> : null}
      {phase === "in" ? <OpenPlanroom /> : collab.planrooms.length === 0 ? (
        <p className="pnl-empty-msg" data-testid="planrooms-empty">No Plan Rooms yet. Create one or join with a server and code.</p>
      ) : (
        <ul className="pnl-list" data-testid="planrooms-mine">
          {collab.planrooms.map((p) => (
            <li key={p.planroomId} className="huddle-row" data-testid="planroom-mine-row"
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMineMenu({ x: e.clientX, y: e.clientY, id: p.planroomId }); }}>
              <button type="button" className="pnl-linkbtn" title={`${p.server} — ${planroomRoleLabel(p.role)}`}
                onClick={() => openPlanroomDialog({ kind: "join", prefill: prefillOf(p.planroomId) ?? {} })}>
                {p.title || p.planroomId}
              </button>
              <span className="hint" data-testid="planroom-mine-where">{`${planroomRoleLabel(p.role)} · on ${p.server.replace(/^https?:\/\//, "")}`}</span>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                title="More actions"
                aria-label={`More actions for ${p.title || p.planroomId}`}
                onClick={(e) => {
                  e.stopPropagation();
                  const r = e.currentTarget.getBoundingClientRect();
                  setMineMenu({ x: r.left, y: r.bottom + 2, id: p.planroomId });
                }}
              >
                ⋯
              </button>
            </li>
          ))}
        </ul>
      )}
      {mineMenu ? <ContextMenu x={mineMenu.x} y={mineMenu.y} items={mineItems(mineMenu.id)} onClose={() => setMineMenu(null)} /> : null}
      {dialog ? <Dialogs dialog={dialog} servers={servers} /> : null}
    </div>
  );
}

function Dialogs({ dialog, servers }: { dialog: NonNullable<PlanroomDialog>; servers: string[] }) {
  const summary = usePlanroomStore((s) => s.summary);
  const close = () => openPlanroomDialog(null);
  const session = currentPlanroomSession();
  const fileOf = (id: string) => summary?.files.find((f) => f.fileId === id);
  const msg = (r: { ok: boolean; message?: string } | undefined) => (r && !r.ok ? (r.message ?? "Refused.") : null);
  switch (dialog.kind) {
    case "create": return <Suspense fallback={null}><CreatePlanroomDialog servers={servers} onClose={close} /></Suspense>;
    case "join": return <Suspense fallback={null}><JoinPlanroomDialog servers={servers} prefill={dialog.prefill ?? {}} onClose={close} /></Suspense>;
    case "add": return <Suspense fallback={null}><AddFilesDialog folder={dialog.folder} onClose={close} /></Suspense>;
    case "checkout": { const f = fileOf(dialog.fileId); return f && summary ? <Suspense fallback={null}><CheckOutDialog file={f} setting={summary.lockMode} onClose={close} /></Suspense> : null; }
    case "checkin": { const f = fileOf(dialog.fileId); return f ? <Suspense fallback={null}><CheckInDialog file={f} initialSlipSheet={!!dialog.initialSlipSheet} onClose={close} /></Suspense> : null; }
    case "break": { const f = fileOf(dialog.fileId); return f ? <Suspense fallback={null}><BreakLockDialog file={f} onClose={close} /></Suspense> : null; }
    case "share": { const f = fileOf(dialog.fileId); return f ? <Suspense fallback={null}><PlanroomShareDialog file={f} {...(dialog.version !== undefined ? { version: dialog.version } : {})} onClose={close} /></Suspense> : null; }
    case "huddle": return summary ? <Suspense fallback={null}><PlanroomHuddleDialog files={summary.files} {...(dialog.pinned ? { pinned: dialog.pinned } : {})} onClose={close} /></Suspense> : null;
    case "newFolder":
      return (
        <Suspense fallback={null}>
          <PlanroomPromptDialog title={`New folder in ${dialog.parent}`} label="Name" initial="" go="Create" testid="planroom-newfolder"
            hint="Folders are how files are laid out here — not a register: no metadata, no permissions of their own."
            onSubmit={async (name) => msg(await session?.createFolder(`${dialog.parent === "/" ? "" : dialog.parent}/${name}`))} onClose={close} />
        </Suspense>
      );
    case "moveFolder":
      return (
        <Suspense fallback={null}>
          <MoveFolderDialog
            path={dialog.path}
            folders={summary?.folders ?? []}
            onSubmit={async (to) => msg(await session?.moveFolder(dialog.path, to))}
            onClose={close}
          />
        </Suspense>
      );
    case "renameFile": {
      const f = fileOf(dialog.fileId);
      return f ? (
        <Suspense fallback={null}>
          <PlanroomPromptDialog title={`Rename ${f.name}`} label="Name" initial={f.name} go="Rename" testid="planroom-rename"
            hint="Its markups and its history stay with it — only the name changes."
            onSubmit={async (name) => msg(await session?.patchFile(f.fileId, { name }))} onClose={close} />
        </Suspense>
      ) : null;
    }
    case "moveFile": {
      const f = fileOf(dialog.fileId);
      return f ? (
        <Suspense fallback={null}>
          <MoveFileDialog
            file={f}
            folders={summary?.folders ?? []}
            onSubmit={async (folder) => msg(await session?.patchFile(f.fileId, { folder }))}
            onClose={close}
          />
        </Suspense>
      ) : null;
    }
  }
}

function OpenPlanroom() {
  const tr = useT();
  const summary = usePlanroomStore((s) => s.summary);
  const rooms = usePlanroomStore((s) => s.rooms);
  const controlPeers = usePlanroomStore((s) => s.controlPeers);
  const chat = usePlanroomStore((s) => s.chat);
  const chatSupported = usePlanroomStore((s) => s.chatSupported);
  const problem = usePlanroomStore((s) => s.problem);
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState("");
  const [showInviteCard, setShowInviteCard] = useState(false);
  const [signoffOpen, setSignoffOpen] = useState(false);
  const [syncingFolder, setSyncingFolder] = useState<string | null>(null);
  const session = currentPlanroomSession();
  if (!summary || !session) return <p className="pnl-note" data-testid="planroom-loading">{problem ?? "Reading the Plan Room…"}</p>;
  const signoffs = parseSignoffFromChatMessages(chat);
  const role = summary.role as PlanroomRole;
  const me = session.identity;

  const setDisciplineSignoff = async (discipline: SignoffDiscipline, status: SignoffStatus) => {
    const body = formatSignoffChatRecord({
      discipline,
      status,
      by: me || "Reviewer",
      at: Date.now(),
    });
    const err = await sendPlanroomChat(body, { tagCurrentPage: false });
    if (err) setNote(err);
    else setNote(`${discipline} marked ${status}.`);
  };

  const exportSignoffPdf = async () => {
    try {
      const pdfBytes = await buildSignoffCoverPdf({
        projectTitle: summary.title || summary.planroomId,
        records: signoffs,
      });
      const outPath = await pickSavePdf(`${(summary.title || "planroom").replace(/[^a-z0-9-_]+/gi, "-")}-signoff-cover.pdf`);
      if (!outPath) return;
      await writeFileBytes(outPath, pdfBytes, "application/pdf");
      setNote(`Exported Discipline Sign-Off cover sheet to ${outPath}.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };
  const may = (a: Parameters<typeof mayTakePlanroom>[1]) => mayTakePlanroom(role, a);
  const tree = flattenTree(summary);
  const q = filter.trim().toLowerCase();
  const isHiddenByCollapse = (path: string): boolean => {
    if (q) return false;
    for (const c of collapsedFolders) {
      if (path !== c && (c === "/" || path.startsWith(`${c}/`))) return true;
    }
    return false;
  };
  const toggleFolder = (path: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };
  const openMenu = (e: React.MouseEvent, items: ContextMenuItem[]) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, items }); };
  const report = (r: { ok: boolean; message?: string } | undefined) => { setNote(r && !r.ok ? (r.message ?? "Refused.") : null); void refreshPlanroom(); };

  const syncFolderOffline = async (folderPath: string) => {
    const folderNodes = tree.filter(
      (fld) => fld.path === folderPath || (folderPath === "/" ? true : fld.path.startsWith(`${folderPath}/`)),
    );
    const seen = new Set<string>();
    const files: PlanroomFileSummary[] = [];
    for (const fld of folderNodes) {
      for (const f of fld.files) {
        if (!seen.has(f.fileId)) {
          seen.add(f.fileId);
          files.push(f);
        }
      }
    }
    if (files.length === 0) {
      setNote(`No files in folder "${folderPath}" to cache offline.`);
      return;
    }
    setSyncingFolder(folderPath);
    let savedCount = 0;
    let failedCount = 0;
    try {
      const openDocs = useDocumentsStore.getState().documents;
      for (const f of files) {
        const got = await fetchVersionBytes(f.fileId, f.currentVersion);
        if (!got.ok) {
          failedCount++;
          continue;
        }
        const localDocId = rooms[f.fileId]?.localDocId;
        const openCount = localDocId ? openDocs.find((d) => d.id === localDocId)?.pageCount : undefined;
        const pageCount = openCount && openCount >= 1 ? openCount : fastPdfPageCount(got.bytes);
        await saveOfflineFieldPack({
          id: `planroom:${summary.planroomId}:${f.fileId}`,
          name: f.name,
          pageCount,
          bytes: got.bytes,
        });
        savedCount++;
      }
      setNote(
        `Cached ${savedCount} file${savedCount === 1 ? "" : "s"} from "${folderPath === "/" ? "Root" : folderPath}" for offline field access` +
          (failedCount > 0 ? ` (${failedCount} failed).` : "."),
      );
    } finally {
      setSyncingFolder(null);
    }
  };

  const folderItems = (path: string): ContextMenuItem[] => [
    ...(may("addFile") ? [{ label: "Add files here…", onClick: () => openPlanroomDialog({ kind: "add", folder: path }) }] : []),
    ...(may("editFolders") ? [
      { label: "New folder inside…", onClick: () => openPlanroomDialog({ kind: "newFolder", parent: path }) },
      ...(path !== "/" ? [
        { label: "Rename or move…", onClick: () => openPlanroomDialog({ kind: "moveFolder", path }) },
        { label: "Delete (only when empty)", disabled: !folderIsEmpty(summary, path), onClick: () => void session.deleteFolder(path).then(report) },
      ] : []),
    ] : []),
    { label: "Sync Folder Offline", onClick: () => void syncFolderOffline(path) },
    { label: "Refresh", separatorBefore: true, onClick: () => void refreshPlanroom() },
  ];

  const fileItems = (f: PlanroomFileSummary): ContextMenuItem[] => {
    const c = f.checkout;
    const mine = !!c && sameIdentity(c.holder, me);
    return [
      { label: "Open", onClick: () => void openPlanroomFile(f.fileId) },
      { label: "History", onClick: () => { setHistory(f.fileId); void loadHistory(f.fileId); } },
      ...(f.currentVersion >= 2 ? [{ label: "Back-Check Pickups vs Previous Version", onClick: () => void backCheckPickups(f) }] : []),
      ...(rooms[f.fileId] ? [{ label: "Export Pickups for Draft (.json)…", onClick: () => void exportFilePickups(f) }] : []),
      ...(rooms[f.fileId] && chatSupported ? [{ label: "Push Pickups to Draft", onClick: () => void pushPickupsToDraft(f) }] : []),
      ...(rooms[f.fileId] && chatSupported ? [{ label: "Post Pickup Summary to Chat", onClick: () => void postFilePickupSummary(f) }] : []),
      { label: "Open in Amalgative Draft…", onClick: () => void openFileInDraft(f) },
      {
        label: tr("rec.copyBlobRef"),
        onClick: () => {
          const saved = useSettingsStore
            .getState()
            .settings.collab.planrooms.find((p) => p.planroomId === summary.planroomId);
          const ref = buildPlanroomRecordBlobRef({
            server: session.base,
            planroomId: summary.planroomId,
            planroomCode: saved?.code,
            fileId: f.fileId,
            version: f.currentVersion,
            fileName: f.name,
            pdfSha256: f.pdfHash,
            bytes: f.bytes,
          });
          void navigator.clipboard?.writeText(JSON.stringify(ref, null, 2));
          setNote(`Copied Record BlobRef for ${f.name} (SHA-256 ${f.pdfHash.slice(0, 12)}…).`);
        },
      },
      ...(isServerServiceEnabled(useServerAuthStore.getState().infos[session.base], "record")
        ? [
            {
              label: tr("rec.syncBlob"),
              onClick: () => void syncFileBlobToRecord(f),
            },
          ]
        : []),
      { label: "Download a copy…", onClick: () => void download(f.fileId, f.name).then(setNote) },
      ...(may("share") ? [{ label: "Share a link…", onClick: () => openPlanroomDialog({ kind: "share", fileId: f.fileId }) }] : []),
      ...(() => {
        const saved = useSettingsStore
          .getState()
          .settings.collab.planrooms.find((p) => p.planroomId === summary.planroomId);
        if (!saved?.code) return [];
        const urls = buildCollabHandoffUrls({
          kind: "planroom",
          server: session.base,
          code: saved.code,
          fileId: f.fileId,
        });
        return [
          {
            label: "Copy Web File Link",
            onClick: () => {
              void navigator.clipboard?.writeText(urls.webUrl);
              setNote(`Copied web universal link for ${f.name}.`);
            },
          },
          {
            label: "Copy App File Link",
            onClick: () => {
              void navigator.clipboard?.writeText(urls.appUrl);
              setNote(`Copied desktop app link for ${f.name}.`);
            },
          },
        ];
      })(),
      ...(may("startHuddle") ? [{ label: "Start a Huddle from this…", onClick: () => openPlanroomDialog({ kind: "huddle", pinned: { fileId: f.fileId, version: f.currentVersion } }) }] : []),
      ...(!c && may("checkOut") ? [{ label: "Check out…", separatorBefore: true, onClick: () => openPlanroomDialog({ kind: "checkout", fileId: f.fileId }) }] : []),
      ...(mine ? [
        { label: "Check in…", separatorBefore: true, onClick: () => openPlanroomDialog({ kind: "checkin", fileId: f.fileId }) },
        ...(f.currentVersion >= 1 ? [{ label: "Slip-Sheet Revision…", onClick: () => openPlanroomDialog({ kind: "checkin", fileId: f.fileId, initialSlipSheet: true }) }] : []),
        { label: "Undo check-out", onClick: () => void undo(f) },
      ] : []),
      ...(c && !mine && may("breakCheckOut") ? [{ label: "Break check-out…", separatorBefore: true, onClick: () => openPlanroomDialog({ kind: "break", fileId: f.fileId }) }] : []),
      ...(may("editFile") ? [
        { label: "Rename…", separatorBefore: true, onClick: () => openPlanroomDialog({ kind: "renameFile", fileId: f.fileId }) },
        { label: "Move…", onClick: () => openPlanroomDialog({ kind: "moveFile", fileId: f.fileId }) },
      ] : []),
      ...(may("deleteFile") ? [{ label: "Delete…", onClick: () => void del(f) }] : []),
    ];
  };

  const syncFileBlobToRecord = async (f: PlanroomFileSummary) => {
    try {
      const openDocId = usePlanroomStore.getState().rooms[f.fileId]?.localDocId;
      const openBytes = openDocId ? docRegistry.get(openDocId)?.pdfBytes : null;
      let bytes: Uint8Array | null = openBytes ? new Uint8Array(openBytes) : null;
      if (!bytes) {
        const fetched = await fetchVersionBytes(f.fileId, f.currentVersion);
        if (fetched.ok) bytes = new Uint8Array(fetched.bytes);
      }
      if (!bytes) {
        setNote(`Could not read bytes for ${f.name} to sync to Record.`);
        return;
      }
      const res = await syncPlanroomBlobToRecord({
        server: session.base,
        workspace: summary.planroomId,
        sha256: f.pdfHash,
        bytes,
        fileName: f.name,
        bearerToken: tokenForServer(session.base) ?? undefined,
      });
      if (!res.ok) {
        setNote(`Record blob sync failed: ${res.error}`);
        return;
      }
      setNote(
        res.alreadyStored
          ? `Blob already stored in Record workspace "${summary.planroomId}" (0 bytes re-uploaded).`
          : `Synced ${f.name} to Record workspace "${summary.planroomId}" (SHA-256 ${res.etag.slice(0, 12)}…).`,
      );
    } catch (e) {
      setNote(`Record blob sync failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const backCheckPickups = async (f: PlanroomFileSummary) => {
    const prevVersion = f.currentVersion - 1;
    if (prevVersion < 1) return;
    setNote(`Fetching v${prevVersion} markups for back-check…`);
    let docId = usePlanroomStore.getState().rooms[f.fileId]?.localDocId;
    if (!docId) {
      const opened = await openPlanroomFile(f.fileId);
      if (!opened) {
        setNote("Could not open current revision for back-check.");
        return;
      }
      docId = usePlanroomStore.getState().rooms[f.fileId]?.localDocId;
    }
    if (!docId) return;
    const prev = await fetchVersionBytes(f.fileId, prevVersion);
    if (!prev.ok) {
      setNote(prev.message);
      return;
    }
    const payload = await readMarkupsPayload(prev.bytes).catch(() => null);
    const existingMarkups = useSceneStore.getState().scenes[docId]?.markups ?? [];
    const carried = dedupeCarriedPickups(
      carryOpenPickupsToRevision(payload?.markups ?? [], `v${prevVersion}`),
      existingMarkups,
    );
    if (carried.length === 0) {
      setNote(`No new open pickups to carry from v${prevVersion}.`);
      return;
    }
    cmdHistory.execute(new AddMarkupsCommand(docId, carried));
    setNote(`Carried ${carried.length} open pickup${carried.length === 1 ? "" : "s"} from v${prevVersion} onto v${f.currentVersion}.`);
  };

  const exportFilePickups = async (f: PlanroomFileSummary) => {
    const docId = usePlanroomStore.getState().rooms[f.fileId]?.localDocId;
    if (!docId) return;
    const markups = useSceneStore.getState().scenes[docId]?.markups ?? [];
    const pkg = buildDraftPickupPackage(markups, f.name, { onlyOpen: true });
    const fileName = `${f.name.replace(/\.pdf$/i, "")}.pickups.json`;
    const bytes = new TextEncoder().encode(JSON.stringify(pkg, null, 2));
    if (hasTauri()) {
      const outPath = await pickSaveAnyFile(fileName);
      if (!outPath) return;
      await writeFileBytes(outPath, bytes);
    } else {
      const blob = new Blob([bytes], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    setNote(`Exported ${pkg.count} open pickup${pkg.count === 1 ? "" : "s"} for Amalgative Draft.`);
  };

  const openFileInDraft = async (f: PlanroomFileSummary) => {
    const docId = usePlanroomStore.getState().rooms[f.fileId]?.localDocId;
    const openMarkups = docId ? (useSceneStore.getState().scenes[docId]?.markups ?? []).filter(isOpenPickupMarkup) : [];
    const saved = useSettingsStore.getState().settings.collab.planrooms.find((p) => p.planroomId === summary.planroomId);
    const urls = buildDraftHandoffUrls({
      server: session.base,
      ...(saved?.code ? { code: saved.code } : {}),
      fileId: f.fileId,
      docName: f.name,
      markupCount: openMarkups.length,
    });
    try {
      await openSuiteUrl(hasTauri() ? urls.desktopUrl : urls.webUrl);
      setNote(`Opened handoff to Amalgative Draft for ${f.name}.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };

  const pushPickupsToDraft = async (f: PlanroomFileSummary) => {
    const docId = usePlanroomStore.getState().rooms[f.fileId]?.localDocId;
    if (!docId) return;
    const markups = useSceneStore.getState().scenes[docId]?.markups ?? [];
    const pkg = buildDraftPickupPackage(markups, f.name, { onlyOpen: true });
    const postRes = await session.postChat({ body: formatDraftPickupsChatRecord(pkg) });
    if (!postRes.ok) {
      setNote(postRes.message);
      return;
    }
    const saved = useSettingsStore.getState().settings.collab.planrooms.find((p) => p.planroomId === summary.planroomId);
    const urls = buildDraftHandoffUrls({
      server: session.base,
      ...(saved?.code ? { code: saved.code } : {}),
      fileId: f.fileId,
      docName: f.name,
      markupCount: pkg.count,
    });
    const url = hasTauri() ? urls.desktopUrl : urls.webUrl;
    await navigator.clipboard?.writeText(urls.webUrl).catch(() => {});
    try {
      await openSuiteUrl(url);
    } catch {
      /* Link copied to clipboard even if Draft handler is unavailable. */
    }
    setNote(`Pushed ${pkg.count} open pickup${pkg.count === 1 ? "" : "s"} to Plan Room chat & Draft link copied.`);
  };

  const postFilePickupSummary = async (f: PlanroomFileSummary) => {
    const docId = usePlanroomStore.getState().rooms[f.fileId]?.localDocId;
    if (!docId) return;
    const open = (useSceneStore.getState().scenes[docId]?.markups ?? []).filter(isOpenPickupMarkup);
    const sample = open
      .slice(0, 5)
      .map((m) => `p.${m.page + 1}: ${m.subject || m.type}`)
      .join("; ");
    const body = open.length === 0
      ? `[Redline Pickups] ${f.name} (v${f.currentVersion}): 0 open pickups remaining.`
      : `[Redline Pickups] ${f.name} (v${f.currentVersion}): ${open.length} open pickup${open.length === 1 ? "" : "s"} for Draft — ${sample}${open.length > 5 ? ` (+${open.length - 5} more)` : ""}`;
    const res = await session.postChat({ body });
    setNote(res.ok ? `Posted ${open.length} pickup summary to Plan Room chat.` : res.message);
  };

  const undo = async (f: PlanroomFileSummary) => {
    const ok = await confirmAction({ message: `Undo your check-out of ${f.name}? Nothing is published; the lock is released.`, confirmLabel: "Undo check-out" });
    if (ok) report(await session.undoCheckout(f.fileId));
  };
  const del = async (f: PlanroomFileSummary) => {
    const ok = await confirmAction({ message: `Delete ${f.name} from the Plan Room? Every version, its markups and its share links are deleted for everyone.`, confirmLabel: "Delete the file" });
    if (!ok) return;
    closePlanroomFile(f.fileId);
    report(await session.deleteFile(f.fileId));
  };

  const serverHost = session.base.replace(/^https?:\/\//, "");
  const serverInfo = useServerAuthStore((s) => s.infos[session.base]);
  const identityBadge =
    serverInfo?.capabilities?.cloud?.oidcGroupMapping || serverInfo?.capabilities?.cloud?.oidcRoleMapping
      ? "OIDC Group Roles"
    : serverInfo?.auth?.oidcEnabled
      ? "OIDC Identity"
      : "names unverified";

  return (
    <div data-testid="planroom-open">
      <p className="pnl-sub" data-testid="planroom-title" style={{ marginBottom: 2 }}>
        <strong>{summary.title}</strong>{" "}
        <span className="hint" data-testid="planroom-role">
          {`· ${planroomRoleLabel(role)} (${me}) · ${summary.lockMode === "document" ? "whole-doc locks" : "drawing locks"}`}
        </span>
      </p>
      {/* §64.14 / §63.9 — where the drawings are is said, never implied to be a cloud. */}
      <p
        className="hint"
        data-testid="planroom-stored"
        title={`${storedAtLine(session.base, summary.storedAt)} — ${serverInfo?.auth?.oidcEnabled ? "Identity verified by server OIDC provider." : PLANROOM_NAME_NOT_PROOF}`}
      >
        {`Stored on ${serverHost} · ${identityBadge}`}
      </p>
      <div className="pnl-btnrow pnl-btnrow--wrap">
        {may("addFile") ? <button type="button" className="pnl-btn pnl-btn--sm" data-testid="planroom-add-open" onClick={() => openPlanroomDialog({ kind: "add", folder: "/" })}>Add files…</button> : null}
        {may("editFolders") ? <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-newfolder-open" onClick={() => openPlanroomDialog({ kind: "newFolder", parent: "/" })}>New folder…</button> : null}
        {may("startHuddle") && summary.files.length ? <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-huddle-open" onClick={() => openPlanroomDialog({ kind: "huddle" })}>Start a Huddle…</button> : null}
        {chatSupported && summary.files.some((f) => rooms[f.fileId]) ? (
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            data-testid="planroom-push-pickups-draft"
            onClick={() => {
              const target = summary.files.find((f) => rooms[f.fileId]);
              if (target) void pushPickupsToDraft(target);
            }}
          >
            Push Pickups to Draft
          </button>
        ) : null}
        {(() => {
          const synced = parseDraftPickupsFromChatMessages(usePlanroomStore.getState().chat);
          if (synced.length === 0) return null;
          const total = synced[synced.length - 1]!.count;
          return <span className="hint" data-testid="planroom-pickups-synced">{total} pickup{total === 1 ? "" : "s"} synced</span>;
        })()}
        <button
          type="button"
          className="pnl-btn2 pnl-btn2--sm"
          data-testid="planroom-jobsite-pack-btn"
          disabled={summary.files.length === 0 || !!syncingFolder}
          title="Download and pin all Plan Room files locally for offline field access"
          onClick={() => {
            void (async () => {
              setSyncingFolder("jobsite-pack");
              let saved = 0;
              try {
                const openDocs = useDocumentsStore.getState().documents;
                for (const f of summary.files) {
                  const got = await fetchVersionBytes(f.fileId, f.currentVersion);
                  if (!got.ok) continue;
                  const localDocId = rooms[f.fileId]?.localDocId;
                  const openCount = localDocId ? openDocs.find((d) => d.id === localDocId)?.pageCount : undefined;
                  const pageCount = openCount && openCount >= 1 ? openCount : fastPdfPageCount(got.bytes);
                  const markups = localDocId ? useSceneStore.getState().scenes[localDocId]?.markups : undefined;
                  await saveJobsiteOfflinePack({
                    id: `planroom:${summary.planroomId}:${f.fileId}`,
                    name: f.name,
                    pageCount,
                    pdfBytes: got.bytes,
                    ...(markups ? { markupsJson: JSON.stringify(markups) } : {}),
                  });
                  saved++;
                }
                setNote(`Saved Jobsite Offline Pack (${saved}/${summary.files.length} file${summary.files.length === 1 ? "" : "s"}).`);
              } finally {
                setSyncingFolder(null);
              }
            })();
          }}
        >
          Jobsite Offline Pack
        </button>
        <button type="button" className={`pnl-btn2 pnl-btn2--sm${showInviteCard ? " active" : ""}`} data-testid="planroom-toggle-qr" onClick={() => setShowInviteCard((v) => !v)}>Invite / QR</button>
        <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-refresh" onClick={() => void refreshPlanroom()}>Refresh</button>
      </div>
      {showInviteCard ? (
        <InviteCard kind="planroom" server={session.base} code={session.joinCode} onCopyNote={setNote} />
      ) : null}

      {summary.files.length >= 4 ? (
        <div style={{ margin: "4px 0" }}>
          <input
            className="pnl-inp"
            type="text"
            value={filter}
            placeholder="Filter files…"
            aria-label="Filter Plan Room files"
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      ) : null}

      <ul className="planroom-tree" data-testid="planroom-tree">
        {tree.map((folder) => {
          if (isHiddenByCollapse(folder.path)) return null;
          const folderFiles = q
            ? folder.files.filter((f) => f.name.toLowerCase().includes(q))
            : folder.files;
          if (q && folderFiles.length === 0) return null;
          const isCollapsed = !q && collapsedFolders.has(folder.path);
          return (
            <li key={folder.path} className={`planroom-folder planroom-depth-${Math.min(folder.depth, 6)}`} data-testid="planroom-folder" data-path={folder.path}>
              <div className="huddle-row planroom-folder-head" onContextMenu={(e) => openMenu(e, folderItems(folder.path))}>
                <button
                  type="button"
                  className="pnl-linkbtn"
                  onClick={() => toggleFolder(folder.path)}
                  aria-expanded={!isCollapsed}
                >
                  <span className="planroom-folder-name">
                    {isCollapsed ? "▸ " : "▾ "}
                    {folder.path === "/" ? "Root" : folder.name}
                  </span>
                </button>
                {folder.files.length === 0 ? (
                  <span className="hint">empty</span>
                ) : (
                  <button
                    type="button"
                    className="pnl-linkbtn"
                    data-testid="planroom-sync-folder-offline"
                    disabled={syncingFolder !== null}
                    title="Cache all files in this folder into IndexedDB Offline Field Packs"
                    onClick={() => void syncFolderOffline(folder.path)}
                  >
                    {syncingFolder === folder.path ? "Syncing…" : "Sync Offline"}
                  </button>
                )}
              </div>
              {!isCollapsed && (
                <ul className="pnl-list">
                  {folderFiles.map((f) => (
                    <FileRow
                      key={f.fileId}
                      file={f}
                      me={me}
                      mayCheckOut={may("checkOut")}
                      mayBreak={may("breakCheckOut")}
                      onMenu={(e) => openMenu(e, fileItems(f))}
                      showHistory={history === f.fileId}
                      onHistory={() => { const on = history !== f.fileId; setHistory(on ? f.fileId : null); if (on) void loadHistory(f.fileId); }}
                      onNote={setNote}
                    />
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {summary.files.length === 0 ? <p className="pnl-empty-msg" data-testid="planroom-no-files">No files yet.</p> : null}
      {(() => {
        const roomList = Object.values(rooms);
        const queuedTotal = roomList.reduce((n, r) => n + (r.queuedCount ?? 0), 0);
        const disconnected = roomList.some(
          (r) => r.state.phase === "retrying" || r.state.phase === "dialling",
        );
        if (queuedTotal <= 0 && !disconnected) return null;
        return (
          <>
            {disconnected ? (
              <p className="pnl-note pnl-note--warn" data-testid="planroom-connection">
                Reconnecting to Plan Room…{" "}
                <button type="button" className="pnl-linkbtn" data-testid="planroom-retry-sync" onClick={() => retryPlanroomSync()}>
                  Retry
                </button>
              </p>
            ) : null}
            {queuedTotal > 0 ? (
              <p className="pnl-note pnl-note--warn" data-testid="planroom-offline-queue">
                {`${queuedTotal} markup change${queuedTotal === 1 ? "" : "s"} queued offline — will sync automatically on reconnect.`}{" "}
                <button type="button" className="pnl-linkbtn" data-testid="planroom-sync-now" onClick={() => retryPlanroomSync()}>
                  Sync now
                </button>
                {" · "}
                <button type="button" className="pnl-linkbtn" data-testid="planroom-inspect-queue" onClick={() => bus.emit("offlineQueue:open", undefined)}>
                  Inspect queue…
                </button>
              </p>
            ) : null}
          </>
        );
      })()}
      {note ? <p className="pnl-note pnl-note--warn" data-testid="planroom-note">{note}</p> : null}
      {problem ? <p className="pnl-note pnl-note--warn" data-testid="planroom-problem">{problem}</p> : null}
      {(() => {
        const names = new Set<string>();
        for (const p of controlPeers ?? []) if (p.name) names.add(p.name);
        for (const rm of Object.values(rooms)) {
          for (const p of rm.peers) if (p.name) names.add(p.name);
        }
        if (names.size === 0) return null;
        return (
          <div className="pnl-row-wrap" data-testid="planroom-presence-bar">
            <span className="pnl-ctx-label">Online</span>
            {[...names].map((n) => (
              <span key={n} className="huddle-badge-guest">
                {n}
              </span>
            ))}
          </div>
        );
      })()}
      {/* §64.2 — who may join; Manage and the host. ⚠ Without it a default (invitation-only)
          Plan Room can be joined by nobody but its host. */}
      {may("invite") ? <PlanroomPeopleSection session={session} summary={summary} /> : null}
      {may("settings") ? <PlanroomSettingsSection key={summary.planroomId} session={session} summary={summary} /> : null}
      <div className="signoff-card" data-testid="planroom-signoff">
        <div className="signoff-row">
          <strong>Discipline Sign-Off Matrix</strong>
          <span className="pnl-btnrow pnl-btnrow--wrap">
            <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => setSignoffOpen((v) => !v)}>
              {signoffOpen ? "Hide" : "Show"}
            </button>
            <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => void exportSignoffPdf()}>
              Cover PDF…
            </button>
          </span>
        </div>
        {signoffOpen ? (
          DISCIPLINES.map((disc) => {
            const rec = signoffs[disc];
            const cls =
              rec.status === "approved"
                ? "signoff-status signoff-status--approved"
                : rec.status === "revise"
                  ? "signoff-status signoff-status--revise"
                  : "signoff-status signoff-status--pending";
            return (
              <div className="signoff-row" key={disc}>
                <span>{disc}</span>
                <span className="pnl-btnrow pnl-btnrow--wrap">
                  <span className={cls}>{rec.status}</span>
                  <button
                    type="button"
                    className={`pnl-btn2 pnl-btn2--sm${rec.status === "approved" ? " active" : ""}`}
                    disabled={!chatSupported}
                    onClick={() => void setDisciplineSignoff(disc, "approved")}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className={`pnl-btn2 pnl-btn2--sm${rec.status === "revise" ? " active" : ""}`}
                    disabled={!chatSupported}
                    onClick={() => void setDisciplineSignoff(disc, "revise")}
                  >
                    Revise
                  </button>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    disabled={!chatSupported}
                    onClick={() => void setDisciplineSignoff(disc, "pending")}
                  >
                    Reset
                  </button>
                </span>
              </div>
            );
          })
        ) : null}
      </div>
      <PlanroomChatSection />
      <div className="pnl-btnrow">
        <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-leave" onClick={() => leavePlanroom()}>Leave</button>
      </div>
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} /> : null}
    </div>
  );
}

/** Download a version to disk — hash-checked on the way in (the client refuses a damaged one). */
async function download(fileId: string, name: string, version?: number): Promise<string | null> {
  const got = await fetchVersionBytes(fileId, version);
  if (!got.ok) return got.message;
  const n = got.version;
  const path = await pickSavePdf(n && version !== undefined ? name.replace(/(\.pdf)?$/i, ` (v${n})$1`) : name);
  if (!path) return null;
  try {
    await writeFileBytes(path, got.bytes, "application/pdf");
    return null;
  } catch (e) {
    return `Could not save it: ${e instanceof Error ? e.message : String(e)}`;
  }
}

function FileRow({ file, me, mayCheckOut, mayBreak, onMenu, showHistory, onHistory, onNote }: {
  file: PlanroomFileSummary; me: string; mayCheckOut: boolean; mayBreak: boolean; onMenu: (e: React.MouseEvent) => void; showHistory: boolean; onHistory: () => void; onNote: (m: string | null) => void;
}) {
  const room = usePlanroomStore((s) => s.rooms[file.fileId]);
  const opening = usePlanroomStore((s) => s.opening[file.fileId]);
  const setActive = useDocumentsStore((s) => s.setActiveDoc);
  const c = file.checkout;
  const mine = !!c && sameIdentity(c.holder, me);
  return (
    <li className="planroom-file" data-testid="planroom-file" data-file={file.fileId} data-version={file.currentVersion} data-checkout={c ? (mine ? "mine" : "other") : "none"}>
      <div className="huddle-row" onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onMenu(e); }}>
        <button type="button" className="pnl-linkbtn" data-testid="planroom-file-open" onClick={() => (room ? setActive(room.localDocId) : void openPlanroomFile(file.fileId))}>
          {file.name}
        </button>
        <span className="hint" data-testid="planroom-file-version">{`v${file.currentVersion} · ${humanBytes(file.bytes)}`}</span>
        {(room?.queuedCount ?? 0) > 0 ? (
          <span className="hint" data-testid="planroom-file-queued">{`${room!.queuedCount} queued`}</span>
        ) : null}
        {!c && mayCheckOut ? (
          <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-file-checkout-btn" onClick={() => openPlanroomDialog({ kind: "checkout", fileId: file.fileId })}>Check out</button>
        ) : mine ? (
          <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-file-checkin-btn" onClick={() => openPlanroomDialog({ kind: "checkin", fileId: file.fileId })}>Check in</button>
        ) : c && mayBreak ? (
          <button type="button" className="pnl-btn2 pnl-btn2--sm danger" data-testid="planroom-file-break-btn" onClick={() => openPlanroomDialog({ kind: "break", fileId: file.fileId })}>Break</button>
        ) : null}
        <button type="button" className={`pnl-btn2 pnl-btn2--sm${showHistory ? " active" : ""}`} data-testid="planroom-file-history" onClick={onHistory}>History</button>
        <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-file-actions" title="More actions" onClick={(e) => onMenu(e)}>⋯</button>
      </div>
      {/* ⚠⚠ §64.3 — the holder and the date, everywhere the file appears. */}
      {c ? <p className={mine ? "hint" : "pnl-note pnl-note--warn"} data-testid="planroom-file-checkout">{checkoutLine(c, me)}{c.note ? ` — “${c.note}”` : ""}</p> : null}
      {opening?.phase === "downloading" ? <p className="hint" data-testid="planroom-file-note">{formatDownloadProgress(opening)}</p>
        : opening?.phase === "failed" ? <p className="pnl-note pnl-note--warn" data-testid="planroom-file-note">{opening.message}</p>
        : room && room.state.phase === "refused" ? <p className="pnl-note pnl-note--warn" data-testid="planroom-file-note">{`closed by the server: ${room.state.message ?? room.state.code}`}</p>
        : room ? (
          <>
            <p className="hint" data-testid="planroom-file-note">{`open${room.readOnly ? " — read-only" : ""} · ${room.peers.length + 1} here`}</p>
            {room.peers.length > 0 && (
              <div className="pnl-row-wrap" data-testid="planroom-peer-badges">
                {room.peers.map((peer) => (
                  <span key={peer.clientId} className="pr-peer-chip">
                    <span className="pr-peer-dot" style={{ background: peer.color }} />
                    <span>{peer.name}</span>
                    {peer.page !== undefined && <span className="hint">p.{peer.page + 1}</span>}
                  </span>
                ))}
              </div>
            )}
          </>
        ) : null}
      {room && room.version < file.currentVersion ? (
        <p className="pnl-note pnl-note--warn" data-testid="planroom-file-stale">
          {`The copy open here is v${room.version}; the current version is v${file.currentVersion}. `}
          <button type="button" className="pnl-linkbtn" data-testid="planroom-file-reopen" onClick={() => void openPlanroomFile(file.fileId)}>Open v{file.currentVersion}</button>
        </p>
      ) : null}
      {room?.refused ? <p className="pnl-note pnl-note--warn" data-testid="planroom-file-refused">{room.refused}</p> : null}
      {/* §63.15 — a reconnect is reported honestly, as in a Huddle (main 9c38b591). */}
      {room?.merge ? (
        <p className={room.merge.lost.length ? "pnl-note pnl-note--warn" : "hint"} data-testid="planroom-file-merge">
          {mergeReportSentence(room.merge)}{" "}
          <button type="button" className="pnl-linkbtn" onClick={() => dismissPlanroomMerge(file.fileId)}>Dismiss</button>
        </p>
      ) : null}
      {showHistory ? <FileHistory file={file} onNote={onNote} /> : null}
    </li>
  );
}

/** §64.5 — newest first; the current one marked; a superseded one UNMISTAKABLE; §64.4's markup sets beside the version they reviewed. */
function FileHistory({ file, onNote }: { file: PlanroomFileSummary; onNote: (m: string | null) => void }) {
  const h = usePlanroomStore((s) => s.histories[file.fileId]);
  const role = usePlanroomStore((s) => s.summary?.role);
  if (!h) return <p className="hint" data-testid="planroom-history-loading">Reading the history…</p>;
  return (
    <div className="planroom-history" data-testid="planroom-history">
      <ul className="pnl-list">
        {h.versions.map((v) => {
          const status = versionStatus(v);
          return (
            <li key={v.version} className={`huddle-row planroom-version${v.current ? " planroom-version--current" : " planroom-version--superseded"}`}
              data-testid="planroom-version" data-version={v.version} data-status={v.removedAt !== undefined ? "removed" : v.current ? "current" : "superseded"}>
              <span>
                <strong>{`v${v.version}`}</strong>
                {" "}
                <span className={v.current ? "planroom-tag planroom-tag--current" : "planroom-tag planroom-tag--superseded"} data-testid="planroom-version-status">{status.toUpperCase()}</span>
                {` ${v.author} · ${formatDate(v.at)} · ${humanBytes(v.bytes)}${v.note ? ` — “${v.note}”` : ""}`}
              </span>
              {v.removedAt === undefined ? (
                <>
                  <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-version-open" onClick={() => void openPlanroomFile(file.fileId, v.version)}>{v.current ? "Open" : "Open (read-only)"}</button>
                  <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-version-download" onClick={() => void download(file.fileId, file.name, v.version).then(onNote)}>Download…</button>
                  {role && mayTakePlanroom(role, "share") ? (
                    <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-version-share" onClick={() => openPlanroomDialog({ kind: "share", fileId: file.fileId, version: v.version })}>Share…</button>
                  ) : null}
                  {role && mayTakePlanroom(role, "startHuddle") ? (
                    <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="planroom-version-huddle" title={`Start a Huddle reviewing v${v.version}`}
                      onClick={() => openPlanroomDialog({ kind: "huddle", pinned: { fileId: file.fileId, version: v.version } })}>Review…</button>
                  ) : null}
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
      {h.markupSets.length ? (
        <>
          <div className="pnl-subhead"><span>Markup sets from Huddles</span></div>
          <ul className="pnl-list" data-testid="planroom-markupsets">
            {h.markupSets.map((m) => (
              <li key={m.id} className="huddle-row" data-testid="planroom-markupset" data-version={m.version}>
                <span data-testid="planroom-markupset-line">{markupSetLine(m, h.currentVersion)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
