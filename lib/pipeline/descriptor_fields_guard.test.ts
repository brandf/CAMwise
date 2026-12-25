// Descriptor census 2 (swingdmaxnan §4.3, v426descriptorfields2):
// loop_count / min_width_mm / depth_mm / edge_ys_mm and the
// island / child / notch records — the adjacent est fields the
// perimeter/area/bbox census did not cover. Census on base
// 919b377 (battery_v426descriptorfields2 §0, probe-measured on
// a 30x20 rect: facing 35.273 / pocket 15.646 / profile 11.310 /
// finish 5.879 at EM6.35, depth 5, loop_count 1):
//   loop_count: NaN poisons pocket/profile/finish, Infinity
//     throws RangeError (array length), 1e6 prices 2.06e6 /
//     3.94e6 / 1.07e6 s, a string "5" prices 5 loops. Facing
//     ignores it (safe). Negative/zero already read as 1.
//   depth_mm: NaN poisons every estimator incl. bore; -100
//     prices facing -84.283 (negative seconds); 1e5 prices
//     facing 1.63e9 s; Infinity OOM-killed the probe (passes
//     loop / cumDrops array unbounded) — not in-test, the
//     same plausible check NaN/huge exercise (swing pattern).
//   min_width_mm: estimator prices are insensitive on rect/
//     slot fixtures, but selection is not — fits(6.35, Inf)
//     admits, overcutMmPerSide(6.35, NaN) is NaN, pickPocketTool
//     admits EM6.35 at Inf/1e12, and a negative/zero width
//     vanishes the sharp facing contour (37.933 -> 27.230)
//     where the absent field prices the bbox min side.
//   edge_ys_mm: a NaN (or string) entry adds TWO phantom
//     raster lines (NaN comparisons pass the bounds/dedupe
//     gates): [NaN] 35.273 -> 42.865, 3xNaN -> 58.049.
//     Inf/huge entries are bounds-skipped (safe).
//   island/child records (annulus legit 31.476, MRR fallback
//     27.607): island or child perim Inf -> Inf, 1e9 -> 6.7e7 /
//     2.0e8; child bbox NaN/Inf -> NaN, 1e9 box -> 4.1e6;
//     island start NaN -> NaN, 1e9 -> 4.0e7. Finish island/
//     child perim 1e9 -> 6.7e7 (NaN/Inf/negative already
//     ignored there). Child shrink/collapse hostile and
//     island_count hostile already fall back (safe, pinned).
//   notch records: orig_mm NaN -> pocket NaN; width/mouth
//     -100 with orig 1e9 -> 5.711 (under-price vs no-notch
//     15.646; legit ledge notch 21.622). NaN width/mouth
//     already fails the ledge test (safe).
//
// Guard semantics pinned here (plausibleShrink pattern):
// loop_count finite integer 1..1000 (bench max 11), depth_mm
// finite 0..1000 (bench max 30), min_width_mm finite
// 0..10000 (bench max 99.5; 10 m sheet side, swing cap),
// edge_ys entries finite, island/child perim finite
// 0<perim<=1e6 (swing perim cap) with plausible bbox/start,
// notch width/mouth/orig finite >= 0 (orig <= 1e6) with
// plausible bbox. Implausible prices the absent-field
// fallback: loop_count 1, depth cut_depth, min_width 0 (no
// tool fits / facing bbox min side), edge_y skipped, record
// ignored / island branch fails safe to the MRR, notch not a
// ledge. Legit prices do not move.
//
// Run: bun test lib/pipeline/descriptor_fields_guard.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFacing,
  estPocket,
  estProfile,
  estFinish,
  estBore,
  facingLineYs,
  fits,
  overcutMmPerSide,
  overcutLimitMmPerSide,
  pickPocketTool,
  profileToolDiameter,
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
st._part_z_top = { P01_P01: 9.5, P02_P02: 8, P01: 13 };
const tool = makeEndmill(6.35, st);

// 30x20 rect, depth 5, one loop (probe fixture, §0).
function rect(op: string, est: PlanInputLayer["est"] = {}): PlanInputLayer {
  return {
    layer: op.toUpperCase(),
    part: "P01",
    operation: op as PlanInputLayer["operation"],
    start_depth: 0,
    cut_depth: 5,
    est: {
      area_mm2: 600,
      perimeter_mm: 100,
      min_width_mm: 20,
      depth_mm: 5,
      bbox_mm: [0, 0, 30, 20],
      loop_count: 1,
      shrink: 8,
      ...est,
    },
  };
}
const LEGIT = { facing: 35.578, pocket: 15.646, profile: 11.318, finish: 5.879 }; // facing rect-proof flown form; profile +capramp 0.008
function expectRect(est: PlanInputLayer["est"]) {
  expect(estFacing(rect("facing", est), tool, st)).toBeCloseTo(LEGIT.facing, 3);
  expect(estPocket(rect("pocket", est), tool, st)).toBeCloseTo(LEGIT.pocket, 3);
  expect(estProfile(rect("profile", est), tool, st)).toBeCloseTo(LEGIT.profile, 3);
  expect(estFinish(rect("pocket", est), tool, st)).toBeCloseTo(LEGIT.finish, 3);
}

describe("descriptor fields guard: loop_count / depth_mm", () => {
  test("controls: legit rect prices, legit loop_count/depth scale", () => {
    expectRect({});
    expect(estProfile(rect("profile", { loop_count: 2 }), tool, st)).toBeCloseTo(16.369, 3); // +capramp 2 contours
    expect(estPocket(rect("pocket", { depth_mm: 0 }), tool, st)).toBeCloseTo(8.884, 3);
  });

  test("hostile loop_count prices the absent-field (1 loop) price", () => {
    for (const v of [NaN, Infinity, -Infinity, -100, 0, 1e6, "5", null] as unknown[]) {
      expectRect({ loop_count: v as number });
    }
  });

  test("hostile depth_mm prices the cut_depth fallback", () => {
    for (const v of [NaN, -100, -1, 1e5, "5", null] as unknown[]) {
      expectRect({ depth_mm: v as number });
    }
    // Bore reads depth too (legit bore at depth 5, 2 holes).
    const bore = (d: unknown) =>
      estBore(rect("bore", { depth_mm: d as number, hole_count: 2, hole_dia_mm: 10 }), tool, st);
    expect(bore(NaN)).toBeCloseTo(bore(5), 6);
    expect(bore(-100)).toBeCloseTo(bore(5), 6);
  });
});

describe("descriptor fields guard: min_width_mm / edge_ys_mm", () => {
  test("selection: hostile min_width admits nothing, overcut is the width-0 form", () => {
    expect(fits(6.35, 20)).toBe(true);
    expect(fits(6.35, 5)).toBe(false);
    for (const v of [NaN, Infinity, -Infinity, -100, 1e12]) {
      expect(fits(6.35, v)).toBe(false);
      expect(overcutMmPerSide(6.35, v)).toBeCloseTo(3.175, 6);
      expect(overcutLimitMmPerSide(v, st)).toBe(0);
      const [picked] = pickPocketTool(new Set([6.35]), new Map([[6.35, tool]]), v, null, st);
      expect(picked).toBeNull();
    }
    expect(overcutMmPerSide(6.35, 5)).toBeCloseTo(0.675, 6);
    // Through-cut slot profile tool: hostile width fits no tool.
    const slot = (mw: number): PlanInputLayer => ({
      layer: "P01__SLOT_PROFILE",
      part: "P01",
      operation: "profile",
      start_depth: 0,
      cut_depth: 5,
      est: { perimeter_mm: 100, depth_mm: 5, min_width_mm: mw, bbox_mm: [0, 0, 30, 20] },
    });
    expect(profileToolDiameter([slot(20)], st)).not.toBeNull();
    for (const v of [NaN, Infinity, 1e12]) {
      expect(profileToolDiameter([slot(v)], st)).toBeNull();
    }
  });

  test("facing vanish test: hostile min_width prices the bbox min side", () => {
    const sharp = { contour_sharp: 8, contour_round: 14.283 };
    expect(estFacing(rect("facing", sharp), tool, st)).toBeCloseTo(37.933, 3);
    for (const v of [NaN, -100, 0, Infinity, 1e12]) {
      expect(estFacing(rect("facing", { ...sharp, min_width_mm: v }), tool, st))
        .toBeCloseTo(37.933, 3);
    }
  });

  test("edge_ys_mm: non-finite entries add no phantom raster lines", () => {
    expect(facingLineYs([0, 0, 30, 20], [], 3.175, 2.54)).toHaveLength(7);
    expect(facingLineYs([0, 0, 30, 20], [10], 3.175, 2.54)).toHaveLength(9);
    // Interior edge_y contradicts the full-rect proof:
    // rect flown form prices, candidate overcount 42.865
    // superseded (facingabovebandmeanrun).
    expect(estFacing(rect("facing", { edge_ys_mm: [10] }), tool, st)).toBeCloseTo(LEGIT.facing, 3);
    for (const v of [[NaN], [NaN, NaN, NaN], [Infinity], [-Infinity], [1e12], ["x"], [null]] as unknown[][]) {
      expect(facingLineYs([0, 0, 30, 20], v as number[], 3.175, 2.54)).toHaveLength(7);
      expect(estFacing(rect("facing", { edge_ys_mm: v as number[] }), tool, st))
        .toBeCloseTo(LEGIT.facing, 3);
    }
  });
});

// Real-container annulus (island_branch fixture): legit island
// model 31.476 at overcut 0.66, MRR fallback 27.607 (§0).
function annulus(mut: (e: Record<string, unknown>) => void): PlanInputLayer {
  const e: Record<string, unknown> = {
    area_mm2: 1587, perimeter_mm: 144.513, min_width_mm: 5.03, depth_mm: 1.5,
    corner_angles_deg: [], corner_radius_mm: 23, bbox_mm: [26.35, 26.35, 72.35, 72.35],
    shrink: 6.431, loop_count: 1, notches: [], island_count: 1,
    islands: [{ perim_mm: 112.909, bbox_mm: [31.38, 31.38, 67.32, 67.32], start_mm: [67.32, 49.35], outward_mm: [1, 0] }],
    start_mm: [72.35, 49.35], winding_ccw: true,
    child_outers: [{ bbox_mm: [34.35, 34.35, 64.35, 64.35], perimeter_mm: 94.248, shrink: 6.431, start_mm: [64.35, 49.35] }],
  };
  mut(e);
  return {
    layer: "P01_P01__POCKET_D1.50", part: "P01_P01", operation: "pocket",
    start_depth: 0, cut_depth: 1.5, est: e as PlanInputLayer["est"],
  };
}
const annPrice = (mut: (e: Record<string, unknown>) => void) =>
  estPocket(annulus(mut), tool, st, null, 0.0, 0.66);
type Rec = Record<string, unknown>;
const isl = (e: Record<string, unknown>) => (e.islands as Rec[])[0]!;
const child = (e: Record<string, unknown>) => (e.child_outers as Rec[])[0]!;

describe("descriptor fields guard: island / child / notch records", () => {
  test("controls: legit annulus, safe hostile forms already fall back", () => {
    expect(annPrice(() => {})).toBeCloseTo(31.169, 3) // contour at wallOff (v428estimatorisland);
    // Child shrink/collapse and island_count hostile: already
    // the Steiner / MRR fallback — pinned, must not move.
    expect(annPrice((e) => { child(e).shrink = NaN; })).toBeCloseTo(31.368, 3);
    expect(annPrice((e) => { e.island_count = NaN; })).toBeCloseTo(26.357, 3) /* stacked measured */;
  });

  test("hostile island/child records fail safe to the MRR price", () => {
    const muts: ((e: Record<string, unknown>) => void)[] = [
      (e) => { isl(e).perim_mm = Infinity; },
      (e) => { isl(e).perim_mm = 1e9; },
      (e) => { child(e).perimeter_mm = Infinity; },
      (e) => { child(e).perimeter_mm = 1e9; },
      (e) => { isl(e).bbox_mm = [NaN, 0, 10, 10]; },
      (e) => { child(e).bbox_mm = [NaN, 0, 10, 10]; },
      (e) => { child(e).bbox_mm = [0, 0, 1e9, 1e9]; },
      (e) => { isl(e).start_mm = [NaN, 0]; },
      (e) => { isl(e).start_mm = [1e9, 0]; },
      (e) => { child(e).start_mm = [NaN, 0]; },
    ];
    muts.forEach((m,i)=>expect(annPrice(m)).toBeCloseTo([0,1,4,7,8].includes(i)?26.357:27.607,3)); // stacked measured
  });

  test("finish: hostile island/child perim prices no contour", () => {
    const islRec = (perim: number) => ({
      perim_mm: perim, bbox_mm: [40, 40, 60, 60] as [number, number, number, number],
      start_mm: [60, 50] as [number, number], outward_mm: [1, 0] as [number, number],
    });
    expect(estFinish(rect("pocket", { island_count: 1, islands: [islRec(62.832)] }), tool, st))
      .toBeGreaterThan(LEGIT.finish);
    for (const v of [NaN, Infinity, -5, 0, 1e9]) {
      expect(estFinish(rect("pocket", { island_count: 1, islands: [islRec(v)] }), tool, st))
        .toBeCloseTo(LEGIT.finish, 3);
      expect(estFinish(rect("pocket", {
        child_outers: [{ bbox_mm: [5, 5, 25, 15], perimeter_mm: v, shrink: 8, start_mm: [25, 10] }],
      }), tool, st)).toBeCloseTo(LEGIT.finish, 3);
    }
  });

  test("notch records: hostile notch is not a ledge", () => {
    const notch = (n: Record<string, unknown>) =>
      estPocket(rect("pocket", { notches: [n] as never }), tool, st);
    // Legit notch prices the filled branch: 21.622
    // + d1880clip 2fe1ecca 2.323227 (APPROACH 0.200 exact
    // on the sub-99%-fill form + rectangle intercept/clip/
    // run-starts 2.123227; bisect single mover, chunk36).
    // Corner-L flown rings (70.600/43.851/22.054) sit below
    // the shrink-form rings either way — filled-model
    // overprice on this form stands as decision pin.
    expect(notch({ width_mm: 4, mouth_mm: 4, orig_mm: 10, bbox_mm: [0, 0, 4, 10] }))
      .toBeCloseTo(23.945, 3);
    for (const n of [
      { width_mm: 4, mouth_mm: 4, orig_mm: NaN, bbox_mm: [0, 0, 4, 10] },
      { width_mm: -100, mouth_mm: -100, orig_mm: 1e9, bbox_mm: [0, 0, 4, 10] },
      { width_mm: 4, mouth_mm: 4, orig_mm: 1e9, bbox_mm: [0, 0, 4, 10] },
      { width_mm: 4, mouth_mm: 4, orig_mm: 10, bbox_mm: [NaN, 0, 4, 10] },
      { width_mm: NaN, mouth_mm: 4, orig_mm: 10, bbox_mm: [0, 0, 4, 10] },
    ]) {
      expect(notch(n)).toBeCloseTo(LEGIT.pocket, 3);
    }
  });
});
