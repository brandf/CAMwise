// V4.16 F12: estVCarve prices the inter-section entry rapids the
// per-loop stats exclude by design — the jumps BETWEEN the sections
// buildVCarve emits in order (centerline -> boundary -> contours
// within a loop, contours -> next loop's centerline across loops).
// Each stats function
// restarts fresh per section (vcarveCenterlineStats restarts prevEnd
// per loop; vcarveFlatStats starts with cur=null), so the two
// section-entry rapids fall through the crack between the layer
// stats (which exclude first-run entry rapids) and E3 (which prices
// only between-entry centroid jumps — these rapids are WITHIN the
// vcarve entry, so E3 never sees them; the fixture's E3 priced
// travel is 0.0 s).
//
// Historical F12 decomposition (whole-flat raster): the two
// section-entry rapids summed 122.542 mm = 2.451 s, and pricing
// that length closed est 391.62 vs motion 391.621. F4 §4 replaced
// the raster with boundary lobe + contour family; the current
// chain is 59.610 + 0.113 + 60.203 = 119.926 mm and the measured
// layer prices 269.401 vs motion 269.402 (probe6). M2 prices the
// summed length (the `vcarve_entry_mm` est field, chained in
// buildVCarve's emission order, excluding the entry's very first
// op — E3's domain) at 50 mm/s.
//
// M2: the field is carried in the layer est and priced by
// estVCarve; the stats expose each section's first/last points
// and vcarveEntryMm chains them. Test 1 passes (269.40); test 3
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
  makeEndmill,
  makeVBitPlanTool,
  toolplanSettings,
  vcarveFlatEndmillDiaMm,
  type PlanInputLayer,
} from "./toolplan.ts";
import {
  buildVCarve,
  vcarveCenterlineStats,
  vcarveEntryMm,
  vcarveFlatRidgeStepMm,
} from "../execution/toolpaths.ts";
import { vcarveFlatStats } from "../geometry/offset.ts";
import {
  parseDxf,
  entitiesToSegs,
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
// sections' endpoints (119.926 mm — test 3's ground truth, test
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
      flat_feed_mm: 4409.88,
      flat_plunges: 77,
      flat_across_mm: 9.448,
      flat_boundary_feed_mm: 114.597,
      flat_boundary_plunges: 1,
      centerline_feed_mm: 95.431,
      centerline_runs: 7,
      centerline_first_depth_mm: 19.848,
      centerline_last_depth_mm: 10.16,
      centerline_across_mm: 173.434,
      vcarve_entry_mm: 119.926,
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
    // 267.00 (F6 centerline + F4 §4 fallback contours + boundary
    // lobe) + 119.926/50 = 2.399 for the section-entry rapids ->
    // 269.40 vs motion 269.402 (gap +0.00, probe6 decomposition).
    expect(estVCarve(taperLayer(), tool, st)).toBeCloseTo(269.40, 0);
  });

  test("control: without the entry field the gap stands (267.00)", () => {
    const st = settingsWithTops({ P01_P01: 12 });
    const tool = makeVBitPlanTool(90, 12, st);
    const layer = taperLayer();
    delete (layer.est as Record<string, unknown>).vcarve_entry_mm;
    expect(estVCarve(layer, tool, st)).toBeCloseTo(267.00, 2);
  });

  test("generator's section endpoints + chained entry length (ground truth)", () => {
    const { taper, rect } = fixtureLoops();
    const layer = { layer: "P01_P01__VCARVE_D6", operation: "vcarve", part: "P01_P01", start_depth: 0, cut_depth: 6 };
    const plan = { operation: "vcarve", kind: "finish", layer: "P01_P01__VCARVE_D6", tool_id: "T1", allowance_mm: 0, tabs: null };
    const part = { name: "P01_P01", z_top: 12, top_z: 12 };
    const tool = { id: "T1", kind: "v-bit", dia_mm: 12, feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000, stepdown_mm: 1, stepover_mm: 1, angle_deg: 90 };
    const entries = buildVCarve(layer, plan, tool, part, 17, [taper, rect]);
    // 4 taper centerline runs + boundary lobe + contour entry + 3
    // rect centerline runs (F4 §4 fallback family).
    expect(entries.length).toBe(9);
    const first = (e: (typeof entries)[number]) => e.moves[0]!;
    const last = (e: (typeof entries)[number]) => e.moves[e.moves.length - 1]!;
    // Endpoints are the generator's own op endpoints (probe6):
    // taper centerline op 0 start -> op 3 end; boundary op 4;
    // contour op 5 first pass start -> last pass start; rect
    // centerline op 6 start -> op 8 end (the vcarve layer's end).
    expect(first(entries[0]!).x).toBeCloseTo(88.64, 0);
    expect(first(entries[0]!).y).toBeCloseTo(60.0, 0);
    expect(last(entries[3]!).x).toBeCloseTo(99.89, 0);
    expect(last(entries[3]!).y).toBeCloseTo(63.91, 0);
    expect(first(entries[4]!).x).toBeCloseTo(41.61, 0);
    expect(first(entries[4]!).y).toBeCloseTo(51.40, 0);
    expect(first(entries[5]!).x).toBeCloseTo(41.64, 0);
    expect(first(entries[5]!).y).toBeCloseTo(51.50, 0);
    expect(last(entries[5]!).x).toBeCloseTo(45.70, 0);
    expect(last(entries[5]!).y).toBeCloseTo(59.97, 0);
    expect(first(entries[6]!).x).toBeCloseTo(105.05, 0);
    expect(first(entries[6]!).y).toBeCloseTo(70.05, 0);
    expect(last(entries[8]!).x).toBeCloseTo(114.95, 0);
    expect(last(entries[8]!).y).toBeCloseTo(94.95, 0);
    // The chained inter-section entry length M2 prices: centerline
    // end -> boundary start, boundary -> contour first pass, and
    // contour last pass -> next loop's first run (the entry's very
    // first op is E3's domain and is excluded).
    const d = (a: { x: number; y: number }, b: { x: number; y: number }) =>
      Math.hypot(b.x - a.x, b.y - a.y);
    const entryMm =
      d(last(entries[3]!), first(entries[4]!)) +
      d(last(entries[4]!), first(entries[5]!)) +
      d(last(entries[5]!), first(entries[6]!));
    expect(entryMm).toBeCloseTo(119.926, 2);
  }, 60_000);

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
    expect(fl.firstPt!.x).toBeCloseTo(41.64, 0);
    expect(fl.firstPt!.y).toBeCloseTo(51.50, 0);
    expect(fl.lastPt!.x).toBeCloseTo(45.70, 0);
    expect(fl.lastPt!.y).toBeCloseTo(59.97, 0);
    expect(fl.boundarySections.length).toBe(1);
    expect(fl.boundarySections[0]!.firstPt.x).toBeCloseTo(41.61, 0);
    expect(fl.boundarySections[0]!.firstPt.y).toBeCloseTo(51.40, 0);
    expect(clRect.firstPt).toBeDefined();
    expect(clRect.lastPt).toBeDefined();
    expect(clRect.firstPt!.x).toBeCloseTo(105.05, 0);
    expect(clRect.firstPt!.y).toBeCloseTo(70.05, 0);
    expect(clRect.lastPt!.x).toBeCloseTo(114.95, 0);
    expect(clRect.lastPt!.y).toBeCloseTo(94.95, 0);
    // The rect has no flat region: no raster lines, no endpoints.
    expect(flRect.firstPt).toBeUndefined();
    expect(flRect.lastPt).toBeUndefined();
  }, 60_000);

  test("chained entry length from the fixture loops' stats is 119.926", () => {
    const { taper, rect } = fixtureLoops();
    const step = 2 * 0.05 * Math.tan(((90 / 2) * Math.PI) / 180);
    const flTaper = vcarveFlatStats(taper, 12 / 2, step);
    const sections = [
      vcarveCenterlineStats(taper, 12 / 2, 90),
      ...flTaper.boundarySections,
      flTaper,
      vcarveCenterlineStats(rect, 12 / 2, 90),
      vcarveFlatStats(rect, 12 / 2, step),
    ];
    // Sections in buildVCarve's emission order (per loop centerline
    // boundary, contours, loops in order); the rect's flat section has no
    // endpoints and is skipped; the entry's very first op (taper
    // centerline op 0) is excluded. Must equal test 3's chain from
    // the generator's own ops.
    expect(vcarveEntryMm(sections)).toBeCloseTo(119.926, 2);
  }, 60_000);
});

// F12 triangle slack (f1vcarve §4 residual): the boundary pass sits
// between the centerline and the strip/raster in emission order (one
// entry per offset lobe, first == last == lobe start), but the stats
// chain carries no boundary section, so the priced jump is the direct
// |A->C| while the generator flies |A->B| + |B->C|. On the fixture
// B sits 0.16 mm from C and the slack is 0.063 mm; with two lobes
// (dumbbell) it is 161 mm — each lobe adds a full inter-lobe detour.
// The chain must price the flown path: boundary sections (from
// vcarveFlatStats) inserted between centerline and strip/raster.
describe("vcarve entry chain prices the boundary detour (F12 slack)", () => {
  type Pt = { x: number; y: number };
  type Section = { firstPt?: Pt; lastPt?: Pt };

  // Boundary sections as the stats expose them (absent pre-fix: the
  // chain then prices the direct jump and these tests fail by the
  // measured slack, not by a type error).
  function boundarySectionsOf(stats: unknown): Section[] {
    return (stats as { boundarySections?: Section[] }).boundarySections ?? [];
  }

  // Section jumps the generator actually flies: jumps between
  // consecutive entries whose section class changes, plus
  // boundary->boundary (one entry per lobe). Within-section jumps
  // (centerline run->run, raster re-entries) are priced by the
  // sections' own across terms, not the entry chain.
  function flownSectionJumps(entries: { moves: Pt[]; notes: string[] }[]): number {
    const cls = (e: { notes: string[] }): string => {
      const n = e.notes.join(" ");
      if (n.includes("flat-boundary")) return "boundary";
      if (n.includes("flat clearing")) return "endmill";
      if (n.includes("strip contours")) return "strip";
      if (n.includes("flat contours")) return "contours";
      if (n.includes("supplement raster")) return "supplement";
      if (n.includes("flat raster")) return "raster";
      return "centerline";
    };
    let mm = 0;
    let prev: Pt | null = null;
    let prevCls = "";
    for (const e of entries) {
      const c = cls(e);
      const first = e.moves[0]!;
      if (prev && (c !== prevCls || c === "boundary")) {
        mm += Math.hypot(first.x - prev.x, first.y - prev.y);
      }
      prev = e.moves[e.moves.length - 1]!;
      prevCls = c;
    }
    return mm;
  }

  const layer = { layer: "P01_P01__VCARVE_D6", operation: "vcarve", part: "P01_P01", start_depth: 0, cut_depth: 6 };
  const plan = { operation: "vcarve", kind: "finish", layer: "P01_P01__VCARVE_D6", tool_id: "T1", allowance_mm: 0, tabs: null };
  const part = { name: "P01_P01", z_top: 12, top_z: 12 };
  const tool = { id: "T1", kind: "v-bit", dia_mm: 12, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 1, stepover_mm: 1, angle_deg: 90 };

  function flatTool() {
    const st = toolplanSettings(CFG);
    const dia = vcarveFlatEndmillDiaMm(12, st)!;
    return makeEndmill(dia, st);
  }

  // The fixture script's chain assembly (per loop centerline ->
  // boundary -> strip -> endmill on the F1 path; centerline ->
  // boundary -> raster on the fallback path).
  function chainMm(loops: never[], flat: ReturnType<typeof flatTool> | null): number {
    const ridge = vcarveFlatRidgeStepMm(90);
    const sections: Section[] = [];
    for (const loop of loops) {
      sections.push(vcarveCenterlineStats(loop, 6, 90));
      if (flat) {
        const inset = 6 + flat.dia_mm / 2;
        const strip = vcarveFlatStats(loop, 6, ridge, { rasterInsetMm: 6, maxInsetMm: inset, boundaryLobes: true });
        sections.push(...boundarySectionsOf(strip), strip);
        sections.push(vcarveFlatStats(loop, 6, flat.stepover_mm, { rasterInsetMm: inset, boundaryLobes: true }));
      } else {
        const raster = vcarveFlatStats(loop, 6, ridge);
        sections.push(...boundarySectionsOf(raster), raster);
      }
    }
    return vcarveEntryMm(sections);
  }

  test("fixture F1 path: chain == flown (108.708, slack 0.063 pre-fix; re-pinned V4.26 F4 §4 — F4 strip contours moved the section endpoints, chain still == flown)", () => {
    const dxfText = readFileSync(
      join(import.meta.dir, "..", "..", "test", "fixtures", "vcarve-job", "vcarve-job.dxf"),
      "utf8",
    );
    const loops = assemble(entitiesToSegs(parseDxf(dxfText)).get("P01_P01__VCARVE_D6")!);
    const flat = flatTool();
    const entries = buildVCarve(layer as never, plan as never, tool as never, part as never, 17, loops, { flatTool: flat as never });
    const flown = flownSectionJumps(entries as never);
    expect(flown).toBeCloseTo(108.708, 2);
    expect(Math.abs(chainMm(loops as never[], flat) - flown)).toBeLessThan(0.002);
  }, 60_000);

  test("wide rect fallback: chain == flown (boundary before contours)", () => {
    const line = (x1: number, y1: number, x2: number, y2: number) =>
      ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
    const loop = { segs: [line(0, 0, 40, 0), line(40, 0, 40, 60), line(40, 60, 0, 60), line(0, 60, 0, 0)] };
    const entries = buildVCarve(layer as never, plan as never, tool as never, part as never, 17, [loop] as never);
    const flown = flownSectionJumps(entries as never);
    expect(flown).toBeCloseTo(63.879, 2);
    expect(Math.abs(chainMm([loop] as never[], null) - flown)).toBeLessThan(0.002);
  }, 60_000);

  test("dumbbell two lobes: chain == flown (276.579, slack 161 mm pre-fix; re-pinned V4.26 F4 §4)", () => {
    const pts: [number, number][] = [
      [0, 0], [40, 0], [40, 16], [80, 16], [80, 0], [120, 0], [120, 40],
      [80, 40], [80, 24], [40, 24], [40, 40], [0, 40],
    ];
    const loop = {
      segs: pts.map(([x, y], i) => {
        const [x2, y2] = pts[(i + 1) % pts.length]!;
        return { kind: "line", p1: { x, y }, p2: { x: x2, y: y2 } };
      }),
    };
    const flat = flatTool();
    const entries = buildVCarve(layer as never, plan as never, tool as never, part as never, 17, [loop] as never, { flatTool: flat as never });
    const flown = flownSectionJumps(entries as never);
    expect(flown).toBeCloseTo(276.579, 2);
    expect(Math.abs(chainMm([loop] as never[], flat) - flown)).toBeLessThan(0.002);
  }, 60_000);

  // Non-empty supplement (battery_v426supplemente2e §0): the E
  // outline's arms are exactly one bit diameter wide, so the
  // fallback family leaves both arm spines to the supplement
  // raster and buildVCarve emits it as its own entry after the
  // contours. The fallback stats are ONE chain section (firstPt =
  // first contour, lastPt = supplement zigzag end), so the
  // contours->supplement jump (32.106 mm) is not in the chain —
  // it is priced inside the stats' acrossMm instead (64.106 =
  // contour rapids 0 + jump 32.106 + supplement across 32.000;
  // the 64 passes link at depth since v426passlink, so the
  // pre-linking contour rapids 36.572 are feed links now —
  // feed 4971.187 -> 5007.758, plunges 66 -> 3, census
  // vcarve_eshape_pin.test.ts), and estVCarve sums chain + across
  // at the same rapid rate, so the total priced rapid equals the
  // flown rapid.
  // Measured first-hand: flown section jumps 50.446, chain
  // 18.339, difference 32.107 == the jump to r3 rounding.
  test("E-shape supplement fallback: chain + stats across == flown rapids", () => {
    const pts: [number, number][] = [
      [0, 0], [24, 0], [24, 4], [48, 4], [48, 16], [24, 16],
      [24, 36], [48, 36], [48, 48], [24, 48], [24, 52], [0, 52],
    ];
    const loop = {
      segs: pts.map(([x, y], i) => {
        const [x2, y2] = pts[(i + 1) % pts.length]!;
        return { kind: "line", p1: { x, y }, p2: { x: x2, y: y2 } };
      }),
    };
    const entries = buildVCarve(layer as never, plan as never, tool as never, part as never, 17, [loop] as never);
    const supplement = entries.filter((e) => e.notes[0]?.includes("flat supplement raster"));
    const contours = entries.filter((e) => e.notes[0]?.includes("flat contours"));
    expect(supplement.length).toBe(1);
    expect(contours.length).toBe(1);
    const flown = flownSectionJumps(entries as never);
    expect(flown).toBeCloseTo(50.446, 2);
    const chain = chainMm([loop] as never[], null);
    expect(chain).toBeCloseTo(18.339, 2);
    const jump = Math.hypot(
      supplement[0]!.moves[0]!.x - contours[0]!.moves[contours[0]!.moves.length - 1]!.x,
      supplement[0]!.moves[0]!.y - contours[0]!.moves[contours[0]!.moves.length - 1]!.y,
    );
    expect(jump).toBeCloseTo(32.106, 2);
    expect(Math.abs(flown - chain - jump)).toBeLessThan(0.002);
    const stats = vcarveFlatStats(loop as never, 6, vcarveFlatRidgeStepMm(90));
    expect(stats.acrossMm).toBeCloseTo(64.106, 2);
    expect(stats.acrossMm - jump).toBeCloseTo(32.0, 2);
  }, 60_000);
});
