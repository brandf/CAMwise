// v428restcorneronly (REc rest corner-only contours +
// tool-grouped switches, Round 3) — M1 measurement +
// failing e2e.
//
// Verify-first on base v4 cafd22f2 (probe, TMPDIR=
// tmp-scratch, bench five jobs excl sim + bench/home copied
// read-only from camwise-v4, node_modules copied from the
// boundaryraster brepjs sibling, never bun install).
// Replan rest on vs explicit false (REb table reproduced
// exactly): machined off 215.7/120 [EM3.17,EM9.53] on
// 416.6/120 [EM3.17,EM4.76] rest flown 0 (tool shrink);
// eight_parts off 687.3/120 on 919.5/120 rest flown 0,
// P07 NOT FLOWN overcut_pocket 109.5; kookabus off
// 5387.8/360 on 5565.3/360 rest EM1.59 flown P01 sec
// 177.3 (whole wall contour twice: perim 705.3, helical +
// planar); container/real_container_auto on=off exact.
// The rest candidate that should win machined
// (EM9.53 + 3x EM4.76 rest, rest secs 30.1) prices
// 283.7/480: interleaved rest entries multiply switches,
// and the rest tool EM4.76 is not a tool the plan already
// flies (EM3.17 is). eight_parts rest candidate
// 671.7/480 seq EM3.17>EM4.76 pockets>EM6.35 roughs>
// EM4.76 rests>EM6.35 profiles — the EM4.76 group splits
// because ordering starts it before the EM6.35 roughs that
// unblock its rests (pool tie broken by tool name).
//
// REc shape: (1) corner-only rest contours — the generator
// flies only the wall-contour runs the rough tool's disc
// sweep did not cover (centre distance to the rough-offset
// contour > roughR-restR, 1 mm entry/exit extension along
// the contour, plunge in the cleared column, one planar
// run; whole-contour form kept where it is motion-cheaper
// or the rough contour cannot be derived, named in the
// entry note), estimator mirrors the analytic form
// (4 corners/loop+island, run 2*(roughR-restR)+2 mm,
// plunge + feed, capped at the whole-contour finish
// price); (2) rest tool regrouped onto a tool the
// candidate already flies when that tool clears the
// threshold clip-clean (switch grouping across features);
// (3) ordering unlock-first pick, scoped to plans carrying
// a rest entry: a pooled tool whose available entries
// unblock other tools' entries goes before a tool group
// that would split. Explicit false byte-identical; absent
// key still reports only (re-adjudicated in M2 on the new
// numbers: flying by default still costs a switch where
// it fires).
//
// E2E LEG: bench pocket jobs rest-enabled -> corner-only
// rest contours, sim-verify clean gouge 0, leftover
// before/after + motion delta; explicit-false leg
// byte-identical. M2 flown (stored job + replanned plan
// + toolpaths + sim): machined on 244.2/240 rest 3
// grouped EM3.17, motion 218.1 -> 257.1, sim extra
// 220.895 -> 43.487, gouge 0; eight_parts on 656.9/360
// rest 2, motion 708 -> 708.8, P03/P08 extra down, P07
// extra 27 -> 55.687 (overcut shrink pocket, NOT FLOWN
// named 109.5), gouge 0; kookabus on 5464.9/360 rest
// sec 76.3 (corner runs + notch-slot centreline runs),
// motion 4619.8 -> 4722.5 (whole-contour 4798.5), sim
// P01 extra 936.384 -> 5.263 identical to whole-contour
// clearing, gouge 0. The keep test is exact disc
// coverage against the rough tool's flown wall-ring
// centre path (pocketRings k=0 with ledge clipping): a
// single-offset rough contour read the slots covered
// (extra 320.259) and the unclipped ring read the west
// slot mouth covered (extra 333.939). Brep pocket motion 305.1 -> 323.8
// (whole-contour 365.2), sim extra 180.66 -> 7.185
// identical to whole-contour clearing.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/rest_corner_only.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  planTools, replanJob, toolplanSettings, orderEntries,
  TOOLPLAN_DEFAULTS, type PlanInputLayer, type ToolplanSettings,
} from "../pipeline/toolplan.ts";
import { buildPocket } from "../execution/toolpaths.ts";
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
    root = mkdtempSync(join(SCRATCH, "restcorneronly-"));
  }
  return root;
}
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  if (progDir) rmSync(progDir, { recursive: true, force: true });
});

function replan(name: string, extra: Obj): Obj {
  const job = JSON.parse(
    readFileSync(join(BENCH, name, "job.json"), "utf-8"),
  ) as Obj;
  const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
  const r = replanJob(job as never, { ...cfg, ...extra } as never) as Obj;
  expect(r.error).toBeNull();
  return r;
}
const total = (p: Obj) => p.cutting_seconds + p.change_seconds;

describe(`rest corner-only bench replan${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)(
    "machined: rest flown grouped on one tool, beats tool shrink 536.6",
    () => {
      const on = replan("machined", { rest_machining: true });
      const a = on.plans[0];
      const rest = a.layers.filter((l: Obj) => l.rest);
      expect(rest).toHaveLength(3);
      // All three rests share one tool the plan already
      // flies (measured M2: EM4.76, which also bores the
      // drills and cuts the profiles — grouping onto the
      // already-flown tool, not a new EM3.17 block).
      expect(new Set(rest.map((l: Obj) => l.tool_id)).size).toBe(1);
      expect(
        a.layers.some(
          (l: Obj) => !l.rest && l.tool_id === rest[0].tool_id,
        ),
      ).toBe(true);
      // Switches grouped: 2 changes (was 4 interleaved).
      expect(a.change_seconds).toBeLessThanOrEqual(240);
      expect(total(a)).toBeLessThan(536.6);
      for (const l of rest)
        expect(l.rest.residual_after_mm3).toBeLessThanOrEqual(25);
    },
    120_000,
  );

  test.skipIf(!HAVE_BENCH)(
    "eight_parts: rest flown cheaper than shrink, or NOT FLOWN named with residual",
    () => {
      const on = replan("eight_parts", { rest_machining: true });
      const a = on.plans[0];
      expect(total(a)).toBeLessThanOrEqual(1039.5);
      const rest = a.layers.filter((l: Obj) => l.rest);
      if (rest.length === 0) {
        // Honest NOT FLOWN: named, residual stated.
        expect(a.rest_not_flown?.length).toBeGreaterThan(0);
        expect(a.rest_not_flown[0].detail).toContain("rest NOT FLOWN");
        expect(a.rest_not_flown[0].residual_mm3).toBeGreaterThan(25);
      } else {
        expect(total(a)).toBeLessThan(1039.5);
      }
    },
    120_000,
  );

  test.skipIf(!HAVE_BENCH)(
    "kookabus: rest seconds collapse from whole-contour 177.3 to corner-only 76.3",
    () => {
      const on = replan("kookabus", { rest_machining: true });
      const a = on.plans[0];
      const rest = a.layers.filter((l: Obj) => l.rest);
      expect(rest).toHaveLength(1);
      expect(rest[0].layer).toBe("P01_P01__POCKET_D18.80");
      expect(rest[0].seconds).toBeLessThan(90);
      expect(rest[0].rest.residual_before_mm3).toBe(366);
      expect(rest[0].rest.residual_after_mm3).toBe(10.2);
      expect(a.change_seconds).toBe(360);
    },
    120_000,
  );

  test.skipIf(!HAVE_BENCH)(
    "container/real_container_auto rest on byte-identical to explicit false; absent reports only",
    () => {
      for (const name of ["container", "real_container_auto"]) {
        const on = replan(name, { rest_machining: true });
        const off = replan(name, { rest_machining: false });
        expect(JSON.stringify(on.plans)).toBe(JSON.stringify(off.plans));
      }
      // Absent key: no flying anywhere, Plan A = explicit
      // false seconds/tools (tri-state preserved).
      for (const name of ["machined", "eight_parts", "kookabus"]) {
        const absent = replan(name, {});
        const off = replan(name, { rest_machining: false });
        expect(absent.plans[0].layers.some((l: Obj) => l.rest)).toBe(false);
        expect([absent.plans[0].cutting_seconds, absent.plans[0].change_seconds])
          .toEqual([off.plans[0].cutting_seconds, off.plans[0].change_seconds]);
        expect(absent.plans[0].rest_not_flown?.length).toBeGreaterThan(0);
        expect(
          absent.plans[0].rest_not_flown.every(
            (r: Obj) => r.reason === "rest_not_enabled",
          ),
        ).toBe(true);
      }
    },
    180_000,
  );
});

describe("rest ordering unlock-first (scoped)", () => {
  test("rest tool group does not split: roughs that unblock rests go first", () => {
    // X = EM6.35 roughs (unblock Y rests), Y = EM4.76
    // pockets + rests depending on X. Pool tie 2v2, name
    // order starts Y and splits it (Y X Y = 2 changes);
    // unlock-first starts X (X Y = 1 change).
    const mk = (layer: string, tool: string, dep: number | null) => ({
      layer, operation: "pocket", tool_id: tool,
      depends_on_entry: dep,
    });
    const entries = [
      mk("P1", "EM4.76", null), mk("P2", "EM4.76", null),
      mk("P3", "EM6.35", null), mk("P4", "EM6.35", null),
      mk("P3", "EM4.76", 2), mk("P4", "EM4.76", 3),
    ];
    const [ordered] = orderEntries(
      entries as never, (e: Obj) => e.tool_id, undefined,
      { unlockFirst: true } as never,
    ) as unknown as [Obj[], string[]];
    const seq = ordered.map((e) => e.tool_id);
    const changes = seq.filter((t, i) => i > 0 && t !== seq[i - 1]).length;
    expect(changes).toBe(1);
    expect(seq.slice(0, 2)).toEqual(["EM6.35", "EM6.35"]);
  });
});

// Rect loop helper for generator unit legs.
function rectLoop(x0: number, y0: number, x1: number, y1: number): Obj {
  const line = (ax: number, ay: number, bx: number, by: number) => ({
    kind: "line", p1: { x: ax, y: ay }, p2: { x: bx, y: by },
  });
  return {
    layer: "POCKET_D5.00", closed: true,
    segs: [
      line(x0, y0, x1, y0), line(x1, y0, x1, y1),
      line(x1, y1, x0, y1), line(x0, y1, x0, y0),
    ],
  };
}
function restEntry(roughR: number, loops: Obj[]): Obj {
  const entries = buildPocket(
    { layer: "POCKET_D5.00", operation: "pocket", part: "P", start_depth: 0, cut_depth: 5, floor_z: 9 } as never,
    {
      operation: "pocket", kind: "finish", layer: "POCKET_D5.00",
      tool_id: "EM4.76", allowance_mm: 0, overcut_mm_per_side: 0,
      tabs: null,
      rest: {
        residual_before_mm3: 173.1, residual_after_mm3: 24.3,
        threshold_mm3: 25, corner_radius_before_mm: roughR,
        corner_radius_after_mm: 2.38,
      },
    } as never,
    { id: "EM4.76", kind: "endmill", dia_mm: 4.7625, feed_mm_s: 23.81, plunge_mm_s: 7.94, spindle_rpm: 20000, stepdown_mm: 2.381, stepover_mm: 1.905 } as never,
    { name: "P", z_top: 14, top_z: 14 } as never,
    19,
    loops as never,
  ) as unknown as Obj[];
  expect(entries).toHaveLength(1);
  return entries[0]!;
}
function feedXY(e: Obj): { len: number; pts: { x: number; y: number }[] } {
  let len = 0;
  const pts: { x: number; y: number }[] = [];
  let prev: Obj | null = null;
  for (const m of e.moves as Obj[]) {
    if (m.t !== "rapid") {
      pts.push({ x: m.x, y: m.y });
      if (prev && prev.t !== "rapid")
        len += Math.hypot(m.x - prev.x, m.y - prev.y);
    }
    prev = m;
  }
  return { len, pts };
}

describe("rest corner-only generator", () => {
  test("rect pocket: feed only near corners, length collapses vs whole contour", () => {
    const e = restEntry(6.35, [rectLoop(0, 0, 60, 40)]);
    const { len, pts } = feedXY(e);
    // Whole contour twice would be ~2*182 = 364 mm.
    expect(len).toBeLessThan(80);
    expect(len).toBeGreaterThan(20);
    const corners = [[0, 0], [60, 0], [60, 40], [0, 40]];
    for (const p of pts) {
      const d = Math.min(...corners.map(([cx, cy]) => Math.hypot(p.x - cx!, p.y - cy!)));
      expect(d).toBeLessThan(10);
    }
    expect(e.notes.join(" ")).toContain("rest corner-only");
  });

  test("island contour corner-only too", () => {
    const e = restEntry(6.35, [rectLoop(0, 0, 80, 60), rectLoop(30, 20, 50, 40)]);
    const { len, pts } = feedXY(e);
    expect(len).toBeLessThan(160);
    const corners = [
      [0, 0], [80, 0], [80, 60], [0, 60],
      [30, 20], [50, 20], [50, 40], [30, 40],
    ];
    for (const p of pts) {
      const d = Math.min(...corners.map(([cx, cy]) => Math.hypot(p.x - cx!, p.y - cy!)));
      expect(d).toBeLessThan(12);
    }
  });

  test("hostile rest record: bogus rough radius falls back whole-contour, named", () => {
    for (const roughR of [2.38, 1, Number.NaN, -3]) {
      const e = restEntry(roughR, [rectLoop(0, 0, 60, 40)]);
      const { len } = feedXY(e);
      expect(len).toBeGreaterThan(300);
      expect(e.notes.join(" ")).toContain("rest corner-only fallback");
    }
  });

  test("non-rest finish byte-identical shape: whole contour, no rest note", () => {
    const entries = buildPocket(
      { layer: "POCKET_D5.00", operation: "pocket", part: "P", start_depth: 0, cut_depth: 5, floor_z: 9 } as never,
      { operation: "pocket", kind: "finish", layer: "POCKET_D5.00", tool_id: "EM4.76", allowance_mm: 0, overcut_mm_per_side: 0, tabs: null } as never,
      { id: "EM4.76", kind: "endmill", dia_mm: 4.7625, feed_mm_s: 23.81, plunge_mm_s: 7.94, spindle_rpm: 20000, stepdown_mm: 2.381, stepover_mm: 1.905 } as never,
      { name: "P", z_top: 14, top_z: 14 } as never,
      19,
      [rectLoop(0, 0, 60, 40)] as never,
    ) as unknown as Obj[];
    const { len } = feedXY(entries[0]!);
    expect(len).toBeGreaterThan(300);
    expect(entries[0]!.notes.join(" ")).not.toContain("rest");
  });
});

describe("rest corner-only planner seconds", () => {
  test("sharp pocket rest seconds priced corner-only, not whole contour", () => {
    const pocket: PlanInputLayer = {
      layer: "POCKET_D5.00", operation: "pocket",
      start_depth: 0, cut_depth: 5, floor_z: 9,
      est: {
        depth_mm: 5, area_mm2: 2400, min_width_mm: 40,
        perimeter_mm: 200, corner_radius_mm: 0,
        bbox_mm: [-30, -20, 30, 20],
      },
    } as PlanInputLayer;
    const rest: ToolplanSettings = {
      ...TOOLPLAN_DEFAULTS, rest_machining: true, max_plans: 10,
    } as ToolplanSettings;
    const tp = planTools([pocket], rest, 80) as Obj;
    const big = tp.plans.find((p: Obj) =>
      p.layers.some((l: Obj) => l.tool_id === "EM12.70" && l.kind === "endmill"),
    );
    const entry = big.layers.find((l: Obj) => l.rest);
    expect(entry).toBeDefined();
    // Whole-contour finish price was ~15 s (perim 200 twice
    // at EM4.76 feed); corner-only is 4 short runs + plunges.
    expect(entry.seconds).toBeLessThan(8);
    expect(entry.note).toContain("corner-only");
  });
});

describe("rest corner-only e2e (brep sharp pocket -> plan -> toolpaths -> sim)", () => {
  test(
    "rest on: corner runs only, leftover reduced, gouge 0, motion delta small; false byte-identical",
    async () => {
      const dir = scratchRoot();
      progDir = mkdtempSync(join(REPO, ".restcorneronly-prog-"));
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
      const off = await run("off", { ...base, rest_machining: false });
      const absent = await run("absent", { ...base });
      const on = await run("on", { ...base, rest_machining: true });

      // Explicit false silent; absent flies nothing,
      // toolpaths byte-identical, leftover named.
      expect(JSON.stringify(off.job.tool_plan)).not.toContain('"rest"');
      expect(JSON.stringify(absent.job.toolpaths))
        .toBe(JSON.stringify(off.job.toolpaths));

      const chosenOf = (job: Obj) =>
        job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
      const onChosen = chosenOf(on.job);
      const restLayer = onChosen.layers.find((l: Obj) => l.rest);
      expect(restLayer).toBeDefined();
      expect(restLayer.rest.residual_before_mm3).toBeCloseTo(207.7, 0);
      expect(restLayer.rest.residual_after_mm3).toBeLessThanOrEqual(25);

      // Rest op feed stays near the pocket corners
      // (20,20)-(160,120); whole contour would run the
      // full 140x100 walls twice (~960 mm).
      const restOps = on.job.toolpaths.operations.filter(
        (o: Obj) => o.tool_id === restLayer.tool_id && o.operation === "pocket",
      );
      expect(restOps.length).toBeGreaterThan(0);
      let feedLen = 0;
      const corners = [[20, 20], [160, 20], [160, 120], [20, 120]];
      for (const op of restOps) {
        expect(op.notes.join(" ")).toContain("rest corner-only");
        let prev: Obj | null = null;
        for (const m of op.moves as Obj[]) {
          if (m.t !== "rapid") {
            const d = Math.min(
              ...corners.map(([cx, cy]) => Math.hypot(m.x - cx!, m.y - cy!)),
            );
            expect(d).toBeLessThan(12);
            if (prev && prev.t !== "rapid")
              feedLen += Math.hypot(m.x - prev.x, m.y - prev.y);
          }
          prev = m;
        }
      }
      expect(feedLen).toBeLessThan(160);

      const simOff = simVerifyEnvelope(off.out) as Obj;
      const simOn = simVerifyEnvelope(on.out) as Obj;
      const extra = (sim: Obj) => sim.validation.parts[0].extra_volume_mm3 as number;
      console.log(
        `rest corner-only e2e: sim extra off ${extra(simOff)} -> on ${extra(simOn)} mm3; ` +
          `motion off ${off.job.toolpaths.motion_time_s} on ${on.job.toolpaths.motion_time_s}; ` +
          `rest feed ${feedLen.toFixed(1)} mm; gouge on ${simOn.global.gouge_columns}`,
      );
      expect(extra(simOn)).toBeLessThan(extra(simOff) / 3);
      expect(simOn.global.gouge_columns).toBe(0);
      expect(simOn.counts.failed_probes).toBe(0);
      // Motion delta collapses from +60.1 s (whole contour)
      // to corner runs + plunges.
      expect(on.job.toolpaths.motion_time_s - off.job.toolpaths.motion_time_s)
        .toBeLessThan(25);
    },
    300_000,
  );
});
