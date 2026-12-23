// V4.25 corpus-b15 (B15): AUTO-ORIENT AMBIGUOUS is a dead end —
// the flag tells the user to check but there is no mechanism to
// answer, and the as-is classification is not labeled a guess.
//
// The fix: the ambiguity is surfaced as a choice
// (ClassifyOptions.autoOrientChoice, --orient-choice on the CLI),
// the answer is recorded on the job (orientation_choice) and in
// the first flag, and an unanswered as-is run is labeled a GUESS.
//
// Witnesses: 18650case.step (+Y/−Y 4152 mm² tie) and
// ColletWrench.step (no dominant axis, best Z 39%).
//
// Run: bun test lib/pipeline/b15_ambiguous_choice.test.ts
// (classify of each witness takes ~10–20 s; kernel init dominates.)
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import { CamwiseError } from "../model/errors.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = join(tmpdir(), "b15-test");

// The parity-runner default config (orient.test.ts).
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
    tool_change_seconds: 120,
    tabs: { enabled: true, count: 4, length_mm: 5.0, thickness_mm: 1.0 },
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
}, 180000);

afterAll(() => {
  teardown.dispose(kernel);
});

async function classify(stepRel: string, tag: string, opts: { autoOrientChoice?: string } = {}) {
  return teardown.track(classifyStep(kernel, join(REPO, stepRel), CONFIG, jobDirFromPath(join(TMP, tag)), {
    mode: "manifest",
    autoOrient: true,
    ...opts,
  }));
}

/** The thrown error, unwrapped to its CamwiseError name + message. */
async function thrown(p: Promise<unknown>): Promise<{ name: string; message: string }> {
  try {
    await p;
  } catch (e) {
    if (e instanceof CamwiseError) return { name: e.errorName, message: e.message };
    if (e instanceof Error) return { name: e.constructor.name, message: e.message };
    return { name: "unknown", message: String(e) };
  }
  return { name: "<no throw>", message: "" };
}

describe("B15: case (+Y/−Y 4152 mm² tie)", () => {
  test("no choice: as-is is labeled a GUESS and the options are named", async () => {
    const res = await classify("test/external/18650case.step", "case-guess");
    const flag = res.parts[0]!.flags[0]!;
    expect(flag).toContain("AUTO-ORIENT AMBIGUOUS");
    expect(flag).toContain("GUESS");
    expect(flag).toContain("no orientation choice recorded");
    expect(flag).toContain("4152 mm2");
    expect(flag).toContain("--orient-choice");
    expect(flag).toContain("+Y");
    expect(flag).toContain("-Y");
    const rec = (res.job as any).orientation_choice;
    expect(rec).toEqual({
      part: "18650case",
      question:
        "openings tie: +Y side 4152 mm2 vs -Y side 4152 mm2 (within 10%) — no flip, check which side should face up",
      options: ["+Y", "-Y", "as-is"],
      choice: null,
      applied: null,
    });
  }, 120000);

  test("choice -Y: recorded, flipped, and the stock frame proves it", async () => {
    const asIs = await classify("test/external/18650case.step", "case-asis");
    const res = await classify("test/external/18650case.step", "case-minus-y", {
      autoOrientChoice: "-Y",
    });
    const flag = res.parts[0]!.flags[0]!;
    expect(flag).toContain("AUTO-ORIENT CHOICE RECORDED");
    expect(flag).toContain("-Y");
    expect(flag).not.toContain("GUESS");
    expect(flag).not.toContain("AMBIGUOUS");
    const rec = (res.job as any).orientation_choice;
    expect(rec.choice).toBe("-Y");
    expect(rec.options).toEqual(["+Y", "-Y", "as-is"]);
    expect(rec.applied).toEqual([
      "rotate +90 about X (axis Y -> Z)",
      "flip 180 about X (down side up)",
    ]);
    // As-is the stock is 80 mm in Y and 22 mm in Z; choosing -Y
    // rotates Y to Z, so the stock is 80 mm thick in Z instead.
    const asIsStock = asIs.parts[0]!.stock;
    expect(asIsStock.z_max - asIsStock.z_min).toBeCloseTo(22, 0);
    const stock = res.parts[0]!.stock;
    expect(stock.z_max - stock.z_min).toBeCloseTo(80, 0);
    expect(stock.y_max - stock.y_min).toBeCloseTo(22, 0);
  }, 120000);

  test("choice +Y: recorded, rotated without flip", async () => {
    const res = await classify("test/external/18650case.step", "case-plus-y", {
      autoOrientChoice: "+Y",
    });
    const flag = res.parts[0]!.flags[0]!;
    expect(flag).toContain("AUTO-ORIENT CHOICE RECORDED");
    expect(flag).toContain("+Y");
    const rec = (res.job as any).orientation_choice;
    expect(rec.choice).toBe("+Y");
    expect(rec.applied).toEqual(["rotate +90 about X (axis Y -> Z)"]);
    const stock = res.parts[0]!.stock;
    expect(stock.z_max - stock.z_min).toBeCloseTo(80, 0);
  }, 120000);

  test("choice +X: refused — not one of the offered options", async () => {
    const e = await thrown(
      classify("test/external/18650case.step", "case-bad-choice", {
        autoOrientChoice: "+X",
      }),
    );
    expect(e.name).toBe("usage_error");
    expect(e.message).toContain("+Y");
    expect(e.message).toContain("-Y");
    expect(e.message).toContain("as-is");
  }, 120000);
});

describe("B15: collet (no dominant axis, best Z 39%)", () => {
  test("no choice: GUESS label, all six signed axes offered", async () => {
    const res = await classify("test/external/ColletWrench.step", "collet-guess");
    const flag = res.parts[0]!.flags[0]!;
    expect(flag).toContain("AUTO-ORIENT AMBIGUOUS");
    expect(flag).toContain("GUESS");
    expect(flag).toContain("best Z 39%");
    expect(flag).toContain("--orient-choice");
    const rec = (res.job as any).orientation_choice;
    expect(rec.options).toEqual(["+X", "-X", "+Y", "-Y", "+Z", "-Z", "as-is"]);
    expect(rec.choice).toBeNull();
    expect(rec.applied).toBeNull();
  }, 120000);

  test("choice +X: recorded, X rotated to Z", async () => {
    const res = await classify("test/external/ColletWrench.step", "collet-plus-x", {
      autoOrientChoice: "+X",
    });
    const flag = res.parts[0]!.flags[0]!;
    expect(flag).toContain("AUTO-ORIENT CHOICE RECORDED");
    expect(flag).toContain("+X");
    const rec = (res.job as any).orientation_choice;
    expect(rec.choice).toBe("+X");
    expect(rec.applied).toEqual(["rotate -90 about Y (axis X -> Z)"]);
    // As-is the stock is 37 mm in X and 30 mm in Z; choosing +X
    // rotates X to Z, so the stock is 37 mm thick in Z instead.
    const stock = res.parts[0]!.stock;
    expect(stock.z_max - stock.z_min).toBeCloseTo(37, 0);
  }, 120000);

  test("choice as-is: recorded as the user's answer, not a guess", async () => {
    const res = await classify("test/external/ColletWrench.step", "collet-asis", {
      autoOrientChoice: "as-is",
    });
    const flag = res.parts[0]!.flags[0]!;
    expect(flag).toContain("AUTO-ORIENT CHOICE RECORDED");
    expect(flag).toContain("as-is");
    expect(flag).not.toContain("GUESS");
    const rec = (res.job as any).orientation_choice;
    expect(rec.choice).toBe("as-is");
    expect(rec.applied).toBeNull();
    // The classification itself is the as-is one.
    expect(res.parts[0]!.layers.length).toBe(4);
  }, 120000);

  test("choice sideways: refused with the valid options named", async () => {
    const e = await thrown(
      classify("test/external/ColletWrench.step", "collet-bad-choice", {
        autoOrientChoice: "sideways",
      }),
    );
    expect(e.name).toBe("usage_error");
    expect(e.message).toContain("+X");
    expect(e.message).toContain("as-is");
  }, 120000);
});

describe("B15: a choice with nothing to answer is refused, never ignored", () => {
  test("choice without --auto: refused", async () => {
    const e = await thrown(
      classifyStep(kernel, join(REPO, "test/external/18650case.step"), CONFIG, jobDirFromPath(join(TMP, "no-auto")), {
        mode: "manifest",
        autoOrientChoice: "-Y",
      }),
    );
    expect(e.name).toBe("usage_error");
    expect(e.message).toContain("--orient-choice");
    expect(e.message).toContain("--auto");
  }, 120000);

  test("choice on an unambiguous part (container P02 flips, decided): refused", async () => {
    const e = await thrown(
      classify("test/container-p02.step", "p02-choice", { autoOrientChoice: "+Z" }),
    );
    expect(e.name).toBe("usage_error");
    expect(e.message).toContain("not ambiguous");
  }, 120000);
});
