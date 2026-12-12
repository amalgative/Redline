#!/usr/bin/env node
/**
 * Build REAL server frames from `amalgative_editor_servers`' OWN zod schemas, at
 * `origin/main`, and print them as JSON.
 *
 * ## ⚠⚠⚠ WHY THIS EXISTS — AND IT IS NOT "EXTRA COVERAGE"
 *
 * `src/ipc/collabProtocolDrift.test.ts` compares EXPORTED NAMES and `hello`'s
 * field names, and it was green on 2026-09-10 while **three of the five frames
 * the client claims to understand — `welcome`, `op` and `presence` — were
 * rejected by its own mirror.** The op union discriminates on `kind` and the
 * mirror said `{ op, id }`; the snapshot is keyed by `docId` and the mirror said
 * three bare arrays; the roster field is `members` and the mirror said
 * `presence`. Against a live server that client would never have joined a room.
 *
 * ▶ `CLAUDE.md`: *every defect in this project was found by a DIFFERENT
 * INSTRUMENT DISAGREEING.* A name-matcher and a shape are different questions,
 * and no control on the name-matcher could ever have raised this. **This tool is
 * the second instrument**: it makes the servers' schemas produce a frame and
 * asks our mirror to read it.
 *
 * ⚠ It builds from `origin/main`, never the checkout — `collabProtocolDrift`'s
 * header records why (that checkout was 49 commits behind on the day it was
 * written, on another session's branch).
 *
 * ⚠⚠ **The markup it builds is THIS repo's `RectangleMarkup`, field for field.**
 * A fixture invented to satisfy the server's schema would prove the server can
 * parse itself. What has to be true is that a markup the EDITOR draws survives a
 * round trip, so the fixture is the editor's shape and the servers' `MarkupSchema`
 * is what judges it.
 *
 * Usage:
 *   node tools/collab-frames.mjs            # JSON frames on stdout
 *   node tools/collab-frames.mjs --pretty
 *
 * Exit 0 with `{"skip": "…"}` when the sibling repo is absent — a bare clone is
 * absent, not unhealthy, which is the same reading the drift tests take.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const SRC = "packages/protocol/src";

/**
 * The servers checkout, under either spelling and from a worktree too.
 *
 * ## ⚠⚠⚠ IT SKIPPED ON THE LINUX HOST, AND A SKIP HERE IS INVISIBLE
 *
 * This hardcoded ONE name. **That workspace calls the repo `Amalgative
 * Server`**, so the tool printed `{"skip": "no amalgative_editor_servers
 * checkout beside this repo"}` and exited **0** — and the five tests in
 * `src/ipc/collabProtocolDrift.test.ts` that consume it skipped, which reads as
 * *absent* rather than *broken*. MEASURED 2026-09-10: both old candidates
 * absent, `~/Dev/Amalgative Server` carrying the mirror the whole time.
 *
 * ⚠ Kept as a plain `.mjs` rather than importing `src/engine/testing/devDir.ts`
 * — this tool is run by bare `node`, and making it need `tsx` to find a
 * directory would be a worse trade than these few lines. The pattern is the
 * same and `devDir.ts` is where it is explained.
 * ⚠ `--path-format=absolute` matters: without it `--git-common-dir` answers
 * relatively when run from the checkout root.
 * ⚠ The FIRST name stays canonical — it is the one the skip message prints.
 * ⚠⚠ **Keep this list in step with `SERVER_NAMES` in
 * `src/engine/scene/schemaVersionDrift.test.ts`**, which those two test files
 * cross-check against each other. Nothing checks THIS copy — it is a `.mjs` run
 * by bare `node` and cannot import the pair — so it is the one that will drift.
 */
const NAMES = ["amalgative_editor_servers", "amalgative_servers", "Amalgative Server", "amalgative-editor-servers"];
let DEV = resolve(ROOT, "..");
try {
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: HERE,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  /* `<checkout>/.git` -> `<checkout>` -> the directory holding it. From a linked
     worktree this is the MAIN checkout, which is the whole point. */
  if (common) DEV = dirname(dirname(common));
} catch {
  /* No git (a source export is a real way to receive this). The fallback stands. */
}
const SIBLING = [
  ...NAMES.map((n) => join(DEV, n)),
  ...NAMES.map((n) => join(ROOT, "..", n)),
  ...NAMES.map((n) => join(ROOT, "..", "..", n)),
].find((p) => existsSync(join(p, SRC, "messages.ts")));

const out = (o) => {
  process.stdout.write(JSON.stringify(o, null, process.argv.includes("--pretty") ? 2 : 0));
  process.stdout.write("\n");
};

if (!SIBLING) {
  out({ skip: "no amalgative_editor_servers checkout beside this repo" });
  process.exit(0);
}

/**
 * ⚠⚠ **The emitter runs against THIS repo's `node_modules`, and the zod versions
 * must agree.** They are one package in two workspaces; if they ever diverge this
 * says so rather than emitting frames built by a zod the servers do not use.
 */
const ourZod = JSON.parse(readFileSync(join(ROOT, "node_modules/zod/package.json"), "utf8")).version;
const theirZodPath = join(SIBLING, "node_modules/zod/package.json");
const theirZod = existsSync(theirZodPath) ? JSON.parse(readFileSync(theirZodPath, "utf8")).version : null;
if (theirZod && theirZod !== ourZod) {
  out({ skip: `zod ${ourZod} here vs ${theirZod} there — frames would be built by the wrong parser` });
  process.exit(0);
}

const tmp = mkdtempSync(join(tmpdir(), "collab-frames-"));
try {
  /* ⚠ `git archive`, not a copy of the working tree — the shipped shape. */
  const tar = execFileSync("git", ["-C", SIBLING, "archive", `origin/main`, SRC], {
    maxBuffer: 64 * 1024 * 1024,
    encoding: "buffer",
    stdio: ["ignore", "pipe", "pipe"],
  });
  execFileSync("tar", ["-x", "-C", tmp], { input: tar });
  symlinkSync(join(ROOT, "node_modules"), join(tmp, "node_modules"));

  /* The frames. Built by THEIR schemas, out of OUR markup shape. */
  writeFileSync(
    join(tmp, "emit.ts"),
    `
import {
  WelcomeSchema, OpBroadcastSchema, PresenceBroadcastSchema, ErrorSchema,
  PresenceSchema, MemberSchema, RoomSnapshotSchema, ERROR_CODES, PROTOCOL_VERSION,
} from "./${SRC}/messages.ts";
import { MarkupOpSchema } from "./${SRC}/ops.ts";
import { SCHEMA_VERSION } from "./${SRC}/markup.ts";
/* A Huddle's two frames (coupling 11) — on servers origin/main since 5165907. */
import { HuddleStateFrameSchema, RoomStateFrameSchema } from "./${SRC}/huddle.ts";

/* A rectangle exactly as \`src/engine/scene/markup.ts\` shapes one:
   \`BaseMarkup extends MarkupStyle, MarkupMeta\` — flat, not nested. */
const markup = {
  id: "m1", type: "rectangle", page: 0, layerId: null,
  strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid",
  author: "dev", createdAt: 1757000000000, subject: "Rectangle",
  x: 10, y: 20, width: 30, height: 40,
};
const layer = { id: "L0", name: "Markups", visible: true, locked: false, printable: true };
const presence = { name: "Lee", color: "#00ff00", page: 0, cursor: { x: 1, y: 2 }, selection: ["m1"] };

const put = MarkupOpSchema.parse({ kind: "put", docId: "d1", markup, ts: 7, author: "c2" });
const del = MarkupOpSchema.parse({ kind: "delete", docId: "d1", id: "m1", ts: 8, author: "c2" });
const layersOp = MarkupOpSchema.parse({ kind: "layers", docId: "d1", layers: [layer], ts: 9, author: "c2" });
const pagesOp = MarkupOpSchema.parse({
  kind: "pages", docId: "d1", order: { kind: "reorder", order: [1, 0] }, ts: 10, author: "c2",
});

const snapshot = RoomSnapshotSchema.parse({
  room: "doc:p1/d1", markups: { d1: [markup] }, layers: { d1: [layer] }, clock: 11,
});
const welcome = WelcomeSchema.parse({
  t: "welcome", clientId: "c-me", snapshot,
  members: [MemberSchema.parse({ clientId: "c2", presence: PresenceSchema.parse(presence) })],
  clock: 11,
});
const op = OpBroadcastSchema.parse({ t: "op", ops: [put, del, layersOp, pagesOp], from: "c2", clock: 12 });
const presenceFrame = PresenceBroadcastSchema.parse({
  t: "presence", members: [{ clientId: "c2", presence: PresenceSchema.parse(presence) }],
});
const errorFatal = ErrorSchema.parse({ t: "error", code: "schema_mismatch", message: "server schema 2.0.0", fatal: true });
/* ⚠ The server's own wording for a read-only refusal — NON-fatal, connection kept. */
const errorReadOnly = ErrorSchema.parse({ t: "error", code: "unauthorized", message: "your role is read-only", fatal: false });
const pong = { t: "pong" };
const huddleState = HuddleStateFrameSchema.parse({
  t: "huddleState", huddleId: "h-abcdefghijklmnop", title: "Level 3 review", state: "open", round: 1, role: "markup", mode: "invite",
  documents: [{ docId: "a-101", name: "A-101.pdf", status: "open", position: 0 }],
  attendees: [{ name: "bo@firm.example", role: "view", verified: false }],
});
const roomState = RoomStateFrameSchema.parse({ t: "roomState", readOnly: true, reason: "finishing" });
/* ⚠ The Huddle's NON-fatal refusal: one batch refused, the connection kept. */
const errorHuddleFinished = ErrorSchema.parse({ t: "error", code: "huddle_finished", message: "this Huddle is finished — it is read-only", fatal: false });

console.log(JSON.stringify({
  frames: { welcome, op, presence: presenceFrame, errorFatal, errorReadOnly, pong, huddleState, roomState, errorHuddleFinished },
  errorCodes: ERROR_CODES, protocolVersion: PROTOCOL_VERSION, schemaVersion: SCHEMA_VERSION,
}));
`,
    "utf8",
  );

  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "emit.ts"], {
    cwd: tmp,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0) {
    /* ⚠ LOUD. A frame that will not build is a shape that moved, and printing an
       empty result would read as "nothing to check". */
    process.stderr.write(r.stderr || "(no stderr)\n");
    out({ error: `the servers' schemas would not build a frame (exit ${r.status})`, stderr: (r.stderr || "").slice(0, 4000) });
    process.exit(1);
  }
  process.stdout.write(r.stdout.trim() + "\n");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
