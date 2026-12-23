import { useEffect, useMemo, useRef, useState } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { PanelTitle } from "./PanelTitle";
import { useDockOrientation } from "./useDockOrientation";
import { history } from "../../engine/commands/history";
import { DeleteMarkupsCommand, ModifyMarkupsCommand, AddMarkupsCommand } from "../../engine/commands/markupCommands";
import { CompositeCommand, FlagsCommand } from "../../engine/commands/flagCommands";
import { docRegistry } from "../../engine/documents/registry";
import { useDocumentsStore } from "../../state/documentsStore";
import { useHuddleStore } from "../huddleSession";
import { usePlanroomStore } from "../planroomSession";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { useFlagsStore } from "../../state/flagsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { resolvePageLabel } from "../../state/pageModelStore";
import { currentAuthor } from "../../state/authorStore";
import {
  FLAG_HEIGHT,
  FLAG_WIDTH,
  newId,
  type FlagMarkup,
  type MarkupAudio,
  type MarkupPhoto,
  type MarkupVideo,
  type PunchPriority,
  type PunchStatus,
} from "../../engine/scene/markup";
import { addPhotoToMarkup, removePhotoFromMarkup, updatePhotoInMarkup } from "../../engine/scene/markupPhotos";
import {
  addAudioToMarkup,
  MAX_VOICE_NOTE_SECONDS,
  formatAudioDuration,
  removeAudioFromMarkup,
  updateAudioLabel,
} from "../../engine/scene/markupAudio";
import {
  addVideoToMarkup,
  removeVideoFromMarkup,
  updateVideoLabel,
} from "../../engine/scene/markupVideo";
import { CameraCaptureButton, useVoiceRecorder } from "../MediaCaptureControls";
import { PhotoAnnotatorDialog } from "../PhotoAnnotatorDialog";
import { VoicePunchDialog } from "../VoicePunchDialog";
import {
  describeFlagAction,
  FLAG_DEFAULT_COLOR,
  flagViews,
  reorderedKeys,
  type FlagRect,
  type FlagView,
} from "../../engine/flags/flags";
import {
  PUNCH_STATUSES,
  PUNCH_TRADES,
  applyPunchUpdatesToMarkups,
  buildPunchListPdf,
  collectPunchItems,
  exportPunchListCsv,
  pairBeforeAfterPhotos,
  parsePunchUpdatesCsv,
  summarizePunchItems,
  type PunchItem,
} from "../../engine/flags/punchList";
import { buildRfiPdf } from "../../engine/flags/rfiBuilder";
import { buildDailyLogPdf } from "../../engine/flags/dailyLogReport";
import { buildRfiCloseoutPackagePdf, buildRfiLogPdf, exportRfiLogCsv, RFI_STATUSES, type RfiAttachmentInput, type RfiStatus } from "../../engine/flags/rfiLog";
import { useRfiLogStore } from "../../state/rfiLogStore";
import { hasTauri, openSuiteUrl, pickSaveAnyFile, pickSavePdf, writeFileBytes } from "../../ipc/commands";
import { sha256Hex } from "../../ipc/huddleClient";
import { uploadMailShare } from "../../ipc/resumableUpload";
import { fileCloudMailThread, fetchCloudProjects } from "../../ipc/cloudClient";
import { useServerAuthStore } from "../../state/serverAuthStore";
import { runFlagAction } from "../../engine/flags/runFlagAction";
import { FlagPropertiesDialog, type FlagProps } from "../FlagPropertiesDialog";
import { FlagActionDialog } from "../FlagActionDialog";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { useShell } from "../shell/ShellContext";
import { openLinkedFile } from "../shell/openLinkedFile";
import { buildDraftHandoffUrls } from "../../engine/interop/draftPickups";
import { redlineHost } from "../../licensing/redlineHost";
import { useAppStore } from "../../state/store";
import { launchExternal } from "../launchExternal";
import { bus } from "../../ipc/bus";
import {
  computeSequenceProgressUpdates,
  sequenceSnapshotTo4DStatusDoc,
} from "../../engine/interop/sequencePunchSync";
import { readSequenceSheet, writeSequenceCells } from "../../ipc/sequenceClient";
import { loadStoredSequenceTarget, tokenForSequenceServer } from "../SendToSequenceDialog";
import { conductor } from "../../engine/conductor/conductor";
import { PanelMenu, actionItem, usePanelMenu } from "./panelMenu";
import { useT } from "../useT";

const FLAG_COLORS = ["#ef4a4a", "#f59e0b", "#22c55e", "#3b82f6", "#a855f7"] as const;

/**
 * Flags panel (Feature_list.md §1554-1651).
 *
 * A flag is NOT necessarily a markup, so this panel is not a filter over
 * `scene.markups`: it merges LINKED flags (flag markups, owned by the scene)
 * with UNLINKED flags (panel-only records in `flagsStore`) into one ordered
 * list — see `engine/flags/flags.ts`.
 *
 * Toolbar (§1560-1570): Flag (add linked) · Add (add unlinked) · Delete ·
 * Action · Properties. Rows show a link symbol on linked flags (§1576) and
 * extend to full width on the current page (§1644); drag a row to reorder
 * (§1647).
 */
export function FlagsPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const punchStatusLabel = (id: PunchStatus, fallback: string) =>
    id === "open"
      ? tr("punch.statusOpen")
      : id === "in_progress"
        ? tr("punch.statusInProgress")
        : id === "closed"
          ? tr("punch.statusResolved")
          : fallback;
  const orientation = useDockOrientation(api, wrapRef);
  const shell = useShell();
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const doc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId));
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined) ?? EMPTY_SCENE);
  const activeTool = useSceneStore((s) => s.activeTool);
  const activeFlagDefaults = useSceneStore((s) => s.activeFlagDefaults);
  const docFlags = useFlagsStore((s) => s.ofDoc(activeDocId));

  const [selected, setSelected] = useState<string | null>(null);
  const [propsFor, setPropsFor] = useState<FlagView | null>(null);
  const [actionFor, setActionFor] = useState<FlagView | null>(null);
  const [pickedRect, setPickedRect] = useState<{ page: number; rect: FlagRect } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; flag: FlagView } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [thisPageOnly, setThisPageOnly] = useState(false);
  const planroomRooms = usePlanroomStore((s) => s.rooms);
  const huddleRooms = useHuddleStore((s) => s.rooms);
  const activeCollabRoom = useMemo(() => {
    if (!activeDocId) return null;
    for (const r of Object.values(planroomRooms)) {
      if (r.localDocId === activeDocId) return { queued: r.queuedCount ?? 0, label: "Plan Room" };
    }
    for (const r of Object.values(huddleRooms)) {
      if (r.localDocId === activeDocId) return { queued: r.queuedCount ?? 0, label: "Huddle" };
    }
    return null;
  }, [activeDocId, planroomRooms, huddleRooms]);

  const [panelMode, setPanelMode] = useState<"flags" | "punch">("flags");
  const [punchStatusFilter, setPunchStatusFilter] = useState<PunchStatus | "all">("all");
  const [punchTradeFilter, setPunchTradeFilter] = useState<string>("all");
  const [exportingPunch, setExportingPunch] = useState(false);
  const [voicePunchOpen, setVoicePunchOpen] = useState(false);
  const [annotatingPhoto, setAnnotatingPhoto] = useState<{ markupId: string; photo: MarkupPhoto } | null>(null);
  const punchCsvInputRef = useRef<HTMLInputElement | null>(null);
  const rfiAttachInputRef = useRef<HTMLInputElement | null>(null);
  const attachTargetIdRef = useRef<string | null>(null);
  const rfiEntries = useRfiLogStore((s) => s.entries);
  const rfiAttachments = useRfiLogStore((s) => s.attachmentsById);
  const setRfiStatus = useRfiLogStore((s) => s.setStatus);
  const setRfiResponseNotes = useRfiLogStore((s) => s.setResponseNotes);
  const addRfiAttachments = useRfiLogStore((s) => s.addAttachments);
  const removeRfiAttachment = useRfiLogStore((s) => s.removeAttachment);
  const removeRfiEntry = useRfiLogStore((s) => s.remove);
  const dragKey = useRef<string | null>(null);

  useEffect(() => {
    setSelected(null);
    setMenu(null);
    setPropsFor(null);
    setActionFor(null);
  }, [activeDocId]);

  const flagMarkups = useMemo(
    () => scene.markups.filter((m): m is FlagMarkup => m.type === "flag"),
    [scene.markups],
  );
  const views = useMemo(() => flagViews(docFlags, flagMarkups), [docFlags, flagMarkups]);
  const markupById = useMemo(() => new Map(flagMarkups.map((m) => [m.id, m])), [flagMarkups]);
  const punchItems = useMemo(() => collectPunchItems(scene.markups), [scene.markups]);
  const punchSummary = useMemo(() => summarizePunchItems(punchItems), [punchItems]);
  const filteredPunch = useMemo(
    () =>
      punchItems.filter((it) => {
        if (punchStatusFilter !== "all" && it.punchStatus !== punchStatusFilter) return false;
        if (punchTradeFilter !== "all" && it.trade !== punchTradeFilter) return false;
        return true;
      }),
    [punchItems, punchStatusFilter, punchTradeFilter],
  );

  const createPunchPin = () => {
    if (!activeDocId) return;
    const page = doc?.currentPage ?? 0;
    const sz = docRegistry.get(activeDocId)?.pageSizes.get(page);
    const num = `P-${String(punchItems.length + 1).padStart(2, "0")}`;
    const m: FlagMarkup = {
      id: newId(),
      type: "flag",
      page,
      layerId: scene.activeLayerId,
      author: currentAuthor(),
      createdAt: Date.now(),
      subject: "Punch Item",
      strokeColor: activeFlagDefaults.color ?? FLAG_DEFAULT_COLOR,
      fillColor: activeFlagDefaults.color ?? FLAG_DEFAULT_COLOR,
      strokeWidth: 1.5,
      strokeOpacity: 1,
      fillOpacity: 1,
      lineStyle: "solid",
      x: (sz?.width ?? 612) * 0.45,
      y: (sz?.height ?? 792) * 0.55,
      width: FLAG_WIDTH,
      height: FLAG_HEIGHT,
      label: `${num} Field Punch`,
      punch: {
        number: num,
        trade: punchTradeFilter === "all" ? "General" : punchTradeFilter,
        priority: "medium",
        punchStatus: "open",
      },
    };
    history.execute(new AddMarkupsCommand(activeDocId, [m], "Add punch pin"));
    useSceneStore.getState().setSelection(activeDocId, [m.id]);
  };

  const patchPunchMeta = (
    markupId: string,
    patch: Partial<{ punchStatus: PunchStatus; trade: string; priority: PunchPriority; assignee: string; dueDate: string }>,
  ) => {
    if (!activeDocId) return;
    const m = scene.markups.find((x) => x.id === markupId);
    if (!m) return;
    history.execute(
      new ModifyMarkupsCommand(activeDocId, [m], [
        { ...m, punch: { ...m.punch, ...patch } },
      ]),
    );
  };

  const addPunchPhoto = (markupId: string, photo: MarkupPhoto, phase: "before" | "after") => {
    if (!activeDocId) return;
    const m = scene.markups.find((x) => x.id === markupId);
    if (!m) return;
    const nextPhoto: MarkupPhoto = { ...photo, phase };
    history.execute(
      new ModifyMarkupsCommand(activeDocId, [m], [addPhotoToMarkup(m, nextPhoto)]),
    );
  };

  const exportPunchReport = async () => {
    if (!activeDocId || exportingPunch) return;
    setExportingPunch(true);
    try {
      const rt = docRegistry.get(activeDocId);
      const deepLinkOrigin = typeof window !== "undefined" && /^https?:/i.test(window.location.origin)
        ? window.location.origin
        : "https://redline.amalgative.com";
      const res = await buildPunchListPdf({
        title: `${doc?.name ?? "Drawing"} — Punch List Report`,
        projectName: doc?.name ?? "Project",
        items: punchItems,
        sourcePdfBytes: rt ? new Uint8Array(rt.pdfBytes) : undefined,
        deepLinkOrigin,
        pageLabel: (p) => resolvePageLabel(activeDocId, p, null),
      });
      const ab = res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer;
      bus.emit("document:openBytes", { name: "punch-list-report.pdf", bytes: ab });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setExportingPunch(false);
    }
  };

  const exportDailyLog = async () => {
    if (!activeDocId || exportingPunch) return;
    setExportingPunch(true);
    try {
      const flagRecs = useFlagsStore.getState().ofDoc(activeDocId).unlinked;
      const bytes = await buildDailyLogPdf(scene.markups, flagRecs, {
        project: doc?.name ?? "Project",
        date: new Date().toISOString().slice(0, 10),
        inspector: currentAuthor(),
        pageLabel: (p) => resolvePageLabel(activeDocId, p, null),
      });
      bus.emit("document:openBytes", { name: "daily-log-report.pdf", bytes: new Uint8Array(bytes).buffer });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setExportingPunch(false);
    }
  };

  const exportPunchCsv = async () => {
    if (!activeDocId || punchItems.length === 0) return;
    try {
      setError(null);
      const csv = exportPunchListCsv(punchItems, (p) => resolvePageLabel(activeDocId, p, null));
      const stem = (doc?.name ?? "punch-list").replace(/\.pdf$/i, "");
      const target = await pickSaveAnyFile(`${stem}-punch.csv`);
      if (!target) return;
      await writeFileBytes(target, new TextEncoder().encode(csv), "text/csv;charset=utf-8");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const importPunchCsv = async (file: File) => {
    if (!activeDocId) return;
    try {
      setError(null);
      const text = await file.text();
      const parsed = parsePunchUpdatesCsv(text);
      if (parsed.errors.length > 0 && parsed.updates.length === 0) {
        setError(parsed.errors[0] ?? "Failed to import punch CSV.");
        return;
      }
      const applied = applyPunchUpdatesToMarkups(scene.markups, parsed.updates);
      if (applied.updatedCount === 0) {
        setError("No matching punch items changed in CSV.");
        return;
      }
      history.execute(new ModifyMarkupsCommand(activeDocId, applied.before, applied.after));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const exportItemRfi = async (item: PunchItem) => {
    if (!activeDocId) return;
    try {
      setError(null);
      const deepLinkOrigin = typeof window !== "undefined" && /^https?:/i.test(window.location.origin)
        ? window.location.origin
        : "https://redline.amalgative.com";
      const rfiNumber = `RFI-${item.number.replace(/^P-/i, "")}`;
      const sheetLabel = resolvePageLabel(activeDocId, item.page, null) || `Page ${item.page + 1}`;
      const res = await buildRfiPdf({
        rfiNumber,
        projectName: doc?.name ?? "Project",
        sheetLabel,
        item,
        deepLinkOrigin,
      });
      useRfiLogStore.getState().upsert({
        id: rfiNumber.toLowerCase(),
        rfiNumber,
        punchId: item.id,
        punchNumber: item.number,
        title: item.title,
        sheetLabel,
        trade: item.trade,
        assignee: item.assignee,
        dueDate: item.dueDate,
        status: "sent",
      });
      const outPath = await pickSavePdf(`${rfiNumber}.pdf`);
      if (!outPath) return;
      await writeFileBytes(outPath, res.bytes, "application/pdf");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const exportRfiRegisterCsv = async () => {
    if (rfiEntries.length === 0) return;
    try {
      setError(null);
      const csv = exportRfiLogCsv(rfiEntries);
      const stem = (doc?.name ?? "project").replace(/\.pdf$/i, "");
      const target = await pickSaveAnyFile(`${stem}-rfi-log.csv`);
      if (!target) return;
      await writeFileBytes(target, new TextEncoder().encode(csv), "text/csv;charset=utf-8");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const exportRfiRegisterPdf = async () => {
    if (rfiEntries.length === 0) return;
    try {
      setError(null);
      const bytes = await buildRfiLogPdf({
        title: `${doc?.name ?? "Project"} — RFI Log`,
        projectName: doc?.name ?? "Project",
        entries: rfiEntries,
      });
      const outPath = await pickSavePdf("rfi-register.pdf");
      if (!outPath) return;
      await writeFileBytes(outPath, bytes, "application/pdf");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const exportRfiCloseoutPackage = async () => {
    if (rfiEntries.length === 0) return;
    try {
      setError(null);
      const res = await buildRfiCloseoutPackagePdf({
        title: `${doc?.name ?? "Project"} — RFI Closeout Package`,
        projectName: doc?.name ?? "Project",
        entries: rfiEntries,
        attachmentsByRfiId: rfiAttachments,
      });
      const outPath = await pickSavePdf("rfi-closeout-package.pdf");
      if (!outPath) return;
      await writeFileBytes(outPath, res.bytes, "application/pdf");
      if (res.failedAttachments.length > 0) {
        setError(`Saved closeout (${res.totalPages} pp.), skipped ${res.failedAttachments.length} attachment(s).`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const sel = views.find((v) => v.key === selected) ?? null;
  const activeFlag = propsFor ? (views.find((v) => v.key === propsFor.key) ?? propsFor) : null;

  const patchFlagMedia = (
    v: FlagView,
    patchFn: <T extends { photos?: MarkupPhoto[]; audioNotes?: MarkupAudio[]; videos?: MarkupVideo[] }>(item: T) => T,
    label: string,
  ) => {
    if (!activeDocId) return;
    if (v.linked) {
      const m = markupById.get(v.id);
      if (!m) return;
      history.execute(new ModifyMarkupsCommand(activeDocId, [m], [patchFn(m)]));
      return;
    }
    const rec = docFlags.unlinked.find((r) => r.id === v.id);
    if (!rec) return;
    history.execute(
      new FlagsCommand(activeDocId, label, () => {
        useFlagsStore.getState().replaceUnlinked(activeDocId, patchFn(rec));
      }),
    );
  };

  const flagVoiceTargetRef = useRef<FlagView | null>(null);
  const voiceRec = useVoiceRecorder((clip) => {
    const target = flagVoiceTargetRef.current ?? sel;
    flagVoiceTargetRef.current = null;
    if (target) patchFlagMedia(target, (it) => addAudioToMarkup(it, clip), "Flag voice note");
  });

  // A rectangle dragged for Snapshot View comes back on the bus; reopen the
  // Action dialog on the flag that asked for it, with the rect filled in.
  const awaitingRect = useRef<FlagView | null>(null);
  useEffect(
    () =>
      bus.on("flags:snapshotPicked", (p) => {
        if (p.docId !== activeDocId) return;
        const target = awaitingRect.current;
        awaitingRect.current = null;
        useSceneStore.getState().setActiveTool("select");
        if (!target) return;
        setPickedRect({ page: p.page, rect: p.rect });
        setActionFor(target);
      }),
    [activeDocId],
  );

  // Auto-clear a failed action's message (also click-to-dismiss, like the menu bar).
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(t);
  }, [error]);

  /** Place a LINKED flag: toggle Flag placement mode on/off. */
  const togglePlaceMode = () =>
    void conductor.dispatch("tool.setActive", { tool: activeTool === "flag" ? "select" : "flag" });

  /**
   * Add an UNLINKED flag on the current page (§1597-1599) — panel-only.
   *
   * ⚠ Through `flag.create` (convention rule 5) rather than the `FlagsCommand`
   * this built inline. The action's unlinked branch is the same `newFlagRecord`
   * and the same command with the same label, so nothing about the flag changes;
   * what changes is that the toolbar, the background menu and an AI client all
   * make one.
   *
   * ⚠ The panel still SELECTS the new row, and it has to read the id back out of
   * the dispatch to do it — the action mints it. Selecting a flag is view state
   * and stays here.
   */
  const addUnlinked = () => {
    if (!activeDocId) return;
    void conductor
      .dispatch("flag.create", { docId: activeDocId, page: doc?.currentPage ?? 0 })
      .then((r) => {
        if (r.ok) setSelected(`u:${(r.result as { id: string }).id}`);
      });
  };

  const remove = (v: FlagView) => {
    if (!activeDocId) return;
    if (v.linked) history.execute(new DeleteMarkupsCommand(activeDocId, [v.id]));
    else
      history.execute(
        new FlagsCommand(activeDocId, "Delete flag", () => {
          useFlagsStore.getState().removeUnlinked(activeDocId, v.id);
        }, v.title),
      );
    if (selected === v.key) setSelected(null);
  };

  /** Run the flag's Action (§1614) — the row's primary click. */
  const activate = (v: FlagView) => {
    if (!activeDocId) return;
    setSelected(v.key);
    if (v.linked) useSceneStore.getState().setSelection(activeDocId, [v.id]);
    const err = runFlagAction(activeDocId, v, markupById.get(v.id), {
      openFile: (path, page) => openLinkedFile(path, page, activeDocId, shell.openRecent),
      openExternal: (url) =>
        launchExternal(url, () => redlineHost.openExternal(url), (m) =>
          useAppStore.getState().setError?.(m),
        ),
    });
    if (err) setError(err);
  };

  /** Apply Flag Properties. Title/colour write through to a linked flag's markup
   *  (they cannot differ, §1607-1608); bold/italic is panel-only either way. */
  const applyProps = (v: FlagView, p: FlagProps, setAsDefault: boolean) => {
    if (!activeDocId) return;
    const styleCmd = new FlagsCommand(activeDocId, "Flag properties", () => {
      if (v.linked) useFlagsStore.getState().setLinkedStyle(activeDocId, v.id, { bold: p.bold, italic: p.italic });
      else {
        const rec = docFlags.unlinked.find((r) => r.id === v.id);
        if (rec)
          useFlagsStore
            .getState()
            .replaceUnlinked(activeDocId, { ...rec, title: p.title, color: p.color, bold: p.bold, italic: p.italic });
      }
    }, p.title);

    const markup = v.linked ? markupById.get(v.id) : undefined;
    if (markup) {
      const next: FlagMarkup = { ...markup, label: p.title || undefined, strokeColor: p.color };
      history.execute(
        new CompositeCommand("Flag properties", [
          new ModifyMarkupsCommand(activeDocId, [markup], [next]),
          styleCmd,
        ], p.title),
      );
    } else {
      history.execute(styleCmd);
    }

    // §1610-1612: Set as Default is for unlinked flags only.
    if (setAsDefault && !v.linked) {
      useSettingsStore
        .getState()
        .update((s) => ({ ...s, flagDefaults: { color: p.color, bold: p.bold, italic: p.italic } }));
    }
  };

  const applyAction = (v: FlagView, action: FlagView["action"]) => {
    if (!activeDocId || v.linked) return; // linked actions are fixed (§1615)
    const rec = docFlags.unlinked.find((r) => r.id === v.id);
    if (!rec) return;
    history.execute(
      new FlagsCommand(activeDocId, "Flag action", () => {
        useFlagsStore.getState().replaceUnlinked(activeDocId, { ...rec, action });
      }),
    );
  };

  /** Get Rectangle: close the dialog, arm the snapshot-region tool, and wait for
   *  the drag to come back on the bus. */
  const getRectangle = (v: FlagView) => {
    awaitingRect.current = v;
    setActionFor(null);
    setPickedRect(null);
    useSceneStore.getState().setActiveTool("snapshotregion");
  };

  const onDrop = (targetKey: string) => {
    const key = dragKey.current;
    dragKey.current = null;
    if (!activeDocId || !key || key === targetKey) return;
    const to = views.findIndex((v) => v.key === targetKey);
    if (to < 0) return;
    const order = reorderedKeys(views, key, to);
    history.execute(
      new FlagsCommand(activeDocId, "Reorder flags", () => {
        useFlagsStore.getState().setOrder(activeDocId, order);
      }),
    );
  };

  const menuItems = (v: FlagView): ContextMenuItem[] => [
    { label: "Go to flag", onClick: () => activate(v) },
    ...(v.linked
      ? []
      : [{ label: "Action…", onClick: () => { setPickedRect(null); setActionFor(v); } }]),
    { label: "Properties…", onClick: () => setPropsFor(v) },
    {
      label: "Send to Sequence…",
      onClick: () =>
        bus.emit("sequence:sendOpen", {
          title: v.title || "Flag",
          notes: `Flag on page ${v.page + 1}`,
          page: v.page,
        }),
    },
    { label: "Delete", onClick: () => remove(v), separatorBefore: true },
  ];

  /**
   * The BACKGROUND menu — the two ways to make a flag, on the surface a document
   * with no flags is entirely made of.
   *
   * ⚠ Both are offered, and their labels say which is which. §1554's two kinds
   * are not interchangeable — one marks the DRAWING, one marks the SHEET — and a
   * single "Add flag" here would pick one of them on the drafter's behalf.
   */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    actionItem("tool.setActive", { tool: "flag" }, {
      label: "Place Flag",
      disabled: !activeDocId,
      title: activeDocId ? "Place flag on page (Shift+F)" : "Open a document first",
    }),
    actionItem("flag.create", () => ({ docId: activeDocId, page: doc?.currentPage ?? 0 }), {
      label: "Page Flag",
      disabled: !activeDocId,
      title: activeDocId ? "Add panel-only flag for this page" : "Open a document first",
    }),
  ];

  const currentPage = doc?.currentPage ?? -1;
  const fq = filter.trim().toLowerCase();
  const shownViews = views.filter((v) => {
    if (thisPageOnly && v.page !== currentPage) return false;
    if (fq && !v.title.toLowerCase().includes(fq) && !describeFlagAction(v.action).toLowerCase().includes(fq)) return false;
    return true;
  });

  const stepFlag = (dir: -1 | 1) => {
    if (!shownViews.length) return;
    const idx = sel ? shownViews.findIndex((v) => v.key === sel.key) : -1;
    const nextIdx = idx < 0 ? (dir > 0 ? 0 : shownViews.length - 1) : (idx + dir + shownViews.length) % shownViews.length;
    activate(shownViews[nextIdx]!);
  };

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.flags" /></span>
        <span className="pnl-count">{panelMode === "punch" ? punchItems.length : views.length}</span>
      </div>
      <div className="pnl-toolbar">
        <button
          type="button"
          className={`tool${panelMode === "flags" ? " sel" : ""}`}
          onClick={() => setPanelMode("flags")}
        >
          Flags ({views.length})
        </button>
        <button
          type="button"
          className={`tool${panelMode === "punch" ? " sel" : ""}`}
          data-testid="flags-mode-punch"
          onClick={() => setPanelMode("punch")}
        >
          {tr("punch.title")} ({punchItems.length})
        </button>
      </div>
      {panelMode === "punch" ? (
        <>
          <div className="pnl-toolbar">
            <button
              type="button"
              className="btn"
              data-testid="punch-new-btn"
              disabled={!activeDocId}
              onClick={createPunchPin}
            >
              {tr("punch.newPin")}
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="flags-voice-punch-btn"
              disabled={!activeDocId}
              title="Dictate or type a punch item to drop a pin"
              onClick={() => setVoicePunchOpen(true)}
            >
              Voice Punch
            </button>
            <button
              type="button"
              className="tool"
              data-testid="punch-export-pdf"
              disabled={!activeDocId || punchItems.length === 0 || exportingPunch}
              onClick={() => void exportPunchReport()}
            >
              {exportingPunch ? tr("submittal.building") : tr("punch.exportPdf")}
            </button>
            <button
              type="button"
              className="tool"
              data-testid="flags-daily-log-pdf"
              disabled={!activeDocId || exportingPunch}
              title="Compile punch items, site photos, and inspection notes into a dated Daily Log PDF"
              onClick={() => void exportDailyLog()}
            >
              Daily Log PDF
            </button>
            <button
              type="button"
              className="tool"
              data-testid="punch-export-csv"
              disabled={!activeDocId || punchItems.length === 0}
              onClick={() => void exportPunchCsv()}
              title="Export punch items to CSV for external tracking"
            >
              Export CSV
            </button>
            <span className="pnl-row-wrap" data-testid="flags-suite-jumps">
              <button
                type="button"
                className="tool"
                disabled={!activeDocId}
                title="Open current sheet in Amalgative Draft"
                onClick={() => {
                  if (!activeDocId) return;
                  const urls = buildDraftHandoffUrls({
                    docName: doc?.name ?? "Sheet.pdf",
                    markupCount: punchItems.length,
                  });
                  void openSuiteUrl(hasTauri() ? urls.desktopUrl : urls.webUrl);
                }}
              >
                Open in Draft
              </button>
              <button
                type="button"
                className="tool"
                disabled={!activeDocId}
                title="Jump to Amalgative Sequence schedule"
                onClick={() => {
                  const target = loadStoredSequenceTarget();
                  const url = hasTauri()
                    ? `amalgative-sequence://open?label=${encodeURIComponent(doc?.name ?? "Sheet")}`
                    : target.serverUrl || "https://sequence.amalgative.com";
                  void openSuiteUrl(url);
                }}
              >
                Open in Sequence
              </button>
            </span>
            <button
              type="button"
              className="tool"
              data-testid="flags-sync-sequence"
              disabled={!activeDocId || punchItems.length === 0}
              title="Push Field Punch % Complete updates to the linked Sequence sheet and update 4D BIM"
              onClick={() => {
                void (async () => {
                  const target = loadStoredSequenceTarget();
                  if (!target?.serverUrl || !target.roomId || !target.sheetId) {
                    setError("No Sequence sheet linked yet. Use Send to Sequence once to link a schedule sheet.");
                    return;
                  }
                  try {
                    const token = tokenForSequenceServer(target.serverUrl);
                    const snap = await readSequenceSheet(target.serverUrl, token, {
                      roomId: target.roomId,
                      sheetId: target.sheetId,
                    });
                    const upd = computeSequenceProgressUpdates(punchItems, snap);
                    if (upd.writes.length > 0) {
                      await writeSequenceCells(target.serverUrl, token, {
                        roomId: target.roomId,
                        sheetId: target.sheetId,
                        writes: upd.writes,
                      });
                    }
                    const doc4d = sequenceSnapshotTo4DStatusDoc(snap, punchItems);
                    bus.emit("model3d:apply4dSchedule", {
                      doc: doc4d,
                      sourceLabel: `Sequence (${snap.title || snap.sheetId})`,
                    });
                    setError(null);
                  } catch (e) {
                    setError(`Sequence sync failed: ${e instanceof Error ? e.message : String(e)}`);
                  }
                })();
              }}
            >
              Sync % to Sequence
            </button>
            <button
              type="button"
              className="tool"
              data-testid="punch-import-csv"
              disabled={!activeDocId}
              onClick={() => punchCsvInputRef.current?.click()}
              title="Import status/assignee/due date updates from Punch CSV"
            >
              Import CSV
            </button>
            <input
              ref={punchCsvInputRef}
              type="file"
              accept=".csv,text/csv"
              aria-label="Import Punch CSV"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void importPunchCsv(f);
              }}
            />
            {activeCollabRoom && (
              <span className="pnl-badge" data-testid="punch-sync-badge">
                {activeCollabRoom.queued > 0
                  ? `${activeCollabRoom.label}: ${activeCollabRoom.queued} queued`
                  : `${activeCollabRoom.label}: Synced`}
              </span>
            )}
          </div>
          <div className="pnl-toolbar">
            <select
              className="pnl-inp"
              aria-label="Filter punch status"
              value={punchStatusFilter}
              onChange={(e) => setPunchStatusFilter(e.target.value as PunchStatus | "all")}
            >
              <option value="all">All statuses ({punchSummary.total})</option>
              {PUNCH_STATUSES.map((s) => (
                <option key={s.id} value={s.id}>
                  {punchStatusLabel(s.id, s.label)} ({punchSummary[s.id]})
                </option>
              ))}
            </select>
            <select
              className="pnl-inp"
              aria-label="Filter punch trade"
              value={punchTradeFilter}
              onChange={(e) => setPunchTradeFilter(e.target.value)}
            >
              <option value="all">All trades</option>
              {PUNCH_TRADES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
          <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
            {!activeDocId ? (
              <p className="pnl-note">Open a document to record field punch items.</p>
            ) : filteredPunch.length === 0 ? (
              <p className="pnl-note">No punch items yet. Click &ldquo;+ Punch Pin&rdquo; to drop an inspection pin.</p>
            ) : (
              filteredPunch.map((item) => {
                const pair = pairBeforeAfterPhotos(item.photos);
                return (
                  <div className="sigreq-card" key={item.id} data-testid={`punch-item-${item.id}`}>
                    <div className="sigreq-row">
                      <button
                        type="button"
                        className="tool"
                        onClick={() => {
                          if (!activeDocId) return;
                          useDocumentsStore.getState().setCurrentPage(activeDocId, item.page);
                          useSceneStore.getState().setSelection(activeDocId, [item.id]);
                        }}
                      >
                        <strong>{item.number}</strong> · p.{resolvePageLabel(activeDocId, item.page, null)}
                      </button>
                      <select
                        value={item.punchStatus}
                        aria-label={`${item.number} status`}
                        onChange={(e) => patchPunchMeta(item.id, { punchStatus: e.target.value as PunchStatus })}
                      >
                        {PUNCH_STATUSES.map((s) => (
                          <option key={s.id} value={s.id}>
                            {punchStatusLabel(s.id, s.label)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="hint">{item.title}</div>
                    <div className="punch-meta-grid">
                      <select
                        value={item.trade}
                        aria-label={`${item.number} trade`}
                        onChange={(e) => patchPunchMeta(item.id, { trade: e.target.value })}
                      >
                        {PUNCH_TRADES.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                      <select
                        value={item.priority}
                        aria-label={`${item.number} ${tr("punch.priority")}`}
                        onChange={(e) => patchPunchMeta(item.id, { priority: e.target.value as PunchPriority })}
                      >
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                        <option value="critical">Critical</option>
                      </select>
                    </div>
                    <div className="punch-fields">
                      <input
                        type="text"
                        className="pnl-inp"
                        placeholder="Assignee"
                        value={item.assignee}
                        onChange={(e) => patchPunchMeta(item.id, { assignee: e.target.value })}
                      />
                      <input
                        type="date"
                        className="pnl-inp"
                        aria-label={`${item.number} due date`}
                        value={item.dueDate}
                        onChange={(e) => patchPunchMeta(item.id, { dueDate: e.target.value })}
                      />
                    </div>
                    <div className="pnl-btnrow pnl-btnrow--wrap">
                      <CameraCaptureButton
                        label={pair.before ? "📷 Before ✓" : "📷 Before"}
                        title="Capture or attach Before inspection photo"
                        onCaptured={(ph) => addPunchPhoto(item.id, ph, "before")}
                        onError={(msg) => setError(msg)}
                      />
                      <CameraCaptureButton
                        label={pair.after ? "📷 After ✓" : "📷 After"}
                        title="Capture or attach After verification photo"
                        onCaptured={(ph) => addPunchPhoto(item.id, ph, "after")}
                        onError={(msg) => setError(msg)}
                      />
                      {pair.before && (
                        <button
                          type="button"
                          className="tool"
                          data-testid="punch-annotate-photo"
                          title="Draw arrows/callouts directly onto Before photo"
                          onClick={() => setAnnotatingPhoto({ markupId: item.id, photo: pair.before! })}
                        >
                          Annotate Before
                        </button>
                      )}
                      {pair.after && (
                        <button
                          type="button"
                          className="tool"
                          data-testid="punch-annotate-after"
                          title="Draw arrows/callouts directly onto After photo"
                          onClick={() => setAnnotatingPhoto({ markupId: item.id, photo: pair.after! })}
                        >
                          Annotate After
                        </button>
                      )}
                      <button
                        type="button"
                        className="tool"
                        data-testid="punch-rfi-btn"
                        title="Generate a Field RFI PDF from this punch item"
                        onClick={() => void exportItemRfi(item)}
                      >
                        Create RFI…
                      </button>
                    </div>
                  </div>
                );
              })
            )}
            <div className="sigreq-card" data-testid="punch-rfi-log">
              <div className="sigreq-row">
                <strong>RFI Log ({rfiEntries.length})</strong>
                <div className="pnl-btnrow">
                  <button
                    type="button"
                    className="tool"
                    data-testid="rfi-export-csv"
                    disabled={rfiEntries.length === 0}
                    onClick={() => void exportRfiRegisterCsv()}
                  >
                    Export RFI CSV
                  </button>
                  <button
                    type="button"
                    className="tool"
                    data-testid="rfi-export-pdf"
                    disabled={rfiEntries.length === 0}
                    onClick={() => void exportRfiRegisterPdf()}
                  >
                    Export RFI PDF
                  </button>
                  <button
                    type="button"
                    className="tool"
                    data-testid="rfi-export-closeout"
                    disabled={rfiEntries.length === 0}
                    onClick={() => void exportRfiCloseoutPackage()}
                  >
                    Export Closeout…
                  </button>
                  <button
                    type="button"
                    className="tool"
                    data-testid="rfi-share-link"
                    disabled={rfiEntries.length === 0}
                    title="Upload RFI log PDF as a 14-day Mail Share link and file to Cloud Project Hub when available"
                    onClick={() => {
                      void (async () => {
                        const authState = useServerAuthStore.getState();
                        const match = Object.entries(authState.sessions)[0];
                        if (!match) {
                          setError("Sign in to an Amalgative Server in Collaboration to share an RFI link.");
                          return;
                        }
                        const bytes = await buildRfiLogPdf({
                          title: `${doc?.name ?? "Project"} — RFI Log`,
                          projectName: doc?.name ?? "Project",
                          entries: rfiEntries,
                        });
                        const sha256 = await sha256Hex(bytes);
                        const res = await uploadMailShare({
                          baseUrl: match[0],
                          bearerToken: match[1].token,
                          name: "rfi-log.pdf",
                          bytes,
                          sha256,
                        });
                        if (!res.ok) {
                          setError(res.message);
                          return;
                        }
                        void navigator.clipboard?.writeText(res.value.downloadUrl);
                        if (authState.infos[match[0]]?.capabilities?.cloud?.mailThreads) {
                          const projs = await fetchCloudProjects(match[0], match[1].token);
                          if (projs[0]) {
                            await fileCloudMailThread(match[0], match[1].token, projs[0].id, {
                              resourceId: res.value.shareId,
                              subject: `RFI Log — ${doc?.name ?? "Project"}`,
                              snippet: `${rfiEntries.length} RFI entries shared (14-day link)`,
                              mode: "link",
                            });
                          }
                        }
                        setError(`Copied 14-day RFI share link (${res.value.name}).`);
                      })();
                    }}
                  >
                    Share RFI Link…
                  </button>
                </div>
              </div>
              <input
                ref={rfiAttachInputRef}
                type="file"
                multiple
                accept=".pdf,application/pdf,image/png,image/jpeg"
                hidden
                onChange={(e) => {
                  const targetId = attachTargetIdRef.current;
                  const fileList = e.currentTarget.files;
                  if (!targetId || !fileList?.length) return;
                  const picked = Array.from(fileList);
                  e.currentTarget.value = "";
                  void (async () => {
                    const loaded: RfiAttachmentInput[] = [];
                    for (const file of picked) {
                      const buf = await file.arrayBuffer();
                      loaded.push({ name: file.name, mime: file.type, bytes: new Uint8Array(buf) });
                    }
                    addRfiAttachments(targetId, loaded);
                  })();
                }}
              />
              {rfiEntries.length === 0 ? (
                <p className="hint">No RFIs logged yet. Click &ldquo;Create RFI…&rdquo; on any punch card to log and export an RFI.</p>
              ) : (
                rfiEntries.map((entry, idx) => {
                  const attachedFiles = rfiAttachments[entry.id] ?? [];
                  return (
                    <div key={entry.id} style={{ display: "grid", gap: 4 }}>
                      <div className="rfi-head-row">
                        <span>
                          <strong>{entry.rfiNumber}</strong> ({entry.sheetLabel}) — {entry.title}
                        </span>
                        <button
                          type="button"
                          className="tool"
                          aria-label={`Remove ${entry.rfiNumber} from log`}
                          onClick={() => removeRfiEntry(entry.id)}
                        >
                          ×
                        </button>
                      </div>
                      <div className="pnl-btnrow pnl-btnrow--wrap">
                        <select
                          data-testid={`rfi-status-${idx}`}
                          aria-label={`${entry.rfiNumber} status`}
                          value={entry.status}
                          onChange={(e) => setRfiStatus(entry.id, e.target.value as RfiStatus)}
                        >
                          {RFI_STATUSES.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="tool"
                          data-testid={`rfi-attach-${idx}`}
                          title="Attach PDF or image response exhibit"
                          onClick={() => {
                            attachTargetIdRef.current = entry.id;
                            rfiAttachInputRef.current?.click();
                          }}
                        >
                          Attach{attachedFiles.length > 0 ? ` (${attachedFiles.length})` : "…"}
                        </button>
                      </div>
                      <input
                        type="text"
                        data-testid={`rfi-note-${idx}`}
                        aria-label={`${entry.rfiNumber} response notes`}
                        placeholder="Closeout response note…"
                        value={entry.responseNotes ?? ""}
                        onChange={(e) => setRfiResponseNotes(entry.id, e.target.value, currentAuthor())}
                      />
                      {attachedFiles.length > 0 && (
                        <div className="pnl-btnrow">
                          {attachedFiles.map((att) => (
                            <button
                              key={att.name}
                              type="button"
                              className="tool"
                              title={`Remove attachment ${att.name}`}
                              onClick={() => removeRfiAttachment(entry.id, att.name)}
                            >
                              {att.name} ×
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </>
      ) : (
      <>
      {/* Flags toolbar — §1560-1570. */}
      <div className="pnl-toolbar">
        <button
          className={`tool${activeTool === "flag" ? " sel" : ""}`}
          onClick={togglePlaceMode}
          disabled={!activeDocId}
          title={activeTool === "flag" ? "Exit flag placement mode" : "Place flag on page (Shift+F)"}
        >
          Place Flag
        </button>
        <button className="tool" onClick={addUnlinked} disabled={!activeDocId} title="Add panel-only flag for this page">
          Page Flag
        </button>
        <button className="tool" onClick={() => sel && remove(sel)} disabled={!sel} title="Delete selected flag">
          Delete
        </button>
        <button
          className="tool"
          onClick={() => { setPickedRect(null); if (sel) setActionFor(sel); }}
          disabled={!sel || sel.linked}
          title={sel?.linked ? "Linked flags always jump to their marker" : "Set selected flag's action"}
        >
          Action
        </button>
        <button className="tool" onClick={() => sel && setPropsFor(sel)} disabled={!sel} title="Flag properties">
          Properties
        </button>
        <CameraCaptureButton
          label="📷"
          disabled={!sel}
          title={sel ? "Capture or attach site photo to selected flag" : "Select a flag first"}
          onCaptured={(ph) => sel && patchFlagMedia(sel, (it) => addPhotoToMarkup(it, ph), "Flag photo")}
          onError={(msg) => setError(msg)}
        />
        <button
          type="button"
          className={`tool${voiceRec.recording ? " sel" : ""}`}
          aria-pressed={voiceRec.recording}
          disabled={!sel || voiceRec.busy}
          title={
            voiceRec.recording
              ? "Stop and attach voice note to flag"
              : sel
                ? "Record voice note on selected flag"
                : "Select a flag first"
          }
          onClick={() => {
            if (voiceRec.recording) {
              voiceRec.stop();
            } else if (sel) {
              flagVoiceTargetRef.current = sel;
              void voiceRec.start();
            }
          }}
        >
          {voiceRec.recording
            ? `■ ${formatAudioDuration(voiceRec.elapsedSec)}/${formatAudioDuration(MAX_VOICE_NOTE_SECONDS)}`
            : voiceRec.busy
              ? "Saving…"
              : "🎙"}
        </button>
        {shownViews.length > 1 && (
          <>
            <button className="tool" onClick={() => stepFlag(-1)} title="Previous flag">
              ‹
            </button>
            <button className="tool" onClick={() => stepFlag(1)} title="Next flag">
              ›
            </button>
          </>
        )}
      </div>
      {activeTool === "flag" && activeDocId && (
        <div className="pnl-place-bar">
          <input
            type="text"
            className="pnl-inp"
            placeholder="Flag label (optional) — click sheet to place…"
            aria-label="Next flag label"
            value={activeFlagDefaults.label}
            onChange={(e) => useSceneStore.getState().setActiveFlagDefaults({ label: e.target.value })}
          />
          <div className="pnl-place-colors" role="group" aria-label="Next flag colour">
            {FLAG_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`pnl-color-dot${activeFlagDefaults.color === c ? " sel" : ""}`}
                style={{ backgroundColor: c }}
                onClick={() =>
                  useSceneStore.getState().setActiveFlagDefaults({
                    color: activeFlagDefaults.color === c ? null : c,
                  })
                }
                title={activeFlagDefaults.color === c ? "Use default flag colour" : `Set next flag colour ${c}`}
                aria-label={`Flag colour ${c}`}
              />
            ))}
            <button
              type="button"
              className="tool"
              onClick={() => void conductor.dispatch("tool.setActive", { tool: "select" })}
              title="Finish placing flags"
            >
              Done
            </button>
          </div>
        </div>
      )}
      {views.length > 0 && (
        <div className="pnl-toolbar">
          <input
            type="text"
            className="pnl-search-input"
            placeholder="Filter flags…"
            aria-label="Filter flags"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {filter && (
            <button type="button" className="tool" onClick={() => setFilter("")} aria-label="Clear filter" title="Clear filter">
              ×
            </button>
          )}
          <label className="pnl-check" title="Show only flags on this page">
            <input type="checkbox" checked={thisPageOnly} onChange={(e) => setThisPageOnly(e.target.checked)} />
            This page
          </label>
        </div>
      )}
      {error && <p className="pnl-note err" onClick={() => setError(null)}>{error}</p>}
      {voiceRec.error && (
        <p className="pnl-note err" onClick={voiceRec.clearError}>{voiceRec.error}</p>
      )}
      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        {!activeDocId ? (
          <p className="pnl-note">Open a document to see its flags.</p>
        ) : views.length === 0 ? (
          <p className="pnl-note">
            No flags. Place a flag on the page (Shift+F) or add a page flag.
          </p>
        ) : shownViews.length === 0 ? (
          <p className="pnl-note">No flags match that filter.</p>
        ) : (
          <ul className="pnl-flags" role="list">
            {shownViews.map((v) => (
              <li
                key={v.key}
                draggable
                onDragStart={() => (dragKey.current = v.key)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  onDrop(v.key);
                }}
              >
                <button
                  className={
                    `pnl-flag-row${v.key === selected ? " sel" : ""}` +
                    // §1644: a flag on the page you're looking at runs full width.
                    (v.page === currentPage ? " oncur" : "")
                  }
                  onClick={() => activate(v)}
                  onDoubleClick={() => setPropsFor(v)}
                  onKeyDown={(e) => {
                    if (e.key === "F2") {
                      e.preventDefault();
                      setPropsFor(v);
                    } else if (e.key === "Delete" || e.key === "Backspace") {
                      e.preventDefault();
                      remove(v);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setSelected(v.key);
                    setMenu({ x: e.clientX, y: e.clientY, flag: v });
                  }}
                  title={describeFlagAction(v.action)}
                >
                  <span className="pnl-flag-chip" style={{ background: v.color }} aria-hidden="true" />
                  <span
                    className="pnl-flag-label"
                    style={{ fontWeight: v.bold ? 700 : undefined, fontStyle: v.italic ? "italic" : undefined }}
                  >
                    {v.title}
                  </span>
                  <span className="pnl-flag-page">p. {resolvePageLabel(activeDocId, v.page, null)}</span>
                  {(v.photos?.length ?? 0) > 0 && (
                    <span className="pnl-photo-badge" title={`${v.photos!.length} photo${v.photos!.length === 1 ? "" : "s"}`}>
                      📷 {v.photos!.length}
                    </span>
                  )}
                  {(v.audioNotes?.length ?? 0) > 0 && (
                    <span className="pnl-photo-badge" title={`${v.audioNotes!.length} voice note${v.audioNotes!.length === 1 ? "" : "s"}`}>
                      🎙 {v.audioNotes!.length}
                    </span>
                  )}
                  {(v.videos?.length ?? 0) > 0 && (
                    <span className="pnl-photo-badge" title={`${v.videos!.length} video clip${v.videos!.length === 1 ? "" : "s"}`}>
                      🎥 {v.videos!.length}
                    </span>
                  )}
                  {/* §1576: linked flags carry a symbol, unlinked ones don't. */}
                  {v.linked && <span className="pnl-flag-link" title="Linked to page marker">⛓</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      </>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.flag)}
          onClose={() => setMenu(null)}
        />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
      <FlagPropertiesDialog
        flag={activeFlag}
        onClose={() => setPropsFor(null)}
        onApply={(p, asDefault) => propsFor && applyProps(propsFor, p, asDefault)}
        onAddPhoto={(f, ph) => patchFlagMedia(f, (it) => addPhotoToMarkup(it, ph), "Flag photo")}
        onRemovePhoto={(f, pid) => patchFlagMedia(f, (it) => removePhotoFromMarkup(it, pid), "Remove flag photo")}
        onAddAudio={(f, clip) => patchFlagMedia(f, (it) => addAudioToMarkup(it, clip), "Flag voice note")}
        onRemoveAudio={(f, aid) => patchFlagMedia(f, (it) => removeAudioFromMarkup(it, aid), "Remove voice note")}
        onRenameAudio={(f, aid, lbl) => patchFlagMedia(f, (it) => updateAudioLabel(it, aid, lbl), "Rename voice note")}
        onAddVideo={(f, clip) => patchFlagMedia(f, (it) => addVideoToMarkup(it, clip), "Flag video clip")}
        onRemoveVideo={(f, vid) => patchFlagMedia(f, (it) => removeVideoFromMarkup(it, vid), "Remove video clip")}
        onRenameVideo={(f, vid, lbl) => patchFlagMedia(f, (it) => updateVideoLabel(it, vid, lbl), "Rename video clip")}
      />
      <FlagActionDialog
        flag={actionFor}
        pageCount={doc?.pageCount ?? 1}
        pickedRect={pickedRect}
        onGetRectangle={() => actionFor && getRectangle(actionFor)}
        onClose={() => { setActionFor(null); setPickedRect(null); }}
        onApply={(a) => actionFor && applyAction(actionFor, a)}
      />
      <VoicePunchDialog
        open={voicePunchOpen}
        defaultTrade={punchTradeFilter === "all" ? "General" : punchTradeFilter}
        onCreated={() => setError(null)}
        onError={(msg) => setError(msg)}
        onClose={() => setVoicePunchOpen(false)}
      />
      <PhotoAnnotatorDialog
        open={annotatingPhoto !== null}
        photoSrc={annotatingPhoto?.photo.src ?? ""}
        photoLabel={annotatingPhoto?.photo.caption || "Punch Photo"}
        onSave={(dataUrl, width, height) => {
          if (!activeDocId || !annotatingPhoto) return;
          const m = scene.markups.find((x) => x.id === annotatingPhoto.markupId);
          if (!m) return;
          const next = updatePhotoInMarkup(m, annotatingPhoto.photo.id, { src: dataUrl, width, height });
          history.execute(new ModifyMarkupsCommand(activeDocId, [m], [next]));
        }}
        onClose={() => setAnnotatingPhoto(null)}
      />
    </div>
  );
}
