import { z } from "zod";
import { SCHEMA_VERSION, type Markup } from "../engine/scene/markup";
/* ⚠ `Layer` lives in its own module — the servers repo vendors BOTH
   (`CLAUDE.md` coupling 1 names `markup.ts` "+ `layer.ts`"). */
import type { Layer } from "../engine/scene/layer";
/* ⚠ One-way: `huddleProtocol.ts` imports nothing from here, so there is no cycle. */
import {
  CHAT_BODY_MAX,
  ChatMessageSchema,
  HuddleStateFrameSchema,
  RoomStateFrameSchema,
  type ChatMessage,
} from "./huddleProtocol";
import { PlanroomStateFrameSchema } from "./planroomProtocol";

/**
 * §H12 step 2 — the collaboration wire ENVELOPE, **mirrored**.
 *
 * ## ⚠⚠⚠ THIS COUPLING RUNS THE OPPOSITE WAY TO THE MARKUP SCHEMA'S
 *
 * `engine/scene/markup.ts` is ours: this repo owns `Markup`, `Layer` and
 * `SCHEMA_VERSION`, and `amalgative_editor_servers` vendors them
 * (`CLAUDE.md` coupling 1). **This file is the reverse.** The envelope —
 * `hello`, `welcome`, `presence`, the frame discriminators, the version gate —
 * belongs to `packages/protocol/src/messages.ts` in the servers repo, because a
 * room host is what defines it and every client is a consumer.
 *
 * ▶ **So the rule for this file is the mirror of the rule for `markup.ts`: do
 * not change a shape here to suit the editor.** A change belongs in the servers
 * repo first and arrives here afterwards. **Adding a field here that the server
 * does not send produces a client that validates frames nobody emits** — and it
 * will look like working code, because nothing in this repo can contradict it.
 *
 * ⚠ `amalgative_manage` mirrors the same envelope in `src/sync/protocol.ts` and
 * says so in its own header. Two mirrors, one owner. This one was written second
 * and deliberately follows its shape, so a reader who knows one knows both.
 *
 * ## ⚠⚠ WHAT EACH MIRROR PARSES IS THE INVERSE OF THE OTHER, AND THAT IS THE POINT
 *
 * Manage's mirror passes the MARKUP parts through as `unknown` — its header:
 * *"Sequence does not model markups and must not learn to."*
 *
 * ⚠⚠⚠ **THIS FILE PASSES THEM THROUGH TOO, AND FOR THE OPPOSITE REASON — WHICH
 * IS WORTH READING BEFORE "FIXING".** The first draft imported `MarkupSchema`
 * and `LayerSchema` and did not compile: **this repo has no runtime schema for a
 * markup.** `engine/scene/markup.ts` is TYPES — `interface RectangleMarkup`, and
 * not one `z.object` in the whole of `engine/scene/`. The zod version exists
 * only in the servers repo, which BUILT it by vendoring ours.
 *
 * ▶ So writing one here would create a **second source of truth for a shape this
 * repo already owns**, in the file whose entire subject is not owning things.
 * ✅ **Step 5 kept that promise the narrow way (2026-09-10):** an op's markup and
 * layer bodies now require the ONE invariant this client must have to apply them
 * — an `id` — and pass everything else through. That is a key, not a model. ⚠ And they are already validated: the server
 * parses every op against its vendored copy before fanning it out, so a frame
 * that reaches us has been checked against OUR schema by the one participant
 * that holds it as data.
 *
 * | frame | this client |
 * |---|---|
 * | `op` / `welcome`'s markup + layer bodies | keyed by `id`, the rest passed through |
 * | `welcome`'s `pages`, and a `pages` op | carried, applied nowhere — `collabSync.ts` refuses it by name |
 * | `sheetOp`, `sheetRefused`, `sheetHistory`, `sheetColumns` | ignored — Manage's |
 * | `commentOp`, `commentRefused` | ignored — Manage's |
 * | `draftLog`, `draftBranches`, `draftIds`, `draftRefused` | ignored — Draft's |
 *
 * ⚠ The difference from Manage's mirror is therefore not *what* is passed
 * through but *why*: Manage declines to model markups, and this repo declines to
 * model them TWICE.
 *
 * ⚠⚠ **A frame this client does not model must be IGNORED, never refused.** The
 * server fans out one room to several products; a `sheetOp` arriving here is
 * correct traffic for somebody else. Refusing it would turn another product
 * shipping a feature into this client disconnecting. That is why
 * {@link ServerFrameSchema} is a passthrough union rather than a closed one —
 * see the note on it.
 *
 * ## ⚠⚠⚠ THE VERSION GATE IS OUR MARKUP SCHEMA, AND IT IS A KNOWN TRAP
 *
 * The server's `schemaCompatible()` compares the client's `schemaVersion`
 * against the MARKUP schema's major, and a mismatch is a fatal
 * `schema_mismatch` at the handshake. Since §H12.4 (2026-09-09) **this repo owns
 * that constant**, so {@link handshakeSchemaVersion} imports it rather than
 * copying it — the one advantage the editor's mirror has over Manage's, which
 * must keep a hand-synced `HANDSHAKE_SCHEMA_VERSION` and says so.
 *
 * ⚠ **[OPEN], and it is not ours to close:** the handshake wants a PER-PRODUCT
 * schema version. Bumping our markup major locks every *Manage* client out of a
 * server over a schema Manage does not use. `FAMILY_LOG.md`'s pending table
 * carries it; the fix is a protocol change in the servers repo.
 *
 * ## What this file is NOT
 *
 * ⛔ **No socket, no dialling, no state.** Step 4 of `docs/COLLAB_CLIENT.md` is
 * the socket client and this is step 2. Shapes only — so it is testable under
 * `node --test` with no transport, and so the drift test has one small thing to
 * compare.
 */

/** Mirrors `PROTOCOL_VERSION` in `packages/protocol/src/messages.ts`. */
export const PROTOCOL_VERSION = 1;

/** Client products sharing the collaboration server, mirrored from `ClientProductSchema`. */
export const ClientProductSchema = z.enum(["redline", "draft", "sequence"]);
export type ClientProduct = z.infer<typeof ClientProductSchema>;
export const CLIENT_PRODUCT: ClientProduct = "redline";

/**
 * What we declare at the handshake.
 *
 * ⚠ Imported, never copied: §H12.4 settled that this repo owns
 * `SCHEMA_VERSION`, so there is no second constant here to drift. Manage's
 * mirror cannot do this and carries a hand-synced copy instead.
 */
export const handshakeSchemaVersion = (): string => SCHEMA_VERSION;

/** A room id and its scope, mirrored from `RoomScopeSchema`. */
export const RoomScopeSchema = z.enum(["doc", "project"]);
export type RoomScope = z.infer<typeof RoomScopeSchema>;

/**
 * Where a person is and what they are doing — mirrored from `PresenceSchema`.
 *
 * ⚠ `.passthrough()` on the mirror rather than a closed object: presence is the
 * frame most likely to gain a field, and a server that sends one must not make
 * this client reject the whole frame. Manage's `sheet` anchor arrives here and
 * rides along untouched — it is a row and a column, and there is no honest
 * conversion to a canvas point.
 *
 * ⚠⚠ **`name` and `color` are REQUIRED, and that was measured rather than
 * copied.** This mirror had them optional and carried a `clientId` and a
 * `docId` that the servers' schema does not declare. Their `PresenceSchema` is
 * a plain `z.object`, so it STRIPS what it does not know: the two invented
 * fields never reached a peer, and a `hello` whose presence omitted `name`
 * would have been refused `bad_message` at the handshake — the one frame that
 * cannot degrade. ▶ A mirror that is looser than its origin is not "tolerant";
 * it is a client that discovers the shape from a live server.
 */
export const PresenceSchema = z
  .object({
    name: z.string(),
    color: z.string(),
    page: z.number().int().nonnegative().optional(),
    cursor: z.object({ x: z.number(), y: z.number() }).optional(),
    selection: z.array(z.string()).optional(),
  })
  .passthrough();
export type Presence = z.infer<typeof PresenceSchema>;

/**
 * A member of the room roster — mirrored from `MemberSchema`.
 *
 * ⚠⚠ **The roster carries a `presence`, and it carries NO ROLE.** This mirror
 * declared `identity` and `role`, neither of which is on the wire, so
 * {@link canWrite} has never had anything to read: a client cannot learn its own
 * role or anybody else's from a `welcome`. That is the SERVER's design — a role
 * is enforced where it is held, and a read-only client is told by being refused
 * — so `canWrite` stays as the mirrored helper it is, and this comment is the
 * thing that stops it being wired to a field that does not exist.
 */
export const MemberSchema = z
  .object({ clientId: z.string(), presence: PresenceSchema })
  .passthrough();
export type Member = z.infer<typeof MemberSchema>;

/**
 * Access role, mirrored from `RoleSchema`.
 *
 * ⚠⚠ **A plain enum here would be a REFUSAL SURFACE.** The servers repo's
 * comment calls these "self-hosted membership + future cloud org roles", so the
 * set is expected to grow — and a role this client has never heard of must
 * degrade to read-only, not fail the frame. {@link canWrite} is the safe
 * reading; it says yes to exactly the two roles that may write and no to
 * everything else, including anything added later.
 */
export const WRITER_ROLES = ["owner", "editor"] as const;
export const canWrite = (role: string | undefined): boolean =>
  (WRITER_ROLES as readonly string[]).includes(role ?? "");

/* ── Client → Server ──────────────────────────────────────────────────────── */

/**
 * Join a room.
 *
 * ⚠ `since` is the last server `clock` this client saw, for gap replay on
 * reconnect — step 6. It is in the shape now because the shape is the servers'
 * and mirroring half of it would be the drift this file exists to prevent.
 */
export const HelloSchema = z.object({
  t: z.literal("hello"),
  protocol: z.number().int(),
  schemaVersion: z.string(),
  room: z.string().min(1),
  clientId: z.string().min(1),
  token: z.string(),
  presence: PresenceSchema,
  since: z.number().int().nonnegative().optional(),
  /** ⚠ Optional on the wire, but self-hosted allowlist mode REQUIRES it — and
   *  on self-hosted it is a string the client declares, with only the room code
   *  behind it. Do not build anything on a self-hosted grant that assumes the
   *  identity was proven (`CLAUDE.md` coupling 5). */
  identity: z.string().optional(),
  /** Client product identifier so sibling products evolve independently of Redline's markup major. */
  product: ClientProductSchema.optional(),
  /** Product-specific wire schema version checked when `product` is present. */
  productSchemaVersion: z.string().min(1).optional(),
});

/**
 * A mutation op — mirrored from `packages/protocol/src/ops.ts`.
 *
 * ## ⚠⚠⚠ THIS BLOCK WAS `{ op: string, id: string }` AND NOTHING COULD SEE IT
 *
 * The op is not the editor's to shape: `ops.ts` declares a union discriminated
 * on **`kind`**, every arm carrying a `docId` and a Lamport `{ ts, author }`
 * stamp. Nothing in this repo said `op` or `id` at the top level of an op, and
 * `id` is not even present on three of the four arms.
 *
 * ▶ **Measured 2026-09-10 by building real frames from the servers' own zod
 * schemas at `origin/main` and feeding them to {@link parseServerFrame}: three
 * of the five frames this client claims to understand — `welcome`, `op` and
 * `presence` — read as `unknown`.** Against a live server this client would
 * never have joined a room, never received an op and never seen a peer, and the
 * only symptom would have been its own "unknown frame" log.
 *
 * ⚠⚠ **The drift test was green the whole time, and it was not lying.** It
 * compares EXPORTED NAMES and `hello`'s field names, and every one of those was
 * correct. `CLAUDE.md`'s rule is that a control proves an instrument can SEE;
 * this is its other edge — an instrument aimed at the *names* cannot see the
 * *shapes*, and the two failures look identical from inside the tool.
 *
 * ## ⚠ The payloads stay ours, and stay untyped HERE
 *
 * The markup body is still not modelled in zod (see the header): each arm
 * requires only the invariant this client must have in order to APPLY the op —
 * a markup's `id`, a layer's `id` — and passes the rest through. That is the
 * step-5 "typed at the application code" this file promised, and it is the
 * narrowest thing that is not a cast.
 */
const stamp = { ts: z.number().int().nonnegative(), author: z.string().min(1) };

/** Enough of a markup to key it. ⚠ NOT a markup schema — see the header. */
const MarkupBodySchema = z.object({ id: z.string().min(1) }).passthrough();
/** Enough of a layer to key it. */
const LayerBodySchema = z.object({ id: z.string().min(1) }).passthrough();

export const PutOpSchema = z.object({
  kind: z.literal("put"),
  docId: z.string().min(1),
  markup: MarkupBodySchema,
  ...stamp,
});

export const DeleteOpSchema = z.object({
  kind: z.literal("delete"),
  docId: z.string().min(1),
  id: z.string().min(1),
  ...stamp,
});

export const LayersOpSchema = z.object({
  kind: z.literal("layers"),
  docId: z.string().min(1),
  layers: z.array(LayerBodySchema),
  ...stamp,
});

/**
 * A page-order change.
 *
 * ⚠ `order` is the servers' `PageOpSchema` — `kind` plus a passthrough body —
 * and the editor's page model is not the wire's. It is READ here and applied
 * nowhere: see `collabSync.ts`, which refuses it BY NAME rather than guessing.
 */
export const PagesOpSchema = z.object({
  kind: z.literal("pages"),
  docId: z.string().min(1),
  order: z
    .object({ kind: z.enum(["reorder", "rotate", "insert", "delete", "combine", "label"]) })
    .passthrough(),
  ...stamp,
});

export const MarkupOpSchema = z.discriminatedUnion("kind", [
  PutOpSchema,
  DeleteOpSchema,
  LayersOpSchema,
  PagesOpSchema,
]);
export type MarkupOp = z.infer<typeof MarkupOpSchema>;
export type PutOp = z.infer<typeof PutOpSchema>;
export type DeleteOp = z.infer<typeof DeleteOpSchema>;
export type LayersOp = z.infer<typeof LayersOpSchema>;
export type PagesOp = z.infer<typeof PagesOpSchema>;

export const OpMsgSchema = z.object({
  t: z.literal("op"),
  ops: z.array(MarkupOpSchema).min(1),
});

export const PresenceMsgSchema = z.object({ t: z.literal("presence"), presence: PresenceSchema });
export const PingSchema = z.object({ t: z.literal("ping") });

export const ChatSendSchema = z.object({
  t: z.literal("chatSend"),
  id: z.string().min(1).max(128),
  body: z.string().trim().min(1).max(CHAT_BODY_MAX),
  replyTo: z.string().min(1).max(128).optional(),
  docId: z.string().min(1).max(64).optional(),
  page: z.number().int().nonnegative().optional(),
});

export const ChatHistoryReqSchema = z.object({
  t: z.literal("chatHistoryReq"),
  before: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(),
});

/**
 * What this client may send.
 *
 * ⚠ Only the frames the editor actually emits. The servers' union also carries
 * sheet, comment and draft frames — those are other products', and a client
 * that could construct one is a client that might.
 */
export const ClientFrameSchema = z.discriminatedUnion("t", [
  HelloSchema,
  OpMsgSchema,
  ChatSendSchema,
  ChatHistoryReqSchema,
  PresenceMsgSchema,
  PingSchema,
]);
export type ClientFrame = z.infer<typeof ClientFrameSchema>;
export type { ChatMessage };

/* ── Server → Client ──────────────────────────────────────────────────────── */

/**
 * The room's opening state.
 *
 * ## ⚠⚠⚠ KEYED BY `docId`. THIS MIRROR HAD THREE BARE ARRAYS.
 *
 * A room is a document OR a project (`parseRoomId`), and the servers' snapshot
 * is `markups[docId] = Markup[]` — a RECORD, because a project room holds
 * several documents. This file declared `markups: z.array(...)`, which fails
 * against every real `welcome` the server sends, and `snapshotMarkups` then
 * cast that record to an array: a cast is exactly the operation that cannot
 * notice it was handed the wrong shape.
 *
 * ⚠ `room` and `clock` are REQUIRED there and were absent here. `.passthrough()`
 * carries Manage's optional `sheet` and `comments` through untouched — this
 * client never reads either, and must not refuse a frame for holding them.
 */
export const RoomSnapshotSchema = z
  .object({
    room: z.string(),
    markups: z.record(z.array(MarkupBodySchema)),
    layers: z.record(z.array(LayerBodySchema)),
    pages: z.record(z.unknown()).optional(),
    clock: z.number().int().nonnegative(),
  })
  .passthrough();
export type RoomSnapshot = z.infer<typeof RoomSnapshotSchema>;

/**
 * One document's markups out of the snapshot, read as OUR type.
 *
 * ⚠⚠ **A CAST, and it is labelled as one rather than dressed up as a parse.**
 * There is no runtime markup schema in this repo to validate against (see the
 * header), and inventing one here would give an owned shape a second owner. The
 * validation that does happen is the SERVER's, against its vendored copy of our
 * schema, before it ever fans the frame out.
 * ⚠ `docId` is required rather than defaulted: a project room holds several, and
 * a function that picked one for you would pick the wrong one in silence.
 * ⚠ An unknown `docId` is an EMPTY scene, not a throw — a client may be joined to
 * a room whose other documents it has not opened.
 */
export const snapshotMarkups = (s: RoomSnapshot, docId: string): Markup[] =>
  (s.markups[docId] ?? []) as unknown as Markup[];
export const snapshotLayers = (s: RoomSnapshot, docId: string): Layer[] =>
  (s.layers[docId] ?? []) as unknown as Layer[];
/** The document ids this snapshot carries markups for. */
export const snapshotDocIds = (s: RoomSnapshot): string[] => Object.keys(s.markups);

export const WelcomeSchema = z.object({
  t: z.literal("welcome"),
  clientId: z.string(),
  snapshot: RoomSnapshotSchema,
  members: z.array(MemberSchema),
  clock: z.number().int().nonnegative(),
});
export type Welcome = z.infer<typeof WelcomeSchema>;

export const OpBroadcastSchema = z.object({
  t: z.literal("op"),
  ops: z.array(MarkupOpSchema),
  /** ⚠ Whose op it was. Echo suppression (step 5) is this field against our own
   *  `clientId`; without it a client applies its own work twice. */
  from: z.string(),
  clock: z.number().int().nonnegative(),
});
export type OpBroadcast = z.infer<typeof OpBroadcastSchema>;

/**
 * The roster, re-broadcast whenever it changes.
 *
 * ⚠⚠ **The field is `members`, and it carries MEMBERS.** This mirror said
 * `presence: Presence[]`, so every roster update read as an unknown frame —
 * live cursors (step 6) would have arrived and been dropped, with the client's
 * own log the only sign.
 */
export const PresenceBroadcastSchema = z
  .object({ t: z.literal("presence"), members: z.array(MemberSchema) })
  .passthrough();
export type PresenceBroadcast = z.infer<typeof PresenceBroadcastSchema>;

export const PongSchema = z.object({ t: z.literal("pong") });

export const ChatMessageBroadcastSchema = z
  .object({
    t: z.literal("chatMessage"),
    message: ChatMessageSchema,
  })
  .passthrough();

export const ChatHistorySchema = z
  .object({
    t: z.literal("chatHistory"),
    messages: z.array(ChatMessageSchema),
    hasMore: z.boolean(),
  })
  .passthrough();

/**
 * A refusal or an outage, from the server.
 *
 * ⚠⚠⚠ **`fatal` IS THE AUTHORITY — THE CODE IS NOT.** Mirrored from
 * `ws-host/src/host.ts`, where `sendError(conn, code, message, fatal)` decides
 * per MESSAGE and closes the connection when it is true. The same code is sent
 * both ways: `unauthorized` is **fatal** for *"send hello first"* and **not
 * fatal** for *"your role is read-only"*; `bad_message` is fatal at the
 * handshake and not fatal for an over-large batch. See {@link isFatalRefusal}.
 *
 * ⚠ `code` is a plain string here where the servers declare an enum, on
 * {@link canWrite}'s reasoning: a code this client has never heard of must
 * degrade, not make the whole frame unreadable. ⚠ `message` is optional here
 * where it is required there, for the same direction — be liberal in what is
 * accepted, since a frame we refuse is a frame we cannot report.
 */
export const ErrorSchema = z
  .object({
    t: z.literal("error"),
    code: z.string(),
    message: z.string().optional(),
    fatal: z.boolean().optional(),
  })
  .passthrough();

/**
 * Codes that can never succeed for THIS client, whatever `fatal` says.
 *
 * ⚠ A fallback only, for a server predating the `fatal` field — and short on
 * purpose. `schema_mismatch` and `seat_limit` are the two a retry cannot fix by
 * waiting: the first refuses this build's markup major, the second refuses this
 * tenant's seat count. Everything else falls toward RETRYING, which is the
 * direction the socket client already argues for.
 *
 * ⚠⚠ **`forbidden` and `room_closed` USED TO BE ON THIS LIST AND NEITHER
 * EXISTS.** The servers' `ERROR_CODES` are `unauthorized`, `room_full`,
 * `schema_mismatch`, `bad_message`, `seat_limit`, `rate_limited`, `internal` —
 * two of the four codes this client stopped for were codes nobody sends.
 */
export const FATAL_ERROR_CODES = ["schema_mismatch", "seat_limit"] as const;

/**
 * Is this error the end of the connection?
 *
 * ## ⚠⚠⚠ KEYED ON `fatal`, NOT ON THE CODE, AND THE DIFFERENCE IS BOTH WAYS
 *
 * `ws-host/src/host.ts` decides fatality per SEND and closes the socket when it
 * is true, so the same code arrives both ways. Reading the code instead got both
 * directions wrong, and each was a real failure:
 *
 * - **A viewer lost the room permanently.** `unauthorized` / *"your role is
 *   read-only"* is NOT fatal — the server keeps the connection — and this client
 *   treated the code as terminal. One refused stroke and the reader stopped
 *   receiving anybody else's work, for the rest of the session.
 * - **A refused handshake looped for ever.** `bad_message` / *"protocol 1
 *   required"* and `room_full` ARE sent fatal, and neither was on the list, so
 *   the client dialled a server that had already answered it — the
 *   denial-of-service-against-your-own-customer the socket client's header names
 *   as the thing to avoid.
 */
export function isFatalRefusal(err: { code: string; fatal?: boolean }): boolean {
  if (typeof err.fatal === "boolean") return err.fatal;
  return (FATAL_ERROR_CODES as readonly string[]).includes(err.code);
}

/**
 * What this client UNDERSTANDS from the server.
 *
 * ⚠⚠⚠ **NOT the whole union, and a frame missing from it is IGNORED rather than
 * refused.** One room is fanned out to several products, so `sheetOp`,
 * `commentOp` and `draftLog` are correct traffic addressed to somebody else.
 * A closed union here would make *Manage shipping a feature* look like *this
 * client is broken*, and the failure would arrive as a disconnect with a parse
 * error — the hardest shape to trace back to its cause.
 *
 * ▶ {@link parseServerFrame} is the reading that encodes that: it returns the
 * parsed frame, or `null` for "not ours", and throws for neither.
 */
export const ServerFrameSchema = z.discriminatedUnion("t", [
  WelcomeSchema,
  OpBroadcastSchema,
  PresenceBroadcastSchema,
  ChatMessageBroadcastSchema,
  ChatHistorySchema,
  PongSchema,
  ErrorSchema,
  /* A Huddle's two frames (coupling 11, `huddleProtocol.ts`): the control room's view of
     the Huddle, and a document room turning read-only or writable. */
  HuddleStateFrameSchema,
  RoomStateFrameSchema,
  /* Plan Room control-room live state push (coupling 12, `planroomProtocol.ts`). */
  PlanroomStateFrameSchema,
]);
export type ServerFrame = z.infer<typeof ServerFrameSchema>;

/** Frames we knowingly leave to another product. ⚠ Listed so an UNKNOWN frame
 *  and a frame belonging to a sibling are distinguishable — the first is worth
 *  a log line, the second is normal traffic. */
export const OTHER_PRODUCT_FRAMES = [
  "sheetOp",
  "sheetRefused",
  "sheetHistory",
  "sheetColumns",
  "commentOp",
  "commentRefused",
  "draftLog",
  "draftBranches",
  "draftIds",
  "draftRefused",
] as const;

export type FrameReading =
  | { kind: "ours"; frame: ServerFrame }
  /** Correct traffic for another product in the same room. */
  | { kind: "other"; t: string }
  /** A `t` nobody in this family emits, or a frame that failed our shape. */
  | { kind: "unknown"; t: string | null; reason: string };

/**
 * Read one server frame.
 *
 * ⚠⚠ **Three outcomes, not two, and the third is why this is a function.** A
 * boolean "did it parse" cannot separate *another product's frame* from *a
 * frame we should have understood and did not* — and those want opposite
 * responses: ignore in silence, versus say so loudly. Collapsing them is how a
 * real protocol mismatch hides behind normal traffic for months.
 */
export function parseServerFrame(raw: unknown): FrameReading {
  const t =
    typeof raw === "object" && raw !== null && "t" in raw && typeof (raw as { t: unknown }).t === "string"
      ? ((raw as { t: string }).t)
      : null;
  if (t === null) return { kind: "unknown", t: null, reason: "the frame has no string `t` discriminator" };
  if ((OTHER_PRODUCT_FRAMES as readonly string[]).includes(t)) return { kind: "other", t };
  const parsed = ServerFrameSchema.safeParse(raw);
  if (parsed.success) return { kind: "ours", frame: parsed.data };
  return { kind: "unknown", t, reason: parsed.error.issues[0]?.message ?? "did not match this client's shape" };
}

/**
 * Parse a room id — mirrored from `parseRoomId`.
 *
 * ⚠ `doc:` ids split on the FIRST slash, not the last: a docId may contain one
 * and a projectId may not. Copied deliberately rather than reimplemented, since
 * a client that disagrees with the host about what room it is in is a bug with
 * no error message.
 */
export function parseRoomId(room: string): { scope: RoomScope; projectId: string; docId?: string } | null {
  const [head, ...rest] = room.split(":");
  const body = rest.join(":");
  if (head === "project" && body) return { scope: "project", projectId: body };
  if (head === "doc" && body.includes("/")) {
    const slash = body.indexOf("/");
    const projectId = body.slice(0, slash);
    const docId = body.slice(slash + 1);
    if (projectId && docId) return { scope: "doc", projectId, docId };
  }
  return null;
}
