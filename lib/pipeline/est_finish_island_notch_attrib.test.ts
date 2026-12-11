// estFinish attributes a parent island in a child bbox notch
// to the child and subtracts the flown child
// (childclipprice §4.5, v426islandnotchattrib).
//
// Child-loop attribution (v426childclipprice) attributes each
// island to the smallest loop bbox containing it. A parent
// island sitting in the reentrant notch of an L-shaped child
// is inside the child BBOX but outside the child LOOP: the
// bbox side gap (2 mm on the §0 form) proves a "clip" and
// the child contour + that island price nothing, though the
// generator flies every contour (70 moves, no skip; flown
// nominal 64.382 s, full price 63.946, base est 46.896 —
// under by 17.050 against the full price). The brief's
// census premise (no classifier form) is refuted: the
// classifier emits exactly this — island1 (L, bbox 35..105)
// hosts the L child (bbox 45..95, centre inside island1),
// island2 (8x8 at 85..93) is a second parent inner wire in
// the notch quadrant, disjoint from island1, 15 mm from its
// walls and 27 mm from the parent wall. Both island records
// carry loop_index 0 and wall_gap_mm to the PARENT wall;
// the loop_rings path proves no parent clip and falls
// through to the bbox attribution, which misattributes.
//
// Containment guard: loop_index is the provenance — a
// classifier island with loop_index 0 belongs to the parent
// loop, never to a child, so it hosts on the parent only
// (its clip proof then reads the parent bbox / its true
// wall_gap_mm, as the loop_rings path does). A genuine child
// island rides the child layer, not this record; on this
// record it is hand/stored and carries no loop_index, so
// the child-clip subtraction stands exactly as today.
// Absent loop_index (old stored notch form) still subtracts
// when no wall_gap refutes the child host — the bound is
// the child + island contours and entries (17.050 on the
// §0 form), pinned below. With wall_gap 27 recorded, the
// wall-gap host refutation (v426islandoutsidechild) proves
// the parent island however it is labelled (absent / bogus
// loop_index included) and the full price stands.
//
// Run: bun test lib/pipeline/est_finish_island_notch_attrib.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  estFinish,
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10

type B = [number, number, number, number];
function island(perim: number, bbox: B, extra: object = {}) {
  return {
    perim_mm: perim,
    bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...extra,
  };
}

function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    floor_z: 0,
    est,
  };
}

// §0 form: parent 100, L island1 bbox 70 (perim 280), L child
// bbox 50 (perim 200), island2 8x8 in the notch, bbox side
// gap 2 to the child bbox, wall_gap 27 to the parent wall.
// Full four-contour price 63.946; base subtracts child +
// island2 and prices 46.896.
const notch = (isl2Extra: object = { loop_index: 0, wall_gap_mm: 27 }) => ({
  perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
  bbox_mm: [20, 20, 120, 120] as B,
  loop_rings: [{
    perim_mm: 400, shrink: 8, notches: [], collapse_mm: 50,
    bbox_mm: [20, 20, 120, 120] as B,
  }],
  island_count: 2,
  islands: [
    island(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
    island(32, [85, 85, 93, 93], isl2Extra),
  ],
  child_outers: [{
    bbox_mm: [45, 45, 95, 95] as B,
    perimeter_mm: 200, shrink: 8, start_mm: [95, 45] as [number, number],
  }],
});

describe("estFinish: parent island in child notch does not clip the child", () => {
  test("classifier form (loop_index + wall_gap + loop_rings): full price", () => {
    // Base: 46.896 (child + island2 subtracted).
    expect(estFinish(pocket(notch()), tool, st, [])).toBeCloseTo(63.946, 3);
    expect(estFinish(pocket(notch()), tool, st, []))
      .toBeCloseTo(estFinish(pocket(notch()), tool, st), 9);
  });

  test("loop_rings absent: loop_index provenance alone guards", () => {
    const est = notch() as Record<string, unknown>;
    delete est.loop_rings;
    expect(estFinish(pocket(est as never), tool, st, [])).toBeCloseTo(63.946, 3);
  });

  test("loop_rings inconsistent (perim mismatch): provenance still guards", () => {
    const est = notch();
    est.loop_rings[0]!.perim_mm = 401;
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(63.946, 3);
  });

  test("absent loop_index: wall_gap refutes the child host, absent wall_gap bound pin", () => {
    // v426islandoutsidechild: wall_gap 27 > child bbox gap 2
    // cannot describe a child island — full price. Absent
    // wall_gap is indistinguishable and subtracts as today.
    expect(estFinish(pocket(notch({ wall_gap_mm: 27 })), tool, st, []))
      .toBeCloseTo(63.946, 3);
    expect(estFinish(pocket(notch({})), tool, st, [])).toBeCloseTo(46.896, 3);
  });

  test("bogus loop_index: wall_gap still refutes the child host", () => {
    for (const loop_index of [1, -1, 0.5, Number.NaN]) {
      expect(estFinish(pocket(notch({ loop_index, wall_gap_mm: 27 })), tool, st, []))
        .toBeCloseTo(63.946, 3);
    }
  });

  test("genuine child island (rect child, no loop_index): clip still subtracts", () => {
    // childclipprice rects: island2 gap 5 inside the child
    // loop — parent + island only, 46.896.
    const L = pocket({
      perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [20, 20, 120, 120] as B,
      island_count: 2,
      islands: [
        island(280, [35, 35, 105, 105]),
        island(60, [80, 60, 90, 80]),
      ],
      child_outers: [{
        bbox_mm: [45, 45, 95, 95] as B,
        perimeter_mm: 200, shrink: 8, start_mm: [95, 70] as [number, number],
      }],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(46.896, 3);
  });

  test("loop_index island proving a PARENT clip subtracts the parent, not the child", () => {
    // Island2 in the notch with wall_gap 2 to the parent
    // wall (sub-toolR band, no guard needed): the parent
    // loop clips with BOTH its islands, the child alone
    // prices. Base hosts it on the child and subtracts
    // child + island2 (46.896). Target: child contour only,
    // 12.606.
    const est = notch({ loop_index: 0, wall_gap_mm: 2 }) as Record<string, unknown>;
    delete est.loop_rings;
    expect(estFinish(pocket(est as never), tool, st, [])).toBeCloseTo(12.606, 3);
  });
});

// Generator-level hostile (§0 first-hand): the L form flies
// 70 moves with no skip — every contour the base est
// subtracts is flown.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426islandnotchattrib-fix");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

describe("generator hostile: notch island flies with the child", () => {
  test("70 moves, no skip, est is the full price", () => {
    const dir = mkdtempSync(join(SCRATCH, "notch-"));
    DIRS.push(dir);
    const poly = (pts: number[][]) =>
      `  0\nLWPOLYLINE\n  8\nPOCKET_D8.00\n 90\n${pts.length}\n 70\n1\n` +
      pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
    const rect = (b: B) =>
      poly([[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]);
    const ell = (o: number) =>
      poly([[o, o], [140 - o, o], [140 - o, 70], [70, 70], [70, 140 - o], [o, 140 - o], [o, o]]);
    const ents = rect([20, 20, 120, 120]) + ell(35) + ell(45) + rect([85, 85, 93, 93]);
    writeFileSync(join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
    const layers = [pocket(notch())];
    writeFileSync(join(dir, "job.json"), JSON.stringify({
      job_version: 3, job_id: "notch", config_snapshot: {}, z_top: 8.0,
      parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
      material: null, suggested_material: { x: 200, y: 200, thickness: 8 },
      layers,
      tool_plan: { chosen: "A", plans: [{ id: "A",
        tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
          plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
        layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D8.00",
          tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
      cut_order: ["drill", "pocket", "profile"],
    }, null, 2));
    const env = toolpathsEnvelope(dir) as {
      ok: boolean;
      toolpaths?: { operations: { moves: unknown[]; skipped: { reason: string }[] }[] };
    };
    expect(env.ok).toBe(true);
    const op = env.toolpaths!.operations[0]!;
    expect(op.moves.length).toBe(70);
    expect(op.skipped).toEqual([]);
    expect(estFinish(layers[0]!, tool, st, [])).toBeCloseTo(63.946, 3);
  });
});
