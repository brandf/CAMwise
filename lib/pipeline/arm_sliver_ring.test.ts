// v426armsliverring (elsesliverring §4.1): orthogonal non-rect
// arm sliver. L/U slot forms fly a sliver ring at
// d in (minWidth/2, minWidth/2+0.025) (L 60x40 arm20,
// d2=10.013: est 16.437 vs flown 20.397, ratio 0.806;
// U: 20.436 vs 25.730) but T/plus/C forms with identical
// shrink/perim/bbox record shapes fly none (16.437 vs flown
// 16.273, the standing slot systematic). Census (probe.ts,
// toolpathsEnvelope, depth 3, feed 30, plunge 10, gap 5):
// the existing loop_rings collapse_mm separates them —
// offsetLoop forms past arm half-width on L/U/rect/Lthin12
// (emitted collapse = half+0.026) and stops at half on
// T/plus/C (emitted half+0.001). Window edge is strict:
// L forms at half+0.0249, not at half+0.025 (flown 16.272);
// U/rect form at exactly +0.025 — a measure-zero edge the
// strict window leaves to elsesliverring's rect-fill term.
// Rect-fill forms are excluded here (elsesliverring owns
// them; stacked trees must not double-count).
//
// Flown anchors: L d2=10.013 20.397 (exact-half 16.274,
// past-window 16.272); U d2=10.013 25.730; Lthin12 arm12
// d2=6.013 21.808; L depth6 d2=10.013 35.906.
//
// Run: bun test lib/pipeline/arm_sliver_ring.test.ts (pure).
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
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
const em = (dia: number, stepover?: number) => ({
  ...makeEndmill(dia, st),
  feed_mm_s: 30,
  plunge_mm_s: 10,
  stepdown_mm: 3,
  ...(stepover !== undefined ? { stepover_mm: stepover } : {}),
});

function layer(est: PlanInputLayer["est"], depth = 3): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: depth, est };
}

// Orthogonal arm form: bbox 60x40, perim 200, shrink 8,
// minWidth 20 (arm), slotR 0.8. collapse is the classifier's
// emitted loop_rings value (ceil 3dp).
const arm = (area: number, collapse: number | null): PlanInputLayer["est"] => ({
  area_mm2: area, perimeter_mm: 200, min_width_mm: 20,
  depth_mm: 3, bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1, notches: [],
  ...(collapse === null
    ? {}
    : { loop_rings: [{ perim_mm: 200, shrink: 8, notches: [], collapse_mm: collapse }] }),
});
const L = (collapse: number | null) => arm(1600, collapse);
const so = (d2: number) => (d2 - 4.765) / 2; // EM9.53 toolR 4.765, ring k=2

describe("arm sliver ring past minWidth/2 (v426armsliverring)", () => {
  test("L arm20 collapse 10.026 d2=10.013: est near flown 20.397, not 16.437", () => {
    const got = estPocket(layer(L(10.026)), em(9.53, so(10.013)), st);
    expect(Math.abs(got - 20.397)).toBeLessThan(0.25);
  });

  test("U arm20 collapse 10.026 d2=10.013: est near flown 25.730, not 20.436", () => {
    const est = { ...arm(2000, 10.026), perimeter_mm: 240,
      loop_rings: [{ perim_mm: 240, shrink: 8, notches: [], collapse_mm: 10.026 }] };
    const got = estPocket(layer(est), em(9.53, so(10.013)), st);
    expect(Math.abs(got - 25.730)).toBeLessThan(0.25);
  });

  test("Lthin arm12 collapse 6.026 d2=6.013: est near flown 21.808, not 16.903", () => {
    const est: PlanInputLayer["est"] = {
      area_mm2: 1056, perimeter_mm: 200, min_width_mm: 12,
      depth_mm: 3, bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1, notches: [],
      loop_rings: [{ perim_mm: 200, shrink: 8, notches: [], collapse_mm: 6.026 }],
    };
    const got = estPocket(layer(est), em(9.53, so(6.013)), st);
    expect(Math.abs(got - 21.808)).toBeLessThan(0.25);
  });

  test("L depth6 two levels d2=10.013: est near flown 35.906, not 27.690", () => {
    const got = estPocket(layer({ ...L(10.026), depth_mm: 6 }, 6), em(9.53, so(10.013)), st);
    expect(Math.abs(got - 35.906)).toBeLessThan(0.4);
  });

  test("T/plus collapse 10.001 fly no sliver: byte-identical 16.437", () => {
    expect(estPocket(layer(L(10.001)), em(9.53, so(10.013)), st)).toBeCloseTo(16.437, 2);
  });

  test("exact-half and past-window and strict edge: 16.438 / 16.435 / 16.435", () => {
    expect(estPocket(layer(L(10.026)), em(9.53, so(10.0)), st)).toBeCloseTo(16.438, 2);
    expect(estPocket(layer(L(10.026)), em(9.53, so(10.026)), st)).toBeCloseTo(16.435, 2);
    // L does not form at exactly half+0.025 (flown 16.272).
    expect(estPocket(layer(L(10.026)), em(9.53, so(10.025)), st)).toBeCloseTo(16.435, 2);
  });

  test("absent / NaN / degenerate-9999 collapse: byte-identical 16.437", () => {
    expect(estPocket(layer(L(null)), em(9.53, so(10.013)), st)).toBeCloseTo(16.437, 2);
    expect(estPocket(layer(L(NaN)), em(9.53, so(10.013)), st)).toBeCloseTo(16.437, 2);
    expect(estPocket(layer(L(9999)), em(9.53, so(10.013)), st)).toBeCloseTo(16.437, 2);
    expect(estPocket(layer(L(-5)), em(9.53, so(10.013)), st)).toBeCloseTo(16.437, 2);
  });

  // Drain stack2 landing composition: elsesliverring landed
  // in the same stack and owns this rect-fill form — the
  // composed price is its sliver-ring price 20.521 (flown
  // 20.397, else_sliver_ring slot 80x20 pin), not the
  // arm-only exclusion price 16.437.
  test("rect-fill slot form excluded (elsesliverring owns it): 20.521 composed", () => {
    const est: PlanInputLayer["est"] = {
      area_mm2: 1600, perimeter_mm: 200, min_width_mm: 20,
      depth_mm: 3, bbox_mm: [0, 0, 80, 20], shrink: 8, loop_count: 1, notches: [],
      loop_rings: [{ perim_mm: 200, shrink: 8, notches: [], collapse_mm: 10.026 }],
    };
    expect(estPocket(layer(est), em(9.53, so(10.013)), st)).toBeCloseTo(20.521, 2);
  });

  test("cross-shift control EM6.35 std (no ring in window): 22.278", () => {
    expect(estPocket(layer(L(10.026)), em(6.35), st)).toBeCloseTo(22.278, 2);
  });
});
