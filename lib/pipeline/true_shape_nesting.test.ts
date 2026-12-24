// NEb true-shape nesting vs shelf packing (v428trueshapenest).
//
// Verify-first measurement on base v4 6c9a60bb (M1): current
// shelf packing is bbox shelf/row packing (layout.packShelf);
// no yield is reported anywhere. Bench multi-part jobs'
// shelf yield, measured from the stored bench jobs in the v4
// tree (footprints + profile dias verbatim below, gap floor
// 10, web_min 5, unbounded single-row shelf exactly as the
// stored layouts were packed; yield = sum of part bbox areas
// / required usable extents area, kerf insets included):
//   container           2 parts req 255.8 x 125.4  yield 62.35%
//   eight_parts         8 parts req 548.6 x  72.7  yield 44.48%
//   kookabus            3 parts req 445.15 x 124.55 yield 64.44%
//   real_container_auto 2 parts req 122.4 x  58.7  yield 58.90%
// (Against the suggested sheet incl. clamp margin the same
// jobs yield 43.1 / 27.8 / 46.5 / 29.4%.) The bench parts are
// near-rectangular, so shelf waste there is mostly the
// single-row shape + kerf gaps; the true-shape win is on
// non-rectangular parts (L-brackets, rounds), which shelf
// packs by bbox and can force an extra sheet.
//
// M2 contract pinned here:
// - Opt-in config `true_shape_nesting: true` (config file
//   wins preferences, explicit false = off, byte-identical
//   shelf layout, no nesting record, no flag). Absent key
//   adjudicates by default since v428nestdefault (NEc,
//   nesting_default.test.ts) — the legs below name true/
//   false explicitly to pin the NEb opt-in semantics.
//   Hostile non-boolean refuses by name
//   (true_shape_nesting_invalid).
// - packNested: polygon bottom-left-fill nesting, rotations
//   0/90/180/270 only (grain axes preserved; the pipeline's
//   pack rotation is quadrant-only — manifest conversion
//   rotates the solid by pack_rotate_z_deg before the final
//   classify/DXF, exactly as shelf 90 already relies on).
//   Separation between polygons >= pairGap(D_A, D_B, gap,
//   web_min); edge inset = own profile dia (kerf), clamp
//   margin unchanged. Overlap/kerf violation impossible by
//   construction (feasibility = polygon distance) and
//   verified by verifyNestedSpacing. A part that fits no
//   rotation / no spot refuses PackError naming it.
// - layout() adjudicates honestly: nesting is chosen only
//   when it uses fewer sheets, or the same sheets with a
//   strictly smaller required-extents area; otherwise the
//   shelf layout stands and the record names the fallback.
//   Nesting is never silently worse than shelf. The job
//   carries job.nesting {chosen, shelf, nested, yield} and
//   a TRUE-SHAPE NESTING flag with both yields + sheet
//   counts; report.md carries the same line.
// - plan()'s spacing re-check is polygon-aware on a nested
//   job (bbox rows would false-fire on interlocked bboxes).
// - Default stayed OFF at NEb (opt-in only); NEc
//   (v428nestdefault) adjudicated it ON by default on
//   bench evidence — see nesting_default.test.ts.
//
// E2E LEG (Brandon Dec 23): four brep L-brackets (100x100,
// leg 40) in one STEP -> cmdPlan (nesting on) -> layout
// valid (polygon separation + insets verified), yield vs
// shelf in job.nesting + flag, cmdToolpaths + sim-verify
// clean; flag-off leg byte-identical shelf (no record).
//
// Run: bun test lib/pipeline/true_shape_nesting.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ResolvedConfig } from "../model/config.ts";
import type { Job, PartInfo } from "../model/job.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import {
  resolveConfig, validatePreferences,
} from "../model/config-validate.ts";
import {
  packShelf, packNested, packNestedSheets, verifyNestedSpacing,
  polygonArea, requiredUsableExtents, PackError,
  type NestRect,
} from "./layout.ts";
import { layout, type StageContext } from "./stages.ts";
import { runProgram } from "../design/run_program.ts";
import { createKernel } from "../kernel/index.ts";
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
    feed_mm_s: null, finish_allowance_mm: 0, finish_corners: false,
    max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
    spindle_rpm: 18000, standard_endmills_in: [], standard_endmills_mm: [],
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

/** L-bracket polygon, 100x100 bbox, leg 40 (area 6400). */
const L_POLY: [number, number][] = [
  [0, 0], [100, 0], [100, 40], [40, 40], [40, 100], [0, 100],
];
const lRect = (name: string, dia: number | null = 6.35): NestRect => ({
  name, w: 100, d: 100, tool_dia: dia, polygon: L_POLY,
});

describe("shelf yield measurement (bench multi-part jobs, base)", () => {
  // [job, footprints, profile dia, reqW, reqD, yield%]
  const BENCH: [string, [number, number][], number, number, number, number][] = [
    ["container", [[100, 100], [100, 100]], 12.7, 255.8, 125.4, 62.35],
    ["eight_parts",
      [[50, 40], [40, 40], [70, 50], [80, 20], [40, 40], [60, 60], [12, 20], [60, 60]],
      6.35, 548.6, 72.7, 44.48],
    ["kookabus", [[139, 105.5], [139, 105.5], [100, 64]], 9.525, 445.15, 124.55, 64.44],
    ["real_container_auto", [[46, 46], [46, 46]], 6.35, 122.4, 58.7, 58.90],
  ];
  for (const [name, parts, dia, reqW, reqD, yieldPct] of BENCH) {
    test(`${name}: shelf required extents + bbox yield`, () => {
      const rects = parts.map(([w, d], i) => ({
        name: `P0${i + 1}`, w, d, tool_dia: dia,
      }));
      const placements = packShelf(rects, 10, null, null, 5);
      const dias = Object.fromEntries(rects.map((r) => [r.name, dia]));
      const [w, d] = requiredUsableExtents(placements, dias, 5);
      expect(w).toBeCloseTo(reqW, 2);
      expect(d).toBeCloseTo(reqD, 2);
      const bboxArea = parts.reduce((s, [pw, pd]) => s + pw * pd, 0);
      expect((100 * bboxArea) / (w * d)).toBeCloseTo(yieldPct, 1);
    });
  }
});

describe("true-shape nesting config (tri-state, NEc)", () => {
  test("absent: no resolved key (default adjudication); false/true resolve explicitly", () => {
    expect(resolveConfig({}).true_shape_nesting).toBeUndefined();
    expect(
      resolveConfig({ configFile: { true_shape_nesting: false } as never })
        .true_shape_nesting,
    ).toBe(false);
    expect(
      resolveConfig({ configFile: { true_shape_nesting: true } as never })
        .true_shape_nesting,
    ).toBe(true);
    // Preferences opt-in stands; config file explicit false wins
    // (and resolves false, not absent — NEc tri-state).
    expect(
      resolveConfig({ preferences: { true_shape_nesting: true } as never })
        .true_shape_nesting,
    ).toBe(true);
    expect(
      resolveConfig({
        preferences: { true_shape_nesting: true } as never,
        configFile: { true_shape_nesting: false } as never,
      }).true_shape_nesting,
    ).toBe(false);
  });

  test("hostile non-boolean refuses by name", () => {
    expect(() =>
      validatePreferences({ true_shape_nesting: "yes" }, "config"),
    ).toThrow(/true_shape_nesting_invalid/);
    expect(() =>
      validatePreferences({ true_shape_nesting: 1 }, "config"),
    ).toThrow(/true_shape_nesting_invalid/);
  });
});

describe("packNested (polygon BLF, quadrant rotations)", () => {
  test("four L-brackets interlock: smaller required area than shelf, separation verified", () => {
    const rects = [lRect("A"), lRect("B"), lRect("C"), lRect("D")];
    // Shelf bounded by a generous sheet; nesting bounded by
    // the shelf required extents (never-worse adjudication
    // bound): it must fit inside and use less area.
    const shelf = packShelf(rects, 10, null, null, 5);
    const dias = { A: 6.35, B: 6.35, C: 6.35, D: 6.35 };
    const [sw, sd] = requiredUsableExtents(shelf, dias, 5);
    const nested = packNested(rects, 10, sw, sd, 5);
    const [nw, nd] = requiredUsableExtents(nested, dias, 5);
    console.log(
      `nest Lx4: shelf req ${sw.toFixed(1)}x${sd.toFixed(1)} ` +
        `nested req ${nw.toFixed(1)}x${nd.toFixed(1)} ` +
        `area ratio ${(nw * nd) / (sw * sd)}`,
    );
    expect(nw * nd).toBeLessThan(sw * sd);
    expect(verifyNestedSpacing(nested, dias, 10, 5, [sw, sd])).toEqual([]);
    // True-shape yield (polygon area / required area) beats shelf's.
    const partArea = 4 * polygonArea(L_POLY);
    expect(partArea / (nw * nd)).toBeGreaterThan(partArea / (sw * sd));
    // At least one part rotated to interlock (not all 0 deg).
    expect(nested.some((p) => p.rotate_z !== 0)).toBe(true);
  });

  test("bounded sheet shelf splits, nesting fits one sheet", () => {
    const rects = [lRect("A"), lRect("B"), lRect("C"), lRect("D")];
    // Usable 360x180: shelf rows of three need depth
    // 6.35+100+17.7+100+6.35 = 230.4 > 180 (two sheets);
    // interlocked nesting (req 345.8 x 112.7) fits one.
    expect(() => packShelf(rects, 10, 360, 180, 5)).toThrow(PackError);
    const nested = packNested(rects, 10, 360, 180, 5);
    const dias = { A: 6.35, B: 6.35, C: 6.35, D: 6.35 };
    expect(verifyNestedSpacing(nested, dias, 10, 5, [360, 180])).toEqual([]);
    const sheets = packNestedSheets(rects, 10, 360, 180, 5);
    expect(sheets.length).toBe(1);
  });

  test("rounds: nesting verified; greedy BLF measured vs shelf (adjudication protects)", () => {
    const circle = (name: string): NestRect => ({
      name, w: 60, d: 60, tool_dia: 6.35,
      polygon: Array.from({ length: 48 }, (_, i) => {
        const a = (i / 48) * 2 * Math.PI;
        return [30 + 30 * Math.cos(a), 30 + 30 * Math.sin(a)] as [number, number];
      }),
    });
    const rects = ["A", "B", "C", "D", "E", "F"].map(circle);
    const dias = Object.fromEntries(rects.map((r) => [r.name, 6.35]));
    // Bounded 260x260 usable: shelf rows of three, req
    // 228.1 x 150.4. Measured BLF nesting req ~259.5 x
    // 168.4 — greedy bottom-left-fill does NOT beat shelf
    // on rounds in this bound (hex packing needs lookahead
    // BLF lacks), which is exactly why layout() adjudicates
    // and keeps shelf when nesting loses, and why the
    // default stays OFF. Pin the measured bound so a
    // regression (or an improvement) is visible.
    const shelf = packShelf(rects, 10, 260, 260, 5);
    const [sw, sd] = requiredUsableExtents(shelf, dias, 5);
    const nested = packNested(rects, 10, 260, 260, 5);
    const [nw, nd] = requiredUsableExtents(nested, dias, 5);
    console.log(
      `nest rounds x6 bounded: shelf req ${sw.toFixed(1)}x${sd.toFixed(1)} ` +
        `nested req ${nw.toFixed(1)}x${nd.toFixed(1)} ` +
        `area ratio ${((nw * nd) / (sw * sd)).toFixed(3)}`,
    );
    expect(verifyNestedSpacing(nested, dias, 10, 5, [260, 260])).toEqual([]);
    expect(nw * nd).toBeLessThanOrEqual(sw * sd * 1.35);
  }, 60_000);

  test("rect parts: nesting matches or beats shelf, never worse", () => {
    const rects: NestRect[] = [
      { name: "A", w: 80, d: 50, tool_dia: 6.35 },
      { name: "B", w: 80, d: 50, tool_dia: 6.35 },
      { name: "C", w: 40, d: 50, tool_dia: 6.35 },
      { name: "D", w: 40, d: 50, tool_dia: 6.35 },
    ];
    const dias = { A: 6.35, B: 6.35, C: 6.35, D: 6.35 };
    const shelf = packShelf(rects, 10, 200, 200, 5);
    const [sw, sd] = requiredUsableExtents(shelf, dias, 5);
    const nested = packNested(rects, 10, 200, 200, 5);
    const [nw, nd] = requiredUsableExtents(nested, dias, 5);
    expect(nw * nd).toBeLessThanOrEqual(sw * sd + 1e-6);
    expect(verifyNestedSpacing(nested, dias, 10, 5, [200, 200])).toEqual([]);
  });

  test("infeasible part named; hostile polygon refused by name", () => {
    expect(() =>
      packNested([lRect("BIG")], 10, 90, 90, 5),
    ).toThrow(/BIG/);
    expect(() =>
      packNested(
        [{ name: "X", w: 10, d: 10, tool_dia: null, polygon: [[0, 0], [10, 0]] }],
        10, 100, 100, 5,
      ),
    ).toThrow(/nesting_polygon_invalid.*X|X.*nesting_polygon_invalid/);
    expect(() =>
      packNested(
        [{ name: "Y", w: 10, d: 10, tool_dia: null,
           polygon: [[0, 0], [Number.NaN, 0], [10, 10]] }],
        10, 100, 100, 5,
      ),
    ).toThrow(/nesting_polygon_invalid/);
  });

  test("grain-constrained parts nest 0/180 only, never cross-grain (NEa x NEb)", () => {
    const rects = [lRect("A"), lRect("B"), lRect("C"), lRect("D")].map(
      (r) => ({ ...r, grain: "x" as const }),
    );
    const nested = packNested(rects, 10, 400, 400, 5);
    for (const p of nested) expect([0, 180]).toContain(p.rotate_z);
    // A rail that only fits rotated 90 refuses naming grain.
    expect(() =>
      packNested(
        [{ name: "RAIL", w: 100, d: 40, tool_dia: null, grain: "x" }],
        10, 60, 140, 5,
      ),
    ).toThrow(/RAIL.*grain-x|grain-x.*RAIL/);
    // Unconstrained control fits the same bound rotated.
    const free = packNested(
      [{ name: "RAIL", w: 100, d: 40, tool_dia: null }], 10, 60, 140, 5,
    );
    expect([90, 270]).toContain(free[0]!.rotate_z);
  });

  test("verifyNestedSpacing catches a kerf violation (hostile placement)", () => {
    const rects = [lRect("A"), lRect("B")];
    const nested = packNested(rects, 10, 400, 400, 5);
    // Shove B onto A: separation collapses, verifier names it.
    // +30: B rotated into A's notch interlocks cleanly at
    // the same origin; shove it into A's legs instead.
    const dx = nested[0]!.x - nested[1]!.x + 30;
    const dy = nested[0]!.y - nested[1]!.y;
    const bad = nested.map((p) =>
      p.name === "B"
        ? { ...p, x: p.x + dx, y: p.y + dy,
            polygon: p.polygon.map(([x, y]) => [x + dx, y + dy] as [number, number]) }
        : p,
    );
    const violations = verifyNestedSpacing(
      bad, { A: 6.35, B: 6.35 }, 10, 5, [400, 400],
    );
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.join(" ")).toMatch(/A.*B|B.*A/);
  });
});

function makeJob(parts: [string, number, number, number][]): Job {
  const partInfos: PartInfo[] = parts.map(([name, w, d, h]) => ({
    name, label: name, flip_x: false, flip_y: false,
    footprint_mm: [w, d], height_mm: h, holes: [], layers: [],
    pack_rotate_z_deg: 0, pocket_count: 0, profile_tool_dia_mm: null,
    rotate_z_deg: 0,
    stock: { thickness: h, x_min: 0, y_min: 0, x_max: w, y_max: d, z_min: 0, z_max: h },
    x_mm: null, y_mm: null, z_top: h,
  }));
  return {
    job_version: 2, job_id: "nesting-test", cli_version: "test",
    created_at: "2026-12-23T00:00:00Z", source_step: "nest.step",
    source_step_sha256: "", units: "mm", clamp_margin_mm: 15,
    config_snapshot: null, z_zero: "top", z_zero_source: "default",
    material: null, parts: partInfos, layers: [], layout: [],
    spacing: null, suggested_material: null, usable_area_mm: null,
    registration_pins: null, tool_plan: { plans: [], error: null, chosen: "" },
    flags: [], outputs: [],
  } as unknown as Job;
}

describe("layout() nesting adjudication", () => {
  let root = "";
  beforeAll(() => {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "nesting-layout-"));
  });
  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });
  let seq = 0;
  const runLayout = (job: Job, nesting: boolean, material?: string) => {
    const dir = join(root, `job-${seq++}`);
    mkdirSync(dir, { recursive: true });
    const ctx = {
      dir: jobDirFromPath(dir),
      config: { ...CONFIG, true_shape_nesting: nesting },
      machine: null,
    } as unknown as StageContext;
    return layout(ctx, job, material ? { material } : {});
  };
  // Mixed rects: shelf single row is long; nesting folds
  // them into a smaller required area.
  // Tall part + three short: shelf's single row wastes the
  // depth beside the shorts; nesting folds them into a
  // column beside the tall part.
  const PARTS: [string, number, number, number][] = [
    ["A", 80, 80, 12], ["B", 80, 20, 12],
    ["C", 80, 20, 12], ["D", 80, 20, 12],
  ];

  test("flag off: shelf layout, no nesting record, no flag", () => {
    const job = runLayout(makeJob(PARTS), false);
    expect((job as Obj).nesting).toBeUndefined();
    expect(job.flags.some((f) => f.includes("NESTING"))).toBe(false);
    expect(job.layout.length).toBe(4);
  });

  test("flag on: nested chosen when it beats shelf; record + flag carry yields", () => {
    const off = runLayout(makeJob(PARTS), false);
    const on = runLayout(makeJob(PARTS), true);
    const rec = (on as Obj).nesting;
    expect(rec).toBeDefined();
    expect(rec.chosen).toBe("true_shape");
    expect(rec.nested.sheets).toBe(1);
    expect(rec.shelf.sheets).toBe(1);
    expect(rec.nested.yield_pct).toBeGreaterThan(rec.shelf.yield_pct);
    expect(
      on.flags.some(
        (f) => f.includes("TRUE-SHAPE NESTING") && f.includes("shelf"),
      ),
    ).toBe(true);
    // Suggested material no larger than shelf's.
    expect(on.suggested_material!.x * on.suggested_material!.y)
      .toBeLessThanOrEqual(off.suggested_material!.x * off.suggested_material!.y);
  });

  test("flag on but nesting cannot beat shelf: shelf stands, fallback named", () => {
    // One part: nesting == shelf, no strict win -> shelf.
    const job = runLayout(makeJob([["A", 80, 50, 12]]), true);
    const rec = (job as Obj).nesting;
    expect(rec).toBeDefined();
    expect(rec.chosen).toBe("shelf");
    expect(rec.reason).toMatch(/shelf/);
  });
});

// ---- E2E: four brep L-brackets in one STEP ----
describe("true-shape nesting e2e (L-brackets -> plan -> toolpaths -> sim)", () => {
  let root = "";
  let progDir = "";
  let step = "";
  beforeAll(async () => {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "nesting-e2e-"));
    progDir = mkdtempSync(join(REPO, ".nesting-prog-"));
    const prog = join(progDir, "l.brep.ts");
    writeFileSync(
      prog,
      `import { box, cut, unwrap } from "brepjs";\n` +
        `export const partName = "L";\n` +
        `export default function build() {\n` +
        `  return unwrap(cut(box(100, 100, 12), box(60, 60, 16, { at: [70, 70, 6] })));\n` +
        `}\n`,
    );
    await runProgram(prog, { stepPath: join(root, "single.step") });
    // Four disjoint L solids in one STEP: runProgram refuses
    // multi-solid programs, so compound four translated
    // copies of the single L through the kernel directly.
    const kernel = await createKernel();
    try {
      const bytes = readFileSync(join(root, "single.step"));
      const single = kernel.importStep(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      );
      const copies = [0, 150, 300, 450].map((dx) =>
        dx === 0 ? single : kernel.translate(single, dx, 0, 0),
      );
      step = join(root, "ls.step");
      writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound(copies)));
    } finally {
      kernel[Symbol.dispose]();
    }
  }, 120_000);
  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    if (progDir) rmSync(progDir, { recursive: true, force: true });
  });

  test(
    "nesting on: interlocked layout, yield vs shelf reported, sim clean; off: shelf byte-shape",
    async () => {
      const run = async (name: string, cfg: Obj) => {
        const cfgPath = join(root, `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify(cfg));
        const home = join(root, "home");
        mkdirSync(home, { recursive: true });
        const out = join(root, name);
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step, out, mode: "full" });
        await cmdToolpaths(ctx, { job_dir: out });
        const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
        const report = readFileSync(join(out, "report.md"), "utf-8");
        return { out, job, report };
      };
      const on = await run("e2e-on", { true_shape_nesting: true });
      const off = await run("e2e-off", { true_shape_nesting: false });

      // Off: shelf, no record/flag.
      expect(off.job.nesting).toBeUndefined();
      expect(off.job.flags.some((f: string) => f.includes("NESTING"))).toBe(false);
      expect(off.job.parts.length).toBe(4);

      // On: nesting chosen, yields + sheets reported.
      const rec = on.job.nesting;
      expect(rec).toBeDefined();
      expect(rec.chosen).toBe("true_shape");
      expect(rec.nested.sheets).toBeLessThanOrEqual(rec.shelf.sheets);
      expect(rec.nested.yield_pct).toBeGreaterThan(rec.shelf.yield_pct);
      expect(
        on.job.flags.some((f: string) => f.includes("TRUE-SHAPE NESTING")),
      ).toBe(true);
      expect(on.report).toContain("TRUE-SHAPE NESTING");
      console.log(
        `nest e2e: shelf yield ${rec.shelf.yield_pct}% req ` +
          `${rec.shelf.required_mm} sheets ${rec.shelf.sheets}; nested yield ` +
          `${rec.nested.yield_pct}% req ${rec.nested.required_mm} sheets ` +
          `${rec.nested.sheets}; suggested on ` +
          `${on.job.suggested_material.x}x${on.job.suggested_material.y} off ` +
          `${off.job.suggested_material.x}x${off.job.suggested_material.y}`,
      );
      expect(
        on.job.suggested_material.x * on.job.suggested_material.y,
      ).toBeLessThan(off.job.suggested_material.x * off.job.suggested_material.y);

      // Layout valid: polygon separation + kerf insets, from
      // the stored placed polygons (usable-area coords).
      const placements = on.job.layout.map((pl: Obj) => ({
        name: pl.name, x: pl.x_mm - 15, y: pl.y_mm - 15,
        w: pl.w_mm, d: pl.d_mm, rotate_z: pl.rotate_z_deg,
        polygon: rec.polygons[pl.name],
      }));
      const dias = Object.fromEntries(
        on.job.layout.map((pl: Obj) => [pl.name, pl.profile_tool_dia_mm]),
      );
      expect(
        verifyNestedSpacing(
          placements, dias, on.job.spacing.gap_mm, on.job.spacing.web_min_mm,
          [rec.nested.required_mm[0], rec.nested.required_mm[1]],
        ),
      ).toEqual([]);

      // Plan + toolpaths + sim clean.
      expect(on.job.tool_plan.chosen).not.toBe("");
      expect(on.job.toolpaths.operations.length).toBeGreaterThan(0);
      const sim = simVerifyEnvelope(on.out) as Obj;
      console.log(
        `nest e2e sim: ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
      expect(existsSync(join(on.out, "job.json"))).toBe(true);
    },
    300_000,
  );
});
