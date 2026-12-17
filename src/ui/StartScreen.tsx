import { useShell } from "./shell/ShellContext";
import { useRecentFilesStore } from "../state/recentFilesStore";
import { useSessionStore } from "../state/sessionStore";
import { CHROMIUM_HINT, chromiumHintWanted } from "../ipc/browserFiles";
import { bus } from "../ipc/bus";
import { useUpdaterStore } from "../state/updaterStore";
import { startScreenUpdateLabel } from "./startScreenUpdateOffer";
import { useT } from "./useT";

/**
 * What the window shows with no document open — New, Open, and the recent list.
 *
 * ▶ **The owner, 2026-09-03**, asking for the shape Amalgative Draft already has:
 * *"its start up screen, when it has a button to new file, open and recents"*.
 * What was here was a single line of text — *"Open a PDF to begin (File ▸
 * Open)"* — which names the route rather than offering it.
 *
 * ## ⚠⚠ EVERY BUTTON IS A DOOR ONTO A COMMAND THAT ALREADY EXISTS
 *
 * `shell.newPdf`, `shell.openDocument`, `shell.openRecent` — the same three the
 * File menu calls, and **not one line of opening logic lives here.** That is
 * Draft's rule for its own start screen and it matters more in this state than
 * anywhere else: a start screen that opened a file itself would be a second
 * implementation of Open, reached only from the one state where nothing else is
 * on screen to contradict it.
 *
 * ## ⚠⚠ IT READS THE STORE, IT DOES NOT TAKE A LIST AS A PROP
 *
 * **Draft paid for this one and the note is worth carrying over.** Its first
 * version took the recent list as a prop; that looked right, because the shell
 * already holds it for the file dialog. It was silently broken — the start
 * screen is a **dockview panel**, and the components map that builds it is
 * defined once, so the panel closed over the list as it was at that moment. The
 * recents never appeared and nothing failed.
 *
 * ⚠ Here the map is module-level too (`App.tsx`'s `DOCK_COMPONENTS`), so the
 * same trap is live — subscribing to the zustand store from inside this
 * component is what steps around it, because the subscription is re-established
 * on every mount rather than captured once. **Do not "lift" this to a prop.**
 *
 * ⚠ The two readers — this and File ▸ Open Recent — do not keep separate
 * copies; both select from `useRecentFilesStore`, so neither can drift.
 *
 * ## ⚠⚠⚠ REMOVE-ONE EXISTED FOR MONTHS WITH NO DOOR ONTO IT
 *
 * `recentFilesStore.remove(path)` was written, and unit-tested — *"remove drops
 * exactly one path and leaves the order intact"* — and measured 2026-09-03 its
 * ONLY caller in the entire repo was that test. Nothing in the product could
 * reach it, so the only way to drop one stale entry was **Clear, which drops all
 * twelve**. ▶ the owner chose Remove-one over Show-in-folder, 2026-09-03.
 *
 * ⚠⚠ **This is §138's shape and Preflight's shape a third time** — a capability
 * with a passing test and no surface, which every gate reports as healthy
 * because a test is a caller. *The suite proves the function works; it cannot
 * ask whether anyone can call it.* The check that would have caught all three is
 * the same one: **does a HUMAN have a route to this.**
 *
 * ⚠ Clear stays. It is not the same action — twelve at once after a job ends is
 * a different intent from dropping the one file that moved.
 *
 * ## ⛔⛔ THE UPDATE OFFER IS A BUTTON HERE — the owner, 2026-10-01
 *
 * the update offer is a blue button beside New PDF and Open on the start screen whenever a newer version exists. The status bar's `↑ Update available` stays — it is
 * the only surface left once a document is open — but on this screen, where nothing else
 * competes, an offer that small was being missed.
 *
 * ⚠⚠ **A DOOR, like the other two.** It emits `updater:open`, the same event the status
 * bar's indicator emits, and `App.tsx` opens the one `UpdatePanel`. It never downloads or
 * installs: `updates.md` §5's consent — pick the moment, then confirm the restart — belongs
 * to the panel, and a second install path here would skip it.
 * ⚠ It reads `useUpdaterStore` and runs no check of its own; the app's one poll feeds both
 * surfaces, so they cannot disagree about whether there is an offer.
 * ⚠ **`.btn` IS the blue**: in Redline the plain button is the accent fill (`--accent`),
 * which is why New PDF… and Open… are blue too. It is NOT `.btn-danger` — an update is not
 * a warning.
 */
export function StartScreen() {
  const shell = useShell();
  const t = useT();
  const recent = useRecentFilesStore((s) => s.recent);
  const sessionCount = useSessionStore((s) => s.session.previous.length);
  const clear = useRecentFilesStore((s) => s.clear);
  const remove = useRecentFilesStore((s) => s.remove);
  // ⚠ A primitive out of the selector — the label, not the store. A download's progress ticks
  // (`bytesDone` changes many times a second) re-render this only when the WHOLE PERCENT the
  // label shows changes: at most a hundred times, not once per chunk.
  const updateLabel = useUpdaterStore((s) => startScreenUpdateLabel(s));

  return (
    <div className="viewport-empty">
      <div className="start-screen">
        <div className="start-head">
          <strong>Amalgative Redline</strong>
          <span className="hint">{t("start.noDoc")}</span>
        </div>

        <div className="start-actions">
          <button className="btn" onClick={() => shell.newPdf()}>
            {t("start.newPdf")}
          </button>
          <button className="btn" onClick={() => shell.openDocument()}>
            {t("start.open")}
          </button>
          <button
            type="button"
            className="tool"
            data-testid="start-open-sample"
            onClick={() => shell.openSampleDrawing()}
          >
            {t("start.openSample")}
          </button>
          <button type="button" className="tool" onClick={() => shell.createFromFiles()}>
            {t("start.fromFiles")}
          </button>
          <button type="button" className="tool" onClick={() => shell.combineDocuments()}>
            {t("start.combine")}
          </button>
          {sessionCount > 0 && (
            <button type="button" className="tool" onClick={() => shell.reopenLastSession()}>
              {t("start.reopenSession", { count: sessionCount })}
            </button>
          )}
          <button
            type="button"
            className="tool"
            title="Command Palette (Ctrl+K / ⌘K)"
            onClick={() => bus.emit("commandPalette:open", undefined)}
          >
            {t("start.commands")}
          </button>
          {/*
            ⚠ ABSENT, not disabled, when there is no offer — the same rule as Clear below.
          */}
          {updateLabel !== null && (
            <button
              type="button"
              className="btn"
              data-update-offer
              onClick={() => bus.emit("updater:open", undefined)}
            >
              {updateLabel}
            </button>
          )}
        </div>
        {/* Owner's call: a browser without real file access (Firefox, Safari) is
            pointed to Chromium — see browserFiles.ts. */}
        {chromiumHintWanted() && <span className="hint start-browser-hint">{CHROMIUM_HINT}</span>}

        <p className="hint" data-testid="start-drop-hint">{t("start.dropHint")}</p>

        <div className="start-recent">
          <div className="start-recent-head">
            <span className="hint">{t("start.recent")}</span>
            {/*
              ⚠ Offered only when there is something to clear. A Clear that is
              always there, greyed, is one more control to read in the emptiest
              state the app has.
            */}
            {recent.length > 0 && (
              <button className="tool" onClick={() => clear()}>
                {t("start.clear")}
              </button>
            )}
          </div>
          {recent.length === 0 ? (
            /*
             * ⚠ A STATE, said plainly, rather than an empty box. A first run has
             * no recents and that is not a fault; leaving the area blank reads
             * as something that failed to load.
             */
            <p className="hint">{t("start.nothingRecent")}</p>
          ) : (
            <ul className="start-recent-list">
              {recent.map((r) => (
                <li key={r.path} className="start-recent-item">
                  {/*
                    ⚠ The PATH is the title, not the label. Two sheets from
                    different issues are routinely both `A-101.pdf`, and a list
                    that shows only the filename cannot tell them apart — which
                    is the whole reason someone reaches for a recent list on a
                    drawing set.
                  */}
                  <button
                    className="start-recent-row"
                    title={r.path}
                    onClick={() => shell.openRecent(r.path)}
                  >
                    {r.name}
                  </button>
                  {/*
                    ⚠⚠ A SIBLING, NEVER NESTED. A `<button>` inside a `<button>`
                    is invalid HTML, and the browser's repair — hoisting it out —
                    puts it somewhere neither the layout nor the click handler
                    expects. The row and the remove are two controls side by
                    side because they are two actions.

                    ⚠ `aria-label` names the FILE, not the glyph. Twelve
                    controls all announcing "Remove" is a list nobody can
                    navigate without sight of it.
                  */}
                  <button
                    className="start-recent-drop"
                    title={`Remove ${r.name} from this list`}
                    aria-label={`Remove ${r.name} from this list`}
                    onClick={() => remove(r.path)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
