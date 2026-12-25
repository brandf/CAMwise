// v428inlayplugjob (VCc inlay plug separate job/G-code
// split, Round 2 item 14) — M1 repro + failing tests.
//
// Verify-first on base v4 1dd09f72 (probe, TMPDIR=
// tmp-scratch, node_modules copied from the boundaryraster
// brepjs sibling, never bun install): brep sign (120x90x12,
// 90 deg frustum pocket opening [30,33,90,57] depth 4) with
// vcarve.inlay {glue 0.5, start 1, plug_stock 12} plans ONE
// job with layers [VCARVE_D4.00_MALE, VCARVE_D4.00_FEMALE,
// PROFILE_THRU], stock thickness 12, and `camwise gcode`
// posts a single verified .nc whose moves include the male
// plug ops in the female stock (male z_top 11, z_bottom 8).
// No plug job dir, no plug stock, no pair provenance — the
// pair is not cuttable as two setups (VCb residual).
//
// Slice shape (M2): plan with an inlay pair on a single-part
// job splits at assembly, before the swap: the female job
// keeps female + profile layers (male removed from layers,
// tool plans, manifests, report) and a sibling plug job
// `<out>-inlay-plug` carries only the male layer(s) on
// plug_stock_mm stock (z_top/stock/suggested thickness =
// plug stock, male floor_z shifted to plug_stock -
// depth_total, same XY footprint/origin so the glue-gap
// offset measures directly). Both jobs carry an
// inlay_pair_job provenance record (role, pair_id +
// pair_sha256 over source hash + job ids + parameters +
// layer bboxes, female/plug job ids and dir names, layer
// names, parameters) recorded both ways, and a split flag
// naming the sibling setup. Tool plans are filtered per
// side (tools renumbered in planner sequence order incl.
// flat-clearing endmill, changes/cutting/change/total
// recomputed, inter-entry travel dropped rather than
// repriced wrong). Each job then runs toolpaths -> gcode
// (own .nc + setup packet) -> sim-verify on its own stock:
// the plug job's male ops simulate against plug stock (not
// excluded as separate-stock), a legacy unsplit pair job
// keeps the VCb exclusion. Inlay off/absent: no male layer,
// no split, no plug dir, byte-identical path. Hostile:
// plug stock <= pocket depth refuses
// inlay_pair_plug_stock_too_thin, a male without its female
// (or female without male) refuses
// inlay_plug_job_missing_female/_male, a multi-part pair
// without male DXF geometry refuses
// inlay_plug_job_unsupported_shape (VCd v428inlaymultipart
// splits real multi-part pairs — see
// inlay_multipart.test.ts), an
// unwritable/unrelated plug sibling refuses
// inlay_plug_job_unwritable — all before any swap, no
// partial plug job, female untouched. Rerun of a plug job
// refuses inlay_plug_job_rerun_unsupported (rerun the female
// job to regenerate the pair); female rerun re-splits.
//
// E2E LEG (Brandon Dec 23): brep sign v-carve fixture ->
// inlay on (plug stock 18, deliberately != female 12) ->
// female job + separate plug job both plan/toolpaths/G-code
// verify + sim-verify clean, plug bbox offset = glue gap
// 0.5 measured, provenance matches both ways; inlay-off leg
// plain, no plug dir.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/inlay_plug_job.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runProgram } from "../design/run_program.ts";
import {
  cmdGcode, cmdGuides, cmdPlan, cmdRerun, cmdToolpaths, type CmdCtx,
} from "./commands.ts";
import { splitInlayPlugJob } from "./inlay_plug_job.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { writeDxf } from "../geometry/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

// Plug stock 18 != female stock 12, so own-stock is measured,
// not assumed from equal thicknesses.
const INLAY = { glue_gap_mm: 0.5, start_depth_mm: 1, plug_stock_mm: 18 };

let root = "";
let progDir = "";
let step = "";

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "inlayplug-"));
  progDir = mkdtempSync(join(REPO, ".inlayplug-prog-"));
  const prog = join(progDir, "sign.brep.ts");
  writeFileSync(prog, `import { box, cut, unwrap, polygon, solid } from "brepjs";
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
  step = join(root, "sign.step");
  await runProgram(prog, { stepPath: step });
}, 120_000);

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

describe("inlay plug job split e2e (sign -> female + plug jobs)", () => {
  test(
    "pair on: two jobs, own stock, provenance both ways, both toolpaths/gcode/sim clean; off: no plug",
    async () => {
      const base = { toolplan: { tool_change_seconds: 120 } };
      const femaleDir = join(root, "sign-job");
      const plugDir = join(root, "sign-job-inlay-plug");
      const ctx = ctxFor("on", { ...base, vcarve: { inlay: INLAY } });
      const planned = await cmdPlan(ctx, { step, out: femaleDir, mode: "full" });
      expect(planned.human).toContain("sign-job-inlay-plug");
      expect(existsSync(join(plugDir, "job.json"))).toBe(true);

      const female = readJob(femaleDir);
      const plug = readJob(plugDir);
      // Female job: pocket + profile, no male anywhere in the
      // cutting definition.
      expect(layerNames(female)).toEqual(["VCARVE_D4.00_FEMALE", "PROFILE_THRU"]);
      expect(female.stock.thickness).toBe(12);
      expect(female.z_top).toBe(12);
      expect(
        readFileSync(join(femaleDir, "manifest.txt"), "utf-8"),
      ).not.toContain("_MALE");
      // Plug job: male + tabbed profile cut last
      // (v428plugprofilecut), on its own 18 mm stock.
      expect(layerNames(plug)).toEqual([
        "VCARVE_D4.00_MALE", "VCARVE_D4.00_PLUG_PROFILE",
      ]);
      const plugProfile = plug.layers[1];
      expect(plugProfile.operation).toBe("profile");
      expect(plugProfile.start_depth).toBe(0);
      expect(plugProfile.cut_depth).toBe(18);
      expect(plugProfile.floor_z).toBe(0);
      expect(plug.job_id).toBe("sign-job-inlay-plug");
      expect(plug.stock.thickness).toBe(18);
      expect(plug.stock.z_max).toBe(18);
      expect(plug.z_top).toBe(18);
      expect(plug.suggested_material.thickness).toBe(18);
      expect(plug.holes).toEqual([]);
      const male = plug.layers[0];
      expect(male.start_depth).toBe(1);
      expect(male.cut_depth).toBe(3);
      // Floor one pocket-depth below the plug top: 18 - 4.
      expect(male.floor_z).toBe(14);
      expect(
        readFileSync(join(plugDir, "manifest.txt"), "utf-8"),
      ).not.toContain("_FEMALE");
      expect(
        readFileSync(join(plugDir, "manifest.txt"), "utf-8"),
      ).not.toContain("PROFILE_THRU");
      expect(
        readFileSync(join(plugDir, "manifest.txt"), "utf-8"),
      ).toContain("# tabs: VCARVE_D4.00_PLUG_PROFILE|");
      // Plug bbox offset = glue gap, measured.
      const femaleLayer = female.layers[0];
      expect(male.est.bbox_mm[0] - femaleLayer.est.bbox_mm[0]).toBeCloseTo(0.5, 3);
      expect(femaleLayer.est.bbox_mm[2] - male.est.bbox_mm[2]).toBeCloseTo(0.5, 3);
      expect(male.est.bbox_mm[1] - femaleLayer.est.bbox_mm[1]).toBeCloseTo(0.5, 3);
      // Provenance recorded both ways, matching.
      const fp = female.inlay_pair_job;
      const pp = plug.inlay_pair_job;
      expect(fp.role).toBe("female");
      expect(pp.role).toBe("plug");
      expect(fp.pair_id).toBe(pp.pair_id);
      expect(fp.pair_sha256).toBe(pp.pair_sha256);
      expect(fp.pair_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(fp.female_job_id).toBe("sign-job");
      expect(pp.female_job_id).toBe("sign-job");
      expect(fp.plug_job_id).toBe("sign-job-inlay-plug");
      expect(pp.plug_job_id).toBe("sign-job-inlay-plug");
      expect(fp.parameters).toEqual(INLAY);
      expect(pp.parameters).toEqual(INLAY);
      expect(fp.female_layers).toEqual(["VCARVE_D4.00_FEMALE"]);
      expect(pp.male_layers).toEqual(["VCARVE_D4.00_MALE"]);
      expect(pp.plug_profile_layers).toEqual(["VCARVE_D4.00_PLUG_PROFILE"]);
      expect(fp.plug_profile_layers).toEqual(pp.plug_profile_layers);
      expect(
        female.flags.some((f: string) => f.includes("inlay_plug_job:")),
      ).toBe(true);
      expect(
        plug.flags.some((f: string) => f.includes("inlay_plug_job:")),
      ).toBe(true);
      // Female tool plan filtered; plug tool plan re-planned
      // with the profile entry last and tabbed.
      const fChosen = female.tool_plan.plans.find(
        (p: Obj) => p.id === female.tool_plan.chosen,
      );
      expect(fChosen.layers.map((l: Obj) => l.layer)).toEqual(layerNames(female));
      expect(fChosen.tools.map((t: Obj) => t.id)).not.toContain("VB90-6.00");
      const pChosen = plug.tool_plan.plans.find(
        (p: Obj) => p.id === plug.tool_plan.chosen,
      );
      expect(pChosen.layers.map((l: Obj) => l.layer)).toEqual([
        "VCARVE_D4.00_MALE", "VCARVE_D4.00_PLUG_PROFILE",
      ]);
      expect(pChosen.layers[0].tool_id).toBe("VB90-6.00");
      expect(pChosen.layers[0].tabs).toBeNull();
      expect(pChosen.layers[1].operation).toBe("profile");
      expect(pChosen.layers[1].tabs.count).toBeGreaterThanOrEqual(2);
      expect(pChosen.tools.map((t: Obj) => t.tool_number)).toEqual(
        pChosen.tools.map((_: Obj, i: number) => i + 1),
      );

      // Guides on the plug job (v428plugclampguide): clamps
      // placed in the waste frame clear of the profile kerf
      // before toolpaths exist, clearance asserted
      // numerically against the plug outline.
      const guidesHome = join(root, "home");
      for (const f of ["machine.json", "clamps.json"]) {
        copyFileSync(
          join(REPO, "lib", "pipeline", "testdata", "guides-fixture", f),
          join(guidesHome, f),
        );
      }
      await cmdGuides(ctx, { job_dir: plugDir });
      const guidedPlug = readJob(plugDir);
      const plugClamps = guidedPlug.workholding.clamps as Obj[];
      expect(plugClamps.length).toBeGreaterThanOrEqual(2);
      const outline = male.est.bbox_mm as number[];
      const profileTool = pChosen.tools.find(
        (t: Obj) => t.kind === "endmill",
      );
      for (const clamp of plugClamps) {
        const [w, d] = clamp.footprint_mm as number[];
        const rx0 = clamp.x_mm - w! / 2;
        const ry0 = clamp.y_mm - d! / 2;
        const rx1 = clamp.x_mm + w! / 2;
        const ry1 = clamp.y_mm + d! / 2;
        const dx = Math.max(outline[0]! - rx1, rx0 - outline[2]!);
        const dy = Math.max(outline[1]! - ry1, ry0 - outline[3]!);
        const sep = dx > 0 || dy > 0
          ? Math.hypot(Math.max(dx, 0), Math.max(dy, 0))
          : Math.max(dx, dy);
        // Outside the plug, clear of kerf dia + 5 keep-out.
        expect(sep).toBeGreaterThanOrEqual(
          profileTool.dia_mm + 5 - 1e-9,
        );
      }
      console.log(
        `inlay plug e2e guides: clamps ${JSON.stringify(plugClamps.map((c) => [c.x_mm, c.y_mm]))} ` +
          `outline ${JSON.stringify(outline)}`,
      );

      // Both jobs: toolpaths -> gcode (own .nc + setup packet)
      // -> sim-verify clean on their own stock.
      for (const [name, dir] of [["female", femaleDir], ["plug", plugDir]] as const) {
        await cmdToolpaths(ctx, { job_dir: dir });
        const g = await cmdGcode(ctx, { job_dir: dir });
        const job = readJob(dir);
        expect(job.gcode.length).toBeGreaterThan(0);
        expect(job.gcode.every((e: Obj) => e.verified === true)).toBe(true);
        const gcodeFiles = readdirSync(join(dir, "gcode"));
        expect(gcodeFiles.some((f) => f.endsWith(".nc"))).toBe(true);
        expect(gcodeFiles.some((f) => f.endsWith(".setup.json"))).toBe(true);
        expect(gcodeFiles.some((f) => f.endsWith(".setup.md"))).toBe(true);
        const setup = JSON.parse(
          readFileSync(
            join(dir, "gcode", gcodeFiles.find((f) => f.endsWith(".setup.json"))!),
            "utf-8",
          ),
        ) as Obj;
        expect(JSON.stringify(setup)).toContain(
          name === "plug" ? "VCARVE_D4.00_MALE" : "VCARVE_D4.00_FEMALE",
        );
        const sim = simVerifyEnvelope(dir) as Obj;
        console.log(
          `inlay plug e2e ${name}: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
            `failed_probes ${sim.counts?.failed_probes} ` +
            `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3} ` +
            `excluded ${sim.inlay_pair_sim?.excluded_operations ?? 0}`,
        );
        expect(sim.ok).toBe(true);
        expect(sim.global.gouge_columns).toBe(0);
        expect(sim.counts.failed_probes).toBe(0);
        expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
        if (name === "plug") {
          // Clamp check clean (v428plugclampguide): the
          // guides-placed clamps clear the flown tool and
          // holder cylinders, measured by sim verify.
          expect(sim.clamp_collision.verdict).toBe("pass");
          expect(sim.clamp_collision.collision_count).toBe(0);
          expect(sim.clamp_collision.min_clearance_mm)
            .toBeGreaterThan(0);
          expect(sim.holder_collision.verdict).toBe("pass");
          expect(sim.holder_collision.collision_count).toBe(0);
          console.log(
            `inlay plug e2e clamp check: tool min clearance ` +
              `${sim.clamp_collision.min_clearance_mm} mm, holder ` +
              `${sim.holder_collision.min_clearance_mm} mm`,
          );
        }
        // Neither split job excludes ops as separate-stock:
        // each simulates its own stock.
        expect(sim.inlay_pair_sim).toBeUndefined();
        void g;
      }
      // Plug toolpath Z band sits in plug stock: top 17
      // (18 - start 1), floor 14.
      const plugAfter = readJob(plugDir);
      const maleOps = plugAfter.toolpaths.operations.filter(
        (o: Obj) => o.layer === "VCARVE_D4.00_MALE" && o.moves.length > 0,
      );
      expect(maleOps.length).toBeGreaterThan(0);
      expect(Math.max(...maleOps.map((o: Obj) => o.z_top_mm))).toBeCloseTo(17, 3);
      expect(Math.min(...maleOps.map((o: Obj) => o.z_bottom_mm))).toBeCloseTo(14, 3);
      // Plug profile ops fly last (profile-last invariant),
      // through the full plug stock, with tabs.
      const plugOps = plugAfter.toolpaths.operations.filter(
        (o: Obj) => o.moves.length > 0,
      );
      const profileOps = plugOps.filter(
        (o: Obj) => o.layer === "VCARVE_D4.00_PLUG_PROFILE",
      );
      expect(profileOps.length).toBeGreaterThan(0);
      expect(
        plugOps.slice(plugOps.indexOf(profileOps[0])).every(
          (o: Obj) => o.operation === "profile",
        ),
      ).toBe(true);
      expect(Math.min(...profileOps.map((o: Obj) => o.z_bottom_mm))).toBeCloseTo(0, 3);
      expect(
        profileOps.some((o: Obj) => (o.tabs?.count ?? 0) >= 2),
      ).toBe(true);

      // Rerun of the plug job refuses by name; rerun of the
      // female job regenerates the pair and re-splits.
      await expect(cmdRerun(ctx, { job_dir: plugDir })).rejects.toThrow(
        /inlay_plug_job_rerun_unsupported/,
      );
      await cmdRerun(ctx, { job_dir: femaleDir });
      expect(layerNames(readJob(femaleDir))).toEqual([
        "VCARVE_D4.00_FEMALE",
        "PROFILE_THRU",
      ]);
      expect(layerNames(readJob(plugDir))).toEqual([
        "VCARVE_D4.00_MALE", "VCARVE_D4.00_PLUG_PROFILE",
      ]);
      expect(readJob(plugDir).stock.thickness).toBe(18);

      // Inlay off: plain job, no plug sibling, no provenance.
      const offDir = join(root, "sign-off");
      const offCtx = ctxFor("off", { ...base, vcarve: { inlay: false } });
      await cmdPlan(offCtx, { step, out: offDir, mode: "full" });
      expect(existsSync(join(root, "sign-off-inlay-plug"))).toBe(false);
      const off = readJob(offDir);
      expect(layerNames(off)).toEqual(["VCARVE_D4.00", "PROFILE_THRU"]);
      expect(off.inlay_pair_job).toBeUndefined();
      expect(off.flags.some((f: string) => f.includes("inlay"))).toBe(false);
    },
    600_000,
  );
});

// Hostile split inputs, driven at the split seam with a
// synthetic assembled pair job (the classify-level hostile
// parameters already refuse in vcarve_inlay.test.ts; these
// pin the split's own refusals: no partial plug job, the
// female tmp untouched).
describe("inlay plug split hostile refusals", () => {
  let seq = 0;
  function fakePair(mutate: (job: Obj) => void): {
    tmpDir: string; outdir: string; job: Obj;
  } {
    const dir = join(root, `fake-${seq++}`);
    const tmpDir = join(dir, "tmp");
    mkdirSync(join(tmpDir, "inputs"), { recursive: true });
    writeFileSync(join(tmpDir, "inputs", "config.json"), "{}");
    // Real male/female outline entities: the split reads
    // the male outline for the plug profile cut
    // (v428plugprofilecut).
    const rect = (layer: string, x0: number, y0: number, x1: number, y1: number) => ([
      { layer, type: "LINE" as const, x1: x0, y1: y0, x2: x1, y2: y0 },
      { layer, type: "LINE" as const, x1: x1, y1: y0, x2: x1, y2: y1 },
      { layer, type: "LINE" as const, x1: x1, y1: y1, x2: x0, y2: y1 },
      { layer, type: "LINE" as const, x1: x0, y1: y1, x2: x0, y2: y0 },
    ]);
    const ents = [
      ...rect("VCARVE_D4.00_MALE", 30.5, 33.5, 89.5, 56.5),
      ...rect("VCARVE_D4.00_FEMALE", 30, 33, 90, 57),
    ];
    writeFileSync(
      join(tmpDir, "sign.dxf"),
      writeDxf(ents, [...new Set(ents.map((e) => e.layer))]),
    );
    writeFileSync(
      join(tmpDir, "manifest.txt"),
      "# dxf: sign.dxf\n# plan: A\n" +
        "VCARVE_D4.00_MALE|vcarve|1.000|3.000||VB90-6.00|0.0|v-bit|8.000\n" +
        "VCARVE_D4.00_FEMALE|vcarve|0.000|4.000||VB90-8.00|0.0|v-bit|8.000\n",
    );
    writeFileSync(join(tmpDir, "report.md"), "# sign\n");
    const pair = (role: string) => ({
      role, glue_gap_mm: 0.5, start_depth_mm: 1,
      plug_stock_mm: 18, pocket_depth_mm: 4, proud_mm: 0.5,
    });
    const job: Obj = {
      job_id: "fake-job",
      job_version: 2,
      source_step: join(root, "sign.step"),
      source_step_sha256: "0".repeat(64),
      stock: { thickness: 12, x_min: 0, x_max: 120, y_min: 0, y_max: 90, z_min: 0, z_max: 12 },
      z_top: 12,
      suggested_material: { x: 120, y: 90, thickness: 12 },
      material: null,
      holes: [],
      pocket_count: 1,
      post_process: [],
      flags: ["inlay_pair: fake"],
      cut_order: ["drill", "pocket", "profile"],
      layers: [
        {
          layer: "VCARVE_D4.00_MALE", operation: "vcarve",
          start_depth: 1, cut_depth: 3, depth_total: 4, floor_z: 8,
          segment_count: 4,
          est: {
            bbox_mm: [30.5, 33.5, 89.5, 56.5], perimeter_mm: 164,
            area_mm2: 1357, min_width_mm: 23,
            vbit_angle_deg: 90, vbit_dia_mm: 6, inlay_pair: pair("male"),
          },
        },
        {
          layer: "VCARVE_D4.00_FEMALE", operation: "vcarve",
          start_depth: 0, cut_depth: 4, depth_total: 4, floor_z: 8,
          segment_count: 4,
          est: {
            bbox_mm: [30, 33, 90, 57], perimeter_mm: 168,
            area_mm2: 1440, min_width_mm: 24,
            vbit_angle_deg: 90, vbit_dia_mm: 8, inlay_pair: pair("female"),
          },
        },
      ],
      tool_plan: {
        chosen: "A",
        error: null,
        plans: [{
          id: "A", variant: "single", cutting_seconds: 290.1,
          change_seconds: 120, total_seconds: 410.1,
          tool_changes: 1, tool_change_seconds: 120,
          finish_pockets: 0, dependency_warnings: [],
          overcuts: [], skipped: [],
          layers: [
            { layer: "VCARVE_D4.00_MALE", operation: "vcarve", kind: "v-bit", tool_id: "VB90-6.00", seconds: 136.1, allowance_mm: 0, overcut_mm_per_side: 0, tabs: null, note: "" },
            { layer: "VCARVE_D4.00_FEMALE", operation: "vcarve", kind: "v-bit", tool_id: "VB90-8.00", seconds: 154, allowance_mm: 0, overcut_mm_per_side: 0, tabs: null, note: "" },
          ],
          tools: [
            { id: "VB90-6.00", kind: "v-bit", dia_mm: 6, tool_number: 1 },
            { id: "VB90-8.00", kind: "v-bit", dia_mm: 8, tool_number: 2 },
          ],
        }],
      },
      outputs: [],
    };
    mutate(job);
    return { tmpDir, outdir: join(dir, "fake-job"), job };
  }

  test("plug stock too thin refuses by name, no partial plug", () => {
    const { tmpDir, outdir, job } = fakePair((j) => {
      for (const l of j.layers) l.est.inlay_pair.plug_stock_mm = 4;
    });
    expect(() => splitInlayPlugJob({ tmpDir, outdir, job })).toThrow(
      /inlay_pair_plug_stock_too_thin/,
    );
    expect(existsSync(`${outdir}-inlay-plug`)).toBe(false);
  });

  test("male without female refuses by name", () => {
    const { tmpDir, outdir, job } = fakePair((j) => {
      j.layers = j.layers.filter((l: Obj) => !l.layer.endsWith("_FEMALE"));
    });
    expect(() => splitInlayPlugJob({ tmpDir, outdir, job })).toThrow(
      /inlay_plug_job_missing_female/,
    );
    expect(existsSync(`${outdir}-inlay-plug`)).toBe(false);
  });

  test("female without male refuses by name", () => {
    const { tmpDir, outdir, job } = fakePair((j) => {
      j.layers = j.layers.filter((l: Obj) => !l.layer.endsWith("_MALE"));
    });
    expect(() => splitInlayPlugJob({ tmpDir, outdir, job })).toThrow(
      /inlay_plug_job_missing_male/,
    );
    expect(existsSync(`${outdir}-inlay-plug`)).toBe(false);
  });

  test("multi-part pair without male DXF geometry refuses by name", () => {
    const { tmpDir, outdir, job } = fakePair((j) => {
      j.parts = [{ name: "P01_P01", z_top: 12, layers: [] }];
      j.layout = [];
    });
    // Strip the male outline from the DXF: no male geometry
    // to nest or profile.
    writeFileSync(join(tmpDir, "sign.dxf"), "0\nEOF\n");
    expect(() => splitInlayPlugJob({ tmpDir, outdir, job })).toThrow(
      /inlay_plug_job_unsupported_shape/,
    );
    expect(existsSync(`${outdir}-inlay-plug`)).toBe(false);
  });

  test("unrelated plug sibling refuses by name, sibling untouched", () => {
    const { tmpDir, outdir, job } = fakePair(() => {});
    writeFileSync(`${outdir}-inlay-plug`, "not a job dir");
    expect(() => splitInlayPlugJob({ tmpDir, outdir, job })).toThrow(
      /inlay_plug_job_unwritable/,
    );
    expect(readFileSync(`${outdir}-inlay-plug`, "utf-8")).toBe("not a job dir");
  });

  test("no pair layers: split is a no-op (null)", () => {
    const { tmpDir, outdir, job } = fakePair((j) => {
      j.layers = [{
        layer: "PROFILE_THRU", operation: "profile",
        start_depth: 0, cut_depth: 12, segment_count: 4, est: {},
      }];
    });
    expect(splitInlayPlugJob({ tmpDir, outdir, job })).toBeNull();
    expect(existsSync(`${outdir}-inlay-plug`)).toBe(false);
  });
});
