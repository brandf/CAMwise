// estProfile partial multi-loop vanishing (pocketvanishsibling
// §4.3, v426profilevanishloops): some through-cut wires vanish
// at wallOff, others fly — the merged contour + per-contour
// entry bundle prices the vanishing wires' share too.
//
// Sibling coverage awaiting stack (not in base fbc6db86):
// profilevanishbundle drops a collapse+min-width-proven wire,
// profilehelicalvanish its helical delta, offsetfailedwire a
// lobe_collapse_mm-proven wire, pocketvanishsibling zeroes the
// all-vanishing layer. None reads the two proofs already in
// older records: (a) loop_rings perim_i <= 2*pi*wallOff — a
// wire containing a wallOff disc has width >= 2*wallOff in
// every direction, so perim > 2*pi*wallOff (Crofton); at or
// below, offsetLoopAll is empty (circle r3 / r=wallOff tangency
// probed empty, r3.2 flies) — and (b) a loop_outlines wire
// whose own offset is empty (the generator's exact lobes,
// already read for tab distribution). Partial only: all-fly
// and all-vanish price byte-identical (all-vanish is
// pocketvanishsibling's zero). Thin-rect rings-only (contour_i
// 26.6 > 0, perim 52 > 2*pi*wallOff) and no-record forms carry
// no sound proof and stay priced — decision pins below.
//
// Census base fbc6db86 (EM6.35 feed30 plunge10 stepdown3
// depth8 tabs 4x5x3, probe tmp-scratch/v426profilevanishloops):
//   big circle r20 + small circle r3, rings only:
//     20.102326 vs survivor-only 14.682178 (over 5.420148)
//   thin rect 20x6 outline + big rect 40x40 null wire:
//     26.362998 vs survivor-only 18.170495 (over 8.192503)
//   three-loop starts (vanishing middle start 100 mm away):
//     54.518102 vs survivor ref 42.972673 (over 11.545429)
//   tab-less partial 24.650976 vs survivor 17.687446.
// Run: bun test lib/pipeline/profile_vanish_loops.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab survivor entry ramp; fresh-measured.
import { describe, test, expect } from "bun:test";
import {
  estProfile,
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
const stTabless = toolplanSettings({
  ...CFG,
  tabs: { count: 0, enabled: false, length_mm: 5, thickness_mm: 3 },
});
stTabless._part_z_top = {};

const ring = (perim_mm: number, shrink: number) => ({
  perim_mm,
  shrink,
  notches: [],
  collapse_mm: 9999,
});
const big = ring(125.664, 6.283); // circle r20
const small = ring(18.85, 6.283); // circle r3, vanishes at wallOff 3.175
const bigR = ring(160, 8); // rect 40x40
const thinR = ring(52, 8); // rect 20x6, vanishes, contour_i 26.6 > 0

function L(
  est: PlanInputLayer["est"],
  name = "THROUGH_CUT",
): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P06",
    start_depth: 0,
    cut_depth: 8,
    est,
  };
}
const partialRings = () =>
  L({
    perimeter_mm: 144.514,
    depth_mm: 8,
    loop_count: 2,
    shrink: 12.566,
    loop_rings: [big, small],
  });
const survivorCircle = () =>
  L({
    perimeter_mm: 125.664,
    depth_mm: 8,
    loop_count: 1,
    shrink: 6.283,
    loop_rings: [big],
  });

describe("estProfile partial multi-loop vanishing", () => {
  test("rings-only perim proof: partial == survivor-only", () => {
    expect(estProfile(partialRings(), tool, st)).toBeCloseTo(
      estProfile(survivorCircle(), tool, st),
      9,
    );
    expect(estProfile(survivorCircle(), tool, st)).toBeCloseTo(14.697960, 6);
  });

  test("outlines proof: thin-rect wire drops, == survivor-only", () => {
    const outlines = [
      [
        ["L", 0, 0, 20, 0],
        ["L", 20, 0, 20, 6],
        ["L", 20, 6, 0, 6],
        ["L", 0, 6, 0, 0],
      ],
      null,
    ] as PlanInputLayer["est"]["loop_outlines"];
    const partial = L({
      perimeter_mm: 212,
      depth_mm: 8,
      loop_count: 2,
      shrink: 16,
      loop_rings: [thinR, bigR],
      loop_outlines: outlines,
    });
    const survivor = L({
      perimeter_mm: 160,
      depth_mm: 8,
      loop_count: 1,
      shrink: 8,
      loop_rings: [bigR],
    });
    expect(estProfile(partial, tool, st)).toBeCloseTo(
      estProfile(survivor, tool, st),
      9,
    );
    expect(estProfile(survivor, tool, st)).toBeCloseTo(18.186277, 6);
  });

  test("three-loop starts: path/ret over flying starts only", () => {
    const loops3 = [
      { min_width_mm: 40, perimeter_mm: 125.664, start_mm: [0, 0] },
      { min_width_mm: 6, perimeter_mm: 18.85, start_mm: [0, 100] },
      { min_width_mm: 40, perimeter_mm: 160, start_mm: [100, 0] },
    ] as PlanInputLayer["est"]["loops"];
    const partial = L({
      perimeter_mm: 304.514,
      depth_mm: 8,
      loop_count: 3,
      shrink: 20.566,
      loop_rings: [big, small, bigR],
      loops: loops3,
    });
    const ref = L({
      perimeter_mm: 285.664,
      depth_mm: 8,
      loop_count: 2,
      shrink: 14.283,
      loop_rings: [big, bigR],
      loops: [loops3![0]!, loops3![2]!],
    });
    expect(estProfile(partial, tool, st)).toBeCloseTo(
      estProfile(ref, tool, st),
      9,
    );
    expect(estProfile(ref, tool, st)).toBeCloseTo(43.004237, 6);
  });

  // Verifier §5 (Dec 11): lobeRecord.perims is NOT the flown
  // list in general — a null survivor with contour_i <= 0
  // contributes no perim, a null vanishing wire with
  // contour_i > 0 contributes one. Entry/helical may read
  // perims only when per-wire counts prove every survivor
  // contributes >= 1 and every vanishing wire 0; otherwise
  // effContours/vanishingContours price (and tab
  // distribution falls back to the positive vanishing
  // contours, not the ungated perims).
  const rect40 = [
    ["L", 0, 0, 40, 0],
    ["L", 40, 0, 40, 40],
    ["L", 40, 40, 0, 40],
    ["L", 0, 40, 0, 0],
  ];
  test("serrated survivor omitted from perims: bundle not dropped", () => {
    // Serrated ring 300/100 (contour_i -17.5) + recorded
    // 40x40 survivor + vanishing small null wire. Pre-fix
    // flown = perims.length = 1: 16.420495, under the
    // survivor-only ref by 5.530000.
    const partial = L({
      perimeter_mm: 478.85,
      depth_mm: 8,
      loop_count: 3,
      shrink: 114.283,
      loop_rings: [ring(300, 100), bigR, small],
      loop_outlines: [null, rect40, null] as PlanInputLayer["est"]["loop_outlines"],
    });
    const ref = L({
      perimeter_mm: 460,
      depth_mm: 8,
      loop_count: 2,
      shrink: 108,
      loop_rings: [ring(300, 100), bigR],
      loop_outlines: [null, rect40] as PlanInputLayer["est"]["loop_outlines"],
    });
    expect(estProfile(partial, tool, st)).toBeCloseTo(
      estProfile(ref, tool, st),
      9,
    );
    expect(estProfile(ref, tool, st)).toBeCloseTo(21.982059, 6);
  });

  test("mirror: vanishing null wire in perims, bundle not retained", () => {
    // Vanishing null wire perim 19 shrink 2 (contour_i
    // +12.65) + recorded 40x40 survivor. Pre-fix flown =
    // perims.length = 2: 23.405733, over the survivor-only
    // ref by 5.235238.
    const partial = L({
      perimeter_mm: 179,
      depth_mm: 8,
      loop_count: 2,
      shrink: 10,
      loop_rings: [bigR, ring(19, 2)],
      loop_outlines: [rect40, null] as PlanInputLayer["est"]["loop_outlines"],
    });
    const ref = L({
      perimeter_mm: 160,
      depth_mm: 8,
      loop_count: 1,
      shrink: 8,
      loop_rings: [bigR],
    });
    expect(estProfile(partial, tool, st)).toBeCloseTo(
      estProfile(ref, tool, st),
      9,
    );
    expect(estProfile(ref, tool, st)).toBeCloseTo(18.186277, 6); // capramp3d +0.015782 (chunk53; mirror partial==ref restored by xyPerim gate)
  });

  test("composition swap: perims count matches, wires do not", () => {
    // Serrated survivor omitted AND vanishing null wire
    // included: perims.length == effContours, so a count
    // gate alone admits the swap; per-wire counts reject.
    const partial = L({
      perimeter_mm: 479,
      depth_mm: 8,
      loop_count: 3,
      shrink: 110,
      loop_rings: [ring(300, 100), bigR, ring(19, 2)],
      loop_outlines: [null, rect40, null] as PlanInputLayer["est"]["loop_outlines"],
    });
    const ref = L({
      perimeter_mm: 460,
      depth_mm: 8,
      loop_count: 2,
      shrink: 108,
      loop_rings: [ring(300, 100), bigR],
      loop_outlines: [null, rect40] as PlanInputLayer["est"]["loop_outlines"],
    });
    expect(estProfile(partial, tool, st)).toBeCloseTo(
      estProfile(ref, tool, st),
      9,
    );
    expect(estProfile(ref, tool, st)).toBeCloseTo(21.982059, 6);
  });

  test("tab-less partial == survivor-only", () => {
    expect(estProfile(partialRings(), tool, stTabless)).toBeCloseTo(
      estProfile(survivorCircle(), tool, stTabless),
      9,
    );
  });

  test("allowance pushes wallOff past the wire: partial == survivor", () => {
    expect(estProfile(partialRings(), tool, st, 0, 0.5)).toBeCloseTo(
      estProfile(survivorCircle(), tool, st, 0, 0.5),
      9,
    );
  });

  test("cross-shift: pre-fix stored record read post-fix, repeat identical", () => {
    const stored = JSON.parse(JSON.stringify(partialRings())) as PlanInputLayer;
    const a = estProfile(stored, tool, st);
    const b = estProfile(stored, tool, st);
    expect(a).toBe(b);
    expect(a).toBeCloseTo(estProfile(survivorCircle(), tool, st), 9);
  });

  // Controls: byte-identical to base.
  test("overcut pulls wallOff back: small circle flies, priced as base", () => {
    expect(estProfile(partialRings(), tool, st, 0.5)).toBeCloseTo(20.501350, 6);
  });

  test("all-vanish byte-identical (pocketvanishsibling owns the zero)", () => {
    const all = L({
      perimeter_mm: 37.7,
      depth_mm: 8,
      loop_count: 2,
      shrink: 12.566,
      loop_rings: [small, small],
    });
    expect(estProfile(all, tool, st)).toBeCloseTo(7.553511, 6); // capramp3d ac4187ab sole mover (bisect chunk53)
  });

  test("all-fly byte-identical", () => {
    const all = L({
      perimeter_mm: 251.328,
      depth_mm: 8,
      loop_count: 2,
      shrink: 12.566,
      loop_rings: [big, big],
    });
    expect(estProfile(all, tool, st)).toBeCloseTo(31.115920, 6);
  });

  test("thin-rect rings-only: no sound proof, priced as base (decision)", () => {
    const partial = L({
      perimeter_mm: 212,
      depth_mm: 8,
      loop_count: 2,
      shrink: 16,
      loop_rings: [bigR, thinR],
    });
    expect(estProfile(partial, tool, st)).toBeCloseTo(26.094562, 6);
  });

  test("no records: unattributable, priced as base (decision)", () => {
    const partial = L({
      perimeter_mm: 144.514,
      depth_mm: 8,
      loop_count: 2,
      shrink: 12.566,
    });
    expect(estProfile(partial, tool, st)).toBeCloseTo(19.835807, 6);
  });

  test("serrated contour_i<0 but perim large: not dropped", () => {
    const partial = L({
      perimeter_mm: 425.664,
      depth_mm: 8,
      loop_count: 2,
      shrink: 106.283,
      loop_rings: [ring(300, 100), big],
    });
    expect(estProfile(partial, tool, st)).toBeCloseTo(19.093742, 6);
  });

  test("hostile/inconsistent records priced as base, finite", () => {
    const inconsistent = L({
      perimeter_mm: 200,
      depth_mm: 8,
      loop_count: 2,
      shrink: 12.566,
      loop_rings: [big, small],
    });
    expect(estProfile(inconsistent, tool, st)).toBeCloseTo(25.983524, 6);
    const short = L({
      perimeter_mm: 144.514,
      depth_mm: 8,
      loop_count: 2,
      shrink: 12.566,
      loop_rings: [small],
    });
    expect(estProfile(short, tool, st)).toBeCloseTo(19.835807, 6);
    const nan = L({
      perimeter_mm: 144.514,
      depth_mm: 8,
      loop_count: 2,
      shrink: 12.566,
      loop_rings: [big, ring(Number.NaN, 6.283)],
    });
    expect(Number.isFinite(estProfile(nan, tool, st))).toBe(true);
  });

  test("outer profile never drops (outward offset cannot vanish)", () => {
    const outer = L(
      {
        perimeter_mm: 144.514,
        depth_mm: 8,
        loop_count: 2,
        shrink: 12.566,
        loop_rings: [big, small],
      },
      "PROFILE",
    );
    expect(estProfile(outer, tool, st)).toBeCloseTo(28.661628, 6);
  });
});
