// V4.26 v426surfacebboxnan (finishsculptedexact residual):
// a NaN surface bbox admits through the ball-nose fit gate
// (narrow = NaN, NaN < dia + 1 is false), so a hostile/corrupt
// surface record prices as if it fit instead of refusing.
//
// Census (Dec 18, 2026, base 18ec1243; battery log §0):
// emission is classify's finishFaces push (kernel face bbox
// copied exact, area >= 25 + heightfield gated; est bbox is a
// copy of the same box) and the FINISH_SCULPTED layer push;
// finish layers never merge/fold; layout() shifts the est
// bbox through translateBboxMm (hostile drops) but shifted
// the surface bbox raw (NaN/Inf/huge propagate); prefix/
// assemble copies carry the record raw. Consumers: the
// toolplan fit gate is the only pricing reader of
// surface.bbox (estFinishSurface + the generator price/fly
// the NURBS raster, bbox unread); entryExit reads the est
// bbox (plausibleBbox-guarded); the descriptor guard
// sanitizes est bbox/area but never looked at the surface;
// validate_job reads neither; stored-record read
// (asFinishSurface) already requires 4 finite bbox numbers
// and JSON cannot carry NaN/Inf (they serialize to null), so
// the admission is in-memory/hand records and the layout
// seam. Sim sampleSurfaceColumns reads the bbox but only
// behind that stored-read finite gate.
//
// Measured (30x7 patch, narrow 7 < 6.35 + 1 refuses exact):
// NaN in any coordinate, a string bbox, and a short bbox all
// plan 15.5 s; +Inf/huge on the narrow side plan 15.5 s
// (on the long side the true narrow span still refuses);
// null/missing bbox throws TypeError out of planTools.
// Legit 30x12 with NaN/Inf/huge bbox plans 25.6 s — the
// raster is real, the footprint record is corrupt. Fix
// (M2): the gate requires a plausibleBbox (the descriptor
// caps: finite, ordered, sides <= 10 m, |coords| <= 1e6)
// before the narrow-span check, and layout translates the
// surface bbox through translateBboxMm exact, dropping the
// surface record when the box/shift is hostile (mirroring
// the est-bbox drop beside it) — the finish layer then
// refuses at the gate / stored read instead of pricing.
// Legit finite records price exactly as before.
//
// Run: bun test lib/pipeline/finish_surface_bbox_nan.test.ts
import { describe, test, expect } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { layout } from "./stages.ts";
import {
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ToolplanConfig } from "../model/index.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426surfacebboxnan-test");
mkdirSync(SCRATCH, { recursive: true });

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

function surface(w: number, h: number, bbox: unknown) {
  return {
    kind: "bspline" as const,
    nurbs: {
      degreeU: 1, degreeV: 1,
      poles: [
        [{ x: 0, y: 0, z: 5 }, { x: 0, y: h, z: 5 }],
        [{ x: w, y: 0, z: 5 }, { x: w, y: h, z: 5 }],
      ],
      knotsU: [0, 1], knotsV: [0, 1],
      multiplicitiesU: [2, 2], multiplicitiesV: [2, 2],
      periodicU: false, periodicV: false,
    },
    uv: [0, 1, 0, 1] as [number, number, number, number],
    bbox,
    normal: { x: 0, y: 0, z: 1 },
    centerUv: [0.5, 0.5] as [number, number],
  };
}

function finishLayer(
  w: number, h: number, bbox: unknown,
  est: Record<string, unknown> = {},
): PlanInputLayer {
  return {
    layer: "FINISH_SCULPTED_1",
    operation: "finish",
    start_depth: 0,
    cut_depth: 2,
    surface: surface(w, h, bbox),
    est: {
      area_mm2: w * h,
      depth_mm: 2,
      bbox_mm: [0, 0, w, h],
      loop_count: 1,
      ...est,
    },
  } as unknown as PlanInputLayer;
}

function expectRefused(L: PlanInputLayer) {
  const r = planTools([L], SETTINGS);
  expect(r.plans.length).toBe(0);
  expect(r.error).toBeTruthy();
}

describe("finish surface bbox non-finite sanitize (v426surfacebboxnan)", () => {
  test("legit and boundary records price exactly as before", () => {
    const legit = planTools([finishLayer(30, 12, [0, 0, 30, 12])], SETTINGS);
    expect(legit.error).toBeNull();
    expect(legit.plans[0]!.cutting_seconds).toBe(25.6);
    // Narrow span exactly dia + 1 admits; just under refuses.
    expect(planTools([finishLayer(30, 7.35, [0, 0, 30, 7.35])], SETTINGS).plans.length).toBe(1);
    expectRefused(finishLayer(30, 7.349999, [0, 0, 30, 7.349999]));
    expectRefused(finishLayer(30, 7, [0, 0, 30, 7]));
    // Reversed / zero-span boxes already refused; pin them.
    expectRefused(finishLayer(30, 7, [30, 7, 0, 0]));
    expectRefused(finishLayer(30, 7, [0, 0, 30, 0]));
  });

  test("hostile surface bbox on a too-narrow patch refuses, never plans or throws", () => {
    const hostile: unknown[] = [
      [NaN, 0, 30, 7], [0, NaN, 30, 7], [0, 0, NaN, 7], [0, 0, 30, NaN],
      [NaN, NaN, NaN, NaN],
      [0, 0, 30, Infinity], [0, -Infinity, 30, 7],
      [0, 0, 30, 1e9], [0, 0, 1e9, 1e9], [1e9, 0, 1e9 + 30, 7],
      null, undefined, "0,0,30,7", [0, 0, 30], [0, 0, 30, 7, 9],
      ["0", 0, 30, 7], [null, null, null, 7],
    ];
    for (const bbox of hostile) expectRefused(finishLayer(30, 7, bbox));
  });

  test("hostile surface bbox on a legit patch refuses (corrupt footprint record)", () => {
    for (const bbox of [
      [NaN, 0, 30, 12], [0, 0, Infinity, 12], [0, 0, 30, Infinity],
      [0, 0, 1e9, 12], null, undefined,
    ]) {
      expectRefused(finishLayer(30, 12, bbox));
    }
  });

  test("est descriptor companions stay guarded (surface legit)", () => {
    const legit = planTools([finishLayer(30, 12, [0, 0, 30, 12])], SETTINGS);
    // Est bbox NaN: descriptor guard drops it, layer seconds
    // unchanged (travel centroid fallback is the only delta).
    const estNaN = planTools(
      [finishLayer(30, 12, [0, 0, 30, 12], { bbox_mm: [NaN, 0, 30, 12] })], SETTINGS);
    expect(estNaN.plans[0]!.layers[0]!.seconds)
      .toBe(legit.plans[0]!.layers[0]!.seconds);
    for (const area of [NaN, Infinity]) {
      const r = planTools(
        [finishLayer(30, 12, [0, 0, 30, 12], { area_mm2: area })], SETTINGS);
      expect(r.plans[0]!.cutting_seconds).toBe(legit.plans[0]!.cutting_seconds);
    }
    // A wide legit est bbox does not rescue a narrow surface.
    expectRefused(finishLayer(30, 7, [0, 0, 30, 7], { bbox_mm: [0, 0, 30, 12] }));
  });

  test("layout cross-shift: hostile surface bbox drops the surface; legit shifts exact", () => {
    const config = {
      clamp_margin_mm: 15, material: null, cut_direction: null, web_min_mm: 5,
      pin_clearance_mm: 3, pin_diameter_mm: 6, toolplan: CFG,
    } as never;
    const runLayout = (bbox: unknown, estBbox: unknown) => {
      const job = {
        flags: [],
        parts: [{
          name: "P01", footprint_mm: [120, 80], z_top: 10,
          stock: { x_min: 0, y_min: 0, x_max: 120, y_max: 80, z_min: 0, z_max: 10 },
          holes: [],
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
            start_depth: 0, cut_depth: 2, segment_count: 0,
            surface: surface(30, 7, bbox),
            est: { area_mm2: 210, depth_mm: 2, bbox_mm: estBbox, loop_count: 1 },
          },
        ],
      } as never;
      const dir = jobDirFromPath(mkdtempSync(join(SCRATCH, "layout-")));
      const out = layout({ config, dir, kernel: null } as never, job, {});
      return out.layers.find((l) => l.operation === "finish")!;
    };
    // Legit narrow: exact shift, still too narrow at the gate.
    const legit = runLayout([0, 0, 30, 7], [0, 0, 30, 7]);
    expect(legit.surface).toBeTruthy();
    const [x0, y0, x1, y1] = legit.surface!.bbox;
    expect(x1 - x0).toBeCloseTo(30, 9);
    expect(y1 - y0).toBeCloseTo(7, 9);
    expectRefused(legit as unknown as PlanInputLayer);
    // Hostile: surface record drops at the producer seam
    // (like the est bbox beside it), plan refuses.
    for (const bbox of [[NaN, 0, 30, 7], [0, 0, 30, Infinity], [0, 0, 1e9, 7], null]) {
      const fin = runLayout(bbox, Array.isArray(bbox) ? [...bbox] : bbox);
      expect(fin.surface).toBeUndefined();
      // Est bbox drops too (explicit null stays null).
      expect(fin.est.bbox_mm ?? undefined).toBeUndefined();
      expectRefused(fin as unknown as PlanInputLayer);
    }
  });
});
