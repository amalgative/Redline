/**
 * The Plan Room — the mirror of coupling (12): `amalgative_editor_servers`
 * `packages/protocol/src/planroom.ts`. `spec.md` §64, `docs/COLLAB_PLAN.md` Phase P1, and
 * the servers' `docs/PLANROOM.md` (the design) + `docs/CLIENT_INTEGRATION.md` §6 (the routes).
 *
 * ⚠⚠ **The servers repo OWNS these shapes; this file follows them** — coupling (11)'s
 * direction, `huddleProtocol.ts`'s discipline. A change starts there, is merged and pushed
 * there, and only then arrives here: `planroomDrift.test.ts` reads that repo at
 * `origin/main` and fails when the two disagree. Adding a field here first produces a
 * client that sends something the server refuses (its request schemas are `.strict()`),
 * or reads something nobody sends.
 *
 * ⚠ **Two directions, two disciplines**:
 * - what this client SENDS mirrors the server's strict request schemas field for field;
 * - what it RECEIVES is read with `.passthrough()`, so a field the server adds later
 *   degrades to "ignored" instead of making a whole reply unreadable.
 * The ENUMERATIONS are exact on both sides — the drift test keeps them identical.
 *
 * ⚠ **"Version", never "revision"** (§64.1). A revision is a controlled thing and belongs
 * to the document-control product, Record; a Plan Room version is "the bytes changed and
 * here is who changed them". One word for both is how two registers start disagreeing.
 *
 * ⚠ **"Plan Room", never "room"** — a room is the sync unit, and a Plan Room owns several
 * (`doc:<planroomId>/<fileId>` per file, `project:<planroomId>` for presence).
 *
 * ⚠ Nothing here talks to a server. `planroomClient.ts` does the HTTP; a file's markup room
 * uses the ordinary markup frames plus `roomState` and the non-fatal `document_locked`,
 * which `collabProtocol.ts` already reads — the Plan Room adds NO frame (PLANROOM.md §5.2).
 */

import { z } from "zod";

/** Mirrors `PLANROOM_SCHEMA_VERSION`. */
export const PLANROOM_SCHEMA_VERSION = "1.0.0";

/* ── identity ─────────────────────────────────────────────────────────────── */

/** `pr-` + 16 base32 — the Plan Room's id, and the `projectId` of its rooms. */
export const PLANROOM_ID_RE = /^pr-[a-z2-7]{16}$/;
export const isPlanroomId = (s: string): boolean => PLANROOM_ID_RE.test(s);

/** A file's id — SERVER-minted and never changed: it is the file's markup room's `docId`. */
export const FILE_ID_RE = /^f-[a-z2-7]{12}$/;

/** A markup set's id — `ms-` + 12 base32. */
export const MARKUP_SET_ID_RE = /^ms-[a-z2-7]{12}$/;

/* ── the enumerations (exact — the drift test compares them, order included) ─ */

/** ⚠ It never finishes (§64.2). `deleted` is a tombstone. */
export const PLANROOM_STATES = ["open", "deleted"] as const;
export type PlanroomState = (typeof PLANROOM_STATES)[number];

/** What an invite can grant. ⚠ Never `host`: the host is whoever holds the host key. */
export const PLANROOM_INVITE_ROLES = ["view", "markup", "manage"] as const;
export type PlanroomInviteRole = (typeof PLANROOM_INVITE_ROLES)[number];

export const PLANROOM_ROLES = ["view", "markup", "manage", "host"] as const;
export type PlanroomRole = (typeof PLANROOM_ROLES)[number];

export const PLANROOM_MODES = ["invite", "open"] as const;
export type PlanroomMode = (typeof PLANROOM_MODES)[number];

/**
 * §64.3's two lock modes, ⚠ ORDERED loose → strict — "tighten, never loosen" is computed
 * from the order. `drawing` (default): the PDF is locked to the holder, the markups stay
 * open to everyone with Markup. `document`: the PDF AND the markups are locked.
 */
export const LOCK_MODES = ["drawing", "document"] as const;
export type LockMode = (typeof LOCK_MODES)[number];

/** Why a join was refused. ⚠ `bad-code` also covers "no such Plan Room" and answers identically. */
export const PLANROOM_JOIN_REFUSALS = ["bad-code", "password-required", "password-wrong", "not-invited", "deleted"] as const;
export type PlanroomJoinRefusal = (typeof PLANROOM_JOIN_REFUSALS)[number];

/** May a check-out take `requested` where the Plan Room's setting is `setting`? Only as strict or stricter. */
export function lockModeAllowed(setting: LockMode, requested: LockMode): boolean {
  return LOCK_MODES.indexOf(requested) >= LOCK_MODES.indexOf(setting);
}

/* ── who may do what — the server's ONE table, mirrored so the UI hides what it refuses ── */

/**
 * The least role each action needs (`docs/PLANROOM.md` §3.3). ⚠ HIDING, never enforcing:
 * the server re-resolves the role on every call and refuses regardless. Two copies of "who
 * may break a lock" that disagree is how a panel offers a button the server refuses — the
 * drift test holds this identical to the server's.
 */
export const PLANROOM_ACTIONS = {
  open: "view",
  checkOut: "markup",
  checkIn: "markup",
  addFile: "manage",
  editFolders: "manage",
  editFile: "manage",
  deleteFile: "manage",
  share: "manage",
  invite: "manage",
  setRoleBelowManage: "manage",
  setMode: "manage",
  startHuddle: "manage",
  removeMarkupSet: "manage",
  readEvents: "manage",
  grantManage: "host",
  settings: "host",
  breakCheckOut: "host",
  delete: "host",
} as const satisfies Record<string, PlanroomRole>;
export type PlanroomAction = keyof typeof PLANROOM_ACTIONS;

const RANK: Record<PlanroomRole, number> = { view: 0, markup: 1, manage: 2, host: 3 };

/** May someone holding `role` take `action`? */
export const mayTakePlanroom = (role: PlanroomRole, action: PlanroomAction): boolean => RANK[role] >= RANK[PLANROOM_ACTIONS[action]];

/**
 * May `identity`, holding `role`, write markups on a file whose check-out is `checkout`?
 * ⚠⚠ Both gates, independently: a View member cannot mark up an unlocked file, and under a
 * WHOLE-DOCUMENT lock not even the host can mark up a file somebody else holds — the host's
 * remedy is to break the lock, with the warning, never to write around it. Mirrors the
 * server's `mayWriteMarkups` (the drift test checks the two tables it depends on).
 */
export function mayWriteMarkups(role: PlanroomRole, identity: string, checkout: { holder: string; mode: LockMode } | null | undefined): boolean {
  if (RANK[role] < RANK.markup) return false;
  if (!checkout || checkout.mode === "drawing") return true;
  return checkout.holder === identity;
}

/* ── folders and names (mirrored so a dialog can refuse before the server does) ── */

/** A folder path segment, or a file name: no separator, no control character, not `.`/`..`. */
const SEGMENT_RE = /^[^/\\\u0000-\u001f\u007f]+$/;
const segmentOk = (s: string, max: number): boolean =>
  s.length >= 1 && s.length <= max && SEGMENT_RE.test(s) && s !== "." && s !== ".." && s.trim() === s;

/** How deep a folder tree may go. */
export const MAX_FOLDER_DEPTH = 16;

/** `/` or `/A/B/C` — no empty, `.`, `..`, `\` or padded segment (rejected, never normalised). */
export function isFolderPath(p: string): boolean {
  if (p.length > 1000) return false;
  if (p === "/") return true;
  if (!p.startsWith("/") || p.endsWith("/")) return false;
  const segs = p.slice(1).split("/");
  return segs.length <= MAX_FOLDER_DEPTH && segs.every((s) => segmentOk(s, 100));
}
export const FolderPathSchema = z.string().max(1000).refine(isFolderPath, "not a folder path (/ or /A/B, no empty, '.', '..' or '\\' segments)");

/** A file's display name — unique within its folder, case-insensitively (the server's 409). */
export const isFileName = (n: string): boolean => segmentOk(n, 200);
export const FileNameSchema = z.string().refine(isFileName, "not a file name");

/** The folder that holds `path` (`/A/B` → `/A`; `/A` → `/`). The root has no parent. */
export function parentFolder(path: string): string | null {
  if (path === "/") return null;
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

/** Is `path` `folder` itself or inside it? ⚠ By whole segments: `/A` does NOT contain `/AB`. */
export function isWithinFolder(path: string, folder: string): boolean {
  if (folder === "/") return true;
  return path === folder || path.startsWith(`${folder}/`);
}

/** §64.3: a check-out becomes STALE (breakable, never broken) after this many days. */
export const DEFAULT_STALE_DAYS = 7;
export const MAX_PLANROOM_RETENTION_DAYS = 3650;

/* ── what this client SENDS (strict, field for field) ─────────────────────── */

const Note = z.string().max(2000);
const Identity = z.string().trim().min(1).max(320);
const Retention = z.number().int().min(1).max(MAX_PLANROOM_RETENTION_DAYS).nullable();

/** `POST /planrooms`. Who may create is Huddle's rule: the admin token (a header) or a host code. */
export const CreatePlanroomRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    identity: Identity,
    hostCode: z.string().min(1).max(200).optional(),
    mode: z.enum(PLANROOM_MODES).optional(),
    /** ⚠ Never `manage`: code-only must not hand out invite rights. */
    openRole: z.enum(["view", "markup"]).optional(),
    password: z.string().min(1).max(200).optional(),
    lockMode: z.enum(LOCK_MODES).optional(),
    retentionDays: Retention.optional(),
    staleDays: z.number().int().min(1).max(365).optional(),
  })
  .strict();
export type CreatePlanroomRequest = z.infer<typeof CreatePlanroomRequestSchema>;

/** `POST /planrooms/join`. `hostKey` makes the join a HOST join — the key, never the name. */
export const JoinPlanroomRequestSchema = z
  .object({
    code: z.string().min(1).max(200),
    password: z.string().min(1).max(200).optional(),
    identity: Identity,
    hostKey: z.string().min(1).max(200).optional(),
  })
  .strict();
export type JoinPlanroomRequest = z.infer<typeof JoinPlanroomRequestSchema>;

export const CreateFolderRequestSchema = z.object({ path: FolderPathSchema }).strict();
/** Rename IS move: the subtree moves with it. */
export const MoveFolderRequestSchema = z.object({ from: FolderPathSchema, to: FolderPathSchema }).strict();
/** ⚠ Only an EMPTY folder can be deleted. */
export const DeleteFolderRequestSchema = z.object({ path: FolderPathSchema }).strict();

/** Rename, move or reorder a file. Its id — and so its markups — never change. */
export const FilePatchRequestSchema = z
  .object({
    name: FileNameSchema.optional(),
    folder: FolderPathSchema.optional(),
    position: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict();
export type FilePatchRequest = z.infer<typeof FilePatchRequestSchema>;

export const CheckoutRequestSchema = z
  .object({
    /** Absent = the Plan Room's setting. Stricter is allowed; looser is refused. */
    mode: z.enum(LOCK_MODES).optional(),
    note: Note.optional(),
  })
  .strict();
export type CheckoutRequest = z.infer<typeof CheckoutRequestSchema>;

/**
 * Break someone else's check-out (host). Without `confirm` the server answers 409 with the
 * warning; ⚠⚠ confirming must NAME the holder the host was shown — a lock that changed
 * hands meanwhile is refused, never broken blind.
 */
export const BreakCheckoutRequestSchema = z
  .object({ confirm: z.boolean().optional(), holder: z.string().trim().min(1).max(320).optional() })
  .strict();

export const PlanroomInviteRequestSchema = z
  .object({
    email: z.string().trim().min(3).max(254),
    role: z.enum(PLANROOM_INVITE_ROLES),
    /** Plaintext join code for sending an invite email (verified against codeHash, never stored). */
    code: z.string().min(1).max(200).optional(),
  })
  .strict();
export type PlanroomInviteRequest = z.infer<typeof PlanroomInviteRequestSchema>;
export const PlanroomInviteRemoveSchema = z.object({ email: z.string().trim().min(1).max(254) }).strict();
export const PlanroomModeRequestSchema = z
  .object({ mode: z.enum(PLANROOM_MODES), openRole: z.enum(["view", "markup"]).optional() })
  .strict();
export type PlanroomModeRequest = z.infer<typeof PlanroomModeRequestSchema>;

/** The host's settings. ⚠ `password: null` REMOVES it; absent leaves it alone. */
export const PlanroomSettingsRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    lockMode: z.enum(LOCK_MODES).optional(),
    retentionDays: Retention.optional(),
    staleDays: z.number().int().min(1).max(365).optional(),
    password: z.string().min(1).max(200).nullable().optional(),
  })
  .strict();
export type PlanroomSettingsRequest = z.infer<typeof PlanroomSettingsRequestSchema>;

/**
 * `POST /planrooms/:id/shares`. `version` defaults to the CURRENT one at mint — a link names
 * bytes. ⚠ `noDownload` is a request, not a lock (§63.9); the dialog says so.
 */
export const CreateShareRequestSchema = z
  .object({
    fileId: z.string().regex(FILE_ID_RE),
    version: z.number().int().min(1).optional(),
    expiresAt: z.number().int().positive().optional(),
    password: z.string().min(1).max(200).optional(),
    noDownload: z.boolean().optional(),
  })
  .strict();
export type CreateShareRequest = z.infer<typeof CreateShareRequestSchema>;
export const RevokeShareRequestSchema = z.object({ id: z.string().min(1).max(100) }).strict();

/**
 * `POST /planrooms/:id/huddles` — a Huddle over chosen versions, no re-upload. ⚠ Needs Plan
 * Room Manage AND a host code: this call's bearer is the Plan Room ticket, so the admin
 * token cannot ride with it (PLANROOM.md §9.1).
 */
export const StartHuddleRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    hostCode: z.string().min(1).max(200).optional(),
    files: z
      .array(z.object({ fileId: z.string().regex(FILE_ID_RE), version: z.number().int().min(1).optional() }).strict())
      .min(1)
      .max(200)
      .refine((f) => new Set(f.map((x) => `${x.fileId}@${x.version ?? ""}`)).size === f.length, "a file version is listed twice"),
    mode: z.enum(PLANROOM_MODES).optional(),
    openRole: z.enum(["view", "markup"]).optional(),
    password: z.string().min(1).max(200).optional(),
    retentionDays: z.number().int().min(1).max(3650).nullable().optional(),
  })
  .strict();
export type StartHuddleRequest = z.infer<typeof StartHuddleRequestSchema>;

/* ── what this client RECEIVES (lenient: an added field is ignored) ────────── */

/** ⚠⚠ `code` and `hostKey` are shown ONCE — here — and only their hashes are stored. */
export const CreatePlanroomResponseSchema = z
  .object({ planroomId: z.string().regex(PLANROOM_ID_RE), code: z.string().min(1), hostKey: z.string().min(1) })
  .passthrough();
export type CreatePlanroomResponse = z.infer<typeof CreatePlanroomResponseSchema>;

/** Where the Plan Room's bytes are (§64.14): the server the host chose, and its folder. */
export const StoredAtSchema = z.object({ kind: z.literal("self-hosted"), folder: z.string() }).passthrough();
export type StoredAt = z.infer<typeof StoredAtSchema>;

export const JoinPlanroomResponseSchema = z
  .object({
    planroomId: z.string().regex(PLANROOM_ID_RE),
    /** HMAC ticket, TTL 10 min: `Authorization: Bearer` on HTTP, `hello.token` in its rooms. */
    ticket: z.string().min(1),
    role: z.enum(PLANROOM_ROLES),
    /** ⚠ Always `false` in P1: on self-hosted a name is a claim (§63.9). */
    verified: z.boolean(),
    title: z.string(),
    state: z.enum(PLANROOM_STATES),
    lockMode: z.enum(LOCK_MODES),
    storedAt: StoredAtSchema,
  })
  .passthrough();
export type JoinPlanroomResponse = z.infer<typeof JoinPlanroomResponseSchema>;

/** Why a join was refused — the server's body. */
export const PlanroomJoinRefusalSchema = z.object({ reason: z.enum(PLANROOM_JOIN_REFUSALS) }).passthrough();

export const CheckoutSummarySchema = z
  .object({
    holder: z.string(),
    since: z.number().int(),
    mode: z.enum(LOCK_MODES),
    note: z.string().optional(),
    /** Stale = BREAKABLE by the host. Nothing is released because of it. */
    stale: z.boolean(),
  })
  .passthrough();
export type CheckoutSummary = z.infer<typeof CheckoutSummarySchema>;

export const PlanroomFileSummarySchema = z
  .object({
    fileId: z.string().regex(FILE_ID_RE),
    folder: z.string(),
    name: z.string(),
    position: z.number().int().min(0),
    currentVersion: z.number().int().min(1),
    /** sha256 of the CURRENT version — compared with a copy on hand before downloading. */
    pdfHash: z.string().regex(/^[0-9a-f]{64}$/),
    bytes: z.number().int().min(0),
    checkout: CheckoutSummarySchema.nullable(),
  })
  .passthrough();
export type PlanroomFileSummary = z.infer<typeof PlanroomFileSummarySchema>;

/** `GET /planrooms/:id` — the whole tree, one reply. */
export const PlanroomSummarySchema = z
  .object({
    planroomId: z.string().regex(PLANROOM_ID_RE),
    title: z.string(),
    state: z.enum(PLANROOM_STATES),
    role: z.enum(PLANROOM_ROLES),
    mode: z.enum(PLANROOM_MODES),
    lockMode: z.enum(LOCK_MODES),
    retentionDays: z.number().int().nullable(),
    staleDays: z.number().int(),
    storedAt: StoredAtSchema,
    folders: z.array(z.string()),
    files: z.array(PlanroomFileSummarySchema),
  })
  .passthrough();
export type PlanroomSummary = z.infer<typeof PlanroomSummarySchema>;

/** One row of a file's history (§64.5), newest first. */
export const PlanroomVersionSummarySchema = z
  .object({
    version: z.number().int().min(1),
    author: z.string(),
    at: z.number().int(),
    note: z.string().optional(),
    bytes: z.number().int().min(0),
    pdfHash: z.string(),
    current: z.boolean(),
    /** Set when retention removed the BYTES; the row — who, when, the note — stays. */
    removedAt: z.number().int().optional(),
  })
  .passthrough();
export type PlanroomVersionSummary = z.infer<typeof PlanroomVersionSummarySchema>;

export const MarkupSetSummarySchema = z
  .object({
    id: z.string().regex(MARKUP_SET_ID_RE),
    fileId: z.string().regex(FILE_ID_RE),
    version: z.number().int().min(1),
    name: z.string(),
    huddleId: z.string(),
    round: z.number().int().min(1),
    markups: z.number().int().min(0),
    at: z.number().int(),
  })
  .passthrough();
export type MarkupSetSummary = z.infer<typeof MarkupSetSummarySchema>;

export const PlanroomStateFrameSchema = z
  .object({
    t: z.literal("planroomState"),
    planroomId: z.string().regex(PLANROOM_ID_RE),
    title: z.string().min(1),
    state: z.enum(PLANROOM_STATES),
    mode: z.enum(PLANROOM_MODES),
    lockMode: z.enum(LOCK_MODES),
    folders: z.array(z.string()),
    files: z.array(
      z
        .object({
          fileId: z.string().regex(FILE_ID_RE),
          folder: z.string(),
          name: z.string().min(1),
          currentVersion: z.number().int().min(1),
          checkout: z
            .object({
              holder: z.string().min(1),
              since: z.number().int().nonnegative(),
              mode: z.enum(LOCK_MODES),
              note: z.string().optional(),
            })
            .passthrough()
            .optional(),
        })
        .passthrough(),
    ),
    updatedAt: z.number().int().nonnegative(),
  })
  .passthrough();
export type PlanroomStateFrame = z.infer<typeof PlanroomStateFrameSchema>;

/* ── rooms ─────────────────────────────────────────────────────────────────── */

/** The Plan Room's control room (live chat and `planroomState` tree updates). */
export const planroomControlRoom = (planroomId: string): string => `project:${planroomId}`;
/** One file's markup room. ⚠ Keyed by the FILE id, so markups survive a rename, a move and a new version. */
export const planroomFileRoom = (planroomId: string, fileId: string): string => `doc:${planroomId}/${fileId}`;
