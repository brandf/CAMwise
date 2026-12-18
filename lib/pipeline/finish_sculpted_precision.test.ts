// V4.26 finishsculptedexact (descriptorbbox3dp §4
// residual): finish-sculpted est area_mm2/bbox_mm stayed
// 3 dp at classify emission while the surface record
// beside them is exact, and layout() re-rounded both the
// est bbox and the surface bbox to 3 dp on translation.
//
// Census (Dec 17, 2026, base be5c5ef6; battery log §0):
// emission is classify's FINISH_SCULPTED push (area
// pyRound(rec.area,3), bbox pyRound per coordinate of the
// exact surface.bbox); copies are layout()'s est-bbox
// translateBboxMm (exact only for facing/profile/pocket)
// and surface bbox/poles re-round. Finish layers never
// merge/fold (pushed directly, unique names, never
// addLayer) and fixFacingLayers appends facing from the
// profile only — mergeLayerEstimate's area sum / bbox
// union already fold unrounded. Consumers: estFinishSurface
// and buildFinish price/fly the surface raster (est area/
// bbox unread — exact vs 3 dp est plans byte-identical on
// 20x12 / 61x40 / 7.4x30 patches and steep area x1.5/x3);
// the ball-nose fit gate reads surface.bbox narrow span
// (< dia + 1 refuses), exact at classify but 3 dp after
// layout; entryExit's centroid fallback reads est.bbox_mm
// (travel delta exact vs 3 dp <= 3.4e-4 mm, ~3e-6 s);
// sibling-bbox proofs qualify profile/pocket only;
// validate_job reads neither field; the descriptor guard's
// area<=bbox-area cross-check already falls back on the
// dome (3D surface area 2408.752 > footprint 2400.00002)
// with no price effect. Stored five bench jobs carry 0
// finish layers.
//
// The gate is material: layout's 3 dp surface-bbox copy
// admits a patch too narrow for the ball — narrow span
// 7.349501 (< 6.35 + 1) refuses exact, its layout-rounded
// span is 7.35 and plans (2495/10005 swept span/offset
// pairs flip the gate). Fix (M2): exact area/bbox at
// emission, exact est + surface bbox shift in layout
// (poles keep the 3 dp shift — separate surface record).
// Old 3 dp records price exactly as before: the fields
// are the record; only emission/copy change.
//
// Run: bun test lib/pipeline/finish_sculpted_precision.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { classifyStep, mergeLayerEstimate } from "./classify.ts";
import { layout } from "./stages.ts";
import {
  entryExit,
  makeBallNosePlanTool,
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ToolplanConfig } from "../model/index.ts";

const REPO = join(import.meta.dir, "..", "..") + "/";
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426finishsculptedexact-test");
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

function surface(w: number, h: number, x0 = 0.123456789, y0 = 0.234567891) {
  return {
    kind: "bspline" as const,
    nurbs: {
      degreeU: 1, degreeV: 1,
      poles: [
        [{ x: x0, y: y0, z: 5 }, { x: x0, y: y0 + h, z: 5 }],
        [{ x: x0 + w, y: y0, z: 5 }, { x: x0 + w, y: y0 + h, z: 5 }],
      ],
      knotsU: [0, 1], knotsV: [0, 1],
      multiplicitiesU: [2, 2], multiplicitiesV: [2, 2],
      periodicU: false, periodicV: false,
    },
    uv: [0, 1, 0, 1] as [number, number, number, number],
    bbox: [x0, y0, x0 + w, y0 + h] as [number, number, number, number],
    normal: { x: 0, y: 0, z: 1 },
    centerUv: [0.5, 0.5] as [number, number],
  };
}

function finishLayer(w: number, h: number, exactEst: boolean, areaScale = 1): PlanInputLayer {
  const s = surface(w, h);
  const f = exactEst ? (v: number) => v : r3;
  return {
    layer: "FINISH_SCULPTED_1",
    operation: "finish",
    start_depth: 0,
    cut_depth: 2,
    surface: s,
    est: {
      area_mm2: f(w * h * areaScale),
      depth_mm: 2,
      bbox_mm: s.bbox.map(f) as [number, number, number, number],
      loop_count: 1,
    },
  } as PlanInputLayer;
}

describe("finish-sculpted area/bbox precision (v426finishsculptedexact)", () => {
  test("est area/bbox precision does not move the price (surface raster prices)", () => {
    for (const [w, h] of [[20.1234567, 12.3456789], [60.9876543, 40.1234567]] as const) {
      const exact = planTools([finishLayer(w, h, true)], SETTINGS);
      const old = planTools([finishLayer(w, h, false)], SETTINGS);
      expect(exact.error).toBeNull();
      expect(old.plans[0]!.cutting_seconds).toBe(exact.plans[0]!.cutting_seconds);
      expect(old.plans[0]!.layers[0]!.seconds).toBe(exact.plans[0]!.layers[0]!.seconds);
    }
    // Steep surface: 3D area past the footprint (guard
    // fallback) prices the same exact or 3 dp.
    const steepExact = planTools([finishLayer(20.1234567, 12.3456789, true, 3)], SETTINGS);
    const steepOld = planTools([finishLayer(20.1234567, 12.3456789, false, 3)], SETTINGS);
    expect(steepOld.plans[0]!.cutting_seconds).toBe(steepExact.plans[0]!.cutting_seconds);
  }, 60_000);

  test("entryExit centroid reads the est bbox centre exact", () => {
    const L = finishLayer(20.1234567, 12.3456789, true);
    const ee = entryExit({
      operation: "finish", kind: "endmill", seconds: 1,
      allowance_mm: 0, overcut_mm_per_side: 0,
      tool: makeBallNosePlanTool(6.35, SETTINGS), _L: L,
    })!;
    const bb = L.est.bbox_mm!;
    expect(ee.entry).toEqual([(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2]);
  });

  test("merge fold sums area / unions bbox unrounded (copy seam)", () => {
    const e0: Record<string, unknown> = {
      area_mm2: 100.123456789, bbox_mm: [0.123456789, 0.234567891, 10.123456789, 10.234567891],
    };
    mergeLayerEstimate(e0 as never, {
      area_mm2: 50.987654321, bbox_mm: [5.345678912, -1.456789123, 20.345678912, 8.456789123],
    } as never);
    expect(e0.area_mm2).toBe(100.123456789 + 50.987654321);
    expect(e0.bbox_mm).toEqual([0.123456789, -1.456789123, 20.345678912, 10.234567891]);
  });

  test("layout shifts finish est + surface bbox exact; fit gate keeps refusing a too-narrow patch", () => {
    const config = {
      clamp_margin_mm: 15, material: null, cut_direction: null, web_min_mm: 5,
      pin_clearance_mm: 3, pin_diameter_mm: 6, toolplan: CFG,
    } as never;
    // Narrow span 7.349501 < ball 6.35 + 1: refused exact.
    // Layout's 3 dp copy made the span 7.35 and admitted it.
    const s = surface(30.1234567, 7.349501, 0.1234567, 0);
    const job = {
      flags: [],
      parts: [{
        name: "P01", footprint_mm: [120, 80], z_top: 10,
        stock: { x_min: 0, y_min: 0, x_max: 120, y_max: 80, z_min: 0, z_max: 10 }, holes: [],
      }],
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 10, segment_count: 8,
          est: {
            area_mm2: 9600, perimeter_mm: 400, min_width_mm: 80,
            bbox_mm: [0, 0, 120, 80],
          },
        },
        {
          layer: "P01__FINISH_SCULPTED_1", part: "P01", operation: "finish",
          start_depth: 0, cut_depth: 2, segment_count: 0, surface: s,
          est: {
            area_mm2: 30.1234567 * 7.349501, depth_mm: 2,
            bbox_mm: [...s.bbox], loop_count: 1,
          },
        },
      ],
    } as never;
    const dir = jobDirFromPath(mkdtempSync(join(SCRATCH, "layout-")));
    const out = layout({ config, dir, kernel: null } as never, job, {});
    const dx = out.parts[0]!.stock.x_min;
    const dy = out.parts[0]!.stock.y_min;
    const fin = out.layers.find((l) => l.operation === "finish")!;
    expect(fin.est.bbox_mm).toEqual([
      s.bbox[0] + dx, s.bbox[1] + dy, s.bbox[2] + dx, s.bbox[3] + dy,
    ]);
    expect(fin.surface!.bbox).toEqual([
      s.bbox[0] + dx, s.bbox[1] + dy, s.bbox[2] + dx, s.bbox[3] + dy,
    ]);
    // Cross-shift: the placed patch is still too narrow.
    const planned = planTools([fin as unknown as PlanInputLayer], SETTINGS);
    expect(planned.plans.length).toBe(0);
    expect(planned.error).toBeTruthy();
  });

  describe("classify emission (sculpted dome)", () => {
    let kernel: Kernel;
    const teardown = createKernelTeardown();
    const dirs: string[] = [];
    beforeAll(async () => {
      kernel = await createKernel();
    }, 60_000);
    afterAll(() => {
      teardown.dispose(kernel);
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    });

    test("FINISH_SCULPTED est area/bbox exact, matching the surface record", async () => {
      const dir = mkdtempSync(join(SCRATCH, "job-"));
      dirs.push(dir);
      const config = {
        material: null, bed: null, clamp_margin_mm: 12.7, toolplan: null,
        web_min_mm: 5, z_zero: "top", z_zero_source: "default",
        max_drill_mm: 20, post_method_overrides: {},
      } as never;
      const result = await teardown.track(
        classifyStep(kernel, join(REPO, "test/sculpted_dome.step"), config, jobDirFromPath(dir)),
      );
      const fin = result.parts[0]!.layers.find((l) => l.operation === "finish")!;
      expect(fin).toBeTruthy();
      // Exact bbox: the surface record's own box, OCCT
      // noise and all — not the 3 dp [0,0,60,40].
      expect(fin.est.bbox_mm).toEqual(fin.surface!.bbox);
      // Exact area: within half a thousandth of the old
      // 3 dp record 2408.752 but not equal to it.
      expect(Math.abs(fin.est.area_mm2! - 2408.752)).toBeGreaterThan(0);
      expect(Math.abs(fin.est.area_mm2! - 2408.752)).toBeLessThanOrEqual(0.0005);
      // Depth/Z record stays 3 dp (layerzexact decision).
      expect(fin.est.depth_mm).toBe(r3(fin.est.depth_mm!));
      expect(fin.cut_depth).toBe(r3(fin.cut_depth));
    }, 60_000);
  });
});
