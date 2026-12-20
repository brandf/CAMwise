// v426kernelalloclean — kernel fragility: heavy allocation in
// classify between solids can delete the OCCT kernel object
// (pinchloberecord §4.5: a 20k-cell grid allocating a point
// per cell deterministically broke the kernel on the next
// solid, deleted-object in readFaces; the lean ~5k-cell
// reused-point grid fixed it — filed as record only).
//
// Census on base 22204d8 (first-hand, battery log §0):
//   * The only grid in classify is pocketInradius: bbox area
//     <= 200 mm^2 at 0.1 mm step = <= ~20k cells, but scalar
//     per cell (pointInPolygon/distToClassSegs take x,y; no
//     per-cell object). Already allocation-lean.
//   * Every other classifier measurement is O(segs) or
//     bounded-sample (islandWallGap 180 pts/circle, clip
//     scans 36-step) or <= ~22 offsetLoop bisection probes
//     (loopCollapseMm/loopOutwardMaxMm). No per-cell/per-
//     sample allocation storm between solids on base.
//   * A held kernel survives 2M point allocations + forced
//     GC between solids (100x the pinch grid); a leaked
//     sibling kernel's FinalizationRegistry does not kill it.
//   * BUT there is no kernel-liveness seam: if the raw
//     OcctKernel is deleted (dispose, or the registry
//     collecting a dropped wrapper), the next kernel call
//     throws a raw Embind deleted-object error mid-solid,
//     and classifyStep mislabels it step_unreadable. The
//     gap this slice pins: no isAlive() probe, and classify
//     does not assert liveness between solids with a named
//     error. RED on base, green with M2.
//
// Run: bun test lib/pipeline/kernel_alloc_lean.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, pocketInradius, islandWallGapMm } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { CamwiseError } from "../model/errors.ts";
import type { ResolvedConfig } from "../model/config.ts";

const REPO = new URL("../../", import.meta.url).pathname;

const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 0, hole_not_from_top: 0, no_plan: 0, pocket_not_from_top: 0,
    post_cnc_3d: 0, post_decision_needed: 0, post_drill_press: 0,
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

let kernel: Kernel;
const teardown = createKernelTeardown();
beforeAll(async () => {
  kernel = await createKernel();
}, 60000);
afterAll(() => {
  teardown.dispose(kernel);
});

describe("census pins: classifier measurement stays allocation-lean", () => {
  test("pocketInradius grid (max-size bbox, ~20k cells) value unchanged", () => {
    // L outline, 14x14 bbox = 196 mm^2 (just under the 200
    // gate): the largest grid classify ever runs.
    const poly = [
      { x: 0, y: 0 }, { x: 14, y: 0 }, { x: 14, y: 7 },
      { x: 7, y: 7 }, { x: 7, y: 14 }, { x: 0, y: 14 },
    ];
    const segs = poly.map((p, i) => ({
      kind: "line", p1: p, p2: poly[(i + 1) % poly.length]!,
    })) as never;
    expect(pocketInradius(segs, poly)).toBe(4.05);
  });

  test("islandWallGap bounded-sample value unchanged", () => {
    const outer = [
      { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
      { kind: "line", p1: { x: 20, y: 0 }, p2: { x: 20, y: 20 } },
      { kind: "line", p1: { x: 20, y: 20 }, p2: { x: 0, y: 20 } },
      { kind: "line", p1: { x: 0, y: 20 }, p2: { x: 0, y: 0 } },
    ] as never;
    const isl = [{ kind: "circle", c: { x: 10, y: 10 }, r: 2 }] as never;
    expect(islandWallGapMm(outer, isl)).toBe(8);
  });

  test("heavy allocation between solids does not kill a held kernel", async () => {
    const shape = kernel.importStep(
      readFileSync(join(REPO, "test/eight_parts.step"), "utf-8"),
    );
    const solids = kernel.getSubShapes(shape, "solid");
    expect(solids.length).toBe(8);
    // The pinch pre-M3 pattern, 5x per gap: 20k cells, a
    // point object allocated per cell, plus forced GC.
    const grid = (cells: number) => {
      let best = 0;
      const n = Math.floor(Math.sqrt(cells));
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          const p = { x: i * 0.1, y: j * 0.1 };
          const d = Math.hypot(p.x - 7, p.y - 7);
          if (d > best) best = d;
        }
      return best;
    };
    const faces: number[] = [];
    for (const s of solids) {
      faces.push(kernel.getSubShapes(s, "face").length);
      for (let r = 0; r < 5; r++) grid(20000);
      (globalThis as { Bun?: { gc?: (f: boolean) => void } }).Bun?.gc?.(true);
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(faces).toEqual([10, 4, 15, 12, 9, 4, 13, 15]);
    expect(kernel.getSubShapes(solids[7]!, "face").length).toBe(15);
  }, 60000);
});

describe("kernel liveness seam (RED on base: no isAlive, raw deleted-object)", () => {
  test("isAlive reports true alive, false after dispose", async () => {
    const k = await createKernel();
    expect(typeof (k as { isAlive?: unknown }).isAlive).toBe("function");
    expect(k.isAlive()).toBe(true);
    k.raw.makeBox(10, 10, 10);
    expect(k.isAlive()).toBe(true);
    k[Symbol.dispose]();
    expect(k.isAlive()).toBe(false);
    // Idempotent: a second probe on a dead kernel stays false,
    // never throws the raw deleted-object error.
    expect(k.isAlive()).toBe(false);
  }, 60000);

  test("hostile: classifyStep on a disposed kernel is a named internal_error, not step_unreadable", async () => {
    const k = await createKernel();
    k[Symbol.dispose]();
    const dir = jobDirFromPath(join(REPO, "test/kernel-alloc-lean-nonexistent"));
    let err: unknown = null;
    try {
      await classifyStep(k, join(REPO, "test/container.step"), CONFIG, dir, {
        mode: "check",
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CamwiseError);
    expect((err as CamwiseError).errorName).toBe("internal_error");
    expect((err as Error).message).toContain("kernel");
    expect((err as Error).message).not.toContain("STEP import failed");
  }, 60000);
});

describe("cross-shift: same kernel, second classify byte-identical", () => {
  test("container (2 solids) classified twice on one kernel, identical layers", async () => {
    const dir = jobDirFromPath(join(REPO, "test/kernel-alloc-lean-nonexistent"));
    const a = await teardown.track(classifyStep(kernel, join(REPO, "test/container.step"), CONFIG, dir, {
      mode: "check",
    }));
    // Allocation storm between runs (state carried across runs).
    let s = 0;
    for (let i = 0; i < 200000; i++) {
      const p = { x: i, y: i * 2 };
      s += p.x + p.y;
    }
    expect(s).toBeGreaterThan(0);
    (globalThis as { Bun?: { gc?: (f: boolean) => void } }).Bun?.gc?.(true);
    const b = await teardown.track(classifyStep(kernel, join(REPO, "test/container.step"), CONFIG, dir, {
      mode: "check",
    }));
    expect(b.parts.length).toBe(a.parts.length);
    expect(JSON.stringify(b.parts.map((p) => p.layers))).toBe(
      JSON.stringify(a.parts.map((p) => p.layers)),
    );
    expect(JSON.stringify(b.job.layers)).toBe(JSON.stringify(a.job.layers));
  }, 120000);
});
