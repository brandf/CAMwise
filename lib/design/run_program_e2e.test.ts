// V5.2 brepjs design-program verify loop — END-TO-END proof
// (v428brepverify).
//
// Brandon Dec 23: V5 verification is end-to-end testing; unit
// tests alone do not count. This leg is the proof: the real
// container Bottom, re-authored as a .brep.ts design program
// (lib/design/programs/container-bottom.brep.ts), runs
// through runProgram (build -> verify solid -> STEP export
// to scratch), and that STEP is fed as a job source through
// the existing pipeline stages (classify -> orient -> layout
// -> plan) on a scratch job dir, producing a plan. The
// exported STEP's classification is compared against the
// bench container job's Bottom (P01) part facts.
//
// Named deltas vs the bench job (no silent mismatch):
//   * frame: the program is centre-origin (disc centre at
//     0,0, base z=0); the bench P01 sits sheet-frame at
//     layout (27.7, 27.7), centre (77.7, 77.7). Hole centres
//     are compared relative to each part's centre.
//   * job shape: the bench job carries Bottom+Top; this leg
//     plans the Bottom alone, so layout position, suggested
//     sheet, and plan seconds are NOT compared to the bench
//     job — part facts (footprint, height, holes, pocket,
//     layer set) are. Measured fresh: single-part layout
//     (24.525, 24.525) with EM9.53 profile tool (bench:
//     (27.7, 27.7), EM12.70 for the pair), suggested
//     150x150x12, Plan A 149.3 s cutting + 300 s change.
//     The .525 layout offset also puts hole centres on a
//     classifier 2 dp rounding boundary (116.53 sheet-frame
//     = 42.01 relative vs bench 42.00), so relative hole
//     centres compare within the classifier's 0.01 mm
//     rounding, dia/kind exact.
//   * a FACING layer may appear in the fresh job (the bench
//     job's stored layers predate it); non-facing layers are
//     compared exactly.
//
// Verify-first (base f5bf67f0): grep brepjs|run_program|
// runProgram over lib/server/scripts/test/package.json/
// bun.lock = 0 hits — no brepjs dep, no .brep.ts, no design
// surface. occt-wasm init today: lib/kernel/kernel.ts
// createKernel() -> OcctKernel.init with the quiet-print
// Emscripten factory; the kernel is a caller-owned value,
// not a singleton. M2 registers brepjs over that same raw
// kernel (single instance) and refuses a second kernel.
//
// Hostile cases: a broken .brep.ts (build throws) fails
// design_program_invalid and writes no STEP; a program
// producing a compound of two disjoint solids (multi-solid,
// the non-manifold class BRepCheck alone passes) and one
// producing an empty solid are refused design_solid_invalid
// and write no STEP; offering a second kernel after
// registration is design_kernel_conflict.
//
// The bench job is gitignored (docs-v4/bench/runs/), so the
// job dir comes from CAMWISE_BREP_E2E_JOB_DIR when set, else
// the in-tree bench container job; absent fixture = named
// skip (item-G pattern), never a silent pass. The bench job
// is read-only here; the planned job lives in scratch.

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { CamwiseError, jobDirFromPath, type ResolvedConfig } from "../model/index.ts";
import { classify, layout, orient, plan, type StageContext } from "../pipeline/index.ts";
import { createKernelTeardown } from "../pipeline/kernel_teardown.ts";
import { runProgram } from "./index.ts";

const REPO = join(import.meta.dir, "..", "..");
const BOTTOM_PROGRAM = join(import.meta.dir, "programs", "container-bottom.brep.ts");
const BENCH_JOB_DIR =
  process.env.CAMWISE_BREP_E2E_JOB_DIR ??
  join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH = existsSync(join(BENCH_JOB_DIR, "job.json"));

// The stages-test config (Python DEFAULTS), duplicated as
// there: the plan must price under the same settings the
// bench/stages pins use.
const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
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
let scratch = "";
const teardown = createKernelTeardown();

// Explicit 60_000 hook timeout (kernel_hook_timeout_pin
// census form): createKernel first call under parallel load
// vs bun's 5 s default.
beforeAll(async () => {
  kernel = await createKernel();
  scratch = mkdtempSync(join(tmpdir(), "camwise-brep-e2e-"));
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** Run a hostile program written beside the real programs
 * (in-tree so its bare "brepjs" import resolves against the
 * repo's node_modules, exactly like a real program), and
 * return the named error it was refused with. Asserts no
 * STEP was written. */
async function hostileRefusal(name: string, source: string): Promise<string> {
  const programPath = join(
    import.meta.dir,
    "programs",
    `.hostile-${name}-${process.pid}.brep.ts`,
  );
  const stepPath = join(scratch, `hostile-${name}.step`);
  writeFileSync(programPath, source);
  try {
    await teardown.track(runProgram(programPath, { kernel, stepPath }));
    throw new Error(`hostile program ${name} was not refused`);
  } catch (e) {
    if (!(e instanceof CamwiseError)) throw e;
    expect(existsSync(stepPath)).toBe(false);
    return e.errorName;
  } finally {
    rmSync(programPath, { force: true });
  }
}

describe("V5.2 brepjs e2e: container Bottom program -> STEP -> classify+plan", () => {
  test.skipIf(!HAVE_BENCH)(
    "Bottom .brep.ts verifies, exports STEP, plans as a job matching bench P01 facts",
    async () => {
      const bench = JSON.parse(
        readFileSync(join(BENCH_JOB_DIR, "job.json"), "utf-8"),
      ) as any;
      const benchBottom = bench.parts.find((p: any) => p.name === "P01_P01");
      expect(benchBottom).toBeDefined();

      // 1. run_program: build + verify + STEP to scratch.
      const stepPath = join(scratch, "container-bottom.step");
      const result = await teardown.track(
        runProgram(BOTTOM_PROGRAM, { kernel, stepPath }),
      );
      expect(result.solid_count).toBe(1);
      expect(result.stepPath).toBe(stepPath);
      expect(existsSync(stepPath)).toBe(true);
      expect(result.step).toContain("ISO-10303-21");
      // Analytic volume: R50x12 disc - R30x6 pocket -
      // 8x D5x12 holes (measured bench P01 solid:
      // 75398.223686 mm^3).
      const analytic =
        Math.PI * 50 ** 2 * 12 -
        Math.PI * 30 ** 2 * 6 -
        8 * Math.PI * 2.5 ** 2 * 12;
      expect(Math.abs(result.volume_mm3 - analytic)).toBeLessThan(0.01);
      expect(result.bbox_mm.xmin).toBeCloseTo(-50, 6);
      expect(result.bbox_mm.ymin).toBeCloseTo(-50, 6);
      expect(result.bbox_mm.zmin).toBeCloseTo(0, 6);
      expect(result.bbox_mm.xmax).toBeCloseTo(50, 6);
      expect(result.bbox_mm.ymax).toBeCloseTo(50, 6);
      expect(result.bbox_mm.zmax).toBeCloseTo(12, 6);
      // Disc wall + top annulus + base + pocket wall/floor +
      // 8 hole walls = 13 faces, as the bench P01 solid.
      expect(result.face_count).toBe(13);
      // The loop iterates: a second run of the same program
      // in the same process (same registered kernel, fresh
      // module load) verifies identically, STEP returned
      // without a file when stepPath is absent.
      const rerun = await teardown.track(
        runProgram(BOTTOM_PROGRAM, { kernel }),
      );
      expect(rerun.stepPath).toBeNull();
      expect(rerun.volume_mm3).toBe(result.volume_mm3);
      expect(rerun.face_count).toBe(13);

      // 2. The exported STEP as job source through the real
      // pipeline stages on a scratch job dir.
      const dir = jobDirFromPath(join(scratch, "bottom-job"));
      const ctx: StageContext = { kernel, config: CONFIG, dir };
      const job = await teardown.track(
        (async () => {
          let j = await classify(ctx, stepPath);
          j = await orient(ctx, j, { auto: true });
          j = layout(ctx, j, { auto: true });
          j = plan(ctx, j, { auto: true });
          return j;
        })(),
      );

      // 3. Classification vs bench Bottom part facts.
      expect(job.parts.length).toBe(1);
      const part = job.parts[0]!;
      expect(part.footprint_mm).toEqual(benchBottom.footprint_mm);
      expect(part.height_mm).toBe(benchBottom.height_mm);
      expect(part.pocket_count).toBe(benchBottom.pocket_count);
      expect(part.holes.length).toBe(benchBottom.holes.length);
      // Hole centres relative to part centre (frame delta
      // named in the header): bench holes are sheet-frame,
      // centre = layout + footprint/2.
      const benchLayout = bench.layout.find((l: any) => l.name === "P01_P01");
      const benchCx = benchLayout.x_mm + benchBottom.footprint_mm[0] / 2;
      const benchCy = benchLayout.y_mm + benchBottom.footprint_mm[1] / 2;
      const rel = (holes: any[], cx: number, cy: number) =>
        holes
          .map((h) => [h.cx - cx, h.cy - cy, h.dia, h.kind] as const)
          .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const partCx = part.stock.x_min + part.footprint_mm[0] / 2;
      const partCy = part.stock.y_min + part.footprint_mm[1] / 2;
      const freshRel = rel(part.holes, partCx, partCy);
      const benchRel = rel(benchBottom.holes, benchCx, benchCy);
      expect(freshRel.length).toBe(benchRel.length);
      freshRel.forEach((h, i) => {
        const want = benchRel[i]!;
        // Within classifier 2 dp rounding (header delta).
        expect(Math.abs(h[0] - want[0])).toBeLessThanOrEqual(0.011);
        expect(Math.abs(h[1] - want[1])).toBeLessThanOrEqual(0.011);
        expect(h[2]).toBe(want[2]);
        expect(h[3]).toBe(want[3]);
      });
      // Non-facing layer set equals the bench Bottom's.
      const layerSuffix = (l: string) => l.replace(/^P\d\d_[^_]+__/, "");
      const freshLayers = job.layers
        .filter((l) => l.operation !== "facing")
        .map((l) => layerSuffix(l.layer))
        .sort();
      expect(freshLayers).toEqual([...benchBottom.layers].sort());
      // Pocket depth: bench POCKET_D6.00 floor at z=6 in a
      // 12 mm part; the fresh pocket layer carries the same.
      const pocket = job.layers.find((l) => l.operation === "pocket")!;
      expect(pocket.cut_depth).toBe(6);

      // 4. A real plan was produced over those layers.
      expect(job.tool_plan.error).toBeNull();
      const chosen = job.tool_plan.plans.find(
        (p) => p.id === job.tool_plan.chosen,
      )!;
      expect(chosen).toBeDefined();
      // Measured fresh Plan A (single Bottom, stages config):
      // 153.2 s cutting + one 300 s tool change
      // (v428adaptivedefault: 149.3 -> 154.3, adaptive
      // default ON pocket morph pricing;
      // v428fullpasspinsweep: -> 153.2, v428chipthinning
      // morph feed-up missed by its sweep).
      expect(chosen.cutting_seconds).toBeCloseTo(153.2, 6);
      expect(chosen.change_seconds).toBe(300);
      const plannedOps = new Set(chosen.layers.map((l: any) => l.operation));
      expect(plannedOps.has("drill")).toBe(true);
      expect(plannedOps.has("pocket")).toBe(true);
      expect(plannedOps.has("profile")).toBe(true);
    },
    120_000,
  );

  test("hostile: broken program fails named, exports no STEP", async () => {
    const name = await hostileRefusal(
      "broken",
      `export default function build(): never {\n  throw new Error("boom from program");\n}\n`,
    );
    expect(name).toBe("design_program_invalid");
  }, 60_000);

  test("hostile: compound of two disjoint solids refused, no STEP", async () => {
    const name = await hostileRefusal(
      "compound",
      [
        `import { box, fuse, translate, unwrap } from "brepjs";`,
        `export default function build() {`,
        `  return unwrap(fuse(box(10, 10, 10), translate(box(10, 10, 10), [30, 0, 0])));`,
        `}`,
        ``,
      ].join("\n"),
    );
    expect(name).toBe("design_solid_invalid");
  }, 60_000);

  test("hostile: empty solid (cut by itself) refused, no STEP", async () => {
    const name = await hostileRefusal(
      "empty",
      [
        `import { box, cut, unwrap } from "brepjs";`,
        `export default function build() {`,
        `  return unwrap(cut(box(10, 10, 10), box(10, 10, 10)));`,
        `}`,
        ``,
      ].join("\n"),
    );
    expect(name).toBe("design_solid_invalid");
  }, 60_000);

  test("hostile: second kernel after registration is a named conflict", async () => {
    const otherKernel = await createKernel();
    try {
      const stepPath = join(scratch, "conflict.step");
      await teardown.track(
        runProgram(BOTTOM_PROGRAM, { kernel: otherKernel, stepPath }),
      );
      throw new Error("second kernel was not refused");
    } catch (e) {
      if (!(e instanceof CamwiseError)) throw e;
      expect(e.errorName).toBe("design_kernel_conflict");
      expect(existsSync(join(scratch, "conflict.step"))).toBe(false);
    } finally {
      otherKernel[Symbol.dispose]();
    }
  }, 60_000);
});
