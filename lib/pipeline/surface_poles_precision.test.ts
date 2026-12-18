// V4.26 surfacepolesexact (finishsculptedexact residual):
// the finish layer's surface NURBS poles re-rounded to
// 3 dp at layout translation (stages.ts: pyRound(p.x+dx,3))
// while the surface bbox beside them shifts exact, and
// classify emission carries the kernel poles exact.
//
// Census (Dec 18, 2026, base 4a4772d6; battery log §0):
// emission is classify's finishFaces push (kernel
// surfaceData poles verbatim, no rounding) -> FINISH_
// SCULPTED layer surface: rec.surface. Copies: layout()
// is the ONLY pole rewrite (finish layers never merge/
// fold — pushed directly, unique names; mergeLayer-
// Estimate folds est only; descriptor sanitize touches
// est descriptors, never surface; asFinishSurface only
// validates shape and returns the stored record as-is).
// Consumers all read the recorded poles through the one
// evaluator: estFinishSurface and generator buildFinish
// share finishRasterToolpaths (pass count = ceil(across
// metric length / stepover)+1, direction = long metric
// side), sim_validate/sim_verify sample the same poles
// for the intended-floor map, classify's heightfield
// guard reads them pre-layout exact. The ball-nose fit
// gate reads surface.bbox (already exact), not poles.
// So a 3 dp pole record is self-consistent (estimator,
// generator and verifier agree) but off-design: the
// raster edge passes sit up to 0.0005 mm from the exact
// bbox/design edge, and the metric perturbation flips
// discrete choices at boundaries (measured §0: pass-
// count and direction flips; general-coordinate price
// delta otherwise sub-0.01 s). Stored five bench jobs
// carry 0 finish layers.
//
// Fix (M2): layout shifts poles exact (p.x+dx, p.y+dy),
// z/UV/normal unchanged — like the surface bbox beside
// them. Old 3 dp records price exactly as before: the
// record is the record; only the layout copy changes.
//
// Run: bun test lib/pipeline/surface_poles_precision.test.ts
import { describe, test, expect } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { layout } from "./stages.ts";
import {
  makeBallNosePlanTool,
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { finishRasterToolpaths } from "../geometry/nurbs.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ToolplanConfig } from "../model/index.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426surfacepolesexact-test");
mkdirSync(SCRATCH, { recursive: true });
const r3 = (v: number) => Math.round(v * 1000) / 1000;

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const SETTINGS = toolplanSettings(CFG);
const TOOL = makeBallNosePlanTool(6.35, SETTINGS);

function surface(
  w: number, h: number, x0: number, y0: number,
  mode: "exact" | "r3", dx = 0, dy = 0,
) {
  const P = (x: number, y: number, z: number) =>
    mode === "exact"
      ? { x: x + dx, y: y + dy, z }
      : { x: r3(x + dx), y: r3(y + dy), z };
  return {
    kind: "bspline" as const,
    nurbs: {
      degreeU: 1, degreeV: 1,
      poles: [
        [P(x0, y0, 5), P(x0, y0 + h, 5)],
        [P(x0 + w, y0, 5), P(x0 + w, y0 + h, 5)],
      ],
      knotsU: [0, 1], knotsV: [0, 1],
      multiplicitiesU: [2, 2], multiplicitiesV: [2, 2],
      periodicU: false, periodicV: false,
    },
    uv: [0, 1, 0, 1] as [number, number, number, number],
    bbox: [x0 + dx, y0 + dy, x0 + w + dx, y0 + h + dy] as [number, number, number, number],
    normal: { x: 0, y: 0, z: 1 },
    centerUv: [0.5, 0.5] as [number, number],
  };
}

function finishLayer(s: ReturnType<typeof surface>): PlanInputLayer {
  return {
    layer: "FINISH_SCULPTED_1",
    operation: "finish",
    start_depth: 0,
    cut_depth: 2,
    surface: s,
    est: {
      area_mm2: (s.bbox[2] - s.bbox[0]) * (s.bbox[3] - s.bbox[1]),
      depth_mm: 2,
      bbox_mm: [...s.bbox],
      loop_count: 1,
    },
  } as PlanInputLayer;
}

const price = (s: ReturnType<typeof surface>) =>
  planTools([finishLayer(s)], SETTINGS).plans[0]!.cutting_seconds;
const raster = (s: ReturnType<typeof surface>) => {
  const r = finishRasterToolpaths(s, 3.175, TOOL.stepover_mm);
  return `${r.direction}/${r.passes.length}`;
};

describe("surface NURBS poles precision (v426surfacepolesexact)", () => {
  test("boundary: 3 dp poles shrink the metric across a pass-count ceil", () => {
    // Stepover 0.504 (ball 6.35, scallop 0.01); across
    // span h=15.1204 > 30*0.504=15.12 prices 32 passes
    // exact (64.9 s). The 3 dp pole copy (y 0.0006->0.001,
    // 15.1210->15.121) spans exactly 15.120 and prices
    // 31 (62.9 s) — a whole pass silently dropped by the
    // record. (Other k land fp-above the ceil and agree;
    // the flip window is h within 0.001 above k*stepover
    // with the copy shrinking onto the boundary.)
    expect(TOOL.stepover_mm).toBe(0.504);
    const exact = surface(60.1234567, 15.1204, 0.1234567, 0.0006, "exact");
    const old = surface(60.1234567, 15.1204, 0.1234567, 0.0006, "r3");
    expect(raster(exact)).toBe("u/32");
    expect(raster(old)).toBe("u/31");
    expect(price(exact)).toBe(64.9);
    expect(price(old)).toBe(62.9);
    // Just below the boundary both records agree (no
    // invented pass from exactness).
    const belowE = surface(60.1234567, 15.1196, 0.1234567, 0.0006, "exact");
    const belowO = surface(60.1234567, 15.1196, 0.1234567, 0.0006, "r3");
    expect(raster(belowE)).toBe(raster(belowO));
  }, 60_000);

  test("near-square: 3 dp poles flip the raster direction", () => {
    const exact = surface(30.0004, 30.0006, 0.0004, 0.0006, "exact");
    const old = surface(30.0004, 30.0006, 0.0004, 0.0006, "r3");
    expect(raster(exact).startsWith("v/")).toBe(true);
    expect(raster(old).startsWith("u/")).toBe(true);
  }, 60_000);

  test("general coordinates: price delta is only the boundary flips", () => {
    // Away from a ceil/direction boundary the continuous
    // delta is tiny; the record seam matters exactly at
    // the discrete choices above.
    for (const [w, h] of [[60.1234567, 40.2345678], [20.9876543, 12.3456789]] as const) {
      const exact = surface(w, h, 0.1234567, 0.2345678, "exact", 14.8765433, 9.7654321);
      const old = surface(w, h, 0.1234567, 0.2345678, "r3", 14.8765433, 9.7654321);
      expect(raster(exact)).toBe(raster(old));
      expect(Math.abs(price(exact) - price(old))).toBeLessThan(0.05);
    }
  }, 60_000);

  test("layout shifts poles exact with the bbox; z/UV unchanged (cross-shift)", () => {
    const config = {
      clamp_margin_mm: 15, material: null, cut_direction: null, web_min_mm: 5,
      pin_clearance_mm: 3, pin_diameter_mm: 6, toolplan: CFG,
    } as never;
    const s = surface(30.1234567, 20.2345678, 0.1234567, 0.2345678, "exact");
    const job = {
      flags: [],
      parts: [{
        name: "P01", footprint_mm: [120, 80], z_top: 10,
        stock: {
          x_min: 0.1234567, y_min: 0.2345678,
          x_max: 120.1234567, y_max: 80.2345678, z_min: 0, z_max: 10,
        },
        holes: [],
      }],
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 10, segment_count: 8,
          est: {
            area_mm2: 9600, perimeter_mm: 400, min_width_mm: 80,
            bbox_mm: [0.1234567, 0.2345678, 120.1234567, 80.2345678],
          },
        },
        {
          layer: "P01__FINISH_SCULPTED_1", part: "P01", operation: "finish",
          start_depth: 0, cut_depth: 2, segment_count: 0,
          surface: structuredClone(s),
          est: {
            area_mm2: 30.1234567 * 20.2345678, depth_mm: 2,
            bbox_mm: [...s.bbox], loop_count: 1,
          },
        },
      ],
    } as never;
    const dir = jobDirFromPath(mkdtempSync(join(SCRATCH, "layout-")));
    const out = layout({ config, dir, kernel: null } as never, job, {});
    const fin = out.layers.find((l) => l.operation === "finish")!;
    const dx = fin.surface!.bbox[0] - s.bbox[0];
    const dy = fin.surface!.bbox[1] - s.bbox[1];
    // General placement shift (not 3 dp aligned), so the
    // exact pole record is distinguishable from the copy.
    expect(dx).not.toBe(r3(dx));
    expect(fin.surface!.nurbs.poles).toEqual(
      s.nurbs.poles.map((row) =>
        row.map((p) => ({ x: p.x + dx, y: p.y + dy, z: p.z })),
      ),
    );
    expect(fin.surface!.bbox).toEqual([
      s.bbox[0] + dx, s.bbox[1] + dy, s.bbox[2] + dx, s.bbox[3] + dy,
    ]);
    expect(fin.surface!.uv).toEqual(s.uv);
    // Cross-shift: the placed record prices as the exact
    // surface shifted by the same (dx, dy).
    const shifted = surface(30.1234567, 20.2345678, 0.1234567, 0.2345678, "exact", dx, dy);
    expect(price(fin.surface as never)).toBe(price(shifted));
  }, 60_000);

  test("old 3 dp stored record prices exactly as recorded", () => {
    const old = surface(60.1234567, 15.1204, 0.1234567, 0.0006, "r3");
    const again = structuredClone(old);
    expect(price(again)).toBe(price(old));
    expect(raster(again)).toBe("u/31");
  }, 60_000);
});
