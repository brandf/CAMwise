// v426singleledgeclip (filledmultibandclip §4.2): gapless /
// narrow-gap band-edges did not participate in the multi-band
// clip, so a single-ledge band's near ring priced unclipped on
// that edge (legacy filled-only chord/edge over-price).
//
// Census Dec 10, 2026 on base 22204d8: premise already closed
// in this tree. The band model the residual was filed against
// is gone — estPocketFilled prices every ring from the
// unconditional interval model (v426filledislandclip +
// v426filledbandchord, gate flipped at stack): every ledge
// rect is an obstacle at clear = toolR - 0.01, unioned on the
// ring perimeter, with no participating-band concept for a
// gapless/narrow edge to fall out of. filledmultibandclip
// itself is NOT in this tree (its intersection accounting
// was mooted by the interval union, as its brief's stack
// note allowed); there is no second mechanism to add.
//
// First-hand flown anchors (buildPocket moves priced rapid
// 50 / vertical feed at plunge / other feed 3D at feed;
// 60x40 pocket, depth 6, EM6.35 feed 30 plunge 10 stepdown
// 3 stepover 2.54 gap 5 allowance 0; probe in battery log):
//   divider gap 0.001..4   flown 136.242  est 136.300 (+0.059)
//   divider gap 6 (control) flown 138.763 est 141.707
//     (sampler-missed fragment, filledsamplerfrag's slice)
//   single ledge wallgap 1..3 flown 136.242 est 136.300
//   combo divider gap2 + top slot flown 137.728 est 138.091
// Est is invariant across gap widths 0..4 and identical for
// the touching-ledges / single full-width-ledge records:
// the clip binds fully whether or not a fragment survives
// in the gap — the exact negation of the filed residual.
// Bench census (five stored jobs, read-only): 2 notch
// layers, only kookabus D18.80 reaches the filled branch
// (divider gap 12.0); zero gapless/narrow single-ledge
// production exposure — synth/hand-plan forms only.
//
// This file is the decision pin: if a future change
// reintroduces a participation gate (or a band model), the
// gapless forms below drift off flown and fail.
//
// Run: bun test lib/pipeline/filled_single_ledge_clip.test.ts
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

// Two divider ledges (1.6 thick at y 18.2..19.8) leaving a
// centred gap g; L = ledge length from each side wall.
function divider(g: number): PlanInputLayer["est"] {
  const L = 30 - g / 2;
  return {
    area_mm2: 2400 - 3.2 * L, perimeter_mm: 200 + 4 * L,
    min_width_mm: 40, depth_mm: 6, bbox_mm: [0, 0, 60, 40],
    shrink: 8, loop_count: 1,
    notches: [
      { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 2 * L + 1.6, bbox_mm: [0, 18.2, L, 19.8] },
      { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 2 * L + 1.6, bbox_mm: [60 - L, 18.2, 60, 19.8] },
    ],
  };
}

// One ledge from the left wall, wallgap w to the right wall.
function singleLedge(w: number): PlanInputLayer["est"] {
  const L = 60 - w;
  return {
    area_mm2: 2400 - 1.6 * L, perimeter_mm: 200 + 2 * L,
    min_width_mm: 40, depth_mm: 6, bbox_mm: [0, 0, 60, 40],
    shrink: 8, loop_count: 1,
    notches: [
      { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 2 * L + 1.6, bbox_mm: [0, 18.2, L, 19.8] },
    ],
  };
}

describe("gapless/narrow-gap ledge clip (v426singleledgeclip decision pin)", () => {
  test("divider gap 0..4: est near flown 136.242, gap-width invariant", () => {
    const gapless = estPocket(layer(divider(0)), tool, st);
    expect(Math.abs(gapless - 136.242)).toBeLessThan(0.75); // chunk12 capramp+APPROACH entry terms
    for (const g of [0.001, 1, 2, 3, 4]) {
      // No fragment survives a gap this narrow at EM6.35, and
      // the price does not move: the edge clips regardless.
      expect(estPocket(layer(divider(g)), tool, st)).toBe(gapless);
    }
  });

  test("single full-width ledge record prices as the gapless divider", () => {
    const got = estPocket(layer({
      area_mm2: 2304, perimeter_mm: 320, min_width_mm: 40,
      depth_mm: 6, bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
      notches: [{ width_mm: 1.6, mouth_mm: 1.6, orig_mm: 121.6, bbox_mm: [0, 18.2, 60, 19.8] }],
    }), tool, st);
    expect(got).toBe(estPocket(layer(divider(0)), tool, st));
  });

  test("single ledge wallgap 1..3: est near flown 136.242", () => {
    for (const w of [1, 2, 3]) {
      expect(Math.abs(estPocket(layer(singleLedge(w)), tool, st) - 136.242))
        .toBeLessThan(0.75); // chunk12 capramp+APPROACH entry terms
    }
  });

  test("combo: narrow-gap divider + top slot near flown 137.728", () => {
    const est = divider(2);
    est.area_mm2 = (est.area_mm2 ?? 0) - 8;
    est.perimeter_mm = (est.perimeter_mm ?? 0) + 8;
    est.notches = [
      ...(est.notches ?? []),
      { width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, 36, 31, 40] },
    ];
    expect(Math.abs(estPocket(layer(est), tool, st) - 137.728)).toBeLessThan(0.75); // chunk12 capramp+APPROACH entry terms
  });

  test("hostile ledge bboxes stay finite, never invent a price", () => {
    for (const bbox of [
      [Number.NaN, 18.2, 30, 19.8],
      [0, 18.2, 1e9, 19.8],
      [30, 19.8, 0, 18.2], // inverted
      [-1e6, -1e6, -999990, -999990], // far away
    ] as [number, number, number, number][]) {
      const got = estPocket(layer({
        area_mm2: 2304, perimeter_mm: 320, min_width_mm: 40,
        depth_mm: 6, bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
        notches: [{ width_mm: 1.6, mouth_mm: 1.6, orig_mm: 61.6, bbox_mm: bbox }],
      }), tool, st);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeGreaterThanOrEqual(0);
    }
  });

  test("cross-shift: repeat pricing after other forms is identical", () => {
    const before = estPocket(layer(divider(2)), tool, st);
    estPocket(layer(singleLedge(12)), tool, st);
    estPocket(layer(divider(12)), tool, st);
    expect(estPocket(layer(divider(2)), tool, st)).toBe(before);
  });
});
