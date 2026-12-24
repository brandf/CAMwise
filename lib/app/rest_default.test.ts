// v428restdefault (REb rest-machining default-on
// adjudication, Round 2 item 15) — M1 measurement +
// failing adjudication tests.
//
// REa (v428restcorners) landed toolplan.rest_machining
// opt-in, default OFF. This slice adjudicates the default
// on bench evidence (verify-first on base v4 1dd09f72,
// TMPDIR=tmp-scratch, bench five jobs excl sim + bench/home
// copied read-only from the v4 tree, node_modules copied
// from the boundaryraster brepjs sibling, never bun
// install). Rest on vs explicit false:
//
// Replan (stored job + snapshot cfg, tool_change 120 s,
// Plan A cutting/change, tools, rest flown / NOT FLOWN):
//   container           off=on 247.9/120 [EM3.17,EM12.70]
//     corners R30 — residual 0, byte-identical.
//   real_container_auto off=on 172.5/240 [EM6.35,D2.25]
//     corners R15-23 — residual 0, byte-identical.
//   machined            off 215.7/120 [EM3.17,EM9.53]
//     on 416.6/120 [EM3.17,EM4.76], rest flown 0: sharp
//     pockets D3/D5/D9 leave EM9.53 wedges 58.4/97.3/77.9
//     mm3; rest-on ranking shrinks the main tool instead
//     of flying rest (final residual <=24.3). The
//     EM9.53+3xEM4.76-rest candidate (rest entries only
//     6.1+16.2+7.8=30.1 s cutting) prices 283.7/480 —
//     interleaved rest entries multiply tool switches
//     (change 120 -> 480) and it ranks J. Total
//     335.7 -> 536.6 (+59.9%).
//   eight_parts         off 687.3/120 [EM3.17,EM6.35]
//     on 919.5/120 [EM3.17,EM4.76], rest flown 0, NOT
//     FLOWN P07 overcut_pocket residual 109.5 — WORSE
//     than off (EM3.17 on P07 leaves 48.7; rest-on
//     ranking overcuts P07 with EM4.76). P03/P08 residual
//     34.6/43.3 -> 19.5/24.3 by tool shrink. Total
//     807.3 -> 1039.5 (+28.8%).
//   kookabus            off 5387.8/360 on 5565.3/360,
//     same tools [EM9.53,EM1.00,EM1.59], rest EM1.59
//     flown on P01 POCKET_D18.80 residual 366 -> 10.2
//     (rest entry 177.3 s). Total +3.1% — the only clean
//     rest-fires case, because the rest tool is already
//     in the set and ordering groups it (no extra switch).
//
// Flown (stored job + replanned plan + toolpaths + sim;
// container/real also from STEP, identical):
//   container/real_container_auto motion + sim identical
//     on/off (257.2 / 186.6 s stored route, gouge 0,
//     failed_probes 0; stock_extra_above pre-existing
//     both sides). real_container_auto from STEP refuses
//     job-model validation flag off AND on (pre-existing,
//     adaptive_default header) — stored route used.
//   machined motion 218.1 -> 414.3 s (+90%), sim extra
//     220.895 -> 83.153 mm3, oopsie 368.385 -> 0, gouge 0
//     both. No rest op flown (tool shrink).
//   eight_parts motion 708 -> 935 s (+32%), gouge 0 /
//     failed 0 both; P07 extra 27 -> 55.687 (worse, the
//     overcut above), other parts stock_extra_above
//     pre-existing both sides. No rest op flown.
//   kookabus motion 4619.8 -> 4798.5 s (+3.9%), rest op
//     flown (129 vs 128 ops), sim P01 extra 936.384 ->
//     5.263 mm3, gouge 0 / failed 0 both, other parts
//     identical (stock_extra_above / not_released
//     pre-existing both sides).
//   brep sharp pocket (180x140x14, 140x100x6 pocket,
//     adaptive off, change 120): absent=false 306.4/0
//     [EM12.70] motion 305.1 sim extra 180.66 gouge 0;
//     on 367.7/240 [EM12.70,EM3.17] motion 365.2, rest
//     residual 207.7 -> 13, sim extra 7.185, gouge 0.
//     Total 306.4 -> 607.7 (+98%): two tool switches
//     (EM12.70 -> EM3.17 -> EM12.70 profile) dominate.
//
// Adjudication (brief: default ON only if it wins/matches
// everywhere it fires, no-rest jobs byte-identical,
// explicit false byte-identical; never force): evidence
// says NO for flying by default. Where rest fires it
// costs +3.1..+98% total, on machined/eight_parts the
// chosen plan flies no rest pass at all (small-tool
// shrink instead), and eight_parts P07 residual worsens
// 48.7 -> 109.5. The residual win is real but the motion
// + tool-change cost is not bounded (adaptive precedent
// flipped at +0.35..+3.17%). Decision: keep flying OFF
// by default; the default instead MEASURES and NAMES the
// leftover on every job (the brief's flag/report record,
// per plan): absent key = rest_report — any pocket whose
// final-tool corner residual exceeds the threshold is
// named rest NOT FLOWN (reason rest_not_enabled, residual
// + threshold + enable hint) on the plan and in the layer
// note, Plan A seconds/tools/motion unchanged, no-rest
// jobs byte-identical to explicit false. Explicit
// rest_machining:false = silent, byte-identical to the
// pre-slice conventional plan. Explicit true = REa rest
// flying, unchanged. A threshold alone rides the report
// (adaptive-engagement precedent), it does not fly.
// Revisit flying-by-default when rest contours are
// corner-only and/or rest entries group by tool so the
// switch cost collapses (REc candidates, residuals).
//
// M1 pins the measurement (green on base) + the
// adjudication semantics (RED on base: absent key is
// silent today). M2 implements rest_report naming +
// flag/report record and proves validation-4 + stages +
// gcode gate + five-job pins exact.
//
// REc re-adjudication (v428restcorneronly, corner-only
// contours + tool-grouped switches): rest-on Plan A now
// machined 244.2/240 rest flown 3 grouped EM3.17 (total
// 484.2, +44.3% vs off — the extra switch dominates —
// but -9.8% vs the REb tool-shrink 536.6), eight_parts
// 656.9/360 rest flown 2 (total 1016.9, +26.0% vs off,
// -2.2% vs shrink; P07 still NOT FLOWN overcut 109.5
// named), kookabus 5464.9/360 rest sec 177.3 -> 76.3
// corner-only incl. notch-slot runs (total +1.3% vs off). Flown motion:
// machined 218.1 -> 261.2, eight 708 -> 708.8, brep
// pocket 305.1 -> 323.8 (was 365.2 whole-contour), sim
// extra down everywhere rest flies, gouge 0. Flying by
// default still costs +1.3..+44.3% total where it fires
// — not bounded single-digit — so the absent-key
// report-only default stands; explicit true now flies
// the corner-only grouped form.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/rest_default.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  planTools, replanJob, toolplanSettings,
  type PlanInputLayer,
} from "../pipeline/toolplan.ts";
import { cmdPlan, cmdToolpaths, type CmdCtx } from "./commands.ts";
import { runProgram } from "../design/run_program.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const HAVE_BENCH = existsSync(join(BENCH, "container", "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench fixture absent — copy it in read-only)";
type Obj = Record<string, any>;

let root = "";
let progDir = "";
function scratchRoot(): string {
  if (!root) {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "restdefault-"));
  }
  return root;
}
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  if (progDir) rmSync(progDir, { recursive: true, force: true });
});

function loadJob(name: string): Obj {
  return JSON.parse(readFileSync(join(BENCH, name, "job.json"), "utf-8")) as Obj;
}
function replan(name: string, extra: Obj): Obj {
  const job = loadJob(name);
  const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
  expect("rest_machining" in cfg).toBe(false);
  const r = replanJob(job as never, { ...cfg, ...extra } as never) as Obj;
  expect(r.error).toBeNull();
  return r;
}

// [off cutting, off change, on cutting, on change,
//  off tools, on tools, rest flown on Plan A on]
const PINS: Record<string, [number, number, number, number, string[], string[], number]> = {
  container: [246.2, 120, 246.2, 120, ["EM3.17", "EM12.70"], ["EM3.17", "EM12.70"], 0], // ADc feed-up (ADb/REc 247.9, cap1 exact)
  real_container_auto: [171.3, 240, 171.3, 240, ["EM6.35", "D2.25"], ["EM6.35", "D2.25"], 0], // ADc (172.5)
  // REc pins: corner-only + grouped switches (see header).
  machined: [214.5, 120, 218.7, 240, ["EM3.17", "EM9.53"], ["EM12.70", "EM3.17", "EM6.35"], 3], // ADc 243/240 [EM9.53,EM3.17]; v428restswitchcost profile-tool deferral groups EM6.35 bores with profiles, grouped candidate ranks first
  eight_parts: [685.9, 120, 655.5, 360, ["EM3.17", "EM6.35"], ["EM3.17", "EM6.35", "EM4.76"], 2], // ADc (687.3/656.9)
  kookabus: [5383.6, 360, 5460.7, 360, ["EM9.53", "EM1.00", "EM1.59"], ["EM9.53", "EM1.00", "EM1.59"], 1], // ADc (5387.8/5464.9)
};

describe(`rest default bench measurement (replan)${SKIP}`, () => {
  for (const [name, [offCut, offCh, onCut, onCh, offTools, onTools, restFlown]] of Object.entries(PINS)) {
    test.skipIf(!existsSync(join(BENCH, name, "job.json")))(
      `${name}: off ${offCut}/${offCh}, on ${onCut}/${onCh}, rest flown ${restFlown}`,
      () => {
        const off = replan(name, { rest_machining: false });
        const on = replan(name, { rest_machining: true });
        expect([off.plans[0].cutting_seconds, off.plans[0].change_seconds]).toEqual([offCut, offCh]);
        expect([on.plans[0].cutting_seconds, on.plans[0].change_seconds]).toEqual([onCut, onCh]);
        expect(off.plans[0].tools.map((t: Obj) => t.id)).toEqual(offTools);
        expect(on.plans[0].tools.map((t: Obj) => t.id)).toEqual(onTools);
        expect(on.plans[0].layers.filter((l: Obj) => l.rest).length).toBe(restFlown);
        for (const p of off.plans) {
          expect(p.layers.some((l: Obj) => l.rest)).toBe(false);
          expect("rest_not_flown" in p).toBe(false);
        }
      },
      120_000,
    );
  }

  test.skipIf(!HAVE_BENCH)(
    "eight_parts on: P07 NOT FLOWN overcut 109.5 (worse than off 48.7); kookabus rest 366 -> 10.2",
    () => {
      const eight = replan("eight_parts", { rest_machining: true });
      expect(eight.plans[0].rest_not_flown).toHaveLength(1);
      expect(eight.plans[0].rest_not_flown[0].layer).toBe("P07_P07__POCKET_D22.50");
      expect(eight.plans[0].rest_not_flown[0].reason).toBe("overcut_pocket");
      expect(eight.plans[0].rest_not_flown[0].residual_mm3).toBe(109.5);
      const kooka = replan("kookabus", { rest_machining: true });
      const rest = kooka.plans[0].layers.find((l: Obj) => l.rest);
      expect(rest.layer).toBe("P01_P01__POCKET_D18.80");
      expect(rest.tool_id).toBe("EM1.59");
      expect(rest.rest.residual_before_mm3).toBe(366);
      expect(rest.rest.residual_after_mm3).toBe(10.2);
    },
    120_000,
  );
});

describe("rest default resolution (adjudication)", () => {
  test("absent key reports (no fly); explicit false silent; explicit true flies", () => {
    const dflt = toolplanSettings({} as never) as Obj;
    expect(dflt.rest_report).toBe(true);
    expect("rest_machining" in dflt).toBe(false);
    expect(dflt.rest_threshold_mm3).toBe(25);
    // Threshold alone rides the report, does not fly.
    const thr = toolplanSettings({ rest_threshold_mm3: 100 } as never) as Obj;
    expect(thr.rest_report).toBe(true);
    expect("rest_machining" in thr).toBe(false);
    expect(thr.rest_threshold_mm3).toBe(100);
    // Hostile threshold in a direct cfg falls back to 25.
    const hostile = toolplanSettings({ rest_threshold_mm3: -5 } as never) as Obj;
    expect(hostile.rest_threshold_mm3).toBe(25);
    // Explicit false: no rest keys at all (silent).
    const off = toolplanSettings({ rest_machining: false } as never) as Obj;
    expect("rest_machining" in off).toBe(false);
    expect("rest_report" in off).toBe(false);
    expect("rest_threshold_mm3" in off).toBe(false);
    // Explicit true: flies, no report key needed.
    const on = toolplanSettings({ rest_machining: true } as never) as Obj;
    expect(on.rest_machining).toBe(true);
    expect(on.rest_threshold_mm3).toBe(25);
  });
});

// Sharp/rounded pocket fixture (rest_corners shape).
function pocket(
  corner: number | null,
  opts: { fillet?: number; depth?: number } = {},
): PlanInputLayer {
  const depth = opts.depth ?? 5;
  return {
    layer: "POCKET_D5.00",
    operation: "pocket",
    start_depth: 0,
    cut_depth: depth,
    floor_z: 14 - depth,
    est: {
      depth_mm: depth,
      area_mm2: 2400,
      min_width_mm: 40,
      perimeter_mm: 200,
      corner_radius_mm: corner,
      ...(opts.fillet ? { floor_fillet_radius_mm: opts.fillet } : {}),
      bbox_mm: [-30, -20, 30, 20],
    },
  } as PlanInputLayer;
}

describe("rest report naming (default absent key)", () => {
  test("sharp pocket: leftover named rest_not_enabled, no pass flown, seconds = explicit false", () => {
    const absent = planTools([pocket(0)], toolplanSettings({} as never), 80) as Obj;
    const off = planTools(
      [pocket(0)],
      toolplanSettings({ rest_machining: false } as never),
      80,
    ) as Obj;
    expect(absent.error).toBeNull();
    // Same ranking/seconds/tools as explicit false.
    expect(absent.plans.map((p: Obj) => [p.cutting_seconds, p.change_seconds]))
      .toEqual(off.plans.map((p: Obj) => [p.cutting_seconds, p.change_seconds]));
    expect(absent.plans[0].tools.map((t: Obj) => t.id))
      .toEqual(off.plans[0].tools.map((t: Obj) => t.id));
    // No rest pass flies by default; leftover is named.
    for (const p of absent.plans)
      expect(p.layers.some((l: Obj) => l.rest)).toBe(false);
    const named = absent.plans[0].rest_not_flown;
    expect(named).toBeDefined();
    expect(named).toHaveLength(1);
    expect(named[0].layer).toBe("POCKET_D5.00");
    expect(named[0].reason).toBe("rest_not_enabled");
    // Plan A final tool EM12.70 wedge at depth 5: 173.1.
    expect(named[0].residual_mm3).toBeCloseTo(173.1, 0);
    expect(named[0].detail).toContain("rest NOT FLOWN");
    expect(named[0].detail).toContain("173.1");
    expect(named[0].detail).toContain("toolplan.rest_machining=true");
    const layer = absent.plans[0].layers.find((l: Obj) => l.layer === "POCKET_D5.00");
    expect(layer.note).toContain("rest NOT FLOWN");
    // Explicit false stays silent / byte-identical conventional.
    expect(JSON.stringify(off.plans)).not.toContain("rest");
  });

  test("no-residual pockets byte-identical absent vs false; unknown corner unmeasured, unnamed", () => {
    for (const layer of [pocket(8), pocket(0, { depth: 0.5 }), pocket(null)]) {
      const absent = planTools([layer], toolplanSettings({} as never), 80) as Obj;
      const off = planTools(
        [layer],
        toolplanSettings({ rest_machining: false } as never),
        80,
      ) as Obj;
      expect(JSON.stringify(absent.plans)).toBe(JSON.stringify(off.plans));
    }
  });

  test("finish variant final tool governs: residual at/under threshold is not named", () => {
    const absent = planTools(
      [pocket(0)],
      toolplanSettings({ max_plans: 10 } as never),
      80,
    ) as Obj;
    // A candidate whose smallest pocket tool is EM4.76
    // (finish variant) leaves 24.3 <= 25: no naming.
    const fin = absent.plans.find((p: Obj) =>
      p.layers.some((l: Obj) => l.kind === "finish" && l.tool_id === "EM4.76"),
    );
    expect(fin).toBeDefined();
    expect(fin.rest_not_flown ?? []).toEqual([]);
    // Every named residual really exceeds the threshold.
    for (const p of absent.plans)
      for (const r of p.rest_not_flown ?? [])
        expect(r.residual_mm3).toBeGreaterThan(25);
  });

  test("floor fillet: third pass clears naming; finish_corners off names the wedge", () => {
    const absent = planTools(
      [pocket(0, { fillet: 2 })],
      toolplanSettings({ max_plans: 10 } as never),
      80,
    ) as Obj;
    const third = absent.plans.find((p: Obj) =>
      p.layers.some((l: Obj) => l.tool_id === "BR4.76R2.00"),
    );
    expect(third).toBeDefined();
    expect(third.rest_not_flown ?? []).toEqual([]);
    const noFinish = planTools(
      [pocket(0, { fillet: 2 })],
      toolplanSettings({ finish_corners: false, max_plans: 10 } as never),
      80,
    ) as Obj;
    const big = noFinish.plans.find((p: Obj) =>
      p.layers.some((l: Obj) => l.tool_id === "BR12.70R2.00"),
    );
    expect(big).toBeDefined();
    expect(big.rest_not_flown?.[0]?.reason).toBe("rest_not_enabled");
    expect(big.rest_not_flown[0].residual_mm3).toBeCloseTo(173.1, 0);
  });
});

describe(`rest report bench naming${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)(
    "container/real_container_auto absent byte-identical to false; machined/eight/kookabus named, Plan A exact",
    () => {
      for (const name of ["container", "real_container_auto"]) {
        const absent = replan(name, {});
        const off = replan(name, { rest_machining: false });
        expect(JSON.stringify(absent.plans)).toBe(JSON.stringify(off.plans));
      }
      const expectNamed: Record<string, [string, number][]> = {
        machined: [
          ["POCKET_D3.00", 58.4],
          ["POCKET_D5.00", 97.3],
          ["POCKET_D9.00_START5.00", 77.9],
        ],
        eight_parts: [
          ["P07_P07__POCKET_D22.50", 48.7],
          ["P03_P03__POCKET_D4.00", 34.6],
          ["P08_P08__POCKET_D5.00", 43.3],
        ],
        kookabus: [["P01_P01__POCKET_D18.80", 366]],
      };
      for (const [name, named] of Object.entries(expectNamed)) {
        const absent = replan(name, {});
        const off = replan(name, { rest_machining: false });
        const [offCut, offCh] = PINS[name]!;
        expect([absent.plans[0].cutting_seconds, absent.plans[0].change_seconds])
          .toEqual([offCut, offCh]);
        expect(absent.plans[0].tools.map((t: Obj) => t.id))
          .toEqual(off.plans[0].tools.map((t: Obj) => t.id));
        expect(absent.plans[0].layers.some((l: Obj) => l.rest)).toBe(false);
        expect(
          absent.plans[0].rest_not_flown.map((r: Obj) => [r.layer, r.residual_mm3]),
        ).toEqual(named);
        for (const r of absent.plans[0].rest_not_flown) {
          expect(r.reason).toBe("rest_not_enabled");
          expect(r.detail).toContain("toolplan.rest_machining=true");
        }
      }
    },
    180_000,
  );
});

describe("rest default e2e (brep sharp pocket -> plan -> toolpaths -> sim)", () => {
  test(
    "default names leftover 207.7, flies nothing (extra 180.66); false silent byte-identical toolpaths; true flies (extra 7.185)",
    async () => {
      const dir = scratchRoot();
      progDir = mkdtempSync(join(REPO, ".restdefault-prog-"));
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
      await runProgram(prog, { stepPath: step });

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
      const absent = await run("absent", { ...base });
      const off = await run("off", { ...base, rest_machining: false });
      const on = await run("on", { ...base, rest_machining: true });
      const chosenOf = (job: Obj) =>
        job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);

      // Explicit false: pre-slice conventional, silent.
      expect(JSON.stringify(off.job.tool_plan)).not.toContain('"rest"');
      expect(JSON.stringify(off.job.tool_plan)).not.toContain("rest_not_flown");
      // Default flies nothing: toolpaths byte-identical to
      // explicit false, Plan A exact, leftover named.
      expect(JSON.stringify(absent.job.toolpaths))
        .toBe(JSON.stringify(off.job.toolpaths));
      const absentChosen = chosenOf(absent.job);
      expect([absentChosen.cutting_seconds, absentChosen.change_seconds])
        .toEqual([306.4, 0]);
      expect(absentChosen.layers.some((l: Obj) => l.rest)).toBe(false);
      expect(absentChosen.rest_not_flown).toHaveLength(1);
      expect(absentChosen.rest_not_flown[0].reason).toBe("rest_not_enabled");
      expect(absentChosen.rest_not_flown[0].residual_mm3).toBeCloseTo(207.7, 0);
      // Explicit true flies the REa rest pass.
      const onChosen = chosenOf(on.job);
      const restLayer = onChosen.layers.find((l: Obj) => l.rest);
      expect(restLayer).toBeDefined();
      expect(restLayer.rest.residual_before_mm3).toBeCloseTo(207.7, 0);
      expect(restLayer.rest.residual_after_mm3).toBeLessThanOrEqual(25);

      const simAbsent = simVerifyEnvelope(absent.out) as Obj;
      const simOn = simVerifyEnvelope(on.out) as Obj;
      const extra = (sim: Obj) => sim.validation.parts[0].extra_volume_mm3 as number;
      console.log(
        `rest default e2e: sim extra default ${extra(simAbsent)} -> on ${extra(simOn)} mm3; ` +
          `motion default ${absent.job.toolpaths.motion_time_s} on ${on.job.toolpaths.motion_time_s}; ` +
          `gouge default ${simAbsent.global.gouge_columns} on ${simOn.global.gouge_columns}`,
      );
      expect(extra(simAbsent)).toBeCloseTo(180.66, 1);
      expect(extra(simOn)).toBeCloseTo(7.185, 2);
      expect(simAbsent.global.gouge_columns).toBe(0);
      expect(simOn.global.gouge_columns).toBe(0);
      expect(simAbsent.counts.failed_probes).toBe(0);
      expect(simOn.counts.failed_probes).toBe(0);
      expect(absent.job.toolpaths.motion_time_s).toBe(305.1);
      // REc corner-only: was 365.2 whole-contour.
      expect(on.job.toolpaths.motion_time_s).toBe(323.8);
    },
    300_000,
  );
});
