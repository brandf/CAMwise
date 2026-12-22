// F1 slice (b) (v427f1sheetguides): per-sheet guides/G-code.
// Slice (a) landed sheet assignment + per-sheet layout
// (job.sheets, layout[].sheet) on v4 68dcabd3, but guides
// refused a multi-sheet job by name (guides_multi_sheet) and
// G-code posted every operation into one file — the split
// sheets still could not be cut. This pin is the minimized
// reachable case derived from the BartopArcade split: two
// parts on two sheets, both placed at the same per-sheet
// coordinates (the overlap slice (a) records), each with a
// profile layer + profile toolpath. Guides must clamp each
// sheet against its own material/cuts only; G-code must post
// one verified file per sheet containing only that sheet's
// operations. Single-sheet guides/G-code stay unchanged.
//
// Run: bun test lib/app/f1_sheetguides.test.ts
import { describe, test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeDxf } from "../geometry/index.ts";
import type { ClampsFile, Machine } from "../model/config.ts";
import type { Job } from "../model/job.ts";
import { computeGuides, guidesReportSection } from "../pipeline/index.ts";
import { gcodeEnvelope, validateJob } from "../execution/index.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib/pipeline/testdata/guides-fixture");

const machine = JSON.parse(readFileSync(join(FIXTURE, "machine.json"), "utf-8")) as Machine;
const clamps = JSON.parse(readFileSync(join(FIXTURE, "clamps.json"), "utf-8")) as ClampsFile;

// Sheet 1: P01 200x150 at (15,15) on a 300x250 sheet.
// Sheet 2: P02 180x120 at (15,15) on a 280x220 sheet.
// Same per-sheet origin — the coordinates overlap across
// sheets, exactly as slice (a) records them.
const SHEETS = [
  { index: 0, parts: ["P01_P01"], material: { x: 300, y: 250, thickness: 20 } },
  { index: 1, parts: ["P02_P02"], material: { x: 280, y: 220, thickness: 20 } },
];

function part(name: string, w: number, d: number) {
  return {
    name,
    label: name,
    flip_x: false,
    flip_y: false,
    footprint_mm: [w, d],
    height_mm: 19.05,
    holes: [],
    layers: [],
    pack_rotate_z_deg: 0,
    pocket_count: 0,
    profile_tool_dia_mm: 6.35,
    rotate_z_deg: 0,
    stock: { thickness: 19.05, x_min: 15, y_min: 15, x_max: 15 + w, y_max: 15 + d, z_min: 0, z_max: 19.05 },
    x_mm: 15,
    y_mm: 15,
    z_top: 19.05,
  };
}

function rectOp(layer: string, w: number, d: number) {
  const x0 = 15, y0 = 15, x1 = 15 + w, y1 = 15 + d;
  return {
    operation: "profile",
    layer,
    tool_id: "EM6.35",
    feed_mm_s: 10,
    plunge_mm_s: 3,
    spindle_rpm: 18000,
    moves: [
      { t: "rapid", x: x0, y: y0, z: 24.05 },
      { t: "feed", x: x0, y: y0, z: 10 },
      { t: "feed", x: x1, y: y0, z: 10 },
      { t: "feed", x: x1, y: y1, z: 10 },
      { t: "feed", x: x0, y: y1, z: 10 },
      { t: "feed", x: x0, y: y0, z: 10 },
      { t: "rapid", x: x0, y: y0, z: 24.05 },
    ],
  };
}

function makeJob(multi: boolean): Job {
  const parts = multi ? [part("P01_P01", 200, 150), part("P02_P02", 180, 120)] : [part("P01_P01", 200, 150)];
  const layers = parts.map((p) => ({
    layer: `${p.name}__PROFILE_THRU`,
    part: p.name,
    operation: "profile",
    start_depth: 0,
    cut_depth: 19.05,
  }));
  return {
    job_version: 2,
    job_id: "f1-sheetguides-test",
    cli_version: "test",
    created_at: "2026-12-22T00:00:00Z",
    source_step: "BartopArcade.step",
    source_step_sha256: "",
    units: "mm",
    clamp_margin_mm: 15,
    config_snapshot: null,
    z_zero: "top",
    z_zero_source: "default",
    material: null,
    suggested_material: { x: 300, y: 250, thickness: 20 },
    parts,
    layers,
    layout: parts.map((p, i) => ({
      name: p.name,
      x_mm: 15,
      y_mm: 15,
      w_mm: p.footprint_mm[0],
      d_mm: p.footprint_mm[1],
      rotate_z_deg: 0,
      profile_tool_dia_mm: 6.35,
      ...(multi ? { sheet: i } : {}),
    })),
    ...(multi ? { sheets: SHEETS } : {}),
    spacing: null,
    tool_plan: {
      chosen: "A",
      error: null,
      plans: [
        {
          id: "A",
          tools: [
            {
              id: "EM6.35",
              name: "End Mill 6.35",
              kind: "endmill",
              dia_mm: 6.35,
              tool_number: 1,
              feed_mm_s: 10,
              plunge_mm_s: 3,
              stepdown_mm: 3,
              stepover_mm: 3,
              spindle_rpm: 18000,
            },
          ],
          layers: layers.map((l) => ({ layer: l.layer, operation: "profile", tool_id: "EM6.35" })),
        },
      ],
    },
    toolpaths: {
      version: 1,
      plan: "A",
      generator: "test",
      clearance_z_mm: 24.05,
      operations: multi
        ? [rectOp("P01_P01__PROFILE_THRU", 200, 150), rectOp("P02_P02__PROFILE_THRU", 180, 120)]
        : [rectOp("P01_P01__PROFILE_THRU", 200, 150)],
      skipped: [],
      stats: { operations: multi ? 2 : 1, moves: multi ? 14 : 7, rapid: 0, feed: 0, arc: 0 },
    },
    workholding: null,
    gcode: [],
    sim: null,
    validation: null,
    flags: [],
    cut_order: ["profile"],
    inputs_embedded: false,
    registration_pins: null,
    usable_area_mm: null,
    machine_profile: null,
    outputs: [],
  } as unknown as Job;
}

function dxfText(multi: boolean): string {
  const rect = (layer: string, w: number, d: number) => ({
    layer,
    type: "LWPOLYLINE" as const,
    pts: [
      { x: 15, y: 15 },
      { x: 15 + w, y: 15 },
      { x: 15 + w, y: 15 + d },
      { x: 15, y: 15 + d },
    ],
    closed: true,
  });
  const ents = multi
    ? [rect("P01_P01__PROFILE_THRU", 200, 150), rect("P02_P02__PROFILE_THRU", 180, 120)]
    : [rect("P01_P01__PROFILE_THRU", 200, 150)];
  return writeDxf(ents as never, ents.map((e) => e.layer));
}

function withJobDir(job: Job, fn: (dir: string) => void): void {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "f1-sheetguides-"));
  try {
    writeFileSync(join(dir, "job.json"), JSON.stringify(job));
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("F1 slice (b) per-sheet guides", () => {
  test("multi-sheet job: guides per sheet, each sheet's material/cuts only", () => {
    const wh = computeGuides(makeJob(true), dxfText(true), machine, clamps);
    expect(wh.sheets).toBeDefined();
    expect(wh.sheets!.length).toBe(2);
    for (const [i, s] of wh.sheets!.entries()) {
      expect(s.index).toBe(i);
      expect(s.parts).toEqual(SHEETS[i]!.parts);
      // Each sheet clamped on its own material, not the
      // top-level suggestion or the other sheet's size.
      expect(s.workholding.sheet_mm).toEqual([SHEETS[i]!.material.x, SHEETS[i]!.material.y]);
      expect(s.workholding.clamps.length).toBeGreaterThan(0);
      for (const c of s.workholding.clamps) {
        expect(c.x_mm).toBeGreaterThanOrEqual(0);
        expect(c.x_mm).toBeLessThanOrEqual(SHEETS[i]!.material.x);
        expect(c.y_mm).toBeGreaterThanOrEqual(0);
        expect(c.y_mm).toBeLessThanOrEqual(SHEETS[i]!.material.y);
      }
      // The balance is proved against this sheet's cut only.
      expect(s.workholding.balance.worst_cut?.layer).toBe(`${SHEETS[i]!.parts[0]}__PROFILE_THRU`);
      expect(s.workholding.force_model.per_layer.map((l) => l.layer)).toEqual([
        `${SHEETS[i]!.parts[0]}__PROFILE_THRU`,
      ]);
    }
    // Aggregate clamps carry their sheet; recommendation and
    // report name both sheets (never one-sheet clamping).
    expect(wh.clamps.length).toBe(
      wh.sheets![0]!.workholding.clamps.length + wh.sheets![1]!.workholding.clamps.length,
    );
    expect(new Set(wh.clamps.map((c) => c.sheet))).toEqual(new Set([0, 1]));
    expect(wh.recommendation).toContain("Sheet 1");
    expect(wh.recommendation).toContain("Sheet 2");
    const report = guidesReportSection(wh);
    expect(report).toContain("Sheet 1");
    expect(report).toContain("Sheet 2");
  });

  test("single-sheet job: guides unchanged (no sheets record)", () => {
    const wh = computeGuides(makeJob(false), dxfText(false), machine, clamps);
    expect(wh.sheets).toBeUndefined();
    expect(wh.sheet_mm).toEqual([300, 250]);
    expect(wh.clamps.length).toBeGreaterThan(0);
    for (const c of wh.clamps) expect(c.sheet).toBeUndefined();
  });
});

describe("F1 slice (b) per-sheet G-code", () => {
  test("multi-sheet job: one verified file per sheet, own operations only", () => {
    withJobDir(makeJob(true), (dir) => {
      const body = gcodeEnvelope(dir, "masso-mm", false) as Record<string, any>;
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.gcodes)).toBe(true);
      expect(body.gcodes.length).toBe(2);
      expect(body.gcodes.map((g: any) => g.sheet)).toEqual([0, 1]);
      expect(body.gcodes[0].file).toContain("sheet1");
      expect(body.gcodes[1].file).toContain("sheet2");
      expect(body.gcodes[0].file).not.toBe(body.gcodes[1].file);
      for (const g of body.gcodes) expect(g.verified).toBe(true);
      const sheet1 = readFileSync(join(dir, body.gcodes[0].file), "utf-8");
      const sheet2 = readFileSync(join(dir, body.gcodes[1].file), "utf-8");
      // Sheet 1 cuts P01 (x to 215, y to 165), never P02's
      // extents (195 / 135); sheet 2 the reverse.
      expect(sheet1).toContain("X215.000");
      expect(sheet1).toContain("Y165.000");
      expect(sheet1).not.toContain("X195.000");
      expect(sheet2).toContain("X195.000");
      expect(sheet2).toContain("Y135.000");
      expect(sheet2).not.toContain("X215.000");

      // Recorded entries validate: one entry per post PER
      // SHEET is not a duplicate.
      const job = makeJob(true) as unknown as Record<string, unknown>;
      job.gcode = body.gcodes.map((g: any) => ({ ...g, generated_at: "2026-12-22T00:00:00Z" }));
      const { checks } = validateJob(job);
      expect(checks.find((c) => c.name === "job.gcode")?.ok).toBe(true);

      // --verify re-verifies every sheet's recorded file.
      writeFileSync(join(dir, "job.json"), JSON.stringify(job));
      const verify = gcodeEnvelope(dir, "masso-mm", true) as Record<string, any>;
      expect(verify.ok).toBe(true);
      expect(verify.gcodes.length).toBe(2);
      for (const g of verify.gcodes) expect(g.verified).toBe(true);
    });
  });

  test("operation on no sheet refuses by name (never silently dropped or merged)", () => {
    const job = makeJob(true) as unknown as Record<string, any>;
    job.toolpaths.operations.push(rectOp("P99_P99__PROFILE_THRU", 50, 50));
    withJobDir(job as Job, (dir) => {
      const body = gcodeEnvelope(dir, "masso-mm", false) as Record<string, any>;
      expect(body.ok).toBe(false);
      expect(body.error).toBe("gcode_multi_sheet_unassigned");
    });
  });

  test("single-sheet job: G-code unchanged (one file, no sheet field)", () => {
    withJobDir(makeJob(false), (dir) => {
      const body = gcodeEnvelope(dir, "masso-mm", false) as Record<string, any>;
      expect(body.ok).toBe(true);
      expect(body.gcode.file).toBe("gcode/f1-sheetguides-test-masso-mm.nc");
      expect(body.gcode.sheet).toBeUndefined();
      expect(body.gcode.verified).toBe(true);
    });
  });
});
