// v428halflapedge — modeled half-lap edge joint
// flown/measured opt-in (Round 42 refill).
//
// Verify-first on base v4 9bcc724a (probe,
// TMPDIR=tmp-scratch, node_modules copied sibling
// never bun install): plate 120x70x18, south lower
// lap (remaining z0..8.8, length12, depth9.2,
// shoulder y12) + north upper lap (remaining
// z9.2..18, length12.5, shoulder y57.5; mating
// thickness clearance 18-8.8-8.8=0.40, length
// clearance 12.5-12=0.50): top census
// POCKET_D9.20 (south lap as unnamed generic
// pocket) + PROFILE_THRU + POCKET NOT FROM TOP
// north lap manual second-side; span/lap
// depth/length/thickness/shoulder/clearance
// unmeasured, boards cannot be proven to mate
// flush. Tonguegroove opt-in does not claim it.
// Halflap config key: unknown-key refusal. Not
// already flown+clearance-measured, so no
// bridle/mortise-tenon pivot.
//
// Slice shape (M2): opt-in ONLY (config
// halflap.fly=true, default off byte-identical).
// Classifier measures each modeled half-lap edge
// (single lap face at ~half thickness, shoulder +
// edge wall planes) from solid planar faces
// (span/terminations, lap length, lap thickness,
// lap depth, board height, shoulder position,
// face top/bottom — never assumed), pairs one
// lower (top) + one upper (bottom) lap on the
// same part and measures mating clearance
// (thickness clearance, length clearance;
// interference/bottoming refused by name), flies
// ONE contour pass per edge before profile only
// with recorded config/crib halflap bit set whose
// lower/upper thickness+length/profile height
// match the measured joint and dia/2-length
// bearing positive; tool data never invented,
// tonguegroove/fingerjoint/scotia/cove/bead/
// core-box never silently substituted. Pocket/
// bottom/post artifacts consumed, profile wall
// outline, lap/shoulder surfaces preserved, each
// edge named with measured clearance. Upper
// (bottom) lap side-B only ready flip mirrored;
// no-flip strip+name never side A. No tool/
// mismatch/partial/adjacent/neighbour/clamp/
// hostile: halflap_not_flown/ambiguous binding
// reason+remedy census stands; plain/step/rebate/
// tonguegroove/fingerjoint ownership unchanged
// never double-flown. Sim declares exactly
// validated lap waste volume from measured
// record; hostile fails by name; undeclared
// overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/halflap_edge.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import {
  resolveConfig, validatePreferences,
} from "../model/config-validate.ts";
import { validateToolCrib } from "../model/tool_crib.ts";
import {
  cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import type { ShapeHandle } from "../kernel/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

let root = "";
let home = "";
const steps = new Map<string, string>();
let kernel: Kernel;
const teardown = createKernelTeardown();

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "halflapedge-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
  const box = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
  ) => raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const solid = (s: ShapeHandle) =>
    raw.getSubShapes(s, "solid")[0] as ShapeHandle;
  const cut = (a: ShapeHandle, b: ShapeHandle) => solid(raw.cut(a, b));
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const plate = () => box(0, 0, 0, 120, 70, 18);
  // South lower lap: remaining z0..8.8, length12.
  const lowerSouth = (p: ShapeHandle, xa = -1, xb = 121, t = 8.8) =>
    cut(p, box(xa, -1, t, xb, 12, 19));
  // North upper lap: remaining z9.2..18, length12.5
  // (t = remaining thickness).
  const upperNorth = (p: ShapeHandle, xa = -1, xb = 121, t = 8.8,
    shoulder = 57.5) =>
    cut(p, box(xa, shoulder, -1, xb, 71, 18 - t));
  const topJoint = (xa = -1, xb = 121) =>
    upperNorth(lowerSouth(plate(), xa, xb), xa, xb);
  const variants: Record<string, () => ShapeHandle> = {
    top: () => topJoint(),
    partial: () => topJoint(30, 90),
    lowerOnly: () => lowerSouth(plate()),
    upperOnly: () => upperNorth(plate()),
    west: () => cut(plate(), box(-1, -1, 8.8, 12, 71, 19)),
    adjacent: () => cut(lowerSouth(plate()),
      box(-1, -1, -1, 12, 71, 9.2)),
    neighbourHole: () => cut(topJoint(), cylZ(60, 16, -1, 3, 22)),
    // Thickness 9.2+9.2 > 18: interference.
    interference: () => upperNorth(lowerSouth(plate(), -1, 121, 9.2),
      -1, 121, 9.2),
    // Upper length 11 < lower length 12: bottoming.
    bottoming: () => upperNorth(lowerSouth(plate()), -1, 121, 8.8, 59),
    bottomSheetPart: () => cut(
      topJoint(), box(85, 30, -1, 110, 55, 4)),
    rebate: () => cut(plate(), box(-1, -1, 13, 121, 8, 19)),
    tonguegroove: () => {
      let p = plate();
      p = cut(p, box(-1, -1, 13, 121, 8, 19));
      p = cut(p, box(-1, -1, -1, 121, 8, 7));
      p = cut(p, box(-1, 61.5, 6.8, 121, 71, 13.2));
      return p;
    },
    plain: () => box(0, 0, 0, 50, 40, 18),
  };
  for (const [name, build] of Object.entries(variants)) {
    const step = join(root, `${name}.step`);
    writeFileSync(step, raw.exportStep(build()));
    steps.set(name, step);
  }
  const load = (p: string) => {
    const bytes = readFileSync(p);
    return kernel.importStep(
      bytes.buffer.slice(
        bytes.byteOffset, bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer,
    );
  };
  const main = load(steps.get("bottomSheetPart")!);
  const plain = load(steps.get("plain")!);
  const sheet = join(root, "sheetBottom.step");
  writeFileSync(sheet, kernel.exportStep(kernel.raw.makeCompound([
    main, kernel.translate(plain, 150, 10, 0),
  ])));
  steps.set("sheetBottom", sheet);
}, 180_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

let clsSeq = 0;
async function classify(
  name: string,
  configFile?: Obj,
  toolCrib?: Obj,
): Promise<{ man: PartManifest; dxfs: Map<string, unknown[]> }> {
  const dir = join(root, `cls-${name}-${clsSeq++}`);
  mkdirSync(dir, { recursive: true });
  const res = await teardown.track(
    classifyStep(
      kernel,
      steps.get(name)!,
      resolveConfig({
        configFile: configFile as never,
        toolCrib: toolCrib as never,
      }),
      jobDirFromPath(dir),
      { mode: "check" },
    ),
  );
  return { man: res.parts[0]!, dxfs: res.dxfs[0]! as Map<string, unknown[]> };
}

const asLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "halflap") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const BIT = {
  dia_mm: 38.1, profile_height_mm: 18,
  lower_thickness_mm: 8.8, upper_thickness_mm: 8.8,
  lower_length_mm: 12, upper_length_mm: 12.5,
};
const FLY = { halflap: { fly: true, ...BIT } };
const TGFLY = {
  tonguegroove: {
    fly: true, dia_mm: 38.1, profile_height_mm: 18,
    tongue_thickness_mm: 6, groove_width_mm: 6.4,
    tongue_protrusion_mm: 8, groove_depth_mm: 8.5,
  },
};

describe("halflap edge detection (v428halflapedge)", () => {
  test("config: halflap.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { halflap: FLY.halflap }, "test") as Obj;
    expect(ok.halflap.fly).toBe(true);
    expect(() =>
      validatePreferences({ halflap: { fly: "yes" } }, "test"),
    ).toThrow(/halflap/);
    expect(() =>
      validatePreferences(
        { halflap: { fly: true, dia_mm: -38.1 } }, "test"),
    ).toThrow(/halflap/);
    expect(() =>
      validatePreferences(
        { halflap: { fly: true, dia_mm: 38.1 } }, "test"),
    ).toThrow(/halflap/);
    expect(() =>
      validatePreferences(
        { halflap: { fly: true, ball_dia_mm: 12 } }, "test"),
    ).toThrow(/halflap/);
  });

  test("default off: base census byte-identical, laps unnamed pocket+manual work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D9.20", "PROFILE_THRU",
    ]);
    expect(asLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("halflap"))).toBe(false);
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeDefined();
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
  }, 120_000);

  test("opt-in + config bit set: lower+upper laps measured with mating clearance, artifacts consumed, profile wall outline", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const lower = th.find((l) => l.est.halflap.joint === "lower")!;
    const upper = th.find((l) => l.est.halflap.joint === "upper")!;
    expect(lower.layer).toContain("HALFLAPLOWER");
    expect(upper.layer).toContain("HALFLAPUPPER");
    expect(upper.layer).toContain("SIDE_B");
    const lr = lower.est.halflap;
    expect(lr.start_mm).toEqual([0, 0]);
    expect(lr.end_mm).toEqual([120, 0]);
    expect(lr.termination).toEqual(["corner", "corner"]);
    expect(lr.width_mm).toBeCloseTo(12, 3);
    expect(lr.height_mm).toBeCloseTo(18, 3);
    expect(lr.lap_thickness_mm).toBeCloseTo(8.8, 3);
    expect(lr.lap_depth_mm).toBeCloseTo(9.2, 3);
    expect(lr.shoulder_offset_mm).toBeCloseTo(12, 3);
    expect(lr.span_length_mm).toBeCloseTo(120, 3);
    expect(lr.tool.dia_mm).toBeCloseTo(38.1, 3);
    expect(lr.edge).toBeUndefined();
    expect(lr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(lr.mating.length_clearance_mm).toBeCloseTo(0.5, 3);
    const ur = upper.est.halflap;
    expect(ur.width_mm).toBeCloseTo(12.5, 3);
    expect(ur.lap_thickness_mm).toBeCloseTo(8.8, 3);
    expect(ur.lap_depth_mm).toBeCloseTo(9.2, 3);
    expect(ur.shoulder_offset_mm).toBeCloseTo(12.5, 3);
    expect(ur.edge).toBe("bottom");
    expect(ur.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(ur.mating.length_clearance_mm).toBeCloseTo(0.5, 3);
    expect(dxfs.has(lower.layer)).toBe(true);
    expect(dxfs.has(upper.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer.startsWith("POCKET"))).toBe(false);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const flags = man.flags.filter((f) => f.includes("halflap_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("lower");
    expect(flags.join(" ").toLowerCase()).toContain("upper");
    expect(flags.join(" ").toLowerCase()).toContain("clearance");
    expect(flags.join(" ").toLowerCase()).toContain("side-b");
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
    expect(flagWith(man, "halflap_not_flown")).toBeUndefined();
  }, 60_000);

  test("lower-only + upper-only + west lower: each measured, own named layer, clearance unmeasured named", async () => {
    const p = await classify("lowerOnly", FLY);
    expect(asLayers(p.man).length).toBe(1);
    expect(asLayers(p.man)[0]!.est.halflap.joint).toBe("lower");
    expect(asLayers(p.man)[0]!.est.halflap.mating).toBeUndefined();
    expect(flagWith(p.man, "halflap_detected")!.toLowerCase())
      .toContain("clearance");
    const s = await classify("upperOnly", FLY);
    expect(asLayers(s.man).length).toBe(1);
    expect(asLayers(s.man)[0]!.est.halflap.joint).toBe("upper");
    expect(asLayers(s.man)[0]!.layer).toContain("SIDE_B");
    const west = await classify("west", FLY);
    expect(asLayers(west.man).length).toBe(1);
    const rec = asLayers(west.man)[0]!.est.halflap;
    expect(rec.span_length_mm).toBeCloseTo(70, 3);
    expect(rec.width_mm).toBeCloseTo(12, 3);
  }, 120_000);

  test("crib halflap bit set flies without config tool data; tonguegroove/fingerjoint/scotia/cove/bead/core-box bits never substituted", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "HL38.10W12.50H18.00", kind: "halflap", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          lower_thickness_mm: 8.8, upper_thickness_mm: 8.8,
          lower_length_mm: 12, upper_length_mm: 12.5,
        },
      ],
    });
    const { man } = await classify(
      "top", { halflap: { fly: true } }, crib as Obj);
    expect(asLayers(man).length).toBe(2);
    expect(flagWith(man, "halflap_detected")).toContain("crib");
    const wrongBits = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "TG38.10W12.50H18.00", kind: "tonguegroove", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          tongue_thickness_mm: 8.8, groove_width_mm: 9.2,
          tongue_protrusion_mm: 12, groove_depth_mm: 12.5,
        },
        {
          id: "FJ38.10W12.50H18.00", kind: "fingerjoint", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          pin_thickness_mm: 4, socket_width_mm: 4.4,
          pin_protrusion_mm: 12, socket_depth_mm: 12.5,
          pin_count: 2, pitch_mm: 8,
          pin_centre_offset_mm: 6, socket_centre_offset_mm: 6,
        },
        {
          id: "SC38.10W12.50H18.00", kind: "scotia", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          scoop_radius_mm: 6, top_fillet_radius_mm: 3,
          bottom_fillet_radius_mm: 2,
        },
        {
          id: "CV38.10W12.50H18.00", kind: "cove", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          radius_mm: 6,
        },
        {
          id: "BD38.10W12.50H18.00", kind: "bead", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          bead_radius_mm: 6, quirk_radius_mm: 3,
        },
        {
          id: "CB16.00", kind: "core-box", dia_mm: 16,
          native_label: "16 mm",
        },
      ],
    });
    const no = await classify(
      "top", { halflap: { fly: true } }, wrongBits as Obj);
    expect(asLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "halflap_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/halflap bit|tool|crib/);
  }, 120_000);

  test("hostile classify: no tool/mismatch/bearing/partial/adjacent/neighbour/interference/bottoming named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { halflap: { fly: true } }, /tool|crib|halflap bit/],
      ["top", { halflap: { fly: true, ...BIT, lower_thickness_mm: 8 } }, /lower thickness|mismatch/],
      ["top", { halflap: { fly: true, ...BIT, upper_thickness_mm: 8 } }, /upper thickness|mismatch/],
      ["top", { halflap: { fly: true, ...BIT, lower_length_mm: 11 } }, /lower length|mismatch/],
      ["top", { halflap: { fly: true, ...BIT, upper_length_mm: 11.5 } }, /upper length|mismatch|bottoming/],
      ["top", { halflap: { fly: true, ...BIT, profile_height_mm: 17 } }, /height|mismatch/],
      ["top", { halflap: { fly: true, ...BIT, dia_mm: 24 } }, /dia|bearing|width/],
      ["partial", FLY, /partial|step|termination|span/],
      ["adjacent", FLY, /adjacent|corner|neighbour/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["interference", { halflap: { fly: true, ...BIT, lower_thickness_mm: 9.2, upper_thickness_mm: 9.2 } }, /interference|clearance|mate|mating/],
      ["bottoming", { halflap: { fly: true, ...BIT, upper_length_mm: 11 } }, /bottoming|length|clearance|mate|mating/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(asLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("halflap_not_flown") ||
        f.includes("halflap_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `halflap_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("plain/rebate/tonguegroove controls unchanged opt-in, no halflap flag; both-opt-ins never double-fly", async () => {
    for (const name of ["rebate", "tonguegroove", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(asLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("halflap"))).toBe(false);
    }
    const both = await classify("top", { ...FLY, ...TGFLY });
    expect(asLayers(both.man).length).toBe(2);
    expect(
      both.man.layers.filter((l) => l.operation === "tonguegroove"),
    ).toEqual([]);
    const tgBoth = await classify("tonguegroove", { ...FLY, ...TGFLY });
    expect(asLayers(tgBoth.man)).toEqual([]);
    expect(
      tgBoth.man.layers.filter((l) => l.operation === "tonguegroove").length,
    ).toBe(2);
  }, 300_000);
});

describe("halflap edge e2e", () => {
  async function runJob(name: string, step: string, cfg: Obj, material?: string) {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, {
      step, out, mode: "full", ...(material ? { material } : {}),
    });
    return { out, ctx };
  }
  const readJob = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
  const chosen = (job: Obj) =>
    job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);

  test("top sheet no flip: lower lap contour < profile, gcode+sim clean surfaces preserved clearance as modeled; upper stripped+named; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planHl = chosen(job).layers.filter(
      (l: Obj) => l.operation === "halflap");
    expect(planHl.length).toBe(1);
    expect(planHl[0].kind).toBe("halflap");
    expect(planHl[0].note.toLowerCase()).toContain("clearance");
    const strip = (job.flags as string[]).find((f) =>
      f.includes("halflap_not_flown"));
    expect(strip).toBeDefined();
    expect(strip!.toLowerCase()).toMatch(/flip|side-b/);
    const ops = job.toolpaths.operations as Obj[];
    const hlIdx = ops.map((o, i) => o.operation === "halflap" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(hlIdx.length).toBe(1);
    expect(profIdx).toBeGreaterThan(Math.max(...hlIdx));
    for (const i of hlIdx) {
      const feeds = (ops[i]!.moves as Obj[]).filter((m) => m.t === "feed");
      const tipFeeds = feeds.filter((m) => Math.abs(m.z - 0) < 0.01);
      expect(tipFeeds.length).toBeGreaterThanOrEqual(2);
      const xs = tipFeeds.map((m) => m.x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(120);
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("clearance");
    }
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `halflap top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
    expect(sim.validation.parts[0].extra_volume_mm3).toBeLessThan(5);

    const off = await runJob(
      "e2e-off", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "halflap"))
      .toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("halflap")))
      .toBe(false);
  }, 300_000);

  test("bottom sheet: lower side-A + upper side-B < profiles, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planHl = chosen(job).layers.filter(
      (l: Obj) => l.operation === "halflap");
    if (planHl.length !== 2) {
      console.log("halflap bottom flags: " + job.flags.filter(
        (f: string) => /halflap|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planHl.length).toBe(2);
    expect(planHl.filter((l: Obj) => l.side === "B").length).toBe(1);
    const ops = job.toolpaths.operations as Obj[];
    const hlOps = ops.filter((o) => o.operation === "halflap");
    expect(hlOps.length).toBe(2);
    expect(hlOps.filter((o) => o.side === "B").length).toBe(1);
    const profBIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    const hlBIdx = ops.findIndex(
      (o) => o.operation === "halflap" && o.side === "B");
    expect(profBIdx).toBeGreaterThan(hlBIdx);
    expect(job.flags.some((f: string) => f.includes("halflap_not_flown")))
      .toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `halflap bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("hostile record + lap-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "halflap") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 19) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { width_mm: 11 },
      { height_mm: 17 },
      { lap_thickness_mm: 8 },
      { lap_depth_mm: 8 },
      { shoulder_offset_mm: 11 },
      { span_length_mm: 60 },
      { mating: { clearance_mm: 2, length_clearance_mm: 0.5, partner_thickness_mm: 8.8, partner_width_mm: 12.5 } },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "halflap")
          .est.halflap,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/halflap/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("halflap");
    }
    const hostileTool = JSON.parse(pristine) as Obj;
    hostileTool.layers.find((l: Obj) => l.operation === "halflap")
      .est.halflap.tool.lower_thickness_mm = 8;
    writeFileSync(jobPath, JSON.stringify(hostileTool));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/halflap/);
    const simTool = simVerifyEnvelope(out) as Obj;
    expect(simTool.ok).toBe(false);
    expect(JSON.stringify(simTool)).toContain("halflap");
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in halflap band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const th = job.layers.find((l: Obj) => l.operation === "halflap");
    expect(th).toBeDefined();
    const [cx, cy] = th.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/halflap.*clamp|clamp.*halflap/i);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);
});
