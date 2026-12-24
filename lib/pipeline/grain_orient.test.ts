// v428grainorient — grain constraint in orient search
// scoring (Round 4). M1 measurement + failing legs.
//
// Verify-first on base v4 39ebdd36 (probes, TMPDIR=
// tmp-scratch, node_modules copied from the boundaryraster
// sibling, never bun install): part_grain is layout-only.
// The orient search scores grain only as the soft
// grain_direction term (V4.21b, 0.15 min/mm, and only when
// a sheet grain is recorded), so a constrained part can
// orient cross-grain and layout then holds pack rotation
// 0/180 on the already-cross-grain frame — silent
// cross-grain shipped with a grain record claiming the
// axis. Measured reachable job: eight_parts, material
// 330x280x60, part_grain {P08: "y"} in final-name terms
// (the 50x40x8 plate; classify identity P01), NO
// grain_direction, auto: search picks +Y (footprint
// 50x8, long axis x = cross-grain vs constraint y, score
// 11.8), layout rotate_z 0 with grain "y" recorded, delta
// -7621.362 mm2 named as a yield gain. The grain-legal
// +X (footprint 8x40, height 50) was ranked but never
// chosen; nothing in the record names the violation.
// Identity wrinkle measured the same probe series: final
// part numbers are footprint-area order after the search
// (the rail is classify P04, final P06 under grain x;
// the plate is classify P01, final P04 under grain x /
// P08 with no grain), while layout resolves part_grain
// patterns against final names — so a pattern cannot be
// resolved in the search against final names (they do
// not exist yet, and the constraint itself moves them).
// The grainconstraint e2e's {P04: "x"} "80x20 rail"
// in fact constrained the final-P04 plate on base.
//
// Slice shape (M2): searchOrientations takes the part's
// resolved grain axis; an orientation whose footprint
// long axis runs cross-grain to the constraint (the
// grainTermMinutes model: long axis = grain axis, square
// footprint = no long axis, always legal), or whose
// footprint fits the material only rotated 90 (pack
// rotation is held 0/180 for constrained parts), is
// pruned by name in the orientation record instead of
// ranked. The grain term is scored against the
// constraint axis, so the record carries grain_minutes
// even with no sheet grain recorded. If every
// material-feasible orientation is grain-pruned the
// search refuses grain_constraint_conflict (fits only
// cross-grain) instead of returning a cross-grain best
// or a B8 exclusion. A hostile axis refuses
// part_grain_invalid. Callers resolve patterns against
// the pre-search identity (classify name/label, entry
// label) when auto search runs and carry the axis
// through the footprint renumber to layout, so the part
// oriented grain-legal is the part packed grain-held;
// non-auto layout resolution is unchanged. Unmatched /
// mixed-axis / sheet-conflict refusals keep their names
// (resolvePartGrain, now also at orient time in auto
// mode). No part_grain: search byte-identical.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/grain_orient.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel, type ShapeHandle } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep } from "./classify.ts";
import {
  searchOrientations, toOrientationSearchResult, type SearchOracle,
} from "./orient.ts";
import { resolvePartGrain } from "./layout.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import { solidBoundingBox } from "../geometry/bbox.ts";
import { cmdPlan, type CmdCtx } from "../app/commands.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

// The orient.test.ts CONFIG (Python defaults, real
// penalties): the plate's ranked scores are pinned there
// (no grain best +Z 0.72; grain-y +X 6.73 with the -6
// grain term), so this suite's expectations are measured
// numbers, not new guesses.
const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 25.0, hole_not_from_top: 0.5, no_plan: 60.0,
    pocket_not_from_top: 5.0, post_cnc_3d: 30.0,
    post_decision_needed: 5.0, post_drill_press: 3.0,
    post_hand_router: 3.0, post_router_table: 2.0,
  },
  orientation_tie_minutes: 0.5,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null, finish_allowance_mm: 0.5,
    finish_corners: true, max_corner_radius_mm: null,
    max_plans: 3, plunge_mm_s: null, spindle_rpm: 20000,
    standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
    standard_endmills_mm: [1.0, 0.8, 0.5],
    stepdown_mm: 3.0, stepover_pct: 40,
    tool_change_seconds: 120,
    tabs: { enabled: true, count: 4, length_mm: 5.0, thickness_mm: 1.0 },
    max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

let kernel: Kernel;
const teardown = createKernelTeardown();
let root = "";

beforeAll(async () => {
  kernel = await createKernel();
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "grainorient-"));
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

function sortedSolids(stepPath: string): ShapeHandle[] {
  const data = readFileSync(stepPath);
  const bytes = data.buffer.slice(
    data.byteOffset, data.byteOffset + data.byteLength,
  ) as ArrayBuffer;
  const shape = kernel.importStep(bytes);
  const solids = kernel.getSubShapes(shape, "solid");
  const key = (s: ShapeHandle): [number, number, number] => {
    const bb = solidBoundingBox(kernel, s);
    const r = (x: number): number => Math.round(x * 10) / 10;
    return [r(bb.xmin), r(bb.ymin), r(bb.zmin)];
  };
  return [...solids].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    for (let i = 0; i < 3; i++) {
      if (ka[i] !== kb[i]) return ka[i]! - kb[i]!;
    }
    return 0;
  });
}

const oracle: SearchOracle = async (stepPath, dir) => {
  const res = await classifyStep(kernel, stepPath, CONFIG, dir, {
    mode: "manifest", minTool: 0, maxDrill: 20.0, only: "",
  });
  return res.parts[0]!;
};

// eight_parts solid 1 (bbox-min order): the 50x40x8 plate,
// classify identity P01. Long axis x as modelled (+Z/-Z
// footprint 50x40, +Y/-Y 50x8); +X/-X footprint 8x40,
// long axis y, height 50.
const plate = (): ShapeHandle =>
  sortedSolids(join(REPO, "test/eight_parts.step"))[0]!;

async function search(opts: Obj): Promise<Obj> {
  const res = await teardown.track(
    searchOrientations(kernel, plate(), {
      config: CONFIG, oracle, ...opts,
    }),
  );
  const job = res.error === null ? toOrientationSearchResult(res) : null;
  if (res.bestSolid !== null && res.best?.orientation !== "+Z") {
    kernel.release(res.bestSolid);
  }
  return { res, job };
}

describe("grain constraint in orient search (v428grainorient)", () => {
  test("partGrain y, no sheet grain: cross-grain orientations pruned by name, legal +X wins", async () => {
    const { res, job } = await search({
      material: { x: 330, y: 280, thickness: 60 },
      partGrain: "y",
    });
    expect(res.error).toBeNull();
    // Base: best +Z 0.72 cross-grain, pruned [] — the
    // constraint is invisible to the search.
    expect(job.best).toBe("+X");
    expect(job.best_score).toBe(6.73);
    expect(job.ranked.map((e: Obj) => e.orientation)).toEqual(["+X", "-X"]);
    // Grain term scored against the constraint axis even
    // with no grain_direction recorded.
    expect(job.ranked[0].grain_minutes).toBe(-6);
    const pruned = Object.fromEntries(
      job.pruned.map((p: Obj) => [p.orientation, p.reason]),
    );
    expect(Object.keys(pruned).sort()).toEqual(["+Y", "+Z", "-Y", "-Z"]);
    for (const reason of Object.values(pruned) as string[]) {
      expect(reason).toContain("grain");
      expect(reason).toContain("cross-grain");
    }
    console.log(
      `grainorient search: best ${job.best} ${job.best_score} ` +
        `pruned ${JSON.stringify(pruned)}`,
    );
  }, 60_000);

  test("fits only cross-grain (thin stock): refused grain_constraint_conflict, never a cross-grain best", async () => {
    // Thickness 30 prunes the legal +X/-X (height 50) and
    // +Y/-Y (height 40, cross-grain anyway); +Z/-Z are
    // material-feasible but cross-grain vs grain y.
    await expect(
      search({
        material: { x: 330, y: 280, thickness: 30 },
        partGrain: "y",
      }),
    ).rejects.toThrow(/grain_constraint_conflict.*cross-grain/);
  }, 60_000);

  test("footprint fits material only rotated 90: grain-pruned, refused by name", async () => {
    // Grain x, material 45x60x30: +Z/-Z footprint 50x40
    // and +Y/-Y 50x8 fit the sheet only in the rotated
    // spin (40/8 <= 45, 50 <= 60) — pack rotation is held
    // 0/180 for a constrained part, so no orientation is
    // grain-legal-and-fitting. Base picks +Z and layout
    // refuses/excludes it later.
    await expect(
      search({
        material: { x: 45, y: 60, thickness: 30 },
        partGrain: "x",
      }),
    ).rejects.toThrow(/grain_constraint_conflict.*(rotated|cross-grain)/);
  }, 60_000);

  test("hostile grain axis refuses part_grain_invalid", async () => {
    await expect(
      search({ material: null, partGrain: "diagonal" }),
    ).rejects.toThrow(/part_grain_invalid/);
  }, 60_000);

  test("unconstrained: identical search, no grain term or prune", async () => {
    const { res, job } = await search({ material: null });
    expect(res.error).toBeNull();
    expect(job.best).toBe("+Z");
    expect(job.best_score).toBe(0.72);
    expect(job.pruned).toEqual([]);
    expect(job.ranked.length).toBe(6);
    for (const e of job.ranked) expect(e.grain_minutes).toBeUndefined();
  }, 60_000);

  test("unmatched / mixed-axis / sheet-conflict refusals unchanged", () => {
    const parts = [
      { name: "P01_P01", label: "P01" },
      { name: "P04_P04", label: "P04" },
    ];
    expect(() => resolvePartGrain({ Nope: "x" }, parts, null))
      .toThrow(/part_grain_unmatched.*Nope/);
    expect(() => resolvePartGrain({ P01: "x", P04: "y" }, parts, null))
      .toThrow(/grain_constraint_conflict/);
    expect(() => resolvePartGrain({ P01: "x" }, parts, "y"))
      .toThrow(/grain_constraint_conflict/);
    expect(() => resolvePartGrain({ P01: "diagonal" as never }, parts, null))
      .toThrow(/part_grain_invalid/);
  });
});

describe("grain orient plan movement (eight_parts)", () => {
  test(
    "plate constrained grain y (classify P01), no sheet grain: orients +X legal, record names prunes, yield delta measured",
    async () => {
      const step = join(REPO, "test/eight_parts.step");
      expect(existsSync(step)).toBe(true);
      const cfgPath = join(root, "plan-config.json");
      writeFileSync(cfgPath, JSON.stringify({
        material: "330x280x60", part_grain: { P01: "y" },
      }));
      const home = join(root, "home");
      mkdirSync(home, { recursive: true });
      const out = join(root, "plan-job");
      const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
      await cmdPlan(ctx, { step, out, mode: "full", auto: true });
      const job = JSON.parse(
        readFileSync(join(out, "job.json"), "utf-8"),
      ) as Obj;
      const rec = job.grain_constraint;
      expect(rec).toBeDefined();
      expect(rec.axis).toBe("y");
      expect(rec.parts.length).toBe(1);
      const name = rec.parts[0].name;
      const part = job.parts.find((p: Obj) => p.name === name);
      const placed = job.layout.find((p: Obj) => p.name === name);
      console.log(
        `grainorient plan: constrained ${name} footprint ` +
          `${JSON.stringify(part.footprint_mm)} h ${part.height_mm} ` +
          `best ${part.orientation_search?.best} ` +
          `delta ${rec.delta_area_mm2} (${rec.delta_pct}%)`,
      );
      // Base: the plate orients +Y (footprint 50x8, long
      // axis x cross-grain vs y) under final name P08_P08
      // and layout records grain y at rotate_z 0.
      expect(part.orientation_search.best).toBe("+X");
      expect(part.footprint_mm).toEqual([8, 40]);
      expect(part.height_mm).toBe(50);
      const pruned = Object.fromEntries(
        part.orientation_search.pruned.map(
          (p: Obj) => [p.orientation, p.reason],
        ),
      );
      expect(pruned["+Z"]).toContain("cross-grain");
      expect(part.orientation_search.ranked[0].grain_minutes)
        .toBeLessThan(0);
      expect(placed.grain).toBe("y");
      expect([0, 180]).toContain(placed.rotate_z_deg);
      expect(placed.w_mm).toBe(8);
      expect(placed.d_mm).toBe(40);
      // Measured M2: constrained required area vs the
      // unconstrained shelf counterfactual of the same
      // rects. Base named -7621.362 for a constraint that
      // attached to the final-P01 square while the plate
      // shipped cross-grain; the legal orientation's
      // named delta is -3851.867 (-10.006%).
      expect(name).toBe("P08_P08");
      expect(rec.delta_area_mm2).toBeCloseTo(-3851.867, 2);
      expect(rec.delta_pct).toBeCloseTo(-10.006, 2);
    },
    300_000,
  );
});
