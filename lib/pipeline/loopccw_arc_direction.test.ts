// loopCCW always-true cleanup (v426loopccw, profiletie DONE
// residual (2)): classSegsToGeomSegs decided an arc's traversal
// direction with `loopCCW = polyArea(poly) > 0`, but polyArea
// returns Math.abs(...) (segments.ts — deliberately, naive
// summation matching Python poly_area), so loopCCW was true for
// every non-degenerate loop. A genuinely CW loop — reachable
// when the silhouette fuse fails and the profile falls back to
// a bottom (-Z) face's stored wire (profile_tiebreak.test.ts
// pins eight_parts P03 / kookabus P03 CW on that path, and
// profileFarthestMm feeds that loop through
// classSegsToGeomSegs) — got its arc directions decided as if
// CCW. The conversion also never swapped a0/a1 for a
// CW-traversed arc: geom Segs carry entry at a0 (loops.ts
// segReverse swaps + flips), so a CW arc emitted unswapped
// traces the complementary arc (a 180deg bulge becomes the
// other semicircle). That second half bites even on CCW loops
// with a concave (centre-outside) arc.
//
// These tests drive the exported profileFarthestMm, the
// classSegsToGeomSegs caller whose output (start_mm /
// outward_mm, the profile entry anchor) is directly observable
// without a kernel. Expected values are the algorithm run on
// the correctly converted loop (signed winding + a0/a1 swapped
// when the arc traverses CW); on base 618f6ea cases A/B/D fail
// by assertion (measured in battery_v426loopccw §0) and C, the
// CCW convex control, passes — the known-good pocket-floor
// shape.
//
// Run: bun test lib/pipeline/loopccw_arc_direction.test.ts
// (pure, no kernel).
import { describe, test, expect } from "bun:test";
import { profileFarthestMm } from "./classify.ts";
import type { ClassSeg, Pt } from "../geometry/index.ts";

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
  kind: "line",
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});

/** Densified poly in traversal order (the wireSamplePoints
 * shape classSegsToGeomSegs receives): lines contribute their
 * start; an arc contributes samples along its stored CCW span,
 * reversed when the chain traverses it CW. */
function densify(segs: ClassSeg[], arcTraversedCw: boolean): Pt[] {
  const pts: Pt[] = [];
  for (const s of segs) {
    if (s.kind === "line") {
      pts.push(s.p1);
    } else if (s.kind === "arc") {
      const span = (((s.a1 - s.a0) % 360) + 360) % 360 || 360;
      for (let i = 0; i < 24; i++) {
        const deg = arcTraversedCw ? s.a1 - (span * i) / 24 : s.a0 + (span * i) / 24;
        const a = (deg * Math.PI) / 180;
        pts.push({ x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) });
      }
    }
  }
  return pts;
}

// 40x20 rectangle with a semicircular bulge (r10, peak (50,10))
// on the right side. The arc centre (40,10) is inside the loop
// (convex arc).
const bulgeArc: ClassSeg = { kind: "arc", c: { x: 40, y: 10 }, r: 10, a0: -90, a1: 90 };
// CCW chain: (0,0)->(40,0)-arc CCW->(40,20)->(0,20)->(0,0).
const ccwConvex: ClassSeg[] = [
  line(0, 0, 40, 0),
  bulgeArc,
  line(40, 20, 0, 20),
  line(0, 20, 0, 0),
];
// CW chain (the fallback bottom-face shape):
// (0,0)->(0,20)->(40,20)-arc CW->(40,0)->(0,0).
const cwConvex: ClassSeg[] = [
  line(0, 0, 0, 20),
  line(0, 20, 40, 20),
  bulgeArc,
  line(40, 0, 0, 0),
];

// 40x20 rectangle with a concave bite (r9, centre (36,10),
// deepest point (27,10)) in the right side. The arc centre is
// outside the loop interior (inside the bite disc).
const biteDy = Math.sqrt(81 - 16);
const biteATop = (Math.atan2(biteDy, 4) * 180) / Math.PI;
const biteArc: ClassSeg = {
  kind: "arc",
  c: { x: 36, y: 10 },
  r: 9,
  a0: biteATop,
  a1: 360 - biteATop,
};
// CCW chain: (0,0)->(40,0)->(40,10-dy)-arc CW through the
// bite->(40,10+dy)->(40,20)->(0,20)->(0,0).
const ccwConcave: ClassSeg[] = [
  line(0, 0, 40, 0),
  line(40, 0, 40, 10 - biteDy),
  biteArc,
  line(40, 10 + biteDy, 40, 20),
  line(40, 20, 0, 20),
  line(0, 20, 0, 0),
];
// CW chain: (0,0)->(0,20)->(40,20)->(40,10+dy)-arc CCW
// through the bite->(40,10-dy)->(40,0)->(0,0).
const cwConcave: ClassSeg[] = [
  line(0, 0, 0, 20),
  line(0, 20, 40, 20),
  line(40, 20, 40, 10 + biteDy),
  biteArc,
  line(40, 10 - biteDy, 40, 0),
  line(40, 0, 0, 0),
];

describe("classSegsToGeomSegs arc direction (via profileFarthestMm)", () => {
  test("C control: CCW loop, convex arc (pocket-floor shape)", () => {
    const a = profileFarthestMm(ccwConvex, densify(ccwConvex, false))!;
    expect(a.start_mm).toEqual([0, 20]);
    // Exact outward (profilepocketislandanchor3dp);
    // 3 dp pin value within rounding.
    expect(a.outward_mm[0]).toBeCloseTo(-0.975, 3);
    expect(a.outward_mm[1]).toBeCloseTo(0.222, 3);
  });

  test("A: CW loop, convex arc — arc must traverse CW from a1", () => {
    // Base: outward [-0.972, 0.233] — the arc samples run CCW
    // against the chain, shifting the sampled centroid.
    const a = profileFarthestMm(cwConvex, densify(cwConvex, true))!;
    expect(a.start_mm).toEqual([0, 20]);
    expect(a.outward_mm[0]).toBeCloseTo(-0.975, 3);
    expect(a.outward_mm[1]).toBeCloseTo(0.222, 3);
  });

  test("B: CCW loop, concave arc — CW arc must not trace the complement", () => {
    // Base: start [0, 0], outward [-0.967, -0.253] — the
    // unswapped CW arc bulges to (45,10) instead of biting to
    // (27,10), dragging the centroid right.
    const a = profileFarthestMm(ccwConcave, densify(ccwConcave, true))!;
    expect(a.start_mm).toEqual([0, 20]);
    expect(a.outward_mm[0]).toBeCloseTo(-0.952, 3);
    expect(a.outward_mm[1]).toBeCloseTo(0.305, 3);
  });

  test("D: CW loop, concave arc — arc traverses CCW with the stored span", () => {
    // Base: outward [-0.97, 0.242] — decided as if the loop
    // were CCW, the arc is emitted CW and traces the
    // complementary bulge to (45,10).
    const a = profileFarthestMm(cwConcave, densify(cwConcave, false))!;
    expect(a.start_mm).toEqual([0, 20]);
    expect(a.outward_mm[0]).toBeCloseTo(-0.952, 3);
    expect(a.outward_mm[1]).toBeCloseTo(0.305, 3);
  });
});
