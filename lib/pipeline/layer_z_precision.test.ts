// V4.26 layerzexact (descriptorbbox3dp §4.1 residual):
// depth_mm stayed 3 dp because est.depth_mm is r3 of the
// same cut the layer record carries as cut_depth (also
// 3 dp) and the generator flies zLevels off layer
// start_depth/cut_depth/floor_z. This slice censused
// moving the whole layer-Z record exact in one go
// (cut_depth/start_depth/floor_z/depth_total, part
// thickness/z_top/stock z, est depth_mm for pocket/
// through/profile/facing/drill, fixFacingLayers excess,
// tabs thickness) and measured it as a decision: keep
// the 3 dp record. The one fix is the validator seam
// the census found (below).
//
// Census (Dec 17, 2026, base 56ffd75a; battery log §0):
// emission is classify addLayer (start/cut), pocket
// floor_z/depth_total/est depth, through/profile est
// depth = thickness, facing floor_z/depth_total/est
// depth = excess, drill est depth = cut_depth copy,
// manifest stock z_min/z_max/thickness + z_top, and
// toolplan fixFacingLayers (correct/append excess) +
// tabsForLayer thickness; copies (prefix/layout/
// assemble) carry the record unrounded, merge keeps
// the first depth_mm. Consumers read the record as-is:
// estimator passes/plunge/MRR (pocket/profile/facing/
// finish/bore/drill), generator zLevels/peck/helix,
// validate_job floor check, geometry/sim/post. Finish
// layers are a separate surface (buildFinish flies the
// surface raster, not zLevels off cut_depth); vcarve
// has no producer (stored record, depth continuous).
//
// Why 3 dp is the right record precision: the flown Z
// grid is 3 dp — every builder emits moves/entry Z via
// r3 (toolpaths mvRapid/mvFeed/mvArc, z_mm/z_top_mm/
// z_bottom_mm), geometry outputs r3, the post formats
// mm toFixed(3) (inch toFixed(4), coarser), and the
// sim consumes the r3 moves. Estimator and generator
// already agree on level count on the 3 dp record
// (passes = ceil(depth/stepdown - 1e-9) mirrors
// zLevels). Exact depth flips the level count only in
// the (k*stepdown, k*stepdown + 0.0005) window (49 of
// 20001 swept depths in 5.9..6.1 at stepdown 3, i.e.
// 0.0005/3 of general depths), and there the extra
// level's posted Z is within 0.001 mm of the previous
// level (depth 6.0004: buildPocket flies 3 entries at
// z 9/6/6 vs 2 at 9/6 on the 3 dp record; estPocket
// EM6.35 183.544 s exact vs 124.769 s flown) — a full
// extra contour pass to gain <= 0.0005 mm of floor
// the post cannot express. Continuous price delta off
// the flip window is <= 1.5e-3 s (facing; pocket/
// profile <= 1.1e-5 s, bore <= 2.1e-5 s, same sweep).
// The facing zero-depth gate flip (excess 0.0004 exact
// prices 81.901 s, r3 prices 0) is unreachable via the
// producer: classify emits facing only at excess >
// 0.01 and fixFacingLayers zeroes/skips excess <=
// 0.01. Tabs thickness is the plan record the
// generator flies and the estimator recomputes the
// same r3 form — agreement already. Production
// stored five-job Z records are all <= 2 dp; fresh
// classify parity records are nice decimals with the
// ~1e-7 OCCT bbox noise absorbed by r3 (machined
// thickness 14.0000001 -> 14) — exact emission would
// inject that noise into every record (and into
// fixFacingLayers' corrected check) for the duplicate
// pass above. Old 3 dp records price/fly exactly as
// before either way: the record is the record.
//
// The fix: validate_job parsed start_depth from the
// layer name's _START<n> suffix (fmt, 2 dp) instead of
// reading the layer record the generator flies, so a
// legit pocket/drill start of 5.001 (name START5.00,
// entry z_top = top - 5.001) failed the z_top/z_bottom
// approx check (0.001 tol) on a correctly generated
// job. The validator now reads the record's
// start_depth when plausible (finite 0..1000, the
// est.depth_mm cap) and falls back to the name parse
// for absent/implausible records (old/hand jobs).
//
// Run: bun test lib/pipeline/layer_z_precision.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  estBore,
  estFacing,
  estPocket,
  estProfile,
  fixFacingLayers,
  makeEndmill,
  tabsForLayer,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { classifyStep } from "./classify.ts";
import { buildPocket } from "../execution/toolpaths.ts";
import { validateJob } from "../execution/validate_job.ts";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig, ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const SETTINGS = toolplanSettings(CFG);
const BB: [number, number, number, number] = [0, 0, 80, 60];

function pocketLayer(depth: number): PlanInputLayer {
  return {
    layer: "POCKET_D6.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 4800,
      perimeter_mm: 280,
      min_width_mm: 60,
      depth_mm: depth,
      bbox_mm: BB,
      shrink: 8,
      corner_radius_mm: 0,
      loop_count: 1,
      notches: [],
      loop_rings: [
        {
          perim_mm: 280,
          shrink: 8,
          notches: [],
          collapse_mm: 30,
          bbox_mm: BB,
          start_mm: [0, 0],
          outward_mm: [-1, 0],
          offset_mm: [-1, -1],
        },
      ],
      start_mm: [0, 0],
      outward_mm: [-1, 0],
      offset_mm: [-1, -1],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

describe("layer-Z record stays 3 dp (v426layerzexact)", () => {
  test("estimator and generator agree on the 3 dp record; exact adds a duplicate-Z pass", () => {
    const tool = makeEndmill(6.35, SETTINGS);
    expect(tool.stepdown_mm).toBe(3);
    // Flown record (depth 6.0004 geometry, r3 record 6):
    // 2 levels priced, 2 flown.
    expect(estPocket(pocketLayer(6), tool, SETTINGS))
      .toBeCloseTo(124.76917827803399, 9);
    // Exact record: a third level priced and flown, at
    // the same posted Z as the second (floor 5.9996
    // posts as 6.000) — the duplicate pass the decision
    // declines to buy.
    expect(estPocket(pocketLayer(6.0004), tool, SETTINGS))
      .toBeCloseTo(183.54385294471118, 9);
    const pts: [number, number][] = [[0, 0], [80, 0], [80, 60], [0, 60]];
    const loop = {
      layer: "POCKET_D6.00",
      segs: pts.map(([a, b], i) => {
        const [c, d] = pts[(i + 1) % 4]!;
        return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
      }),
      closed: true,
    };
    const plan = {
      operation: "pocket",
      kind: "rough",
      layer: "POCKET_D6.00",
      tool_id: "EM6.35",
      allowance_mm: 0,
      tabs: null,
    } as never;
    const genTool = {
      id: "EM6.35",
      kind: "endmill",
      dia_mm: 6.35,
      feed_mm_s: tool.feed_mm_s,
      plunge_mm_s: tool.plunge_mm_s,
      spindle_rpm: 20000,
      stepdown_mm: 3,
      stepover_mm: 2.54,
    } as never;
    const part = { name: "P01", z_top: 12, top_z: 12 } as never;
    const flown = buildPocket(
      { layer: "POCKET_D6.00", operation: "pocket", part: "P01", start_depth: 0, cut_depth: 6, floor_z: 6 } as never,
      plan, genTool, part, 17, [loop] as never,
    );
    expect(flown.map((e) => e.z_mm)).toEqual([9, 6]);
    const exact = buildPocket(
      { layer: "POCKET_D6.00", operation: "pocket", part: "P01", start_depth: 0, cut_depth: 6.0004, floor_z: 5.9996 } as never,
      plan, genTool, part, 17, [loop] as never,
    );
    expect(exact.map((e) => e.z_mm)).toEqual([9, 6, 6]);
    // Same posted floor either way: no move goes below 6.
    const minZ = (es: typeof flown) =>
      Math.min(...es.flatMap((e) => e.moves.map((m) => m.z)));
    expect(minZ(exact)).toBe(minZ(flown));
  });

  test("continuous delta off the flip window is sub-centisecond; facing zero flip unreachable", () => {
    const tool = makeEndmill(6.35, SETTINGS);
    const profile = (depth: number) =>
      ({
        layer: "PROFILE_THRU",
        operation: "profile",
        part: "P01",
        start_depth: 0,
        cut_depth: depth,
        est: {
          area_mm2: 4800, perimeter_mm: 280, min_width_mm: 60,
          depth_mm: depth, bbox_mm: BB, loop_count: 1,
        },
      }) as PlanInputLayer;
    const facing = (depth: number) =>
      ({
        layer: "FACING",
        operation: "facing",
        part: "P01",
        start_depth: 0,
        cut_depth: depth,
        floor_z: 12,
        depth_total: depth,
        est: {
          area_mm2: 4800, perimeter_mm: 280, min_width_mm: 60,
          depth_mm: depth, bbox_mm: BB, loop_count: 1,
        },
      }) as PlanInputLayer;
    // Depth 6.0049 (r3 6.005): same level count, price
    // delta is the continuous plunge/MRR term only.
    expect(Math.abs(
      estPocket(pocketLayer(6.0049), tool, SETTINGS) -
      estPocket(pocketLayer(6.005), tool, SETTINGS),
    )).toBeLessThan(0.001);
    expect(Math.abs(
      estProfile(profile(6.0049), tool, SETTINGS) -
      estProfile(profile(6.005), tool, SETTINGS),
    )).toBeLessThan(0.001);
    expect(Math.abs(
      estFacing(facing(6.0049), tool, SETTINGS) -
      estFacing(facing(6.005), tool, SETTINGS),
    )).toBeLessThan(0.01);
    const bore = (depth: number) =>
      ({
        layer: "DRILL_D12.00",
        operation: "drill",
        part: "P01",
        start_depth: 0,
        cut_depth: depth,
        diameter: 12,
        centres: [[40, 30]],
        est: { hole_count: 1, hole_dia_mm: 12, depth_mm: depth },
      }) as PlanInputLayer;
    const drillTool = makeEndmill(3.175, SETTINGS);
    expect(Math.abs(
      estBore(bore(6.0004), drillTool, SETTINGS) -
      estBore(bore(6), drillTool, SETTINGS),
    )).toBeLessThan(0.001);
    // Facing zero gate: exact excess 0.0004 would price
    // the full raster, but the producer never emits it —
    // fixFacingLayers appends only above 0.01 and zeroes
    // an existing facing at/below it.
    expect(estFacing(facing(0.0004), tool, SETTINGS)).toBeGreaterThan(80);
    const appended = [
      {
        layer: "P01__PROFILE_THRU", part: "P01", operation: "profile" as const,
        start_depth: 0, cut_depth: 12, segment_count: 4,
        est: { area_mm2: 4800, perimeter_mm: 280, min_width_mm: 60, depth_mm: 12, bbox_mm: BB },
      },
    ];
    expect(fixFacingLayers(appended as never, [{ name: "P01", z_top: 12 }], 12.0004).added)
      .toEqual([]);
    const zeroed = [
      {
        layer: "P01__FACING", part: "P01", operation: "facing" as const,
        start_depth: 0, cut_depth: 1, floor_z: 12, depth_total: 1,
        segment_count: 4, est: { depth_mm: 1 },
      },
    ];
    fixFacingLayers(zeroed as never, [{ name: "P01", z_top: 12 }], 12.0004);
    expect(zeroed[0]!.cut_depth).toBe(0);
    expect(zeroed[0]!.est.depth_mm).toBe(0);
    // fixFacingLayers excess and tabs thickness stay on
    // the 3 dp record the generator flies.
    const corrected = [
      {
        layer: "P01__FACING", part: "P01", operation: "facing" as const,
        start_depth: 0, cut_depth: 6, floor_z: 12, depth_total: 6,
        segment_count: 4, est: { depth_mm: 6 },
      },
    ];
    fixFacingLayers(corrected as never, [{ name: "P01", z_top: 12.0004 }], 18.0008);
    expect(corrected[0]!.cut_depth).toBe(6);
    const st = { ...SETTINGS, _part_z_top: { P01: 5.9996 } } as never;
    expect(tabsForLayer(profile(5.9996), st)?.thickness_mm).toBe(3);
  });

  describe("validate_job start_depth record (the fix)", () => {
    const r3 = (v: number) => Math.round(v * 1000) / 1000;
    function job(start: unknown, entryStart: number) {
      const top = 12;
      const depth = 4;
      const zTop = top - entryStart;
      const zBot = zTop - depth;
      const layer = "P01__POCKET_D9.00_START5.00";
      return {
        job_version: 3,
        config_snapshot: {},
        layers: [{
          layer, operation: "pocket", part: "P01",
          start_depth: start, cut_depth: depth, floor_z: zBot,
          est: { depth_mm: depth },
        }],
        parts: [{ name: "P01", z_top: top }],
        cut_order: [layer],
        tool_plan: {
          chosen: "A",
          plans: [{ id: "A", layers: [{ layer, kind: "rough" }], tools: [{ id: "EM6.35" }] }],
        },
        toolpaths: {
          version: 1,
          generator: "ts/toolpaths.ts",
          plan: "A",
          clearance_z_mm: 17,
          cut_order: [layer],
          z_model: "Z=0 at bottom of stock; x",
          operations: [{
            operation: "pocket", layer, tool_id: "EM6.35",
            feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
            pass: { kind: "rough", stepdown_index: 0 },
            z_mm: r3(zBot), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
            tabs: null,
            moves: [{ t: "feed", x: 0, y: 0, z: r3(zBot) }],
            skipped: [], notes: [],
          }],
          skipped: [],
        },
      };
    }
    const zFails = (j: unknown) =>
      validateJob(j).checks.filter(
        (c) => !c.ok && /\.z_(top|bottom)$/.test(c.name),
      );

    test("record start 5.001 (name START5.00) validates the generated entry", () => {
      // The generator flies start_depth 5.001; the name's
      // 2 dp suffix is display only.
      expect(zFails(job(5.001, 5.001))).toEqual([]);
      expect(zFails(job(5.0049, 5.0049))).toEqual([]);
    });

    test("record wins over name; implausible record falls back to name", () => {
      // Entry generated from the name start (5.00) while
      // the record says 5.01: the record is what the
      // generator flies, so the entry is wrong.
      expect(zFails(job(5.01, 5)).length).toBeGreaterThan(0);
      // Hostile/absent record: name parse stands (old
      // behaviour), entry from the name validates.
      expect(zFails(job(Number.NaN, 5))).toEqual([]);
      expect(zFails(job(-1, 5))).toEqual([]);
      expect(zFails(job(1e9, 5))).toEqual([]);
      expect(zFails(job(undefined, 5))).toEqual([]);
    });
  });

  describe("classify emission stays 3 dp (decision pin)", () => {
    const REPO = new URL("../../", import.meta.url).pathname;
    const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426layerzexact-test");
    mkdirSync(SCRATCH, { recursive: true });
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
    let kernel: Kernel;
    const teardown = createKernelTeardown();
    const dirs: string[] = [];
    beforeAll(async () => {
      kernel = await createKernel();
    }, 60_000);
    afterAll(() => {
      teardown.dispose(kernel);
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    });

    test("non-3dp geometry (top 10.0004, pocket floor 4.9996) records 3 dp Z", async () => {
      // Square fixture text-edited in scratch: top face
      // 10 -> 10.0004, pocket floor 5 -> 4.9996, so the
      // exact pocket depth is 5.0008 and the exact
      // thickness 10.0004. The record is the flown 3 dp
      // grid: z_top/stock 10, pocket cut/floor/total
      // 5.001/5/5.001, profile/drill cut 10, facing
      // excess 0.9996 -> 1 (floor 10).
      const step = readFileSync(join(REPO, "test/square.step"), "utf8")
        .replaceAll(",10.))", ",10.0004))")
        .replaceAll(",5.))", ",4.9996))");
      const stepPath = join(SCRATCH, "square-exactz.step");
      writeFileSync(stepPath, step);
      const dir = mkdtempSync(join(SCRATCH, "job-"));
      dirs.push(dir);
      const result = await teardown.track(
        classifyStep(kernel, stepPath, CONFIG, jobDirFromPath(dir)),
      );
      const man = result.parts[0]!;
      expect(man.z_top).toBe(10);
      expect(man.stock.thickness).toBe(10);
      expect(man.stock.z_max).toBe(10);
      const byOp = (op: string) => man.layers.find((l) => l.operation === op)!;
      const pocket = byOp("pocket");
      expect(pocket.start_depth).toBe(0);
      expect(pocket.cut_depth).toBe(5.001);
      expect(pocket.floor_z).toBe(5);
      expect(pocket.depth_total).toBe(5.001);
      expect(pocket.est.depth_mm).toBe(pocket.cut_depth);
      expect(byOp("profile").cut_depth).toBe(10);
      expect(byOp("profile").est.depth_mm).toBe(10);
      expect(byOp("drill").cut_depth).toBe(10);
      expect(byOp("drill").est.depth_mm).toBe(10);
      const facing = byOp("facing");
      expect(facing.cut_depth).toBe(1);
      expect(facing.floor_z).toBe(10);
      expect(facing.depth_total).toBe(1);
      expect(facing.est.depth_mm).toBe(1);
    }, 60_000);
  });
});
