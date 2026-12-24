// v428inlaymultipart (VCd multi-part inlay pair, Round 3)
// — M1 repro + failing tests.
//
// Verify-first on base v4 c2975626 (probe, TMPDIR=
// tmp-scratch, node_modules copied from the boundaryraster
// brepjs sibling, never bun install): three brep signs
// (120x90x12, 90 deg frustum pocket depth 4) compounded in
// one STEP with vcarve.inlay {glue 0.5, start 1,
// plug_stock 18} refuse the whole plan
// inlay_plug_job_multipart_unsupported (VCc single-part
// residual) — no female job, no plug job. Inlay off plans
// the multi-part sheet plain: 3 parts, suggested
// 440x140x12, layers P0x__VCARVE_D4.00 + P0x__PROFILE_THRU
// at layout x 21.35/159.05/296.75.
//
// Slice shape (M2): the split learns multi-part jobs. The
// female job stays the multi-part sheet (parts/layout/
// suggested unchanged from inlay-off) with every male layer
// removed from layers, parts[].layers, tool plans,
// manifests, per-part subdirs and flags; female pockets +
// profiles remain. The sibling plug job is a flat nested
// sheet: only the male layers, their DXF entities
// translated to shelf-packed placements on plug_stock_mm
// stock (clamp margin + spacing gap, sheet area minimized
// over candidate row widths), est bboxes moved with them,
// floor_z shifted to plug_stock - depth_total, no
// parts/layout. Provenance both ways (VCc record) extended
// for multi-part: per-pair part name, glue gap / start
// depth measured per part, female + original male +
// nested plug bboxes, and the plug layout placements.
// Hostile: a plug pack that cannot fit the given material
// refuses inlay_plug_job_plug_oversize, sheets/flip shapes
// refuse inlay_plug_job_unsupported_shape, a part's male
// without its female (or vice versa) refuses
// missing_female/_male — all before any swap, no partial
// plug job. Inlay off: no split, no plug dir, plain
// multi-part job. Single-part VCc behavior preserved
// (inlay_plug_job.test.ts).
//
// E2E LEG (Brandon Dec 23): multi-part brep job (2 signs +
// 1 plain part) with inlay on -> female + plug jobs both
// toolpaths/G-code verified, sim clean gouge 0 both, plug
// fit vs female measured per part (plug outline = female
// opening inset by the glue gap); inlay-off leg plain, no
// plug dir, same layout/suggested as the female sheet.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/inlay_multipart.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runProgram } from "../design/run_program.ts";
import { createKernel } from "../kernel/index.ts";
import {
  cmdGcode, cmdPlan, cmdRerun, cmdToolpaths, type CmdCtx,
} from "./commands.ts";
import { splitInlayPlugJob } from "./inlay_plug_job.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { writeDxf } from "../geometry/dxf.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

const INLAY = { glue_gap_mm: 0.5, start_depth_mm: 1, plug_stock_mm: 18 };

let root = "";
let progDir = "";
let step = "";

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "inlaymulti-"));
  progDir = mkdtempSync(join(REPO, ".inlaymulti-prog-"));
  const signProg = join(progDir, "sign.brep.ts");
  writeFileSync(signProg, `import { box, cut, unwrap, polygon, solid } from "brepjs";
function frustumCavity(cx, cy, fw, fh, fz, ix, iy, depth) {
  const s = (depth + 2) / depth;
  const tw = fw + 2*ix*s, th = fh + 2*iy*s, tz = fz + depth + 2;
  const F = [[cx-fw/2,cy-fh/2,fz],[cx-fw/2,cy+fh/2,fz],[cx+fw/2,cy+fh/2,fz],[cx+fw/2,cy-fh/2,fz]];
  const Fc = [[cx-fw/2,cy-fh/2,fz],[cx+fw/2,cy-fh/2,fz],[cx+fw/2,cy+fh/2,fz],[cx-fw/2,cy+fh/2,fz]];
  const T = [[cx-tw/2,cy-th/2,tz],[cx+tw/2,cy-th/2,tz],[cx+tw/2,cy+th/2,tz],[cx-tw/2,cy+th/2,tz]];
  const faces = [unwrap(polygon(F)), unwrap(polygon(T))];
  for (let i=0;i<4;i++) { const j=(i+1)%4; faces.push(unwrap(polygon([Fc[j],Fc[i],T[i],T[j]]))); }
  return unwrap(solid(faces));
}
export const partName = "Sign";
export default function build() {
  return unwrap(cut(box(120, 90, 12), frustumCavity(60, 45, 52, 16, 8, 4, 4, 4)));
}
`);
  const plainProg = join(progDir, "plain.brep.ts");
  writeFileSync(plainProg, `import { box, cut, unwrap } from "brepjs";
export const partName = "Plain";
export default function build() {
  return unwrap(cut(box(80, 60, 12), box(20, 20, 4, { at: [40, 30, 13] })));
}
`);
  await runProgram(signProg, { stepPath: join(root, "sign.step") });
  await runProgram(plainProg, { stepPath: join(root, "plain.step") });
  const kernel = await createKernel();
  try {
    const load = (p: string) => {
      const bytes = readFileSync(p);
      return kernel.importStep(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      );
    };
    const sign = load(join(root, "sign.step"));
    const plain = load(join(root, "plain.step"));
    step = join(root, "sheet.step");
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound([
      sign,
      kernel.translate(sign, 200, 0, 0),
      kernel.translate(plain, 400, 0, 0),
    ])));
  } finally {
    kernel[Symbol.dispose]();
  }
}, 180_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  if (progDir) rmSync(progDir, { recursive: true, force: true });
});

function ctxFor(name: string, cfg: Obj): CmdCtx {
  const cfgPath = join(root, `${name}-config.json`);
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  return { json: true, configPath: cfgPath, home, signal: null };
}

const readJob = (dir: string): Obj =>
  JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
const layerNames = (job: Obj) => job.layers.map((l: Obj) => l.layer);

describe("multi-part inlay pair e2e (2 signs + plain -> female sheet + nested plug job)", () => {
  test(
    "pair on: female multi-part + nested plugs, provenance per part, both gcode/sim clean; off: plain sheet",
    async () => {
      const femaleDir = join(root, "sheet-job");
      const plugDir = join(root, "sheet-job-inlay-plug");
      const ctx = ctxFor("on", { vcarve: { inlay: INLAY } });
      const planned = await cmdPlan(ctx, { step, out: femaleDir, mode: "full" });
      expect(planned.human).toContain("sheet-job-inlay-plug");
      expect(existsSync(join(plugDir, "job.json"))).toBe(true);

      const female = readJob(femaleDir);
      const plug = readJob(plugDir);
      // Female: multi-part sheet, female pockets + profiles,
      // no male anywhere in the cutting definition.
      expect(female.parts.length).toBe(3);
      expect(layerNames(female).some((n: string) => n.endsWith("_MALE"))).toBe(false);
      expect(layerNames(female).filter((n: string) => n.endsWith("_FEMALE")).length).toBe(2);
      expect(layerNames(female).filter((n: string) => n.endsWith("PROFILE_THRU")).length).toBe(3);
      for (const p of female.parts) {
        expect(p.layers.some((n: string) => n.endsWith("_MALE"))).toBe(false);
      }
      expect(
        readFileSync(join(femaleDir, "manifest.txt"), "utf-8"),
      ).not.toContain("_MALE");
      expect(female.flags.some((f: string) => f.includes("inlay_pair:"))).toBe(false);
      expect(female.flags.some((f: string) => f.includes("inlay_plug_job:"))).toBe(true);
      const fChosen = female.tool_plan.plans.find(
        (p: Obj) => p.id === female.tool_plan.chosen,
      );
      expect(fChosen.layers.map((l: Obj) => l.layer)).toEqual(layerNames(female));

      // Plug: flat nested sheet, male layers only, own stock.
      expect(plug.parts).toBeUndefined();
      expect(plug.layout).toBeUndefined();
      // Every plug profiled (v428plugprofilecut): 2 males +
      // 2 tabbed profile layers, profiles last.
      expect(layerNames(plug).length).toBe(4);
      expect(
        layerNames(plug).filter((n: string) => n.endsWith("_MALE")).length,
      ).toBe(2);
      expect(
        layerNames(plug).filter((n: string) => n.endsWith("_PLUG_PROFILE")).length,
      ).toBe(2);
      expect(plug.job_id).toBe("sheet-job-inlay-plug");
      expect(plug.stock.thickness).toBe(18);
      expect(plug.stock.z_max).toBe(18);
      expect(plug.z_top).toBe(18);
      expect(plug.suggested_material.thickness).toBe(18);
      // Nested plug sheet is smaller than the female sheet.
      expect(plug.suggested_material.x * plug.suggested_material.y)
        .toBeLessThan(female.suggested_material.x * female.suggested_material.y);
      expect(
        readFileSync(join(plugDir, "manifest.txt"), "utf-8"),
      ).not.toContain("_FEMALE");
      expect(existsSync(join(plugDir, "parts"))).toBe(false);
      for (const male of plug.layers.filter(
        (l: Obj) => l.layer.endsWith("_MALE"),
      )) {
        expect(male.start_depth).toBe(1);
        expect(male.cut_depth).toBe(3);
        expect(male.floor_z).toBe(14);
        // Nested bbox inside the plug stock with margin.
        const [x0, y0, x1, y1] = male.est.bbox_mm;
        expect(x0).toBeGreaterThanOrEqual(10);
        expect(y0).toBeGreaterThanOrEqual(10);
        expect(x1).toBeLessThanOrEqual(plug.stock.x_max - 10);
        expect(y1).toBeLessThanOrEqual(plug.stock.y_max - 10);
      }
      // Placements do not overlap (gap between plug bboxes).
      const [a, b] = plug.layers
        .filter((l: Obj) => l.layer.endsWith("_MALE"))
        .map((l: Obj) => l.est.bbox_mm);
      const overlapX = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
      const overlapY = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
      expect(overlapX <= -10 || overlapY <= -10).toBe(true);

      // Provenance both ways, per part, fit measured.
      const fp = female.inlay_pair_job;
      const pp = plug.inlay_pair_job;
      expect(fp.role).toBe("female");
      expect(pp.role).toBe("plug");
      expect(fp.pair_id).toBe(pp.pair_id);
      expect(fp.pair_sha256).toBe(pp.pair_sha256);
      expect(fp.parameters).toEqual(INLAY);
      expect(pp.parameters).toEqual(INLAY);
      expect(fp.pairs.length).toBe(2);
      expect(pp.pairs).toEqual(fp.pairs);
      expect(fp.plug_layout.placements.length).toBe(2);
      for (const pair of fp.pairs) {
        expect(pair.part).toMatch(/^P0[12]_P0[12]$/);
        expect(pair.glue_gap_mm).toBe(0.5);
        expect(pair.start_depth_mm).toBe(1);
        const fem = female.layers.find((l: Obj) => l.layer === pair.female_layer);
        const male = plug.layers.find((l: Obj) => l.layer === pair.male_layer);
        expect(fem).toBeDefined();
        expect(male).toBeDefined();
        // Plug fit vs female: original male bbox inset by the
        // glue gap on every side of the female opening.
        expect(pair.male_bbox_mm[0] - fem.est.bbox_mm[0]).toBeCloseTo(0.5, 3);
        expect(fem.est.bbox_mm[2] - pair.male_bbox_mm[2]).toBeCloseTo(0.5, 3);
        expect(pair.male_bbox_mm[1] - fem.est.bbox_mm[1]).toBeCloseTo(0.5, 3);
        expect(fem.est.bbox_mm[3] - pair.male_bbox_mm[3]).toBeCloseTo(0.5, 3);
        // Nested plug keeps the plug outline size exactly.
        expect(male.est.bbox_mm[2] - male.est.bbox_mm[0])
          .toBeCloseTo(pair.male_bbox_mm[2] - pair.male_bbox_mm[0], 3);
        expect(male.est.bbox_mm[3] - male.est.bbox_mm[1])
          .toBeCloseTo(pair.male_bbox_mm[3] - pair.male_bbox_mm[1], 3);
        expect(pair.plug_bbox_mm).toEqual(male.est.bbox_mm);
      }
      console.log(
        `inlay multi: female suggested ${female.suggested_material.x}x` +
          `${female.suggested_material.y}x${female.suggested_material.thickness} ` +
          `layers ${layerNames(female).join(",")}; plug suggested ` +
          `${plug.suggested_material.x}x${plug.suggested_material.y}x18 ` +
          `placements ${JSON.stringify(fp.plug_layout.placements)}`,
      );

      // Both jobs: toolpaths -> gcode verified -> sim clean.
      for (const [name, dir] of [["female", femaleDir], ["plug", plugDir]] as const) {
        await cmdToolpaths(ctx, { job_dir: dir });
        await cmdGcode(ctx, { job_dir: dir });
        const job = readJob(dir);
        expect(job.gcode.length).toBeGreaterThan(0);
        expect(job.gcode.every((e: Obj) => e.verified === true)).toBe(true);
        expect(readdirSync(join(dir, "gcode")).some((f) => f.endsWith(".nc"))).toBe(true);
        const sim = simVerifyEnvelope(dir) as Obj;
        console.log(
          `inlay multi e2e ${name}: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
            `failed_probes ${sim.counts?.failed_probes} ` +
            `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
        );
        expect(sim.ok).toBe(true);
        expect(sim.global.gouge_columns).toBe(0);
        expect(sim.counts.failed_probes).toBe(0);
        for (const p of sim.validation.parts) {
          expect(p.oopsie_volume_mm3).toBe(0);
        }
        expect(sim.inlay_pair_sim).toBeUndefined();
      }

      // Plug rerun refuses; female rerun regenerates + re-splits.
      await expect(cmdRerun(ctx, { job_dir: plugDir })).rejects.toThrow(
        /inlay_plug_job_rerun_unsupported/,
      );
      await cmdRerun(ctx, { job_dir: femaleDir });
      expect(layerNames(readJob(femaleDir)).some((n: string) => n.endsWith("_MALE"))).toBe(false);
      // 2 males + 2 profile cuts after re-split.
      expect(layerNames(readJob(plugDir)).length).toBe(4);
      expect(readJob(plugDir).stock.thickness).toBe(18);

      // Inlay off: plain multi-part sheet, no plug, same
      // layout/suggested as the female sheet (male layers
      // never moved the parts).
      const offDir = join(root, "sheet-off");
      const offCtx = ctxFor("off", { vcarve: { inlay: false } });
      await cmdPlan(offCtx, { step, out: offDir, mode: "full" });
      expect(existsSync(join(root, "sheet-off-inlay-plug"))).toBe(false);
      const off = readJob(offDir);
      expect(off.inlay_pair_job).toBeUndefined();
      expect(off.flags.some((f: string) => f.includes("inlay"))).toBe(false);
      expect(off.layout).toEqual(female.layout);
      expect(off.suggested_material).toEqual(female.suggested_material);
      expect(layerNames(off).filter((n: string) => n.endsWith("VCARVE_D4.00")).length).toBe(2);
    },
    600_000,
  );
});

// Hostile multi-part split inputs at the split seam.
describe("multi-part inlay split hostile refusals", () => {
  let seq = 0;
  function fakeMulti(mutate: (job: Obj) => void): {
    tmpDir: string; outdir: string; job: Obj;
  } {
    const dir = join(root, `fake-multi-${seq++}`);
    const tmpDir = join(dir, "tmp");
    mkdirSync(join(tmpDir, "inputs"), { recursive: true });
    writeFileSync(join(tmpDir, "inputs", "config.json"), "{}");
    const rect = (layer: string, x0: number, y0: number, x1: number, y1: number) => ([
      { layer, type: "LINE" as const, x1: x0, y1: y0, x2: x1, y2: y0 },
      { layer, type: "LINE" as const, x1: x1, y1: y0, x2: x1, y2: y1 },
      { layer, type: "LINE" as const, x1: x1, y1: y1, x2: x0, y2: y1 },
      { layer, type: "LINE" as const, x1: x0, y1: y1, x2: x0, y2: y0 },
    ]);
    const ents = [
      ...rect("P01_P01__VCARVE_D4.00_MALE", 51.85, 54.85, 110.85, 77.85),
      ...rect("P01_P01__VCARVE_D4.00_FEMALE", 51.35, 54.35, 111.35, 78.35),
      ...rect("P02_P02__VCARVE_D4.00_MALE", 189.55, 54.85, 248.55, 77.85),
      ...rect("P02_P02__VCARVE_D4.00_FEMALE", 189.05, 54.35, 249.05, 78.35),
      ...rect("P01_P01__PROFILE_THRU", 21.35, 21.35, 141.35, 111.35),
      ...rect("P02_P02__PROFILE_THRU", 159.05, 21.35, 279.05, 111.35),
    ];
    writeFileSync(
      join(tmpDir, "sheet.dxf"),
      writeDxf(ents, [...new Set(ents.map((e) => e.layer))]),
    );
    writeFileSync(
      join(tmpDir, "manifest.txt"),
      "# dxf: sheet.dxf\n# plan: A\n" +
        "P01_P01__VCARVE_D4.00_MALE|vcarve|1.000|3.000|P01_P01|VB90-6.00|0.0|v-bit|8.000\n" +
        "P01_P01__VCARVE_D4.00_FEMALE|vcarve|0.000|4.000|P01_P01|VB90-8.00|0.0|v-bit|8.000\n" +
        "P02_P02__VCARVE_D4.00_MALE|vcarve|1.000|3.000|P02_P02|VB90-6.00|0.0|v-bit|8.000\n" +
        "P02_P02__VCARVE_D4.00_FEMALE|vcarve|0.000|4.000|P02_P02|VB90-8.00|0.0|v-bit|8.000\n" +
        "P01_P01__PROFILE_THRU|profile|0.000|12.000|P01_P01|EM6.35|0.0|endmill|\n" +
        "P02_P02__PROFILE_THRU|profile|0.000|12.000|P02_P02|EM6.35|0.0|endmill|\n",
    );
    writeFileSync(join(tmpDir, "report.md"), "# sheet\n");
    const pair = (role: string) => ({
      role, glue_gap_mm: 0.5, start_depth_mm: 1,
      plug_stock_mm: 18, pocket_depth_mm: 4, proud_mm: 0.5,
    });
    const layer = (
      name: string, part: string, role: string | null,
      bbox: number[], start: number, cut: number,
    ): Obj => ({
      layer: name, part,
      operation: name.endsWith("PROFILE_THRU") ? "profile" : "vcarve",
      start_depth: start, cut_depth: cut, depth_total: start + cut,
      floor_z: 12 - (start + cut), segment_count: 4,
      est: { bbox_mm: bbox, ...(role ? { inlay_pair: pair(role) } : {}) },
    });
    const job: Obj = {
      job_id: "fake-sheet",
      job_version: 2,
      source_step: join(root, "sheet.step"),
      source_step_sha256: "0".repeat(64),
      suggested_material: { x: 310, y: 140, thickness: 12 },
      material: null,
      clamp_margin_mm: 15,
      spacing: { gap_mm: 10 },
      flags: ["[P01_P01] inlay_pair: fake", "[P02_P02] inlay_pair: fake"],
      cut_order: ["drill", "pocket", "profile"],
      parts: [
        {
          name: "P01_P01", label: "P01", z_top: 12, height_mm: 12,
          footprint_mm: [120, 90], x_mm: 21.35, y_mm: 21.35,
          layers: ["VCARVE_D4.00_MALE", "VCARVE_D4.00_FEMALE", "PROFILE_THRU"],
          holes: [], pocket_count: 2,
          stock: { thickness: 12, x_min: 21.35, x_max: 141.35, y_min: 21.35, y_max: 111.35, z_min: 0, z_max: 12 },
        },
        {
          name: "P02_P02", label: "P02", z_top: 12, height_mm: 12,
          footprint_mm: [120, 90], x_mm: 159.05, y_mm: 21.35,
          layers: ["VCARVE_D4.00_MALE", "VCARVE_D4.00_FEMALE", "PROFILE_THRU"],
          holes: [], pocket_count: 2,
          stock: { thickness: 12, x_min: 159.05, x_max: 279.05, y_min: 21.35, y_max: 111.35, z_min: 0, z_max: 12 },
        },
      ],
      layout: [
        { name: "P01_P01", x_mm: 21.35, y_mm: 21.35, w_mm: 120, d_mm: 90, rotate_z_deg: 0 },
        { name: "P02_P02", x_mm: 159.05, y_mm: 21.35, w_mm: 120, d_mm: 90, rotate_z_deg: 0 },
      ],
      layers: [
        layer("P01_P01__VCARVE_D4.00_MALE", "P01_P01", "male", [51.85, 54.85, 110.85, 77.85], 1, 3),
        layer("P01_P01__VCARVE_D4.00_FEMALE", "P01_P01", "female", [51.35, 54.35, 111.35, 78.35], 0, 4),
        layer("P02_P02__VCARVE_D4.00_MALE", "P02_P02", "male", [189.55, 54.85, 248.55, 77.85], 1, 3),
        layer("P02_P02__VCARVE_D4.00_FEMALE", "P02_P02", "female", [189.05, 54.35, 249.05, 78.35], 0, 4),
        layer("P01_P01__PROFILE_THRU", "P01_P01", null, [21.35, 21.35, 141.35, 111.35], 0, 12),
        layer("P02_P02__PROFILE_THRU", "P02_P02", null, [159.05, 21.35, 279.05, 111.35], 0, 12),
      ],
      tool_plan: {
        chosen: "A", error: null,
        plans: [{
          id: "A", variant: "single", cutting_seconds: 500,
          change_seconds: 120, total_seconds: 620,
          tool_changes: 1, tool_change_seconds: 120,
          finish_pockets: 0, dependency_warnings: [],
          overcuts: [], skipped: [],
          layers: [
            { layer: "P01_P01__VCARVE_D4.00_MALE", operation: "vcarve", kind: "v-bit", tool_id: "VB90-6.00", seconds: 100, allowance_mm: 0, overcut_mm_per_side: 0, tabs: null, note: "" },
            { layer: "P01_P01__VCARVE_D4.00_FEMALE", operation: "vcarve", kind: "v-bit", tool_id: "VB90-8.00", seconds: 110, allowance_mm: 0, overcut_mm_per_side: 0, tabs: null, note: "" },
            { layer: "P02_P02__VCARVE_D4.00_MALE", operation: "vcarve", kind: "v-bit", tool_id: "VB90-6.00", seconds: 100, allowance_mm: 0, overcut_mm_per_side: 0, tabs: null, note: "" },
            { layer: "P02_P02__VCARVE_D4.00_FEMALE", operation: "vcarve", kind: "v-bit", tool_id: "VB90-8.00", seconds: 110, allowance_mm: 0, overcut_mm_per_side: 0, tabs: null, note: "" },
            { layer: "P01_P01__PROFILE_THRU", operation: "profile", kind: "endmill", tool_id: "EM6.35", seconds: 40, allowance_mm: 0, overcut_mm_per_side: 0, tabs: null, note: "" },
            { layer: "P02_P02__PROFILE_THRU", operation: "profile", kind: "endmill", tool_id: "EM6.35", seconds: 40, allowance_mm: 0, overcut_mm_per_side: 0, tabs: null, note: "" },
          ],
          tools: [
            { id: "VB90-6.00", kind: "v-bit", dia_mm: 6, tool_number: 1 },
            { id: "VB90-8.00", kind: "v-bit", dia_mm: 8, tool_number: 2 },
            { id: "EM6.35", kind: "endmill", dia_mm: 6.35, tool_number: 3 },
          ],
        }],
      },
      outputs: [],
    };
    mutate(job);
    return { tmpDir, outdir: join(dir, "fake-sheet"), job };
  }

  test("oversize plug pack vs given material refuses by name, no partial plug", () => {
    const { tmpDir, outdir, job } = fakeMulti((j) => {
      // One plug is 59x23 + margins; 80x40 material cannot
      // hold two plugs at gap 10 in either orientation.
      j.material = { x: 80, y: 40, thickness: 12 };
    });
    expect(() => splitInlayPlugJob({ tmpDir, outdir, job })).toThrow(
      /inlay_plug_job_plug_oversize/,
    );
    expect(existsSync(`${outdir}-inlay-plug`)).toBe(false);
  });

  test("multi-sheet shape refuses by name, no partial plug", () => {
    const { tmpDir, outdir, job } = fakeMulti((j) => {
      j.sheets = [{ index: 0 }];
    });
    expect(() => splitInlayPlugJob({ tmpDir, outdir, job })).toThrow(
      /inlay_plug_job_unsupported_shape/,
    );
    expect(existsSync(`${outdir}-inlay-plug`)).toBe(false);
  });

  test("one part's male without its female refuses by name", () => {
    const { tmpDir, outdir, job } = fakeMulti((j) => {
      j.layers = j.layers.filter(
        (l: Obj) => l.layer !== "P02_P02__VCARVE_D4.00_FEMALE",
      );
    });
    expect(() => splitInlayPlugJob({ tmpDir, outdir, job })).toThrow(
      /inlay_plug_job_missing_female/,
    );
    expect(existsSync(`${outdir}-inlay-plug`)).toBe(false);
  });

  test("degenerate male bbox refuses by name, no partial plug", () => {
    const { tmpDir, outdir, job } = fakeMulti((j) => {
      j.layers[0].est.bbox_mm = [10, 10, 10, 20];
    });
    expect(() => splitInlayPlugJob({ tmpDir, outdir, job })).toThrow(
      /inlay_plug_job_unsupported_shape/,
    );
    expect(existsSync(`${outdir}-inlay-plug`)).toBe(false);
  });
});
