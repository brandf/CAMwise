// v426outline3dpexact — outline_segs / loop_outlines /
// clip_outline 3 dp exactness census (base 417b9f68).
// Anchors/descriptors/finish/notch/surface-bbox are exact;
// the outline records were the remaining 3 dp geometry:
// outlineSegRecords rounded every coordinate/radius/angle
// to 3 dp at emission and translateOutlineSegs re-rounded
// coordinates at layout. Census (tmp-scratch
// v426outline3dpexact/census.ts, first-hand on base):
//   clip_outline layout: translateIslands shifted the
//     island bbox/start but spread clip_outline raw in
//     local frame — the consumer's bbox-agreement check
//     (0.02) then rejects it and the disc model prices:
//     slit island 129.452 s unplaced -> 85.561 s after
//     layout shift (100,50), -43.891 s; a hand-shifted
//     clip restores 129.452. Any layout shift > 0.02 mm
//     loses the outline form on every placed plan.
//   loop_outlines neck boundary: dumbbell neck 6.3492
//     (y0 6.8254 / y1 13.1746) at EM6.35 wallOff 3.175
//     splits into two lobes flown; the 3 dp record's neck
//     is exactly 6.350 and prices the bare even-split
//     form: exact record 38.567 s vs 3 dp record 26.825 s
//     (-11.742 s). Neck 6.340 / 6.360 / 2.0 records price
//     identical exact vs 3 dp (no boundary crossed).
//   outline_segs cap: neighbour edge at the zero-cap
//     (56.3496/56.3504), cap-3.65 (59.9996/60.0004) and
//     full-ramp (65.8746/65.8754) boundaries and an arc
//     neighbour (centre/radius sub-3dp) price identical
//     exact vs 3 dp at plan rounding — the cap is
//     continuous in the outline, delta <= ~0.001 mm.
//     Exact emission is generator parity (priced cap =
//     flown cap), not a price move.
//   Stored five bench jobs carry 0 outline_segs /
//     loop_outlines / clip_outline records; merge folds
//     concatenate raw; fixFacingLayers does not copy
//     outline_segs; validate_job and the generator read
//     none of the three (generator flies exact DXF loops,
//     capLeadIn shared). Old 3 dp records are the record:
//     consumers unchanged, they price exactly as before —
//     including a pre-fix stored clip_outline in local
//     frame beside a sheet-frame bbox (disc fallback).
// Fix: exact emission (outlineSegRecords), exact layout
// translation (translateOutlineSegs unrounded), and
// translateIslands shifts clip_outline with its island
// (hostile clip drops the key, disc fallback — mirroring
// the wall_gap_face drop).
//
// Run: bun test lib/pipeline/outline_3dp_exact.test.ts
import { describe, test, expect } from "bun:test";
import { mergeLayerEstimate, outlineSegRecords } from "./classify.ts";
import { translateOutlineSegs } from "./stages.ts";
import { translateIslands } from "./nested_bbox.ts";
import {
  estPocket,
  estProfile,
  makeEndmill,
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { LayerEstimate, OutlineSegRecord } from "../model/index.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25],
  standard_endmills_mm: [1],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};

describe("outline record emission/translation exactness", () => {
  test("emission: sub-3dp coordinates/radii/angles stand exact", () => {
    const records = outlineSegRecords([
      { kind: "line", p1: { x: 0.00049, y: -0.00049 }, p2: { x: 50.123456, y: 0 } },
      { kind: "arc", c: { x: 50.00049, y: 20 }, r: 20.00049, a0: -90.00049, a1: 90.00049 },
      { kind: "circle", c: { x: 10.00049, y: 10 }, r: 5.00049 },
      { kind: "poly", pts: [{ x: 0.00049, y: 0 }, { x: 1.00049, y: 2 }, { x: 3, y: 2.00049 }] },
    ] as never);
    expect(records).toEqual([
      ["L", 0.00049, -0.00049, 50.123456, 0],
      ["A", 50.00049, 20, 20.00049, -90.00049, 90.00049],
      ["C", 10.00049, 10, 5.00049],
      ["P", 0.00049, 0, 1.00049, 2, 3, 2.00049],
    ]);
    // Legit 3dp-grid geometry is byte-identical to the old form.
    expect(
      outlineSegRecords([
        { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 50.125, y: 0 } },
      ] as never),
    ).toEqual([["L", 0, 0, 50.125, 0]]);
  });

  test("layout translate: unrounded shift, radii/angles stand, old 3dp record shifts exact", () => {
    expect(
      translateOutlineSegs(
        [[
          ["L", 0.00049, 0, 50, 0],
          ["A", 50, 20, 20.00049, -90.00049, 90],
          ["C", 10, 10, 5],
          ["P", 0.00049, 0, 1, 2],
        ]],
        100.00049,
        -5.00049,
      ),
    ).toEqual([[
      ["L", 100.00098, -5.00049, 150.00049, -5.00049],
      ["A", 150.00049, 14.99951, 20.00049, -90.00049, 90],
      ["C", 110.00049, 4.99951, 5],
      ["P", 100.00098, -5.00049, 101.00049, -3.00049],
    ]]);
    // A stored 3 dp record shifts by the same exact dx/dy —
    // the record is the record, only the shift is exact.
    expect(translateOutlineSegs([[["L", 0, 0, 50, 0]]], 100.00049, -5.00049)).toEqual([
      [["L", 100.00049, -5.00049, 150.00049, -5.00049]],
    ]);
    // Legit nice shift byte-identical to the old form.
    expect(translateOutlineSegs([[["L", 0, 0, 50, 0]]], 100.25, -5.5)).toEqual([
      [["L", 100.25, -5.5, 150.25, -5.5]],
    ]);
  });

  test("merge fold concatenates exact records byte-identical", () => {
    const exact: OutlineSegRecord[][] = [[["L", 0.00049, 0, 50.123456, 0]]];
    const e0 = { outline_segs: exact, loop_count: 1, loop_outlines: [exact[0]!] } as LayerEstimate;
    mergeLayerEstimate(e0, {
      outline_segs: [[["C", 10.00049, 10, 5.00049]]],
      loop_count: 1,
      loop_outlines: [null],
    } as LayerEstimate);
    expect(e0.outline_segs).toEqual([exact[0], [["C", 10.00049, 10, 5.00049]]]);
    expect(e0.loop_outlines).toEqual([exact[0], null]);
  });
});

// --- clip_outline layout (the -43.891 s seam) ---
const slitPts: [number, number][] = [
  [30, 42], [70, 42], [70, 48], [45, 48],
  [45, 52], [70, 52], [70, 58], [30, 58],
];
const outline = (pts: [number, number][]) =>
  pts.map(([a, b], i) => {
    const [c, d] = pts[(i + 1) % pts.length]!;
    return ["L", a, b, c, d] as const;
  });
function pocketLayer(isl: Record<string, unknown>, dx = 0, dy = 0): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: Math.PI * 2500 - 540,
      perimeter_mm: 2 * Math.PI * 50,
      min_width_mm: 100,
      depth_mm: 3,
      corner_angles_deg: [],
      bbox_mm: [dx, dy, 100 + dx, 100 + dy],
      shrink: 2 * Math.PI,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [isl],
      start_mm: [100 + dx, 50 + dy],
      winding_ccw: true,
    },
  } as unknown as PlanInputLayer;
}
const slitRec = (extra: Record<string, unknown> = {}) => ({
  perim_mm: 162,
  bbox_mm: [30, 42, 70, 58],
  start_mm: [30, 42],
  outward_mm: [-0.707, -0.707],
  contour_max_mm: 2.0,
  ...extra,
});
const estP = (isl: Record<string, unknown>, dx = 0, dy = 0) =>
  estPocket(pocketLayer(isl, dx, dy), makeEndmill(6.35, st), st, null, 0);
const CLIP_PRICE = 129.45157039454406;
const DISC_PRICE = 85.56062954255825;

describe("clip_outline layout translation", () => {
  test("placed plan prices the outline form, not the disc fallback", () => {
    const withClip = slitRec({ clip_outline: outline(slitPts) });
    expect(estP(withClip)).toBeCloseTo(CLIP_PRICE, 9);
    expect(estP(slitRec())).toBeCloseTo(DISC_PRICE, 9);
    const moved = translateIslands([withClip] as never, 100, 50)[0] as unknown as Record<string, unknown>;
    expect(moved.bbox_mm).toEqual([130, 92, 170, 108]);
    expect(moved.clip_outline).toEqual(
      outline(slitPts.map(([x, y]) => [x + 100, y + 50] as [number, number])),
    );
    expect(estP(moved, 100, 50)).toBeCloseTo(CLIP_PRICE, 9);
  });

  test("cross-shift: shift forth/back restores the record; interleaved disc pricing byte-identical", () => {
    const withClip = slitRec({ clip_outline: outline(slitPts) });
    const moved = translateIslands([withClip] as never, 100.00049, 50.00049);
    // Interleave a disc record between placed pricings.
    expect(estP(slitRec())).toBeCloseTo(DISC_PRICE, 9);
    expect(estP(moved[0] as never, 100.00049, 50.00049)).toBeCloseTo(CLIP_PRICE, 6);
    const back = translateIslands(moved, -100.00049, -50.00049)[0] as unknown as Record<string, unknown>;
    // Float association: (x + dx) - dx restores x to ~1e-14.
    const backClip = back.clip_outline as OutlineSegRecord[];
    outline(slitPts).forEach((rec, i) => {
      rec.forEach((v, k) => {
        if (typeof v === "number") expect(backClip[i]![k]).toBeCloseTo(v, 9);
        else expect(backClip[i]![k]).toBe(v);
      });
    });
    expect(estP(back)).toBeCloseTo(CLIP_PRICE, 9);
    expect(estP(withClip)).toBeCloseTo(CLIP_PRICE, 9);
  });

  test("hostile clip_outline drops the key at layout, disc fallback, island stands", () => {
    const hostile: unknown[] = [
      "nope",
      42,
      [],
      [["L", Number.NaN, 42, 70, 42]],
      [["L", 30, 42, 1e9, 42]],
      [["X", 1, 2, 3, 4]],
      [["A", 50, 50, -5, 0, 90]],
      [["P", 30, 42, 70]],
      [null],
    ];
    for (const h of hostile) {
      const moved = translateIslands(
        [slitRec({ clip_outline: h })] as never,
        100,
        50,
      )[0] as unknown as Record<string, unknown>;
      expect(moved).toBeDefined();
      expect(moved.clip_outline).toBeUndefined();
      expect(estP(moved, 100, 50)).toBeCloseTo(DISC_PRICE, 9);
    }
    // A legit clip shifted out of plausible range drops too.
    const far = translateIslands(
      [slitRec({ clip_outline: outline(slitPts) })] as never,
      2e6,
      0,
    );
    expect(far.length).toBe(0); // island bbox itself implausible: record drops
  });

  test("old stored record: local-frame clip beside sheet bbox prices disc as before", () => {
    // Pre-fix stored form — records are the record, the
    // consumer is unchanged.
    const stored = {
      ...slitRec(),
      bbox_mm: [130, 92, 170, 108],
      start_mm: [130, 92],
      clip_outline: outline(slitPts),
    };
    expect(estP(stored, 100, 50)).toBeCloseTo(DISC_PRICE, 9);
  });
});

// --- loop_outlines neck boundary (the -11.742 s flip) ---
const stTabs = toolplanSettings({
  ...CFG,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
});
stTabs._part_z_top = {};
const tool635 = makeEndmill(6.35, stTabs);
type Pt = [number, number];
function dumbbell(y0: number, y1: number): Pt[] {
  const S = 20, g = 20, x1 = S + g, x2 = 2 * S + g;
  return [[0, 0], [S, 0], [S, y0], [x1, y0], [x1, 0], [x2, 0], [x2, S], [x1, S], [x1, y1], [S, y1], [S, S], [0, S]];
}
const recordsOf = (pts: Pt[]): OutlineSegRecord[] =>
  pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return ["L", p[0], p[1], q[0], q[1]] as OutlineSegRecord;
  });
const segsOf = (pts: Pt[]) =>
  pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return { kind: "line", p1: { x: p[0], y: p[1] }, p2: { x: q[0], y: q[1] } };
  });
function perimOf(pts: Pt[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
    s += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return s;
}
function throughLayer(pts: Pt[], rec?: unknown): PlanInputLayer {
  return {
    layer: "THROUGH_CUT",
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: 10,
    est: {
      perimeter_mm: perimOf(pts),
      depth_mm: 10,
      loop_count: 1,
      ...(rec !== undefined ? { loop_outlines: [rec] } : {}),
    },
  } as unknown as PlanInputLayer;
}

describe("loop_outlines neck-boundary exactness", () => {
  test("boundary neck 6.3492: emitted record prices the flown lobe split", () => {
    const pts = dumbbell(6.8254, 13.1746); // neck 6.3492 < 2*wallOff 6.35
    const emitted = outlineSegRecords(segsOf(pts) as never);
    expect(emitted).toEqual(recordsOf(pts));
    // Suite-debt re-pin: splitxyperim e6f9ccbe sole mover
    // to HEAD exact (probe parent 38.583024, mover/HEAD
    // 31.783762; XY levels+bottom over flown lobe-perim
    // sum). Exact record still prices the split above
    // both the old-3dp and bare forms.
    expect(estProfile(throughLayer(pts, emitted), tool635, stTabs)).toBeCloseTo(
      31.783762243818202,
      9,
    );
    const old3dp = recordsOf(dumbbell(6.825, 13.175));
    expect(estProfile(throughLayer(pts, old3dp), tool635, stTabs)).toBeCloseTo(
      26.11424108497455,
      9,
    );
    expect(estProfile(throughLayer(pts), tool635, stTabs)).toBeCloseTo(
      26.84123930493519,
      9,
    );
  });

  test("general necks price identical exact vs 3dp-grid records", () => {
    for (const [y0, y1, pin] of [
      [9, 11, 30.87508328004492], // neck 2: split
      [6.82, 13.18, 26.11157464965392], // neck 6.36: no split
    ] as [number, number, number][]) {
      const pts = dumbbell(y0, y1);
      const emitted = outlineSegRecords(segsOf(pts) as never);
      expect(estProfile(throughLayer(pts, emitted), tool635, stTabs)).toBeCloseTo(pin, 9);
    }
  });

  test("hostile loop outline falls back byte-identical", () => {
    const pts = dumbbell(9, 11);
    const bad = recordsOf(pts).map((r) => [...r]) as OutlineSegRecord[];
    (bad[0] as unknown[])[1] = Number.NaN;
    expect(estProfile(throughLayer(pts, bad), tool635, stTabs)).toBe(
      estProfile(throughLayer(pts), tool635, stTabs),
    );
  });
});

// --- outline_segs cap pins (continuous; exact = parity) ---
const stCap = toolplanSettings({
  feed_mm_s: 30,
  plunge_mm_s: 10,
  standard_endmills_in: [0.25],
  standard_endmills_mm: [],
  tabs: { enabled: false, count: 4, length_mm: 5, thickness_mm: 3 },
} as never);
const rect = (x0: number, y0: number, x1: number, y1: number): OutlineSegRecord[][] => [
  [
    ["L", x0, y0, x1, y0],
    ["L", x1, y0, x1, y1],
    ["L", x1, y1, x0, y1],
    ["L", x0, y1, x0, y0],
  ],
];
function profileLayer(
  part: string,
  bbox: [number, number, number, number],
  start: [number, number],
  outlineRec?: OutlineSegRecord[][],
): PlanInputLayer {
  return {
    layer: `${part}__PROFILE_THRU`,
    operation: "profile",
    part,
    start_depth: 0,
    cut_depth: 10,
    est: {
      perimeter_mm: 180,
      depth_mm: 10,
      loop_count: 1,
      bbox_mm: bbox,
      start_mm: start,
      outward_mm: [1, 0],
      ...(outlineRec ? { outline_segs: outlineRec } : {}),
    },
  } as PlanInputLayer;
}
function capPlan(x0: number) {
  const p01 = profileLayer("P01_P01", [0, 0, 50, 40], [50, 20], rect(0, 0, 50, 40));
  const p02 = profileLayer("P02_P02", [x0, 0, x0 + 40, 40], [x0 + 40, 20], rect(x0, 0, x0 + 40, 40));
  const r = planTools(
    [p01, p02],
    stCap,
    { P01_P01: 40, P02_P02: 40 },
    { P01_P01: 10, P02_P02: 10 },
    { P01_P01: 6.35, P02_P02: 6.35 },
    { placed: true },
  );
  expect(r.error).toBeNull();
  const p = r.plans[0]!;
  return {
    sec: p.layers.find((l) => l.layer === "P01_P01__PROFILE_THRU")!.seconds,
    travel: p.travel_mm,
  };
}

describe("outline_segs cap boundary pins", () => {
  test("zero-cap / cap / full-ramp boundaries price as measured", () => {
    expect(capPlan(56.3496)).toEqual({ sec: 39, travel: 59 });
    expect(capPlan(56.3504)).toEqual({ sec: 39, travel: 59.1 });
    expect(capPlan(59.9996)).toEqual({ sec: 39, travel: 62.7 });
    expect(capPlan(60.0004)).toEqual({ sec: 39, travel: 62.7 });
    expect(capPlan(65.8746)).toEqual({ sec: 39.2, travel: 68.6 });
    expect(capPlan(65.8754)).toEqual({ sec: 39.2, travel: 68.6 });
  });

  test("hostile unknown neighbour: full ramp, never the bbox rect", () => {
    const p01 = profileLayer("P01_P01", [0, 0, 50, 40], [50, 20], rect(0, 0, 50, 40));
    const p02 = profileLayer("P02_P02", [60, 0, 100, 40], [100, 20]); // no outline_segs
    const r = planTools(
      [p01, p02],
      stCap,
      { P01_P01: 40, P02_P02: 40 },
      { P01_P01: 10, P02_P02: 10 },
      { P01_P01: 6.35, P02_P02: 6.35 },
      { placed: true },
    );
    expect(r.error).toBeNull();
    expect(
      r.plans[0]!.layers.find((l) => l.layer === "P01_P01__PROFILE_THRU")!.seconds,
    ).toBe(39.3);
  });
});
