// v428grainconstraint (NEa grain-direction constraint in
// layout) — M1 repro + failing tests.
//
// Verify-first on base v4 6c9a60bb (probe, TMPDIR=
// tmp-scratch, node_modules copied from the agentharness
// sibling, never bun install): shelf packing rotates freely
// for yield — two 100x40 rails in a 160 mm usable row pack
// the second at rotate_z 90 (cross-grain on grain stock) —
// and there is no per-part grain surface: config
// part_grain is an unknown key (refused by
// validatePreferences). The sheet grain_direction (V4.21a)
// exists but only drives cut direction / tear-out / orient
// scoring; layout rotation never reads it.
//
// Slice shape (M2): opt-in config
//   part_grain: { "<pattern>": "x" | "y" | "none" }
// in the --config file (validated like grain_direction,
// pipeline reads the config file only — grain is per job,
// not per shop). A pattern is an exact part label, an exact
// part name (P01_Rail), a trailing-* prefix glob (Rail*),
// or "*" for every part; exact beats longest prefix beats
// "*"; "none" exempts a part a wider pattern caught. The
// value names the sheet axis the part's grain must run
// along in its oriented (pre-pack) frame, so a constrained
// part's pack rotation is 0 only (180 is the same footprint
// axis; the packer never emits it) — never silently rotated
// 90 cross-grain. A pattern matching no part refuses
// part_grain_unmatched; a hostile value refuses
// part_grain_invalid; constrained parts naming both axes,
// or an axis against the sheet grain_direction, refuse
// grain_constraint_conflict (one sheet, one grain); a part
// that fits the usable area only rotated refuses naming
// the grain constraint (multi-sheet split still tries).
// The job records grain_constraint {axis, parts,
// constrained/unconstrained {sheets, required_area_mm2},
// delta_area_mm2, delta_pct} + a GRAIN CONSTRAINT flag
// naming the yield cost vs the unconstrained pack of the
// same rects; layout placements carry grain on constrained
// parts; report.md / `camwise job` print the same lines.
// Absent config: byte-identical layout, no record, no flag.
//
// E2E LEG (Brandon Dec 23): bench eight_parts planned on
// 330x280x30 grain-x stock with P04 (the 80x20 rail's
// classify identity; final P06_P06 after the footprint
// renumber — v428grainorient resolves the pattern
// pre-search and carries the axis through) constrained
// grain x — unconstrained the packer rotates
// parts 90 cross-grain to fit rows (pinned at pack
// level above; end-to-end that rotation already dies on
// base in the job<->manifest cross-check — stages layout
// translates unrotated geometry while the manifest final
// classify rotates the solid, a pre-existing pack-90 bug
// this slice does not claim to fix, named as a residual);
// constrained it wraps unrotated, yield delta named,
// toolpaths generate and sim-verify clean; hostile grain
// value refused by name; absent vs "none" runs are
// byte-identical in layout with no grain record.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/grain_constraint.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import type { Job, PartInfo } from "../model/job.ts";
import {
  resolveConfig, validatePreferences,
} from "../model/config-validate.ts";
import { layout, type StageContext } from "./stages.ts";
import { packShelf, packSheets } from "./layout.ts";
import { cmdPlan, cmdToolpaths, type CmdCtx } from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 0, hole_not_from_top: 0, no_plan: 0,
    pocket_not_from_top: 0, post_cnc_3d: 0,
    post_decision_needed: 0, post_drill_press: 0,
    post_hand_router: 0, post_router_table: 0,
  },
  orientation_tie_minutes: 0,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null, finish_allowance_mm: 0,
    finish_corners: false, max_corner_radius_mm: null,
    max_plans: 3, plunge_mm_s: null, spindle_rpm: 18000,
    standard_endmills_in: [], standard_endmills_mm: [],
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

function makeJob(parts: [string, string, number, number, number][]): Job {
  const partInfos: PartInfo[] = parts.map(([name, label, w, d, h]) => ({
    name, label,
    flip_x: false, flip_y: false,
    footprint_mm: [w, d], height_mm: h,
    holes: [], layers: [], pack_rotate_z_deg: 0,
    pocket_count: 0, profile_tool_dia_mm: null,
    rotate_z_deg: 0,
    stock: { thickness: h, x_min: 0, y_min: 0, x_max: w, y_max: d, z_min: 0, z_max: h },
    x_mm: null, y_mm: null, z_top: h,
  }));
  return {
    job_version: 2, job_id: "grain-constraint-test",
    cli_version: "test", created_at: "2026-12-23T00:00:00Z",
    source_step: "rails.step", source_step_sha256: "",
    units: "mm", clamp_margin_mm: 15, config_snapshot: null,
    z_zero: "top", z_zero_source: "default", material: null,
    parts: partInfos, layers: [], layout: [], spacing: null,
    suggested_material: null, tool_plan: { plans: [], error: null },
    toolpaths: null, workholding: null, gcode: [], sim: null,
    validation: null, flags: [], usable_area_mm: null,
    registration_pins: null,
  } as unknown as Job;
}

const RAILS: [string, string, number, number, number][] = [
  ["P01_Rail", "Rail", 100, 40, 12],
  ["P02_Rail", "Rail", 100, 40, 12],
  ["P03_Block", "Block", 50, 50, 12],
];

let root = "";
function runLayout(
  parts: [string, string, number, number, number][],
  cfg: Obj,
): Job {
  if (!root) {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "grainconstraint-"));
  }
  const dir = mkdtempSync(join(root, "job-"));
  const config = resolveConfig({ configFile: cfg as never });
  const ctx = {
    config, dir: jobDirFromPath(dir), kernel: null, machine: null,
  } as unknown as StageContext;
  return layout(ctx, makeJob(parts), {});
}

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("grain constraint config (v428grainconstraint)", () => {
  test("part_grain validates; hostile values refuse part_grain_invalid", () => {
    const ok = validatePreferences(
      { part_grain: { Rail: "x", "*": "none" } }, "test",
    ) as Obj;
    expect(ok.part_grain).toEqual({ Rail: "x", "*": "none" });
    for (const bad of [
      { part_grain: { Rail: "diagonal" } },
      { part_grain: { Rail: 90 } },
      { part_grain: "x" },
      { part_grain: { "": "x" } },
      { part_grain: [] },
    ]) {
      expect(() => validatePreferences(bad, "test")).toThrow(
        /part_grain_invalid/,
      );
    }
    const resolved = resolveConfig({
      configFile: { part_grain: { Rail: "x" } } as never,
    }) as Obj;
    expect(resolved.part_grain).toEqual({ Rail: "x" });
    const absent = resolveConfig({}) as Obj;
    expect(absent.part_grain).toBeUndefined();
  });

  test("packShelf: constrained rect never rotates 90; unconstrained does", () => {
    const rects = [
      { name: "P01_Rail", w: 100, d: 40, tool_dia: null },
      { name: "P02_Rail", w: 100, d: 40, tool_dia: null },
    ];
    const free = packShelf(rects, 10, 160, 200, 5);
    expect(free[1]!.rotate_z).toBe(90);
    const held = packShelf(
      rects.map((r) => ({ ...r, grain: "x" as const })), 10, 160, 200, 5,
    );
    expect(held.map((p) => p.rotate_z)).toEqual([0, 0]);
    expect(held[1]!.y).toBeGreaterThan(held[0]!.y);
    // Multi-sheet: constrained rects split, never rotate.
    const sheets = packSheets(
      rects.map((r) => ({ ...r, grain: "x" as const })), 10, 160, 60, 5,
    );
    expect(sheets.length).toBe(2);
    for (const s of sheets) {
      for (const p of s.placements) expect(p.rotate_z).toBe(0);
    }
  });

  test("packShelf: part fitting only rotated refuses naming grain", () => {
    expect(() =>
      packShelf(
        [{ name: "P01_Rail", w: 100, d: 40, tool_dia: null }]
          .map((r) => ({ ...r, grain: "x" as const })),
        10, 60, 200, 5,
      ),
    ).toThrow(/grain/);
  });
});

describe("grain constraint layout (v428grainconstraint)", () => {
  test("constrained rails wrap unrotated; yield delta recorded + flagged", () => {
    const job = runLayout(RAILS, {
      material: "190x230x12", grain_direction: "x",
      part_grain: { Rail: "x" },
    }) as Obj;
    const byName = Object.fromEntries(
      job.layout.map((p: Obj) => [p.name, p]),
    );
    expect(byName.P01_Rail.rotate_z_deg).toBe(0);
    expect(byName.P02_Rail.rotate_z_deg).toBe(0);
    expect(byName.P01_Rail.grain).toBe("x");
    expect(byName.P02_Rail.grain).toBe("x");
    expect(byName.P03_Block.grain).toBeUndefined();
    const rec = job.grain_constraint;
    expect(rec).toBeDefined();
    expect(rec.axis).toBe("x");
    expect(rec.parts.map((p: Obj) => p.name)).toEqual([
      "P01_Rail", "P02_Rail",
    ]);
    expect(rec.constrained.sheets).toBe(1);
    expect(rec.unconstrained.sheets).toBe(1);
    // Measured: constrained 16000 vs unconstrained 24000 —
    // here holding rotation 0 also gains yield (the rotated
    // rail made a 100 mm row); the delta is named either
    // way, never assumed a cost. v428nestdefault re-pin:
    // the default nesting adjudication folds the block
    // beside the rails (req 160.01x90.01, yield 72.9 vs
    // shelf 65.62%), so the constrained area is the nested
    // 14402.5; the unconstrained counterfactual stays the
    // shelf pack (24000).
    expect(rec.constrained.required_area_mm2).toBe(14402.5);
    expect(rec.unconstrained.required_area_mm2).toBe(24000);
    expect(rec.delta_area_mm2).toBeCloseTo(
      rec.constrained.required_area_mm2 -
        rec.unconstrained.required_area_mm2, 3,
    );
    expect(rec.delta_pct).toBeLessThan(0);
    const flag = job.flags.find((f: string) =>
      f.startsWith("GRAIN CONSTRAINT"),
    );
    expect(flag).toBeDefined();
    expect(flag).toContain("P01_Rail");
    expect(flag.toLowerCase()).toContain("yield");
  });

  test("absent part_grain: byte-identical layout, no record/flag", () => {
    const a = runLayout(RAILS, { material: "190x230x12" }) as Obj;
    const b = runLayout(RAILS, {
      material: "190x230x12", part_grain: { Rail: "none" },
    }) as Obj;
    expect(JSON.stringify(a.layout)).toBe(JSON.stringify(b.layout));
    expect(a.grain_constraint).toBeUndefined();
    expect(b.grain_constraint).toBeUndefined();
    expect(a.flags.some((f: string) => f.includes("GRAIN"))).toBe(false);
    // Unconstrained shelf rotated the second rail
    // cross-grain; v428nestdefault's default nesting folds
    // the block beside both rails unrotated instead (req
    // 160.01x90.01 vs shelf 150x160) — no grain record
    // either way, absent vs none byte-identical.
    expect(a.layout[1].rotate_z_deg).toBe(0);
    expect((a as Obj).nesting.chosen).toBe("true_shape");
  });

  test("pattern specificity: exact none exempts, * catches the rest", () => {
    const job = runLayout(RAILS, {
      material: "190x230x12",
      part_grain: { "*": "x", P02_Rail: "none" },
    }) as Obj;
    const byName = Object.fromEntries(
      job.layout.map((p: Obj) => [p.name, p]),
    );
    expect(byName.P01_Rail.grain).toBe("x");
    expect(byName.P02_Rail.grain).toBeUndefined();
    expect(byName.P03_Block.grain).toBe("x");
    expect(byName.P01_Rail.rotate_z_deg).toBe(0);
  });

  test("unmatched pattern refuses part_grain_unmatched by name", () => {
    expect(() =>
      runLayout(RAILS, {
        material: "190x230x12", part_grain: { Nope: "x" },
      }),
    ).toThrow(/part_grain_unmatched.*Nope/);
  });

  test("mixed axes / sheet-grain mismatch refuse grain_constraint_conflict", () => {
    expect(() =>
      runLayout(RAILS, {
        material: "190x230x12",
        part_grain: { Rail: "x", Block: "y" },
      }),
    ).toThrow(/grain_constraint_conflict/);
    expect(() =>
      runLayout(RAILS, {
        material: "190x230x12", grain_direction: "y",
        part_grain: { Rail: "x" },
      }),
    ).toThrow(/grain_constraint_conflict/);
  });

  test("infeasible constrained part refuses naming grain, never rotates", () => {
    expect(() =>
      runLayout(RAILS, {
        material: "90x230x12", part_grain: { Rail: "x" },
      }),
    ).toThrow(/grain/);
  });
});

describe("grain constraint e2e (eight_parts -> plan -> toolpaths -> sim)", () => {
  test(
    "P04 rail constrained grain x wraps unrotated, yield named, sim clean; hostile refused; unconstrained no record",
    async () => {
      mkdirSync(SCRATCH, { recursive: true });
      if (!root) root = mkdtempSync(join(SCRATCH, "grainconstraint-"));
      const step = join(REPO, "test", "eight_parts.step");
      expect(existsSync(step)).toBe(true);
      const run = async (name: string, cfg: Obj, toolpaths = true) => {
        const cfgPath = join(root, `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify(cfg));
        const home = join(root, "home");
        mkdirSync(home, { recursive: true });
        const out = join(root, name);
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step, out, mode: "full", auto: true });
        if (toolpaths) await cmdToolpaths(ctx, { job_dir: out });
        const job = JSON.parse(
          readFileSync(join(out, "job.json"), "utf-8"),
        ) as Obj;
        return { out, job };
      };
      const base = { material: "330x280x30", grain_direction: "x" };

      const held = await run("e2e-held", {
        ...base, part_grain: { P04: "x" },
      });
      // v428grainorient identity re-pin: P04 is the 80x20
      // rail's classify identity; final numbers are
      // footprint-area order after the search, so the rail
      // lands as P06_P06. On base, layout resolved the
      // pattern against final names and constrained the
      // final-P04 50x40 plate instead (delta -2402.819
      // pinned the plate); the search now resolves the
      // pattern pre-renumber, prunes the rail's cross-grain
      // orientations by name, and layout packs the same
      // rail grain-held.
      const heldRail = held.job.layout.find(
        (p: Obj) => p.name === "P06_P06",
      );
      expect([0, 180]).toContain(heldRail.rotate_z_deg);
      expect(heldRail.grain).toBe("x");
      expect(heldRail.w_mm).toBe(80);
      expect(heldRail.d_mm).toBe(20);
      const heldPart = held.job.parts.find(
        (p: Obj) => p.name === "P06_P06",
      );
      expect(heldPart.grain_axis).toBe("x");
      expect(heldPart.orientation_search.best).toBe("+Z");
      expect(
        heldPart.orientation_search.ranked[0].grain_minutes,
      ).toBe(-12);
      const pruned = Object.fromEntries(
        heldPart.orientation_search.pruned.map(
          (p: Obj) => [p.orientation, p.reason],
        ),
      );
      expect(pruned["+X"]).toContain("cross-grain");
      expect(pruned["-X"]).toContain("cross-grain");
      const rec = held.job.grain_constraint;
      expect(rec).toBeDefined();
      expect(rec.axis).toBe("x");
      expect(rec.parts).toEqual([{ name: "P06_P06", grain: "x" }]);
      // Measured v428grainorient: constrained required
      // area 35620.89 vs unconstrained shelf
      // counterfactual 38572.32, delta -2951.43 (-7.652%)
      // — grain holding the rail costs no yield here.
      expect(rec.delta_area_mm2).toBeCloseTo(-2951.43, 2);
      expect(
        held.job.flags.some((f: string) =>
          f.startsWith("GRAIN CONSTRAINT"),
        ),
      ).toBe(true);
      expect(held.job.config_snapshot.part_grain).toEqual({ P04: "x" });
      const report = readFileSync(join(held.out, "report.md"), "utf-8");
      expect(report).toContain("Grain constraint");
      expect(report).toContain("P06_P06");

      const sim = simVerifyEnvelope(held.out) as Obj;
      console.log(
        `grain e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes} ` +
          `delta_area ${rec.delta_area_mm2} delta_pct ${rec.delta_pct}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);

      // Hostile grain value refused by name.
      await expect(
        run("e2e-hostile", { ...base, part_grain: { P04: "diagonal" } }),
      ).rejects.toThrow(/part_grain_invalid/);
      // Absent vs explicit "none": byte-identical layout,
      // no grain record (single-row sheet, no rotation).
      const wide = { material: "600x140x30", grain_direction: "x" };
      const absent = await run("e2e-absent", wide, false);
      const none = await run("e2e-none", {
        ...wide, part_grain: { P04: "none" },
      }, false);
      expect(JSON.stringify(none.job.layout)).toBe(
        JSON.stringify(absent.job.layout),
      );
      expect(absent.job.grain_constraint).toBeUndefined();
      expect(none.job.grain_constraint).toBeUndefined();

      // Unmatched pattern refused by name.
      await expect(
        run("e2e-unmatched", { ...base, part_grain: { Nope: "x" } }),
      ).rejects.toThrow(/part_grain_unmatched/);
    },
    600_000,
  );
});
