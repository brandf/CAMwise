// v428inlaypair (VCb v-carve inlay pair, feature program
// item 7/9) — M1 repro + failing tests.
//
// Verify-first on base v4 eb4913b1 (probe, TMPDIR=
// tmp-scratch, node_modules copied from camwise-v4 + brepjs
// deps from the agentharness sibling, never bun install):
// VCa detection lands a VCARVE_D4.00 layer on the brep sign
// fixture (opening bbox [30,33,90,57], 90 deg bit dia 8,
// vcarve_detected flag) but there is no male/female inlay
// pairing — config vcarve.inlay is an unknown key (refused
// by validatePreferences) and, bypassing validation, is
// silently ignored by classify: same single layer, no plug.
//
// Slice shape (M2): opt-in config
//   vcarve.inlay = { glue_gap_mm, start_depth_mm,
//                    plug_stock_mm }   (or false / absent)
// Absent/false is byte-identical to today (plain VCARVE
// layer, no inlay flag/est). With the pair on, a detected
// v-carve feature emits VCARVE_D<depth>_FEMALE (the pocket,
// unchanged geometry) + VCARVE_D<depth>_MALE (the plug:
// opening mirrored about its bbox centre, inset by the glue
// gap, start_depth applied, cut depth = pocket depth -
// start depth, bit dia sized 2*(depth-start)*tan(wall) so
// the plug flat sits one pocket-depth below the plug stock
// top). Seating geometry: walls seat with the plug proud by
// start_depth - glue_gap/tan(wall) (the same amount of glue
// space under the plug flat), sanded flush after glue-up.
// An inlay_pair flag + est.inlay_pair record on both layers
// carry the measured parameters and name the male as
// separate plug stock. Hostile parameters refuse by name
// (negative glue gap, start depth >= pocket depth, plug
// stock too thin to leave backing, start too shallow to
// seat proud); no/ambiguous v-carve feature is named
// inlay_pair_unavailable, never guessed. Sim-verify treats
// the declared male ops as separate-stock geometry (excluded
// from the female stock sim, counted by name in the
// envelope) so the female sim stays clean.
//
// E2E LEG (Brandon Dec 23): brep sign v-carve fixture ->
// plan with inlay pair on -> female + male toolpaths
// generate with V-bits -> sim-verify clean (0 gouge /
// oopsie / failed probes, male ops excluded by name), plug
// outline = pocket outline offset by the glue gap measured;
// opt-out leg (inlay false) has no male layer and the plain
// classification.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/vcarve_inlay.test.ts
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

const INLAY = { glue_gap_mm: 0.5, start_depth_mm: 1, plug_stock_mm: 12 };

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
  // L-shaped floor, opening = floor offset 4 (45 deg walls):
  // asymmetric, so the mirrored plug is distinguishable.
  lshape: `import { box, cut, unwrap, polygon, solid } from "brepjs";
export const partName = "SignL";
export default function build() {
  const F = [[35,35,8],[85,35,8],[85,50,8],[60,50,8],[60,60,8],[35,60,8]];
  const T = [[29,29,14],[91,29,14],[91,56,14],[66,56,14],[66,66,14],[29,66,14]];
  const faces = [unwrap(polygon([...F].reverse())), unwrap(polygon(T))];
  for (let i=0;i<6;i++) { const j=(i+1)%6; faces.push(unwrap(polygon([F[j],F[i],T[i],T[j]]))); }
  return unwrap(cut(box(120, 90, 12), unwrap(solid(faces))));
}`,
  // Mixed walls: x inset 4/4 (45 deg), y inset 2/4 (26.6 deg).
  mixed: `import { box, cut, unwrap, polygon, solid } from "brepjs";
${FRUSTUM_FN}
export const partName = "SignMixed";
export default function build() {
  return unwrap(cut(box(120, 90, 12), frustumCavity(60, 45, 52, 16, 8, 4, 2, 4)));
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
  root = mkdtempSync(join(SCRATCH, "inlaypair-"));
  progDir = mkdtempSync(join(REPO, ".inlaypair-prog-"));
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
): Promise<{ man: PartManifest; dxfs: Map<string, unknown[]> }> {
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
  return { man: res.parts[0]!, dxfs: res.dxfs[0]! as Map<string, unknown[]> };
}

const layerNames = (man: PartManifest) => man.layers.map((l) => l.layer);
const layer = (man: PartManifest, name: string) =>
  man.layers.find((l) => l.layer === name) as Obj | undefined;

describe("v-carve inlay pair (v428inlaypair)", () => {
  test("config: vcarve.inlay validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { vcarve: { inlay: INLAY } },
      "test",
    ) as Obj;
    expect(ok.vcarve.inlay).toEqual(INLAY);
    const off = validatePreferences(
      { vcarve: { inlay: false } },
      "test",
    ) as Obj;
    expect(off.vcarve.inlay).toBe(false);
    expect(() =>
      validatePreferences(
        { vcarve: { inlay: { ...INLAY, glue_gap_mm: -0.5 } } },
        "test",
      ),
    ).toThrow(/inlay_pair_glue_gap_negative/);
    expect(() =>
      validatePreferences(
        { vcarve: { inlay: { ...INLAY, start_depth_mm: -1 } } },
        "test",
      ),
    ).toThrow(/inlay_pair_start_depth_negative/);
    expect(() =>
      validatePreferences(
        { vcarve: { inlay: { ...INLAY, plug_stock_mm: 0 } } },
        "test",
      ),
    ).toThrow(/inlay_pair_plug_stock_invalid/);
    expect(() =>
      validatePreferences(
        { vcarve: { inlay: { glue_gap_mm: 0.5 } } },
        "test",
      ),
    ).toThrow(/vcarve\.inlay/);
    expect(() =>
      validatePreferences(
        { vcarve: { inlay: { ...INLAY, bogus: 1 } } },
        "test",
      ),
    ).toThrow(/vcarve\.inlay/);
  });

  test("pair on: female pocket + male plug (mirrored, glue-gap inset, start depth) + inlay_pair flag", async () => {
    const { man, dxfs } = await classify("frustum90", {
      vcarve: { inlay: INLAY },
    });
    const female = layer(man, "VCARVE_D4.00_FEMALE");
    const male = layer(man, "VCARVE_D4.00_MALE");
    expect(female).toBeDefined();
    expect(male).toBeDefined();
    expect(layerNames(man)).toContain("PROFILE_THRU");
    expect(layerNames(man)).not.toContain("VCARVE_D4.00");
    // Female: the detected pocket, unchanged.
    expect(female!.operation).toBe("vcarve");
    expect(female!.start_depth).toBe(0);
    expect(female!.cut_depth).toBe(4);
    expect(female!.est.bbox_mm).toEqual([30, 33, 90, 57]);
    expect(female!.est.vbit_angle_deg).toBe(90);
    expect(female!.est.vbit_dia_mm).toBeCloseTo(8, 3);
    expect(female!.est.inlay_pair.role).toBe("female");
    // Male: opening inset by the 0.5 glue gap on every side,
    // start depth 1, cut 3, bit dia 2*3*tan45 = 6.
    expect(male!.operation).toBe("vcarve");
    expect(male!.start_depth).toBe(1);
    expect(male!.cut_depth).toBe(3);
    expect(male!.est.bbox_mm).toEqual([30.5, 33.5, 89.5, 56.5]);
    expect(male!.est.vbit_angle_deg).toBe(90);
    expect(male!.est.vbit_dia_mm).toBeCloseTo(6, 3);
    expect(male!.est.depth_mm).toBe(3);
    expect(male!.est.inlay_pair.role).toBe("male");
    expect(male!.est.inlay_pair.glue_gap_mm).toBe(0.5);
    expect(male!.est.inlay_pair.start_depth_mm).toBe(1);
    expect(male!.est.inlay_pair.plug_stock_mm).toBe(12);
    expect(male!.est.inlay_pair.pocket_depth_mm).toBe(4);
    // Proud = start - glue/tan45 = 0.5.
    expect(male!.est.inlay_pair.proud_mm).toBeCloseTo(0.5, 3);
    expect(dxfs.has("VCARVE_D4.00_FEMALE")).toBe(true);
    expect(dxfs.has("VCARVE_D4.00_MALE")).toBe(true);
    const flag = man.flags.find((f) => f.includes("inlay_pair:"));
    expect(flag).toBeDefined();
    expect(flag).toContain("VCARVE_D4.00_FEMALE");
    expect(flag).toContain("VCARVE_D4.00_MALE");
    expect(flag).toContain("glue gap 0.50");
    expect(flag).toContain("start depth 1.00");
    expect(flag).toContain("plug stock 12.00");
    expect(flag).toContain("proud 0.50");
    expect(flag!.toLowerCase()).toContain("separate plug stock");
    expect(man.flags.some((f) => f.includes("vcarve_detected"))).toBe(true);
  }, 60_000);

  test("L-shape: plug outline is the mirrored opening inset by the glue gap", async () => {
    const { man, dxfs } = await classify("lshape", {
      vcarve: { inlay: INLAY },
    });
    const female = layer(man, "VCARVE_D4.00_FEMALE");
    const male = layer(man, "VCARVE_D4.00_MALE");
    expect(female).toBeDefined();
    expect(male).toBeDefined();
    expect(female!.est.bbox_mm).toEqual([31, 31, 89, 64]);
    expect(male!.est.bbox_mm).toEqual([31.5, 31.5, 88.5, 63.5]);
    // The notch vertex: female (64,54); mirrored about the
    // opening centre x=60 -> (56,54), then the concave inset
    // moves it +0.5 in x -> (56.5,53.5), and NOT the
    // unmirrored inset notch (63.5,53.5).
    const pts: [number, number][] = [];
    for (const s of dxfs.get("VCARVE_D4.00_MALE") as Obj[]) {
      if (s.kind === "line") pts.push([s.p1.x, s.p1.y], [s.p2.x, s.p2.y]);
    }
    const near = (x: number, y: number) =>
      pts.some(([px, py]) => Math.abs(px - x) < 0.01 && Math.abs(py - y) < 0.01);
    expect(near(56.5, 53.5)).toBe(true);
    expect(near(63.5, 53.5)).toBe(false);
  }, 60_000);

  test("opt-out absent/false: plain classification, no pair", async () => {
    for (const cfg of [undefined, { vcarve: { inlay: false } }]) {
      const { man } = await classify("frustum90", cfg);
      expect(layerNames(man)).toEqual(["VCARVE_D4.00", "PROFILE_THRU"]);
      expect(man.flags.some((f) => f.includes("inlay_pair"))).toBe(false);
      for (const l of man.layers) {
        expect((l.est as Obj).inlay_pair).toBeUndefined();
      }
    }
  }, 60_000);

  test("hostile parameters refuse by name at classify", async () => {
    await expect(
      classify("frustum90", {
        vcarve: { inlay: { ...INLAY, start_depth_mm: 4 } },
      }),
    ).rejects.toThrow(/inlay_pair_start_depth_too_deep/);
    await expect(
      classify("frustum90", {
        vcarve: { inlay: { ...INLAY, plug_stock_mm: 4 } },
      }),
    ).rejects.toThrow(/inlay_pair_plug_stock_too_thin/);
    await expect(
      classify("frustum90", {
        vcarve: { inlay: { ...INLAY, glue_gap_mm: 2 } },
      }),
    ).rejects.toThrow(/inlay_pair_start_depth_too_shallow/);
    await expect(
      classify("frustum90", {
        vcarve: { inlay: { ...INLAY, glue_gap_mm: -0.5 } },
      }),
    ).rejects.toThrow(/inlay_pair_glue_gap_negative/);
  }, 60_000);

  test("no v-carve feature: inlay_pair_unavailable named, nothing guessed", async () => {
    const { man } = await classify("vertical", {
      vcarve: { inlay: INLAY },
    });
    expect(layerNames(man)).toEqual(
      expect.arrayContaining(["POCKET_D4.00", "PROFILE_THRU"]),
    );
    expect(man.layers.some((l) => l.operation === "vcarve")).toBe(false);
    expect(
      man.flags.some((f) => f.includes("inlay_pair_unavailable")),
    ).toBe(true);
  }, 60_000);

  test("ambiguous feature: vcarve_ambiguous + inlay_pair_unavailable, no pair guessed", async () => {
    const { man } = await classify("mixed", {
      vcarve: { inlay: INLAY },
    });
    expect(man.layers.some((l) => l.operation === "vcarve")).toBe(false);
    expect(man.flags.some((f) => f.includes("vcarve_ambiguous"))).toBe(true);
    expect(
      man.flags.some((f) => f.includes("inlay_pair_unavailable")),
    ).toBe(true);
  }, 60_000);
});

describe("v-carve inlay pair e2e (sign -> plan -> toolpaths -> sim)", () => {
  test(
    "pair on: female + plug jobs split, V-bit toolpaths, sims clean; opt-out: no male",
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
        return { out, job, ctx };
      };
      const base = { toolplan: { tool_change_seconds: 120 } };
      const on = await run("e2e-on", {
        ...base,
        vcarve: { inlay: INLAY },
      });
      const off = await run("e2e-off", {
        ...base,
        vcarve: { inlay: false },
      });

      // VCc split: female job carries the pocket, the male
      // plug is the sibling plug job on plug stock.
      const female = on.job.layers.find(
        (l: Obj) => l.layer.endsWith("VCARVE_D4.00_FEMALE"),
      );
      expect(female).toBeDefined();
      expect(
        on.job.layers.some((l: Obj) => l.layer.endsWith("_MALE")),
      ).toBe(false);
      const plugOut = `${on.out}-inlay-plug`;
      await cmdToolpaths(on.ctx, { job_dir: plugOut });
      const plugJob = JSON.parse(
        readFileSync(join(plugOut, "job.json"), "utf-8"),
      ) as Obj;
      const male = plugJob.layers.find(
        (l: Obj) => l.layer.endsWith("VCARVE_D4.00_MALE"),
      );
      expect(male).toBeDefined();
      // Male + tabbed profile cut last (v428plugprofilecut).
      expect(plugJob.layers).toHaveLength(2);
      expect(plugJob.layers[1].layer).toEndWith("_PLUG_PROFILE");
      expect(plugJob.layers[1].operation).toBe("profile");
      expect(plugJob.stock.thickness).toBe(INLAY.plug_stock_mm);
      expect(on.job.inlay_pair_job.pair_sha256).toBe(
        plugJob.inlay_pair_job.pair_sha256,
      );
      // Plug outline = pocket outline offset by the glue gap.
      expect(male.est.bbox_mm[0] - female.est.bbox_mm[0]).toBeCloseTo(0.5, 3);
      expect(female.est.bbox_mm[2] - male.est.bbox_mm[2]).toBeCloseTo(0.5, 3);
      expect(
        on.job.flags.some((f: string) => f.includes("inlay_plug_job:")),
      ).toBe(true);
      const chosen = on.job.tool_plan.plans.find(
        (p: Obj) => p.id === on.job.tool_plan.chosen,
      );
      const planFemale = chosen.layers.find(
        (l: Obj) => l.layer === female.layer,
      );
      expect(planFemale.kind).toBe("v-bit");
      expect(planFemale.tool_id).toBe("VB90-8.00");
      const plugChosen = plugJob.tool_plan.plans.find(
        (p: Obj) => p.id === plugJob.tool_plan.chosen,
      );
      const planMale = plugChosen.layers.find(
        (l: Obj) => l.layer === male.layer,
      );
      expect(planMale.kind).toBe("v-bit");
      expect(planMale.tool_id).toBe("VB90-6.00");
      const femaleOps = on.job.toolpaths.operations.filter(
        (o: Obj) => o.layer === female.layer && o.moves.length > 0,
      );
      const maleOps = plugJob.toolpaths.operations.filter(
        (o: Obj) => o.layer === male.layer && o.moves.length > 0,
      );
      expect(femaleOps.length).toBeGreaterThan(0);
      expect(maleOps.length).toBeGreaterThan(0);
      // Male surface is the start depth below the plug top
      // (plug stock 12 - 1), flat one pocket-depth below it.
      expect(Math.max(...maleOps.map((o: Obj) => o.z_top_mm))).toBeCloseTo(11, 3);
      expect(Math.min(...maleOps.map((o: Obj) => o.z_bottom_mm))).toBeCloseTo(8, 3);

      for (const [name, dir] of [["female", on.out], ["plug", plugOut]] as const) {
        const sim = simVerifyEnvelope(dir) as Obj;
        console.log(
          `inlay e2e ${name}: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
            `failed_probes ${sim.counts?.failed_probes} ` +
            `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3} ` +
            `error ${sim.validation?.parts?.[0]?.error} ` +
            `excluded_male_ops ${sim.inlay_pair_sim?.excluded_operations ?? 0}`,
        );
        expect(sim.ok).toBe(true);
        expect(sim.global.gouge_columns).toBe(0);
        expect(sim.counts.failed_probes).toBe(0);
        expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
        // Split jobs simulate their own stock; no exclusion.
        expect(sim.inlay_pair_sim).toBeUndefined();
      }

      // Opt-out leg: plain v-carve, no male anywhere, no plug.
      expect(
        off.job.layers.some((l: Obj) => l.layer.includes("_MALE")),
      ).toBe(false);
      expect(
        off.job.layers.some((l: Obj) => l.layer.endsWith("VCARVE_D4.00")),
      ).toBe(true);
      expect(
        off.job.flags.some((f: string) => f.includes("inlay_pair")),
      ).toBe(false);
      expect(existsSync(join(off.out, "job.json"))).toBe(true);
      expect(existsSync(`${off.out}-inlay-plug`)).toBe(false);
    },
    300_000,
  );
});
