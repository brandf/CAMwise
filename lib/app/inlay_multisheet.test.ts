// v428inlaymultisheet (VCf multi-sheet/flip inlay,
// Round 4) — M1 measurement + failing tests.
//
// Verify-first on base v4 de096a58 (VCe; probe, TMPDIR=
// tmp-scratch, node_modules copied from the boundaryraster
// brepjs sibling, never bun install): four brep signs
// (100x90x12, 90 deg frustum pocket depth 4; two wide
// pockets, two tall — the VCe fixture) with vcarve.inlay
// {glue 0.5, start 1, plug_stock 18} on material
// 300x140x12: inlay-off plans a multi-sheet job, sheets
// [[P01,P02],[P03,P04]] at per-sheet layout (21.35,21.35)/
// (139.05,21.35); inlay-on refuses
// inlay_plug_job_unsupported_shape "already carries
// sheets" and writes neither job. A two-sign job whose
// P01 carries a bottom pocket (30x25, depth 4) plans
// flip_registration ready with SIDE_B_POCKET +
// FLIP_REGISTRATION layers inlay-off; inlay-on refuses
// the same name "already carries flip_registration".
// A sign set too big for one sheet, or with bottom
// features, cannot use inlay at all.
//
// Slice shape (M2): the split composes with sheet
// splitting and flip setups. Multi-sheet female: sheets/
// layout/parts ride the female job unchanged (male layers
// removed as VCd), one plug job for all sheets (VCe plug
// nesting preserved), provenance both ways extended with
// female_sheets + per-pair female_sheet. Flip female:
// flip_registration/side-B/registration layers stay on
// the female job (guides finalise the datum there), the
// plug job is one-sided flat (no flip/bottom/side-B state
// rides into it), provenance records female_flip.
// Refusals narrow to the genuinely unmodellable, named:
// malformed sheet assignment (part unassigned/duplicated,
// layout sheet mismatch, sheets on a non-multi-part job),
// flip registration refused/not-ready (DO NOT FLIP is
// never split into a cuttable pair), an inlay pair layer
// on side B, toolpaths already generated. Hostile
// oversize plug / missing male keep their VCd names, no
// partial plug. Single/multi-part one-sheet VCc-VCe and
// inlay-off paths byte-identical (adjacent suites + off
// leg below).
//
// E2E LEG (Brandon Dec 23): inlay job forcing 2 female
// sheets (210x110 material; e2e fixture shrunk to
// 70x60 signs in M2 — the 300x140 female sim measured
// 350 s wall under sibling load, probes 7324, ok/gouge 0
// — same 2-sheet shape, half the stock area) -> female sheets + plug
// toolpaths/G-code verified (one file per female sheet),
// sim clean gouge 0 both, plug fit per part measured;
// flip inlay e2e (female side A+B G-code verified, sim
// clean, plug one-sided).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/inlay_multisheet.test.ts
//
// v430heavysuitej1: multi/flip e2e + hostile seam
// legs chunked to inlay_multisheet_female_gcode/
// female_sim/plug/flip/flip_sim/seam (full-pass J1,
// each file solo <900 s); this file keeps the valid
// two-sheet seam leg. Census in fullpass_h3_env.
import {
  describe, test, expect, beforeAll, afterAll, afterEach,
} from "bun:test";
// fullpass_h3_env_gc (v428fullpassh3env): e2e legs run
// back to back in one bun process and peak RSS grows leg
// over leg (bead_edge OOM-killed solo at 3869 MB in its
// second e2e sim); force a full GC between tests so each
// leg starts from a collected heap. Assertions unchanged.
afterEach(() => { Bun.gc(true); });

import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runProgram } from "../design/run_program.ts";
import { createKernel } from "../kernel/index.ts";
import {
  cmdGcode, cmdGuides, cmdPlan, cmdToolpaths, type CmdCtx,
} from "./commands.ts";
import { splitInlayPlugJob } from "./inlay_plug_job.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { writeDxf } from "../geometry/dxf.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

const INLAY = { glue_gap_mm: 0.5, start_depth_mm: 1, plug_stock_mm: 18 };
const MATERIAL = "210x110x12";

let root = "";
let progDir = "";
let step = "";
let flipStep = "";

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "inlayms-"));
  progDir = mkdtempSync(join(REPO, ".inlayms-prog-"));
  const prog = (fw: number, fh: number) => `import { box, cut, unwrap, polygon, solid } from "brepjs";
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
  return unwrap(cut(box(70, 60, 12), frustumCavity(35, 30, ${fw}, ${fh}, 8, 4, 4, 4)));
}
`;
  writeFileSync(join(progDir, "wide.brep.ts"), prog(44, 12));
  writeFileSync(join(progDir, "tall.brep.ts"), prog(12, 44));
  await runProgram(join(progDir, "wide.brep.ts"), { stepPath: join(root, "wide.step") });
  await runProgram(join(progDir, "tall.brep.ts"), { stepPath: join(root, "tall.step") });
  const kernel = await createKernel();
  try {
    const load = (p: string) => {
      const bytes = readFileSync(p);
      return kernel.importStep(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      );
    };
    const wide = load(join(root, "wide.step"));
    const tall = load(join(root, "tall.step"));
    step = join(root, "sheet.step");
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound([
      wide,
      kernel.translate(tall, 120, 0, 0),
      kernel.translate(wide, 240, 0, 0),
      kernel.translate(tall, 360, 0, 0),
    ])));
    // Flip fixture: P01 wide sign + bottom pocket
    // (15,15)..(40,35) depth 4, P02 tall sign plain.
    const raw = kernel.raw;
    const wideBottom = raw.getSubShapes(
      raw.cut(wide, raw.makeBoxFromCorners(
        { x: 15, y: 15, z: -1 }, { x: 40, y: 35, z: 4 },
      )),
      "solid",
    )[0]!;
    flipStep = join(root, "flip.step");
    writeFileSync(flipStep, raw.exportStep(raw.makeCompound([
      wideBottom,
      kernel.translate(tall, 120, 0, 0),
    ])));
  } finally {
    kernel[Symbol.dispose]();
  }
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
}, 180_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  if (progDir) rmSync(progDir, { recursive: true, force: true });
});

function ctxFor(name: string, cfg: Obj): CmdCtx {
  const cfgPath = join(root, `${name}-config.json`);
  writeFileSync(cfgPath, JSON.stringify(cfg));
  return { json: true, configPath: cfgPath, home: join(root, "home"), signal: null };
}

const readJob = (dir: string): Obj =>
  JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
const layerNames = (job: Obj) => job.layers.map((l: Obj) => l.layer);

function expectFit(female: Obj, plug: Obj): void {
  for (const pair of plug.inlay_pair_job.pairs) {
    const fem = female.layers.find((l: Obj) => l.layer === pair.female_layer);
    expect(pair.male_bbox_mm[0] - fem.est.bbox_mm[0]).toBeCloseTo(0.5, 3);
    expect(fem.est.bbox_mm[2] - pair.male_bbox_mm[2]).toBeCloseTo(0.5, 3);
    expect(pair.male_bbox_mm[1] - fem.est.bbox_mm[1]).toBeCloseTo(0.5, 3);
    expect(fem.est.bbox_mm[3] - pair.male_bbox_mm[3]).toBeCloseTo(0.5, 3);
    expect(pair.glue_gap_mm).toBe(0.5);
    expect(pair.start_depth_mm).toBe(1);
  }
}

async function expectSimClean(name: string, dir: string): Promise<void> {
  const sim = simVerifyEnvelope(dir) as Obj;
  console.log(
    `inlayms e2e ${name}: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
  );
  expect(sim.ok).toBe(true);
  expect(sim.global.gouge_columns).toBe(0);
  expect(sim.counts.failed_probes).toBe(0);
  for (const p of sim.validation.parts) {
    expect(p.oopsie_volume_mm3).toBe(0);
  }
  Bun.gc(true);
}

// Split-seam shapes (fake multi-part jobs, VCd/VCe pattern).
describe("multi-sheet/flip split seam", () => {
  let seq = 0;
  function fakeMulti(mutate: (job: Obj) => void = () => {}): {
    tmpDir: string; outdir: string; job: Obj;
  } {
    const dir = join(root, `fake-ms-${seq++}`);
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
      ...rect("P02_P02__VCARVE_D4.00_MALE", 51.85, 54.85, 110.85, 77.85),
      ...rect("P02_P02__VCARVE_D4.00_FEMALE", 51.35, 54.35, 111.35, 78.35),
      ...rect("P01_P01__PROFILE_THRU", 21.35, 21.35, 141.35, 111.35),
      ...rect("P02_P02__PROFILE_THRU", 21.35, 21.35, 141.35, 111.35),
    ];
    writeFileSync(
      join(tmpDir, "sheet.dxf"),
      writeDxf(ents, [...new Set(ents.map((e) => e.layer))]),
    );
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
      est: {
        bbox_mm: bbox,
        perimeter_mm: 2 * ((bbox[2] - bbox[0]) + (bbox[3] - bbox[1])),
        area_mm2: (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]),
        min_width_mm: Math.min(bbox[2] - bbox[0], bbox[3] - bbox[1]),
        ...(role
          ? {
              vbit_angle_deg: 90,
              vbit_dia_mm: role === "male" ? 6 : 8,
              inlay_pair: pair(role),
            }
          : {}),
      },
    });
    const layers = [
      layer("P01_P01__VCARVE_D4.00_MALE", "P01_P01", "male", [51.85, 54.85, 110.85, 77.85], 1, 3),
      layer("P01_P01__VCARVE_D4.00_FEMALE", "P01_P01", "female", [51.35, 54.35, 111.35, 78.35], 0, 4),
      layer("P02_P02__VCARVE_D4.00_MALE", "P02_P02", "male", [51.85, 54.85, 110.85, 77.85], 1, 3),
      layer("P02_P02__VCARVE_D4.00_FEMALE", "P02_P02", "female", [51.35, 54.35, 111.35, 78.35], 0, 4),
      layer("P01_P01__PROFILE_THRU", "P01_P01", null, [21.35, 21.35, 141.35, 111.35], 0, 12),
      layer("P02_P02__PROFILE_THRU", "P02_P02", null, [21.35, 21.35, 141.35, 111.35], 0, 12),
    ];
    writeFileSync(
      join(tmpDir, "manifest.txt"),
      "# dxf: sheet.dxf\n# plan: A\n" +
        layers.map((l) =>
          `${l.layer}|${l.operation}|${l.start_depth.toFixed(3)}|${l.cut_depth.toFixed(3)}|${l.part}|VB90-6.00|0.0|v-bit|8.000`,
        ).join("\n") + "\n",
    );
    writeFileSync(join(tmpDir, "report.md"), "# sheet\n");
    const part = (name: string): Obj => ({
      name, label: name.slice(0, 3), z_top: 12, height_mm: 12,
      footprint_mm: [120, 90], x_mm: 21.35, y_mm: 21.35,
      layers: ["VCARVE_D4.00_MALE", "VCARVE_D4.00_FEMALE", "PROFILE_THRU"],
      holes: [], pocket_count: 2,
      stock: {
        thickness: 12, x_min: 21.35, x_max: 141.35,
        y_min: 21.35, y_max: 111.35, z_min: 0, z_max: 12,
      },
    });
    const job: Obj = {
      job_id: "fake-sheet",
      job_version: 2,
      source_step: join(root, "sheet.step"),
      source_step_sha256: "0".repeat(64),
      suggested_material: null,
      material: { x: 300, y: 140, thickness: 12 },
      clamp_margin_mm: 15,
      spacing: { gap_mm: 10 },
      flags: ["[P01_P01] inlay_pair: fake", "[P02_P02] inlay_pair: fake"],
      cut_order: ["drill", "pocket", "profile"],
      parts: [part("P01_P01"), part("P02_P02")],
      layout: [
        { name: "P01_P01", x_mm: 21.35, y_mm: 21.35, w_mm: 120, d_mm: 90, rotate_z_deg: 0, sheet: 0 },
        { name: "P02_P02", x_mm: 21.35, y_mm: 21.35, w_mm: 120, d_mm: 90, rotate_z_deg: 0, sheet: 1 },
      ],
      sheets: [
        { index: 0, parts: ["P01_P01"], material: { x: 300, y: 140, thickness: 12 } },
        { index: 1, parts: ["P02_P02"], material: { x: 300, y: 140, thickness: 12 } },
      ],
      layers,
      tool_plan: {
        chosen: "A", error: null,
        plans: [{
          id: "A", variant: "single", cutting_seconds: 500,
          change_seconds: 120, total_seconds: 620,
          tool_changes: 1, tool_change_seconds: 120,
          finish_pockets: 0, dependency_warnings: [],
          overcuts: [], skipped: [],
          layers: layers.map((l) => ({
            layer: l.layer, operation: l.operation, kind: "v-bit",
            tool_id: "VB90-6.00", seconds: 100, allowance_mm: 0,
            overcut_mm_per_side: 0, tabs: null, note: "",
          })),
          tools: [{ id: "VB90-6.00", kind: "v-bit", dia_mm: 6, tool_number: 1 }],
        }],
      },
      outputs: [],
    };
    mutate(job);
    return { tmpDir, outdir: join(dir, "fake-sheet"), job };
  }


  test("valid two-sheet seam splits with per-pair female_sheet provenance", () => {
    const { tmpDir, outdir, job } = fakeMulti();
    const res = splitInlayPlugJob({ tmpDir, outdir, job })!;
    expect(res.femaleJob.sheets).toHaveLength(2);
    expect(res.plugJob.sheets).toBeUndefined();
    expect(res.femaleJob.inlay_pair_job.female_sheets.map(
      (s: Obj) => [s.index, s.parts],
    )).toEqual([[0, ["P01_P01"]], [1, ["P02_P02"]]]);
    expect(res.femaleJob.inlay_pair_job.pairs.map(
      (p: Obj) => p.female_sheet,
    )).toEqual([0, 1]);
    expect(layerNames(res.femaleJob).some((n: string) => n.includes("_MALE"))).toBe(false);
    expect(
      layerNames(res.plugJob).every(
        (n: string) => n.includes("_MALE") || n.endsWith("_PLUG_PROFILE"),
      ),
    ).toBe(true);
  });
});
