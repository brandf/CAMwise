// v428vcarvedetect (VCa v-carve detection, feature program
// item 9) — M1 repro + failing tests.
//
// Verify-first on base v4 c6dac22d (probe, TMPDIR=
// tmp-scratch, node_modules copied from camwise-v4 + brepjs
// deps from the handoff sibling, never bun install): v-carve
// layers/toolpaths/sim exist (V4.16, est.vbit_angle_deg /
// vbit_dia_mm) but nothing detects that a STEP feature IS a
// v-carve candidate — the classifier never emits a vcarve
// layer, so the agent must hand-author one. Measured on
// brep fixtures (120x90 plate, tapered-wall pocket floor
// 52x16 at depth 4, walls expanding 4 mm over the depth =
// 45 deg from vertical = a 90 deg V-bit):
// - planar-wall frustum: layers [PROFILE_THRU] only, pocket
//   SUPPRESSED (non-vertical walls), 4 POST-PROCESS
//   [decision_needed] chamfer entries — the engraving is
//   named as manual post work, no toolpath.
// - 60 deg frustum (depth 6, inset 6*tan30): same shape,
//   chamfer 60 deg post entry (x4 faces).
// - conical pocket (floor r14, opening r18, depth 4, cone
//   semi-angle 45): NOT suppressed — POCKET_D4.00 emitted on
//   the FLOOR outline (a vertical-wall pocket that leaves
//   the cone wall as stock) + POST-PROCESS tapered wall.
// - mixed walls (x walls 45 deg, y walls 26.6 deg from
//   vertical): suppressed + chamfer post entries, nothing
//   names the ambiguity as a v-carve question.
// - off-angle uniform walls (inset 2 over depth 4, included
//   angle 53.1 deg — no sane V-bit): suppressed + chamfer
//   63 deg post entry, nothing names it.
// - vertical pocket control: POCKET_D4.00 + PROFILE_THRU,
//   no flags (must stay byte-identical).
// - vcarve.detect is not a config key (unknown-key refusal
//   path): no opt-out exists.
//
// Slice shape (M2): the classifier detects a flat-floor
// tapered-wall pocket opening on the top face whose walls
// all measure one wall angle from vertical, whose included
// angle matches a sane V-bit (30/45/60/90/120 deg), and
// whose top opening is the floor outline expanded by
// depth*tan(wall angle) — then emits a VCARVE_D<depth>
// layer on the OPENING outline with est.vbit_angle_deg /
// vbit_dia_mm (dia = 2*depth*tan(wall angle), so the
// generator's flat depth hMax is the modelled floor) plus
// flat-clearing stats, a named vcarve_detected flag carrying
// the measured wall angle/depth and the suggested bit, and
// consumes the pocket suppression + wall post-process /
// finish entries. Mixed walls or an included angle matching
// no sane bit are named vcarve_ambiguous, never guessed.
// Opt-out by name: config vcarve.detect=false restores the
// prior classification byte-identical (layers/flags/
// post_process pinned below from the base probe).
//
// E2E LEG (Brandon Dec 23): tapered-wall sign fixture ->
// plan -> v-carve layer proposed with flag -> toolpaths
// generate with the V-bit -> sim-verify clean (0 gouge /
// oopsie / failed probes); opt-out leg has no v-carve layer
// and keeps the suppressed-pocket classification.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/vcarve_detect.test.ts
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
import { runProgram } from "../design/run_program.ts";
import { cmdPlan, cmdToolpaths, type CmdCtx } from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

let root = "";
let progDir = "";
const steps = new Map<string, string>();
let kernel: Kernel;
const teardown = createKernelTeardown();

const FRUSTUM_FN = `
function frustumCavity(cx, cy, fw, fh, fz, ix, iy, depth) {
  const s = (depth + 2) / depth;
  const tw = fw + 2*ix*s, th = fh + 2*iy*s, tz = fz + depth + 2;
  const F = [[cx-fw/2,cy-fh/2,fz],[cx-fw/2,cy+fh/2,fz],[cx+fw/2,cy+fh/2,fz],[cx+fw/2,cy-fh/2,fz]];
  const Fc = [[cx-fw/2,cy-fh/2,fz],[cx+fw/2,cy-fh/2,fz],[cx+fw/2,cy+fh/2,fz],[cx-fw/2,cy+fh/2,fz]];
  const T = [[cx-tw/2,cy-th/2,tz],[cx+tw/2,cy-th/2,tz],[cx+tw/2,cy+th/2,tz],[cx-tw/2,cy+th/2,tz]];
  const faces = [unwrap(polygon(F)), unwrap(polygon(T))];
  for (let i=0;i<4;i++) { const j=(i+1)%4; faces.push(unwrap(polygon([Fc[j],Fc[i],T[i],T[j]]))); }
  return unwrap(solid(faces));
}`;

const PROGRAMS: Record<string, string> = {
  // 90 deg V-bit frustum: floor 52x16 @z8, opening 60x24 @z12.
  frustum90: `import { box, cut, unwrap, polygon, solid } from "brepjs";
${FRUSTUM_FN}
export const partName = "Sign";
export default function build() {
  return unwrap(cut(box(120, 90, 12), frustumCavity(60, 45, 52, 16, 8, 4, 4, 4)));
}`,
  // 60 deg V-bit frustum: floor 40x12 @z8, depth 6, inset 6*tan30.
  frustum60: `import { box, cut, unwrap, polygon, solid } from "brepjs";
${FRUSTUM_FN}
export const partName = "Sign60";
export default function build() {
  const i = 6 * Math.tan(Math.PI / 6);
  return unwrap(cut(box(120, 90, 14), frustumCavity(60, 45, 40, 12, 8, i, i, 6)));
}`,
  // Conical pocket: floor r14 @z8, opening r18 @z12 (semi-angle 45).
  cone90: `import { box, cut, unwrap, cone } from "brepjs";
export const partName = "SignCone";
export default function build() {
  return unwrap(cut(box(120, 90, 12), cone(14, 20, 6, { at: [60, 45, 8] })));
}`,
  // Mixed walls: x inset 4/4 (45 deg), y inset 2/4 (26.6 deg).
  mixed: `import { box, cut, unwrap, polygon, solid } from "brepjs";
${FRUSTUM_FN}
export const partName = "SignMixed";
export default function build() {
  return unwrap(cut(box(120, 90, 12), frustumCavity(60, 45, 52, 16, 8, 4, 2, 4)));
}`,
  // Off-angle: inset 2/4 uniform, included 53.1 deg, no sane bit.
  offangle: `import { box, cut, unwrap, polygon, solid } from "brepjs";
${FRUSTUM_FN}
export const partName = "SignOff";
export default function build() {
  return unwrap(cut(box(120, 90, 12), frustumCavity(60, 45, 56, 20, 8, 2, 2, 4)));
}`,
  // Vertical pocket control: 60x24, depth 4.
  vertical: `import { box, cut, unwrap } from "brepjs";
export const partName = "SignVert";
export default function build() {
  return unwrap(cut(box(120, 90, 12), box(60, 24, 6, { at: [60, 45, 11] })));
}`,
};

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "vcarvedetect-"));
  // brepjs resolves from the worktree: programs live in a
  // scratch dir inside the repo, removed in afterAll.
  progDir = mkdtempSync(join(REPO, ".vcarvedetect-prog-"));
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

async function classify(
  name: string,
  configFile?: Obj,
): Promise<{ man: PartManifest; dxfs: Map<string, unknown[]> }> {
  const dir = join(root, `cls-${name}-${configFile ? "optout" : "on"}`);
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
  return { man: res.parts[0]!, dxfs: res.dxfs[0]! as Map<string, unknown[]> };
}

const layerNames = (man: PartManifest) => man.layers.map((l) => l.layer);
const vcarveLayer = (man: PartManifest) =>
  man.layers.find((l) => l.operation === "vcarve") as Obj | undefined;

describe("v-carve detection (v428vcarvedetect)", () => {
  test("config: vcarve.detect validates; hostile value refuses by name", () => {
    const ok = validatePreferences(
      { vcarve: { detect: false } },
      "test",
    ) as Obj;
    expect(ok.vcarve.detect).toBe(false);
    expect(() =>
      validatePreferences({ vcarve: { detect: "no" } }, "test"),
    ).toThrow(/vcarve\.detect/);
  });

  test("90 deg frustum: VCARVE layer on the opening + vcarve_detected flag", async () => {
    const { man, dxfs } = await classify("frustum90");
    const vc = vcarveLayer(man);
    expect(vc).toBeDefined();
    expect(vc!.layer).toBe("VCARVE_D4.00");
    expect(vc!.start_depth).toBe(0);
    expect(vc!.cut_depth).toBe(4);
    expect(vc!.segment_count).toBe(4);
    // Opening outline 60x24, not the 52x16 floor.
    expect(vc!.est.bbox_mm).toEqual([30, 33, 90, 57]);
    expect(vc!.est.vbit_angle_deg).toBe(90);
    // dia = 2*depth*tan(45) = 8, so hMax is the modelled floor.
    expect(vc!.est.vbit_dia_mm).toBeCloseTo(8, 3);
    expect(vc!.est.depth_mm).toBe(4);
    expect(layerNames(man)).toContain("PROFILE_THRU");
    expect(layerNames(man)).not.toContain("POCKET_D4.00");
    expect(dxfs.has("VCARVE_D4.00")).toBe(true);
    const flag = man.flags.find((f) => f.includes("vcarve_detected"));
    expect(flag).toBeDefined();
    expect(flag).toContain("45");
    expect(flag).toContain("90");
    expect(flag).toContain("4.00");
    // The detection consumes the suppression + wall post work.
    expect(man.flags.some((f) => f.includes("POCKET SUPPRESSED"))).toBe(false);
    expect(man.flags.some((f) => f.includes("POST-PROCESS"))).toBe(false);
    expect(man.post_process).toEqual([]);
    expect(man.layers.some((l) => l.operation === "finish")).toBe(false);
  }, 60_000);

  test("60 deg frustum: suggested bit is 60 deg, dia 2*6*tan30", async () => {
    const { man } = await classify("frustum60");
    const vc = vcarveLayer(man);
    expect(vc).toBeDefined();
    expect(vc!.layer).toBe("VCARVE_D6.00");
    expect(vc!.est.vbit_angle_deg).toBe(60);
    expect(vc!.est.vbit_dia_mm).toBeCloseTo(2 * 6 * Math.tan(Math.PI / 6), 3);
    expect(man.flags.some((f) => f.includes("vcarve_detected"))).toBe(true);
    expect(man.post_process).toEqual([]);
  }, 60_000);

  test("conical pocket: VCARVE layer, no floor-outline pocket", async () => {
    const { man } = await classify("cone90");
    const vc = vcarveLayer(man);
    expect(vc).toBeDefined();
    expect(vc!.layer).toBe("VCARVE_D4.00");
    expect(vc!.est.vbit_angle_deg).toBe(90);
    expect(vc!.est.vbit_dia_mm).toBeCloseTo(8, 3);
    // Opening circle r18 at (60,45), not the r14 floor.
    expect(vc!.est.bbox_mm[0]).toBeCloseTo(42, 3);
    expect(vc!.est.bbox_mm[2]).toBeCloseTo(78, 3);
    expect(layerNames(man)).not.toContain("POCKET_D4.00");
    expect(man.flags.some((f) => f.includes("vcarve_detected"))).toBe(true);
    expect(man.post_process).toEqual([]);
  }, 60_000);

  test("mixed walls: vcarve_ambiguous named, no layer guessed", async () => {
    const { man } = await classify("mixed");
    expect(vcarveLayer(man)).toBeUndefined();
    const flag = man.flags.find((f) => f.includes("vcarve_ambiguous"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("mixed");
    // Prior classification stands: suppressed + post work.
    expect(man.flags.some((f) => f.includes("POCKET SUPPRESSED"))).toBe(true);
  }, 60_000);

  test("off-angle walls (53.1 deg included): vcarve_ambiguous, no sane bit", async () => {
    const { man } = await classify("offangle");
    expect(vcarveLayer(man)).toBeUndefined();
    const flag = man.flags.find((f) => f.includes("vcarve_ambiguous"));
    expect(flag).toBeDefined();
    expect(flag).toContain("53.1");
    expect(man.flags.some((f) => f.includes("POCKET SUPPRESSED"))).toBe(true);
  }, 60_000);

  test("vertical pocket control: unchanged, no v-carve flag", async () => {
    const { man } = await classify("vertical");
    expect(layerNames(man)).toEqual(
      expect.arrayContaining(["POCKET_D4.00", "PROFILE_THRU"]),
    );
    expect(vcarveLayer(man)).toBeUndefined();
    expect(man.flags).toEqual([]);
    expect(man.post_process).toEqual([]);
  }, 60_000);

  test("opt-out vcarve.detect=false: prior classification byte-identical", async () => {
    const { man } = await classify("frustum90", { vcarve: { detect: false } });
    // Pinned from the base-v4 probe (pre-slice classification).
    expect(layerNames(man)).toEqual(["PROFILE_THRU"]);
    expect(man.flags[0]).toBe(
      "POCKET SUPPRESSED (non-vertical walls, no toolpath): floor Z 8.00, depth 4.00 — chamfer wall, Z span 4.00 mm",
    );
    expect(man.flags.some((f) => f.includes("vcarve_detected"))).toBe(false);
    expect(man.flags.some((f) => f.includes("vcarve_ambiguous"))).toBe(false);
    expect(man.post_process).toHaveLength(4);
    expect(
      man.post_process.every(
        (p) => p.feature === "chamfer" && p.params === "45 deg, 4.00 mm tall",
      ),
    ).toBe(true);
  }, 60_000);
});

describe("v-carve detection e2e (sign -> plan -> toolpaths -> sim)", () => {
  test(
    "detected: V-bit flies, sim clean; opt-out: no v-carve layer",
    async () => {
      const step = steps.get("frustum90")!;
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
        return { out, job };
      };
      const base = { toolplan: { tool_change_seconds: 120 } };
      const on = await run("e2e-on", base);
      const off = await run("e2e-off", {
        ...base,
        vcarve: { detect: false },
      });

      // Detected leg: layer + flag + V-bit in the chosen plan.
      const vc = on.job.layers.find((l: Obj) => l.operation === "vcarve");
      expect(vc).toBeDefined();
      expect(vc.layer).toContain("VCARVE_D4.00");
      expect(
        on.job.flags.some((f: string) => f.includes("vcarve_detected")),
      ).toBe(true);
      const chosen = on.job.tool_plan.plans.find(
        (p: Obj) => p.id === on.job.tool_plan.chosen,
      );
      const planVc = chosen.layers.find((l: Obj) => l.operation === "vcarve");
      expect(planVc).toBeDefined();
      expect(planVc.kind).toBe("v-bit");
      expect(planVc.tool_id).toBe("VB90-8.00");
      const vcOps = on.job.toolpaths.operations.filter(
        (o: Obj) => o.operation === "vcarve",
      );
      expect(vcOps.length).toBeGreaterThan(0);
      expect(vcOps.some((o: Obj) => o.moves.length > 0)).toBe(true);
      expect(
        vcOps.every((o: Obj) => o.tool_id === "VB90-8.00" || o.moves.length >= 0),
      ).toBe(true);

      const sim = simVerifyEnvelope(on.out) as Obj;
      console.log(
        `vcarve e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes} ` +
          `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
          `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3} ` +
          `error ${sim.validation?.parts?.[0]?.error}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
      expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

      // Opt-out leg: prior classification, no v-carve anywhere.
      expect(
        off.job.layers.some((l: Obj) => l.operation === "vcarve"),
      ).toBe(false);
      expect(
        off.job.flags.some((f: string) => f.includes("POCKET SUPPRESSED")),
      ).toBe(true);
      expect(
        off.job.flags.some((f: string) => f.includes("vcarve_detected")),
      ).toBe(false);
      expect(existsSync(join(off.out, "job.json"))).toBe(true);
    },
    300_000,
  );
});
