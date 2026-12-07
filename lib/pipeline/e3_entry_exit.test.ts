// V4.24 E3 entry/exit-position redesign (F12 follow-up (a)):
// E3's single-position model assumes entry ~= exit, but the
// through-cut enters at (245.8, 64.8) and exits at (321.8, 82.1)
// — 77.96 mm apart — and the P01 profile's entry (lead-in start
// (8.6, 154.7)) sits ~100 mm from its centroid. The pair is
// under-priced by +3.64 s total (through-cut skip +2.42 +
// outbound P01-profile +1.22), and the fixture profile lead-in
// contributes +1.95 s of the same root cause. The f6 premise
// (giving the through-cut a `bbox_mm`) is REFUTED by measurement
// (centroid jumps 260.73 mm vs the current direct 260.52 — the
// total is conserved, nearly collinear centroids), so the fix is
// entry+exit positions per entry (profiles: lead-in starts;
// pockets: ring ends; drills: last hole; through-cut loops:
// placed starts) and jump-in from the previous entry's exit.
// With exact endpoints the pair prices 445.99 vs true 442.66
// (error -0.07 s) — the acceptance bar for the mechanism.
//
// All numbers below were measured first-hand on base eea9bec
// (probe ~/workspace/v424e3redesign-probe/boundaries.ts +
// anchors.ts, Dec 6, 2026): the kookabus home-config Plan A
// (plan-slim.json) and the fixture toolpaths run fresh. The
// model numbers (442.17 / 108.337 / 39.87) are the design's own
// anchors run through the model — see the M2 log for the
// per-entry table. The anchor fields (start_mm / outward_mm /
// entry_mm / exit_mm / loop_rings[].start_mm) are the M2
// contract; they are carried here via a cast because the types
// do not exist yet on base — on base they are ignored and the
// centroid model prices the base values, so each test fails by
// assertion (RED) and passes when M2 lands.
//
// Run: bun test lib/pipeline/e3_entry_exit.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  firstApproachCount,
  makeEndmill,
  makeVBitPlanTool,
  orderTravelMm,
  toolplanSettings,
  type AssignedEntry,
  type PlanInputLayer,
} from "./toolplan.ts";
import { vcarveCenterlineStats } from "../execution/toolpaths.ts";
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
const SETTINGS = toolplanSettings(CFG);

function entry(
  layer: string,
  operation: AssignedEntry["operation"],
  kind: AssignedEntry["kind"],
  tool: AssignedEntry["tool"],
  toolId: string,
  seconds: number,
  est: Record<string, unknown>,
  allowanceMm = 0,
  overcutMmPerSide = 0,
  centres?: [number, number][],
): AssignedEntry {
  return {
    layer,
    operation,
    tool,
    tool_id: toolId,
    kind,
    note: "",
    seconds,
    allowance_mm: allowanceMm,
    overcut_mm_per_side: overcutMmPerSide,
    depends_on_entry: null,
    _L: {
      layer,
      operation,
      start_depth: 0,
      cut_depth: 1,
      est: est as PlanInputLayer["est"],
      ...(centres ? { centres } : {}),
    },
  };
}

// The fixture's two vcarve loops, assembled from the DXF through
// the loader's own path (copied from vcarve_entry.test.ts) — the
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

// The vcarve entry's endpoints from the F12 stats: the first
// section's first point (taper centerline start (88.64, 60.0))
// and the last section's last point (rect centerline end
// (114.95, 94.95)) — the same endpoints the fixture toolpaths
// end on (F12 test 4, first-hand).
function fixtureVcarveEndpoints(): { entryMm: [number, number]; exitMm: [number, number] } {
  const { taper, rect } = fixtureLoops();
  const step = 2 * 0.05 * Math.tan(((90 / 2) * Math.PI) / 180);
  const sections = [
    vcarveCenterlineStats(taper, 12 / 2, 90),
    vcarveFlatStats(taper, 12 / 2, step),
    vcarveCenterlineStats(rect, 12 / 2, 90),
    vcarveFlatStats(rect, 12 / 2, step),
  ];
  const firstPts = sections.map((s) => s.firstPt).filter((p) => p !== undefined);
  const lastPts = sections.map((s) => s.lastPt).filter((p) => p !== undefined);
  const first = firstPts[0]!;
  const last = lastPts[lastPts.length - 1]!;
  return { entryMm: [first.x, first.y], exitMm: [last.x, last.y] };
}

describe("E3 entry/exit positions (V4.24 E3 redesign)", () => {
  test("kookabus through-cut pair: model 442.17 mm, count 3 (base 260.52, count 2)", () => {
    // P03 PROFILE (EM1.59, 4639.4 s): the design loop's farthest
    // point F = (363.39, 36.70), outward unit u = (0.053, -0.999)
    // — the generator's own rotated-farthest corner (p03c.ts).
    // P01 PROFILE (EM12.70, 217.6 s): F = (34.24, 135.92),
    // u = (-0.803, 0.596). Through-cut (EM0.50, 7482.8 s): the
    // four wires' PLACED starts (local start_mm + the layout
    // offset (205.10, 35.70), measured on first AND last wire).
    // True motion: through-cut entry (245.78, 64.81), exit
    // (321.81, 82.07); inbound rapid 121.17, outbound 321.49;
    // pair true 442.66 vs priced 260.52 (+3.64 s). The model
    // (anchors.ts): 442.17 — within 0.49 mm of true.
    const ordered = [
      entry(
        "P03_P03__PROFILE_THRU",
        "profile",
        "endmill",
        makeEndmill(1.5875, SETTINGS),
        "EM1.59",
        4639.4,
        {
          bbox_mm: [360.388, 36.7, 363.388, 92.7],
          start_mm: [363.39, 36.7],
          outward_mm: [0.053, -0.999],
        },
      ),
      entry(
        "P02_P02__THROUGH_CUT",
        "profile",
        "endmill",
        makeEndmill(0.5, SETTINGS),
        "EM0.50",
        7482.8,
        {
          bbox_mm: null,
          loops: [
            { min_width_mm: 0.361, perimeter_mm: 57.84, start_mm: [245.95, 64.92] },
            { min_width_mm: 0.361, perimeter_mm: 57.84, start_mm: [239.66, 74.06] },
            { min_width_mm: 0.361, perimeter_mm: 57.84, start_mm: [334.85, 74.82] },
            { min_width_mm: 0.361, perimeter_mm: 57.84, start_mm: [321.59, 82.24] },
          ],
        },
      ),
      entry(
        "P01_P01__PROFILE_THRU",
        "profile",
        "endmill",
        makeEndmill(12.7, SETTINGS),
        "EM12.70",
        217.6,
        {
          bbox_mm: [33.7, 33.7, 170.7, 137.2],
          start_mm: [34.24, 135.92],
          outward_mm: [-0.803, 0.596],
        },
      ),
    ];
    const t = orderTravelMm(ordered);
    expect(t.travelMm).toBeCloseTo(442.17, 0);
    expect(firstApproachCount(ordered)).toBe(3);
  });

  test("fixture profile lead-in: model 108.337 mm (base 10.6 mm)", () => {
    // Vcarve (VB90-12.00, 391.6 s): entry (88.64, 60.0), exit
    // (114.95, 94.95) from the F12 stats (the fixture toolpaths
    // end the vcarve at (114.946, 94.946)). Profile (EM6.35,
    // 54.7 s): the rect loop's farthest corner F = (20, 100),
    // u = unit(F - (70, 60)) = (-0.781, 0.625) — the lead-in
    // starts at F + toolR*u + rampLen*u = (7.658, 109.983)
    // EXACT (fixprof.ts). True first rapid 108.337 mm; E3
    // prices 10.6 mm (centroid (73.5, 70) -> (70, 60)).
    const { entryMm, exitMm } = fixtureVcarveEndpoints();
    expect(entryMm[0]).toBeCloseTo(88.64, 0);
    expect(entryMm[1]).toBeCloseTo(60.0, 0);
    expect(exitMm[0]).toBeCloseTo(114.95, 0);
    expect(exitMm[1]).toBeCloseTo(94.95, 0);
    const ordered = [
      entry(
        "P01_P01__VCARVE_D6",
        "vcarve",
        "v-bit",
        makeVBitPlanTool(90, 12, SETTINGS),
        "VB90-12.00",
        391.6,
        {
          bbox_mm: [32, 45, 115, 95],
          entry_mm: entryMm,
          exit_mm: exitMm,
        },
      ),
      entry(
        "P01_P01__PROFILE_THRU",
        "profile",
        "endmill",
        makeEndmill(6.35, SETTINGS),
        "EM6.35",
        54.7,
        {
          bbox_mm: [20, 20, 120, 100],
          start_mm: [20, 100],
          outward_mm: [-0.781, 0.625],
        },
      ),
    ];
    const t = orderTravelMm(ordered);
    expect(t.travelMm).toBeCloseTo(108.337, 0);
    expect(firstApproachCount(ordered)).toBe(1);
  });

  test("zero-second entries generate no motion: D49 is skipped (count 2, travel 39.87)", () => {
    // D35 (472.6 s) -> D49 (0 s, tool_too_large on all 21 levels)
    // -> D61.40 (1230.6 s), all EM1.59. The motion goes D35 exit
    // (364.13, 83.24) -> D61.40 entry (361.18, 43.49) = 39.86 mm
    // direct — E3 today prices a 35.12 mm jump INTO D49 (pure
    // over-price) plus 4.35 mm out of it. The model (anchors.ts):
    // D35 exit = ring-0 start (363.388, 82.5) - wallOff*u
    // = (363.388, 83.25); D61.40 entry = ring-0 start
    // (360.388, 42.7) - wallOff*u = (360.388, 43.49); jump 39.87.
    // wallOff = toolR + allowance - overcut: D35/D49 0.74975,
    // D61.40 0.79375.
    const ring = (startMm: [number, number], outwardMm: [number, number]) => ({
      perim_mm: 0,
      shrink: 0,
      notches: [],
      collapse_mm: 0,
      start_mm: startMm,
      outward_mm: outwardMm,
    });
    const ordered = [
      entry(
        "P03_P03__POCKET_D35.00",
        "pocket",
        "endmill",
        makeEndmill(1.5875, SETTINGS),
        "EM1.59",
        472.6,
        {
          bbox_mm: [363.388, 81, 369.388, 84.5],
          loop_rings: [ring([363.388, 82.5], [0, -1])],
        },
        0,
        0.044,
      ),
      entry(
        "P03_P03__POCKET_D49.00_START33.00",
        "pocket",
        "endmill",
        makeEndmill(1.5875, SETTINGS),
        "EM1.59",
        0,
        {
          bbox_mm: [364.588, 46.9, 366.088, 48.4],
          loop_rings: [ring([364.588, 48.4], [-1, 0])],
        },
        0,
        0.044,
      ),
      entry(
        "P03_P03__POCKET_D61.40",
        "pocket",
        "endmill",
        makeEndmill(1.5875, SETTINGS),
        "EM1.59",
        1230.6,
        {
          bbox_mm: [360.388, 42.7, 363.388, 47.3],
          loop_rings: [ring([360.388, 42.7], [0, -1])],
        },
        0,
        0,
      ),
    ];
    const t = orderTravelMm(ordered);
    expect(t.travelMm).toBeCloseTo(39.87, 0);
    expect(firstApproachCount(ordered)).toBe(2);
  });
});
