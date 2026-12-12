import { peerSelection, peersOnPage, type Peer } from "../ipc/collabPresence";
import { markupBounds, type Markup } from "../engine/scene/markup";

/**
 * §H12 — drawing other people: their pointer, their name, and what they have
 * selected.
 *
 * ## ⚠⚠⚠ THIS IS NOT ON THE MARKUP LAYER, AND THAT IS THE WHOLE POINT
 *
 * A peer's cursor is a view aid, exactly like a search hit or a ruler marker —
 * it belongs to *right now*, not to the document. `CanvasStack` keeps them
 * apart: **the markup layer is what gets baked into an exported PDF**, and
 * anything drawn there ships to whoever opens the file. A cursor on that layer
 * would put a colleague's name and pointer into the printed drawing.
 *
 * ⚠ So the caller draws this on `interaction`, beside `drawSearchHits`, and the
 * export path never sees it.
 *
 * ## ⚠⚠ WHY THE DRAWING LIVES HERE RATHER THAN IN `Viewport.tsx`
 *
 * `Viewport.tsx` is 5,000 lines and `npm test`'s typecheck never looks at it
 * (`tsconfig.test.json` sees only test files and their imports — CLAUDE.md).
 * Everything decidable is therefore pulled out where a test can reach it: which
 * peers draw, which of their selections resolve, and where a label goes when
 * the pointer is at the edge of the window. What is left in the viewport is the
 * call.
 */

/** ⚠ Screen pixels, not page points — a cursor is a constant size on screen at
 *  every zoom, like the real one. Scaling it with the page would make a peer at
 *  400% enormous and one at 25% invisible. */
export const PEER_CURSOR = {
  /** The arrow's height, screen px. */
  arrow: 14,
  /** Padding inside the name tag. */
  padX: 5,
  padY: 3,
  fontPx: 11,
  /** Gap between the arrow's tip and the tag. */
  gap: 4,
  /** How far outside a selected markup its outline sits, screen px. */
  outlinePad: 3,
} as const;

export interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where a peer's name tag goes, given their pointer and the size of the window.
 *
 * ## ⚠⚠⚠ THE FLIP IS NOT COSMETIC — IT IS THE DIFFERENCE BETWEEN A NAME AND NO NAME
 *
 * The tag sits down and to the right of the pointer, which is off-screen for
 * anybody whose cursor is near the right or bottom edge — and **the edge is
 * where a pointer spends much of its time**, because that is where the
 * scrollbars, the rails and the panel borders are. A clipped tag is an
 * anonymous cursor, which is worse than no cursor: the user sees something
 * moving on their drawing and cannot tell who.
 *
 * ⚠ It flips to the other side rather than clamping. Clamping parks two peers
 * near the same corner on top of each other.
 */
export function labelBox(x: number, y: number, w: number, h: number, view: { w: number; h: number }): LabelBox {
  const g = PEER_CURSOR.gap;
  const right = x + PEER_CURSOR.arrow * 0.6 + g;
  const below = y + PEER_CURSOR.arrow + g;
  return {
    x: right + w <= view.w ? right : Math.max(0, x - g - w),
    y: below + h <= view.h ? below : Math.max(0, y - g - h),
    w,
    h,
  };
}

export interface PeerDrawCtx {
  /** Canonical page point → screen px, for a given page. The viewport's own. */
  toScreen: (x: number, y: number, page: number) => { x: number; y: number };
  /** The markups of the document we are looking at. */
  markups: readonly Markup[];
  /** Which pages are on screen. ⚠ Not "the active page" — a continuous scroll
   *  shows several, and a peer on any of them is visible. */
  pages: readonly number[];
  /** The canvas, in CSS px — what {@link labelBox} keeps the tag inside. */
  view: { w: number; h: number };
}

/**
 * Draw every visible peer: their selection first, then their pointer.
 *
 * ⚠⚠ **Selections under cursors, deliberately.** An outline is a region and a
 * cursor is a point; drawing the region over the point hides the point, and the
 * point is the thing that moves and therefore the thing a person tracks.
 *
 * ⚠ Returns how many peers actually PUT SOMETHING ON THE CANVAS — not how many
 * were on the page. A peer who has said nothing but their page has no cursor
 * and no resolvable selection, and counting them would report a working
 * renderer over one that draws nothing at all. A draw function returning void
 * can only be checked by looking at pixels.
 */
export function drawPeers(ctx: CanvasRenderingContext2D, peers: readonly Peer[], c: PeerDrawCtx): number {
  let drawn = 0;
  ctx.save();
  ctx.font = `600 ${PEER_CURSOR.fontPx}px system-ui, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  for (const page of c.pages) {
    for (const peer of peersOnPage(peers, page)) {
      let any = false;
      /* ⚠ The selection is resolved against OUR scene — `peerSelection` drops
         ids we have not received or have seen deleted, so what is outlined is
         always something actually on this canvas. */
      for (const m of peerSelection(peer, c.markups)) {
        if (m.page !== page) continue;
        const b = markupBounds(m);
        const a = c.toScreen(b.minX, b.minY, page);
        const z = c.toScreen(b.maxX, b.maxY, page);
        const p = PEER_CURSOR.outlinePad;
        ctx.strokeStyle = peer.color;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(
          Math.min(a.x, z.x) - p,
          Math.min(a.y, z.y) - p,
          Math.abs(z.x - a.x) + p * 2,
          Math.abs(z.y - a.y) + p * 2,
        );
        ctx.setLineDash([]);
        any = true;
      }
      if (peer.cursor) {
        drawPeerCursor(ctx, peer, c.toScreen(peer.cursor.x, peer.cursor.y, page), c.view);
        any = true;
      }
      if (any) drawn += 1;
    }
  }
  ctx.restore();
  return drawn;
}

/** One peer's arrow and name tag, at a screen point. */
function drawPeerCursor(
  ctx: CanvasRenderingContext2D,
  peer: Peer,
  at: { x: number; y: number },
  view: { w: number; h: number },
): void {
  const a = PEER_CURSOR.arrow;
  ctx.beginPath();
  ctx.moveTo(at.x, at.y);
  ctx.lineTo(at.x, at.y + a);
  ctx.lineTo(at.x + a * 0.28, at.y + a * 0.72);
  ctx.lineTo(at.x + a * 0.6, at.y + a * 0.6);
  ctx.closePath();
  ctx.fillStyle = peer.color;
  /* ⚠ A white rim, not a bare fill. A peer colour is fixed at 45% lightness so
     it is legible on both themes — but over a dark markup it still needs an
     edge, and this is the same trick the reply badges use. */
  ctx.strokeStyle = "rgba(255,255,255,0.9)";
  ctx.lineWidth = 1;
  ctx.fill();
  ctx.stroke();

  const name = peer.name.trim() === "" ? "Someone" : peer.name;
  const w = ctx.measureText(name).width + PEER_CURSOR.padX * 2;
  const h = PEER_CURSOR.fontPx + PEER_CURSOR.padY * 2;
  const box = labelBox(at.x, at.y, w, h, view);
  ctx.fillStyle = peer.color;
  ctx.fillRect(box.x, box.y, box.w, box.h);
  ctx.fillStyle = "#fff";
  ctx.fillText(name, box.x + PEER_CURSOR.padX, box.y + h / 2 + 0.5);
}
