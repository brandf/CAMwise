// v426plungefallthroughentries (plungeentry §4.1): an island
// pocket whose island-branch guards fail falls through to the
// generic estPocket model, whose entry term prices only the
// per-loop first-ring entries (pocketEntryCount) — the island
// contours the generator re-enters from clearance every level
// (buildPocket unfilled branch, enterRingFromClearance ramp
// form) are not modelled as entries at all.
//
// Census (battery §0): guard-fail forms with complete island
// records — non-circular outer (corner_angles_deg non-empty),
// multi-island, missing outer start/winding, absent
// corner_angles_deg, incomplete child outer, multi-loop —
// all reach the generic model while the generator still flies
// one re-entered contour entry per island per level (probe:
// rect 60x40 + rect island 20x12 flies 6 entries/level, of
// which 1 is the contour; R30 + two R6 islands flies
// 18/level, 2 contours; the generic model prices 1 entry).
// The clipped-run entries stay unmodelled (their count needs
// the ring-clipping geometry the full island models own) —
// this slice prices only the proven contour entries: plunge
// to entryZ (gap + entryDepth, the plungeentry/filled form),
// retract gap + levelDepth, nominal APPROACH horizontal (the
// generic model's own per-entry convention; the true
// start-to-start distance needs the unmodelled run sequence).
// Records absent/mismatched/incomplete price nothing — never
// invented (the filled branch's guard, verbatim in spirit).
//
// EM6.35: feed 30, plunge 10, stepdown 3, gap 5, depth 7
// (levels 3/6/7, entryDepths 0/3/4). Per island:
// plunge (5+8+9)/10 = 2.2, retract (8+11+12)/50 = 0.62,
// approach 3*10/50 = 0.6 — total 3.42.
//
// Run: bun test lib/pipeline/island_fallthrough_entries.test.ts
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
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 7, est };
}

// Per-island contour-entry term at depth 7 (see header).
const ENTRY = (5 + 8 + 9) / 10 + (8 + 11 + 12) / 50 + (3 * 10) / 50;

// Rect outer 60x40, rect island 20x12: corner_angles_deg
// non-empty fails the circular guard.
const RECT: PlanInputLayer["est"] = {
  area_mm2: 2160, perimeter_mm: 200, min_width_mm: 14, depth_mm: 7,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1, notches: [],
  corner_angles_deg: [90, 90, 90, 90],
  island_count: 1,
  islands: [{ perim_mm: 64, bbox_mm: [20, 14, 40, 26], start_mm: [40, 20], outward_mm: [1, 0] }],
  start_mm: [60, 20], winding_ccw: true,
};
// Circle R30, two R6 islands: multi-island guard fails.
const MULTI: PlanInputLayer["est"] = {
  area_mm2: Math.PI * 900 - 2 * Math.PI * 36, perimeter_mm: 2 * Math.PI * 30,
  min_width_mm: 12, depth_mm: 7, bbox_mm: [-30, -30, 30, 30],
  shrink: 2 * Math.PI, loop_count: 1, notches: [], corner_angles_deg: [],
  island_count: 2,
  islands: [
    { perim_mm: 2 * Math.PI * 6, bbox_mm: [-18, -6, -6, 6], start_mm: [-6, 0], outward_mm: [1, 0] },
    { perim_mm: 2 * Math.PI * 6, bbox_mm: [6, -6, 18, 6], start_mm: [18, 0], outward_mm: [1, 0] },
  ],
  start_mm: [30, 0], winding_ccw: true,
};
// Concentric R20/R10 (the ramp_horiz island synth) minus the
// outer start/winding: that guard fails, records complete.
const NOWIND: PlanInputLayer["est"] = {
  area_mm2: 942.478, perimeter_mm: 125.664, min_width_mm: 10, depth_mm: 7,
  corner_angles_deg: [], bbox_mm: [0, 0, 40, 40], shrink: 2 * Math.PI,
  loop_count: 1, notches: [], island_count: 1,
  islands: [{ perim_mm: 62.832, bbox_mm: [10, 10, 30, 30], start_mm: [30, 20], outward_mm: [1, 0] }],
};

describe("island guard-fail fallthrough prices contour entries (v426plungefallthroughentries)", () => {
  test("rect outer: one contour entry per level over the no-records price", () => {
    const noRec = estPocket(layer({ ...RECT, islands: undefined }), tool, st);
    expect(estPocket(layer(RECT), tool, st)).toBeCloseTo(noRec + ENTRY, 6);
  });

  test("multi-island: one contour entry per island per level", () => {
    const noRec = estPocket(layer({ ...MULTI, islands: undefined }), tool, st);
    expect(estPocket(layer(MULTI), tool, st)).toBeCloseTo(noRec + 2 * ENTRY, 6);
  });

  test("missing outer start/winding: contour entry still priced", () => {
    const noRec = estPocket(layer({ ...NOWIND, islands: undefined }), tool, st);
    expect(estPocket(layer(NOWIND), tool, st)).toBeCloseTo(noRec + ENTRY, 6);
  });

  test("controls: absent/mismatched/incomplete records price nothing", () => {
    const noRec = estPocket(layer({ ...RECT, islands: undefined }), tool, st);
    // Count mismatch (island_count 2, one record).
    expect(estPocket(layer({ ...RECT, island_count: 2 }), tool, st)).toBeCloseTo(noRec, 6);
    // Non-unit outward.
    expect(
      estPocket(layer({ ...RECT, islands: [{ ...RECT.islands![0]!, outward_mm: [2, 0] }] }), tool, st),
    ).toBeCloseTo(noRec, 6);
    // Non-positive perim.
    expect(
      estPocket(layer({ ...RECT, islands: [{ ...RECT.islands![0]!, perim_mm: 0 }] }), tool, st),
    ).toBeCloseTo(noRec, 6);
    // Non-finite bbox.
    expect(
      estPocket(
        layer({ ...RECT, islands: [{ ...RECT.islands![0]!, bbox_mm: [20, 14, NaN, 26] }] }),
        tool, st,
      ),
    ).toBeCloseTo(noRec, 6);
  });

  test("control: island branch success unchanged (no double entry)", () => {
    // ramp_horiz_3d island synth at depth 7, plungeentry pin.
    const got = estPocket(
      layer({ ...NOWIND, start_mm: [40, 20], winding_ccw: true }),
      tool, st,
    );
    expect(got).toBeCloseTo(46.142130, 6);
  });
});

// v426fallthroughentries (plungefallthroughentries §4
// residuals, census battery §0): the contour-entry term
// above landed, but its guard is weaker than the filled /
// island branches' (plausibleIslandRecord +
// islandEntryConsistent, v426bogusislandfields) and it
// never consults contour_max_mm (islandContourLen's vanish
// form): a contour the generator skips whole
// (island_too_small at offset toolR + allowance), a record
// whose start/perim/bbox contradict each other, an exact
// duplicate record, and an island bbox outside the outer
// bbox all price a phantom ENTRY. The clipped-run entries
// stay unmodelled by decision: flown run counts per level
// (probe, EM6.35 depth 7) are rect 4, multi-island circle
// 15, rect+circle-island 6, offset-island rect 6,
// 40x40+12x12 0 — a function of tool pitch and exact
// geometry the records do not carry (same rect form flies
// 10 run entries/level at EM3.175, 2 at EM12.7), so a
// record-derived count would invent entries; the unpriced
// bound is runs/level * ENTRY (rect 13.68 s, multi
// 51.30 s at this depth/tool) and the full rect/multi
// island models own closing it — when they take the layer
// this generic term stands down, no double count. The
// horizontal approach stays nominal APPROACH_MM (the
// generic model's convention; true start-to-start needs
// the unmodelled run sequence).
describe("fallthrough contour-entry guard alignment (v426fallthroughentries)", () => {
  const delta = (est: PlanInputLayer["est"], allowance = 0) =>
    estPocket(layer(est), tool, st, null, allowance) -
    estPocket(layer({ ...est, islands: undefined }), tool, st, null, allowance);
  const isl = RECT.islands![0]!;

  test("vanished contour prices no entry (contour_max_mm)", () => {
    // Generator skips the contour whole at offset
    // toolR + allowance >= contour_max_mm — with the
    // concave factor witness honest vanish carries
    // (v426hostilecontourmax). The rect record without a
    // witness proves convex: a grafted max is refuted and
    // the entry stands (suite-debt re-pin; hostile_
    // contour_max pins the guard).
    const conc = { ...isl, contour_factor: 5.425 };
    expect(delta({ ...RECT, islands: [{ ...conc, contour_max_mm: 2 }] })).toBeCloseTo(0, 6);
    expect(delta({ ...RECT, islands: [{ ...conc, contour_max_mm: 3.175 }] })).toBeCloseTo(0, 6);
    expect(delta({ ...RECT, islands: [{ ...isl, contour_max_mm: 2 }] })).toBeCloseTo(ENTRY, 6);
    expect(delta({ ...RECT, islands: [{ ...isl, contour_max_mm: 9999 }] })).toBeCloseTo(ENTRY, 6);
    // Allowance composition: max 3.5 flies at allowance 0
    // (d 3.175), vanishes at allowance 0.66 (d 3.835).
    const e = { ...RECT, islands: [{ ...conc, contour_max_mm: 3.5 }] };
    expect(delta(e)).toBeCloseTo(ENTRY, 6);
    expect(delta(e, 0.66)).toBeCloseTo(0, 6);
    // Hostile contour_max values refute nothing (absent form).
    expect(delta({ ...RECT, islands: [{ ...isl, contour_max_mm: NaN }] })).toBeCloseTo(ENTRY, 6);
    expect(delta({ ...RECT, islands: [{ ...isl, contour_max_mm: -1 }] })).toBeCloseTo(ENTRY, 6);
  });

  test("mismatched records price nothing (filled/island guard form)", () => {
    // Start far outside the island bbox.
    expect(delta({ ...RECT, islands: [{ ...isl, start_mm: [500, 500] }] })).toBeCloseTo(0, 6);
    // Perim below 2*max(bbox span) = 40: no closed curve fits.
    expect(delta({ ...RECT, islands: [{ ...isl, perim_mm: 10 }] })).toBeCloseTo(0, 6);
    // Degenerate (zero-width) bbox.
    expect(
      delta({ ...RECT, islands: [{ perim_mm: 64, bbox_mm: [30, 14, 30, 26], start_mm: [30, 20], outward_mm: [1, 0] }] }),
    ).toBeCloseTo(0, 6);
    // Hostile magnitudes: huge coords / perim invent nothing.
    expect(
      delta({ ...RECT, islands: [{ perim_mm: 64, bbox_mm: [2e6, 14, 2e6 + 20, 26], start_mm: [2e6 + 20, 20], outward_mm: [1, 0] }] }),
    ).toBeCloseTo(0, 6);
    expect(delta({ ...RECT, islands: [{ ...isl, perim_mm: 2e6 }] })).toBeCloseTo(0, 6);
    expect(delta({ ...RECT, islands: [{ ...isl, perim_mm: NaN }] })).toBeCloseTo(0, 6);
  });

  test("exact duplicate records price one contour, distinct price each", () => {
    expect(delta({ ...RECT, island_count: 2, islands: [isl, isl] })).toBeCloseTo(ENTRY, 6);
    expect(
      delta({
        ...RECT, island_count: 2,
        islands: [isl, { perim_mm: 40, bbox_mm: [5, 5, 15, 15], start_mm: [15, 10], outward_mm: [1, 0] }],
      }),
    ).toBeCloseTo(2 * ENTRY, 6);
  });

  test("island bbox outside/straddling outer bbox prices nothing", () => {
    expect(
      delta({ ...RECT, islands: [{ perim_mm: 64, bbox_mm: [200, 14, 220, 26], start_mm: [220, 20], outward_mm: [1, 0] }] }),
    ).toBeCloseTo(0, 6);
    expect(
      delta({ ...RECT, islands: [{ perim_mm: 64, bbox_mm: [50, 14, 70, 26], start_mm: [70, 20], outward_mm: [1, 0] }] }),
    ).toBeCloseTo(0, 6);
    // Outer bbox absent: nothing refutes the record
    // (decision pin, absent form prices as today).
    const { bbox_mm: _drop, ...noOuter } = RECT;
    expect(delta(noOuter)).toBeCloseTo(ENTRY, 6);
  });

  test("decision pins: clipped runs unpriced, all-or-nothing subset", () => {
    // Rect flies 4 clipped-run entries/level beyond the
    // priced first-ring + contour; multi flies 15. The
    // term prices contours only (bound in header).
    expect(delta(RECT)).toBeCloseTo(ENTRY, 6);
    expect(delta(MULTI)).toBeCloseTo(2 * ENTRY, 6);
    // One bogus record of two: no island term at all, the
    // filled/island branches' all-or-nothing form.
    expect(
      delta({
        ...RECT, island_count: 2,
        islands: [isl, { perim_mm: 40, bbox_mm: [5, 5, 15, 15], start_mm: [15, 10], outward_mm: [2, 0] }],
      }),
    ).toBeCloseTo(0, 6);
  });

  test("cross-shift: hostile/absent calls leave legit price byte-identical", () => {
    const legit = estPocket(layer(RECT), tool, st);
    delta({ ...RECT, islands: [{ ...isl, contour_max_mm: 2 }] });
    delta({ ...RECT, islands: undefined });
    delta({ ...RECT, islands: [{ ...isl, start_mm: [500, 500] }] });
    expect(estPocket(layer(RECT), tool, st)).toBe(legit);
    expect(delta(RECT)).toBeCloseTo(ENTRY, 6);
  });
});
