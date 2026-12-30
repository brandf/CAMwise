// v430heavysuitej1 chunk of kerf_bend.test.ts (full-pass J1
// heavy-suite timeouts): hostile record chunk a: cut moves + record patches 1-2 of 11 + no-flip. Test bodies moved
// verbatim from kerf_bend.test.ts (every leg preserved exactly
// once across the chunk files; split tests repeat
// only setup) + H3 GC afterEach, so this file
// completes solo inside the 900 s per-file budget.
// Census: lib/app/fullpass_h3_env.test.ts.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/kerf_bend_hostile_a.test.ts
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
const YS = [34, 46, 58, 70, 82, 94, 106];

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "kerfbend-"));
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
  const plate = () => box(0, 0, 0, 180, 140, 18);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  // Blind oblong slot: length L, width W, centre
  // (cx,cy), long axis x. Default top blind depth 15
  // (skin 3); bottom blind opens downward; thru severs.
  const slot = (
    cx: number, cy: number,
    o: { L?: number; W?: number; depth?: number; bottom?: boolean;
      thru?: boolean; rect?: boolean } = {},
  ): ShapeHandle[] => {
    const L = o.L ?? 110;
    const W = o.W ?? 6;
    const depth = o.depth ?? 15;
    const z0 = o.thru ? -1 : o.bottom ? -1 : 18 - depth;
    const z1 = o.thru ? 19 : o.bottom ? depth : 19;
    const half = (L - W) / 2;
    if (o.rect) return [box(cx - L / 2, cy - W / 2, z0, cx + L / 2, cy + W / 2, z1)];
    return [
      box(cx - half, cy - W / 2, z0, cx + half, cy + W / 2, z1),
      cylZ(cx - half, cy, z0, W / 2, z1 - z0),
      cylZ(cx + half, cy, z0, W / 2, z1 - z0),
    ];
  };
  const array = (ys = YS, o: Obj = {}) =>
    ys.flatMap((y) => slot(90, y, o));
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(array()),
    bottom: () => cutAll(array(YS, { bottom: true })),
    twoPatterns: () => cutAll([
      ...YS.flatMap((y) => slot(45, y, { L: 70 })),
      ...YS.flatMap((y) => slot(135, y, { L: 70 })),
    ]),
    neighbourHole: () => cutAll([...array(), cylZ(90, 40, -1, 2, 20)]),
    edgeClose: () => cutAll(array([4, 16, 28, 40, 52, 64, 76])),
    merged: () => cutAll(array([49, 56, 63, 70, 77, 84, 91])),
    extraSlot: () => cutAll(array([...YS, 122])),
    mismatchWidth: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(90, 58, { W: 8 }),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    mismatchLength: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(90, 58, { L: 80 }),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    mismatchDepth: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(90, 58, { depth: 12 }),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    pitchIrregular: () => cutAll(array([34, 46, 58, 70, 82, 94, 114])),
    alignment: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(93, 58),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    partialThrough: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(90, 58, { thru: true }),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    throughArray: () => cutAll(array(YS, { thru: true })),
    shallowArray: () => cutAll(array(YS, { depth: 6 })),
    skinThin: () => cutAll(array(YS, { depth: 17.5 })),
    singleSlot: () => cutAll(slot(90, 70)),
    twoSlots: () => cutAll([...slot(90, 58), ...slot(90, 82)]),
    fourSlots: () => cutAll(array([46, 58, 70, 82])),
    rectSlots: () => cutAll(array(YS, { rect: true })),
    plainPocket: () => cutAll([box(60, 50, 12, 120, 110, 19)]),
    dadoGroove: () => cutAll([box(-1, 60.8, 12, 181, 79.2, 19)]),
    ventArray: () => cutAll(
      [30, 50, 70, 90, 110].flatMap((y) =>
        slot(90, y, { L: 56, W: 8, thru: true }))),
    plain: () => box(0, 0, 0, 50, 40, 18),
    // Vertical pattern (slots along Y) so the guides
    // clamp placement clears the pattern on the sheet.
    bottomSheetPart: () => cutAll([
      box(140, 8, -1, 170, 30, 4),
      ...YS.flatMap((x) => [
        box(x - 3, 38, -1, x + 3, 102, 15),
        cylZ(x, 38, -1, 3, 16),
        cylZ(x, 102, -1, 3, 16),
      ]),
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
  const compound = (name: string, parts: ShapeHandle[]) => {
    const step = join(root, `${name}.step`);
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound(parts)));
    steps.set(name, step);
  };
  compound("sheetBottom", [
    load(steps.get("bottomSheetPart")!),
    kernel.translate(load(steps.get("plain")!), 200, 10, 0),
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

const kerfLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "kerfbend") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { kerfbend: { fly: true, dia_mm: 5 } };

describe("kerf bend e2e", () => {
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

  test("hostile record + kerfbend-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie (chunk a: cut moves + patches 1-2)", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "kerfbend") continue;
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
      { slot_width_mm: 8 },
      { slot_length_mm: 30 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "kerfbend").est.kerfbend,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/kerfbend/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("kerfbend");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);


  test("hostile no flip: bottom kerfbend stripped + named, no kerfbend cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("kerfbend_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "kerfbend")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "kerfbend")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

});
