// V4.16 pocket-side start_mm port — D0.60 gap anchor (filed, NOT fixed here).
//
// The F6 slice ported start_mm to the PROFILE side only; this slice was
// briefed to port the same mechanism to the POCKET side (estPocket
// multi-loop, e.g. D0.60's 11 loops). The first-hand measurement
// (battery_v424pocket_startmm §1.2–§1.3, decompose_pocket.ts on the base
// tree f0642bd) REFUTES the port as a standalone slice:
//
//   D0.60 est 1251.7 vs motion 1038.272 -> gap +213.43 s, decomposing
//   EXACTLY as cut +0.60 / plunge +209.94 / rapids +2.89.
//   - The gap is 98% PLUNGE over-price, not inter-loop rapids.
//   - The rapids gap is a near-cancellation: vertical +11.23 (the est
//     charges 11 loops x 3 levels = 33 retracts; the generator enters
//     9 times/level) against horizontal -8.34 (nominal 10 mm vs the
//     true 747.07 mm of inter-loop + re-entry jumps).
//   - Pricing the horizontals from starts alone would move the rapids
//     gap +2.89 -> +7.03 and the layer +213.43 -> +217.58: the ONLY
//     multi-loop pocket layer in all five jobs gets WORSE. Do NOT
//     "fix" this test that way.
//   - The real fix is the ENTRY-COUNT fix (filed follow-up): price
//     plunges + vertical retracts + horizontal approaches per actual
//     clearance entry (9/level on D0.60: 8 cutting loops, knowable
//     from loop_rings collapse_mm > genWallOff, + 1 re-entry from a
//     filled loop's extra run, generator-side). It must move all
//     three terms together; any one alone makes the layer worse.
//
// This test pins the layer total so the entry-count slice has a
// regression anchor: it goes green only when the entry-count fix
// lands (predicted est ~1038.9: cut 29.59 + plunge 943.82 + rapids
// 65.46). It is RED on the base tree by design — committed as the
// anchor, not as a passing test.
//
// Motion: decompose_pocket.ts on the base tree (home config, job
// ~/workspace/v424pocket-startmm-probe/home/jobs/kookabus):
//   motion total 1038.272 = cut 28.994 + plunge 943.82 + rapids 65.458
//   (27 vertical + 27 horizontal rapids, 27 plunge feeds, 3 ops).
// The est below is the classifier's exact emission for the layer
// (copied from that job's job.json), so planTools prices it at
// exactly the plan's 1251.7 through the pure path.
//
// Run: bun test lib/pipeline/pocket_startmm.test.ts
import { describe, test, expect } from "bun:test";
import { planTools, toolplanSettings } from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

// Motion total for P02_P02__POCKET_D0.60, measured first-hand.
const MOTION_TOTAL_S = 1038.272;

// The classifier's exact est for the layer (from the kookabus plan).
const D060_EST = {
  "area_mm2": 19.385,
  "bbox_mm": [
    246.47,
    62.611,
    336.443,
    88.237
  ],
  "corner_angles_deg": [
    90,
    90,
    90,
    90,
    270,
    270,
    90,
    90,
    270,
    270,
    90,
    90,
    90,
    90,
    90,
    90,
    270,
    90,
    90,
    90,
    90,
    90,
    270,
    90,
    90,
    90,
    90,
    90,
    90,
    90,
    90,
    90,
    270,
    270,
    90,
    90,
    270,
    270,
    90,
    90,
    90,
    90,
    90,
    90,
    270,
    90,
    90,
    90,
    90,
    90,
    270,
    90,
    90,
    90,
    90,
    90,
    270,
    90,
    90,
    90,
    270,
    90,
    90,
    270,
    90,
    90,
    90,
    90,
    90,
    90,
    270,
    270,
    90,
    90,
    270,
    270,
    90,
    90,
    90,
    90,
    270,
    90,
    90,
    270,
    90,
    90
  ],
  "corner_radius_mm": 0,
  "depth_mm": 0.6,
  "inradius_mm": 0.206,
  "loop_count": 11,
  "loop_rings": [
    {
      "collapse_mm": 0.238,
      "notches": [
        {
          "bbox_mm": [
            42,
            27.386,
            43.106,
            27.944
          ],
          "mouth_mm": 0.567,
          "orig_mm": 2.67,
          "width_mm": 0.558
        },
        {
          "bbox_mm": [
            42,
            28.419,
            43.07,
            28.879
          ],
          "mouth_mm": 0.465,
          "orig_mm": 2.537,
          "width_mm": 0.461
        }
      ],
      "perim_mm": 12.509,
      "shrink": 8
    },
    {
      "collapse_mm": 0.238,
      "notches": [],
      "perim_mm": 8.357,
      "shrink": 8
    },
    {
      "collapse_mm": 0.238,
      "notches": [],
      "perim_mm": 8.357,
      "shrink": 8
    },
    {
      "collapse_mm": 0.482,
      "notches": [],
      "perim_mm": 5.777,
      "shrink": 8
    },
    {
      "collapse_mm": 0.165,
      "notches": [
        {
          "bbox_mm": [
            130.628,
            39.92,
            131.015,
            40.686
          ],
          "mouth_mm": 0.393,
          "orig_mm": 1.849,
          "width_mm": 0.387
        },
        {
          "bbox_mm": [
            129.981,
            39.92,
            130.299,
            40.661
          ],
          "mouth_mm": 0.322,
          "orig_mm": 1.756,
          "width_mm": 0.319
        }
      ],
      "perim_mm": 8.66,
      "shrink": 8
    },
    {
      "collapse_mm": 0.165,
      "notches": [],
      "perim_mm": 5.786,
      "shrink": 8
    },
    {
      "collapse_mm": 0.165,
      "notches": [],
      "perim_mm": 5.786,
      "shrink": 8
    },
    {
      "collapse_mm": 0.201,
      "notches": [],
      "perim_mm": 7.072,
      "shrink": 8
    },
    {
      "collapse_mm": 0.201,
      "notches": [],
      "perim_mm": 7.944,
      "shrink": 8
    },
    {
      "collapse_mm": 0.201,
      "notches": [
        {
          "bbox_mm": [
            106.802,
            50.871,
            107.738,
            51.343
          ],
          "mouth_mm": 0.48,
          "orig_mm": 2.26,
          "width_mm": 0.472
        },
        {
          "bbox_mm": [
            106.802,
            51.745,
            107.708,
            52.135
          ],
          "mouth_mm": 0.394,
          "orig_mm": 2.146,
          "width_mm": 0.39
        }
      ],
      "perim_mm": 10.585,
      "shrink": 8
    },
    {
      "collapse_mm": 0.201,
      "notches": [],
      "perim_mm": 7.944,
      "shrink": 8
    }
  ],
  "min_width_mm": 0.402,
  "notches": [
    {
      "bbox_mm": [
        247.1,
        63.086,
        248.206,
        63.644
      ],
      "mouth_mm": 0.567,
      "orig_mm": 2.67,
      "width_mm": 0.558
    },
    {
      "bbox_mm": [
        247.1,
        64.119,
        248.17,
        64.579
      ],
      "mouth_mm": 0.465,
      "orig_mm": 2.537,
      "width_mm": 0.461
    },
    {
      "bbox_mm": [
        335.728,
        75.62,
        336.115,
        76.386
      ],
      "mouth_mm": 0.393,
      "orig_mm": 1.849,
      "width_mm": 0.387
    },
    {
      "bbox_mm": [
        335.081,
        75.62,
        335.399,
        76.361
      ],
      "mouth_mm": 0.322,
      "orig_mm": 1.756,
      "width_mm": 0.319
    },
    {
      "bbox_mm": [
        311.902,
        86.571,
        312.838,
        87.043
      ],
      "mouth_mm": 0.48,
      "orig_mm": 2.26,
      "width_mm": 0.472
    },
    {
      "bbox_mm": [
        311.902,
        87.445,
        312.808,
        87.835
      ],
      "mouth_mm": 0.394,
      "orig_mm": 2.146,
      "width_mm": 0.39
    }
  ],
  "perimeter_mm": 88.777,
  "shrink": 88
};

const PLAN_CFG: ToolplanConfig = {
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
  tabs: { count: 3, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

describe("planTools: D0.60 multi-loop pocket prices per actual entry", () => {
  test("EM0.50 at overcut 0.049, priced within ±2 s of motion 1038.272", () => {
    const st = toolplanSettings(PLAN_CFG);
    const layers = [
      {
        layer: "P02_P02__POCKET_D0.60",
        operation: "pocket",
        part: "P02_P02",
        start_depth: 0,
        cut_depth: 0.6,
        segment_count: 86,
        est: D060_EST,
      },
    ] as never;
    const { plans, error } = planTools(
      layers,
      st,
      46.0,
      { P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 },
      null,
    );
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    const entry = plans[0]!.layers[0]!;
    expect((entry as any).tool_id).toBe("EM0.50");
    expect(Math.abs((entry as any).seconds - MOTION_TOTAL_S)).toBeLessThanOrEqual(2);
  });
});
