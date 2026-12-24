// v428orientpindrift (Round 5) — orient container pin
// drift 0.01 adjudication. M1 measurement + failing leg.
//
// Verify-first on base v4 d12d202f (probes, TMPDIR=
// tmp-scratch, node_modules copied from the boundaryraster
// sibling, never bun install): orient.test.ts container
// Python-reference legs red 13/15 — P01 best +Z 4.75 vs
// pin 4.76, P02 best -Z 1.56 vs pin 1.57, every other
// ranked entry identical to the pin (P01 -Z 33.78/3.78,
// side orientations 110; P02 +Z 30.82/0.82, sides 70).
// Grainorient reproduced the same drift on its base
// orient.ts, so grain scoring is not the mover; nesting
// never enters a single-part search score.
//
// Root cause named, decomposed — intended estimator
// change, not a rounding bug and not a regression: the
// pins were set by v428adaptivedefault (9ef72d99,
// adaptive clearing default ON: P01 4.68 -> 4.76, P02
// 1.51 -> 1.57). v428chipthinning (a04de78c) then made
// estPocket divide the adaptive morph price by the
// chip-thinning feed factor (engagement = 40% stepover
// of dia, factor 1/(2*sqrt(0.4*0.6)) = x1.0206) and
// re-pinned stages/validation/replan scores, but its
// sweep missed these orient search pins. Raw seconds
// (search oracle manifests priced directly): P01 +Z
// pocket EM9.53 adaptive 54.6 s at feed-up cap 1 ->
// 53.5 s default (54.6/1.0206 = 53.50), drill 45.5 and
// profile 64.4 unchanged, change 120, total 285.9 ->
// 284.8 s, cut_minutes pyRound(total/60, 2) 4.765 ->
// 4.7467 = 4.76 -> 4.75. P02 -Z pocket EM12.70
// adaptive 40.5 -> 39.7 s (40.5/1.0206 = 39.68),
// profile 52.6 unchanged, change 0, total 94.3 ->
// 93.4 s, 1.5717 -> 1.5567 min = 1.57 -> 1.56.
// Controls: adaptive_feed_up_max: 1 (feed-up off)
// restores 4.76/1.57 and the full pinned ranked lists
// exact; adaptive_clearing: false restores the
// pre-adaptive 4.68/1.51; rest_machining: false moves
// nothing. The estimator change is the intended ADc
// pricing (flown morph segments carry the raised feed);
// only the pin is stale.
//
// M2: decomposed re-pin of orient.test.ts (4.76 -> 4.75,
// 1.57 -> 1.56, best + ranked score/cut_minutes) with
// this decomposition in its comment; no assertion
// weakened, no product change, unconstrained search
// byte-identical.
//
// E2E LEG: container cmdPlan --auto under the
// orient.test CONFIG values — job orient records carry
// the adjudicated ranked lists exact — then toolpaths
// -> guides -> gcode verified -> sim verify envelope
// ok, gouge_columns 0, failed_probes 0, validation
// pass (measured: 13 ops, 2282 moves, probes 6116).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/pipeline/orient_pin_drift.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel, type ShapeHandle } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep } from "./classify.ts";
import {
  searchOrientations, toOrientationSearchResult, type SearchOracle,
} from "./orient.ts";
import { solidBoundingBox } from "../geometry/bbox.ts";
import type { ResolvedConfig } from "../model/config.ts";
import {
  cmdGcode, cmdGuides, cmdPlan, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

// The orient.test.ts CONFIG (Python defaults, real
// penalties, tool_change 120): the adjudicated scores
// are measured under exactly this config.
const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 25.0, hole_not_from_top: 0.5, no_plan: 60.0,
    pocket_not_from_top: 5.0, post_cnc_3d: 30.0,
    post_decision_needed: 5.0, post_drill_press: 3.0,
    post_hand_router: 3.0, post_router_table: 2.0,
  },
  orientation_tie_minutes: 0.5,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null, finish_allowance_mm: 0.5,
    finish_corners: true, max_corner_radius_mm: null,
    max_plans: 3, plunge_mm_s: null, spindle_rpm: 20000,
    standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
    standard_endmills_mm: [1.0, 0.8, 0.5],
    stepdown_mm: 3.0, stepover_pct: 40,
    tool_change_seconds: 120,
    tabs: { enabled: true, count: 4, length_mm: 5.0, thickness_mm: 1.0 },
    max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

// Adjudicated ranked lists (default config): the pinned
// lists with only the best score/cut_minutes moved by
// the chip-thinning decomposition above.
const ADJUDICATED: Record<string, Obj> = {
  P01: {
    best: "+Z", best_score: 4.75,
    ranked: [
      { orientation: "+Z", score: 4.75, layers: 3, flags: 0, cut_minutes: 4.75, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: {} },
      { orientation: "-Z", score: 33.78, layers: 2, flags: 1, cut_minutes: 3.78, holes_not_from_top: 0, pockets_not_from_top: 1, flip: true, post: {} },
      { orientation: "+X", score: 110.0, layers: 0, flags: 11, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 10 } },
      { orientation: "-X", score: 110.0, layers: 0, flags: 11, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 10 } },
      { orientation: "+Y", score: 110.0, layers: 0, flags: 11, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 10 } },
      { orientation: "-Y", score: 110.0, layers: 0, flags: 11, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 10 } },
    ],
  },
  P02: {
    best: "-Z", best_score: 1.56,
    ranked: [
      { orientation: "-Z", score: 1.56, layers: 2, flags: 0, cut_minutes: 1.56, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: {} },
      { orientation: "+Z", score: 30.82, layers: 1, flags: 1, cut_minutes: 0.82, holes_not_from_top: 0, pockets_not_from_top: 1, flip: true, post: {} },
      { orientation: "+X", score: 70.0, layers: 0, flags: 3, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 2 } },
      { orientation: "-X", score: 70.0, layers: 0, flags: 3, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 2 } },
      { orientation: "+Y", score: 70.0, layers: 0, flags: 3, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 2 } },
      { orientation: "-Y", score: 70.0, layers: 0, flags: 3, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 2 } },
    ],
  },
};

let kernel: Kernel;
const teardown = createKernelTeardown();
let root = "";

beforeAll(async () => {
  kernel = await createKernel();
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "orientpindrift-"));
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

function sortedSolids(stepPath: string): ShapeHandle[] {
  const data = readFileSync(stepPath);
  const bytes = data.buffer.slice(
    data.byteOffset, data.byteOffset + data.byteLength,
  ) as ArrayBuffer;
  const shape = kernel.importStep(bytes);
  const solids = kernel.getSubShapes(shape, "solid");
  const key = (s: ShapeHandle): [number, number, number] => {
    const bb = solidBoundingBox(kernel, s);
    const r = (x: number): number => Math.round(x * 10) / 10;
    return [r(bb.xmin), r(bb.ymin), r(bb.zmin)];
  };
  return [...solids].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    for (let i = 0; i < 3; i++) {
      if (ka[i]! !== kb[i]!) return ka[i]! - kb[i]!;
    }
    return 0;
  });
}

async function search(idx: number, cfg: ResolvedConfig): Promise<Obj> {
  const oracle: SearchOracle = async (oracleStepPath, dir) => {
    const res = await classifyStep(kernel, oracleStepPath, cfg, dir, {
      mode: "manifest", minTool: 0, maxDrill: 20.0, only: "",
    });
    return res.parts[0]!;
  };
  const solid = sortedSolids(join(REPO, "test/container.step"))[idx]!;
  const res = await teardown.track(
    searchOrientations(kernel, solid, { config: cfg, material: null, oracle }),
  );
  expect(res.error).toBeNull();
  const job = toOrientationSearchResult(res) as Obj;
  if (res.bestSolid !== null && res.best?.orientation !== "+Z") {
    kernel.release(res.bestSolid);
  }
  return job;
}

const withToolplan = (extra: Obj): ResolvedConfig => ({
  ...CONFIG, toolplan: { ...CONFIG.toolplan, ...extra },
});

describe("v428orientpindrift decomposition (container)", () => {
  for (const [name, idx] of [["P01", 0], ["P02", 1]] as const) {
    test(`${name}: default = adjudicated ranked list exact`, async () => {
      const job = await search(idx, CONFIG);
      expect(job.best).toBe(ADJUDICATED[name]!.best);
      expect(job.best_score).toBe(ADJUDICATED[name]!.best_score);
      expect(job.pruned).toEqual([]);
      expect(job.ranked).toEqual(ADJUDICATED[name]!.ranked);
    }, 60_000);
  }

  test("cap 1 (feed-up off) restores the stale pins exact; adaptive off restores pre-adaptive", async () => {
    // The decomposition control: only the chip-thinning
    // feed-up separates default from the pinned values.
    const cap1P01 = await search(0, withToolplan({ adaptive_feed_up_max: 1 }));
    expect(cap1P01.best).toBe("+Z");
    expect(cap1P01.best_score).toBe(4.76);
    const cap1P02 = await search(1, withToolplan({ adaptive_feed_up_max: 1 }));
    expect(cap1P02.best).toBe("-Z");
    expect(cap1P02.best_score).toBe(1.57);
    const offP01 = await search(0, withToolplan({ adaptive_clearing: false }));
    expect(offP01.best_score).toBe(4.68);
    const offP02 = await search(1, withToolplan({ adaptive_clearing: false }));
    expect(offP02.best_score).toBe(1.51);
    // Rest default adjudication is not a mover here.
    const restOff = await search(0, withToolplan({ rest_machining: false }));
    expect(restOff.best_score).toBe(4.75);
  }, 180_000);

  test("orient.test.ts pins carry the adjudicated values (RED on base)", () => {
    const src = readFileSync(
      join(REPO, "lib/pipeline/orient.test.ts"), "utf-8",
    );
    expect(src).toMatch(/bestScore:\s*4\.75/);
    expect(src).toMatch(/bestScore:\s*1\.56/);
    expect(src).not.toMatch(/bestScore:\s*4\.76/);
    expect(src).not.toMatch(/bestScore:\s*1\.57/);
  });
});

describe("v428orientpindrift e2e (container plan --auto)", () => {
  test(
    "orient records = adjudicated pins; toolpaths + gcode + sim clean",
    async () => {
      const home = join(root, "home");
      mkdirSync(home, { recursive: true });
      for (const f of ["machine.json", "clamps.json"]) {
        copyFileSync(join(FIXTURE, f), join(home, f));
      }
      const cfgPath = join(root, "config.json");
      writeFileSync(cfgPath, JSON.stringify({
        clamp_margin_mm: 15, pin_clearance_mm: 3,
        pin_diameter_mm: 6, tol_mm: 0.01, web_min_mm: 5,
        max_drill_mm: 20.0, orientation_tie_minutes: 0.5,
        orientation_penalties: CONFIG.orientation_penalties,
        toolplan: {
          finish_allowance_mm: 0.5, finish_corners: true,
          max_plans: 3, spindle_rpm: 20000,
          standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
          standard_endmills_mm: [1.0, 0.8, 0.5],
          stepdown_mm: 3.0, stepover_pct: 40,
          tool_change_seconds: 120,
          tabs: { enabled: true, count: 4, length_mm: 5.0, thickness_mm: 1.0 },
          max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
        },
      }));
      const out = join(root, "job");
      const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
      await cmdPlan(ctx, {
        step: join(REPO, "test/container.step"),
        out, mode: "full", auto: true,
      });
      let job = JSON.parse(
        readFileSync(join(out, "job.json"), "utf-8"),
      ) as Obj;
      const byName = Object.fromEntries(
        job.parts.map((p: Obj) => [p.name, p]),
      );
      for (const [partName, key] of [["P01_P01", "P01"], ["P02_P02", "P02"]] as const) {
        const rec = byName[partName]?.orientation_search;
        expect(rec).toBeDefined();
        expect(rec.best).toBe(ADJUDICATED[key]!.best);
        expect(rec.best_score).toBe(ADJUDICATED[key]!.best_score);
        expect(rec.ranked).toEqual(ADJUDICATED[key]!.ranked);
      }

      await cmdToolpaths(ctx, { job_dir: out });
      await cmdGuides(ctx, { job_dir: out });
      await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
      job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
      expect(job.toolpaths.operations.length).toBeGreaterThan(0);
      expect(job.gcode[0].verified).toBe(true);

      const sim = simVerifyEnvelope(out) as Obj;
      console.log(
        `orientpindrift sim: ok ${sim.ok} gouge_columns ` +
          `${sim.global?.gouge_columns} probes ${sim.counts?.probes} ` +
          `failed ${sim.counts?.failed_probes} ` +
          `validation ${sim.validation?.verdict}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
      expect(sim.validation.verdict).toBe("pass");
    },
    900_000,
  );
});
