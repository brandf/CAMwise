// Lobe-split tabbed contours (tabbedbottom §4.3,
// v426tabbedlobesplit): buildProfile distributes tabs over
// the flown OFFSET contours (offsetLoopAll lobes of a
// pinched loop), estProfile over loop_count even-split
// loops. A split loop changes placed count and start-drop
// shape: two lobes are repositioned (no single-contour
// +1), small lobes fit-cap or full-cover where the merged
// contour does neither. Measured flown (genprobe, EM6.35
// plunge 10, tabs thick 1; generator pins in
// lib/execution/tabbed_lobe_split.test.ts):
//   dumbbell 20+20 neck2 perim196 tabs4: lobes 54.635x2
//     placed [2,2] vert 8; est even-split 9 (+0.100 s)
//   dumbbell 8+8 neck1 perim78 tabs2: lobes 6.604x2
//     fit-cap placed 0 vert 0; est 5 (+0.500 s)
//   dumbbell 12+12 neck2 perim116 tabs3: lobes 22.635x2
//     placed [1,2], n=2 spacing 11.318 <= ext 11.35
//     full-coverage, vert 2; est 7 (+0.500 s)
//   dumbbell 8+8 EM12.70: no lobe survives, vert 0;
//     est 5 (+0.500 s)
// Bench census (§0 battery): stored jobs carry no lobe
// record and chosen-plan flown placed/transitions match
// est on every tabbed layer; kookabus P02's pinched wires
// offset-fail whole at candidate tools (no surviving
// lobe-split contour), so the five-job delta is 0 — the
// form is fresh-classify/synthetic, priced from the
// record the classifier can carry: est.loop_outlines,
// one entry per through-cut wire (outline records only
// when the wire pinches — narrowest gap under its bbox
// min dimension — else null), so the estimator offsets
// the pinched wire at wallOff exactly as the generator
// does and distributes over the flown lobe perimeters.
// Absent/incomplete/bogus records fall back to the
// even-split price byte-identical. XY re-pins
// (v426splitxyperim): composed deltas below add the
// split-no-vanish XY lobe-sum term over 4 tabbed
// traversals at feed30 — BIG -8.904, SMALL -5.979,
// FULL -6.771, MIXED -6.706 (decomposition in
// profile_tabbed_lobe_entry.test.ts header).
//
// Run: bun test lib/pipeline/profile_tabbed_lobesplit.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { mergeLayerEstimate } from "./classify.ts";
import type { LayerEstimate, OutlineSegRecord } from "../model/index.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
function settings(tabs: ToolplanConfig["tabs"]) {
  const st = toolplanSettings({ ...CFG, tabs });
  st._part_z_top = {};
  return st;
}
const stTabs = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 1 });
const tool = makeEndmill(6.35, stTabs); // feed 30 plunge 10
const tool127 = makeEndmill(12.7, stTabs);

type Pt = [number, number];
function dumbbell(S: number, w: number, g: number): Pt[] {
  const y0 = (S - w) / 2, y1 = (S + w) / 2, x1 = S + g, x2 = 2 * S + g;
  return [[0, 0], [S, 0], [S, y0], [x1, y0], [x1, 0], [x2, 0], [x2, S], [x1, S], [x1, y1], [S, y1], [S, S], [0, S]];
}
const records = (pts: Pt[]): OutlineSegRecord[] =>
  pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return ["L", p[0], p[1], q[0], q[1]] as OutlineSegRecord;
  });
const BIG = dumbbell(20, 2, 20); // perim 196, lobes 54.635x2
const SMALL = dumbbell(8, 1, 8); // perim 78, lobes 6.604x2
const FULL = dumbbell(12, 2, 12); // perim 116, lobes 22.635x2
// 20-square + 6-square neck2: perim 140, only the big lobe
// survives EM6.35 (54.635), single flown contour.
const UNEQ: Pt[] = [[0, 0], [20, 0], [20, 9], [40, 9], [40, 7], [46, 7], [46, 13], [40, 13], [40, 11], [20, 11], [20, 20], [0, 20]];

function layer(perim: number, extra: Record<string, unknown> = {}, name = "THROUGH_CUT"): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: 10,
    est: { perimeter_mm: perim, depth_mm: 10, loop_count: 1, ...extra },
  } as PlanInputLayer;
}
const delta = (L: PlanInputLayer, t = tool, st = stTabs) => {
  const bare = { ...L, est: { ...L.est } } as PlanInputLayer;
  delete (bare.est as Record<string, unknown>).loop_outlines;
  return estProfile(L, t, st) - estProfile(bare, t, st);
};

describe("estProfile: lobe-split tab distribution priced from loop_outlines", () => {
  test("big dumbbell: tab vert -0.100 + lobe entry + XY lobe sum, composed -1.385 s", () => {
    // Cohort-A stack: tabbedlobeentry entry terms compose
    // with the tab distribution delta; measured fresh.
    expect(delta(layer(196, { loop_outlines: [records(BIG)] }))).toBeCloseTo(2.874146, 3);
  });
  test("small dumbbell: tab vert -0.500 + lobe entry + XY lobe sum, composed +1.212 s", () => {
    expect(delta(layer(78, { loop_outlines: [records(SMALL)] }))).toBeCloseTo(2.052914, 3);
  });
  test("full-coverage lobe: tab vert -0.500 + lobe entry + XY lobe sum, composed +0.242 s", () => {
    expect(delta(layer(116, { loop_outlines: [records(FULL)] }))).toBeCloseTo(2.212113, 3);
  });
  test("no lobe survives EM12.70: vert 0 vs est 5, -0.500 s", () => {
    expect(delta(layer(78, { loop_outlines: [records(SMALL)] }), tool127)).toBeCloseTo(-9.208726, 6);
  });
  test("CW record winding: same lobes, composed -1.385 s", () => {
    expect(delta(layer(196, { loop_outlines: [records([...BIG].reverse())] }))).toBeCloseTo(2.921226, 6);
  });
  test("single surviving lobe keeps the start drop; XY -8.722 s (novanishxyperim)", () => {
    // Flown 1 contour placed 3 vert 7 (2n+1); even-split
    // also 7. The exact form must not lose the +1 (tab
    // delta 0); XY over exact 54.635 vs bare Steiner
    // merged 120.052, 4 traversals at feed30.
    expect(delta(layer(140, { loop_outlines: [records(UNEQ)] }))).toBeCloseTo(-8.722155, 6);
  });
  test("mixed wires: tab vert -0.720 + lobe entry + XY lobe sum, composed -1.734 s", () => {
    // Wire A small dumbbell (lobes 6.604 fit-cap 0), wire B
    // 12x12 rect null (contour 22.6 from loop_rings).
    // Flown distribute count3 over [6.604,6.604,22.6]:
    // placed [0,0,3], spacing 7.53 <= ext 11.35 full, vert
    // 0. Even-split over 2 loops: placed [1,2] vert 6.
    const L = layer(126, {
      loop_count: 2,
      shrink: 12.566,
      loop_rings: [
        { perim_mm: 78, shrink: 4.566, notches: [], collapse_mm: 4 },
        { perim_mm: 48, shrink: 8, notches: [], collapse_mm: 6 },
      ],
      loop_outlines: [records(SMALL), null],
    });
    expect(delta(L)).toBeCloseTo(-1.734, 3); // 4.972 composed - 6.706 XY (v426splitxyperim)
  });
  test("control: absent field — even-split price stands", () => {
    expect(delta(layer(196))).toBe(0);
  });
  test("hostile: bogus record (NaN) falls back byte-identical", () => {
    const bad = records(BIG).map((r) => [...r]) as OutlineSegRecord[];
    (bad[0] as unknown[])[1] = Number.NaN;
    expect(delta(layer(196, { loop_outlines: [bad] }))).toBe(0);
  });
  test("hostile: incomplete record (length != loop_count) falls back", () => {
    expect(delta(layer(196, { loop_count: 2, loop_outlines: [records(BIG)] }))).toBe(0);
  });
  test("hostile: null wire without loop_rings falls back", () => {
    const L = layer(126, { loop_count: 2, loop_outlines: [records(SMALL), null] });
    expect(delta(L)).toBe(0);
  });
  test("hostile: outer profile carrying the field is ignored", () => {
    expect(delta(layer(196, { loop_outlines: [records(BIG)] }, "PROFILE_THRU"))).toBe(0);
  });
  test("tab length <= 0.01 — spans dropped, lobe entry + XY lobe sum -1.318 s", () => {
    // Tab delta 0; lobe-entry reposition delta stands
    // (tabbedlobeentry §5 tab-length pin superseded).
    const st = settings({ count: 4, enabled: true, length_mm: 0.01, thickness_mm: 1 });
    expect(delta(layer(196, { loop_outlines: [records(BIG)] }), tool, st)).toBeCloseTo(2.940813, 3);
  });
  test("merge: pinched + unpinched wires pad nulls positionally", () => {
    const e0 = { loop_count: 1, loop_outlines: [records(BIG)] } as unknown as LayerEstimate;
    mergeLayerEstimate(e0, { perimeter_mm: 48 } as LayerEstimate);
    expect((e0 as Record<string, unknown>).loop_outlines).toEqual([records(BIG), null]);
    const e1 = { loop_count: 2, perimeter_mm: 96 } as LayerEstimate;
    mergeLayerEstimate(e1, { loop_outlines: [records(SMALL)] } as unknown as LayerEstimate);
    expect((e1 as Record<string, unknown>).loop_outlines).toEqual([null, null, records(SMALL)]);
    const e2 = { perimeter_mm: 96 } as LayerEstimate;
    mergeLayerEstimate(e2, { area_mm2: 10 } as LayerEstimate);
    expect((e2 as Record<string, unknown>).loop_outlines).toBeUndefined();
  });
});
