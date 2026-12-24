// v428plugclampguide — plug profile kerf vs clamp/guide
// placement (Round 6).
//
// Verify-first on base v4 5d10f58c (probe at the split +
// guides seams, TMPDIR=tmp-scratch, node_modules copied
// from the boundaryraster sibling, never bun install;
// bench machine/clamps read-only): guides on a normal
// single plug (120x90, male [30.5,33.5,89.5,56.5]) place
// (35,6)+(110,84), outline separation 21.5/23.9 mm — the
// loop keep-out (keep_out 5 + profile dia 6.35 = 11.35 mm
// from the outline) clears the kerf there. But the loop
// rule is boundary distance only:
//  * large plug (260x180 blank, male [30,30,230,150]):
//    guides place (205,84) with its 20x12 footprint rect
//    [195,78,215,90] FULLY INSIDE the plug outline —
//    15 mm from the nearest outline segment, so the loop
//    rule passes, yet the clamp sits on the plug top over
//    the male v-carve (a layer guides' loop model does
//    not read) and holds the plug the profile cut
//    releases. Guides-before-toolpaths is the normal
//    order, so the flown-cylinder check (COa/COc) has
//    nothing to check yet; sim verify would only name it
//    after toolpaths exist.
//  * holder reach: the loop rule prices the tool kerf
//    (dia outward) but not the holder cylinder (centre
//    one tool radius out, holder radius further) when a
//    recorded short stickout lets the holder bottom reach
//    the clamp-box top during the through profile cut.
//  * hostile tight blank (75x39, male [8,8,67,31], kerf
//    fits the 8 mm frame): guides place ZERO clamps and
//    exit 0 with a place-by-hand recommendation — on a
//    plug blank that invites hand-placing over the kerf
//    or on the released plug, never a named refusal.
//  * single-part split inherits the assembled job's
//    workholding/clamp sections into the plug job
//    (multipart deletes workholding, single-part does
//    not): female-blank clamps ride into the plug setup
//    unchecked against the plug profile kerf.
//
// Slice shape (M2): guides treat a plug profile outline
// as a filled keep-out — a clamp rect must sit OUTSIDE
// every plug outline, at least keep_out + max(profile
// kerf dia, tool radius + holder radius when the stamped
// holder reaches the clamp-box top) from the outline —
// or, when no slot position can place a clamp on the
// plug blank, refuse guides_plug_clamp_collision by name
// (job dir untouched: computeGuides throws before any
// write). The split strips workholding + clamp/holder
// collision sections from the plug job on every shape,
// and the plug flag names running guides on the plug
// job. Female / inlay-off paths are byte-identical: the
// plug rule keys on plug profile layers only, and a
// zero-placement female job keeps its place-by-hand
// recommendation.
//
// E2E LEG: inlay pair plan -> guides on the plug job ->
// female + plug toolpaths -> both G-code verified ->
// both sim ok gouge 0 with the plug clamp/holder check
// clean and clamp-to-kerf clearance asserted numerically
// (inlay_plug_job.test.ts e2e, extended in M2).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/inlay_plug_clamp_guide.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { splitInlayPlugJob } from "./inlay_plug_job.ts";
import { computeGuides } from "../pipeline/guides.ts";
import { TOOLPLAN_DEFAULTS } from "../pipeline/toolplan.ts";
import { writeDxf } from "../geometry/index.ts";
import type { ClampsFile, Machine } from "../model/config.ts";
import type { Job } from "../model/job.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

let root = "";
let machine: Machine;
let clamps: ClampsFile;
beforeAll(() => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "plugclamp-"));
  machine = JSON.parse(
    readFileSync(join(FIXTURE, "machine.json"), "utf-8"),
  ) as Machine;
  clamps = JSON.parse(
    readFileSync(join(FIXTURE, "clamps.json"), "utf-8"),
  ) as ClampsFile;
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
const planEntry = (layer: string, op: string, kind: string, tool: string, seconds: number): Obj => ({
  layer, operation: op, kind, tool_id: tool, seconds,
  allowance_mm: 0, overcut_mm_per_side: 0,
  tabs: op === "profile" ? { count: 4, length_mm: 5, thickness_mm: 3 } : null,
  note: "",
});

let seq = 0;
function fakeSingle(
  maleBbox: [number, number, number, number],
  stockXY: [number, number],
  mutate: (job: Obj) => void = () => {},
): { tmpDir: string; outdir: string; job: Obj } {
  const dir = join(root, `fake-single-${seq++}`);
  const tmpDir = join(dir, "tmp");
  mkdirSync(join(tmpDir, "inputs"), { recursive: true });
  writeFileSync(join(tmpDir, "inputs", "config.json"), "{}");
  const [x0, y0, x1, y1] = maleBbox;
  const ents = [
    ...rect("VCARVE_D4.00_MALE", x0, y0, x1, y1),
    ...rect("VCARVE_D4.00_FEMALE", x0 - 0.5, y0 - 0.5, x1 + 0.5, y1 + 0.5),
    ...rect("PROFILE_THRU", 0, 0, stockXY[0], stockXY[1]),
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
    stock: {
      thickness: 12, x_min: 0, x_max: stockXY[0],
      y_min: 0, y_max: stockXY[1], z_min: 0, z_max: 12,
    },
    z_top: 12,
    suggested_material: { x: stockXY[0], y: stockXY[1], thickness: 12 },
    material: null,
    holes: [],
    pocket_count: 1,
    post_process: [],
    flags: ["inlay_pair: fake"],
    workholding: null,
    layers: [
      {
        layer: "VCARVE_D4.00_MALE", operation: "vcarve",
        start_depth: 1, cut_depth: 3, depth_total: 4, floor_z: 8,
        segment_count: 4,
        est: {
          bbox_mm: maleBbox,
          perimeter_mm: 2 * ((x1 - x0) + (y1 - y0)),
          area_mm2: (x1 - x0) * (y1 - y0),
          min_width_mm: Math.min(x1 - x0, y1 - y0),
          vbit_angle_deg: 90, vbit_dia_mm: 6, inlay_pair: pair("male"),
        },
      },
      {
        layer: "VCARVE_D4.00_FEMALE", operation: "vcarve",
        start_depth: 0, cut_depth: 4, depth_total: 4, floor_z: 8,
        segment_count: 4,
        est: {
          bbox_mm: [x0 - 0.5, y0 - 0.5, x1 + 0.5, y1 + 0.5],
          perimeter_mm: 2 * ((x1 - x0 + 1) + (y1 - y0 + 1)),
          area_mm2: (x1 - x0 + 1) * (y1 - y0 + 1),
          min_width_mm: Math.min(x1 - x0, y1 - y0) + 1,
          vbit_angle_deg: 90, vbit_dia_mm: 8, inlay_pair: pair("female"),
        },
      },
      {
        layer: "PROFILE_THRU", operation: "profile",
        start_depth: 0, cut_depth: 12, depth_total: 12, floor_z: 0,
        segment_count: 4,
        est: {
          bbox_mm: [0, 0, stockXY[0], stockXY[1]],
          perimeter_mm: 2 * (stockXY[0] + stockXY[1]),
          area_mm2: stockXY[0] * stockXY[1],
          min_width_mm: Math.min(stockXY[0], stockXY[1]),
        },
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
        tools: [
          {
            id: "VB90-6.00", kind: "v-bit", dia_mm: 6, tool_number: 1,
            angle_deg: 90, feed_mm_s: 20, plunge_mm_s: 5,
            spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.4,
          },
          {
            id: "VB90-8.00", kind: "v-bit", dia_mm: 8, tool_number: 2,
            angle_deg: 90, feed_mm_s: 20, plunge_mm_s: 5,
            spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 3.2,
          },
          {
            id: "EM6.35", kind: "endmill", dia_mm: 6.35, tool_number: 3,
            feed_mm_s: 25, plunge_mm_s: 8, spindle_rpm: 20000,
            stepdown_mm: 3, stepover_mm: 2.54,
          },
        ],
      }],
    },
    outputs: [],
  };
  mutate(job);
  return { tmpDir, outdir: join(dir, "fake-job"), job };
}

function fakeMulti(): { tmpDir: string; outdir: string; job: Obj } {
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
    workholding: null,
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
        tools: [
          {
            id: "VB90-6.00", kind: "v-bit", dia_mm: 6, tool_number: 1,
            angle_deg: 90, feed_mm_s: 20, plunge_mm_s: 5,
            spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.4,
          },
          {
            id: "VB90-8.00", kind: "v-bit", dia_mm: 8, tool_number: 2,
            angle_deg: 90, feed_mm_s: 20, plunge_mm_s: 5,
            spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 3.2,
          },
          {
            id: "EM6.35", kind: "endmill", dia_mm: 6.35, tool_number: 3,
            feed_mm_s: 25, plunge_mm_s: 8, spindle_rpm: 20000,
            stepdown_mm: 3, stepover_mm: 2.54,
          },
        ],
      }],
    },
    outputs: [],
  };
  return { tmpDir, outdir: join(dir, "fake-sheet"), job };
}

/** Signed separation of a clamp footprint rect from a plug
 * outline bbox: positive = outside by that many mm
 * (Euclidean at corners), negative = overlapping/inside. */
function rectOutlineSep(
  clamp: Obj, bbox: number[],
): number {
  const [w, d] = clamp.footprint_mm as number[];
  const rx0 = clamp.x_mm - w! / 2;
  const ry0 = clamp.y_mm - d! / 2;
  const rx1 = clamp.x_mm + w! / 2;
  const ry1 = clamp.y_mm + d! / 2;
  const dx = Math.max(bbox[0]! - rx1, rx0 - bbox[2]!);
  const dy = Math.max(bbox[1]! - ry1, ry0 - bbox[3]!);
  return dx > 0 || dy > 0
    ? Math.hypot(Math.max(dx, 0), Math.max(dy, 0))
    : Math.max(dx, dy);
}

function guidePlug(
  res: { plugJob: Obj; plugTmpDir: string },
  dxfFile: string,
): Obj {
  const dxf = readFileSync(join(res.plugTmpDir, dxfFile), "utf-8");
  return computeGuides(
    res.plugJob as unknown as Job, dxf, machine, clamps,
  ) as unknown as Obj;
}

// Keep-out 5 + EM6.35 kerf dia 6.35: the loop rule's
// profile clearance, and the minimum clamp-rect distance
// from a plug outline that clears the flown kerf.
const KERF_CLEAR = 5 + 6.35;

describe("inlay plug clamp/guide placement vs profile kerf", () => {
  test("large plug: no clamp inside the plug outline; every clamp clears the kerf numerically", () => {
    const f = fakeSingle([30, 30, 230, 150], [260, 180]);
    const res = splitInlayPlugJob(f)!;
    const wh = guidePlug(res, "sign.dxf");
    expect(wh.clamps.length).toBeGreaterThanOrEqual(2);
    for (const clamp of wh.clamps as Obj[]) {
      const sep = rectOutlineSep(clamp, [30, 30, 230, 150]);
      // Outside the filled outline (never on the plug /
      // over the male v-carve) and clear of the kerf.
      expect(sep).toBeGreaterThanOrEqual(KERF_CLEAR - 1e-9);
    }
  });

  test("short-stickout holder: clamp rect clears the holder cylinder reach, not just the kerf", () => {
    // Male outline 25 mm from the bottom edge: the y=6
    // slot row's rect tops at 12, 13 mm from the outline —
    // clear of the 11.35 loop rule, inside the holder
    // reach keep_out 5 + tool radius 3.175 + holder
    // radius 12.7 = 20.875 when the recorded holder
    // (25.4 dia, 12 stickout) bottom reaches the 18 mm
    // clamp-box top during the through profile cut.
    const f = fakeSingle([30.5, 25, 89.5, 48], [120, 90]);
    const res = splitInlayPlugJob({
      ...f,
      settings: {
        ...TOOLPLAN_DEFAULTS,
        tabs: { ...TOOLPLAN_DEFAULTS.tabs },
        holder_config: { dia_mm: 25.4, length_mm: 12 },
      },
    })!;
    const plan = res.plugJob.tool_plan.plans.find(
      (p: Obj) => p.id === res.plugJob.tool_plan.chosen,
    );
    const profileTool = plan.tools.find((t: Obj) => t.kind === "endmill");
    expect(profileTool.holder).toMatchObject({
      dia_mm: 25.4, length_mm: 12,
    });
    const wh = guidePlug(res, "sign.dxf");
    expect(wh.clamps.length).toBeGreaterThanOrEqual(1);
    for (const clamp of wh.clamps as Obj[]) {
      expect(rectOutlineSep(clamp, [30.5, 25, 89.5, 48]))
        .toBeGreaterThanOrEqual(5 + 3.175 + 12.7 - 1e-9);
    }
  });

  test("hostile tight plug blank: every candidate collides, named refusal, never place-by-hand", () => {
    const f = fakeSingle([8, 8, 67, 31], [75, 39]);
    const res = splitInlayPlugJob(f)!;
    let err: Obj | null = null;
    try {
      guidePlug(res, "sign.dxf");
    } catch (e) {
      err = e as Obj;
    }
    expect(err).not.toBeNull();
    expect(String(err!.errorName)).toBe("guides_plug_clamp_collision");
    expect(String(err!.message)).toContain("PLUG_PROFILE");
  });

  test("split strips inherited female workholding/clamp sections from the plug job", () => {
    const f = fakeSingle([30.5, 33.5, 89.5, 56.5], [120, 90], (j) => {
      j.workholding = {
        clamps: [{ x_mm: 60, y_mm: 45, footprint_mm: [20, 12] }],
        recommendation: "female guides",
      };
      j.clamp_collision = { verdict: "pass" };
      j.holder_collision = { verdict: "pass" };
    });
    const res = splitInlayPlugJob(f)!;
    expect(res.plugJob.workholding).toBeNull();
    expect(res.plugJob.clamp_collision).toBeUndefined();
    expect(res.plugJob.holder_collision).toBeUndefined();
    // Female side keeps its guides untouched.
    expect(res.femaleJob.workholding.recommendation).toBe("female guides");
    // The plug flag names running guides on the plug job.
    expect(
      res.plugJob.flags.some(
        (flag: string) => /guides/i.test(flag) && /kerf/i.test(flag),
      ),
    ).toBe(true);
  });

  test("multi-part plug sheet: guides place clear of every plug outline or refuse by name", () => {
    const f = fakeMulti();
    const res = splitInlayPlugJob(f)!;
    const outlines = (res.plugJob.layers as Obj[])
      .filter((l) => l.operation === "profile")
      .map((l) => l.est.bbox_mm as number[]);
    expect(outlines).toHaveLength(2);
    let wh: Obj | null = null;
    let err: Obj | null = null;
    try {
      wh = guidePlug(res, "sheet.dxf");
    } catch (e) {
      err = e as Obj;
    }
    if (err !== null) {
      expect(String(err.errorName)).toBe("guides_plug_clamp_collision");
    } else {
      expect(wh!.clamps.length).toBeGreaterThanOrEqual(1);
      for (const clamp of wh!.clamps as Obj[]) {
        for (const bbox of outlines) {
          expect(rectOutlineSep(clamp, bbox))
            .toBeGreaterThanOrEqual(KERF_CLEAR - 1e-9);
        }
      }
    }
  });

  test("female job guides unchanged: zero placement keeps place-by-hand, no plug refusal", () => {
    const f = fakeSingle([30.5, 33.5, 89.5, 56.5], [120, 90]);
    const res = splitInlayPlugJob(f)!;
    const femaleDxf = readFileSync(join(f.tmpDir, "sign.dxf"), "utf-8");
    const wh = computeGuides(
      res.femaleJob as unknown as Job, femaleDxf, machine, clamps,
    ) as unknown as Obj;
    // PROFILE_THRU sits on the sheet edge: no slot candidate
    // clears the loop rule, exactly as on base — the plug
    // refusal must not leak into the female job.
    expect(wh.clamps).toHaveLength(0);
    expect(wh.recommendation).toContain("Place clamps by hand");
  });

  test("inlay off: split stays a no-op (byte-identical path)", () => {
    const f = fakeSingle([30.5, 33.5, 89.5, 56.5], [120, 90], (j) => {
      j.layers = [{
        layer: "PROFILE_THRU", operation: "profile",
        start_depth: 0, cut_depth: 12, segment_count: 4, est: {},
      }];
    });
    expect(splitInlayPlugJob(f)).toBeNull();
    expect(existsSync(`${f.outdir}-inlay-plug`)).toBe(false);
  });
});
