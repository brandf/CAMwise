// pipeline/shared_step_regions.ts — shared-step record
// emission for profile / filleted step siblings
// (v426profilesteprecord, sharedsteprecord §4.2).
//
// The shared-step record (islands[].shared_step_mm, proven
// [x1, y1, x2, y2, extent_mm, other_gap_mm] pairs on the
// island's proving face) lets the planner admit a finish
// the recorded wall_gap_mm clips when a deeper removal
// region shares that face and the F13 step ring flies it.
// v426sharedsteprecord (unmerged on this base) emits the
// record against deeper pockets and reads it in
// islandFinishClip; its §4.2 residuals are the sibling
// forms its emission skips:
//
//   - profile siblings: a through-cut slot (THROUGH_CUT,
//     operation "profile") sharing the face. Census
//     (battery_v426profilesteprecord_2026-12-10.log §0,
//     host [20,20,80,80], island [55,40,75,60] gap 5,
//     EM6.35): triangle slot base on the wall flies 34,
//     planner admits no dia > 5.01 without a record. The
//     OUTER profile (silhouette containing the host) is
//     not a step edge: generator flies 0 (the profile
//     region's interior is the part; the march outward
//     exits it at once) and the planner's profile guard
//     refuses a containing profile bbox. Only through-cut
//     polys — interior = removal — are regions here.
//   - filleted deeper siblings: the layer outline the
//     generator flies is the floor outline EXPANDED by
//     the fillet radius (wall outline). Census: expanded
//     rect [80,20,140,80] flies 34, floor outline
//     [82,22,138,78] flies 0 — measuring the floor poly
//     under-emits (its edge is not on the face), measuring
//     anything past the expanded outline would invent
//     extent. Emission measures the expanded outline,
//     extent still capped by the sibling's inner wires.
//   - arc/tangent proving faces: wall_gap_face_mm is the
//     tangent segment at the proving point and
//     wall_gap_clip_mm is null (clip-less by construction,
//     v426arcwallface) — the record's segment would lie on
//     the tangent line, off the arc wall, with no attaining
//     interval to prove span margin against, and the
//     generator overcuts an arc only whole. Not provable
//     in this record shape: emission is gated on the clip
//     record (line face) at the classify call site and the
//     arc form stays refused, as today.
//
// Composition at stack: sharedsteprecord's
// islandSharedStepMm (deeper pockets, in classify.ts) and
// islandStepPairsMm here measure the same record shape
// from disjoint region sources; the union call site
// merges the pair lists (or feeds one core the union of
// regions) and keeps sharedsteprecord's planner reader.
// This module is deliberately disjoint (new file, pure
// geometry inputs) so that union is a call-site merge,
// not a rewrite.

import {
  distToPolyBoundary,
  pointInPolygon,
  type Pt,
} from "../geometry/index.ts";

/** One removal region a step edge can share the proving
 * face with: outer poly minus inner wires (the generator's
 * stepDeeperRegions containment). */
export interface SharedStepRegion {
  poly: Pt[];
  innerPolys: Pt[][];
}

export type SharedStepPair = [number, number, number, number, number, number];

/** Regions for the profile/filleted sibling forms: every
 * through-cut poly (interior = removal, full thickness)
 * plus each deeper filleted pocket's EXPANDED outline
 * with its inner wires. A filleted sibling whose outline
 * could not be expanded (null — spline the offsetter
 * cannot carry) contributes nothing: the floor poly is
 * not the flown outline and measuring it would mis-state
 * the shared segment. Degenerate polys (< 3 finite
 * points) contribute nothing. */
const finitePoly = (poly: Pt[] | null | undefined): poly is Pt[] =>
  Array.isArray(poly) && poly.length > 2 &&
  poly.every((pt) => Number.isFinite(pt?.x) && Number.isFinite(pt?.y));

export function profileFilletedStepRegions(input: {
  throughCutPolys: Pt[][];
  filletedDeeper: { expandedPoly: Pt[] | null; innerPolys: Pt[][] }[];
}): SharedStepRegion[] {
  const regions: SharedStepRegion[] = [];
  for (const poly of input.throughCutPolys ?? []) {
    if (finitePoly(poly)) regions.push({ poly, innerPolys: [] });
  }
  for (const sib of input.filletedDeeper ?? []) {
    if (!finitePoly(sib?.expandedPoly)) continue;
    regions.push({
      poly: sib.expandedPoly,
      innerPolys: (sib.innerPolys ?? []).filter(finitePoly),
    });
  }
  return regions;
}

/** Proven shared-step pairs on the proving face against
 * the given regions, or null when no region shares a
 * segment of the face with positive extent. `face` is
 * wall_gap_face_mm ([x1, y1, x2, y2], a line face — the
 * caller gates on wall_gap_clip_mm so arc/tangent faces
 * never reach here), `otherGapMm` the island's gap to
 * every other outer segment, `islandCentre` orients the
 * outward normal (away from the island). Pairs at several
 * insets from the shared segment's ends with the minimum
 * extent over each inset segment (less 0.1 mm sampling
 * slack, exact, capped at 20 mm): a triangle
 * sibling's extent grows away from the ends, a rect
 * sibling's span is the constraint, and the finish dia is
 * unknown at classify time. Dominated pairs dropped.
 * Hostile geometry (non-finite face/centre/other-gap,
 * degenerate region polys) emits nothing — never invented
 * extent. */
export function islandStepPairsMm(
  face: [number, number, number, number],
  otherGapMm: number,
  islandCentre: Pt,
  regions: SharedStepRegion[],
): SharedStepPair[] | null {
  if (!Array.isArray(face) || face.length !== 4 ||
      !face.every((v) => Number.isFinite(v))) return null;
  if (!Number.isFinite(otherGapMm) || otherGapMm < 0) return null;
  if (!Number.isFinite(islandCentre?.x) || !Number.isFinite(islandCentre?.y)) {
    return null;
  }
  const clean = (regions ?? [])
    .filter((r) => finitePoly(r?.poly))
    .map((r) => ({
      poly: r.poly,
      innerPolys: (r.innerPolys ?? []).filter(finitePoly),
    }));
  if (!clean.length) return null;
  const faceLen = Math.hypot(face[2] - face[0], face[3] - face[1]);
  if (!(faceLen > 0.1)) return null;
  const u = { x: (face[2] - face[0]) / faceLen, y: (face[3] - face[1]) / faceLen };
  let n = { x: -u.y, y: u.x };
  const midX = (face[0] + face[2]) / 2;
  const midY = (face[1] + face[3]) / 2;
  const side = (midX - islandCentre.x) * n.x + (midY - islandCentre.y) * n.y;
  if (!(Math.abs(side) > 1e-9)) return null;
  if (side < 0) n = { x: -n.x, y: -n.y };
  // Exact other_gap (V4.26 wallgapcompanions, like the
  // classify producer).
  const otherGap = Math.min(9999, otherGapMm);
  // Shared intervals: region boundary edges collinear with
  // the face (both endpoints within the generator's
  // 0.02 mm boundary tolerance of its line), projected
  // onto it. A point-touch (pentagon) shares no interval;
  // the outer profile's edge is collinear but its extent
  // outward is zero (below), so it emits nothing either.
  const intervals: [number, number][] = [];
  const polysOf = (r: SharedStepRegion) => [r.poly, ...r.innerPolys];
  for (const region of clean) {
    for (const poly of polysOf(region)) {
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]!;
        const b = poly[(i + 1) % poly.length]!;
        const perp = (pt: Pt) =>
          Math.abs((pt.x - face[0]) * -u.y + (pt.y - face[1]) * u.x);
        if (perp(a) > 0.02 || perp(b) > 0.02) continue;
        const proj = (pt: Pt) =>
          (pt.x - face[0]) * u.x + (pt.y - face[1]) * u.y;
        const lo = Math.max(0, Math.min(proj(a), proj(b)));
        const hi = Math.min(faceLen, Math.max(proj(a), proj(b)));
        if (hi - lo > 0.02) intervals.push([lo, hi]);
      }
    }
  }
  if (!intervals.length) return null;
  intervals.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1] + 0.05) last[1] = Math.max(last[1], iv[1]);
    else merged.push([...iv]);
  }
  merged.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
  const [segA, segB] = merged[0]!;
  if (segB - segA <= 0.1) return null;
  // Extent at face parameter t: ray outward from the face
  // point, first exit from a region whose boundary the
  // point lies on (outer minus inner wires — a sibling
  // island caps the extent), best region, capped at
  // 20 mm. The march is exact ray/edge intersection with
  // containment sampled between crossings, so a filleted
  // sibling's expanded outline is measured as flown and
  // never past its far wall or island.
  const CAP = 20;
  const extentAt = (t: number): number => {
    const px = face[0] + u.x * t;
    const py = face[1] + u.y * t;
    let best = 0;
    for (const region of clean) {
      const onBoundary = polysOf(region).some(
        (poly) => distToPolyBoundary(px, py, poly) <= 0.02,
      );
      if (!onBoundary) continue;
      const crit: number[] = [0, CAP];
      for (const poly of polysOf(region)) {
        for (let i = 0; i < poly.length; i++) {
          const a = poly[i]!;
          const b = poly[(i + 1) % poly.length]!;
          const ex = b.x - a.x;
          const ey = b.y - a.y;
          const det = n.x * -ey - n.y * -ex;
          if (Math.abs(det) < 1e-12) continue;
          const rhsX = a.x - px;
          const rhsY = a.y - py;
          const sRay = (rhsX * -ey - rhsY * -ex) / det;
          const sEdge = (n.x * rhsY - n.y * rhsX) / det;
          if (sRay > 0.001 && sRay < CAP && sEdge >= 0 && sEdge <= 1) {
            crit.push(sRay);
          }
        }
      }
      crit.sort((a, b) => a - b);
      let extent = CAP;
      for (let i = 0; i + 1 < crit.length; i++) {
        const mid = (crit[i]! + crit[i + 1]!) / 2;
        const qx = px + n.x * mid;
        const qy = py + n.y * mid;
        const inside = pointInPolygon(qx, qy, region.poly) &&
          !region.innerPolys.some((poly) => pointInPolygon(qx, qy, poly));
        if (!inside) { extent = crit[i]!; break; }
      }
      best = Math.max(best, extent);
    }
    return best;
  };
  const pairs: { a: number; b: number; extent: number; pair: SharedStepPair }[] = [];
  for (const inset of [0, 0.5, 1, 2, 4, 8, 16]) {
    const a = segA + inset;
    const b = segB - inset;
    if (b - a <= 0.1) continue;
    let minExtent = Infinity;
    const steps = Math.max(1, Math.ceil((b - a) / 0.25));
    for (let i = 0; i <= steps; i++) {
      minExtent = Math.min(minExtent, extentAt(a + ((b - a) * i) / steps));
    }
    // Exact extent/endpoints (V4.26 wallgapcompanions);
    // the -0.1 sampling slack stands.
    const extent = minExtent - 0.1;
    if (!(extent > 0.02)) continue;
    const exact = (v: number) => (v === 0 ? 0 : v);
    pairs.push({
      a, b, extent,
      pair: [
        exact(face[0] + u.x * a), exact(face[1] + u.y * a),
        exact(face[0] + u.x * b), exact(face[1] + u.y * b),
        extent, otherGap,
      ],
    });
  }
  const kept = pairs.filter((p) => !pairs.some((q) =>
    q !== p && q.a <= p.a + 1e-9 && q.b >= p.b - 1e-9 &&
    q.extent >= p.extent));
  return kept.length ? kept.map((p) => p.pair) : null;
}
