// Island inside a child bbox but outside the child loop
// (childclipprice §4.5, v426islandoutsidechild).
//
// Census on base ce75833: the single-loop classifier form is
// already guarded (v426islandnotchattrib loop_index provenance
// + wall_gap consistency, stack57 attributed form: full
// 63.946). The refutable remainder is every form where the
// recorded wall_gap_mm exceeds the island's bbox side gap to
// the child bbox: wall_gap_mm is the distance to the HOST
// wall, and the true gap to the child wall never exceeds the
// bbox side gap, so such a record cannot be a child island —
// it is a parent island in the reentrant child notch, however
// it is labelled. Base attribution ignores that proof except
// for single-loop loop_index 0, so it subtracts the flown
// child + island (delta 17.050 on the §0 L form) on:
//   - multi-loop merged layer, loop_index 0, wall_gap 27
//     (classifier-shaped: loop0 notch form + disjoint loop1;
//     base 62.168, full 79.218, generator flies all contours)
//   - absent loop_index (old stored classifier record: the
//     wall_gap field predates loop_index), wall_gap 27
//     (base 46.896, full 63.946)
//   - bogus loop_index, wall_gap 27 (base 46.896)
//   - absent/bogus merged bbox bound-proven host, wall_gap 27
//     (base 46.896, full 63.946)
//   - wall_gap 3 with child bbox gap 2: the parent ring is
//     the clipped one (base subtracts the child 46.896 /
//     62.168; parent-clipped price 12.606 / 27.878)
// The planner's childHosted already reads exactly this proof
// (wall_gap above the child bbox gap is not child-hosted);
// the estimator now matches it. Host selection takes the
// smallest child host the wall_gap does not refute.
//
// Indistinguishable remainder (decision pins, subtract as
// today, bound = child + island contours and entries,
// 17.050 on the §0 form): absent wall_gap AND absent/bogus
// loop_index; wall_gap consistent with the child bbox gap
// (parent gap coincidentally small, or a genuine child
// island — byte-identical); invalid wall_gap (no signal).
// A genuine child island with an overstated wall_gap is the
// bogus-record tradeoff, as in the planner: it prices as the
// parent island its record describes.
//
// Run: bun test lib/pipeline/est_finish_island_outside_child.test.ts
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

// §0 L form (islandnotchattrib): parent 100, L island1 bbox
// 70, L child bbox 50, island2 8x8 in the notch, bbox side
// gap 2 to the child bbox, wall_gap 27 to the parent wall.
// Full price 63.946; base subtracts child + island2: 46.896.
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
// Same notch on loop0 of a merged two-loop layer (disjoint
// loop1 60x60). Full 79.218; base 62.168.
const multi = (isl2Extra: object = { loop_index: 0, wall_gap_mm: 27 }) => ({
  perimeter_mm: 640, depth_mm: 8, loop_count: 2, shrink: 16,
  bbox_mm: [20, 20, 220, 120] as B,
  loop_rings: [
    { perim_mm: 400, shrink: 8, notches: [], collapse_mm: 50, bbox_mm: [20, 20, 120, 120] as B },
    { perim_mm: 240, shrink: 8, notches: [], collapse_mm: 30, bbox_mm: [160, 20, 220, 80] as B },
  ],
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
// Absent merged bbox: bound-proven child host (island1 bbox
// bounds the child). Full 63.946; base 46.896.
const absentBb = (isl2Extra: object = { loop_index: 0, wall_gap_mm: 27 }) => {
  const e = notch(isl2Extra) as Record<string, unknown>;
  delete e.bbox_mm;
  e.loop_rings = [{ perim_mm: 400, shrink: 8, notches: [], collapse_mm: 50 }];
  return e as never;
};
// Genuine child island (rect child, island gap 5 inside the
// child loop): clip subtracts, parent + island1 46.896.
const genuine = (isl2Extra: object = {}) => ({
  perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
  bbox_mm: [20, 20, 120, 120] as B,
  island_count: 2,
  islands: [
    island(280, [35, 35, 105, 105]),
    island(60, [80, 60, 90, 80], isl2Extra),
  ],
  child_outers: [{
    bbox_mm: [45, 45, 95, 95] as B,
    perimeter_mm: 200, shrink: 8, start_mm: [95, 70] as [number, number],
  }],
});

describe("estFinish: wall_gap refutes the child host (notch island)", () => {
  test("multi-loop merged, loop_index 0, wall_gap 27: full price", () => {
    expect(estFinish(pocket(multi()), tool, st, [])).toBeCloseTo(79.218, 3);
  });
  test("multi-loop merged, absent loop_index, wall_gap 27: full price", () => {
    expect(estFinish(pocket(multi({ wall_gap_mm: 27 })), tool, st, []))
      .toBeCloseTo(79.218, 3);
  });
  test("single-loop absent loop_index, wall_gap 27: full price", () => {
    expect(estFinish(pocket(notch({ wall_gap_mm: 27 })), tool, st, []))
      .toBeCloseTo(63.946, 3);
    // Attribution needs no siblings: unknown prices the same.
    expect(estFinish(pocket(notch({ wall_gap_mm: 27 })), tool, st))
      .toBeCloseTo(63.946, 3);
  });
  test("single-loop bogus loop_index, wall_gap 27: full price", () => {
    for (const loop_index of [1, -1, 0.5, Number.NaN]) {
      expect(estFinish(pocket(notch({ loop_index, wall_gap_mm: 27 })), tool, st, []))
        .toBeCloseTo(63.946, 3);
    }
  });
  test("absent merged bbox, wall_gap 27: full price either provenance", () => {
    expect(estFinish(pocket(absentBb()), tool, st, [])).toBeCloseTo(63.946, 3);
    expect(estFinish(pocket(absentBb({ wall_gap_mm: 27 })), tool, st, []))
      .toBeCloseTo(63.946, 3);
  });
  test("wall_gap 3 over child gap 2: the parent ring clips, child flies", () => {
    expect(estFinish(pocket(notch({ wall_gap_mm: 3 })), tool, st, []))
      .toBeCloseTo(12.606, 3);
    expect(estFinish(pocket(multi({ loop_index: 0, wall_gap_mm: 3 })), tool, st, []))
      .toBeCloseTo(27.878, 3);
  });
  test("huge wall_gap: parent island, no clip invented", () => {
    expect(estFinish(pocket(notch({ wall_gap_mm: 1e9 })), tool, st, []))
      .toBeCloseTo(63.946, 3);
  });
  test("cross-shift: stored record re-priced after JSON round-trip identical", () => {
    const revived = JSON.parse(JSON.stringify(notch({ wall_gap_mm: 27 })));
    expect(estFinish(pocket(revived), tool, st, []))
      .toBeCloseTo(estFinish(pocket(notch({ wall_gap_mm: 27 })), tool, st, []), 9);
    expect(estFinish(pocket(revived), tool, st, [])).toBeCloseTo(63.946, 3);
  });
});

describe("estFinish: indistinguishable forms subtract as today (decision bound)", () => {
  test("absent wall_gap and loop_index: subtracts, bound 17.050", () => {
    expect(estFinish(pocket(notch({})), tool, st, [])).toBeCloseTo(46.896, 3);
    expect(estFinish(pocket(multi({})), tool, st, [])).toBeCloseTo(62.168, 3);
  });
  test("wall_gap consistent with child gap: subtracts byte-identical", () => {
    expect(estFinish(pocket(notch({ loop_index: 0, wall_gap_mm: 2 })), tool, st, []))
      .toBeCloseTo(46.896, 3);
    expect(estFinish(pocket(notch({ loop_index: 0 })), tool, st, []))
      .toBeCloseTo(46.896, 3);
  });
  test("invalid wall_gap is no signal: subtracts as today", () => {
    for (const wall_gap_mm of [Number.NaN, -1]) {
      expect(estFinish(pocket(notch({ wall_gap_mm })), tool, st, []))
        .toBeCloseTo(46.896, 3);
    }
  });
  test("genuine child island unmoved: no / consistent wall_gap subtracts", () => {
    expect(estFinish(pocket(genuine()), tool, st, [])).toBeCloseTo(46.896, 3);
    expect(estFinish(pocket(genuine({ wall_gap_mm: 5 })), tool, st, []))
      .toBeCloseTo(46.896, 3);
    expect(estFinish(pocket(genuine({ wall_gap_mm: 5.002 })), tool, st, []))
      .toBeCloseTo(46.896, 3);
  });
  test("multi-loop genuine child clip stands", () => {
    const e = multi({ loop_index: 0, wall_gap_mm: 5 });
    e.islands[1] = island(60, [80, 60, 90, 80], { loop_index: 0, wall_gap_mm: 5 });
    expect(estFinish(pocket(e), tool, st, [])).toBeCloseTo(62.168, 3);
  });
  test("hostile child bbox forms price full as today", () => {
    for (const cb of [[45, 45, 45, 95], [20, 20, 120, 120], [100, 100, 150, 150]] as B[]) {
      const e = notch({});
      e.child_outers[0]!.bbox_mm = cb;
      expect(estFinish(pocket(e), tool, st, [])).toBeCloseTo(63.946, 3);
    }
  });
});

// Generator hostile: the multi-loop notch form flies every
// contour (single-loop form: 70 moves no skip, pinned in
// est_finish_island_notch_attrib; loop1 rect adds its ring).
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426islandoutsidechild");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

describe("generator hostile: multi-loop notch island flies with the child", () => {
  test("no skip, est is the full price", () => {
    const dir = mkdtempSync(join(SCRATCH, "multi-notch-"));
    DIRS.push(dir);
    const poly = (pts: number[][]) =>
      `  0\nLWPOLYLINE\n  8\nPOCKET_D8.00\n 90\n${pts.length}\n 70\n1\n` +
      pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
    const rect = (b: B) =>
      poly([[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]);
    const ell = (o: number) =>
      poly([[o, o], [140 - o, o], [140 - o, 70], [70, 70], [70, 140 - o], [o, 140 - o], [o, o]]);
    const ents =
      rect([20, 20, 120, 120]) + ell(35) + ell(45) +
      rect([85, 85, 93, 93]) + rect([160, 20, 220, 80]);
    writeFileSync(join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
    const layers = [pocket(multi())];
    writeFileSync(join(dir, "job.json"), JSON.stringify({
      job_version: 3, job_id: "multi-notch", config_snapshot: {}, z_top: 8.0,
      parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
      material: null, suggested_material: { x: 300, y: 200, thickness: 8 },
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
    expect(op.skipped).toEqual([]);
    expect(op.moves.length).toBe(81);
    expect(estFinish(layers[0]!, tool, st, [])).toBeCloseTo(79.218, 3);
  });
});
