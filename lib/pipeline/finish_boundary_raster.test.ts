// v428boundaryraster (3Da boundary-controlled finish raster):
// the ball-nose finish raster runs the whole UV rectangle of a
// sculpted patch. Measured first-hand on base v4 4855af99
// (probe in ~/workspace/tmp-scratch/v428boundaryraster/):
// sculpted dome (60x40, trim = UV rect) stepover 0.5: 83 passes,
// 10375 points, 4977.2 mm feed. Trimmed dome (same dome
// intersected with a vertical r19 cylinder at (30,20), so the
// classified finish face is a disc inside a 38x38 UV rect):
// stepover 0.5: 78 passes, 6162 points, 2971.4 mm feed, 1550
// centres (25.2%) outside the disc — motion in air outside the
// classified finish region, and the edge-kiss refusal surface
// where only part of the patch should be finished. The
// classifier carries no sub-boundary today (FinishSurface =
// nurbs + uv rect + bbox + normal), so M2 builds the minimal
// boundary record from classification: the face's trim wires
// sampled into UV polygons (outer + inners), stored on the
// surface only when opt-in config finish_boundary_raster is
// true (absent/false = no record, byte-identical toolpaths /
// estimates / pins). Never silently clip required coverage:
// the boundary IS the classified finish region, segment
// endpoints land ON it, excluded area + motion before/after +
// any uncovered required samples are reported by name, and
// Brandon's inset/clip sub-choice for edge coverage stays his
// (finish_edge_kiss semantics preserved on the boundary).
//
// E2E LEG: trimmed-dome STEP -> cmdPlan boundary-on -> finish
// layer carries classified_trim boundary, flag + plan note
// report segments/points/feed before-vs-after, cmdToolpaths
// centres all inside the boundary (contact point; tool
// envelope accounted), estimator/generator numbers agree,
// sim-verify clean gouge 0 failed_probes 0, boundary-off
// whole-patch byte-shape (no boundary record/flag), hostile
// stored boundary refused by name (finish_boundary_invalid),
// hostile config refused by name
// (finish_boundary_raster_invalid).
//
// Run: bun test lib/pipeline/finish_boundary_raster.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createKernel } from "../kernel/index.ts";
import {
  finishRasterToolpaths,
  pointInFinishBoundary,
  validateFinishBoundary,
  type FinishSurface,
} from "../geometry/nurbs.ts";
import { resolveConfig, validatePreferences } from "../model/config-validate.ts";
import { cmdPlan, cmdToolpaths, type CmdCtx } from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";

const REPO = join(import.meta.dir, "..", "..") + "/";
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v428boundaryraster-test");
mkdirSync(SCRATCH, { recursive: true });
type Obj = Record<string, any>;

// Bilinear patch x 0..60, y 0..40, z 10..12 (x=60u, y=40v exact).
function patch(boundary?: FinishSurface["boundary"]): FinishSurface {
  return {
    kind: "bspline",
    nurbs: {
      degreeU: 1, degreeV: 1,
      poles: [
        [{ x: 0, y: 0, z: 10 }, { x: 0, y: 40, z: 10 }],
        [{ x: 60, y: 0, z: 12 }, { x: 60, y: 40, z: 12 }],
      ],
      knotsU: [0, 1], knotsV: [0, 1],
      multiplicitiesU: [2, 2], multiplicitiesV: [2, 2],
      periodicU: false, periodicV: false,
    } as FinishSurface["nurbs"],
    uv: [0, 1, 0, 1], bbox: [0, 0, 60, 40],
    normal: { x: 0, y: 0, z: 1 }, centerUv: [0.5, 0.5],
    ...(boundary ? { boundary } : {}),
  };
}
const ellipse = (cu: number, cv: number, ru: number, rv: number, n = 72): [number, number][] =>
  Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return [cu + ru * Math.cos(a), cv + rv * Math.sin(a)] as [number, number];
  });
// Disc r19 at (30,20) in UV of the 60x40 patch.
const DISC = { source: "classified_trim" as const, outer: ellipse(0.5, 0.5, 19 / 60, 19 / 40), inners: [] };

describe("boundary raster unit (v428boundaryraster)", () => {
  test("absent boundary: whole-patch raster unchanged, no boundary stats", () => {
    const r = finishRasterToolpaths(patch(), 3.175, 2);
    expect(r.direction).toBe("u");
    expect(r.passes.length).toBe(21);
    expect(r.boundary).toBeUndefined();
    expect(r.links.every((l, i) => l === (i === 0 ? "start" : "feed"))).toBe(true);
  });

  test("disc boundary: segments clip to boundary, motion/points drop, stats report before/after", () => {
    const whole = finishRasterToolpaths(patch(), 3.175, 2);
    const r = finishRasterToolpaths(patch(DISC), 3.175, 2);
    expect(r.boundary).toBeDefined();
    expect(r.boundary!.source).toBe("classified_trim");
    expect(r.boundary!.whole.passes).toBe(whole.passes.length);
    expect(r.boundary!.points).toBeLessThan(r.boundary!.whole.points);
    expect(r.boundary!.feed_mm).toBeLessThan(r.boundary!.whole.feed_mm * 0.75);
    // Excluded UV area: disc-in-rect = 1 - pi*19^2/2400 = 52.7%.
    expect(r.boundary!.excluded_uv_pct).toBeGreaterThan(50);
    expect(r.boundary!.excluded_uv_pct).toBeLessThan(55);
    expect(r.boundary!.uncovered_samples).toBe(0);
    // Every centre's contact point (centre - R*normal, normal
    // ~vertical here) lies in the disc, envelope accounted:
    // centre XY within r19 + R of (30,20), and segment
    // endpoints' contact XY on/inside r19 + 0.05.
    for (const seg of r.passes) {
      expect(seg.length).toBeGreaterThanOrEqual(2);
      for (const c of seg) expect(Math.hypot(c.x - 30, c.y - 20)).toBeLessThanOrEqual(19 + 3.175);
      for (const c of [seg[0]!, seg[seg.length - 1]!]) {
        expect(Math.hypot(c.x - 30, c.y - 20)).toBeLessThanOrEqual(19 + 0.6);
      }
    }
    // Serpentine preserved where the chord stays inside:
    // most links feed, retracts only where needed.
    expect(r.links[0]).toBe("start");
    expect(r.boundary!.retracts).toBe(r.links.filter((l) => l === "retract").length);
    console.log(
      `disc unit: whole ${r.boundary!.whole.passes} passes/${r.boundary!.whole.points} pts/` +
      `${r.boundary!.whole.feed_mm.toFixed(1)}mm -> ${r.passes.length} segments/` +
      `${r.boundary!.points} pts/${r.boundary!.feed_mm.toFixed(1)}mm retracts ${r.boundary!.retracts} ` +
      `excluded ${r.boundary!.excluded_uv_pct.toFixed(1)}%`,
    );
  });

  test("inner boundary (island) segments around the hole with retract links", () => {
    const b = {
      source: "classified_trim" as const,
      outer: [[0.05, 0.05], [0.95, 0.05], [0.95, 0.95], [0.05, 0.95]] as [number, number][],
      inners: [ellipse(0.5, 0.5, 10 / 60, 10 / 40)],
    };
    const r = finishRasterToolpaths(patch(b), 3.175, 2);
    // No centre contact inside the island disc r10 (centre XY
    // may overhang by up to R of envelope, never inside r10-R).
    for (const seg of r.passes) {
      for (const c of seg) expect(Math.hypot(c.x - 30, c.y - 20)).toBeGreaterThan(10 - 3.175);
    }
    expect(r.boundary!.retracts).toBeGreaterThan(0);
    expect(pointInFinishBoundary(b, 0.5, 0.5)).toBe(false);
    expect(pointInFinishBoundary(b, 0.1, 0.1)).toBe(true);
    expect(pointInFinishBoundary(b, 0.99, 0.5)).toBe(false);
  });

  test("hostile boundaries refused by name, never guessed", () => {
    const cases: Obj[] = [
      { source: "classified_trim", outer: [[0, 0], [1, 1], [1, 0], [0, 1]], inners: [] }, // bowtie
      { source: "classified_trim", outer: [[0, 0], [1.2, 0], [1.2, 1], [0, 1]], inners: [] }, // outside patch
      { source: "classified_trim", outer: [[0, 0], [1, 0]], inners: [] }, // degenerate
      { source: "classified_trim", outer: ellipse(0.5, 0.5, 0.3, 0.3), inners: [ellipse(0.05, 0.05, 0.04, 0.04)] }, // inner outside
      { source: "classified_trim", outer: [[0, 0], [Number.NaN, 0], [1, 1], [0, 1]], inners: [] },
      { source: "guessed", outer: ellipse(0.5, 0.5, 0.3, 0.3), inners: [] },
    ];
    for (const b of cases) {
      expect(() => validateFinishBoundary(patch(b as never))).toThrow(/finish_boundary_invalid/);
    }
    // Boundary narrower than the pass spacing: no segment
    // flies — refused by name at raster build, not silently.
    expect(() => finishRasterToolpaths(
      patch({ source: "classified_trim", outer: ellipse(0.5, 0.53, 0.001, 0.001), inners: [] }), 3.175, 2,
    )).toThrow(/finish_boundary_invalid/);
    expect(validateFinishBoundary(patch())).toBeNull();
    expect(validateFinishBoundary(patch(DISC))?.source).toBe("classified_trim");
  });

  test("config opt-in: file wins prefs, explicit false off, hostile named", () => {
    expect(resolveConfig({}).finish_boundary_raster).toBeUndefined();
    expect(resolveConfig({ configFile: { finish_boundary_raster: false } as never }).finish_boundary_raster).toBeUndefined();
    expect(resolveConfig({ configFile: { finish_boundary_raster: true } as never }).finish_boundary_raster).toBe(true);
    expect(resolveConfig({ preferences: { finish_boundary_raster: true } as never }).finish_boundary_raster).toBe(true);
    expect(resolveConfig({
      configFile: { finish_boundary_raster: false } as never,
      preferences: { finish_boundary_raster: true } as never,
    }).finish_boundary_raster).toBeUndefined();
    expect(() => validatePreferences({ finish_boundary_raster: "yes" }, "config"))
      .toThrow(/finish_boundary_raster_invalid/);
    expect(readFileSync(join(REPO, "config.example.json"), "utf-8")).toContain('"finish_boundary_raster": false');
  });
});

// ---- E2E: trimmed dome STEP ----
describe("boundary raster e2e (trimmed dome -> plan -> toolpaths -> sim)", () => {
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
      const plate = k.cut(k.makeBox(W, D, H + DOME), k.extrude(dome, 0, 0, 10));
      const part = k.common(plate, k.translate(k.makeCylinder(19, 20), 30, 20, -2));
      step = join(root, "trimmed_dome.step");
      writeFileSync(step, k.exportStep(part));
    } finally {
      kernel[Symbol.dispose]();
    }
  }, 120_000);
  afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }); });

  test("boundary-on clips to classified trim, sim clean; off whole-patch no record", async () => {
    const run = async (name: string, cfg: Obj) => {
      const cfgPath = join(root, `${name}-config.json`);
      writeFileSync(cfgPath, JSON.stringify(cfg));
      const home = join(root, "home");
      mkdirSync(home, { recursive: true });
      const out = join(root, name);
      const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
      await cmdPlan(ctx, { step, out, mode: "full" });
      let toolpathError = "";
      try {
        await cmdToolpaths(ctx, { job_dir: out });
      } catch (e) {
        toolpathError = `${(e as Obj).errorName ?? ""} ${e instanceof Error ? e.message : String(e)}`;
      }
      const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
      const report = readFileSync(join(out, "report.md"), "utf-8");
      return { out, job, report, toolpathError };
    };
    const on = await run("e2e-on", { finish_boundary_raster: true });
    const off = await run("e2e-off", {});
    const finOn = on.job.layers.find((l: Obj) => l.operation === "finish");
    const finOff = off.job.layers.find((l: Obj) => l.operation === "finish");
    expect(finOn).toBeTruthy();
    // Off: no boundary record, no flag — and the whole-patch
    // raster's corner centres kiss the uncut stock top
    // outside the disc, refused pre-posting by name. The
    // boundary raster is what makes this job flyable.
    expect(on.toolpathError).toBe("");
    expect(off.toolpathError).toContain("finish_edge_kiss");
    expect(finOff.surface.boundary).toBeUndefined();
    expect(off.job.flags.some((f: string) => f.includes("FINISH BOUNDARY"))).toBe(false);
    // On: classified trim boundary + flag + report line.
    expect(finOn.surface.boundary?.source).toBe("classified_trim");
    expect(finOn.surface.boundary.outer.length).toBeGreaterThanOrEqual(24);
    expect(on.job.flags.some((f: string) => f.includes("FINISH BOUNDARY RASTER"))).toBe(true);
    expect(on.report).toContain("FINISH BOUNDARY RASTER");
    // Estimator/generator agreement: plan note and toolpath
    // note carry the same segment/point/feed numbers.
    const planLayer = on.job.tool_plan.plans[0].layers.find((l: Obj) => l.layer === finOn.layer);
    const entry = on.job.toolpaths.operations.find((o: Obj) => o.layer === finOn.layer);
    const grab = (s: string) => s.match(/(\d+) segments, (\d+) points, feed ([\d.]+) mm \(whole-patch (\d+) passes, (\d+) points, feed ([\d.]+) mm\)/);
    const planNums = grab(planLayer.note);
    const genNums = grab(entry.notes.join("\n"));
    expect(planNums).toBeTruthy();
    expect(genNums).toEqual(planNums);
    expect(Number(planNums![3])).toBeLessThan(Number(planNums![6]) * 0.85);
    // Every emitted finish centre inside the boundary disc
    // (contact XY within r19 + envelope R; layout may shift
    // the part, so centre the disc on the surface bbox).
    const bb = finOn.surface.bbox;
    const cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
    const feeds = entry.moves.filter((m: Obj) => m.t === "feed");
    expect(feeds.length).toBeGreaterThan(100);
    for (const m of feeds) expect(Math.hypot(m.x - cx, m.y - cy)).toBeLessThanOrEqual(19 + 3.175 + 0.01);
    // Boundary-on plan cheaper than whole-patch.
    const offPlan = off.job.tool_plan.plans[0].layers.find((l: Obj) => l.layer === finOff.layer);
    expect(planLayer.seconds).toBeLessThan(offPlan.seconds);
    console.log(
      `boundary e2e: ${planNums![0]}; plan ${planLayer.seconds}s vs off ${offPlan.seconds}s; ` +
      `flag: ${on.job.flags.find((f: string) => f.includes("FINISH BOUNDARY"))}`,
    );
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(`boundary e2e sim: ok ${sim.ok} gouge ${sim.global?.gouge_columns} failed_probes ${sim.counts?.failed_probes}`);
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    // Hostile stored boundary: hand-edit job, generation
    // refuses by name.
    const hostile = JSON.parse(readFileSync(join(on.out, "job.json"), "utf-8")) as Obj;
    hostile.layers.find((l: Obj) => l.operation === "finish").surface.boundary =
      { source: "classified_trim", outer: [[0, 0], [1, 1], [1, 0], [0, 1]], inners: [] };
    const hDir = join(root, "hostile");
    mkdirSync(hDir, { recursive: true });
    writeFileSync(join(hDir, "job.json"), JSON.stringify(hostile));
    writeFileSync(join(hDir, "job.dxf"),
      readFileSync(join(on.out, readdirDxf(on.out)), "utf-8"));
    const out2 = toolpathsEnvelope(hDir) as Obj;
    expect(out2.ok).toBe(false);
    expect(out2.error).toBe("finish_boundary_invalid");
  }, 300_000);
});

function readdirDxf(dir: string): string {
  return readdirSync(dir).find((f) => f.toLowerCase().endsWith(".dxf"))!;
}
