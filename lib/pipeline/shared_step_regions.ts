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
  pyRound,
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
export function profileFilletedStepRegions(input: {
  throughCutPolys: Pt[][];
  filletedDeeper: { expandedPoly: Pt[] | null; innerPolys: Pt[][] }[];
}): SharedStepRegion[] {
  void input;
  return [];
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
 * slack, rounded down, capped at 20 mm): a triangle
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
  void face;
  void otherGapMm;
  void islandCentre;
  void regions;
  void distToPolyBoundary;
  void pointInPolygon;
  void pyRound;
  return null;
}
