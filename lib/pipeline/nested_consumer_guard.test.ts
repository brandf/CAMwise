// Nested-record consumer guard (nestedbboxsanitize §4.1,
// v426nestedconsumerguard): stored-job replan without
// layout/merge reaches nested-record consumers raw. Census on
// base 19d97c2 (probe-measured; descriptorfields2 already
// guards island/child/notch records in the filled + island
// branches, estFinish validBox covers the finish clip — the
// raw remainder):
//   child notches (childFilledPerim): orig 1e9 annulus
//     31.476 -> 21.343, width -100 / bbox NaN fill (23.963),
//     finish child contour erased 9.098 -> 5.879, null notch
//     throws. Est ledge orig 1e5 on perim 100: 15.646 -> 5.711
//     (orig cap 1e6 is not cross-field).
//   null / non-array nested lists (notches/islands/
//     child_outers) throw in estPocket/estFinish/island branch.
//   loop_rings start 1e9 (multi-loop cutting starts):
//     22.355 -> 6.0e7 s. entryExit pocket/profile raw fallback:
//     start/offset 1e9, collapse 1e9 + shrink 0.001 march to
//     -1e9, missing/null notches and null rings/loops throw.
//   ringProven presence arms: collapse 1e9 or island_count
//     1e9/"5" flips a no-ring pocket 0 -> ~2 s.
//   child collapse -5: annulus 31.476 -> 19.731, finish child
//     erased; outer start NaN poisons, 1e9 stands.
// Fix round (verifier §5): facing offset_mm read raw past
// the start/outward gate (offset [1e9, 0] -> entry
// [-3174999970, 10]); explicit entry_mm/exit_mm likewise raw
// at the entryExit head. Both gated (plausibleOffsetDir on
// offset ?? outward, plausibleRecordPoint on the explicit
// points); hostile prices the anchorless/centroid fallback.
// Guard semantics (caps mirror descriptorfields2 /
// descriptorsanitize: record box sides <= 10000, |coords|
// <= 1e6, perim/orig <= 1e6; collapse 0..10000 mirroring the
// classifier's 9999 never-collapses; offset |v| <= 4 mirroring
// loopOffsetDirMm's producer cap; island_count integer
// 0..1000 mirroring loop_count): implausible prices the
// absent-field fallback, plausible-but-wrong stands, legit
// prices do not move.
//
// Run: bun test lib/pipeline/nested_consumer_guard.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket, estFinish, estProfile, entryExit, makeEndmill,
  toolplanSettings, type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
  feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
  max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
  spindle_rpm: 20000, standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5], stepdown_mm: 3, stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = { P01_P01: 9.5, P02_P02: 8, P01: 13 };
const tool = makeEndmill(6.35, st);

function rect(est: Record<string, unknown> = {}, op = "pocket"): PlanInputLayer {
  return {
    layer: op.toUpperCase(), part: "P01",
    operation: op as PlanInputLayer["operation"],
    start_depth: 0, cut_depth: 5,
    est: {
      area_mm2: 600, perimeter_mm: 100, min_width_mm: 20, depth_mm: 5,
      bbox_mm: [0, 0, 30, 20], loop_count: 1, shrink: 8, ...est,
    } as PlanInputLayer["est"],
  };
}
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
type Rec = Record<string, unknown>;
const child = (e: Record<string, unknown>) => (e.child_outers as Rec[])[0]!;
const ann = (mut: (e: Record<string, unknown>) => void) =>
  estPocket(annulus(mut), tool, st, null, 0.0, 0.66);
const POCKET = 15.646, FINISH = 5.879, ANN = 31.169 /* contour at wallOff (v428estimatorisland) */, MRR = 26.357;

describe("nested consumer guard: child notch ledge", () => {
  test("controls: legit child notch fills, legit est ledge stands", () => {
    expect(ann(() => {})).toBeCloseTo(ANN, 3);
    expect(ann((e) => {
      child(e).notches = [{ width_mm: 4, mouth_mm: 4, orig_mm: 10, bbox_mm: [34, 34, 38, 44] }];
    })).toBeCloseTo(29.969, 3);
    expect(estPocket(rect({
      notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 10, bbox_mm: [0, 0, 4, 10] }],
    }), tool, st)).toBeCloseTo(23.945, 3) /* d1880clip 2fe1ecca +2.323227, descriptor twin (chunk38) */;
    // Finish: filled child forms where raw collapse skips.
    expect(estFinish(rect({
      child_outers: [{ bbox_mm: [5, 5, 25, 15], perimeter_mm: 60, shrink: 8, start_mm: [25, 10],
        collapse_mm: 1, notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 10, bbox_mm: [5, 5, 9, 15] }] }],
    }), tool, st)).toBeCloseTo(8.700, 3);
  });

  test("hostile child notch never fills (absent-notch price)", () => {
    for (const n of [
      { width_mm: 4, mouth_mm: 4, orig_mm: 1e9, bbox_mm: [0, 0, 4, 10] },
      { width_mm: -100, mouth_mm: 4, orig_mm: 50, bbox_mm: [0, 0, 4, 10] },
      { width_mm: 4, mouth_mm: 4, orig_mm: 50, bbox_mm: [NaN, 0, 4, 10] },
      { width_mm: 4, mouth_mm: -1, orig_mm: 50, bbox_mm: [0, 0, 4, 10] },
      null,
    ]) {
      expect(ann((e) => { child(e).notches = [n]; })).toBeCloseTo(ANN, 3);
      expect(estFinish(rect({
        child_outers: [{ bbox_mm: [5, 5, 25, 15], perimeter_mm: 60, shrink: 8, start_mm: [25, 10],
          notches: [n] }],
      }), tool, st)).toBeCloseTo(9.098, 3);
    }
    // Non-array child notches: no signal, never throws.
    expect(ann((e) => { child(e).notches = { a: 1 }; })).toBeCloseTo(ANN, 3);
  });

  test("est ledge orig beyond the outline is not a ledge", () => {
    for (const orig of [100, 1e5]) {
      expect(estPocket(rect({
        notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: orig, bbox_mm: [0, 0, 4, 10] }],
      }), tool, st)).toBeCloseTo(POCKET, 3);
    }
  });
});

describe("nested consumer guard: null / non-array records", () => {
  test("hostile list shapes price the absent-field form, never throw", () => {
    expect(estPocket(rect({ notches: [null] }), tool, st)).toBeCloseTo(POCKET, 3);
    expect(estPocket(rect({ notches: { a: 1 } }), tool, st)).toBeCloseTo(POCKET, 3);
    expect(estPocket(rect({
      notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 10, bbox_mm: [0, 0, 4, 10] }],
      island_count: 1, islands: [null],
    }), tool, st)).toBeCloseTo(23.945, 3) /* d1880clip 2fe1ecca +2.323227, descriptor twin (chunk38) */;
    expect(estFinish(rect({ island_count: 1, islands: [null] }), tool, st)).toBeCloseTo(FINISH, 3);
    expect(estFinish(rect({ islands: { a: 1 } }), tool, st)).toBeCloseTo(FINISH, 3);
    expect(estFinish(rect({ child_outers: [null] }), tool, st)).toBeCloseTo(FINISH, 3);
    expect(estFinish(rect({ child_outers: "x" }), tool, st)).toBeCloseTo(FINISH, 3);
    expect(ann((e) => { e.islands = [null]; })).toBeCloseTo(MRR, 3);
    expect(ann((e) => { e.child_outers = [null]; })).toBeCloseTo(27.607, 3);
    expect(ann((e) => { e.child_outers = { a: 1 }; })).toBeCloseTo(27.607, 3);
  });
});

describe("nested consumer guard: loop_rings starts / entry anchors", () => {
  const ring = (start: unknown) => ({
    perim_mm: 50, shrink: 8, notches: [], collapse_mm: 10,
    start_mm: start, outward_mm: [1, 0],
  });
  const multi = (rings: unknown) => rect({ loop_count: 2, loop_rings: rings });

  test("multi-loop cutting starts: hostile start prices nominal approaches", () => {
    expect(estPocket(multi([ring([0, 0]), ring([30, 0])]), tool, st)).toBeCloseTo(22.355, 3);
    // Hostile records are not this layer's records: the
    // merged (no loop_rings) form, pocketLoopRings' fallback.
    const absent = estPocket(rect({ loop_count: 2 }), tool, st);
    expect(estPocket(multi([ring([0, 0]), ring([1e9, 0])]), tool, st)).toBeCloseTo(absent, 6);
    expect(estPocket(multi([ring([0, 0]), ring([NaN, 0])]), tool, st)).toBeCloseTo(absent, 6);
  });

  const entry = (est: Record<string, unknown>, op = "pocket") => entryExit({
    operation: op, kind: op, _L: rect(est, op), tool,
    allowance_mm: 0, overcut_mm_per_side: 0,
  } as never);
  const oneRing = (r: Record<string, unknown>) => ({
    loop_rings: [{ perim_mm: 100, shrink: 8, notches: [], collapse_mm: 10,
      start_mm: [30, 10], outward_mm: [1, 0], offset_mm: [1, 0], ...r }],
  });
  const centroid: { entry: [number, number]; exit: [number, number] } =
    { entry: [15, 10], exit: [15, 10] };

  test("entryExit pocket: legit anchor stands, hostile prices centroid", () => {
    expect(entry(oneRing({}))).toEqual({ entry: [26.825, 10], exit: [21.745, 10] });
    for (const r of [
      { start_mm: [1e9, 0] }, { start_mm: [NaN, 0] },
      { offset_mm: [1e9, 0] }, { offset_mm: [100, 0] },
      { notches: [null] }, { notches: undefined },
    ]) {
      expect(entry(oneRing(r))).toEqual(centroid);
    }
    expect(entry({ loop_rings: [null] })).toEqual(centroid);
    // March bounded by plausible collapse/perim: hostile march
    // fields price no march (exit = ring-0 anchor).
    expect(entry(oneRing({ collapse_mm: 1e9, shrink: 0.001, perim_mm: 1e6 })))
      .toEqual({ entry: [26.825, 10], exit: [26.825, 10] });
  });

  test("entryExit + estProfile loops: hostile starts price absent form", () => {
    const loops = (start: unknown) => ({
      loop_count: 2,
      loops: [
        { min_width_mm: 5, perimeter_mm: 50, start_mm: [0, 0], offset_mm: [1, 0] },
        { min_width_mm: 5, perimeter_mm: 50, start_mm: start, offset_mm: [1, 0] },
      ],
    });
    expect(entry(loops([30, 0]), "profile")).toEqual({ entry: [-3.175, 0], exit: [26.825, 0] });
    expect(entry(loops([1e9, 0]), "profile")).toEqual(centroid);
    expect(entry({ loops: [null] }, "profile")).toEqual(centroid);
    const absent = estProfile(rect({ loop_count: 2 }, "profile"), tool, st);
    expect(estProfile(rect(loops([1e9, 0]), "profile"), tool, st)).toBeCloseTo(absent, 6);
    expect(estProfile(rect(loops([NaN, 0]), "profile"), tool, st)).toBeCloseTo(absent, 6);
  });

  // Fix round (verifier §5): the facing branch validated
  // start/outward but read offset_mm raw — offset [1e9, 0]
  // priced entry [-3174999970, 10] off start [30, 10]. The
  // gate is the priced direction (offset ?? outward); a
  // present-but-implausible offset is anchorless
  // (contour/raster, else centroid), never outward-priced.
  // Same class at the head: explicit entry_mm/exit_mm were
  // returned raw (1e9/NaN/null/"x"); implausible explicit
  // points fall through to the anchors/centroid.
  test("entryExit facing: hostile offset anchorless, legit stands", () => {
    const facing = (est: Record<string, unknown>) =>
      entry({ start_mm: [30, 10], outward_mm: [1, 0], ...est }, "facing");
    const anchored: { entry: [number, number]; exit: [number, number] } =
      { entry: [26.825, 10], exit: [26.825, 16.825] };
    expect(facing({ offset_mm: [1, 0] })).toEqual(anchored);
    expect(facing({})).toEqual(anchored); // absent offset: outward
    expect(facing({ offset_mm: null })).toEqual(anchored); // ?? fallback
    for (const offset_mm of [[1e9, 0], [NaN, 0], [100, 0], "x", [1], [1, 0, 0]]) {
      expect(facing({ offset_mm })).toEqual(centroid);
    }
    // Hostile offset + outlines: the contour/raster points,
    // same as the legit anchored facing.
    const line = (x1: number, y1: number, x2: number, y2: number) => [0, x1, y1, x2, y2];
    const outlines = [[
      line(0, 0, 100, 0), line(100, 0, 100, 60),
      line(100, 60, 0, 60), line(0, 60, 0, 0),
    ]];
    const outlined = (offset_mm: unknown) => entry({
      bbox_mm: [0, 0, 100, 60], perimeter_mm: 320, start_mm: [0, 0],
      outward_mm: [0, -1], offset_mm, facing_outlines_mm: outlines,
    }, "facing")!;
    for (const ee of [outlined([-1, -1]), outlined([1e9, 0]), outlined([NaN, 0])]) {
      expect(ee.entry[0]).toBeCloseTo(3.175, 3);
      expect(ee.entry[1]).toBeCloseTo(3.175, 3);
      expect(ee.exit[0]).toBeCloseTo(96.835, 3);
      expect(ee.exit[1]).toBeCloseTo(56.825, 3);
    }
    // Hostile offset + outlines where nothing flies: the
    // centroid phantom, not the anchored phantom.
    expect(entry({
      bbox_mm: [0, 0, 4, 4], perimeter_mm: 16, start_mm: [0, 0],
      outward_mm: [0, -1], offset_mm: [1e9, 0],
      facing_outlines_mm: [[
        line(0, 0, 4, 0), line(4, 0, 4, 4), line(4, 4, 0, 4), line(0, 4, 0, 0),
      ]],
    }, "facing")).toEqual({ entry: [2, 2], exit: [2, 2] });
  });

  test("entryExit explicit points: hostile falls through, legit stands", () => {
    expect(entry({ entry_mm: [1, 2], exit_mm: [3, 4] }, "facing"))
      .toEqual({ entry: [1, 2], exit: [3, 4] });
    for (const est of [
      { entry_mm: [1e9, 0], exit_mm: [3, 4] },
      { entry_mm: [1, 2], exit_mm: [NaN, 0] },
      { entry_mm: null, exit_mm: [3, 4] },
      { entry_mm: "x", exit_mm: [3, 4] },
      { entry_mm: [1, 2], exit_mm: [3] },
    ]) {
      expect(entry(est, "facing")).toEqual(centroid);
    }
    // Fall-through reaches a legit anchor, not just centroid.
    expect(entry({
      entry_mm: [1e9, 0], exit_mm: [3, 4],
      start_mm: [30, 10], outward_mm: [1, 0], offset_mm: [1, 0],
    }, "facing")).toEqual({ entry: [26.825, 10], exit: [26.825, 16.825] });
  });
});

describe("nested consumer guard: presence arms + collapse + outer start", () => {
  const tiny = (est: Record<string, unknown>) => rect({
    area_mm2: 4, perimeter_mm: 8, min_width_mm: 2, bbox_mm: [0, 0, 2, 2], ...est,
  });

  test("ringProven: plausible proof stands, implausible presence does not", () => {
    expect(estPocket(tiny({}), tool, st)).toBe(0);
    expect(estPocket(tiny({
      loop_rings: [{ perim_mm: 8, shrink: 8, notches: [], collapse_mm: 9999 }],
    }), tool, st)).toBeCloseTo(2.027, 3); // elsemrrcap f421328a sole mover (bisect chunk50): else MRR cap removal 1.965->2.027
    // Island presence arm isolated: min_width 6 proves only
    // via island_count (2*genWallOff 5.03 at overcut 0.66,
    // under the 2*(toolR+allowance) 6.35 arm).
    expect(estPocket(tiny({ island_count: 1, min_width_mm: 6 }), tool, st, null, 0.0, 0.66))
      .toBeGreaterThan(0);
    for (const est of [
      { loop_rings: [{ perim_mm: 8, shrink: 8, notches: [], collapse_mm: 1e9 }] },
    ]) {
      expect(estPocket(tiny(est), tool, st)).toBe(0);
    }
    for (const v of [1e9, "5", 1.5, NaN]) {
      expect(estPocket(tiny({ island_count: v, min_width_mm: 6 }), tool, st, null, 0.0, 0.66))
        .toBe(0);
    }
  });

  test("child collapse implausible prices absent-collapse form", () => {
    for (const c of [-5, 1e9, NaN]) {
      expect(ann((e) => { child(e).collapse_mm = c; })).toBeCloseTo(ANN, 3);
      expect(estFinish(rect({
        child_outers: [{ bbox_mm: [5, 5, 25, 15], perimeter_mm: 60, shrink: 8,
          start_mm: [25, 10], collapse_mm: c }],
      }), tool, st)).toBeCloseTo(9.098, 3);
    }
    // Plausible collapse stands: 9999 never-collapses, 1 skips.
    expect(ann((e) => { child(e).collapse_mm = 9999; })).toBeCloseTo(ANN, 3);
    expect(estFinish(rect({
      child_outers: [{ bbox_mm: [5, 5, 25, 15], perimeter_mm: 60, shrink: 8,
        start_mm: [25, 10], collapse_mm: 1 }],
    }), tool, st)).toBeCloseTo(FINISH, 3);
  });

  test("island branch outer start implausible fails safe to MRR", () => {
    for (const s of [[NaN, 49.35], [1e9, 49.35], "x", [72.35]]) {
      expect(ann((e) => { e.start_mm = s; })).toBeCloseTo(27.607, 3); // stacked MRR+entry form
    }
  });
});
