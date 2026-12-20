/**
 * Pure multi-touch gesture & stylus/palm helpers for Field/Tablet navigation.
 */

export interface ActivePointer {
  id: number;
  x: number;
  y: number;
  pointerType: string;
  width?: number;
  height?: number;
}

export interface PinchStep {
  midX: number;
  midY: number;
  scaleFactor: number;
  dx: number;
  dy: number;
}

const PALM_MIN_CONTACT_PX = 42;
const STYLUS_TOUCH_COOLDOWN_MS = 600;
const NAV_OR_PASSIVE_TOOLS = new Set(["select", "pan", "zoom", "loupe", "textselect"]);

export function trackPointerDown(
  map: Map<number, ActivePointer>,
  p: ActivePointer,
): Map<number, ActivePointer> {
  map.set(p.id, { ...p });
  return map;
}

export function trackPointerMove(
  map: Map<number, ActivePointer>,
  id: number,
  x: number,
  y: number,
): { prev: ActivePointer | null; next: ActivePointer | null } {
  const prev = map.get(id) ?? null;
  if (!prev) return { prev: null, next: null };
  const next: ActivePointer = { ...prev, x, y };
  map.set(id, next);
  return { prev, next };
}

export function trackPointerUp(map: Map<number, ActivePointer>, id: number): boolean {
  return map.delete(id);
}

/**
 * Heuristic palm rejection: touch contacts wider or taller than ~42 CSS px
 * on tablets typically come from the side of a palm resting while sketching.
 */
export function isLikelyPalm(p: {
  pointerType: string;
  width?: number;
  height?: number;
}): boolean {
  if (p.pointerType !== "touch") return false;
  return (p.width ?? 0) > PALM_MIN_CONTACT_PX || (p.height ?? 0) > PALM_MIN_CONTACT_PX;
}

/**
 * When `stylusOnlyDraw` is enabled OR a stylus (`"pen"`) was recently active,
 * single-finger touch gestures pan the drawing rather than accidentally inking.
 */
export function shouldTreatTouchAsPan(
  pointerType: string,
  opts: {
    stylusOnlyDraw: boolean;
    lastPenMs: number;
    nowMs: number;
    activeTool: string;
  },
): boolean {
  if (pointerType !== "touch") return false;
  if (NAV_OR_PASSIVE_TOOLS.has(opts.activeTool)) return false;
  if (opts.stylusOnlyDraw) return true;
  return opts.lastPenMs > 0 && opts.nowMs - opts.lastPenMs <= STYLUS_TOUCH_COOLDOWN_MS;
}

/**
 * Compute midpoint translation (`dx`, `dy`) and pinch zoom multiplier
 * (`scaleFactor`) from two previous & two current pointer positions.
 */
export function computePinchStep(
  prevA: Pick<ActivePointer, "x" | "y">,
  prevB: Pick<ActivePointer, "x" | "y">,
  nextA: Pick<ActivePointer, "x" | "y">,
  nextB: Pick<ActivePointer, "x" | "y">,
): PinchStep | null {
  const prevDx = prevB.x - prevA.x;
  const prevDy = prevB.y - prevA.y;
  const nextDx = nextB.x - nextA.x;
  const nextDy = nextB.y - nextA.y;
  const prevDist = Math.hypot(prevDx, prevDy);
  const nextDist = Math.hypot(nextDx, nextDy);
  if (prevDist < 4 || nextDist < 4) return null;

  const prevMidX = (prevA.x + prevB.x) / 2;
  const prevMidY = (prevA.y + prevB.y) / 2;
  const midX = (nextA.x + nextB.x) / 2;
  const midY = (nextA.y + nextB.y) / 2;

  const rawRatio = nextDist / prevDist;
  const scaleFactor = Math.max(0.5, Math.min(2.0, rawRatio));
  return {
    midX,
    midY,
    scaleFactor,
    dx: midX - prevMidX,
    dy: midY - prevMidY,
  };
}

export interface TapSample {
  at: number;
  x: number;
  y: number;
}

/**
 * Detect whether a quick second touch tap occurred within `maxMs` and `maxDist` CSS px
 * of the previous tap (returns `true` on double-tap).
 */
export function detectDoubleTap(
  prev: TapSample | null,
  nowMs: number,
  x: number,
  y: number,
  maxMs = 320,
  maxDist = 28,
): boolean {
  if (!prev) return false;
  if (nowMs - prev.at > maxMs || nowMs < prev.at) return false;
  return Math.hypot(x - prev.x, y - prev.y) <= maxDist;
}

export type MultiFingerTapAction = "undo" | "redo";

export interface MultiTouchSession {
  maxFingers: number;
  startedAt: number;
  maxDriftPx: number;
  origins: Map<number, { x: number; y: number }>;
}

export function recordMultiTouchStart(
  session: MultiTouchSession,
  id: number,
  x: number,
  y: number,
  activeCount: number,
  nowMs: number,
): void {
  if (activeCount <= 1 && session.origins.size === 0) {
    session.startedAt = nowMs;
    session.maxFingers = 0;
    session.maxDriftPx = 0;
  }
  if (!session.origins.has(id)) {
    session.origins.set(id, { x, y });
  }
  if (activeCount > session.maxFingers) {
    session.maxFingers = activeCount;
  }
}

export function recordMultiTouchMove(
  session: MultiTouchSession,
  id: number,
  x: number,
  y: number,
): void {
  const origin = session.origins.get(id);
  if (!origin) return;
  const drift = Math.hypot(x - origin.x, y - origin.y);
  if (drift > session.maxDriftPx) {
    session.maxDriftPx = drift;
  }
}

/**
 * Resolve a completed touch sequence into a quick multi-finger tap action:
 * 2-finger tap → `"undo"`, 3-finger tap → `"redo"`. Always resets session state.
 */
export function resolveMultiFingerTap(
  session: MultiTouchSession,
  nowMs: number,
  maxMs = 260,
  maxDriftPx = 18,
): MultiFingerTapAction | null {
  const { maxFingers, startedAt, maxDriftPx: drift } = session;
  session.maxFingers = 0;
  session.startedAt = 0;
  session.maxDriftPx = 0;
  session.origins.clear();

  if (maxFingers !== 2 && maxFingers !== 3) return null;
  const elapsed = nowMs - startedAt;
  if (elapsed < 0 || elapsed > maxMs) return null;
  if (drift > maxDriftPx) return null;
  return maxFingers === 2 ? "undo" : "redo";
}

export type FieldDockPosition = "bottom" | "left" | "right";

export function nextFieldDockPosition(cur: FieldDockPosition): FieldDockPosition {
  if (cur === "bottom") return "left";
  if (cur === "left") return "right";
  return "bottom";
}
