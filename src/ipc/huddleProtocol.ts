/**
 * Huddle — the mirror of coupling (11): `amalgative_editor_servers`
 * `packages/protocol/src/huddle.ts`. `spec.md` §63, `docs/COLLAB_PLAN.md` H1.1.
 *
 * ⚠⚠ **The servers repo OWNS these shapes; this file follows them.** A change starts
 * there, is merged and pushed there, and only then arrives here — `huddleDrift.test.ts`
 * reads that repo at `origin/main` and fails when the two disagree. Adding a field here
 * first produces a client that sends something the server refuses (its request schemas
 * are `.strict()`), or reads something nobody sends.
 *
 * ⚠ **Two directions, two disciplines**, as `collabProtocol.ts` already does:
 * - what this client SENDS mirrors the server's strict request schemas field for field
 *   (the drift test checks every field we send is one the server declares);
 * - what it RECEIVES is read with `.passthrough()`, so a field the server adds later
 *   degrades to "ignored" instead of making a whole reply unreadable.
 * The ENUMERATIONS are exact on both sides: an unknown state or role is not something
 * this UI can render correctly, and the drift test keeps the lists identical.
 *
 * ⚠ Nothing here talks to a server. `huddleClient.ts` (H1.2) does the HTTP; the socket
 * frames `huddleState` and `roomState` are read through `collabProtocol.ts`'s
 * `parseServerFrame`, which imports them from here.
 */

import { z } from "zod";

/**
 * Mirrors `HUDDLE_SCHEMA_VERSION`. 1.1.0: §63.5's counts (servers `next/huddle-counts`).
 * 1.2.0: §63.5's "the host" — optional `host` on the join reply and `huddleState`
 * (servers `next/huddle-host-name`, `e76f6cf`).
 * 1.3.0: live Room/Huddle chat (servers repo packages/protocol/src/chat.ts, `3dd34d1`).
 */
export const HUDDLE_SCHEMA_VERSION = "1.3.0";

/** `h-` + 16 base32 — the Huddle's id, and the `projectId` of its control room. */
export const HUDDLE_ID_RE = /^h-[a-z2-7]{16}$/;
export const isHuddleId = (s: string): boolean => HUDDLE_ID_RE.test(s);

/* ── the enumerations (owner, 2026-09-23) ─────────────────────────────────── */

export const HUDDLE_STATES = ["open", "finishing", "finished", "purged"] as const;
export type HuddleState = (typeof HUDDLE_STATES)[number];

/** What an invite can grant. ⚠ Never `host`: the host is whoever holds the host key. */
export const HUDDLE_INVITE_ROLES = ["view", "markup", "manage"] as const;
export type HuddleInviteRole = (typeof HUDDLE_INVITE_ROLES)[number];

export const HUDDLE_ROLES = ["view", "markup", "manage", "host"] as const;
export type HuddleRole = (typeof HUDDLE_ROLES)[number];

export const DOCUMENT_STATUSES = ["open", "locked", "removed"] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const HUDDLE_MODES = ["invite", "open"] as const;
export type HuddleMode = (typeof HUDDLE_MODES)[number];

export const JOIN_REFUSALS = [
  "bad-code", "password-required", "password-wrong", "not-invited", "purged",
  "verification-required", "verification-failed", "try-later", "verification-unavailable",
] as const;
export type JoinRefusal = (typeof JOIN_REFUSALS)[number];

export const HUDDLE_ARTIFACT_KINDS = ["annotated", "flattened", "report"] as const;
export type HuddleArtifactKind = (typeof HUDDLE_ARTIFACT_KINDS)[number];

export const CHAT_BODY_MAX = 4000;

export const ChatMessageSchema = z
  .object({
    id: z.string().min(1).max(128),
    room: z.string().min(1),
    sender: z.string().min(1).max(320),
    senderName: z.string().min(1).max(200),
    body: z.string().min(1).max(CHAT_BODY_MAX),
    at: z.number().int().nonnegative(),
    replyTo: z.string().min(1).max(128).optional(),
    docId: z.string().min(1).max(64).optional(),
    page: z.number().int().nonnegative().optional(),
  })
  .passthrough();
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const HuddleChatPostRequestSchema = z
  .object({
    id: z.string().min(1).max(128).optional(),
    body: z.string().trim().min(1).max(CHAT_BODY_MAX),
    replyTo: z.string().min(1).max(128).optional(),
    docId: z.string().min(1).max(64).optional(),
    page: z.number().int().nonnegative().optional(),
  })
  .strict();
export type HuddleChatPostRequest = z.infer<typeof HuddleChatPostRequestSchema>;

export const HuddleChatListResponseSchema = z
  .object({
    messages: z.array(ChatMessageSchema),
    hasMore: z.boolean(),
  })
  .passthrough();
export type HuddleChatListResponse = z.infer<typeof HuddleChatListResponseSchema>;

/**
 * Mirrors the servers' `HuddleArtifactNameSchema`: no path separator, no leading dot,
 * at most 128 characters, and no `..` anywhere. ⚠ The manifest this client POSTS is
 * refused whole if one name breaks it, so `engine/huddle/archive.ts` names every
 * artifact through `isHuddleArtifactName` — and `huddleDrift.test.ts` checks this
 * pattern is the server's, character for character.
 */
export const HUDDLE_ARTIFACT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,127}$/;
export const isHuddleArtifactName = (n: string): boolean => HUDDLE_ARTIFACT_NAME_RE.test(n) && !n.includes("..");

/** Why a document room is read-only — `roomState.reason`. */
export const ROOM_READONLY_REASONS = ["finished", "finishing", "locked", "removed"] as const;
export type RoomReadOnlyReason = (typeof ROOM_READONLY_REASONS)[number];

/**
 * The Huddle's own refusal codes on the socket. ⚠ `document_locked` and `huddle_finished`
 * are NON-fatal (one batch refused, keep the connection); `huddle_purged` is fatal.
 * `collabProtocol.ts`'s `isFatalRefusal` reads the frame's `fatal`, never this list.
 */
export const HUDDLE_ERROR_CODES = ["huddle_finished", "huddle_purged", "document_locked"] as const;

/* ── who may do what (§A4) ─────────────────────────────────────────────────── */

/**
 * The least role each action needs — the server's table, mirrored so the UI can hide
 * what a person cannot do. ⚠ HIDING, never enforcing: the server refuses regardless.
 */
export const HUDDLE_ACTIONS = {
  addDocument: "manage",
  setDocumentStatus: "manage",
  reorderDocuments: "manage",
  renameDocument: "manage",
  invite: "manage",
  setRoleBelowManage: "manage",
  setMode: "manage",
  grantManage: "host",
  finish: "host",
  reopen: "host",
  setRetention: "host",
  delete: "host",
  requireVerification: "host",
  /** §63.14 — choose who presents (a Huddle fact, never self-declared). */
  setPresenter: "manage",
} as const satisfies Record<string, HuddleRole>;
export type HuddleAction = keyof typeof HUDDLE_ACTIONS;

const RANK: Record<HuddleRole, number> = { view: 0, markup: 1, manage: 2, host: 3 };
export const mayTake = (role: HuddleRole, action: HuddleAction): boolean => RANK[role] >= RANK[HUDDLE_ACTIONS[action]];

/** May `role` mark up a document with `status` in a Huddle in `state`? All three gates. */
export const mayMarkUp = (role: HuddleRole, status: DocumentStatus, state: HuddleState): boolean =>
  state === "open" && status === "open" && RANK[role] >= RANK.markup;

/* ── what this client SENDS (strict, field for field) ─────────────────────── */

export const CreateHuddleRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    identity: z.string().trim().min(1).max(320),
    hostCode: z.string().min(1).max(200).optional(),
    mode: z.enum(HUDDLE_MODES).optional(),
    openRole: z.enum(["view", "markup"]).optional(),
    password: z.string().min(1).max(200).optional(),
    retentionDays: z.number().int().min(1).max(3650).nullable().optional(),
    requireVerification: z.boolean().optional(),
  })
  .strict();
export type CreateHuddleRequest = z.infer<typeof CreateHuddleRequestSchema>;

export const JoinHuddleRequestSchema = z
  .object({
    code: z.string().min(1).max(200),
    password: z.string().min(1).max(200).optional(),
    identity: z.string().trim().min(1).max(320),
    /** A device token from an earlier verification (§A3.3). */
    verification: z.string().min(1).max(400).optional(),
    sendVerificationCode: z.boolean().optional(),
    verificationCode: z.string().regex(/^\s*\d{3}\s*\d{3}\s*$/).optional(),
    /** The host key — what makes a join a HOST join. */
    hostKey: z.string().min(1).max(200).optional(),
  })
  .strict();
export type JoinHuddleRequest = z.infer<typeof JoinHuddleRequestSchema>;

export const HuddleInviteRequestSchema = z
  .object({
    email: z.string().trim().min(3).max(254),
    role: z.enum(HUDDLE_INVITE_ROLES),
    /** The join code in the clear, so the server can write the invite mail. */
    code: z.string().min(1).max(200).optional(),
  })
  .strict();
export type HuddleInviteRequest = z.infer<typeof HuddleInviteRequestSchema>;

/** §63.14 presenter mode — mirrors the servers' three strict requests. */
export const SetPresenterRequestSchema = z.object({ identity: z.string().trim().min(1).max(320).nullable() }).strict();
export type SetPresenterRequest = z.infer<typeof SetPresenterRequestSchema>;
export const PRESENTER_VIEWPORT_FITS = ["page", "width", "custom"] as const;
export const PresenterViewportSchema = z
  .object({
    zoom: z.number().finite().positive().max(64).optional(),
    x: z.number().finite().min(-1e6).max(1e6).optional(),
    y: z.number().finite().min(-1e6).max(1e6).optional(),
    fit: z.enum(PRESENTER_VIEWPORT_FITS).optional(),
  })
  .strict();
export type PresenterViewport = z.infer<typeof PresenterViewportSchema>;
export const PresenterAtRequestSchema = z
  .object({
    docId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    page: z.number().int().min(0).max(100_000),
    viewport: PresenterViewportSchema.optional(),
  })
  .strict();
export type PresenterAtRequest = z.infer<typeof PresenterAtRequestSchema>;
export const FollowRequestSchema = z.object({ following: z.boolean() }).strict();
export type FollowRequest = z.infer<typeof FollowRequestSchema>;

export const HuddleModeRequestSchema = z
  .object({
    mode: z.enum(HUDDLE_MODES),
    openRole: z.enum(["view", "markup"]).optional(),
    confirm: z.boolean().optional(),
  })
  .strict();
export type HuddleModeRequest = z.infer<typeof HuddleModeRequestSchema>;

export const HuddleArtifactManifestSchema = z
  .object({
    artifacts: z.array(
      z.object({
        name: z.string().regex(HUDDLE_ARTIFACT_NAME_RE).refine((n) => !n.includes(".."), "no '..'"),
        kind: z.enum(HUDDLE_ARTIFACT_KINDS),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        bytes: z.number().int().nonnegative(),
      }).strict(),
    ),
  })
  .strict();
export type HuddleArtifactManifest = z.infer<typeof HuddleArtifactManifestSchema>;

export const MintHuddleLinksRequestSchema = z
  .object({
    recipients: z.array(z.string().trim().min(1).max(320)).min(1).max(200),
    round: z.number().int().min(1).optional(),
    artifacts: z.array(z.string().min(1)).min(1).optional(),
    send: z.boolean().optional(),
  })
  .strict();
export type MintHuddleLinksRequest = z.infer<typeof MintHuddleLinksRequestSchema>;

export const ReopenHuddleRequestSchema = z
  .object({ code: z.string().min(1).max(200).optional(), send: z.boolean().optional() })
  .strict();
export type ReopenHuddleRequest = z.infer<typeof ReopenHuddleRequestSchema>;

/* ── what this client RECEIVES (lenient: an added field is ignored) ────────── */

export const CreateHuddleResponseSchema = z
  .object({
    huddleId: z.string().regex(HUDDLE_ID_RE),
    /** ⚠ Shown ONCE. Keep the host key in settings — it is what makes this person the host. */
    code: z.string().min(1),
    hostKey: z.string().min(1),
    state: z.enum(HUDDLE_STATES),
    round: z.number().int().min(1),
  })
  .passthrough();
export type CreateHuddleResponse = z.infer<typeof CreateHuddleResponseSchema>;

export const HuddleDocumentSummarySchema = z
  .object({
    docId: z.string().min(1),
    name: z.string().min(1),
    status: z.enum(DOCUMENT_STATUSES),
    position: z.number().int().min(0),
    /** sha256 of the PDF — compared with a local file before downloading. */
    pdfHash: z.string().regex(/^[0-9a-f]{64}$/),
    bytes: z.number().int().min(0),
    pages: z.number().int().min(1).optional(),
  })
  .passthrough();
export type HuddleDocumentSummary = z.infer<typeof HuddleDocumentSummarySchema>;

export const JoinHuddleResponseSchema = z
  .object({
    huddleId: z.string().regex(HUDDLE_ID_RE),
    /** For `hello.token` in every room of this Huddle. Lives ten minutes. */
    ticket: z.string().min(1),
    role: z.enum(HUDDLE_ROLES),
    /** ⚠ Shown beside the name. `false` = a typed name, not a proved one (§63.9). */
    verified: z.boolean(),
    title: z.string().min(1),
    state: z.enum(HUDDLE_STATES),
    round: z.number().int().min(1),
    documents: z.array(HuddleDocumentSummarySchema),
    /** Returned ONCE, on the join that proved the address. */
    deviceToken: z.string().min(1).optional(),
    /**
     * §63.5 — how many OTHER people were connected at the instant of this join. ⚠ True then
     * and never again: My Huddles shows it as "when you last looked", never as live.
     */
    othersHere: z.number().int().min(0).optional(),
    /**
     * §63.5 "the host" — the name the Huddle's CREATOR declared. ⚠ A declared name, not
     * proof: the proven host is the `attendees` row with `role: "host"`. Absent: a server
     * older than 1.2.0, and then My Huddles learns the host only by seeing them connected.
     */
    host: z.string().min(1).optional(),
  })
  .passthrough();
export type JoinHuddleResponse = z.infer<typeof JoinHuddleResponseSchema>;

export const JoinRefusalSchema = z
  .object({ reason: z.enum(JOIN_REFUSALS), retryAt: z.number().int().optional() })
  .passthrough();
export type JoinRefusalBody = z.infer<typeof JoinRefusalSchema>;

export const HuddleAttendeeSchema = z
  .object({
    name: z.string().min(1),
    role: z.enum(HUDDLE_ROLES),
    verified: z.boolean(),
    /**
     * §63.5 — the document (and 0-based page) this person has in front of them, from their
     * document-room presence. Absent: nothing in front, or a document hidden from me.
     */
    looking: z.object({ docId: z.string().min(1), page: z.number().int().min(0).optional() }).passthrough().optional(),
  })
  .passthrough();
export type HuddleAttendee = z.infer<typeof HuddleAttendeeSchema>;

/** The control room's frame — THIS person's view of the Huddle, pushed on join and on change. */
export const HuddleStateFrameSchema = z
  .object({
    t: z.literal("huddleState"),
    huddleId: z.string().regex(HUDDLE_ID_RE),
    title: z.string().min(1),
    state: z.enum(HUDDLE_STATES),
    round: z.number().int().min(1),
    /** ⚠ Your role NOW. When it RISES, rejoin the document rooms — a connection's write
     *  permission is fixed at its handshake (servers `CLIENT_INTEGRATION.md` §5.3). */
    role: z.enum(HUDDLE_ROLES),
    mode: z.enum(HUDDLE_MODES),
    documents: z.array(
      z
        .object({
          docId: z.string().min(1),
          name: z.string().min(1),
          status: z.enum(DOCUMENT_STATUSES),
          position: z.number().int().min(0),
          /** §63.5 — the uploader's page count (a claim, display only). Absent: not stated. */
          pages: z.number().int().min(1).optional(),
          /** §63.5 — live markups in the document now. Absent: an older server. */
          markups: z.number().int().min(0).optional(),
          /** §63.5 — who has it in front of them now. */
          viewers: z.array(z.string().min(1)).optional(),
        })
        .passthrough(),
    ),
    attendees: z.array(HuddleAttendeeSchema),
    /** §63.5 — the creator's declared name; see `JoinHuddleResponseSchema.host`. Absent: an older server. */
    host: z.string().min(1).optional(),
    purgeAt: z.number().int().positive().optional(),
    /** §63.14 — who presents, where (once they have said), how many follow. Absent: nobody presents. */
    presenter: z.object({ name: z.string().min(1), docId: z.string().min(1).optional(), page: z.number().int().min(0).optional(), viewport: PresenterViewportSchema.optional(), followers: z.number().int().min(0) }).passthrough().optional(),
  })
  .passthrough();
export type HuddleStateFrame = z.infer<typeof HuddleStateFrameSchema>;

/** A document room's frame: it became read-only, or writable again. The EXPLANATION —
 *  the server refuses the ops regardless. */
export const RoomStateFrameSchema = z
  .object({
    t: z.literal("roomState"),
    readOnly: z.boolean(),
    reason: z.enum(ROOM_READONLY_REASONS).optional(),
  })
  .passthrough();
export type RoomStateFrame = z.infer<typeof RoomStateFrameSchema>;

/* ── rooms ─────────────────────────────────────────────────────────────────── */

/** A Huddle's control room. */
export const huddleControlRoom = (huddleId: string): string => `project:${huddleId}`;
/** One document's room. */
export const huddleDocumentRoom = (huddleId: string, docId: string): string => `doc:${huddleId}/${docId}`;
