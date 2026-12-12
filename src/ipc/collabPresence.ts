import type { Markup } from "../engine/scene/markup";
import type { Member, Presence } from "./collabProtocol";

/**
 * §H12 step 6 — PRESENCE.
 *
 * Who else is in the room, where they are looking, and what they have selected.
 * `docs/COLLAB_CLIENT.md` step 6; §H12.3 settled the design — *"live cursors and
 * selections from the `presence` channel, which is already in the wire and is
 * ephemeral by design"*.
 *
 * ## ⚠⚠⚠ PRESENCE SUPPRESSES. OPS COALESCE. THE RULE IS THE INVERSE OF STEP 5's.
 *
 * `collabSync.ts` says, in bold, *"COALESCE, DO NOT SUPPRESS"* — intermediate
 * ops are harmless under LWW and they are what makes a colleague's drag visible
 * as it happens. **The opposite is true here**, and the difference is not a
 * preference:
 *
 * - An **op** is a claim about a document that outlives the connection. Dropping
 *   an intermediate one loses a frame of somebody's drag.
 * - A **presence** is a claim about *right now*. It is never persisted (§H12.3:
 *   *"ephemeral by design"*), so an intermediate cursor position is worth
 *   exactly nothing the moment a newer one exists.
 *
 * ▶ So this keeps only the LATEST and sends it on a timer. A pointer moves at
 * 120 Hz on a trackpad; forwarding that is a frame of somebody's mouse per
 * message, for a dot on a screen.
 *
 * ⚠ And the failure modes are opposite too. A coalescer that dropped too much
 * loses work; a throttle that sends too much just costs bandwidth. **That is why
 * presence may be lossy and ops may not.**
 *
 * ## ⚠⚠ THE ROSTER IS REPLACED, NEVER MERGED
 *
 * `PresenceBroadcastSchema` carries `members` — the WHOLE roster, not a delta.
 * So **absence is departure**, and merging incoming members into a kept map
 * would leave a colleague's cursor on screen for ever after they closed the tab.
 * ⚠ There is no `leave` frame to miss; there is only the list.
 *
 * ## ⚠ OUR OWN ENTRY IS DROPPED, AND IT IS IN THE LIST
 *
 * The server fans the roster to everybody including its subject, so we are in
 * our own `members`. Rendering that is a second cursor trailing the user's real
 * one — the kind of thing that reads as a rendering bug rather than a protocol
 * one. `collabSync.ts` drops its own echo on `from`; this drops its own entry on
 * `clientId`, and the two are the same idea at different layers.
 */

/** A peer, as the UI needs them. ⚠ Never us — see the header. */
export interface Peer {
  clientId: string;
  name: string;
  color: string;
  /** 0-based page they are looking at, if they said. */
  page?: number;
  /** Their pointer, in canonical page coordinates. */
  cursor?: { x: number; y: number };
  /** Markup ids they have selected. */
  selection: string[];
}

/**
 * The roster, from any frame that carries one.
 *
 * ## ⚠⚠⚠ TWO FRAMES CARRY `members`, AND THE FIRST ONE IS `welcome`
 *
 * This took `PresenceBroadcast` alone until it was read again — and **a client
 * joining an occupied room would have seen nobody.** `WelcomeSchema` carries
 * `members` too, and it is the roster you get on arrival; a `presence` broadcast
 * only follows when somebody's state CHANGES. So a peer sitting still would have
 * stayed invisible until they moved, which reads as "collaboration is broken"
 * and is really "nobody has twitched yet".
 *
 * ▶ Widened to anything with `members`, which is what both frames are. ⚠ Found
 * by reading rather than by a test, and the test that now pins it was written
 * afterwards — recorded that way round because it is the honest order.
 *
 * ⚠⚠ **A REPLACEMENT.** The frame carries every member, so whatever is not in it
 * has gone. Returning a fresh array rather than patching one is what makes that
 * true by construction instead of by remembering.
 *
 * ⚠ A malformed member is DROPPED rather than failing the frame: one peer with a
 * bad payload must not blank the roster for everybody else. The server has
 * already validated against its own schema, so this is belt and braces — but the
 * cost of being wrong is every cursor disappearing.
 */
export function rosterFrom(frame: { members: readonly Member[] }, selfClientId: string): Peer[] {
  const out: Peer[] = [];
  for (const m of frame.members as readonly Member[]) {
    /* ⚠⚠ LOAD-BEARING, not defensive — MEASURED at a live socket 2026-09-10: the
       server fans the WHOLE roster, sender included, and a sender gets its own
       update back. Without this line the user renders a ghost cursor trailing
       their own. See `collabPresence.test.ts` for the captured frame. */
    if (m.clientId === selfClientId) continue;
    const p = m.presence as Presence | undefined;
    if (!p || typeof p.name !== "string" || typeof p.color !== "string") continue;
    out.push({
      clientId: m.clientId,
      name: p.name,
      color: p.color,
      ...(typeof p.page === "number" ? { page: p.page } : {}),
      ...(p.cursor && typeof p.cursor.x === "number" && typeof p.cursor.y === "number"
        ? { cursor: { x: p.cursor.x, y: p.cursor.y } }
        : {}),
      selection: Array.isArray(p.selection) ? p.selection.filter((s) => typeof s === "string") : [],
    });
  }
  return out;
}

/** Only the peers on this page — what the canvas draws. */
export const peersOnPage = (peers: readonly Peer[], page: number): Peer[] =>
  peers.filter((p) => p.page === page);

/**
 * Which of a peer's selected markups are on this page and still exist.
 *
 * ⚠⚠ **Filtered against OUR scene, deliberately.** A selection arrives as bare
 * ids, and a peer may have selected a markup we have not received yet, or one we
 * have already seen deleted. Highlighting an id we cannot resolve draws nothing
 * and silently understates what they have; resolving it here means the caller
 * gets markups it can actually outline.
 */
export function peerSelection(peer: Peer, markups: readonly Markup[]): Markup[] {
  if (peer.selection.length === 0) return [];
  const wanted = new Set(peer.selection);
  return markups.filter((m) => wanted.has(m.id));
}

/* ── what we send ─────────────────────────────────────────────────────────── */

/**
 * How often our own presence may leave, at most.
 *
 * ⚠ 100 ms — ten a second. Fast enough that a cursor reads as live (below about
 * 150 ms a moving dot starts to look like it is stepping), and two orders of
 * magnitude below a trackpad's event rate.
 *
 * ⚠⚠ **A CEILING, not a heartbeat.** Nothing is sent when nothing changed; see
 * {@link createPresenceSender}. A timer that fired regardless would make an idle
 * room chatter for ever, which is the shape that gets collaboration turned off.
 */
export const PRESENCE_MIN_INTERVAL_MS = 100;

export interface PresenceTimer {
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** Monotonic milliseconds. ⚠ Injected with the timer so a test drives both. */
  now: () => number;
}

export interface PresenceSender {
  /** Record where we are. ⚠ Cheap: it stores and may schedule, never sends inline. */
  update: (next: Presence) => void;
  /** Send now if anything is pending — for a disconnect, or a state change. */
  flush: () => void;
  stop: () => void;
  /** How many frames have actually left. ⚠ For tests and for a debug line. */
  sent: () => number;
}

/**
 * Are these two presences the same as far as a viewer is concerned?
 *
 * ⚠⚠ **Sub-pixel cursor jitter is NOT a change.** A trackpad reports fractional
 * coordinates, so a hand resting on it emits a stream of distinct values that
 * are the same dot on screen. Comparing exactly would defeat the whole
 * suppression and send at the ceiling rate for ever.
 *
 * ⚠ Half a canonical point: below a screen pixel at any sane zoom, so nothing a
 * viewer could see is discarded.
 */
export function presenceEqual(a: Presence | null, b: Presence): boolean {
  if (a === null) return false;
  if (a.name !== b.name || a.color !== b.color || a.page !== b.page) return false;
  const ac = a.cursor;
  const bc = b.cursor;
  if ((ac === undefined) !== (bc === undefined)) return false;
  if (ac && bc && (Math.abs(ac.x - bc.x) > 0.5 || Math.abs(ac.y - bc.y) > 0.5)) return false;
  const as = a.selection ?? [];
  const bs = b.selection ?? [];
  if (as.length !== bs.length) return false;
  return as.every((v, i) => v === bs[i]);
}

/**
 * A sender that keeps only the latest and lets it out at most every
 * {@link PRESENCE_MIN_INTERVAL_MS}.
 *
 * ⚠⚠ **Leading edge, then trailing.** The FIRST update after a quiet period goes
 * immediately — a cursor that waited 100 ms to appear reads as lag on the one
 * move a user is most likely to be watching. Subsequent updates inside the
 * window are held and the last of them goes when it closes.
 *
 * ⚠ Nothing is sent when nothing changed ({@link presenceEqual}), so an idle
 * room is silent rather than chattering at the ceiling.
 */
export function createPresenceSender(
  send: (p: Presence) => boolean,
  timer: PresenceTimer,
): PresenceSender {
  let pending: Presence | null = null;
  let lastSent: Presence | null = null;
  let lastAt = Number.NEGATIVE_INFINITY;
  let handle: unknown = null;
  let sent = 0;

  const emit = (p: Presence): void => {
    /* ⚠ `lastSent` moves only on a SUCCESSFUL send. `collabClient.send` returns
       false while reconnecting, and treating a refused frame as sent would leave
       the roster showing a stale position until the next real change. */
    if (!send(p)) return;
    lastSent = p;
    lastAt = timer.now();
    sent += 1;
  };

  const armed = (): void => {
    if (handle !== null || pending === null) return;
    const wait = Math.max(0, PRESENCE_MIN_INTERVAL_MS - (timer.now() - lastAt));
    handle = timer.setTimer(() => {
      handle = null;
      const p = pending;
      pending = null;
      if (p !== null && !presenceEqual(lastSent, p)) emit(p);
    }, wait);
  };

  return {
    update(next) {
      if (presenceEqual(lastSent, next)) {
        /* ⚠ Back to where it already was inside the window — drop the pending
           update too, or the trailing edge sends a frame that changes nothing. */
        pending = null;
        return;
      }
      pending = next;
      if (timer.now() - lastAt >= PRESENCE_MIN_INTERVAL_MS) {
        pending = null;
        emit(next);
        return;
      }
      armed();
    },
    flush() {
      const p = pending;
      pending = null;
      if (handle !== null) {
        timer.clearTimer(handle);
        handle = null;
      }
      if (p !== null && !presenceEqual(lastSent, p)) emit(p);
    },
    stop() {
      pending = null;
      if (handle !== null) {
        timer.clearTimer(handle);
        handle = null;
      }
    },
    sent: () => sent,
  };
}
