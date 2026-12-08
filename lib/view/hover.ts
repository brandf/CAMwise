// view/hover.ts — V4.26: the 3D-view hover readout picker.
//
// Pure, no DOM (the progplay.ts pattern): entry.ts owns the
// canvas, the pointer events, and the readout element; this
// module owns the hit test and the readout's words. The cursor
// ray comes from three.js (Raycaster.setFromCamera in entry.ts);
// the hit test is ray-vs-sampled-segment over the flat moves —
// sampled with sampleMove at the same 5 deg the toolpath lines
// are drawn with, so what the cursor touches is what is drawn,
// arcs included — plus ray-vs-AABB for the clamp boxes, which
// are solid: a clamp the ray enters in front of the best move
// hit occludes it and is what the readout names.
//
// Coordinates are the DISPLAY frame (entry.ts shifts flat.moves
// by zShift at mount; clamp boxes arrive job-frame and are
// shifted here by the same zShiftMm), so the readout's Z is the
// Z the user sees (stock top = 0 under top-zero).

import { sampleMove } from "../execution/index.ts";
import type { ClampBox, FlatToolpaths } from "../execution/index.ts";

export type HoverPoint = { x: number; y: number; z: number };

export type HoverRay = {
  origin: HoverPoint;
  /** Need not be normalised; pickHover normalises it. */
  direction: HoverPoint;
};

export type HoverHit =
  | {
      kind: "move";
      moveIndex: number;
      opIndex: number;
      operation: string;
      layer: string;
      toolId: string;
      toolDiaMm: number | null;
      moveType: "rapid" | "feed" | "arc";
      /** Closest point on the move to the cursor ray. */
      point: HoverPoint;
      /** Perpendicular distance ray -> move, mm. */
      distanceMm: number;
      /** Distance along the ray to the closest point, mm. */
      rayDistanceMm: number;
    }
  | {
      kind: "clamp";
      clampId: string;
      /** Where the ray enters the clamp box. */
      point: HoverPoint;
      distanceMm: 0;
      rayDistanceMm: number;
    };

export interface HoverIndex {
  /** Sampled segments indexed (arcs count per 5 deg sample). */
  readonly segmentCount: number;
  readonly flat: FlatToolpaths;
  /** Segment endpoints, 6 numbers per segment (ax,ay,az,bx,by,bz). */
  readonly segments: Float64Array;
  /** Flat-move index per segment. */
  readonly segmentMove: Int32Array;
  /** Clamp boxes as display-frame AABBs. */
  readonly clamps: { id: string; min: HoverPoint; max: HoverPoint }[];
}

/** Index the flat moves (sampled) + clamp boxes for picking.
 * Built once at scene build; the job does not change under the
 * view, so the index never goes stale. */
export function createHoverIndex(
  flat: FlatToolpaths,
  clamps: ClampBox[] = [],
  zShiftMm = 0,
): HoverIndex {
  const coords: number[] = [];
  const segMove: number[] = [];
  flat.moves.forEach((m, movePos) => {
    const pts = sampleMove(m, 5);
    for (let i = 0; i + 1 < pts.length; i++) {
      coords.push(pts[i].x, pts[i].y, pts[i].z, pts[i + 1].x, pts[i + 1].y, pts[i + 1].z);
      segMove.push(movePos);
    }
  });
  return {
    segmentCount: segMove.length,
    flat,
    segments: Float64Array.from(coords),
    segmentMove: Int32Array.from(segMove),
    clamps: clamps.map((c) => ({
      id: c.id,
      min: { x: c.xMm - c.wMm / 2, y: c.yMm - c.dMm / 2, z: c.z0Mm + zShiftMm },
      max: { x: c.xMm + c.wMm / 2, y: c.yMm + c.dMm / 2, z: c.z1Mm + zShiftMm },
    })),
  };
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Closest points between a ray (origin o, unit direction d,
 * parameter t >= 0) and a segment a->b (parameter s in [0,1]).
 * Returns t, s, and the squared distance. Alternating clamps on
 * the convex two-parameter problem converge in a few rounds;
 * three rounds is exact for every non-degenerate case and the
 * degenerate ones (parallel, zero-length) settle immediately. */
function raySegmentClosest(
  o: HoverPoint, d: HoverPoint,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): { t: number; s: number; distSq: number } {
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const c = ux * ux + uy * uy + uz * uz;
  let s = 0;
  let t = 0;
  for (let round = 0; round < 3; round++) {
    // Closest ray parameter to the current segment point.
    t = Math.max(0, d.x * (ax + s * ux - o.x) + d.y * (ay + s * uy - o.y) + d.z * (az + s * uz - o.z));
    // Closest segment parameter to the current ray point.
    s = c > 0
      ? clamp01((ux * (o.x + t * d.x - ax) + uy * (o.y + t * d.y - ay) + uz * (o.z + t * d.z - az)) / c)
      : 0;
  }
  t = Math.max(0, d.x * (ax + s * ux - o.x) + d.y * (ay + s * uy - o.y) + d.z * (az + s * uz - o.z));
  const dx = o.x + t * d.x - (ax + s * ux);
  const dy = o.y + t * d.y - (ay + s * uy);
  const dz = o.z + t * d.z - (az + s * uz);
  return { t, s, distSq: dx * dx + dy * dy + dz * dz };
}

/** Ray vs AABB (slab test). Returns the entry distance along
 * the ray, or null on a miss / box entirely behind the ray. A
 * ray starting inside the box enters at 0. */
function rayBoxEntry(
  o: HoverPoint, d: HoverPoint,
  min: HoverPoint, max: HoverPoint,
): number | null {
  let tMin = 0;
  let tMax = Infinity;
  const axes = [
    [o.x, d.x, min.x, max.x],
    [o.y, d.y, min.y, max.y],
    [o.z, d.z, min.z, max.z],
  ] as const;
  for (const [oo, dd, lo, hi] of axes) {
    if (Math.abs(dd) < 1e-12) {
      if (oo < lo || oo > hi) return null;
      continue;
    }
    let t1 = (lo - oo) / dd;
    let t2 = (hi - oo) / dd;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }
  return tMin;
}

/** The feature under the cursor ray, or null when no move is
 * within maxDistanceMm of the ray and no clamp box is entered.
 * Among move hits the closest to the ray wins (then frontmost);
 * a clamp entered in front of that hit occludes it. */
export function pickHover(
  index: HoverIndex,
  ray: HoverRay,
  maxDistanceMm: number,
): HoverHit | null {
  if (!Number.isFinite(maxDistanceMm) || maxDistanceMm < 0) return null;
  const len = Math.hypot(ray.direction.x, ray.direction.y, ray.direction.z);
  if (!Number.isFinite(len) || len === 0) return null;
  const o = ray.origin;
  const d = {
    x: ray.direction.x / len,
    y: ray.direction.y / len,
    z: ray.direction.z / len,
  };
  const maxSq = maxDistanceMm * maxDistanceMm;

  // Best move: smallest perpendicular distance, then frontmost.
  let bestMove: Extract<HoverHit, { kind: "move" }> | null = null;
  const seg = index.segments;
  for (let i = 0; i < index.segmentCount; i++) {
    const k = i * 6;
    const { t, s, distSq } = raySegmentClosest(
      o, d, seg[k], seg[k + 1], seg[k + 2], seg[k + 3], seg[k + 4], seg[k + 5],
    );
    if (distSq > maxSq) continue;
    const distanceMm = Math.sqrt(distSq);
    if (
      bestMove &&
      (distanceMm > bestMove.distanceMm + 1e-9 ||
        (Math.abs(distanceMm - bestMove.distanceMm) <= 1e-9 && t >= bestMove.rayDistanceMm))
    ) {
      continue;
    }
    const move = index.flat.moves[index.segmentMove[i]];
    const op = index.flat.operations[move.opIndex];
    bestMove = {
      kind: "move",
      moveIndex: move.index,
      opIndex: move.opIndex,
      operation: op?.operation ?? "",
      layer: op?.layer ?? "",
      toolId: op?.toolId ?? "",
      toolDiaMm: op?.toolDiaMm ?? null,
      moveType: move.t,
      point: {
        x: seg[k] + s * (seg[k + 3] - seg[k]),
        y: seg[k + 1] + s * (seg[k + 4] - seg[k + 1]),
        z: seg[k + 2] + s * (seg[k + 5] - seg[k + 2]),
      },
      distanceMm,
      rayDistanceMm: t,
    };
  }

  // Frontmost clamp the ray enters; it occludes a move behind it.
  let bestClamp: Extract<HoverHit, { kind: "clamp" }> | null = null;
  for (const c of index.clamps) {
    const t = rayBoxEntry(o, d, c.min, c.max);
    if (t === null) continue;
    if (bestClamp && t >= bestClamp.rayDistanceMm) continue;
    bestClamp = {
      kind: "clamp",
      clampId: c.id,
      point: { x: o.x + t * d.x, y: o.y + t * d.y, z: o.z + t * d.z },
      distanceMm: 0,
      rayDistanceMm: t,
    };
  }

  if (bestClamp && (!bestMove || bestMove.rayDistanceMm >= bestClamp.rayDistanceMm)) {
    return bestClamp;
  }
  return bestMove;
}

/** One coordinate, 1 dp, never "-0.0". */
function fmtCoord(v: number): string {
  const r = Math.round(v * 10) / 10;
  return (r === 0 ? 0 : r).toFixed(1);
}

function fmtPoint(p: HoverPoint): string {
  return `X ${fmtCoord(p.x)} · Y ${fmtCoord(p.y)} · Z ${fmtCoord(p.z)} mm`;
}

/** The readout line for a hit (or the hover hint for null). */
export function formatHoverReadout(hit: HoverHit | null): string {
  if (!hit) return "Hover a toolpath or clamp for its position.";
  if (hit.kind === "clamp") {
    return `Clamp ${hit.clampId} · ${fmtPoint(hit.point)}`;
  }
  const cap = hit.operation
    ? hit.operation.charAt(0).toUpperCase() + hit.operation.slice(1).toLowerCase()
    : "Move";
  const tool = hit.toolId ? ` · ${hit.toolId}` : "";
  const layer = hit.layer ? ` · ${hit.layer}` : "";
  return `${cap}${tool}${layer} · move ${hit.moveIndex + 1} (${hit.moveType}) · ${fmtPoint(hit.point)}`;
}
