// F1 slice (a) (v427f1multisheet): multi-sheet splitting —
// sheet assignment + per-sheet layout. The BartopArcade corpus
// assembly is oversized vs the configured 1222.4 x 1222.4 bed:
// unbounded packing suggests a 6450 x 510 x 277 mm sheet (B14
// warning only, no split), and packing bounded by the bed
// usable area (1192.4 x 1192.4) dead-ends in a PackError
// (depth 1480.79 > 1192.4, measured on v4 023c2343). Slice (a)
// splits the job into N sheets, each packed within the bed
// usable area with its own layout, recorded on the job
// (job.sheets + per-placement sheet index); per-sheet
// guides/G-code is slice (b) (v427f1sheetguides) — a
// multi-sheet job must never pose as one cuttable sheet.
// Jobs that already fit one sheet stay byte-identical (no
// sheets record, no sheet index, same suggestion).
//
// The Bartop case here is minimized but reachable: the 18
// corpus parts' verbatim footprints/heights from the stored
// bartop job, driven through stages.layout() with the Foreman
// bed in the stage context (the plan path's machine). No
// layers, so profile tools are null and spacing is the gap
// floor — the split geometry is what is pinned.
//
// v428nestdefault: the split legs below pin the shelf
// split with explicit true_shape_nesting:false — by
// default the nesting adjudication now collapses Bartop
// onto ONE bed sheet (req 1166.3 x 1177.2 inside the
// 1192.4 usable area, measured rect-level), which is the
// NEc win, not an F1 regression; one default leg pins it.
//
// Run: bun test lib/pipeline/f1_multisheet.test.ts
import { describe, test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import type { Job, PartInfo } from "../model/job.ts";
import { layout, type StageContext } from "./stages.ts";
import { packSheets, PackError } from "./layout.ts";
import { buildReport } from "./multipart.ts";
import { computeGuides } from "./guides.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const SCRATCH = join(REPO, "..", "tmp-scratch");

const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 0,
    hole_not_from_top: 0,
    no_plan: 0,
    pocket_not_from_top: 0,
    post_cnc_3d: 0,
    post_decision_needed: 0,
    post_drill_press: 0,
    post_hand_router: 0,
    post_router_table: 0,
  },
  orientation_tie_minutes: 0,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null,
    finish_allowance_mm: 0,
    finish_corners: false,
    max_corner_radius_mm: null,
    max_plans: 3,
    plunge_mm_s: null,
    spindle_rpm: 18000,
    standard_endmills_in: [],
    standard_endmills_mm: [],
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

const BED = { width_mm: 1222.4, depth_mm: 1222.4 };
const MARGIN = 15;

/** Bartop corpus parts: [name, footprint w, d, height] verbatim
 * from the stored bartop job (suggested 6450 x 510 x 277). */
const BARTOP: [string, number, number, number][] = [
  ["P01_P01", 518.04, 427.687, 19.05],
  ["P02_P02", 518.04, 427.687, 19.05],
  ["P03_P03", 463.55, 460.278, 12.7],
  ["P04_P04", 463.55, 367.578, 12.7],
  ["P05_P05", 463.55, 178.797, 64.988],
  ["P06_P06", 368.3, 203.2, 12.7],
  ["P07_P07", 463.55, 138.088, 276.814],
  ["P08_P08", 463.55, 135.431, 53.368],
  ["P09_P09", 463.55, 69.448, 35.688],
  ["P10_P10", 463.55, 41.658, 91.727],
  ["P11_P11", 463.55, 30.346, 70.757],
  ["P12_P12", 368.3, 19.05, 19.05],
  ["P13_P13", 100.132, 60.203, 23.812],
  ["P14_P14", 100.132, 60.203, 23.813],
  ["P15_P15", 209.55, 19.05, 25.4],
  ["P16_P16", 209.55, 19.05, 25.4],
  ["P17_P17", 29.632, 25.316, 101.6],
  ["P18_P18", 25.704, 28.0, 101.6],
];

function makeJob(parts: [string, number, number, number][]): Job {
  const partInfos: PartInfo[] = parts.map(([name, w, d, h]) => ({
    name,
    label: name,
    flip_x: false,
    flip_y: false,
    footprint_mm: [w, d],
    height_mm: h,
    holes: [],
    layers: [],
    pack_rotate_z_deg: 0,
    pocket_count: 0,
    profile_tool_dia_mm: null,
    rotate_z_deg: 0,
    stock: { thickness: h, x_min: 0, y_min: 0, x_max: w, y_max: d, z_min: 0, z_max: h },
    x_mm: null,
    y_mm: null,
    z_top: h,
  }));
  return {
    job_version: 2,
    job_id: "f1-multisheet-test",
    cli_version: "test",
    created_at: "2026-12-21T00:00:00Z",
    source_step: "BartopArcade.step",
    source_step_sha256: "",
    units: "mm",
    clamp_margin_mm: MARGIN,
    config_snapshot: null,
    z_zero: "top",
    z_zero_source: "default",
    material: null,
    parts: partInfos,
    layers: [],
    layout: [],
    spacing: null,
    suggested_material: null,
    tool_plan: { plans: [], error: null, chosen: "" },
    toolpaths: null,
    workholding: null,
    gcode: [],
    sim: null,
    validation: null,
    flags: [],
    cut_order: [],
    inputs_embedded: false,
    registration_pins: null,
    usable_area_mm: null,
    machine_profile: null,
    outputs: [],
  } as unknown as Job;
}

function runLayout(
  parts: [string, number, number, number][],
  opts: {
    material?: { x: number; y: number; thickness: number };
    bed?: boolean;
    nesting?: boolean;
  } = {},
): Job {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "f1-multisheet-"));
  try {
    const ctx = {
      kernel: undefined,
      // Shelf split pins: explicit false (see header). The
      // default leg passes nesting: undefined explicitly.
      config: {
        ...CONFIG,
        ...(opts.nesting === undefined && "nesting" in opts
          ? {}
          : { true_shape_nesting: opts.nesting ?? false }),
      },
      dir: jobDirFromPath(dir),
      machine: opts.bed === false ? undefined : { bed: BED },
    } as unknown as StageContext;
    return layout(ctx, makeJob(parts), opts);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("F1 slice (a) multi-sheet layout", () => {
  test("Bartop oversized vs bed: split into sheets, each packed within the bed", () => {
    const job = runLayout(BARTOP);
    // The split is recorded, not just warned about.
    expect(job.sheets).toBeDefined();
    expect(job.sheets!.length).toBe(2);
    // Every part assigned to exactly one sheet.
    const assigned = job.sheets!.flatMap((s) => s.parts);
    expect([...assigned].sort()).toEqual(BARTOP.map((p) => p[0]).sort());
    // Each placement sits inside its sheet's usable area
    // (bed minus clamp margin on every side).
    const sheetOf = new Map<string, number>();
    for (const s of job.sheets!) for (const name of s.parts) sheetOf.set(name, s.index);
    expect(job.layout.length).toBe(BARTOP.length);
    for (const pl of job.layout) {
      expect(pl.sheet).toBe(sheetOf.get(pl.name));
      expect(pl.x_mm).toBeGreaterThanOrEqual(MARGIN - 0.051);
      expect(pl.y_mm).toBeGreaterThanOrEqual(MARGIN - 0.051);
      expect(pl.x_mm + pl.w_mm).toBeLessThanOrEqual(BED.width_mm - MARGIN + 0.051);
      expect(pl.y_mm + pl.d_mm).toBeLessThanOrEqual(BED.depth_mm - MARGIN + 0.051);
    }
    // Per-sheet material fits the bed; the top-level suggestion
    // is a sheet you can buy (no more 6450 mm suggestion).
    for (const s of job.sheets!) {
      expect(s.material.x).toBeLessThanOrEqual(BED.width_mm);
      expect(s.material.y).toBeLessThanOrEqual(BED.depth_mm);
    }
    expect(job.suggested_material).not.toBeNull();
    expect(job.suggested_material!.x).toBeLessThanOrEqual(BED.width_mm);
    expect(job.suggested_material!.y).toBeLessThanOrEqual(BED.depth_mm);
    // Loud flag: guides/G-code are per-sheet (slice b).
    expect(job.flags.some((f) => f.startsWith("MULTI-SHEET:"))).toBe(true);
  });

  test("Bartop default nesting adjudication: one bed sheet, no split (NEc)", () => {
    const job = runLayout(BARTOP, { nesting: undefined });
    expect(job.sheets).toBeUndefined();
    const nesting = (job as any).nesting;
    expect(nesting.chosen).toBe("true_shape");
    expect(nesting.defaulted).toBe(true);
    expect(nesting.shelf.sheets).toBe(2);
    expect(nesting.nested.sheets).toBe(1);
    for (const pl of job.layout) {
      expect(pl.sheet).toBeUndefined();
      expect(pl.x_mm + pl.w_mm).toBeLessThanOrEqual(BED.width_mm - MARGIN + 0.051);
      expect(pl.y_mm + pl.d_mm).toBeLessThanOrEqual(BED.depth_mm - MARGIN + 0.051);
    }
    expect(job.suggested_material!.x).toBeLessThanOrEqual(BED.width_mm);
    expect(job.suggested_material!.y).toBeLessThanOrEqual(BED.depth_mm);
  }, 120_000);

  test("Bartop with bed-size material given: split instead of fit_error dead-end", () => {
    const job = runLayout(BARTOP, {
      material: { x: BED.width_mm, y: BED.depth_mm, thickness: 300 },
    });
    expect(job.sheets).toBeDefined();
    expect(job.sheets!.length).toBeGreaterThanOrEqual(2);
    const assigned = job.sheets!.flatMap((s) => s.parts);
    expect([...assigned].sort()).toEqual(BARTOP.map((p) => p[0]).sort());
    for (const pl of job.layout) {
      expect(pl.x_mm + pl.w_mm).toBeLessThanOrEqual(BED.width_mm - MARGIN + 0.051);
      expect(pl.y_mm + pl.d_mm).toBeLessThanOrEqual(BED.depth_mm - MARGIN + 0.051);
    }
  });

  test("job that fits one sheet: unchanged single-sheet behavior", () => {
    const job = runLayout([
      ["P01_P01", 200, 150, 19.05],
      ["P02_P02", 180, 120, 19.05],
    ]);
    expect(job.sheets).toBeUndefined();
    for (const pl of job.layout) expect(pl.sheet).toBeUndefined();
    expect(job.flags.some((f) => f.startsWith("MULTI-SHEET:"))).toBe(false);
    // Unbounded single row + margin, exactly as before.
    expect(job.suggested_material).toEqual({ x: 420, y: 180, thickness: 20 });
  });
});

describe("F1 slice (a) packSheets + guards", () => {
  test("packSheets first-fit: later small part backfills sheet 1", () => {
    const sheets = packSheets(
      [
        { name: "A", w: 1000, d: 1000, tool_dia: null },
        { name: "B", w: 1000, d: 1000, tool_dia: null },
        { name: "C", w: 100, d: 100, tool_dia: null },
      ],
      10,
      1192.4,
      1192.4,
      5,
    );
    expect(sheets.length).toBe(2);
    expect(sheets[0]!.placements.map((p) => p.name)).toEqual(["A", "C"]);
    expect(sheets[1]!.placements.map((p) => p.name)).toEqual(["B"]);
    for (const s of sheets) {
      for (const p of s.placements) {
        expect(p.x + p.w).toBeLessThanOrEqual(1192.4 + 0.051);
        expect(p.y + p.d).toBeLessThanOrEqual(1192.4 + 0.051);
      }
    }
  });

  test("packSheets: empty input, and a part larger than the usable area refuses by name", () => {
    expect(packSheets([], 10, 1192.4, 1192.4, 5)).toEqual([]);
    expect(() =>
      packSheets([{ name: "BIG", w: 2000, d: 500, tool_dia: null }], 10, 1192.4, 1192.4, 5),
    ).toThrow(PackError);
    expect(() =>
      packSheets([{ name: "BIG", w: 2000, d: 500, tool_dia: null }], 10, 1192.4, 1192.4, 5),
    ).toThrow(/BIG/);
  });

  test("no bed known: Bartop keeps the unbounded layout + warning path (no guessed split)", () => {
    const job = runLayout(BARTOP, { bed: false });
    expect(job.sheets).toBeUndefined();
    expect(job.suggested_material!.x).toBeGreaterThan(BED.width_mm);
  });

  test("single part larger than the bed: no split, warning path stands", () => {
    const job = runLayout([["P01_P01", 2000, 500, 19.05]]);
    expect(job.sheets).toBeUndefined();
    expect(job.suggested_material!.x).toBeGreaterThan(BED.width_mm);
    expect(job.flags.some((f) => f.startsWith("MULTI-SHEET:"))).toBe(false);
  });

  test("report: sheets section lists each sheet; thickness warning names the split", () => {
    const job = runLayout(BARTOP);
    const report = buildReport({
      stem: "BartopArcade",
      material: null,
      usable: [1192.4, 1192.4],
      margin: MARGIN,
      suggestedMaterial: job.suggested_material,
      placements: job.layout.map((pl) => ({
        name: pl.name,
        x: pl.x_mm - MARGIN,
        y: pl.y_mm - MARGIN,
        w: pl.w_mm,
        d: pl.d_mm,
        rotate_z: pl.rotate_z_deg,
      })),
      gap: 10,
      webMin: 5,
      profileToolSource: "fit-rule maxima (no merged plan)",
      profileDias: {},
      prepared: job.parts.map((p) => ({ prefix: p.name })),
      spacingCheck: null,
      twoSided: false,
      regPins: [],
      pinNote: null,
      partsOut: job.parts,
      toolPlan: { plans: [], error: null },
      combinedFlags: job.flags,
      bed: BED,
      sheets: job.sheets ?? [],
    });
    expect(report).toContain(`Multi-sheet job: split across ${job.sheets!.length} sheets`);
    expect(report).toContain("- Sheet 1:");
    expect(report).toContain("- Sheet 2:");
    expect(report).toContain("do not cut as one sheet");
    // The 277 mm thickness leg still warns, but no longer
    // prescribes the split that already happened.
    expect(report).toContain("277 mm is thicker than sane sheet stock (50 mm)");
    expect(report).toContain(`split across ${job.sheets!.length} sheets below`);
    expect(report).not.toContain("6450");
  });

  test("guides clamp each sheet separately (slice b, not silent single-sheet clamps)", () => {
    const job = runLayout(BARTOP);
    const fixture = new URL("./testdata/guides-fixture/", import.meta.url).pathname;
    const machine = JSON.parse(readFileSync(join(fixture, "machine.json"), "utf-8"));
    const clamps = JSON.parse(readFileSync(join(fixture, "clamps.json"), "utf-8"));
    const wh = computeGuides(job, "", machine, clamps);
    expect(wh.sheets).toBeDefined();
    expect(wh.sheets!.length).toBe(job.sheets!.length);
    for (const [i, s] of wh.sheets!.entries()) {
      expect(s.parts).toEqual(job.sheets![i]!.parts);
      expect(s.workholding.sheet_mm).toEqual([
        job.sheets![i]!.material.x,
        job.sheets![i]!.material.y,
      ]);
      for (const c of s.workholding.clamps) expect(c.sheet).toBe(i);
    }
  });
});
