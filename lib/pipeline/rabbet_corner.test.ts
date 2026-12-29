// v428rabbetcorner — adjacent rabbet corner
// flown/measured (Round 46 refill).
//
// Verify-first on base v4 b702e8cb: plate
// 120x70x18 with modeled rabbets on two adjacent
// perpendicular edges meeting at a corner.
// Single rabbets fly opt-in (v428rabbetedge) but
// the adjacent corner refuses ambiguous / is not
// detected at all: a same-face corner (south top
// + west top, remaining z0..12 width10) merges
// into ONE L-shaped step floor the strip detector
// does not claim (census pocket, corner seat
// unproven); a mixed corner (south top + west
// bottom remaining 5.6 width10.5, mating
// clearance 0.40 width clearance 0.50) measures
// two truncated strips and refuses adjacent
// perpendicular corner ambiguous pair-atomic,
// neither flown. Professional joinery measures
// both spans + corner and flies both meeting at
// the corner. Not already flown+clearance-
// measured, so no pivot.
//
// Slice shape (M2): existing rabbet.fly opt-in
// only (default off byte-identical). Classifier
// splits the L step floor of a same-face corner
// into its two measured strips, pairs adjacent
// perpendicular candidates whose spans reach the
// shared corner (truncation offset 0 or exactly
// the partner width — measured, never assumed),
// records reciprocal corners (corner + seam end
// one width inward from both walls + partner
// span/normal/profile), same-joint profiles must
// match, mixed top+bottom mates with measured
// clearance (exactly-one pair; else named
// unmeasured), both contour passes before
// profile meeting at the corner pair-atomic,
// recorded config/crib RA bit set only (never
// invented/substituted), artifacts consumed,
// step-floor/shoulder/corner-square surfaces
// preserved in sim gouge 0. Bottom corner side-B
// only in ready flip mirrored; no-flip strips +
// names BOTH (mixed corner top partner strips
// with its bottom partner), never side A.
// Ambiguous/partial/no-tool/mismatch/neighbour/
// clamp/hostile refused by name binding reason +
// remedy pair-atomic; plain/halflap/tonguegroove/
// fingerjoint/bridle controls unchanged never
// double-flown.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/pipeline/rabbet_corner.test.ts
import {
  describe, test, expect, beforeAll, afterAll, afterEach,
} from "bun:test";
// fullpass_h3_env_gc (v428heavysuitemem): e2e legs run
// back to back in one bun process and peak RSS grows leg
// over leg (fingerjoint/tonguegroove OOM-killed solo at
// 5395/5198 MB in their bottom-sheet e2e, Dec 28 I2
// census); force a full GC between tests so each leg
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

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "rabbetcorner-"));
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
  // South top rabbet: remaining z0..12, width10.
  const topSouth = (p: ShapeHandle, xa = -1, xb = 121, t = 12, w = 10) =>
    cut(p, box(xa, -1, t, xb, w, 19));
  // West top rabbet: remaining z0..12, width10.
  const topWest = (p: ShapeHandle, t = 12, w = 10) =>
    cut(p, box(-1, -1, t, w, 71, 19));
  // North bottom rabbet: remaining 5.6, width10.5.
  const bottomNorth = (p: ShapeHandle, t = 5.6, shoulder = 59.5) =>
    cut(p, box(-1, shoulder, -1, 121, 71, 18 - t));
  // East bottom rabbet: remaining 5.6, width10.5.
  const bottomEast = (p: ShapeHandle, t = 5.6, shoulder = 109.5) =>
    cut(p, box(shoulder, -1, -1, 121, 71, 18 - t));
  // West bottom rabbet: remaining 5.6, width10.5.
  const bottomWest = (p: ShapeHandle, t = 5.6, w = 10.5) =>
    cut(p, box(-1, -1, -1, w, 71, 18 - t));
  const variants: Record<string, () => ShapeHandle> = {
    // Same-face top corner (L step floor).
    cornerTop: () => topWest(topSouth(plate())),
    // Same-face bottom corner (L step floor).
    cornerBottom: () => bottomEast(bottomNorth(plate())),
    // Mixed corner: south top + west bottom.
    cornerMixed: () => bottomWest(topSouth(plate())),
    // Same-face corner, west width12 mismatch.
    cornerMismatch: () => topWest(topSouth(plate()), 12, 12),
    // Same-face corner, west remaining 13 mismatch.
    cornerThickMismatch: () => topWest(topSouth(plate()), 13, 10),
    // Mixed corner interference: 12.4 + 6 > 18.
    cornerInterference: () =>
      bottomWest(topSouth(plate(), -1, 121, 12.4), 6),
    // Mixed corner bottoming: bottom width9.5 < 10.
    cornerBottoming: () => bottomWest(topSouth(plate()), 5.6, 9.5),
    // Corner square notched away: truncation
    // offsets 20 measure neither corner nor
    // partner width — ambiguous.
    cornerAmbiguous: () => cut(
      bottomWest(topSouth(plate())), box(-1, -1, -1, 20, 20, 19)),
    // Partial south span (step at far end) meeting
    // west top at the corner.
    cornerPartial: () => topWest(topSouth(plate(), -1, 90)),
    cornerNeighbourHole: () => cut(
      topWest(topSouth(plate())), cylZ(60, 14, -1, 3, 22)),
    bottomCornerSheetPart: () => cut(
      bottomEast(bottomNorth(plate())),
      box(70, 25, -1, 95, 50, 4)),
    // Mixed sheet corner at SE (south top + east
    // bottom) so guides clamps clear both bands.
    mixedSheetPart: () => cut(
      bottomEast(topSouth(plate())), box(70, 25, -1, 95, 50, 4)),
    halflap: () => cut(cut(plate(), box(-1, -1, 8.8, 121, 12, 19)),
      box(-1, 57.5, -1, 121, 71, 9.2)),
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
  const plain = load(steps.get("plain")!);
  for (const [sheetName, partName] of [
    ["sheetBottomCorner", "bottomCornerSheetPart"],
    ["sheetMixedCorner", "mixedSheetPart"],
  ] as const) {
    const main = load(steps.get(partName)!);
    const sheet = join(root, `${sheetName}.step`);
    writeFileSync(sheet, kernel.exportStep(kernel.raw.makeCompound([
      main, kernel.translate(plain, 150, 10, 0),
    ])));
    steps.set(sheetName, sheet);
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

const asLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "rabbet") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const BIT = {
  dia_mm: 38.1, profile_height_mm: 18,
  top_remaining_mm: 12, bottom_remaining_mm: 5.6,
  top_width_mm: 10, bottom_width_mm: 10.5,
};
const FLY = { rabbet: { fly: true, ...BIT } };

describe("rabbet corner detection (v428rabbetcorner)", () => {
  test("default off: corner census unnamed, no rabbet layer/flag", async () => {
    for (const name of ["cornerTop", "cornerMixed", "cornerBottom"]) {
      const { man } = await classify(name);
      expect(asLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("rabbet"))).toBe(false);
      console.log(
        `rabbet corner census ${name}: layers ` +
        `${man.layers.map((l) => l.layer).join(",")}`,
      );
    }
  }, 180_000);

  test("opt-in top corner: both spans measured meeting at corner, clearance unmeasured named, artifacts consumed", async () => {
    const { man, dxfs } = await classify("cornerTop", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const south = th.find((l) =>
      Math.abs(l.est.rabbet.normal_mm[1] + 1) < 0.01)!;
    const west = th.find((l) =>
      Math.abs(l.est.rabbet.normal_mm[0] + 1) < 0.01)!;
    expect(south).toBeDefined();
    expect(west).toBeDefined();
    for (const l of [south, west]) {
      const r = l.est.rabbet;
      expect(r.joint).toBe("top");
      expect(r.width_mm).toBeCloseTo(10, 3);
      expect(r.height_mm).toBeCloseTo(18, 3);
      expect(r.remaining_thickness_mm).toBeCloseTo(12, 3);
      expect(r.depth_mm).toBeCloseTo(6, 3);
      expect(r.shoulder_offset_mm).toBeCloseTo(10, 3);
      expect(r.mating).toBeUndefined();
      expect(r.corners?.length).toBe(1);
      expect(r.corners[0].corner_mm).toEqual([0, 0]);
      expect(r.corners[0].seam_end_mm).toEqual([10, 10]);
      expect(r.corners[0].partner_joint).toBe("top");
      expect(dxfs.has(l.layer)).toBe(true);
    }
    expect(south.est.rabbet.span_length_mm).toBeCloseTo(120, 3);
    expect(west.est.rabbet.span_length_mm).toBeCloseTo(70, 3);
    expect(south.est.rabbet.corners[0].partner_start_mm)
      .toEqual(west.est.rabbet.start_mm);
    expect(west.est.rabbet.corners[0].partner_start_mm)
      .toEqual(south.est.rabbet.start_mm);
    expect(man.layers.some((l) => l.layer.startsWith("POCKET")))
      .toBe(false);
    const flags = man.flags.filter((f) => f.includes("rabbet_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("corner");
    expect(flags.join(" ").toLowerCase()).toContain("unmeasured");
    expect(flagWith(man, "rabbet_not_flown")).toBeUndefined();
    expect(flagWith(man, "rabbet_ambiguous")).toBeUndefined();
  }, 120_000);

  test("opt-in bottom corner: both side-B measured meeting at corner, clearance unmeasured named", async () => {
    const { man } = await classify("cornerBottom", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    for (const l of th) {
      const r = l.est.rabbet;
      expect(r.joint).toBe("bottom");
      expect(r.edge).toBe("bottom");
      expect(l.layer).toContain("SIDE_B");
      expect(r.width_mm).toBeCloseTo(10.5, 3);
      expect(r.remaining_thickness_mm).toBeCloseTo(5.6, 3);
      expect(r.depth_mm).toBeCloseTo(12.4, 3);
      expect(r.mating).toBeUndefined();
      expect(r.corners?.length).toBe(1);
      expect(r.corners[0].corner_mm).toEqual([120, 70]);
      expect(r.corners[0].seam_end_mm).toEqual([109.5, 59.5]);
      expect(r.corners[0].partner_joint).toBe("bottom");
    }
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
    const flags = man.flags.filter((f) => f.includes("rabbet_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("corner");
    expect(flags.join(" ").toLowerCase()).toContain("side-b");
  }, 120_000);

  test("opt-in mixed corner: top+bottom measured, mating clearance measured as modeled", async () => {
    const { man } = await classify("cornerMixed", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const top = th.find((l) => l.est.rabbet.joint === "top")!;
    const bottom = th.find((l) => l.est.rabbet.joint === "bottom")!;
    expect(top.est.rabbet.span_length_mm).toBeCloseTo(120, 3);
    expect(bottom.est.rabbet.span_length_mm).toBeCloseTo(70, 3);
    for (const l of [top, bottom]) {
      const r = l.est.rabbet;
      expect(r.mating.clearance_mm).toBeCloseTo(0.4, 3);
      expect(r.mating.width_clearance_mm).toBeCloseTo(0.5, 3);
      expect(r.corners?.length).toBe(1);
      expect(r.corners[0].corner_mm).toEqual([0, 0]);
      expect(r.corners[0].seam_end_mm).toEqual([10.5, 10]);
    }
    expect(top.est.rabbet.corners[0].partner_joint).toBe("bottom");
    expect(bottom.est.rabbet.corners[0].partner_joint).toBe("top");
    expect(bottom.layer).toContain("SIDE_B");
    const flags = man.flags.filter((f) => f.includes("rabbet_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("corner");
    expect(flags.join(" ").toLowerCase()).toContain("clearance");
  }, 120_000);

  test("crib RA bit set flies corner; wrong bits never substituted", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "RA38.10W10.50H18.00", kind: "rabbet", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 10.5, profile_height_mm: 18,
          top_remaining_mm: 12, bottom_remaining_mm: 5.6,
          top_width_mm: 10, bottom_width_mm: 10.5,
        },
      ],
    });
    const { man } = await classify(
      "cornerTop", { rabbet: { fly: true } }, crib as Obj);
    expect(asLayers(man).length).toBe(2);
    expect(flagWith(man, "rabbet_detected")).toContain("crib");
    const wrong = validateToolCrib({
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
        {
          id: "CB16.00", kind: "core-box", dia_mm: 16,
          native_label: "16 mm",
        },
      ],
    });
    const no = await classify(
      "cornerTop", { rabbet: { fly: true } }, wrong as Obj);
    expect(asLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "rabbet_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/rabbet bit|tool|crib/);
  }, 180_000);

  test("hostile corner classify: no-tool/mismatch/partial/ambiguous/neighbour/interference/bottoming named pair-atomic, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["cornerTop", { rabbet: { fly: true } }, /tool|crib|rabbet bit/],
      ["cornerTop", { rabbet: { fly: true, ...BIT, top_width_mm: 9 } },
        /top width|mismatch/],
      ["cornerMismatch", FLY, /mismatch|width/],
      ["cornerThickMismatch", FLY, /mismatch|remaining/],
      ["cornerPartial", FLY, /partial|step|termination|span/],
      ["cornerAmbiguous", FLY, /adjacent|corner|truncation|ambiguous/],
      ["cornerNeighbourHole", FLY, /neighbour|hole|clearance/],
      ["cornerInterference",
        { rabbet: { fly: true, ...BIT, top_remaining_mm: 12.4, bottom_remaining_mm: 6 } },
        /interference|clearance|mate|mating/],
      ["cornerBottoming",
        { rabbet: { fly: true, ...BIT, bottom_width_mm: 9.5 } },
        /bottoming|width|clearance|mate|mating/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(asLayers(man).length).toBe(0);
      const flags = man.flags.filter((f) =>
        f.includes("rabbet_not_flown") ||
        f.includes("rabbet_ambiguous"));
      if (!flags.length) {
        throw new Error(
          `hostile corner case ${name}: no rabbet_not_flown/` +
          `ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flags.join(" ").toLowerCase()).toMatch(re);
      expect(flags.join(" ").toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
      console.log(
        `rabbet corner hostile ${name}: ${flags.length} named flag(s)` +
        (flags.length < 2 ? ` :: ${flags.join(" | ")}` : ""),
      );
    }
  }, 600_000);

  test("plain/halflap/tonguegroove controls unchanged opt-in, no rabbet flag", async () => {
    for (const name of ["halflap", "tonguegroove", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(asLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("rabbet"))).toBe(false);
    }
  }, 180_000);
});

describe("rabbet corner e2e", () => {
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

  test("top corner sheet no flip: both contours < profile, gcode+sim clean corner preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-corner-top", steps.get("cornerTop")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planRb = chosen(job).layers.filter(
      (l: Obj) => l.operation === "rabbet");
    expect(planRb.length).toBe(2);
    const ops = job.toolpaths.operations as Obj[];
    const rbIdx = ops.map((o, i) => o.operation === "rabbet" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(rbIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...rbIdx));
    for (const i of rbIdx) {
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("corner");
    }
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `rabbet corner top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
      "e2e-corner-off", steps.get("cornerTop")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "rabbet"))
      .toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("rabbet")))
      .toBe(false);
  }, 300_000);

  test("bottom corner sheet: both side-B < profile-B, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-corner-bottom", steps.get("sheetBottomCorner")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planRb = chosen(job).layers.filter(
      (l: Obj) => l.operation === "rabbet");
    if (planRb.length !== 2) {
      console.log("rabbet corner bottom flags: " + job.flags.filter(
        (f: string) => /rabbet|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planRb.length).toBe(2);
    expect(planRb.filter((l: Obj) => l.side === "B").length).toBe(2);
    const ops = job.toolpaths.operations as Obj[];
    const rbOps = ops.filter((o) => o.operation === "rabbet");
    expect(rbOps.length).toBe(2);
    expect(rbOps.filter((o) => o.side === "B").length).toBe(2);
    const profBIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    const rbBIdx = ops.map((o, i) =>
      o.operation === "rabbet" && o.side === "B" ? i : -1)
      .filter((i) => i >= 0);
    expect(profBIdx).toBeGreaterThan(Math.max(...rbBIdx));
    expect(job.flags.some((f: string) => f.includes("rabbet_not_flown")))
      .toBe(false);
    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `rabbet corner bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("mixed corner no flip: BOTH stripped+named pair-atomic, never side A alone", async () => {
    const { out } = await runJob(
      "e2e-corner-mixed-noflip", steps.get("cornerMixed")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const planRb = chosen(job).layers.filter(
      (l: Obj) => l.operation === "rabbet");
    expect(planRb.length).toBe(0);
    expect(job.layers.some((l: Obj) => l.operation === "rabbet"))
      .toBe(false);
    const strips = (job.flags as string[]).filter((f) =>
      f.includes("rabbet_not_flown"));
    console.log(`rabbet corner mixed no-flip strips: ${strips.length}`);
    expect(strips.length).toBeGreaterThanOrEqual(2);
    expect(strips.join(" ").toLowerCase()).toMatch(/flip|side-b|corner/);
  }, 300_000);

  test("mixed corner sheet: top side-A + bottom side-B < profiles, gcode+sim both setups clean clearance as modeled", async () => {
    const { out, ctx } = await runJob(
      "e2e-corner-mixed", steps.get("sheetMixedCorner")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planRb = chosen(job).layers.filter(
      (l: Obj) => l.operation === "rabbet");
    if (planRb.length !== 2) {
      console.log("rabbet corner mixed flags: " + job.flags.filter(
        (f: string) => /rabbet|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planRb.length).toBe(2);
    expect(planRb.filter((l: Obj) => l.side === "B").length).toBe(1);
    const ops = job.toolpaths.operations as Obj[];
    const rbOps = ops.filter((o) => o.operation === "rabbet");
    expect(rbOps.length).toBe(2);
    expect(rbOps.filter((o) => o.side === "B").length).toBe(1);
    const profBIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    const rbIdx = ops.map((o, i) => o.operation === "rabbet" ? i : -1)
      .filter((i) => i >= 0);
    expect(profBIdx).toBeGreaterThan(Math.max(...rbIdx));
    expect(job.flags.some((f: string) => f.includes("rabbet_not_flown")))
      .toBe(false);
    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `rabbet corner mixed e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile corner record + unpaired partner: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-corner-hostile", steps.get("cornerTop")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");
    for (const patch of [
      (r: Obj) => { r.corners[0].seam_end_mm = [5, 5]; },
      (r: Obj) => { r.corners[0].partner_width_mm = 9; },
      (r: Obj) => { r.corners[0].corner_mm = [30, 0]; },
      (r: Obj) => { r.corners = []; },
      (r: Obj) => {
        r.corners[0].partner_start_mm = [0, 20];
        r.corners[0].partner_end_mm = [0, 90];
      },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      patch(hostile.layers.find((l: Obj) => l.operation === "rabbet")
        .est.rabbet);
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/rabbet/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("rabbet");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in corner band: generator refuses by name pair-atomic", async () => {
    const { out, ctx } = await runJob(
      "e2e-corner-clamp", steps.get("cornerTop")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const th = job.layers.find((l: Obj) => l.operation === "rabbet");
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
      .rejects.toThrow(/rabbet.*clamp|clamp.*rabbet/i);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);
});
