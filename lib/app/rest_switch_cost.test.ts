// v428restswitchcost (REc machined rest switch cost,
// Round 4) — M1 measurement + failing legs.
//
// Verify-first on base v4 87c0a65c (probe, TMPDIR=
// tmp-scratch, bench five jobs excl sim copied read-only
// from camwise-v4, node_modules copied from the
// boundaryraster brepjs sibling, never bun install).
// Replan stored job + snapshot cfg (tool_change 120 s),
// rest explicit true vs explicit false, Plan A
// cutting/change/total:
//   machined    off 214.5/120/334.5 [EM3.17,EM9.53]
//               on  243.0/240/483.0 (+44.4%) rest 3xEM3.17
//   eight_parts off 685.9/120/805.9
//               on  655.5/360/1015.5 (+26.0%) rest 2,
//               P07 NOT FLOWN overcut_pocket 109.5 named
//   kookabus    off 5383.6/360/5743.6
//               on  5460.7/360/5820.7 (+1.3%) rest EM1.59
//
// Machined decomposition (the +148.5 s): switch +120
// (one extra change), rest motion +26.8 (3 corner-only
// rests 8.2+9.7+8.9), travel/other +1.7. The extra
// switch is structural for the winning assignment
// {EM9.53 rough+profile, EM3.17 drill+rest}: rough
// EM9.53 < rest EM3.17 < profile EM9.53 (profile-last)
// forces the return. Regrouping already absorbed the
// rest tool (EM4.76 -> EM3.17 already flown); a
// 1-change assignment needs profile tool = rest tool,
// measured worse every way (tool shrink EM4.76
// 412.2/120/532.2 rest 0; EM12.70 rough + EM3.17
// rest+profile 462.9/120/582.9; EM4.76 rest+profile
// with EM9.53 rough needs EM3.17 for the D5 bore —
// bore gate dia <= 0.8*hole — so 2 changes at
// ~265/240 by hand-pricing, worse than 483).
//
// But cheaper 2-change candidates exist in the
// enumeration and are mis-ordered into 3 changes
// (max_plans=60 probe): G {EM12.70 pockets, EM3.17
// drills+rests, EM6.35 bores+profiles} cutting 218.8
// ordered EM6.35>EM12.70>EM3.17>EM6.35 = 360 change;
// L {EM12.70,EM3.17,EM9.53 bore+profiles} cutting
// 228.7 ordered EM9.53>EM12.70>EM3.17>EM9.53 = 360.
// Cause: orderEntries' finishable pick starts the
// profile tool's non-profile entries (the bores, a
// small finishable group) FIRST, splitting that tool
// around the rest block; the bores unblock nothing
// and could ride immediately before the profiles
// (same tool, profile-last intact, no dependency
// crossed). Ordered grouped, G prices 218.8/240 =
// 458.8 total (+37.2% vs off, -24.2 vs today) with
// the same 3 rests clearing to EM3.17.
//
// Fix shape (M2): in the unlock-first (rest-plan)
// ordering only, a pooled tool that flies profiles
// and whose available entries unblock no other-tool
// entry is deferred while any other pooled tool
// exists — its entries group adjacent to its
// profiles. Unlockers (rough pockets the rests
// depend on, facing) are never deferred; explicit
// false / absent plans never take this path
// (unlockFirst is scoped to plans carrying a rest
// entry), so their motion stays byte-identical.
// Eight_parts stays 3 changes structurally (EM6.35
// rough+profile return + EM3.17 drill block; P07
// NOT FLOWN stands); kookabus must not regress.
//
// E2E LEG: machined stored job, replanned rest-on
// plan spliced in, toolpaths + gcode roundtrip verify
// + sim: base motion 257.0, sim extra 43.487, gouge 0
// (off motion 218.1, extra 220.895).
//
// M2 flown: machined Plan A 218.7/240/458.7 blocks
// EM12.70>EM3.17>EM6.35 (total -24.3 vs base, +37.1%
// vs off; switch still 2 changes — the win is the
// grouped candidate now ranking first, cutting
// 243 -> 218.7). Motion 257.0 -> 229.3, gouge 0,
// failed probes 0, gcode roundtrip verified. Sim
// extra 43.487 -> 99.427, decomposed: it is the
// EM6.35-profile kerf/void class, not pocket
// leftover — candidate E (EM6.35 rough+profile,
// EM3.17 rests) measures extra 100.052, candidate B
// (same EM12.70 pockets+rests as A, EM9.53 profiles)
// 43.462; and the EM9.53-profile plans carry the
// pre-existing stock_oopsie 368.385 into the part,
// which A eliminates (oopsie 0). Pocket residual
// after rest stays analytic <= 25/pocket (EM3.17).
// Eight_parts/kookabus Plan A byte-identical totals
// (1015.5 / 5820.7); explicit-false and absent
// report-only motion unchanged (deferral is scoped
// to rest-carrying plans).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/rest_switch_cost.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { replanJob, orderEntries } from "../pipeline/toolplan.ts";
import { cmdToolpaths, type CmdCtx } from "./commands.ts";
import { gcodeEnvelope } from "../execution/gcode.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const HAVE_BENCH = existsSync(join(BENCH, "machined", "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench fixture absent — copy it in read-only)";
type Obj = Record<string, any>;

let root = "";
function scratchRoot(): string {
  if (!root) {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "restswitchcost-"));
  }
  return root;
}
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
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
const blocks = (p: Obj): string[] => {
  const seq: string[] = [];
  for (const l of p.layers) if (seq[seq.length - 1] !== l.tool_id) seq.push(l.tool_id);
  return seq;
};

describe(`rest switch cost bench replan${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)(
    "machined: rest-on total materially down from 483 (profile-tool bores grouped with profiles)",
    () => {
      const on = replan("machined", { rest_machining: true });
      const a = on.plans[0];
      const rest = a.layers.filter((l: Obj) => l.rest);
      expect(rest).toHaveLength(3);
      expect(new Set(rest.map((l: Obj) => l.tool_id)).size).toBe(1);
      for (const l of rest)
        expect(l.rest.residual_after_mm3).toBeLessThanOrEqual(25);
      // Two changes, and the grouped candidate wins:
      // base 243/240/483; grouped G-class 218.8/240.
      expect(a.change_seconds).toBe(240);
      expect(total(a)).toBeLessThanOrEqual(470);
      // Invariants: profiles last; every rest after its
      // rough pocket entry.
      const ops = a.layers.map((l: Obj) => l.operation);
      expect(ops.slice(-2)).toEqual(["profile", "profile"]);
      expect(ops.slice(0, -2)).not.toContain("profile");
      for (const l of rest) {
        const restIdx = a.layers.indexOf(l);
        const roughIdx = a.layers.findIndex(
          (x: Obj) => x.layer === l.layer && !x.rest,
        );
        expect(roughIdx).toBeGreaterThanOrEqual(0);
        expect(restIdx).toBeGreaterThan(roughIdx);
      }
      console.log(
        `machined rest-on: ${a.cutting_seconds}/${a.change_seconds}` +
          ` total ${total(a)} blocks ${blocks(a).join(">")}`,
      );
    },
    120_000,
  );

  test.skipIf(!HAVE_BENCH)(
    "kookabus/eight_parts rest-on not regressed; P07 NOT FLOWN named",
    () => {
      const kooka = replan("kookabus", { rest_machining: true });
      expect(kooka.plans[0].change_seconds).toBe(360);
      expect(total(kooka.plans[0])).toBeLessThanOrEqual(5820.7);
      expect(kooka.plans[0].layers.filter((l: Obj) => l.rest)).toHaveLength(1);
      const eight = replan("eight_parts", { rest_machining: true });
      expect(total(eight.plans[0])).toBeLessThanOrEqual(1015.5);
      expect(eight.plans[0].rest_not_flown).toHaveLength(1);
      expect(eight.plans[0].rest_not_flown[0].layer)
        .toBe("P07_P07__POCKET_D22.50");
      expect(eight.plans[0].rest_not_flown[0].reason).toBe("overcut_pocket");
    },
    120_000,
  );

  test.skipIf(!HAVE_BENCH)(
    "explicit false silent; absent report-only Plan A motion = explicit false",
    () => {
      const off = replan("machined", { rest_machining: false });
      const absent = replan("machined", {});
      expect(JSON.stringify(off.plans)).not.toContain('"rest"');
      expect(absent.plans[0].layers.some((l: Obj) => l.rest)).toBe(false);
      expect(
        absent.plans[0].layers.map((l: Obj) => [l.layer, l.tool_id, l.seconds]),
      ).toEqual(
        off.plans[0].layers.map((l: Obj) => [l.layer, l.tool_id, l.seconds]),
      );
      expect(absent.plans[0].rest_not_flown?.length).toBeGreaterThan(0);
      expect(
        absent.plans[0].rest_not_flown.every(
          (r: Obj) => r.reason === "rest_not_enabled",
        ),
      ).toBe(true);
    },
    120_000,
  );
});

// Ordering unit legs: entries in planner shape.
type E = {
  layer: string; operation: string; tool_id: string;
  depends_on_entry: number | null; rest?: Obj;
};
const mk = (
  layer: string, operation: string, tool: string,
  dep: number | null = null, rest = false,
): E => ({
  layer, operation, tool_id: tool, depends_on_entry: dep,
  ...(rest ? { rest: { residual_after_mm3: 10 } } : {}),
});
function order(entries: E[], unlockFirst = true): E[] {
  const [ordered] = orderEntries(
    entries as never, (e: Obj) => e.tool_id, undefined,
    unlockFirst ? { unlockFirst: true } as never : undefined,
  ) as unknown as [E[], string[]];
  return ordered;
}
const changesOf = (ordered: E[]) =>
  ordered.filter((e, i) => i > 0 && e.tool_id !== ordered[i - 1]!.tool_id).length;
const blocksOf = (ordered: E[]): string[] => {
  const seq: string[] = [];
  for (const e of ordered) if (seq[seq.length - 1] !== e.tool_id) seq.push(e.tool_id);
  return seq;
};

// Machined candidate G shape: EM12.70 pockets, EM3.17
// drills + rests, EM6.35 bores + profiles.
function gShape(): E[] {
  return [
    mk("DRILL_D5", "drill", "EM3.17"),
    mk("DRILL_D6", "drill", "EM3.17"),
    mk("DRILL_D8", "drill", "EM6.35"),
    mk("DRILL_D12", "drill", "EM6.35"),
    mk("POCKET_D3", "pocket", "EM12.70"),
    mk("POCKET_D5", "pocket", "EM12.70"),
    mk("POCKET_D9", "pocket", "EM12.70"),
    mk("POCKET_D3", "pocket", "EM3.17", 4, true),
    mk("POCKET_D5", "pocket", "EM3.17", 5, true),
    mk("POCKET_D9", "pocket", "EM3.17", 6, true),
    mk("THROUGH_CUT", "profile", "EM6.35"),
    mk("PROFILE_THRU", "profile", "EM6.35"),
  ];
}

describe("rest ordering profile-tool deferral (scoped)", () => {
  test("profile tool's non-unblocking bores ride with its profiles: 2 changes, not 3", () => {
    const ordered = order(gShape());
    expect(blocksOf(ordered)).toEqual(["EM12.70", "EM3.17", "EM6.35"]);
    expect(changesOf(ordered)).toBe(2);
    // Bores immediately before profiles, profiles last,
    // rests after their roughs.
    expect(ordered.slice(-4).map((e) => e.layer)).toEqual([
      "DRILL_D8", "DRILL_D12", "THROUGH_CUT", "PROFILE_THRU",
    ]);
    for (const e of ordered.filter((x) => x.rest)) {
      const rough = ordered.findIndex(
        (x) => x.layer === e.layer && !x.rest,
      );
      expect(ordered.indexOf(e)).toBeGreaterThan(rough);
    }
  });

  test("without unlockFirst the original pick is unchanged (explicit-false scope)", () => {
    const ordered = order(gShape(), false);
    expect(blocksOf(ordered)[0]).toBe("EM6.35");
    expect(changesOf(ordered)).toBe(3);
  });

  test("hostile: profile tool that unblocks rests is never deferred past them", () => {
    // EM9.53 rough pockets + bore + profiles; rests
    // depend on the pockets. Deferring EM9.53 whole
    // would strand the rests; it must go first.
    const entries = [
      mk("DRILL_D5", "drill", "EM3.17"),
      mk("DRILL_D12", "drill", "EM9.53"),
      mk("POCKET_D3", "pocket", "EM9.53"),
      mk("POCKET_D5", "pocket", "EM9.53"),
      mk("POCKET_D3", "pocket", "EM3.17", 2, true),
      mk("POCKET_D5", "pocket", "EM3.17", 3, true),
      mk("PROFILE_THRU", "profile", "EM9.53"),
    ];
    const ordered = order(entries);
    expect(blocksOf(ordered)).toEqual(["EM9.53", "EM3.17", "EM9.53"]);
    expect(changesOf(ordered)).toBe(2);
    expect(ordered[ordered.length - 1]!.operation).toBe("profile");
    for (const e of ordered.filter((x) => x.rest)) {
      const rough = ordered.findIndex(
        (x) => x.layer === e.layer && !x.rest,
      );
      expect(ordered.indexOf(e)).toBeGreaterThan(rough);
    }
  });

  test("hostile: facing on the profile tool still goes first (unblocks the part)", () => {
    const entries = [
      mk("FACING", "facing", "EM6.35"),
      mk("POCKET_D5", "pocket", "EM12.70"),
      mk("POCKET_D5", "pocket", "EM3.17", 1, true),
      mk("DRILL_D8", "drill", "EM6.35"),
      mk("PROFILE_THRU", "profile", "EM6.35"),
    ];
    const ordered = order(entries);
    expect(ordered[0]!.layer).toBe("FACING");
    expect(ordered[ordered.length - 1]!.operation).toBe("profile");
    const restIdx = ordered.findIndex((e) => e.rest);
    const roughIdx = ordered.findIndex(
      (e) => e.layer === "POCKET_D5" && !e.rest,
    );
    expect(restIdx).toBeGreaterThan(roughIdx);
  });

  test("degenerate: only the profile tool pooled still progresses", () => {
    const entries = [
      mk("DRILL_D8", "drill", "EM6.35"),
      mk("PROFILE_THRU", "profile", "EM6.35"),
    ];
    const ordered = order(entries);
    expect(ordered.map((e) => e.layer)).toEqual(["DRILL_D8", "PROFILE_THRU"]);
  });
});

describe(`rest switch cost e2e (machined stored job${SKIP})`, () => {
  test.skipIf(!HAVE_BENCH)(
    "rest-on plan+toolpaths+gcode verify+sim: oopsie eliminated, gouge 0, motion down",
    async () => {
      const dir = scratchRoot();
      const run = async (name: string, on: boolean) => {
        const out = join(dir, name);
        cpSync(join(BENCH, "machined"), out, { recursive: true });
        execSync(`chmod -R u+w ${JSON.stringify(out)}`);
        const job = JSON.parse(
          readFileSync(join(out, "job.json"), "utf-8"),
        ) as Obj;
        const cfg =
          job.config_snapshot.libraries.preferences.contents.toolplan;
        const r = replanJob(
          job as never, { ...cfg, rest_machining: on } as never,
        ) as Obj;
        expect(r.error).toBeNull();
        job.tool_plan = { ...job.tool_plan, plans: r.plans, chosen: "A" };
        delete job.toolpaths;
        delete job.gcode;
        delete job.sim;
        writeFileSync(join(out, "job.json"), JSON.stringify(job));
        const home = join(dir, "home");
        mkdirSync(home, { recursive: true });
        const ctx: CmdCtx = {
          json: true, configPath: null, home, signal: null,
        } as CmdCtx;
        await cmdToolpaths(ctx, { job_dir: out });
        // G-code roundtrip verify via the envelope: the
        // machined job carries a pre-existing
        // stock_oopsie (368.4 mm3 both off and on), so
        // cmdSim --verify refuses by name and no sim
        // fingerprint can stamp; the roundtrip dexel
        // verify is the gcode leg, sim extra/gouge are
        // measured through simVerifyEnvelope below.
        const verify = gcodeEnvelope(out, "grbl", false) as Obj;
        const job2 = JSON.parse(
          readFileSync(join(out, "job.json"), "utf-8"),
        ) as Obj;
        return { out, plan: r.plans[0], job: job2, verify };
      };
      const off = await run("off", false);
      const on = await run("on", true);
      const simOff = simVerifyEnvelope(off.out) as Obj;
      const simOn = simVerifyEnvelope(on.out) as Obj;
      const extra = (sim: Obj) =>
        sim.validation.parts[0].extra_volume_mm3 as number;
      console.log(
        `machined e2e: off ${off.plan.cutting_seconds}/${off.plan.change_seconds}` +
          ` motion ${off.job.toolpaths.motion_time_s} extra ${extra(simOff)};` +
          ` on ${on.plan.cutting_seconds}/${on.plan.change_seconds}` +
          ` total ${total(on.plan)} blocks ${blocks(on.plan).join(">")}` +
          ` motion ${on.job.toolpaths.motion_time_s} extra ${extra(simOn)}` +
          ` gouge ${simOn.global.gouge_columns}`,
      );
      expect(extra(simOff)).toBeGreaterThan(200);
      // Kerf/void class of the EM6.35 profile (see
      // header decomposition); the into-part oopsie
      // the EM9.53-profile plans carry is gone.
      expect(extra(simOn)).toBeLessThanOrEqual(105);
      expect(simOn.validation.parts[0].oopsie_volume_mm3).toBe(0);
      // v428fullpassh2pins re-pin: rest-off oopsie premise
      // stale — was >300 (368.385 into-part oopsie on the
      // EM9.53-profile plan), now 0 with extra 220.895 ->
      // 379.443 (+158.548 reclassified declared band).
      // Mover measured by bisect: v428stockoopsie profile
      // masks exclude the declared B24 overcut band
      // (restswitchcost/kookabussidebgouge/checka/em1
      // trees all 368.385/220.895, stockoopsie tree
      // 0/379.443, rest-on + motion identical throughout).
      expect(simOff.validation.parts[0].oopsie_volume_mm3)
        .toBe(0);
      expect(simOn.global.gouge_columns).toBe(0);
      expect(simOn.counts.failed_probes).toBe(0);
      expect(on.job.toolpaths.motion_time_s)
        .toBeLessThanOrEqual(off.job.toolpaths.motion_time_s + 40);
      expect(on.verify.roundtrip?.verified).toBe(true);
      expect(total(on.plan)).toBeLessThanOrEqual(470);
    },
    300_000,
  );
});
