// execution/clamp_check.ts — re-homed from ts/clamp_check.ts in V4.10, no logic change.
// Automated toolpath-vs-clamp collision check (V3.15 follow-up,
// filed Nov 25, 2026).
//
// A REPORT, not a refusal: for every move in a job's flattened
// toolpaths it finds the nearest approach of the TOOL BODY to any
// clamp box (the boxes `clampBoxes()` draws in the 3D view), and
// counts how many moves pass within a stated threshold of a
// clamp. Nothing in the report refuses a job or changes a
// toolpath — the visual boxes stay as they are, and this is the
// number that says whether a path runs into one. (The collision
// check at the bottom of this file, v428clampcollision, is the
// verify-time counterpart: a tool-cylinder overlap there fails
// sim verify by name.)
//
// What is measured — the tool BODY, not the tool tip. A move is a
// tool-tip path, but the cutter has a radius: the clearance of a
// move is its tip-path distance to the box MINUS the operation's
// tool radius (from the tool id, the same rule `toolDiameterMm`
// uses; a move whose tool carries no diameter is measured tip to
// box, with `toolRadiusMm: null` saying so). A negative clearance
// means the tool body would enter the box as drawn.
//
// Threshold: CLAMP_CHECK_THRESHOLD_MM = 5.0 mm — the same keep-out
// the guides enforce between clamps and cuts (`mldxf_guides.py`
// `clears()`: a clamp must sit at least keep_out from any cut), so
// a move inside it is closer to a clamp than any cut is allowed
// to be. The guides' rule covers cuts; it does NOT cover rapids
// (or homing travel), which is what this check exists to catch.
//
// Honesty limit, stated wherever the result is shown: the boxes
// are the documented default (bed to stock top — the clamp's true
// height is not recorded), so the check is against the box AS
// DRAWN. A move clearing the box is clear of the clamp's minimum
// column only; a real clamp may stand taller, so the check can
// show a collision below the stock top but can never clear a
// rapid above it.
//
// Geometry: the distance is EXACT, not sampled. A segment's
// distance to an axis-aligned box is 0 when the segment enters
// the box (slab test), else the minimum of the endpoint-to-box
// distances, the segment-to-edge distances (12 edges), and — the
// case the first two miss — the perpendicular distance to a face
// when the segment runs parallel to that face and its projection
// overlaps the face. (A rapid at clearance height running over a
// clamp is exactly that case: without the face term the distance
// reads as the distance to the nearest edge, ~5 mm too far.) Arcs
// are sampled along the TRUE circle (`sampleMove`, 5 deg — the
// same sampling the renderer uses; chord error at r = 21.4 mm is
// ~0.02 mm, negligible against a 5 mm threshold) and each chord
// is checked exactly.
//
// Frame: moves and boxes must be in the SAME frame. The view
// shifts both into the display frame (Z-zero) before calling
// `checkClamps`; the headless check uses the job frame for both.
// The distance is translation-invariant, so either is fine —
// mixing frames is not.
import { sampleMove } from "./moves.ts";
import type { ClampBox, FlatToolpaths, Pt3 } from "./moves.ts";

/** Threshold: a move whose tool-body clearance is under this is
 * "passing within X mm of a clamp" (see the header note). */
export const CLAMP_CHECK_THRESHOLD_MM = 5.0;

/** Arc sampling step, degrees — the renderer's sampling, so the
 * checked path is the drawn path. */
const ARC_SAMPLE_DEG = 5;


type Bounds = { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number };

function boxBounds(box: ClampBox): Bounds {
  return {
    x0: box.xMm - box.wMm / 2, x1: box.xMm + box.wMm / 2,
    y0: box.yMm - box.dMm / 2, y1: box.yMm + box.dMm / 2,
    z0: box.z0Mm, z1: box.z1Mm,
  };
}

const EPS = 1e-12;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function dist(a: Pt3, b: Pt3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Distance from a point to the box (0 inside it). */
export function pointBoxDistance(p: Pt3, box: ClampBox): number {
  const b = boxBounds(box);
  const dx = Math.max(b.x0 - p.x, 0, p.x - b.x1);
  const dy = Math.max(b.y0 - p.y, 0, p.y - b.y1);
  const dz = Math.max(b.z0 - p.z, 0, p.z - b.z1);
  return Math.hypot(dx, dy, dz);
}

function dot(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  return ax * bx + ay * by + az * bz;
}

/** Closest distance between two segments (Ericson, Real-Time
 * Collision Detection §5.1.9). Handles degenerate (zero-length)
 * segments — the first rapid of a job is one. */
export function segmentSegmentDistance(p1: Pt3, q1: Pt3, p2: Pt3, q2: Pt3): number {
  const d1x = q1.x - p1.x, d1y = q1.y - p1.y, d1z = q1.z - p1.z;
  const d2x = q2.x - p2.x, d2y = q2.y - p2.y, d2z = q2.z - p2.z;
  const rx = p1.x - p2.x, ry = p1.y - p2.y, rz = p1.z - p2.z;
  const a = dot(d1x, d1y, d1z, d1x, d1y, d1z);
  const e = dot(d2x, d2y, d2z, d2x, d2y, d2z);
  const f = dot(d2x, d2y, d2z, rx, ry, rz);
  let s: number;
  let t: number;
  if (a <= EPS && e <= EPS) {
    return dist(p1, p2);
  }
  if (a <= EPS) {
    s = 0;
    t = clamp01(f / e);
  } else {
    const c = dot(d1x, d1y, d1z, rx, ry, rz);
    if (e <= EPS) {
      t = 0;
      s = clamp01(-c / a);
    } else {
      const b = dot(d1x, d1y, d1z, d2x, d2y, d2z);
      const denom = a * e - b * b;
      s = denom > EPS ? clamp01((b * f - c * e) / denom) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
      }
    }
  }
  return dist(
    { x: p1.x + d1x * s, y: p1.y + d1y * s, z: p1.z + d1z * s },
    { x: p2.x + d2x * t, y: p2.y + d2y * t, z: p2.z + d2z * t },
  );
}

/** Slab test: does the segment enter the box at all? */
function segmentIntersectsBox(a: Pt3, b: Pt3, bounds: Bounds): boolean {
  let tmin = 0;
  let tmax = 1;
  const axes: [number, number, number, number][] = [
    [a.x, b.x - a.x, bounds.x0, bounds.x1],
    [a.y, b.y - a.y, bounds.y0, bounds.y1],
    [a.z, b.z - a.z, bounds.z0, bounds.z1],
  ];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < EPS) {
      if (o < lo || o > hi) return false;
    } else {
      let t1 = (lo - o) / d;
      let t2 = (hi - o) / d;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return false;
    }
  }
  return true;
}

/** 2D segment vs axis-aligned rectangle (inclusive): true when
 * the segment touches or crosses the rectangle. */
function segHitsRect2D(ax: number, ay: number, bx: number, by: number,
  x0: number, y0: number, x1: number, y1: number): boolean {
  const inside = (x: number, y: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  if (inside(ax, ay) || inside(bx, by)) return true;
  // Orientation test against each rect edge.
  const orient = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const crosses = (x3: number, y3: number, x4: number, y4: number) => {
    const d1 = orient(ax, ay, bx, by, x3, y3);
    const d2 = orient(ax, ay, bx, by, x4, y4);
    const d3 = orient(x3, y3, x4, y4, ax, ay);
    const d4 = orient(x3, y3, x4, y4, bx, by);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
      ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  };
  return crosses(x0, y0, x1, y0) || crosses(x1, y0, x1, y1) ||
    crosses(x1, y1, x0, y1) || crosses(x0, y1, x0, y0);
}

/** Exact distance from a segment to an axis-aligned box. 0 when
 * the segment enters the box. See the header note for why the
 * face-parallel term is needed alongside endpoints and edges. */
export function segmentBoxDistance(a: Pt3, b: Pt3, box: ClampBox): number {
  const bounds = boxBounds(box);
  if (segmentIntersectsBox(a, b, bounds)) return 0;
  let best = Math.min(pointBoxDistance(a, box), pointBoxDistance(b, box));
  // The 12 edges.
  const c: Pt3[] = [
    { x: bounds.x0, y: bounds.y0, z: bounds.z0 },
    { x: bounds.x1, y: bounds.y0, z: bounds.z0 },
    { x: bounds.x1, y: bounds.y1, z: bounds.z0 },
    { x: bounds.x0, y: bounds.y1, z: bounds.z0 },
    { x: bounds.x0, y: bounds.y0, z: bounds.z1 },
    { x: bounds.x1, y: bounds.y0, z: bounds.z1 },
    { x: bounds.x1, y: bounds.y1, z: bounds.z1 },
    { x: bounds.x0, y: bounds.y1, z: bounds.z1 },
  ];
  const edges: [number, number][] = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  for (const [i, j] of edges) {
    best = Math.min(best, segmentSegmentDistance(a, b, c[i], c[j]));
  }
  // Face-parallel term: the segment runs parallel to a face
  // plane and its projection overlaps the face — the closest
  // approach is the perpendicular distance to that face, which
  // no endpoint or edge sees (the segment's endpoints project
  // outside the face while its middle passes over it).
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  if (Math.abs(dx) < EPS) {
    for (const px of [bounds.x0, bounds.x1]) {
      if (segHitsRect2D(a.y, a.z, b.y, b.z, bounds.y0, bounds.z0, bounds.y1, bounds.z1)) {
        best = Math.min(best, Math.abs(a.x - px));
      }
    }
  }
  if (Math.abs(dy) < EPS) {
    for (const py of [bounds.y0, bounds.y1]) {
      if (segHitsRect2D(a.x, a.z, b.x, b.z, bounds.x0, bounds.z0, bounds.x1, bounds.z1)) {
        best = Math.min(best, Math.abs(a.y - py));
      }
    }
  }
  if (Math.abs(dz) < EPS) {
    for (const pz of [bounds.z0, bounds.z1]) {
      if (segHitsRect2D(a.x, a.y, b.x, b.y, bounds.x0, bounds.y0, bounds.x1, bounds.y1)) {
        best = Math.min(best, Math.abs(a.z - pz));
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------- check

export type ClampApproach = {
  /** 0-based move index (the UI shows moveIndex + 1). */
  moveIndex: number;
  type: "rapid" | "feed" | "arc";
  operation: string;
  /** The clamp the move comes nearest to. */
  clampId: string;
  /** Tool-tip path distance to the box, mm. */
  tipDistanceMm: number;
  /** Tool radius subtracted, mm; null when the operation's tool
   * id carries no diameter (then the clearance is the tip
   * distance — the check says so rather than guessing). */
  toolRadiusMm: number | null;
  /** Tool-body clearance, mm: tip distance minus tool radius.
   * Negative means the tool body would enter the box as drawn. */
  clearanceMm: number;
};

export type ClampCheckSummary = {
  thresholdMm: number;
  totalMoves: number;
  clampsChecked: number;
  /** Moves whose tool-body clearance is under the threshold. */
  movesWithin: number;
  /** Smallest clearance over all moves (null with no moves or
   * no clamps). */
  minClearanceMm: number | null;
  /** The move that sets the minimum (null with no moves or no
   * clamps). */
  closest: ClampApproach | null;
  /** Nearest approach per move, in cut order. */
  perMove: ClampApproach[];
};

/** Nearest approach of every move's tool body to any clamp box.
 * Moves and boxes must be in the same frame (the view passes
 * display-frame moves and display-frame boxes; the headless
 * check passes job-frame both). Pure: no DOM, no three.js. */
export function checkClamps(
  flat: FlatToolpaths,
  boxes: ClampBox[],
  thresholdMm: number = CLAMP_CHECK_THRESHOLD_MM,
): ClampCheckSummary {
  const totalMoves = flat.moves.length;
  if (boxes.length === 0 || totalMoves === 0) {
    return {
      thresholdMm, totalMoves, clampsChecked: boxes.length,
      movesWithin: 0, minClearanceMm: null, closest: null, perMove: [],
    };
  }
  const perMove: ClampApproach[] = [];
  let movesWithin = 0;
  let closest: ClampApproach | null = null;
  for (const move of flat.moves) {
    const op = flat.operations[move.opIndex];
    const radius = op && op.toolDiaMm != null ? op.toolDiaMm / 2 : null;
    // Arcs are sampled along the true circle; a straight move is
    // one segment. sampleMove always returns >= 2 points.
    const pts = sampleMove(move, ARC_SAMPLE_DEG);
    let best: { clampId: string; tipDistanceMm: number } | null = null;
    for (let i = 0; i + 1 < pts.length && !(best && best.tipDistanceMm <= 0); i++) {
      for (const box of boxes) {
        const d = segmentBoxDistance(pts[i], pts[i + 1], box);
        if (!best || d < best.tipDistanceMm) best = { clampId: box.id, tipDistanceMm: d };
        if (best.tipDistanceMm <= 0) break;
      }
    }
    // best is set: sampleMove returns >= 2 points and boxes is
    // non-empty, so the loop body runs at least once.
    const tip = best!.tipDistanceMm;
    const clearance = tip - (radius ?? 0);
    const rec: ClampApproach = {
      moveIndex: move.index,
      type: move.t,
      operation: op ? op.operation : "?",
      clampId: best!.clampId,
      tipDistanceMm: tip,
      toolRadiusMm: radius,
      clearanceMm: clearance,
    };
    perMove.push(rec);
    if (clearance < thresholdMm) movesWithin++;
    if (!closest || clearance < closest.clearanceMm) closest = rec;
  }
  return {
    thresholdMm, totalMoves, clampsChecked: boxes.length,
    movesWithin, minClearanceMm: closest ? closest.clearanceMm : null,
    closest, perMove,
  };
}

// ---------------------------------------------------------------- collision
//
// The verify-time collision check (v428clampcollision, COa):
// unlike the report above, a collision here FAILS sim verify by
// name (`clamp_collision`). The model is the tool CYLINDER, not
// the capsule the report measures: the cutter occupies radius
// toolDia/2 around the tip axis from the tip UPWARD, so it
// overlaps the clamp box (bed to stock top, the minimum column
// — see clampBoxes) exactly when the tip is at or below the box
// top AND the tip axis's XY distance to the footprint rect is
// under the tool radius. A rapid whose tip passes over the box
// — even by less than a tool radius — does NOT collide (the
// capsule report flags it as close; the cylinder is what would
// actually hit), and a plunge beside the box whose tip never
// enters it DOES collide when the cylinder side overlaps. The
// guides clear clamp rects against cut loops, not the flown
// toolpath (pocket interiors and profile lead-ins are not loop
// distance), which is the gap this check closes.
//
// Clearance is XY segment-to-rect distance minus tool radius,
// over the portion of each move with tip z <= box top (segments
// crossing the top plane are clipped at the crossing). Arcs are
// sampled on the true circle with sagitta <= 0.005 mm and the
// sagitta bound is subtracted, so a reported clearance never
// overstates the true arc's by more than floating-point noise;
// the price is a graze within 0.005 mm reading as a collision —
// conservative in the safe direction, and stated. Collision is
// clearance < -1e-9 (the epsilon is floating-point noise on an
// exact graze): a graze (0) is contact without overlap and
// passes, with minClearanceMm reporting the 0. A
// tool with no known diameter is measured tip-to-rect (radius
// 0, toolDiaMm null saying so) — a tip inside the footprint at
// cutting height still collides. V-bits use their full diameter
// (the cone's widest) — conservative near the tip, stated.

/** Arc chord sagitta bound for the collision check, mm. */
const COLLISION_SAGITTA_MM = 0.005;
/** Collisions listed in the summary; the count is total. */
export const CLAMP_COLLISION_LIST_CAP = 20;

export type ClampCollision = {
  clampId: string;
  /** Index into the job's clamp list (ids repeat across a job —
   * every bench clamp is "test-tt-clamp" — so the index and
   * centre are what identify the physical clamp). */
  clampIndex: number;
  clampXMm: number;
  clampYMm: number;
  /** Sheet the clamp sits on (multi-sheet jobs), else null. */
  clampSheet: number | null;
  /** 0-based move index (the UI shows moveIndex + 1). */
  moveIndex: number;
  type: "rapid" | "feed" | "arc";
  operation: string;
  layer: string;
  toolId: string;
  toolDiaMm: number | null;
  /** Cylinder clearance, mm — negative is the overlap depth. */
  clearanceMm: number;
};

export type ClampCollisionSummary = {
  verdict: "pass" | "fail";
  clampsChecked: number;
  movesChecked: number;
  /** Move/clamp overlaps (a move through two clamps counts twice). */
  collisionCount: number;
  /** First collisions in move order, capped at
   * CLAMP_COLLISION_LIST_CAP; collisionCount is the total. */
  collisions: ClampCollision[];
  /** Smallest cylinder clearance over all moves at or below a
   * clamp top (null with no clamps, no moves, or no move ever
   * at/below a clamp top). */
  minClearanceMm: number | null;
};

/** Exact XY distance from a segment to an axis-aligned rect
 * (0 when the segment touches or crosses it). */
function segmentRectDistance2D(
  a: Pt3, b: Pt3, x0: number, y0: number, x1: number, y1: number,
): number {
  if (segHitsRect2D(a.x, a.y, b.x, b.y, x0, y0, x1, y1)) return 0;
  const corners: Pt3[] = [
    { x: x0, y: y0, z: 0 }, { x: x1, y: y0, z: 0 },
    { x: x1, y: y1, z: 0 }, { x: x0, y: y1, z: 0 },
  ];
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const d = segmentSegmentDistance(
      { x: a.x, y: a.y, z: 0 }, { x: b.x, y: b.y, z: 0 },
      corners[i]!, corners[(i + 1) % 4]!,
    );
    if (d < best) best = d;
  }
  return best;
}

/** Does the segment pass through the rect INTERIOR (open rect)?
 * The tip-inside collision case for a tool with no known
 * diameter: clearance reads 0 there, same as an exact graze,
 * but the tip itself is inside the clamp footprint. A segment
 * along the edge is a graze, not interior. */
function segmentHitsOpenRect2D(
  a: Pt3, b: Pt3, x0: number, y0: number, x1: number, y1: number,
): boolean {
  let tLo = 0;
  let tHi = 1;
  const axes: [number, number, number, number][] = [
    [a.x, b.x - a.x, x0, x1],
    [a.y, b.y - a.y, y0, y1],
  ];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < EPS) {
      if (o <= lo || o >= hi) return false;
    } else {
      let t1 = (lo - o) / d;
      let t2 = (hi - o) / d;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      // Open interval (t1, t2) on this axis.
      if (t1 >= tHi || t2 <= tLo) return false;
      tLo = Math.max(tLo, t1);
      tHi = Math.min(tHi, t2);
    }
  }
  return tLo < tHi;
}

/** Clip a segment to the portion with z <= zTop; null when the
 * whole segment is above it. */
function clipBelowTop(a: Pt3, b: Pt3, zTop: number): [Pt3, Pt3] | null {
  const aBelow = a.z <= zTop;
  const bBelow = b.z <= zTop;
  if (!aBelow && !bBelow) return null;
  if (aBelow && bBelow) return [a, b];
  const t = (zTop - a.z) / (b.z - a.z);
  const cross: Pt3 = {
    x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), z: zTop,
  };
  return aBelow ? [a, cross] : [cross, b];
}

/** Tool-cylinder vs clamp-box collision check over a job's
 * flattened toolpaths. `toolDiaMm` resolves a tool id to its
 * diameter when the operation's id carries none (sim verify
 * passes the resolved tool profiles); absent, the id's embedded
 * diameter is used, else tip-to-rect. `opSheet` resolves a
 * layer to its sheet on multi-sheet jobs (coordinates are
 * per-sheet; cross-sheet pairs never collide). Pure, same
 * frame rule as checkClamps. */
export function checkClampCollisions(
  flat: FlatToolpaths,
  boxes: ClampBox[],
  toolDiaMm?: (toolId: string) => number | null,
  opSheet?: (layer: string) => number | null,
  boxesForLayer?: (layer: string) => ClampBox[] | null,
): ClampCollisionSummary {
  const collisions: ClampCollision[] = [];
  let collisionCount = 0;
  let minClearance: number | null = null;
  if (boxes.length === 0 || flat.moves.length === 0) {
    return {
      verdict: "pass", clampsChecked: boxes.length,
      movesChecked: flat.moves.length, collisionCount: 0,
      collisions, minClearanceMm: null,
    };
  }
  const toRects = (list: ClampBox[]) =>
    list.map((box) => ({
      box,
      x0: box.xMm - box.wMm / 2, x1: box.xMm + box.wMm / 2,
      y0: box.yMm - box.dMm / 2, y1: box.yMm + box.dMm / 2,
    }));
  const rects = toRects(boxes);
  // Per-layer boxes (v428sidebtoolpaths): side-B moves check
  // against the mirrored clamp positions (the operator
  // re-clamps mirrored after the flip), side-A moves
  // against the placed clamps. Cached by layer.
  const rectCache = new Map<string, ReturnType<typeof toRects>>();
  const rectsFor = (layer: string | undefined) => {
    if (!boxesForLayer || layer === undefined) return rects;
    let cached = rectCache.get(layer);
    if (!cached) {
      const list = boxesForLayer(layer);
      cached = list ? toRects(list) : rects;
      rectCache.set(layer, cached);
    }
    return cached;
  };
  for (const move of flat.moves) {
    const op = flat.operations[move.opIndex];
    const dia = (op && toolDiaMm ? toolDiaMm(op.toolId) : null) ?? op?.toolDiaMm ?? null;
    const radius = dia != null ? dia / 2 : 0;
    // Arc sampling: sagitta-bounded step (never coarser than the
    // report's 5 deg), sagitta bound subtracted from clearance.
    let stepDeg = ARC_SAMPLE_DEG;
    let sagitta = 0;
    if (move.t === "arc" && move.radius != null && move.radius > COLLISION_SAGITTA_MM) {
      const half = Math.acos(1 - COLLISION_SAGITTA_MM / move.radius);
      stepDeg = Math.min(ARC_SAMPLE_DEG, (half * 2 * 180) / Math.PI);
      sagitta = COLLISION_SAGITTA_MM;
    }
    const moveSheet = op && opSheet ? opSheet(op.layer) : null;
    const moveRects = rectsFor(op?.layer);
    const moveBoxes = moveRects.map((r) => r.box);
    const pts = sampleMove(move, stepDeg);
    // Worst (smallest) clearance per clamp for this move, plus
    // whether the tip axis entered the footprint interior (the
    // unknown-diameter collision, clearance 0 like a graze).
    const worst = new Map<number, { clearance: number; inside: boolean }>();
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      for (let ci = 0; ci < moveRects.length; ci++) {
        const r = moveRects[ci]!;
        // Multi-sheet: coordinates are per-sheet, so a clamp
        // only collides with its own sheet's moves. Unknown on
        // either side pairs (single-sheet jobs are untagged).
        if (r.box.sheet != null && moveSheet != null && r.box.sheet !== moveSheet) {
          continue;
        }
        const clipped = clipBelowTop(a, b, r.box.z1Mm);
        if (!clipped) continue;
        const [ca, cb] = clipped;
        const clearance =
          segmentRectDistance2D(ca, cb, r.x0, r.y0, r.x1, r.y1) - radius - sagitta;
        if (minClearance === null || clearance < minClearance) {
          minClearance = clearance;
        }
        const inside = segmentHitsOpenRect2D(ca, cb, r.x0, r.y0, r.x1, r.y1);
        const prev = worst.get(ci);
        if (prev === undefined) {
          worst.set(ci, { clearance, inside });
        } else {
          if (clearance < prev.clearance) prev.clearance = clearance;
          if (inside) prev.inside = true;
        }
      }
    }
    for (const [ci, { clearance, inside }] of worst) {
      if (clearance >= -1e-9 && !inside) continue;
      collisionCount++;
      if (collisions.length < CLAMP_COLLISION_LIST_CAP) {
        const box = moveBoxes[ci]!;
        collisions.push({
          clampId: box.id,
          clampIndex: ci,
          clampXMm: box.xMm,
          clampYMm: box.yMm,
          clampSheet: box.sheet ?? null,
          moveIndex: move.index,
          type: move.t,
          operation: op ? op.operation : "?",
          layer: op ? op.layer : "?",
          toolId: op ? op.toolId : "?",
          toolDiaMm: dia,
          clearanceMm: clearance,
        });
      }
    }
  }
  return {
    verdict: collisionCount > 0 ? "fail" : "pass",
    clampsChecked: boxes.length,
    movesChecked: flat.moves.length,
    collisionCount,
    collisions,
    minClearanceMm: minClearance,
  };
}

// ---------------------------------------------------------------- holder
//
// The holder/shank collision check (v428holdercollision,
// COb): the tool cylinder above is the cutter; the holder
// is the larger-diameter body above the flute — collet nut
// or chuck — whose strike on a clamp or the stock top is
// the classic first-live-cut failure the tool check cannot
// see (the cutter clears, the holder does not). Model: a
// cylinder of radius holder dia/2 whose bottom face rides
// at tip_z + holder length (the exposed stickout recorded
// per tool in the crib/config/plan), extending upward. It
// overlaps a clamp box (bed to stock top, the minimum
// column) exactly when the bottom face is below the box
// top AND the axis XY distance to the footprint rect is
// under the holder radius; likewise the stock top over
// the stock footprint (conservative: against the stock
// top plane, not the remaining material — a wide cleared
// pocket the holder could descend into still reads as a
// stock collision when the stickout is shorter than the
// cut depth; record a longer stickout if that is the real
// setup). Clearance is signed and always reported when a
// holder is known: XY gap (segment-to-rect minus radius,
// over the portion with the bottom face at/below the box
// top, arc sagitta subtracted as in the tool check) when
// the holder reaches the box's height, else the vertical
// gap of the bottom face above the box top (combined
// Euclidean with the XY gap when both separate — a lower
// bound, conservative). Collision is clearance < -1e-9;
// a graze (0) passes and reports 0. A tool with no holder
// data is named in toolsWithoutHolder and not checked —
// dims are never invented here (the plan stamps labelled
// defaults; a pre-slice stored job simply has none).

export type HolderDimsLike = { dia_mm: number; length_mm: number };

export type HolderStockRect = {
  x0Mm: number; y0Mm: number; x1Mm: number; y1Mm: number; topMm: number;
};

export type HolderCollision = {
  target: "clamp" | "stock_top";
  clampId: string | null;
  clampIndex: number | null;
  clampXMm: number | null;
  clampYMm: number | null;
  clampSheet: number | null;
  moveIndex: number;
  type: "rapid" | "feed" | "arc";
  operation: string;
  layer: string;
  toolId: string;
  holderDiaMm: number;
  holderLengthMm: number;
  clearanceMm: number;
};

export type HolderCollisionSummary = {
  verdict: "pass" | "fail";
  clampsChecked: number;
  movesChecked: number;
  toolsChecked: number;
  toolsWithoutHolder: string[];
  collisionCount: number;
  clampCollisionCount: number;
  stockCollisionCount: number;
  collisions: HolderCollision[];
  minClearanceMm: number | null;
  minClampClearanceMm: number | null;
  minStockClearanceMm: number | null;
};

/** Signed holder clearance of one chord against one rect
 * top: see the model note above. `tipTopZ` is the tip z at
 * which the holder bottom face reaches the box top. */
function holderChordClearance(
  a: Pt3, b: Pt3,
  x0: number, y0: number, x1: number, y1: number,
  boxTop: number, radius: number, lengthMm: number, sagitta: number,
): number {
  const clipped = clipBelowTop(a, b, boxTop - lengthMm);
  if (clipped) {
    const [ca, cb] = clipped;
    return segmentRectDistance2D(ca, cb, x0, y0, x1, y1) - radius - sagitta;
  }
  // Holder bottom face stays above the box top on this
  // chord: vertical gap, combined with the XY gap when the
  // cylinder also misses sideways.
  const dz = Math.min(a.z, b.z) + lengthMm - boxTop;
  const g = segmentRectDistance2D(a, b, x0, y0, x1, y1) - radius - sagitta;
  return g > 0 ? Math.hypot(g, dz) : dz;
}

/** Holder-cylinder vs clamp boxes + stock top over a job's
 * flattened toolpaths. `holderForTool` resolves a tool id
 * to its recorded holder dims (null = no data, named and
 * unchecked). Sheet/box resolution mirrors
 * checkClampCollisions. Pure, same frame rule. */
export function checkHolderCollisions(
  flat: FlatToolpaths,
  boxes: ClampBox[],
  holderForTool: (toolId: string) => HolderDimsLike | null,
  opts?: {
    stock?: HolderStockRect | null;
    opSheet?: (layer: string) => number | null;
    boxesForLayer?: (layer: string) => ClampBox[] | null;
  },
): HolderCollisionSummary {
  // Clamp hits list before stock hits (the cap must never
  // crowd out the named clamp the operator moves).
  const clampCollisions: HolderCollision[] = [];
  const stockCollisions: HolderCollision[] = [];
  let clampCollisionCount = 0;
  let stockCollisionCount = 0;
  let minClamp: number | null = null;
  let minStock: number | null = null;
  const toolsChecked = new Set<string>();
  const toolsWithout = new Set<string>();
  const stock = opts?.stock ?? null;
  const toRects = (list: ClampBox[]) =>
    list.map((box) => ({
      box,
      x0: box.xMm - box.wMm / 2, x1: box.xMm + box.wMm / 2,
      y0: box.yMm - box.dMm / 2, y1: box.yMm + box.dMm / 2,
    }));
  const rects = toRects(boxes);
  const rectCache = new Map<string, ReturnType<typeof toRects>>();
  const rectsFor = (layer: string | undefined) => {
    if (!opts?.boxesForLayer || layer === undefined) return rects;
    let cached = rectCache.get(layer);
    if (!cached) {
      const list = opts.boxesForLayer(layer);
      cached = list ? toRects(list) : rects;
      rectCache.set(layer, cached);
    }
    return cached;
  };
  for (const move of flat.moves) {
    const op = flat.operations[move.opIndex];
    const toolId = op ? op.toolId : "?";
    const holder = op ? holderForTool(toolId) : null;
    if (!holder || !(holder.dia_mm > 0) || !(holder.length_mm > 0)) {
      if (op) toolsWithout.add(toolId);
      continue;
    }
    toolsChecked.add(toolId);
    const radius = holder.dia_mm / 2;
    let stepDeg = ARC_SAMPLE_DEG;
    let sagitta = 0;
    if (move.t === "arc" && move.radius != null && move.radius > COLLISION_SAGITTA_MM) {
      const half = Math.acos(1 - COLLISION_SAGITTA_MM / move.radius);
      stepDeg = Math.min(ARC_SAMPLE_DEG, (half * 2 * 180) / Math.PI);
      sagitta = COLLISION_SAGITTA_MM;
    }
    const moveSheet = op && opts?.opSheet ? opts.opSheet(op.layer) : null;
    const moveRects = rectsFor(op?.layer);
    const pts = sampleMove(move, stepDeg);
    // Worst clearance per clamp for this move, plus stock.
    const worstClamp = new Map<number, number>();
    let worstStock: number | null = null;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      for (let ci = 0; ci < moveRects.length; ci++) {
        const r = moveRects[ci]!;
        if (r.box.sheet != null && moveSheet != null && r.box.sheet !== moveSheet) {
          continue;
        }
        const clearance = holderChordClearance(
          a, b, r.x0, r.y0, r.x1, r.y1,
          r.box.z1Mm, radius, holder.length_mm, sagitta,
        );
        if (minClamp === null || clearance < minClamp) minClamp = clearance;
        const prev = worstClamp.get(ci);
        if (prev === undefined || clearance < prev) worstClamp.set(ci, clearance);
      }
      if (stock) {
        const clearance = holderChordClearance(
          a, b, stock.x0Mm, stock.y0Mm, stock.x1Mm, stock.y1Mm,
          stock.topMm, radius, holder.length_mm, sagitta,
        );
        if (minStock === null || clearance < minStock) minStock = clearance;
        if (worstStock === null || clearance < worstStock) worstStock = clearance;
      }
    }
    for (const [ci, clearance] of worstClamp) {
      if (clearance >= -1e-9) continue;
      clampCollisionCount++;
      if (clampCollisions.length < CLAMP_COLLISION_LIST_CAP) {
        const box = moveRects[ci]!.box;
        clampCollisions.push({
          target: "clamp",
          clampId: box.id,
          clampIndex: ci,
          clampXMm: box.xMm,
          clampYMm: box.yMm,
          clampSheet: box.sheet ?? null,
          moveIndex: move.index,
          type: move.t,
          operation: op ? op.operation : "?",
          layer: op ? op.layer : "?",
          toolId,
          holderDiaMm: holder.dia_mm,
          holderLengthMm: holder.length_mm,
          clearanceMm: clearance,
        });
      }
    }
    if (worstStock !== null && worstStock < -1e-9) {
      stockCollisionCount++;
      if (stockCollisions.length < CLAMP_COLLISION_LIST_CAP) {
        stockCollisions.push({
          target: "stock_top",
          clampId: null,
          clampIndex: null,
          clampXMm: null,
          clampYMm: null,
          clampSheet: null,
          moveIndex: move.index,
          type: move.t,
          operation: op ? op.operation : "?",
          layer: op ? op.layer : "?",
          toolId,
          holderDiaMm: holder.dia_mm,
          holderLengthMm: holder.length_mm,
          clearanceMm: worstStock,
        });
      }
    }
  }
  const collisionCount = clampCollisionCount + stockCollisionCount;
  const mins = [minClamp, minStock].filter((v): v is number => v !== null);
  return {
    verdict: collisionCount > 0 ? "fail" : "pass",
    clampsChecked: boxes.length,
    movesChecked: flat.moves.length,
    toolsChecked: toolsChecked.size,
    toolsWithoutHolder: [...toolsWithout].sort(),
    collisionCount,
    clampCollisionCount,
    stockCollisionCount,
    collisions: [...clampCollisions, ...stockCollisions]
      .slice(0, CLAMP_COLLISION_LIST_CAP),
    minClearanceMm: mins.length ? Math.min(...mins) : null,
    minClampClearanceMm: minClamp,
    minStockClearanceMm: minStock,
  };
}

const fmt1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1);

/** The one-line summary the view shows (move numbers are
 * 1-based, matching the timeline's "Move N/M"). */
export function formatClampCheck(s: ClampCheckSummary): string {
  if (!s.closest || s.minClearanceMm == null) {
    return "No moves to check against the clamps.";
  }
  const at = `closest ${fmt1(s.minClearanceMm)} mm at move ${s.closest.moveIndex + 1} (${s.closest.type}, ${s.closest.clampId})`;
  const hit = s.minClearanceMm < 0
    ? ` — the tool body would enter the box as drawn by ${fmt1(-s.minClearanceMm)} mm`
    : "";
  if (s.movesWithin > 0) {
    return `${s.movesWithin} move${s.movesWithin === 1 ? " passes" : "s pass"} within ${fmt1(s.thresholdMm)} mm of a clamp; ${at}${hit}`;
  }
  return `No move passes within ${fmt1(s.thresholdMm)} mm of a clamp; ${at}${hit}`;
}
