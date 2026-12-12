import { create } from "zustand";
import { IDLE, shouldCheck, type UpdateState } from "../updater/core/policy";
import type { UpdaterHost } from "../updater/core/host";
import { redlineUpdaterHost } from "../updater/redlineUpdaterHost";

/**
 * The update flow's live state — `updates.md` §5. Ported from Draft's
 * `state/updaterStore.ts` (amalgative_draft 26bca893).
 *
 * ⚠ The DECISIONS live in the vendored `updater/core/policy.ts` and are pure; this
 * holds the result and calls the host.
 * ⚠⚠ `firstSeenMs` is set once per OFFER and never on dismissal, or §5's seven-day
 * escalation never fires for someone who clicks "Later" every day.
 */
interface UpdaterStore extends UpdateState {
  readonly host: UpdaterHost;
  /** Run a check. `explicit` is a user-initiated one, which reports either way. */
  runCheck(now: number, autoCheck: boolean, explicit?: boolean): Promise<void>;
  startDownload(): Promise<void>;
  dismiss(): void;
  reset(): void;
  /** Tests and probes only: swap the platform seam. */
  setHost(host: UpdaterHost): void;
}

export const useUpdaterStore = create<UpdaterStore>((set, get) => ({
  ...IDLE,
  host: redlineUpdaterHost,

  async runCheck(now, autoCheck, explicit = false) {
    const s = get();
    if (!s.host.isSupported()) return;
    /**
     * ⚠⚠ The IN-FLIGHT guard binds an explicit check too (Draft's defect, found
     * by using the app): Help ▸ Check for Updates… on a finished download threw
     * the download away. The caller still reads the state back and reports it.
     */
    if (s.stage === "checking" || s.stage === "downloading" || s.stage === "ready") return;
    // ⚠ The interval and the switch govern only the SILENT check.
    if (!explicit && !shouldCheck(now, s, autoCheck)) return;

    set({ stage: "checking", error: null });
    try {
      const offer = await s.host.check();
      if (!offer) {
        set({ stage: "idle", version: null, notes: null, firstSeenMs: null, lastCheckedMs: now });
        return;
      }
      const sameOffer = get().version === offer.version && get().firstSeenMs !== null;
      set({
        stage: "available",
        version: offer.version,
        notes: offer.notes,
        bytesTotal: offer.bytes,
        bytesDone: 0,
        error: null,
        firstSeenMs: sameOffer ? get().firstSeenMs : now,
        lastCheckedMs: now,
      });
    } catch (e) {
      // ⚠ A failed check keeps `lastCheckedMs` moving, or an offline machine retries every tick.
      set({ stage: "error", error: String(e), lastCheckedMs: now });
    }
  },

  async startDownload() {
    const s = get();
    if (s.stage !== "available") return;
    set({ stage: "downloading", bytesDone: 0 });
    try {
      await s.host.download((done, total) => set({ bytesDone: done, bytesTotal: total }));
      set({ stage: "ready" });
    } catch (e) {
      set({ stage: "error", error: String(e) });
    }
  },

  /** "Later" — closes the panel and NOTHING else; the offer and its clock stand. */
  dismiss() {
    /* intentionally empty */
  },

  reset() {
    set({ ...IDLE });
  },

  setHost(host) {
    set({ ...IDLE, host });
  },
}));
