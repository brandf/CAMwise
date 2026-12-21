// Child-hosted bogus-wide recorded wall_gap: provenance
// (boguswiderecorded §4.3, v426childboguswide).
//
// Census on base ce75833 (probe
// ~/workspace/tmp-scratch/v426childboguswide/probe.ts,
// EM6.35 feed 30 plunge 10 depth 8): two R30 loops, island
// bbox gap 4.5 to BOTH the child bbox [30,25,80,75] and
// loop 0, merged bbox gap 20, recorded wall_gap_mm 20, no
// loop_index. Planner admits EM6.35 at 24.4 silent, est
// 24.406 — the child contour + island subtracted, loops
// only. Full four-contour price is 43.867.
//
// wall_gap_mm is the true gap to the island's host wall
// (classify: distance to the pocket outline; a genuine
// child island hand/stored on this record carries the gap
// to the child wall). A true gap never exceeds the host
// bbox side gap, so a recorded 20 against a child bbox gap
// of 4.5 cannot be a child-hosted island's gap: either the
// island is parent-hosted in a reentrant child notch (the
// classifier form — loop_index present, wall_gap to the
// parent wall, islandnotchattrib) or the value is
// hand-overstated and the host is unproven. The planner
// already reads it that way (islandFinishClip childHosted
// excludes wall_gap > child bbox gap + 0.002; the boundary
// is sharp: 4.502 admits EM6.35, 4.503 refuses it), and
// the estimator's single-loop loop_index-0 provenance guard
// does too — but the estimator's general child attribution
// ignores it and subtracts the flown child + island on
// every other form: multi-loop attributed loop 0 with a
// parent gap of 24.5 and recorded 20 (fresh notch form)
// prices 24.406 against a flown full 43.867; the L-notch
// multi-loop generator form flies 81 moves, no skip, est
// 62.168 against full 79.218. Consistent (<= child gap +
// 0.002), absent, and invalid wall_gap forms subtract
// exactly as today — a genuine child island with a
// hand-overstated gap then over-prices (safe direction;
// bound pinned below), never under-prices a flown child.
//
// Composed with suite-debt chunk51 (bogus-wide clamp):
// a sole island whose recorded gap refutes every
// containing child (gap > child side gap + 0.002) prices
// as the parent island its record describes, so the
// bogus-wide parent clamp applies — source form 25.172
// (clean loop + child contour, loop 0 + island clipped),
// not the stacked full 43.867. Beside other islands, with
// a step sibling, or where the record fits a containing
// host, the full-price forms below stand.
//
// Model: child attribution mirrors the planner's
// childHosted provenance — a finite wall_gap_mm >= 0 hosts
// only on a containing child whose bbox side gap is at
// least wall_gap - 0.002 (smallest such child); no
// consistent child means not child-hosted, and the island
// falls to the parent forms (attributed loop subtraction,
// single-loop parent host, or full price unattributed —
// the bogus-wide parent clamp is boguswiderecorded's arm,
// composition in the battery log). Absent/invalid
// wall_gap is no signal and hosts as today.
//
// Run: bun test lib/pipeline/child_bogus_wide.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  estFinish,
  makeEndmill,
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 10,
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
const em635 = makeEndmill(6.35, st);
const em476 = makeEndmill(4.7625, st);

type B = [number, number, number, number];
const ring = (bbox: B) => ({
  perim_mm: 188.496, shrink: 6.283, notches: [], collapse_mm: 30, bbox_mm: bbox,
});
const isl = (bbox: B, extra: object = {}) => ({
  perim_mm: 62.832,
  bbox_mm: bbox,
  start_mm: [bbox[2], 50] as [number, number],
  outward_mm: [1, 0] as [number, number],
  ...extra,
});
const MAIN: B = [55.5, 40, 75.5, 60];
const CHILD = {
  bbox_mm: [30, 25, 80, 75] as B, perimeter_mm: 200, shrink: 6.283,
  start_mm: [80, 50] as [number, number],
};

function layer(opts: {
  islands?: ReturnType<typeof isl>[];
  children?: typeof CHILD[];
  rings?: ReturnType<typeof ring>[];
  loops?: number;
  merged?: B;
  minWidth?: number;
  fillet?: number;
  est?: object;
} = {}): PlanInputLayer {
  const islands = opts.islands ?? [isl(MAIN, { wall_gap_mm: 20 })];
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0,
    est: {
      perimeter_mm: 376.992, area_mm2: 5340.708, depth_mm: 8,
      min_width_mm: opts.minWidth ?? 14, corner_radius_mm: 0,
      floor_fillet_radius_mm: opts.fillet ?? null,
      bbox_mm: opts.merged ?? [20, 20, 200, 80] as B,
      loop_count: opts.loops ?? 2, shrink: 12.566,
      loop_rings: opts.rings ?? [ring([20, 20, 80, 80]), ring([140, 20, 200, 80])],
      island_count: islands.length, islands,
      child_outers: opts.children ?? [CHILD],
      ...(opts.est ?? {}),
    },
  };
}

function finishes(L: PlanInputLayer) {
  const { plans, error } = planTools([L], st, 70, { P01: 10 });
  expect(error).toBeFalsy();
  const seen = new Map<string, { sec: number; note: string }>();
  for (const p of plans) {
    for (const l of p.layers.filter((x) => x.kind === "finish")) {
      if (!seen.has(l.tool_id)) seen.set(l.tool_id, { sec: l.seconds, note: l.note });
    }
  }
  return seen;
}

describe("child bogus-wide: estimator provenance mirrors the planner", () => {
  test("source form unattributed recorded 20: chunk51 clamp composes, planner admits at clamp", () => {
    const L = layer();
    expect(estFinish(L, em635, st, [])).toBeCloseTo(25.172, 3);
    expect(estFinish(L, em476, st, [])).toBeCloseTo(32.314, 3);
    const f = finishes(L);
    expect(f.get("EM6.35")!.sec).toBeCloseTo(25.2, 1);
    expect(f.get("EM6.35")!.note).toContain("clips loop 1 of 2");
  });

  test("recorded 6 / 5 / 4.503 / 1e9: clamp price; planner admits at clamp", () => {
    for (const g of [6, 5, 4.503, 1e9]) {
      expect(estFinish(layer({ islands: [isl(MAIN, { wall_gap_mm: g })] }), em635, st, []))
        .toBeCloseTo(25.172, 3);
    }
    const f = finishes(layer({ islands: [isl(MAIN, { wall_gap_mm: 5 })] }));
    expect(f.get("EM6.35")!.sec).toBeCloseTo(25.2, 1);
    expect(f.get("EM4.76")!.sec).toBeCloseTo(32.3, 1);
  });

  test("consistent / absent / invalid recorded: child subtraction stands", () => {
    for (const extra of [
      { wall_gap_mm: 4.502 }, { wall_gap_mm: 4.5 }, { wall_gap_mm: 2 },
      { wall_gap_mm: Number.NaN }, { wall_gap_mm: -3 },
      { wall_gap_mm: Infinity }, {},
    ]) {
      expect(estFinish(layer({ islands: [isl(MAIN, extra)] }), em635, st, []))
        .toBeCloseTo(24.406, 3);
    }
    expect(finishes(layer({ islands: [isl(MAIN, { wall_gap_mm: 4.5 })] }))
      .get("EM6.35")!.sec).toBeCloseTo(24.4, 1);
  });

  test("attributed loop 0 recorded 20: parent loop subtracts, child stands", () => {
    const L = layer({ islands: [isl(MAIN, { loop_index: 0, wall_gap_mm: 20 })] });
    // loop 1 + child contours; island prices with its loop.
    expect(estFinish(L, em635, st, [])).toBeCloseTo(25.172, 3);
    expect(finishes(L).get("EM6.35")!.sec).toBeCloseTo(25.2, 1);
  });

  test("attributed loop 0 recorded 5: partial note and price agree", () => {
    const L = layer({ islands: [isl(MAIN, { loop_index: 0, wall_gap_mm: 5 })] });
    expect(estFinish(L, em635, st, [])).toBeCloseTo(25.172, 3);
    const f = finishes(L).get("EM6.35")!;
    expect(f.sec).toBeCloseTo(25.2, 1);
    expect(f.note).toContain("clips loop 1 of 2");
  });

  test("notch provenance: parent gap 24.5, recorded 20 — nothing clips", () => {
    const rings = [ring([20, 20, 100, 80]), ring([140, 20, 200, 80])];
    for (const extra of [{ wall_gap_mm: 20 }, { loop_index: 0, wall_gap_mm: 20 }]) {
      expect(estFinish(layer({ rings, islands: [isl(MAIN, extra)] }), em635, st, []))
        .toBeCloseTo(43.867, 3);
    }
  });

  test("child gap wide (9.5), parent gap 4.5, recorded 20 attributed: parent subtracts", () => {
    const wide = { ...CHILD, bbox_mm: [30, 25, 85, 75] as B };
    expect(estFinish(layer({
      children: [wide],
      islands: [isl(MAIN, { loop_index: 0, wall_gap_mm: 20 })],
    }), em635, st, [])).toBeCloseTo(25.172, 3);
    // Unattributed sole-island form clamps (chunk51);
    // attributed consistent-child form stands full.
    expect(estFinish(layer({ children: [wide] }), em635, st, []))
      .toBeCloseTo(25.172, 3);
    expect(estFinish(layer({
      children: [wide],
      islands: [isl(MAIN, { loop_index: 0, wall_gap_mm: 9 })],
    }), em635, st, [])).toBeCloseTo(43.867, 3);
  });

  test("ambiguous child host: recorded 20 fits neither, 10 fits only the big child", () => {
    const big = {
      bbox_mm: [25, 22, 90, 78] as B, perimeter_mm: 260, shrink: 6.283,
      start_mm: [90, 50] as [number, number],
    };
    // 20 refutes both children: clamp composes
    // (60.834 - 18.694 loop/island clip = 42.140).
    // 10 fits the big child (side gap 14.5): full stands.
    expect(estFinish(layer({
      children: [CHILD, big],
      islands: [isl(MAIN, { wall_gap_mm: 20 })],
    }), em635, st, [])).toBeCloseTo(42.140, 3);
    expect(estFinish(layer({
      children: [CHILD, big],
      islands: [isl(MAIN, { wall_gap_mm: 10 })],
    }), em635, st, [])).toBeCloseTo(60.834, 3);
  });

  test("mixed bogus + consistent children: only the consistent child subtracts", () => {
    const child1 = {
      bbox_mm: [150, 25, 200, 75] as B, perimeter_mm: 200, shrink: 6.283,
      start_mm: [200, 50] as [number, number],
    };
    expect(estFinish(layer({
      children: [CHILD, child1],
      islands: [
        isl(MAIN, { wall_gap_mm: 20 }),
        isl([175.5, 40, 195.5, 60], { wall_gap_mm: 4.5 }),
      ],
    }), em635, st, [])).toBeCloseTo(43.867, 3);
    // Both consistent: both subtract, as today.
    expect(estFinish(layer({
      children: [CHILD, child1],
      islands: [
        isl(MAIN, { wall_gap_mm: 4.5 }),
        isl([175.5, 40, 195.5, 60], { wall_gap_mm: 4.5 }),
      ],
    }), em635, st, [])).toBeCloseTo(24.406, 3);
  });

  test("mixed bogus child + attributed wide loop: full price", () => {
    expect(estFinish(layer({
      islands: [
        isl(MAIN, { wall_gap_mm: 20 }),
        isl([160, 40, 180, 60], { loop_index: 1, wall_gap_mm: 20 }),
      ],
    }), em635, st, [])).toBeCloseTo(50.358, 3);
  });

  test("single loop unattributed recorded 20: parent clips, child stands", () => {
    const single = (extra: object) => layer({
      loops: 1, rings: [ring([20, 20, 80, 80])], merged: [20, 20, 80, 80],
      islands: [isl(MAIN, extra)],
      est: { perimeter_mm: 188.496, shrink: 6.283 },
    });
    expect(estFinish(single({ wall_gap_mm: 20 }), em635, st, []))
      .toBeCloseTo(12.969, 3);
    expect(estFinish(single({ loop_index: 0, wall_gap_mm: 20 }), em635, st, []))
      .toBeCloseTo(12.969, 3);
    expect(estFinish(single({ wall_gap_mm: 4.5 }), em635, st, []))
      .toBeCloseTo(12.203, 3);
    expect(finishes(single({ wall_gap_mm: 20 })).has("EM6.35")).toBe(false);
  });

  test("hairline child gap and boundary child gaps stand", () => {
    expect(estFinish(layer({
      minWidth: 60,
      islands: [isl([59.995, 40, 79.995, 60], { wall_gap_mm: 20 })],
    }), em635, st, [])).toBeCloseTo(43.867, 3);
    // Child gap 6.30 clips EM6.35 only when consistent;
    // recorded 20 refutes the child, sole-island clamp.
    expect(estFinish(layer({ islands: [isl([53.7, 40, 73.7, 60], { wall_gap_mm: 20 })] }),
      em635, st, [])).toBeCloseTo(25.172, 3);
    expect(estFinish(layer({ islands: [isl([53.7, 40, 73.7, 60], { wall_gap_mm: 6.3 })] }),
      em635, st, [])).toBeCloseTo(24.406, 3);
    expect(estFinish(layer({ islands: [isl([53.66, 40, 73.66, 60], { wall_gap_mm: 20 })] }),
      em635, st, [])).toBeCloseTo(43.867, 3);
  });

  test("bull fillet recorded 20: clamp price, bull finish admitted at clamp", () => {
    const L = layer({ fillet: 2 });
    expect(estFinish(L, em635, st, [])).toBeCloseTo(25.172, 3);
    expect(finishes(L).get("BR6.35R2.00")!.sec).toBeCloseTo(25.2, 1);
  });

  test("step sibling: bogus-wide has no subtraction to guard; consistent guard stands", () => {
    const sib = {
      layer: "POCKET_D12.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 12, floor_z: -4,
      est: { bbox_mm: [80, 20, 140, 80] as B },
    } as PlanInputLayer;
    expect(estFinish(layer(), em635, st, [sib])).toBeCloseTo(43.867, 3);
    expect(estFinish(layer(), em635, st, [])).toBeCloseTo(25.172, 3);
    const consistent = layer({ islands: [isl(MAIN, { wall_gap_mm: 4.5 })] });
    expect(estFinish(consistent, em635, st, [sib])).toBeCloseTo(43.867, 3);
    expect(estFinish(consistent, em635, st, [])).toBeCloseTo(24.406, 3);
  });

  test("cross-shift: repeated pricing carries no state", () => {
    const bogus = layer();
    const consistent = layer({ islands: [isl(MAIN, { wall_gap_mm: 4.5 })] });
    expect(estFinish(bogus, em635, st, [])).toBeCloseTo(25.172, 3);
    expect(estFinish(consistent, em635, st, [])).toBeCloseTo(24.406, 3);
    expect(estFinish(consistent, em635, st)).toBeCloseTo(43.867, 3);
    expect(estFinish(consistent, em635, st, [])).toBeCloseTo(24.406, 3);
    expect(estFinish(bogus, em635, st, [])).toBeCloseTo(25.172, 3);
    expect(finishes(bogus).get("EM6.35")!.sec)
      .toBeCloseTo(finishes(bogus).get("EM6.35")!.sec, 9);
  });
});

// Generator hostile: L-notch multi-loop form flies every
// contour (81 moves, no skip); the recorded 27 is the gap
// to the parent wall, the child bbox gap is 2.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426childboguswide");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function fly(ents: string, layers: PlanInputLayer[]) {
  const dir = mkdtempSync(join(SCRATCH, "fly-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: "fly", config_snapshot: {}, z_top: 8,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 320, y: 200, thickness: 8 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D8.00",
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[]; skipped: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  return env.toolpaths!.operations[0]!;
}

const poly = (pts: number[][]) =>
  `  0\nLWPOLYLINE\n  8\nPOCKET_D8.00\n 90\n${pts.length}\n 70\n1\n` +
  pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
const rect = (b: B) =>
  poly([[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]);
const ell = (o: number) =>
  poly([[o, o], [140 - o, o], [140 - o, 70], [70, 70], [70, 140 - o], [o, 140 - o], [o, o]]);

describe("generator hostile: notch island flies with the child", () => {
  test("multi-loop L notch recorded 27: 81 moves, no skip, full price", () => {
    const notchIsl = (perim: number, bbox: B, extra: object) => ({
      perim_mm: perim, bbox_mm: bbox,
      start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
      outward_mm: [1, 0] as [number, number], ...extra,
    });
    for (const extra of [{ loop_index: 0, wall_gap_mm: 27 }, { wall_gap_mm: 27 }]) {
      const L: PlanInputLayer = {
        layer: "POCKET_D8.00", operation: "pocket", part: "P01",
        start_depth: 0, cut_depth: 8, floor_z: 0,
        est: {
          perimeter_mm: 640, depth_mm: 8, loop_count: 2, shrink: 16,
          bbox_mm: [20, 20, 200, 120] as B,
          loop_rings: [
            { perim_mm: 400, shrink: 8, notches: [], collapse_mm: 50, bbox_mm: [20, 20, 120, 120] as B },
            { perim_mm: 240, shrink: 8, notches: [], collapse_mm: 30, bbox_mm: [140, 20, 200, 80] as B },
          ],
          island_count: 2,
          islands: [
            notchIsl(280, [35, 35, 105, 105], { loop_index: 0, wall_gap_mm: 15 }),
            notchIsl(32, [85, 85, 93, 93], extra),
          ],
          child_outers: [{
            bbox_mm: [45, 45, 95, 95] as B, perimeter_mm: 200, shrink: 8,
            start_mm: [95, 45] as [number, number],
          }],
        },
      };
      const op = fly(
        rect([20, 20, 120, 120]) + ell(35) + ell(45) +
        rect([85, 85, 93, 93]) + rect([140, 20, 200, 80]),
        [L],
      );
      expect(op.moves.length).toBe(81);
      expect(op.skipped).toEqual([]);
      expect(estFinish(L, em635, st, [])).toBeCloseTo(79.218, 3);
    }
  });

  test("genuine child clip, hand-overstated recorded 20: over-price bound", () => {
    // Child island gap 5 clips the child (30 moves, skip);
    // consistent/absent records price the flown 46.896. A
    // hand-overstated 20 is indistinguishable from parent
    // provenance, so it prices full — over, never under.
    const genuine = (extra: object): PlanInputLayer => ({
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8, floor_z: 0,
      est: {
        perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
        bbox_mm: [20, 20, 120, 120] as B, island_count: 2,
        islands: [
          { perim_mm: 280, bbox_mm: [35, 35, 105, 105] as B,
            start_mm: [105, 70] as [number, number], outward_mm: [1, 0] as [number, number] },
          { perim_mm: 60, bbox_mm: [80, 60, 90, 80] as B,
            start_mm: [90, 70] as [number, number], outward_mm: [1, 0] as [number, number],
            ...extra },
        ],
        child_outers: [{
          bbox_mm: [45, 45, 95, 95] as B, perimeter_mm: 200, shrink: 8,
          start_mm: [95, 70] as [number, number],
        }],
      },
    });
    const ents = rect([20, 20, 120, 120]) + rect([35, 35, 105, 105]) +
      rect([45, 45, 95, 95]) + rect([80, 60, 90, 80]);
    const op = fly(ents, [genuine({ wall_gap_mm: 20 })]);
    expect(op.moves.length).toBe(30);
    expect(op.skipped.map((s) => s.reason)).toEqual(["finish_clipped_by_island"]);
    expect(estFinish(genuine({ wall_gap_mm: 5 }), em635, st, [])).toBeCloseTo(46.896, 3);
    expect(estFinish(genuine({}), em635, st, [])).toBeCloseTo(46.896, 3);
    expect(estFinish(genuine({ wall_gap_mm: 20 }), em635, st, [])).toBeCloseTo(65.806, 3);
  });
});
