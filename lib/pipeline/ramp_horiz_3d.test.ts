// v426ramphoriz (capramp3d §4.3): pocket/bore/facing ramp terms
// still priced horizontal. Generator audit (toolpaths.ts):
// - Pocket first ring: contourMoves(prevZ, levelZ) — ramp drop is
//   the level step (stepdown, partial last level less, shallow
//   single level = depth). Slot branch priced it horizontal;
//   else branch priced hypot(len, stepdown) every level
//   (capramp3d §4.5: overstates partial/shallow).
// - Pocket re-entered ring/run/island contour + filled runs:
//   entryZ = max(prevZ, min(zTop, levelZ+stepdown)), so the ramp
//   drop is min(stepdown, depth) every level, then a flat
//   traversal. Island/filled priced both traversals horizontal.
// - Bore helix: dzPerArc = helixDepth/(revs*2) per semicircle,
//   then a flat bottom circle. Priced (revs+1) horizontal circles.
// - Facing contour/raster: enterFromClearance feeds straight to
//   levelZ and contourMoves(levelZ, levelZ) is flat — horizontal
//   is EXACT there, decision pin (control below), no hypot.
// - Pure-MRR pocket (else-branch guards fail): cut term is an
//   area sweep, not a traversal sum; the else/slot branches add
//   no ramp delta on top of a winning MRR either. Decision pin
//   (control below), magnitude in the battery log.
//
// v426rampring0 (ramphoriz §4.1): the slot branch's ring-0 ramp
// priced hypot(merged ring0Len, drop) — perim/shrink are merged
// sums over loops, so a multi-loop slot understates the per-loop
// hypot sum (each cutting loop ramps its own ring 0 per level,
// buildPocket). Per-loop ring-0 lengths come from loop_rings
// where emitted (one record per loop, contours > 1 — the tail /
// entry-count guard pattern); absent/mismatched records keep the
// merged form. Every loop stays in the split sum, skipped and
// filled included: the slot cut term is a merged bundle (ring
// k>=1 lengths and MRR area charge every loop, no filled-run
// flat priced), and dropping a skipped loop's ramp alone moved
// kookabus D0.60 1034.8 -> 1031.9 s, away from motion 1038.272
// (the phantom compensated unpriced filled flats) — decision
// pin below, exact skipped/filled pricing filed residual. The
// else branch's ring sum is single-contour guarded, so its
// merged length IS the per-loop length; multi-loop else layers
// price pure MRR (decision pin below).
// v426plungeentry (ramphoriz §4.3): estPocketIsland charged the
// entry plunge gap + li*stepdown for re-entered entries too, but
// the generator feeds those only to entryZ — shallower than prevZ
// on a partial last level — so the plunge overstates there. The
// first ring feeds to prevZ, so its plunge stands. Island pins
// below price each entry kind's plunge at its flown depth.
//
// v426ramphorizshrinkdist (ramphorizmultiloop §4): the per-loop
// shrink distribution in loop_rings was unvalidated in the
// ring-0 ramp split and the bottom tail — a plausible shrink
// sum that disagrees with the merged shrink (0+0, 100+100 vs
// merged 16) priced seconds off, and a negative/non-finite
// shrink_i (genuine loopShrink is abs-valued, finite) priced
// Steiner for that loop, breaking the sum. The classifier
// merge sums shrink (3 dp per record), so a plausible-sum
// mismatch is proof the records are bogus: ramp + tail fall
// back to the merged form. A degenerate shrink_i (>1000, the
// hairpin class) stays exempt — shrinkFactor prices it
// Steiner per loop by design (shrinkguard pin), and a genuine
// hairpin's merged shrink is itself degenerate. A
// sum-preserving plausible-but-wrong split (16+0 vs true 8+8)
// is indistinguishable from genuine unequal loops: decision
// pin below, bound in the battery log (tail invariant while
// no length clamps/trims; ramp-only hypot-concentration).
//
// Run: bun test lib/pipeline/ramp_horiz_3d.test.ts (pure).
import { describe, test, expect } from "bun:test";
import {
  estBore,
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

// EM6.35: feed 30, plunge 10, stepdown 3, stepover 2.54, gap 5.
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

function layer(
  est: PlanInputLayer["est"],
  operation: PlanInputLayer["operation"] = "pocket",
  cutDepth = 9,
  extra: Partial<PlanInputLayer> = {},
): PlanInputLayer {
  return { layer: "X", part: "P", operation, start_depth: 0, cut_depth: cutDepth, est, ...extra };
}

describe("pocket/bore ramp terms at true 3D length (v426ramphoriz)", () => {
  test("slot branch ring 0 ramps per level (30x12 slot, depth 9)", () => {
    // Rings 58.6 + 38.28, ringT wins over MRR; ring 0 is the
    // ramp (drop 3 x3 levels), ring 1 flat, + inter-ring feed,
    // plunges, rapids, bottom tail (flat ring 0).
    const got = estPocket(
      layer({ area_mm2: 360, perimeter_mm: 84, min_width_mm: 12, depth_mm: 9, bbox_mm: [0, 0, 30, 12], shrink: 8, loop_count: 1 }),
      tool, st,
    );
    const expected =
      (3 * (Math.hypot(58.6, 3) + 38.28)) / 30 +
      (2.54 * 3) / 30 + // inter-ring feed
      2.4 + // plunges (5+8+11)/10
      (8 + 11 + 14) / 50 + // retracts
      (10 + 2 * 2.54) / 50 + // approaches: nominal, then span
      58.6 / 30; // bottom tail, flat
    expect(got).toBeCloseTo(expected, 6);
  });

  test("else branch ring 0 drop is the level step, partial last level (100x80, depth 7)", () => {
    // 15 rings, full ring sum wins over MRR. Drops 3, 3, 1 —
    // base priced hypot(len0, 3) on all three levels.
    const lens = Array.from({ length: 15 }, (_, k) => Math.max(0, 360 - 8 * (3.175 + k * 2.54)));
    const other = lens.reduce((a, b) => a + b, 0) - lens[0]!;
    const got = estPocket(
      layer({ area_mm2: 8000, perimeter_mm: 360, min_width_mm: 80, depth_mm: 7, bbox_mm: [0, 0, 100, 80], shrink: 8, loop_count: 1 }, "pocket", 7),
      tool, st,
    );
    const expected =
      (3 * other + 2 * Math.hypot(lens[0]!, 3) + Math.hypot(lens[0]!, 1)) / 30 +
      (14 * 2.54 * 3) / 30 + // inter-ring feeds
      (5 + 8 + 11) / 10 + // plunges
      (8 + 11 + 12) / 50 + // retracts (level depths 3, 6, 7)
      (10 + 2 * 14 * 2.54) / 50 + // approaches
      lens[0]! / 30; // bottom tail, flat
    expect(got).toBeCloseTo(expected, 6);
  });

  test("else branch shallow single level drops the depth, not stepdown (depth 1.5)", () => {
    const lens = Array.from({ length: 15 }, (_, k) => Math.max(0, 360 - 8 * (3.175 + k * 2.54)));
    const other = lens.reduce((a, b) => a + b, 0) - lens[0]!;
    const got = estPocket(
      layer({ area_mm2: 8000, perimeter_mm: 360, min_width_mm: 80, depth_mm: 1.5, bbox_mm: [0, 0, 100, 80], shrink: 8, loop_count: 1 }, "pocket", 1.5),
      tool, st,
    );
    const expected =
      (other + Math.hypot(lens[0]!, 1.5)) / 30 +
      (14 * 2.54) / 30 +
      5 / 10 +
      (5 + 1.5) / 50 +
      10 / 50 +
      lens[0]! / 30;
    expect(got).toBeCloseTo(expected, 6);
  });

  test("else branch MRR-wins control: ramp delta absorbed by the min, unchanged", () => {
    // Wiggly outline (perim 600 on 100x80): full ring sum loses
    // to MRR, so the ring-0 hypot form cannot move the total.
    const got = estPocket(
      layer({ area_mm2: 8000, perimeter_mm: 600, min_width_mm: 80, depth_mm: 7, bbox_mm: [0, 0, 100, 80], shrink: 8, loop_count: 1 }, "pocket", 7),
      tool, st,
    );
    expect(got).toBeCloseTo(342.3123632545932, 6);
  });

  // Concentric annulus R20/R10. Entries: first ring (chain:
  // ring 1 flat) + island contour re-entered (ramp + flat).
  // Plunges: first ring feeds to prevZ (gap + li*stepdown);
  // the re-entered contour feeds only to entryZ, whose depth
  // below the top is min(li*stepdown, max(0, levelDepth -
  // stepdown)) — equal on full levels, shallower on a partial
  // last level (v426plungeentry).
  function islandGot(depth: number): number {
    return estPocket(
      layer({
        area_mm2: 942.478, perimeter_mm: 125.664, min_width_mm: 10, depth_mm: depth,
        corner_angles_deg: [], bbox_mm: [0, 0, 40, 40], shrink: 2 * Math.PI,
        loop_count: 1, notches: [], island_count: 1,
        islands: [{ perim_mm: 62.832, bbox_mm: [10, 10, 30, 30], start_mm: [30, 20], outward_mm: [1, 0] }],
        start_mm: [40, 20], winding_ccw: true,
      }, "pocket", depth),
      tool, st,
    );
  }
  function islandExpected(depth: number): number {
    const first = 125.664 - 2 * Math.PI * 3.175;
    const chain = 125.664 - 2 * Math.PI * 5.715 + 2.54;
    const isl = 62.832 + 2 * Math.PI * 3.175;
    const nPasses = Math.ceil(depth / 3);
    let expected = 0;
    for (let li = 0; li < nPasses; li++) {
      const levelDepth = Math.min((li + 1) * 3, depth);
      const drop = levelDepth - Math.min(li * 3, depth);
      const entryDepth = Math.min(li * 3, Math.max(0, levelDepth - 3));
      const firstFeed = Math.hypot(first, drop) + (li === nPasses - 1 ? first : 0) + chain;
      const islFeed = Math.hypot(isl, Math.min(3, depth)) + isl;
      // Horizontals: nominal first approach, then start-to-start
      // (first entry ends at ring-1 start x=34.285, island entry
      // starts/ends x=33.175, first entry starts x=36.825).
      expected += firstFeed / 30 + (5 + li * 3) / 10 + (5 + levelDepth) / 50 + (li === 0 ? 10 : 3.65) / 50;
      expected += islFeed / 30 + (5 + entryDepth) / 10 + (5 + levelDepth) / 50 + 1.11 / 50;
    }
    return expected;
  }

  test("island branch: first ring drops the level step, island contour drops min(stepdown, depth)", () => {
    // Depth 7 (drops 3, 3, 1): last-level entryDepth 4, not
    // li*stepdown 6 — base overstates the contour plunge by
    // 2 mm / plunge 10 = 0.2 s.
    expect(islandGot(7)).toBeCloseTo(islandExpected(7), 6);
  });

  test("island plunge: barely-partial last level feeds re-entered entry to entryZ (depth 3.1)", () => {
    // entryDepth on level 1 is 0.1, not 3 — base overstates by
    // 2.9 mm / plunge 10 = 0.29 s.
    expect(islandGot(3.1)).toBeCloseTo(islandExpected(3.1), 6);
  });

  test("island plunge controls: exact-multiple and shallow depths unchanged", () => {
    // Depth 6: entryDepth == li*stepdown every level. Depth
    // 1.5: single level, entryDepth 0. Both pass on base.
    expect(islandGot(6)).toBeCloseTo(islandExpected(6), 6);
    expect(islandGot(1.5)).toBeCloseTo(islandExpected(1.5), 6);
  });

  test("filled branch: every run ramps min(stepdown, depth) then flats (60x40, depth 6)", () => {
    // Centred ledge band: 5 straddle rings (2 runs each, equal
    // arcs) + 2 closed rings; 12 runs, 2 levels, drop 3.
    const runLens = [72.95, 72.95, 62.79, 62.79, 52.63, 52.63, 42.47, 42.47, 32.31, 32.31, 65.0, 44.68];
    const got = estPocket(
      layer({
        area_mm2: 2400, perimeter_mm: 200, min_width_mm: 40, depth_mm: 6,
        bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
        notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [25, 18, 35, 22] }],
      }, "pocket", 6),
      tool, st,
    );
    // Stacked composition (v426kookgougefix): flat traversal
    // re-enters across the chord (2*alongLen per straddle
    // ring, along 53.65/48.57/43.49/38.41/33.33) and the
    // horizontals run end-to-start (straddle clip 10.35,
    // inter-ring hypot(2.54, 10.35) x4, then to the closed
    // rings), first run start [56.825, 25.175].
    const chord = 2 * (53.65 + 48.57 + 43.49 + 38.41 + 33.33);
    const horiz =
      5 * 10.35 + 4 * Math.hypot(2.54, 10.35) +
      Math.hypot(30.79, 1.05) + Math.hypot(2.54, 2.54);
    const cut = (2 * (runLens.reduce((s, len) => s + Math.hypot(len, 3) + len, 0) + chord)) / 30;
    const expected =
      cut +
      12 * 1.3 + // entry plunges per run (0.5 + 0.8)
      12 * 0.38 + // retracts per run ((8+11)/50)
      (2 * horiz) / 50 + // horizontal rapids, 2 levels
      Math.hypot(38.41, 6.76) / 50; // inter-level rapid
    expect(got).toBeCloseTo(expected, 6);
  });

  test("bore helix arcs are 3D semicircles + flat bottom circle (dia 12, depth 7)", () => {
    // rh 2.825, revs 3, dzPerArc 7/6; entry gap/plunge, retract.
    const got = estBore(
      layer({ depth_mm: 7, hole_dia_mm: 12, hole_count: 1 }, "bore", 7, { centres: [[0, 0]], diameter: 12 }),
      tool, st,
    );
    const expected =
      (2 * 3 * Math.hypot(Math.PI * 2.825, 7 / 6) + 2 * Math.PI * 2.825) / 30 +
      5 / 10 +
      (5 + 7) / 50;
    expect(got).toBeCloseTo(expected, 6);
  });

  test("bore pillar helices are 3D too, per radius (dia 20, depth 10, 2 centres)", () => {
    // Radii 6.825 + 3.175 (pillar), revs 4, dzPerArc 1.25.
    const got = estBore(
      layer({ depth_mm: 10, hole_dia_mm: 20, hole_count: 2 }, "bore", 10, { centres: [[0, 0], [50, 0]], diameter: 20 }),
      tool, st,
    );
    const arc = [6.825, 3.175].reduce(
      (s, r) => s + (2 * 4 * Math.hypot(Math.PI * r, 1.25) + 2 * Math.PI * r) / 30, 0,
    );
    const perHole = arc + 2 * (5 / 10) + Math.hypot(3.65, 15) / 50 + 15 / 50;
    expect(got).toBeCloseTo(2 * perHole + 50 / 50, 6);
  });

  test("bore rapid-down helices only the cut depth, still 3D (start 5, cut 7)", () => {
    const st2 = toolplanSettings(CFG);
    st2._part_z_top = {};
    st2._layer_names = new Set(["POCKET1"]);
    st2._layer_op = { POCKET1: "pocket" };
    const got = estBore(
      layer({ depth_mm: 7, hole_dia_mm: 12, hole_count: 1 }, "bore", 7,
        { centres: [[0, 0]], diameter: 12, start_depth: 5, depends_on: "POCKET1" }),
      tool, st2,
    );
    const expected =
      (2 * 3 * Math.hypot(Math.PI * 2.825, 7 / 6) + 2 * Math.PI * 2.825) / 30 +
      (5 + 5 - 1) / 50 + 1 / 10 + // rapid down cleared column + 1 mm plunge
      (5 + 12) / 50; // retract from full depth
    expect(got).toBeCloseTo(expected, 6);
  });

  test("facing control: contour is flat (plunge to level, then planar), horizontal exact", () => {
    const got = estPocket(
      layer({ area_mm2: 597.917, perimeter_mm: 100, min_width_mm: 20, depth_mm: 3, bbox_mm: [550.25, 26.35, 580.25, 46.35], loop_count: 1, contour_sharp: 8 }, "facing", 3),
      tool, st,
    );
    expect(got).toBeCloseTo(16.439273802454593, 6);
  });

  test("pure-MRR control: multi-loop area sweep stands, no ramp delta on top", () => {
    const got = estPocket(
      layer({ area_mm2: 2000, perimeter_mm: 200, min_width_mm: 30, depth_mm: 6, loop_count: 2 }, "pocket", 6),
      tool, st,
    );
    expect(got).toBeCloseTo(62.6551345418668, 6);
  });
});

describe("multi-loop slot ring-0 ramp is per-loop (v426rampring0)", () => {
  // Two 30x12 slots merged: area 720, perim 168, shrink 16,
  // min_width 12, depth 9 (slotR 0.714, ringT wins over MRR).
  // Per loop ring 0 = 84 - 8*3.175 = 58.6, merged 117.2; ring 1
  // merged 76.56 flat. EM6.35 as above (feed 30, stepdown 3).
  const twoSlots = (loop_rings?: PlanInputLayer["est"]["loop_rings"]) =>
    layer({
      area_mm2: 720, perimeter_mm: 168, min_width_mm: 12, depth_mm: 9,
      bbox_mm: [0, 0, 70, 12], shrink: 16, loop_count: 2,
      ...(loop_rings ? { loop_rings } : {}),
    });
  const ring = (collapse_mm: number, notches: { width_mm: number; mouth_mm: number; orig_mm: number; bbox_mm: [number, number, number, number] }[] = []) =>
    ({ perim_mm: 84, shrink: 8, collapse_mm, notches });
  // Shared terms: ring 1 flat x3 levels, inter-ring feed,
  // plunges/retracts/approaches per entry, bottom tail.
  const shared = (entries: number, tailLen: number) =>
    (3 * 76.56) / 30 +
    (2.54 * 3) / 30 +
    entries * 2.4 +
    (entries * (8 + 11 + 14)) / 50 +
    (3 * entries * 10) / 50 +
    tailLen / 30;

  test("two cutting loops: ramp is sum of per-loop hypots, not hypot of merged", () => {
    const got = estPocket(twoSlots([ring(6), ring(6)]), tool, st);
    const expected = shared(2, 117.2) + (3 * 2 * Math.hypot(58.6, 3)) / 30;
    expect(got).toBeCloseTo(expected, 6);
  });

  test("no loop_rings: merged hypot fallback stands (control)", () => {
    const got = estPocket(twoSlots(), tool, st);
    const expected = shared(2, 117.2) + (3 * Math.hypot(117.2, 3)) / 30;
    expect(got).toBeCloseTo(expected, 6);
  });

  test("skipped loop stays in the split sum (merged-bundle decision pin)", () => {
    // Loop 2's true offset is empty (collapse 3.0 <= 3.175): it
    // already contributes no entry and no tail flat (entries 1,
    // tail 58.6), but its ring-0 length stays in the ramp split
    // — the merged cut bundle charges every loop's ring lengths
    // and prices no filled-run flat, and excluding the skipped
    // ramp alone moved D0.60 away from motion (header). The
    // split still applies: 2 per-loop hypots, not hypot(merged).
    const got = estPocket(twoSlots([ring(6), ring(3.0)]), tool, st);
    const expected = shared(1, 58.6) + (3 * 2 * Math.hypot(58.6, 3)) / 30;
    expect(got).toBeCloseTo(expected, 6);
  });

  test("filled loop stays in the ramp sum (its runs ramp)", () => {
    // Loop 2 is filled for this tool (notch 4x4 < 2*toolR) with
    // collapse 3.0: the filled outline forms runs that ramp, so
    // its ring-0 length stays in the per-loop sum even though
    // the tail already excludes it (tail 58.6, entries 2).
    const filled = ring(3.0, [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [40, 4, 44, 8] }]);
    const got = estPocket(twoSlots([ring(6), filled]), tool, st);
    const expected = shared(2, 58.6) + (3 * 2 * Math.hypot(58.6, 3)) / 30;
    expect(got).toBeCloseTo(expected, 6);
  });

  test("multi-loop else control: pure MRR stands even with loop_rings", () => {
    // The else ring sum is single-contour guarded; a multi-loop
    // else layer never reaches it. Records sized so the per-loop
    // tail equals the merged tail (shrink pi + pi = 2*pi), entry
    // count 2 either way — total identical to the pure-MRR pin.
    const got = estPocket(
      layer({
        area_mm2: 2000, perimeter_mm: 200, min_width_mm: 30, depth_mm: 6, loop_count: 2,
        loop_rings: [
          { perim_mm: 100, shrink: Math.PI, collapse_mm: 10, notches: [] },
          { perim_mm: 100, shrink: Math.PI, collapse_mm: 10, notches: [] },
        ],
      }, "pocket", 6),
      tool, st,
    );
    expect(got).toBeCloseTo(62.6551345418668, 6);
  });
});

// v426ramphorizmultiloop census (base 919b377): the brief's
// slot/else per-loop ring-0 hypot already landed as
// v426rampring0 (ad8d0b4, in the 21-slice stack) — slot splits
// per loop above, else is single-contour guarded (merged ==
// per-loop) and multi-loop else prices pure MRR (control
// above). Stored five-job layers carry no loop_rings at all,
// so no production delta remains there. The hostile residual
// in the same form: loop_rings is trusted on length alone, so
// a stored/hand-written record set whose perim_mm values do
// not sum to the layer's merged perimeter_mm (the classifier
// merge sums both, 3 dp) prices a ramp — and tail/entry terms
// — for geometry the layer does not have: two 30x12 slots
// (merged fallback 30.860506) read 700.640 with perim 10000x2,
// 15.830 with perim 0x2, NaN/Infinity with non-finite perim,
// and throw on null/missing-notch records. Bogus records must
// fall back to the merged form exactly, as absent records do.
describe("bogus loop_rings fall back to merged (v426ramphorizmultiloop)", () => {
  const twoSlots = (loop_rings?: unknown) =>
    layer({
      area_mm2: 720, perimeter_mm: 168, min_width_mm: 12, depth_mm: 9,
      bbox_mm: [0, 0, 70, 12], shrink: 16, loop_count: 2,
      ...(loop_rings !== undefined
        ? { loop_rings: loop_rings as PlanInputLayer["est"]["loop_rings"] }
        : {}),
    });
  const ring = (perim_mm: unknown, extra: Record<string, unknown> = {}) => ({
    perim_mm, shrink: 8, collapse_mm: 6, notches: [], ...extra,
  });
  const merged = () => estPocket(twoSlots(), tool, st);

  test("control: consistent records still split per loop", () => {
    const got = estPocket(twoSlots([ring(84), ring(84)]), tool, st);
    expect(got).toBeGreaterThan(merged());
    expect(got - merged()).toBeCloseTo(0.011509, 6);
  });

  test.each([
    ["huge perim", [ring(10000), ring(10000)]],
    ["zero perim", [ring(0), ring(0)]],
    ["negative perim", [ring(-84), ring(-84)]],
    ["NaN perim", [ring(NaN), ring(84)]],
    ["infinite perim", [ring(Infinity), ring(84)]],
    ["string perim", [ring("84"), ring(84)]],
    ["perim sum mismatch", [ring(84), ring(10)]],
    ["null records", [null, null]],
    ["missing notches", [
      { perim_mm: 84, shrink: 8, collapse_mm: 6 },
      { perim_mm: 84, shrink: 8, collapse_mm: 6 },
    ]],
    ["NaN collapse", [ring(84, { collapse_mm: NaN }), ring(84)]],
    ["NaN start", [ring(84, { start_mm: [NaN, 0] }), ring(84, { start_mm: [40, 0] })]],
  ])("%s: merged fallback, byte-identical to absent", (_name, rings) => {
    expect(estPocket(twoSlots(rings), tool, st)).toBe(merged());
  });

  test("rounding-scale perim mismatch still splits (classifier 3 dp)", () => {
    // Each record and the merged perimeter round to 3 dp, so a
    // legit sum can differ by ~0.001/loop; that must not trip
    // the fallback and lose the per-loop split.
    const got = estPocket(twoSlots([ring(84.001), ring(84.001)]), tool, st);
    expect(got).toBeGreaterThan(merged());
  });
});

describe("loop_rings shrink distribution validation (v426ramphorizshrinkdist)", () => {
  // Same two 30x12 slots as the rampring0 describe: merged
  // perim 168, shrink 16, ring-0 merged 117.2, per-loop true
  // 58.6 + 58.6. Bogus shrink records must price exactly as
  // absent records (merged ramp hypot + merged tail; entry
  // count 2 either way, approaches nominal either way).
  const twoSlots = (loop_rings?: PlanInputLayer["est"]["loop_rings"]) =>
    layer({
      area_mm2: 720, perimeter_mm: 168, min_width_mm: 12, depth_mm: 9,
      bbox_mm: [0, 0, 70, 12], shrink: 16, loop_count: 2,
      ...(loop_rings ? { loop_rings } : {}),
    });
  const ringS = (shrink: number) =>
    ({ perim_mm: 84, shrink, collapse_mm: 6, notches: [] as never[] });
  const shared = (tailLen: number) =>
    (3 * 76.56) / 30 + (2.54 * 3) / 30 + 2 * 2.4 +
    (2 * (8 + 11 + 14)) / 50 + (3 * 2 * 10) / 50 + tailLen / 30;
  const absentPrice = shared(117.2) + (3 * Math.hypot(117.2, 3)) / 30;

  test("plausible shrink-sum mismatch falls back merged (0+0, 100+100, 8+0)", () => {
    for (const rings of [[ringS(0), ringS(0)], [ringS(100), ringS(100)], [ringS(8), ringS(0)]]) {
      expect(estPocket(twoSlots(rings), tool, st)).toBeCloseTo(absentPrice, 9);
    }
  });

  test("negative / non-finite / non-number shrink_i falls back merged", () => {
    // -8+24 is sum-preserving: genuine loopShrink is
    // abs-valued, so a negative record is bogus even when
    // the sum matches; Steiner substitution broke the sum.
    const bogus = [
      [ringS(-8), ringS(24)],
      [ringS(NaN), ringS(8)],
      [ringS(Infinity), ringS(8)],
      [ringS("8" as unknown as number), ringS(8)],
      [{ perim_mm: 84, collapse_mm: 6, notches: [] as never[] }, ringS(8)],
    ] as PlanInputLayer["est"]["loop_rings"][];
    for (const rings of bogus) {
      expect(estPocket(twoSlots(rings), tool, st)).toBeCloseTo(absentPrice, 9);
    }
  });

  test("control: 3 dp rounding-scale shrink sum still splits", () => {
    // 8.001+8.001 vs merged 16: within 0.0015/loop + 0.001.
    const len = 84 - 8.001 * 3.175;
    const expected = shared(2 * len) + (3 * 2 * Math.hypot(len, 3)) / 30;
    expect(estPocket(twoSlots([ringS(8.001), ringS(8.001)]), tool, st))
      .toBeCloseTo(expected, 6);
  });

  test("control: degenerate shrink_i stays Steiner per loop (shrinkguard design)", () => {
    // Hairpin class 7e15 with merged 16: sum check exempt,
    // that loop prices Steiner in ramp and tail alike.
    const steinerLen = 84 - 2 * Math.PI * 3.175;
    const expected =
      shared(58.6 + steinerLen) +
      (3 * (Math.hypot(58.6, 3) + Math.hypot(steinerLen, 3))) / 30;
    expect(estPocket(twoSlots([ringS(8), ringS(7e15)]), tool, st))
      .toBeCloseTo(expected, 6);
  });

  test("decision pin: sum-preserving wrong split 16+0 / 12+4 stands, tail invariant", () => {
    // Indistinguishable from genuine unequal loops. Tail sum
    // is the merged 117.2 either way (linear, no clamp); only
    // the ramp hypot sum concentrates: +0.003534 s (16+0) and
    // +0.000754 s (12+4) over the true 8+8 split on this form.
    const truePrice = shared(117.2) + (3 * 2 * Math.hypot(58.6, 3)) / 30;
    const split160 = estPocket(twoSlots([ringS(16), ringS(0)]), tool, st);
    expect(split160).toBeCloseTo(
      shared(117.2) + (3 * (Math.hypot(33.2, 3) + Math.hypot(84, 3))) / 30, 6);
    expect(split160 - truePrice).toBeCloseTo(0.003534, 6);
    const split124 = estPocket(twoSlots([ringS(12), ringS(4)]), tool, st);
    expect(split124).toBeCloseTo(
      shared(117.2) + (3 * (Math.hypot(45.9, 3) + Math.hypot(71.3, 3))) / 30, 6);
    expect(split124 - truePrice).toBeCloseTo(0.000754, 6);
  });
});
