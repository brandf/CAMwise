// v428chamferdetect — modeled edge chamfer detection + opt-in fly.
//
// Verify-first on base v4 43a0dd81 (probe, TMPDIR=tmp-scratch,
// node_modules copied from boundaryraster sibling, never bun
// install; brep fixtures below + kookabus P01/P02 read-only
// from the v4 bench tree):
// - chamfer45 plate (100x60x12, top-edge chamfer width 2 /
//   height 2): layers [PROFILE_THRU] only, PROFILE bbox
//   [2,2,98,58] — the silhouette is the TOP outline, so the
//   profile is undersized by the chamfer width on every side;
//   flags PROFILE OUTLINE DIFFERS (top 5376 vs bottom 6000)
//   + VERTICAL WALLS EXTEND 2.00 + POST-PROCESS chamfer
//   45 deg, 2.00 mm tall at outer top edge (x4, router_table).
//   The modeled chamfer is manual post work AND the part
//   would be cut 2 mm small per side.
// - chamfer60 (width 1.732 / height 3, included angle 60):
//   same shape, post chamfer 60 deg, 3.00 mm tall.
// - bottom chamfer: post chamfer at outer BOTTOM edge.
// - full-height taper (inset 3 over 12): post chamfer 76 deg,
//   12.00 mm tall at outer edge — misnamed a chamfer today.
// - fillet R2 all edges: fillet/roundover post entries.
// - kookabus P01/P02: PROFILE OUTLINE DIFFERS + fillet /
//   pocket-floor chamfer post entries; no clean outer
//   straight chamfer (P02 one 0.60 mm outer-top chamfer face
//   among fillet/sculpted faces) — not a flyable contour.
// - plain plate: PROFILE_THRU, no flags (byte-identical
//   control). chamfer config is not a known key today.
//
// Slice shape (M2): opt-in ONLY (config chamfer.fly=true,
// default off byte-identical). The classifier measures a
// straight top-edge chamfer from the slanted planar faces
// (uniform height + angle, top contour = top face outer
// wire, width = height*tan(angle from vertical), validated
// against the wall footprint), names chamfer_detected with
// width/height/angles + contour source, corrects the
// profile to the wall outline (top contour expanded by the
// width — the undersized-profile fix, named in the flag),
// and emits a CHAMFER layer (operation "chamfer") on the top
// contour ONLY when a matching V-bit is named in config
// (chamfer.vbit_angle_deg/vbit_dia_mm) or found in the tool
// crib — included angle within tolerance (default 2 deg),
// reach (height+tip margin)*tan(half) <= bit radius.
// No matching tool / angle mismatch / wider than reach:
// chamfer_not_flown named with the
// remedy, post-processing entry stands, never invented
// tool data. Fillet / taper / non-uniform chamfer:
// chamfer_ambiguous named, no layer guessed. The generator
// flies the V-bit axis on the top contour offset outward so
// the cone surface lands on the chamfer faces (tip margin
// below the chamfer bottom); sim-verify F + stock overlay
// carry the chamfer surface, so gouge/extra/oopsie read
// against the modeled solid.
//
// E2E LEG: chamfered plate -> plan (CHAMFER layer, V-bit
// from config) -> toolpaths -> gcode verified -> sim clean
// (gouge 0, failed probes 0, oopsie 0, extra decomposed);
// default-off leg byte-identical to the base classification
// (undersized profile + post entry, no chamfer layer/flag).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/chamfer_detect.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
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
import { runProgram } from "../design/run_program.ts";
import {
  cmdGcode, cmdSim, cmdPlan, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

let root = "";
let progDir = "";
const steps = new Map<string, string>();
let kernel: Kernel;
const teardown = createKernelTeardown();

// Rect-stack solid: levels [z, inset] (uniform) or
// [z, [left, bottom, right, top]] insets per side.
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

const PROGRAMS: Record<string, string> = {
  // 45 deg face (width 2, height 2) => 90 deg included V-bit.
  chamfer45: `import { unwrap, polygon, solid } from "brepjs";\n${STACK_FN}\nexport const partName = "Chamfer45";\nexport default function build() { return stackSolid(100, 60, [[0, 0], [10, 0], [12, 2]]); }`,
  // Width 1.732, height 3 => 30 deg from vertical, 60 included.
  chamfer60: `import { unwrap, polygon, solid } from "brepjs";\n${STACK_FN}\nexport const partName = "Chamfer60";\nexport default function build() { return stackSolid(100, 60, [[0, 0], [9, 0], [12, 1.7320508075688772]]); }`,
  bottom: `import { unwrap, polygon, solid } from "brepjs";\n${STACK_FN}\nexport const partName = "ChamferBot";\nexport default function build() { return stackSolid(100, 60, [[0, 2], [2, 0], [12, 0]]); }`,
  taper: `import { unwrap, polygon, solid } from "brepjs";\n${STACK_FN}\nexport const partName = "Taper";\nexport default function build() { return stackSolid(100, 60, [[0, 0], [12, 3]]); }`,
  // Non-uniform: x sides width 2, y sides width 3, height 2.
  nonuniform: `import { unwrap, polygon, solid } from "brepjs";\n${STACK_FN}\nexport const partName = "ChamferNonUni";\nexport default function build() { return stackSolid(100, 60, [[0, 0], [10, 0], [12, [2, 3, 2, 3]]]); }`,
  // Wide: width 8, height 8 — past a 12.7 mm bit's reach.
  wide: `import { unwrap, polygon, solid } from "brepjs";\n${STACK_FN}\nexport const partName = "ChamferWide";\nexport default function build() { return stackSolid(100, 60, [[0, 0], [4, 0], [12, 8]]); }`,
  fillet: `import { box, fillet, unwrap } from "brepjs";\nexport const partName = "Fillet";\nexport default function build() { return unwrap(fillet(box(100, 60, 12), 2)); }`,
  plain: `import { box } from "brepjs";\nexport const partName = "Plain";\nexport default function build() { return box(100, 60, 12); }`,
};

const FLY90 = { chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 } };

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "chamferdetect-"));
  progDir = mkdtempSync(join(REPO, ".chamferdetect-prog-"));
  for (const [name, src] of Object.entries(PROGRAMS)) {
    const prog = join(progDir, `${name}.brep.ts`);
    writeFileSync(prog, src);
    const step = join(root, `${name}.step`);
    await runProgram(prog, { stepPath: step });
    steps.set(name, step);
  }
  kernel = await createKernel();
}, 120_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
  if (progDir) rmSync(progDir, { recursive: true, force: true });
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

const layerNames = (man: PartManifest) => man.layers.map((l) => l.layer);
const chamferLayer = (man: PartManifest) =>
  man.layers.find((l) => l.operation === "chamfer") as Obj | undefined;
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));

describe("chamfer detection (v428chamferdetect)", () => {
  test("config: chamfer.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 } },
      "test",
    ) as Obj;
    expect(ok.chamfer.fly).toBe(true);
    expect(() =>
      validatePreferences({ chamfer: { fly: "yes" } }, "test"),
    ).toThrow(/chamfer/);
    expect(() =>
      validatePreferences(
        { chamfer: { fly: true, vbit_angle_deg: 190 } },
        "test",
      ),
    ).toThrow(/chamfer/);
    expect(() =>
      validatePreferences(
        { chamfer: { fly: true, vbit_dia_mm: -1 } },
        "test",
      ),
    ).toThrow(/chamfer/);
  });

  test("default off: base classification byte-identical (no layer, no flag)", async () => {
    const { man } = await classify("chamfer45");
    expect(layerNames(man)).toEqual(["PROFILE_THRU"]);
    // Undersized profile stands when not opted in (base pin).
    expect((man.layers[0]!.est as Obj).bbox_mm).toEqual([2, 2, 98, 58]);
    expect(man.flags.some((f) => f.includes("chamfer_detected"))).toBe(false);
    expect(man.flags.some((f) => f.includes("chamfer_not_flown"))).toBe(false);
    expect(man.flags.some((f) => f.includes("chamfer_ambiguous"))).toBe(false);
    expect(
      man.post_process.some(
        (p) => p.feature === "chamfer" && p.location === "outer top edge",
      ),
    ).toBe(true);
  }, 60_000);

  test("opt-in + config V-bit: CHAMFER layer, profile corrected to wall, post consumed", async () => {
    const { man, dxfs } = await classify("chamfer45", FLY90);
    const ch = chamferLayer(man);
    expect(ch).toBeDefined();
    expect(ch!.layer).toContain("CHAMFER");
    // Top contour 96x56 (the chamfer's top edge), not the wall.
    expect(ch!.est.bbox_mm).toEqual([2, 2, 98, 58]);
    expect(ch!.est.vbit_angle_deg).toBe(90);
    expect(ch!.est.vbit_dia_mm).toBeCloseTo(12.7, 3);
    expect(ch!.est.chamfer_edge.width_mm).toBeCloseTo(2, 3);
    expect(ch!.est.chamfer_edge.height_mm).toBeCloseTo(2, 3);
    expect(dxfs.has(ch!.layer)).toBe(true);
    // Profile corrected to the wall outline 100x60.
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag).toContain("2.00");
    expect(flag!.toLowerCase()).toContain("top");
    // Flown chamfer consumes the router-table post entry.
    expect(
      man.post_process.some(
        (p) => p.feature === "chamfer" && p.location === "outer top edge",
      ),
    ).toBe(false);
  }, 60_000);

  test("60 deg included: matching 60 deg bit flies, 90 deg bit does not", async () => {
    const on = await classify("chamfer60", {
      chamfer: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 },
    });
    const ch = chamferLayer(on.man);
    expect(ch).toBeDefined();
    expect(ch!.est.chamfer_edge.width_mm).toBeCloseTo(1.732, 2);
    expect(ch!.est.chamfer_edge.height_mm).toBeCloseTo(3, 3);
    const off = await classify("chamfer60", FLY90);
    expect(chamferLayer(off.man)).toBeUndefined();
    expect(flagWith(off.man, "chamfer_not_flown")).toBeDefined();
  }, 60_000);

  test("opt-in, no tool named and none in crib: NOT FLOWN named, post stands", async () => {
    const { man } = await classify("chamfer45", { chamfer: { fly: true } });
    expect(chamferLayer(man)).toBeUndefined();
    const flag = flagWith(man, "chamfer_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/v-bit|vbit|tool/);
    expect(
      man.post_process.some(
        (p) => p.feature === "chamfer" && p.location === "outer top edge",
      ),
    ).toBe(true);
    // Detection still corrects the undersized profile.
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
  }, 60_000);

  test("crib V-bit flies without config tool data", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "VB90-12.70", kind: "v-bit", dia_mm: 12.7,
          native_label: "12.70 mm", angle_deg: 90,
        },
      ],
    });
    const { man } = await classify(
      "chamfer45",
      { chamfer: { fly: true } },
      crib as Obj,
    );
    const ch = chamferLayer(man);
    expect(ch).toBeDefined();
    expect(ch!.est.vbit_angle_deg).toBe(90);
    expect(ch!.est.vbit_dia_mm).toBeCloseTo(12.7, 3);
    expect(flagWith(man, "chamfer_detected")).toContain("crib");
  }, 60_000);

  test("angle mismatch: NOT FLOWN named with both angles", async () => {
    const { man } = await classify("chamfer45", {
      chamfer: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 },
    });
    expect(chamferLayer(man)).toBeUndefined();
    const flag = flagWith(man, "chamfer_not_flown");
    expect(flag).toBeDefined();
    expect(flag).toContain("90");
    expect(flag).toContain("60");
  }, 60_000);

  test("chamfer wider than bit reach: NOT FLOWN named", async () => {
    const { man } = await classify("wide", FLY90);
    expect(chamferLayer(man)).toBeUndefined();
    const flag = flagWith(man, "chamfer_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/reach|radius|diameter|dia/);
  }, 60_000);

  test("bottom-edge chamfer: SIDE_B layer proposed, never flown from top", async () => {
    // v428chamfersideb supersedes the classify-time
    // refusal: the bottom chamfer measures like the top
    // and proposes a CHAMFER_SIDE_B layer; plan synthesis
    // flies it only in a ready flip setup, else strips it
    // and names chamfer_not_flown (chamfer_side_b.test.ts).
    const { man } = await classify("bottom", FLY90);
    const ch = chamferLayer(man);
    expect(ch).toBeDefined();
    expect(ch!.layer).toContain("SIDE_B");
    expect(ch!.est.chamfer_edge.edge).toBe("bottom");
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(
      man.post_process.some(
        (p) => p.feature === "chamfer" && p.location === "outer bottom edge",
      ),
    ).toBe(false);
  }, 60_000);

  test("fillet edge: ambiguous named, no layer guessed", async () => {
    const { man } = await classify("fillet", FLY90);
    expect(chamferLayer(man)).toBeUndefined();
    expect(flagWith(man, "chamfer_ambiguous")).toBeDefined();
    expect(flagWith(man, "chamfer_ambiguous")!.toLowerCase()).toContain("fillet");
  }, 60_000);

  test("full-height taper: ambiguous named as taper, no layer guessed", async () => {
    const { man } = await classify("taper", FLY90);
    expect(chamferLayer(man)).toBeUndefined();
    const flag = flagWith(man, "chamfer_ambiguous");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("taper");
  }, 60_000);

  test("non-uniform chamfer: ambiguous named, no layer guessed", async () => {
    const { man } = await classify("nonuniform", FLY90);
    expect(chamferLayer(man)).toBeUndefined();
    expect(flagWith(man, "chamfer_ambiguous")).toBeDefined();
  }, 60_000);

  test("plain plate opt-in: unchanged, no chamfer flag", async () => {
    const { man } = await classify("plain", FLY90);
    expect(layerNames(man)).toEqual(["PROFILE_THRU"]);
    expect(man.flags).toEqual([]);
    expect(man.post_process).toEqual([]);
  }, 60_000);
});

describe("chamfer fly e2e (plate -> plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "flown: V-bit chamfer + wall profile, sim clean; default off: no chamfer",
    async () => {
      const step = steps.get("chamfer45")!;
      const run = async (name: string, cfg: Obj) => {
        const cfgPath = join(root, `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify(cfg));
        const home = join(root, "home");
        mkdirSync(home, { recursive: true });
        const out = join(root, name);
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step, out, mode: "full" });
        await cmdToolpaths(ctx, { job_dir: out });
        const job = JSON.parse(
          readFileSync(join(out, "job.json"), "utf-8"),
        ) as Obj;
        return { out, job, ctx };
      };
      const base = { toolplan: { tool_change_seconds: 120 } };
      const on = await run("e2e-on", { ...base, ...FLY90 });
      const off = await run("e2e-off", base);

      const ch = on.job.layers.find((l: Obj) => l.operation === "chamfer");
      expect(ch).toBeDefined();
      expect(
        on.job.flags.some((f: string) => f.includes("chamfer_detected")),
      ).toBe(true);
      const chosen = on.job.tool_plan.plans.find(
        (p: Obj) => p.id === on.job.tool_plan.chosen,
      );
      const planCh = chosen.layers.find((l: Obj) => l.operation === "chamfer");
      expect(planCh).toBeDefined();
      expect(planCh.kind).toBe("v-bit");
      // Chamfer flies before the profile separates the part.
      const ops = on.job.toolpaths.operations as Obj[];
      const chIdx = ops.findIndex((o) => o.operation === "chamfer");
      const profIdx = ops.findIndex((o) => o.operation === "profile");
      expect(chIdx).toBeGreaterThanOrEqual(0);
      expect(ops[chIdx]!.moves.length).toBeGreaterThan(0);
      expect(chIdx).toBeLessThan(profIdx);

      await cmdSim(on.ctx, { job_dir: on.out, verify: true });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
      const sim = simVerifyEnvelope(on.out) as Obj;
      console.log(
        `chamfer e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes} ` +
          `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
          `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3} ` +
          `error ${sim.validation?.parts?.[0]?.error}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
      expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

      expect(
        off.job.layers.some((l: Obj) => l.operation === "chamfer"),
      ).toBe(false);
      expect(
        off.job.flags.some((f: string) => f.includes("chamfer_detected")),
      ).toBe(false);
      expect(existsSync(join(off.out, "job.json"))).toBe(true);
    },
    300_000,
  );
});
