import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../useT";
import type { DockviewPanelApi } from "dockview-react";
import { PanelTitle } from "./PanelTitle";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { docRegistry } from "../../engine/documents/registry";
import { history } from "../../engine/commands/history";
import { RestoreCommitCommand } from "../../engine/commands/markupCommands";
import { versionStoreFor } from "../../engine/version/amedStore";
import { bus } from "../../ipc/bus";
import { usePageModelStore } from "../../state/pageModelStore";
import { AddMarkupsCommand } from "../../engine/commands/markupCommands";
import { versionDiffClouds } from "../../engine/version/diffClouds";
import { docRegistry as registry } from "../../engine/documents/registry";
import {
  checkout,
  commitMarkups,
  diffCommits,
  sheetHash,
  listCommits,
  tagCommit,
  type Commit,
} from "../../engine/version/repo";
import type { VersionBump } from "../../engine/version/scheme";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";
import { confirmAction } from "../../state/confirmStore";
import { currentAuthor } from "../../state/authorStore";
import { hasTauri } from "../../ipc/commands";
import { useShell } from "../shell/ShellContext";

/**
 * Version Control panel — local `.amed` commit history (`spec_hard.md` §H2).
 *
 * ⚠ **This is a NEW panel, not a tab on `HistoryPanel`.** §H2.6 describes
 * `HistoryPanel.tsx` as "file history — add a Commits tab"; it is not. It is
 * the **undo stack**, a read-only view over `engine/commands/history`. The two
 * are different things at different lifetimes — the undo stack is this
 * session's operations and dies on reload, a commit is a durable restore point
 * — and putting them behind one set of tabs would invite exactly the confusion
 * where a user hunts for yesterday's revision in a list that never had it.
 *
 * ⚠ **Commits are explicit (§H2.5).** There is no autosave hook here and there
 * must not be one: autosave writes markup deltas continuously, and committing
 * on that tick produces thousands of `v0.00.NNN` entries that bury the four
 * revisions anyone cares about.
 */
export function VersionPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const shell = useShell();
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const doc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId) ?? null);
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined) ?? EMPTY_SCENE);

  const [commits, setCommits] = useState<Commit[]>([]);
  const [tags, setTags] = useState<{ name: string; commitHash: string }[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; commit: Commit; index: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [mismatchHash, setMismatchHash] = useState<string | null>(null);
  const [commitDraft, setCommitDraft] = useState<{ bump: VersionBump; message: string } | null>(null);
  const [tagDraft, setTagDraft] = useState<{ commit: Commit; name: string } | null>(null);

  const amedPath = doc?.amedPath ?? null;
  const desktop = hasTauri();

  const refresh = useCallback(async () => {
    if (!amedPath) {
      setCommits([]);
      setTags([]);
      return;
    }
    const store = versionStoreFor(amedPath);
    setCommits(await listCommits(store));
    setTags(await store.listTags());
  }, [amedPath]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    setMismatchHash(null);
    setCommitDraft(null);
    setTagDraft(null);
    setSel(null);
  }, [activeDocId]);

  /**
   * ⚠⚠ Re-read when ANYTHING writes this document's history, not only when this
   * panel does. Measured on `BB_test.pdf`: `version.commit` dispatched from the
   * conductor wrote `v0.00.001` with 74 markups — `version.list` agreed — while
   * this panel went on showing "No versions yet". Since §H1.8 the AI, the MCP
   * bridge and Action Wizard macros all dispatch it.
   *
   * ⚠ Worse than the other three instances of this shape: a user who believes
   * the commit failed commits AGAIN, so a stale panel here manufactures the
   * duplicate history it appears to be missing.
   *
   * ⚠ Matched on `.amed` PATH — the history belongs to the file, not the tab.
   */
  useEffect(
    () => bus.on("version:changed", (e) => { if (e.amedPath === amedPath) void refresh(); }),
    [amedPath, refresh],
  );

  /** Run `fn`, surfacing its message rather than throwing into the render. */
  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    setMismatchHash(null);
    try {
      const msg = await fn();
      if (msg) setNote(msg);
      await refresh();
    } catch (e) {
      // ⚠ §H2.3's refusals carry the reason a user needs — the sheet a commit
      // expected, the schema it was written under. Showing `String(e)` keeps
      // that; a generic "could not restore" would throw it away.
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const commitNow = (bump: VersionBump) => {
    if (!activeDocId || !amedPath) return;
    setTagDraft(null);
    setCommitDraft({ bump, message: "" });
  };

  const submitCommit = () => {
    if (!commitDraft) return;
    const message = commitDraft.message.trim();
    const bump = commitDraft.bump;
    if (!message) return;
    setCommitDraft(null);
    void run(async () => {
      if (!activeDocId || !amedPath) return null;
      const rt = docRegistry.get(activeDocId);
      if (!rt) throw new Error("This document has no runtime — it is not open.");
      const res = await commitMarkups(versionStoreFor(amedPath), {
        markups: scene.markups,
        pdfHash: await sheetHash(new Uint8Array(rt.pdfBytes), usePageModelStore.getState().modelOf(activeDocId)),
        message,
        author: currentAuthor(activeDocId),
        timestamp: Date.now(),
        bump,
      });
      return `Saved ${res.commit.version} (${res.entryCount} markup${res.entryCount === 1 ? "" : "s"}).`;
    });
  };

  const restore = (c: Commit, force = false) =>
    void run(async () => {
      if (!activeDocId || !amedPath) return null;
      const rt = docRegistry.get(activeDocId);
      if (!rt) throw new Error("This document has no runtime — it is not open.");
      let restored;
      try {
        restored = await checkout(versionStoreFor(amedPath), c.hash, {
          currentPdfHash: await sheetHash(new Uint8Array(rt.pdfBytes), usePageModelStore.getState().modelOf(activeDocId)),
          force,
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes("different base PDF")) setMismatchHash(c.hash);
        throw e;
      }
      const before = useSceneStore.getState().scenes[activeDocId]?.markups ?? [];
      // Routes the command bus, so one ⌘Z reverses it (§H2.6).
      history.execute(new RestoreCommitCommand(activeDocId, before, restored, c.version));
      return `Restored ${c.version} (${restored.length} markup${restored.length === 1 ? "" : "s"}). Press Undo to revert.`;
    });

  /** A mismatch refuses by default; the override is a second, explicit click. */
  const restoreAnyway = (c: Commit) =>
    void run(async () => {
      const ok = await confirmAction({
        message:
          `${c.version} was made against a different sheet than the one open now.\n\n` +
          `Restoring it will place its markups over the current drawing, where they may not belong.\n\n` +
          `Restore anyway?`,
        confirmLabel: "Restore anyway",
      });
      if (!ok) return null;
      await restore(c, true);
      return null;
    });

  const tag = (c: Commit) => {
    if (!amedPath) return;
    setCommitDraft(null);
    setSel(c.hash);
    setTagDraft({ commit: c, name: tags.find((t) => t.commitHash === c.hash)?.name ?? "" });
  };

  const submitTag = () => {
    if (!tagDraft || !amedPath) return;
    const name = tagDraft.name.trim();
    const target = tagDraft.commit;
    if (!name) return;
    setTagDraft(null);
    void run(async () => {
      await tagCommit(versionStoreFor(amedPath), name, target.hash);
      return `Tagged ${target.version} as “${name}”.`;
    });
  };

  /**
   * Compare a commit with the one after it — the question people actually ask —
   * and draw the answer ON THE CANVAS (§H2.4).
   *
   * ⚠ The clouds are MARKUPS, exactly as §275 Compare's are, so they join the
   * scene and the next commit would include them. Two things make that
   * manageable: they route the command bus (one ⌘Z removes the whole set), and
   * they carry their own `Version — …` subject so the Markups List groups them
   * apart from a sheet comparison and they can be found and deleted together.
   */
  const diffWithNext = (c: Commit, i: number) =>
    void run(async () => {
      if (!amedPath || !activeDocId) return null;
      const next = commits[i + 1];
      if (!next) return null;
      const d = await diffCommits(versionStoreFor(amedPath), c.hash, next.hash);
      const counts = `${d.added.length} added, ${d.deleted.length} deleted, ${d.modified.length} modified`;
      if (!d.added.length && !d.deleted.length && !d.modified.length) {
        return `${c.version} → ${next.version}: no changes.`;
      }

      const rt = registry.get(activeDocId);
      const page = useDocumentsStore.getState().documents.find((x) => x.id === activeDocId)?.currentPage ?? 0;
      const size = rt?.pageSizes.get(page);
      if (!rt || !size) {
        // ⚠ Reported rather than silently skipping the drawing half: a caller
        // that got counts and no clouds must know which happened.
        return `${c.version} → ${next.version}: ${counts}. (Page not measured yet — open the page to draw them.)`;
      }

      const { clouds, offPage, otherPages } = versionDiffClouds(d, {
        page,
        widthPts: size.width,
        heightPts: size.height,
        layerId: sceneOfActiveLayer(),
        author: currentAuthor(activeDocId),
        createdAt: Date.now(),
      });
      if (clouds.length) {
        history.execute(
          new AddMarkupsCommand(activeDocId, clouds, `Show changes ${c.version} → ${next.version}`),
        );
      }

      const extra = [
        offPage ? `${offPage} off the page` : "",
        otherPages ? `${otherPages} on other pages` : "",
      ].filter(Boolean).join(", ");
      return (
        `${c.version} → ${next.version}: ${counts}. Drew ${clouds.length} cloud(s) on page ${page + 1}` +
        `${extra ? ` (${extra})` : ""}. Undo to remove them.`
      );
    });

  /** The layer new clouds land on — the document's active layer, like any tool. */
  const sceneOfActiveLayer = (): string | null =>
    (activeDocId ? useSceneStore.getState().scenes[activeDocId]?.activeLayerId : null) ?? null;

  /**
   * Why Commit is unavailable, or `null` when it is available.
   *
   * ⚠ The SAME sentence the body shows, so a tooltip and the panel text cannot
   * drift into two different explanations of one state — the §H7 panels settled
   * that the reason belongs on the control, not only in prose.
   */
  const commitBlocked: string | null = !doc
    ? "Open a document to start a version history."
    : !amedPath
      ? `${doc.name} has no .amed project file yet — save it as a project to start a version history.`
      : null;

  /**
   * The BACKGROUND menu — the three Commits, on a panel whose list is empty
   * until the first one is made.
   *
   * ⚠ All three are carried, not just the primary. The bump variants are the
   * rarely-used ones, which is exactly why the drafter who wants one needs to be
   * able to find it; the toolbar's visual weight already says which is everyday.
   *
   * ⚠ Each takes `commitBlocked` as its disabled reason — the same sentence the
   * buttons and the body show, so a right-click cannot become a fourth place
   * this panel explains itself differently.
   */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = (
    [
      ["Commit", "iteration", "Commit a restore point you can come back to"],
      ["Commit (minor)", "minor", "Bump the minor version"],
      ["Commit (major)", "major", "Bump the major version"],
    ] as const
  ).map(([label, bump, why]) =>
    uiItem(
      label,
      "`commitNow` runs the .amed write through the panel's own busy/note/error " +
        "surface, which is where a failed commit has to be reported. `version.commit` " +
        "is the same operation for a caller that reads a result value instead.",
      () => commitNow(bump),
      { disabled: busy || !amedPath, title: commitBlocked ?? why },
    ),
  );

  /**
   * The row menu. ⚠ The row's verbs only appear once it is SELECTED (they live
   * in an expanding button row), so before this the only way to reach Restore
   * was to click the row first. Right-click now offers them directly, and each
   * calls the same handler — including `restore`'s confirmation, which is where
   * the guard lives.
   *
   * ⚠ "Restore anyway" is deliberately NOT here. It exists only after a failed
   * restore has explained that the base PDF differs; an always-present override
   * would be an unexplained one, and this is the most destructive verb in the
   * panel.
   */
  const rowMenuItems = (c: Commit, i: number): ContextMenuItem[] => [
    { label: "Restore this version", onClick: () => restore(c), disabled: busy },
    { label: "Tag…", separatorBefore: true, onClick: () => tag(c), disabled: busy },
    {
      label: "Compare with the next version",
      onClick: () => diffWithNext(c, i),
      // The newest commit has nothing after it — same rule as the button.
      disabled: busy || i === commits.length - 1,
    },
    { label: "Commit an iteration", separatorBefore: true, onClick: () => commitNow("iteration"), disabled: busy },
  ];

  const tagsFor = (hash: string) => tags.filter((t) => t.commitHash === hash).map((t) => t.name);
  const head = commits.length ? commits[commits.length - 1] : null;

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.version-control" /></span>
        <span className="pnl-count">{commits.length}</span>
      </div>

      {/* ⚠ The toolbar sits ABOVE the empty-state early return on purpose.
          A previous panel put its Add button below one, which made the control
          unreachable on exactly the documents that needed it.

          ⚠⚠ **And it is no longer hidden when there is no `.amed`.** It used to
          be wrapped in `{amedPath && …}`, so opening the panel with nothing —
          or with a plain PDF — showed a panel with NO TOOLBAR AT ALL. That is
          what "the Version Control panel has no toolbar" meant: not that the
          buttons were missing from the code, but that the commonest state
          rendered none. It also contradicts this repo's own convention, which
          the §H7 tests state outright — *the control is DISABLED, not merely
          explained*, and the reason is given on the control itself. Hiding a
          capability makes it unfindable; disabling it with a reason teaches. */}
      <div className="pnl-toolbar">
        <button
          className="pnl-btn"
          disabled={busy || !amedPath}
          title={commitBlocked ?? "Commit a restore point you can come back to"}
          onClick={() => commitNow("iteration")}
        >
          Commit
        </button>
        {/* ⚠ Secondary (`pnl-btn2`), not `pnl-btn`. `pnl-btn` is the ACCENT
            style, so three of them side by side gave the two rarely-used bump
            variants the same visual weight as the everyday Commit. There is
            exactly one primary action here. */}
        <button
          className="pnl-btn2"
          disabled={busy || !amedPath}
          onClick={() => commitNow("minor")}
          title={commitBlocked ?? "Bump the minor version"}
        >
          Commit (minor)
        </button>
        <button
          className="pnl-btn2"
          disabled={busy || !amedPath}
          onClick={() => commitNow("major")}
          title={commitBlocked ?? "Bump the major version"}
        >
          Commit (major)
        </button>
      </div>

      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        {commitDraft && (
          <div className="pnl-section">
            <input
              className="pnl-inp"
              type="text"
              autoFocus
              value={commitDraft.message}
              placeholder={`Commit message (${commitDraft.bump})…`}
              aria-label="Commit message"
              onChange={(e) => setCommitDraft({ ...commitDraft, message: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitCommit();
                if (e.key === "Escape") setCommitDraft(null);
              }}
            />
            <div className="pnl-btnrow" style={{ flexWrap: "wrap", marginTop: 4 }}>
              <button
                type="button"
                className="pnl-btn"
                disabled={busy || !commitDraft.message.trim()}
                onClick={submitCommit}
              >
                Save commit
              </button>
              <button type="button" className="pnl-btn2" onClick={() => setCommitDraft(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {error && <p className="pnl-note err">{error}</p>}
        {note && !error && <p className="pnl-note">{note}</p>}

        {!doc ? (
          <p className="pnl-note">No document open.</p>
        ) : !amedPath ? (
          // ⚠ An ANSWER, not an error — the same distinction `version.list`
          // draws. A plain PDF simply has no history yet.
          <div className="pnl-section">
            <p className="pnl-note">
              {desktop
                ? <>Save as an <code>.amed</code> project to track local versions.</>
                : <>Local <code>.amed</code> project version tracking requires the desktop app.</>}
            </p>
            <button
              type="button"
              className="pnl-btn"
              disabled={!desktop}
              title={desktop ? "Save this document as an .amed project" : "Local .amed version tracking requires the desktop app"}
              onClick={() => shell.saveDocumentAs()}
            >
              Save Project…
            </button>
          </div>
        ) : commits.length === 0 ? (
          <p className="pnl-note">No versions yet. Click Commit to save a restore point.</p>
        ) : (
          <ul className="pnl-hist" role="list">
            {commits
              .map((c, i) => ({ c, i }))
              .reverse()
              .map(({ c, i }) => (
                <li key={c.hash}>
                  <button
                    className={`pnl-hist-row${sel === c.hash ? " selected" : ""}${head?.hash === c.hash ? " current" : ""}`}
                    onClick={() => setSel(sel === c.hash ? null : c.hash)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setSel(c.hash);
                      setMenu({ x: e.clientX, y: e.clientY, commit: c, index: i });
                    }}
                    title={`${c.version} — ${new Date(c.timestamp).toLocaleString()}`}
                  >
                    <span className="pnl-hist-main">
                      <span className="pnl-hist-label">
                        {sel === c.hash ? "▾ " : "▸ "}
                        {c.version}
                      </span>
                      <span className="pnl-hist-detail">
                        {c.message}
                        {tagsFor(c.hash).map((t) => ` · ${t}`).join("")}
                      </span>
                    </span>
                    <span className="pnl-hist-time">{new Date(c.timestamp).toLocaleDateString()}</span>
                  </button>

                  {sel === c.hash && (
                    /* ⚠⚠ `flexWrap` is load-bearing, not tidiness — see `panelControls.test.ts`. */
                    <div className="pnl-btnrow" style={{ flexWrap: "wrap" }}>
                      <button className="pnl-btn2" disabled={busy} onClick={() => restore(c)}>
                        Restore
                      </button>
                      <button className="pnl-btn2" disabled={busy} onClick={() => tag(c)}>
                        Tag…
                      </button>
                      <button
                        className="pnl-btn2"
                        disabled={busy || i === commits.length - 1}
                        onClick={() => diffWithNext(c, i)}
                        title="Compare with the next version"
                      >
                        Compare ▸
                      </button>
                      {mismatchHash === c.hash && (
                        <button className="pnl-btn2" disabled={busy} onClick={() => restoreAnyway(c)}>
                          Restore anyway
                        </button>
                      )}
                    </div>
                  )}
                  {tagDraft?.commit.hash === c.hash && (
                    <div className="pnl-section" style={{ marginTop: 4 }}>
                      <input
                        className="pnl-inp"
                        type="text"
                        autoFocus
                        value={tagDraft.name}
                        placeholder={tr("version.tagPlaceholder")}
                        aria-label="Tag name"
                        onChange={(e) => setTagDraft({ ...tagDraft, name: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") submitTag();
                          if (e.key === "Escape") setTagDraft(null);
                        }}
                      />
                      <div className="pnl-btnrow" style={{ flexWrap: "wrap", marginTop: 4 }}>
                        <button
                          type="button"
                          className="pnl-btn"
                          disabled={busy || !tagDraft.name.trim()}
                          onClick={submitTag}
                        >
                          Save tag
                        </button>
                        <button type="button" className="pnl-btn2" onClick={() => setTagDraft(null)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
          </ul>
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={rowMenuItems(menu.commit, menu.index)}
          onClose={() => setMenu(null)}
        />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
