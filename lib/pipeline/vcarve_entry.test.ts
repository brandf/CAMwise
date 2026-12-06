// V4.16 F12: estVCarve prices the inter-section entry rapids the
// per-loop stats exclude by design — the jumps BETWEEN the sections
// buildVCarve emits in order (centerline -> raster within a loop,
// raster -> next loop's centerline across loops). Each stats function
// restarts fresh per section (vcarveCenterlineStats restarts prevEnd
// per loop; vcarveFlatStats starts with cur=null), so the two
// section-entry rapids fall through the crack between the layer
// stats (which exclude first-run entry rapids) and E3 (which prices
// only between-entry centroid jumps — these rapids are WITHIN the
// vcarve entry, so E3 never sees them; the fixture's E3 priced
// travel is 0.0 s).
//
// The fixture layer as planned (est 389.2 s) vs its motion
// (391.621 s, probe1_fixture.ts, first-hand): gap -2.42 s.
// Decomposition (closes to 0.03 s, the plan's 1dp rounding):
// - centerline est 13.038 vs centerline motion 14.295 = -1.257 s,
//   EXACTLY op 5's first rapid 62.836 mm (raster end (42.24,68.50)
//   -> loop-1 first run (105.05,70.05)).
// - flat est 376.132 vs raster motion 377.326 = -1.194 s, EXACTLY
//   op 4's first rapid 59.706 mm (loop-0 centerline end
//   (99.89,63.91) -> raster line-1 start (41.49,51.50)).
// Sum 122.542 mm = 2.451 s. M2 prices that summed length (a new
// `vcarve_entry_mm` est field, chained in buildVCarve's emission
// order, excluding the entry's very first op — E3's domain) at
// 50 mm/s; the layer then prices 391.62 vs motion 391.621.
//
// M2: the field is carried in the layer est and priced by
// estVCarve; the stats expose each section's first/last points
// and vcarveEntryMm chains them. Test 1 passes (391.62); test 3
// pins the generator's own section endpoints and the chained
// entry length from the generator's ops; tests 4–5 pin the stats
// endpoints and the chain from the stats.
//
// Run: bun test lib/pipeline/vcarve_entry.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  estVCarve,
  makeVBitPlanTool,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { buildVCarve, vcarveCenterlineStats, vcarveEntryMm } from "../execution/toolpaths.ts";
import { vcarveFlatStats } from "../geometry/offset.ts";
import {
  parseDxf,
  entitiesToSegs,
  repairArcsInLayer,
  assemble,
  loopPoints,
} from "../geometry/index.ts";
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

function settingsWithTops(tops: Record<string, number>) {
  const st = toolplanSettings(CFG);
  st._part_z_top = tops;
  return st;
}

// The fixture's vcarve layer as classified (job.json est, F6+F7
// stats included) plus the F12 entry length, chained from the
// sections' endpoints (122.542 mm — test 3's ground truth, test
// 5's chain from the stats).
function taperLayer(): PlanInputLayer {
  return {
    layer: "P01_P01__VCARVE_D6",
    part: "P01_P01",
    operation: "vcarve",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: 1558.377,
      bbox_mm: [32, 45, 115, 95],
      loop_count: 2,
      min_width_mm: 8,
      depth_mm: 6,
      perimeter_mm: 235.389,
      vbit_angle_deg: 90,
      vbit_dia_mm: 12,
      flat_feed_mm: 4478.425,
      flat_plunges: 171,
      flat_across_mm: 56.567,
      centerline_feed_mm: 95.431,
      centerline_runs: 7,
      centerline_first_depth_mm: 19.848,
      centerline_last_depth_mm: 10.16,
      centerline_across_mm: 173.434,
      vcarve_entry_mm: 122.542,
    },
  };
}

// The fixture's two loops, assembled from the DXF through the
// loader's own path (the same loops the generator consumes) — the
// taper is the wide loop (x-range 83 mm), the rect the narrow one.
function fixtureLoops() {
  const dxfText = readFileSync(
    join(import.meta.dir, "..", "..", "test", "fixtures", "vcarve-job", "vcarve-job.dxf"),
    "utf8",
  );
  const parsed = parseDxf(dxfText);
  const byLayer = entitiesToSegs(parsed);
  const segs = byLayer.get("P01_P01__VCARVE_D6")!;
  repairArcsInLayer(segs);
  const loops = assemble(segs);
  if (loops.length !== 2) throw new Error(`expected 2 vcarve loops, got ${loops.length}`);
  const span = (loop: { segs: unknown[] }) => {
    const pts = loopPoints(loop as never);
    const xs = pts.map((p) => p.x);
    return Math.max(...xs) - Math.min(...xs);
  };
  const taper = span(loops[0]!) > span(loops[1]!) ? loops[0]! : loops[1]!;
  const rect = taper === loops[0]! ? loops[1]! : loops[0]!;
  return { taper, rect };
}

describe("vcarve inter-section entry rapids (V4.16 F12)", () => {
  test("taper layer: the two section-entry rapids are priced", () => {
    const st = settingsWithTops({ P01_P01: 12 });
    const tool = makeVBitPlanTool(90, 12, st);
    // 389.17 (F6 centerline + F7 flat) + 122.542/50 = 2.451 for
    // the two entry rapids -> 391.62 vs motion 391.621 (gap +0.00).
    expect(estVCarve(taperLayer(), tool, st)).toBeCloseTo(391.62, 0);
  });

  test("control: without the entry field the gap stands (389.17)", () => {
    const st = settingsWithTops({ P01_P01: 12 });
    const tool = makeVBitPlanTool(90, 12, st);
    const layer = taperLayer();
    delete (layer.est as Record<string, unknown>).vcarve_entry_mm;
    expect(estVCarve(layer, tool, st)).toBeCloseTo(389.17, 2);
  });

  test("generator's section endpoints + chained entry length (ground truth)", () => {
    const { taper, rect } = fixtureLoops();
    const layer = { layer: "P01_P01__VCARVE_D6", operation: "vcarve", part: "P01_P01", start_depth: 0, cut_depth: 6 };
    const plan = { operation: "vcarve", kind: "finish", layer: "P01_P01__VCARVE_D6", tool_id: "T1", allowance_mm: 0, tabs: null };
    const part = { name: "P01_P01", z_top: 12, top_z: 12 };
    const tool = { id: "T1", kind: "v-bit", dia_mm: 12, feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000, stepdown_mm: 1, stepover_mm: 1, angle_deg: 90 };
    const entries = buildVCarve(layer, plan, tool, part, 17, [taper, rect]);
    // 4 taper centerline runs + 1 taper raster + 3 rect centerline
    // runs; no boundary pass — the taper's whole-loop offset
    // collapses, so the raster covers the flat (see the raster
    // entry's notes).
    expect(entries.length).toBe(8);
    const first = (e: (typeof entries)[number]) => e.moves[0]!;
    const last = (e: (typeof entries)[number]) => e.moves[e.moves.length - 1]!;
    // Endpoints are the generator's own op endpoints (probe1):
    // taper centerline op 0 start -> op 3 end; taper raster
    // line-1 start -> raster end; rect centerline op 5 start ->
    // op 7 end (the vcarve layer's end).
    expect(first(entries[0]!).x).toBeCloseTo(88.64, 0);
    expect(first(entries[0]!).y).toBeCloseTo(60.0, 0);
    expect(last(entries[3]!).x).toBeCloseTo(99.89, 0);
    expect(last(entries[3]!).y).toBeCloseTo(63.91, 0);
    expect(first(entries[4]!).x).toBeCloseTo(41.49, 0);
    expect(first(entries[4]!).y).toBeCloseTo(51.5, 0);
    expect(last(entries[4]!).x).toBeCloseTo(42.24, 0);
    expect(last(entries[4]!).y).toBeCloseTo(68.5, 0);
    expect(first(entries[5]!).x).toBeCloseTo(105.05, 0);
    expect(first(entries[5]!).y).toBeCloseTo(70.05, 0);
    expect(last(entries[7]!).x).toBeCloseTo(114.95, 0);
    expect(last(entries[7]!).y).toBeCloseTo(94.95, 0);
    // The chained inter-section entry length M2 prices: the
    // centerline end -> raster start rapid plus the raster end ->
    // next loop's first run rapid (the entry's very first op is
    // E3's domain and is excluded).
    const d = (a: { x: number; y: number }, b: { x: number; y: number }) =>
      Math.hypot(b.x - a.x, b.y - a.y);
    const entryMm =
      d(last(entries[3]!), first(entries[4]!)) + d(last(entries[4]!), first(entries[5]!));
    expect(entryMm).toBeCloseTo(122.542, 2);
  });

  test("stats expose each section's entry and exit points", () => {
    const { taper, rect } = fixtureLoops();
    const step = 2 * 0.05 * Math.tan(((90 / 2) * Math.PI) / 180);
    const cl = vcarveCenterlineStats(taper, 12 / 2, 90);
    const fl = vcarveFlatStats(taper, 12 / 2, step);
    const clRect = vcarveCenterlineStats(rect, 12 / 2, 90);
    const flRect = vcarveFlatStats(rect, 12 / 2, step);
    // The stats' endpoints must match the generator's own op
    // endpoints (test 3's ground truth) — the chain is only as
    // honest as the endpoints it chains.
    expect(cl.firstPt).toBeDefined();
    expect(cl.lastPt).toBeDefined();
    expect(cl.firstPt!.x).toBeCloseTo(88.64, 0);
    expect(cl.firstPt!.y).toBeCloseTo(60.0, 0);
    expect(cl.lastPt!.x).toBeCloseTo(99.89, 0);
    expect(cl.lastPt!.y).toBeCloseTo(63.91, 0);
    expect(fl.firstPt).toBeDefined();
    expect(fl.lastPt).toBeDefined();
    expect(fl.firstPt!.x).toBeCloseTo(41.49, 0);
    expect(fl.firstPt!.y).toBeCloseTo(51.5, 0);
    expect(fl.lastPt!.x).toBeCloseTo(42.24, 0);
    expect(fl.lastPt!.y).toBeCloseTo(68.5, 0);
    expect(clRect.firstPt).toBeDefined();
    expect(clRect.lastPt).toBeDefined();
    expect(clRect.firstPt!.x).toBeCloseTo(105.05, 0);
    expect(clRect.firstPt!.y).toBeCloseTo(70.05, 0);
    expect(clRect.lastPt!.x).toBeCloseTo(114.95, 0);
    expect(clRect.lastPt!.y).toBeCloseTo(94.95, 0);
    // The rect has no flat region: no raster lines, no endpoints.
    expect(flRect.firstPt).toBeUndefined();
    expect(flRect.lastPt).toBeUndefined();
  });

  test("chained entry length from the fixture loops' stats is 122.542", () => {
    const { taper, rect } = fixtureLoops();
    const step = 2 * 0.05 * Math.tan(((90 / 2) * Math.PI) / 180);
    const sections = [
      vcarveCenterlineStats(taper, 12 / 2, 90),
      vcarveFlatStats(taper, 12 / 2, step),
      vcarveCenterlineStats(rect, 12 / 2, 90),
      vcarveFlatStats(rect, 12 / 2, step),
    ];
    // Sections in buildVCarve's emission order (per loop centerline
    // then raster, loops in order); the rect's flat section has no
    // endpoints and is skipped; the entry's very first op (taper
    // centerline op 0) is excluded. Must equal test 3's chain from
    // the generator's own ops.
    expect(vcarveEntryMm(sections)).toBeCloseTo(122.542, 2);
  });
});
