import { useEffect, useState } from "react";
import { diskCopies, DISK_BUDGET_BYTES } from "./diskCopies";

const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;

/**
 * Settings ▸ Connections ▸ Collaboration — the Huddle documents kept on this computer
 * (`diskCopies.ts`), how much room they take, and the button that forgets them.
 *
 * ⚠ The owner chose a cache that persists in the BROWSER build too, knowing that on a shared
 * computer the next person's browser keeps the copies. This control is the other half of that
 * decision: the person can see what is kept and clear it, and the hint says plainly that it
 * stays until they do.
 */
export function HuddleCacheSettings() {
  const [usage, setUsage] = useState<{ count: number; bytes: number } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void diskCopies.usage().then((u) => live && setUsage(u));
    return () => {
      live = false;
    };
  }, []);

  const clear = async () => {
    setBusy(true);
    setNote(null);
    try {
      await diskCopies.clear();
      setUsage(await diskCopies.usage());
      setNote("Cleared. The next time a Huddle document is opened it is downloaded again.");
    } catch (e) {
      setNote(`Could not clear them: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="settings-huddle-cache">
      <div className="frow">
        <span>Huddle documents kept on this computer</span>
        <span data-testid="settings-huddle-cache-usage">
          {usage === null ? "…" : usage.count === 0 ? "none" : `${usage.count} · ${mb(usage.bytes)}`}
        </span>
        <button
          className="tool"
          data-testid="settings-huddle-cache-clear"
          disabled={busy || !usage || usage.count === 0}
          onClick={() => void clear()}
        >
          Clear
        </button>
      </div>
      <p className="hint">
        A Huddle document you have opened is kept so it is not downloaded again — even after Redline
        restarts. The server still confirms it is the current document before the kept copy is used.
        Up to {DISK_BUDGET_BYTES / 1024 ** 3} GB; the least recently opened go first. They
        stay until you clear them here.
      </p>
      {note && (
        <p className="hint" role="status" data-testid="settings-huddle-cache-note">
          {note}
        </p>
      )}
    </div>
  );
}
