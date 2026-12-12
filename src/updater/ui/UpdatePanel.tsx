import { useEffect, useState } from "react";
import { useUpdaterStore } from "../../state/updaterStore";
import { sourceOf } from "../core/host";
import { DEFAULT_UPDATE_PANEL_TEXT } from "../defaultText";
import { redlineHost } from "../../licensing/redlineHost";
import { UpdateStatusBody, UpdateStatusFooter, updatePanelTitle, type UpdateStatusProps } from "./UpdateStatusView";

/**
 * `updates.md` §5's update panel for Redline — version, notes, size, then
 * "Install and restart" / "Later". Ported from Draft's `UpdatePanel.tsx`
 * (amalgative_draft 26bca893) with Redline's own save story.
 *
 * ⚠⚠ Opened by the USER, never by the check: the status-bar indicator and Help ▸
 * Check for Updates… are the only routes. The 4-hourly timer cannot open it.
 *
 * ⚠⚠ The restart goes through `prepareToRestart`, supplied by `App.tsx`, which is
 * the SAME flush-and-ask sequence the quit guard runs (write every document's
 * markups to its sidecar; ask before discarding any that have nowhere to go; offer
 * to bake markups into a stale PDF). Installing an update exits the app, so it must
 * be exactly as careful as quitting — a second, lighter routine here would be the
 * path that loses work.
 *
 * ⚠ Two clicks, Draft's design: the first consents to DOWNLOADING in the
 * background; the restart asks again when it is actually about to happen.
 */
export function UpdatePanel({
  onClose,
  prepareToRestart,
}: {
  onClose: () => void;
  /** Resolves true when it is safe to exit, false to stay open. */
  prepareToRestart: () => Promise<boolean>;
}) {
  const stage = useUpdaterStore((s) => s.stage);
  const version = useUpdaterStore((s) => s.version);
  const notes = useUpdaterStore((s) => s.notes);
  const bytesTotal = useUpdaterStore((s) => s.bytesTotal);
  const bytesDone = useUpdaterStore((s) => s.bytesDone);
  const error = useUpdaterStore((s) => s.error);
  const host = useUpdaterStore((s) => s.host);
  const startDownload = useUpdaterStore((s) => s.startDownload);
  const dismiss = useUpdaterStore((s) => s.dismiss);
  const [restarting, setRestarting] = useState(false);
  const text = DEFAULT_UPDATE_PANEL_TEXT;

  /**
   * ⚠ CAPTURE phase. Measured 2026-09-14 with a real key press: a bubble-phase
   * window listener never saw Escape close the panel (a synthetic dispatch did).
   * ⚠⚠ CORRECTED the same day — this said "something stops real key events", and
   * nothing does. The canvas's EARLIER window listener handles a real Escape (back to
   * Select) and its store update re-renders synchronously mid-dispatch, which swaps a
   * listener keyed on an inline `onClose` out before its turn (found on the licence
   * Help dialogs, fixed there with a ref). Capture runs before that listener, so this
   * works — for that reason, not the one it gave.
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const status: UpdateStatusProps = {
    text,
    stage,
    // ⚠ From the HOST: how the build was installed is a fact about the process.
    source: sourceOf(host),
    installedVersion: redlineHost.build.display,
    offeredVersion: version ?? null,
    notes: notes ?? null,
    bytesTotal,
    bytesDone,
    error: error ?? null,
    downloadUrl: redlineHost.downloadUrl,
    // ⚠ Redline's `.btn` IS the accent and `.tool` is neutral — the opposite of
    // Draft's, which is why the module takes both classes from the host.
    affirmingButtonClass: "btn",
    neutralButtonClass: "tool",
  };

  const later = () => {
    dismiss();
    onClose();
  };

  const restart = () => {
    if (restarting) return;
    setRestarting(true);
    void prepareToRestart()
      .then((ok) => (ok ? host.installAndRestart() : undefined))
      .catch((e: unknown) => useUpdaterStore.setState({ stage: "error", error: String(e) }))
      .finally(() => setRestarting(false));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={text.ariaDialog}
        onClick={(e) => e.stopPropagation()}
        data-update-panel
      >
        <header className="modal-head">
          <strong>{updatePanelTitle({ stage, offeredVersion: version ?? null, text })}</strong>
        </header>
        <div className="modal-body">
          <UpdateStatusBody {...status} />
        </div>
        {/* ⚠ nowrap: Draft saw "Install and restart" break inside its button. */}
        <footer className="modal-foot" style={{ whiteSpace: "nowrap" }}>
          <UpdateStatusFooter {...status} onLater={later} onBeginDownload={() => void startDownload()} onRestart={restart} />
        </footer>
      </div>
    </div>
  );
}
