// v428plugprofilecut — inlay plug profile cut (Round 5
// residual).
//
// Verify-first on base v4 11c5960a (probe at the split seam,
// TMPDIR=tmp-scratch, node_modules copied from the
// boundaryraster sibling, never bun install): a single-part
// pair (male bbox [30.5,33.5,89.5,56.5], plug stock 18)
// splits to female [VCARVE_D4.00_FEMALE, PROFILE_THRU] and
// plug [VCARVE_D4.00_MALE] — plug plan layers
// [VCARVE_D4.00_MALE:vcarve:tabs=null], plug manifest one
// vcarve line, no profile op, no tabs. Root cause:
// splitInlayPlugJob builds plugJob.layers from the male
// layers only and filterToolPlan keeps only male entries;
// no profile layer is ever synthesized for the plug outline,
// so the plug is never released from plug stock (operator
// hand-saws it out). Female profiles normally.
//
// Slice shape (M2): the plug job gains one profile layer per
// male plug, `<base>_PLUG_PROFILE`, around the male outline
// at its plug-sheet placement, through the full plug stock
// (start 0, cut = plug_stock_mm, floor 0), planned through
// the same planner/tab machinery as normal parts (planTools
// re-plan of the plug layers: profile entries last —
// profile-last invariant — tabs on every profile, never on
// the vcarve), DXF entities duplicated onto the profile
// layer in the plug DXF only (female job/DXF byte-identical),
// manifest regenerated for the plug side (# tabs + profile
// line). Plug-stock bounds: the profile kerf (chosen tool
// diameter outward from the outline) must fit the plug
// stock / sheet and clear neighbouring plugs; a profile
// that cannot fit refuses inlay_plug_job_plug_profile_
// oversize by name before any swap, no partial plug.
// Multi-part / multi-sheet / flip-female plug jobs: every
// plug profiled, plug stays one-sided (DO NOT FLIP).
// Inlay off: split stays null, byte-identical path.
//
// E2E LEG: inlay pair plan -> female + plug toolpaths ->
// both G-code verified -> both sim ok gouge 0, plug profile
// last with tabs asserted in op order (inlay_plug_job.test.ts
// e2e, extended in M2).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/inlay_plug_profile_cut.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { splitInlayPlugJob } from "./inlay_plug_job.ts";
import { extractEntities, writeDxf } from "../geometry/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

let root = "";
beforeAll(() => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "plugprofile-"));
});
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const rect = (layer: string, x0: number, y0: number, x1: number, y1: number) => ([
  { layer, type: "LINE" as const, x1: x0, y1: y0, x2: x1, y2: y0 },
  { layer, type: "LINE" as const, x1: x1, y1: y0, x2: x1, y2: y1 },
  { layer, type: "LINE" as const, x1: x1, y1: y1, x2: x0, y2: y1 },
  { layer, type: "LINE" as const, x1: x0, y1: y1, x2: x0, y2: y0 },
]);
const pair = (role: string) => ({
  role, glue_gap_mm: 0.5, start_depth_mm: 1,
  plug_stock_mm: 18, pocket_depth_mm: 4, proud_mm: 0.5,
});
const vbit = (id: string, dia: number, n: number): Obj => ({
  id, kind: "v-bit", dia_mm: dia, tool_number: n, angle_deg: 90,
  name: `90 V-bit ${dia}mm`, feed_mm_s: 20, plunge_mm_s: 5,
  spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: dia * 0.4,
});
const endmill = (n: number): Obj => ({
  id: "EM6.35", kind: "endmill", dia_mm: 6.35, tool_number: n,
  name: "1/4in endmill", feed_mm_s: 25, plunge_mm_s: 8,
  spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54,
});
const planEntry = (layer: string, op: string, kind: string, tool: string, seconds: number): Obj => ({
  layer, operation: op, kind, tool_id: tool, seconds,
  allowance_mm: 0, overcut_mm_per_side: 0,
  tabs: op === "profile" ? { count: 4, length_mm: 5, thickness_mm: 3 } : null,
  note: "",
});

let seq = 0;
function fakeSingle(mutate: (job: Obj) => void): {
  tmpDir: string; outdir: string; job: Obj;
} {
  const dir = join(root, `fake-single-${seq++}`);
  const tmpDir = join(dir, "tmp");
  mkdirSync(join(tmpDir, "inputs"), { recursive: true });
  writeFileSync(join(tmpDir, "inputs", "config.json"), "{}");
  const ents = [
    ...rect("VCARVE_D4.00_MALE", 30.5, 33.5, 89.5, 56.5),
    ...rect("VCARVE_D4.00_FEMALE", 30, 33, 90, 57),
    ...rect("PROFILE_THRU", 0, 0, 120, 90),
  ];
  writeFileSync(
    join(tmpDir, "sign.dxf"),
    writeDxf(ents, [...new Set(ents.map((e) => e.layer))]),
  );
  writeFileSync(
    join(tmpDir, "manifest.txt"),
    "# dxf: sign.dxf\n# plan: A\n" +
      "VCARVE_D4.00_MALE|vcarve|1.000|3.000||VB90-6.00|0.0|v-bit|8.000\n" +
      "VCARVE_D4.00_FEMALE|vcarve|0.000|4.000||VB90-8.00|0.0|v-bit|8.000\n" +
      "PROFILE_THRU|profile|0.000|12.000||EM6.35|0.0|endmill|\n",
  );
  writeFileSync(join(tmpDir, "report.md"), "# sign\n");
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
      {
        layer: "PROFILE_THRU", operation: "profile",
        start_depth: 0, cut_depth: 12, depth_total: 12, floor_z: 0,
        segment_count: 4,
        est: { bbox_mm: [0, 0, 120, 90], perimeter_mm: 420, area_mm2: 10800, min_width_mm: 90 },
      },
    ],
    tool_plan: {
      chosen: "A", error: null,
      plans: [{
        id: "A", variant: "single", cutting_seconds: 330,
        change_seconds: 240, total_seconds: 570,
        tool_changes: 2, tool_change_seconds: 120,
        finish_pockets: 0, dependency_warnings: [],
        overcuts: [], skipped: [],
        layers: [
          planEntry("VCARVE_D4.00_MALE", "vcarve", "v-bit", "VB90-6.00", 136.1),
          planEntry("VCARVE_D4.00_FEMALE", "vcarve", "v-bit", "VB90-8.00", 154),
          planEntry("PROFILE_THRU", "profile", "endmill", "EM6.35", 40),
        ],
        tools: [vbit("VB90-6.00", 6, 1), vbit("VB90-8.00", 8, 2), endmill(3)],
      }],
    },
    outputs: [],
  };
  mutate(job);
  return { tmpDir, outdir: join(dir, "fake-job"), job };
}

function fakeMulti(mutate: (job: Obj) => void): {
  tmpDir: string; outdir: string; job: Obj;
} {
  const dir = join(root, `fake-multi-${seq++}`);
  const tmpDir = join(dir, "tmp");
  mkdirSync(join(tmpDir, "inputs"), { recursive: true });
  writeFileSync(join(tmpDir, "inputs", "config.json"), "{}");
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
      perimeter_mm: 2 * ((bbox[2]! - bbox[0]!) + (bbox[3]! - bbox[1]!)),
      area_mm2: (bbox[2]! - bbox[0]!) * (bbox[3]! - bbox[1]!),
      min_width_mm: Math.min(bbox[2]! - bbox[0]!, bbox[3]! - bbox[1]!),
      ...(role
        ? {
            vbit_angle_deg: 90,
            vbit_dia_mm: role === "male" ? 6 : 8,
            inlay_pair: pair(role),
          }
        : {}),
    },
  });
  const job: Obj = {
    job_id: "fake-sheet",
    job_version: 2,
    source_step: join(root, "sheet.step"),
    source_step_sha256: "0".repeat(64),
    stock: { thickness: 12, x_min: 0, x_max: 310, y_min: 0, y_max: 140, z_min: 0, z_max: 12 },
    z_top: 12,
    suggested_material: { x: 310, y: 140, thickness: 12 },
    material: null,
    clamp_margin_mm: 15,
    spacing: { gap_mm: 10 },
    holes: [],
    pocket_count: 2,
    post_process: [],
    flags: ["[P01_P01] inlay_pair: fake", "[P02_P02] inlay_pair: fake"],
    cut_order: ["drill", "pocket", "profile"],
    parts: ["P01_P01", "P02_P02"].map((name, i) => ({
      name, label: name.slice(0, 3), z_top: 12, height_mm: 12,
      footprint_mm: [120, 90],
      x_mm: i === 0 ? 21.35 : 159.05, y_mm: 21.35,
      layers: ["VCARVE_D4.00_MALE", "VCARVE_D4.00_FEMALE", "PROFILE_THRU"],
      holes: [], pocket_count: 2,
      stock: {
        thickness: 12, x_min: i === 0 ? 21.35 : 159.05,
        x_max: i === 0 ? 141.35 : 279.05, y_min: 21.35, y_max: 111.35,
        z_min: 0, z_max: 12,
      },
    })),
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
          planEntry("P01_P01__VCARVE_D4.00_MALE", "vcarve", "v-bit", "VB90-6.00", 100),
          planEntry("P01_P01__VCARVE_D4.00_FEMALE", "vcarve", "v-bit", "VB90-8.00", 110),
          planEntry("P02_P02__VCARVE_D4.00_MALE", "vcarve", "v-bit", "VB90-6.00", 100),
          planEntry("P02_P02__VCARVE_D4.00_FEMALE", "vcarve", "v-bit", "VB90-8.00", 110),
          planEntry("P01_P01__PROFILE_THRU", "profile", "endmill", "EM6.35", 40),
          planEntry("P02_P02__PROFILE_THRU", "profile", "endmill", "EM6.35", 40),
        ],
        tools: [vbit("VB90-6.00", 6, 1), vbit("VB90-8.00", 8, 2), endmill(3)],
      }],
    },
    outputs: [],
  };
  mutate(job);
  return { tmpDir, outdir: join(dir, "fake-sheet"), job };
}

const chosenPlan = (job: Obj): Obj =>
  job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen) ??
  job.tool_plan.plans[0];

describe("inlay plug profile cut", () => {
  test("single-part: plug gains tabbed profile last, through plug stock; female unchanged", () => {
    const { tmpDir, outdir, job } = fakeSingle(() => {});
    const femaleDxfBefore = readFileSync(join(tmpDir, "sign.dxf"), "utf-8");
    const res = splitInlayPlugJob({ tmpDir, outdir, job })!;
    // Female side untouched: layers + DXF byte-identical.
    expect(res.femaleJob.layers.map((l: Obj) => l.layer)).toEqual([
      "VCARVE_D4.00_FEMALE", "PROFILE_THRU",
    ]);
    expect(readFileSync(join(tmpDir, "sign.dxf"), "utf-8")).toBe(femaleDxfBefore);
    // Plug: male + profile, profile last in layers and plan.
    expect(res.plugJob.layers.map((l: Obj) => l.layer)).toEqual([
      "VCARVE_D4.00_MALE", "VCARVE_D4.00_PLUG_PROFILE",
    ]);
    const prof = res.plugJob.layers[1];
    expect(prof.operation).toBe("profile");
    expect(prof.start_depth).toBe(0);
    expect(prof.cut_depth).toBe(18);
    expect(prof.floor_z).toBe(0);
    expect(prof.est.bbox_mm).toEqual([30.5, 33.5, 89.5, 56.5]);
    const plan = chosenPlan(res.plugJob);
    expect(plan.layers.map((l: Obj) => l.layer)).toEqual([
      "VCARVE_D4.00_MALE", "VCARVE_D4.00_PLUG_PROFILE",
    ]);
    expect(plan.layers[0].tabs).toBeNull();
    expect(plan.layers[1].operation).toBe("profile");
    expect(plan.layers[1].kind).toBe("endmill");
    expect(plan.layers[1].tabs.count).toBeGreaterThanOrEqual(2);
    expect(plan.layers[1].tabs.thickness_mm).toBeGreaterThan(0);
    expect(plan.layers[1].tabs.thickness_mm).toBeLessThan(18);
    expect(plan.layers[1].seconds).toBeGreaterThan(0);
    // Manifest: # tabs line + profile line last.
    const manifest = readFileSync(join(res.plugTmpDir, "manifest.txt"), "utf-8");
    expect(manifest).toContain("# tabs: VCARVE_D4.00_PLUG_PROFILE|");
    const dataLines = manifest.split("\n").filter((l) => l && !l.startsWith("#"));
    expect(dataLines[dataLines.length - 1]).toStartWith(
      "VCARVE_D4.00_PLUG_PROFILE|profile|0.000|18.000|",
    );
    // Plug DXF carries the profile outline = male outline.
    const ents = extractEntities(
      readFileSync(join(res.plugTmpDir, "sign.dxf"), "utf-8"),
    );
    const profEnts = ents.filter((e) => e.layer === "VCARVE_D4.00_PLUG_PROFILE");
    expect(profEnts.length).toBe(4);
    const xs = profEnts.flatMap((e: Obj) => [e.x1, e.x2]);
    const ys = profEnts.flatMap((e: Obj) => [e.y1, e.y2]);
    expect(Math.min(...xs)).toBeCloseTo(30.5, 3);
    expect(Math.max(...xs)).toBeCloseTo(89.5, 3);
    expect(Math.min(...ys)).toBeCloseTo(33.5, 3);
    expect(Math.max(...ys)).toBeCloseTo(56.5, 3);
    // Flag names the release cut so the operator tabs it out.
    expect(
      res.plugJob.flags.some(
        (f: string) => f.includes("PLUG_PROFILE") && /tab/i.test(f),
      ),
    ).toBe(true);
  });

  test("multi-part: every plug profiled, profiles last, kerf inside plug sheet", () => {
    const { tmpDir, outdir, job } = fakeMulti(() => {});
    const res = splitInlayPlugJob({ tmpDir, outdir, job })!;
    const names = res.plugJob.layers.map((l: Obj) => l.layer);
    expect(names.filter((n: string) => n.endsWith("_PLUG_PROFILE")).sort()).toEqual([
      "P01_P01__VCARVE_D4.00_PLUG_PROFILE",
      "P02_P02__VCARVE_D4.00_PLUG_PROFILE",
    ]);
    const plan = chosenPlan(res.plugJob);
    const ops = plan.layers.map((l: Obj) => l.operation);
    // Profile-last: no vcarve after the first profile.
    expect(ops.lastIndexOf("vcarve")).toBeLessThan(ops.indexOf("profile"));
    for (const entry of plan.layers) {
      if (entry.operation === "profile") {
        expect(entry.tabs.count).toBeGreaterThanOrEqual(2);
      } else {
        expect(entry.tabs).toBeNull();
      }
    }
    const toolDia = Math.max(
      ...plan.tools
        .filter((t: Obj) => t.kind === "endmill")
        .map((t: Obj) => t.dia_mm),
    );
    for (const l of res.plugJob.layers) {
      if (l.operation !== "profile") continue;
      expect(l.cut_depth).toBe(18);
      const [x0, y0, x1, y1] = l.est.bbox_mm;
      expect(x0 - toolDia).toBeGreaterThanOrEqual(0);
      expect(y0 - toolDia).toBeGreaterThanOrEqual(0);
      expect(x1 + toolDia).toBeLessThanOrEqual(res.plugJob.stock.x_max + 1e-9);
      expect(y1 + toolDia).toBeLessThanOrEqual(res.plugJob.stock.y_max + 1e-9);
    }
    const ents = extractEntities(
      readFileSync(join(res.plugTmpDir, "sheet.dxf"), "utf-8"),
    );
    expect(
      ents.filter((e) => e.layer.endsWith("_PLUG_PROFILE")).length,
    ).toBe(8);
    expect(ents.some((e) => e.layer.includes("_FEMALE"))).toBe(false);
  });

  test("flip female: plug stays one-sided and still profiled", () => {
    const { tmpDir, outdir, job } = fakeMulti((j) => {
      j.flip_registration = {
        status: "ready",
        sheets: [{ sheet: 0, status: "ready" }],
      };
    });
    const res = splitInlayPlugJob({ tmpDir, outdir, job })!;
    expect(res.plugJob.flip_registration).toBeUndefined();
    expect(
      res.plugJob.layers.filter((l: Obj) => l.operation === "profile").length,
    ).toBe(2);
    expect(
      res.plugJob.layers.some(
        (l: Obj) => l.side === "bottom" || l.side === "B",
      ),
    ).toBe(false);
  });

  test("plug outline at stock edge: profile kerf cannot fit, named refusal, no partial plug", () => {
    const { tmpDir, outdir, job } = fakeSingle((j) => {
      // Male outline 2 mm from the stock edge: no profile
      // tool kerf fits between outline and edge.
      j.layers[0].est.bbox_mm = [2, 33.5, 61, 56.5];
    });
    // Move the DXF male outline to match the bbox.
    const ents = [
      ...rect("VCARVE_D4.00_MALE", 2, 33.5, 61, 56.5),
      ...rect("VCARVE_D4.00_FEMALE", 1.5, 33, 61.5, 57),
      ...rect("PROFILE_THRU", 0, 0, 120, 90),
    ];
    writeFileSync(
      join(tmpDir, "sign.dxf"),
      writeDxf(ents, [...new Set(ents.map((e) => e.layer))]),
    );
    expect(() => splitInlayPlugJob({ tmpDir, outdir, job })).toThrow(
      /inlay_plug_job_plug_profile_oversize/,
    );
    expect(existsSync(`${outdir}-inlay-plug`)).toBe(false);
  });

  test("no pair layers: split stays a no-op (inlay off byte-identical path)", () => {
    const { tmpDir, outdir, job } = fakeSingle((j) => {
      j.layers = [{
        layer: "PROFILE_THRU", operation: "profile",
        start_depth: 0, cut_depth: 12, segment_count: 4, est: {},
      }];
    });
    expect(splitInlayPlugJob({ tmpDir, outdir, job })).toBeNull();
    expect(existsSync(`${outdir}-inlay-plug`)).toBe(false);
  });
});
