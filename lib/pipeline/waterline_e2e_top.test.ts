// v430heavysuitej1 chunk of waterline.test.ts (full-pass J1
// heavy-suite timeouts): top e2e leg (386 s census). Test bodies moved
// verbatim from waterline.test.ts (every leg preserved exactly
// once across the chunk files; split tests repeat
// only setup) + H3 GC afterEach, so this file
// completes solo inside the 900 s per-file budget.
// Census: lib/app/fullpass_h3_env.test.ts.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/waterline_e2e_top.test.ts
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

  test("top: waterline contours < profile, gcode+sim clean wall preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "waterline");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("ball-nose");
    expect(planDd.note.toLowerCase()).toContain("waterline");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "waterline");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.operation === "vcarve")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Constant-Z levels: distinct feed tip Z count is
    // the measured level count; floor Z8 reached, never
    // below; contour radius stays inside opening.
    const zs = [...new Set(feeds.map((m) => Math.round(m.z * 100) / 100))];
    expect(zs.length).toBe(7);
    expect(Math.min(...feeds.map((m) => m.z))).toBeGreaterThan(7.99);
    expect(Math.min(...feeds.map((m) => m.z))).toBeLessThan(8.01);
    const dd = job.layers.find((l: Obj) => l.operation === "waterline");
    const [cx, cy] = dd.centres[0];
    const maxR = Math.max(...feeds.map((m) => Math.hypot(m.x - cx, m.y - cy)));
    expect(maxR).toBeLessThan(24.68);
    expect(maxR).toBeGreaterThan(20);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("scallop");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `waterline top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "waterline")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("waterline"))).toBe(false);
  }, 1_800_000);

});
