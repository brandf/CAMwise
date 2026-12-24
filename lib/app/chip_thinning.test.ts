// v428chipthinning (ADc adaptive chip-thinning feed-up) —
// M1 measurement + failing e2e.
//
// Verify-first on base v4 c2975626 (probe, tmp-scratch, bench
// fixtures copied read-only from the v4 tree, node_modules
// copied from boundaryraster brepjs sibling, never bun
// install): adaptive morph segments carry NO per-move feed —
// the move model is {t,x,y,z} and every XY feed runs at the
// operation's feed_mm_s (moves.ts, posts/common.ts), so the
// adaptive path flies at the conventional feed despite its
// bounded radial engagement (ADa/ADb: container pocket max
// engagement 145 -> 85 deg). Square 60x40 EM6.35 adaptive at
// stepover engagement: motion 70.09 s vs conventional 62.40 s,
// op feed 30 mm/s, move feeds all absent. Bench replan
// (adaptive default ON vs explicit false): container cutting
// 247.9 vs 240.6, eight_parts 687.3 vs 680.9 — the morph
// path premium is priced, no chip-thinning credit anywhere.
//
// Chip-thinning physics (the derived factor): radial
// engagement ae on diameter D, r = ae/D. Engagement angle
// acos(1-2r); max chip thickness scales as sin(angle) =
// 2*sqrt(r(1-r)) for r < 0.5, so restoring the full-width
// chip load multiplies feed by 1/(2*sqrt(r(1-r))):
// r=0.40 (default stepover engagement) x1.021, r=0.25 x1.155,
// r=0.20 x1.250, r=0.10 x1.667, r>=0.5 x1 (no thinning).
// Honest scale: at the default engagement the feed-up is
// ~2% on morph segments after the entry ramp — it claws
// back part of the morph premium, it does not make adaptive
// faster than conventional rings. Fine-engagement adaptive
// (the HSM form) gains proportionally more.
//
// The slice: per-move feed_mm_s on adaptive morph segments
// after the two-turn entry ramp (ramp + bottom wall-ring
// repeat stay at base feed — axial entry / wall contour),
// factor derived from engagement/dia, clamped by a named cap
// (toolplan.adaptive_feed_up_max, default x2; 1 = feed-up
// off, byte-identical adaptive) and by machine_limits
// max_feed_mm_s when configured (stamped on the plan layer),
// every clamp named in the entry note, hostile cap/max-feed
// refused by name (adaptive_feed_up_invalid). Estimator
// prices the same factor. Moves/post/gcode-verify/validator
// honour + check the per-move feed; post over-limit feed
// still refuses post_limit_exceeded by name. Explicit
// adaptive_clearing:false stays byte-identical (no clearing,
// no feed-up keys, no per-move feeds).
//
// E2E LEG (Brandon Dec 23): bench container plan default vs
// adaptive_feed_up_max:1 — raised feeds on morph segments,
// motion down vs the no-feed-up adaptive baseline, gcode
// carries the raised F, sim-verify gouge 0 / failed 0,
// engagement geometry unchanged (same XY/Z moves).
//
// Run: bun test lib/app/chip_thinning.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths } from "./commands.ts";
import type { CmdCtx } from "./commands.ts";
import { CamwiseError } from "../model/errors.ts";
import { chipThinningFeedFactor } from "../model/feeds_speeds.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { buildPocket } from "../execution/toolpaths.ts";
import { flattenToolpaths, summarizeMotion } from "../execution/moves.ts";
import { validatePreferences } from "../model/config-validate.ts";
import { replanJob } from "../pipeline/toolplan.ts";
import type { Loop } from "../geometry/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");
const BENCH_HOME = join(REPO, "docs-v4", "bench", "home");
const HAVE_BENCH = existsSync(join(BENCH, "container", "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench fixture absent — copy it in read-only)";

type Obj = Record<string, any>;
let root = "";
function scratchRoot(): string {
  if (!root) {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "chipthinning-"));
  }
  return root;
}
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function loopFromPts(pts: [number, number][]): Loop {
  return {
    layer: "P", closed: true,
    segs: pts.map(([a, b], i) => {
      const [c, d] = pts[(i + 1) % pts.length]!;
      return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
    }),
  };
}
const SQUARE = loopFromPts([[0, 0], [60, 0], [60, 40], [0, 40]]);
const LAYER: Obj = {
  layer: "P", operation: "pocket", start_depth: 0, cut_depth: 6, floor_z: 6,
};
const TOOL: Obj = {
  id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
  plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54,
};
const PART: Obj = { name: "P", top_z: 12, z_top: 12 };
function build(extra: Obj = {}): Obj[] {
  return buildPocket(
    LAYER as never,
    {
      layer: "P", operation: "pocket", kind: "endmill", tool_id: "EM6.35",
      seconds: 0, allowance_mm: 0, overcut_mm_per_side: 0, tabs: null,
      note: "", ...extra,
    } as never,
    TOOL as never, PART as never, 17, [SQUARE],
  ) as Obj[];
}
function motion(entries: Obj[]): number {
  return summarizeMotion(flattenToolpaths({
    version: 1, plan: "A", clearance_z_mm: 17,
    operations: entries, skipped: [],
    stats: { operations: 0, moves: 0, rapid: 0, feed: 0, arc: 0 },
  } as never)).totalSeconds;
}
const raised = (entries: Obj[]): Obj[] =>
  entries.flatMap((e) => e.moves.filter((m: Obj) => m.feed_mm_s !== undefined));
const xyz = (entries: Obj[]): string =>
  JSON.stringify(entries.map((e) => e.moves.map((m: Obj) => [m.t, m.x, m.y, m.z])));

describe("chip-thinning factor (unit)", () => {
  test("derived factor: r=0.4 x1.021, 0.25 x1.155, 0.1 x1.667, >=0.5 x1, cap clamps", () => {
    expect(chipThinningFeedFactor(2.54, 6.35)).toBeCloseTo(1.0206, 4);
    expect(chipThinningFeedFactor(1.5875, 6.35)).toBeCloseTo(1.1547, 4);
    expect(chipThinningFeedFactor(0.635, 6.35)).toBeCloseTo(1.6667, 4);
    expect(chipThinningFeedFactor(3.175, 6.35)).toBe(1);
    expect(chipThinningFeedFactor(6.35, 6.35)).toBe(1);
    // Cap: default x2 binds at very fine engagement; explicit
    // cap 1 = no feed-up; hostile inputs derive no feed-up.
    expect(chipThinningFeedFactor(0.3175, 6.35)).toBe(2);
    expect(chipThinningFeedFactor(0.635, 6.35, 1.2)).toBe(1.2);
    expect(chipThinningFeedFactor(0.635, 6.35, 1)).toBe(1);
    expect(chipThinningFeedFactor(0, 6.35)).toBe(1);
    expect(chipThinningFeedFactor(Number.NaN, 6.35)).toBe(1);
    expect(chipThinningFeedFactor(1, 0)).toBe(1);
  });
});

describe("adaptive morph feed-up (generator)", () => {
  test("morph segments after ramp carry raised feed; geometry + ramp/wall unchanged; motion down", () => {
    const noUp = build({ clearing: "adaptive", adaptive_feed_up_max: 1 });
    const up = build({ clearing: "adaptive" });
    // Same XY/Z path (engagement unchanged), only feeds added.
    expect(xyz(up)).toBe(xyz(noUp));
    expect(raised(noUp).length).toBe(0);
    const r = raised(up);
    expect(r.length).toBeGreaterThan(0);
    // 30 * 1.0206 = 30.619 mm/s on every raised segment.
    for (const m of r) expect(m.feed_mm_s).toBeCloseTo(30.619, 3);
    // Entry ramp (first feed moves, Z descending) stays base.
    const firstFeeds = up[0].moves.filter((m: Obj) => m.t === "feed").slice(0, 5);
    for (const m of firstFeeds) expect(m.feed_mm_s).toBeUndefined();
    // Named in the record.
    expect(up[0].notes.join(" ")).toContain("chip-thinning feed-up");
    expect(up[0].notes.join(" ")).toContain("x1.021");
    // Motion down vs no-feed-up adaptive (base probe 70.09 s).
    console.log(`square adaptive motion no-up ${motion(noUp).toFixed(2)}s feed-up ${motion(up).toFixed(2)}s raised ${r.length} moves`);
    expect(motion(noUp)).toBeCloseTo(70.09, 1);
    expect(motion(up)).toBeLessThan(motion(noUp));
    // Conventional: no per-move feeds, no chip note.
    const conv = build();
    expect(raised(conv).length).toBe(0);
    expect(conv[0].notes.join(" ")).not.toContain("chip-thinning");
  }, 120_000);

  test("fine engagement gains more; cap and machine max clamp BY NAME; hostile refuses", () => {
    const fine = build({ clearing: "adaptive", adaptive_engagement_mm: 1.27 });
    // r=0.2 -> x1.25 -> 37.5 mm/s.
    for (const m of raised(fine)) expect(m.feed_mm_s).toBeCloseTo(37.5, 3);
    expect(fine[0].notes.join(" ")).toContain("x1.25");
    // Cap below derived: clamped + named.
    const capped = build({
      clearing: "adaptive", adaptive_engagement_mm: 0.635,
      adaptive_feed_up_max: 1.2,
    });
    for (const m of raised(capped)) expect(m.feed_mm_s).toBeCloseTo(36, 3);
    expect(capped[0].notes.join(" ")).toMatch(/cap.*x1\.2|clamp/);
    // Machine max feed below derived: clamped + named.
    const mach = build({
      clearing: "adaptive", adaptive_engagement_mm: 1.27,
      adaptive_max_feed_mm_s: 33,
    });
    for (const m of raised(mach)) expect(m.feed_mm_s).toBeCloseTo(33, 3);
    expect(mach[0].notes.join(" ")).toMatch(/machine max feed 33/);
    // Machine max at/below base feed: no raised moves, named.
    const machLow = build({
      clearing: "adaptive", adaptive_max_feed_mm_s: 25,
    });
    expect(raised(machLow).length).toBe(0);
    expect(machLow[0].notes.join(" ")).toMatch(/machine max feed 25/);
    // Hostile cap / max-feed refuse by name, never silently.
    for (const bad of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(
        () => build({ clearing: "adaptive", adaptive_feed_up_max: bad }),
        String(bad),
      ).toThrow(/adaptive_feed_up/);
    for (const bad of [0, -5, Number.NaN])
      expect(
        () => build({ clearing: "adaptive", adaptive_max_feed_mm_s: bad }),
        String(bad),
      ).toThrow(/adaptive_feed_up/);
  }, 120_000);

  test("config validation: adaptive_feed_up_max >= 1, hostile refuses", () => {
    const ok = validatePreferences(
      { toolplan: { adaptive_feed_up_max: 1.5 } }, "test",
    ) as Obj;
    expect(ok.toolplan.adaptive_feed_up_max).toBe(1.5);
    for (const bad of [0.5, 0, -1, "2"])
      expect(() => validatePreferences(
        { toolplan: { adaptive_feed_up_max: bad } }, "test",
      )).toThrow(/adaptive_feed_up_max/);
  });
});

describe(`chip-thinning planner pricing (bench replan)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)(
    "container/eight default cutting down from ADb pins; cap 1 = ADb exact; explicit false byte-identical keys",
    () => {
      for (const [name, adB, offCut] of [
        ["container", 247.9, 240.6],
        ["eight_parts", 687.3, 680.9],
      ] as const) {
        const job = JSON.parse(
          readFileSync(join(BENCH, name, "job.json"), "utf-8"),
        ) as Obj;
        const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
        const dflt = replanJob(job as never, cfg as never) as Obj;
        const cap1 = replanJob(job as never, {
          ...cfg, adaptive_feed_up_max: 1,
        } as never) as Obj;
        const off = replanJob(job as never, {
          ...cfg, adaptive_clearing: false,
        } as never) as Obj;
        console.log(`${name} cutting default ${dflt.plans[0].cutting_seconds} cap1 ${cap1.plans[0].cutting_seconds} (ADb ${adB}) off ${off.plans[0].cutting_seconds}`);
        expect(cap1.plans[0].cutting_seconds).toBe(adB);
        expect(dflt.plans[0].cutting_seconds).toBeLessThan(adB);
        expect(off.plans[0].cutting_seconds).toBe(offCut);
        for (const p of off.plans)
          for (const l of p.layers) {
            expect("clearing" in l).toBe(false);
            expect("adaptive_feed_up_max" in l).toBe(false);
            expect("adaptive_max_feed_mm_s" in l).toBe(false);
          }
        // Configured cap stamps on adaptive pocket layers only.
        const capped = replanJob(job as never, {
          ...cfg, adaptive_feed_up_max: 1.5,
        } as never) as Obj;
        for (const l of capped.plans[0].layers.filter(
          (x: Obj) => x.operation === "pocket" && x.kind !== "finish",
        )) expect(l.adaptive_feed_up_max).toBe(1.5);
        for (const l of capped.plans[0].layers.filter(
          (x: Obj) => x.operation !== "pocket",
        )) expect("adaptive_feed_up_max" in l).toBe(false);
      }
    },
    120_000,
  );
});

describe(`chip-thinning e2e pipeline (bench container)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH || !existsSync(join(BENCH_HOME, "machine.json")))(
    "plan default -> raised feeds + motion down vs cap-1 -> gcode raised F -> sim verify clean gouge 0",
    async () => {
      const home = join(scratchRoot(), "pipe-home");
      mkdirSync(home, { recursive: true });
      for (const f of ["machine.json", "clamps.json", "tools.json", "preferences.json"])
        cpSync(join(BENCH_HOME, f), join(home, f));
      const step = join(scratchRoot(), "container.step");
      cpSync(join(BENCH, "container", "inputs", "input.step"), step);

      const runPipeline = async (name: string, toolplan: Obj) => {
        const cfgPath = join(scratchRoot(), `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify({ toolplan }));
        const out = join(scratchRoot(), name);
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step, out, mode: "full" });
        await cmdToolpaths(ctx, { job_dir: out });
        await cmdGuides(ctx, { job_dir: out });
        await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
        let thrown: unknown = null;
        try {
          await cmdSim(ctx, { job_dir: out, verify: true });
        } catch (e) {
          thrown = e;
        }
        if (thrown !== null)
          expect(String((thrown as CamwiseError).errorName))
            .not.toMatch(/clamp_collision|holder_collision/);
        const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
        const gcode = readdirSync(join(out, "gcode"))
          .filter((f) => f.endsWith(".nc"))
          .map((f) => readFileSync(join(out, "gcode", f), "utf-8"))
          .join("\n");
        return { out, job, gcode };
      };

      const cap1 = await runPipeline("pipe-cap1", { adaptive_feed_up_max: 1 });
      const dflt = await runPipeline("pipe-default", {});

      const pocketOps = (job: Obj) =>
        job.toolpaths.operations.filter((o: Obj) => o.operation === "pocket");
      expect(raised(pocketOps(cap1.job)).length).toBe(0);
      const r = raised(pocketOps(dflt.job));
      expect(r.length).toBeGreaterThan(0);
      const opFeed = pocketOps(dflt.job)[0].feed_mm_s;
      for (const m of r) expect(m.feed_mm_s).toBeGreaterThan(opFeed);
      expect(pocketOps(dflt.job)[0].notes.join(" ")).toContain("chip-thinning feed-up");
      // Same geometry as cap-1 (engagement unchanged).
      expect(xyz(pocketOps(dflt.job))).toBe(xyz(pocketOps(cap1.job)));
      // Motion down vs the no-feed-up adaptive baseline.
      console.log(`container motion cap1 ${cap1.job.toolpaths.motion_time_s}s default ${dflt.job.toolpaths.motion_time_s}s raised ${r.length} moves feed ${opFeed}->${r[0].feed_mm_s}`);
      expect(dflt.job.toolpaths.motion_time_s)
        .toBeLessThan(cap1.job.toolpaths.motion_time_s);
      // Gcode carries the raised feed (mm/min), cap-1 does not.
      const raisedF = `F${Math.round(r[0].feed_mm_s * 60)}`;
      expect(dflt.gcode).toContain(raisedF);
      expect(cap1.gcode).not.toContain(raisedF);
      // Sim verify clean, gouge 0.
      const body = simVerifyEnvelope(dflt.out) as Obj;
      expect(body.counts.failed_probes).toBe(0);
      expect(body.global.gouge_columns).toBe(0);
    },
    900_000,
  );
});
