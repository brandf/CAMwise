// Record-count stabbing residual (recordcountexplosion
// §4.1-4.2, v426stabbingindex): distinct near-duplicate
// records defeat the identical-dedupe / centre-cell grid
// bounds, so three estimator paths still scan linearly
// per query record on base 19d97c2:
//   - finish island -> child-host attribution: every island
//     scans every child host. Mixed-side near-duplicate
//     hosts (each covering the island centre, each failing
//     containment on a different side) at 6000 islands x
//     6000 hosts price 64720.624 in ~0.9 s/call best-of-3
//     under load (linear controls: 1000 islands or 1000
//     hosts alone < 1 ms). Distinct near-duplicate islands
//     likewise (3000x3000 ~0.43 s).
//   - filled+island interval rings: every obstacle pays a
//     ternary+bisect (~280 sdf evals) per ring edge, near-
//     duplicate ledges inside clear distance included:
//     3000 distinct near-duplicate ledges price 27.607 in
//     ~3.3 s/call; identical duplicates and far ledges the
//     same shape (~4.2 s / ~3.5 s — no dedupe/prefilter on
//     this base).
//   - legit comb: 10000 tiny notches (sum orig <= perim)
//     price 4669.680 exact (6670.387 since d1880clip,
//     see pin); band construction carries a
//     horiz.includes partition (quadratic for horizontal
//     ledges) and per-notch band Math.max spread.
// Prices below are measured on base; the fix is perf-only,
// so every price pin must stand byte-identical (3 dp) and
// only the two timing bounds are RED on base. Bounds are
// process CPU ms, not wall: the fleet runs dozens of
// parallel lines (load average 40 during the census, wall
// inflated 20-45x), and CPU is the resource the index
// bounds. Each bound sits well under the base CPU time
// and several times over the indexed path's. Child/island count price stays unbounded-
// linear by decision (recordcountexplosion §4.3) — no cap.
//
// Run: bun test lib/pipeline/stabbing_index.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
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
const st = toolplanSettings(CFG);
st._part_z_top = { P01: 13, P01_P01: 9.5 };
const tool = makeEndmill(6.35, st);

type Bbox = [number, number, number, number];
function rect(est: PlanInputLayer["est"] = {}): PlanInputLayer {
  return {
    layer: "P",
    part: "P01",
    operation: "pocket",
    start_depth: 0,
    cut_depth: 5,
    est: {
      area_mm2: 10000,
      perimeter_mm: 400,
      min_width_mm: 20,
      depth_mm: 5,
      bbox_mm: [0, 0, 100, 100],
      loop_count: 1,
      shrink: 8,
      ...est,
    },
  };
}

/** n identical islands, m distinct near-duplicate non-host
 * children: each covers the island centre (45,45) and fails
 * containment on one rotating side, shifted by i*1e-4 so no
 * two boxes are identical. */
function hostForm(n: number, m: number, extra: object[] = []) {
  const islands = Array.from({ length: n }, () => ({
    perim_mm: 40,
    bbox_mm: [40, 40, 50, 50] as Bbox,
    start_mm: [50, 45] as [number, number],
    outward_mm: [1, 0] as [number, number],
  }));
  const children = Array.from({ length: m }, (_, i) => {
    const e = i * 1e-4;
    const bb: Bbox =
      i % 4 === 0 ? [40.1 + e, 30, 60, 60]
      : i % 4 === 1 ? [30, 40.1 + e, 60, 60]
      : i % 4 === 2 ? [30, 30, 49.9 - e, 60]
      : [30, 30, 60, 49.9 - e];
    return {
      bbox_mm: bb, perimeter_mm: 100, shrink: 8,
      start_mm: [bb[2], 45] as [number, number],
    };
  });
  return rect({
    island_count: n, islands,
    child_outers: [...children, ...extra] as never,
  });
}
const trueHost = {
  bbox_mm: [35, 35, 55, 55] as Bbox, perimeter_mm: 80, shrink: 8,
  start_mm: [55, 45] as [number, number],
};
const bigHost = {
  bbox_mm: [20, 20, 80, 80] as Bbox, perimeter_mm: 240, shrink: 8,
  start_mm: [80, 50] as [number, number],
};

/** Filled+island annulus with n ledges: distinct near-
 * duplicates inside clear distance of the ring edges,
 * identical duplicates, or far ledges. orig == mouth, so
 * the filled perimeter is count-invariant. */
function annLedges(n: number, mode: "neardup" | "identical" | "far") {
  const notches = Array.from({ length: n }, (_, i) => {
    const e = i * 1e-4;
    const bb: Bbox =
      mode === "identical" ? [28, 40, 32, 50]
      : mode === "far" ? [0, 0, 4, 10]
      : [28 + e, 40 + e, 32 + e, 50 + e];
    return { width_mm: 4, mouth_mm: 4, orig_mm: 4, bbox_mm: bb };
  });
  return {
    layer: "P", part: "P01_P01", operation: "pocket",
    start_depth: 0, cut_depth: 1.5,
    est: {
      area_mm2: 1587, perimeter_mm: 144.513, min_width_mm: 5.03,
      depth_mm: 1.5, bbox_mm: [26.35, 26.35, 72.35, 72.35],
      shrink: 6.431, loop_count: 1, notches, island_count: 1,
      islands: [{
        perim_mm: 112.909, bbox_mm: [31.38, 31.38, 67.32, 67.32],
        start_mm: [67.32, 49.35], outward_mm: [1, 0],
      }],
      start_mm: [72.35, 49.35], winding_ccw: true,
      child_outers: [{
        bbox_mm: [34.35, 34.35, 64.35, 64.35],
        perimeter_mm: 94.248, shrink: 6.431, start_mm: [64.35, 49.35],
      }],
    },
  } as unknown as PlanInputLayer;
}

function timed(fn: () => number): [number, number] {
  const c0 = process.cpuUsage();
  const v = fn();
  const c = process.cpuUsage(c0);
  return [v, (c.user + c.system) / 1000];
}

/** Best CPU ms over reps (price must repeat exactly).
 * A single rep flakes under fleet load — the indexed
 * 6000x6000 host scan's median is ~29 CPU ms but single
 * reps measured 102.9 / 115.3 / 119.1 ms against the
 * 100 ms bound (verifier §5) — while the base scan's
 * best rep stays several times over either bound, so
 * best-of-k keeps the RED discrimination and drops the
 * coin flip. Bound values unchanged. */
function bestTimed(fn: () => number, reps = 5): [number, number] {
  let price = NaN;
  let best = Infinity;
  for (let i = 0; i < reps; i++) {
    const [v, ms] = timed(fn);
    if (Number.isNaN(price)) price = v;
    else expect(v).toBe(price);
    best = Math.min(best, ms);
  }
  return [price, best];
}

describe("stabbing index: prices exact, near-duplicate scans bounded", () => {
  test("host attribution prices: no host / true host / smallest host", () => {
    expect(estFinish(hostForm(100, 100), tool, st)).toBeCloseTo(1104.12, 3);
    expect(estFinish(hostForm(100, 100, [trueHost]), tool, st))
      .toBeCloseTo(1108.668, 3);
    expect(estFinish(hostForm(1000, 1000), tool, st))
      .toBeCloseTo(10808.333, 3);
    expect(estFinish(hostForm(1000, 1000, [trueHost]), tool, st))
      .toBeCloseTo(10812.88, 3);
    expect(estFinish(hostForm(1000, 1000, [bigHost]), tool, st))
      .toBeCloseTo(10823.541, 3);
    // Both hosts present: the smaller true host wins the
    // attribution (price is the both-present measured form,
    // distinct from either single-host price).
    expect(estFinish(hostForm(1000, 1000, [bigHost, trueHost]), tool, st))
      .toBeCloseTo(10828.089, 3);
  });

  test("hostile descriptor values invent no host", () => {
    const isl = {
      perim_mm: 40, bbox_mm: [40, 40, 50, 50] as Bbox,
      start_mm: [50, 45] as [number, number],
      outward_mm: [1, 0] as [number, number],
    };
    const nanChild = {
      bbox_mm: [NaN, 30, 60, 60] as Bbox, perimeter_mm: 100, shrink: 8,
      start_mm: [60, 45] as [number, number],
    };
    const hugeChild = {
      bbox_mm: [-1e9, -1e9, 1e9, 1e9] as Bbox, perimeter_mm: 100,
      shrink: 8, start_mm: [60, 45] as [number, number],
    };
    expect(estFinish(rect({
      island_count: 1, islands: [isl], child_outers: [nanChild],
    }), tool, st)).toBeCloseTo(36.657, 3);
    expect(estFinish(rect({
      island_count: 1, islands: [isl], child_outers: [hugeChild],
    }), tool, st)).toBeCloseTo(36.657, 3);
    expect(estFinish(rect({
      island_count: 1,
      islands: [{ ...isl, bbox_mm: [50, 50, 40, 40] as Bbox }],
      child_outers: [trueHost],
    }), tool, st)).toBeCloseTo(35.326, 3);
  });

  test("interval obstacle prices: near-dup / identical / far ledges", () => {
    expect(estPocket(annLedges(100, "neardup"), tool, st, null, 0, 0.66))
      .toBeCloseTo(27.607, 3);
    expect(estPocket(annLedges(1000, "neardup"), tool, st, null, 0, 0.66))
      .toBeCloseTo(27.607, 3);
    expect(estPocket(annLedges(1000, "identical"), tool, st, null, 0, 0.66))
      .toBeCloseTo(27.607, 3);
    expect(estPocket(annLedges(1000, "far"), tool, st, null, 0, 0.66))
      .toBeCloseTo(27.607, 3);
  }, 120000);

  test("legit 10000-notch comb prices exact", () => {
    const n = 10000;
    const notches = Array.from({ length: n }, (_, i) => ({
      width_mm: 0.4, mouth_mm: 0.4, orig_mm: 1,
      bbox_mm: [0, i, 0.5, i + 0.4] as Bbox,
    }));
    const layer = {
      layer: "P", part: "P01", operation: "pocket",
      start_depth: 0, cut_depth: 5,
      est: {
        depth_mm: 5, loop_count: 1, shrink: 8,
        perimeter_mm: 20040, area_mm2: 200000,
        bbox_mm: [0, 0, 20, n], min_width_mm: 20, notches,
      },
    } as unknown as PlanInputLayer;
    // 6670.387 since d1880clip (2fe1ecca, bisect-proven sole
    // mover c2f889c1 -> HEAD on the consistent n=1000 form:
    // 469.684 -> 670.387 = 1000 x 0.200 per-notch fragment
    // APPROACH + 0.703 intercept/clip/starts; n=10000 delta
    // +2000.707 = 10000 x 0.200 + 0.707, chunk M). The
    // filled-entry composition was adjudicated flown-closer
    // in suite-debt chunk I; perf-only intent of this pin
    // (price exact, scan bounded) stands at the new price.
    expect(estPocket(layer, tool, st)).toBeCloseTo(6670.387, 3);
  }, 120000);

  test("RED: 6000x6000 near-duplicate host scan is bounded", () => {
    estFinish(hostForm(10, 10), tool, st); // warm
    const form = hostForm(6000, 6000);
    const [price, ms] = bestTimed(() => estFinish(form, tool, st));
    expect(price).toBeCloseTo(64720.624, 3);
    expect(ms).toBeLessThan(100);
  }, 120000);

  test("RED: 3000 near-duplicate interval obstacles are bounded", () => {
    estPocket(annLedges(10, "neardup"), tool, st, null, 0, 0.66); // warm
    const form = annLedges(3000, "neardup");
    const [price, ms] = bestTimed(() =>
      estPocket(form, tool, st, null, 0, 0.66));
    expect(price).toBeCloseTo(27.607, 3);
    expect(ms).toBeLessThan(200);
  }, 120000);
});
