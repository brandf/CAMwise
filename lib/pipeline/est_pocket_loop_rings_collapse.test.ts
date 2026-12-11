// loop_rings collapse skip: exact-degeneracy band (decision pin,
// v426loopringscollapse — steinersliver §4.3 residual).
//
// The multi-loop pocket skip test (pocketCuttingRings + the
// ringfit tail in estPocket) prices a loop iff collapse_mm >
// genWallOff. Measured first-hand on base a0f3ee6 (EM6.35,
// genWallOff = toolR = 3.175; loopCollapseMm + ceil 3 dp as the
// classifier emits, pocketRings as the generator flies):
//   tri s=10.94 collapse 3.175 skip, rings 0 (exact below);
//   tri s=10.99 collapse 3.190 priced, rings 1 (inverted
//     sliver past the true inradius, flown);
//   tri s=11.00 collapse 3.193 priced, rings 0 — the residual:
//     inradius 3.1754, the ring-0 contour is ~0 and
//     offsetLoop returns null at exactly this size;
//   tri s=11.001 collapse 3.193 priced, rings 1 — IDENTICAL
//     collapse_mm to s=11.00, opposite generator outcome, so
//     no threshold on collapse_mm separates them;
//   sq 6.34 collapse 3.196 priced rings 1, sq 6.35 (= tool
//     dia) collapse 3.201 priced rings 0, sq 6.351 collapse
//     3.201 priced rings 1 (same collapse, opposite outcome);
//   rect 6.35x20 collapse 3.201 priced rings 0 — width exactly
//     2*genWallOff degenerates to a segment; perim/shrink is
//     6.588, so a contour-length (ratio) signal cannot see it
//     either, and tri 11.001 flown sits at ratio-genWallOff
//     +0.00072 vs tri 11.00 null at +0.00043 (no ratio band).
// The priced-but-skipped band is collapse in (genWallOff,
// genWallOff+0.026] at exact degeneracy only (allowance
// genWallOff 3.675: sq 7.35 collapse 3.701 rings 0, bracket
// sq 7.36 collapse 3.706 rings 1; overcut genWallOff 2.79:
// tri collapse 2.807 null between flown 2.804/2.810).
// Below the band the skip is exact in every sweep (collapse
// <= genWallOff <=> rings 0); widening the skip to
// genWallOff+0.026 would skip the flown brackets (sq
// 6.30..6.351, tri 10.95..11.001) and under-price each by
// the same entry term, breaking the ceil/err-toward-charging
// convention. Decision: pin the bound, no threshold change.
// Bound per exact-degenerate loop (depth 8, EM6.35, 3 levels):
// one entry per level (plunge 2.400 + retract 0.640 +
// horizontal) plus the ring-0 tail — 3.640 s with nominal
// approaches, 12.640 s with starts 100 mm apart (the priced
// inter-loop path to a loop never entered), rect 6.35x20
// 4.550 / 13.550 s (tail 27.300 mm / feed on top). The pins
// below isolate the skip test: same layer, collapse forced
// to genWallOff (skipped) vs the classifier value (priced).
//
// Run: bun test lib/pipeline/est_pocket_loop_rings_collapse.test.ts
import { describe, test, expect } from "bun:test";
import { estPocket, makeEndmill, toolplanSettings } from "./toolplan.ts";
import { pocketRings } from "../execution/toolpaths.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
  max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
  spindle_rpm: 20000, standard_endmills_in: [0.25],
  standard_endmills_mm: [1], stepdown_mm: 3, stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
} as ToolplanConfig;
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, stepdown 3

const BIG = { perim_mm: 320, shrink: 8, notches: [], collapse_mm: 40, start_mm: [0, 0] as [number, number] };

interface Small { perim_mm: number; shrink: number; collapse_mm: number; area: number }
function layer(small: Small, collapse: number, withStarts = true) {
  const rings = [
    BIG,
    { perim_mm: small.perim_mm, shrink: small.shrink, notches: [], collapse_mm: collapse, start_mm: [100, 0] as [number, number] },
  ];
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8,
    est: {
      area_mm2: 6400 + small.area,
      perimeter_mm: 320 + small.perim_mm,
      shrink: 8 + small.shrink,
      loop_count: 2,
      bbox_mm: [0, 0, 110, 80],
      depth_mm: 8,
      notches: [],
      loop_rings: withStarts ? rings : rings.map(({ start_mm, ...r }) => r),
    },
  } as Parameters<typeof estPocket>[0];
}
// Skip-test delta: priced (classifier collapse) minus skipped
// (collapse forced to genWallOff), everything else identical.
const skipDelta = (small: Small, genWallOff = 3.175, withStarts = true, allowance = 0) =>
  estPocket(layer(small, small.collapse_mm, withStarts), tool, st, null, allowance) -
  estPocket(layer(small, genWallOff, withStarts), tool, st, null, allowance);

const TRI11: Small = { perim_mm: 33, shrink: 10.392, collapse_mm: 3.193, area: 52.395 };
const TRI1101: Small = { perim_mm: 33.03, shrink: 10.392, collapse_mm: 3.196, area: 52.49 };
const SQ635: Small = { perim_mm: 25.4, shrink: 8, collapse_mm: 3.201, area: 40.3225 };
const SQ636: Small = { perim_mm: 25.44, shrink: 8, collapse_mm: 3.206, area: 40.4496 };
const RECT635: Small = { perim_mm: 52.7, shrink: 8, collapse_mm: 3.201, area: 127 };
const RECT636: Small = { perim_mm: 52.72, shrink: 8, collapse_mm: 3.206, area: 127.2 };
const SQ735: Small = { perim_mm: 29.4, shrink: 8, collapse_mm: 3.701, area: 54.0225 };

function genRings(pts: [number, number][], wallOff = 3.175): number {
  const segs = pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return { kind: "line" as const, p1: { x: p[0], y: p[1] }, p2: { x: q[0], y: q[1] } };
  });
  const outer = { loop: { layer: "", segs, closed: true }, pts: pts.map((p) => ({ x: p[0], y: p[1] })), islands: [] };
  return pocketRings(outer as Parameters<typeof pocketRings>[0], wallOff, tool.stepover_mm, 3.175).rings.length;
}
const tri = (s: number): [number, number][] => [[0, 0], [s, 0], [s / 2, (s * Math.sqrt(3)) / 2]];
const sq = (w: number): [number, number][] => [[0, 0], [w, 0], [w, w], [0, w]];
const rect = (w: number, h: number): [number, number][] => [[0, 0], [w, 0], [w, h], [0, h]];

describe("loop_rings collapse skip: exact-degeneracy decision pin", () => {
  test("generator: null at exact degeneracy, flown brackets both sides", () => {
    expect(genRings(tri(10.94))).toBe(0); // collapse 3.175, skipped, exact
    expect(genRings(tri(10.99))).toBe(1); // collapse 3.190, inverted, flown
    expect(genRings(tri(11))).toBe(0); // collapse 3.193, priced, skipped
    expect(genRings(tri(11.001))).toBe(1); // collapse 3.193, same record, flown
    expect(genRings(sq(6.34))).toBe(1);
    expect(genRings(sq(6.35))).toBe(0); // width = tool dia
    expect(genRings(sq(6.351))).toBe(1); // collapse 3.201, same as 6.35
    expect(genRings(rect(6.35, 20))).toBe(0); // segment degeneracy
    expect(genRings(rect(6.36, 20))).toBe(1);
    expect(genRings(sq(7.35), 3.675)).toBe(0); // allowance genWallOff
    expect(genRings(sq(7.36), 3.675)).toBe(1);
  });

  // Re-pinned v426elsemultiloopmarch: the else multi-loop march
  // now also prices the small loop's ring-0 ramp per level
  // (RECT635 +2.743 = hypot(27.300, drop) summed / feed), so
  // the priced-but-skipped bound grows by that ramp term.
  test("priced-but-skipped bound: entry per level + tail (starts 100 mm apart)", () => {
    expect(skipDelta(TRI11)).toBeCloseTo(12.907, 3);
    expect(skipDelta(SQ635)).toBeCloseTo(13.430, 3);
    expect(skipDelta(RECT635)).toBeCloseTo(16.293, 3); // + tail 27.300/30 + ring-0 ramp
    expect(skipDelta(SQ735, 3.675, true, 0.5)).toBeCloseTo(13.537, 3);
  });

  test("bound without starts: nominal approaches only", () => {
    expect(skipDelta(TRI11, 3.175, false)).toBeCloseTo(3.907, 3);
    expect(skipDelta(SQ635, 3.175, false)).toBeCloseTo(4.430, 3);
    expect(skipDelta(RECT635, 3.175, false)).toBeCloseTo(7.293, 3);
  });

  test("flown brackets price the same term (widening would under-price them)", () => {
    expect(skipDelta(TRI1101)).toBeCloseTo(12.908, 3);
    expect(skipDelta(SQ636)).toBeCloseTo(12.908, 3);
    expect(skipDelta(RECT636)).toBeCloseTo(16.296, 3);
  });
});
