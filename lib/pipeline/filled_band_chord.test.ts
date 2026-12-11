// v426filledbandchord (filledislandclip §4.2): the filled-only
// band model keeps its chord over-price on edge-slot ledges.
// estPocketFilled's band treats each ledge group as a strip
// spanning the pocket on the band's cross axis: a 2x4 slot in
// one edge splits EVERY ring into two straddle arcs and prices
// a 2*alongLen chord per ring, where the generator's ringRuns
// clips each ring against the finite ledge rect (dist >=
// toolR - 0.01) — only the rings that actually reach the slot
// split, their chord flies only when ledge-safe (else the run
// flattens backward, no chord), and inner rings are closed
// runs with no chord at all. The interval ring model
// (v426filledislandclip) prices exactly that, but only with
// valid island records; filled-only layers stay on the band.
//
// Census Dec 10, 2026 (five bench stored jobs, 61 layers):
// 2 notch layers, 1 single-loop (the filled dispatch form) —
// kookabus P01_P01__POCKET_D18.80, two 60.5x1.6 divider ledges
// with a 12 mm gap, no islands. That divider form is the only
// production filled-only instance; every candidate tool with
// dia > 1.6 prices it through the band today.
//
// Synth flown anchors (generator primitives, probe in battery
// log): 60x40 pocket, depth 6, EM6.35 (feed 30, plunge 10,
// stepdown 3, stepover 2.54, gap 5, allowance 0), buildPocket
// moves priced rapid 50 / vertical feed at plunge / other feed
// 3D at feed. Base band est vs flown:
//   top-edge 2x4 slot      136.069 vs 117.705 (+18.36)
//   left-edge 4x2 slot     149.367 vs 116.776 (+32.59)
//   deep top slot to y=18  133.388 vs 111.796 (+21.59)
//   divider slots (gap 6)  148.211 vs 138.763 (+9.45)
//   two top-edge slots     145.949 vs 123.151 (+22.80)
//   small 20x16 top slot    15.226 vs  11.408 (+3.82)
// The est must land near flown per form, not merely drop.
// Divider residual (measured M2): interval est 141.707,
// +2.94 — the 1.71 mm divider fragment on ring 5 prices a
// full entry, but the generator's 2 mm clipRing sampler
// never samples it (no sample point passes the keep test),
// so it flies nothing there; the 0.77 mm ring-6 fragment a
// sample does hit flies. Sampler-missed fragment entry is
// a filed residual, not the band chord this slice prices,
// so the divider pin carries the wider bound. Production
// geometry (D18.80 divider at 133x99.5, depth 18.8, flown
// from buildPocket on the rect-divider outline): EM9.53
// flown 1970.293 / EM12.70 1390.968 / EM19.05 796.346;
// band est errs +6.77 / +30.02 / +40.90, interval must
// land within 2% on each.
//
// Run: bun test lib/pipeline/filled_band_chord.test.ts (pure).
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

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est };
}

const BASE: PlanInputLayer["est"] = {
  area_mm2: 2392, perimeter_mm: 208, min_width_mm: 40, depth_mm: 6,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
  notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, 36, 31, 40] }],
};

describe("filled-only band chord over-price (v426filledbandchord)", () => {
  test("top-edge 2x4 slot: est near flown 117.705", () => {
    const got = estPocket(layer(BASE), tool, st);
    expect(Math.abs(got - 117.705)).toBeLessThan(2.0);
  });

  test("left-edge 4x2 slot: est near flown 116.776", () => {
    const got = estPocket(layer({
      ...BASE,
      notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [0, 19, 4, 21] }],
    }), tool, st);
    expect(Math.abs(got - 116.776)).toBeLessThan(2.0);
  });

  test("deep top slot (ledge to y=18): est near flown 111.796", () => {
    const got = estPocket(layer({
      ...BASE, area_mm2: 2312, perimeter_mm: 244,
      notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 48, bbox_mm: [28, 18, 32, 40] }],
    }), tool, st);
    expect(Math.abs(got - 111.796)).toBeLessThan(2.0);
  });

  test("divider slots (production form): est near flown 138.763", () => {
    const got = estPocket(layer({
      ...BASE, area_mm2: 2313.6, perimeter_mm: 308,
      notches: [
        { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 55.6, bbox_mm: [0, 18.2, 27, 19.8] },
        { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 55.6, bbox_mm: [33, 18.2, 60, 19.8] },
      ],
    }), tool, st);
    expect(Math.abs(got - 138.763)).toBeLessThan(3.5);
  });

  test("two top-edge slots: est near flown 123.151", () => {
    const got = estPocket(layer({
      ...BASE, area_mm2: 2384, perimeter_mm: 216,
      notches: [
        { width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [14, 36, 16, 40] },
        { width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [44, 36, 46, 40] },
      ],
    }), tool, st);
    expect(Math.abs(got - 123.151)).toBeLessThan(2.0);
  });

  test("small 20x16 top slot: est near flown 11.408", () => {
    const got = estPocket(layer({
      area_mm2: 314, perimeter_mm: 78, min_width_mm: 16, depth_mm: 6,
      bbox_mm: [0, 0, 20, 16], shrink: 8, loop_count: 1,
      notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 8, bbox_mm: [9, 13, 11, 16] }],
    }), tool, st);
    expect(Math.abs(got - 11.408)).toBeLessThan(1.0);
  });

  test("production divider geometry: within 2% of flown per tool", () => {
    const est: PlanInputLayer["est"] = {
      area_mm2: 13032.435, perimeter_mm: 705.283, min_width_mm: 99.5,
      depth_mm: 18.8, bbox_mm: [0, 0, 133, 99.5], shrink: 8, loop_count: 1,
      notches: [
        { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 122.6, bbox_mm: [72.5, 64, 133, 65.6] },
        { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 122.6, bbox_mm: [0, 64, 60.5, 65.6] },
      ],
    };
    for (const [dia, flown] of [[9.53, 1970.293], [12.7, 1390.968], [19.05, 796.346]] as const) {
      const got = estPocket(
        { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 18.8, est },
        makeEndmill(dia, st), st,
      );
      expect(Math.abs(got - flown) / flown).toBeLessThan(0.02);
    }
  });

  test("control: invalid island records price filled-only, byte-identical", () => {
    const filledOnly = estPocket(layer(BASE), tool, st);
    // Count without records / records short of count / bogus
    // outward / degenerate bbox: never invented (the contour
    // guard form); the filled-only model prices them all.
    expect(estPocket(layer({ ...BASE, island_count: 1 }), tool, st))
      .toBe(filledOnly);
    expect(estPocket(layer({
      ...BASE, island_count: 2,
      islands: [{ perim_mm: 12 * Math.PI, bbox_mm: [8, 8, 20, 20], start_mm: [20, 14], outward_mm: [1, 0] }],
    }), tool, st)).toBe(filledOnly);
    expect(estPocket(layer({
      ...BASE, island_count: 1,
      islands: [{ perim_mm: 12 * Math.PI, bbox_mm: [8, 8, 20, 20], start_mm: [20, 14], outward_mm: [0, 0] }],
    }), tool, st)).toBe(filledOnly);
    expect(estPocket(layer({
      ...BASE, island_count: 1,
      islands: [{ perim_mm: 10, bbox_mm: [10, 10, 10, 20], start_mm: [10, 15], outward_mm: [1, 0] }],
    }), tool, st)).toBe(filledOnly);
  });

  test("hostile: degenerate / covering / far ledge bboxes stay finite", () => {
    for (const bbox of [
      [30, 20, 30, 20], // point ledge
      [0, 0, 60, 40], // ledge covering the pocket: rings clip away
      [1000, 1000, 1002, 1004], // stored-hand far ledge
      [31, 40, 29, 36], // inverted bbox
    ] as [number, number, number, number][]) {
      const got = estPocket(layer({
        ...BASE,
        notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: bbox }],
      }), tool, st);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeGreaterThanOrEqual(0);
    }
  });
});
