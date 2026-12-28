// v428tonguegrooveedge — modeled tongue-and-groove
// edge joint flown/measured opt-in (Round 40 refill).
//
// Verify-first on base v4 1b959a48 (probe,
// TMPDIR=tmp-scratch, node_modules copied sibling
// never bun install; raw-kernel plate 120x70x18,
// south tongue protrusion 8 (y0..8) thickness 6
// (z7..13, centre 10, top cheek 5 bottom cheek 7),
// north groove depth 8.5 (y61.5..70) width 6.4
// (z6.8..13.2, centre 10, top lip 4.8 bottom lip
// 6.8); mating clearance width 0.40 (0.20/side),
// depth clearance 0.50, centre mismatch 0):
// - top: POCKET_D11.20 bbox [0,61.5,120,70] (groove
//   read as a pocket to floor z6.8 — clearing it
//   destroys the top lip and the channel walls) +
//   POCKET_D5.00 bbox [0,0,120,8] (tongue top cheek
//   only) + PROFILE_THRU + POCKET NOT FROM TOP
//   second-side tongue bottom cheek footprint
//   120x8 floor Z7 + POCKET NOT FROM TOP UNDERCUT
//   CEILING groove footprint 120x8.5 ceiling Z13.2
//   "no toolpath in either setup; post-process /
//   manual". No tongue/groove named, span/width/
//   thickness/depth/cheeks/lips/centre/mating
//   clearance unmeasured — boards cannot be proven
//   to mate.
// - bottom (mirrored centre 8): POCKET_D13.20 +
//   POCKET_D7.00 + PROFILE_THRU + same two
//   NOT-FROM-TOP flags (floor Z5 / ceiling Z11.2).
// - partial x30..90: same pockets at [30,..,90,..]
//   + PROFILE_THRU + both flags.
// - ownership/distinctness: scotia+cove+bead
//   opt-ins recorded bits do NOT claim it (census
//   unchanged — planar stepped joint, no cylinders);
//   rebate/step control is POCKET_D5.00+PROFILE+
//   outline-differs, plain is PROFILE only. Distinct
//   joinery form, never double-flown.
// - tonguegroove config key: unknown-key refusal.
//
// Slice shape (M2): opt-in ONLY (config
// tonguegroove.fly=true, default off byte-identical).
// Classifier measures each modeled tongue/groove
// edge from solid planar faces (span/terminations,
// protrusion/depth, tongue thickness/groove width,
// cheek/lip thicknesses, centre offset from tip
// plane, face top/bottom — never assumed), pairs
// tongue+groove on the same part/face and measures
// mating clearance (width clearance, depth
// clearance, centre mismatch; interference /
// bottoming / centre mismatch beyond clearance
// refused by name), flies ONE contour pass per edge
// before profile only with recorded config/crib
// tonguegroove bit set whose tongue thickness /
// groove width / protrusion / depth / profile
// height match the measured joint and dia/2-width
// bearing positive; tool data never invented,
// scotia/cove/bead/astragal/thumbnail/ovolo/ogee/
// roundover/core-box/ball never silently
// substituted. Pocket/bottom-feature/post artifacts
// consumed, profile wall outline, tongue/groove
// surfaces preserved, each edge named with measured
// clearance. Bottom joint side-B only in ready flip
// mirrored; no-flip strip+name never side A. No
// tool/mismatch/partial/adjacent/neighbour/
// clamp-tab-registration/hostile: tonguegroove_
// not_flown/ambiguous binding reason+remedy census
// stands; plain/step/rebate/scotia/cove ownership
// unchanged never double-flown. Sim declares exactly
// validated joint volume (tongue cheeks / groove
// channel) from measured record; hostile fails by
// name; undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/tonguegroove_edge.test.ts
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
  root = mkdtempSync(join(SCRATCH, "tonguegrooveedge-"));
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
  // South tongue (span xa..xb): cheeks cut above
  // z13 / below z7 over y-1..8, tongue y0..8 z7..13.
  const tongueSouth = (p: ShapeHandle, xa = -1, xb = 121) =>
    cut(cut(p, box(xa, -1, 13, xb, 8, 19)), box(xa, -1, -1, xb, 8, 7));
  // North groove: channel y61.5..71 z6.8..13.2.
  const grooveNorth = (p: ShapeHandle, xa = -1, xb = 121,
    zlo = 6.8, zhi = 13.2) =>
    cut(p, box(xa, 61.5, zlo, xb, 71, zhi));
  const topJoint = (xa = -1, xb = 121) =>
    grooveNorth(tongueSouth(plate(), xa, xb), xa, xb);
  // Bottom joint mirrored (centre 8): tongue
  // z5..11, groove z4.8..11.2.
  const bottomJoint = (): ShapeHandle => {
    let p = plate();
    p = cut(p, box(-1, -1, 11, 121, 8, 19));
    p = cut(p, box(-1, -1, -1, 121, 8, 5));
    p = cut(p, box(-1, 61.5, 4.8, 121, 71, 11.2));
    return p;
  };
  const tongueWest = (p: ShapeHandle) =>
    cut(cut(p, box(-1, -1, 13, 8, 71, 19)), box(-1, -1, -1, 8, 71, 7));
  // Scotia control (three concave cylinders).
  const scotiaTop = (): ShapeHandle => {
    const P = (y: number, z: number) => ({ x: -1, y, z });
    const edges = [
      raw.makeLineEdge(P(0, 9), P(2, 9)),
      raw.makeArcEdge(P(2, 9), P(3.41421356, 9.58578644), P(4, 11)),
      raw.makeArcEdge(P(4, 11), P(8.24264069, 12.75735931), P(10, 17)),
      raw.makeArcEdge(P(10, 17), P(12.12132034, 17.87867966), P(13, 20)),
      raw.makeLineEdge(P(13, 20), P(13, 21)),
      raw.makeLineEdge(P(13, 21), P(-1, 21)),
      raw.makeLineEdge(P(-1, 21), P(-1, 9)),
      raw.makeLineEdge(P(-1, 9), P(0, 9)),
    ];
    return cut(box(0, 0, 0, 120, 70, 20), raw.extrude(
      raw.makeFace(raw.makeWire(edges)), 122, 0, 0));
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => topJoint(),
    partial: () => topJoint(30, 90),
    bottom: () => bottomJoint(),
    tongueOnly: () => tongueSouth(plate()),
    grooveOnly: () => grooveNorth(plate()),
    west: () => tongueWest(plate()),
    adjacent: () => tongueWest(tongueSouth(plate())),
    neighbourHole: () => cut(topJoint(), cylZ(60, 12, -1, 3, 22)),
    // Groove width 5.8 < tongue thickness 6:
    // interference, boards cannot mate.
    interference: () => grooveNorth(tongueSouth(plate()), -1, 121, 7.1, 12.9),
    // Groove centre 10.5 vs tongue centre 10:
    // mismatch 0.5 > clearance/2 0.2.
    centreMismatch: () => grooveNorth(tongueSouth(plate()), -1, 121, 7.3, 13.7),
    bottomSheetPart: () => cut(
      bottomJoint(), box(85, 30, -1, 110, 55, 4)),
    rebate: () => cut(plate(), box(-1, -1, 13, 121, 8, 19)),
    scotia: () => scotiaTop(),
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
  man.layers.filter((l) => l.operation === "tonguegroove") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const BIT = {
  dia_mm: 38.1, profile_height_mm: 18,
  tongue_thickness_mm: 6, groove_width_mm: 6.4,
  tongue_protrusion_mm: 8, groove_depth_mm: 8.5,
};
const FLY = { tonguegroove: { fly: true, ...BIT } };

describe("tonguegroove edge detection (v428tonguegrooveedge)", () => {
  test("config: tonguegroove.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { tonguegroove: FLY.tonguegroove }, "test") as Obj;
    expect(ok.tonguegroove.fly).toBe(true);
    expect(() =>
      validatePreferences({ tonguegroove: { fly: "yes" } }, "test"),
    ).toThrow(/tonguegroove/);
    expect(() =>
      validatePreferences(
        { tonguegroove: { fly: true, dia_mm: -38.1 } }, "test"),
    ).toThrow(/tonguegroove/);
    expect(() =>
      validatePreferences(
        { tonguegroove: { fly: true, dia_mm: 38.1 } }, "test"),
    ).toThrow(/tonguegroove/);
    expect(() =>
      validatePreferences(
        { tonguegroove: { fly: true, ball_dia_mm: 12 } }, "test"),
    ).toThrow(/tonguegroove/);
  });

  test("default off: base census byte-identical, tongue/groove unnamed pocket+manual work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D11.20", "POCKET_D5.00", "PROFILE_THRU",
    ]);
    expect(asLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("tonguegroove"))).toBe(false);
    expect(flagWith(man, "UNDERCUT CEILING")).toBeDefined();
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D13.20", "POCKET_D7.00", "PROFILE_THRU",
    ]);
    expect(asLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("tonguegroove"))).toBe(false);
  }, 120_000);

  test("opt-in + config bit set: tongue+groove measured with mating clearance, artifacts consumed, profile wall outline", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const tongue = th.find((l) => l.est.tonguegroove.joint === "tongue")!;
    const groove = th.find((l) => l.est.tonguegroove.joint === "groove")!;
    expect(tongue.layer).toContain("TONGUE");
    expect(groove.layer).toContain("GROOVE");
    const tr = tongue.est.tonguegroove;
    expect(tr.start_mm).toEqual([0, 0]);
    expect(tr.end_mm).toEqual([120, 0]);
    expect(tr.termination).toEqual(["corner", "corner"]);
    expect(tr.width_mm).toBeCloseTo(8, 3);
    expect(tr.height_mm).toBeCloseTo(18, 3);
    expect(tr.band_thickness_mm).toBeCloseTo(6, 3);
    expect(tr.centre_offset_mm).toBeCloseTo(10, 3);
    expect(tr.face_cheek_mm).toBeCloseTo(5, 3);
    expect(tr.tip_cheek_mm).toBeCloseTo(7, 3);
    expect(tr.span_length_mm).toBeCloseTo(120, 3);
    expect(tr.tool.dia_mm).toBeCloseTo(38.1, 3);
    expect(tr.edge).toBeUndefined();
    expect(tr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(tr.mating.depth_clearance_mm).toBeCloseTo(0.5, 3);
    expect(tr.mating.centre_mismatch_mm).toBeCloseTo(0, 3);
    const gr = groove.est.tonguegroove;
    expect(gr.width_mm).toBeCloseTo(8.5, 3);
    expect(gr.band_thickness_mm).toBeCloseTo(6.4, 3);
    expect(gr.centre_offset_mm).toBeCloseTo(10, 3);
    expect(gr.face_cheek_mm).toBeCloseTo(4.8, 3);
    expect(gr.tip_cheek_mm).toBeCloseTo(6.8, 3);
    expect(gr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(dxfs.has(tongue.layer)).toBe(true);
    expect(dxfs.has(groove.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer.startsWith("POCKET"))).toBe(false);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const flags = man.flags.filter((f) => f.includes("tonguegroove_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("tongue");
    expect(flags.join(" ").toLowerCase()).toContain("groove");
    expect(flags.join(" ").toLowerCase()).toContain("clearance");
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
    expect(flagWith(man, "tonguegroove_not_flown")).toBeUndefined();
  }, 60_000);

  test("tongue-only + groove-only + west tongue: each measured, own named layer, clearance unmeasured named", async () => {
    const t = await classify("tongueOnly", FLY);
    expect(asLayers(t.man).length).toBe(1);
    expect(asLayers(t.man)[0]!.est.tonguegroove.joint).toBe("tongue");
    expect(asLayers(t.man)[0]!.est.tonguegroove.mating).toBeUndefined();
    expect(flagWith(t.man, "tonguegroove_detected")!.toLowerCase())
      .toContain("clearance");
    const g = await classify("grooveOnly", FLY);
    expect(asLayers(g.man).length).toBe(1);
    expect(asLayers(g.man)[0]!.est.tonguegroove.joint).toBe("groove");
    const west = await classify("west", FLY);
    expect(asLayers(west.man).length).toBe(1);
    const rec = asLayers(west.man)[0]!.est.tonguegroove;
    expect(rec.span_length_mm).toBeCloseTo(70, 3);
    expect(rec.width_mm).toBeCloseTo(8, 3);
  }, 120_000);

  test("crib tonguegroove bit set flies without config tool data; scotia/cove/bead/core-box bits never substituted", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "TG38.10W8.50H18.00", kind: "tonguegroove", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 8.5, profile_height_mm: 18,
          tongue_thickness_mm: 6, groove_width_mm: 6.4,
          tongue_protrusion_mm: 8, groove_depth_mm: 8.5,
        },
      ],
    });
    const { man } = await classify(
      "top", { tonguegroove: { fly: true } }, crib as Obj);
    expect(asLayers(man).length).toBe(2);
    expect(flagWith(man, "tonguegroove_detected")).toContain("crib");
    const wrongBits = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "SC38.10W8.50H18.00", kind: "scotia", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 8.5, profile_height_mm: 18,
          scoop_radius_mm: 6, top_fillet_radius_mm: 3,
          bottom_fillet_radius_mm: 2,
        },
        {
          id: "CV38.10W8.50H18.00", kind: "cove", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 8.5, profile_height_mm: 18,
          radius_mm: 6,
        },
        {
          id: "BD38.10W8.50H18.00", kind: "bead", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 8.5, profile_height_mm: 18,
          bead_radius_mm: 6, quirk_radius_mm: 3,
        },
        {
          id: "CB16.00", kind: "core-box", dia_mm: 16,
          native_label: "16 mm",
        },
      ],
    });
    const no = await classify(
      "top", { tonguegroove: { fly: true } }, wrongBits as Obj);
    expect(asLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "tonguegroove_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/tonguegroove bit|tool|crib/);
  }, 120_000);

  test("bottom joint: SIDE_B tongue+groove measured, artifacts consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    expect(th.every((l) => l.layer.includes("SIDE_B"))).toBe(true);
    expect(th.every((l) => l.est.tonguegroove.edge === "bottom")).toBe(true);
    const tongue = th.find((l) => l.est.tonguegroove.joint === "tongue")!;
    expect(tongue.est.tonguegroove.width_mm).toBeCloseTo(8, 3);
    expect(tongue.est.tonguegroove.centre_offset_mm).toBeCloseTo(10, 3);
    expect(tongue.est.tonguegroove.mating.clearance_mm).toBeCloseTo(0.4, 3);
    const flags = man.flags.filter((f) => f.includes("tonguegroove_detected"));
    expect(flags.join(" ").toLowerCase()).toContain("bottom");
    expect(flags.join(" ").toLowerCase()).toContain("side-b");
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
  }, 60_000);

  test("hostile classify: no tool/mismatch/bearing/partial/adjacent/neighbour/interference/centre named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { tonguegroove: { fly: true } }, /tool|crib|tonguegroove bit/],
      ["top", { tonguegroove: { fly: true, ...BIT, tongue_thickness_mm: 5 } }, /tongue thickness|mismatch/],
      ["top", { tonguegroove: { fly: true, ...BIT, groove_width_mm: 7 } }, /groove width|mismatch/],
      ["top", { tonguegroove: { fly: true, ...BIT, tongue_protrusion_mm: 7 } }, /protrusion|mismatch/],
      ["top", { tonguegroove: { fly: true, ...BIT, groove_depth_mm: 7.5 } }, /groove depth|mismatch/],
      ["top", { tonguegroove: { fly: true, ...BIT, profile_height_mm: 17 } }, /height|mismatch/],
      ["top", { tonguegroove: { fly: true, ...BIT, dia_mm: 16 } }, /dia|bearing|width/],
      ["partial", FLY, /partial|step|termination|span/],
      // adjacent corner pair flies since
      // v428tonguegroovecorner (tonguegroove_corner.test.ts)
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["interference", { tonguegroove: { fly: true, ...BIT, groove_width_mm: 5.8 } }, /interference|clearance|mate|mating/],
      ["centreMismatch", FLY, /centre|mismatch|clearance|mate|mating/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(asLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("tonguegroove_not_flown") ||
        f.includes("tonguegroove_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `tonguegroove_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("rebate/scotia/plain controls unchanged opt-in, no tonguegroove flag; both-opt-ins never double-fly", async () => {
    for (const name of ["rebate", "scotia", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(asLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("tonguegroove"))).toBe(false);
    }
    const both = await classify("top", {
      ...FLY,
      scotia: {
        fly: true, dia_mm: 38.1, profile_width_mm: 8.5,
        profile_height_mm: 18, scoop_radius_mm: 6,
        top_fillet_radius_mm: 3, bottom_fillet_radius_mm: 2,
      },
      cove: {
        fly: true, dia_mm: 38.1, profile_width_mm: 8.5,
        profile_height_mm: 18, radius_mm: 6,
      },
      bead: {
        fly: true, dia_mm: 38.1, profile_width_mm: 8.5,
        profile_height_mm: 18, bead_radius_mm: 6,
        quirk_radius_mm: 3,
      },
    });
    expect(asLayers(both.man).length).toBe(2);
    expect(
      both.man.layers.filter(
        (l) => l.operation === "scotia" || l.operation === "cove" ||
          l.operation === "bead"),
    ).toEqual([]);
  }, 300_000);
});

describe("tonguegroove edge e2e", () => {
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

  test("top sheet: tongue+groove contour passes < profile, gcode+sim clean surfaces preserved clearance as modeled; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planTg = chosen(job).layers.filter(
      (l: Obj) => l.operation === "tonguegroove");
    expect(planTg.length).toBe(2);
    expect(planTg.every((l: Obj) => l.kind === "tonguegroove")).toBe(true);
    expect(planTg.map((l: Obj) => l.note.toLowerCase()).join(" "))
      .toContain("clearance");
    const ops = job.toolpaths.operations as Obj[];
    const tgIdx = ops.map((o, i) => o.operation === "tonguegroove" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(tgIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...tgIdx));
    for (const i of tgIdx) {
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
      `tonguegroove top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "tonguegroove"))
      .toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("tonguegroove")))
      .toBe(false);
  }, 300_000);

  test("bottom sheet: side-B tongue+groove < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planTg = chosen(job).layers.filter(
      (l: Obj) => l.operation === "tonguegroove");
    if (planTg.length !== 2) {
      console.log("tonguegroove bottom flags: " + job.flags.filter(
        (f: string) => /tonguegroove|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planTg.length).toBe(2);
    expect(planTg.every((l: Obj) => l.side === "B")).toBe(true);
    const ops = job.toolpaths.operations as Obj[];
    const tgIdx = ops.map((o, i) => o.operation === "tonguegroove" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planTg[0].layer.split("__")[0]),
    );
    expect(tgIdx.length).toBe(2);
    expect(tgIdx.every((i) => ops[i]!.side === "B")).toBe(true);
    expect(profIdx).toBeGreaterThan(Math.max(...tgIdx));
    expect(job.flags.some((f: string) => f.includes("tonguegroove_not_flown")))
      .toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `tonguegroove bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom tongue+groove stripped + named, no tonguegroove cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("tonguegroove_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "tonguegroove"))
      .toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "tonguegroove")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + cheek/channel-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "tonguegroove") continue;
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
      { width_mm: 7 },
      { height_mm: 17 },
      { band_thickness_mm: 5 },
      { centre_offset_mm: 12 },
      { face_cheek_mm: 7 },
      { tip_cheek_mm: 7 },
      { span_length_mm: 60 },
      { mating: { clearance_mm: 2, depth_clearance_mm: 0.5, centre_mismatch_mm: 0 } },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "tonguegroove")
          .est.tonguegroove,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/tonguegroove/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("tonguegroove");
    }
    const hostileTool = JSON.parse(pristine) as Obj;
    hostileTool.layers.find((l: Obj) => l.operation === "tonguegroove")
      .est.tonguegroove.tool.groove_width_mm = 7;
    writeFileSync(jobPath, JSON.stringify(hostileTool));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/tonguegroove/);
    const simTool = simVerifyEnvelope(out) as Obj;
    expect(simTool.ok).toBe(false);
    expect(JSON.stringify(simTool)).toContain("tonguegroove");
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in tonguegroove band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const th = job.layers.find((l: Obj) => l.operation === "tonguegroove");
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
      .rejects.toThrow(/tonguegroove.*clamp|clamp.*tonguegroove/i);
  }, 300_000);
});
