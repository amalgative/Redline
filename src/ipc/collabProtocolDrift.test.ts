import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ClientFrameSchema,
  HelloSchema,
  OTHER_PRODUCT_FRAMES,
  PROTOCOL_VERSION,
  FATAL_ERROR_CODES,
  ServerFrameSchema,
  canWrite,
  handshakeSchemaVersion,
  isFatalRefusal,
  parseRoomId,
  parseServerFrame,
  snapshotDocIds,
  snapshotLayers,
  snapshotMarkups,
} from "./collabProtocol.ts";
import { SCHEMA_VERSION } from "../engine/scene/markup.ts";
import { devDir, siblingRepo } from "../engine/testing/devDir.ts";

/**
 * `CLAUDE.md` coupling (4) — the wire ENVELOPE, and it points AT us.
 *
 * ## ⚠⚠ THIS IS THE REVERSE OF `schemaVersionDrift.test.ts`
 *
 * That file guards a shape this repo OWNS and the servers repo vendors. This one
 * guards a shape the SERVERS repo owns and this repo mirrors, so a disagreement
 * here is a job **in this file**, never in theirs. `amalgative_manage` carries
 * the same mirror and the same asymmetry.
 *
 * ⚠⚠ **NOT AN EQUALITY CHECK, and that is deliberate.** The servers' envelope
 * carries sheet, comment and draft frames that belong to other products; this
 * client models the four it sends and the five it understands. Asserting the two
 * files match would fail on correct code — the same reason `vendorDrift.test.ts`
 * in the servers repo treats couplings (4) and (6) differently from the rest.
 * What is asserted is that **every shape we DO mirror still exists there, spelled
 * the same way**.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const MIRROR_PATH = "packages/protocol/src/messages.ts";

/**
 * The sibling, resolved through `devDir` + `siblingRepo`.
 *
 * ## ⚠⚠⚠ THIS FILE HARDCODED ONE SPELLING AND WENT DARK ON THE LINUX HOST
 *
 * Measured 2026-09-10, the day after this file was written: **four assertions
 * here and three in `schemaVersionDrift.test.ts` skipped on that machine**,
 * because both looked only for `amalgative_editor_servers` and it is called
 * **`Amalgative Server`** there. The mirror was present the whole time.
 *
 * ⚠⚠ **`devDir.ts` already exported {@link siblingRepo} for exactly this**, with
 * a docstring recording that a hardcoded name had already blinded twelve
 * assertions once — and this file was written without using it. ▶ A helper is
 * not a guard: nothing made the mistake visible until a second host ran the
 * suite.
 *
 * ⚠ The names list is shared in spirit with `schemaVersionDrift`'s and
 * deliberately not imported from it: two gates that resolve the sibling
 * differently is the drift this fixes, but a shared constant would make one
 * file's rename silently redefine the other's search. They are checked against
 * each other instead — see the test at the foot of this file.
 */
const SERVER_NAMES = ["amalgative_editor_servers", "amalgative_servers", "Amalgative Server", "amalgative-editor-servers"] as const;
const DEV = devDir(resolve(ROOT, ".."));
/* ⚠ No CANDIDATES list here: `schemaVersionDrift.test.ts` owns the tripwire that
   prints the search, and a second copy of the message is a second thing to keep
   true. This file's skip is traceable through that one. */
const SIBLING_ROOT = siblingRepo(DEV, SERVER_NAMES);
const SIBLING = SIBLING_ROOT !== null && existsSync(join(SIBLING_ROOT, MIRROR_PATH)) ? SIBLING_ROOT : undefined;

/**
 * The servers' envelope **as it SHIPS**.
 *
 * ## ⚠⚠⚠ `origin/main`, NOT THE WORKING COPY — MEASURED TWICE, IN TWO REPOS
 *
 * A cross-repo guard asks *"has the shipped shape drifted"*, and a checkout
 * answers a different question: what somebody has on disk, on whatever branch,
 * at whatever age.
 *
 * ▶ **Measured 2026-09-10, writing this file:** that checkout is on another
 * session's branch `docs/build-product-seam`, **49 commits behind
 * `origin/main`**, and its `messages.ts` differs from the ref. Mirroring from it
 * would have vendored an envelope nobody ships.
 * ▶ And the same day, in a second pair of repos: `amalgative_draft`'s checkout
 * is **1715 commits behind**, and a drift gate reading its tree reported a file
 * as drifted that is byte-identical to its ref — a regression a guard would have
 * manufactured. **There a stale checkout gave a false PASS; here it would give a
 * false MIRROR.**
 *
 * ⚠ Falls back to the working copy when git cannot answer (a tarball, a shallow
 * clone) and SAYS SO in every failure message, so a confusing result names its
 * own cause.
 */
function serversEnvelope(): { text: string; from: string } | null {
  if (!SIBLING) return null;
  try {
    const text = execFileSync("git", ["-C", SIBLING, "show", `origin/main:${MIRROR_PATH}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 16 * 1024 * 1024,
    });
    if (text.trim()) return { text, from: "origin/main" };
  } catch {
    /* git unavailable, or the ref is not fetched. Fall through. */
  }
  const onDisk = join(SIBLING, MIRROR_PATH);
  if (!existsSync(onDisk)) return null;
  return { text: readFileSync(onDisk, "utf8"), from: "the WORKING COPY (origin/main was unreadable)" };
}

const SOURCE = serversEnvelope();
/**
 * ⚠ Skipped on a bare clone, and ONLY on a bare clone: absent, never unhealthy.
 * ⚠⚠ No "but siblings exist" tripwire here — `schemaVersionDrift.test.ts`
 * explains why for this pair, and repeating a heuristic in a second file is how
 * two guards start disagreeing about what a skip means.
 */
const ABSENT = SOURCE === null;

test("⚠ the mirror is compared against something real — a scan of nothing passes everything", { skip: ABSENT }, () => {
  assert.ok(SOURCE!.text.length > 2000, `read only ${SOURCE!.text.length} chars from ${SOURCE!.from}`);
  assert.match(SOURCE!.text, /export const HelloSchema/, `no HelloSchema in the source read from ${SOURCE!.from}`);
});

/**
 * ⚠⚠⚠ **THE ASSERTION: every name we mirror still exists over there.**
 *
 * A rename on their side is the failure this catches, and it is silent by
 * construction — nothing in this repo can contradict a mirror, so a client that
 * validates frames nobody emits typechecks, tests green and fails only against a
 * live server.
 */
test("⚠⚠⚠ every shape this client mirrors still exists in the servers' envelope", { skip: ABSENT }, () => {
  const missing = [
    "PROTOCOL_VERSION",
    "HelloSchema",
    "OpMsgSchema",
    "ChatSendSchema",
    "ChatHistoryReqSchema",
    "PresenceMsgSchema",
    "PingSchema",
    "WelcomeSchema",
    "OpBroadcastSchema",
    "PresenceBroadcastSchema",
    "ChatMessageBroadcastSchema",
    "ChatHistorySchema",
    "PongSchema",
    "ErrorSchema",
    "parseRoomId",
    "schemaCompatible",
  ].filter((name) => !new RegExp(`(?:export (?:const|function) ${name}\\b|export\\s*\\{[^}]*\\b${name}\\b[^}]*\\})`).test(SOURCE!.text));
  assert.deepEqual(
    missing,
    [],
    `these are mirrored in collabProtocol.ts and are no longer exported by ${MIRROR_PATH} ` +
      `(read from ${SOURCE!.from}). The change belongs THERE first; this file follows it.`,
  );
});

test("⚠⚠ PROTOCOL_VERSION agrees with the servers'", { skip: ABSENT }, () => {
  const m = /export const PROTOCOL_VERSION = (\d+)/.exec(SOURCE!.text);
  assert.ok(m, `PROTOCOL_VERSION is not a plain integer in ${MIRROR_PATH} (${SOURCE!.from})`);
  assert.equal(
    PROTOCOL_VERSION,
    Number(m![1]),
    `the servers ship protocol ${m![1]} and this mirror says ${PROTOCOL_VERSION} — a handshake would be refused`,
  );
});

/**
 * ⚠⚠ **`hello`'s FIELD NAMES, one by one.** The frame is the one that cannot
 * degrade: a misspelled key here is a connection refused at the handshake with
 * no partial success to notice. ⚠ The optional ones are included on purpose —
 * `since` and `identity` are the two most likely to be renamed, and neither
 * would fail anything until reconnect or an allowlisted room.
 */
test("⚠⚠ every field this client sends in `hello` is a field the servers declare", { skip: ABSENT }, () => {
  const block = /export const HelloSchema = z\.object\(\{([\s\S]*?)\n\}\);/.exec(SOURCE!.text);
  assert.ok(block, "could not find the servers' HelloSchema body — the shape of the file changed");
  const theirs = block![1]!;
  const ours = Object.keys(HelloSchema.shape);
  const missing = ours.filter((k) => !new RegExp(`(^|\\s)${k}:`, "m").test(theirs));
  assert.deepEqual(missing, [], `we send fields the servers do not declare (${SOURCE!.from})`);
  /* ⚠ The control: a regex that matched everything would report nothing missing
     for any input, including an empty body. */
  assert.ok(ours.length >= 7, `only ${ours.length} fields in our HelloSchema — did the mirror shrink?`);
  assert.ok(
    !new RegExp("(^|\\s)zzznotafield:", "m").test(theirs),
    "the field matcher matches a name that is not there — it is matching too much",
  );
});

/**
 * ⚠⚠⚠ **THE VERSION GATE, AND IT IS OURS.** §H12.4 settled that this repo owns
 * `SCHEMA_VERSION`; the server compares its MAJOR. A mirror that sent anything
 * else — a copy that drifted, or the `.amed` blob version by mistake — is a
 * fatal `schema_mismatch` at the handshake and nothing else.
 */
test("⚠⚠⚠ the handshake declares OUR markup SCHEMA_VERSION, not a copy of it", () => {
  assert.equal(handshakeSchemaVersion(), SCHEMA_VERSION);
  assert.match(handshakeSchemaVersion(), /^\d+\.\d+\.\d+$/, "the server splits this on '.' and reads the major");
});

/* ── the reading rules, which need no sibling ─────────────────────────────── */

/**
 * ⚠⚠⚠ **THREE OUTCOMES, AND THE THIRD IS THE ONE THAT MATTERS.** One room is
 * fanned out to several products, so another product's frame is CORRECT traffic
 * and must be ignored in silence — while a frame we should have understood and
 * did not must be loud. A boolean "did it parse" cannot tell them apart, and
 * collapsing them hides a real protocol mismatch behind normal traffic.
 */
test("⚠⚠⚠ another product's frame is IGNORED; a frame we should know is UNKNOWN", () => {
  /* ⚠⚠ `snapshot: {}` used to stand here and it PASSED, because the mirror's
     snapshot was three optional arrays. An empty object agrees with every schema
     ever written — this is a real one, keyed by docId. The frames built from the
     servers' own schemas below are the check that actually answers this. */
  const welcome = {
    t: "welcome",
    clientId: "c1",
    snapshot: { room: "doc:p1/d1", markups: {}, layers: {}, clock: 0 },
    members: [],
    clock: 0,
  };
  assert.equal(parseServerFrame(welcome).kind, "ours");

  for (const t of OTHER_PRODUCT_FRAMES) {
    assert.equal(parseServerFrame({ t }).kind, "other", `${t} belongs to another product and must be ignored`);
  }

  /* ⚠ A `t` nobody emits is UNKNOWN, not "other" — the distinction is the point. */
  const odd = parseServerFrame({ t: "somethingNew" });
  assert.equal(odd.kind, "unknown");
  assert.equal(odd.kind === "unknown" && odd.t, "somethingNew");

  /**
   * ⚠⚠ **A frame with OUR discriminator that fails OUR shape is UNKNOWN, never
   * "other".** This is the real protocol mismatch, and the whole reason the
   * three-way reading exists: a `welcome` missing `clock` must be loud.
   */
  const broken = parseServerFrame({ t: "welcome", clientId: "c1" });
  assert.equal(broken.kind, "unknown", "a malformed frame of OUR type must not read as somebody else's");
  assert.ok(broken.kind === "unknown" && broken.reason.length > 0, "…and it must say why");

  assert.equal(parseServerFrame(null).kind, "unknown");
  assert.equal(parseServerFrame({ t: 7 }).kind, "unknown", "a non-string discriminator is not a frame");
});

/**
 * ⚠⚠ **AN UNKNOWN ROLE IS READ-ONLY.** The servers' comment calls the enum
 * "self-hosted membership + future cloud org roles", so it will grow — and a
 * client that treated an unrecognised role as a writer would let somebody draw
 * into a room the server then refuses, silently, one op at a time.
 */
test("⚠⚠ canWrite fails CLOSED on a role this client has never heard of", () => {
  assert.equal(canWrite("owner"), true);
  assert.equal(canWrite("editor"), true);
  assert.equal(canWrite("commenter"), false);
  assert.equal(canWrite("viewer"), false);
  assert.equal(canWrite("reviewer-from-a-later-release"), false);
  assert.equal(canWrite(undefined), false);
  assert.equal(canWrite(""), false);
});

/**
 * ⚠ `doc:` splits on the FIRST slash: a docId may contain one, a projectId may
 * not. A client that disagrees with the host about which room it is in is a bug
 * with no error message, which is why this is copied rather than reimplemented.
 */
test("⚠ parseRoomId agrees with the host on where the boundary is", () => {
  assert.deepEqual(parseRoomId("project:p1"), { scope: "project", projectId: "p1" });
  assert.deepEqual(parseRoomId("doc:p1/d1"), { scope: "doc", projectId: "p1", docId: "d1" });
  assert.deepEqual(
    parseRoomId("doc:p1/folder/d1"),
    { scope: "doc", projectId: "p1", docId: "folder/d1" },
    "the FIRST slash divides — the rest is the docId, slashes and all",
  );
  assert.equal(parseRoomId("doc:p1"), null, "a doc room without a docId is malformed");
  assert.equal(parseRoomId("nonsense"), null);
  assert.equal(parseRoomId(""), null);
});

/**
 * ⚠ The client union is DELIBERATELY narrower than the servers': it holds the
 * four frames the editor emits. A client able to construct another product's
 * frame is a client that might.
 */
test("⚠ this client can send exactly the frames it should", () => {
  const options = ClientFrameSchema.options.map((o) => o.shape.t.value);
  assert.deepEqual(options.sort(), ["chatHistoryReq", "chatSend", "hello", "op", "ping", "presence"]);
  const server = ServerFrameSchema.options.map((o) => o.shape.t.value);
  /* ⚠ `huddleState` and `roomState` joined 2026-09-23 with coupling (11) — `huddleProtocol.ts`;
     `planroomState` joined with Server 0.3.0 / coupling (12) — `planroomProtocol.ts`. */
  assert.deepEqual(server.sort(), ["chatHistory", "chatMessage", "error", "huddleState", "op", "planroomState", "pong", "presence", "roomState", "welcome"]);
});


/* ── ⚠⚠⚠ THE SECOND INSTRUMENT: A FRAME THE SERVERS CAN REALLY EMIT ───────── */

/**
 * ## ⚠⚠⚠ EVERY TEST ABOVE WAS GREEN WHILE THE MIRROR COULD NOT READ A `welcome`
 *
 * Measured 2026-09-10. `tools/collab-frames.mjs` makes the servers' OWN zod
 * schemas, at `origin/main`, produce the frames a room really sends, and hands
 * them to {@link parseServerFrame}. **Three of the five read as `unknown`:**
 *
 * | frame | what the mirror said | what the wire says |
 * |---|---|---|
 * | `op` | `{ op: string, id: string }` | a union on **`kind`**, with `docId` + a Lamport stamp |
 * | `welcome` | `markups: unknown[]` | `markups[docId] = Markup[]`, plus `room` and `clock` |
 * | `presence` | `presence: Presence[]` | **`members`**`: Member[]` |
 *
 * Against a live server that client would never have joined a room, never
 * received an op and never seen a peer — and its only symptom would have been
 * its own "unknown frame" log line.
 *
 * ▶ **The tests above are not weak; they are aimed at NAMES.** Every name was
 * right. `CLAUDE.md`'s *"a control proves an instrument can SEE, nothing proves
 * it does not see too much"* has this other edge: an instrument aimed at one
 * property is blind to a second, and from inside the tool the two look the same.
 * **The fix is a different instrument, not a better assertion.**
 *
 * ⚠ Skipped when the sibling is absent, like every gate here. ⚠⚠ And it is loud
 * when the tool cannot BUILD a frame — a shape that moved must not read as
 * "nothing to check".
 */
function realFrames(): { frames: Record<string, unknown>; errorCodes: string[]; protocolVersion: number; schemaVersion: string } | { skip: string } {
  const raw = execFileSync(process.execPath, [join(ROOT, "tools", "collab-frames.mjs")], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(raw);
}

const REAL = ABSENT ? { skip: "no sibling checkout" } : realFrames();
const NO_REAL = "skip" in REAL;

test("⚠ the real-frame instrument built something — an empty result passes everything", { skip: NO_REAL }, () => {
  assert.ok(!("skip" in REAL));
  const r = REAL as Exclude<typeof REAL, { skip: string }>;
  assert.equal(r.protocolVersion, PROTOCOL_VERSION, "the tool and this mirror disagree about the protocol");
  assert.equal(r.schemaVersion, SCHEMA_VERSION, "the servers' vendored copy of OUR schema version has drifted");
  assert.deepEqual(
    Object.keys(r.frames).sort(),
    ["errorFatal", "errorHuddleFinished", "errorReadOnly", "huddleState", "op", "pong", "presence", "roomState", "welcome"],
    "the tool did not build the frames this test reads",
  );
});

/**
 * ⚠⚠⚠ **THE ASSERTION THAT WOULD HAVE CAUGHT IT.** Not "does a name exist" but
 * "can this client READ what that server sends".
 */
test("⚠⚠⚠ every frame the servers really emit reads as OURS", { skip: NO_REAL }, () => {
  const r = REAL as Exclude<typeof REAL, { skip: string }>;
  for (const [name, frame] of Object.entries(r.frames)) {
    const reading = parseServerFrame(frame);
    assert.equal(
      reading.kind,
      "ours",
      `the servers emit \`${name}\` and this client reads it as ${reading.kind}` +
        (reading.kind === "unknown" ? ` — ${reading.reason}` : "") +
        ". The envelope is THEIRS; the change belongs in collabProtocol.ts.",
    );
  }
});

/**
 * ⚠⚠ **The snapshot readers, against a real snapshot.** `snapshotMarkups` used
 * to cast a value to `Markup[]` — and a cast is precisely the operation that
 * cannot notice it was handed a record keyed by `docId`.
 */
test("⚠⚠ the snapshot readers find the document's markups in a REAL welcome", { skip: NO_REAL }, () => {
  const r = REAL as Exclude<typeof REAL, { skip: string }>;
  const reading = parseServerFrame(r.frames.welcome);
  assert.equal(reading.kind, "ours");
  const frame = reading.kind === "ours" ? reading.frame : null;
  assert.ok(frame && frame.t === "welcome");
  const snap = frame!.t === "welcome" ? frame!.snapshot : null;
  assert.deepEqual(snapshotDocIds(snap!), ["d1"], "the snapshot is keyed by docId");
  assert.equal(snapshotMarkups(snap!, "d1").length, 1);
  assert.equal(snapshotMarkups(snap!, "d1")[0]!.id, "m1");
  assert.equal(snapshotLayers(snap!, "d1").length, 1);
  /* ⚠ A document this client has not opened is an EMPTY scene, not a throw. */
  assert.deepEqual(snapshotMarkups(snap!, "d-never-opened"), []);
});

/**
 * ⚠⚠⚠ **`fatal` IS THE SIGNAL AND THE CODE IS NOT — proved on the server's own
 * two wordings**, both built by its schema above. A list of codes cannot express
 * either of them: `unauthorized` arrives BOTH ways.
 */
test("⚠⚠⚠ fatality is read off `fatal`, on the servers' own two `unauthorized` wordings", { skip: NO_REAL }, () => {
  const r = REAL as Exclude<typeof REAL, { skip: string }>;
  const fatal = r.frames.errorFatal as { code: string; fatal?: boolean };
  const readOnly = r.frames.errorReadOnly as { code: string; fatal?: boolean };
  assert.equal(isFatalRefusal(fatal), true, "a fatal refusal must end the session");
  assert.equal(
    isFatalRefusal(readOnly),
    false,
    "`unauthorized` / 'your role is read-only' is NOT fatal — the server keeps the connection, " +
      "and a client that stopped here would drop a viewer out of the room for good",
  );
  /* ⚠ The control that the flag is doing the work: same code, opposite answers. */
  assert.equal(fatal.code === readOnly.code, false, "…and these two are different codes, so add one that is not");
  assert.equal(isFatalRefusal({ code: "unauthorized", fatal: true }), true);
  assert.equal(isFatalRefusal({ code: "unauthorized", fatal: false }), false);
});

/**
 * ⚠⚠ **Two of the four codes this client used to stop for DO NOT EXIST.**
 * `forbidden` and `room_closed` are in no `ERROR_CODES` the servers declare, so
 * the fallback list was one third fiction. This reads their enum rather than
 * quoting it.
 */
test("⚠⚠ the fallback fatal codes are codes the servers actually send", { skip: NO_REAL }, () => {
  const r = REAL as Exclude<typeof REAL, { skip: string }>;
  const invented = (FATAL_ERROR_CODES as readonly string[]).filter((c) => !r.errorCodes.includes(c));
  assert.deepEqual(invented, [], `these are not in the servers' ERROR_CODES (${r.errorCodes.join(", ")})`);
  /* ⚠ The control: a filter keyed on the wrong field reports "0 invented" about
     a set it never looked at — that happened here on 2026-09-10, in the door
     census. Prove the haystack is the right one. */
  assert.ok(r.errorCodes.includes("schema_mismatch"), "…and the enum we filtered against is the right one");
});


/**
 * ⚠⚠ **THE TWO GATES MUST LOOK IN THE SAME PLACES.** They are deliberately not
 * sharing a constant — one file's rename would then silently redefine the
 * other's search — so the agreement is asserted instead. A host where one runs
 * and the other skips is the exact failure both were just fixed for.
 */
test("⚠⚠⚠ all THREE copies of the sibling-name list agree", () => {
  /**
   * ⚠⚠ **THREE, not two — and the third is the one that will drift.**
   * `tools/collab-frames.mjs` carries the same list and its own header says
   * nothing checks it: *"it is a `.mjs` run by bare `node` and cannot import the
   * pair"*. True in that direction, and the asymmetry is what makes this
   * solvable — **the tool cannot import a test, but a test can READ the tool.**
   *
   * ⚠⚠⚠ That third copy is exactly the one that went dark on 2026-09-10, and it
   * was invisible twice over: it is not a test file, so `skipCensus.test.ts`
   * cannot see it, and it reports its failure by PRINTING `{"skip": …}` and
   * exiting 0 — which took the five tests in this file down with it, as
   * *absent* rather than *broken*.
   *
   * ⚠ They are deliberately not sharing a constant: one file's rename would
   * then silently redefine the others' search, and the `.mjs` cannot import a
   * `.ts` under bare `node` anyway. Agreement is asserted instead.
   */
  const sources: { label: string; text: string; decl: RegExp }[] = [
    {
      label: "schemaVersionDrift.test.ts",
      text: readFileSync(join(ROOT, "src", "engine", "scene", "schemaVersionDrift.test.ts"), "utf8"),
      decl: /const SERVER_NAMES = \[([^\]]*)\]/,
    },
    {
      label: "tools/collab-frames.mjs",
      text: readFileSync(join(ROOT, "tools", "collab-frames.mjs"), "utf8"),
      decl: /const NAMES = \[([^\]]*)\]/,
    },
    /* ⚠⚠ THE FOURTH COPY, added 2026-09-10 with `probe-collab-reconnect.mjs`.
       Registered the moment it was written, because CLAUDE.md's rule is that
       three copies is how one gets fixed alone, and this list reached four.
       ⚠⚠⚠ **ITS REASON CHANGED THE SAME DAY AND THIS NOTE IS THE CORRECTION.**
       It said the probe "must find the servers repo to BOUNCE its server" —
       that stopped being true when the bounce was replaced by a proxy drop
       (`npm run self-hosted` cannot restart a server on a path with a space, so
       the bounce left the port dead on Linux). The list is still registered
       because a copy that nothing compares is a copy that drifts, but it is now
       kept for the REGISTRY and a diagnostic line, not for a spawn. */
    /* ⚠ H1.9 (2026-09-23): the reconnect probe was PORTED to Huddles and now finds its
       server through `huddleServer.mjs`, which every Huddle probe uses — so that is the
       copy registered here now. It carries `amalgative_servers` too (GitHub's name for the
       repo since its rename, CLAUDE.md), which is why every list gained it the same day. */
    {
      label: "tools/canvas-drive/huddleServer.mjs",
      text: readFileSync(join(ROOT, "tools", "canvas-drive", "huddleServer.mjs"), "utf8"),
      decl: /const NAMES = \[([^\]]*)\]/,
    },
  ];

  for (const { label, text, decl } of sources) {
    const block = decl.exec(text);
    assert.ok(block, `${label} no longer declares its name list where this can find it — the copies have diverged`);
    const theirs = [...block![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    /* ⚠ The control, per source: the reader really found a LIST. An empty match
       would deep-equal an empty expectation and pass on both sides. */
    assert.ok(theirs.length >= 2, `only ${theirs.length} name(s) parsed out of ${label}`);
    assert.deepEqual(
      theirs,
      [...SERVER_NAMES],
      `${label} looks for different names, so it will go dark on a host the others can see — ` +
        "which is precisely what happened on 2026-09-10, to all three at once",
    );
  }
});
