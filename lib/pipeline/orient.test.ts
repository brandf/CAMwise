// V4.5 orientation-search parity test: the TS search reproduces
// Python's orient_search.py on the parity-suite fixtures — same
// orientation picked, same scores, same pruned/ranked reasons —
// and analyzeOrientation reproduces Python's auto_orient.py
// analyze_orientation, and classifyStep's autoOrient wiring
// orients / flags the first solid the way --auto-orient does.
//
// Reference values are Python's own outputs, captured
// 2026-11-27: analyze_orientation on the fixture solids, and
// the orientation_search entries in
// docs-v4/parity/multipart-ref/container/manifest.json (the
// multi_part.py reference run, mode full, no config/material).
// The full five-fixture multipart diff lives in
// docs-v4/parity/run-multipart-parity.ts; this test carries
// the search proof inside `bun test` for the container (the
// fixture whose search actually rotates a part: P02's best is
// -Z, and +Z is pruned by nothing but scored 30.82).
//
// Run: bun test lib/pipeline/orient.test.ts (~20 s; the search
// runs 6 oracle classifications per part, kernel init dominates
// the analyze half).
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel, type ShapeHandle } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import {
  analyzeOrientation,
  searchOrientations,
  toOrientationSearchResult,
  type SearchOracle,
} from "./orient.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import type { OrientationScore } from "../model/job.ts";
import { solidBoundingBox } from "../geometry/bbox.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = join(tmpdir(), "orient-test");

// The multipart parity runner's config (Python DEFAULTS:
// spindle 20000, standard endmill sizes, real penalties,
// tie 0.5 min): the container reference was generated with
// multi_part.py --auto and no config/material.
const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 25.0,
    hole_not_from_top: 0.5,
    no_plan: 60.0,
    pocket_not_from_top: 5.0,
    post_cnc_3d: 30.0,
    post_decision_needed: 5.0,
    post_drill_press: 3.0,
    post_hand_router: 3.0,
    post_router_table: 2.0,
  },
  orientation_tie_minutes: 0.5,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null,
    finish_allowance_mm: 0.5,
    finish_corners: true,
    max_corner_radius_mm: null,
    max_plans: 3,
    plunge_mm_s: null,
    spindle_rpm: 20000,
    standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
    standard_endmills_mm: [1.0, 0.8, 0.5],
    stepdown_mm: 3.0,
    stepover_pct: 40,
    tool_change_seconds: 120,
    tabs: { enabled: true, count: 4, length_mm: 5.0, thickness_mm: 1.0 },
    max_endmill_ratio: 1 / 6,
    max_endmill_floor_mm: 6.35,
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

let kernel: Kernel;
// Leg-timeout-safe teardown (v426dispose16suites): a
// timed-out leg keeps a live kernel until it settles;
// normal teardown still disposes synchronously.
const teardown = createKernelTeardown();

// Explicit 60_000 hook timeout (v426hooktimeoutcensus):
// createKernel first call 7.8-8.0 s under parallel load vs
// bun's 5 s default; record in kernel_hook_timeout_pin.test.ts.
beforeAll(async () => {
  kernel = await createKernel();
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

/** Solids of a STEP, sorted by bbox min rounded 0.1 mm — the
 * multipart's deterministic order (multi_part.py). */
function sortedSolids(stepPath: string): ShapeHandle[] {
  const data = readFileSync(stepPath);
  const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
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
      if (ka[i]! !== kb[i]!) return ka[i]! - kb[i]!;
    }
    return 0;
  });
}

/** The pipeline oracle: classifyStep in mode manifest, with
 * the run's min-tool / only and max-drill 20.0 baked in
 * (orient_search.py's subprocess shape, preserved). */
const oracle: SearchOracle = async (oracleStepPath, dir) => {
  const res = await classifyStep(kernel, oracleStepPath, CONFIG, dir, {
    mode: "manifest",
    minTool: 0,
    maxDrill: 20.0,
    only: "",
  });
  return res.parts[0]!;
};

describe("analyzeOrientation vs Python analyze_orientation", () => {
  // Values from auto_orient.analyze_orientation, 2026-11-27.
  const cases: {
    step: string;
    idx: number;
    axis: "X" | "Y" | "Z";
    share: number;
    dominant: boolean;
    flip: boolean;
    ambiguous: boolean;
    scores: Record<string, number>;
    up: number;
    down: number;
  }[] = [
    {
      step: "test/container.step",
      idx: 0,
      axis: "Z",
      share: 1.0,
      dominant: true,
      flip: false,
      ambiguous: false,
      scores: { X: 0.0, Y: 0.0, Z: 21802.7 },
      up: 2827.4,
      down: 0.0,
    },
    {
      step: "test/container.step",
      idx: 1,
      axis: "Z",
      share: 1.0,
      dominant: true,
      flip: true,
      ambiguous: false,
      scores: { X: 0.0, Y: 0.0, Z: 19792.0 },
      up: 0.0,
      down: 2827.4,
    },
    {
      step: "test/machined.step",
      idx: 0,
      axis: "Z",
      share: 0.744,
      dominant: true,
      flip: false,
      ambiguous: false,
      scores: { X: 2676.0, Y: 4370.0, Z: 20472.6 },
      up: 3192.9,
      down: 19.6,
    },
    {
      step: "test/real_container.step",
      idx: 1,
      axis: "Z",
      share: 1.0,
      dominant: true,
      flip: true,
      ambiguous: false,
      scores: { X: 0.0, Y: 0.0, Z: 3445.9 },
      up: 0.0,
      down: 1049.7,
    },
    {
      step: "test/eight_parts.step",
      idx: 6,
      axis: "X",
      share: 0.491,
      dominant: false,
      flip: false,
      ambiguous: true,
      scores: { X: 1349.2, Y: 840.0, Z: 560.0 },
      up: 0.0,
      down: 0.0,
    },
  ];
  for (const c of cases) {
    test(`${c.step} solid ${c.idx + 1}: axis ${c.axis}, flip ${c.flip}, ambiguous ${c.ambiguous}`, async () => {
      const solid = sortedSolids(join(REPO, c.step))[c.idx]!;
      const a = await teardown.track(analyzeOrientation(kernel, solid));
      expect(a.axis).toBe(c.axis);
      expect(a.axis_share).toBe(c.share);
      expect(a.dominant).toBe(c.dominant);
      expect(a.flip).toBe(c.flip);
      expect(a.ambiguous).toBe(c.ambiguous);
      // Area sums to one rounding unit (0.1): the two kernels'
      // surface-area integration differs by ~0.006 mm2 on the
      // real_container P02 sculpted face (1.7e-6 relative), which
      // flips the 1dp rounding of a value on the boundary
      // (3445.9 vs 3446.0). The decision is identical.
      for (const k of ["X", "Y", "Z"] as const) {
        expect(Math.abs(a.axis_scores[k]! - c.scores[k]!)).toBeLessThanOrEqual(0.1);
      }
      expect(a.up_area_mm2).toBe(c.up);
      expect(a.down_area_mm2).toBe(c.down);
    }, 60_000);
  }
});

describe("searchOrientations on container (Python reference)", () => {
  // Ranked entries from the multipart reference manifest
  // (docs-v4/parity/multipart-ref/container/manifest.json).
  // RE-PIN (v424orientdet M2, 2026-12-07): the four cut_minutes
  // values below moved on the merged tree since the Nov 27
  // capture (P01 +Z 4.73 -> 4.65, -Z 3.77 -> 3.74; P02 -Z 1.48
  // -> 1.49, +Z 0.82 -> 0.81) — estimator landings since then
  // (V4.16/V4.24 ports, P02 over-price) moved the toolplan cut
  // times by seconds; orientations, layers, flags, and posts
  // are unchanged, and the P01 +Z 4.65 is corroborated by the
  // CLI --auto --config container run (Plan A 437.4).
  // RE-PIN (v426tabbedbottom, measured fresh): tabbed-bottom
  // verticals (tabs thickness 1 here) P01 +Z 4.65 -> 4.68,
  // -Z 3.74 -> 3.78; P02 -Z 1.49 -> 1.51, +Z 0.81 -> 0.82.
  // RE-PIN (v428orientpindrift, decomposed in
  // orient_pin_drift.test.ts): v428adaptivedefault set
  // P01 +Z 4.76 / P02 -Z 1.57 (adaptive default ON from
  // 4.68/1.51); v428chipthinning then divided the
  // adaptive morph pocket price by the chip-thinning
  // feed factor x1.0206 (40% stepover engagement) —
  // P01 pocket 54.6 -> 53.5 s, total 285.9 -> 284.8 s
  // (4.76 -> 4.75); P02 pocket 40.5 -> 39.7 s, total
  // 94.3 -> 93.4 s (1.57 -> 1.56); every other ranked
  // entry unchanged. adaptive_feed_up_max: 1 restores
  // 4.76/1.57 exact, so the move is the intended ADc
  // estimator pricing, not a rounding/regression drift.
  const expected: Record<
    string,
    { best: string; bestScore: number; ranked: OrientationScore[] }
  > = {
    P01: {
      best: "+Z",
      bestScore: 4.75, // v428chipthinning feed-up (see re-pin note)
      ranked: [
        { orientation: "+Z", score: 4.75, layers: 3, flags: 0, cut_minutes: 4.75, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: {} },
        { orientation: "-Z", score: 33.78, layers: 2, flags: 1, cut_minutes: 3.78, holes_not_from_top: 0, pockets_not_from_top: 1, flip: true, post: {} },
        { orientation: "+X", score: 110.0, layers: 0, flags: 11, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 10 } },
        { orientation: "-X", score: 110.0, layers: 0, flags: 11, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 10 } },
        { orientation: "+Y", score: 110.0, layers: 0, flags: 11, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 10 } },
        { orientation: "-Y", score: 110.0, layers: 0, flags: 11, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 10 } },
      ],
    },
    P02: {
      best: "-Z",
      bestScore: 1.56, // v428chipthinning feed-up (see re-pin note)
      ranked: [
        { orientation: "-Z", score: 1.56, layers: 2, flags: 0, cut_minutes: 1.56, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: {} },
        { orientation: "+Z", score: 30.82, layers: 1, flags: 1, cut_minutes: 0.82, holes_not_from_top: 0, pockets_not_from_top: 1, flip: true, post: {} },
        { orientation: "+X", score: 70.0, layers: 0, flags: 3, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 2 } },
        { orientation: "-X", score: 70.0, layers: 0, flags: 3, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 2 } },
        { orientation: "+Y", score: 70.0, layers: 0, flags: 3, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 2 } },
        { orientation: "-Y", score: 70.0, layers: 0, flags: 3, cut_minutes: 0.0, holes_not_from_top: 0, pockets_not_from_top: 0, flip: false, post: { decision_needed: 2 } },
      ],
    },
  };
  for (const [name, exp] of Object.entries(expected)) {
    test(`container ${name}: best ${exp.best} at ${exp.bestScore}`, async () => {
      const idx = name === "P01" ? 0 : 1;
      const solid = sortedSolids(join(REPO, "test/container.step"))[idx]!;
      const res = await teardown.track(searchOrientations(kernel, solid, { config: CONFIG, material: null, oracle }));
      expect(res.error).toBeNull();
      const job = toOrientationSearchResult(res);
      expect(job.best).toBe(exp.best);
      expect(job.best_score).toBe(exp.bestScore);
      expect(job.pruned).toEqual([]);
      expect(job.ranked).toEqual(exp.ranked);
      // The best solid is owned by the caller; release it.
      if (res.bestSolid !== null && res.best?.orientation !== "+Z") {
        kernel.release(res.bestSolid);
      }
    }, 60_000);
  }
});

describe("searchOrientations determinism (v424orientdet)", () => {
  // The range-vs-brute-force slice's five-job proof ran the same
  // invocation twice and got different container totals (603.7 vs
  // 437.4 s), which looked like a load-sensitive orientation
  // search. First-hand re-measurement showed the delta is an
  // invocation difference, not nondeterminism: --auto WITHOUT
  // --config reproduces the run-1 triple exactly (container
  // 603.7, real_container 840.3, machined 738.5), because the
  // run's effective config is code defaults + the --config file
  // (home preferences.json supplies only the Z-zero fallback) —
  // and the search still picks +Z in both variants. This test
  // pins the search itself: two identical searches of the same
  // solid must agree exactly, so a future nondeterminism is
  // caught here instead of surfacing as a five-job total that
  // moves between runs.
  // This test asserts repeatability only — not the reference
  // scores, which the neighbouring Python-reference test pins
  // (and which moved on the merged tree; see M2's re-pin).
  // Two identical searches of the same solid must agree
  // exactly, best orientation and every ranked entry.
  for (const [name, idx] of [["P01", 0], ["P02", 1]] as const) {
    test(`container ${name}: two identical searches agree exactly`, async () => {
      const run = async () => {
        const solid = sortedSolids(join(REPO, "test/container.step"))[idx]!;
        const res = await teardown.track(searchOrientations(kernel, solid, { config: CONFIG, material: null, oracle }));
        expect(res.error).toBeNull();
        const job = toOrientationSearchResult(res);
        if (res.bestSolid !== null && res.best?.orientation !== "+Z") {
          kernel.release(res.bestSolid);
        }
        return job;
      };
      const first = await run();
      const second = await run();
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    }, 60000);
  }
});

describe("searchOrientations grain alignment (V4.21b)", () => {
  // eight_parts solid 1 (P01): a 50 x 40 x 8 mm plate — the long
  // edges run along X as modelled, so +Z/-Z/+Y/-Y run them along
  // the sheet X and +X/-X along the sheet Y. Base (no grain):
  // +Z best at 0.70. The grain term (scoreManifest, 0.15
  // equivalent minutes per mm of long-edge length, credited when
  // the long axis runs with the grain, charged when cross-grain)
  // must flip the winner under grain "y": +X (base 12.72, long
  // axis Y, grain -6.00) beats +Z (base 0.70, long axis X, grain
  // +7.50) at 6.72 vs 8.20 — and must NOT flip it under grain
  // "x", where +Z is credited -7.50 and stays best at -6.80.
  // The no-grain run carries no grain term anywhere (no
  // grain_minutes key in the ranked list).
  //
  // No-grain ranked list measured on the base tree
  // (w_solid1.ts, the search's own invocation); the grain lists
  // are the base list + the hand-computed term (0.15 x long
  // length: +Z/-Z/+Y/-Y long 50 mm, +X/-X long 40 mm), re-pinned
  // from the M2 run if the measurement differs.
  //
  // DRIFT ADJUDICATION (v424orientdrift M1, 2026-12-08): these
  // pins are stale, the scorer is correct. The pins were measured
  // on grain-b's original pre-corpus-b2 base (92a8a8c passes 3/3);
  // the rebased grain-b M2 (148a91e) already receives +Z cut 0.70.
  // Corpus-b2's silhouette_outer_wire fuse (d557b8f) moved the
  // profile loop's start_mm (25,-20) -> (-25,20), so priced travel
  // went 26.5 -> 62.4 mm / 0.3 -> 1.0 s and the +Z plan total
  // 41.4 -> 42.1 s (cut_minutes pyRound(42.1/60, 2) = 0.70, not a
  // rounding boundary; grain term exact at -7.50/+7.50). B2 already
  // re-pinned the totals it moved (T19/T24); this describe, landed
  // after b2 from a parallel line, was never re-pinned. RE-PIN
  // (v424orientdrift M2, 2026-12-08): +Z 0.69 -> 0.70, grain-x
  // best -6.81 -> -6.80, grain-y +Z 8.19 -> 8.20, each from the
  // search's own invocation on this tree (raw +Z/-Z plan total
  // 42.1 s both); every other ranked entry unchanged, winners
  // unchanged.
  const solid1 = () => sortedSolids(join(REPO, "test/eight_parts.step"))[0]!;
  const grainCfg = (g: "x" | "y" | null): ResolvedConfig => ({ ...CONFIG, grain_direction: g });
  const run = async (g: "x" | "y" | null) => {
    const res = await teardown.track(searchOrientations(kernel, solid1(), {
      config: grainCfg(g),
      material: null,
      oracle,
    }));
    expect(res.error).toBeNull();
    const job = toOrientationSearchResult(res);
    if (res.bestSolid !== null && res.best?.orientation !== "+Z") {
      kernel.release(res.bestSolid);
    }
    return job;
  };
  const noGrainRanked = [
    { orientation: "+Z", flip: false, cut_minutes: 0.72, score: 0.72, flags: 0, layers: 2, holes_not_from_top: 0, pockets_not_from_top: 0, post: {} },
    { orientation: "-Z", flip: false, cut_minutes: 0.72, score: 0.72, flags: 0, layers: 2, holes_not_from_top: 0, pockets_not_from_top: 0, post: {} },
    { orientation: "+Y", flip: false, cut_minutes: 2.12, score: 10.12, flags: 3, layers: 2, holes_not_from_top: 0, pockets_not_from_top: 0, post: { decision_needed: 1, hand_router: 1 } },
    { orientation: "+X", flip: false, cut_minutes: 2.73, score: 12.73, flags: 3, layers: 2, holes_not_from_top: 0, pockets_not_from_top: 0, post: { decision_needed: 2 } },
    { orientation: "-Y", flip: true, cut_minutes: 1.73, score: 41.73, flags: 4, layers: 1, holes_not_from_top: 0, pockets_not_from_top: 1, post: { decision_needed: 2 } },
    { orientation: "-X", flip: true, cut_minutes: 2.23, score: 42.23, flags: 4, layers: 1, holes_not_from_top: 0, pockets_not_from_top: 1, post: { decision_needed: 2 } },
  ];

  test("grain y: the grain-aligned +X orientation wins, term in the decomposition", async () => {
    const job = await run("y");
    expect(job.best).toBe("+X");
    expect(job.best_score).toBe(6.73);
    expect(job.pruned).toEqual([]);
    expect(job.ranked).toEqual([
      { orientation: "+X", flip: false, cut_minutes: 2.73, score: 6.73, flags: 3, layers: 2, holes_not_from_top: 0, pockets_not_from_top: 0, post: { decision_needed: 2 }, grain_minutes: -6 },
      { orientation: "+Z", flip: false, cut_minutes: 0.72, score: 8.22, flags: 0, layers: 2, holes_not_from_top: 0, pockets_not_from_top: 0, post: {}, grain_minutes: 7.5 },
      { orientation: "-Z", flip: false, cut_minutes: 0.72, score: 8.22, flags: 0, layers: 2, holes_not_from_top: 0, pockets_not_from_top: 0, post: {}, grain_minutes: 7.5 },
      { orientation: "+Y", flip: false, cut_minutes: 2.12, score: 17.62, flags: 3, layers: 2, holes_not_from_top: 0, pockets_not_from_top: 0, post: { decision_needed: 1, hand_router: 1 }, grain_minutes: 7.5 },
      { orientation: "-X", flip: true, cut_minutes: 2.23, score: 36.23, flags: 4, layers: 1, holes_not_from_top: 0, pockets_not_from_top: 1, post: { decision_needed: 2 }, grain_minutes: -6 },
      { orientation: "-Y", flip: true, cut_minutes: 1.73, score: 49.23, flags: 4, layers: 1, holes_not_from_top: 0, pockets_not_from_top: 1, post: { decision_needed: 2 }, grain_minutes: 7.5 },
    ]);
  }, 60000);

  test("grain x: +Z stays best, credited for running with the grain", async () => {
    const job = await run("x");
    expect(job.best).toBe("+Z");
    expect(job.best_score).toBe(-6.78);
    expect(job.pruned).toEqual([]);
    expect(job.ranked).toEqual([
      { orientation: "+Z", flip: false, cut_minutes: 0.72, score: -6.78, flags: 0, layers: 2, holes_not_from_top: 0, pockets_not_from_top: 0, post: {}, grain_minutes: -7.5 },
      { orientation: "-Z", flip: false, cut_minutes: 0.72, score: -6.78, flags: 0, layers: 2, holes_not_from_top: 0, pockets_not_from_top: 0, post: {}, grain_minutes: -7.5 },
      { orientation: "+Y", flip: false, cut_minutes: 2.12, score: 2.62, flags: 3, layers: 2, holes_not_from_top: 0, pockets_not_from_top: 0, post: { decision_needed: 1, hand_router: 1 }, grain_minutes: -7.5 },
      { orientation: "+X", flip: false, cut_minutes: 2.73, score: 18.73, flags: 3, layers: 2, holes_not_from_top: 0, pockets_not_from_top: 0, post: { decision_needed: 2 }, grain_minutes: 6 },
      { orientation: "-Y", flip: true, cut_minutes: 1.73, score: 34.23, flags: 4, layers: 1, holes_not_from_top: 0, pockets_not_from_top: 1, post: { decision_needed: 2 }, grain_minutes: -7.5 },
      { orientation: "-X", flip: true, cut_minutes: 2.23, score: 48.23, flags: 4, layers: 1, holes_not_from_top: 0, pockets_not_from_top: 1, post: { decision_needed: 2 }, grain_minutes: 6 },
    ]);
  }, 60000);

  test("no grain: identical to the pre-(b) result, no grain term anywhere", async () => {
    const job = await run(null);
    expect(job.best).toBe("+Z");
    expect(job.best_score).toBe(0.72);
    expect(job.pruned).toEqual([]);
    expect(job.ranked).toEqual(noGrainRanked);
  }, 60000);
});

describe("classifyStep autoOrient", () => {
  test("container P02 alone: flip removes the pocket-not-from-top flag", async () => {
    const step = join(REPO, "test/container-p02.step");
    const plain = await teardown.track(classifyStep(kernel, step, CONFIG, jobDirFromPath(join(TMP, "p02-plain")), {
      mode: "manifest",
    }));
    expect(plain.parts[0]!.layers.length).toBe(1);
    expect(plain.parts[0]!.flags).toEqual([
      "POCKET NOT FROM TOP (second-side pocket, cavity opens downward): footprint (-30.00,-30.00)..(30.00,30.00) 60.00x60.00 mm, floor Z 17.00, depth 5.00 from the bottom face — no toolpath emitted in this setup; cut as second-side work after a flip",
    ]);
    const oriented = await teardown.track(classifyStep(kernel, step, CONFIG, jobDirFromPath(join(TMP, "p02-auto")), {
      mode: "manifest",
      autoOrient: true,
    }));
    expect(oriented.parts[0]!.layers.length).toBe(2);
    expect(oriented.parts[0]!.flags).toEqual([]);
  }, 60_000);

  test("eight_parts P07 alone: ambiguous seeds the AUTO-ORIENT flag first", async () => {
    const step = join(REPO, "test/eight-parts-p07.step");
    const res = await teardown.track(classifyStep(kernel, step, CONFIG, jobDirFromPath(join(TMP, "p07-auto")), {
      mode: "manifest",
      autoOrient: true,
    }));
    expect(res.parts[0]!.flags[0]).toBe(
      "AUTO-ORIENT AMBIGUOUS — classified as-is (GUESS — no orientation choice recorded), check orientation: no dominant prismatic axis (best X 49% of face area) — part is not clearly 2.5D along one axis; answer with --orient-choice +X | -X | +Y | -Y | +Z | -Z | as-is",
    );
  }, 60_000);

  test("container as-is: solids[0] needs no flip, so autoOrient is a no-op", async () => {
    const step = join(REPO, "test/container.step");
    const plain = await teardown.track(classifyStep(kernel, step, CONFIG, jobDirFromPath(join(TMP, "c-plain")), {
      mode: "manifest",
    }));
    const oriented = await teardown.track(classifyStep(kernel, step, CONFIG, jobDirFromPath(join(TMP, "c-auto")), {
      mode: "manifest",
      autoOrient: true,
    }));
    expect(oriented.parts.map((p: PartManifest) => p.layers.length)).toEqual(
      plain.parts.map((p: PartManifest) => p.layers.length),
    );
    expect(oriented.parts.map((p: PartManifest) => p.flags)).toEqual(
      plain.parts.map((p: PartManifest) => p.flags),
    );
  }, 60_000);
});
