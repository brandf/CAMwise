// v426filledseqrotation (filledintervalresiduals §4.2):
// sequence rotation in estPocketFilled's interval model.
// Surviving runs are priced in the order after the first
// forbidden interval, but the generator's clipRing flies
// runs in ring order from the outline's start vertex, with
// the wrap run (containing the start) last — and closed
// inner rings start at the inset corner matching the
// outline start. When the outline starts at the bbox
// bottom-left corner the two orders coincide exactly
// (identity, censused); at any other corner the inter-ring
// / within-ring horizontal rapids rotate with it.
//
// Census Dec 11, 2026 (probe scratch, EM6.35 feed 30 /
// plunge 10 / stepdown 3 / stepover 2.54, depth 6, flown
// from buildPocket moves, rapid 50): exact analytic
// replica horiz/level vs flown horiz/level agree on the
// clean forms at every corner (multi4 120x80 BL/BR
// 164.7/207.9 both; two-top 120x80 187.8/227.3/204.8/
// 137.6 both). Material cells: two-top 300x40 flown
// BL 593.579 -> BR 599.727 (+6.148 = horiz rotation
// alone), multi4 40x120 BL 299.950 -> BR 304.046,
// multi4 120x80 +1.729. The estimator ignores the start
// record today, so its total is corner-invariant — the
// gap these tests pin. Divider/asym forms carry separate
// sampler/chord-borderline residuals (battery §4) and are
// not rotation pins.
//
// The start record is loop_rings[0].start_mm (classifier
// emits it generally; est.start_mm only with islands).
// Absent / non-corner / hostile starts price byte-
// identical to today (no invented rotation).
//
// Run: bun test lib/pipeline/filled_seq_rotation.test.ts
// Suite-debt re-pin (2026-12-20): filled nominal APPROACH rapid 10mm/50=0.200 (d1880clip 2fe1ecca, decision 0194b6c5 E3-netted); pins predate it, fresh-measured.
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

type Rect = [number, number, number, number];
function layer(
  W: number, H: number, ledges: Rect[], perim: number, area: number,
  start?: unknown,
): PlanInputLayer {
  const notches = ledges.map(([x0, y0, x1, y1]) => {
    const w = Math.min(x1 - x0, y1 - y0);
    return {
      width_mm: w, mouth_mm: w,
      orig_mm: 2 * Math.max(x1 - x0, y1 - y0) + w,
      bbox_mm: [x0, y0, x1, y1] as Rect,
    };
  });
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: area, perimeter_mm: perim,
      min_width_mm: Math.min(W, H), depth_mm: 6,
      bbox_mm: [0, 0, W, H], shrink: 8, loop_count: 1, notches,
      ...(start !== undefined
        ? {
            loop_rings: [{
              perim_mm: perim, shrink: 8, notches,
              collapse_mm: Math.min(W, H) / 2, start_mm: start,
            }],
          }
        : {}),
    },
  } as PlanInputLayer;
}

// multi4 120x80: 2x8 slots top/bottom at x=30/90.
const M4: Rect[] = [[29, 0, 31, 8], [89, 0, 91, 8], [29, 72, 31, 80], [89, 72, 91, 80]];
const m4 = (start?: unknown) => estPocket(layer(120, 80, M4, 464, 9536, start), tool, st);
// two-top 300x40: 2x4 slots at x=75/225.
const TT: Rect[] = [[74, 36, 76, 40], [224, 36, 226, 40]];
const tt = (start?: unknown) => estPocket(layer(300, 40, TT, 696, 11984, start), tool, st);

describe("filled sequence rotation (v426filledseqrotation)", () => {
  test("control: no start record / BL corner byte-identical", () => {
    expect(m4()).toBeCloseTo(562.842777, 6);
    expect(m4([0, 0])).toBe(m4());
    expect(tt()).toBeCloseTo(597.844410, 6);
    expect(tt([0, 0])).toBe(tt());
  });

  test("multi4 BR/TL start rotates rapids up ~+1.78", () => {
    // Flown horiz rotation +1.729 over 2 levels; the
    // inter-level leg adds ~+0.05. TR coincides with BL
    // on this symmetric form (flown identical).
    expect(m4([120, 0]) - m4()).toBeGreaterThan(1.6);
    expect(m4([120, 0]) - m4()).toBeLessThan(1.95);
    expect(m4([0, 80])).toBeCloseTo(m4([120, 0]), 6);
    expect(m4([120, 80])).toBeCloseTo(m4(), 6);
  });

  test("two-top 300x40 BR start rotates rapids up materially", () => {
    // Flown entry-internal rotation +6.148 over 2 levels;
    // the est inter-level leg rotates the other way
    // (-2.796: last closed ring ends at the BR inset
    // corner, nearer the first run's start), net +3.352.
    expect(tt([300, 0]) - tt()).toBeCloseTo(3.3521620360671704, 6);
    expect(tt([300, 40]) - tt()).toBeCloseTo(3.274560, 3);
    expect(tt([0, 40]) - tt()).toBeCloseTo(-0.209577, 3);
  });

  test("hostile / non-corner starts never invent rotation", () => {
    for (const bad of [
      [NaN, 0], [Infinity, 0], [-120, 0], [120], "120,0", null,
      [60, 0], [120, 40], [1e9, 1e9], [[120], 0],
    ]) {
      const got = m4(bad);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBe(m4());
    }
  });

  test("cross-shift: repeat pricing identical, hostile in between", () => {
    const first = m4([120, 0]);
    m4([NaN, NaN]);
    tt([300, 0]);
    expect(m4([120, 0])).toBe(first);
    // Stored pre-fix record (no start) read post-fix:
    // byte-identical to the control pin above.
    expect(m4()).toBeCloseTo(562.842777, 6);
  });
});
