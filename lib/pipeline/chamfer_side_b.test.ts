// v428chamfersideb — bottom-edge chamfer flown in the
// side-B setup (Round 14 origination).
//
// Verify-first on base v4 d1ab6a88 (v428chamferdetect
// landed): a modeled bottom-edge chamfer is measured only
// enough to name chamfer_not_flown "side-B work" even when
// the job already flips for bottom pockets/drills and the
// side-B setup exposes that face; top+bottom chamfer on
// one part names only the top (the bottom branch is an
// else-if) and the profile silhouette is the inset
// top/bottom outline, undersized by the chamfer width.
//
// Slice shape (M2): opt-in only (same chamfer.fly config,
// default off byte-identical). The classifier measures a
// straight bottom-edge chamfer exactly like the top one
// (uniform slanted planar faces, contour = bottom face
// outer wire, width = height*tan(face angle), wall =
// contour expanded by width validated against the solid
// bbox + face-area coverage + centre offset; non-uniform /
// partial / ledge named chamfer_ambiguous), corrects the
// profile to the wall outline whether flown or not, and
// emits a CHAMFER_SIDE_B layer (est.chamfer_edge.edge =
// "bottom") only with a matching config/crib V-bit (angle
// + reach, tool data never invented; otherwise
// chamfer_not_flown named, post stands). Plan synthesis
// flies it ONLY in a real ready flip setup whose sheet
// already carries flown side-B work: plan side B, ranked
// before the side-B profile, generator mirrors the
// contour through the flip datum with the tip below the
// chamfer bottom in the flipped frame, tab cap priced
// against the chamfer slope, registration-hole / neighbour
// / clamp collisions named. No flip setup (or flip
// refused, or a colliding registration hole): the layer is
// removed from job + plans and chamfer_not_flown names the
// remedy (add second-side work / enlarge stock, or the
// router table) — never flown from side A, never guessed.
//
// E2E LEG: two-sided part (bottom chamfer + bottom pocket)
// + plain neighbour -> plan (chamfer side B before side-B
// profile) -> guides -> toolpaths both setups -> gcode
// both setups verified -> sim verify clean both frames
// (gouge 0, failed probes 0, side_b_sim pass). Hostile:
// bottom chamfer with no flip setup named not flown, no
// chamfer operation; default-off byte-identical control.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/chamfer_side_b.test.ts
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
import { runProgram } from "../design/run_program.ts";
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
let progDir = "";
let home = "";
const steps = new Map<string, string>();
let kernel: Kernel;
const teardown = createKernelTeardown();

const STACK_FN = `
function stackSolid(W, D, levels) {
  const rect = (ins, z) => {
    const a = Array.isArray(ins) ? ins : [ins, ins, ins, ins];
    return [[a[0], a[1], z], [W - a[2], a[1], z],
            [W - a[2], D - a[3], z], [a[0], D - a[3], z]];
  };
  const faces = [];
  const r0 = rect(levels[0][1], levels[0][0]);
  faces.push(unwrap(polygon([r0[0], r0[3], r0[2], r0[1]])));
  const rT = rect(levels[levels.length - 1][1], levels[levels.length - 1][0]);
  faces.push(unwrap(polygon(rT)));
  for (let l = 0; l < levels.length - 1; l++) {
    const a = rect(levels[l][1], levels[l][0]);
    const b = rect(levels[l + 1][1], levels[l + 1][0]);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      faces.push(unwrap(polygon([a[i], a[j], b[j], b[i]])));
    }
  }
  return unwrap(solid(faces));
}`;
// Bottom pocket 30x20 depth 4 centred (50,30): box z -1..4.
const POCKET_CUT = `unwrap(cut(SOLID, box(30, 20, 5, { at: [50, 30, 1.5] })))`;

const PROGRAMS: Record<string, string> = {
  bottom: `import { unwrap, polygon, solid } from "brepjs";\n${STACK_FN}\nexport const partName = "ChamferBot";\nexport default function build() { return stackSolid(100, 60, [[0, 2], [2, 0], [12, 0]]); }`,
  bottomPocket: `import { unwrap, polygon, solid, box, cut } from "brepjs";\n${STACK_FN}\nexport const partName = "ChamferBotPocket";\nexport default function build() { const SOLID = stackSolid(100, 60, [[0, 2], [2, 0], [12, 0]]); return ${POCKET_CUT}; }`,
  bothPocket: `import { unwrap, polygon, solid, box, cut } from "brepjs";\n${STACK_FN}\nexport const partName = "ChamferBoth";\nexport default function build() { const SOLID = stackSolid(100, 60, [[0, 2], [2, 0], [10, 0], [12, 2]]); return ${POCKET_CUT}; }`,
  bottomNonuniform: `import { unwrap, polygon, solid } from "brepjs";\n${STACK_FN}\nexport const partName = "ChamferBotNonUni";\nexport default function build() { return stackSolid(100, 60, [[0, [2, 3, 2, 3]], [2, 0], [12, 0]]); }`,
  plain: `import { box } from "brepjs";\nexport const partName = "Plain";\nexport default function build() { return box(50, 40, 12); }`,
};

const FLY90 = { chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 } };

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "chamfersideb-"));
  progDir = mkdtempSync(join(REPO, ".chamfersideb-prog-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  for (const [name, src] of Object.entries(PROGRAMS)) {
    const prog = join(progDir, `${name}.brep.ts`);
    writeFileSync(prog, src);
    const step = join(root, `${name}.step`);
    await runProgram(prog, { stepPath: step });
    steps.set(name, step);
  }
  kernel = await createKernel();
  // Two-part sheets: chamfered part + plain neighbour.
  const load = (p: string) => {
    const bytes = readFileSync(p);
    return kernel.importStep(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
  };
  for (const [sheet, part] of [["sheetTwoSided", "bottomPocket"], ["sheetNoFlip", "bottom"]] as const) {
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
  if (progDir) rmSync(progDir, { recursive: true, force: true });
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

const chamferLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "chamfer") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));

describe("bottom chamfer detection (v428chamfersideb)", () => {
  test("default off: byte-identical control (no layer, no flag, post stands)", async () => {
    const man = await classify("bottomPocket");
    expect(chamferLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("chamfer_"))).toBe(false);
    expect(man.post_process.some(
      (p) => p.feature === "chamfer" && p.location === "outer bottom edge",
    )).toBe(true);
  }, 60_000);

  test("opt-in + matching V-bit: SIDE_B chamfer layer measured, profile wall, post consumed", async () => {
    const man = await classify("bottomPocket", FLY90);
    const chs = chamferLayers(man);
    expect(chs.length).toBe(1);
    const ch = chs[0]!;
    expect(ch.layer).toContain("CHAMFER");
    expect(ch.layer).toContain("SIDE_B");
    // Bottom contour 96x56, not the wall.
    expect(ch.est.bbox_mm).toEqual([2, 2, 98, 58]);
    expect(ch.est.chamfer_edge.edge).toBe("bottom");
    expect(ch.est.chamfer_edge.width_mm).toBeCloseTo(2, 3);
    expect(ch.est.chamfer_edge.height_mm).toBeCloseTo(2, 3);
    expect(ch.est.chamfer_edge.contour_source).toContain("bottom");
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(man.post_process.some(
      (p) => p.feature === "chamfer" && p.location === "outer bottom edge",
    )).toBe(false);
  }, 60_000);

  test("opt-in, no tool: NOT FLOWN named, post stands, profile corrected", async () => {
    const man = await classify("bottom", { chamfer: { fly: true } });
    expect(chamferLayers(man)).toEqual([]);
    const flag = flagWith(man, "chamfer_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toMatch(/v-bit|vbit|tool/);
    expect(man.post_process.some(
      (p) => p.feature === "chamfer" && p.location === "outer bottom edge",
    )).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
  }, 60_000);

  test("top+bottom chamfer same part: both layers, profile wall outline", async () => {
    const man = await classify("bothPocket", FLY90);
    const chs = chamferLayers(man);
    expect(chs.length).toBe(2);
    expect(chs.some((c) => c.est.chamfer_edge.edge === "bottom")).toBe(true);
    expect(chs.some((c) => c.est.chamfer_edge.edge !== "bottom")).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
    expect(man.post_process.some((p) => p.feature === "chamfer")).toBe(false);
  }, 60_000);

  test("angle mismatch bottom: NOT FLOWN named with both angles", async () => {
    const man = await classify("bottom", {
      chamfer: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 },
    });
    expect(chamferLayers(man)).toEqual([]);
    const flag = flagWith(man, "chamfer_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag).toContain("90");
    expect(flag).toContain("60");
  }, 60_000);

  test("non-uniform bottom chamfer: ambiguous named, no layer guessed", async () => {
    const man = await classify("bottomNonuniform", FLY90);
    expect(chamferLayers(man)).toEqual([]);
    const flag = flagWith(man, "chamfer_ambiguous");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
  }, 60_000);
});

describe("bottom chamfer side-B e2e", () => {
  async function runJob(name: string, step: string, cfg: Obj) {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, { step, out, mode: "full", material: "240x140x12" });
    return { out, ctx };
  }
  const readJob = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;

  test("two-sided: chamfer flies side B before profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-two", steps.get("sheetTwoSided")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY90 },
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const chosen = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
    const planCh = chosen.layers.find((l: Obj) => l.operation === "chamfer");
    expect(planCh).toBeDefined();
    expect(planCh.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const chIdx = ops.findIndex((o) => o.operation === "chamfer");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planCh.layer.split("__")[0]),
    );
    expect(chIdx).toBeGreaterThanOrEqual(0);
    expect(ops[chIdx]!.side).toBe("B");
    expect(ops[chIdx]!.moves.length).toBeGreaterThan(0);
    // Flipped frame: former bottom face at stock top 12,
    // tip 0.25 below the chamfer bottom (12-2-0.25).
    expect(ops[chIdx]!.z_top_mm).toBeCloseTo(12, 3);
    expect(ops[chIdx]!.z_bottom_mm).toBeCloseTo(9.75, 3);
    expect(profIdx).toBeGreaterThan(chIdx);
    // Registration drilled side A before the flip.
    expect(ops.some((o) => o.layer.startsWith("FLIP_REGISTRATION") && o.side === "A")).toBe(true);
    expect(job.flags.some((f: string) =>
      f.includes("chamfer_not_flown") && f.toLowerCase().includes("bottom"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    const sideB = gcodeFiles.find((f) => f.includes("side-b"));
    const sideA = gcodeFiles.find((f) => f.includes("side-a"));
    expect(sideA).toBeDefined();
    expect(sideB).toBeDefined();
    expect(readFileSync(join(out, "gcode", sideB!), "utf-8")).toContain("VB90-12.70");
    expect(readFileSync(join(out, "gcode", sideA!), "utf-8")).not.toContain("VB90-12.70");

    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `chamfer side-B e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("hostile no flip setup: NOT FLOWN named with remedy, no chamfer cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("sheetNoFlip")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY90 },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find(
      (f) => f.includes("chamfer_not_flown") && f.toLowerCase().includes("bottom"),
    );
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b|router/);
    expect(job.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    const chosen = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
    expect(chosen.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "chamfer")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);
});

describe("bottom chamfer synthesis hostile (unit)", () => {
  // Fabricated two-sided job: bottom pocket flies side B,
  // bottom chamfer layer priced in the plan. Registration
  // hole / tab band decide flown vs stripped+ named.
  function synthetic(hole: [number, number], chamferH: number) {
    const job: Obj = {
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 12, segment_count: 4, est: {},
        },
        {
          layer: `P01__CHAMFER_SIDE_B_W2.00_H${chamferH.toFixed(2)}`,
          part: "P01", operation: "chamfer",
          start_depth: 0, cut_depth: chamferH + 0.25, segment_count: 4,
          est: {
            bbox_mm: [22, 22, 118, 78],
            vbit_angle_deg: 90, vbit_dia_mm: 12.7,
            chamfer_edge: {
              width_mm: 2, height_mm: chamferH,
              face_angle_from_vertical_deg: 45,
              included_angle_deg: 90, tip_margin_mm: 0.25,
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
        id: "VB90-12.70", kind: "v-bit", dia_mm: 12.7, angle_deg: 90,
        name: "VB", feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
        stepdown_mm: 3, stepover_mm: 5, tool_number: 2,
      }],
      layers: [
        {
          layer: job.layers[1].layer, operation: "chamfer", kind: "v-bit",
          tool_id: "VB90-12.70", seconds: 10, allowance_mm: 0,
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
    // Wall bbox [20,20,120,80]; hole (18,50) is 2 mm from
    // the wall, groove extent 2.50 + pin radius 3 = 5.50.
    const { job, plan } = synthetic([18, 50], 2);
    synthesizeSideB(job as never, [plan as never]);
    expect(job.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    expect(plan.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    const flag = job.flags.find((f: string) => f.includes("chamfer_not_flown"));
    expect(flag).toBeDefined();
    expect(flag).toContain("registration hole");
    // Side-B pocket program still flies.
    expect(plan.layers.some((l: Obj) => l.layer.includes("SIDE_B_POCKET"))).toBe(true);
  });

  test("chamfer taller than tab band: stripped + named; clear hole flies side B", () => {
    const tall = synthetic([5, 5], 3.5);
    synthesizeSideB(tall.job as never, [tall.plan as never]);
    expect(tall.job.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    expect(tall.job.flags.some((f: string) =>
      f.includes("chamfer_not_flown") && f.includes("tab"))).toBe(true);

    const ok = synthetic([5, 5], 2);
    synthesizeSideB(ok.job as never, [ok.plan as never]);
    const planCh = ok.plan.layers.find((l: Obj) => l.operation === "chamfer");
    expect(planCh).toBeDefined();
    expect(planCh.side).toBe("B");
    const profIdx = ok.plan.layers.findIndex((l: Obj) => l.operation === "profile");
    expect(ok.plan.layers.indexOf(planCh)).toBeLessThan(profIdx);
    expect(ok.job.flags.some((f: string) => f.includes("SIDE-B CHAMFER FLOWN"))).toBe(true);
  });
});
