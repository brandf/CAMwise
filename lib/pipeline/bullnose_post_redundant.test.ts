// v427bullnosepostredundant (gated-queue item 6, V4.17
// follow-up): the machined_bullnose job report still lists a
// ball-nose post-processing step for the pocket-floor fillet
// the bull-nose finish already cuts on the CNC.
//
// Fixture: test/machined_bullnose.step (scripts/
// make_machined_bullnose.ts) — 120x80x14 plate, 60x40x5 pocket
// (floor z9) with an R2 floor fillet. The classifier records
// floor_fillet_radius_mm 2 on POCKET_D5.00 and the planner's
// chosen plan carries rough EM12.70 + finish BR12.70R2.00, yet
// the post_process entry (and its POST-PROCESS flag / report
// line) still tells the operator to cut the fillet with a
// ball-nose 3D finish pass — redundant work, and its tool even
// names a roundover bit, which cannot reach a floor fillet.
//
// The fix annotates the entry at classify time (the V4.15
// generated-finish precedent): covered by the bull-nose finish,
// no separate ball-nose step. It does NOT suppress the entry:
// coverage is a plan decision (overcut pocket, island-gap
// clip, or no bull-nose diameter carries the radius all leave
// the fillet NOT cut, named in the plan note), and the chosen
// plan can change on replan — the entry must keep the ball-nose
// fallback for exactly that case (hostile case below), and a
// post_method_overrides call for fillet/pocket_floor must stand
// un-annotated.
//
// Run: bun test lib/pipeline/bullnose_post_redundant.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { planTools, TOOLPLAN_DEFAULTS, choosePlan } from "./toolplan.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = join(process.env.HOME!, "workspace/tmp-scratch/v427bullnosepostredundant-test");

// The parity runner's default config (same as
// bullnose_island_base.test.ts).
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

beforeAll(async () => {
  kernel = await createKernel();
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

async function classifyBullnose(
  postMethodOverrides: Record<string, string> = {},
): Promise<PartManifest> {
  const jobDir = join(TMP, "machined_bullnose");
  rmSync(jobDir, { recursive: true, force: true });
  mkdirSync(jobDir, { recursive: true });
  const result = await teardown.track(
    classifyStep(kernel, join(REPO, "test", "machined_bullnose.step"), CONFIG, jobDirFromPath(jobDir), {
      postMethodOverrides,
    }),
  );
  return result.parts[0]!;
}

function floorFilletEntry(man: PartManifest) {
  const entry = man.post_process.find(
    (e) => e.feature === "fillet" && e.location.includes("pocket floor"),
  );
  expect(entry).toBeDefined();
  return entry!;
}

describe("bull-nose post-processing redundancy (v427bullnosepostredundant)", () => {
  test("covered fillet: entry annotated bull-nose, no redundant ball-nose step", async () => {
    const man = await classifyBullnose();
    const layer = man.layers.find((l) => l.layer === "POCKET_D5.00")!;
    expect(layer.est.floor_fillet_radius_mm).toBe(2);
    // Coverage is real: the chosen plan cuts the fillet with a
    // bull-nose finish.
    const tp = planTools(man.layers, TOOLPLAN_DEFAULTS, 80);
    expect(tp.error).toBeNull();
    const chosen = choosePlan(tp.plans)!;
    const finish = chosen.layers.find((l) => l.layer === "POCKET_D5.00" && l.kind === "finish")!;
    expect(chosen.tools.find((t) => t.id === finish.tool_id)?.kind).toBe("bull-nose");
    // The entry no longer instructs a separate ball-nose pass,
    // and its tool is the bull-nose, not a roundover bit.
    const entry = floorFilletEntry(man);
    expect(entry.step).toContain("bull-nose finish");
    expect(entry.step).toContain("no separate ball-nose");
    expect(entry.step).not.toContain("Cut the pocket-floor fillet on the CNC with a ball-nose");
    expect(entry.tool).toContain("bull-nose");
    expect(entry.tool).not.toContain("roundover");
    // The flag (report line) carries the same annotation.
    const flag = man.flags.find((f) => f.startsWith("POST-PROCESS") && f.includes("fillet R2.00"))!;
    expect(flag).toContain("no separate ball-nose");
  }, 60_000);

  test("hostile: fillet NOT covered by any bull-nose keeps its ball-nose fallback", async () => {
    const man = await classifyBullnose();
    // Only a 3.175 mm endmill exists: rc 2 >= tool radius
    // 1.5875, so no bull-nose of that diameter carries the
    // fillet and the plan notes it NOT cut. The post entry must
    // still exist and still name the ball-nose route for
    // exactly this case — annotation must not swallow it.
    const tp = planTools(
      man.layers,
      { ...TOOLPLAN_DEFAULTS, standard_endmills_in: [0.125], standard_endmills_mm: [] },
      80,
    );
    expect(tp.error).toBeNull();
    const chosen = choosePlan(tp.plans)!;
    expect(chosen.layers.some((l) => l.kind === "finish")).toBe(false);
    expect(chosen.layers.find((l) => l.layer === "POCKET_D5.00")!.note).toContain("NOT cut");
    const entry = floorFilletEntry(man);
    expect(entry.step).toContain("NOT cut");
    expect(entry.step).toContain("ball-nose 3D finish");
  }, 60_000);

  test("post_method_overrides call stands un-annotated", async () => {
    const man = await classifyBullnose({ "fillet/pocket_floor": "hand" });
    const entry = floorFilletEntry(man);
    expect(entry.method).toBe("hand");
    expect(entry.step).toContain("overridden from config");
    expect(entry.step).not.toContain("no separate ball-nose");
  }, 60_000);
});
