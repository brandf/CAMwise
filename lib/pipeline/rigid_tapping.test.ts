// v428rigidtapping — rigid tapping cycle for modeled
// threads (Round 59 refill).
//
// Verify-first on base v4 f25ea51f: grep rigid in lib
// finds only rigid-motion geometry — no rigid tapping,
// no tap tool kind, no synchronized feed/pitch cycle.
// A modeled M6x1.0 tap-drill (D5) hole censuses as a
// plain drill (threading unnamed hand-tap work) unless
// thread_milling flies a helical thread-mill pass.
// Distinct from thread milling (helical interpolation
// with a smaller thread mill — never double-flown, and
// tapping does not replace it where that opt-in flies),
// reamerfinish (undersize drill + reamer), spotdrill
// (entry cone before drill — composes), peckdrill
// (deep-hole drill cycle), countersink (modeled cone).
// M2: under new rigidtapping.fly opt-in only (default
// off byte-identical) with a recorded config/crib tap
// only (tool data never invented, endmill/thread-mill
// never substituted), tap-drill then a synchronized
// tap cycle feed = pitch x spindle with measured
// reversal at depth; bottom side-B ready-flip only,
// else named not flown.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/rigid_tapping.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  mkdirSync, mkdtempSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import {
  resolveConfig, validatePreferences,
} from "../model/config-validate.ts";
import type { ShapeHandle } from "../kernel/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

let root = "";
const steps = new Map<string, string>();
let kernel: Kernel;
const teardown = createKernelTeardown();

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "rigidtapping-"));
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
  const plate = () =>
    raw.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 120, y: 90, z: 18 });
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[]) => {
    let p = plate();
    for (const c of cutters) {
      p = raw.getSubShapes(raw.cut(p, c), "solid")[0] as ShapeHandle;
    }
    return p;
  };
  const variants: Record<string, () => ShapeHandle> = {
    // M6x1.0 tap-drill D5 thru, centre (60,45).
    thru5: () => cutAll([cylZ(60, 45, -1, 2.5, 20)]),
    // Blind D5 depth 12 (floor z6).
    blind5: () => cutAll([cylZ(60, 45, 6, 2.5, 13)]),
  };
  for (const [name, build] of Object.entries(variants)) {
    const step = join(root, `${name}.step`);
    writeFileSync(step, raw.exportStep(build()));
    steps.set(name, step);
  }
}, 1_800_000);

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

describe("rigid tapping census (v428rigidtapping)", () => {
  test("default off: tap-drill hole is a plain drill, no rigidtapping named", async () => {
    const { man } = await classify("thru5");
    expect(man.layers.some((l) => l.operation === "drill")).toBe(true);
    expect(man.layers.some(
      (l) => (l.est as Obj)?.rigidtapping)).toBe(false);
    expect(man.flags.some((f) => f.includes("rigidtapping"))).toBe(false);
  }, 1_800_000);

  test("opt-in config rigidtapping.fly validates (failing leg on base)", () => {
    const ok = validatePreferences(
      {
        rigidtapping: {
          fly: true, thread: "M6x1.0",
          tap_dia_mm: 6, tap_pitch_mm: 1, tap_reach_mm: 20,
          spindle_rpm: 500,
        },
      },
      "test",
    ) as Obj;
    expect(ok.rigidtapping.fly).toBe(true);
    expect(ok.rigidtapping.thread).toBe("M6x1.0");
  });
});
