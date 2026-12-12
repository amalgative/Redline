import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PRESENCE_MIN_INTERVAL_MS,
  createPresenceSender,
  peerSelection,
  peersOnPage,
  presenceEqual,
  rosterFrom,
  type PresenceTimer,
} from "./collabPresence.ts";
import type { Presence, PresenceBroadcast, Welcome } from "./collabProtocol.ts";
import type { Markup } from "../engine/scene/markup.ts";

/**
 * §H12 step 6 — presence, driven with no socket and no clock.
 *
 * ⚠ The timer and `now` are injected together (`collabClient.test.ts`'s
 * discipline), so a 100 ms window is asserted by TURNING a clock rather than by
 * waiting — a throttle test that sleeps is both slow and flaky, and it still
 * cannot say which side of the window a frame landed on.
 */

const P = (over: Partial<Presence> = {}): Presence =>
  ({ name: "Ann", color: "#f00", ...over }) as Presence;

const broadcast = (members: { clientId: string; presence: unknown }[]): PresenceBroadcast =>
  ({ t: "presence", members }) as unknown as PresenceBroadcast;

/** A clock a test turns by hand. */
function fakeTimer() {
  let now = 1000;
  const timers = new Map<number, { fn: () => void; at: number }>();
  let id = 1;
  const timer: PresenceTimer = {
    now: () => now,
    setTimer: (fn, ms) => {
      const k = id++;
      timers.set(k, { fn, at: now + ms });
      return k;
    },
    clearTimer: (h) => void timers.delete(h as number),
  };
  return {
    timer,
    /** Advance the clock and fire whatever is due. */
    advance(ms: number) {
      now += ms;
      for (const [k, t] of [...timers.entries()]) {
        if (t.at <= now) {
          timers.delete(k);
          t.fn();
        }
      }
    },
    pending: () => timers.size,
  };
}

function harness(accept = true) {
  const clock = fakeTimer();
  const out: Presence[] = [];
  const sender = createPresenceSender((p) => {
    if (!accept) return false;
    out.push(p);
    return true;
  }, clock.timer);
  return { clock, out, sender };
}

/* ── the roster ───────────────────────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **THE ROSTER IS A REPLACEMENT, NOT A DELTA.** The frame carries every
 * member, so absence is departure — there is no `leave` frame to miss. Merging
 * incoming members into a kept map would leave a colleague's cursor on screen
 * for ever after they closed the tab.
 */
test("⚠⚠⚠ a member missing from the frame has LEFT — the roster is replaced", () => {
  const two = rosterFrom(
    broadcast([
      { clientId: "a", presence: P({ name: "Ann" }) },
      { clientId: "b", presence: P({ name: "Bo" }) },
    ]),
    "me",
  );
  assert.deepEqual(two.map((p) => p.clientId), ["a", "b"]);

  const one = rosterFrom(broadcast([{ clientId: "a", presence: P({ name: "Ann" }) }]), "me");
  assert.deepEqual(one.map((p) => p.clientId), ["a"], "Bo left, and nothing had to notice a leave frame");

  assert.deepEqual(rosterFrom(broadcast([]), "me"), [], "an empty room is empty");
});

/**
 * ⚠⚠ **WE ARE IN OUR OWN ROSTER.** The server fans it to everybody including its
 * subject, so rendering it unfiltered draws a second cursor trailing the user's
 * real one — which reads as a rendering bug rather than a protocol one.
 * `collabSync` drops its own echo on `from`; this is the same idea a layer up.
 *
 * ## ✅ MEASURED AT A LIVE SOCKET 2026-09-10 — THE FILTER IS LOAD-BEARING
 *
 * ⚠⚠⚠ **This was written as an assumption**, with the reasoning *"if the server
 * does not echo, the filter is harmless."* It does echo, so it is not harmless
 * and this test is not belt-and-braces: **it is the only thing standing between
 * the user and a ghost cursor.**
 *
 * ▶ Two clients, one room, self-hosted server at `origin/main`, `AMED_DEV=1`.
 * A sent `{t:"presence", …}` and B received:
 *
 *     {"t":"presence","members":[
 *       {"clientId":"pres-A","presence":{"name":"Ann","color":"#ff0000","page":7,
 *                                        "cursor":{"x":12,"y":34},"selection":["m-1","m-2"]}},
 *       {"clientId":"pres-B","presence":{"name":"Bob","color":"#00ff00"}}]}
 *
 * **The broadcast is the WHOLE ROSTER, sender included** — and A received its own
 * update back as well. ⚠ The same run confirmed the field is `members` (the name
 * this mirror had wrong once) and that `parseServerFrame` reads every frame the
 * room sends.
 *
 * ⚠ WHEN a broadcast fires, also measured, because "on presence" was the guess:
 * on your OWN join (carrying just you), on a PEER's join, on a `presence`
 * message, and on DISCONNECT (leaver absent from it). **Not on an `op`** — so
 * `collabSync` moving markups never refreshes a cursor, and presence is the only
 * thing that does.
 */
test("⚠⚠ our own entry is dropped — nobody renders their own cursor", () => {
  const peers = rosterFrom(
    broadcast([
      { clientId: "me", presence: P({ name: "Me" }) },
      { clientId: "a", presence: P({ name: "Ann" }) },
    ]),
    "me",
  );
  assert.deepEqual(peers.map((p) => p.clientId), ["a"]);
  /* ⚠ The control: with a different self id, we are a peer like anyone else —
     so the filter is keyed on the id and not on position or count. */
  assert.equal(rosterFrom(broadcast([{ clientId: "me", presence: P() }]), "someone-else").length, 1);
});

/**
 * ⚠⚠ **ONE BAD MEMBER MUST NOT BLANK THE ROOM.** The server has validated
 * against its own schema, so this is belt and braces — but the cost of being
 * wrong is every cursor disappearing at once, which looks like a disconnect.
 */
test("⚠⚠ a malformed member is dropped; the rest of the roster survives", () => {
  const peers = rosterFrom(
    broadcast([
      { clientId: "a", presence: P({ name: "Ann" }) },
      { clientId: "bad", presence: { name: 7, color: "#f00" } },
      { clientId: "none", presence: undefined },
      { clientId: "c", presence: P({ name: "Cy" }) },
    ]),
    "me",
  );
  assert.deepEqual(peers.map((p) => p.clientId), ["a", "c"]);
});

test("⚠ optional fields stay optional, and selection defaults to empty", () => {
  const [bare] = rosterFrom(broadcast([{ clientId: "a", presence: P() }]), "me");
  assert.equal(bare!.page, undefined);
  assert.equal(bare!.cursor, undefined);
  assert.deepEqual(bare!.selection, [], "absent is an EMPTY selection, never undefined");

  const [full] = rosterFrom(
    broadcast([{ clientId: "a", presence: P({ page: 3, cursor: { x: 1, y: 2 }, selection: ["m1", "m2"] }) }]),
    "me",
  );
  assert.equal(full!.page, 3);
  assert.deepEqual(full!.cursor, { x: 1, y: 2 });
  assert.deepEqual(full!.selection, ["m1", "m2"]);
});

test("⚠ only the peers on this page are drawn", () => {
  const peers = rosterFrom(
    broadcast([
      { clientId: "a", presence: P({ page: 0 }) },
      { clientId: "b", presence: P({ page: 3 }) },
      { clientId: "c", presence: P() }, // said nothing
    ]),
    "me",
  );
  assert.deepEqual(peersOnPage(peers, 0).map((p) => p.clientId), ["a"]);
  assert.deepEqual(peersOnPage(peers, 3).map((p) => p.clientId), ["b"]);
  assert.deepEqual(peersOnPage(peers, 9), [], "a peer who did not say which page is on none of them");
});

/**
 * ⚠⚠ **A SELECTION IS RESOLVED AGAINST OUR OWN SCENE.** A peer may have selected
 * a markup we have not received yet, or one we have already seen deleted.
 * Outlining an id we cannot resolve draws nothing at all and silently
 * understates what they have.
 */
test("⚠⚠ a peer's selection resolves to markups WE have, not to bare ids", () => {
  const markups = [{ id: "m1" }, { id: "m3" }] as unknown as Markup[];
  const peer = { clientId: "a", name: "Ann", color: "#f00", selection: ["m1", "m2", "m3"] };
  assert.deepEqual(peerSelection(peer, markups).map((m) => m.id), ["m1", "m3"]);
  assert.deepEqual(peerSelection({ ...peer, selection: [] }, markups), []);
  assert.deepEqual(peerSelection({ ...peer, selection: ["nope"] }, markups), [], "an unknown id resolves to nothing");
});

/* ── ⚠⚠⚠ the throttle, which is the INVERSE of step 5's rule ──────────────── */

/**
 * ⚠⚠⚠ **PRESENCE SUPPRESSES; OPS COALESCE — and the two rules are opposite for
 * a reason.** `collabSync.ts` says in bold *"COALESCE, DO NOT SUPPRESS"*,
 * because an intermediate op is a frame of somebody's drag. A presence is a
 * claim about RIGHT NOW and is never persisted, so an intermediate cursor is
 * worth nothing once a newer one exists.
 *
 * ▶ Ten pointer moves inside one window produce ONE frame carrying the LAST
 * position — where ten markup changes produce ten ops in ten frames.
 */
test("⚠⚠⚠ ten moves inside one window send the LAST position, once", () => {
  const h = harness();
  h.sender.update(P({ cursor: { x: 0, y: 0 } })); // leading edge — goes now
  assert.equal(h.out.length, 1, "the FIRST move is immediate, not delayed");

  for (let i = 1; i <= 10; i += 1) h.sender.update(P({ cursor: { x: i * 10, y: 0 } }));
  assert.equal(h.out.length, 1, "…and the rest are held");

  h.clock.advance(PRESENCE_MIN_INTERVAL_MS);
  assert.equal(h.out.length, 2, "one frame closed the window");
  assert.deepEqual(h.out[1]!.cursor, { x: 100, y: 0 }, "carrying the LAST position, not the first");
});

/**
 * ⚠⚠ **THE LEADING EDGE IS DELIBERATE.** A cursor that waited 100 ms to appear
 * reads as lag on the one move a user is most likely to be watching — the moment
 * a colleague starts moving.
 */
test("⚠⚠ the first move after a quiet period goes immediately", () => {
  const h = harness();
  h.sender.update(P({ cursor: { x: 1, y: 1 } }));
  assert.equal(h.out.length, 1);
  h.clock.advance(PRESENCE_MIN_INTERVAL_MS * 5); // a long quiet period
  h.sender.update(P({ cursor: { x: 2, y: 2 } }));
  assert.equal(h.out.length, 2, "no wait after silence");
});

/**
 * ⚠⚠⚠ **AN IDLE ROOM IS SILENT.** The interval is a CEILING, not a heartbeat. A
 * timer that fired regardless would make a room with nobody moving chatter for
 * ever, which is the shape that gets collaboration switched off.
 */
test("⚠⚠⚠ nothing is sent while nothing changes, however long the clock runs", () => {
  const h = harness();
  const same = P({ cursor: { x: 5, y: 5 }, page: 0 });
  h.sender.update(same);
  assert.equal(h.out.length, 1);
  for (let i = 0; i < 50; i += 1) {
    h.sender.update(P({ cursor: { x: 5, y: 5 }, page: 0 }));
    h.clock.advance(PRESENCE_MIN_INTERVAL_MS);
  }
  assert.equal(h.out.length, 1, `an idle room sent ${h.out.length} frames`);
  assert.equal(h.clock.pending(), 0, "…and left no timer armed");
});

/**
 * ⚠⚠ **SUB-PIXEL JITTER IS NOT A CHANGE.** A trackpad reports fractional
 * coordinates, so a hand resting on it emits a stream of distinct values that
 * are the same dot on screen. An exact comparison would defeat the suppression
 * entirely and send at the ceiling rate for ever.
 */
test("⚠⚠ a hand resting on a trackpad does not send", () => {
  const h = harness();
  h.sender.update(P({ cursor: { x: 10, y: 10 } }));
  assert.equal(h.out.length, 1);
  for (let i = 0; i < 20; i += 1) {
    h.sender.update(P({ cursor: { x: 10 + Math.random() * 0.4, y: 10 - Math.random() * 0.4 } }));
    h.clock.advance(PRESENCE_MIN_INTERVAL_MS);
  }
  assert.equal(h.out.length, 1, "jitter under half a point is the same dot");

  /* ⚠ The control: a REAL move still goes, so the tolerance is not swallowing
     everything. */
  h.sender.update(P({ cursor: { x: 30, y: 10 } }));
  assert.equal(h.out.length, 2);
});

test("⚠ a page change and a selection change are both changes", () => {
  assert.equal(presenceEqual(P({ page: 0 }), P({ page: 1 })), false);
  assert.equal(presenceEqual(P({ selection: ["a"] }), P({ selection: ["b"] })), false);
  assert.equal(presenceEqual(P({ selection: ["a"] }), P({ selection: ["a", "b"] })), false);
  assert.equal(presenceEqual(P({ selection: [] }), P()), true, "absent and empty are the same selection");
  assert.equal(presenceEqual(null, P()), false, "nothing sent yet is never equal");
});

/**
 * ⚠⚠ **A REFUSED SEND IS NOT A SENT ONE.** `collabClient.send` returns false
 * while reconnecting; treating that as sent would leave the roster showing a
 * stale position until the next real change — and the next real change might be
 * the user stopping.
 */
test("⚠⚠ a send that did not go out does not count as the last position", () => {
  const h = harness(false); // the socket refuses everything
  h.sender.update(P({ cursor: { x: 1, y: 1 } }));
  assert.equal(h.sender.sent(), 0, "nothing left");

  /* ⚠ And because `lastSent` never moved, the NEXT update is still a change
     rather than being suppressed as equal to a frame that never arrived. */
  const ok = harness(true);
  ok.sender.update(P({ cursor: { x: 1, y: 1 } }));
  assert.equal(ok.sender.sent(), 1);
});

/**
 * ⚠ `flush` exists for a disconnect: the last thing a peer should see is where
 * we actually were, not where we were 100 ms before we left.
 */
test("⚠ flush sends what is pending, and disarms the timer", () => {
  const h = harness();
  h.sender.update(P({ cursor: { x: 1, y: 1 } })); // leading edge
  h.sender.update(P({ cursor: { x: 9, y: 9 } })); // held
  assert.equal(h.out.length, 1);
  h.sender.flush();
  assert.equal(h.out.length, 2);
  assert.deepEqual(h.out[1]!.cursor, { x: 9, y: 9 });
  assert.equal(h.clock.pending(), 0, "the pending timer was cleared, not left to fire twice");

  /* ⚠ A flush with nothing pending sends nothing — it is not a heartbeat either. */
  h.sender.flush();
  assert.equal(h.out.length, 2);
});

test("⚠ stop drops what is pending and arms nothing", () => {
  const h = harness();
  h.sender.update(P({ cursor: { x: 1, y: 1 } }));
  h.sender.update(P({ cursor: { x: 2, y: 2 } }));
  h.sender.stop();
  h.clock.advance(PRESENCE_MIN_INTERVAL_MS * 10);
  assert.equal(h.out.length, 1, "the held frame was dropped, not sent after stop");
  assert.equal(h.clock.pending(), 0);
});


/**
 * ⚠⚠⚠ **THE FIRST ROSTER ARRIVES IN `welcome`, NOT IN A `presence` BROADCAST.**
 * A broadcast only follows when somebody's state CHANGES, so a client joining an
 * occupied room whose peers are sitting still would see NOBODY until one of them
 * twitched — which reads as "collaboration is broken" and is really "nobody has
 * moved yet".
 *
 * ⚠ Found by reading the two schemas, not by this test; the test came after.
 * Recorded that way round because it is the honest order.
 */
test("⚠⚠⚠ a `welcome` carries a roster too — joining an occupied room shows its peers", () => {
  const welcome = {
    t: "welcome",
    clientId: "me",
    snapshot: { room: "doc:p1/d1", markups: {}, layers: {}, clock: 4 },
    members: [
      { clientId: "me", presence: P({ name: "Me" }) },
      { clientId: "a", presence: P({ name: "Ann", page: 2 }) },
    ],
    clock: 4,
  } as unknown as Welcome;

  const peers = rosterFrom(welcome, "me");
  assert.deepEqual(peers.map((p) => p.name), ["Ann"], "the joiner sees who is already there");
  assert.equal(peers[0]!.page, 2, "…and where they are, before anybody moves");

  /* ⚠ The control: the same reader on a presence broadcast still works, so this
     widened rather than replaced. */
  const later = rosterFrom(broadcast([{ clientId: "a", presence: P({ name: "Ann", page: 5 }) }]), "me");
  assert.equal(later[0]!.page, 5);
});
