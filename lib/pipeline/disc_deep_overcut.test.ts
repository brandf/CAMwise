// Disc/rect island keep threshold at deep overcut
// (hostfilledchild §4.3, v426discdeepovercut).
//
// pocketRings clips a ring against the island only when
// ringIslandGap < wallOff - 0.01; the gap is >= 0 always
// (0 for a chord inside the island), so at wallOff < 0.01
// the gate never fires and every ring flies whole through
// the island — islandKeep's interior test is unreachable
// there. The estimator instead blocked a disc of radius
// t = islandR + wallOff - 0.01 (classify / classifyRect)
// and, for a rect island, the interior slab at g <= 0,
// pricing clipped runs + re-entries the generator never
// flies (and dropping ring length it does fly).
//
// Census (battery_v426discdeepovercut_2026-12-11.log §0,
// EM6.35 feed 30 plunge 10 stepover 2.54 stepdown 3,
// depth 3, generator toolpathsEnvelope flown):
//   rect 80x60 / island C15: oc3.5 est 99.147 flown
//     88.610; oc6 est 109.808 flown 99.020.
//   circle R40 / island C15: oc3.5 est 82.161 flown
//     90.298; oc6 est 94.373 flown 99.745.
//   rect 80x60 / island R30x30: oc3.5 est 93.847 flown
//     89.991; oc6 est 104.579 flown 100.402.
//   Controls oc0/oc3 (wallOff > 0.01) match flown +0.2
//     (nominal approach) and must stay byte-identical.
// Fix: no island blocking when wallOff < 0.01 (t = 0;
// rect-island slab only at g > 0). Boundary wallOff ==
// 0.01 keeps today's model (generator knife-edge there:
// re-clip drops inner runs, flown 65.661 rect form —
// filed residual, not priced here).
//
// v428estimatorisland re-pin: island contours now price
// at wallOff (generator form since v428v25test16sim), so
// the oc3.5 / oc3 / boundary / negative pins drop by the
// contour delta (2 trav * F*(overcut+0.01)/feed + start
// shift) and the flown anchors below are fresh buildPocket
// moves (rapid 50 / plunge 10 / feed 30, arc-true): est
// sits flown +0.2..0.6 as before (oc6 included: the
// aggregate cap contour bound at max(0, genWallOff)
// moves those pins too). No-overcut
// controls byte-identical.
//
// Run: bun test lib/pipeline/disc_deep_overcut.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

const islC15 = {
  perim_mm: 94.248,
  bbox_mm: [35, 35, 65, 65] as [number, number, number, number],
  start_mm: [65, 50] as [number, number],
  outward_mm: [1, 0] as [number, number],
};
const islR30 = {
  perim_mm: 120,
  bbox_mm: [35, 35, 65, 65] as [number, number, number, number],
  start_mm: [65, 50] as [number, number],
  outward_mm: [1, 0] as [number, number],
};

function rectLayer(island: object): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: 4800 - Math.PI * 225,
      perimeter_mm: 280,
      min_width_mm: 60,
      depth_mm: 3,
      corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [10, 20, 90, 80],
      shrink: 8,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [island],
      start_mm: [10, 20],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

function circLayer(): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: Math.PI * (1600 - 225),
      perimeter_mm: 251.327,
      min_width_mm: 80,
      depth_mm: 3,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [islC15],
      start_mm: [90, 50],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

const est = (l: PlanInputLayer, oc: number) =>
  estPocket(l, tool, st, null, 0, oc);

describe("disc island deep overcut (v426discdeepovercut)", () => {
  // Flown-anchored: post-fix pins sit flown +0.2..0.6
  // (nominal approach + contour Steiner residual).
  const deep: [string, () => PlanInputLayer, number, number, number][] = [
    ["rect/C15 oc3.5", () => rectLayer(islC15), 3.5, 87.07, 87.31612],
    ["rect/C15 oc6", () => rectLayer(islC15), 6, 96.383, 96.9663],
    ["circ/C15 oc3.5", circLayer, 3.5, 88.758, 88.959771],
    ["circ/C15 oc6", circLayer, 6, 97.108, 97.309196],
    ["rect/R30 oc3.5", () => rectLayer(islR30), 3.5, 88.455, 89.032565],
    ["rect/R30 oc6", () => rectLayer(islR30), 6, 97.479, 98.682605],
  ];
  for (const [name, mk, oc, flown, pin] of deep) {
    test(`${name}: rings fly whole, no island clip (flown ${flown})`, () => {
      const got = est(mk(), oc);
      expect(Math.abs(got - flown) / flown).toBeLessThan(0.02);
      expect(got).toBeCloseTo(pin, 3);
    });
  }

  test("controls wallOff > 0.01 byte-identical to base", () => {
    expect(est(rectLayer(islC15), 0)).toBeCloseTo(84.864907, 6);
    expect(est(rectLayer(islC15), 3)).toBeCloseTo(97.496014, 6); // contour at wallOff 0.165 (v428estimatorisland)
    expect(est(circLayer(), 0)).toBeCloseTo(64.263813, 6);
    expect(est(circLayer(), 3)).toBeCloseTo(76.50757, 6); // contour at wallOff 0.165
    expect(est(rectLayer(islR30), 0)).toBeCloseTo(81.664678, 6);
  });

  test("boundary oc3.155 (wallOff = 0.01) keeps base model", () => {
    expect(est(rectLayer(islC15), 3.155)).toBeCloseTo(103.398301, 6); // contour at wallOff 0.01
    expect(est(circLayer(), 3.155)).toBeCloseTo(76.805942, 6); // contour at wallOff 0.01
  });

  test("hostile overcut: NaN refused to 0 (hostile-param guard), huge finite, negative base", () => {
    // Suite-debt chunk10: estPocket hostile guard returns 0
    // on non-finite overcut (wallOff NaN flies 0 rings).
    expect(est(rectLayer(islC15), NaN)).toBe(0);
    expect(Number.isFinite(est(rectLayer(islC15), 1e6))).toBe(true);
    expect(est(rectLayer(islC15), -1)).toBeCloseTo(87.131927, 6); // contour at wallOff 4.175, longer
  });

  test("cross-shift: repeat + interleaved control identical", () => {
    const a = est(rectLayer(islC15), 3.5);
    est(rectLayer(islC15), 0);
    expect(est(rectLayer(islC15), 3.5)).toBe(a);
  });
});
