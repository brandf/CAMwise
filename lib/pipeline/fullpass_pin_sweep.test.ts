// v428fullpasspinsweep: Dec 24 full-pass (de096a58) estimator/
// harness pin sweep, verify-first on v4 df1b5f28. Round 31/32
// already landed harness v24/v28 (fullpassadjudicate), kernel
// census and orient pins; reproduced remaining reds solo:
// 42 lib/pipeline estimator-family files, run_program_e2e,
// mcp_sessions_e2e (vcarve_feed_flown green on solo rerun —
// 5 s timeout under load, environmental; server chrome e2e =
// fix G, excluded; sim_validate eight_parts fresh 2 pins =
// named remainder, see M2 record).
//
// Decomposition (measured, this file): the 38 conventional-
// model unit suites build settings from a CFG with no
// adaptive_clearing key, so v428adaptivedefault (default ON)
// repriced every morph-eligible pocket by x1.1 and
// v428chipthinning divided by the chip factor (x1.020621 at
// 40% stepover) — net x1.077775 on the whole estPocket price,
// breaking exact conventional pins and est-vs-flown closeness
// legs. Those suites pin the conventional ring model against
// the conventional generator; adaptive pricing is pinned by
// adaptive_clearing/adaptive_default/chip_thinning + five-job
// stages/validation/harness. Adjudication: explicit
// adaptive_clearing: false in each suite CFG — every pin and
// assertion byte-identical, none weakened, no blind re-pin.
// The default-plan suites (drill_cliff, drill_multiplier,
// multipart_plan, stored_shrink_census, run_program_e2e) were
// re-pinned at adaptivedefault and missed by the chipthinning
// sweep: totals move down by the morph feed-up only, tools and
// rankings unmoved — re-pinned decomposed in M2.
// mcp_sessions_e2e still expects the stage-only registry;
// the server registry is stage + page (v428pagetools) +
// highlight (v428highlightmcp), as mcp.test.ts already pins.
//
// Run: bun test lib/pipeline/fullpass_pin_sweep.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import {
  chipThinningFeedFactor,
  type ToolplanConfig,
} from "../model/index.ts";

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

// descriptor_guard 30x20 rect fixture (pin 8.946 conventional).
const layer: PlanInputLayer = {
  layer: "X__POCKET",
  part: "X",
  operation: "pocket",
  start_depth: 0,
  cut_depth: 3,
  est: {
    area_mm2: 597.917,
    perimeter_mm: 100,
    min_width_mm: 20,
    depth_mm: 3,
    bbox_mm: [0, 0, 30, 20],
    loop_count: 1,
    shrink: 8,
    contour_sharp: 8,
    contour_round: 14.283,
    contour_round_joins: [
      [1.571, 9999],
      [1.571, 9999],
      [1.571, 9999],
      [1.571, 9999],
    ],
  },
};

function price(cfg: ToolplanConfig): number {
  const st = toolplanSettings(cfg);
  st._part_z_top = {};
  return estPocket(layer, makeEndmill(6.35, st), st);
}

const CONVENTIONAL_SUITES = [
  "admission_gap", "arm_sliver_ring", "bull_stepdown_est",
  "descriptor_fields_guard", "descriptor_guard",
  "else_multiloop_march", "else_sliver_ring",
  "est_finish_malformed_notch_asym", "est_pocket_bay_centre",
  "est_pocket_bay_host", "est_pocket_bay_mouth_connect",
  "est_pocket_else_mrr_cap", "est_pocket_hostile_tool",
  "est_pocket_kcap201", "est_pocket_mrr_bull_pitch",
  "est_pocket_mrr_wallband", "est_pocket_multiloop_bbox_gap",
  "est_pocket_multiloop_feedfac", "est_pocket_rapid_approach",
  "est_pocket_ring_collapse_count", "est_pocket_slot_collapse_cap",
  "est_pocket_slot_else_bull_pitch", "est_pocket_slot_mrr_cap",
  "est_pocket_slot_overcut", "est_tip_arcs_outer", "facing_est",
  "filled_first_seg_phase", "filled_one_frag_rapids",
  "filled_reclip_phase", "kept_cap", "layer_z_precision",
  "nested_consumer_guard", "nested_scalar_census",
  "pocket_bbox_shrink_precision", "ramp_horiz_3d",
  "record_count_guard", "shrink_guard", "shrink_trim_cap_census",
];

describe("full-pass pin sweep (v428fullpasspinsweep)", () => {
  test("decomposition: default = conventional x1.1/chip factor, off restores pin, cap1 = x1.1", () => {
    const conventional = price({ ...CFG, adaptive_clearing: false });
    expect(conventional).toBeCloseTo(8.946, 3);
    const factor = chipThinningFeedFactor(2.54, 6.35);
    expect(factor).toBeCloseTo(1.020621, 6);
    expect(price(CFG)).toBeCloseTo(conventional * (1.1 / factor), 9);
    expect(price({ ...CFG, adaptive_feed_up_max: 1 }))
      .toBeCloseTo(conventional * 1.1, 9);
  });

  test("pin consistency: conventional suites pin adaptive off, default-plan pins decomposed", () => {
    for (const name of CONVENTIONAL_SUITES) {
      const src = readFileSync(join(import.meta.dir, `${name}.test.ts`), "utf8");
      expect(src, name).toContain("adaptive_clearing: false");
      expect(src, name).toContain("v428fullpasspinsweep");
    }
    const read = (p: string) =>
      readFileSync(join(import.meta.dir, "..", "..", p), "utf8");
    const cliff = read("lib/pipeline/drill_cliff_pin.test.ts");
    for (const pin of ["337.5", "362.3", "371.8", "805.9", "871.3", "1034.6", "1038.3"])
      expect(cliff).toContain(pin);
    expect(read("lib/pipeline/drill_multiplier_pin.test.ts")).toContain("320.4");
    const multipart = read("lib/pipeline/multipart_plan.test.ts");
    for (const pin of ["5383.6", "5342.3", "319.3"])
      expect(multipart).toContain(pin);
    expect(multipart).not.toContain("5387.8");
    const stored = read("lib/pipeline/stored_shrink_census.test.ts");
    for (const pin of [
      "[214.5, 237.5, 202.2, 282.1]", "[213.2, 236.4, 200.8, 281]",
      "[685.9, 631.3, 674.6, 678.3]", "[685.2, 630.6, 673.9, 677.6]",
      "[5383.6, 5313.1, 5324.7, 6666.5]", "[5379.1, 5308.6, 5320.2, 6662]",
    ]) expect(stored).toContain(pin);
    expect(read("lib/design/run_program_e2e.test.ts")).toContain("153.2");
    const mcp = read("lib/app/mcp_sessions_e2e.test.ts");
    expect(mcp).toContain("pageToolDescriptors");
    expect(mcp).toContain("highlightToolDescriptors");
  });
});
