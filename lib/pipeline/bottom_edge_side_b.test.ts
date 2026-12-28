// v428bottomedgesideb — bottom circular chamfer ring +
// bottom outer-edge roundover flown in the side-B flip
// setup (Round 16 origination).
//
// Verify-first on base v4 1359ffa5 (adjacent suites +
// code census): straight bottom chamfer already flies
// side-B (chamfer_side_b), top circular ring flies
// (circular_chamfer), top roundover flies
// (roundover_fly); a bottom circular ring is only named
// chamfer_not_flown side-B and a bottom roundover only
// roundover_not_flown/router-table, even when the flip
// setup already exposes that face with flown side-B
// work on the sheet. M1 census (this leg on base,
// TMPDIR=tmp-scratch, node_modules roundoverfly sibling
// never bun install, raw-kernel fixtures below): RED
// 3 pass / 10 fail — default-off controls and the
// no-flip naming pass; opt-in bottom ring/roundover
// emit no layer, top+bottom fly top only, synthesis
// does not strip/fly a bottom roundover, and both e2e
// sheets fly side-B pocket + profile with no edge op.
//
// Slice shape (M2): opt-in only (existing chamfer /
// roundover config, default off byte-identical). The
// classifier measures the bottom ring (cone + coaxial
// wall above, contour/wall radii, width/height/angle)
// and the bottom roundover (uniform fillet ring,
// bottom contour, wall = contour+R) exactly like the
// top forms, corrects the profile to the wall outline
// whether flown or not, and emits CHAMFER_RING_SIDE_B /
// ROUNDOVER_SIDE_B layers only with a matching recorded
// V-bit / ball-nose (tool data never invented; else
// *_not_flown named, post stands). Plan synthesis flies
// them ONLY in a ready flip setup whose sheet already
// carries flown side-B work, after side-B pockets/
// drills and before the side-B profile; no flip / flip
// refused / no flown side-B work / registration hole in
// groove reach / edge height reaching the tab band
// strips the layer from job + plans and names NOT FLOWN
// with remedy — never flown side A, never guessed.
// Generator mirrors the contour through the flip datum
// (neighbour / mirrored clamp / tab collisions refuse
// by name); sim check-A B-frame + check-B bottom void
// carry both feature kinds. Countersink ownership of
// hole rings unchanged.
//
// E2E LEG: bottom-ring disc + bottom pocket sheet and
// bottom-roundover plate + bottom pocket sheet ->
// plan -> guides -> toolpaths (edge op side B before
// side-B profile, absent side A) -> gcode both setups
// verified -> sim ok gouge 0 failed_probes 0 side_b
// pass; no-flip hostile stripped + named; default-off
// control no layer/flag/op.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bottom_edge_side_b.test.ts
import {
  describe, test, expect, beforeAll, afterAll, afterEach,
} from "bun:test";
// fullpass_h3_env_gc (v428fullpassh3env): e2e legs run
// back to back in one bun process and peak RSS grows leg
// over leg (bead_edge OOM-killed solo at 3869 MB in its
// second e2e sim); force a full GC between tests so each
// leg starts from a collected heap. Assertions unchanged.
afterEach(() => { Bun.gc(true); });

import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel, type ShapeHandle } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { resolveConfig } from "../model/config-validate.ts";
import {
  cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { synthesizeSideB } from "./side_b.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

let root = "";
let home = "";
const steps = new Map<string, string>();
let kernel: Kernel;
const teardown = createKernelTeardown();

const CHAMFER90 = { chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 } };
const ROUND = { roundover: { fly: true, ball_dia_mm: 6.35 } };

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "bottomedgesideb-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw: Obj = kernel.raw;
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cone = (cx: number, cy: number, z: number, r1: number, r2: number, h: number) =>
    raw.translate(raw.makeCone(r1, r2, h), cx, cy, z);
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
    raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const solid = (s: ShapeHandle) => raw.getSubShapes(s, "solid")[0] as ShapeHandle;
  const fuse = (a: ShapeHandle, b: ShapeHandle) => solid(raw.fuse(a, b));
  const cut = (a: ShapeHandle, b: ShapeHandle) => solid(raw.cut(a, b));
  const fuseAll = (parts: ShapeHandle[]) => {
    let p = parts[0]!;
    for (const q of parts.slice(1)) p = fuse(p, q);
    return p;
  };
  const cylX = (r: number, len: number, x0: number, y: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } }, Math.PI / 2),
      x0, y, z);
  const cylY = (r: number, len: number, x: number, y0: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } }, -Math.PI / 2),
      x, y0, z);
  const sphere = (r: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeSphere(r), x, y, z);
  // Exact bottom-roundover plate (roundover_fly fixture
  // form): plate minus the wedge outside the keep solid.
  const bottomRound = (W: number, D: number, T: number, R: number) => {
    const keep = fuseAll([
      box(R, R, -1, W - R, D - R, R),
      cylX(R, W - 2 * R, R, R, R), cylX(R, W - 2 * R, R, D - R, R),
      cylY(R, D - 2 * R, R, R, R), cylY(R, D - 2 * R, W - R, R, R),
      sphere(R, R, R, R), sphere(R, W - R, R, R),
      sphere(R, R, D - R, R), sphere(R, W - R, D - R, R),
    ]);
    const wedge = cut(box(-1, -1, -1, W + 1, D + 1, R), keep);
    return cut(box(0, 0, 0, W, D, T), wedge);
  };
  const topRoundWedge = (W: number, D: number, T: number, R: number) => {
    const keep = fuseAll([
      box(R, R, T - R, W - R, D - R, T + 1),
      cylX(R, W - 2 * R, R, R, T - R), cylX(R, W - 2 * R, R, D - R, T - R),
      cylY(R, D - 2 * R, R, R, T - R), cylY(R, D - 2 * R, W - R, R, T - R),
      sphere(R, R, R, T - R), sphere(R, W - R, R, T - R),
      sphere(R, R, D - R, T - R), sphere(R, W - R, D - R, T - R),
    ]);
    return cut(box(-1, -1, T - R, W + 1, D + 1, T + 1), keep);
  };
  const bottomDisc = () => fuse(cone(25, 25, 0, 23, 25, 2), cyl(25, 25, 2, 25, 10));
  const variants: Record<string, () => ShapeHandle> = {
    // Bottom ring disc + bottom pocket 20x20 depth 4.
    ringPocket: () => cut(bottomDisc(), box(15, 15, -1, 35, 35, 4)),
    ringOnly: bottomDisc,
    ringBoth: () => cut(
      fuse(cone(25, 25, 0, 23, 25, 2),
        fuse(cyl(25, 25, 2, 25, 8), cone(25, 25, 10, 25, 23, 2))),
      box(15, 15, -1, 35, 35, 4)),
    // Bottom roundover plate + bottom pocket 30x20 d4.
    roundPocket: () => cut(bottomRound(100, 60, 12, 3), box(35, 20, -1, 65, 40, 4)),
    roundOnly: () => bottomRound(100, 60, 12, 3),
    roundBoth: () => cut(
      cut(bottomRound(100, 60, 12, 3), topRoundWedge(100, 60, 12, 3)),
      box(35, 20, -1, 65, 40, 4)),
    plain: () => box(0, 0, 0, 50, 40, 12),
  };
  for (const [name, build] of Object.entries(variants)) {
    const step = join(root, `${name}.step`);
    writeFileSync(step, raw.exportStep(build()));
    steps.set(name, step);
  }
  const load = (p: string) => {
    const bytes = readFileSync(p);
    return kernel.importStep(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
  };
  for (const [sheet, part] of [
    ["sheetRing", "ringPocket"], ["sheetRound", "roundPocket"],
    ["sheetRingNoFlip", "ringOnly"], ["sheetRoundNoFlip", "roundOnly"],
  ] as const) {
    const main = load(steps.get(part)!);
    const plain = load(steps.get("plain")!);
    const step = join(root, `${sheet}.step`);
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound([
      main, kernel.translate(plain, 150, 10, 0),
    ])));
    steps.set(sheet, step);
  }
}, 180_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

let clsSeq = 0;
async function classify(name: string, configFile?: Obj): Promise<PartManifest> {
  const dir = join(root, `cls-${name}-${clsSeq++}`);
  mkdirSync(dir, { recursive: true });
  const res = await teardown.track(
    classifyStep(
      kernel, steps.get(name)!,
      resolveConfig({ configFile: configFile as never }),
      jobDirFromPath(dir), { mode: "check" },
    ),
  );
  return res.parts[0]!;
}

const layersOf = (man: PartManifest, op: string) =>
  man.layers.filter((l) => l.operation === op) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));

describe("bottom circular ring detection (v428bottomedgesideb)", () => {
  test("default off: no layer, no flag, post stands", async () => {
    const man = await classify("ringPocket");
    expect(layersOf(man, "chamfer")).toEqual([]);
    expect(man.flags.some((f) => f.includes("chamfer_"))).toBe(false);
    expect(man.post_process.some((p) => p.feature === "chamfer")).toBe(true);
  }, 60_000);

  test("opt-in + matching V-bit: SIDE_B ring layer measured, profile wall, post consumed", async () => {
    const man = await classify("ringPocket", CHAMFER90);
    const chs = layersOf(man, "chamfer");
    expect(chs.length).toBe(1);
    const ch = chs[0]!;
    expect(ch.layer).toContain("CHAMFER_RING");
    expect(ch.layer).toContain("SIDE_B");
    expect(ch.est.chamfer_edge.edge).toBe("bottom");
    expect(ch.est.chamfer_edge.ring).toBe("outer");
    expect(ch.est.chamfer_edge.centre_mm).toEqual([25, 25]);
    expect(ch.est.chamfer_edge.contour_radius_mm).toBeCloseTo(23, 3);
    expect(ch.est.chamfer_edge.wall_radius_mm).toBeCloseTo(25, 3);
    expect(ch.est.chamfer_edge.width_mm).toBeCloseTo(2, 3);
    expect(ch.est.chamfer_edge.height_mm).toBeCloseTo(2, 3);
    expect(ch.est.bbox_mm).toEqual([2, 2, 48, 48]);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 50, 50]);
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(man.post_process.some((p) => p.feature === "chamfer")).toBe(false);
  }, 60_000);

  test("opt-in, no tool / angle mismatch: NOT FLOWN named, post stands, profile wall", async () => {
    const noTool = await classify("ringOnly", { chamfer: { fly: true } });
    expect(layersOf(noTool, "chamfer")).toEqual([]);
    const flag = flagWith(noTool, "chamfer_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toMatch(/v-bit|vbit|tool/);
    expect(noTool.post_process.some((p) => p.feature === "chamfer")).toBe(true);
    const prof = noTool.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 50, 50]);

    const off = await classify("ringOnly", {
      chamfer: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 },
    });
    expect(layersOf(off, "chamfer")).toEqual([]);
    expect(flagWith(off, "chamfer_not_flown")).toContain("90");
    expect(flagWith(off, "chamfer_not_flown")).toContain("60");
  }, 60_000);

  test("top+bottom rings: both layers, profile wall outline", async () => {
    const man = await classify("ringBoth", CHAMFER90);
    const chs = layersOf(man, "chamfer");
    expect(chs.length).toBe(2);
    expect(chs.some((c) => c.est.chamfer_edge.edge === "bottom")).toBe(true);
    expect(chs.some((c) => c.est.chamfer_edge.edge === "top")).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 50, 50]);
    expect(man.post_process.some((p) => p.feature === "chamfer")).toBe(false);
  }, 60_000);
});

describe("bottom roundover detection (v428bottomedgesideb)", () => {
  test("default off: no layer, no flag, post stands", async () => {
    const man = await classify("roundPocket");
    expect(layersOf(man, "roundover")).toEqual([]);
    expect(man.flags.some((f) => f.includes("roundover_"))).toBe(false);
    expect(
      man.post_process.some((p) => p.location === "outer bottom edge"),
    ).toBe(true);
  }, 60_000);

  test("opt-in + ball-nose: SIDE_B roundover layer, profile wall, post consumed, ledges consumed", async () => {
    const man = await classify("roundPocket", ROUND);
    const ros = layersOf(man, "roundover");
    expect(ros.length).toBe(1);
    const ro = ros[0]!;
    expect(ro.layer).toContain("ROUNDOVER");
    expect(ro.layer).toContain("SIDE_B");
    expect(ro.est.roundover.edge).toBe("bottom");
    expect(ro.est.roundover.radius_mm).toBeCloseTo(3, 3);
    expect(ro.est.roundover.ball_dia_mm).toBeCloseTo(6.35, 3);
    expect(ro.est.roundover.passes).toBe(15);
    // Bottom contour 94x54 inset R3, not the wall.
    expect(ro.est.bbox_mm).toEqual([3, 3, 97, 57]);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
    const flag = flagWith(man, "roundover_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(
      man.post_process.some((p) => p.location === "outer bottom edge"),
    ).toBe(false);
    // Corner ledges are not second-side pockets; the real
    // bottom pocket census stands.
    expect(man.flags.some((f) =>
      f.includes("POCKET NOT FROM TOP") && f.includes("(35.00,20.00)"))).toBe(true);
    expect(man.flags.filter((f) => f.includes("POCKET NOT FROM TOP")).length).toBe(1);
  }, 60_000);

  test("opt-in, no ball: NOT FLOWN named, post stands, profile wall", async () => {
    const man = await classify("roundOnly", { roundover: { fly: true } });
    expect(layersOf(man, "roundover")).toEqual([]);
    const flag = flagWith(man, "roundover_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toMatch(/ball|tool/);
    expect(
      man.post_process.some((p) => p.location === "outer bottom edge"),
    ).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
    expect(man.flags.some((f) => f.includes("POCKET NOT FROM TOP"))).toBe(false);
  }, 60_000);

  test("top+bottom roundover: both layers, profile wall outline", async () => {
    const man = await classify("roundBoth", ROUND);
    const ros = layersOf(man, "roundover");
    expect(ros.length).toBe(2);
    expect(ros.some((c) => c.est.roundover.edge === "bottom")).toBe(true);
    expect(ros.some((c) => c.est.roundover.edge === "top")).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
    expect(man.post_process.some((p) => p.location === "outer bottom edge")).toBe(false);
    expect(man.post_process.some((p) => p.location === "outer top edge")).toBe(false);
  }, 60_000);
});

describe("bottom edge synthesis hostile (unit)", () => {
  // Fabricated two-sided job: bottom pocket flies side B,
  // bottom roundover layer priced in the plan.
  // Registration hole / tab band decide flown vs stripped.
  function synthetic(hole: [number, number], radius: number) {
    const job: Obj = {
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 12, segment_count: 4, est: {},
        },
        {
          layer: `P01__ROUNDOVER_SIDE_B_R${radius.toFixed(2)}`,
          part: "P01", operation: "roundover",
          start_depth: 0, cut_depth: radius + 3.175, segment_count: 4,
          est: {
            bbox_mm: [23, 23, 117, 77],
            roundover: {
              radius_mm: radius, ball_dia_mm: 6.35, scallop_mm: 0.01,
              passes: 15, stepover_mm: 0.337,
              contour_source: "bottom face outer wire",
              tool_source: "config", edge: "bottom",
            },
          },
        },
      ],
      parts: [{
        name: "P01",
        bottom_features: [{
          type: "pocket", side: "bottom",
          footprint_mm: [40, 35, 70, 55], depth_mm: 4,
          floor_z_mm: 4, area_mm2: 600,
        }],
      }],
      layout: [{ name: "P01", sheet: 0 }],
      flags: [],
      flip_registration: {
        sheets: [{
          sheet: 0, status: "ready", thickness_mm: 12,
          registration_holes: [
            { x_mm: hole[0], y_mm: hole[1], diameter_mm: 6 },
            { x_mm: 220, y_mm: 120, diameter_mm: 6 },
          ],
        }],
      },
    };
    const plan: Obj = {
      tools: [{
        id: "EM6.35", kind: "endmill", dia_mm: 6.35, name: "EM",
        feed_mm_s: 20, plunge_mm_s: 5, spindle_rpm: 20000,
        stepdown_mm: 3, stepover_mm: 2.54, tool_number: 1,
      }, {
        id: "BN6.35", kind: "ball-nose", dia_mm: 6.35,
        name: "BN", feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
        stepdown_mm: 3, stepover_mm: 5, tool_number: 2,
      }],
      layers: [
        {
          layer: job.layers[1].layer, operation: "roundover", kind: "ball-nose",
          tool_id: "BN6.35", seconds: 10, allowance_mm: 0,
          overcut_mm_per_side: 0, tabs: null, note: "",
        },
        {
          layer: "P01__PROFILE_THRU", operation: "profile", kind: "endmill",
          tool_id: "EM6.35", seconds: 60, allowance_mm: 0,
          overcut_mm_per_side: 0,
          tabs: { count: 4, length_mm: 10, thickness_mm: 3 }, note: "",
        },
      ],
      cutting_seconds: 70, tool_changes: 1, change_seconds: 300,
      tool_change_seconds: 300,
    };
    return { job, plan };
  }

  test("registration hole inside groove reach: stripped + named", () => {
    // Wall bbox [20,20,120,80]; hole (15,50) is 5 mm from
    // the wall, groove extent ball dia 6.35 + pin radius
    // 3 = 9.35.
    const { job, plan } = synthetic([15, 50], 3);
    synthesizeSideB(job as never, [plan as never]);
    expect(job.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
    expect(plan.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
    const flag = job.flags.find((f: string) => f.includes("roundover_not_flown"));
    expect(flag).toBeDefined();
    expect(flag).toContain("registration hole");
    expect(plan.layers.some((l: Obj) => l.layer.includes("SIDE_B_POCKET"))).toBe(true);
  });

  test("radius reaching tab band: stripped + named; clear hole flies side B", () => {
    const tall = synthetic([5, 5], 3.5);
    synthesizeSideB(tall.job as never, [tall.plan as never]);
    expect(tall.job.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
    expect(tall.job.flags.some((f: string) =>
      f.includes("roundover_not_flown") && f.includes("tab"))).toBe(true);

    const ok = synthetic([5, 5], 2);
    synthesizeSideB(ok.job as never, [ok.plan as never]);
    const planRo = ok.plan.layers.find((l: Obj) => l.operation === "roundover");
    expect(planRo).toBeDefined();
    expect(planRo.side).toBe("B");
    const profIdx = ok.plan.layers.findIndex((l: Obj) => l.operation === "profile");
    expect(ok.plan.layers.indexOf(planRo)).toBeLessThan(profIdx);
    expect(ok.job.flags.some((f: string) => f.includes("SIDE-B ROUNDOVER FLOWN"))).toBe(true);
  });
});

describe("bottom edge side-B e2e", () => {
  async function runJob(name: string, step: string, cfg: Obj) {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, { step, out, mode: "full", material: "215x125x12" });
    return { out, ctx };
  }
  const readJob = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;

  async function e2eFlown(
    name: string, sheet: string, cfg: Obj, op: string, toolToken: string,
  ) {
    const { out, ctx } = await runJob(name, steps.get(sheet)!, {
      toolplan: { tool_change_seconds: 120 }, ...cfg,
    });
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const chosen = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
    const planEdge = chosen.layers.find((l: Obj) => l.operation === op);
    expect(planEdge).toBeDefined();
    expect(planEdge.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const edgeIdx = ops.findIndex((o) => o.operation === op);
    expect(edgeIdx).toBeGreaterThanOrEqual(0);
    expect(ops[edgeIdx]!.side).toBe("B");
    expect(ops[edgeIdx]!.moves.length).toBeGreaterThan(0);
    // Flipped frame: former bottom face at stock top 12.
    expect(ops[edgeIdx]!.z_top_mm).toBeCloseTo(12, 3);
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planEdge.layer.split("__")[0]),
    );
    expect(profIdx).toBeGreaterThan(edgeIdx);
    expect(ops.some((o) => o.layer.startsWith("FLIP_REGISTRATION") && o.side === "A")).toBe(true);
    expect(job.flags.some((f: string) =>
      f.includes("_not_flown") && f.toLowerCase().includes("bottom"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    const sideB = gcodeFiles.find((f) => f.includes("side-b"));
    const sideA = gcodeFiles.find((f) => f.includes("side-a"));
    expect(sideA).toBeDefined();
    expect(sideB).toBeDefined();
    expect(readFileSync(join(out, "gcode", sideB!), "utf-8")).toContain(toolToken);
    expect(readFileSync(join(out, "gcode", sideA!), "utf-8")).not.toContain(toolToken);

    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `${name} e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }

  test("bottom ring + bottom pocket: ring flies side B before profile, gcode+sim clean", async () => {
    await e2eFlown("e2e-ring", "sheetRing", CHAMFER90, "chamfer", "VB90-12.70");
  }, 900_000);

  test("bottom roundover + bottom pocket: roundover flies side B before profile, gcode+sim clean", async () => {
    // R3 arc reaches the default 3 mm tab band exactly
    // (stripped by name, unit leg above); 4 mm tabs
    // leave a 1 mm bridge and the roundover flies.
    await e2eFlown("e2e-round", "sheetRound", {
      ...ROUND,
      toolplan: {
        tool_change_seconds: 120,
        tabs: { enabled: true, count: 4, length_mm: 5, thickness_mm: 4 },
      },
    }, "roundover", "BN6.35");
  }, 900_000);

  test("hostile no flip setup: both stripped + named with remedy, no edge cut", async () => {
    for (const [name, sheet, cfg, op, token] of [
      ["e2e-ring-noflip", "sheetRingNoFlip", CHAMFER90, "chamfer", "chamfer_not_flown"],
      ["e2e-round-noflip", "sheetRoundNoFlip", ROUND, "roundover", "roundover_not_flown"],
    ] as const) {
      const { out, ctx } = await runJob(name, steps.get(sheet)!, {
        toolplan: { tool_change_seconds: 120 }, ...cfg,
      });
      const job = readJob(out);
      const flag = (job.flags as string[]).find(
        (f) => f.includes(token) && f.toLowerCase().includes("bottom"),
      );
      expect(flag).toBeDefined();
      expect(flag!.toLowerCase()).toMatch(/flip|side-b|router/);
      expect(job.layers.some((l: Obj) => l.operation === op)).toBe(false);
      const chosen = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
      expect(chosen.layers.some((l: Obj) => l.operation === op)).toBe(false);
      await cmdToolpaths(ctx, { job_dir: out });
      const after = readJob(out);
      expect(after.toolpaths.operations.some((o: Obj) => o.operation === op)).toBe(false);
      expect(existsSync(join(out, "job.json"))).toBe(true);
    }
  }, 900_000);
});
