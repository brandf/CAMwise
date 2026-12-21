// v426ringfeedangles: corner_angles_deg consumer guard.
//
// Census (battery_v426ringfeedangles_2026-12-10.log §0): the
// field's only consumers are ringFeedFactor and the island
// branch's circular/rectangular admission in toolplan.ts
// (mergeLayerEstimate already Array.isArray-guards both sides;
// the classifier emits finite degrees in (0, 360] rounded to
// 3dp, [] for a lone circle). Both consumers read the field
// raw, so a stored/hand-written est could:
//   - throw: ringFeedFactor on a number/boolean/object field
//     ("not iterable"), island admission on a string/object
//     field ("angles.every is not a function");
//   - charge by coercion: string entries ["90",...] price the
//     sqrt(2) ring-feed factor and admit the rectangular
//     island model (84.865 vs the 63.062 MRR fallback);
//   - charge through the all-lines check: a NaN/undefined/
//     Infinity entry makes the tan sum NaN, and
//     Math.abs(NaN - shrink) > 0.05 is false, so the check
//     passes and sqrt(2) charges; a NaN LAST entry (the first
//     vertex) makes the factor itself NaN, poisoning the price;
//   - charge by periodic alias: -270 / 450 entries contribute
//     the same tan term as 90, so [-270,-270,-270,90] and
//     [450,450,450,90] charge sqrt(2) on bogus angles;
//   - invent a circular outer: {length: 0} reads as [] in the
//     island admission and prices the circular model (67.849)
//     on a rectangular record.
// Fix contract: a plausible field is an array of finite
// numbers in [0, 360] (0 and 360 are the classifier's own
// 3dp roundings of a hairpin/reflex angle); anything else
// prices the absent-field fallback — factor 1.0, island MRR —
// never [] (which would invent the circular model). Legit
// forms (absent, [], [90x4], reflex 270, sharp first corner,
// a large merged set) price byte-identical.
//
// Run: bun test lib/pipeline/ring_feed_angles_guard.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  ringFeedFactor,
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

function feedLayer(angles: unknown, shrink = 8, loops = 1): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      perimeter_mm: 160,
      area_mm2: 1600,
      depth_mm: 3,
      shrink,
      loop_count: loops,
      corner_angles_deg: angles,
    },
  } as unknown as PlanInputLayer;
}

// Rect 80x60 / island circle R15 (est_pocket_island_outer_rect
// fixture): legit rect admission 84.864907, absent-field MRR
// fallback 63.922436, circular-model price 67.848598.
function islandLayer(angles: unknown): PlanInputLayer {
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
      corner_angles_deg: angles,
      bbox_mm: [10, 20, 90, 80],
      shrink: 8,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 94.248,
          bbox_mm: [35, 35, 65, 65],
          start_mm: [65, 50],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [10, 20],
      winding_ccw: true,
    },
  } as unknown as PlanInputLayer;
}

describe("ringFeedFactor corner_angles_deg guard (v426ringfeedangles)", () => {
  test("legit controls stand: [90x4] sqrt(2), absent/[] 1.0, reflex, sharp, large set", () => {
    expect(ringFeedFactor(feedLayer([90, 90, 90, 90]))).toBeCloseTo(Math.SQRT2, 12);
    expect(ringFeedFactor(feedLayer(undefined))).toBe(1.0);
    expect(ringFeedFactor(feedLayer([]))).toBe(1.0);
    // Reflex first vertex: tan sum 2+2+2-2 = 4 = shrink.
    expect(ringFeedFactor(feedLayer([90, 90, 90, 270], 4))).toBeCloseTo(Math.SQRT2, 12);
    // Plausible-but-large: a 2-degree first corner is geometry,
    // not bogus — factor 1/sin(1deg) stands.
    const sharpShrink = 6 + 2 * Math.tan((89 * Math.PI) / 180);
    expect(ringFeedFactor(feedLayer([90, 90, 90, 2], sharpShrink))).toBeCloseTo(57.298688498550185, 9);
    // Large merged set: 5000 right angles over 10 loops.
    expect(ringFeedFactor(feedLayer(Array(5000).fill(90), 10000, 10))).toBeCloseTo(Math.SQRT2, 12);
  });

  test("non-array field: factor 1.0, never throws", () => {
    for (const bad of [90, true, {}, { length: 0 }, "90", null]) {
      expect(ringFeedFactor(feedLayer(bad))).toBe(1.0);
    }
  });

  test("malformed entries: factor 1.0, never charges by coercion/alias/NaN-check", () => {
    const bad: unknown[][] = [
      ["90", "90", "90", "90"], // string coercion
      [NaN, 90, 90, 90], // NaN sum passes the all-lines check
      [undefined, 90, 90, 90],
      [Infinity, 90, 90, 90],
      [null, 90, 90, 90],
      [true, true, true, 90],
      ["x", 90, 90, 90], // mixed valid + hostile
      [-270, -270, -270, 90], // periodic alias of 90
      [450, 450, 450, 90],
      [90, 90, 90, NaN], // first vertex NaN: factor was NaN
      [90, 90, 90, "90"],
      [1e9, 90, 90, 90],
      [-90, 90, 90, 90],
      [361, 90, 90, 90],
    ];
    for (const angles of bad) {
      expect(ringFeedFactor(feedLayer(angles))).toBe(1.0);
    }
  });
});

describe("island admission corner_angles_deg guard (v426ringfeedangles)", () => {
  test("legit controls stand: rect admission, absent MRR, [] circular", () => {
    expect(estPocket(islandLayer([90, 90, 90, 90]), tool, st, null, 0, 0)).toBeCloseTo(84.864907, 6);
    expect(estPocket(islandLayer(undefined), tool, st, null, 0, 0)).toBeCloseTo(63.922436, 6);
    // [] is the legit circular form; on a rect record the
    // shape proof (v426angleshapeproof) now refuses it to the
    // absent-field twin (suite-debt chunk L; was 67.848598
    // circular-model price).
    expect(estPocket(islandLayer([]), tool, st, null, 0, 0)).toBeCloseTo(63.922436, 6);
  });

  test("hostile field: MRR fallback, never throws, never invents circular/rect", () => {
    const bad: unknown[] = [
      ["90", "90", "90", "90"], // coerced rect admission
      "9090", // threw: angles.every is not a function
      { length: 0 }, // read as []: invented circular model
      { length: 4 }, // threw
      90,
      true,
      [NaN, 90, 90, 90],
      [90, 90, 90, "90"],
      [-270, -270, -270, -270],
    ];
    for (const angles of bad) {
      expect(estPocket(islandLayer(angles), tool, st, null, 0, 0)).toBeCloseTo(63.922436, 6);
    }
  });
});
