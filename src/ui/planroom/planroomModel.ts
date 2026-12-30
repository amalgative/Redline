/**
 * The Plan Room panel's pure half — words, dates, the tree and the saved list. `spec.md` §64.
 * No React and no stores, so every sentence a person reads is testable as a sentence
 * (`huddlesModel.ts`'s rule, and it reuses that file's §63.9 sentences where they are the same).
 */

import type { CollabConfig, PlanroomEntry } from "../../engine/settings/schema";
import type { CheckoutSummary, LockMode, PlanroomFileSummary, PlanroomRole, PlanroomSummary, PlanroomVersionSummary, MarkupSetSummary, StoredAt } from "../../ipc/planroomProtocol";
import { isWithinFolder, mayWriteMarkups, parentFolder } from "../../ipc/planroomProtocol";
import { buildCollabHandoffUrls } from "../../engine/interop/collabHandoff";

export const PLANROOM_ROLE_LABELS: Record<PlanroomRole, string> = { view: "View", markup: "Markup", manage: "Manage", host: "Host" };
export const planroomRoleLabel = (r: PlanroomRole | string): string => PLANROOM_ROLE_LABELS[r as PlanroomRole] ?? String(r);

export const LOCK_LABELS: Record<LockMode, string> = { drawing: "drawing lock", document: "whole-document lock" };

/** What each lock mode does, in the words the check-out dialog uses (§64.3's table). */
export const LOCK_EXPLAINED: Record<LockMode, string> = {
  drawing: "Drawing lock — only you can check in a new PDF; everyone with Markup can keep marking it up.",
  document: "Whole-document lock — only you can check in, and nobody else can change its markups until you check in or undo.",
};

/** "20 September 2026" — UTC, so two people agree. */
export function formatDate(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(ms);
}

/**
 * ⚠⚠ §64.3 — "Checked out by Sam since Tuesday", everywhere the file appears. The holder
 * and the date are the whole point: a lock that does not name its holder generates a phone
 * call every time. A STALE one says so (breakable, never broken).
 */
export function checkoutLine(c: Pick<CheckoutSummary, "holder" | "since" | "mode" | "stale">, me?: string): string {
  const who = me && sameIdentity(c.holder, me) ? "you" : c.holder;
  return `Checked out by ${who} since ${formatDate(c.since)} (${LOCK_LABELS[c.mode]})${c.stale ? " — stale, the host can break it" : ""}`;
}

/** The server lower-cases identities; so does every comparison here. */
export const sameIdentity = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Why a file's canvas is read-only for this person, in the banner's words — or null. */
export function fileReadOnlyBanner(a: { role: PlanroomRole; me: string; checkout: CheckoutSummary | null; roomSaysLocked?: boolean }): { reason: string; message: string } | null {
  if (a.role === "view") return { reason: "view", message: "You are in this Plan Room as View — you can look, not mark up." };
  const c = a.checkout;
  /* ⚠ The SERVER's rule (`mayWriteMarkups`, drift-checked), with both names lower-cased as the
     server stores them — a second copy of "who may write under a lock" is how a banner and
     the server's refusal come to disagree. */
  const norm = (s: string) => s.trim().toLowerCase();
  if (c && !mayWriteMarkups(a.role, norm(a.me), { holder: norm(c.holder), mode: c.mode })) {
    return { reason: "locked", message: `${checkoutLine(c)} — you can look, not mark up.` };
  }
  /* The server said so before the tree caught up (a lock taken a moment ago): still say it. */
  if (a.roomSaysLocked) return { reason: "locked", message: "This file is checked out under a whole-document lock — you can look, not mark up." };
  return null;
}

/** ⚠⚠ §64.5 — a superseded version is UNMISTAKABLE on screen, and on its canvas. */
export function supersededBanner(name: string, version: number, current: number): string {
  return `This is v${version} of ${name} — SUPERSEDED by v${current}. Open the current version to mark it up.`;
}

/** One history row's status words. */
export function versionStatus(v: Pick<PlanroomVersionSummary, "current" | "removedAt">): string {
  if (v.removedAt !== undefined) return `removed by retention on ${formatDate(v.removedAt)}`;
  return v.current ? "current" : "superseded";
}

/**
 * §64.4 — a markup set says which version it reviewed, and — when the file has moved on —
 * that it is not the current one: "reviewed at v3; current is v5".
 */
export function markupSetLine(s: Pick<MarkupSetSummary, "name" | "version">, current: number): string {
  return s.version === current ? `${s.name} · reviewed at v${s.version} (current)` : `${s.name} · reviewed at v${s.version}; current is v${current}`;
}

/** §64.14 / §63.9 — "Stored on <server>", and on a self-hosted server, the folder. */
export function storedAtLine(server: string, at: StoredAt | undefined): string {
  const host = server.replace(/^https?:\/\//, "");
  return at?.folder ? `Stored on ${host}, in ${at.folder} on that computer` : `Stored on ${host}`;
}

export const humanBytes = (n: number): string =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

/* ── the tree ─────────────────────────────────────────────────────────────── */

export interface TreeFolder { path: string; name: string; depth: number; files: PlanroomFileSummary[] }

/**
 * The folder tree flattened for rendering: every folder (the root first), depth-first and
 * alphabetical, each with its files by position then name. ⚠ A folder whose parent the
 * server did not list still appears — under the root — rather than vanish with its files.
 */
export function flattenTree(s: Pick<PlanroomSummary, "folders" | "files">): TreeFolder[] {
  const all = new Set<string>(["/", ...s.folders]);
  for (const f of s.files) all.add(f.folder);
  const kids = new Map<string, string[]>();
  for (const p of all) {
    if (p === "/") continue;
    let parent = parentFolder(p) ?? "/";
    if (!all.has(parent)) parent = "/";
    kids.set(parent, [...(kids.get(parent) ?? []), p]);
  }
  const out: TreeFolder[] = [];
  const walk = (path: string, depth: number) => {
    const files = s.files.filter((f) => f.folder === path).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
    out.push({ path, name: path === "/" ? "/" : path.slice(path.lastIndexOf("/") + 1), depth, files });
    for (const k of (kids.get(path) ?? []).sort((a, b) => a.localeCompare(b))) walk(k, depth + 1);
  };
  walk("/", 0);
  return out;
}

/** Is a folder EMPTY — no file and no subfolder? Only an empty folder can be deleted. */
export function folderIsEmpty(s: Pick<PlanroomSummary, "folders" | "files">, path: string): boolean {
  return !s.files.some((f) => isWithinFolder(f.folder, path)) && !s.folders.some((p) => p !== path && isWithinFolder(p, path));
}

/* ── My Plan Rooms ────────────────────────────────────────────────────────── */

export function rememberPlanroom(c: CollabConfig, e: PlanroomEntry): CollabConfig {
  const prev = c.planrooms.find((p) => p.planroomId === e.planroomId);
  /* ⚠ Never forget a host key because a later join did not repeat it. */
  const merged: PlanroomEntry = { ...e, hostKey: e.hostKey || prev?.hostKey || "" };
  return { ...c, planrooms: [merged, ...c.planrooms.filter((p) => p.planroomId !== e.planroomId)] };
}

export function forgetPlanroom(c: CollabConfig, planroomId: string): CollabConfig {
  return { ...c, planrooms: c.planrooms.filter((p) => p.planroomId !== planroomId) };
}

/* ── §63.9 and §64.12: what the interface must say honestly ───────────────── */

/** Beside the people and in the dialogs — a Plan Room name is typed, never proven, in P1. */
export const PLANROOM_NAME_NOT_PROOF =
  "On this server a name is not proof. Anyone who has the code can join under any name — including the name of someone holding a check-out. Treat the code like a meeting link, not a password.";

/** In the Create and Join dialogs when connected to a self-hosted server without Cloud extensions. */
export const PLANROOM_CLOUD_NOT_AVAILABLE =
  "Sign in to a Cloud-enabled server under Collaboration ▸ Server for hosted projects, invites, and live notifications — or use a firm-hosted server.";

export const PLANROOM_CODE_WARNING =
  "Anyone with this code (and the password, if there is one) can join. Send it only to the people who should see these drawings.";

export const PLANROOM_HOST_KEY_NOTE =
  "This key is what makes you the host. It is saved on this computer; keep a copy if you want to host from another one.";

/** ⚠⚠ §63.9 / §64.12 — the share dialog says both, before a link is made. */
export const NO_DOWNLOAD_IS_A_REQUEST =
  "“No download” is a request, not a lock: the file is not offered as a download, but anything a browser can show, a person can save.";
export const SHARE_REACH =
  "A link works only for people who can reach this server — on a firm network or Tailscale, that may leave out people outside it.";
export const SHARE_COUNT_NOTE =
  "The count says how many times the link was opened, not who opened it — a link works for whoever holds it.";
export const SHARE_TOKEN_ONCE =
  "This is the only time the link is shown — the server keeps only a fingerprint of it. Copy it now.";

/** §64.4 — why the Start dialog asks for a host code even of a Plan Room host. */
export const HUDDLE_NEEDS_HOST_CODE =
  "Starting a Huddle needs this server's host code — a Plan Room role alone is not the server's permission to start reviews on it.";

/** Under a whole-document lock, why check-in waits for the markups. */
export const FLUSH_BEFORE_CHECKIN =
  "Your markups on this file are sent to the Plan Room first — under a whole-document lock nobody else can add them, and the check-in carries only the PDF.";

/* ── people (§64.2 "joined like a Huddle"; §63.9) ─────────────────────────── */

/** One row of the audit, as `GET /planrooms/:id/events` returns it. */
export interface PlanroomEvent { at: number; who: string; what: string; detail?: string; verified?: boolean; roleSource?: string }

/** Someone this Plan Room has seen: on the invite list, or recorded joining. */
export interface PlanroomPerson {
  name: string;
  /** Their role on the list, or — for a walk-in — the role their last join was given. */
  role: string;
  invited: boolean;
  /** The last join the server recorded, if any. */
  lastJoined?: number;
  /** Server-reported identity verification or role attribution (optional Cloud extension). */
  verified?: boolean;
  roleSource?: string;
}

/** A join event's role — the server writes it as the bare role string (or JSON of one). */
const joinRole = (detail: string | undefined): string => {
  if (!detail) return "";
  try { const v = JSON.parse(detail) as unknown; return typeof v === "string" ? v : detail; } catch { return detail; }
};

/**
 * Everyone the Plan Room knows of: the invite list, and everyone the AUDIT records joining.
 * ⚠ There is no live roster of a Plan Room in P1 (its control room carries presence only and
 * this client does not join it), so "who has joined" is read from the server's record of joins
 * — and says "last joined", never "here now". Newest join first; invitees who never joined last.
 */
export function planroomPeople(invites: readonly { email: string; role: string; verified?: boolean; roleSource?: string }[], events: readonly PlanroomEvent[]): PlanroomPerson[] {
  const byName = new Map<string, PlanroomPerson>();
  for (const i of invites) {
    byName.set(i.email.toLowerCase(), {
      name: i.email,
      role: i.role,
      invited: true,
      ...(i.verified !== undefined ? { verified: i.verified } : {}),
      ...(i.roleSource !== undefined ? { roleSource: i.roleSource } : {}),
    });
  }
  for (const e of events) {
    if (e.what !== "join") continue;
    const k = e.who.toLowerCase();
    const prev = byName.get(k);
    const role = prev?.invited ? prev.role : joinRole(e.detail);
    if (!prev || (prev.lastJoined ?? 0) < e.at) {
      const verified = e.verified ?? prev?.verified;
      const roleSource = e.roleSource ?? prev?.roleSource;
      byName.set(k, {
        name: prev?.name ?? e.who,
        role,
        invited: !!prev?.invited,
        lastJoined: e.at,
        ...(verified !== undefined ? { verified } : {}),
        ...(roleSource !== undefined ? { roleSource } : {}),
      });
    }
  }
  return [...byName.values()].sort((a, b) => (b.lastJoined ?? 0) - (a.lastJoined ?? 0) || a.name.localeCompare(b.name));
}

/**
 * ⚠⚠ Who loses access when an OPEN Plan Room becomes invitation-only: everyone the server's
 * record shows joining who is NOT on the list now (and is not the host) — in open mode the code
 * alone lets them in; invitation-only does not. That includes someone invited once and removed
 * since (the probe found the first wording, "joined with the code", false for exactly them).
 * The server switches at once (no confirm step, unlike a Huddle's), so the panel asks FIRST.
 */
export function wouldLoseAccess(people: readonly PlanroomPerson[]): string[] {
  return people.filter((p) => !p.invited && p.role !== "host" && p.lastJoined !== undefined).map((p) => p.name);
}

/**
 * The invitation the host sends THEMSELVES — P1 mails nothing (servers PLANROOM.md Q-P5).
 * ⚠ It carries the join CODE, so it says so. The password is never written into it.
 */
export function planroomInvitationText(a: { title: string; server: string; code: string; role: string; from: string; hasPassword?: boolean }): string {
  const { webUrl, appUrl } = buildCollabHandoffUrls({ kind: "planroom", server: a.server, code: a.code });
  return [
    `${a.from} has invited you to the Plan Room "${a.title}" in Amalgative Redline, as ${planroomRoleLabel(a.role)}.`,
    "",
    `Open in browser: ${webUrl}`,
    `Open desktop app: ${appUrl}`,
    "",
    "Or in Redline: Plan Room ▸ Join, then enter",
    `  Server: ${a.server}`,
    `  Code:   ${a.code}`,
    ...(a.hasPassword ? ["  Password: ask me for it — it is not in this message."] : []),
    "",
    "Use this email address as your name — it is the name on the list.",
    "Anyone with this code can join under a name on the list — please do not forward it.",
  ].join("\n");
}

/** §64.2 — a default Plan Room is invitation-only, so its host is told who can get in. */
export const INVITE_ONLY_EMPTY =
  "Invitation-only, and nobody is on the list yet: until you invite someone under People, only you can join.";

/** What deleting a Plan Room deletes, said BEFORE it is done (§63.9's rule: the consequence). */
export const deletePlanroomMessage = (title: string): string =>
  `Delete the Plan Room "${title}" now? Every file, every version, every markup, every share link and every markup set in it is deleted for everyone, and cannot be brought back. Huddles started from it are not deleted.`;

/**
 * Lightweight PDF page-count reader for offline packing without allocating a full `pdf-lib`
 * document graph. Scans `/Type /Pages` dictionaries for the highest `/Count N`, falling
 * back to counting `/Type /Page` leaf dictionaries and finally `1`.
 */
export function fastPdfPageCount(bytes: Uint8Array): number {
  if (bytes.byteLength < 16) return 1;
  const text = new TextDecoder("latin1").decode(bytes);
  let maxCount = 0;
  let idx = 0;
  while ((idx = text.indexOf("/Pages", idx)) !== -1) {
    const start = Math.max(0, text.lastIndexOf("<<", idx));
    const end = text.indexOf(">>", idx);
    if (end > start && end - start < 4000) {
      const dict = text.slice(start, end + 2);
      if (/\/Type\s*\/Pages\b/.test(dict)) {
        const m = /\/Count\s+(\d+)\b/.exec(dict);
        if (m) {
          const n = Number.parseInt(m[1]!, 10);
          if (Number.isFinite(n) && n > maxCount) maxCount = n;
        }
      }
    }
    idx += 6;
  }
  if (maxCount >= 1) return maxCount;
  const leafMatches = text.match(/\/Type\s*\/Page(?![A-Za-z0-9])/g);
  return leafMatches && leafMatches.length >= 1 ? leafMatches.length : 1;
}
