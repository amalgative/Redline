import type { Layer } from "../engine/scene/layer";
import type { Markup, MarkupId } from "../engine/scene/markup";
import { useSceneStore, sceneOf } from "../state/sceneStore";
import type { LayersOp, MarkupOp, OpBroadcast, PutOp, RoomSnapshot, Welcome } from "./collabProtocol";
import { snapshotLayers, snapshotMarkups } from "./collabProtocol";

/**
 * §H12 step 5 — OP MINTING AND APPLICATION.
 *
 * Mints ops by **diffing the scene store**, applies remote ops back into it, and
 * does neither in a way the other can see. `docs/COLLAB_CLIENT.md` step 5.
 *
 * ## ⚠⚠⚠ MINTED BY DIFF, NOT FROM THE COMMAND BUS — AND THAT WAS MEASURED
 *
 * `packages/protocol/src/ops.ts` in the servers repo asserts the opposite in its
 * own header: *"one op corresponds to one undoable command on the editor's
 * command bus, so the client emits exactly one op per `conductor` mutate."*
 * Measured against this repo (§H12.1, 2026-09-09) that is wrong twice over:
 * **105** `history.execute` sites, **82** `conductor.dispatch` sites, and
 * **five** scene mutations that bypass both — paste, open-with-markups, **the
 * live drag**, flatten and unflatten. A client minting at the conductor would
 * not send most of what a user draws, and nothing would report the gap: the
 * markup would simply not appear for anybody else.
 *
 * ⚠ And `Command` cannot be asked what it changed — the interface is `label`,
 * `detail`, `do()`, `undo()`. Minting from a command means 26 command classes
 * each growing a description of its own effect, which is a refactor of the undo
 * system undertaken in order to avoid a subscription.
 *
 * ▶ **Every path lands in `useSceneStore`, so a subscriber catches all of them
 * by construction — including ones added later, which is the property no
 * enumeration has.**
 *
 * ## ⚠⚠ THE TWO ECHOES ARE TWO DIFFERENT LOOPS, AND BOTH ARE REAL
 *
 * Neither guard is redundant; removing either leaves a defect the other cannot
 * reach.
 *
 * 1. `applying` — applying a remote op writes to the same store, so the
 *    subscriber would mint an op for somebody else's work and send it back. Two
 *    clients each being helpful is an infinite round trip.
 * 2. `from` against our own `clientId` — the server fans an accepted op back to
 *    its author too. Without this a client applies its own work twice, which is
 *    invisible for a settled `put` and **not** invisible mid-drag: it re-asserts
 *    a value the author has already moved past, so the markup jumps backwards
 *    under the hand that is dragging it.
 *
 * ⚠ `collabClient.ts` deliberately carries `from` and ignores it, so that the
 * missing suppression stayed visible until this file existed.
 *
 * ## ⚠⚠ PER-FRAME COALESCING — COALESCE, DO NOT SUPPRESS
 *
 * `Viewport.tsx` writes on every pointer move. LWW makes intermediate ops
 * harmless, and they are what makes a colleague's drag visible *as it happens*
 * rather than as a jump. **Chatty is the correct trade.** What is collapsed is
 * only ops for the same entity within one frame, last wins — so a drag sends one
 * op per frame per markup, never one per pointer event.
 *
 * ⚠⚠ The coalescing key is the **markup id**, not the op kind, and that is what
 * makes `put`-then-`delete` inside one frame come out as a single `delete`.
 * Keying on kind would send both and let their arrival order decide, which is
 * one entity racing itself.
 *
 * ## ⚠ A REMOTE OP NEVER ENTERS THE UNDO STACK
 *
 * §H12.2: it is applied to the store directly and is not a `Command`, so ⌘Z
 * cannot reverse a colleague's work. That rests on `markupReconcile.ts` (step 3,
 * 2026-09-09) having made every `undo()` id-scoped — before it, ⌘Z on your own
 * edit restored a whole-array snapshot and deleted everything a colleague had
 * drawn since.
 *
 * ## ⛔ WHAT THIS FILE REFUSES RATHER THAN GUESSES
 *
 * - **A `pages` op is not applied.** The wire carries the servers' `PageOpSchema`
 *   and the editor's page model is not the wire's; applying one by guessing at
 *   the mapping would reorder somebody's document. It is counted and named.
 * - **A `welcome` that displaces local markups reports them and decides
 *   nothing.** Re-minting them is wrong — a fresh stamp resurrects what the room
 *   has tombstoned, and `ops.ts` is explicit that only an OLDER put is stopped by
 *   a tombstone — while dropping them silently loses work. The answer is
 *   `since`-replay, which is step 6. **This returns the list and lets the caller
 *   own it.**
 *
 * ## ⛔ NOT HERE
 *
 * No socket (that is `collabClient.ts`), no presence rendering and no remote
 * highlight (step 6). ⚠⚠ **And nothing wires the two together yet** — §H12.7's
 * gate is two clients in one room with the server product running, which no test
 * in this repo can stand in for.
 */

/* ── the seam over the store, injected so this file runs with no zustand ───── */

/**
 * Everything this needs of the scene store.
 *
 * ⚠ Injected on `collabClient.ts`'s discipline (transport and timer), so every
 * rule below is exercised under `node --test` against a plain object. A test
 * that drove the real store would be testing zustand.
 */
export interface SceneBridge {
  read: (docId: string) => { markups: Markup[]; layers: Layer[] };
  /** Fires on every store write. Returns an unsubscribe. */
  subscribe: (fn: () => void) => () => void;
  setMarkups: (docId: string, ms: Markup[]) => void;
  setLayers: (docId: string, layers: Layer[]) => void;
}

/**
 * A frame scheduler.
 *
 * ⚠ `requestAnimationFrame` in the app and a hand-turned function in a test —
 * the same reason `CollabTransport.setTimer` is injected. A coalescing window
 * asserted by waiting is a flaky test that also takes 16ms.
 */
export interface FrameScheduler {
  schedule: (fn: () => void) => void;
}

/** Where an op goes. ⚠ Returns whether it LEFT — see {@link CollabSync.flush}. */
export type OpSink = (ops: MarkupOp[]) => boolean;

export interface CollabSyncOptions {
  /**
   * ## ⚠⚠⚠ THE SCENE STORE'S KEY, AND IT IS NOT WHAT GOES ON THE WIRE
   *
   * A per-open UUID minted by `documentsStore`. It identifies the document
   * **on this machine** and nowhere else — open the same PDF twice and you get
   * two of them; open it on a colleague's machine and you get a third.
   *
   * ⚠⚠ Putting it on an op was §H12.7's defect, measured at a live two-client
   * socket on 2026-09-10: A minted `docId: 1b32b1c3…`, B minted
   * `docId: dcb672c2…` for the same `sample.pdf`, the server accepted and
   * broadcast both byte-identically, and **each client counted the other's
   * traffic as `otherDoc` and dropped it**. Nothing crossed in either
   * direction, with every layer under it working correctly. See {@link roomDocId}.
   */
  docId: string;
  /**
   * ## ⚠⚠⚠ WHAT GOES ON THE WIRE — THE ONLY IDENTITY TWO CLIENTS AGREE ON
   *
   * A room is `doc:<project>/<document>`, so the document's identity is in the
   * room id itself — both clients typed it, which is what makes it shared.
   * `parseRoomId` already extracts it and `collabRoomsModel` (deleted in H1.9 with the rooms list) validated
   * with it; it was simply discarded afterwards.
   *
   * ⚠ Ops are minted with this, filtered on this, and the `welcome` snapshot is
   * read at this key — while {@link docId} keys every read and write of the
   * local scene. **Two namespaces that were one variable.**
   *
   * ⚠ Defaults to `docId` so a caller that has no room — every existing test —
   * behaves exactly as before.
   */
  roomDocId?: string;
  /** Ours, compared against a broadcast's `from`. */
  clientId: string;
  /**
   * The Lamport tie-break identity — `ops.ts` calls it *"a stable string"* and
   * breaks ties on it for determinism across replicas.
   *
   * ⚠ Separate from `clientId` on purpose: two tabs of one user are two clients
   * and must not tie-break as one, while a reconnect is the same author on a new
   * connection. Defaults to `clientId`, which is correct until an identity is
   * plumbed through the handshake.
   */
  author?: string;
  /** Durable queue state restored at startup (optional). */
  initialQueue?: readonly MarkupOp[];
  initialLamport?: number;
  /** Fired whenever queued unsent ops change (after enqueue, flush, or reconciliation). */
  onQueueChange?: (ops: MarkupOp[], lamport: number) => void;
}

/**
 * One of MY queued edits that did not survive a reconnect — §63.15's "lost to a later
 * change by <name>". `mine` is the op as it was minted (so a person can restore it); `by`
 * is the author stamp that beat it, or null when the room could not say (a snapshot).
 */
export interface LostEdit {
  /** The entity: a markup id, or the layer list. */
  key: string;
  mine: MarkupOp;
  /** The winning remote op when known (omitted on snapshot-based room loss). */
  theirs?: MarkupOp;
  by: string | null;
  why: "later-change" | "room-lost-history";
}

/**
 * The room's total order on stamps — the servers repo's `beats` (sync-core, lww), byte for byte:
 * the higher Lamport clock wins; a tie goes to the greater author. ⚠ Must never drift from
 * the server's, or a client shows an edit the room refused.
 */
export function beats(a: { ts: number; author: string }, b: { ts: number; author: string }): boolean {
  if (a.ts !== b.ts) return a.ts > b.ts;
  return a.author > b.author;
}

/** What an application pass did — reported rather than inferred. */
export interface ApplyReport {
  put: number;
  deleted: number;
  layers: number;
  /** ⛔ Counted, never applied — see the header. */
  pagesRefused: number;
  /** Ops dropped because they were our own echo. */
  echo: number;
  /** Ops for a document this client does not have open. ⚠ Normal in a project
   *  room, and counted so "nothing happened" and "not mine" are distinguishable. */
  otherDoc: number;
  /**
   * ⚠⚠ Remote ops NOT applied because MY queued, unsent edit of the same entity beats
   * them — it will be sent, and the room will keep it. Applying the older remote op here
   * would show this person a version the room has already overruled: the two screens
   * would disagree for ever, silently. (Before 2026-09-23 every remote op was applied.)
   */
  keptLocal: number;
  /** My queued edits a remote op beat — dropped from the queue, and REPORTED (§63.15). */
  lost: LostEdit[];
}

export interface WelcomeReport {
  markups: number;
  layers: number;
  /**
   * ⚠⚠ Local markups the room's snapshot did not carry. **The caller owns
   * these** — this file will not re-mint them (a fresh stamp resurrects what the
   * room has tombstoned) and will not drop them silently.
   */
  displaced: Markup[];
  /**
   * With `keepQueue`: my queued ops kept and still to be sent (markups created while the
   * room could not hear me), and those that could not be reconciled against a snapshot.
   */
  kept: number;
  unresolved: LostEdit[];
}

export interface CollabSync {
  /** Start minting. Returns a stop function; calling it twice is a no-op. */
  start: () => () => void;
  stop: () => void;
  /**
   * Send whatever is queued, now.
   *
   * ⚠⚠ **A failed send does NOT clear the queue and does NOT reschedule.** The
   * ops stay minted, so a caller that calls this again on rejoin loses nothing;
   * rescheduling instead would spin against a socket that is down. ▶ The caller
   * is expected to call `flush()` when the client reaches `joined`.
   */
  flush: () => boolean;
  applyOps: (frame: OpBroadcast) => ApplyReport;
  /**
   * ⚠ `keepQueue` — a RE-join's snapshot (the room lost the op-log that would have answered
   * with a delta): keep what the queue can still honestly carry instead of clearing it.
   * The first join passes nothing, as before.
   */
  applyWelcome: (frame: Welcome, opts?: { keepQueue?: boolean }) => WelcomeReport;
  /**
   * Mint a `put` for these markup ids REGARDLESS of the diff.
   *
   * ## ⚠⚠⚠ THE ONE PLACE A MARKUP IS SENT WITHOUT HAVING CHANGED
   *
   * Everything else here mints from a diff, so a markup the room has never
   * heard of but which sits unchanged in our scene is **invisible to minting** —
   * it is in the baseline, so nothing is emitted. That is correct, and it is
   * also why `applyWelcome`'s `displaced` markups would sit locally for ever.
   *
   * ▶ This is the user asserting intent (the owner's call, 2026-09-10): the wire
   * cannot tell *"the room never knew this"* from *"the room deleted it"*, so a
   * client must never re-mint on its own — but a person looking at the markup
   * and pressing **Add to room** can.
   *
   * ⚠⚠ **It CAN resurrect something another person deleted**, and that is not a
   * defect to fix here: `ops.ts` stops only an OLDER put with a tombstone and
   * this carries a new stamp. It is why the action is per-markup and explicit
   * rather than an "add all" that runs on join.
   *
   * ⚠ Ids not in the scene are skipped silently — a stale id from a list the
   * user has since edited is not an error. Returns how many were actually
   * queued, so a caller can say "2 of 3" rather than claiming all.
   */
  pushMarkups: (ids: readonly string[]) => number;
  /** How many ops are minted and unsent. */
  queued: () => number;
  /** Snapshot of queued unsent ops. */
  queuedOps: () => MarkupOp[];
  /** Drop a single queued op by entity key (markup id or layer key) and notify persistence. */
  discardOp: (entityKey: string) => boolean;
  /** Drop all queued ops and notify persistence. Returns number removed. */
  clearQueue: () => number;
  /** Restore persisted unsent ops (e.g. from IndexedDB) and advance Lamport clock. */
  hydrateQueue: (ops: readonly MarkupOp[], persistedLamport?: number) => number;
  /** The Lamport clock this client stamps with. */
  lamport: () => number;
}

/** ⚠ The layer key is a constant and starts with a space, so it can never
 *  collide with a markup id — ids come from `crypto.randomUUID`, but "can never"
 *  is worth being structural rather than probable. */
const LAYERS_KEY = " layers";

export interface QueuedOpSummary {
  entityKey: string;
  kind: MarkupOp["kind"];
  summary: string;
  author: string;
  ts: number;
}

/** Human-readable summary and entity key for a queued collaboration op. */
export function describeQueuedOp(op: MarkupOp): QueuedOpSummary {
  if (op.kind === "put") {
    const m = op.markup as unknown as Partial<Markup> & { id: string; subject?: string; type?: string; page?: number };
    const pageStr = typeof m.page === "number" ? ` (p.${m.page + 1})` : "";
    if (m.punch) {
      const num = m.punch.number || "Punch";
      const st = m.punch.punchStatus || "open";
      return {
        entityKey: m.id,
        kind: "put",
        summary: `Punch ${num} [${st}]${pageStr}`,
        author: op.author,
        ts: op.ts,
      };
    }
    const label = m.subject || m.type || "markup";
    return {
      entityKey: m.id,
      kind: "put",
      summary: `Add/edit ${label}${pageStr}`,
      author: op.author,
      ts: op.ts,
    };
  }
  if (op.kind === "delete") {
    return {
      entityKey: op.id,
      kind: "delete",
      summary: `Delete markup ${op.id.slice(0, 8)}`,
      author: op.author,
      ts: op.ts,
    };
  }
  if (op.kind === "layers") {
    return {
      entityKey: LAYERS_KEY,
      kind: "layers",
      summary: `Update markup layers (${op.layers.length})`,
      author: op.author,
      ts: op.ts,
    };
  }
  return {
    entityKey: `pages:${op.docId}`,
    kind: op.kind,
    summary: "Page order update",
    author: op.author,
    ts: op.ts,
  };
}

export function createCollabSync(
  opts: CollabSyncOptions,
  bridge: SceneBridge,
  frames: FrameScheduler,
  send: OpSink,
): CollabSync {
  /** The scene store's key. ⚠ Local to this machine — see the options. */
  const docId = opts.docId;
  /** What every op carries and what every op is filtered on. ⚠ Shared. */
  const wireDocId = opts.roomDocId ?? opts.docId;
  const author = opts.author ?? opts.clientId;

  /** The scene as this file last accounted for it. The diff is against THIS. */
  let baseMarkups = new Map<MarkupId, Markup>();
  let baseLayers: Layer[] | null = null;

  /**
   * Raised while a remote change is being written, so the subscriber rebases
   * instead of minting.
   *
   * ⚠⚠ **A COUNTER, AND IT IS NOT LOAD-BEARING TODAY — SAID PLAINLY BECAUSE THE
   * FIRST VERSION OF THIS COMMENT CLAIMED OTHERWISE.** It asserted that a boolean
   * *"cleared by the first write would let the second one mint"*, which is simply
   * false: `withoutMinting` sets before both writes and clears after both.
   * ▶ **Measured 2026-09-10 by making the mutation** — swap the counter for a
   * boolean and all 20 tests still pass. There is no second guard absorbing it;
   * it is equivalent, because nothing nests `withoutMinting` yet.
   * ⚠ It stays a counter because the moment anything does nest — a `welcome`
   * whose application triggers an apply, a batched multi-document write — a
   * boolean is cleared by the inner call and the outer one starts minting the
   * room's own snapshot back at it. That is a real hazard, so this is a cheap
   * insurance against it, **not a defect anybody has produced.**
   * ⚠⚠ `CLAUDE.md` records the same shape from the other side: an INSTRUCTION
   * that hardened into a MEASUREMENT once somebody repeated it. Do not let this
   * one make the trip.
   */
  let applying = 0;
  let unsubscribe: (() => void) | null = null;
  let scheduled = false;
  let lamport = opts.initialLamport ?? 0;

  /**
   * Ops awaiting a frame, keyed by the ENTITY they touch — see the header on why
   * that key is the markup id and not the op kind. A `Map` because insertion
   * order is the send order.
   */
  const queue = new Map<string, MarkupOp>();

  const keyForOp = (op: MarkupOp): string | null =>
    op.kind === "put"
      ? (op.markup as unknown as Markup).id
      : op.kind === "delete"
        ? op.id
        : op.kind === "layers"
          ? LAYERS_KEY
          : null;

  const notifyQueue = () => {
    opts.onQueueChange?.([...queue.values()], lamport);
  };

  const stampFor = () => ({ ts: ++lamport, author });

  /** ⚠ Advance PAST anything seen, per `ops.ts` — a Lamport clock, not a counter. */
  const observe = (ts: number) => {
    if (ts > lamport) lamport = ts;
  };

  if (opts.initialQueue?.length) {
    for (const op of opts.initialQueue) {
      observe(op.ts);
      const k = keyForOp(op);
      if (k) queue.set(k, op);
    }
  }

  const rebase = () => {
    const scene = bridge.read(docId);
    baseMarkups = new Map(scene.markups.map((m) => [m.id, m]));
    baseLayers = scene.layers;
  };

  /** ⚠ delete-then-set, so a superseded op keeps its PLACE in the batch rather
   *  than jumping to the back of it. */
  const enqueue = (key: string, op: MarkupOp) => {
    queue.delete(key);
    queue.set(key, op);
  };

  /**
   * Mint the difference between the store and the baseline.
   *
   * ⚠ Identity comparison, not deep equality. Every writer in `sceneStore.ts`
   * replaces the object it changes (`markups.map(x => x.id === m.id ? m : x)`),
   * so a changed markup is a new reference — and a deep compare of every markup
   * on every pointer move is the cost this diff exists to avoid.
   */
  const mint = () => {
    const beforeSize = queue.size;
    let mutated = false;
    const scene = bridge.read(docId);
    const seen = new Set<MarkupId>();

    for (const m of scene.markups) {
      seen.add(m.id);
      if (baseMarkups.get(m.id) === m) continue;
      const put: PutOp = { kind: "put", docId: wireDocId, markup: m as unknown as PutOp["markup"], ...stampFor() };
      enqueue(m.id, put);
      mutated = true;
    }
    for (const id of baseMarkups.keys()) {
      if (!seen.has(id)) {
        enqueue(id, { kind: "delete", docId: wireDocId, id, ...stampFor() });
        mutated = true;
      }
    }

    if (baseLayers !== null && scene.layers !== baseLayers) {
      const op: LayersOp = {
        kind: "layers",
        docId: wireDocId,
        layers: scene.layers as unknown as LayersOp["layers"],
        ...stampFor(),
      };
      enqueue(LAYERS_KEY, op);
      mutated = true;
    }

    rebase();
    if (mutated || queue.size !== beforeSize) notifyQueue();
  };

  const onStoreChange = () => {
    /* ⚠⚠ Echo, loop 1: our own application of a remote op. Rebase so the change
       is accounted for, and mint nothing. Removing this sends a colleague's
       markup straight back to them, for ever. */
    if (applying > 0) {
      rebase();
      return;
    }
    mint();
    if (queue.size === 0 || scheduled) return;
    scheduled = true;
    frames.schedule(() => {
      scheduled = false;
      flush();
    });
  };

  const FLUSH_BATCH_SIZE = 40;

  function flush(): boolean {
    if (queue.size === 0) return true;
    const entries = [...queue.entries()];
    // Send in bounded chunks so a long offline edit burst does not trip a single
    // oversized-frame `bad_message` refusal, and drop only chunks that were accepted.
    for (let i = 0; i < entries.length; i += FLUSH_BATCH_SIZE) {
      const chunk = entries.slice(i, i + FLUSH_BATCH_SIZE);
      const ok = send(chunk.map(([, op]) => op));
      if (!ok) {
        if (i > 0) notifyQueue();
        return false;
      }
      for (const [k] of chunk) queue.delete(k);
    }
    notifyQueue();
    return true;
  }

  /** Apply without minting. ⚠ The counter is restored in a `finally`: a throw
   *  that left it raised would silence minting for the rest of the session. */
  const withoutMinting = (fn: () => void) => {
    applying += 1;
    try {
      fn();
    } finally {
      applying -= 1;
    }
    rebase();
  };

  const stop = () => {
    unsubscribe?.();
    unsubscribe = null;
  };

  return {
    start() {
      if (!unsubscribe) {
        rebase();
        unsubscribe = bridge.subscribe(onStoreChange);
      }
      return stop;
    },
    stop,
    flush,

    pushMarkups(ids) {
      const wanted = new Set(ids);
      if (wanted.size === 0) return 0;
      const scene = bridge.read(docId);
      let queued = 0;
      for (const m of scene.markups) {
        if (!wanted.has(m.id)) continue;
        const put: PutOp = { kind: "put", docId: wireDocId, markup: m as unknown as PutOp["markup"], ...stampFor() };
        enqueue(m.id, put);
        queued += 1;
      }
      /* ⚠ Sent on the next frame like anything else, so pressing Add on three
         rows in one tick is one batch rather than three. */
      if (queued > 0) notifyQueue();
      if (queued > 0 && !scheduled) {
        scheduled = true;
        frames.schedule(() => {
          scheduled = false;
          flush();
        });
      }
      return queued;
    },

    queued: () => queue.size,
    queuedOps: () => [...queue.values()],
    discardOp(entityKey) {
      if (!queue.delete(entityKey)) return false;
      notifyQueue();
      return true;
    },
    clearQueue() {
      const count = queue.size;
      if (count === 0) return 0;
      queue.clear();
      notifyQueue();
      return count;
    },
    hydrateQueue(persisted, persistedLamport) {
      if (persistedLamport !== undefined) observe(persistedLamport);
      let added = 0;
      for (const op of persisted) {
        observe(op.ts);
        const k = keyForOp(op);
        if (!k) continue;
        const existing = queue.get(k);
        if (existing && beats(existing, op)) continue;
        queue.delete(k);
        queue.set(k, op);
        added++;
      }
      if (added > 0) notifyQueue();
      return added;
    },
    lamport: () => lamport,

    applyOps(frame: OpBroadcast): ApplyReport {
      const report: ApplyReport = { put: 0, deleted: 0, layers: 0, pagesRefused: 0, echo: 0, otherDoc: 0, keptLocal: 0, lost: [] };

      /* ⚠⚠ Echo, loop 2: the server fans an accepted op back to its author. */
      if (frame.from === opts.clientId) {
        report.echo = frame.ops.length;
        return report;
      }

      const scene = bridge.read(docId);
      let markups: Markup[] | null = null;
      let layers: Layer[] | null = null;

      for (const op of frame.ops) {
        observe(op.ts);
        /* ⚠ A project room fans out several documents; an op for one this client
           does not have open is correct traffic, not an error. */
        if (op.docId !== wireDocId) {
          report.otherDoc += 1;
          continue;
        }
        /* ⚠⚠ LWW against my OWN unsent edit of the same entity, by the room's own order. */
        const key = op.kind === "put" ? (op.markup as unknown as Markup).id : op.kind === "delete" ? op.id : op.kind === "layers" ? LAYERS_KEY : null;
        const mine = key === null ? undefined : queue.get(key);
        if (key !== null && mine) {
          if (beats(mine, op)) {
            report.keptLocal += 1;
            continue;
          }
          queue.delete(key);
          report.lost.push({ key, mine, theirs: op, by: op.author, why: "later-change" });
        }
        if (op.kind === "put") {
          const m = op.markup as unknown as Markup;
          /* ⚠ Annotated. Without it TS7022 fires — `next` is inferred from
             `markups`, which is then assigned `next`, and the circularity makes
             it `any`. ⚠⚠ Caught by `npm run typecheck` and NOT by `npm test`,
             whose `tsconfig.test.json` sees only test files and their imports:
             CLAUDE.md's warning, met head-on. */
          const next: Markup[] = markups ?? [...scene.markups];
          const at = next.findIndex((x) => x.id === m.id);
          if (at === -1) next.push(m);
          else next[at] = m;
          markups = next;
          report.put += 1;
        } else if (op.kind === "delete") {
          const from: Markup[] = markups ?? scene.markups;
          const next: Markup[] = from.filter((x) => x.id !== op.id);
          if (next.length !== from.length) report.deleted += 1;
          markups = next;
        } else if (op.kind === "layers") {
          layers = op.layers as unknown as Layer[];
          report.layers += 1;
        } else {
          /* ⛔ `pages`. Counted and named — see the header. */
          report.pagesRefused += 1;
        }
      }

      if (markups !== null || layers !== null) {
        withoutMinting(() => {
          if (markups !== null) bridge.setMarkups(docId, markups);
          if (layers !== null) bridge.setLayers(docId, layers);
        });
      }
      if (report.lost.length > 0) notifyQueue();
      return report;
    },

    applyWelcome(frame: Welcome, welcomeOpts: { keepQueue?: boolean } = {}): WelcomeReport {
      const snap: RoomSnapshot = frame.snapshot;
      observe(frame.clock);
      const before = bridge.read(docId).markups;
      /* ⚠⚠ Read at the WIRE key, written at the LOCAL one. `RoomSnapshotSchema`
         keys `markups` by the docId the room's clients send, so a snapshot is
         only findable under the shared identity — and it lands in the scene
         under the id this machine opened the document as. THIS IS THE MAPPING
         §H12.7 asked about: the room's document becomes the one the user had
         open when they pressed Connect, which is the binding the panel already
         states in words ("Joined for this document"). */
      const ms = snapshotMarkups(snap, wireDocId);
      const ls = snapshotLayers(snap, wireDocId);
      const arrived = new Set(ms.map((m) => m.id));

      /* ⚠⚠ A RE-join answered with a snapshot: the room lost the history a delta would have
         come from (a restart), so the snapshot has no stamps to judge my queue against.
         What can still be carried honestly is carried; the rest is REPORTED, never dropped
         in silence (§63.15):
         - a put of a markup the room has never seen — made while I could not reach it: its
           id cannot have been deleted by anyone, so it is KEPT, restored, and sent;
         - a put of a markup the room HAS: whose edit is newer is unknowable here, so the
           room's copy stands and mine is listed, to restore by hand;
         - a delete of a markup the room still has: listed (it may have been changed since);
         - a delete of one it no longer has: already done;
         - my layer list: listed — a whole-list register cannot be merged blind. */
      const restored: Markup[] = [];
      const unresolved: LostEdit[] = [];
      const keep = new Map<string, MarkupOp>();
      if (welcomeOpts.keepQueue) {
        for (const [key, op] of queue) {
          if (op.kind === "put") {
            const m = op.markup as unknown as Markup;
            if (arrived.has(m.id)) unresolved.push({ key, mine: op, by: null, why: "room-lost-history" });
            else { restored.push(m); keep.set(key, op); }
          } else if (op.kind === "delete") {
            if (arrived.has(op.id)) unresolved.push({ key, mine: op, by: null, why: "room-lost-history" });
          } else {
            unresolved.push({ key, mine: op, by: null, why: "room-lost-history" });
          }
        }
      }
      const restoredIds = new Set(restored.map((m) => m.id));
      const displaced = before.filter((m) => !arrived.has(m.id) && !restoredIds.has(m.id));

      withoutMinting(() => {
        bridge.setMarkups(docId, restored.length ? [...ms, ...restored] : ms);
        /* ⚠ An empty layer list in the snapshot means the room has no layer op
           yet, NOT that the document has no layers — replacing them with `[]`
           would strip a freshly-opened document's default layer. */
        if (ls.length > 0) bridge.setLayers(docId, ls);
      });

      /* ⚠⚠ The queue is cleared: everything in it was minted against a scene the
         room has just replaced, and sending it would re-assert those values with
         new stamps. What is lost is `displaced`, and it is RETURNED rather than
         resent — see the header. */
      queue.clear();
      for (const [k, op] of keep) queue.set(k, op);
      notifyQueue();
      return { markups: ms.length, layers: ls.length, displaced, kept: keep.size, unresolved };
    },
  };
}

/**
 * The real bridge, over `useSceneStore`.
 *
 * ⚠ Kept out of {@link createCollabSync} for the reason `webSocketTransport` is
 * kept out of `createCollabClient`: the whole of the sync logic then runs under
 * `node --test` with no store, no React and no frames.
 * ⚠⚠ `subscribe` is zustand's, which fires on EVERY store write — tool changes
 * and selection included. **The diff is what decides whether anything is
 * minted**, and that is deliberate: a subscriber narrowed to the markup array
 * would miss layers, and one narrowed per document would need re-arming every
 * time a document opened.
 */
export function sceneStoreBridge(): SceneBridge {
  return {
    read: (docId) => {
      const scene = sceneOf(useSceneStore.getState(), docId);
      return { markups: scene.markups, layers: scene.layers };
    },
    subscribe: (fn) => useSceneStore.subscribe(fn),
    setMarkups: (docId, ms) => useSceneStore.getState().setMarkups(docId, ms),
    setLayers: (docId, layers) => useSceneStore.getState().setLayers(docId, layers),
  };
}

/** `requestAnimationFrame`, or a microtask where there is no frame loop. */
export function animationFrames(): FrameScheduler {
  return {
    schedule: (fn) => {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => fn());
      else queueMicrotask(fn);
    },
  };
}
