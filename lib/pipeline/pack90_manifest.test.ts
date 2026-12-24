// v428pack90fix — pack-90 manifest cross-check bug (M1 repro).
//
// Verify-first on base v4 59a3b32a (probe, TMPDIR=
// tmp-scratch, node_modules copied from the boundaryraster
// sibling, never bun install): eight_parts STEP planned on
// 330x280x30 unconstrained dies in the job<->manifest
// cross-check —
//   internal_error: cross-check failed for part P04_P04
//     stock.x_max: final classify 304.45, job 314.45
//     stock.y_max: final classify 71.35, job 61.35
//     hole 0: final classify (294.45, 31.35) D6.00,
//             job (274.45, 31.35) D6.00
//     hole 1: final classify (294.45, 61.35) D6.00,
//             job (304.45, 31.35) D6.00
// P04 is 50x40 with holes at local (10,10)/(40,10); the
// shelf packer rotates it 90 at placement (264.45, 21.35)
// (40 wide, 50 deep). The manifest conversion rotates the
// solid before the final classify (correct sheet frame),
// but stages layout() only TRANSLATES the job's stock /
// holes / layer geometry by the placement offset — the
// job describes the unrotated part at the rotated
// placement, so the cross-check (correctly) refuses, and
// the job is unreachable at this sheet size. The grain
// slice named this as a pre-existing residual; the stock
// probe slice routed around it (600x140).
//
// M2 contract pinned here: layout() applies the pack
// rotation (quadrant 0/90/180/270 — shelf 90, nesting
// quadrants) to every absolute-XY record it translates
// (part stock/footprint/holes/bottom census, layer
// centres, est bbox/anchors/outlines/notches/islands/
// child outers/loop rings, facing outlines, finish
// surface poles/bbox/normal, flag coordinates), rotates
// direction records and arc angles, swaps loop_long_axis
// and recomputes edge_ys from the rotated outline on
// 90/270, and leaves rotation-0 layouts byte-identical.
// The cross-check stays strict (hostile mismatch refused
// by name) but matches holes as a set, not by index.
//
// E2E LEG: eight_parts 330x280x30 unconstrained plans +
// toolpaths + gcode verify clean, the rotated part's
// job stock/holes agree with its per-part manifest, sim
// clean; rotated holed synthetic part's manifest holes
// match the layout (unit leg below); hostile manifest
// mismatch still refused by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/pack90_manifest.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { jobDirFromPath } from "../model/job-store.ts";
import type { Job, PartInfo } from "../model/job.ts";
import { resolveConfig } from "../model/config-validate.ts";
import { layout, type StageContext } from "./stages.ts";
import { cmdPlan, cmdToolpaths, cmdGcode, type CmdCtx } from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { gcodeEnvelope } from "../execution/gcode.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

let root = "";
function scratchRoot(): string {
  mkdirSync(SCRATCH, { recursive: true });
  if (!root) root = mkdtempSync(join(SCRATCH, "pack90fix-"));
  return root;
}
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

/** Two 100x40 rails; in a 160 mm usable row the second
 * packs rotated 90 (the grain slice's pack-level pin).
 * The rotated rail is holed, with layer geometry in
 * local frame (stock 0,0..100,40). */
function makeJob(): Job {
  const part = (name: string, holed: boolean): PartInfo => ({
    name, label: "Rail",
    flip_x: false, flip_y: false,
    footprint_mm: [100, 40], height_mm: 12,
    holes: holed
      ? [
          { cx: 10, cy: 10, dia: 6, kind: "thru", z0: 0, z1: 12 },
          { cx: 90, cy: 10, dia: 6, kind: "thru", z0: 0, z1: 12 },
        ]
      : [],
    layers: holed ? ["DRILL_D6.00_THRU", "PROFILE_THRU"] : [],
    pack_rotate_z_deg: 0, pocket_count: 0,
    profile_tool_dia_mm: null, rotate_z_deg: 0,
    stock: { thickness: 12, x_min: 0, y_min: 0, x_max: 100, y_max: 40, z_min: 0, z_max: 12 },
    x_mm: null, y_mm: null, z_top: 12,
  }) as PartInfo;
  return {
    job_version: 2, job_id: "pack90-test",
    cli_version: "test", created_at: "2026-12-24T00:00:00Z",
    source_step: "rails.step", source_step_sha256: "",
    units: "mm", clamp_margin_mm: 15, config_snapshot: null,
    z_zero: "top", z_zero_source: "default", material: null,
    parts: [part("P01_Rail", false), part("P02_Rail", true)],
    layers: [
      {
        layer: "P02_Rail__DRILL_D6.00_THRU", part: "P02_Rail",
        operation: "drill", start_depth: 0, cut_depth: 12,
        segment_count: 2, centres: [[10, 10], [90, 10]], diameter: 6,
        est: { hole_count: 2, hole_dia_mm: 6, depth_mm: 12 },
      },
      {
        layer: "P02_Rail__PROFILE_THRU", part: "P02_Rail",
        operation: "profile", start_depth: 0, cut_depth: 12,
        segment_count: 4,
        est: {
          perimeter_mm: 280, depth_mm: 12,
          bbox_mm: [0, 0, 100, 40],
          edge_ys_mm: [0, 40],
          loop_long_axis: "x",
          start_mm: [100, 40], outward_mm: [1, 0],
          outline_segs: [[
            ["L", 0, 0, 100, 0], ["L", 100, 0, 100, 40],
            ["L", 100, 40, 0, 40], ["L", 0, 40, 0, 0],
          ]],
          facing_outlines_mm: [[
            [0, 0, 0, 100, 0], [0, 100, 0, 100, 40],
            [0, 100, 40, 0, 40], [0, 0, 40, 0, 0],
          ]],
        },
      },
    ],
    layout: [], spacing: null, suggested_material: null,
    tool_plan: { plans: [], error: null }, toolpaths: null,
    workholding: null, gcode: [], sim: null, validation: null,
    flags: ["[P02_Rail] HOLE at (10.00,10.00) verify"],
    usable_area_mm: null, registration_pins: null,
  } as unknown as Job;
}

describe("pack-90 layout geometry (v428pack90fix)", () => {
  test("rotated holed part: stock/footprint/holes/layers rotate into sheet frame", () => {
    const dir = mkdtempSync(join(scratchRoot(), "job-"));
    // Explicit false: this leg pins the shelf pack-90
    // geometry; v428nestdefault's default nesting stacks
    // both rails unrotated instead (nested rotation
    // geometry is pinned by the e2e leg below + NEc).
    const config = resolveConfig({
      configFile: { material: "190x160x12", true_shape_nesting: false } as never,
    });
    const ctx = {
      config, dir: jobDirFromPath(dir), kernel: null, machine: null,
    } as unknown as StageContext;
    const job = layout(ctx, makeJob(), {}) as Obj;
    const pl = job.layout.find((p: Obj) => p.name === "P02_Rail");
    expect(pl.rotate_z_deg).toBe(90);
    expect([pl.w_mm, pl.d_mm]).toEqual([40, 100]);
    // Placement origin (sheet): pack x after the first
    // rail + gap, y at the profile-kerf inset.
    const [px, py] = [pl.x_mm, pl.y_mm];
    expect(px).toBe(125);
    const part = job.parts.find((p: Obj) => p.name === "P02_Rail");
    expect(part.pack_rotate_z_deg).toBe(90);
    expect(part.footprint_mm).toEqual([40, 100]);
    expect(part.stock).toMatchObject({
      x_min: px, y_min: py, x_max: px + 40, y_max: py + 100,
    });
    // Local (10,10)/(90,10) -> 90 CCW: +(30,10)/+(30,90).
    const r2 = (v: number) => Math.round(v * 100) / 100;
    expect(part.holes.map((h: Obj) => [h.cx, h.cy])).toEqual([
      [px + 30, r2(py + 10)], [px + 30, r2(py + 90)],
    ]);
    const drill = job.layers.find(
      (l: Obj) => l.operation === "drill",
    );
    expect(drill.centres).toEqual([[px + 30, r2(py + 10)], [px + 30, r2(py + 90)]]);
    const prof = job.layers.find(
      (l: Obj) => l.operation === "profile",
    );
    prof.est.bbox_mm.forEach((v: number, i: number) =>
      expect(v).toBeCloseTo([px, py, px + 40, py + 100][i]!, 3));
    expect(prof.est.start_mm[0]).toBeCloseTo(px, 3);
    expect(prof.est.start_mm[1]).toBeCloseTo(py + 100, 3);
    expect(prof.est.outward_mm).toEqual([0, 1]);
    expect(prof.est.loop_long_axis).toBe("y");
    // Horizontal edges after rotation come from the local
    // vertical edges x=0/100 -> sheet y=py/py+100.
    expect(prof.est.edge_ys_mm).toHaveLength(2);
    expect(prof.est.edge_ys_mm[0]).toBeCloseTo(py, 3);
    expect(prof.est.edge_ys_mm[1]).toBeCloseTo(py + 100, 3);
    const outline = prof.est.outline_segs[0] as Obj[];
    expect(outline.some((seg: Obj) =>
      seg[0] === "L" &&
      Math.abs(seg[1] - (px + 40)) < 1e-3 &&
      Math.abs(seg[2] - py) < 1e-3 &&
      Math.abs(seg[3] - (px + 40)) < 1e-3 &&
      Math.abs(seg[4] - (py + 100)) < 1e-3)).toBe(true);
    expect(job.flags[0]).toContain(
      `(${(px + 30).toFixed(2)},${r2(py + 10).toFixed(2)})`,
    );
    // The unrotated sibling is untouched in shape.
    const p1 = job.parts.find((p: Obj) => p.name === "P01_Rail");
    expect(p1.footprint_mm).toEqual([100, 40]);
    expect(p1.stock).toMatchObject({
      x_min: 15, y_min: py, x_max: 115, y_max: Math.round((py + 40) * 1000) / 1000,
    });
  });

  test("hostile manifest mismatch still refused by name; hole order is a set", async () => {
    const { crossCheckPart } = await import("./manifest.ts") as Obj;
    const jobPart = {
      stock: {
        x_min: 264.45, y_min: 21.35, z_min: 0,
        x_max: 304.45, y_max: 71.35, z_max: 8, thickness: 8,
      },
      layers: ["DRILL_D6.00_THRU", "PROFILE_THRU"],
      holes: [
        { cx: 294.45, cy: 31.35, dia: 6 },
        { cx: 294.45, cy: 61.35, dia: 6 },
      ],
      z_top: 8, pocket_count: 0,
    } as never;
    const man = {
      stock: { ...(jobPart as Obj).stock },
      layers: [{ layer: "DRILL_D6.00_THRU" }, { layer: "PROFILE_THRU" }],
      // Same holes, opposite order: a set match, not a mismatch.
      holes: [
        { cx: 294.45, cy: 61.35, dia: 6 },
        { cx: 294.45, cy: 31.35, dia: 6 },
      ],
      z_top: 8, pocket_count: 0,
    };
    expect(() => crossCheckPart("P04_P04", man, jobPart)).not.toThrow();
    const hostile = {
      ...man,
      holes: [
        { cx: 274.45, cy: 31.35, dia: 6 },
        { cx: 304.45, cy: 31.35, dia: 6 },
      ],
    };
    expect(() => crossCheckPart("P04_P04", hostile, jobPart)).toThrow(
      /cross-check failed for part P04_P04/,
    );
  });
});

describe("pack-90 e2e (eight_parts 330x280 unconstrained)", () => {
  test(
    "plans + toolpaths + gcode verify clean; rotated part manifest agrees; sim clean",
    async () => {
      const rootDir = scratchRoot();
      const step = join(REPO, "test", "eight_parts.step");
      expect(existsSync(step)).toBe(true);
      const cfgPath = join(rootDir, "e2e-config.json");
      writeFileSync(cfgPath, JSON.stringify({ material: "330x280x30" }));
      const home = join(rootDir, "home");
      mkdirSync(home, { recursive: true });
      const out = join(rootDir, "e2e-job");
      const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
      await cmdPlan(ctx, { step, out, mode: "full", auto: true });
      await cmdToolpaths(ctx, { job_dir: out });
      await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
      const job = JSON.parse(
        readFileSync(join(out, "job.json"), "utf-8"),
      ) as Obj;

      const rotated = job.layout.filter(
        (p: Obj) => p.rotate_z_deg !== 0,
      );
      expect(rotated.length).toBeGreaterThan(0);
      for (const pl of rotated) {
        const part = job.parts.find((p: Obj) => p.name === pl.name);
        // Footprint + stock dims are the rotated placement dims.
        expect(part.footprint_mm).toEqual([pl.w_mm, pl.d_mm]);
        expect(part.stock.x_max - part.stock.x_min).toBeCloseTo(pl.w_mm, 3);
        expect(part.stock.y_max - part.stock.y_min).toBeCloseTo(pl.d_mm, 3);
        expect(part.stock.x_min).toBeCloseTo(pl.x_mm, 3);
        expect(part.stock.y_min).toBeCloseTo(pl.y_mm, 3);
        for (const h of part.holes) {
          expect(h.cx).toBeGreaterThanOrEqual(part.stock.x_min);
          expect(h.cx).toBeLessThanOrEqual(part.stock.x_max);
          expect(h.cy).toBeGreaterThanOrEqual(part.stock.y_min);
          expect(h.cy).toBeLessThanOrEqual(part.stock.y_max);
        }
        // Per-part manifest (final rotated classify) agrees.
        const man = JSON.parse(readFileSync(
          join(out, "parts", pl.name, "manifest.json"), "utf-8",
        )) as Obj;
        expect(man.stock).toEqual(part.stock);
        const key = (h: Obj) => `${h.cx},${h.cy},${h.dia}`;
        expect(man.holes.map(key).sort()).toEqual(
          part.holes.map(key).sort(),
        );
      }
      console.log(
        `pack90 e2e: rotated ${rotated.map((p: Obj) => `${p.name}@${p.rotate_z_deg}`).join(",")}`,
      );

      const verify = gcodeEnvelope(out, "masso-mm", true) as Obj;
      expect(verify.ok).toBe(true);
      const sim = simVerifyEnvelope(out) as Obj;
      console.log(
        `pack90 e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
    },
    600_000,
  );
});
