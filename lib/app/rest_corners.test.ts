// v428restcorners (REa rest-machining corners, feature
// program item 8) — M1 repro + failing tests.
//
// Verify-first on base v4 e431d213 (probe, TMPDIR=
// tmp-scratch, node_modules copied from camwise-v4 + brepjs
// deps from the designloop sibling, never bun install):
// the bull-nose sharp-plan third pass
// (v427sharpplanthirdpass) is the only corner-clearing pass;
// a FLAT sharp-corner pocket gets no rest pass. Measured:
// 60x40x5 sharp pocket (corner_radius_mm 0) planTools
// chosen = single EM12.70 (38.7 s), the finish variant
// (rough EM12.70 + finish EM9.53, +300 s change) loses the
// ranking, and the chosen note ("largest endmill that
// fits") never names the R6.35 corners left. Analytic
// corner residual (4 corners x (R-c)^2(1-pi/4) x depth) =
// 173.1 mm3. End-to-end on a brep 100x80x14 part with the
// same 60x40x5 sharp pocket: chosen EM12.70 pocket +
// profile, sim validation stock_extra 150.55 mm3, worst
// cluster at a pocket corner (21.4,21.4), oopsie 0, gouge
// 0, failed_probes 0. toolplan.rest_machining is an unknown
// config key (config_error) — no rest flag, threshold,
// residual record, or NOT-FLOWN naming exists.
//
// Slice shape (M2): opt-in toolplan.rest_machining (REa;
// a default-on decision is a later slice, the ADa->ADb
// pattern) + toolplan.rest_threshold_mm3 (named threshold,
// default 25 mm3). Absent/false = byte-identical plans
// (no rest keys, no note changes). Flag on: the planner
// derives the corner residual from the layer record
// (corner radius, depth, rough radius — the analytic form
// of the sim stock_extra wedge) and, only where it exceeds
// the threshold, puts a rest finish pass in the BASE
// assignment (like the bull-nose third pass): the largest
// smaller standard/crib tool that brings the residual to
// or under the threshold (smallest fitting when none
// reaches it), flat endmill for a flat floor, smaller
// bull-nose for a floor fillet (a flat contour would gouge
// the fillet band — v427 measured oopsie 132.2 mm3). The
// rest layer carries a structured rest record + note with
// leftover before/after (setup sheet surfaces plan notes).
// Unfittable rest regions (no smaller tool, unknown corner
// radius, overcut pocket, fillet with no bull-nose route,
// island-clipped finish) are named NOT FLOWN on the plan
// (rest_not_flown) — never gouged, never silent.
//
// E2E LEG (Brandon Dec 23): brep sharp-pocket part
// (180x140x14, 140x100x6 pocket — large enough that the
// EM12.70+rest plan beats a small tool everywhere; at
// 60x40 the planner rightly chooses EM4.76 single and the
// leftover still falls 150.55 -> 16.7 mm3, measured) ->
// plan -> toolpaths -> sim verify, rest on vs off: corner
// leftover (sim extra) reduced by a measured amount, 0
// gouge/oopsie, rest layer named in the chosen plan;
// explicit false byte-identical tool_plan to absent.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/rest_corners.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  planTools, TOOLPLAN_DEFAULTS, choosePlan, toolplanSettings,
  type PlanInputLayer, type ToolplanSettings,
} from "../pipeline/toolplan.ts";
import { validatePreferences } from "../model/config-validate.ts";
import { cmdPlan, cmdToolpaths, type CmdCtx } from "./commands.ts";
import { runProgram } from "../design/run_program.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

let root = "";
let progDir = "";
function scratchRoot(): string {
  if (!root) {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "restcorners-"));
  }
  return root;
}
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  if (progDir) rmSync(progDir, { recursive: true, force: true });
});

// 60x40 pocket, floor z9 (the third-pass fixture footprint),
// corner radius / fillet / depth varied.
function pocket(
  corner: number | null,
  opts: { fillet?: number; depth?: number; w?: number; h?: number } = {},
): PlanInputLayer {
  const depth = opts.depth ?? 5;
  const w = opts.w ?? 60;
  const h = opts.h ?? 40;
  return {
    layer: "POCKET_D5.00",
    operation: "pocket",
    start_depth: 0,
    cut_depth: depth,
    floor_z: 14 - depth,
    est: {
      depth_mm: depth,
      area_mm2: w * h,
      min_width_mm: Math.min(w, h),
      perimeter_mm: 2 * (w + h),
      corner_radius_mm: corner,
      ...(opts.fillet ? { floor_fillet_radius_mm: opts.fillet } : {}),
      bbox_mm: [-w / 2, -h / 2, w / 2, h / 2],
    },
  } as PlanInputLayer;
}

const REST: ToolplanSettings = {
  ...TOOLPLAN_DEFAULTS,
  rest_machining: true,
} as ToolplanSettings;

function bigCandidate(tp: Obj): Obj {
  const big = tp.plans.find((p: Obj) =>
    p.layers.some((l: Obj) => l.tool_id === "EM12.70"),
  );
  expect(big).toBeDefined();
  return big;
}

describe("rest-machining corners (v428restcorners)", () => {
  test("config: rest flag + threshold validate; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { toolplan: { rest_machining: true, rest_threshold_mm3: 25 } },
      "test",
    ) as Obj;
    expect(ok.toolplan.rest_machining).toBe(true);
    expect(ok.toolplan.rest_threshold_mm3).toBe(25);
    expect(() =>
      validatePreferences({ toolplan: { rest_machining: "yes" } }, "test"),
    ).toThrow(/rest_machining/);
    expect(() =>
      validatePreferences({ toolplan: { rest_threshold_mm3: 0 } }, "test"),
    ).toThrow(/rest_threshold_mm3/);
    expect(() =>
      validatePreferences({ toolplan: { rest_threshold_mm3: -5 } }, "test"),
    ).toThrow(/rest_threshold_mm3/);
    // Settings: flag on materializes with the named default
    // threshold; explicit false carries no rest keys at
    // all. Absent key (v428restdefault REb adjudication):
    // rest_report naming, no flying — see
    // rest_default.test.ts for the measured table.
    const on = toolplanSettings({ rest_machining: true } as never) as Obj;
    expect(on.rest_machining).toBe(true);
    expect(on.rest_threshold_mm3).toBe(25);
    const custom = toolplanSettings(
      { rest_machining: true, rest_threshold_mm3: 100 } as never,
    ) as Obj;
    expect(custom.rest_threshold_mm3).toBe(100);
    const off = toolplanSettings({ rest_machining: false } as never) as Obj;
    expect("rest_machining" in off).toBe(false);
    expect("rest_report" in off).toBe(false);
    expect("rest_threshold_mm3" in off).toBe(false);
    const dflt = toolplanSettings({} as never) as Obj;
    expect("rest_machining" in dflt).toBe(false);
    expect(dflt.rest_report).toBe(true);
    expect(dflt.rest_threshold_mm3).toBe(25);
  });

  test("flat sharp pocket: rest pass in base, leftover measured before/after", () => {
    const tp = planTools([pocket(0)], REST, 80) as Obj;
    expect(tp.error).toBeNull();
    const big = bigCandidate(tp);
    const entries = big.layers.filter((l: Obj) => l.layer === "POCKET_D5.00");
    // Largest smaller tool bringing residual <= 25 mm3:
    // EM6.35 leaves 43.3, EM4.76 leaves 24.3.
    expect(entries.map((l: Obj) => `${l.kind}:${l.tool_id}`)).toEqual([
      "endmill:EM12.70",
      "finish:EM4.76",
    ]);
    const rest = entries[1];
    expect(rest.rest).toBeDefined();
    expect(rest.rest.residual_before_mm3).toBeCloseTo(173.1, 0);
    expect(rest.rest.residual_after_mm3).toBeCloseTo(24.3, 0);
    expect(rest.rest.threshold_mm3).toBe(25);
    expect(rest.rest.corner_radius_before_mm).toBeCloseTo(6.35, 2);
    expect(rest.rest.corner_radius_after_mm).toBeCloseTo(2.38, 2);
    expect(rest.note).toContain("rest pass");
    expect(rest.note).toContain("173");
    expect(rest.note).toContain("24.3");
    // No candidate leaves residual over threshold un-named:
    // every plan either flies a rest pass or its pocket tool
    // is already small enough (residual <= threshold).
    for (const p of tp.plans) {
      const es = p.layers.filter((l: Obj) => l.layer === "POCKET_D5.00");
      const hasRest = es.some((l: Obj) => l.rest);
      const minDia = Math.min(
        ...es.map((l: Obj) => p.tools.find((t: Obj) => t.id === l.tool_id).dia_mm),
      );
      expect(hasRest || minDia <= 4.7625 + 1e-9).toBe(true);
    }
  });

  test("threshold governs tool choice: R3 corners and custom thresholds", () => {
    // R3 corners: residual before 48.2; EM9.53 (R4.76)
    // already brings it to 13.3 <= 25 — largest fitting
    // rest tool, not the smallest on the shelf.
    // max_plans raised: the EM12.70+rest candidate ranks
    // below the small-single plans at the default cap.
    const tp = planTools(
      [pocket(3)],
      { ...REST, max_plans: 10 } as ToolplanSettings,
      80,
    ) as Obj;
    const entries = bigCandidate(tp).layers.filter(
      (l: Obj) => l.layer === "POCKET_D5.00",
    );
    expect(entries.map((l: Obj) => l.tool_id)).toEqual(["EM12.70", "EM9.53"]);
    expect(entries[1].rest.residual_before_mm3).toBeCloseTo(48.2, 0);
    expect(entries[1].rest.residual_after_mm3).toBeCloseTo(13.3, 0);
    // Custom threshold 100: EM9.53 leaves 97.3 <= 100.
    const loose = planTools(
      [pocket(0)],
      { ...REST, max_plans: 10, rest_threshold_mm3: 100 } as ToolplanSettings,
      80,
    ) as Obj;
    const looseEntries = bigCandidate(loose).layers.filter(
      (l: Obj) => l.layer === "POCKET_D5.00",
    );
    expect(looseEntries.map((l: Obj) => l.tool_id)).toEqual(["EM12.70", "EM9.53"]);
    // Custom threshold 5: EM3.17 leaves 10.8, EM1.59 leaves 2.7.
    const tight = planTools(
      [pocket(0)],
      { ...REST, max_plans: 10, rest_threshold_mm3: 5 } as ToolplanSettings,
      80,
    ) as Obj;
    const tightEntries = bigCandidate(tight).layers.filter(
      (l: Obj) => l.layer === "POCKET_D5.00",
    );
    expect(tightEntries.map((l: Obj) => l.tool_id)).toEqual(["EM12.70", "EM1.59"]);
    expect(tightEntries[1].rest.residual_after_mm3).toBeLessThanOrEqual(5);
  });

  test("no-rest jobs byte-identical: flag off/absent, rounded and shallow pockets", () => {
    const off = planTools([pocket(0)], TOOLPLAN_DEFAULTS, 80);
    const explicitOff = planTools(
      [pocket(0)],
      toolplanSettings({ rest_machining: false } as never),
      80,
    );
    // toolplanSettings adds adaptive + tool_defaults; compare
    // rest-on-no-residual against the same settings sans rest.
    expect(JSON.stringify(explicitOff.plans)).not.toContain('"rest"');
    expect(JSON.stringify(off.plans)).not.toContain("rest");
    // Rounded R8 corners the rough reaches: rest on = off.
    const roundedOff = planTools([pocket(8)], TOOLPLAN_DEFAULTS, 80);
    const roundedOn = planTools([pocket(8)], REST, 80);
    expect(JSON.stringify(roundedOn)).toBe(JSON.stringify(roundedOff));
    // Shallow sharp pocket: residual 17.3 <= 25, no rest pass.
    const shallowOff = planTools([pocket(0, { depth: 0.5 })], TOOLPLAN_DEFAULTS, 80);
    const shallowOn = planTools([pocket(0, { depth: 0.5 })], REST, 80);
    expect(JSON.stringify(shallowOn)).toBe(JSON.stringify(shallowOff));
  });

  test("hostile: no smaller tool — rest NOT FLOWN named, residual stated", () => {
    const tp = planTools(
      [pocket(0)],
      {
        ...REST,
        standard_endmills_in: [0.5],
        standard_endmills_mm: [],
      } as ToolplanSettings,
      80,
    ) as Obj;
    expect(tp.error).toBeNull();
    const chosen = choosePlan(tp.plans) as Obj;
    expect(chosen.layers.map((l: Obj) => l.tool_id)).toEqual(["EM12.70"]);
    expect(chosen.rest_not_flown).toBeDefined();
    expect(chosen.rest_not_flown).toHaveLength(1);
    expect(chosen.rest_not_flown[0].layer).toBe("POCKET_D5.00");
    expect(chosen.rest_not_flown[0].reason).toBe("no_smaller_tool");
    expect(chosen.rest_not_flown[0].residual_mm3).toBeCloseTo(173.1, 0);
    expect(chosen.layers[0].note).toContain("rest NOT FLOWN");
  });

  test("hostile: unknown corner radius — NOT FLOWN named, no pass invented", () => {
    const tp = planTools([pocket(null)], REST, 80) as Obj;
    expect(tp.error).toBeNull();
    for (const p of tp.plans) {
      expect(p.layers.some((l: Obj) => l.rest)).toBe(false);
      expect(p.rest_not_flown?.[0]?.reason).toBe("corner_radius_unknown");
    }
    // Flag off: unknown corner stays byte-identical (no naming).
    const off = planTools([pocket(null)], TOOLPLAN_DEFAULTS, 80);
    expect(JSON.stringify(off.plans)).not.toContain("rest_not_flown");
  });

  test("hostile: overcut pocket — rest NOT FLOWN on the overcut candidate", () => {
    // 60x11 sharp pocket: EM12.70 overcuts 0.85 mm/side; a
    // rest contour on moved walls would gouge — named, and
    // no rest pass rides an overcut entry in any plan.
    const tp = planTools([pocket(0, { h: 11 })], REST, 80) as Obj;
    expect(tp.error).toBeNull();
    const over = tp.plans.find((p: Obj) =>
      p.layers.some((l: Obj) => l.overcut_mm_per_side > 0),
    );
    expect(over).toBeDefined();
    expect(
      over.rest_not_flown?.some((r: Obj) => r.reason === "overcut_pocket"),
    ).toBe(true);
    for (const p of tp.plans) {
      const es = p.layers.filter((l: Obj) => l.layer === "POCKET_D5.00");
      if (es.some((l: Obj) => l.overcut_mm_per_side > 0))
        expect(es.some((l: Obj) => l.rest)).toBe(false);
    }
  });

  test("floor fillet: rest is a smaller bull-nose, never a flat contour", () => {
    // finish_corners off + rest on: the rest pass flies as
    // BR4.76R2.00 (same fillet radius), with measured leftover.
    const tp = planTools(
      [pocket(0, { fillet: 2 })],
      { ...REST, finish_corners: false } as ToolplanSettings,
      80,
    ) as Obj;
    expect(tp.error).toBeNull();
    const entries = bigCandidate(tp).layers.filter(
      (l: Obj) => l.layer === "POCKET_D5.00",
    );
    expect(entries.map((l: Obj) => `${l.kind}:${l.tool_id}`)).toEqual([
      "rough:EM12.70",
      "finish:BR12.70R2.00",
      "finish:BR4.76R2.00",
    ]);
    expect(entries[2].rest.residual_before_mm3).toBeCloseTo(173.1, 0);
    expect(entries[2].rest.residual_after_mm3).toBeCloseTo(24.3, 0);
    expect(entries[2].note).toContain("rest pass");
    // finish_corners on + rest on: the existing third pass
    // carries the measured rest record, tool choice unchanged.
    const tp2 = planTools([pocket(0, { fillet: 2 })], REST, 80) as Obj;
    const entries2 = bigCandidate(tp2).layers.filter(
      (l: Obj) => l.layer === "POCKET_D5.00",
    );
    expect(entries2.map((l: Obj) => l.tool_id)).toEqual([
      "EM12.70",
      "BR12.70R2.00",
      "BR4.76R2.00",
    ]);
    expect(entries2[2].rest.residual_after_mm3).toBeCloseTo(24.3, 0);
  });
});

describe("rest corners e2e (brep sharp pocket -> plan -> toolpaths -> sim)", () => {
  test(
    "rest on: leftover reduced measured, 0 gouge, rest layer named; off byte-identical",
    async () => {
      const dir = scratchRoot();
      // brepjs resolves from the worktree: program lives in a
      // scratch dir inside the repo, removed in afterAll.
      progDir = mkdtempSync(join(REPO, ".restcorners-prog-"));
      const prog = join(progDir, "pocket.brep.ts");
      writeFileSync(
        prog,
        `import { box, cut, unwrap } from "brepjs";
export const partName = "PocketPart";
export default function build() {
  const blank = box(180, 140, 14);
  const pocket = box(140, 100, 6, { at: [90, 70, 11] });
  return unwrap(cut(blank, pocket));
}
`,
      );
      const step = join(dir, "pocket.step");
      const solid = await runProgram(prog, { stepPath: step });
      expect(solid.volume_mm3).toBeCloseTo(180 * 140 * 14 - 140 * 100 * 6, 0);

      const run = async (name: string, toolplan: Obj) => {
        const cfgPath = join(dir, `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify({ toolplan }));
        const home = join(dir, "home");
        mkdirSync(home, { recursive: true });
        const out = join(dir, name);
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step, out, mode: "full" });
        await cmdToolpaths(ctx, { job_dir: out });
        const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
        return { out, job };
      };
      const base = { adaptive_clearing: false, tool_change_seconds: 120 };
      const off = await run("off", { ...base, rest_machining: false });
      const absent = await run("absent", { ...base });
      const on = await run("on", { ...base, rest_machining: true });

      // Opt-out honored: explicit false is the silent
      // pre-REa conventional plan. Absent key
      // (v428restdefault REb) flies nothing — toolpaths
      // byte-identical to explicit false — but names the
      // leftover rest NOT FLOWN (rest_not_enabled) on the
      // chosen plan instead of shipping it silent.
      expect(JSON.stringify(off.job.toolpaths)).toBe(
        JSON.stringify(absent.job.toolpaths),
      );
      expect(JSON.stringify(off.job.tool_plan)).not.toContain('"rest"');
      expect(JSON.stringify(off.job.tool_plan)).not.toContain("rest_not_flown");
      const absentChosen = absent.job.tool_plan.plans.find(
        (p: Obj) => p.id === absent.job.tool_plan.chosen,
      );
      expect(absentChosen.layers.some((l: Obj) => l.rest)).toBe(false);
      expect(absentChosen.rest_not_flown).toHaveLength(1);
      expect(absentChosen.rest_not_flown[0].reason).toBe("rest_not_enabled");
      expect(absentChosen.rest_not_flown[0].residual_mm3).toBeCloseTo(207.7, 0);

      const chosenOf = (job: Obj) =>
        job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
      const offChosen = chosenOf(off.job);
      expect(
        offChosen.layers.filter((l: Obj) => l.operation === "pocket"),
      ).toHaveLength(1);
      const onChosen = chosenOf(on.job);
      const restLayer = onChosen.layers.find((l: Obj) => l.rest);
      expect(restLayer).toBeDefined();
      expect(restLayer.kind).toBe("finish");
      expect(restLayer.note).toContain("rest pass");
      expect(restLayer.rest.residual_before_mm3).toBeCloseTo(207.7, 0);
      expect(restLayer.rest.residual_after_mm3).toBeLessThanOrEqual(25);
      // Rest tool actually flies.
      const restOps = on.job.toolpaths.operations.filter(
        (o: Obj) => o.tool_id === restLayer.tool_id && o.operation === "pocket",
      );
      expect(restOps.length).toBeGreaterThan(0);
      expect(restOps.some((o: Obj) => o.moves.length > 0)).toBe(true);

      const simOff = simVerifyEnvelope(off.out) as Obj;
      const simOn = simVerifyEnvelope(on.out) as Obj;
      const extra = (sim: Obj) =>
        sim.validation.parts[0].extra_volume_mm3 as number;
      const oopsie = (sim: Obj) =>
        sim.validation.parts[0].oopsie_volume_mm3 as number;
      console.log(
        `rest e2e: sim extra off ${extra(simOff)} -> on ${extra(simOn)} mm3; ` +
          `oopsie on ${oopsie(simOn)}; gouge on ${simOn.global.gouge_columns}; ` +
          `failed_probes on ${simOn.counts.failed_probes}`,
      );
      expect(simOff.validation.parts[0].error).toBe("stock_extra");
      expect(extra(simOff)).toBeGreaterThan(100);
      expect(extra(simOn)).toBeLessThan(extra(simOff) / 3);
      expect(oopsie(simOn)).toBe(0);
      expect(simOn.global.gouge_columns).toBe(0);
      expect(simOn.counts.failed_probes).toBe(0);
      expect(existsSync(join(on.out, "job.json"))).toBe(true);
    },
    300_000,
  );
});
