// pipeline/classify_prepass.test.ts — fresh kookabus
// plan -> toolpaths cost: the duplicate classify pre-pass
// (v428kookabustoolpathscost, Round 6).
//
// Verify-first on base v4 10d1ac9e (TMPDIR=tmp-scratch,
// node_modules copied boundaryraster sibling, never bun
// install; bench home copied read-only for the cmdPlan leg):
//   stored bench kookabus toolpathsEnvelope: 2.4 s solo
//     (333 ops, pre-census job) — generation is NOT the cost.
//   fresh cmdPlan (bench home) 172.8 s + cmdToolpaths 3.8 s
//     (522 ops, 108631 moves, Plan A 16691.7/2700, 51 layers)
//     at loadavg ~3-4.7 — the plan is the cost, toolpaths
//     are noise beside it.
//   phase probe (stages.test CONFIG, classify/orient/layout/
//     plan/convert, loadavg ~1.5-6): classify 53.8 + orient
//     65.0 + layout 3.6 + plan 3.8 + convert 62.5 = 188.7 s.
//     Three full classifications of the same 3 solids are
//     ~181 s (96%): classify() as-is, orient() bottom-aligned
//     re-classify, convertJobToManifest sheet-frame classify.
//     CPU profile of classify alone (50.1 s): offsetLoopSplit
//     43.5% inclusive (descriptor bands/trim/lobe fields),
//     STEP import 15.7%, readFaces 14.1%.
// Decomposition: classify()'s classification is a pure
// pre-pass when orient() follows immediately — orient()
// re-imports the STEP, matches parts by stock bbox, and
// replaces parts/layers/flags and every per-part artifact
// with its bottom-aligned re-classification. Nothing
// classify() measured survives orient() except part
// name/label/stock (the match key) and the job skeleton
// fields. A translation-reuse of the classify manifest in
// orient() is NOT byte-safe: P02/P03 bottom-align by
// dz=-11.9/+9, and flags/post_process/report carry absolute
// Z text (96/69 manifest lines differ, DXF identical) —
// rewriting that text is guessing. Removing the discarded
// classification is exact instead: classifyPrepass emits the
// skeleton (solids, names, stock bboxes, job fields, named
// step/material errors preserved) and orient() does the one
// authoritative local-frame classification. Standalone
// classify() (no flag) is unchanged full classification;
// convert's sheet-frame classify stays (merged DXF +
// cross-check + sheet-frame artifacts are its product).
// Callers that orient immediately opt in: runPlan/runCheck
// multi-part and runPipeline.
//
// v428validation4kookabus re-pin: kookabus Plan A
// 16691.7/2700/51 -> 108507.2/2400/48 (undercut
// ceilings D15/D17.5/D21.2 no longer censused/flown,
// island-clearance cavity tools; decomposition in
// lib/app/validation4_kookabus_census.test.ts, ==
// stages + validation-4 test24 pins).
//
// Legs: kookabus prepass skeleton + orient/layout/plan Plan A
// exact; container full-vs-prepass agreement (parts/layers/
// flags/layout/tool_plan + per-part artifact bytes); default
// classify still full; missing STEP / bad material named
// errors preserved on the light path.
//
// Run: bun test lib/pipeline/classify_prepass.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import { classify, layout, orient, plan, type StageContext } from "./stages.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";

const REPO = new URL("../../", import.meta.url).pathname;
let TMP = "";

// stages.test.ts CONFIG (the multipart parity runner's).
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
const teardown = createKernelTeardown();

beforeAll(async () => {
  kernel = await createKernel();
  TMP = mkdtempSync(join(tmpdir(), "classify-prepass-"));
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (teardown.inFlight === 0 && TMP !== "") {
    rmSync(TMP, { recursive: true, force: true });
  }
});

function ctxFor(name: string, config: ResolvedConfig = CONFIG): StageContext {
  return { kernel, config, dir: jobDirFromPath(join(TMP, name)) };
}

/** Per-part artifact bytes under a job dir, rel path -> text. */
function partArtifacts(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const partsDir = join(root, "parts");
  if (!existsSync(partsDir)) return out;
  for (const entry of readdirSync(partsDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      for (const f of readdirSync(join(partsDir, entry.name))) {
        out[`parts/${entry.name}/${f}`] = readFileSync(
          join(partsDir, entry.name, f),
          "utf8",
        );
      }
    } else {
      // Part STEPs: kernel export bytes are not compared (the
      // orient write is the same call either way; the text
      // artifacts + job fields are the byte-identity surface).
      out[`parts/${entry.name}`] = "<step>";
    }
  }
  return out;
}

describe("classify prepass: fresh kookabus", () => {
  test("skeleton classify, then orient/layout/plan Plan A exact", async () => {
    const ctx = ctxFor("kookabus-prepass");
    const step = join(REPO, "test/external/kookabus-03-enclosure.step");
    const skeleton = await teardown.track(
      classify(ctx, step, { classifyPrepass: true }),
    );
    // The light path classified nothing: no layers, no flags,
    // no per-part artifacts — only the match skeleton orient()
    // consumes (names + scene stock bboxes).
    expect(skeleton.parts.map((p) => p.name)).toEqual([
      "P01_P01",
      "P02_P02",
      "P03_P03",
    ]);
    expect(skeleton.layers).toEqual([]);
    expect(skeleton.flags).toEqual([]);
    for (const p of skeleton.parts) {
      expect(p.layers).toEqual([]);
      expect(p.holes).toEqual([]);
      expect(p.stock.thickness).toBeGreaterThan(0);
    }
    expect(existsSync(join(TMP, "kookabus-prepass", "parts"))).toBe(false);
    const stages = (await import("./stages.ts")) as Record<string, unknown>;
    const stats = stages["classifyPrepassStats"] as
      | { light: number; full: number }
      | undefined;
    expect(stats?.light).toBeGreaterThan(0);

    let job = await teardown.track(orient(ctx, skeleton, {}));
    job = layout(ctx, job, {});
    job = plan(ctx, job, {});
    const chosen = job.tool_plan.plans.find((p) => p.id === job.tool_plan.chosen)!;
    // v428em1cavityrest: cavity bulk+rest split, cutting
    // 108507.2 -> 30788.7, changes 2400 -> 2700, plan
    // entries 48 -> 50 (two bulk entries; census layers
    // still 48) — decomposition at the stages pin.
    expect(chosen.cutting_seconds).toBeCloseTo(30788.7, 6);
    expect(chosen.change_seconds).toBe(2700);
    expect(chosen.layers.length).toBe(50);
    expect(job.parts.map((p) => p.stock.z_min)).toEqual([0, 0, 0]);
  }, 300_000);
});

describe("classify prepass: container agreement with full classify", () => {
  test("prepass and full paths agree on job + artifacts after orient/layout/plan", async () => {
    const step = join(REPO, "test/container.step");
    const run = async (name: string, prepass: boolean) => {
      const ctx = ctxFor(name);
      let job = await teardown.track(
        classify(ctx, step, prepass ? { classifyPrepass: true } : {}),
      );
      job = await teardown.track(orient(ctx, job, {}));
      job = layout(ctx, job, {});
      job = plan(ctx, job, {});
      return { job, root: join(TMP, name) };
    };
    // Same job dir for both runs (sequentially): per-part
    // manifest source_step embeds the dir path, so different
    // dirs would differ on provenance alone.
    const full = await run("container-agree", false);
    const fullArtifacts = partArtifacts(full.root);
    rmSync(full.root, { recursive: true, force: true });
    const light = await run("container-agree", true);
    // Everything orient/layout/plan derive is identical; the
    // discarded pre-pass classification left no trace.
    expect(light.job.parts).toEqual(full.job.parts);
    expect(light.job.layers).toEqual(full.job.layers);
    expect(light.job.flags).toEqual(full.job.flags);
    expect(light.job.layout).toEqual(full.job.layout);
    expect(light.job.tool_plan).toEqual(full.job.tool_plan);
    expect(light.job.suggested_material).toEqual(full.job.suggested_material);
    expect(light.job.spacing).toEqual(full.job.spacing);
    // Outputs equal except part-STEP hashes: kernel STEP
    // export bytes differ run to run even on the same path
    // (pre-existing nondeterminism, both paths write them via
    // the same orient exportStep call).
    const normOutputs = (job: typeof full.job) =>
      job.outputs.map((o) =>
        o.file.endsWith(".step") ? { file: o.file, sha256: "<step>" } : o,
      );
    expect(normOutputs(light.job)).toEqual(normOutputs(full.job));
    expect(partArtifacts(light.root)).toEqual(fullArtifacts);
  }, 300_000);

  test("default classify() is still the full as-is classification", async () => {
    const ctx = ctxFor("container-default");
    const job = await teardown.track(
      classify(ctx, join(REPO, "test/container.step"), {}),
    );
    expect(job.layers.length).toBeGreaterThan(0);
    expect(job.parts[0]!.layers.length).toBeGreaterThan(0);
    expect(
      existsSync(join(TMP, "container-default", "parts", "P01_P01", "manifest.json")),
    ).toBe(true);
  }, 120_000);
});

describe("classify prepass: named errors preserved", () => {
  test("missing STEP refuses step_file_not_found on the light path", async () => {
    const ctx = ctxFor("missing-step");
    let name = "";
    try {
      await classify(ctx, join(TMP, "nope.step"), { classifyPrepass: true });
    } catch (e) {
      name = String((e as { errorName?: unknown }).errorName ?? "");
    }
    expect(name).toBe("step_file_not_found");
  });

  test("bad config material refuses usage_error before any classification", async () => {
    const ctx = ctxFor("bad-material", {
      ...CONFIG,
      material: "not-a-material" as never,
    });
    let name = "";
    try {
      await classify(ctx, join(REPO, "test/container.step"), {
        classifyPrepass: true,
      } as never);
    } catch (e) {
      name = String((e as { errorName?: unknown }).errorName ?? "");
    }
    expect(name).toBe("usage_error");
  });
});
