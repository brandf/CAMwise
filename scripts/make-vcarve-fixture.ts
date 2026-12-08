#!/usr/bin/env bun
// scripts/make-vcarve-fixture.ts — build the V4.16 slice C fixture job.
//
// A hand-built job dir (the classifier has no engraving-outline rule yet —
// F2 — so no STEP file can produce a vcarve layer): a 100x80x12 plate on a
// 140x120x12 sheet, one V-carve engraving layer + the plate profile. The
// plan comes from the real planner (planTools), so the job.json plan shape
// matches the planner exactly; only the job shell + the DXF are hand-built.
//
// Run: bun scripts/make-vcarve-fixture.ts   (from the repo root)
// Output: test/fixtures/vcarve-job/{job.json, vcarve-job.dxf}
// Self-check: parses its own DXF back and asserts every layer assembles to
// exactly one closed loop; asserts the plan has no error and orders
// [vcarve, profile].
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeDxf } from "../lib/geometry/dxf.ts";
import type { DxfEntity } from "../lib/geometry/dxf.ts";
import {
  parseDxf, entitiesToSegs, parseLwpl, repairArcsInLayer, assemble, loopPoints,
} from "../lib/geometry/index.ts";
import { vcarveFlatStats } from "../lib/geometry/offset.ts";
import { vcarveCenterlineStats, vcarveEntryMm, vcarveFlatRidgeStepMm } from "../lib/execution/toolpaths.ts";
import { planTools, toolplanSettings, makeEndmill, vcarveFlatEndmillDiaMm, type FacingFixupLayer } from "../lib/pipeline/toolplan.ts";
import type { ToolplanConfig } from "../lib/model/index.ts";

const OUT_DIR = join(import.meta.dir, "..", "test", "fixtures", "vcarve-job");

// ---------------------------------------------------------------- geometry
// Plate 100x80, z_top 12, outline (20,20)-(120,100) on a 140x120x12 sheet
// (20 mm margins all round — the EM12.70 profile kerf stays on the sheet).
// V-carve outline 1 — tapered, wide end 30 mm with a CONVEX ARC bulging
// left (the F5 check: a spurious centerline chain hugging a gently convex
// arc), narrowing to 8 mm. V-carve outline 2 — narrow 10x25 rect, pure
// centerline (depth 5 at 90 deg).
const VCARVE_LAYER = "P01_P01__VCARVE_D6";
const PROFILE_LAYER = "P01_P01__PROFILE_THRU";

// Circle through three points (chord endpoints + bulge point) -> centre + radius.
function circleThrough(a: { x: number; y: number }, b: { x: number; y: number }, m: { x: number; y: number }) {
  const d = 2 * (a.x * (b.y - m.y) + b.x * (m.y - a.y) + m.x * (a.y - b.y));
  if (Math.abs(d) < 1e-12) throw new Error("arc points are collinear");
  const ux = ((a.x * a.x + a.y * a.y) * (b.y - m.y) + (b.x * b.x + b.y * b.y) * (m.y - a.y) + (m.x * m.x + m.y * m.y) * (a.y - b.y)) / d;
  const uy = ((a.x * a.x + a.y * a.y) * (m.x - b.x) + (b.x * b.x + b.y * b.y) * (a.x - m.x) + (m.x * m.x + m.y * m.y) * (b.x - a.x)) / d;
  const c = { x: ux, y: uy };
  return { c, r: Math.hypot(a.x - ux, a.y - uy) };
}
const deg = (rad: number) => (rad * 180) / Math.PI;
const norm360 = (d: number) => ((d % 360) + 360) % 360;

const arcA = { x: 40, y: 45 }; // wide-end chord, bottom
const arcB = { x: 40, y: 75 }; // wide-end chord, top
const arcM = { x: 32, y: 60 }; // bulge point (8 mm sagitta over a 30 mm chord)
const arc = circleThrough(arcA, arcB, arcM);
// Traverse the taper CCW: (40,45) -> (100,56) -> (100,64) -> (40,75) ->
// arc back to (40,45) through (32,60). The arc runs from B (40,75) to A
// (40,45) through M: angles increase CCW from B's angle to A's angle.
const aArcB = norm360(deg(Math.atan2(arcB.y - arc.c.y, arcB.x - arc.c.x)));
const aArcA = norm360(deg(Math.atan2(arcA.y - arc.c.y, arcA.x - arc.c.x)));
// aArcB ~123.9, aArcA ~236.1 (normalised to 0..360 by the writer's reader);
// the CCW sweep from B to A passes 180 deg = the bulge point M.
if (!(aArcB > 90 && aArcB < 180 && aArcA > 180 && aArcA < 270)) {
  throw new Error(`arc angles unexpected: B=${aArcB} A=${aArcA}`);
}

const line = (layer: string, x1: number, y1: number, x2: number, y2: number): DxfEntity =>
  ({ layer, type: "LINE", x1, y1, x2, y2 });

const ents: DxfEntity[] = [
  // Tapered outline (loop 1 of the vcarve layer).
  line(VCARVE_LAYER, 40, 45, 100, 56),
  line(VCARVE_LAYER, 100, 56, 100, 64),
  line(VCARVE_LAYER, 100, 64, 40, 75),
  { layer: VCARVE_LAYER, type: "ARC", cx: arc.c.x, cy: arc.c.y, r: arc.r, a0: aArcB, a1: aArcA },
  // Narrow rectangle (loop 2 of the vcarve layer): (105,70)-(115,95).
  line(VCARVE_LAYER, 105, 70, 115, 70),
  line(VCARVE_LAYER, 115, 70, 115, 95),
  line(VCARVE_LAYER, 115, 95, 105, 95),
  line(VCARVE_LAYER, 105, 95, 105, 70),
  // Plate profile (loop 1 of the profile layer): (20,20)-(120,100).
  line(PROFILE_LAYER, 20, 20, 120, 20),
  line(PROFILE_LAYER, 120, 20, 120, 100),
  line(PROFILE_LAYER, 120, 100, 20, 100),
  line(PROFILE_LAYER, 20, 100, 20, 20),
];
const dxfText = writeDxf(ents, [VCARVE_LAYER, PROFILE_LAYER]);

// ---------------------------------------------------------------- plan
// The test CFG (toolplan.test.ts): the planner's settings. The plan is the
// real planner's output — the fixture never hand-writes a plan layer.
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

// est fields are the classifier's stats, measured from the outline
// geometry below (area/perimeter from the sampled loops, so the numbers
// are the loops' own, not hand-computed). depth_mm = 6 = hMax for the
// VB90-12.00 bit — the layer is named for its max depth (D6).
function loopStats(pts: { x: number; y: number }[]) {
  let area2 = 0;
  let perim = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    area2 += a.x * b.y - b.x * a.y;
    perim += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return { area: Math.abs(area2) / 2, perimeter: perim };
}
const taperPts = (() => {
  // Sampled taper loop (the arc chorded at 5 deg, like the loader).
  const pts: { x: number; y: number }[] = [
    { x: 40, y: 45 }, { x: 100, y: 56 }, { x: 100, y: 64 }, { x: 40, y: 75 },
  ];
  const span = (aArcA - aArcB) * (Math.PI / 180);
  const n = Math.max(2, Math.ceil(span / (5 * (Math.PI / 180))));
  for (let i = 1; i < n; i++) {
    const a = (aArcB + ((aArcA - aArcB) * i) / n) * (Math.PI / 180);
    pts.push({ x: arc.c.x + arc.r * Math.cos(a), y: arc.c.y + arc.r * Math.sin(a) });
  }
  return pts;
})();
const taperStats = loopStats(taperPts);
const rectStats = loopStats([
  { x: 105, y: 70 }, { x: 115, y: 70 }, { x: 115, y: 95 }, { x: 105, y: 95 },
]);
const vcarveArea = taperStats.area + rectStats.area;
const vcarvePerim = taperStats.perimeter + rectStats.perimeter;

// Flat-clearing stats for the vcarve est (V4.16 F7, F1 V4.25): measured
// from the assembled loops through the loader's own path (the same loops
// the generator consumes), so the estimator prices the clearing the
// generator actually runs — not the whole outline area. F1: the flat is
// cleared by the flat endmill (largest standard endmill no wider than
// the 12 mm V-bit: EM9.53) for the interior — stats measured on its
// stepover (3.81 mm) at the endmill inset (6 + 4.7625 mm) — plus a
// V-bit STRIP raster over the band the endmill cannot reach
// (clearance 6..10.7625, ridge step 0.1 mm), and the boundary is the
// offset's lobes — the taper's wide-end lens counts now (its offset
// collapses but its lobe survives); the narrow rect has no flat region.
const flatDia = vcarveFlatEndmillDiaMm(12, SETTINGS);
if (flatDia === null) throw new Error("no standard endmill fits the 12 mm V-bit");
const flatTool = makeEndmill(flatDia, SETTINGS);
const vcarveFlat = (() => {
  const parsed = parseDxf(dxfText);
  const byLayer = entitiesToSegs(parsed);
  const segs = byLayer.get(VCARVE_LAYER)!;
  repairArcsInLayer(segs);
  const loops = assemble(segs);
  if (loops.length !== 2) throw new Error(`flat stats: expected 2 vcarve loops, got ${loops.length}`);
  const step = flatTool.stepover_mm;
  const inset = 12 / 2 + flatTool.dia_mm / 2;
  const ridgeStep = vcarveFlatRidgeStepMm(90);
  let feed = 0, plunges = 0, across = 0, bFeed = 0, bPlunges = 0;
  let stripFeed = 0, stripPlunges = 0, stripAcross = 0;
  for (const loop of loops) {
    const s = vcarveFlatStats(loop, 12 / 2, step, { rasterInsetMm: inset, boundaryLobes: true });
    feed += s.feedMm; plunges += s.plunges; across += s.acrossMm;
    bFeed += s.boundaryFeedMm; bPlunges += s.boundaryPlunges;
    const strip = vcarveFlatStats(loop, 12 / 2, ridgeStep, { rasterInsetMm: 12 / 2, maxInsetMm: inset, boundaryLobes: true });
    stripFeed += strip.feedMm; stripPlunges += strip.plunges; stripAcross += strip.acrossMm;
  }
  return {
    flat_endmill_dia_mm: flatDia,
    flat_feed_mm: Math.round(feed * 1000) / 1000,
    flat_plunges: plunges,
    flat_across_mm: Math.round(across * 1000) / 1000,
    // Flat strip raster (V4.25 F1, corrected design): the V-bit
    // raster over the band the endmill cannot reach, priced at the
    // V-bit's rates. The taper's flat is mostly band; the narrow
    // rect contributes nothing (no flat region).
    flat_strip_feed_mm: Math.round(stripFeed * 1000) / 1000,
    flat_strip_plunges: stripPlunges,
    flat_strip_across_mm: Math.round(stripAcross * 1000) / 1000,
    // Flat-boundary pass (V4.16 F10, lobes V4.25 F1): the taper's
    // wide-end lens counts now; the narrow rect has no flat region,
    // so it contributes no boundary pass.
    flat_boundary_feed_mm: Math.round(bFeed * 1000) / 1000,
    flat_boundary_plunges: bPlunges,
  };
})();

// Centerline-run stats for the vcarve est (V4.16 F6): measured
// from the assembled loops through the loader's own path (the same
// loops the generator consumes), so the estimator prices the runs
// the generator actually emits — not the outline perimeter. The
// taper's spine + branches are 4 runs; the narrow rect is 3 runs.
const vcarveCenterline = (() => {
  const parsed = parseDxf(dxfText);
  const byLayer = entitiesToSegs(parsed);
  const segs = byLayer.get(VCARVE_LAYER)!;
  repairArcsInLayer(segs);
  const loops = assemble(segs);
  if (loops.length !== 2) throw new Error(`centerline stats: expected 2 vcarve loops, got ${loops.length}`);
  let feed = 0, runs = 0, first = 0, last = 0, across = 0;
  for (const loop of loops) {
    const s = vcarveCenterlineStats(loop, 12 / 2, 90);
    feed += s.feedMm; runs += s.runs; first += s.firstDepthMm; last += s.lastDepthMm; across += s.acrossMm;
  }
  return {
    centerline_feed_mm: Math.round(feed * 1000) / 1000,
    centerline_runs: runs,
    centerline_first_depth_mm: Math.round(first * 1000) / 1000,
    centerline_last_depth_mm: Math.round(last * 1000) / 1000,
    centerline_across_mm: Math.round(across * 1000) / 1000,
  };
})();

// Inter-section entry rapids for the vcarve est (V4.16 F12):
// the jumps between the sections buildVCarve emits in order —
// per loop centerline, strip raster, endmill raster (F1: the
// boundary pass sits between the centerline and the strip in
// emission order, so the centerline -> strip jump carries one
// triangle slack — the pre-existing F12 approximation, the
// boundary's detour unpriced), loops in assemble order (taper
// first, then rect, the generator's order) — chained from the
// sections' first/last points. The rect has no raster, so the
// chain ends at its centerline. The entry's very first op (taper
// centerline op 0) is excluded (E3's domain).
const vcarveEntry = (() => {
  const parsed = parseDxf(dxfText);
  const byLayer = entitiesToSegs(parsed);
  const segs = byLayer.get(VCARVE_LAYER)!;
  repairArcsInLayer(segs);
  const loops = assemble(segs);
  if (loops.length !== 2) throw new Error(`entry stats: expected 2 vcarve loops, got ${loops.length}`);
  const step = flatTool.stepover_mm;
  const inset = 12 / 2 + flatTool.dia_mm / 2;
  const ridgeStep = vcarveFlatRidgeStepMm(90);
  const sections = [];
  for (const loop of loops) {
    sections.push(vcarveCenterlineStats(loop, 12 / 2, 90));
    sections.push(vcarveFlatStats(loop, 12 / 2, ridgeStep, { rasterInsetMm: 12 / 2, maxInsetMm: inset, boundaryLobes: true }));
    sections.push(vcarveFlatStats(loop, 12 / 2, step, { rasterInsetMm: inset, boundaryLobes: true }));
  }
  // Exact entry/exit points (V4.24 E3 entry/exit redesign): the
  // first section's first point (taper centerline start (88.64,
  // 60.0)) and the last section's last point (rect centerline
  // end (114.95, 94.95)) — the same endpoints the fixture
  // toolpaths end on (F12 test 4, first-hand). E3 reads them in
  // preference to every anchor; the entry's very first op is
  // E3's domain, so the entry point IS the first section's
  // first point (unlike vcarve_entry_mm, which excludes it).
  const firstPts = sections.map((s) => s.firstPt).filter((p) => p !== undefined);
  const lastPts = sections.map((s) => s.lastPt).filter((p) => p !== undefined);
  const first = firstPts[0]!;
  const last = lastPts[lastPts.length - 1]!;
  return {
    vcarve_entry_mm: Math.round(vcarveEntryMm(sections) * 1000) / 1000,
    entry_mm: [Math.round(first.x * 1000) / 1000, Math.round(first.y * 1000) / 1000] as [number, number],
    exit_mm: [Math.round(last.x * 1000) / 1000, Math.round(last.y * 1000) / 1000] as [number, number],
  };
})();

const layers: FacingFixupLayer[] = [
  {
    layer: VCARVE_LAYER,
    operation: "vcarve",
    part: "P01_P01",
    start_depth: 0,
    cut_depth: 6,
    segment_count: 8,
    est: {
      area_mm2: Math.round(vcarveArea * 1000) / 1000,
      bbox_mm: [32, 45, 115, 95],
      loop_count: 2,
      min_width_mm: 8,
      depth_mm: 6,
      perimeter_mm: Math.round(vcarvePerim * 1000) / 1000,
      vbit_angle_deg: 90,
      vbit_dia_mm: 12,
      ...vcarveFlat,
      ...vcarveCenterline,
      ...vcarveEntry,
    },
  },
  {
    layer: PROFILE_LAYER,
    operation: "profile",
    part: "P01_P01",
    start_depth: 0,
    cut_depth: 12,
    segment_count: 4,
    est: {
      area_mm2: 8000,
      bbox_mm: [20, 20, 120, 100],
      loop_count: 1,
      min_width_mm: 80,
      depth_mm: 12,
      perimeter_mm: 360,
    },
  },
];
const { plans, error } = planTools(
  layers,
  SETTINGS,
  { P01_P01: 80 },
  { P01_P01: 12 },
);
if (error !== null) throw new Error(`planTools refused the fixture layers: ${error}`);
if (plans.length === 0) throw new Error("planTools returned no plans");
const planA = plans[0]!;
if (planA.id !== "A") throw new Error(`expected plan A first, got ${planA.id}`);
const planOps = planA.layers.map((l) => l.operation);
if (JSON.stringify(planOps) !== JSON.stringify(["vcarve", "profile"])) {
  throw new Error(`expected plan order [vcarve, profile], got ${JSON.stringify(planOps)}`);
}

// ---------------------------------------------------------------- job.json
const job = {
  job_version: 2,
  units: "mm",
  z_zero: "top",
  job_id: "vcarve-job",
  layers,
  parts: [{ name: "P01_P01", z_top: 12, height_mm: 12, footprint_mm: [100, 80] }],
  suggested_material: { x: 140, y: 120, thickness: 12 },
  config_snapshot: {},
  tool_plan: { chosen: "A", error: null, plans },
  cut_order: ["drill", "pocket", "vcarve", "profile"],
};

// ---------------------------------------------------------------- self-check
// Parse the DXF back through the loader's own path and assert every job
// layer assembles to exactly one closed loop.
{
  const parsed = parseDxf(dxfText);
  const byLayer = entitiesToSegs(parsed);
  for (const l of parseLwpl(dxfText)) {
    const segs: { kind: "line"; p1: { x: number; y: number }; p2: { x: number; y: number } }[] = [];
    for (let i = 0; i + 1 < l.pts.length; i++) {
      segs.push({ kind: "line", p1: l.pts[i]!, p2: l.pts[i + 1]! });
    }
    if (!byLayer.has(l.layer)) byLayer.set(l.layer, []);
    byLayer.get(l.layer)!.push(...segs);
  }
  for (const [name, segs] of byLayer) {
    repairArcsInLayer(segs);
    const loops = assemble(segs);
    const want = name === VCARVE_LAYER ? 2 : 1;
    if (loops.length !== want) {
      throw new Error(`self-check: layer ${name} assembled to ${loops.length} loops, expected ${want}`);
    }
    for (const loop of loops) {
      if (!loop.closed) throw new Error(`self-check: layer ${name} has an open loop`);
    }
    console.error(`self-check: ${name}: ${loops.length} closed loop(s), ` +
      loops.map((l) => `${loopPoints(l).length} pts`).join(" + "));
  }
}

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, "vcarve-job.dxf"), dxfText);
writeFileSync(join(OUT_DIR, "job.json"), JSON.stringify(job, null, 2) + "\n");
console.error(`wrote ${OUT_DIR}/job.json + vcarve-job.dxf`);
console.error(`plan A: tools ${planA.tools.map((t) => t.id).join(", ")}; ` +
  `layers ${planA.layers.map((l) => `${l.layer}(${l.operation}/${l.tool_id})`).join(", ")}`);
console.error(`arc: centre (${arc.c.x.toFixed(3)}, ${arc.c.y.toFixed(3)}), R ${arc.r.toFixed(3)}, ` +
  `a0 ${aArcB.toFixed(2)} a1 ${aArcA.toFixed(2)}`);
