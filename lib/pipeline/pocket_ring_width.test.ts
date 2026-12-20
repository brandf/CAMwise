// Pocket per-ring width (v426pocketringwidth,
// freshminwidthcensus §4.2 residual).
//
// Pocket est.min_width_mm is gap-folded twice over — the
// outline's narrowest passage (pocketNarrowestGap) and the
// island annulus gap both min-fold into the layer value — but
// the per-loop loop_rings record carries no width at all, so a
// future per-loop pocket tool picker reading loop_rings (the
// record every other per-loop consumer reads) cannot size a
// tool per loop: on a multi-loop layer it would see only the
// layer's narrowest width and over-restrict every wider
// sibling, and on a necked/island loop it cannot tell which
// loop the narrow width belongs to. The through-cut side
// already carries per-wire widths in loops[]; this is the
// pocket analogue on loop_rings.
//
// Census (base fbc6db86, 2026-12-11; probe in battery log):
// stored five jobs: 21 pocket layers, loop_rings absent on
// every one (pre-regen records), 3 necked/island rows
// (kookabus P02 D0.60 mw 0.913 vs bbox-min 25.626, 11 loops;
// kookabus P03 D4.20 mw 1.5 vs 30, 2 loops; real_container
// P01 D1.50 mw 5.03 vs 46), 3 multi-loop rows. Fresh classify
// (check mode): machined pockets mw 20 / 37 (bbox-min 40 —
// gap-folded) / 20, container circles 60 / 60, kookabus P02
// D0.60 mw 0.402 over 11 rings, P03 D4.20 mw 1.5 over 2
// rings — every ring record widthless on base.
//
// Fix shape: optional min_width_mm on LoopRingFit, emitted on
// pocket rings as min(bbox min side, outline gap), then
// min-folded by the island annulus gap on the carrying loop —
// exactly the two folds est.min_width_mm gets, per ring, so
// min over rings == est.min_width_mm on a fresh layer.
// Through-cut loop_rings stay widthless (loops[] is that
// record). No consumer reads the field today, so no price
// moves; absent = old record. Hostile stored widths drop at
// the sanitize/translate seams (nested_bbox pattern).
//
// Run: bun test lib/pipeline/pocket_ring_width.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, mergeLayerEstimate } from "./classify.ts";
import { sanitizeLoopRings, translateLoopRings } from "./nested_bbox.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import type { LayerEstimate, LoopRingFit } from "../model/index.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const BENCH = join(REPO, "docs-v4/bench/runs/jobs");
const SCRATCH = join(
  process.env.HOME!,
  "workspace/tmp-scratch/v426pocketringwidth-test",
);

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

const ring = (extra: object = {}): LoopRingFit =>
  ({
    perim_mm: 100,
    shrink: 6,
    notches: [],
    collapse_mm: 10,
    start_mm: [1, 2],
    ...extra,
  }) as LoopRingFit;
const widthOf = (r: LoopRingFit): unknown =>
  (r as { min_width_mm?: unknown }).min_width_mm;

describe("stored five-job pocket census (fixtures read-only)", () => {
  test("21 pocket layers, no loop_rings, 3 necked, 3 multi-loop", () => {
    let pockets = 0;
    let rings = 0;
    const necked: string[] = [];
    const multi: string[] = [];
    for (const job of [
      "container",
      "eight_parts",
      "kookabus",
      "machined",
      "real_container_auto",
    ]) {
      const doc = JSON.parse(readFileSync(join(BENCH, job, "job.json"), "utf8"));
      for (const layer of doc.layers) {
        if (layer.operation !== "pocket") continue;
        pockets++;
        const est = layer.est ?? {};
        rings += (est.loop_rings ?? []).length;
        const bb = est.bbox_mm;
        if (
          bb &&
          est.min_width_mm !== undefined &&
          est.min_width_mm < Math.min(bb[2] - bb[0], bb[3] - bb[1]) - 1e-9
        ) {
          necked.push(`${job}:${layer.layer}:${est.min_width_mm}`);
        }
        if ((est.loop_count ?? 1) > 1) {
          multi.push(`${job}:${layer.layer}:${est.loop_count}`);
        }
      }
    }
    expect(pockets).toBe(21);
    expect(rings).toBe(0);
    expect(necked).toEqual([
      "kookabus:P02_P02__POCKET_D0.60:0.913",
      "kookabus:P03_P03__POCKET_D4.20:1.5",
      "real_container_auto:P01_P01__POCKET_D1.50:5.03",
    ]);
    expect(multi).toEqual([
      "kookabus:P01_P01__POCKET_D13.80:2",
      "kookabus:P02_P02__POCKET_D0.60:11",
      "kookabus:P03_P03__POCKET_D4.20:2",
    ]);
  });
});

describe("hostile stored ring widths (sanitize/translate/merge seams)", () => {
  const hostile = [NaN, -5, 0, Infinity, 1e9, 10001, "5", null];

  test("sanitize drops hostile widths, keeps legit, absent stays absent", () => {
    const out = sanitizeLoopRings([
      ring({ min_width_mm: 3.5 }),
      ring(),
      ...hostile.map((w) => ring({ min_width_mm: w })),
    ]);
    expect(out.map(widthOf)).toEqual([
      3.5,
      undefined,
      ...hostile.map(() => undefined),
    ]);
    // Positional against loop_count: records never drop.
    expect(out.length).toBe(2 + hostile.length);
  });

  test("translate: width is translation-invariant, hostile drops (cross-shift)", () => {
    const out = translateLoopRings(
      [ring({ min_width_mm: 3.5 }), ring({ min_width_mm: NaN })],
      100.25,
      -40.5,
    );
    expect(widthOf(out[0]!)).toBe(3.5);
    expect(out[0]!.start_mm).toEqual([101.25, -38.5]);
    expect(widthOf(out[1]!)).toBeUndefined();
  });

  test("merge concatenates widths in loop order, hostile dropped", () => {
    const e0: LayerEstimate = {
      min_width_mm: 1.5,
      loop_rings: [ring({ min_width_mm: 1.5 })],
    };
    mergeLayerEstimate(e0, {
      min_width_mm: 20,
      loop_rings: [ring({ min_width_mm: 20 }), ring({ min_width_mm: -1 })],
    });
    expect(e0.loop_rings!.map(widthOf)).toEqual([1.5, 20, undefined]);
    expect(e0.min_width_mm).toBe(1.5);
  });
});

let kernel: Kernel;
const teardown = createKernelTeardown();

// Explicit 60_000 hook timeout (v426hooktimeoutcensus);
// record in kernel_hook_timeout_pin.test.ts.
beforeAll(async () => {
  kernel = await createKernel();
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

async function classify(rel: string, extra: object = {}) {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  const result = await teardown.track(classifyStep(
    kernel,
    join(REPO, rel),
    CONFIG,
    jobDirFromPath(dir),
    { mode: "check", ...extra },
  ));
  return result.parts[0]!;
}

describe("fresh classify: pocket rings carry the gap-folded width", () => {
  test("machined plain + gap-folded pockets; THROUGH_CUT rings stay widthless", async () => {
    const man = await classify("docs-v4/bench/runs/jobs/machined/inputs/input.step");
    const byName = new Map(man.layers.map((l) => [l.layer, l]));
    // D5.00 is the gap-fold witness: bbox-min 40, est mw 37 —
    // the ring must read 37 (the fold), not 40 (the bbox lie).
    for (const [name, mw] of [
      ["POCKET_D3.00", 20],
      ["POCKET_D5.00", 37],
      ["POCKET_D9.00_START5.00", 20],
    ] as const) {
      const est = byName.get(name)!.est;
      expect([name, est.min_width_mm]).toEqual([name, mw]);
      expect([name, est.loop_rings!.map(widthOf)]).toEqual([name, [mw]]);
    }
    const tc = byName.get("THROUGH_CUT")!.est;
    // HEAD nonrectslitwidth emits slit-capable TC ring width 8 (stale pin updated at drain composition)
    expect(tc.loop_rings!.map(widthOf)).toEqual([8]);
  }, 180_000);

  test("kookabus P03 multi-loop: every ring width present, min == layer mw", async () => {
    const man = await classify(
      "docs-v4/bench/runs/jobs/kookabus/parts/P03_P03.step",
    );
    const est = man.layers.find((l) => l.layer === "POCKET_D4.20")!.est;
    expect(est.min_width_mm).toBe(1.5);
    expect(est.loop_rings!.length).toBe(2);
    const widths = est.loop_rings!.map(widthOf) as number[];
    for (const w of widths) {
      expect(typeof w).toBe("number");
      expect(w).toBeGreaterThan(0);
    }
    expect(Math.min(...widths)).toBe(1.5);
  }, 180_000);

  test("island annulus: ring width is the annulus gap, not the outer bbox", async () => {
    // Concentric circles: annulus outer r25 (bbox-min 50),
    // island r15 — the pocket clears a 10 mm annulus, so the
    // island fold takes est mw to 10 and the ring must follow.
    const man = await classify("test/f13_step_circles.step", {
      normalizeZ: true,
    });
    const annulus = man.layers.find((l) => l.layer === "POCKET_D6.00")!;
    expect(annulus.est.island_count).toBe(1);
    expect(annulus.est.min_width_mm).toBeCloseTo(10, 9); // HEAD descriptor3dp unrounded fold
    expect(annulus.est.loop_rings!.map(widthOf)).toEqual([10]);
  }, 180_000);
});
