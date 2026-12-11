// Multi-channel corner form (v426stepcornerchannel,
// stepedgerescueplan §4.5/§5.2 carried residual): an island
// with TWO bbox side gaps under dia - 0.01 (east 4.5 +
// south 5.5/6.0 at EM6.35) clips on the unproven side while
// a sibling step edge rescues the proving channel.
//
// Census §0 on base 22204d8 (probes ~/workspace/tmp-scratch/
// v426stepcornerchannel/probe{,2}.ts; host rect [20,20,80,80],
// island [55.5,25.5,75.5,45.5], recorded gap 4.5 east face
// [80,80,80,20], deeper east sibling [80,20,140,80], deeper
// south sibling [20,-40,80,20]):
//   planner: EM6.35 finishVariant and BR6.35R2.00 bull-nose
//     already REFUSED on the corner (islandStepRescue's
//     other-gap guard); only the legit BR4.76/EM4.76 rescue
//     stands (south 5.5 clears 4.76). East+south siblings
//     together still refuse 6.35. Single-channel control
//     (south clear 10) admits EM6.35/BR6.35 rescued.
//   generator EM6.35: corner east-only / south-only /
//     east+south / south-gap-6.0-east all fly 0 +
//     finish_clipped_by_island; single-channel east flies
//     34; both-sibling gaps 6/6 fly 38 (corner transition
//     decides at smaller gaps — both-sibling must price).
//   estFinish EM6.35: corner prices 22.734 whenever ANY
//     qualifying sibling is present (east, south, or both)
//     and 0 with none — the step guard is per-island, not
//     per-channel, so the east sibling guards the south
//     channel it cannot rescue. That phantom is this slice.
// The inferred/attributed pair-proof admission forms
// (stepedgerescueplan/sharedsteprecord) are not in this
// tree; at stack their pair proof needs the same
// every-sub-dia-channel guard the planner rescue already
// carries here. A naive bbox-side guard would over-refuse
// legit reentrant-face forms (host bbox edge attained
// elsewhere, step face inside, second bbox side not a
// channel), so the estimator proof is face-vs-side: only a
// host that provably fills its bbox as a rectangle proves
// every bbox side is a real wall/channel; a non-rect host
// prices as today.
//
// Run: bun test lib/pipeline/est_finish_corner_channel.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  planTools,
  toolplanSettings,
  estFinish,
  makeEndmill,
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
  standard_endmills_in: [0.375, 0.25, 0.1875],
  standard_endmills_mm: [],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
const tool = (dia: number) => makeEndmill(dia, st);

type Bbox = [number, number, number, number];
function host(opts: {
  fillet?: number | null;
  gap?: number;
  island?: Bbox;
  face?: Bbox | null;
  area?: number;
  perim?: number;
  loopIndex?: boolean;
} = {}): PlanInputLayer {
  const isl = opts.island ?? [55.5, 25.5, 75.5, 45.5];
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: opts.area ?? 3600, min_width_mm: 60,
      perimeter_mm: opts.perim ?? 240, corner_radius_mm: 0,
      floor_fillet_radius_mm: opts.fillet ?? null,
      shrink: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80],
      loop_rings: [{ perim_mm: opts.perim ?? 240, shrink: 8, collapse_mm: 30, notches: [] }],
      island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: isl,
        start_mm: [isl[2], (isl[1] + isl[3]) / 2], outward_mm: [1, 0],
        wall_gap_mm: opts.gap ?? 4.5,
        ...(opts.face === null
          ? {}
          : { wall_gap_face_mm: opts.face ?? [80, 80, 80, 20] as Bbox }),
        ...(opts.loopIndex === false ? {} : { loop_index: 0 }),
      }],
    },
  };
}
function sibling(name: string, bbox: Bbox | null, opts: {
  op?: string; floor_z?: number; part?: string;
} = {}): PlanInputLayer {
  const op = opts.op ?? "pocket";
  return {
    layer: name, operation: op as PlanInputLayer["operation"],
    part: opts.part ?? "P01",
    start_depth: 0, cut_depth: 8, floor_z: opts.floor_z ?? 0,
    est: bbox ? {
      bbox_mm: bbox, loop_count: 1, depth_mm: 8,
      area_mm2: (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]),
      perimeter_mm: 2 * ((bbox[2] - bbox[0]) + (bbox[3] - bbox[1])),
      min_width_mm: Math.min(bbox[2] - bbox[0], bbox[3] - bbox[1]),
      corner_radius_mm: 0, shrink: 8,
      loop_rings: [{
        perim_mm: 2 * ((bbox[2] - bbox[0]) + (bbox[3] - bbox[1])),
        shrink: 8, collapse_mm: 30, notches: [],
      }],
    } : { depth_mm: 8 },
  };
}
const east = () => sibling("POCKET_D8.00", [80, 20, 140, 80]);
const south = () => sibling("POCKET_D12.00", [20, -40, 80, 20]);
const est = (layers: PlanInputLayer[], dia = 6.35) =>
  estFinish(layers[0]!, tool(dia), st, layers.slice(1));

describe("estFinish: unrescued second channel proves the clip", () => {
  test("corner east-only sibling: est 0 (south channel clips)", () => {
    expect(est([host(), east()])).toBe(0);
  });
  test("corner south-only sibling: est 0 (east channel clips)", () => {
    expect(est([host(), south()])).toBe(0);
  });
  test("corner south gap 6.0 east-only: est 0", () => {
    expect(est([host({ island: [55.5, 26, 75.5, 46] }), east()])).toBe(0);
  });
  test("corner profile east sibling: est 0", () => {
    expect(est([host(), sibling("PROFILE_THRU", [80, 20, 140, 80], { op: "profile" })])).toBe(0);
  });
  test("corner no face / NaN face / unattributed: est 0 (rect side proof)", () => {
    expect(est([host({ face: null }), east()])).toBe(0);
    expect(est([host({ face: [Number.NaN, 20, 80, 80] }), east()])).toBe(0);
    expect(est([host({ loopIndex: false }), east()])).toBe(0);
  });
  test("single east channel, south sibling only, no face: est 0", () => {
    expect(est([
      host({ face: null, island: [55.5, 30, 75.5, 50] }), south(),
    ])).toBe(0);
  });
  test("cross-shift: stored corner record re-priced, planner agrees", () => {
    // Same record carried across runs: est zero at EM6.35 on
    // repeat pricing, priced at EM4.76 (south clears, east
    // rescued), and the planner admits no 6.35 finish.
    const layers = [host({ fillet: 2 }), east()];
    expect(est(layers)).toBe(0);
    expect(est(layers)).toBe(0);
    expect(est(layers, 4.76)).toBeCloseTo(28.600, 3);
    const { plans, error } = planTools(layers, st, 140, { P01: 8 });
    expect(error).toBeNull();
    const fin = plans.flatMap((p) => p.layers.filter(
      (l) => l.kind === "finish" && l.layer === "POCKET_D4.00"));
    expect(fin.some((l) => l.tool_id === "BR6.35R2.00")).toBe(false);
    expect(fin.some((l) => l.tool_id === "BR4.76R2.00")).toBe(true);
  });
});

describe("estFinish: corner forms that must still price", () => {
  test("both siblings: priced (gaps 6/6 both-sibling flies 38)", () => {
    expect(est([host(), east(), south()])).toBeCloseTo(22.734, 3);
    expect(est([
      host({ gap: 6, island: [54, 26, 74, 46] }), east(), south(),
    ])).toBeCloseTo(22.734, 3);
  });
  test("partial south share / profile south: priced", () => {
    expect(est([host(), east(), sibling("POCKET_D12.00", [50, -40, 80, 20])]))
      .toBeCloseTo(22.734, 3);
    expect(est([host(), east(), sibling("PROFILE_THRU", [20, -40, 80, 20], { op: "profile" })]))
      .toBeCloseTo(22.734, 3);
  });
  test("single-channel east rescue: priced, byte-identical", () => {
    expect(est([host({ island: [55.5, 30, 75.5, 50] }), east()]))
      .toBeCloseTo(22.734, 3);
  });
  test("non-rect host (bbox edge may be attained elsewhere): priced", () => {
    // Reentrant-face legit forms live here: the second bbox
    // side may not be a channel at all, so no side proof.
    expect(est([host({ area: 3000, perim: 260 }), east()]))
      .toBeCloseTo(24.067, 3);
    expect(est([host({ area: Number.NaN }), east()])).toBeGreaterThan(0);
    expect(est([host({ area: 1e9 }), east()])).toBeGreaterThan(0);
  });
  test("annular containing / no-bbox / unknown siblings: priced", () => {
    expect(est([host(), sibling("POCKET_D12.00", [-10, -10, 90, 90])]))
      .toBeCloseTo(22.734, 3);
    expect(est([host(), east(), sibling("THROUGH_CUT", null, { op: "profile" })]))
      .toBeCloseTo(22.734, 3);
    expect(estFinish(host(), tool(6.35), st, undefined)).toBeCloseTo(22.734, 3);
  });
  test("shallower / other-part south sibling does not guard: est 0", () => {
    expect(est([host(), east(), sibling("POCKET_D12.00", [20, -40, 80, 20], { floor_z: 6 })]))
      .toBe(0);
    expect(est([host(), east(), sibling("POCKET_D12.00", [20, -40, 80, 20], { part: "P02" })]))
      .toBe(0);
  });
  test("outline profile + east sibling: est 0 (outline cannot rescue)", () => {
    expect(est([
      host(), east(),
      sibling("PROFILE_THRU", [-10, -10, 90, 90], { op: "profile" }),
    ])).toBe(0);
  });
  test("south gap at dia - 0.01 boundary: priced; just under: est 0", () => {
    expect(est([host({ island: [55.5, 26.34, 75.5, 46.34] }), east()])).toBe(0);
    expect(est([host({ island: [55.5, 26.35, 75.5, 46.35] }), east()]))
      .toBeCloseTo(22.734, 3);
  });
});

describe("planner: corner admission already refuses 6.35", () => {
  const finishes = (layers: PlanInputLayer[]) => {
    const { plans, error } = planTools(layers, st, 140, { P01: 8 });
    expect(error).toBeNull();
    return plans.flatMap((p) => p.layers
      .filter((l) => l.kind === "finish" && l.layer === "POCKET_D4.00")
      .map((l) => l.tool_id));
  };
  test("bull-nose + finishVariant: no 6.35, legit 4.76 rescue stands", () => {
    expect(finishes([host({ fillet: 2 }), east()])).not.toContain("BR6.35R2.00");
    expect(finishes([host({ fillet: 2 }), east(), south()])).not.toContain("BR6.35R2.00");
    expect(finishes([host(), east()])).not.toContain("EM6.35");
    expect(finishes([host(), east()])).toContain("EM4.76");
  });
  test("single-channel control admits EM6.35 rescued", () => {
    expect(finishes([host({ island: [55.5, 30, 75.5, 50] }), east()]))
      .toContain("EM6.35");
  });
});

// Generator pins: admission/price track the flown ring.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426stepcornerchannel-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
type Pt = [number, number];
const poly = (layer: string, pts: Pt[]) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
  pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
const rect = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
  poly(layer, [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]);
function fly(name: string, ents: string, layers: PlanInputLayer[]) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 8,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 8 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D4.00",
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: (op.skipped ?? []).map((s) => s.reason),
    estS: est(layers),
  };
}
const H = rect("POCKET_D4.00", 20, 20, 80, 80);
const isl = rect("POCKET_D4.00", 55.5, 25.5, 75.5, 45.5);
describe("generator: corner clips, single/both-6-6 fly", () => {
  test("east-only / south-only / both at 4.5+5.5: flies 0 clipped", () => {
    const e = fly("east", H + isl + rect("POCKET_D8.00", 80, 20, 140, 80),
      [host(), east()]);
    expect(e.moves).toBe(0);
    expect(e.skipped).toContain("finish_clipped_by_island");
    expect(e.estS).toBe(0);
    expect(fly("south", H + isl + rect("POCKET_D12.00", 20, -40, 80, 20),
      [host(), south()]).moves).toBe(0);
    expect(fly("both", H + isl + rect("POCKET_D8.00", 80, 20, 140, 80) +
      rect("POCKET_D12.00", 20, -40, 80, 20),
      [host(), east(), south()]).moves).toBe(0);
  });
  test("single-channel east flies 34; both-sibling 6/6 flies 38", () => {
    const single = fly("single",
      H + rect("POCKET_D4.00", 55.5, 30, 75.5, 50) +
      rect("POCKET_D8.00", 80, 20, 140, 80),
      [host({ island: [55.5, 30, 75.5, 50] }), east()]);
    expect(single.moves).toBe(34);
    expect(single.estS).toBeCloseTo(22.734, 3);
    const both66 = fly("both66",
      H + rect("POCKET_D4.00", 54, 26, 74, 46) +
      rect("POCKET_D8.00", 80, 20, 140, 80) +
      rect("POCKET_D12.00", 20, -40, 80, 20),
      [host({ gap: 6, island: [54, 26, 74, 46] }), east(), south()]);
    expect(both66.moves).toBe(38);
    expect(both66.estS).toBeCloseTo(22.734, 3);
  });
});
