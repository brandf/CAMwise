// execution/sim_loop_index.ts — v426simverifyindex.
//
// Byte-identical acceleration for the sim verifiers' loop
// queries (sim_verify fillVCarve / pocket+vcarve probe
// lattices / isBoundary, sim_validate vcarve loMap). Every
// distance use at those sites is threshold-only (<= inset,
// < boundaryTol) or capped (vcarveFloorMm saturates at
// clearance >= dia/2), and every point-in-loop use is
// boolean-only over rows of lattice/column points. So:
//
// - simLoopIndex/simPolyIndex: keep-all uniform grid over
//   segment AABBs expanded by the query radius. capped()
//   returns min(exact min, cap), within() the threshold
//   boolean; exact per-candidate distance is the base
//   distToLoopExact (single-seg loop) / distToSeg — no
//   reimplemented segment distance. Completeness: a seg
//   within radius of p has p inside its AABB expanded by
//   radius, so p's cell was inserted (or the seg is on the
//   big list, scanned every query). Only dense, finite,
//   magnitude-capped inputs are indexed; anything else
//   returns null and the caller runs the exact base scan
//   on live data (hostile NaN/inf/empty/small verbatim,
//   including NaN-poison behaviour). Indexes are built per
//   call from live arrays — no cross-call cache, so
//   mutation between calls is honoured as in base.
// - loopRowCrossings/polyRowCrossings: the base
//   pointInLoop/pointInPolygon toggle arithmetic per edge,
//   once per row; insideCrossings(xs, x) is the parity of
//   crossings > x, which is exactly the base toggle count
//   (toggle iff x < xint; a NaN xint never toggles and is
//   excluded).

import { distToLoopExact, distToSeg, norm, segEnd, segStart, TAU } from "../geometry/index.ts";
import type { Pt, Seg } from "../geometry/index.ts";

const CAP = 1e6;
const MIN_INDEXED = 32;

export interface SimLoopIndex {
  /** min(exact distance, cap), or null -> exact fallback. */
  capped(p: Pt, cap: number): number | null;
  /** exact distance < r (or <= r when inclusive), or null. */
  within(p: Pt, r: number, inclusive: boolean): boolean | null;
}

type Box = { x0: number; y0: number; x1: number; y1: number };

function buildIndex(
  boxes: Box[], radius: number,
  exact: (p: Pt, i: number) => number,
): SimLoopIndex | null {
  const n = boxes.length;
  if (n < MIN_INDEXED) return null;
  if (!(radius > 0) || !Number.isFinite(radius) || radius > CAP) return null;
  let gx0 = Infinity, gy0 = Infinity, gx1 = -Infinity, gy1 = -Infinity;
  for (const b of boxes) {
    if (!Number.isFinite(b.x0) || !Number.isFinite(b.y0) ||
        !Number.isFinite(b.x1) || !Number.isFinite(b.y1)) return null;
    if (Math.abs(b.x0) > CAP || Math.abs(b.y0) > CAP ||
        Math.abs(b.x1) > CAP || Math.abs(b.y1) > CAP) return null;
    if (b.x0 < gx0) gx0 = b.x0;
    if (b.y0 < gy0) gy0 = b.y0;
    if (b.x1 > gx1) gx1 = b.x1;
    if (b.y1 > gy1) gy1 = b.y1;
  }
  const expand = radius + 1e-6 + radius * 1e-9;
  gx0 -= expand; gy0 -= expand; gx1 += expand; gy1 += expand;
  const w = gx1 - gx0, h = gy1 - gy0;
  if (!(w > 0) || !(h > 0)) return null;
  const target = Math.min(n, 16384);
  const aspect = w / h;
  let nx = Math.max(1, Math.round(Math.sqrt(target * aspect)));
  let ny = Math.max(1, Math.round(target / nx));
  nx = Math.min(nx, 512); ny = Math.min(ny, 512);
  const cw = w / nx, ch = h / ny;
  const cells: number[][] = Array.from({ length: nx * ny }, () => []);
  const big: number[] = [];
  const colOf = (x: number) =>
    Math.max(0, Math.min(nx - 1, Math.floor((x - gx0) / cw)));
  const rowOf = (y: number) =>
    Math.max(0, Math.min(ny - 1, Math.floor((y - gy0) / ch)));
  for (let i = 0; i < n; i++) {
    const b = boxes[i]!;
    const i0 = colOf(b.x0 - expand), i1 = colOf(b.x1 + expand);
    const j0 = rowOf(b.y0 - expand), j1 = rowOf(b.y1 + expand);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > 64) { big.push(i); continue; }
    for (let j = j0; j <= j1; j++)
      for (let ii = i0; ii <= i1; ii++) cells[j * nx + ii]!.push(i);
  }
  const candidates = (p: Pt): number[] | null => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    if (Math.abs(p.x) > CAP + radius || Math.abs(p.y) > CAP + radius) return null;
    if (p.x < gx0 || p.x > gx1 || p.y < gy0 || p.y > gy1) return big;
    const cell = cells[rowOf(p.y) * nx + colOf(p.x)]!;
    return big.length ? cell.concat(big) : cell;
  };
  return {
    capped(p, cap) {
      if (!(cap > 0) || cap > radius) return null;
      const cand = candidates(p);
      if (cand === null) return null;
      let md = cap;
      for (const i of cand) {
        const d = exact(p, i);
        if (d < md) md = d;
      }
      return md;
    },
    within(p, r, inclusive) {
      if (!(r > 0) || r > radius) return null;
      const cand = candidates(p);
      if (cand === null) return null;
      for (const i of cand) {
        const d = exact(p, i);
        if (inclusive ? d <= r : d < r) return true;
      }
      return false;
    },
  };
}

/** Index over a loop's true segments (lines + arcs). */
export function simLoopIndex(segs: Seg[], radius: number): SimLoopIndex | null {
  const boxes: Box[] = [];
  for (const s of segs) {
    if (s.kind === "line") {
      boxes.push({
        x0: Math.min(s.p1.x, s.p2.x), y0: Math.min(s.p1.y, s.p2.y),
        x1: Math.max(s.p1.x, s.p2.x), y1: Math.max(s.p1.y, s.p2.y),
      });
    } else {
      if (!Number.isFinite(s.a0) || !Number.isFinite(s.a1)) return null;
      // Exact arc AABB: endpoints plus cardinal extrema in span
      // (centre+-|r| would make every small arc a big-list seg).
      const a = segStart(s), b = segEnd(s);
      const box = {
        x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y),
        x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y),
      };
      const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
      for (const t of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
        const rel = s.ccw ? norm(t - s.a0) : norm(s.a0 - t);
        if (rel > span + 1e-9) continue;
        const px = s.c.x + s.r * Math.cos(t), py = s.c.y + s.r * Math.sin(t);
        if (px < box.x0) box.x0 = px;
        if (py < box.y0) box.y0 = py;
        if (px > box.x1) box.x1 = px;
        if (py > box.y1) box.y1 = py;
      }
      boxes.push(box);
    }
  }
  return buildIndex(boxes, radius, (p, i) =>
    distToLoopExact(p, { layer: "", closed: true, segs: [segs[i]!] }));
}

/** Index over a sampled polygon's edges (distToLoop form). */
export function simPolyIndex(pts: Pt[], radius: number): SimLoopIndex | null {
  const n = pts.length;
  const boxes: Box[] = [];
  for (let j = 0; j < n; j++) {
    const a = pts[j]!, b = pts[(j + 1) % n]!;
    boxes.push({
      x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y),
      x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y),
    });
  }
  return buildIndex(boxes, radius, (p, i) =>
    distToSeg(p, pts[i]!, pts[(i + 1) % n]!));
}

/** pointInLoop crossings for one row y (base arithmetic). */
export function loopRowCrossings(poly: Pt[], y: number): number[] {
  const xs: number[] = [];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (a.y > y !== b.y > y) {
      const x = ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x;
      if (!Number.isNaN(x)) xs.push(x);
    }
  }
  xs.sort((p, q) => p - q);
  return xs;
}

/** pointInPolygon crossings for one row y (base arithmetic,
 * including the +1e-12 denominator). */
export function polyRowCrossings(poly: Pt[], y: number): number[] {
  const xs: number[] = [];
  const n = poly.length;
  let j = n - 1;
  for (let i = 0; i < n; i++) {
    const xi = poly[i]!.x, yi = poly[i]!.y;
    const xj = poly[j]!.x, yj = poly[j]!.y;
    if (yi > y !== yj > y) {
      const x = ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
      if (!Number.isNaN(x)) xs.push(x);
    }
    j = i;
  }
  xs.sort((p, q) => p - q);
  return xs;
}

/** Parity of crossings > x — the base ray-cast toggle count. */
export function insideCrossings(xs: number[], x: number): boolean {
  let lo = 0, hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! <= x) lo = mid + 1; else hi = mid;
  }
  return (xs.length - lo) % 2 === 1;
}
