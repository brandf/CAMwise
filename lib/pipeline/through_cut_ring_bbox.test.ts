// THROUGH_CUT loop_rings carry no bbox_mm (decision pin,
// v426throughcutringbbox — ringbboxemit §4.1 residual).
//
// Census first-hand on base 19d97c2 (probe
// ~/workspace/tmp-scratch/v426throughcutringbbox/probe.ts):
// fresh classify machined/eight_parts/donut THROUGH_CUT rings
// all bbox-less and the layer est bbox_mm absent too; the
// only fresh ring bbox in the census is f13's island pocket
// loop ([-50,-25,0,25] == its layer bbox). Stored five-job
// job.json: 0 loop_rings in all five — no stored plan can
// move either way.
//
// Every loop_rings consumer, by field read:
//   estProfile helical (toolplan.ts:4016) and estFinish
//     helical (:5166): perim_mm/shrink only, complete+
//     consistent guard — bbox_mm never read.
//   estProfile tabbed bottom (:4173): even-split perContour
//     + loops[].start_mm path/ret — rings not read at all.
//   estFinish island clip (:4481, :4955) and planner
//     islandFinishClip (:6479): pocket-gated, islands[]
//     required; THROUGH_CUT has no islands and never enters.
//   pocketLoopRings family (estPocket entry/ramp/tail,
//     :3040) and E3 entryExit pocket arm (:6241):
//     pocket-gated; THROUGH_CUT E3 reads loops[].start_mm
//     (:6181), entryPos the layer bbox/centres (:5830).
//   Generator lobe/offset_failed (toolpaths.ts buildProfile):
//     reads layer geometry loops, not est loop_rings.
//   stages.ts layout translation (:1160): shifts a ring
//     bbox if present — a carrier, not a containment reader.
//   Sibling step-edge guard (estFinish stepPossible :4550):
//     reads the sibling's LAYER est.bbox_mm; a THROUGH_CUT
//     sibling's ring bbox does not satisfy it (pinned below:
//     pocket clip 12.203 alone, 30.897 with a fresh-form
//     THROUGH_CUT sibling, still 30.897 when that sibling's
//     ring carries a far bbox, back to 12.203 only with a
//     far layer bbox). Emitting ring bbox therefore unlocks
//     no proof today; a THROUGH_CUT layer-bbox emission is
//     a separate decision (it would also move E3's centroid
//     proxy and parity refs).
//
// Decision: do not emit. Parity churn (+~23-27 B/ring est
// JSON, the ringbboxemit pocket measure) without a reader.
// Revisit trigger: a consumer that reads THROUGH_CUT ring
// bbox for containment/attribution lands first (or with
// emission in the same slice) — then emit at creation from
// tc.poly xs/ys at 3 dp, the pocket-island form, and
// re-baseline the machined parity ref. The pins below fail
// loud if emission appears without that consumer audit, and
// pin that a stored/hand ring bbox — valid, huge, NaN,
// inverted, infinite — never invents a clip or price move
// on this surface today.
//
// Run: bun test lib/pipeline/through_cut_ring_bbox.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, rmSync } from "fs";
import { join } from "path";
import {
  estFinish,
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";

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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, stepdown 3

type Bbox = [number, number, number, number];
const ring = (perim_mm: number, shrink: number, bbox_mm?: Bbox) => ({
  perim_mm,
  shrink,
  notches: [],
  collapse_mm: 9999,
  ...(bbox_mm !== undefined ? { bbox_mm } : {}),
});

// Two unequal through-cut wires, tabbed (tabs enabled above):
// the estProfile helical + tabbed-bottom + estFinish helical
// surface in one layer.
function throughCut(rings: ReturnType<typeof ring>[]): PlanInputLayer {
  return {
    layer: "THROUGH_CUT",
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: 11.9,
    est: {
      depth_mm: 11.9,
      perimeter_mm: 245.349,
      loop_count: 2,
      shrink: 14.283,
      loop_rings: rings,
    },
  };
}
const ABSENT = [ring(35.4, 8), ring(209.949, 2 * Math.PI)];

describe("THROUGH_CUT ring bbox: no reader, no emission (decision pin)", () => {
  test("stored/hand ring bbox never moves estProfile/estFinish", () => {
    const baseProfile = estProfile(throughCut(ABSENT), tool, st);
    const baseFinish = estFinish(throughCut(ABSENT), tool, st, []);
    // Measured on base: 49.682625100914244 / 15.606548802682891;
    // + capramp3d 2 contours x 0.015782 = 49.714189 (chunk38).
    expect(baseProfile).toBeCloseTo(49.71418897851764, 12);
    expect(baseFinish).toBeCloseTo(15.606548802682891, 12);
    const variants: Record<string, ReturnType<typeof ring>[]> = {
      valid: [ring(35.4, 8, [0, 0, 10, 10]), ring(209.949, 2 * Math.PI, [20, 0, 80, 60])],
      huge: [
        ring(35.4, 8, [-1e6, -1e6, 1e6, 1e6]),
        ring(209.949, 2 * Math.PI, [-1e6, -1e6, 1e6, 1e6]),
      ],
      nan: [ring(35.4, 8, [NaN, 0, 10, 10]), ring(209.949, 2 * Math.PI, [20, 0, 80, 60])],
      inverted: [ring(35.4, 8, [10, 10, 0, 0]), ring(209.949, 2 * Math.PI, [80, 60, 20, 0])],
      inf: [
        ring(35.4, 8, [-Infinity, -Infinity, Infinity, Infinity]),
        ring(209.949, 2 * Math.PI, [0, 0, 1, 1]),
      ],
    };
    for (const rings of Object.values(variants)) {
      // Exact equality: bogus/huge bbox proves no containment,
      // invents no clip, and moves no price on this surface.
      expect(estProfile(throughCut(rings), tool, st)).toBe(baseProfile);
      expect(estFinish(throughCut(rings), tool, st, [])).toBe(baseFinish);
    }
  });

  test("sibling step-edge guard reads layer bbox, not ring bbox", () => {
    // Two R30 pocket loops, loop 0 island-clipped (gap 5):
    // subtraction prices the clean loop alone (12.203) with no
    // sibling; a bbox-less THROUGH_CUT sibling blocks the
    // proof (30.897, conservative stepPossible). A far ring
    // bbox on that sibling changes nothing — only a far
    // layer bbox restores the subtraction.
    const pocket: PlanInputLayer = {
      layer: "POCKET_D8.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 8,
      floor_z: 0,
      est: {
        perimeter_mm: 376.992,
        depth_mm: 8,
        loop_count: 2,
        shrink: 12.566,
        bbox_mm: [20, 20, 200, 80],
        loop_rings: [
          { perim_mm: 188.496, shrink: 6.283, notches: [], collapse_mm: 30, bbox_mm: [20, 20, 80, 80] },
          { perim_mm: 188.496, shrink: 6.283, notches: [], collapse_mm: 30, bbox_mm: [140, 20, 200, 80] },
        ],
        island_count: 1,
        islands: [
          {
            perim_mm: 62.832,
            bbox_mm: [55, 40, 75, 60],
            start_mm: [75, 50],
            outward_mm: [1, 0],
            loop_index: 0,
            wall_gap_mm: 5,
          },
        ],
      },
    };
    const tcSibling = (est: PlanInputLayer["est"]): PlanInputLayer => ({
      layer: "THROUGH_CUT",
      operation: "profile",
      part: "P01",
      start_depth: 0,
      cut_depth: 8,
      est,
    });
    const fresh = tcSibling({
      perimeter_mm: 68,
      loop_count: 1,
      loop_rings: [{ perim_mm: 68, shrink: 8, notches: [], collapse_mm: 4 }],
    });
    const ringBboxOnly = tcSibling({
      perimeter_mm: 68,
      loop_count: 1,
      loop_rings: [
        { perim_mm: 68, shrink: 8, notches: [], collapse_mm: 4, bbox_mm: [500, 500, 520, 520] },
      ],
    });
    const layerBboxFar = tcSibling({
      perimeter_mm: 68,
      loop_count: 1,
      bbox_mm: [500, 500, 520, 520],
    });
    expect(estFinish(pocket, tool, st, [])).toBeCloseTo(12.203, 3);
    expect(estFinish(pocket, tool, st, [fresh])).toBeCloseTo(30.897, 3);
    expect(estFinish(pocket, tool, st, [ringBboxOnly])).toBeCloseTo(30.897, 3);
    expect(estFinish(pocket, tool, st, [layerBboxFar])).toBeCloseTo(12.203, 3);
  });
});

const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 0, hole_not_from_top: 0, no_plan: 0, pocket_not_from_top: 0,
    post_cnc_3d: 0, post_decision_needed: 0, post_drill_press: 0,
    post_hand_router: 0, post_router_table: 0,
  },
  orientation_tie_minutes: 0,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null, finish_allowance_mm: 0, finish_corners: false,
    max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
    spindle_rpm: 18000, standard_endmills_in: [], standard_endmills_mm: [],
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

describe("classifier: THROUGH_CUT ring bbox-less, island pocket ring carries bbox", () => {
  let kernel: Kernel;
  const teardown = createKernelTeardown();
  beforeAll(async () => {
    kernel = await createKernel();
  });
  afterAll(() => {
    teardown.dispose(kernel);
  });

  async function classify(fixture: string) {
    const repo = new URL("../../", import.meta.url).pathname;
    const dir = join(repo, "..", "tmp-scratch", "v426throughcutringbbox", `cls-test-${fixture}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    return teardown.track(classifyStep(kernel, join(repo, `test/${fixture}.step`), CONFIG, jobDirFromPath(dir)));
  }

  test("machined THROUGH_CUT: layer bbox emitted, ring bbox absent (decision pin)", async () => {
    // Suite-debt chunk L: v426descriptorbbox3dp exact bbox
    // emission superseded the absent layer-bbox pin.
    const r = await classify("machined");
    const tc = r.parts[0]!.layers.find((l) => l.layer === "THROUGH_CUT")!;
    expect(tc.est.bbox_mm).toEqual([-48, 18, -22, 26]);
    expect(tc.est.loop_rings).toHaveLength(1);
    expect(tc.est.loop_rings![0]!.bbox_mm).toBeUndefined();
    expect(Object.keys(tc.est.loop_rings![0]!).sort()).toEqual(
      ["collapse_mm", "lobe_collapse_mm", "min_width_mm", "notches", "perim_mm", "shrink"],
    );
  }, 60_000);

  test("f13 island pocket ring bbox unmoved (control)", async () => {
    const r = await classify("f13_step_circles");
    const layers = r.parts.flatMap((p) => p.layers);
    const island = layers.find((l) => l.layer === "POCKET_D6.00")!;
    expect(island.est.loop_rings![0]!.bbox_mm).toEqual([-50, -25, 0, 25]);
    const sibling = layers.find((l) => l.layer === "POCKET_D3.00")!;
    // In this tree pocket sibling rings are bbox-less too;
    // ringbboxemit (DONE awaiting stack) emits them — this
    // pin is THROUGH_CUT-scoped and must not block that.
    expect(sibling.est.loop_rings).toHaveLength(2);
  }, 60_000);
});
