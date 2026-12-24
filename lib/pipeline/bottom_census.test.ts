// v428bottomcensus (F2a two-sided machining, census+report only):
// bottom-side features (pocket/drill whose floor normal is -Z)
// must be named as second-side work with geometry — type,
// footprint, depth — in flags, the per-part report, and a
// structured bottom_features census on the manifest + job part.
// No side-B toolpaths, no flip planning (F2b/F2c later).
//
// Verify-first on base fb019542 (probe, tmp-scratch): a bottom
// pocket was flagged POCKET NOT FROM TOP with floor Z + depth
// only — NO footprint, so two distinct bottom pockets produced
// byte-identical duplicate flags (the kookabus P01 parity ref
// carries six identical copies); a blind_bottom drill was
// flagged with dia/centre/Z but no depth and no second-side
// naming; pocket_count stayed 0 and no structured record
// existed. Worse, a D6 thru hole under a D30 top counterbore
// (wider than maxDrill, so the counterbore is a pocket, not a
// hole) was misclassified blind_bottom / HOLE NOT FROM TOP with
// no drill layer — a through feature named as not-from-top,
// which a bottom census must never call second-side work.
//
// Fixtures are built in-test with the raw kernel (plate
// 80x60x12, x[-40,40] y[-30,30] z[0,12]) and exported to STEP,
// so the geometry under test is readable here, not in a binary
// fixture. Hostile cases: through hole/slot (not bottom), top
// pocket directly above a bottom pocket (both distinct), wide
// counterbore thru (not bottom), bottom pocket + tapered top
// pocket (one-sided suppression does not swallow the census),
// bottom pocket + material fit failure (named in the error,
// since no job/report is written), drill opening on a bottom
// pocket's ceiling (second-side drill with start depth), boss
// island inside a bottom pocket (footprint is the outer bbox,
// area is the annular floor).
//
// Run: bun test lib/pipeline/bottom_census.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import type { ShapeHandle } from "../kernel/index.ts";

const TMP = join(tmpdir(), "bottom-census-test");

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

let kernel: Kernel;
const teardown = createKernelTeardown();

beforeAll(async () => {
  kernel = await createKernel();
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

type Census = Record<string, unknown>[];
const censusOf = (man: PartManifest): Census | undefined =>
  (man as unknown as { bottom_features?: Census }).bottom_features;

async function classifyVariant(
  name: string,
  build: (raw: Kernel["raw"]) => ShapeHandle,
  opts: { material?: string } = {},
) {
  const raw = kernel.raw;
  const part = build(raw);
  const stepPath = join(TMP, `${name}.step`);
  writeFileSync(stepPath, raw.exportStep(part));
  const jobDir = join(TMP, name);
  mkdirSync(jobDir, { recursive: true });
  const result = await teardown.track(
    classifyStep(kernel, stepPath, CONFIG, jobDirFromPath(jobDir), {
      mode: "manifest",
      ...(opts.material ? { material: opts.material } : {}),
    }),
  );
  const report = readFileSync(join(jobDir, "parts", name, "report.md"), "utf8");
  return { result, man: result.parts[0]!, report };
}

const plate = (raw: Kernel["raw"]) =>
  raw.makeBoxFromCorners({ x: -40, y: -30, z: 0 }, { x: 40, y: 30, z: 12 });
const box = (
  raw: Kernel["raw"],
  x1: number, y1: number, z1: number, x2: number, y2: number, z2: number,
) => raw.makeBoxFromCorners({ x: x1, y: y1, z: z1 }, { x: x2, y: y2, z: z2 });
const cyl = (raw: Kernel["raw"], cx: number, cy: number, z: number, r: number, h: number) =>
  raw.translate(raw.makeCylinder(r, h), cx, cy, z);
const cutAll = (raw: Kernel["raw"], part: ShapeHandle, cutters: ShapeHandle[]) => {
  let p = part;
  for (const c of cutters) p = raw.getSubShapes(raw.cut(p, c), "solid")[0]!;
  return p;
};

describe("bottom census (v428bottomcensus F2a)", () => {
  test("bottom pocket: flag + report + census carry type/footprint/depth", async () => {
    const { result, man, report } = await classifyVariant("bottom_pocket", (raw) =>
      cutAll(raw, plate(raw), [box(raw, -20, -15, -1, 20, 15, 4)]),
    );
    expect(man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(man.flags).toEqual([
      "POCKET NOT FROM TOP (second-side pocket, cavity opens downward): footprint (-20.00,-15.00)..(20.00,15.00) 40.00x30.00 mm, floor Z 4.00, depth 4.00 from the bottom face — no toolpath emitted in this setup; cut as second-side work after a flip",
    ]);
    expect(censusOf(man)).toEqual([
      {
        type: "pocket",
        side: "bottom",
        footprint_mm: [-20, -15, 20, 15],
        depth_mm: 4,
        floor_z_mm: 4,
        area_mm2: 1200,
      },
    ]);
    // The census rides the job part too, and the flag the job flags.
    expect(
      (result.job.parts[0] as unknown as { bottom_features?: Census }).bottom_features,
    ).toEqual(censusOf(man));
    expect(result.job.flags).toEqual(man.flags);
    expect(report).toContain("Second-side work (bottom census, 1");
    expect(report).toContain(
      "- pocket: footprint (-20.00,-15.00)..(20.00,15.00) 40.00x30.00 mm, floor Z 4.00, depth 4.00 from the bottom face",
    );
  }, 30_000);

  test("two bottom pockets at one depth are distinguishable, not duplicate flags", async () => {
    const { man } = await classifyVariant("two_bottom_pockets", (raw) =>
      cutAll(raw, plate(raw), [
        box(raw, -35, -20, -1, -10, 0, 4),
        box(raw, 5, -5, -1, 35, 20, 4),
      ]),
    );
    expect(man.flags.length).toBe(2);
    expect(new Set(man.flags).size).toBe(2);
    expect(man.flags.join("\n")).toContain("footprint (-35.00,-20.00)..(-10.00,0.00) 25.00x20.00 mm");
    expect(man.flags.join("\n")).toContain("footprint (5.00,-5.00)..(35.00,20.00) 30.00x25.00 mm");
    expect(censusOf(man)?.map((f) => f["footprint_mm"])).toEqual(
      expect.arrayContaining([
        [-35, -20, -10, 0],
        [5, -5, 35, 20],
      ]),
    );
  }, 30_000);

  test("bottom blind drill: second-side drill with dia/centre/depth", async () => {
    const { man, report } = await classifyVariant("bottom_drill", (raw) =>
      cutAll(raw, plate(raw), [box(raw, -30, -15, -1, 0, 15, 4), cyl(raw, 25, 0, -1, 3, 6)]),
    );
    expect(man.flags).toContain(
      "HOLE NOT FROM TOP (blind_bottom): dia 6.00 at (25.00,0.00) Z 0.00..5.00, depth 5.00 from the bottom face — second-side drill, no toolpath emitted in this setup; cut as second-side work after a flip",
    );
    expect(censusOf(man)).toContainEqual({
      type: "drill",
      side: "bottom",
      footprint_mm: [22, -3, 28, 3],
      depth_mm: 5,
      floor_z_mm: 5,
      centre_mm: [25, 0],
      dia_mm: 6,
    });
    expect(report).toContain("- drill: dia 6.00 at (25.00,0.00), depth 5.00 from the bottom face");
    // No drill layer is emitted for second-side work in this setup.
    expect(man.layers.some((l) => l.operation === "drill")).toBe(false);
  }, 30_000);

  test("top pocket directly above a bottom pocket: both named distinctly", async () => {
    const { man } = await classifyVariant("top_above_bottom", (raw) =>
      cutAll(raw, plate(raw), [
        box(raw, -15, -10, 9, 15, 10, 13),
        box(raw, -20, -15, -1, 20, 15, 4),
      ]),
    );
    // The top pocket is a normal one-sided layer...
    expect(man.layers.map((l) => l.layer)).toContain("POCKET_D3.00");
    expect(man.pocket_count).toBe(1);
    // ...and the bottom pocket is census, with its own footprint.
    expect(censusOf(man)).toEqual([
      {
        type: "pocket",
        side: "bottom",
        footprint_mm: [-20, -15, 20, 15],
        depth_mm: 4,
        floor_z_mm: 4,
        area_mm2: 1200,
      },
    ]);
  }, 30_000);

  test("through hole + through slot are not bottom work (control)", async () => {
    const { result, man, report } = await classifyVariant("through_only", (raw) =>
      cutAll(raw, plate(raw), [cyl(raw, 25, 15, -1, 2.5, 14), box(raw, -30, -4, -1, -10, 4, 13)]),
    );
    expect(man.layers.map((l) => l.layer)).toEqual(
      expect.arrayContaining(["DRILL_D5.00_THRU", "THROUGH_CUT", "PROFILE_THRU"]),
    );
    expect(censusOf(man)).toBeUndefined();
    expect(
      (result.job.parts[0] as unknown as { bottom_features?: Census }).bottom_features,
    ).toBeUndefined();
    expect(man.flags.some((f) => f.includes("NOT FROM TOP"))).toBe(false);
    expect(report).not.toContain("Second-side work");
  }, 30_000);

  test("plain one-sided plate: no census key, no flags (byte-identical control)", async () => {
    const { man, report } = await classifyVariant("plain", (raw) => plate(raw));
    expect(censusOf(man)).toBeUndefined();
    expect(man.flags).toEqual([]);
    expect(report).not.toContain("Second-side work");
  }, 30_000);

  test("wide top counterbore + thru hole: drilled from pocket floor, not census", async () => {
    const { man } = await classifyVariant("top_counterbore_wide", (raw) =>
      cutAll(raw, plate(raw), [cyl(raw, 0, 0, 9, 15, 4), cyl(raw, 0, 0, -1, 3, 14)]),
    );
    // D30 counterbore is a top pocket; the D6 under it goes
    // through — it must get a drill layer from the pocket floor,
    // never a blind_bottom / second-side naming.
    expect(man.layers.map((l) => l.layer)).toEqual(
      expect.arrayContaining(["POCKET_D3.00", "DRILL_D6.00_D9.00_START3.00", "PROFILE_THRU"]),
    );
    expect(man.flags.some((f) => f.includes("HOLE NOT FROM TOP"))).toBe(false);
    expect(man.flags.join("\n")).toContain("COUNTERBORE THRU HOLE");
    expect(censusOf(man)).toBeUndefined();
  }, 30_000);

  test("drill opening on a bottom pocket ceiling: second-side drill with start depth", async () => {
    const { man } = await classifyVariant("drill_from_bottom_pocket", (raw) =>
      cutAll(raw, plate(raw), [box(raw, -20, -15, -1, 20, 15, 4), cyl(raw, 0, 0, 4, 3, 5)]),
    );
    expect(man.flags.join("\n")).toContain("second-side drill");
    expect(censusOf(man)).toContainEqual({
      type: "drill",
      side: "bottom",
      footprint_mm: [-3, -3, 3, 3],
      depth_mm: 5,
      floor_z_mm: 9,
      centre_mm: [0, 0],
      dia_mm: 6,
      start_depth_mm: 4,
    });
    expect(man.layers.some((l) => l.operation === "drill")).toBe(false);
  }, 30_000);

  test("boss island inside a bottom pocket: outer footprint, annular area, outline (F2e)", async () => {
    const { man } = await classifyVariant("bottom_pocket_boss", (raw) => {
      const frame = raw.getSubShapes(
        raw.cut(box(raw, -20, -15, -1, 20, 15, 4), box(raw, -6, -5, -1, 6, 5, 4)),
        "solid",
      )[0]!;
      return cutAll(raw, plate(raw), [frame]);
    });
    expect(censusOf(man)).toEqual([
      {
        type: "pocket",
        side: "bottom",
        footprint_mm: [-20, -15, 20, 15],
        depth_mm: 4,
        floor_z_mm: 4,
        area_mm2: 1080,
        // F2e: non-rectangular floor carries its outline
        // (outer CCW, island inner CW) for side-B clearing.
        outline_mm: {
          outer: [[20, -15], [20, 15], [-20, 15], [-20, -15]],
          inners: [[[6, 5], [6, -5], [-6, -5], [-6, 5]]],
        },
      },
    ]);
  }, 30_000);

  test("bottom pocket + tapered top pocket: census not swallowed by one-sided failure", async () => {
    const { man } = await classifyVariant("bottom_plus_tapered_top", (raw) =>
      cutAll(raw, plate(raw), [
        box(raw, -35, -15, -1, -5, 15, 4),
        raw.translate(raw.makeCone(10, 14, 5), 25, 0, 8),
      ]),
    );
    expect(man.flags.join("\n")).toContain("POST-PROCESS");
    expect(censusOf(man)?.length).toBe(1);
    expect(man.flags.join("\n")).toContain("second-side pocket");
  }, 30_000);

  test("bottom pocket + material fit failure: census named in the error", async () => {
    await expect(
      classifyVariant(
        "bottom_fit_fail",
        (raw) => cutAll(raw, plate(raw), [box(raw, -20, -15, -1, 20, 15, 4)]),
        { material: "10x10x5" },
      ),
    ).rejects.toThrow(/does not fit material[\s\S]*second-side work present/);
  }, 30_000);
});
