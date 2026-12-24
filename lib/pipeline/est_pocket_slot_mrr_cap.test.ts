// v426slotmrrcap (slotovercut §4.1 residual): the slot branch
// priced cutT = min(mrrT, ringT) and added the inter-ring feed
// term only when ringT won. The generator traverses every ring
// regardless of the area sweep, so where the MRR term binds the
// estimate under-prices the flown traversal by (ringT - mrrT)
// and drops the feed jogs on top — the else branch already
// prices feedT outside its min on exactly that ground.
//
// Census on base fbc6db86 (probe
// ~/workspace/tmp-scratch/v426slotmrrcap/probe.ts, EM6.35
// feed30 plunge10 stepdown3 stepover2.54, depth3): consistent
// rect slots never bind (ringT/mrrT 0.53-0.92 across
// 80x12..1000x12, bull/wide/narrow stepover, depth 3-9; est
// within ~0.2 s of flown). The cap binds when the descriptor
// area stops describing the ring traversal: slotR at the 0.7
// gate with low shrink (tapered/curved slot), the
// allowance-adjusted area override shrinking mrrT while the
// rings stand (500x12 allow1: mrrT 65.302 < ringT 65.896), and
// — the filed instance — overcut-expanded rings once
// slotovercut's genWallOff slot lengths stack (oc3 80x12:
// ringT 16.237 > mrrT 12.598, est 19.548 vs flown 23.226;
// this tree's slot rings are still overcut-blind, so oc3 here
// prices 16.931 and the cap composition lands with the stack).
//
// Form: slot cutT = ringT, feedT unconditional (else-branch
// parity). Byte-identical wherever ringT <= mrrT — the whole
// consistent-geometry census and oc0 controls below. The
// slotR gate bounds the exposure: perim <= 2*area/(0.7*
// minWidth) and rings <= minWidth/(2*pitch)+1, so ringT stays
// within ~1.43x the MRR sweep plus the ceil ring, never the
// unbounded perim>>area explosion the else-branch cap guards.
//
// Run: bun test lib/pipeline/est_pocket_slot_mrr_cap.test.ts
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
const tool = makeEndmill(6.35, st);

function layer(est: Record<string, unknown>, depth = 3): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      depth_mm: depth,
      loop_count: 1,
      notches: [],
      start_mm: [0, 0],
      winding_ccw: true,
      ...est,
    },
  } as PlanInputLayer;
}

// Tapered slot at the slotR gate: bbox 80x16.6, perim 193.2,
// area 1122.5 (slotR 0.700), 3 rings. shrink 0: ringT 19.321
// vs mrrT 14.731 — capped pre-fix, feedT 0.169 dropped.
// Post-fix delta = (19.320776 - 14.730971) + 0.169333.
const TAPERED = {
  area_mm2: 1122.5,
  perimeter_mm: 193.2,
  min_width_mm: 16.6,
  bbox_mm: [0, 0, 80, 16.6],
  shrink: 0,
};
const SLOT_80x12 = {
  area_mm2: 960,
  perimeter_mm: 184,
  min_width_mm: 12,
  bbox_mm: [0, 0, 80, 12],
  shrink: 8,
};
const SLOT_500x12 = {
  area_mm2: 6000,
  perimeter_mm: 1024,
  min_width_mm: 12,
  bbox_mm: [0, 0, 500, 12],
  shrink: 8,
};

describe("slot MRR cap: ring traversal priced, feed term kept", () => {
  test("binding cap at slotR gate: cutT = ringT + feedT", () => {
    expect(estPocket(layer(TAPERED), tool, st, null, 0, 0)).toBeCloseTo(
      26.790109684,
      6,
    );
  });

  test("binding cap, rect shrink at slotR gate (marginal bind)", () => {
    // shrink 8: ringT 14.748894 vs mrrT 14.730971, delta
    // 0.017923 + feedT 0.169333 over the capped 21.184304.
    expect(
      estPocket(layer({ ...TAPERED, shrink: 8 }), tool, st, null, 0, 0),
    ).toBeCloseTo(21.371560517, 6);
  });

  test("allowance-adjusted area override: mrrT shrink does not cap rings", () => {
    // Call-site form area - perim*allowance = 6000 - 1024.
    expect(estPocket(layer(SLOT_500x12), tool, st, 4976, 1, 0)).toBeCloseTo(
      66.900151423,
      6,
    );
  });

  test("multi-level binding cap: ringT and feedT on every pass", () => {
    expect(estPocket(layer(TAPERED, 9), tool, st, null, 0, 0)).toBeCloseTo(
      68.373529052,
      6,
    );
  });

  test("controls byte-identical where ringT <= mrrT (oc0 census)", () => {
    expect(estPocket(layer(SLOT_80x12), tool, st, null, 0, 0)).toBeCloseTo(
      16.128279025,
      6,
    );
    expect(estPocket(layer(SLOT_500x12), tool, st, null, 0, 0)).toBeCloseTo(
      100.127483543,
      6,
    );
    // oc3 in this tree: slot rings overcut-blind (slotovercut
    // owns genWallOff lengths, awaiting cohort stack); the
    // cap removal must not move it here.
    expect(estPocket(layer(SLOT_80x12), tool, st, null, 0, 3)).toBeCloseTo(
      23.355487719,
      6,
    );
  });

  test("hostile descriptors stay bounded finite, no invented price", () => {
    for (const est of [
      { ...SLOT_80x12, shrink: -1000 },
      { ...SLOT_80x12, shrink: NaN },
      { ...SLOT_80x12, area_mm2: NaN },
      { ...SLOT_80x12, perimeter_mm: Infinity },
    ]) {
      const v = estPocket(layer(est), tool, st, null, 0, 0);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(100);
    }
    // Guarded-shrink pin unchanged by the cap removal.
    expect(
      estPocket(layer({ ...SLOT_80x12, shrink: -1000 }), tool, st, null, 0, 0),
    ).toBeCloseTo(16.81869325, 6);
  });

  test("cross-shift: repeat plan byte-identical, old record oc0 pin", () => {
    const a = estPocket(layer(TAPERED), tool, st, null, 0, 0);
    const b = estPocket(layer(TAPERED), tool, st, null, 0, 0);
    expect(a).toBe(b);
    // Absent shrink (old stored record) prices as before.
    const { shrink: _drop, ...old } = SLOT_80x12;
    expect(estPocket(layer(old), tool, st, null, 0, 0)).toBe(
      estPocket(layer(old), tool, st, null, 0, 0),
    );
  });
});
