import type { UpdateStage } from "../updater/core/policy";

/**
 * The words on the start screen's update button — or `null`, and then there is no button.
 *
 * ⛔⛔ **The owner, 2026-10-01:** the update offer is a blue button beside New PDF and Open on the start screen whenever a newer version exists, and the same in Draft and Sequence from their next version. Until then the only offer was the status bar's small
 * `↑ Update available`, which this session had to crop and enlarge a screenshot to read. The
 * label, **"Update to {version}"**, is the one he confirmed for Sequence the same day
 * (`amalgative_sequence@8b6fbc7`, `src/ui/startScreenUpdateOffer.ts` — this is that function).
 *
 * ⚠ The SAME decision as the status-bar indicator (`StatusBar.tsx` `UpdateIndicator`, which asks
 * the vendored `indicatorLabel`): shown for `available`, `downloading` and `ready`, silent for
 * `idle`, `checking` and `error`. `startScreenUpdateOffer.test.ts` asks BOTH for every stage, so
 * a stage added to one and not the other is a red test rather than an offer the start screen
 * shows and the bar does not.
 *
 * ⚠ Not `indicatorLabel` itself, on purpose: that one is the bar's terse form (`↑ 0.7.5`,
 * `Downloading 40%`), and a button that says what it DOES reads "Update to 0.7.5".
 *
 * ⛔⛔ **A DOWNLOAD SHOWS THE VERSION *AND* THE PERCENTAGE — the owner, 2026-10-01**, asked whether
 * the three apps should agree (Draft showed the bar's "Downloading… 40%", Redline and Sequence
 * "Downloading 0.7.5…"): all three show both the version and the percentage done. So
 * **"Downloading 0.7.5… 40%"**, the same string in all three apps.
 * ⚠ **A percentage needs a total**, and a feed that omits the length is normal (`policy.ts`
 * says so of the bar): with no total — or a zero one — the label is "Downloading 0.7.5…" and
 * never "NaN%" or "Infinity%". Clamped at 100: a server that sends more than it declared must
 * not print "104%".
 */
export interface UpdateOfferProgress {
  readonly stage: UpdateStage;
  readonly version: string | null;
  readonly bytesDone: number;
  readonly bytesTotal: number | null;
}

export function startScreenUpdateLabel({ stage, version, bytesDone, bytesTotal }: UpdateOfferProgress): string | null {
  if (stage === "available") return version ? `Update to ${version}` : "Update available";
  if (stage === "downloading") {
    const what = version ? `Downloading ${version}…` : "Downloading update…";
    if (!bytesTotal || !(bytesTotal > 0) || !Number.isFinite(bytesDone)) return what;
    const pct = Math.max(0, Math.min(100, Math.round((bytesDone / bytesTotal) * 100)));
    return `${what} ${pct}%`;
  }
  if (stage === "ready") return "Restart to update";
  return null;
}
