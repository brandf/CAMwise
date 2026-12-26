// v428engraving — modeled engraving groove flown opt-in.
//
// Verify-first census on base v4 e3ede292 (probe,
// TMPDIR=tmp-scratch, node_modules copied from the
// dogbonerelief sibling, never bun install; raw-kernel
// fixtures below, plate 100x60x12):
// - V groove (width 2, depth 1, 90 deg included, stroke
//   x25..75 at y30): layers PROFILE_THRU + THROUGH_CUT
//   (the groove opening read as a through slot), two
//   POST-PROCESS [decision_needed] chamfer entries for
//   the groove walls, THROUGH CUT flag — the marking is
//   unnamed as engraving and would be profile-cut
//   through the part or hand-done.
// - H marking (two vertical V strokes x30/x60 y18..42 +
//   crossbar y30 x30..60): same THROUGH_CUT + 8 chamfer
//   post entries; joins unnamed.
// - U-round groove (R1 half-cylinder, width 2 depth 1):
//   THROUGH_CUT + two fillet post entries.
// - U-flat groove (width 2, depth 0.8): POCKET_D0.80 —
//   a shallow narrow pocket, no engraving naming.
// - Wide pocket (50x12 depth 3): POCKET_D3.00 control.
// - Deep/wide V (width 6 depth 3): THROUGH_CUT + chamfer
//   post entries, no too-wide/deep naming.
// - Bottom V groove: PROFILE_THRU only + chamfer post
//   entries; no bottom/flip naming.
// - engraving config key: unknown-key refusal today.
//
// Slice shape (M2): opt-in ONLY (config engraving.fly,
// default off byte-identical). Classifier measures
// shallow narrow groove strokes from the solid faces
// (V: paired slanted planes meeting at an apex line;
// U-round: paired horizontal-axis cylinder faces;
// U-flat: narrow shallow pocket floor + vertical walls),
// each stroke's centreline endpoints, width, depth,
// profile, face; wide/deep channels stay pocket-owned
// or are named engraving_not_flown/ambiguous, never
// guessed; a v-carve-detected tapered pocket is never
// double-flown. It flies only with a recorded tool
// (config/crib V-bit matching included angle + reach
// for V, ball dia = 2R for U-round, endmill dia <=
// width for U-flat; tool data never invented) along
// the measured centreline at measured depth before
// profile; THROUGH_CUT/pocket/post artifacts consumed.
// No tool / angle mismatch / groove wider than tool /
// bottom groove without a ready flip / clamp collision
// / hostile record: refused by name with binding
// reason + remedy. Sim declares exactly the validated
// groove; a hostile over-deep/off-centreline record
// declares nothing and sim fails by name; undeclared
// overcut still reads stock_oopsie/gouge.
//
// E2E LEG: engraved-marking sheet (H grooves + pocket)
// plan -> toolpaths -> gcode verified -> sim ok gouge 0
// failed_probes 0, strokes named, pocket < engraving <
// profile; flag-off byte-identical (THROUGH_CUT/post
// stand); wide-pocket control unchanged.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/engraving.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel, type ShapeHandle } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import {
  resolveConfig, validatePreferences,
} from "../model/config-validate.ts";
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
  root = mkdtempSync(join(SCRATCH, "engraving-"));
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
    raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const plate = () => box(0, 0, 0, 100, 60, 12);
  const cut = (p: ShapeHandle, c: ShapeHandle) =>
    raw.getSubShapes(raw.cut(p, c), "solid")[0] as ShapeHandle;
  // V-groove cutter along X: diamond prism (box rotated
  // 45 deg about the stroke axis), width 2, depth 1,
  // apex at (yc, zTop-1), opening at zTop.
  const vGrooveX = (x0: number, x1: number, yc: number, zTop: number, half = 1) => {
    const s = Math.SQRT2 * half;
    const b = box(x0, yc - s / 2, zTop - s / 2, x1, yc + s / 2, zTop + s / 2);
    return raw.rotate(b,
      { point: { x: 0, y: yc, z: zTop }, direction: { x: 1, y: 0, z: 0 } },
      Math.PI / 4);
  };
  const vGrooveY = (y0: number, y1: number, xc: number, zTop: number) => {
    const s = Math.SQRT2;
    const b = box(xc - s / 2, y0, zTop - s / 2, xc + s / 2, y1, zTop + s / 2);
    return raw.rotate(b,
      { point: { x: xc, y: 0, z: zTop }, direction: { x: 0, y: 1, z: 0 } },
      Math.PI / 4);
  };
  const cylX = (r: number, len: number, x0: number, y: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } },
        Math.PI / 2),
      x0, y, z);
  // Trapezoid channel (flat floor 1 wide, opening 3,
  // depth 1, 45 deg walls): v-carve/ambiguous territory.
  const trapezoid = () => {
    const pts = [
      { x: 25, y: 28.5, z: 13 }, { x: 25, y: 31.5, z: 13 },
      { x: 25, y: 30.5, z: 11 }, { x: 25, y: 29.5, z: 11 },
    ];
    const edges = pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % 4]));
    const face = raw.makeFace(raw.makeWire(edges));
    return cut(plate(), raw.extrude(face, 50, 0, 0));
  };
  const variants: Record<string, () => ShapeHandle> = {
    vSingle: () => cut(plate(), vGrooveX(25, 75, 30, 12)),
    vDiag: () => cut(plate(), raw.rotate(vGrooveX(25, 75, 30, 12),
      { point: { x: 50, y: 30, z: 12 }, direction: { x: 0, y: 0, z: 1 } },
      Math.PI / 6)),
    marking: () => {
      let p = plate();
      p = cut(p, vGrooveY(18, 42, 30, 12));
      p = cut(p, vGrooveY(18, 42, 60, 12));
      p = cut(p, vGrooveX(30, 60, 30, 12));
      // Round pocket control (no corner residual to
      // confound the sim extra accounting).
      p = cut(p, raw.translate(raw.makeCylinder(7, 4), 85, 14, 9));
      return p;
    },
    uFlat: () => cut(plate(), box(25, 29, 11.2, 75, 31, 13)),
    uRound: () => cut(plate(), cylX(1, 50, 25, 30, 12)),
    widePocket: () => cut(plate(), box(25, 24, 9, 75, 36, 13)),
    wideChannel: () => cut(plate(), box(25, 27.5, 11, 75, 32.5, 13)),
    vDeep: () => cut(plate(), vGrooveX(25, 75, 30, 12, 3)),
    vBottom: () => cut(plate(), vGrooveX(25, 75, 30, 0)),
    trapezoid,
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

describe("engraving census (v428engraving)", () => {
  test("config: engraving.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { engraving: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 } },
      "test",
    ) as Obj;
    expect(ok.engraving.fly).toBe(true);
    expect(() =>
      validatePreferences({ engraving: { fly: "yes" } }, "test"),
    ).toThrow(/engraving/);
    expect(() =>
      validatePreferences({ engraving: { fly: true, vbit_angle_deg: 90 } }, "test"),
    ).toThrow(/engraving/);
    expect(() =>
      validatePreferences({ engraving: { fly: true, tool_dia_mm: 6 } }, "test"),
    ).toThrow(/engraving/);
    expect(() =>
      validatePreferences({ engraving: { fly: true, ball_dia_mm: -2 } }, "test"),
    ).toThrow(/engraving/);
  });

  test("default off: base classification stands, no engraving naming", async () => {
    const { man } = await classify("vSingle");
    expect(man.layers.map((l) => l.layer)).toContain("THROUGH_CUT");
    expect(engLayer(man)).toBeUndefined();
    expect(man.flags.some((f) => f.includes("engraving"))).toBe(false);
    expect(man.post_process.length).toBeGreaterThan(0);
  }, 60_000);

  test("opt-in V: stroke measured (centreline/width/depth/angle), artifacts consumed", async () => {
    const { man } = await classify("vSingle", VBIT);
    const eng = engLayer(man);
    expect(eng).toBeDefined();
    const rec = eng!.est.engraving;
    expect(rec.profile).toBe("v");
    expect(rec.width_mm).toBeCloseTo(2, 2);
    expect(rec.depth_mm).toBeCloseTo(1, 2);
    expect(rec.included_angle_deg).toBeCloseTo(90, 1);
    expect(rec.face).toBe("top");
    expect(rec.strokes.length).toBe(1);
    const pts = rec.strokes[0].points_mm;
    expect(pts[0][0]).toBeCloseTo(25, 1);
    expect(pts[0][1]).toBeCloseTo(30, 1);
    expect(pts[pts.length - 1][0]).toBeCloseTo(75, 1);
    expect(pts[pts.length - 1][1]).toBeCloseTo(30, 1);
    // THROUGH_CUT + chamfer post artifacts consumed.
    expect(man.layers.map((l) => l.layer)).not.toContain("THROUGH_CUT");
    expect(man.post_process.length).toBe(0);
    expect(flagWith(man, "engraving_detected")).toBeDefined();
  }, 60_000);

  test("opt-in diagonal V stroke: centreline direction measured, not axis-assumed", async () => {
    const { man } = await classify("vDiag", VBIT);
    const rec = engLayer(man)?.est.engraving;
    expect(rec).toBeDefined();
    expect(rec.strokes.length).toBe(1);
    const pts = rec.strokes[0].points_mm;
    const dx = pts[pts.length - 1][0] - pts[0][0];
    const dy = pts[pts.length - 1][1] - pts[0][1];
    expect(Math.hypot(dx, dy)).toBeCloseTo(50, 0);
    expect(Math.abs(dy / dx)).toBeCloseTo(Math.tan(Math.PI / 6), 1);
  }, 60_000);

  test("opt-in U-flat + U-round: profile/width/depth measured, pocket/post consumed", async () => {
    const flat = await classify("uFlat",
      { engraving: { fly: true, endmill_dia_mm: 2 } });
    const frec = engLayer(flat.man)?.est.engraving;
    expect(frec?.profile).toBe("u-flat");
    expect(frec.width_mm).toBeCloseTo(2, 2);
    expect(frec.depth_mm).toBeCloseTo(0.8, 2);
    expect(flat.man.layers.map((l) => l.layer)).not.toContain("POCKET_D0.80");

    const round = await classify("uRound",
      { engraving: { fly: true, ball_dia_mm: 2 } });
    const rrec = engLayer(round.man)?.est.engraving;
    expect(rrec?.profile).toBe("u-round");
    expect(rrec.width_mm).toBeCloseTo(2, 2);
    expect(rrec.depth_mm).toBeCloseTo(1, 2);
    expect(round.man.layers.map((l) => l.layer)).not.toContain("THROUGH_CUT");
    expect(round.man.post_process.length).toBe(0);
  }, 60_000);

  test("no tool / angle mismatch / groove wider than tool: named not-flown, artifacts stand", async () => {
    const noTool = await classify("vSingle", { engraving: { fly: true } });
    expect(engLayer(noTool.man)).toBeUndefined();
    expect(flagWith(noTool.man, "engraving_not_flown")).toMatch(/V-bit|tool/);
    expect(noTool.man.layers.map((l) => l.layer)).toContain("THROUGH_CUT");

    const wrongAngle = await classify("vSingle",
      { engraving: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 } });
    expect(engLayer(wrongAngle.man)).toBeUndefined();
    expect(flagWith(wrongAngle.man, "engraving_not_flown")).toMatch(/angle/);

    const tooNarrow = await classify("vSingle",
      { engraving: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 1.5 } });
    expect(engLayer(tooNarrow.man)).toBeUndefined();
    expect(flagWith(tooNarrow.man, "engraving_not_flown")).toMatch(/wider|reach|larger/);
  }, 60_000);

  test("wide/deep + ambiguous channel + bottom groove: named, never guessed", async () => {
    const deep = await classify("vDeep", VBIT);
    expect(engLayer(deep.man)).toBeUndefined();
    expect(
      flagWith(deep.man, "engraving_not_flown") ??
      flagWith(deep.man, "engraving_ambiguous"),
    ).toMatch(/wide|deep|pocket|v-carve/i);

    const wide = await classify("wideChannel",
      { engraving: { fly: true, endmill_dia_mm: 2 } });
    expect(engLayer(wide.man)).toBeUndefined();
    expect(
      flagWith(wide.man, "engraving_ambiguous") ??
      flagWith(wide.man, "engraving_not_flown"),
    ).toBeDefined();
    expect(wide.man.layers.some((l) => l.operation === "pocket")).toBe(true);

    // Bottom groove (v428bottomengraving): measured as a
    // SIDE_B engraving layer, flown only in a ready flip
    // setup with flown side-B work (synthesis strips +
    // names it otherwise) — never side A.
    const bottom = await classify("vBottom", VBIT);
    expect(engLayer(bottom.man)?.layer).toContain("ENGRAVING_SIDE_B");
    expect(flagWith(bottom.man, "engraving_detected")).toMatch(/bottom.*side-B|side-B.*bottom/i);
  }, 60_000);

  test("wide pocket control + trapezoid v-carve territory: never double-flown", async () => {
    const wide = await classify("widePocket", VBIT);
    expect(engLayer(wide.man)).toBeUndefined();
    expect(wide.man.layers.map((l) => l.layer)).toContain("POCKET_D3.00");

    const trap = await classify("trapezoid", VBIT);
    // Tapered flat-floor channel is v-carve/pocket-owned
    // or ambiguous-named — never an engraving layer too.
    expect(engLayer(trap.man)).toBeUndefined();
    expect(
      trap.man.layers.some((l) => l.operation === "vcarve") ||
      flagWith(trap.man, "engraving_ambiguous") !== undefined ||
      flagWith(trap.man, "vcarve_ambiguous") !== undefined,
    ).toBe(true);
  }, 60_000);
});

describe("engraving e2e (marking sheet -> plan -> toolpaths -> gcode -> sim)", () => {
  test("flown: H strokes named, pocket<engraving<profile, sim clean; flag-off stands", async () => {
    const base = { toolplan: { tool_change_seconds: 120 } };
    const on = await runJob("e2e-on", "marking", { ...base, ...VBIT });
    const off = await runJob("e2e-off", "marking", base);

    const eng = chosenLayers(on.job).find((l: Obj) => l.operation === "engraving");
    expect(eng).toBeDefined();
    expect(eng!.note.toLowerCase()).toContain("engraving");
    expect(eng!.note).toContain("3");
    const ops = on.job.toolpaths.operations as Obj[];
    const idx = (op: string) => ops.map((o, i) => (o.operation === op ? i : -1)).filter((i) => i >= 0);
    expect(Math.max(...idx("pocket"))).toBeLessThan(Math.min(...idx("engraving")));
    expect(Math.max(...idx("engraving"))).toBeLessThan(Math.min(...idx("profile")));
    const engOps = ops.filter((o) => o.operation === "engraving");
    expect(engOps.some((o) =>
      (o.notes ?? []).some((n: string) => n.toLowerCase().includes("engraving")))).toBe(true);
    // No THROUGH_CUT profile artifact flown for the grooves.
    expect(on.job.layers.map((l: Obj) => l.layer)).not.toContain("THROUGH_CUT");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `engraving e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
        `failed_probes ${sim.counts?.failed_probes} ` +
        `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
        `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    // Flag-off: no engraving anywhere, artifacts stand.
    expect(chosenLayers(off.job).some((l: Obj) => l.operation === "engraving")).toBe(false);
    expect(off.job.layers.map((l: Obj) => l.layer)).toContain("THROUGH_CUT");
    expect(off.job.flags.some((f: string) => f.includes("engraving"))).toBe(false);
  }, 300_000);

  test("U-flat + U-round flown e2e sim clean with recorded tools", async () => {
    const flat = await runJob("e2e-uflat", "uFlat", {
      toolplan: { tool_change_seconds: 120 },
      engraving: { fly: true, endmill_dia_mm: 2 },
    });
    await cmdSim(flat.ctx, { job_dir: flat.out, verify: true });
    const fsim = simVerifyEnvelope(flat.out) as Obj;
    expect(fsim.ok).toBe(true);
    expect(fsim.global.gouge_columns).toBe(0);
    expect(fsim.counts.failed_probes).toBe(0);

    const round = await runJob("e2e-uround", "uRound", {
      toolplan: { tool_change_seconds: 120 },
      engraving: { fly: true, ball_dia_mm: 2 },
    });
    await cmdSim(round.ctx, { job_dir: round.out, verify: true });
    const rsim = simVerifyEnvelope(round.out) as Obj;
    expect(rsim.ok).toBe(true);
    expect(rsim.global.gouge_columns).toBe(0);
    expect(rsim.counts.failed_probes).toBe(0);
  }, 300_000);

  test("hostile over-deep/off-centreline record: generator refuses; sim fails by name", async () => {
    const on = await runJob("e2e-hostile", "vSingle", {
      toolplan: { tool_change_seconds: 120 }, ...VBIT,
    });
    const jobPath = join(on.out, "job.json");
    const job = JSON.parse(readFileSync(jobPath, "utf-8")) as Obj;
    const jl = job.layers.find((l: Obj) => l.operation === "engraving");
    jl.est.engraving.depth_mm = 4;
    jl.est.engraving.strokes[0].points_mm =
      jl.est.engraving.strokes[0].points_mm.map(([x, y]: number[]) => [x, y + 5]);
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(on.ctx, { job_dir: on.out })).rejects.toThrow(/engraving/);
    const sim = simVerifyEnvelope(on.out) as Obj;
    expect(sim.ok).toBe(false);
    expect(JSON.stringify(sim)).toContain("engraving");
  }, 300_000);

  test("clamp over a stroke: generator refuses by name, nothing silently cut", async () => {
    const on = await runJob("e2e-clamp", "vSingle", {
      toolplan: { tool_change_seconds: 120 }, ...VBIT,
    });
    const jobPath = join(on.out, "job.json");
    const job = JSON.parse(readFileSync(jobPath, "utf-8")) as Obj;
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: 50, y_mm: 30,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(on.ctx, { job_dir: on.out }))
      .rejects.toThrow(/engraving.*clamp|clamp.*engraving/i);
  }, 300_000);
});
