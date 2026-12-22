/**
 * The Huddles panel's pure half — words, dates and the saved list. `spec.md` §63.5–§63.9.
 * No React and no stores, so every sentence a person reads is testable as a sentence.
 */

import type { CollabConfig, HuddleEntry, HuddleEntryInput } from "../../engine/settings/schema";
import type { DocumentStatus, HuddleRole, HuddleState } from "../../ipc/huddleProtocol";
import { buildCollabHandoffUrls } from "../../engine/interop/collabHandoff";

/** "12 October" — the date form §63.8 uses on every surface. UTC, so two people agree. */
export function formatDay(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(ms);
}

/**
 * My Huddles' state words — §63.5 wants "Finished — downloads until 12 Oct" there too.
 * ⚠ A finished Huddle whose date this computer never saw says only "Finished": claiming
 * "kept until the host deletes it" would be a guess dressed as a fact.
 */
export function entryStateLabel(e: Pick<HuddleEntry, "state" | "purgeAt">): string {
  if (e.state === "finished" && e.purgeAt === undefined) return "Finished";
  return stateLabel(e.state, e.purgeAt ?? undefined);
}

/** §63.5's state words, with the retention date where there is one. */
export function stateLabel(state: HuddleState | string, purgeAt?: number): string {
  switch (state) {
    case "open": return "Open";
    case "finishing": return "Finishing";
    case "finished": return purgeAt ? `Finished — downloads until ${formatDay(purgeAt)}` : "Finished — kept until the host deletes it";
    case "purged": return "Deleted";
    default: return String(state);
  }
}

export const ROLE_LABELS: Record<HuddleRole, string> = { view: "View", markup: "Markup", manage: "Manage", host: "Host" };
export const roleLabel = (r: HuddleRole | string): string => ROLE_LABELS[r as HuddleRole] ?? String(r);

export const STATUS_LABELS: Record<DocumentStatus, string> = { open: "Open for markup", locked: "Locked", removed: "Removed" };

/**
 * ⚠⚠ §63.9 — what a name is worth, said beside it. On a self-hosted server a name is
 * TYPED; the badge is not decoration, it is the honesty the spec requires.
 */
export const verifiedLabel = (verified: boolean): string => (verified ? "verified" : "unverified — name as typed");

/**
 * The proof beside a person (§63.9). ⚠ The HOST is proven by the host key — the only way to
 * hold the Host role (servers HUDDLE.md §A3.4) — so the host's own row must not read
 * "unverified — name as typed", which it did (found by the support site's screenshots).
 */
export const personProof = (role: string, verified: boolean, oidcRoleSource?: string): string => {
  if (role === "host") return "proven by the host key";
  if (oidcRoleSource === "oidc-group" || oidcRoleSource === "oidc_group") return "OIDC Group Role";
  return verifiedLabel(verified);
};

/**
 * Why the canvas is read-only, in the banner's words (§63.6: say which, and who).
 * ⚠ "Who" only where it is KNOWN: only the host can finish, so a freeze names the host; a
 * lock may be the host's or any Manage attendee's, and the server does not say which — so
 * the lock sentence names nobody rather than guess.
 */
export function readOnlyBanner(reason: string | undefined, host: string | undefined): string {
  const by = host ? ` by ${host}` : "";
  switch (reason) {
    case "locked": return "This document is locked in the Huddle — you can look, not mark up.";
    case "removed": return "This document was removed from the Huddle — you can look, not mark up.";
    case "finishing": return `The Huddle is being finished${by}. Markups are frozen.`;
    case "finished": return `The Huddle was finished${by}. It is read-only.`;
    case "view": return "You are in this Huddle as View — you can look, not mark up.";
    default: return "This document is read-only.";
  }
}

/** Remember a Huddle in "My Huddles" — newest first, one entry per Huddle. */
export function rememberHuddle(c: CollabConfig, e: HuddleEntryInput): CollabConfig {
  const rest = c.huddles.filter((h) => h.huddleId !== e.huddleId);
  const prev = c.huddles.find((h) => h.huddleId === e.huddleId);
  /* ⚠ Never forget a host key, a device token or the documents seen because a later join
     did not repeat them. */
  const merged: HuddleEntry = {
    ...e,
    hostKey: e.hostKey || prev?.hostKey || "", deviceToken: e.deviceToken || prev?.deviceToken || "",
    round: e.round ?? prev?.round ?? 0,
    docs: mergeDocs(prev?.docs ?? [], e.docs ?? []),
    ...(e.here !== undefined ? { here: e.here, hereAt: e.hereAt } : prev?.here !== undefined ? { here: prev.here, hereAt: prev.hereAt } : {}),
    /* ⚠ The host once learned is kept: a later join through an OLDER server says nothing
       about the host, and "nothing said" must not erase what was known. */
    ...(e.host ? { host: e.host } : prev?.host ? { host: prev.host } : {}),
  };
  return { ...c, huddles: [merged, ...rest] };
}

const mergeDocs = (a: HuddleEntry["docs"], b: HuddleEntry["docs"]): HuddleEntry["docs"] => {
  const out = new Map(a.map((d) => [`${d.docId}\u0000${d.sha256}`, d]));
  for (const d of b) out.set(`${d.docId}\u0000${d.sha256}`, d);
  return [...out.values()];
};

/**
 * Note what a remembered Huddle is NOW — its state and round from a live frame or a join,
 * and any document seen by content hash. ⚠ Only updates an entry that exists: a Huddle
 * this computer never remembered is not added behind the person's back.
 */
export function noteHuddle(c: CollabConfig, huddleId: string, patch: { state?: string; round?: number; purgeAt?: number | null; doc?: HuddleEntry["docs"][number]; here?: { count: number; at: number }; host?: string }): CollabConfig {
  const prev = c.huddles.find((h) => h.huddleId === huddleId);
  if (!prev) return c;
  const next: HuddleEntry = {
    ...prev,
    ...(patch.state !== undefined ? { state: patch.state } : {}),
    ...(patch.round !== undefined ? { round: patch.round } : {}),
    ...(patch.purgeAt !== undefined ? { purgeAt: patch.purgeAt } : {}),
    docs: patch.doc ? mergeDocs(prev.docs, [patch.doc]) : prev.docs,
    ...(patch.here ? { here: patch.here.count, hereAt: patch.here.at } : {}),
    /* ⚠ Only a NAME replaces a name — an absent or empty one never clears it. */
    ...(patch.host ? { host: patch.host } : {}),
  };
  if (next.state === prev.state && next.round === prev.round && next.purgeAt === prev.purgeAt && next.docs.length === prev.docs.length
    && next.here === prev.here && next.hereAt === prev.hereAt && next.host === prev.host) return c;
  return { ...c, huddles: c.huddles.map((h) => (h.huddleId === huddleId ? next : h)) };
}

/* ── §63.5: the counts, in words ────────────────────────────────────────────── */

/**
 * My Huddles' "how many people are in it now" — ⚠ said as what it IS, a count taken when
 * this person last looked (a join, or the live frame before they left). A My Huddles row is
 * not connected, so presenting it as live would be a stale number dressed as a fact. Absent
 * (never learned): nothing is said.
 */
export function hereLabel(e: Pick<HuddleEntry, "here">): string {
  if (e.here === undefined) return "";
  if (e.here === 0) return "nobody else there when you last looked";
  return `${e.here} ${e.here === 1 ? "other" : "others"} there when you last looked`;
}

/**
 * §63.5 — who hosts the Huddle, from what the server has just said.
 *
 * The frame's (or the join reply's) own `host` when the server sends one (1.2.0+).
 * Otherwise the attendee holding the Host role, IF connected — the only thing an older
 * server ever reveals. ⚠ `undefined` when neither says: an unknown host is not guessed, and
 * `noteHuddle` then leaves whatever was learned before in place.
 */
export function hostOf(from: { host?: string; attendees?: readonly { name: string; role: string }[] }): string | undefined {
  return from.host?.trim() || from.attendees?.find((a) => a.role === "host")?.name.trim() || undefined;
}

/**
 * My Huddles' "the host" (§63.5) — or "" when it is not known, and then nothing is said.
 *
 * ⚠ NOTHING when THIS person holds the Host role: the row already says "Host" beside it,
 * and the first version of this added "you host it" — seen on screen as
 * *"Open · Host · you host it"*, one fact twice. The role is the server's answer at the
 * last join and is enough.
 * ⚠ Compared case-insensitively against this person's own name too, so a host who later
 * joins WITHOUT the key (and so as Markup) is told the Huddle is theirs rather than shown
 * their own address as someone else's.
 */
export function hostLabel(e: Pick<HuddleEntry, "role" | "host" | "identity">): string {
  if (e.role === "host") return "";
  if (!e.host) return "";
  return e.host.trim().toLowerCase() === e.identity.trim().toLowerCase() ? "you started it" : `host: ${e.host}`;
}

/**
 * §63.5 — said beside an open Huddle document that was NOT downloaded, with why. Empty when
 * it was. ⚠ "your copy" only for a document the person had OPEN; one held from earlier in
 * the session was the Huddle's own download, and calling that "yours" would be wrong.
 */
export function reusedNote(reused: "open" | "held" | "disk" | undefined): string {
  if (reused === "open") return " · your open copy, not downloaded";
  if (reused === "held") return " · already here, not downloaded again";
  if (reused === "disk") return " · kept from an earlier session, not downloaded again";
  return "";
}

/** "3 others" from an attendee list, never counting me — what My Huddles remembers on leaving. */
export const othersIn = (attendees: readonly { name: string }[], me: string): number =>
  new Set(attendees.map((a) => a.name.trim().toLowerCase()).filter((n) => n !== me.trim().toLowerCase())).size;

/**
 * A document row's counts: "12 pages · 3 markups · looking: you, bo@firm.example".
 * ⚠ The page count is the server's (the uploader's) or, failing that, this computer's own
 * copy's; neither known → "—", never a guess. ⚠ `markups` absent (an older server) is left
 * out rather than shown as 0. ⚠ "you" for this person, so a row never names me to myself.
 */
export function docCountsLabel(d: { pages?: number; markups?: number; viewers?: readonly string[] }, opts: { localPages?: number; me?: string } = {}): string {
  const pages = d.pages ?? opts.localPages;
  const parts = [pages === undefined ? "— pages" : `${pages} ${pages === 1 ? "page" : "pages"}`];
  if (d.markups !== undefined) parts.push(`${d.markups} ${d.markups === 1 ? "markup" : "markups"}`);
  const me = opts.me?.trim().toLowerCase();
  const who = (d.viewers ?? []).map((v) => (me && v.toLowerCase() === me ? "you" : v));
  if (who.length) {
    const shown = who.slice(0, 2).join(", ");
    parts.push(`looking: ${shown}${who.length > 2 ? ` +${who.length - 2}` : ""}`);
  }
  return parts.join(" · ");
}

/**
 * A person row's "what they are looking at": "on A-101.pdf, page 3". ⚠ Pages are 0-based on
 * the wire (presence) and 1-based in words. A document not in MY list (the server withheld
 * it) is never named — the server already leaves `looking` out then; this is the second lock.
 */
export function lookingLabel(looking: { docId: string; page?: number } | undefined, docs: readonly { docId: string; name: string }[]): string {
  if (!looking) return "";
  const d = docs.find((x) => x.docId === looking.docId);
  if (!d) return "";
  return `on ${d.name}${looking.page !== undefined ? `, page ${looking.page + 1}` : ""}`;
}

export function forgetHuddle(c: CollabConfig, huddleId: string): CollabConfig {
  return { ...c, huddles: c.huddles.filter((h) => h.huddleId !== huddleId) };
}

/** The join CODE warning, beside the code (the rooms list's rule, for the same reason). */
export const HUDDLE_CODE_WARNING =
  "Anyone with this code (and the password, if there is one) can join. Send it only to the people you mean to review with.";

/** §63.2 — the host key, said once, with what it is for. */
export const HOST_KEY_NOTE =
  "This key is what makes you the host. It is saved on this computer; keep a copy if you want to host from another one.";

/** One document's upload, for the Start dialog's per-document progress (§63.2 step 4). */
export type UploadRow = { docId: string; name: string; phase: "waiting" | "uploading" | "done" | "failed"; progress: number; message?: string };

export function uploadSummary(rows: readonly UploadRow[]): string {
  const done = rows.filter((r) => r.phase === "done").length;
  const failed = rows.filter((r) => r.phase === "failed").length;
  if (failed) return `${done} of ${rows.length} uploaded — ${failed} failed. Retry the ones that failed; the rest are already there.`;
  if (done === rows.length) return rows.length ? `All ${rows.length} uploaded.` : "No documents yet.";
  return `Uploading ${done + 1} of ${rows.length}…`;
}

/**
 * The invitation a host sends THEMSELVES when the server did not (§63.8: mail off, an
 * address it may not mail, no public URL). ⚠ Used only when the server returned no text
 * of its own — the server's text is the one mail would have carried, so it wins.
 * ⚠ It carries the join CODE, so it says so: forwarding it is admitting someone.
 */
export function invitationText(a: { title: string; server: string; code: string; role: string; from: string }): string {
  const { webUrl, appUrl } = buildCollabHandoffUrls({ kind: "huddle", server: a.server, code: a.code });
  return [
    `${a.from} has invited you to review "${a.title}" in Amalgative Redline, as ${roleLabel(a.role)}.`,
    "",
    `Open in browser: ${webUrl}`,
    `Open desktop app: ${appUrl}`,
    "",
    "Or in Redline: Collaboration ▸ Huddles ▸ Join, then enter",
    `  Server: ${a.server}`,
    `  Code:   ${a.code}`,
    "",
    "Use this email address as your name so the host recognises you.",
    "Anyone with this code can join — please do not forward it.",
  ].join("\n");
}

/**
 * The reopen notice a host sends THEMSELVES when the server wrote none (no public URL, mail
 * off) — §63.11 with §63.8's "degrades, never pretends". Same content the invitation
 * carries, because a reopened Huddle is joined the same way.
 */
export function reopenText(a: { title: string; server: string; code: string; round: number; from: string }): string {
  const { webUrl, appUrl } = buildCollabHandoffUrls({ kind: "huddle", server: a.server, code: a.code });
  return [
    `${a.from} has reopened "${a.title}" in Amalgative Redline for round ${a.round} — markups can be added again.`,
    "",
    `Open in browser: ${webUrl}`,
    `Open desktop app: ${appUrl}`,
    "",
    "Or in Redline: Collaboration ▸ Huddles ▸ Join, then enter",
    `  Server: ${a.server}`,
    `  Code:   ${a.code}`,
    "",
    "Anyone with this code can join — please do not forward it.",
  ].join("\n");
}

/* ── §63.9: what the interface must say honestly ─────────────────────────────── */

/** On the invite editor and beside the people list, where names are not proven. */
export const NAME_NOT_PROOF =
  "On this server a name is not proof. Anyone who has the code can join under any name, including one you invited. Treat the code like a meeting link, not a password.";

/** Beside the switch that requires email confirmation — what it costs. */
export const VERIFY_COST =
  "Nobody on the list can join until they can read their email and type the code it sends.";

/** In the Start and Join dialogs when connected to a self-hosted server without Cloud extensions. */
export const CLOUD_NOT_AVAILABLE =
  "Sign in to a Cloud-enabled server under Collaboration ▸ Server for hosted projects, invites, and live notifications — or use a firm-hosted server.";

/** Before download links are mailed. */
export const LINKS_REACH =
  "Download links work only for people who can reach this server — on a firm network or Tailscale, that may leave out people outside it.";

/** The background-check switch's explanation — one sentence, shown under it in the panel and Settings. */
export const BACKGROUND_CHECK_HINT =
  "Lets Redline ask a Huddle's server whether it has finished, so a copy you open can be offered its final markups. Off: nothing is asked until you open the Huddle.";

/**
 * What the browser build says where Huddles and Plan Rooms would be (owner, 2026-09-23: the
 * panels are hidden there — `desktopOnly` in `panels/activityPanels.ts`). An https page cannot
 * reach the http:// server on a firm's network, so the sentence says where they ARE instead.
 */
export const DESKTOP_ONLY_COLLAB =
  "Huddles and Plan Rooms are in the Redline desktop app. A web page cannot reach the server on your firm's network that they live on.";

/* ── §63.15: the merge report ──────────────────────────────────────────────── */

/** "4 minutes", "40 seconds" — how long the disconnection lasted. */
export function downFor(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.round(s / 60);
  return `${m} minute${m === 1 ? "" : "s"}`;
}

/** Who an edit lost to — the Huddle identity in the stamp's author (`<identity>#<client>`). */
export const lostTo = (by: string | null): string | null => (by ? by.split("#")[0] || by : null);

/**
 * §63.15's sentence: *"You were disconnected for 4 minutes. 17 of your markups were merged;
 * 2 lost to a later change by <name> and are listed."* ⚠ Offline edits merge by LWW — they
 * do not win for having been made first — and this sentence is what makes that visible.
 */
export function mergeReportSentence(r: { downMs: number; merged: number; lost: readonly { by: string | null; why: string }[] }): string {
  const head = `You were disconnected for ${downFor(r.downMs)}.`;
  const later = r.lost.filter((l) => l.why === "later-change");
  const unchecked = r.lost.length - later.length;
  const names = [...new Set(later.map((l) => lostTo(l.by)).filter((n): n is string => !!n))];
  const parts: string[] = [];
  parts.push(r.lost.length === 0 ? `All ${r.merged} of your changes were merged.` : `${r.merged} of your changes were merged`);
  if (later.length) parts.push(`${later.length} lost to a later change by ${names.join(", ") || "someone else"}`);
  if (unchecked) parts.push(`${unchecked} could not be checked because the server had lost this document's history`);
  if (r.lost.length === 0) return `${head} ${parts[0]}`;
  return `${head} ${parts.join("; ")} — listed below.`;
}

function fmtDownloadBytes(n: number): string {
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

export function formatDownloadProgress(p: { fraction?: number; loaded?: number; total?: number | null }): string {
  const loaded = p.loaded ?? 0;
  const total = p.total ?? null;
  if (total !== null && total > 0 && p.fraction !== undefined) {
    const pct = Math.max(0, Math.min(100, Math.round(p.fraction * 100)));
    return `downloading ${pct}% (${fmtDownloadBytes(loaded)} / ${fmtDownloadBytes(total)})`;
  }
  if (loaded > 0) return `downloading ${fmtDownloadBytes(loaded)}…`;
  return "downloading…";
}
