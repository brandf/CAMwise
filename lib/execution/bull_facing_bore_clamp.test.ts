// v426bullfacingclamp (bullstepdown §4.1): DECISION PIN —
// facing and bore deliberately do NOT clamp a bull-nose
// stepdown up to the corner radius, unlike pocket/profile
// (toolEffectiveStepdownMm). This file pins that decision
// against a future blanket clamp; it passes on the base it
// was written on (a decision pin, not a RED test).
//
// Why pocket/profile clamp and facing/bore do not:
// the pocket/profile clamp exists so no torus ridge survives
// below the FINISH pass's reach — the finish is a separate
// planar revolution at the floor with a different wall
// offset (allowance), so an intermediate rough level's ridge
// can stand where the finish cannot clear it. Facing and
// bore have no such separate finish geometry:
//
// - Facing: buildFacing's XY (contour + raster) is
//   Z-independent and zLevels always lands the last level
//   exactly on zBot (the part top). The final level is
//   therefore a planar pass at zBot over the identical XY
//   as every intermediate level, so the cut envelope is
//   the final level's envelope whatever the stepdown:
//   intermediate levels remove a subset of what the final
//   level removes. The torus rim a bull-nose leaves at the
//   outline (heightAt(R) = rc above zBot at the edge,
//   tapering to 0 at R - rc from the contour path) is set
//   by the final level alone — clamping the stepdown to
//   >= rc changes the level COUNT, never the rim. Measured
//   below: sd 0.5 flies 6 levels, sd 2 (= rc) flies 2, XY
//   identical at every level and final-level XY identical
//   between the two.
// - Bore: the helix descends continuously and ends with a
//   flat circular pass at zBot. A wall point at height z
//   is cleared once the tip reaches z - rc (tool radius
//   there is R); every z >= zBot + rc is reached whatever
//   the pitch, and the zBot..zBot+rc band is the bottom
//   pass's fillet, again pitch-independent. Clamping the
//   pitch UP to rc only coarsens the helix (fewer, deeper
//   revolutions) — measured below: 14 revs at pitch 0.5
//   vs 4 revs at pitch 2 for a 7 mm bore, same bottom.
//
// Clamping either would override the configured stepdown
// (the axial-engagement limit the user set) by up to
// rc/stepdown for zero geometry benefit; the time saving
// (estFacing 91.286 -> 31.899 s, estBore 9.618 -> 3.710 s
// on the synthetics below) is available honestly by
// configuring a larger stepdown. The estimators mirror the
// generators: estFacing/estBore price raw stepdown
// (bull_stepdown_est controls), estPocket/estProfile price
// the effective stepdown. A blanket clamp on either side
// alone manufactures the divergence bullstepdown removed.
//
// Reachability census (battery §0, Dec 10, 2026, base
// 919b377): the planner never assigns a bull-nose to
// facing or bore — facing/bore tools come only from the
// enumerated flat-endmill sets, and makeBullNosePlanTool
// is called only for the pocket floor-fillet finish (not
// in the enumerated sets). Five-job replan: 18 candidate
// plans, 0 bull-nose layers, 67 bore layers all endmill,
// no facing operation in any candidate. The raw-stepdown
// path is live only for stored/hand-edited plans naming a
// bull-nose on a facing/bore layer — pinned synthetically
// below, hostile corners included.
//
// Run: bun test lib/execution/bull_facing_bore_clamp.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { toolpathsEnvelope, toolProfile } from "./toolpaths.ts";
import {
  estBore,
  estPocket,
  makeBullNosePlanTool,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "../pipeline/toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});

type Move = { t: string; x: number; y: number; z: number };
type Op = {
  operation: string;
  z_mm: number | null;
  moves: Move[];
  skipped: { reason: string }[];
};

function bullTool(stepdown: number, over: Record<string, unknown> = {}) {
  return {
    id: "BR6.35R2.00", kind: "bull-nose", dia_mm: 6.35,
    corner_radius_mm: 2, feed_mm_s: 30, plunge_mm_s: 10,
    spindle_rpm: 20000, stepdown_mm: stepdown, stepover_mm: 2.54,
    ...over,
  };
}

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

function makeJob(
  dxfEntities: string,
  layers: Record<string, unknown>[],
  planLayers: Record<string, unknown>[],
  tool: Record<string, unknown>,
  zTop: number,
  thickness: number,
): string {
  // Scratch under the worktree, never /tmp (Dec 9 ENOSPC rule).
  const dir = mkdtempSync(join(process.cwd(), ".bull-clamp-synth-"));
  SYNTH_DIRS.push(dir);
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${dxfEntities}  0\nENDSEC\n  0\nEOF\n`,
  );
  writeFileSync(
    join(dir, "job.json"),
    JSON.stringify({
      job_version: 2, job_id: "bull-clamp-synthetic", z_top: zTop,
      parts: null, material: { thickness },
      suggested_material: { x: 100, y: 100, thickness },
      layers,
      tool_plan: {
        chosen: "A",
        plans: [{ id: "A", tools: [tool], layers: planLayers }],
      },
      cut_order: ["drill", "pocket", "profile"],
    }),
  );
  return dir;
}

const SQUARE: [number, number][] = [[0, 0], [40, 0], [40, 40], [0, 40]];

// 40x40 facing, part top z=2 in 5 mm stock: depth 3.
function facingOps(tool: Record<string, unknown>): Op[] {
  const dir = makeJob(
    lwpolyline("FACING", SQUARE),
    [{ layer: "FACING", operation: "facing", start_depth: 0, cut_depth: 3,
       floor_z: 2, est: { depth_mm: 3, area_mm2: 1600, min_width_mm: 40, perimeter_mm: 160 } }],
    [{ operation: "facing", kind: "endmill", layer: "FACING",
       tool_id: tool.id as string, allowance_mm: 0, tabs: null }],
    tool, 2, 5,
  );
  const out = toolpathsEnvelope(dir) as unknown as {
    ok: boolean; error?: string; toolpaths?: { operations: Op[] };
  };
  expect(out.ok).toBe(true);
  return out.toolpaths!.operations.filter((o) => o.operation === "facing");
}

// D12 bore, 7 mm deep, centre (20,20).
function boreOps(tool: Record<string, unknown>): Op[] {
  const dir = makeJob(
    "  0\nCIRCLE\n  8\nDRILL_D12.00\n 10\n20\n 20\n20\n 40\n6\n",
    [{ layer: "DRILL_D12.00", operation: "drill", start_depth: 0, cut_depth: 7,
       diameter: 12, centres: [[20, 20]],
       est: { depth_mm: 7, hole_dia_mm: 12, hole_count: 1 } }],
    [{ operation: "drill", kind: "bore", layer: "DRILL_D12.00",
       tool_id: tool.id as string, allowance_mm: 0, tabs: null }],
    tool, 7, 7,
  );
  const out = toolpathsEnvelope(dir) as unknown as {
    ok: boolean; error?: string; toolpaths?: { operations: Op[] };
  };
  expect(out.ok).toBe(true);
  return out.toolpaths!.operations.filter((o) => o.operation === "bore");
}

const xyOf = (o: Op) => o.moves.map((m) => `${m.t}:${m.x},${m.y}`).join("|");

describe("facing bull-nose stepdown: raw, decision-pinned (v426bullfacingclamp)", () => {
  test("stored bull-nose facing flies raw stepdown levels (6 at 0.5, not 2 clamped)", () => {
    const ops = facingOps(bullTool(0.5));
    expect(ops.map((o) => o.z_mm)).toEqual([4.5, 4, 3.5, 3, 2.5, 2]);
  });

  test("envelope invariance: clamped stepdown changes count only, final XY identical", () => {
    const raw = facingOps(bullTool(0.5));
    const clamped = facingOps(bullTool(2));
    expect(clamped.map((o) => o.z_mm)).toEqual([3, 2]);
    // XY is Z-independent: every level of both flies the same XY,
    // so the final planar pass at zBot sets the envelope either way.
    for (const o of [...raw, ...clamped]) expect(xyOf(o)).toBe(xyOf(raw[0]!));
    expect(raw[raw.length - 1]!.z_mm).toBe(2);
    expect(clamped[clamped.length - 1]!.z_mm).toBe(2);
  });

  test("torus rim is final-level geometry: heightAt(R) = rc, flat to R - rc", () => {
    const prof = toolProfile(bullTool(0.5) as never);
    expect(prof.kind).toBe("bull-nose");
    expect(prof.heightAt(1.175)).toBe(0); // R - rc: flat disc edge
    expect(prof.heightAt(3.175)).toBeCloseTo(2, 9); // R: rim height = rc
    expect(prof.heightAt(2.5)).toBeCloseTo(0.5018761733421366, 12);
  });

  test("hostile: rc == R (ball-normalised) and rc == 0 (flat) facing also fly raw", () => {
    expect(facingOps(bullTool(0.5, { corner_radius_mm: 3.175 })).length).toBe(6);
    expect(facingOps(bullTool(0.5, { corner_radius_mm: 0 })).length).toBe(6);
  });

  test("degenerate: stepdown above rc is a no-op either way (1 level at depth 3, sd 3)", () => {
    expect(facingOps(bullTool(3)).map((o) => o.z_mm)).toEqual([2]);
  });
});

describe("bore bull-nose pitch: raw, decision-pinned (v426bullfacingclamp)", () => {
  test("stored bull-nose bore helices at raw pitch (14 revs at 0.5, not 4 clamped)", () => {
    const ops = boreOps(bullTool(0.5));
    expect(ops.length).toBe(1);
    const arcs = ops[0]!.moves.filter((m) => m.t === "arc");
    // 28 helix half-arcs (14 revs x 2) + 2 bottom-pass arcs.
    expect(arcs.length).toBe(30);
    expect(arcs[arcs.length - 1]!.z).toBe(0);
    expect(arcs[arcs.length - 2]!.z).toBe(0);
  });

  test("clamped pitch only coarsens: 4 revs, same bottom pass at zBot", () => {
    const arcs = boreOps(bullTool(2))[0]!.moves.filter((m) => m.t === "arc");
    expect(arcs.length).toBe(10); // 8 helix half-arcs + 2 bottom
    expect(arcs[arcs.length - 1]!.z).toBe(0);
  });

  test("hostile: rc == R bore also flies raw pitch", () => {
    const arcs = boreOps(bullTool(0.5, { corner_radius_mm: 3.175 }))[0]!
      .moves.filter((m) => m.t === "arc");
    expect(arcs.length).toBe(30);
  });
});

const CFG: ToolplanConfig = {
  feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
  max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
  spindle_rpm: 20000, standard_endmills_in: [0.25],
  standard_endmills_mm: [], stepdown_mm: 0.5, stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
};

describe("estimators mirror the raw facing/bore generators (v426bullfacingclamp)", () => {
  const st = toolplanSettings(CFG);
  st._part_z_top = {};
  const bull = makeBullNosePlanTool(6.35, 2, st); // stepdown 0.5 < rc 2
  const flatRaw = makeEndmill(6.35, st);
  const flatEff = makeEndmill(6.35, toolplanSettings({ ...CFG, stepdown_mm: 2 }));

  test("estFacing prices raw (91.286 s), not the clamped price (31.899 s)", () => {
    const L: PlanInputLayer = {
      layer: "X", part: "P", operation: "facing", start_depth: 0, cut_depth: 3,
      est: { area_mm2: 597.917, perimeter_mm: 100, min_width_mm: 20, depth_mm: 3,
             bbox_mm: [550.25, 26.35, 580.25, 46.35], loop_count: 1, contour_sharp: 8 },
    };
    expect(estPocket(L, bull, st)).toBeCloseTo(91.285643, 6);
    expect(estPocket(L, bull, st)).toBeCloseTo(estPocket(L, flatRaw, st), 9);
    expect(estPocket(L, flatEff, st)).toBeCloseTo(31.898548, 6);
  });

  test("estBore prices raw pitch (9.618 s), not the clamped price (3.710 s)", () => {
    const L: PlanInputLayer = {
      layer: "X", part: "P", operation: "bore", start_depth: 0, cut_depth: 7,
      centres: [[0, 0]], diameter: 12,
      est: { depth_mm: 7, hole_dia_mm: 12, hole_count: 1 },
    };
    expect(estBore(L, bull, st)).toBeCloseTo(9.618285, 6);
    expect(estBore(L, bull, st)).toBeCloseTo(estBore(L, flatRaw, st), 9);
    expect(estBore(L, flatEff, st)).toBeCloseTo(3.709808, 6);
  });
});
