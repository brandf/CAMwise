// Arc/tangent proving faces and step rescue (profilesteprecord
// §4.2 + reachfaceproof §4.1, v426arcstepface): a tangent face
// carries no clip interval, and a line face with an arc
// neighbour already carries one (v426arcclipinterval, in base:
// rounded R10 attaining [1,49,0,0]). The open form is the
// arc/circle proving wall: the estimator's face guard prices
// whenever a qualifying sibling covers the 2 mm tangent
// segment, but step_overcutOffsets overcuts an arc only whole
// (every ~1 mm sample on a deeper boundary), so a sibling
// covering the tangent but not the whole arc cannot rescue.
//
// Measured §0 (probe ~/workspace/tmp-scratch/v426arcstepface/
// probe.ts, EM6.35 depth 8, gap 6): circle R30 c(35,35) /
// island R10 c(49,35), tangent [65,34,65,36], clip null;
// east strip [60,25,70,45] flies 0 + finish_clipped_by_island,
// base est 18.694 phantom; annular R40/R30 flies 0 (chord
// sagitta) est 18.694 — its bbox covers the whole arc, so a
// whole-arc share cannot be ruled out and it must still price;
// R15 pocket / island R3 gap 6 + annular R25/R15 flies 10
// (whole-arc rescue) est 9.501, east strip there flies 0.
// Semicircle east wall: tangent face, clip null likewise.
//
// Fix: classifier emits islands[].wall_gap_arc_mm
// [cx, cy, r, startDeg, sweepDeg, provingOffsetDeg] beside the
// tangent face; the estimator zeroes only when the known
// qualifying sibling bboxes leave a >1.05 mm run of the arc
// uncovered (a generator sample must fall in it), the proving
// point is interior (arc distance > toolR from either end),
// and the record attains (proving point = face midpoint, at
// the recorded gap from the island bbox, arc inside the loop
// bbox). Tangent-only contact never rescues; a fabricated
// record is bounded by that attaining proof; hairline and
// mixed forms price as today.
//
// Run: bun test lib/pipeline/arc_step_face.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import { estFinish, makeEndmill, toolplanSettings, type PlanInputLayer } from "./toolplan.ts";
import { islandWallGapArcMm, islandWallGapArcClipMm } from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
  max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5], stepdown_mm: 3, stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426arcstepface");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => { for (const d of DIRS) rmSync(d, { recursive: true, force: true }); });

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });

describe("classifier: islandWallGapArcMm names the whole proving arc", () => {
  const islC: ClassSeg[] = [{ kind: "circle", c: { x: 49, y: 35 }, r: 10 }];
  test("circle proving wall: full sweep (stacked 5-tuple form)", () => {
    expect(islandWallGapArcMm([{ kind: "circle", c: { x: 35, y: 35 }, r: 30 }], islC))
      .toEqual([35, 35, 30, 0, 360]);
  });
  test("semicircle proving wall: start 270, sweep 180", () => {
    const outer: ClassSeg[] = [
      { kind: "arc", c: { x: 35, y: 35 }, r: 30, a0: -90, a1: 90 },
      line(35, 65, 5, 65), line(5, 65, 5, 5), line(5, 5, 35, 5),
    ];
    expect(islandWallGapArcMm(outer, islC)).toEqual([35, 35, 30, 270, 180]);
  });
  test("line face with arc neighbours: no arc record (clip interval instead)", () => {
    const rounded: ClassSeg[] = [
      line(10, 0, 60, 0), { kind: "arc", c: { x: 60, y: 10 }, r: 10, a0: -90, a1: 0 },
      line(70, 10, 70, 60), { kind: "arc", c: { x: 60, y: 60 }, r: 10, a0: 0, a1: 90 },
      line(60, 70, 10, 70), { kind: "arc", c: { x: 10, y: 60 }, r: 10, a0: 90, a1: 180 },
      line(0, 60, 0, 10), { kind: "arc", c: { x: 10, y: 10 }, r: 10, a0: 180, a1: 270 },
    ];
    const rectIsl: ClassSeg[] = [line(11, 58, 59, 58), line(59, 58, 59, 64), line(59, 64, 11, 64), line(11, 64, 11, 58)];
    expect(islandWallGapArcMm(rounded, rectIsl)).toBeNull();
    expect(islandWallGapArcClipMm(rounded, rectIsl)).toEqual([1, 49, 0, 0]);
  });
  test("poly / rect proving wall: no arc record", () => {
    const poly: ClassSeg[] = [{ kind: "poly", pts: [{ x: 30, y: 0 }, { x: 0, y: 30 }, { x: -30, y: 0 }, { x: 0, y: -30 }] }];
    const rect = [line(19, -5, 24, -5), line(24, -5, 24, 5), line(24, 5, 19, 5), line(19, 5, 19, -5)];
    expect(islandWallGapArcMm(poly, rect)).toBeNull();
    const outer = [line(0, 0, 60, 0), line(60, 0, 60, 60), line(60, 60, 0, 60), line(0, 60, 0, 0)];
    expect(islandWallGapArcMm(outer, [line(35, 20, 55, 20), line(55, 20, 55, 40), line(55, 40, 35, 40), line(35, 40, 35, 20)])).toBeNull();
  });
});

type Arc = [number, number, number, number, number];
const ARC30: Arc = [35, 35, 30, 0, 360];
const host = (arc: Arc | null = ARC30, gap = 6): PlanInputLayer => ({
  layer: "POCKET_D8.00", operation: "pocket", part: "P01",
  start_depth: 0, cut_depth: 8, floor_z: 2,
  est: {
    perimeter_mm: 188.496, depth_mm: 8, loop_count: 1,
    bbox_mm: [5, 5, 65, 65], island_count: 1,
    islands: [{
      perim_mm: 62.832, bbox_mm: [39, 25, 59, 45],
      start_mm: [59, 35], outward_mm: [1, 0], wall_gap_mm: gap,
      wall_gap_face_mm: [65, 34, 65, 36],
      ...(arc !== null ? { wall_gap_arc_mm: arc } : {}),
    }],
  },
});
const sib = (bbox: [number, number, number, number] | null, layer = "POCKET_D12.00"): PlanInputLayer => ({
  layer, operation: "pocket", part: "P01", start_depth: 0, cut_depth: 12,
  floor_z: 0, est: bbox ? { bbox_mm: bbox } : {},
});
const eastStrip = () => sib([60, 25, 70, 45]);

describe("estFinish: whole-arc span proof narrows the tangent guard", () => {
  test("east strip covers tangent, not whole arc: est 0", () => {
    expect(estFinish(host(null), tool, st, [eastStrip()])).toBeCloseTo(18.694, 3);
    expect(estFinish(host(), tool, st, [eastStrip()])).toBe(0);
  });
  test("annular bbox covering whole arc: priced as today", () => {
    expect(estFinish(host(), tool, st, [sib([-5, -5, 75, 75])])).toBeCloseTo(18.694, 3);
  });
  test("two siblings whose bboxes union-cover the arc: priced", () => {
    expect(estFinish(host(), tool, st, [sib([5, 5, 65, 35], "A"), sib([5, 35, 65, 65], "B")]))
      .toBeCloseTo(18.694, 3);
  });
  test("uncovered sliver under the sample spacing: priced", () => {
    // Sibling covers the arc except a ~0.5 mm cap at the top:
    // no generator sample need fall in it.
    expect(estFinish(host(), tool, st, [sib([5, 5, 65, 64.999])])).toBeCloseTo(18.694, 3);
  });
  test("unknown / no-bbox siblings: priced, never invented", () => {
    expect(estFinish(host(), tool, st)).toBeCloseTo(18.694, 3);
    expect(estFinish(host(), tool, st, [sib(null, "THROUGH_CUT")])).toBeCloseTo(18.694, 3);
  });
  test("semicircle arc record + east strip: est 0; proving near end: priced", () => {
    const semi = (arc: Arc): PlanInputLayer => ({
      ...host(arc), est: { ...host(arc).est, perimeter_mm: 214.248 },
    });
    expect(estFinish(semi([35, 35, 30, 270, 180]), tool, st, [eastStrip()])).toBe(0);
    // Proving point within 1 mm of arc of an end (sweep ends
    // 1 deg past the face angle): priced either way (stacked
    // composition with v426arcsweepextent 5-tuple form).
    expect(estFinish(semi([35, 35, 30, 270, 91]), tool, st, [eastStrip()]))
      .toBeGreaterThan(0);
  });
  test("hairline gap: arc record never zeroes", () => {
    expect(estFinish(host(ARC30, 0.005), tool, st, [eastStrip()])).toBeGreaterThan(0);
  });
  test("bogus arc records: priced as today", () => {
    for (const arc of [
      [35, 35, Number.NaN, 0, 360],
      [35, 35, -30, 0, 360],
      [35, 35, 30, 0, 0],
      [35, 35, 30, 0, 361],
      [35, 35, 30, 90, 180], // face angle outside sweep
      [35, 35, 40, 0, 360], // arc outside loop bbox / proving far
      [0, 35, 65, 0, 360], // proving point attains, arc bbox outside loop
      [35, 35, 30, 0, Number.POSITIVE_INFINITY],
    ] as Arc[]) {
      expect(estFinish(host(arc), tool, st, [eastStrip()])).toBeCloseTo(18.694, 3);
    }
  });
  test("cross-shift: record survives JSON round-trip, absent byte-identical", () => {
    const carried = JSON.parse(JSON.stringify(host())) as PlanInputLayer;
    expect(estFinish(carried, tool, st, [eastStrip()])).toBe(0);
    expect(estFinish(host(null), tool, st, [eastStrip()]))
      .toBe(estFinish(host(null), tool, st, [eastStrip()]));
  });
});

function fly(name: string, ents: string, layers: PlanInputLayer[]) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"), `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 10 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D8.00",
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: (op.skipped ?? []).map((s) => s.reason),
    estS: estFinish(layers[0]!, tool, st, layers.slice(1)),
  };
}
const circEnt = (l: string, x: number, y: number, r: number) =>
  `  0\nCIRCLE\n  8\n${l}\n 10\n${x}\n 20\n${y}\n 40\n${r}\n`;
const polyEnt = (l: string, pts: [number, number][]) =>
  `  0\nLWPOLYLINE\n  8\n${l}\n 90\n${pts.length}\n 70\n1\n` +
  pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");

describe("generator hostile: arc proving-wall step forms", () => {
  test("east strip tangent-only: flies 0 clipped, est 0", () => {
    const r = fly("eaststrip",
      circEnt("POCKET_D8.00", 35, 35, 30) + circEnt("POCKET_D8.00", 49, 35, 10) +
      polyEnt("POCKET_D12.00", [[60, 25], [70, 25], [70, 45], [60, 45]]),
      [host(), eastStrip()]);
    expect(r.moves).toBe(0);
    expect(r.skipped).toContain("finish_clipped_by_island");
    expect(r.estS).toBe(0);
  });
  test("R15 annular whole-arc rescue: flies 10, est priced", () => {
    const host15: PlanInputLayer = {
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8, floor_z: 2,
      est: {
        perimeter_mm: 94.248, depth_mm: 8, loop_count: 1,
        bbox_mm: [20, 20, 50, 50], island_count: 1,
        islands: [{
          perim_mm: 18.85, bbox_mm: [38, 32, 44, 38],
          start_mm: [44, 35], outward_mm: [1, 0], wall_gap_mm: 6,
          wall_gap_face_mm: [50, 34, 50, 36],
          wall_gap_arc_mm: [35, 35, 15, 0, 360],
        }],
      },
    };
    const r = fly("annular15",
      circEnt("POCKET_D8.00", 35, 35, 15) + circEnt("POCKET_D8.00", 41, 35, 3) +
      circEnt("POCKET_D12.00", 35, 35, 25) + circEnt("POCKET_D12.00", 35, 35, 15),
      [host15, sib([10, 10, 60, 60])]);
    expect(r.moves).toBe(10);
    expect(r.estS).toBeCloseTo(9.501, 3);
  });
});
