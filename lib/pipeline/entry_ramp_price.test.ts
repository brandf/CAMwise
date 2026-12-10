// v426entryrampprice M1: E3 entry anchor full-ramp pricing
// characterised (caprampprice §4.2 residual). entryExit prices a
// profile's entry at exit + rampLen*u, rampLen = max(2*dia, 10),
// but the generator caps the level-0 lead-in against the
// neighbour outline (capLeadIn, v426capleadin): the flown entry
// sits (rampLen - cap) closer to the contour start. The jump
// INTO a capped profile is therefore mispriced by at most
// (rampLen - cap) mm at rapid 50, sign by prev-exit geometry;
// the exit (contour start) is cap-invariant, so the jump OUT is
// exact. Census on base 98bb04d (battery log §0): 16 outer
// lead-ins, 4 capped first contours — container EM12.70 cap
// 17.700/25.400 err -0.1540 s (bound attained, prev exit
// collinear east), real_container_auto 11.350/12.700 -0.0270 s,
// eight_parts P02 +0.0266 s and P04 11.813/12.700 +0.0164 s
// (job +0.0430 s), machined/kookabus 0. Mean abs 0.0448 s/job,
// max 0.1540 s, signed net -0.1380 s over the five jobs. Caps
// bind only at the largest dia (dia-swap: container EM9.53/6.35,
// eight/real one size down — no caps), so the mispricing
// touches largest-tool candidates only, by <=0.154 s against
// candidate gaps >=13.7 s on the corpus — no ranking flip.
// Stored bench layers carry no start_mm/outward_mm (0/21 profile
// layers), so this branch never fires on the five-job replan;
// the error is fresh-jobs only (classifier anchor + layout
// translation). Exact pricing needs the neighbour outline segs
// threaded into est (job-format change, shared with the
// estProfile lead-in term) — the bbox-rect cap is NOT the fix
// (rectCap <= outlineCap: it displaces the entry past the flown
// point wherever the outline recedes from its bbox corner,
// creating error where full-ramp is exact).
//
// These pins characterise the current full-ramp anchor so the
// gap is quantified in-tree; an exact-threading slice flips
// them deliberately. Synthetic anchor F=(50,20), u=(+1,0):
// EM6.35 exit (53.175,20), full entry (65.875,20), bench cap
// 11.350 flown entry (64.525,20).
//
// Run: bun test lib/pipeline/entry_ramp_price.test.ts
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  makeEndmill,
  orderTravelMm,
  pricedTravelSeconds,
  toolplanSettings,
  type AssignedEntry,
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
const SETTINGS = toolplanSettings(CFG);
const RAPID = 50;

function profile(x = 50, dia = 6.35): AssignedEntry {
  const layer = `P${x}_PROFILE_THRU`;
  return {
    layer,
    operation: "profile",
    tool: makeEndmill(dia, SETTINGS),
    tool_id: `EM${dia}`,
    kind: "endmill",
    note: "",
    seconds: 10,
    allowance_mm: 0,
    overcut_mm_per_side: 0,
    depends_on_entry: null,
    _L: {
      layer,
      operation: "profile",
      start_depth: 0,
      cut_depth: 1,
      est: {
        bbox_mm: [x - 50, 0, x, 40],
        start_mm: [x, 20],
        outward_mm: [1, 0],
      } as PlanInputLayer["est"],
    },
  };
}

function drill(x: number, y = 20): AssignedEntry {
  const layer = `D${x}_${y}`;
  return {
    layer,
    operation: "drill",
    tool: makeEndmill(3.175, SETTINGS),
    tool_id: "EM3.18",
    kind: "drill",
    note: "",
    seconds: 10,
    allowance_mm: 0,
    overcut_mm_per_side: 0,
    depends_on_entry: null,
    _L: {
      layer,
      operation: "drill",
      start_depth: 0,
      cut_depth: 1,
      est: { bbox_mm: [x - 1, y - 1, x + 1, y + 1] } as PlanInputLayer["est"],
      centres: [[x, y]],
    },
  } as AssignedEntry;
}

describe("entry ramp price: E3 full-ramp entry anchor vs capped flown entry", () => {
  test("anchor: exit cap-invariant, entry = exit + full rampLen*u", () => {
    expect(entryExit(profile())).toEqual({ entry: [65.875, 20], exit: [53.175, 20] });
    // Container scale EM12.70: rampLen 25.400, bench cap 17.700.
    expect(entryExit(profile(50, 12.7))).toEqual({ entry: [81.75, 20], exit: [56.35, 20] });
    // Ramp floor: EM3.175 prices max(2*dia, 10) = 10, not 6.35.
    expect(entryExit(profile(50, 3.175))).toEqual({ entry: [61.5875, 20], exit: [51.5875, 20] });
  });

  test("prev exit collinear east (container/real geometry): priced under by the full bound", () => {
    // Priced jump 60.000; flown to cap-11.350 entry (64.525,20)
    // is 61.350 — err -1.350 mm = -0.0270 s, bound attained.
    const t = orderTravelMm([drill(125.875), profile()]);
    expect(t.travelMm).toBeCloseTo(60, 9);
    expect((t.travelMm - 61.35) / RAPID).toBeCloseTo(-0.027, 9);
    // Container scale: priced 60.000, flown 67.700 (cap 17.700),
    // err -7.700 mm = -0.1540 s — the corpus max.
    const c = orderTravelMm([drill(141.75), profile(50, 12.7)]);
    expect(c.travelMm).toBeCloseTo(60, 9);
    expect((c.travelMm - 67.7) / RAPID).toBeCloseTo(-0.154, 9);
  });

  test("prev exit west (eight_parts geometry): priced over, sign flips", () => {
    // Priced 60.700; flown 59.350 — err +1.350 mm = +0.0270 s.
    const t = orderTravelMm([drill(5.175), profile()]);
    expect(t.travelMm).toBeCloseTo(60.7, 9);
    expect((t.travelMm - 59.35) / RAPID).toBeCloseTo(0.027, 9);
  });

  test("hostile perpendicular prev exit: error is second-order only", () => {
    // Priced 60.000; flown hypot(1.35, 60) = 60.015186 — err
    // -0.015186 mm = -0.000304 s, 1% of the collinear bound.
    const t = orderTravelMm([drill(65.875, 80), profile()]);
    expect(t.travelMm).toBeCloseTo(60, 9);
    expect((t.travelMm - Math.hypot(1.35, 60)) / RAPID).toBeCloseTo(-0.000304, 6);
  });

  test("hostile zero-cap: flown entry at the contour start, err = rampLen/rapid", () => {
    // Cap 0 (neighbour tangent to the start disc): flown jump
    // from east prev = 72.700 vs priced 60.000, err -12.700 mm
    // = -0.2540 s at EM6.35 (EM12.70 would be -0.5080 s). No
    // corpus job is near this; it bounds the mechanism.
    const t = orderTravelMm([drill(125.875), profile()]);
    expect((t.travelMm - 72.7) / RAPID).toBeCloseTo(-0.254, 9);
  });

  test("uncapped/boundary: cap == rampLen is exact by construction", () => {
    // Flown entry == priced entry (65.875,20): err 0 from any
    // prev exit. 12 of 16 corpus lead-ins live here.
    const t = orderTravelMm([drill(125.875), profile()]);
    expect(t.travelMm).toBeCloseTo(Math.hypot(125.875 - 65.875, 0), 9);
  });

  test("first entry: jump is 0 by convention, cap cannot misprice it", () => {
    const t = pricedTravelSeconds([profile()]);
    expect(t.travelMm).toBe(0);
    expect(t.firstApproachCount).toBe(1);
    expect(t.travelPricedS).toBeCloseTo(-0.2, 9);
  });

  test("jump out is exact: only the jump in carries the error", () => {
    // East prev -> capped profile -> drill above the exit.
    // Priced 60 + 60 = 120; flown 61.350 + 60 = 121.350. The
    // approach netting is cap-invariant (count 1), so the
    // priced-seconds error equals the travel error / rapid.
    const t = pricedTravelSeconds([drill(125.875), profile(), drill(53.175, 80)]);
    expect(t.travelMm).toBeCloseTo(120, 9);
    expect(t.firstApproachCount).toBe(1);
    expect(t.travelPricedS).toBeCloseTo(2.2, 9);
    expect((t.travelMm - 121.35) / RAPID).toBeCloseTo(-0.027, 9);
  });

  test("two capped profiles: errors sum same-sign, cancel opposite-sign", () => {
    // East prev, then a second capped profile west of the first:
    // both jumps priced under by 1.350 — total err -2.700 mm
    // = -0.0540 s (eight_parts sums +0.0430 s the other way).
    const sum = orderTravelMm([drill(125.875), profile(50), profile(-50)]);
    expect(sum.travelMm).toBeCloseTo(147.3, 9);
    expect((sum.travelMm - 150) / RAPID).toBeCloseTo(-0.054, 9);
    // Second capped profile east instead: jump-in errors are
    // -1.350 then +1.350 and cancel — priced == flown 172.700.
    const cancel = orderTravelMm([drill(125.875), profile(50), profile(150)]);
    expect(cancel.travelMm).toBeCloseTo(172.7, 9);
  });
});
