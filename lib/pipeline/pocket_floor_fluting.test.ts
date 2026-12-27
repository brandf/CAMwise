// v428pocketfloorfluting — pocket-floor fluting
// channel flown opt-in (Round 32 refill).
//
// Verify-first on base v4 e5ce2912 (probe, TMPDIR=
// tmp-scratch, node_modules copied fluting sibling,
// never bun install; plate 140x90x16, circular host
// pocket D68 depth 3 centre (60,45), concave
// half-round channel R6 depth 6 below the pocket
// floor centreline (35,45)-(85,45) spherical ends,
// capsule clearance to host wall 34-25-6 = 3 mm):
// - top pocket floor (floor Z13, channel floor Z7):
//   census POCKET_D3.00 host + PROFILE_THRU only;
//   POST-PROCESS fillet R6 / tapered wall at pocket
//   top edge + POCKET INNER WIRE Z13 (the channel
//   opening). Opt-in fluting.fly names it
//   fluting_not_flown pocket-floor not flown — the
//   host pocket/raster clearing scallops the channel.
// - bottom pocket floor (floor Z3, channel ceiling
//   Z9): census PROFILE_THRU only, bottom feature
//   host pocket depth 3, POST-PROCESS fillet/
//   sculpted R6; opt-in fluting.fly names NOTHING
//   (candidate opening Z assumed the channel top, so
//   measured depth collapses to 0 and the channel is
//   silently dropped).
// - wall-close host (R31.5, clearance 0.5), flat
//   ends, deeper than radius (R6 depth 9): same
//   census, same pocket-floor not-flown name.
//
// Slice shape (M2): existing fluting opt-in only
// (default off byte-identical), recorded config/crib
// core-box bit only (tool data never invented,
// ball-nose never substituted). Classifier measures
// host pocket floor plane/depth, channel centreline/
// endpoints/direction, radius/width/depth below the
// pocket floor, end form and pocket wall clearance
// from the solid, emits FLUTING_POCKET_R<R>_L<len>
// (top pocket floor, start=pocket depth cut=channel
// depth, depends on host pocket) /
// FLUTING_SIDE_B_POCKET_... (bottom pocket floor,
// ready flip only, side-B host pocket < fluting <
// side-B profile; no-flip strip+name, never side A).
// Host pocket stands (its channel-opening inner wire
// consumed), single centreline pass from the pocket
// floor before profile, artifacts consumed, channel
// surface preserved, each flute named. No tool /
// radius mismatch / deeper than radius / flat closed
// end / open end through host wall / merged channels
// / thin land / pocket-wall clearance / neighbour,
// clamp, tab or registration collision / hostile
// record: named fluting_not_flown /
// fluting_ambiguous with binding reason + remedy,
// census stands; top/bottom fluting, pocket-floor
// dovetail and plain pocket ownership unchanged,
// never double-flown. Sim declares exactly the
// validated channel volume from the measured record
// with the pocket offset; hostile record fails by
// name; undeclared overcut still gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/pocket_floor_fluting.test.ts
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
import { resolveConfig } from "../model/config-validate.ts";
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

interface Spec {
  edge?: "top" | "bottom";
  host?: boolean;
  hostR?: number;
  depth?: number;
  form?: "sphere" | "flat";
  cy?: number;
  channels?: number[];
}

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "pocketfloorfluting-"));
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
  const cylX = (r: number, len: number, x0: number, y: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } },
        Math.PI / 2),
      x0, y, z);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const sphere = (r: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeSphere(r), x, y, z);

  // Host pocket depth 3 (top floor Z13 / bottom floor
  // Z3) or the bare face; channel R6 centreline
  // (35,cy)-(85,cy), depth below the opening plane.
  const build = (s: Spec = {}): ShapeHandle => {
    const edge = s.edge ?? "top";
    const host = s.host ?? true;
    const depth = s.depth ?? 6;
    const openZ = host
      ? (edge === "top" ? 13 : 3)
      : (edge === "top" ? 16 : 0);
    const axisZ = edge === "top" ? openZ + (6 - depth) : openZ - (6 - depth);
    let p = box(0, 0, 0, 140, 90, 16);
    if (host) {
      p = edge === "top"
        ? cut(p, cylZ(60, 45, 13, s.hostR ?? 34, 4))
        : cut(p, cylZ(60, 45, -1, s.hostR ?? 34, 4));
    }
    for (const cy of s.channels ?? [s.cy ?? 45]) {
      p = cut(p, cylX(6, 50, 35, cy, axisZ));
      if ((s.form ?? "sphere") === "sphere") {
        p = cut(p, sphere(6, 35, cy, axisZ));
        p = cut(p, sphere(6, 85, cy, axisZ));
      }
    }
    return p;
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => build(),
    bottom: () => build({ edge: "bottom" }),
    shallow: () => build({ depth: 4 }),
    two: () => build({ channels: [38, 52] }),
    merged: () => build({ channels: [40, 50] }),
    flatEnd: () => build({ form: "flat" }),
    deep: () => build({ depth: 9 }),
    wallClose: () => build({ hostR: 31.5 }),
    neighbourHole: () => cut(build(), cylZ(60, 55, -1, 3, 18)),
    topFlute: () => build({ host: false }),
    bottomFlute: () => build({ edge: "bottom", host: false }),
    plainPocket: () => cut(
      box(0, 0, 0, 140, 90, 16), cylZ(60, 45, 13, 34, 4)),
    plain: () => box(0, 0, 0, 50, 40, 16),
  };
  for (const [name, make] of Object.entries(variants)) {
    const step = join(root, `${name}.step`);
    writeFileSync(step, raw.exportStep(make()));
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
  const main = load(steps.get("bottom")!);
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

const flLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "fluting") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { fluting: { fly: true, radius_mm: 6 } };

describe("pocket-floor fluting detection (v428pocketfloorfluting)", () => {
  test("default off: census byte-identical, channel unnamed post work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D3.00", "PROFILE_THRU",
    ]);
    expect(flLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("fluting"))).toBe(false);
    expect(flagWith(man, "POST-PROCESS")).toBeDefined();
    expect(flagWith(man, "POCKET INNER WIRE")).toBeDefined();
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(flLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("fluting"))).toBe(false);
    expect(flagWith(bottom.man, "POST-PROCESS")).toBeDefined();
    const bf = (bottom.man.bottom_features ?? []) as Obj[];
    expect(bf.filter((f) => f.type === "pocket").map((f) => f.depth_mm))
      .toEqual([3]);
  }, 120_000);

  test("opt-in top pocket floor: FLUTING_POCKET measured, host stands, artifacts consumed", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const fl = flLayers(man);
    expect(fl.length).toBe(1);
    expect(fl[0]!.layer).toContain("FLUTING_POCKET");
    expect(fl[0]!.centres).toEqual([[35, 45]]);
    expect(fl[0]!.start_depth).toBeCloseTo(3, 3);
    expect(fl[0]!.cut_depth).toBeCloseTo(6, 3);
    expect(fl[0]!.depends_on).toBe("POCKET_D3.00");
    const rec = fl[0]!.est.fluting;
    expect(rec.edge).toBe("pocket_floor");
    expect(rec.opening_z_mm).toBeCloseTo(13, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(3, 3);
    expect(rec.pocket_wall_clearance_mm).toBeCloseTo(3, 1);
    expect(rec.start_centre_mm).toEqual([35, 45]);
    expect(rec.end_centre_mm).toEqual([85, 45]);
    expect(rec.start_form).toBe("spherical");
    expect(rec.end_form).toBe("spherical");
    expect(rec.radius_mm).toBeCloseTo(6, 3);
    expect(rec.width_mm).toBeCloseTo(12, 3);
    expect(rec.depth_mm).toBeCloseTo(6, 3);
    expect(rec.length_mm).toBeCloseTo(50, 3);
    expect(rec.tool_radius_mm).toBeCloseTo(6, 3);
    expect(dxfs.has(fl[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer === "POCKET_D3.00")).toBe(true);
    const flag = flagWith(man, "fluting_detected")!;
    expect(flag.toLowerCase()).toContain("pocket floor");
    expect(flag.toLowerCase()).toContain("wall");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "POCKET INNER WIRE")).toBeUndefined();
    expect(flagWith(man, "fluting_not_flown")).toBeUndefined();
    expect(flagWith(man, "fluting_ambiguous")).toBeUndefined();
  }, 60_000);

  test("shallow + two pocket-floor flutes: measured, each named own layer", async () => {
    const sh = await classify("shallow", FLY);
    expect(flLayers(sh.man).length).toBe(1);
    const rec = flLayers(sh.man)[0]!.est.fluting;
    expect(rec.edge).toBe("pocket_floor");
    expect(rec.depth_mm).toBeCloseTo(4, 3);
    expect(rec.width_mm).toBeCloseTo(11.314, 2);
    const two = await classify("two", FLY);
    expect(flLayers(two.man).length).toBe(2);
    expect(new Set(flLayers(two.man).map((l) => l.layer)).size).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("fluting_detected")).length,
    ).toBe(2);
  }, 120_000);

  test("crib core-box flies pocket-floor channel; ball-nose never substituted", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "CB12.00", kind: "core-box", dia_mm: 12,
          native_label: "12.00 mm",
        },
      ],
    });
    const { man } = await classify(
      "top", { fluting: { fly: true } }, crib as Obj);
    expect(flLayers(man).length).toBe(1);
    expect(flagWith(man, "fluting_detected")).toContain("crib");
    const ballOnly = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "BN12.00", kind: "ball-nose", dia_mm: 12,
          native_label: "12.00 mm",
        },
      ],
    });
    const no = await classify(
      "top", { fluting: { fly: true } }, ballOnly as Obj);
    expect(flLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "fluting_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/core-box|tool|crib/);
  }, 120_000);

  test("opt-in bottom pocket floor: SIDE_B_POCKET measured, host bottom pocket stands, artifacts consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const fl = flLayers(man);
    expect(fl.length).toBe(1);
    expect(fl[0]!.layer).toContain("FLUTING_SIDE_B_POCKET");
    expect(fl[0]!.start_depth).toBeCloseTo(3, 3);
    expect(fl[0]!.cut_depth).toBeCloseTo(6, 3);
    const rec = fl[0]!.est.fluting;
    expect(rec.edge).toBe("bottom_pocket_floor");
    expect(rec.opening_z_mm).toBeCloseTo(3, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(3, 3);
    expect(rec.pocket_wall_clearance_mm).toBeCloseTo(3, 1);
    expect(rec.depth_mm).toBeCloseTo(6, 3);
    expect(rec.start_centre_mm).toEqual([35, 45]);
    expect(rec.end_centre_mm).toEqual([85, 45]);
    const bf = (man.bottom_features ?? []) as Obj[];
    expect(bf.filter((f) => f.type === "pocket").map((f) => f.depth_mm))
      .toEqual([3]);
    const flag = flagWith(man, "fluting_detected")!;
    expect(flag.toLowerCase()).toContain("bottom pocket floor");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "fluting_not_flown")).toBeUndefined();
    expect(flagWith(man, "fluting_ambiguous")).toBeUndefined();
  }, 60_000);

  test("hostile classify: no tool/radius mismatch/deeper/flat/merged/wall/neighbour named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { fluting: { fly: true } }, /tool|crib|core-box/],
      ["top", { fluting: { fly: true, radius_mm: 5 } }, /radius|mismatch|small/],
      ["top", { fluting: { fly: true, radius_mm: 7 } }, /radius|mismatch|large|wide/],
      ["deep", FLY, /deeper|radius|undercut|lip/],
      ["flatEnd", FLY, /flat|closed|end|entry/],
      ["merged", FLY, /merged|land|neighbour/],
      ["wallClose", FLY, /pocket wall|clearance/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["bottom", { fluting: { fly: true } }, /tool|crib|core-box/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(flLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("fluting_not_flown") || f.includes("fluting_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `fluting_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router|enlarge/,
      );
      expect(flag!.toLowerCase()).toContain("pocket");
    }
  }, 600_000);

  test("top/bottom fluting + plain pocket controls unchanged opt-in, never double-flown", async () => {
    const top = await classify("topFlute", FLY);
    expect(flLayers(top.man).length).toBe(1);
    expect(flLayers(top.man)[0]!.layer).toContain("FLUTING_R");
    expect(flLayers(top.man)[0]!.est.fluting.edge).toBeUndefined();
    const bot = await classify("bottomFlute", FLY);
    expect(flLayers(bot.man).length).toBe(1);
    expect(flLayers(bot.man)[0]!.layer).toContain("FLUTING_SIDE_B_R");
    expect(flLayers(bot.man)[0]!.est.fluting.edge).toBe("bottom");
    const plain = await classify("plainPocket", FLY);
    expect(flLayers(plain.man)).toEqual([]);
    expect(plain.man.flags.some((f) => f.includes("fluting"))).toBe(false);
    const both = await classify("top", {
      ...FLY,
      dovetail: {
        fly: true, cutter_dia_mm: 16, angle_deg: 20.56,
        cutter_height_mm: 9,
      },
      engraving: { fly: true, ball_dia_mm: 12 },
      roundover: { fly: true, ball_dia_mm: 12 },
    });
    expect(flLayers(both.man).length).toBe(1);
    expect(
      both.man.layers.filter((l) =>
        l.operation === "dovetail" || l.operation === "engraving" ||
        l.operation === "roundover"),
    ).toEqual([]);
  }, 300_000);
});

describe("pocket-floor fluting e2e", () => {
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

  test("top: host pocket < fluting centreline pass < profile, gcode+sim clean channel preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planFl = chosen(job).layers.find((l: Obj) => l.operation === "fluting");
    expect(planFl).toBeDefined();
    expect(planFl.kind).toBe("core-box");
    expect(planFl.note.toLowerCase()).toContain("fluting");
    expect(planFl.note.toLowerCase()).toContain("pocket");
    const ops = job.toolpaths.operations as Obj[];
    const hostIdx = ops.findIndex((o) => o.layer.includes("POCKET_D3"));
    const flIdx = ops.findIndex((o) => o.operation === "fluting");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(hostIdx).toBeGreaterThanOrEqual(0);
    expect(flIdx).toBeGreaterThan(hostIdx);
    expect(profIdx).toBeGreaterThan(flIdx);
    const moves = ops[flIdx]!.moves as Obj[];
    const feeds = moves.filter((m) => m.t === "feed");
    // Plunge at start centre to channel floor Z7
    // (16 - pocket 3 - channel 6), traverse to end.
    expect(feeds.some((m) =>
      Math.abs(m.x - 35) < 0.01 && Math.abs(m.y - 45) < 0.01 &&
      Math.abs(m.z - 7) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 85) < 0.01 && Math.abs(m.y - 45) < 0.01 &&
      Math.abs(m.z - 7) < 0.01)).toBe(true);
    expect(ops[flIdx]!.notes.join(" ").toLowerCase()).toContain("channel");
    expect(ops[flIdx]!.notes.join(" ").toLowerCase()).toContain("pocket");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `pocket-floor fluting top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "fluting")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("fluting"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B host pocket < fluting < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "300x180x16",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planFl = chosen(job).layers.find((l: Obj) => l.operation === "fluting");
    expect(planFl).toBeDefined();
    expect(planFl.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const hostIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET_D3"));
    const flIdx = ops.findIndex((o) => o.operation === "fluting");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planFl.layer.split("__")[0]),
    );
    expect(hostIdx).toBeGreaterThanOrEqual(0);
    expect(flIdx).toBeGreaterThan(hostIdx);
    expect(ops[flIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(flIdx);
    expect(job.flags.some((f: string) => f.includes("fluting_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `pocket-floor fluting bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom pocket-floor flute stripped + named, no fluting cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("fluting_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "fluting")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "fluting")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + channel-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const channelCut = JSON.parse(pristine) as Obj;
    for (const o of channelCut.toolpaths.operations) {
      if (o.operation !== "fluting") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 10) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(channelCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { pocket_depth_mm: 0 },
      { pocket_wall_clearance_mm: 0.5 },
      { opening_z_mm: "pocket" },
      { edge: "bottom" },
      { radius_mm: 7 },
      { depth_mm: 9 },
      { tool_radius_mm: 5 },
      { end_form: "open" },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "fluting")
          .est.fluting,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/fluting/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("fluting");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in channel band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const fl = job.layers.find((l: Obj) => l.operation === "fluting");
    expect(fl).toBeDefined();
    const [cx, cy] = fl.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx + 25, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/fluting.*clamp|clamp.*fluting/i);
  }, 300_000);
});
