// v428scallop (3Db constant-scallop finish spacing): the
// ball-nose finish raster steps rows at a fixed stepover
// (sqrt(8*R*h) for the flat-surface scallop target h, capped
// 0.5*dia), rows uniform in the across parameter sized by the
// MAX metric. Measured first-hand on base v4 af75dfc7 (probe
// in ~/workspace/tmp-scratch/v428scallop/): convex profile
// 60x40 (z 10/18/10 across, R 3.175, stepover 0.504) = 87
// rows / 10527 pts / 5263.5 mm feed, arc spacing
// 0.465..0.501, curvature +0.016..+0.020/mm, analytic scallop
// 0.0091..0.0104 mm — over the 0.01 target at the crown,
// wasted fineness at the edges. Concave trough (inverse) =
// 87 rows / 5258.6 mm, scallop 0.0080..0.0094 — rows that
// could widen ~5% and still hold target. Steep plane: scallop
// = flat formula (arc spacing already held), slope alone is
// not the defect; curvature + metric variation is. Gentle
// dome 60x40: scallop 0.0099..0.0101, still over target.
//
// M2 pins: opt-in config finish_constant_scallop_mm
// (false | target mm in [0.001, 0.5]; config file wins
// preferences, explicit false off; absent/false = no surface
// record, byte-identical toolpaths/estimates/pins; hostile /
// out-of-range refused finish_constant_scallop_invalid).
// Classifier carries the named target on the surface record
// (constantScallopMm, layout-invariant like the boundary);
// the shared raster (estimator + generator) marches rows so
// local arc spacing holds the target against local across
// curvature (s = 2*sqrt(2*R_eff*h - h^2), 1/R_eff = 1/R +
// kappa_across, capped at R = 0.5*dia), edge rows on the
// patch boundary, composing with the 3Da boundary raster.
// Stats report rows/points/feed/max-scallop before (fixed
// stepover) vs after, same words in plan + toolpath notes.
// Derivation failure (concave radius <= ball, non-finite
// metric/curvature, row-count explosion) falls back to the
// fixed-stepover raster BY NAME in the summary, never a
// guessed spacing. Hostile stored target refused by name at
// raster build, generation, and stored-geometry read.
// Edge-kiss semantics preserved (rows still ride the edge).
//
// E2E LEG: sculpted dome STEP planned scallop-on (0.01) vs
// off: surface record + flag, plan/gen note numbers agree,
// measured max scallop at/below target, rows/feed delta vs
// fixed reported, centres inside envelope, sim-verify gouge
// 0, off no record/flag, hostile stored target refused.
//
// Run: bun test lib/pipeline/finish_constant_scallop.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createKernel } from "../kernel/index.ts";
import {
  finishRasterToolpaths,
  finishConstantScallopSummary,
  nurbsSurfacePointOriented,
  validateFinishConstantScallop,
  type FinishSurface,
} from "../geometry/nurbs.ts";
import { resolveConfig, validatePreferences } from "../model/config-validate.ts";
import { cmdPlan, cmdToolpaths, type CmdCtx } from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";

const REPO = join(import.meta.dir, "..", "..") + "/";
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v428scallop-test");
mkdirSync(SCRATCH, { recursive: true });
type Obj = Record<string, any>;
const R = 3.175;
const STEP = 0.504; // sqrt(8*R*0.01), rounded as the planner records it

function surf(
  poles: { x: number; y: number; z: number }[][],
  degU: number, degV: number,
  extra: Partial<FinishSurface> = {},
): FinishSurface {
  return {
    kind: "bspline",
    nurbs: {
      degreeU: degU, degreeV: degV, poles,
      knotsU: [0, 1], knotsV: [0, 1],
      multiplicitiesU: [degU + 1, degU + 1],
      multiplicitiesV: [degV + 1, degV + 1],
      periodicU: false, periodicV: false,
    } as FinishSurface["nurbs"],
    uv: [0, 1, 0, 1], bbox: [0, 0, 60, 40],
    normal: { x: 0, y: 0, z: 1 }, centerUv: [0.5, 0.5],
    ...extra,
  };
}
// Across-v quadratic profile, straight along u (60 long).
const profile = (zs: number[], ys = [0, 20, 40], extra: Partial<FinishSurface> = {}) =>
  surf([0, 60].map((x) => ys.map((y, j) => ({ x, y, z: zs[j]! }))), 1, 2, extra);
const convex = (extra: Partial<FinishSurface> = {}) => profile([10, 18, 10], [0, 20, 40], extra);
const concave = (extra: Partial<FinishSurface> = {}) => profile([18, 10, 18], [0, 20, 40], extra);
const flat = (extra: Partial<FinishSurface> = {}) =>
  surf([[{ x: 0, y: 0, z: 10 }, { x: 0, y: 40, z: 10 }],
        [{ x: 60, y: 0, z: 10 }, { x: 60, y: 40, z: 10 }]], 1, 1, extra);

/** Independent measured scallop: at surface samples, bisect
 * the height h along the surface normal where the swept-ball
 * envelope (distance to the centre-path segments) equals R.
 * Max over an interior UV grid. */
function measuredMaxScallop(s: FinishSurface, passes: { x: number; y: number; z: number }[][]): number {
  type P = { x: number; y: number; z: number };
  const segs: [P, P][] = [];
  for (const pass of passes) for (let i = 1; i < pass.length; i++) segs.push([pass[i - 1]!, pass[i]!]);
  const cell = 1;
  const buckets = new Map<string, [P, P][]>();
  for (const seg of segs) {
    const key = `${Math.floor(seg[0].x / cell)},${Math.floor(seg[0].y / cell)}`;
    const arr = buckets.get(key);
    if (arr) arr.push(seg); else buckets.set(key, [seg]);
  }
  const distSeg = (p: P, a: P, b: P): number => {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len2 = dx * dx + dy * dy + dz * dz;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1,
      ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / len2));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy), p.z - (a.z + t * dz));
  };
  const envelopeDist = (p: P): number => {
    let best = Infinity;
    const cx = Math.floor(p.x / cell), cy = Math.floor(p.y / cell);
    for (let i = cx - 2; i <= cx + 2; i++) for (let j = cy - 2; j <= cy + 2; j++) {
      for (const [a, b] of buckets.get(`${i},${j}`) ?? []) best = Math.min(best, distSeg(p, a, b));
    }
    return best;
  };
  const heightAt = (u: number, v: number): number => {
    const sp = nurbsSurfacePointOriented(s.nurbs, u, v, s.normal);
    const at = (h: number): P => ({
      x: sp.point.x + sp.normal.x * h,
      y: sp.point.y + sp.normal.y * h,
      z: sp.point.z + sp.normal.z * h,
    });
    if (envelopeDist(at(0)) <= R) return 0; // on a row: no cusp
    let lo = 0, hi = R;
    for (let it = 0; it < 20; it++) {
      const mid = (lo + hi) / 2;
      if (envelopeDist(at(mid)) > R) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  };
  let max = 0;
  for (const u of [0.5]) { // test surfaces are u-invariant profiles
    // Coarse across scan, then ternary-refine the bracket
    // around the worst sample (a grid alone under-reads the
    // cusp between rows).
    let bestV = 0.5, bestH = 0;
    const n = 1000;
    for (let j = 0; j <= n; j++) {
      const v = 0.005 + (0.99 * j) / n;
      const h = heightAt(u, v);
      if (h > bestH) { bestH = h; bestV = v; }
    }
    let lo = Math.max(0.005, bestV - 0.99 / n), hi = Math.min(0.995, bestV + 0.99 / n);
    for (let it = 0; it < 40; it++) {
      const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
      if (heightAt(u, m1) < heightAt(u, m2)) lo = m1; else hi = m2;
    }
    max = Math.max(max, bestH, heightAt(u, (lo + hi) / 2));
  }
  return max;
}

describe("constant-scallop unit (v428scallop)", () => {
  test("absent target: fixed raster unchanged, no scallop stats", () => {
    const r = finishRasterToolpaths(convex(), R, STEP);
    expect(r.passes.length).toBe(87);
    expect(r.scallop).toBeUndefined();
    expect(finishConstantScallopSummary(r)).toBeNull();
    expect(validateFinishConstantScallop(convex())).toBeNull();
  });

  test("convex: spacing adapts to curvature, measured scallop holds target, fixed exceeds it", () => {
    const fixed = finishRasterToolpaths(convex(), R, STEP);
    const r = finishRasterToolpaths(convex({ constantScallopMm: 0.01 }), R, STEP);
    expect(r.scallop).toBeDefined();
    expect(r.scallop!.target_mm).toBe(0.01);
    expect(r.scallop!.fallback).toBeUndefined();
    expect(r.scallop!.fixed.rows).toBe(fixed.passes.length);
    expect(r.scallop!.rows).toBe(r.passes.length);
    expect(r.scallop!.fixed.max_scallop_mm).toBeGreaterThan(0.01);
    expect(r.scallop!.max_scallop_mm).toBeLessThanOrEqual(0.01 + 1e-9);
    // Adapted: spacing actually varies across the profile.
    expect(r.scallop!.max_spacing_mm).toBeGreaterThan(r.scallop!.min_spacing_mm * 1.01);
    expect(r.scallop!.max_spacing_mm).toBeLessThanOrEqual(R + 1e-9);
    // Independent envelope measurement.
    const measFixed = measuredMaxScallop(convex(), fixed.passes);
    const meas = measuredMaxScallop(convex(), r.passes);
    console.log(
      `convex: fixed ${r.scallop!.fixed.rows} rows/${r.scallop!.fixed.feed_mm.toFixed(1)}mm/` +
      `scallop ${r.scallop!.fixed.max_scallop_mm.toFixed(4)} (envelope ${measFixed.toFixed(4)}) -> ` +
      `${r.scallop!.rows} rows/${r.scallop!.feed_mm.toFixed(1)}mm/scallop ${r.scallop!.max_scallop_mm.toFixed(4)} ` +
      `(envelope ${meas.toFixed(4)}) spacing ${r.scallop!.min_spacing_mm.toFixed(3)}..${r.scallop!.max_spacing_mm.toFixed(3)}`,
    );
    expect(measFixed).toBeGreaterThan(0.01);
    expect(meas).toBeLessThanOrEqual(0.0103);
    expect(finishConstantScallopSummary(r)).toContain("constant-scallop");
  }, 120_000);

  test("concave: rows widen, feed drops, scallop still holds target", () => {
    const r = finishRasterToolpaths(concave({ constantScallopMm: 0.01 }), R, STEP);
    expect(r.scallop!.fallback).toBeUndefined();
    expect(r.scallop!.rows).toBeLessThan(r.scallop!.fixed.rows);
    expect(r.scallop!.feed_mm).toBeLessThan(r.scallop!.fixed.feed_mm);
    expect(r.scallop!.max_scallop_mm).toBeLessThanOrEqual(0.01 + 1e-9);
    const meas = measuredMaxScallop(concave(), r.passes);
    console.log(
      `concave: fixed ${r.scallop!.fixed.rows} rows/${r.scallop!.fixed.feed_mm.toFixed(1)}mm/` +
      `scallop ${r.scallop!.fixed.max_scallop_mm.toFixed(4)} -> ${r.scallop!.rows} rows/` +
      `${r.scallop!.feed_mm.toFixed(1)}mm/scallop ${r.scallop!.max_scallop_mm.toFixed(4)} (envelope ${meas.toFixed(4)})`,
    );
    expect(meas).toBeLessThanOrEqual(0.0103);
  }, 120_000);

  test("flat, coarser named target: rows drop to the target spacing", () => {
    const r = finishRasterToolpaths(flat({ constantScallopMm: 0.02 }), R, STEP);
    expect(r.scallop!.rows).toBeLessThan(r.scallop!.fixed.rows * 0.8);
    expect(r.scallop!.max_scallop_mm).toBeLessThanOrEqual(0.02 + 1e-9);
    expect(measuredMaxScallop(flat(), r.passes)).toBeLessThanOrEqual(0.0206);
  }, 120_000);

  test("composes with boundary raster: segments inside, both stats present", () => {
    const ellipse = (cu: number, cv: number, ru: number, rv: number, n = 72): [number, number][] =>
      Array.from({ length: n }, (_, i) => {
        const a = (2 * Math.PI * i) / n;
        return [cu + ru * Math.cos(a), cv + rv * Math.sin(a)] as [number, number];
      });
    const s = convex({
      constantScallopMm: 0.01,
      boundary: { source: "classified_trim", outer: ellipse(0.5, 0.5, 19 / 60, 19 / 40), inners: [] },
    });
    const r = finishRasterToolpaths(s, R, STEP);
    expect(r.boundary).toBeDefined();
    expect(r.scallop).toBeDefined();
    expect(r.scallop!.fallback).toBeUndefined();
    expect(r.boundary!.uncovered_samples).toBe(0);
    for (const seg of r.passes) {
      for (const c of seg) expect(Math.hypot(c.x - 30, c.y - 20)).toBeLessThanOrEqual(19 + R + 0.6);
    }
    console.log(
      `boundary+scallop: ${r.passes.length} segments, scallop rows ${r.scallop!.rows} vs fixed ${r.scallop!.fixed.rows}, ` +
      `feed ${r.scallop!.feed_mm.toFixed(1)} vs fixed ${r.scallop!.fixed.feed_mm.toFixed(1)}`,
    );
  }, 120_000);

  test("derivation failure falls back to fixed stepover by name, never guessed", () => {
    // Tight concave trough: across radius below the ball
    // radius (1/R + kappa <= 0) — the spacing model has no
    // honest answer, so the fixed raster stands, named.
    const tight = surf(
      [0, 60].map((x) => [0, 4, 8].map((y, j) => ({ x, y, z: [18, 10, 18][j]! }))),
      1, 2, { bbox: [0, 0, 60, 8], constantScallopMm: 0.01 },
    );
    const r = finishRasterToolpaths(tight, R, STEP);
    const fixed = finishRasterToolpaths({ ...tight, constantScallopMm: undefined }, R, STEP);
    expect(r.scallop).toBeDefined();
    expect(r.scallop!.fallback).toBeTruthy();
    expect(JSON.stringify(r.passes)).toBe(JSON.stringify(fixed.passes));
    expect(finishConstantScallopSummary(r)).toContain("fixed-stepover");
    console.log(`fallback: ${r.scallop!.fallback}`);
  });

  test("hostile stored target refused by name, never guessed", () => {
    for (const bad of [0, -0.01, 0.0005, 0.51, 5, Number.NaN, Number.POSITIVE_INFINITY, "0.01", true]) {
      const s = convex({ constantScallopMm: bad as never });
      expect(() => validateFinishConstantScallop(s)).toThrow(/finish_constant_scallop_invalid/);
      expect(() => finishRasterToolpaths(s, R, STEP)).toThrow(/finish_constant_scallop_invalid/);
    }
    expect(validateFinishConstantScallop(convex({ constantScallopMm: 0.01 }))).toBe(0.01);
  });

  test("config opt-in: file wins prefs, explicit false off, hostile named", () => {
    expect(resolveConfig({}).finish_constant_scallop_mm).toBeUndefined();
    expect(resolveConfig({ configFile: { finish_constant_scallop_mm: false } as never })
      .finish_constant_scallop_mm).toBeUndefined();
    expect(resolveConfig({ configFile: { finish_constant_scallop_mm: 0.02 } as never })
      .finish_constant_scallop_mm).toBe(0.02);
    expect(resolveConfig({ preferences: { finish_constant_scallop_mm: 0.02 } as never })
      .finish_constant_scallop_mm).toBe(0.02);
    expect(resolveConfig({
      configFile: { finish_constant_scallop_mm: false } as never,
      preferences: { finish_constant_scallop_mm: 0.02 } as never,
    }).finish_constant_scallop_mm).toBeUndefined();
    expect(resolveConfig({
      configFile: { finish_constant_scallop_mm: 0.03 } as never,
      preferences: { finish_constant_scallop_mm: 0.02 } as never,
    }).finish_constant_scallop_mm).toBe(0.03);
    for (const bad of [0, -1, 0.0005, 0.51, "yes", true]) {
      expect(() => validatePreferences({ finish_constant_scallop_mm: bad }, "config"))
        .toThrow(/finish_constant_scallop_invalid/);
    }
    expect(readFileSync(join(REPO, "config.example.json"), "utf-8"))
      .toContain('"finish_constant_scallop_mm": false');
    expect(readFileSync(join(REPO, "preferences.example.json"), "utf-8"))
      .toContain('"finish_constant_scallop_mm": false');
  });
});

// ---- E2E: sculpted dome STEP ----
describe("constant-scallop e2e (dome -> plan -> toolpaths -> sim)", () => {
  let root = "";
  let step = "";
  beforeAll(async () => {
    root = mkdtempSync(join(SCRATCH, "e2e-"));
    const W = 60, D = 40, H = 10, DOME = 2;
    const bump = (t: number, L: number) => (1 - Math.cos((2 * Math.PI * t) / L)) / 2;
    const poles: { x: number; y: number; z: number }[] = [];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 5; j++) {
      const x = (W * i) / 5, y = (D * j) / 4;
      poles.push({ x, y, z: H + DOME * bump(x, W) * bump(y, D) });
    }
    const kernel = await createKernel();
    try {
      const k = kernel.raw;
      const dome = k.bsplineSurface(poles, 6, 5);
      const part = k.cut(k.makeBox(W, D, H + DOME), k.extrude(dome, 0, 0, 10));
      step = join(root, "dome.step");
      writeFileSync(step, k.exportStep(part));
    } finally {
      kernel[Symbol.dispose]();
    }
  }, 120_000);
  afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }); });

  test("scallop-on holds target, sim clean; off no record/flag; hostile stored refused", async () => {
    const run = async (name: string, cfg: Obj) => {
      const cfgPath = join(root, `${name}-config.json`);
      writeFileSync(cfgPath, JSON.stringify(cfg));
      const home = join(root, "home");
      mkdirSync(home, { recursive: true });
      const out = join(root, name);
      const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
      await cmdPlan(ctx, { step, out, mode: "full" });
      await cmdToolpaths(ctx, { job_dir: out });
      const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
      const report = readFileSync(join(out, "report.md"), "utf-8");
      return { out, job, report };
    };
    const on = await run("e2e-on", { finish_constant_scallop_mm: 0.01 });
    const off = await run("e2e-off", {});
    const finOn = on.job.layers.find((l: Obj) => l.operation === "finish");
    const finOff = off.job.layers.find((l: Obj) => l.operation === "finish");
    expect(finOn).toBeTruthy();
    expect(finOff.surface.constantScallopMm).toBeUndefined();
    expect(off.job.flags.some((f: string) => f.includes("CONSTANT SCALLOP"))).toBe(false);
    expect(finOn.surface.constantScallopMm).toBe(0.01);
    expect(on.job.flags.some((f: string) => f.includes("FINISH CONSTANT SCALLOP"))).toBe(true);
    expect(on.report).toContain("FINISH CONSTANT SCALLOP");
    // Estimator/generator agreement: same rows/feed/scallop
    // numbers in the plan note and the toolpath note.
    const planLayer = on.job.tool_plan.plans[0].layers.find((l: Obj) => l.layer === finOn.layer);
    const entry = on.job.toolpaths.operations.find((o: Obj) => o.layer === finOn.layer);
    const grab = (s: string) => s.match(
      /constant-scallop target ([\d.]+) mm: (\d+) rows, feed ([\d.]+) mm, max scallop ([\d.]+) mm \(fixed-stepover (\d+) rows, feed ([\d.]+) mm, max scallop ([\d.]+) mm\)/,
    );
    const planNums = grab(planLayer.note);
    const genNums = grab(entry.notes.join("\n"));
    expect(planNums).toBeTruthy();
    expect(genNums).toEqual(planNums);
    expect(Number(planNums![4])).toBeLessThanOrEqual(0.01 + 1e-9);
    // Centres inside the surface envelope (bbox + R).
    const bb = finOn.surface.bbox;
    const feeds = entry.moves.filter((m: Obj) => m.t === "feed");
    expect(feeds.length).toBeGreaterThan(100);
    for (const m of feeds) {
      expect(m.x).toBeGreaterThanOrEqual(bb[0] - R - 0.01);
      expect(m.x).toBeLessThanOrEqual(bb[2] + R + 0.01);
      expect(m.y).toBeGreaterThanOrEqual(bb[1] - R - 0.01);
      expect(m.y).toBeLessThanOrEqual(bb[3] + R + 0.01);
    }
    console.log(
      `scallop e2e: ${planNums![0]}; plan ${planLayer.seconds}s; ` +
      `flag: ${on.job.flags.find((f: string) => f.includes("CONSTANT SCALLOP"))}`,
    );
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(`scallop e2e sim: ok ${sim.ok} gouge ${sim.global?.gouge_columns} failed_probes ${sim.counts?.failed_probes}`);
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    // Hostile stored target: hand-edit job, generation
    // refuses by name.
    const hostile = JSON.parse(readFileSync(join(on.out, "job.json"), "utf-8")) as Obj;
    hostile.layers.find((l: Obj) => l.operation === "finish").surface.constantScallopMm = 5;
    const hDir = join(root, "hostile");
    mkdirSync(hDir, { recursive: true });
    writeFileSync(join(hDir, "job.json"), JSON.stringify(hostile));
    writeFileSync(join(hDir, "job.dxf"),
      readFileSync(join(on.out, readdirSync(on.out).find((f) => f.toLowerCase().endsWith(".dxf"))!), "utf-8"));
    const out2 = toolpathsEnvelope(hDir) as Obj;
    expect(out2.ok).toBe(false);
    expect(out2.error).toBe("finish_constant_scallop_invalid");
  }, 900_000);
});
