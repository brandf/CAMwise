// V4.26 descriptor3dp (facingminwidth3dp §4.1 residual):
// profile+facing area_mm2/min_width_mm/perimeter_mm are
// exact, but pocket / through-cut / island / child
// descriptors and the pocket/through gap min_width folds
// remain 3 dp at emission (classify pocket est + ring
// perim, island perim, child perimeter, through est +
// ring perim + loops min_width/perimeter, and the
// narrowest-gap / island-annulus min_width folds). The
// merge fold already sums/min-folds unrounded
// (facingminwidth3dp), so emission is the only rounding
// left on this surface.
//
// Consumers (census Dec 17, 2026, base 9fbfde50; battery
// log §0): pocket/through min_width is read FIRST by the
// tool-fit gate — pickPocketTool (fits: dia <= mw -
// min(0.5, dia/2), else overcut within
// min(1, mw/4)/side; largest admitted tool wins) for
// pockets and through slots, profileToolDiameter's fits
// for through slots — and by the rough-finish gate
// (skip when mw <= 2*(roughR + allowance)), estPocket's
// ring-proof/vanish arms (mw > dia, mw > dia + 2*allow;
// island channel mw > 2*genWallOff), slot ring count
// ceil((mw/2 - genWallOff)/pitch) and slotR =
// 2*area/(perim*mw), and estProfile's per-loop vanish
// (loops[].min_width < 2*wallOff). Perimeter prices the
// contour linearly everywhere (merged, ring, island,
// child, loops records) and the through tab-count tiers
// (80/150 mm); area prices estPocket/estFinish MRR and
// the rough area - perim*allowance. Island/child shape
// proofs read perim against bbox with >= 0.01 mm
// tolerances. Layout does not touch the three
// (translation-invariant); descriptors sanitize passes
// legit values byte-identical; the toolplan
// skipped/overcut report fields re-round for display
// only (no gate reads them).
//
// Census (deterministic synthetic wires x standard dias,
// exact fields vs 3 dp fields, all else identical):
// continuous price is immaterial — n=1200 pocket rects
// max est delta 0.030 s on a 10865 s small-tool price
// (3e-6 relative; isolated area 0, perimeter 8.6e-5 s,
// min_width 0 off-gate), through max 6.2e-4 s, finish
// 1.2e-4 s, island+child finish 1.3e-4 s. The gates are
// material: fits/pick flips 49-50/201 swept widths
// within +-0.001 mm of threshold for dias
// 12.7/9.525/6.35 (3 dp rounds a just-too-narrow width
// UP to the threshold and admits the tool; the 3.175
// fits flip is masked at pick by the 4.7625 overcut
// rescue, half-thousandth thresholds never flip).
// Exemplar mw 6.8496 (r3 6.85): EM6.35 refused exact,
// admitted 3 dp — pickPocketTool takes EM4.7625 exact vs
// EM6.35 at 3 dp, estPocket 29.575 s vs 16.737 s,
// estProfile (through) 32.933 s vs 25.677 s. The
// overcut-limit gate flips 49-50/201 at the dia-2
// boundary (4.7625 at its 3.175 = 2dia/3 boundary),
// rough-finish 49-50/201 (mw 13.7004 r3 13.7 skips the
// variant exact admits), vanish/ring-proof 49-50/201,
// tab tiers 49-50/201. Production stored five-job
// pocket/through min_widths sit >= 0.0125 mm from every
// gate threshold (kookabus POCKET_D13.80 mw 1.6 vs
// 1.5875), so no stored record flips; fresh emission is
// where the rounding bites.
// Fix (M2): exact area/min_width/perimeter on the pocket
// + through ests and their ring/loops records, exact
// island perim + child perimeter, unrounded gap folds.
// Old estimates carrying 3 dp fields price exactly as
// before — the fields are the record; only emission /
// fold change. Finish-sculpted area/bbox went exact in
// v426finishsculptedexact (layout's 3 dp surface-bbox
// copy flipped the ball-nose fit gate).
//
// Run: bun test lib/pipeline/pocket_descriptor_precision.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term (+0.0158/contour EM6.35 depth8; probe L40 22.991058@ac4187ab^ -> 23.006840@HEAD, cap_ramp_3d 8/0). Fresh-measured pins; decomposition comments predate ramp term.
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  estPocket,
  estProfile,
  fits,
  makeEndmill,
  overcutLimitMmPerSide,
  overcutMmPerSide,
  pickPocketTool,
  tabsForLayer,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { classifyStep, mergeLayerEstimate } from "./classify.ts";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig, ToolplanConfig } from "../model/index.ts";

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
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const DIAS = [12.7, 9.525, 6.35, 4.7625, 3.175, 1.5875];
const EM_SET = new Set(DIAS);
const EM_TOOLS = new Map(DIAS.map((d) => [d, makeEndmill(d, SETTINGS)]));

const L = 80.123456789;
function pocketLayer(w: number, exact: boolean): PlanInputLayer {
  const f = exact ? (v: number) => v : r3;
  const x0 = 0.123456789;
  const y0 = 0.234567891;
  const perim = 2 * (L + w);
  return {
    layer: "POCKET_D6.00",
    operation: "pocket",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: f(L * w),
      perimeter_mm: f(perim),
      min_width_mm: f(w),
      depth_mm: 6,
      bbox_mm: [x0, y0, x0 + L, y0 + w],
      shrink: 8,
      corner_radius_mm: 0,
      loop_count: 1,
      loop_rings: [
        {
          perim_mm: f(perim),
          shrink: 8,
          notches: [],
          collapse_mm: Math.min(L, w) / 2,
          bbox_mm: [x0, y0, x0 + L, y0 + w],
          start_mm: [x0, y0],
          outward_mm: [-1, 0],
          offset_mm: [-1, -1],
        },
      ],
      start_mm: [x0, y0],
      outward_mm: [-1, 0],
      offset_mm: [-1, -1],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}
function throughLayer(w: number, exact: boolean): PlanInputLayer {
  const f = exact ? (v: number) => v : r3;
  const perim = 2 * (L + w);
  return {
    layer: "THROUGH_CUT",
    operation: "profile",
    start_depth: 0,
    cut_depth: 10,
    est: {
      perimeter_mm: f(perim),
      min_width_mm: f(w),
      depth_mm: 10,
      shrink: 8,
      loop_count: 1,
      loop_rings: [
        { perim_mm: f(perim), shrink: 8, notches: [], collapse_mm: Math.min(L, w) / 2 },
      ],
      loops: [
        {
          min_width_mm: f(w),
          perimeter_mm: f(perim),
          start_mm: [0.123456789, 0.234567891],
          offset_mm: [-1, -1],
        },
      ],
    },
  } as PlanInputLayer;
}

describe("pocket/through/island descriptors exact (v426descriptor3dp)", () => {
  test("fits/pick gate: exact min_width refuses EM6.35, 3 dp admits it", () => {
    const mw = 6.8496; // threshold 6.85, r3 rounds up to it
    expect(r3(mw)).toBe(6.85);
    expect(fits(6.35, mw)).toBe(false);
    expect(fits(6.35, r3(mw))).toBe(true);
    const [exactTool] = pickPocketTool(EM_SET, EM_TOOLS, mw, null, SETTINGS);
    const [r3Tool] = pickPocketTool(EM_SET, EM_TOOLS, r3(mw), null, SETTINGS);
    expect(exactTool!.dia_mm).toBe(4.7625);
    expect(r3Tool!.dia_mm).toBe(6.35);
    // The admitted tool prices far under the exact largest
    // fitting tool — the gate flip is the material delta,
    // for a pocket and for a through slot alike.
    expect(estPocket(pocketLayer(mw, true), makeEndmill(4.7625, SETTINGS), SETTINGS))
      .toBeCloseTo(29.575422421394524, 9);
    // Old 3 dp estimate prices exactly as before.
    expect(estPocket(pocketLayer(mw, false), makeEndmill(6.35, SETTINGS), SETTINGS))
      .toBeCloseTo(16.73661937053889, 9);
    expect(estProfile(throughLayer(mw, true), makeEndmill(4.7625, SETTINGS), SETTINGS))
      .toBeCloseTo(32.94973917366239, 9);
    expect(estProfile(throughLayer(mw, false), makeEndmill(6.35, SETTINGS), SETTINGS))
      .toBeCloseTo(25.69303715482374, 9);
  });

  test("overcut / rough-finish / vanish / tab gates flip at 3 dp", () => {
    // Overcut limit: dia 6.35, boundary mw = dia - 2 = 4.35
    // (overcut 1.0/side cap). Just under exact, r3 on it.
    const oc = (w: number) =>
      6.35 > w && overcutMmPerSide(6.35, w) <= overcutLimitMmPerSide(w, SETTINGS) + 1e-9;
    expect(oc(4.3496)).toBe(false);
    expect(oc(r3(4.3496))).toBe(true);
    // Rough-finish: skip iff mw <= 2*(roughR + 0.5); rough
    // EM12.7 threshold 13.7. Just over exact, r3 on it.
    expect(13.7004 <= 13.7).toBe(false);
    expect(r3(13.7004) <= 13.7).toBe(true);
    // Vanish/ring-proof: mw > dia. Just over exact, r3 on it.
    expect(6.3504 > 6.35).toBe(true);
    expect(r3(6.3504) > 6.35).toBe(false);
    // Tab tiers: through perimeter 80/150.
    const mk = (p: number) =>
      ({
        layer: "THROUGH_CUT",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        est: { perimeter_mm: p, min_width_mm: 8, depth_mm: 10 },
      }) as PlanInputLayer;
    expect(tabsForLayer(mk(79.9996), SETTINGS)!.count).toBe(2);
    expect(tabsForLayer(mk(r3(79.9996)), SETTINGS)!.count).toBe(3);
    expect(tabsForLayer(mk(149.9996), SETTINGS)!.count).toBe(3);
    expect(tabsForLayer(mk(r3(149.9996)), SETTINGS)!.count).toBe(4);
  });

  test("merge fold: exact area/perimeter sum, exact min_width min-fold", () => {
    const e0: Record<string, unknown> = {
      area_mm2: 100.123456789,
      perimeter_mm: 40.123456789,
      min_width_mm: 6.8496,
    };
    mergeLayerEstimate(e0 as never, {
      area_mm2: 50.987654321,
      perimeter_mm: 30.987654321,
      min_width_mm: 7.123456789,
    } as never);
    expect(e0.area_mm2).toBe(100.123456789 + 50.987654321);
    expect(e0.perimeter_mm).toBe(40.123456789 + 30.987654321);
    expect(e0.min_width_mm).toBe(6.8496);
    // 3 dp records fold unchanged.
    const old: Record<string, unknown> = {
      area_mm2: 100.125,
      perimeter_mm: 40.375,
      min_width_mm: 6.85,
    };
    mergeLayerEstimate(old as never, {
      area_mm2: 50.375,
      perimeter_mm: 30.625,
      min_width_mm: 7.125,
    } as never);
    expect(old.area_mm2).toBe(150.5);
    expect(old.perimeter_mm).toBe(71);
    expect(old.min_width_mm).toBe(6.85);
  });

  describe("classify emission", () => {
    const REPO = new URL("../../", import.meta.url).pathname;
    const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426descriptor3dp-test");
    mkdirSync(SCRATCH, { recursive: true });
    const CONFIG: ResolvedConfig = {
      clamp_margin_mm: 15,
      material: null,
      grain_direction: null,
      cut_direction: null,
      min_tool_mm: 0,
      only: null,
      orientation_penalties: {
        flip: 0,
        hole_not_from_top: 0,
        no_plan: 0,
        pocket_not_from_top: 0,
        post_cnc_3d: 0,
        post_decision_needed: 0,
        post_drill_press: 0,
        post_hand_router: 0,
        post_router_table: 0,
      },
      orientation_tie_minutes: 0,
      pin_clearance_mm: 3,
      pin_diameter_mm: 6,
      tol_mm: 0.01,
      toolplan: {
        feed_mm_s: null,
        finish_allowance_mm: 0,
        finish_corners: false,
        max_corner_radius_mm: null,
        max_plans: 3,
        plunge_mm_s: null,
        spindle_rpm: 18000,
        standard_endmills_in: [],
        standard_endmills_mm: [],
      },
      web_min_mm: 5,
      z_zero: "top",
      z_zero_source: "default",
      max_drill_mm: 20.0,
      post_method_overrides: {},
    };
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

    async function classify(step: string) {
      const dir = mkdtempSync(join(SCRATCH, "job-"));
      dirs.push(dir);
      const result = await teardown.track(
        classifyStep(kernel, step, CONFIG, jobDirFromPath(dir)),
      );
      return result.parts[0]!;
    }

    test("container pocket perimeter + ring perim exact (60 pi)", async () => {
      const manifest = await classify(
        join(REPO, "docs-v4/bench/runs/jobs/container/parts/P01_P01.step"),
      );
      const pocket = manifest.layers.find((l) => l.operation === "pocket")!;
      // Dia-60 circle pocket: segsPerimeter is 60*pi exact,
      // not the 3 dp record 188.496.
      expect(pocket.est.perimeter_mm).toBeCloseTo(60 * Math.PI, 12);
      expect(pocket.est.loop_rings![0]!.perim_mm).toBeCloseTo(60 * Math.PI, 12);
    }, 60_000);

    test("machined pocket areas exact, through descriptors exact", async () => {
      const manifest = await classify(join(REPO, "test/machined.step"));
      const pockets = manifest.layers.filter((l) => l.operation === "pocket");
      expect(pockets.length).toBe(3);
      for (const p of pockets) {
        // Exact polyArea, within half a thousandth of the
        // old 3 dp record but not equal to it.
        expect(Math.abs(p.est.area_mm2! - r3(p.est.area_mm2!))).toBeGreaterThan(0);
        expect(Math.abs(p.est.area_mm2! - r3(p.est.area_mm2!))).toBeLessThanOrEqual(0.0005);
      }
      const through = manifest.layers.find((l) => l.layer === "THROUGH_CUT")!;
      expect(through.est.perimeter_mm).toBe(68);
      expect(through.est.min_width_mm).toBe(8);
      expect(through.est.loop_rings![0]!.perim_mm).toBe(68);
      expect(through.est.loops![0]!.perimeter_mm).toBe(68);
      expect(through.est.loops![0]!.min_width_mm).toBe(8);
    }, 60_000);
  });
});
