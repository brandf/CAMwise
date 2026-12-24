// Else-branch multi-loop ring march (v426elsemultiloopmarch —
// multiloopfilledcollapse §4.1 / filledmultiloopmarch §4.2).
//
// The else branch priced pure MRR whenever contours > 1: its
// ring march was single-contour guarded (bbox-derived count),
// so a merged layer of disparate loops paid the area sweep
// even with complete loop_rings records carrying each loop's
// perim/shrink/collapse. Census on base 92adf0bd (EM6.35
// feed30/plunge10/stepover2.54/stepdown3/gap5): loop A rect
// 80x80 (perim320 area6400 collapse40.026, generator flies 15
// rings, lengths 294.600..10.120 sum2285.400 — linear
// perim-8*d exact) + loop B rect 200x20 (perim440 area4000
// collapse10.026, 3 rings 414.600/394.280/373.960 sum1182.840).
// Merged min_width20 (tightest fold) slotR=10400/7600=1.368 —
// else branch. Base est depth3 163.6429396325459 = pure MRR
// cut 136.48293963254594 (10400/(30*2.54)) + entries/rapids/
// tail; the flown ring march is fullT 115.60887094153523
// (k>=1 lengths 2759.040 + per-loop ring-0 ramps
// hypot(294.6,3)+hypot(414.6,3), /30) + inter-ring feed
// 16 gaps*2.54/30 = 1.3546666666666667. Depth8 base
// 449.36881889763777 vs march fullT 346.82612897262544 +
// feed 4.064. Five stored bench jobs: 0 loop_rings in any
// job.json — zero stored delta expected.
//
// Fix form (single-loop else, per loop): complete validated
// loop_rings, island_count 0, merged shrink present, no ledge
// notch on any loop (filled loops stand down — their march
// needs the filled collapse, sibling slice); rings per loop
// at genWallOff+k*pitch while d < collapse_i and the linear
// length is positive (hostile collapse 9999 marches only to
// the length bound); cutT=min(mrrT,fullT), feedT outside the
// min, span/approaches unchanged. Absent/malformed/filled/
// island records price today byte-identical.
//
// Run: bun test lib/pipeline/else_multiloop_march.test.ts
import { describe, test, expect } from "bun:test";
import { estPocket, makeEndmill, toolplanSettings } from "./toolplan.ts";
import { pocketRings } from "../execution/toolpaths.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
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
const tool = makeEndmill(6.35, st);

type Ring = Record<string, unknown>;
const R = (perim: number, collapse: number, start: [number, number], notches: unknown[] = []): Ring =>
  ({ perim_mm: perim, shrink: 8, notches, collapse_mm: collapse, start_mm: start });
const A = R(320, 40.026, [0, 0]);
const B = R(440, 10.026, [100, 0]);

function layer(depth: number, rings: unknown, extra: Record<string, unknown> = {}) {
  return {
    layer: "POCKET", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: depth,
    est: {
      area_mm2: 10400, perimeter_mm: 760, shrink: 16, loop_count: 2,
      min_width_mm: 20, bbox_mm: [0, 0, 300, 80], depth_mm: depth,
      notches: [], loop_rings: rings, ...extra,
    },
  } as Parameters<typeof estPocket>[0];
}
const est = (depth: number, rings: unknown, extra?: Record<string, unknown>) =>
  estPocket(layer(depth, rings, extra), tool, st);

function genRings(w: number, h: number): number[] {
  const pts: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h]];
  const segs = pts.map((p, i) => {
    const q = pts[(i + 1) % 4]!;
    return { kind: "line" as const, p1: { x: p[0], y: p[1] }, p2: { x: q[0], y: q[1] } };
  });
  const outer = { loop: { layer: "", segs, closed: true }, pts: pts.map((p) => ({ x: p[0], y: p[1] })), islands: [] };
  return pocketRings(outer as Parameters<typeof pocketRings>[0], 3.175, tool.stepover_mm, 3.175)
    .rings.map((r) => (r.segs ?? []).reduce((a, s) =>
      a + (s.kind === "line" ? Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) : 0), 0));
}

describe("else-branch multi-loop ring march", () => {
  test("generator: 15 + 3 rings, linear lengths exact", () => {
    const a = genRings(80, 80), b = genRings(200, 20);
    expect(a.length).toBe(15);
    expect(b.length).toBe(3);
    expect(a.reduce((x, y) => x + y, 0)).toBeCloseTo(2285.4, 9);
    expect(b.reduce((x, y) => x + y, 0)).toBeCloseTo(1182.84, 9);
    expect(a[0]).toBeCloseTo(294.6, 9);
    expect(b[0]).toBeCloseTo(414.6, 9);
  });

  test("march replaces pure MRR: depth3 and depth8 exact", () => {
    // base 163.6429396325459 / 449.36881889763777 (pure MRR)
    expect(est(3, [A, B])).toBeCloseTo(144.123537608, 6);
    expect(est(8, [A, B])).toBeCloseTo(390.810128973, 6);
  });

  test("collapse boundary: ring at d == collapse does not march", () => {
    // B ring k=2 sits at d=8.255: collapse 8.255 -> 2 rings,
    // 8.256 -> 3 rings; delta = 373.960/30 + one feed gap.
    const two = est(3, [A, R(440, 8.255, [100, 0])]);
    const three = est(3, [A, R(440, 8.256, [100, 0])]);
    expect(three - two).toBeCloseTo(373.96 / 30 + 2.54 / 30, 9);
    expect(three).toBeCloseTo(est(3, [A, B]), 9);
  });

  test("hostile collapse 9999 marches only to the length bound", () => {
    expect(est(3, [R(320, 9999, [0, 0]), B])).toBeCloseTo(est(3, [A, B]), 9);
  });

  test("controls price today: absent / malformed / filled / island", () => {
    const absent = est(3, undefined);
    expect(absent).toBeCloseTo(161.84293963254595, 9);
    // perim-sum mismatch: records are not this layer's
    expect(est(3, [A, R(441, 10.026, [100, 0])])).toBeCloseTo(absent, 9);
    // island layer: march stands down (base pin with records)
    expect(est(3, [A, B], { island_count: 1 })).toBeCloseTo(163.6429396325459, 9);
    // ledge notch on B: filled loop stands down whole march
    const ledge = { width_mm: 4, mouth_mm: 4, orig_mm: 20, bbox_mm: [0, 0, 4, 8] };
    expect(est(3, [A, R(440, 10.026, [100, 0], [ledge])])).toBeCloseTo(149.8229396325459, 9);
    // merged shrink absent: stands down
    expect(est(3, [A, B], { shrink: undefined })).toBeCloseTo(163.6429396325459, 9);
  });

  test("cross-shift repeat + record unmutated", () => {
    const rings = [structuredClone(A), structuredClone(B)];
    const before = JSON.stringify(rings);
    expect(est(3, rings)).toBe(est(3, rings));
    expect(JSON.stringify(rings)).toBe(before);
  });
});
