// v430heavysuitej1 chunk of waterline.test.ts (full-pass J1
// heavy-suite timeouts): hostile record chunk a: cut moves + record patches 1-2 of 10. Test bodies moved
// verbatim from waterline.test.ts (every leg preserved exactly
// once across the chunk files; split tests repeat
// only setup) + H3 GC afterEach, so this file
// completes solo inside the 900 s per-file budget.
// Census: lib/app/fullpass_h3_env.test.ts.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/waterline_hostile_a.test.ts
import {
  describe, test, expect, beforeAll, afterAll, afterEach,
} from "bun:test";
// fullpass_h3_env_gc (v430heavysuitej1): e2e legs run
// back to back in one bun process and peak RSS grows leg
// over leg; force a full GC between tests so each leg
// starts from a collected heap. Assertions unchanged.
afterEach(() => { Bun.gc(true); });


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
  root = mkdtempSync(join(SCRATCH, "waterline-"));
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
  const plate = () => box(0, 0, 0, 160, 120, 18);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  // Steep conical crater cutter: floor disc radius
  // floorR at depth below the opening face, wall angle
  // wallDeg from horizontal.
  const crater = (o: Obj = {}): ShapeHandle => {
    const cx = o.cx ?? 80;
    const cy = o.cy ?? 60;
    const wallDeg = o.wallDeg ?? 75;
    const depth = o.depth ?? 10;
    const floorR = o.floorR ?? 22;
    const bottom = o.bottom ?? false;
    const drdz = 1 / Math.tan((wallDeg * Math.PI) / 180);
    return bottom
      ? raw.translate(
        raw.makeCone(floorR + drdz * (depth + 1), floorR, depth + 1),
        cx, cy, -1)
      : raw.translate(
        raw.makeCone(floorR, floorR + drdz * (depth + 1), depth + 1),
        cx, cy, 18 - depth);
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll([crater()]),
    bottom: () => cutAll([crater({ bottom: true })]),
    two: () => cutAll([crater({ cx: 42 }), crater({ cx: 118 })]),
    neighbourHole: () => cutAll([crater(), cylZ(107, 60, -1, 2, 20)]),
    edgeClose: () => cutAll([crater({ cx: 26 })]),
    merged: () => cutAll([crater({ cx: 55 }), crater({ cx: 105 })]),
    partial: () => cutAll([crater(), box(95, 40, 12, 130, 80, 19)]),
    shallow: () => cutAll([crater({ wallDeg: 30, floorR: 10 })]),
    tooSteep: () => cutAll([crater({ wallDeg: 88 })]),
    shallowDepth: () => cutAll([crater({ depth: 2 })]),
    deep: () => cutAll([crater({ depth: 17 })]),
    smallFloor: () => cutAll([crater({ floorR: 5 })]),
    // Controls.
    plainPocket: () => cutAll([box(50, 40, 12, 110, 80, 19)]),
    verticalPocket: () => cutAll([cylZ(80, 60, 8, 22, 11)]),
    plain: () => box(0, 0, 0, 50, 40, 18),
    // Bottom crater + bottom pocket originating flip.
    bottomSheetPart: () => cutAll(
      [crater({ bottom: true, cx: 70, cy: 50, depth: 8, floorR: 18 }),
        box(110, 10, -1, 135, 35, 4)],
      box(0, 0, 0, 140, 100, 18),
    ),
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
  const compound = (name: string, parts: ShapeHandle[]) => {
    const step = join(root, `${name}.step`);
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound(parts)));
    steps.set(name, step);
  };
  compound("sheetBottom", [
    load(steps.get("bottomSheetPart")!),
    kernel.translate(load(steps.get("plain")!), 160, 10, 0),
  ]);
}, 1_800_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

let clsSeq = 0;
async function classify(
  name: string,
  configFile?: Obj,
  toolCrib?: Obj,
): Promise<{ man: PartManifest; parts: PartManifest[]; dxfs: Map<string, unknown[]> }> {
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
  return {
    man: res.parts[0]!, parts: res.parts,
    dxfs: res.dxfs[0]! as Map<string, unknown[]>,
  };
}

const wlLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "waterline") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { waterline: { fly: true, ball_dia_mm: 6 } };

describe("waterline e2e", () => {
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

  test("hostile record + waterline-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie (chunk a: cut moves + patches 1-2)", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "waterline") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 15) m.z -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { wall_angle_deg: 60 },
      { depth_mm: 6 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "waterline").est.waterline,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/waterline/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("waterline");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

});
