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
export function segKeepOutDist(a: Pt, b: Pt, k: LeadInKeepOut): number {
  if (!k.loops.length) return segRectDist(a, b, k.rect);
  let md = Infinity;
  for (const loop of k.loops) {
    if (pointInLoop(a, loop.pts) || pointInLoop(b, loop.pts)) return 0;
    for (const s of loop.segs) md = Math.min(md, segOutlineSegDist(a, b, s));
  }
  return md;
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
  const clear = (L: number): boolean => {
    const a = { x: start.x + ux * L, y: start.y + uy * L };
    for (const k of keepOut) {
      if (segRectDist(a, start, k.bbox) >= toolR - 1e-9) continue;
      if (segKeepOutDist(a, start, k) < toolR - 1e-9) return false;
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
