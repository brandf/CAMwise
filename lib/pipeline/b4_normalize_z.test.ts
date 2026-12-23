// B4 (V4.25): classifyStep's `normalizeZ` option — the mechanism
// behind the single-part normalization. Translating the solid to
// z_min = 0 before classifySolid runs regenerates the manifest in
// the bottom-aligned frame (z_top = height, stock 0..height, every
// floor_z >= 0) while the DXF — XY-only — is byte-identical, and
// multi-solid calls are untouched (the gate is single-solid only).
//
// Run: bun test lib/pipeline/b4_normalize_z.test.ts (~25 s; the
// collet classify alone is ~5 s).
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = join(tmpdir(), "b4-normalize-test");

// The parity runner's default config (lib/pipeline/classify.test.ts):
// no material, tol 0.01, no min-tool, no --only.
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
// Leg-timeout-safe teardown (v426dispose16suites): a
// timed-out leg keeps a live kernel until it settles;
// normal teardown still disposes synchronously.
const teardown = createKernelTeardown();

// Explicit 60_000 hook timeout (v426hooktimeoutcensus):
// createKernel first call 7.8-8.0 s under parallel load vs
// bun's 5 s default; record in kernel_hook_timeout_pin.test.ts.
beforeAll(async () => {
  kernel = await createKernel();
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

async function classify(
  tag: string,
  stepPath: string,
  opts: { normalizeZ?: boolean } = {},
): Promise<{ manifest: PartManifest; dxfText: string; report: string }> {
  const jobDir = join(TMP, tag);
  rmSync(jobDir, { recursive: true, force: true });
  mkdirSync(jobDir, { recursive: true });
  const result = await teardown.track(classifyStep(kernel, stepPath, CONFIG, jobDirFromPath(jobDir), opts));
  const man = result.parts[0]!;
  const stem = stepPath.replace(/\.step$/i, "").split("/").pop()!;
  // Single-solid parts are named by the STEP stem; multi-solid
  // parts are P<nn>_P<nn> — this helper only reads part 0.
  const partDir = join(jobDir, "parts", result.parts.length === 1 ? stem : "P01_P01");
  return {
    manifest: man,
    dxfText: readFileSync(join(partDir, `${result.parts.length === 1 ? stem : "P01_P01"}.dxf`), "utf8"),
    report: readFileSync(join(partDir, "report.md"), "utf8"),
  };
}

function expectNormalized(man: PartManifest, height: number): void {
  expect(man.z_top).toBe(height);
  expect(man.stock.z_min).toBe(0);
  expect(man.stock.z_max).toBe(height);
  expect(man.stock.thickness).toBe(height);
  for (const L of man.layers) {
    expect(L.floor_z === undefined || L.floor_z >= 0).toBe(true);
  }
}

describe("corpus-b4: classifyStep normalizeZ", () => {
  test("ring normalizes to z 0..8 with the real 1 mm facing", async () => {
    const { manifest } = await classify(
      "ring-norm",
      join(REPO, "test/external/6inRing.step"),
      { normalizeZ: true },
    );
    expectNormalized(manifest, 8);
    const facing = manifest.layers.find((L) => L.operation === "facing");
    expect(facing).toBeDefined();
    expect(facing!.cut_depth).toBe(1);
    expect(facing!.floor_z).toBe(8);
  }, 60000);

  test("case normalizes to z 0..22 with no facing at classify time", async () => {
    const { manifest } = await classify(
      "case-norm",
      join(REPO, "test/external/18650case.step"),
      { normalizeZ: true },
    );
    expectNormalized(manifest, 22);
    // Suggested 22 mm stock - 22 mm height = 0 excess: no facing
    // layer is emitted at classify time (the phantom facing the
    // base plan grew came from plan()'s fix-up on the raw z_top).
    expect(manifest.layers.some((L) => L.operation === "facing")).toBe(false);
  }, 60000);

  test("collet normalizes to z 0..30 with the real 1 mm facing", async () => {
    const { manifest } = await classify(
      "collet-norm",
      join(REPO, "test/external/ColletWrench.step"),
      { normalizeZ: true },
    );
    expectNormalized(manifest, 30);
    const facing = manifest.layers.find((L) => L.operation === "facing");
    expect(facing).toBeDefined();
    expect(facing!.cut_depth).toBe(1);
    expect(facing!.floor_z).toBe(30);
  }, 60000);

  test("without the flag the raw frame is unchanged (control)", async () => {
    const { manifest } = await classify("ring-raw", join(REPO, "test/external/6inRing.step"));
    expect(manifest.z_top).toBe(1);
    expect(manifest.stock.z_min).toBe(-7);
    expect(manifest.stock.z_max).toBe(1);
  }, 60000);

  test("the DXF is byte-identical with/without the shift (XY-only)", async () => {
    const a = await classify("ring-dxf-a", join(REPO, "test/external/6inRing.step"), {
      normalizeZ: true,
    });
    const b = await classify("ring-dxf-b", join(REPO, "test/external/6inRing.step"));
    expect(a.dxfText).toBe(b.dxfText);
    // ... and the report's stock line is the normalized one.
    expect(a.report).toContain("Z 0.00..8.00");
    expect(b.report).toContain("Z -7.00..1.00");
  }, 60000);

  test("multi-solid calls are untouched by the flag", async () => {
    const jobDir = join(TMP, "container-norm");
    rmSync(jobDir, { recursive: true, force: true });
    mkdirSync(jobDir, { recursive: true });
    const result = await teardown.track(classifyStep(
      kernel,
      join(REPO, "test/container.step"),
      CONFIG,
      jobDirFromPath(jobDir),
      { normalizeZ: true },
    ));
    // The second solid spans raw z 12..22; the flag must not move
    // it (translating each solid would destroy their shared frame).
    expect(result.parts[1]!.z_top).toBe(22);
    expect(result.parts[1]!.stock.z_min).toBe(12);
  }, 60000);
});
