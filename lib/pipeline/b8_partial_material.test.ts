// B8 (V4.25 corpus-b8): `--material` is all-or-nothing.
// Bartop: one part (smallest dim 41.66 mm) kills the whole
// assembly at both Foreman and 4x8 sizes; no partial output,
// no list of fitting parts. Acceptance: a job for the fitting
// parts + a named list of the rest (F1 does not subsume it —
// nothing of multi-sheet splitting is built).
//
// The fix is orientation-aware: "fitting" means some axis-
// aligned orientation fits the material (smallest dim), not
// the as-is Z height — the Bartop P01/P02 panels are 518 mm
// tall as-is and 19.05 mm in the searched orientation, so an
// as-is gate would wrongly exclude the two main panels (the
// V3 flow searches first; V4 stages classify as-is first).
// Per-part fit failures (classify pre-pass, orientation
// search, prepare-phase check) become exclusions recorded on
// the job as `excluded_parts`; the fitting parts plan, pack,
// and toolplan as a normal job. All parts excluded is still
// a hard fit_error (no job); assembly-level pack failures
// stay hard errors (F1 territory). The single-part path is
// untouched: one part that does not fit has no partial job.
//
// Fixture: eight_parts (8 solids, measured first-hand):
//   solid  min dim   searched height at 19 mm
//   1       8.00      8    2  6.00  6    3  10.00 10
//   4       8.00      8    5  12.00 12   6  10.00 10
//   7       12.00     12 (12x20x30 — fits at 19, NOT at 11)
//   8       15.00     15
// So at 500x300x11: 5 fit (1,2,3,4,6), 3 excluded (5,7,8);
// at 500x300x19: all 8 fit (solid 7 lays flat at 12); at
// 500x300x5: none fits -> fit_error. The 11 mm case's
// P-numbers come from the footprint re-sort (largest first,
// stable): s6,s8,s3,s1,s2,s4,s5,s7 -> job P01=s6, P03=s3,
// P04=s1, P05=s2, P06=s4; excluded P02=s8, P07=s5, P08=s7.
//
// Run: bun test lib/pipeline/b8_partial_material.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import type { Job } from "../model/job.ts";
import { CamwiseError } from "../model/index.ts";
import { classifyStep } from "./classify.ts";
import { compareSortKey, solidSortKey } from "./multipart.ts";
import {
  classify,
  layout,
  matchPartsByStock,
  orient,
  plan,
  type PipelineOptions,
  type StageContext,
} from "./stages.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = join(tmpdir(), "b8-partial-material-test");

// The stages parity runner's config (Python DEFAULTS:
// spindle 20000, standard endmill sizes, real penalties,
// tie 0.5 min) — with the material set per run, the way the
// CLI's resolved config carries --material.
const BASE_CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  // F11 (merge-turn stack fix): ResolvedConfig.cut_direction is required
  // since the f11cfg slice; the b8 test literal predates it (the b8 branch
  // was cut from 0b718f0, before f11cfg landed on the stack base).
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 25.0,
    hole_not_from_top: 0.5,
    no_plan: 60.0,
    pocket_not_from_top: 5.0,
    post_cnc_3d: 30.0,
    post_decision_needed: 5.0,
    post_drill_press: 3.0,
    post_hand_router: 3.0,
    post_router_table: 2.0,
  },
  orientation_tie_minutes: 0.5,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null,
    finish_allowance_mm: 0.5,
    finish_corners: true,
    max_corner_radius_mm: null,
    max_plans: 3,
    plunge_mm_s: null,
    spindle_rpm: 20000,
    standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
    standard_endmills_mm: [1.0, 0.8, 0.5],
    stepdown_mm: 3.0,
    stepover_pct: 40,
    tool_change_seconds: 300,
    tabs: { enabled: true, count: 4, length_mm: 5.0, thickness_mm: 3.0 },
    max_endmill_ratio: 1 / 6,
    max_endmill_floor_mm: 6.35,
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

let kernel: Kernel;
// Leg-timeout-safe teardown (v426dispose16suites): a
// timed-out leg keeps a live kernel until it settles;
// normal teardown still disposes synchronously.
const teardown = createKernelTeardown();

beforeAll(async () => {
  kernel = await createKernel();
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
}, 60000);

afterAll(() => {
  teardown.dispose(kernel);
});

/** Run classify -> orient -> layout -> plan on a fixture
 * STEP with the given material (the CLI's stages path). */
async function runStages(tag: string, step: string, material: string): Promise<Job> {
  const dir = jobDirFromPath(join(TMP, tag));
  const config: ResolvedConfig = { ...BASE_CONFIG, material };
  const ctx: StageContext = { kernel, config, dir };
  const opts: PipelineOptions = { auto: true, material };
  return teardown.track(
    (async (): Promise<Job> => {
      let job = await classify(ctx, join(REPO, step), { mode: "full" });
      job = await orient(ctx, job, opts);
      job = layout(ctx, job, opts);
      job = plan(ctx, job, opts);
      return job;
    })(),
  );
}

describe("corpus-b8: partial material fit", () => {
  test("eight_parts at 500x300x11: 5-part job + 3 named exclusions", async () => {
    const job = await runStages("eight-11", "test/eight_parts.step", "500x300x11");
    // The fitting parts plan, pack, and toolplan as a job.
    expect(job.parts.map((p) => p.name)).toEqual([
      "P01_P01",
      "P03_P03",
      "P04_P04",
      "P05_P05",
      "P06_P06",
    ]);
    for (const p of job.parts) expect(p.height_mm).toBeLessThanOrEqual(11.05);
    expect(job.layout.length).toBe(5);
    expect(job.tool_plan.chosen).not.toBe("");
    // The rest are named, with the reason each does not fit.
    expect(job.excluded_parts?.map((e) => e.part)).toEqual(["P02_P02", "P07_P07", "P08_P08"]);
    const reasons = (job.excluded_parts ?? []).map((e) => e.reason).join(" | ");
    expect(reasons).toContain("smallest part dimension 15.00 mm");
    expect(reasons).toContain("smallest part dimension 12.00 mm");
    expect(job.material).toEqual({ x: 500, y: 300, thickness: 11 });
  }, 120000);

  test("eight_parts at 500x300x19: all 8 fit — the 12x20x30 part lays flat at 12", async () => {
    const job = await runStages("eight-19", "test/eight_parts.step", "500x300x19");
    expect(job.parts.length).toBe(8);
    expect(job.excluded_parts).toBeUndefined();
    expect(job.tool_plan.chosen).not.toBe("");
  }, 120000);

  test("eight_parts at 500x300x5: none fits — still a hard fit_error, no job", async () => {
    let err: unknown = null;
    try {
      await runStages("eight-5", "test/eight_parts.step", "500x300x5");
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CamwiseError);
    expect((err as CamwiseError).errorName).toBe("fit_error");
    expect((err as CamwiseError).message).toContain("no part fits material");
  }, 120000);

  test("single-part path unchanged: test_part at 30x30x5 still refuses", async () => {
    const dir = jobDirFromPath(join(TMP, "single-30x30x5"));
    let err: unknown = null;
    try {
      await teardown.track(classifyStep(kernel, join(REPO, "test/test_part.step"), BASE_CONFIG, dir, {
        mode: "full",
        material: "30x30x5",
      }));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CamwiseError);
    expect((err as CamwiseError).errorName).toBe("fit_error");
    expect((err as CamwiseError).message).toContain(
      "part does not fit material 30.0 x 30.0 x 5.0 mm: height 12.00 mm > material thickness 5.00 mm",
    );
  });

  test("Bartop match: all 18 solids match their classified parts", async () => {
    // Pre-existing blocker found by the B8 proof: matchPartsByStock
    // compared the kernel bbox against the 3 dp-rounded stock with
    // a 1e-6 tolerance, so Bartop (true bboxes not 3 dp-clean; max
    // gap 5.0e-4) failed orient() with internal_error before the
    // search ran — on the base tree, with or without --material.
    // The corpus STEP is read read-only (sha256-pinned).
    const step = process.env.CAMWISE_CORPUS
      ? `${process.env.CAMWISE_CORPUS}/jobs/b2six-bartop/inputs/input.step`
      : "/home/hatch/workspace/scratch-bartop/bartop-job/inputs/input.step";
    expect(existsSync(step)).toBe(true);
    const sha = createHash("sha256").update(readFileSync(step)).digest("hex");
    expect(sha).toBe("717f2d989f4b80ee7e94071b8f2c9a78d24d0dc50b6448436d6c25acc89b6a8c");
    const dir = jobDirFromPath(join(TMP, "bartop-match"));
    const res = await teardown.track(classifyStep(kernel, step, BASE_CONFIG, dir, { mode: "manifest" }));
    expect(res.job.parts.length).toBe(18);
    const data = readFileSync(step);
    const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    const shape = kernel.importStep(bytes);
    const solids = kernel.getSubShapes(shape, "solid");
    const sorted = [...solids].sort((a, b) =>
      compareSortKey(solidSortKey(kernel, a), solidSortKey(kernel, b)),
    );
    const matched = matchPartsByStock(kernel, sorted, res.job.parts, step);
    expect(matched.length).toBe(18);
    expect(new Set(matched.map((p) => p.name)).size).toBe(18);
    // The match is by bbox value — spot-check the twin panels
    // (identical dims, different scene positions) match distinctly.
    expect(matched.map((p) => p.name).sort()).toEqual(
      Array.from({ length: 18 }, (_, i) => `P${String(i + 1).padStart(2, "0")}_P${String(i + 1).padStart(2, "0")}`),
    );
  }, 120000);
});
