// v428foldvgroove — modeled fold/miter-fold V-groove
// flown opt-in (Round 50 refill).
//
// Verify-first on base v4 6f1cd7ec (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling, never bun
// install; panel 180x120x18, straight V groove along X
// at y=60 open both profile edges, opening width 30,
// depth 15, included angle 90, apex z3, hinge skin 3):
// - top: PROFILE_THRU only + two POST-PROCESS chamfer
//   entries (47 deg, 15.00 mm tall); no fold layer/flag,
//   groove angle/depth/apex/skin unmeasured.
// - bottom: PROFILE_THRU only + two POST-PROCESS
//   chamfer entries; no side-B fold groove named.
// - engraving.fly with a 90 deg V-bit does not claim
//   it (engraving bound depth<=4/width<=8 — a deep
//   straight V leaving a measured hinge skin is fold
//   territory, distinct from decorative V-carve /
//   engraving and from the concave fluting channel).
// - foldvgroove config key: unknown/ignored on base.
//
// Slice shape (M2): opt-in ONLY (config
// foldvgroove.fly=true, default off byte-identical).
// The classifier measures the paired slanted walls
// from the solid (apex line span/endpoints, opening
// width, depth, included angle, panel thickness,
// remaining hinge skin, face, never assumed) and flies
// only with a recorded config/crib V-bit whose angle
// matches the included angle and whose dia reaches the
// opening width (tool data never invented, no silent
// substitution): apex-line stepdown traverses before
// profile, census artifacts consumed, wall/skin
// surfaces preserved, each groove named. Recorded
// fold_angle_deg measures fold clearance
// (fold angle - included angle; interference refused),
// else fold clearance named unmeasured. Bottom groove
// flies side-B only in a ready flip, mirrored; no-flip
// strip+name, never side A. No tool / angle mismatch /
// dia too small / stopped or flat-floor partial /
// skin too thin or too thick to fold / asymmetric
// walls / merged grooves / neighbour-edge clearance /
// clamp collision / hostile record:
// foldvgroove_not_flown / foldvgroove_ambiguous named
// with binding reason+remedy, census stands, never
// guessed; plain V engraving/fluting/dado/chamfer
// controls unchanged, never double-flown. Sim declares
// exactly the validated V volume from the measured
// record; hostile record fails by name in
// generator+sim; undeclared overcut still gouge/oopsie.
//
// E2E LEGS: top sheet foldvgroove traverses < profile,
// gcode verified, sim ok gouge 0 failed_probes 0 walls/
// skin preserved; bottom sheet side-B foldvgroove <
// side-B profile both setups; flag-off byte-identical;
// no-flip bottom stripped+named; hostile
// record/moves/clamp refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/fold_vgroove.test.ts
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
  root = mkdtempSync(join(SCRATCH, "foldvgroove-"));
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
  const panel = () => box(0, 0, 0, 160, 110, 18);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  // V-groove cutter along X: triangular prism, apex at
  // (cy, opening face - depth) for top (mirrored bottom).
  interface VSpec {
    edge?: "top" | "bottom"; cy?: number; depth?: number;
    half?: number; x0?: number; x1?: number;
    floorHalf?: number; halfL?: number; halfR?: number;
  }
  const vCutX = (s: VSpec = {}): ShapeHandle => {
    const edge = s.edge ?? "top";
    const cy = s.cy ?? 55;
    const depth = s.depth ?? 15;
    const halfL = s.halfL ?? s.half ?? 15;
    const halfR = s.halfR ?? s.half ?? 15;
    const fh = s.floorHalf ?? 0;
    const x0 = s.x0 ?? -5, x1 = s.x1 ?? 165;
    const zFace = edge === "top" ? 19 : -1;
    const zApex = edge === "top" ? 18 - depth : depth;
    // Extend the walls 1 mm past the opening face along
    // their slope, so the opening at the face measures
    // exactly halfL/halfR (a vertical extension would
    // steepen the wall and narrow the opening).
    const extL = fh > 0
      ? halfL + (halfL - fh) / depth
      : halfL * (depth + 1) / depth;
    const extR = fh > 0
      ? halfR + (halfR - fh) / depth
      : halfR * (depth + 1) / depth;
    const pts = fh > 0
      ? [
          { x: x0, y: cy - extL, z: zFace },
          { x: x0, y: cy + extR, z: zFace },
          { x: x0, y: cy + fh, z: zApex },
          { x: x0, y: cy - fh, z: zApex },
        ]
      : [
          { x: x0, y: cy - extL, z: zFace },
          { x: x0, y: cy + extR, z: zFace },
          { x: x0, y: cy, z: zApex },
        ];
    const face = raw.makeFace(raw.makeWire(
      pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % pts.length])),
    ));
    return raw.extrude(face, x1 - x0, 0, 0);
  };
  const vCutY = (): ShapeHandle => {
    const pts = [
      { x: 64, y: -5, z: 19 }, { x: 96, y: -5, z: 19 },
      { x: 80, y: -5, z: 3 },
    ];
    const face = raw.makeFace(raw.makeWire(
      pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % 3])),
    ));
    return raw.extrude(face, 0, 120, 0);
  };
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? panel();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll([vCutX()]),
    bottom: () => cutAll([vCutX({ edge: "bottom" })]),
    vertical: () => cutAll([vCutY()]),
    two: () => cutAll([vCutX({ cy: 32 }), vCutX({ cy: 78 })]),
    angle60: () => cutAll([vCutX({ half: 15 * Math.tan(Math.PI / 6) })]),
    stopped: () => cutAll([vCutX({ x0: 25, x1: 135 })]),
    flatFloor: () => cutAll([vCutX({ half: 18, floorHalf: 3 })]),
    skinThin: () => cutAll([vCutX({ depth: 17.7, half: 17.7 })]),
    skinThick: () => cutAll([vCutX({ depth: 9, half: 9 })]),
    asymmetric: () => cutAll([vCutX({
      halfL: 15 * Math.tan(Math.PI / 6), halfR: 15,
    })]),
    merged: () => cutAll([vCutX({ cy: 43 }), vCutX({ cy: 67 })]),
    neighbourHole: () => cutAll([vCutX(), cylZ(80, 74, -1, 3, 20)]),
    edgeClose: () => cutAll([vCutX({ cy: 16 })]),
    // Controls: shallow V engraving / fluting channel /
    // dado groove / top-edge chamfer / plain pocket.
    shallowV: () => cutAll([vCutX({ depth: 2, half: 2, x0: 25, x1: 135 })]),
    fluting: () => {
      const cylX = raw.translate(
        raw.rotate(raw.makeCylinder(6, 70),
          { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } },
          Math.PI / 2),
        45, 55, 18);
      const sph = (x: number) =>
        raw.translate(raw.makeSphere(6), x, 55, 18);
      return cutAll([cylX, sph(45), sph(115)]);
    },
    dado: () => cutAll([box(-1, 49, 12, 161, 61, 19)]),
    chamfer: () => {
      const pts = [
        { x: -1, y: 104, z: 19 }, { x: -1, y: 111, z: 19 },
        { x: -1, y: 111, z: 12 },
      ];
      const face = raw.makeFace(raw.makeWire(
        pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % 3])),
      ));
      return cutAll([raw.extrude(face, 162, 0, 0)]);
    },
    plainPocket: () => cutAll([box(50, 40, 12, 110, 70, 19)]),
    plain: () => box(0, 0, 0, 50, 40, 18),
    // Bottom groove + bottom pocket (flown side-B work
    // whose flip exposes the bottom face — a bottom
    // fold groove flies only in a ready flip, it does
    // not originate one alone).
    bottomSheetPart: () => cutAll([
      vCutX({ edge: "bottom" }), box(120, 8, -1, 145, 24, 4),
    ]),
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
  for (const [sheet, part] of [
    ["sheetBottom", "bottomSheetPart"],
    ["sheetTop", "top"],
  ] as const) {
    const main = load(steps.get(part)!);
    const plain = load(steps.get("plain")!);
    const step = join(root, `${sheet}.step`);
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound([
      main, kernel.translate(plain, 180, 10, 0),
    ])));
    steps.set(sheet, step);
  }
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

const fvLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "foldvgroove") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  foldvgroove: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 32 },
};

describe("fold V-groove detection (v428foldvgroove)", () => {
  test("config: foldvgroove.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { foldvgroove: FLY.foldvgroove }, "test") as Obj;
    expect(ok.foldvgroove.fly).toBe(true);
    expect(() =>
      validatePreferences({ foldvgroove: { fly: "yes" } }, "test"),
    ).toThrow(/foldvgroove/);
    expect(() =>
      validatePreferences(
        { foldvgroove: { fly: true, vbit_angle_deg: 90 } }, "test"),
    ).toThrow(/foldvgroove/);
    expect(() =>
      validatePreferences(
        { foldvgroove: { fly: true, ball_dia_mm: 12 } }, "test"),
    ).toThrow(/foldvgroove/);
    expect(() =>
      validatePreferences(
        { foldvgroove: { fly: true, fold_angle_deg: 200 } }, "test"),
    ).toThrow(/foldvgroove/);
  });

  test("default off: base census byte-identical, groove unnamed post work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(fvLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("foldvgroove"))).toBe(false);
    expect(flagWith(man, "POST-PROCESS")).toBeDefined();
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(fvLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("foldvgroove")))
      .toBe(false);
    expect(flagWith(bottom.man, "POST-PROCESS")).toBeDefined();
  }, 120_000);

  test("opt-in + config V-bit: FOLDVGROOVE measured span/width/depth/angle/skin, artifacts consumed, fold clearance unmeasured named", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const fv = fvLayers(man);
    expect(fv.length).toBe(1);
    expect(fv[0]!.layer).toContain("FOLDVGROOVE");
    expect(fv[0]!.centres).toEqual([[0, 55]]);
    const rec = fv[0]!.est.foldvgroove;
    expect(rec.start_mm).toEqual([0, 55]);
    expect(rec.end_mm).toEqual([160, 55]);
    expect(rec.start_form).toBe("open");
    expect(rec.end_form).toBe("open");
    expect(rec.span_mm).toBeCloseTo(160, 3);
    expect(rec.width_mm).toBeCloseTo(30, 3);
    expect(rec.depth_mm).toBeCloseTo(15, 3);
    expect(rec.included_angle_deg).toBeCloseTo(90, 2);
    expect(rec.thickness_mm).toBeCloseTo(18, 3);
    expect(rec.skin_mm).toBeCloseTo(3, 3);
    expect(rec.tool_angle_deg).toBeCloseTo(90, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(32, 3);
    expect(rec.fold_angle_deg).toBeUndefined();
    expect(rec.edge).toBeUndefined();
    expect(dxfs.has(fv[0]!.layer)).toBe(true);
    const flag = flagWith(man, "foldvgroove_detected")!;
    expect(flag.toLowerCase()).toContain("skin");
    expect(flag.toLowerCase()).toContain("v-bit");
    expect(flag.toLowerCase()).toContain("fold clearance unmeasured");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "foldvgroove_not_flown")).toBeUndefined();
  }, 60_000);

  test("vertical + two grooves + 60deg: measured, each named own layer; recorded fold angle measures clearance", async () => {
    const v = await classify("vertical", FLY);
    expect(fvLayers(v.man).length).toBe(1);
    expect(fvLayers(v.man)[0]!.est.foldvgroove.span_mm).toBeCloseTo(110, 3);
    expect(fvLayers(v.man)[0]!.est.foldvgroove.skin_mm).toBeCloseTo(3, 3);
    const two = await classify("two", FLY);
    expect(fvLayers(two.man).length).toBe(2);
    expect(new Set(fvLayers(two.man).map((l) => l.layer)).size).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("foldvgroove_detected"))
        .length,
    ).toBe(2);
    const a60 = await classify("angle60", {
      foldvgroove: {
        fly: true, vbit_angle_deg: 60, vbit_dia_mm: 20,
        fold_angle_deg: 75,
      },
    });
    expect(fvLayers(a60.man).length).toBe(1);
    const rec = fvLayers(a60.man)[0]!.est.foldvgroove;
    expect(rec.included_angle_deg).toBeCloseTo(60, 2);
    expect(rec.width_mm).toBeCloseTo(17.321, 2);
    expect(rec.fold_angle_deg).toBeCloseTo(75, 3);
    expect(rec.fold_clearance_deg).toBeCloseTo(15, 2);
    expect(flagWith(a60.man, "foldvgroove_detected")!.toLowerCase())
      .toContain("fold clearance");
  }, 120_000);

  test("crib V-bit flies without config tool data; ball-nose/endmill never substituted", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "VB90-32.00", kind: "v-bit", dia_mm: 32, angle_deg: 90,
          native_label: "32.00 mm",
        },
      ],
    });
    const { man } = await classify(
      "top", { foldvgroove: { fly: true } }, crib as Obj);
    expect(fvLayers(man).length).toBe(1);
    expect(flagWith(man, "foldvgroove_detected")).toContain("crib");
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
      "top", { foldvgroove: { fly: true } }, ballOnly as Obj);
    expect(fvLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "foldvgroove_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/v-bit|tool|crib/);
  }, 120_000);

  test("bottom groove: SIDE_B layer measured, artifacts consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const fv = fvLayers(man);
    expect(fv.length).toBe(1);
    expect(fv[0]!.layer).toContain("FOLDVGROOVE_SIDE_B");
    expect(fv[0]!.est.foldvgroove.edge).toBe("bottom");
    expect(fv[0]!.est.foldvgroove.depth_mm).toBeCloseTo(15, 3);
    expect(fv[0]!.est.foldvgroove.skin_mm).toBeCloseTo(3, 3);
    const flag = flagWith(man, "foldvgroove_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
  }, 60_000);

  test("hostile classify: no tool/angle mismatch/dia small/stopped/flat floor/skin thin+thick/asymmetric/merged/neighbour/edge/fold interference named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { foldvgroove: { fly: true } }, /tool|crib|v-bit/],
      ["top", {
        foldvgroove: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 32 },
      }, /angle|mismatch/],
      ["top", {
        foldvgroove: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 20 },
      }, /dia|width|small|reach/],
      ["stopped", FLY, /stopped|flat|end|open/],
      ["flatFloor", FLY, /flat|floor|apex|truncated/],
      ["skinThin", FLY, /skin|thin|through/],
      ["skinThick", FLY, /skin|thick|fold/],
      ["asymmetric", FLY, /asymmetric|wall|angle/],
      ["merged", FLY, /merged|land|neighbour/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["edgeClose", FLY, /edge|profile|clearance|land/],
      ["top", {
        foldvgroove: {
          fly: true, vbit_angle_deg: 90, vbit_dia_mm: 32,
          fold_angle_deg: 80,
        },
      }, /fold|interference|clearance/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(fvLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("foldvgroove_not_flown") ||
        f.includes("foldvgroove_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `foldvgroove_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("engraving/fluting/dado/chamfer/pocket controls unchanged opt-in, no fold flag; both-opt-ins never double-fly", async () => {
    for (const name of ["shallowV", "fluting", "dado", "chamfer", "plainPocket"]) {
      const { man } = await classify(name, FLY);
      expect(fvLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("foldvgroove"))).toBe(false);
    }
    const both = await classify("top", {
      ...FLY,
      engraving: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 32 },
      fluting: { fly: true, radius_mm: 15 },
      dado: { fly: true, dia_mm: 6.35 },
    });
    expect(fvLayers(both.man).length).toBe(1);
    expect(
      both.man.layers.filter((l) =>
        l.operation === "engraving" || l.operation === "fluting" ||
        l.operation === "dado"),
    ).toEqual([]);
    const eng = await classify("shallowV", {
      ...FLY,
      engraving: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 8 },
    });
    expect(fvLayers(eng.man)).toEqual([]);
    expect(
      eng.man.layers.filter((l) => l.operation === "engraving").length,
    ).toBe(1);
  }, 300_000);
});

describe("fold V-groove e2e", () => {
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

  test("top sheet: foldvgroove apex traverses < profile, gcode+sim clean walls/skin preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planFv = chosen(job).layers.find(
      (l: Obj) => l.operation === "foldvgroove");
    expect(planFv).toBeDefined();
    expect(planFv.kind).toBe("v-bit");
    expect(planFv.note.toLowerCase()).toContain("fold");
    expect(planFv.note.toLowerCase()).toContain("skin");
    const ops = job.toolpaths.operations as Obj[];
    const fvIdx = ops.findIndex((o) => o.operation === "foldvgroove");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(fvIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(fvIdx);
    const moves = ops[fvIdx]!.moves as Obj[];
    const feeds = moves.filter((m) => m.t === "feed");
    // Apex line y=55, final tip depth 15 below top
    // (part top z18 in part frame; sheet frame may
    // offset — assert relative: deepest feed reaches
    // both apex endpoints at the same z).
    const zMin = Math.min(...feeds.map((m) => m.z));
    expect(feeds.some((m) =>
      Math.abs(m.x - (job.layers.find(
        (l: Obj) => l.operation === "foldvgroove").centres[0][0])) < 0.01 &&
      Math.abs(m.z - zMin) < 0.01)).toBe(true);
    expect(feeds.filter((m) => Math.abs(m.z - zMin) < 0.01).length)
      .toBeGreaterThanOrEqual(2);
    expect(ops[fvIdx]!.notes.join(" ").toLowerCase()).toContain("skin");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `foldvgroove top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "foldvgroove"))
      .toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("foldvgroove")))
      .toBe(false);
  }, 300_000);

  test("bottom sheet: side-B foldvgroove < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "300x190x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planFv = chosen(job).layers.find(
      (l: Obj) => l.operation === "foldvgroove");
    expect(planFv).toBeDefined();
    expect(planFv.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const fvIdx = ops.findIndex((o) => o.operation === "foldvgroove");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planFv.layer.split("__")[0]),
    );
    expect(fvIdx).toBeGreaterThanOrEqual(0);
    expect(ops[fvIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(fvIdx);
    expect(job.flags.some((f: string) =>
      f.includes("foldvgroove_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `foldvgroove bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom groove stripped + named, no foldvgroove cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("foldvgroove_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "foldvgroove"))
      .toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "foldvgroove")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + groove-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const grooveCut = JSON.parse(pristine) as Obj;
    for (const o of grooveCut.toolpaths.operations) {
      if (o.operation !== "foldvgroove") continue;
      for (const m of o.moves) if (m.t === "feed") m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(grooveCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { width_mm: 36 },
      { depth_mm: 17 },
      { skin_mm: 1 },
      { thickness_mm: 20 },
      { included_angle_deg: 60 },
      { tool_angle_deg: 60 },
      { tool_dia_mm: 20 },
      { end_form: "flat" },
      { span_mm: 100 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "foldvgroove")
          .est.foldvgroove,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/foldvgroove/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("foldvgroove");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in groove band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const fv = job.layers.find((l: Obj) => l.operation === "foldvgroove");
    expect(fv).toBeDefined();
    const [cx, cy] = fv.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx + 80, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/foldvgroove.*clamp|clamp.*foldvgroove/i);
  }, 300_000);
});
