// Pinch band record (v426pinchbandrecord): narrow form bands
// hide above the returned collapse/max single value.
//
// Census (battery_v426pinchbandrecord §0, first-hand on base
// 22204d8; guard values simulated from the DONE-awaiting-cohort
// collapsepinchguard/outwardmaxpinch scans, which are NOT in
// this tree): offsetLoop null-ness is non-monotone for pinched
// loops/islands. The guard scans (collapse step 0.1mm/256-probe
// cap, outward 0.05mm/512) raise the single value to the last
// DETECTED band, but hairline bands (<=0.02mm wide at 0.01mm
// census resolution, comb period ~0.02-0.08mm) hide above it:
// spike w3 guard-ret 15.847, forms in 35 hairline bands to
// 17.32; V40x30 w14dep24 guard-ret 20.967, forms at 36.0;
// spike w1 x4 (256-cap step widened) guard-ret 62.177, bands
// to 63.03. No censused missed band contains a standard tool
// offset (guard-ret already exceeds 12.7mm on the spike family;
// outward 7/72 form-after-emitted, none at a standard offset),
// so the unsafe window needs a non-standard tool/allowance
// landing inside a hairline band — but the record must not
// claim proven-null where it only sampled null.
//
// Fix shape: band-aware record — classifier emits the detected
// forming intervals above the first proven null
// (collapse_bands_mm / contour_bands_mm, only when form-after-
// null exists; legit records byte-identical), and every
// estimator skip predicate consults them: a plan offset inside
// a band forms, whatever the single value says. Bands never
// lower a price (the raised single-value bound stands; null
// gaps between bands are not proven null at scan resolution,
// so no skip is taken inside/below the band span on band
// evidence alone beyond the single value's own test).
//
// Run: bun test lib/pipeline/pinch_band_record.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { islandContourFields } from "./classify.ts";
import { offsetLoop, loopCollapseMm, loopOutwardMaxMm, loopFormBandsMm } from "../geometry/offset.ts";
import type { ClassSeg, Pt } from "../geometry/index.ts";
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
st._part_z_top = {};

type P = [number, number];
const loopOf = (pts: P[]) =>
  ({
    layer: "",
    closed: true,
    segs: pts.map((p, i) => ({
      kind: "line" as const,
      p1: { x: p[0], y: p[1] },
      p2: { x: pts[(i + 1) % pts.length]![0], y: pts[(i + 1) % pts.length]![1] },
    })),
  }) as never;
const polyOf = (pts: P[]): Pt[] => pts.map(([x, y]) => ({ x, y }));
const segsOf = (pts: P[]): ClassSeg[] =>
  pts.map((p, i) => ({
    kind: "line" as const,
    p1: { x: p[0], y: p[1] },
    p2: { x: pts[(i + 1) % pts.length]![0], y: pts[(i + 1) % pts.length]![1] },
  })) as ClassSeg[];

// 60x40 pocket + spike, base half-width w at y=40, tip (30,70).
const spike = (w: number): P[] => [
  [0, 0], [60, 0], [60, 40], [30 + w, 40], [30, 70], [30 - w, 40], [0, 40],
];
// V-notch island W x H, notch width w, depth dep from the top.
const vNotch = (W: number, H: number, w: number, dep: number): P[] => [
  [0, 0], [W, 0], [W, H], [W / 2 + w / 2, H], [W / 2, H - dep], [W / 2 - w / 2, H], [0, H],
];

describe("premise: form-after-null bands above the single value", () => {
  test("spike w1.5: collapse 1.577 yet forms at wall offsets 3.175/6.35", () => {
    const pts = spike(1.5);
    expect(loopCollapseMm(loopOf(pts), polyOf(pts))).toBeCloseTo(1.577, 2);
    expect(offsetLoop(loopOf(pts), -3.175)).not.toBeNull();
    expect(offsetLoop(loopOf(pts), -6.35)).not.toBeNull();
    expect(offsetLoop(loopOf(pts), -9.525)).toBeNull();
  });

  test("V30x20 w4dep10 island: max 3.173 yet forms at 3.675/4.7625", () => {
    const pts = vNotch(30, 20, 4, 10);
    expect(loopOutwardMaxMm(loopOf(pts), polyOf(pts))).toBeCloseTo(3.173, 2);
    expect(offsetLoop(loopOf(pts), 3.175)).toBeNull();
    expect(offsetLoop(loopOf(pts), 3.675)).not.toBeNull();
    expect(offsetLoop(loopOf(pts), 4.7625)).not.toBeNull();
    expect(offsetLoop(loopOf(pts), 5.2625)).toBeNull();
  });
});

describe("emission: collapse bands reach the hairline tail", () => {
  test("spike w3: bands past the guard return 15.847 to ~17.3", () => {
    // Census: 35 hairline bands in (15.847, 17.32]; the dense
    // tail scan must record intervals up there, not stop at
    // the coarse scan's last hit.
    const pts = spike(3);
    const bands = loopFormBandsMm(loopOf(pts), polyOf(pts), -1);
    expect(bands.length).toBeGreaterThan(0);
    expect(bands.length).toBeLessThanOrEqual(32);
    expect(Math.max(...bands.map((b) => b[1]))).toBeGreaterThan(17);
    expect(bands.some(([lo, hi]) => lo <= 16.4 && 16.4 <= hi)).toBe(true);
  }, 60000);

  test("rect inward: monotone, no bands", () => {
    const rect: P[] = [[0, 0], [60, 0], [60, 40], [0, 40]];
    expect(loopFormBandsMm(loopOf(rect), polyOf(rect), -1)).toEqual([]);
  }, 60000);
});

describe("emission: contour_bands_mm on pinched islands only", () => {
  test("V-notch island emits bands covering the forming offsets", () => {
    const pts = vNotch(30, 20, 4, 10);
    const f = islandContourFields(segsOf(pts), polyOf(pts)) as {
      contour_max_mm: number;
      contour_bands_mm?: [number, number][];
    };
    expect(f.contour_max_mm).toBeCloseTo(3.173, 3);
    expect(f.contour_bands_mm).toBeDefined();
    const bands = f.contour_bands_mm!;
    expect(bands.length).toBeGreaterThan(0);
    expect(bands.length).toBeLessThanOrEqual(32);
    // Consumer proof per tool offset: 4.7625 forms, 5.2625 does not.
    expect(bands.some(([lo, hi]) => lo <= 4.7625 && 4.7625 <= hi)).toBe(true);
    expect(bands.some(([lo, hi]) => lo <= 5.2625 && 5.2625 <= hi)).toBe(false);
    for (const [lo, hi] of bands) {
      expect(lo).toBeGreaterThan(0);
      expect(hi).toBeGreaterThanOrEqual(lo);
    }
  }, 60000);

  test("controls: rect (9999) and U-notch (monotone) emit no bands", () => {
    const rect: P[] = [[0, 0], [60, 0], [60, 40], [0, 40]];
    const rf = islandContourFields(segsOf(rect), polyOf(rect)) as Record<string, unknown>;
    expect(rf.contour_max_mm).toBe(9999);
    expect(rf.contour_bands_mm).toBeUndefined();
    const u: P[] = [[0, 0], [60, 0], [60, 40], [32, 40], [32, 20], [28, 20], [28, 40], [0, 40]];
    const uf = islandContourFields(segsOf(u), polyOf(u)) as Record<string, unknown>;
    expect(uf.contour_max_mm).toBeCloseTo(2.001, 3);
    expect(uf.contour_bands_mm).toBeUndefined();
  }, 60000);
});

function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    est,
  };
}
const BASE = { perimeter_mm: 240, depth_mm: 8, loop_count: 1 };

describe("consumer: island contour inside a band is priced", () => {
  const island = (extra: Record<string, unknown>) => ({
    perim_mm: 240,
    bbox_mm: [0, 0, 60, 40] as [number, number, number, number],
    start_mm: [60, 20] as [number, number],
    outward_mm: [1, 0] as [number, number],
    contour_factor: 5.425,
    contour_max_mm: 3.173,
    ...extra,
  });
  // EM9.525: toolR 4.7625, inside the V-notch form band, above max.
  const tool = makeEndmill(9.525, st);
  const incr = (extra: Record<string, unknown>) =>
    estFinish(pocket({ ...BASE, island_count: 1, islands: [island(extra)] }), tool, st) -
    estFinish(pocket({ ...BASE }), tool, st);

  test("band covering toolR prices the contour; absent bands vanish", () => {
    expect(incr({})).toBeCloseTo(0, 6); // stored record: as today
    expect(incr({ contour_bands_mm: [[3.6, 5.07]] })).toBeGreaterThan(1);
  });

  test("band not covering toolR still vanishes (no invented contour)", () => {
    expect(incr({ contour_bands_mm: [[5.5, 6.0]] })).toBeCloseTo(0, 6);
  });

  test("hostile bands price as absent; cross-shift reprice identical", () => {
    const hostile = [
      [Number.NaN, 5], [5, 1], [-3, -1], [0, Number.POSITIVE_INFINITY], "x", null,
    ];
    expect(incr({ contour_bands_mm: hostile })).toBeCloseTo(0, 6);
    const a = incr({ contour_bands_mm: [[3.6, 5.07]] });
    const b = incr({ contour_bands_mm: [[3.6, 5.07]] });
    expect(b).toBe(a); // state carried across runs: pure record read
  });
});

describe("consumer: collapse bands at pocket/child skip predicates", () => {
  test("multi-loop pocket: pinched loop inside band contributes tail+entry", () => {
    const rings = (bands?: [number, number][]) => [
      { perim_mm: 200, shrink: 6.283, notches: [], collapse_mm: 20 },
      {
        perim_mm: 258.033, shrink: 6.283, notches: [], collapse_mm: 1.577,
        ...(bands ? { collapse_bands_mm: bands } : {}),
      },
    ];
    const layer = (bands?: [number, number][]) =>
      pocket({
        perimeter_mm: 458.033,
        depth_mm: 8,
        loop_count: 2,
        area_mm2: 5000,
        min_width_mm: 40,
        bbox_mm: [0, 0, 120, 70],
        shrink: 12.566,
        notches: [],
        loop_rings: rings(bands),
      } as PlanInputLayer["est"]);
    const tool = makeEndmill(6.35, st); // wallOff 3.175, in the spike band
    const without = estPocket(layer(), tool, st, null, 0);
    const withBands = estPocket(layer([[1.6, 15.85]]), tool, st, null, 0);
    expect(withBands).toBeGreaterThan(without + 1);
  });

  test("finish child: collapse <= toolR but band covers toolR, priced", () => {
    const child = (bands?: [number, number][]) => ({
      bbox_mm: [0, 0, 60, 70] as [number, number, number, number],
      perimeter_mm: 258.033,
      shrink: 6.283,
      start_mm: [0, 0] as [number, number],
      collapse_mm: 1.577,
      ...(bands ? { collapse_bands_mm: bands } : {}),
    });
    const tool = makeEndmill(6.35, st);
    const price = (bands?: [number, number][]) =>
      estFinish(pocket({ ...BASE, child_outers: [child(bands)] }), tool, st);
    expect(price([[1.6, 15.85]])).toBeGreaterThan(price() + 1);
    expect(price([[9, 10]])).toBeCloseTo(price(), 6);
  });
});
