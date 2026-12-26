// v428arcengraving — arc-centreline engraving groove
// flown opt-in (Round 25 refill).
//
// Verify-first census on base v4 048f033a (probe,
// TMPDIR=tmp-scratch, node_modules copied from the
// activitylog sibling, never bun install; raw-kernel
// fixtures below, plate 100x60x12, revolved groove
// profiles about centre (50,30)):
// - V arc (R18 centreline, width 2, depth 1, 90 deg,
//   sweep 120 deg): faces = 2 vertical-axis cones +
//   radial end-cap planes; layers PROFILE_THRU +
//   THROUGH_CUT, post 2 (chamfer 90 end cap +
//   chamfer 45 x2 cone walls), THROUGH CUT flag —
//   opt-in engraving.fly changes nothing, the curved
//   marking is unnamed and would be profile-cut
//   through the part or hand-done.
// - Small radius R3 / short sweep 10 deg / wide+deep
//   (width 6 depth 3): same THROUGH_CUT + post, no
//   radius/sweep/too-wide naming.
// - Bottom V arc: PROFILE_THRU + post, no bottom/flip
//   naming.
// - U-flat arc (annular sector floor width 2 depth
//   0.8): PROFILE_THRU only + pocket-floor chamfer
//   post; no pocket layer, no engraving naming.
// - U-round arc (torus major R18 minor R1): FACING +
//   PROFILE_THRU + THROUGH_CUT + circular-groove post
//   entry; opt-in changes nothing.
// - Arc joined to a tangent straight V stroke: the
//   straight stroke alone is named engraving_ambiguous
//   (merged opening — the arc opening shares its wire)
//   and nothing flies; arc unnamed.
//
// Slice shape (M2): existing engraving.fly opt-in only
// (default off byte-identical). Classifier measures
// the arc groove from the solid faces (V: paired
// vertical-axis cones apex-adjacent; U-round: torus
// centred on the face; U-flat: annular-sector pocket
// floor) — centre, radius, start/end angles, sweep,
// width/depth/profile/face, joins to straight strokes
// in the same spec group — and flies it only with a
// recorded config/crib tool matching the profile
// (tool data never invented) along the measured arc
// centreline at measured depth before profile with
// TRUE arc moves (never a silent polyline), free ends
// inset so the tool disc is tangent to the radial end
// wall, join ends flown to the join, artifacts
// consumed, each stroke named in flag + plan/op note.
// No tool / angle mismatch / groove wider than tool /
// too wide/deep / ambiguous trapezoid or wide channel
// (pocket/v-carve-owned, never double-flown) / merged
// opening / bottom groove / short sweep / radius too
// small for the tool disc / hostile wrong-radius or
// off-centreline record: refused by name with binding
// reason + remedy. Sim declares exactly the validated
// arc groove (radial profile floor, square radial
// ends) from the record + plan tool, never the moves;
// hostile record fails by name declaring nothing;
// undeclared overcut still stock_oopsie/gouge.
// Straight engraving and pocket ownership unchanged.
//
// E2E LEG: arc+straight-join marking sheet + round
// pocket plan -> toolpaths -> gcode verified -> sim
// ok gouge 0 failed_probes 0, arc stroke named, true
// arc moves at R18 about (50,30) proven (chord/arc
// deviation: move endpoints + centre exact, no feed
// polyline approximating the arc), pocket < engraving
// < profile; flag-off byte-identical artifacts stand.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/arc_engraving.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel, type ShapeHandle } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { resolveConfig } from "../model/config-validate.ts";
import {
  cmdGcode, cmdSim, cmdPlan, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

let root = "";
const steps = new Map<string, string>();
let kernel: Kernel;
const teardown = createKernelTeardown();

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "arc-engraving-"));
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
    raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const plate = () => box(0, 0, 0, 100, 60, 12);
  const cut = (p: ShapeHandle, c: ShapeHandle) =>
    raw.getSubShapes(raw.cut(p, c), "solid")[0] as ShapeHandle;
  const faceOf = (pts: Obj[]) => raw.makeFace(raw.makeWire(
    pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % pts.length])),
  ));
  const revolve = (prof: ShapeHandle, sweepDeg: number, cx = 50, cy = 30) =>
    raw.revolve(prof,
      { point: { x: cx, y: cy, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
      (sweepDeg * Math.PI) / 180);
  // V arc cutter: triangle profile (apex at R, depth
  // half; opening half-width half at the face).
  const vArc = (R = 18, half = 1, sweepDeg = 120, zTop = 12) => {
    // Extend the walls above the face without the
    // profile crossing the revolve axis (tiny radius).
    const e = Math.min(half, Math.max(0.05, (R - half) * 0.4));
    return revolve(faceOf([
      { x: 50 + R - half - e, y: 30, z: zTop + e },
      { x: 50 + R + half + e, y: 30, z: zTop + e },
      { x: 50 + R, y: 30, z: zTop - half },
    ]), sweepDeg);
  };
  const uFlatArc = (R = 18, half = 1, depth = 0.8, sweepDeg = 120) =>
    revolve(faceOf([
      { x: 50 + R - half, y: 30, z: 12 - depth },
      { x: 50 + R + half, y: 30, z: 12 - depth },
      { x: 50 + R + half, y: 30, z: 13 },
      { x: 50 + R - half, y: 30, z: 13 },
    ]), sweepDeg);
  const uRoundArc = (R = 18, r = 1, sweepDeg = 120) => {
    const edge = raw.makeCircleEdge(
      { x: 50 + R, y: 30, z: 12 }, { x: 0, y: 1, z: 0 }, r);
    return revolve(raw.makeFace(raw.makeWire([edge])), sweepDeg);
  };
  // Trapezoid arc (flat floor 1 wide at depth 1,
  // opening 3 wide): v-carve/ambiguous territory.
  const trapArc = () => revolve(faceOf([
    { x: 50 + 16.5, y: 30, z: 13 }, { x: 50 + 19.5, y: 30, z: 13 },
    { x: 50 + 18.5, y: 30, z: 11 }, { x: 50 + 17.5, y: 30, z: 11 },
  ]), 120);
  const vGrooveY = (y0: number, y1: number, xc: number) => {
    const s = Math.SQRT2;
    const b = box(xc - s / 2, y0, 12 - s / 2, xc + s / 2, y1, 12 + s / 2);
    return raw.rotate(b,
      { point: { x: xc, y: 0, z: 12 }, direction: { x: 0, y: 1, z: 0 } },
      Math.PI / 4);
  };
  const variants: Record<string, () => ShapeHandle> = {
    vArc: () => cut(plate(), vArc()),
    vArcSmall: () => cut(plate(), vArc(3, 1, 120)),
    vArcTiny: () => cut(plate(), vArc(1.2, 1, 120)),
    vArcShort: () => cut(plate(), vArc(18, 1, 10)),
    vArcWide: () => cut(plate(), vArc(18, 3, 120)),
    // Bottom V arc: apex inside at z=1, opening width 2
    // on the bottom face (mirrored profile).
    vArcBottom: () => cut(plate(), revolve(faceOf([
      { x: 50 + 18 - 2, y: 30, z: -1 },
      { x: 50 + 18 + 2, y: 30, z: -1 },
      { x: 50 + 18, y: 30, z: 1 },
    ]), 120)),
    uFlatArc: () => cut(plate(), uFlatArc()),
    uFlatArcWide: () => cut(plate(), uFlatArc(18, 2.5, 1, 120)),
    uRoundArc: () => cut(plate(), uRoundArc()),
    trapArc: () => cut(plate(), trapArc()),
    // Arc sweep 0..90 deg joined at (68,30) by a tangent
    // straight stroke x=68 y10..30, + round pocket.
    marking: () => {
      let p = cut(plate(), vArc(18, 1, 90));
      p = cut(p, vGrooveY(10, 30, 68));
      p = cut(p, raw.translate(raw.makeCylinder(7, 4), 15, 15, 9));
      return p;
    },
    widePocket: () => cut(plate(), box(25, 24, 9, 75, 36, 13)),
  };
  for (const [name, build] of Object.entries(variants)) {
    const step = join(root, `${name}.step`);
    writeFileSync(step, raw.exportStep(build()));
    steps.set(name, step);
  }
}, 120_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

let clsSeq = 0;
async function classify(
  name: string,
  configFile?: Obj,
): Promise<{ man: PartManifest }> {
  const dir = join(root, `cls-${name}-${clsSeq++}`);
  mkdirSync(dir, { recursive: true });
  const res = await teardown.track(
    classifyStep(
      kernel,
      steps.get(name)!,
      resolveConfig({ configFile: configFile as never }),
      jobDirFromPath(dir),
      { mode: "check" },
    ),
  );
  return { man: res.parts[0]! };
}

const VBIT = { engraving: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 } };
const engLayer = (man: PartManifest) =>
  man.layers.find((l) => (l.operation as string) === "engraving") as Obj | undefined;
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const arcStroke = (rec: Obj) => rec.strokes.find((s: Obj) => s.arc);

async function runJob(name: string, stepName: string, cfg: Obj) {
  const cfgPath = join(root, `${name}-config.json`);
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const out = join(root, name);
  const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
  await cmdPlan(ctx, { step: steps.get(stepName)!, out, mode: "full" });
  await cmdToolpaths(ctx, { job_dir: out });
  const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
  return { out, job, ctx };
}
const chosenLayers = (job: Obj): Obj[] =>
  job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen).layers;

describe("arc engraving census (v428arcengraving)", () => {
  test("default off: base classification stands, no engraving naming", async () => {
    const { man } = await classify("vArc");
    expect(man.layers.map((l) => l.layer)).toContain("THROUGH_CUT");
    expect(engLayer(man)).toBeUndefined();
    expect(man.flags.some((f) => f.includes("engraving"))).toBe(false);
    expect(man.post_process.length).toBeGreaterThan(0);
  }, 60_000);

  test("opt-in V arc: centre/radius/angles/sweep measured, artifacts consumed", async () => {
    const { man } = await classify("vArc", VBIT);
    const eng = engLayer(man);
    expect(eng).toBeDefined();
    const rec = eng!.est.engraving;
    expect(rec.profile).toBe("v");
    expect(rec.width_mm).toBeCloseTo(2, 2);
    expect(rec.depth_mm).toBeCloseTo(1, 2);
    expect(rec.included_angle_deg).toBeCloseTo(90, 1);
    expect(rec.face).toBe("top");
    expect(rec.strokes.length).toBe(1);
    const arc = arcStroke(rec)?.arc;
    expect(arc).toBeDefined();
    expect(arc.centre_mm[0]).toBeCloseTo(50, 1);
    expect(arc.centre_mm[1]).toBeCloseTo(30, 1);
    expect(arc.radius_mm).toBeCloseTo(18, 2);
    expect(Math.abs(arc.sweep_deg)).toBeCloseTo(120, 0);
    expect(rec.strokes[0].length_mm).toBeCloseTo(18 * (120 * Math.PI) / 180, 1);
    // THROUGH_CUT + cone/end-cap post artifacts consumed.
    expect(man.layers.map((l) => l.layer)).not.toContain("THROUGH_CUT");
    expect(man.post_process.length).toBe(0);
    const flag = flagWith(man, "engraving_detected");
    expect(flag).toBeDefined();
    expect(flag).toMatch(/arc/i);
    expect(flag).toContain("18");
  }, 60_000);

  test("opt-in U-flat + U-round arcs measured, pocket/post consumed; small radius flies", async () => {
    const flat = await classify("uFlatArc",
      { engraving: { fly: true, endmill_dia_mm: 2 } });
    const frec = engLayer(flat.man)?.est.engraving;
    expect(frec?.profile).toBe("u-flat");
    expect(frec.width_mm).toBeCloseTo(2, 2);
    expect(frec.depth_mm).toBeCloseTo(0.8, 2);
    expect(arcStroke(frec)?.arc.radius_mm).toBeCloseTo(18, 2);
    expect(Math.abs(arcStroke(frec).arc.sweep_deg)).toBeCloseTo(120, 0);
    expect(flat.man.post_process.length).toBe(0);

    const round = await classify("uRoundArc",
      { engraving: { fly: true, ball_dia_mm: 2 } });
    const rrec = engLayer(round.man)?.est.engraving;
    expect(rrec?.profile).toBe("u-round");
    expect(rrec.width_mm).toBeCloseTo(2, 2);
    expect(rrec.depth_mm).toBeCloseTo(1, 2);
    expect(arcStroke(rrec)?.arc.radius_mm).toBeCloseTo(18, 2);
    expect(round.man.layers.map((l) => l.layer)).not.toContain("THROUGH_CUT");
    expect(round.man.post_process.length).toBe(0);

    const small = await classify("vArcSmall", VBIT);
    const srec = engLayer(small.man)?.est.engraving;
    expect(srec).toBeDefined();
    expect(arcStroke(srec)?.arc.radius_mm).toBeCloseTo(3, 2);
  }, 60_000);

  test("arc joined to straight stroke: one layer, both strokes, join named", async () => {
    const { man } = await classify("marking", VBIT);
    const rec = engLayer(man)?.est.engraving;
    expect(rec).toBeDefined();
    expect(rec.strokes.length).toBe(2);
    expect(arcStroke(rec)?.arc.radius_mm).toBeCloseTo(18, 2);
    expect(Math.abs(arcStroke(rec).arc.sweep_deg)).toBeCloseTo(90, 0);
    expect(rec.strokes.some((s: Obj) => !s.arc)).toBe(true);
    expect(man.layers.map((l) => l.layer)).not.toContain("THROUGH_CUT");
    expect(man.post_process.length).toBe(0);
    expect(flagWith(man, "engraving_detected")).toMatch(/arc/i);
  }, 60_000);

  test("no tool / angle mismatch / wider than tool: named not-flown, artifacts stand", async () => {
    const noTool = await classify("vArc", { engraving: { fly: true } });
    expect(engLayer(noTool.man)).toBeUndefined();
    expect(flagWith(noTool.man, "engraving_not_flown")).toMatch(/V-bit|tool/);
    expect(noTool.man.layers.map((l) => l.layer)).toContain("THROUGH_CUT");

    const wrongAngle = await classify("vArc",
      { engraving: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 } });
    expect(engLayer(wrongAngle.man)).toBeUndefined();
    expect(flagWith(wrongAngle.man, "engraving_not_flown")).toMatch(/angle/);

    const tooNarrow = await classify("vArc",
      { engraving: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 1.5 } });
    expect(engLayer(tooNarrow.man)).toBeUndefined();
    expect(flagWith(tooNarrow.man, "engraving_not_flown"))
      .toMatch(/wider|reach|larger/);
  }, 60_000);

  test("wide/deep, wide channel, trapezoid, bottom, short sweep, tiny radius: named, never guessed", async () => {
    const wide = await classify("vArcWide", VBIT);
    expect(engLayer(wide.man)).toBeUndefined();
    expect(
      flagWith(wide.man, "engraving_not_flown") ??
      flagWith(wide.man, "engraving_ambiguous"),
    ).toMatch(/wide|deep|pocket|v-carve/i);

    const chan = await classify("uFlatArcWide",
      { engraving: { fly: true, endmill_dia_mm: 2 } });
    expect(engLayer(chan.man)).toBeUndefined();
    expect(
      flagWith(chan.man, "engraving_ambiguous") ??
      flagWith(chan.man, "engraving_not_flown"),
    ).toBeDefined();
    // The wide annular channel's pocket artifact stands
    // (suppressed by its end-cap planes in the base
    // classification); it is never flown as engraving.

    const trap = await classify("trapArc", VBIT);
    expect(engLayer(trap.man)).toBeUndefined();
    expect(
      trap.man.layers.some((l) => l.operation === "vcarve") ||
      flagWith(trap.man, "engraving_ambiguous") !== undefined ||
      flagWith(trap.man, "vcarve_ambiguous") !== undefined,
    ).toBe(true);

    // Bottom arc groove (v428bottomengraving): SIDE_B
    // engraving layer, side-B flip only, never side A.
    const bottom = await classify("vArcBottom", VBIT);
    expect(engLayer(bottom.man)?.layer).toContain("ENGRAVING_SIDE_B");
    expect(flagWith(bottom.man, "engraving_detected")).toMatch(/bottom.*side-B|side-B.*bottom/i);

    const short = await classify("vArcShort", VBIT);
    expect(engLayer(short.man)).toBeUndefined();
    expect(flagWith(short.man, "engraving_not_flown"))
      .toMatch(/short|sweep|length/i);

    const tiny = await classify("vArcTiny", VBIT);
    expect(engLayer(tiny.man)).toBeUndefined();
    expect(flagWith(tiny.man, "engraving_not_flown"))
      .toMatch(/radius|tool disc|inset/i);
  }, 120_000);

  test("wide pocket control unchanged, never double-flown", async () => {
    const wide = await classify("widePocket", VBIT);
    expect(engLayer(wide.man)).toBeUndefined();
    expect(wide.man.layers.map((l) => l.layer)).toContain("POCKET_D3.00");
  }, 60_000);
});

describe("arc engraving e2e (marking sheet -> plan -> toolpaths -> gcode -> sim)", () => {
  test("flown: true arc moves R18, strokes named, pocket<engraving<profile, sim clean; flag-off stands", async () => {
    const base = { toolplan: { tool_change_seconds: 120 } };
    const on = await runJob("e2e-on", "marking", { ...base, ...VBIT });
    const off = await runJob("e2e-off", "marking", base);

    const eng = chosenLayers(on.job).find((l: Obj) => l.operation === "engraving");
    expect(eng).toBeDefined();
    expect(eng!.note.toLowerCase()).toContain("engraving");
    const ops = on.job.toolpaths.operations as Obj[];
    const idx = (op: string) =>
      ops.map((o, i) => (o.operation === op ? i : -1)).filter((i) => i >= 0);
    expect(Math.max(...idx("pocket"))).toBeLessThan(Math.min(...idx("engraving")));
    expect(Math.max(...idx("engraving"))).toBeLessThan(Math.min(...idx("profile")));
    const engOps = ops.filter((o) => o.operation === "engraving");
    expect(engOps.some((o) =>
      (o.notes ?? []).some((n: string) => /arc/i.test(n)))).toBe(true);
    expect(on.job.layers.map((l: Obj) => l.layer)).not.toContain("THROUGH_CUT");

    // True arc moves: an arc move whose centre (start +
    // i/j) is (50,30) and radius 18, sweeping the joined
    // quarter arc; no chord polyline stands in for it
    // (feed moves at groove depth on the arc are the
    // plunge + straight stroke only).
    const moves = engOps.flatMap((o) => o.moves as Obj[]);
    let prev: Obj | null = null;
    const arcMoves: Obj[] = [];
    for (const m of moves) {
      if (m.t === "arc" && prev) {
        arcMoves.push({
          ...m,
          cx: prev.x + m.i, cy: prev.y + m.j,
          r: Math.hypot(m.i, m.j),
          rEnd: Math.hypot(m.x - (prev.x + m.i), m.y - (prev.y + m.j)),
        });
      }
      prev = m;
    }
    expect(arcMoves.length).toBeGreaterThanOrEqual(1);
    const arc = arcMoves.find((m) => Math.abs(m.r - 18) < 0.01);
    expect(arc).toBeDefined();
    expect(arc!.cx).toBeCloseTo(50, 1);
    expect(arc!.cy).toBeCloseTo(30, 1);
    expect(arc!.rEnd).toBeCloseTo(18, 2);
    // Chord/arc deviation: endpoints on the true circle
    // (above) and the arc move itself carries the curve —
    // a chord approximation would deviate R(1-cos45)=5.3mm
    // at mid-sweep; the gcode must carry a G2/G3 arc.
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const gcode = readdirSync(join(on.out, "gcode"))
      .map((f) => readFileSync(join(on.out, "gcode", f), "utf-8")).join("\n");
    expect(gcode).toMatch(/G[23]\b/);

    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `arc engraving e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
        `failed_probes ${sim.counts?.failed_probes} ` +
        `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
        `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    expect(chosenLayers(off.job).some((l: Obj) => l.operation === "engraving"))
      .toBe(false);
    expect(off.job.layers.map((l: Obj) => l.layer)).toContain("THROUGH_CUT");
    expect(off.job.flags.some((f: string) => f.includes("engraving"))).toBe(false);
  }, 300_000);

  test("U-flat + U-round arc e2e sim clean with recorded tools", async () => {
    const flat = await runJob("e2e-uflat", "uFlatArc", {
      toolplan: { tool_change_seconds: 120 },
      engraving: { fly: true, endmill_dia_mm: 2 },
    });
    await cmdSim(flat.ctx, { job_dir: flat.out, verify: true });
    const fsim = simVerifyEnvelope(flat.out) as Obj;
    expect(fsim.ok).toBe(true);
    expect(fsim.global.gouge_columns).toBe(0);
    expect(fsim.counts.failed_probes).toBe(0);
    const fops = (flat.job.toolpaths.operations as Obj[])
      .filter((o) => o.operation === "engraving");
    expect(fops.flatMap((o) => o.moves).some((m: Obj) => m.t === "arc")).toBe(true);

    const round = await runJob("e2e-uround", "uRoundArc", {
      toolplan: { tool_change_seconds: 120 },
      engraving: { fly: true, ball_dia_mm: 2 },
    });
    await cmdSim(round.ctx, { job_dir: round.out, verify: true });
    const rsim = simVerifyEnvelope(round.out) as Obj;
    expect(rsim.ok).toBe(true);
    expect(rsim.global.gouge_columns).toBe(0);
    expect(rsim.counts.failed_probes).toBe(0);
  }, 300_000);

  test("hostile wrong-radius/off-centreline record: generator refuses; sim fails by name", async () => {
    const on = await runJob("e2e-hostile", "vArc", {
      toolplan: { tool_change_seconds: 120 }, ...VBIT,
    });
    const jobPath = join(on.out, "job.json");
    const job = JSON.parse(readFileSync(jobPath, "utf-8")) as Obj;
    const jl = job.layers.find((l: Obj) => l.operation === "engraving");
    // Wrong radius + shifted centre, internally
    // consistent points/length: only the contour proof
    // can catch it.
    const s = jl.est.engraving.strokes[0];
    s.arc.radius_mm = 15;
    s.arc.centre_mm = [53, 30];
    const a0 = (s.arc.start_deg * Math.PI) / 180;
    const a1 = ((s.arc.start_deg + s.arc.sweep_deg) * Math.PI) / 180;
    s.points_mm = [
      [53 + 15 * Math.cos(a0), 30 + 15 * Math.sin(a0)],
      [53 + 15 * Math.cos(a1), 30 + 15 * Math.sin(a1)],
    ];
    s.length_mm = 15 * Math.abs(s.arc.sweep_deg) * Math.PI / 180;
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(on.ctx, { job_dir: on.out })).rejects.toThrow(/engraving/);
    const sim = simVerifyEnvelope(on.out) as Obj;
    expect(sim.ok).toBe(false);
    expect(JSON.stringify(sim)).toContain("engraving");
  }, 300_000);

  test("clamp over the arc: generator refuses by name, nothing silently cut", async () => {
    const on = await runJob("e2e-clamp", "vArc", {
      toolplan: { tool_change_seconds: 120 }, ...VBIT,
    });
    const jobPath = join(on.out, "job.json");
    const job = JSON.parse(readFileSync(jobPath, "utf-8")) as Obj;
    // On the arc centreline at 60 deg: (59, 45.6).
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: 59, y_mm: 45.6,
        footprint_mm: [8, 8],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(on.ctx, { job_dir: on.out }))
      .rejects.toThrow(/engraving.*clamp|clamp.*engraving/i);
  }, 300_000);
});
