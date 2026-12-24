// V4.26 descriptorbbox3dp (descriptor3dp §4.1 residual):
// pocket/through/island/child area/min_width/perimeter
// are exact, but their bbox_mm, shrink and depth_mm stay
// 3 dp at emission (pocket est + ring bbox/shrink, island
// bbox, child bbox/shrink/signed_shrink, through est +
// ring shrink), the shrink merge fold re-rounds, the
// trim-events shrink baseline is the 3 dp record, and
// layout re-rounds pocket/nested bboxes to 3 dp.
//
// Consumers (census Dec 17, 2026, base 9e127d62; battery
// log §0): bbox is read by the island clip/host proofs
// (side gap = island bbox side minus host bbox side,
// clip when dia > gap + 0.01; containment/host-inference
// arms carry 0.002 slack, shape proofs >= 0.01, the
// multi-island rect containment 1e-9 — but r3 is
// monotone, so consistent rounding never flips a
// containment), the else-arm ring count
// ceil((min(bbox)/2 - genWallOff)/pitch - 1e-9), rect/
// circle island shape admission (perim vs bbox sides),
// child/island area and centre/radius terms, the
// step-edge sibling clip, and the bbox-min-side fallback
// where min_width is absent. Shrink prices every contour
// perim - shrink*d (pocket/through/finish, ring, child,
// trim knots against it) and gates the bay admission
// shrink in (6.5, 8), the rect proof |shrink - 8| <=
// 0.05, ring-feed/child consistency |sum - shrink| <=
// 0.001-ish tolerances, and contour vanish
// perim - shrink*d <= 0. Depth prices passes =
// ceil(depth/stepdown - 1e-9) levels plus plunge/MRR
// terms in pocket/profile/finish/bore.
//
// Census (deterministic synthetic wires x standard dias,
// exact fields vs 3 dp fields, all else identical):
// continuous price is small — pocket shrink max delta
// 0.333 s on a 7984 s EM1.5875 price (4e-5 relative),
// through shrink 5.0e-4 s, finish child shrink+bbox
// <= 1.4e-4 s, pocket bbox 0 in the rect arm. The gates
// are material: island side-gap clip flips at the
// dia - 0.01 boundary (gap 6.3404 exact vs side gap
// 6.34 from 3 dp bboxes: estPocket 218.240 s exact vs
// 223.474 s at 3 dp, EM6.35 — the 3 dp record clips a
// channel the tool fits), bbox ring-count flips 49/201
// swept heights at the ceil boundary, shrink bay
// admission (6.5, 8) and contour-vanish flip 50/201 at
// their boundaries. Production stored five-job records
// carry no islands/children/rings and shrink values
// 6.431/8/16/88 (3 dp records, price unchanged);
// fresh classify parity diffs are the container pocket
// shrink 6.283 -> 2 pi (est + ring).
//
// Depth is the exception — decision record, not a fix:
// est.depth_mm is r3 of the same cut the layer record
// carries as cut_depth (also 3 dp), and the generator
// flies zLevels off cut_depth/start_depth, so the
// estimator's passes(depth_mm) matches the flown level
// count exactly as recorded. Exact depth alone would
// price a phantom level at the boundary (depth 6.0004,
// stepdown 3: estPocket EM6.35 183.684 s exact vs
// 124.864 s at the flown 2 levels; passes flips 49/201
// swept depths) for a level the generator does not fly.
// Depth exactness belongs to a layer-Z-record slice
// (cut_depth/start_depth/floor_z/depth_total together),
// filed §4. Fix (M2): exact bbox/shrink emission + fold
// + layout copy like the exact profile/facing bbox;
// depth_mm stays 3 dp. Old estimates carrying 3 dp
// fields price exactly as before — the fields are the
// record; only emission/fold/copy change.
//
// Run: bun test lib/pipeline/pocket_bbox_shrink_precision.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { classifyStep, mergeLayerEstimate } from "./classify.ts";
import { translateNestedBbox } from "./nested_bbox.ts";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig, ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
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

// Rect pocket 80x60 with one rect island whose left side
// gap to the pocket wall is `gap`; bboxes exact or 3 dp.
function islandLayer(gap: number, exact: boolean): PlanInputLayer {
  const f = exact ? (v: number) => v : r3;
  const outer = [10.0006, 0, 90.0006, 60];
  const ib = [10.0006 + gap, 20, 30.0006 + gap, 40];
  return {
    layer: "POCKET_D6.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: 80 * 60 - 400,
      perimeter_mm: 280,
      min_width_mm: 60,
      depth_mm: 6,
      bbox_mm: outer.map(f) as [number, number, number, number],
      shrink: 8,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 80,
          bbox_mm: ib.map(f) as [number, number, number, number],
          start_mm: [ib[2]!, 30],
          outward_mm: [1, 0],
        },
      ],
      loop_rings: [
        {
          perim_mm: 280,
          shrink: 8,
          notches: [],
          collapse_mm: 30,
          bbox_mm: outer.map(f) as [number, number, number, number],
          start_mm: [outer[0]!, 0],
          outward_mm: [-1, 0],
          offset_mm: [-1, -1],
        },
      ],
      start_mm: [outer[0]!, 0],
      winding_ccw: true,
      corner_angles_deg: [90, 90, 90, 90],
    },
  } as PlanInputLayer;
}

describe("pocket bbox/shrink exact, depth 3 dp (v426descriptorbbox3dp)", () => {
  test("bbox side-gap clip gate: exact gap fits EM6.35, 3 dp clips it", () => {
    const gap = 6.3404; // clip threshold dia - 0.01 = 6.34
    // 3 dp side gap: r3(16.341) - r3(10.0006) = 6.34.
    expect(r3(10.0006 + gap) - r3(10.0006)).toBeCloseTo(6.34, 12);
    const tool = makeEndmill(6.35, SETTINGS);
    expect(estPocket(islandLayer(gap, true), tool, SETTINGS))
      .toBeCloseTo(218.23966084931035, 9);
    // Old 3 dp estimate prices exactly as before.
    expect(estPocket(islandLayer(gap, false), tool, SETTINGS))
      .toBeCloseTo(223.47401139743044, 9);
  });

  test("shrink gates flip at 3 dp; depth passes match the flown record", () => {
    // Bay admission shrink in (6.5, 8): just under exact,
    // r3 on the boundary.
    expect(7.9996 > 6.5 && 7.9996 < 8).toBe(true);
    expect(r3(7.9996) > 6.5 && r3(7.9996) < 8).toBe(false);
    // Contour vanish perim - shrink*d <= 0 at d = 3.175.
    const perim = 20 * 3.175;
    expect(perim - 19.9996 * 3.175 <= 0).toBe(false);
    expect(perim - r3(19.9996) * 3.175 <= 0).toBe(true);
    // Depth decision: passes off the 3 dp depth record
    // is the flown level count (generator zLevels reads
    // cut_depth, the same 3 dp value); exact depth would
    // price a phantom third level at stepdown 3.
    const bb: [number, number, number, number] = [0, 0, 80, 60];
    const layer = (depth: number) =>
      ({
        layer: "POCKET_D6.00",
        operation: "pocket",
        part: "P01",
        start_depth: 0,
        cut_depth: r3(depth),
        est: {
          area_mm2: 4800.123456,
          perimeter_mm: 280.123456,
          min_width_mm: 60,
          depth_mm: depth,
          bbox_mm: bb,
          shrink: 8,
          corner_radius_mm: 0,
          loop_count: 1,
          notches: [],
          loop_rings: [
            {
              perim_mm: 280.123456,
              shrink: 8,
              notches: [],
              collapse_mm: 30,
              bbox_mm: bb,
              start_mm: [0, 0],
              outward_mm: [-1, 0],
              offset_mm: [-1, -1],
            },
          ],
          start_mm: [0, 0],
          outward_mm: [-1, 0],
          offset_mm: [-1, -1],
          winding_ccw: true,
        },
      }) as PlanInputLayer;
    const tool = makeEndmill(6.35, SETTINGS);
    expect(tool.stepdown_mm).toBe(3);
    expect(estPocket(layer(r3(6.0004)), tool, SETTINGS))
      .toBeCloseTo(124.86382730700134, 9);
    expect(estPocket(layer(6.0004), tool, SETTINGS))
      .toBeCloseTo(183.6837691736785, 9);
  });

  test("merge fold: exact shrink sum; layout: exact nested bbox shift", () => {
    const e0: Record<string, unknown> = { shrink: 2 * Math.PI };
    mergeLayerEstimate(e0 as never, { shrink: 8 } as never);
    expect(e0.shrink).toBe(2 * Math.PI + 8);
    // Layout translation carries the exact record shifted
    // unrounded, like the facing/profile bbox copy.
    expect(translateNestedBbox([10.0006, 0, 90.0006, 60], 0.123456, 0))
      .toEqual([10.0006 + 0.123456, 0, 90.0006 + 0.123456, 60]);
  });

  describe("classify emission", () => {
    const REPO = new URL("../../", import.meta.url).pathname;
    const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426descriptorbbox3dp-test");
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

    test("container pocket shrink exact (2 pi), depth stays 3 dp record", async () => {
      const manifest = await classify(
        join(REPO, "docs-v4/bench/runs/jobs/container/parts/P01_P01.step"),
      );
      const pocket = manifest.layers.find((l) => l.operation === "pocket")!;
      // Dia-60 circle pocket: loopShrink is 2*pi exact,
      // not the 3 dp record 6.283 (est + ring).
      expect(pocket.est.shrink).toBeCloseTo(2 * Math.PI, 12);
      expect(pocket.est.loop_rings![0]!.shrink).toBeCloseTo(2 * Math.PI, 12);
      expect(pocket.est.bbox_mm).toEqual([47.7, 47.7, 107.7, 107.7]);
      expect(pocket.est.loop_rings![0]!.bbox_mm).toEqual([47.7, 47.7, 107.7, 107.7]);
      // Depth decision pin: depth_mm is the layer's
      // cut_depth record, both 3 dp.
      expect(pocket.est.depth_mm).toBe(pocket.cut_depth);
    }, 60_000);

    test("donut through shrink exact (2 pi)", async () => {
      const manifest = await classify(join(REPO, "test/donut.step"));
      const through = manifest.layers.find((l) => l.layer === "THROUGH_CUT")!;
      expect(through.est.shrink).toBeCloseTo(2 * Math.PI, 12);
      expect(through.est.loop_rings![0]!.shrink).toBeCloseTo(2 * Math.PI, 12);
      expect(through.est.depth_mm).toBe(through.cut_depth);
    }, 60_000);
  });
});
