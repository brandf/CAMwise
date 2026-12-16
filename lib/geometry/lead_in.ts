// geometry/lead_in.ts — the neighbour-aware profile lead-in
// cap, shared by the generator (execution/toolpaths.ts
// buildProfile, which flies the capped approach) and the
// planner (pipeline/toolplan.ts, which prices it from
// est.outline_segs — v426outlinethread). One definition so
// the priced cap is the flown cap, never a second model
// (the bbox-rect cap is the generator's footprint fallback
// for a part with no outline, and is never priced).

import { TAU, dist, norm, segEnd, segStart, type Pt, type Seg } from "./loops.ts";
import { distToSeg, pointInLoop } from "./offset.ts";

// segsCross in offset.ts is a strict proper-crossing test, so the
// endpoint distances below cover touching and collinear overlap.
export function segSegDist(a1: Pt, a2: Pt, b1: Pt, b2: Pt): number {
  const cross = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(b1, b2, a1), d2 = cross(b1, b2, a2), d3 = cross(a1, a2, b1), d4 = cross(a1, a2, b2);
  if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
  return Math.min(distToSeg(a1, b1, b2), distToSeg(a2, b1, b2), distToSeg(b1, a1, a2), distToSeg(b2, a1, a2));
}

/** Distance from a segment to an axis-aligned rect; 0 when an
 * endpoint is inside (V3 segRectDist). Uses the segSegDist above. */
export function segRectDist(a: Pt, b: Pt, r: { x0: number; y0: number; x1: number; y1: number }): number {
  const inside = (p: Pt): boolean => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
  if (inside(a) || inside(b)) return 0;
  const c = [
    { x: r.x0, y: r.y0 }, { x: r.x1, y: r.y0 }, { x: r.x1, y: r.y1 }, { x: r.x0, y: r.y1 },
  ];
  let md = Infinity;
  for (let i = 0; i < 4; i++) md = Math.min(md, segSegDist(a, b, c[i]!, c[(i + 1) % 4]!));
  return md;
}

/** One neighbour part's lead-in keep-out: its true outline (the
 * closed loops of its outer-profile layers, arcs honoured) when
 * the job DXF carries one, else its footprint rect. The rect is
 * the conservative fallback for an unknown shape — never a guess.
 * bbox is the outline's exact bounding box (the footprint rect
 * when there is no outline), the pre-filter that keeps the common
 * far-apart case O(1): the outline lies inside its bbox, so a
 * segment clearing the bbox by toolR clears the outline. */
export type LeadInKeepOut = {
  name: string;
  rect: { x0: number; y0: number; x1: number; y1: number };
  bbox: { x0: number; y0: number; x1: number; y1: number };
  loops: { segs: Seg[]; pts: Pt[] }[];
};

/** Exact distance from segment a-b to one outline segment. Lines
 * are seg-seg. Arcs: the candidate minima are both endpoint pairs
 * (approach endpoints to the arc, arc endpoints to the approach),
 * the interior point of the approach closest to the arc centre
 * when its angle falls in the arc's span, and a circle crossing
 * inside the span (distance 0). A point of the approach on a
 * span-boundary ray is |d-r| from that arc endpoint, so the
 * endpoint-to-segment candidates already cover the constrained
 * optimum there. No chording: a chorded concave arc understates
 * the clearance by up to the sagitta and reintroduces the
 * over-cap this exists to remove. Shared with the generator's
 * chord/ledge gap checks (v426chordgap) — one exact line-arc
 * distance, never a second chorded model. */
export function segOutlineSegDist(a: Pt, b: Pt, s: Seg): number {
  if (s.kind === "line") return segSegDist(a, b, s.p1, s.p2);
  const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
  const inSpan = (p: Pt): boolean => {
    const ang = Math.atan2(p.y - s.c.y, p.x - s.c.x);
    const rel = s.ccw ? norm(ang - s.a0) : norm(s.a0 - ang);
    return rel <= span + 1e-9;
  };
  const ptArc = (p: Pt): number =>
    inSpan(p) ? Math.abs(dist(p, s.c) - s.r) : Math.min(dist(p, segStart(s)), dist(p, segEnd(s)));
  let md = Math.min(
    distToSeg(segStart(s), a, b), distToSeg(segEnd(s), a, b),
    ptArc(a), ptArc(b),
  );
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
  if (L2 > 0) {
    const tStar = ((s.c.x - a.x) * dx + (s.c.y - a.y) * dy) / L2;
    if (tStar > 0 && tStar < 1) {
      const p = { x: a.x + tStar * dx, y: a.y + tStar * dy };
      if (inSpan(p)) md = Math.min(md, Math.abs(dist(p, s.c) - s.r));
    }
    const fx = a.x - s.c.x, fy = a.y - s.c.y;
    const B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - s.r * s.r;
    const disc = B * B - 4 * L2 * C;
    if (disc >= 0) {
      for (const sgn of [1, -1]) {
        const t = (-B + sgn * Math.sqrt(disc)) / (2 * L2);
        if (t >= 0 && t <= 1 && inSpan({ x: a.x + t * dx, y: a.y + t * dy })) return 0;
      }
    }
  }
  return md;
}

/** Distance from the lead-in segment a-b to a neighbour keep-out;
 * 0 when either endpoint lies inside the neighbour's outline
 * (distance to the boundary alone misses the both-inside case;
 * a segment crossing the boundary already measures 0). The
 * sampled loop polygon (2° chords) can misclassify an endpoint
 * within a sagitta of the boundary, but there the exact outline
 * distance is under the sagitta — far below any toolR — so the
 * distance test still refuses it. */
// Per-loop AABB index for the keep-out guard: seg AABBs (line
// endpoints; arc endpoints + in-span cardinal extremes, padded
// for rounding) + the pts bbox, cached per loop object and
// validated against a flat source snapshot on every use —
// in-place mutation between calls rebuilds, never serves stale.
// Keep-all: every seg is indexed.
type KeepOutLoopIndex = {
  segs: Seg[];
  pts: Pt[];
  src: Float64Array;
  aabbs: Float64Array;
  ptsBbox: [number, number, number, number];
  finite: boolean;
};
const keepOutLoopIndexes = new WeakMap<object, KeepOutLoopIndex>();

function keepOutLoopIndex(loop: { segs: Seg[]; pts: Pt[] }): KeepOutLoopIndex {
  const cached = keepOutLoopIndexes.get(loop);
  if (cached && cached.segs === loop.segs && cached.pts === loop.pts) {
    const src = cached.src;
    let ok = src.length === loop.segs.length * 7 + loop.pts.length * 2;
    if (ok) {
      for (let j = 0; j < loop.segs.length; j++) {
        const s = loop.segs[j]!;
        const i = j * 7;
        if (s.kind === "line") {
          if (src[i] !== 0 || src[i + 1] !== s.p1.x || src[i + 2] !== s.p1.y ||
              src[i + 3] !== s.p2.x || src[i + 4] !== s.p2.y) { ok = false; break; }
        } else if (src[i] !== 1 || src[i + 1] !== s.c.x || src[i + 2] !== s.c.y ||
            src[i + 3] !== s.r || src[i + 4] !== s.a0 || src[i + 5] !== s.a1 ||
            src[i + 6] !== (s.ccw ? 1 : 0)) { ok = false; break; }
      }
    }
    if (ok) {
      let i = loop.segs.length * 7;
      for (const p of loop.pts) {
        if (src[i++] !== p.x || src[i++] !== p.y) { ok = false; break; }
      }
    }
    if (ok) return cached;
  }
  const src = new Float64Array(loop.segs.length * 7 + loop.pts.length * 2);
  const aabbs = new Float64Array(loop.segs.length * 4);
  let finite = true;
  loop.segs.forEach((s, j) => {
    if (s.kind === "line") {
      src.set([0, s.p1.x, s.p1.y, s.p2.x, s.p2.y, 0, 0], j * 7);
      aabbs.set([
        Math.min(s.p1.x, s.p2.x), Math.min(s.p1.y, s.p2.y),
        Math.max(s.p1.x, s.p2.x), Math.max(s.p1.y, s.p2.y),
      ], j * 4);
      finite = finite && Number.isFinite(s.p1.x) && Number.isFinite(s.p1.y) &&
        Number.isFinite(s.p2.x) && Number.isFinite(s.p2.y);
    } else {
      src.set([1, s.c.x, s.c.y, s.r, s.a0, s.a1, s.ccw ? 1 : 0], j * 7);
      const p0 = segStart(s), p1 = segEnd(s);
      let x0 = Math.min(p0.x, p1.x), x1 = Math.max(p0.x, p1.x);
      let y0 = Math.min(p0.y, p1.y), y1 = Math.max(p0.y, p1.y);
      const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
      const cardinals: [number, number, number][] = [
        [0, s.r, 0], [Math.PI / 2, 0, s.r], [Math.PI, -s.r, 0], [3 * Math.PI / 2, 0, -s.r],
      ];
      for (const [ang, ox, oy] of cardinals) {
        const rel = s.ccw ? norm(ang - s.a0) : norm(s.a0 - ang);
        if (rel <= span) {
          x0 = Math.min(x0, s.c.x + ox); x1 = Math.max(x1, s.c.x + ox);
          y0 = Math.min(y0, s.c.y + oy); y1 = Math.max(y1, s.c.y + oy);
        }
      }
      const pad = 1e-9 * (1 + Math.abs(s.r));
      aabbs.set([x0 - pad, y0 - pad, x1 + pad, y1 + pad], j * 4);
      finite = finite && Number.isFinite(s.c.x) && Number.isFinite(s.c.y) &&
        Number.isFinite(s.r) && Number.isFinite(s.a0) && Number.isFinite(s.a1);
    }
  });
  let i = loop.segs.length * 7;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of loop.pts) {
    src[i++] = p.x;
    src[i++] = p.y;
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
    finite = finite && Number.isFinite(p.x) && Number.isFinite(p.y);
  }
  const index: KeepOutLoopIndex = {
    segs: loop.segs, pts: loop.pts, src, aabbs,
    ptsBbox: [minX, minY, maxX, maxY], finite,
  };
  keepOutLoopIndexes.set(loop, index);
  return index;
}

/** pointInLoop with a pts-bbox precheck: outside the bbox the
 * ray cast is provably false (no straddling edge above/below,
 * an even number of toggles left of it, no toggle right of it).
 * NaN bbox/point comparisons fall through to the ray cast. */
function pointInLoopIndexed(p: Pt, loop: { segs: Seg[]; pts: Pt[] }, index: KeepOutLoopIndex): boolean {
  const [minX, minY, maxX, maxY] = index.ptsBbox;
  if (p.x < minX || p.x >= maxX || p.y < minY || p.y >= maxY) return false;
  return pointInLoop(p, loop.pts);
}

/** Lower bound on segOutlineSegDist(a, b, seg): distance between
 * the approach segment's AABB and the seg's AABB (both shapes lie
 * inside their AABBs). NaN coords give a NaN bound, which never
 * skips — the exact eval still runs and NaN-poisons as base. */
function segAabbLowerBound(a: Pt, b: Pt, aabbs: Float64Array, j: number): number {
  const dx = Math.max(aabbs[j]! - Math.max(a.x, b.x), Math.min(a.x, b.x) - aabbs[j + 2]!, 0);
  const dy = Math.max(aabbs[j + 1]! - Math.max(a.y, b.y), Math.min(a.y, b.y) - aabbs[j + 3]!, 0);
  return Math.hypot(dx, dy);
}

export function segKeepOutDist(a: Pt, b: Pt, k: LeadInKeepOut): number {
  if (!k.loops.length) return segRectDist(a, b, k.rect);
  let md = Infinity;
  for (const loop of k.loops) {
    const index = keepOutLoopIndex(loop);
    if (pointInLoopIndexed(a, loop, index) || pointInLoopIndexed(b, loop, index)) return 0;
    for (let j = 0; j < loop.segs.length; j++) {
      // A seg whose AABB bound cannot beat the current min (1e-9
      // rounding slack) cannot lower it; NaN md disables skips.
      if (segAabbLowerBound(a, b, index.aabbs, j * 4) >= md + 1e-9) continue;
      md = Math.min(md, segOutlineSegDist(a, b, loop.segs[j]!));
    }
  }
  return md;
}

/** segKeepOutDist(a, b, k) < thr, without paying the exact min
 * over every outline seg on each capLeadIn bisect iteration.
 * Byte-identical boolean: endpoint-inside returns true in loop
 * order exactly as the exact form returns 0; a NaN seg distance
 * poisons the exact min to NaN (compare false), so a below-thr
 * candidate only stands when no non-skipped seg evaluated NaN —
 * skipped segs (AABB bound >= thr + 1e-9 slack) provably measure
 * >= thr and cannot be NaN (NaN bounds never skip). When every
 * indexed value and both endpoints are finite no NaN distance
 * is possible, so the first below-thr seg returns immediately.
 * ``prebuilt`` indexes (capLeadIn's, validated once per cap —
 * no user code runs during the bisect, so they cannot go stale
 * mid-cap) skip revalidation per iteration. */
function segKeepOutBelowImpl(
  a: Pt, b: Pt, k: LeadInKeepOut, thr: number,
  prebuilt: Map<object, KeepOutLoopIndex> | null,
): boolean {
  if (!(thr > 0)) return false;
  if (!k.loops.length) return segRectDist(a, b, k.rect) < thr;
  const endpointsFinite = Number.isFinite(a.x) && Number.isFinite(a.y) &&
    Number.isFinite(b.x) && Number.isFinite(b.y);
  let below = false;
  let poisoned = false;
  for (const loop of k.loops) {
    let index = prebuilt?.get(loop);
    if (!index) {
      index = keepOutLoopIndex(loop);
      prebuilt?.set(loop, index);
    }
    if (pointInLoopIndexed(a, loop, index) || pointInLoopIndexed(b, loop, index)) return true;
    const earlyTrue = endpointsFinite && index.finite &&
      k.loops.every((l) => (prebuilt?.get(l) ?? keepOutLoopIndex(l)).finite);
    for (let j = 0; j < loop.segs.length; j++) {
      if (segAabbLowerBound(a, b, index.aabbs, j * 4) >= thr + 1e-9) continue;
      const d = segOutlineSegDist(a, b, loop.segs[j]!);
      if (d !== d) poisoned = true;
      else if (d < thr) {
        if (earlyTrue && !poisoned) return true;
        below = true;
      }
    }
  }
  return below && !poisoned;
}

export function segKeepOutBelow(a: Pt, b: Pt, k: LeadInKeepOut, thr: number): boolean {
  return segKeepOutBelowImpl(a, b, k, thr, null);
}

/** Largest lead-in approach length L in [0, maxLen] such that the
 * disc (radius toolR) swept along the lead-in segment from
 * start + dir*L to start clears every neighbour keep-out (the
 * other parts' outlines, footprint rect only when a part has no
 * closed outer-profile loop in the job). Binary search: the
 * segment only grows with L, so the min segment-to-keep-out
 * distance is non-increasing in L and feasibility is monotone —
 * an approach endpoint that has entered a neighbour's outline
 * cannot become clear again without the segment crossing the
 * boundary. Returns maxLen when nothing is in the way; 0 when
 * even the contour start's disc touches a keep-out (a layout
 * problem — the contour itself is within toolR of a neighbour —
 * the entry then plunges at the start, the least-bad option,
 * since the disc there is tangent to the part's own outline).
 * Stock-triage M2: an uncapped 12.7 mm approach gouged the
 * neighbour — eight_parts P06's entry cut 7.7 mm³ off P07's left
 * edge (P01→P02 20.5, P05→P06 3.4 mm³). The keep-out was the
 * footprint RECT until v426capleadin: for a non-rectangular
 * neighbour the rect's empty corners counted as material, capping
 * the approach shorter than the outline requires and, when the
 * start disc touched only an empty corner, forcing a phantom
 * 0-plunge. The outline distance is exact, so the cap never
 * under-caps; the bench census (battery log §0) found rect ==
 * outline on every live cap, so no bench approach moves. The
 * contour start does not move, so the exit anchor and
 * start_mm are unchanged by the cap; the entry anchor moves
 * with it (entry = exit + cap*u — the planner threads this
 * same capped length to entryExit, v426outlinethread). */
export function capLeadIn(start: Pt, ux: number, uy: number, maxLen: number, toolR: number, keepOut: LeadInKeepOut[]): number {
  if (!keepOut.length || maxLen <= 0) return maxLen;
  const indexes = new Map<object, KeepOutLoopIndex>();
  const clear = (L: number): boolean => {
    const a = { x: start.x + ux * L, y: start.y + uy * L };
    for (const k of keepOut) {
      if (segRectDist(a, start, k.bbox) >= toolR - 1e-9) continue;
      if (segKeepOutBelowImpl(a, start, k, toolR - 1e-9, indexes)) return false;
    }
    return true;
  };
  if (clear(maxLen)) return maxLen;
  if (!clear(0)) return 0;
  let lo = 0, hi = maxLen;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (clear(mid)) lo = mid; else hi = mid;
  }
  return lo;
}
