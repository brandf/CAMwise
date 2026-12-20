// Filled-outline trim knots (trimregimepiecewise §4.1,
// v426filledtrimknots).
//
// The generator fills narrow notches (width < tool dia, mouth
// <= dia) and offsets the FILLED outline. The filled sites
// price that outline linear (pFilled - shrink*d, Steiner
// fallback) — exact only until the filled outline's own first
// trim event. A spike/tab elsewhere on the outline trims on
// the filled loop, so the linear form mis-prices both signs,
// and knots measured on the RAW outline cannot fix it (the
// raw contour still carries the slot: spike+slot at d=3.175
// raw 199.909 vs filled 174.635 — applying raw knots to the
// filled perimeter double-counts the filled slot).
//
// Census §0 (battery_v426filledtrimknots_2026-12-10.log, probe
// ~/workspace/tmp-scratch/v426filledtrimknots/probe.ts; 60x40
// body + feature + 4-wide 14-deep slot notch, orig 32 mouth 4,
// flown = offsetLoopAll total on the filled loop):
//   spike w1+slot: pFilled 258.033 shrink 64.131; d=3.175
//     filled true 174.635 vs linear 54.417 (err -120.218);
//     d=1.5875 true 187.464 vs linear 156.225.
//   tab10+slot: pFilled 240 shrink 8; d=6.35 true 150.713 vs
//     linear 189.200 (err +38.487); d<=3.175 linear exact.
//   rect+slot: linear exact at every d (no knots owed).
// Base consumer seconds (probe2.ts): filled child finish incr
// spike+slot EM6.35 4.491 (true-contour form 12.503), tab+slot
// EM12.7 13.474 (true form 10.909); filled pocket spike+slot
// EM6.35 50.315, tab+slot EM12.7 82.093.
//
// Fix form: classifier-emitted filled_trim_events on
// loop_rings / child_outers — one record per filled set
// (min_dia_mm threshold, filled perim_mm, knots
// [d, contour, slope] measured on that set's filled loop;
// events [] = measured linear). Filled consumers read only
// the record whose set the tool actually fills; raw sites
// never read it, absent/hostile records price today's form.
//
// Run: bun test lib/pipeline/filled_trim_knots.test.ts
// Suite-debt re-pin (2026-12-20): filled nominal APPROACH rapid 10mm/50=0.200 (d1880clip 2fe1ecca, decision 0194b6c5 E3-netted); pins predate it, fresh-measured.
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import { filledTrimEvents } from "../geometry/offset.ts";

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
const em635 = makeEndmill(6.35, st);
const em127 = makeEndmill(12.7, st);

const NOTCH = {
  width_mm: 4,
  mouth_mm: 4,
  orig_mm: 32,
  bbox_mm: [10, 0, 14, 14] as [number, number, number, number],
};
// Hand knots at the census contours (classifier emission is
// pinned separately once it lands).
const SPIKE_KNOTS = [
  { min_dia_mm: 4.001, perim_mm: 258.033, events: [[3.175, 174.635, -8.006]] },
];
const TAB_KNOTS = [
  { min_dia_mm: 4.001, perim_mm: 240, events: [[6.35, 150.713, -8.0]] },
];

function host(child?: Record<string, unknown>): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: 3063.053,
      perimeter_mm: 251.327,
      min_width_mm: 15,
      depth_mm: 3,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 157.08,
          bbox_mm: [25, 25, 75, 75],
          start_mm: [75, 50],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(child ? { child_outers: [child] } : {}),
    },
  } as PlanInputLayer;
}
const childSpike = (extra: Record<string, unknown> = {}) => ({
  bbox_mm: [0, 0, 60, 70],
  perimeter_mm: 286.033,
  shrink: 64.131,
  start_mm: [60, 20],
  collapse_mm: 20,
  notches: [NOTCH],
  ...extra,
});
const childTab = (extra: Record<string, unknown> = {}) => ({
  bbox_mm: [0, 0, 60, 60],
  perimeter_mm: 268,
  shrink: 8,
  start_mm: [60, 20],
  collapse_mm: 20,
  notches: [NOTCH],
  ...extra,
});
const finishIncr = (c: Record<string, unknown>, t = em635) =>
  estFinish(host(c), t, st) - estFinish(host(), t, st);

function pocket(
  perim: number,
  shrink: number,
  bbox: [number, number, number, number],
  extra: Record<string, unknown> = {},
): PlanInputLayer {
  return {
    layer: "POCKET_D6.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: 2400,
      perimeter_mm: perim,
      min_width_mm: 40,
      depth_mm: 6,
      bbox_mm: bbox,
      shrink,
      loop_count: 1,
      notches: [NOTCH],
      loop_rings: [
        { perim_mm: perim, shrink, notches: [NOTCH], collapse_mm: 20, ...extra },
      ],
    },
  } as PlanInputLayer;
}

describe("filled trim knots: filled child contour", () => {
  test("spike+slot EM6.35: filled contour is the trimmed 174.635, not linear 54.417", () => {
    // Base incr 4.491; true-contour form 12.503.
    expect(finishIncr(childSpike({ filled_trim_events: SPIKE_KNOTS })))
      .toBeCloseTo(12.503, 3);
  });

  test("tab+slot EM12.7: filled contour is the trimmed 150.713, not linear 189.200", () => {
    // Base incr 13.474; true-contour form 10.909.
    expect(finishIncr(childTab({ filled_trim_events: TAB_KNOTS }), em127))
      .toBeCloseTo(10.909, 3);
  });

  test("absent field: today's linear filled price, byte-identical", () => {
    expect(finishIncr(childSpike())).toBeCloseTo(4.491, 3);
    expect(finishIncr(childTab(), em127)).toBeCloseTo(13.474, 3);
  });

  test("measured-linear record (events []): today's price", () => {
    const rec = [{ min_dia_mm: 4.001, perim_mm: 258.033, events: [] }];
    expect(finishIncr(childSpike({ filled_trim_events: rec })))
      .toBeCloseTo(4.491, 3);
  });

  test("hostile records fall back to today's price, never invent", () => {
    const hostile: unknown[] = [
      "x",
      [{ min_dia_mm: Number.NaN, perim_mm: 258.033, events: [[3.175, 174.635, -8]] }],
      [{ min_dia_mm: 4.001, perim_mm: 258.033, events: [[-1, 174.635, -8]] }],
      [{ min_dia_mm: 4.001, perim_mm: 258.033, events: [[3.175, 1e9, -8]] }],
      [{ min_dia_mm: 4.001, perim_mm: 258.033, events: [[3.175, 174.635, Number.POSITIVE_INFINITY]] }],
      [{ min_dia_mm: 4.001, perim_mm: 999, events: [[3.175, 174.635, -8]] }],
      [{ min_dia_mm: 99, perim_mm: 258.033, events: [[3.175, 174.635, -8]] }],
      [{ min_dia_mm: 4.001, perim_mm: 258.033, events: [[3.175, 174.635]] }],
      [{ min_dia_mm: 4.001, perim_mm: 258.033, events: [[6.35, 150, -8], [3.175, 174.635, -8]] }],
    ];
    for (const h of hostile) {
      expect(finishIncr(childSpike({ filled_trim_events: h })))
        .toBeCloseTo(4.491, 3);
    }
  });
});

describe("filled trim knots: ledge-filled pocket", () => {
  test("spike+slot EM6.35 pocket rings price the filled trim regime", () => {
    const knots = [
      {
        min_dia_mm: 4.001,
        perim_mm: 258.033,
        events: [
          [1.034, 191.735, 56.0],
          [1.046, 192.295, -8.293],
          [3.175, 174.635, -8.008],
          [6.35, 149.209, -8.0],
          [12.7, 98.402, -8.0],
        ],
      },
    ];
    const base = estPocket(pocket(286.033, 64.131, [0, 0, 60, 70]), em635, st);
    const priced = estPocket(
      pocket(286.033, 64.131, [0, 0, 60, 70], { filled_trim_events: knots }),
      em635,
      st,
    );
    expect(base).toBeCloseTo(29.391, 3); // composed A interval model (was 50.315 on base19)
    // Hand knots: ring lengths follow the filled contour
    // march (classifier knots price 150.512, emission below).
    expect(priced).toBeGreaterThan(base + 5);
  });

  test("tab+slot EM12.7 pocket rings drop the trimmed tab", () => {
    const knots = [
      {
        min_dia_mm: 4.001,
        perim_mm: 240,
        events: [
          [4.998, 200.015, -3500],
          [5.008, 165.02, -10.662],
          [6.35, 150.713, -8.195],
          [12.7, 98.679, -8.0],
        ],
      },
    ];
    const base = estPocket(pocket(268, 8, [0, 0, 60, 60]), em127, st);
    const priced = estPocket(
      pocket(268, 8, [0, 0, 60, 60], { filled_trim_events: knots }),
      em127,
      st,
    );
    expect(base).toBeCloseTo(75.069, 3); // composed A interval model (was 82.093 on base19)
    expect(priced).toBeLessThan(base - 3);
  });

  test("rect+slot filled pocket without knots is unmoved", () => {
    const rec = [{ min_dia_mm: 4.001, perim_mm: 200, events: [] }];
    const a = estPocket(pocket(228, 8, [0, 0, 60, 40]), em635, st);
    const b = estPocket(
      pocket(228, 8, [0, 0, 60, 40], { filled_trim_events: rec }),
      em635,
      st,
    );
    expect(b).toBe(a);
  });
});

describe("filled trim knots: classifier emission (filledTrimEvents)", () => {
  type Pt = { x: number; y: number };
  const P = (x: number, y: number): Pt => ({ x, y });
  function shape(feature: "spike" | "tab" | "none", slots = 1): Pt[] {
    const pts: Pt[] = [P(0, 0)];
    if (slots >= 1) pts.push(P(10, 0), P(10, 14), P(14, 14), P(14, 0));
    if (slots >= 2) pts.push(P(44, 0), P(44, 10), P(52, 10), P(52, 0));
    pts.push(P(60, 0), P(60, 40));
    if (feature === "spike") pts.push(P(31, 40), P(30, 70), P(29, 40));
    if (feature === "tab") pts.push(P(35, 40), P(35, 60), P(25, 60), P(25, 40));
    pts.push(P(0, 40));
    return pts;
  }
  const loop = (pts: Pt[]) => ({
    layer: "",
    closed: true,
    segs: pts.map((pt, i) => ({
      kind: "line" as const,
      p1: pt,
      p2: pts[(i + 1) % pts.length]!,
    })),
  });
  const N4 = { width_mm: 4, mouth_mm: 4, orig_mm: 32 };
  const N8 = { width_mm: 8, mouth_mm: 8, orig_mm: 28 };

  test("spike+slot: knots on the filled loop reproduce the census contour", () => {
    const recs = filledTrimEvents(loop(shape("spike")) as never, [N4], 64.131);
    expect(recs).not.toBeNull();
    expect(recs!.length).toBe(1);
    expect(recs![0]!.min_dia_mm).toBeCloseTo(4.001, 3);
    expect(recs![0]!.perim_mm).toBeCloseTo(258.033, 3);
    // Consumer form at d=3.175 via the child site: true 174.635.
    const incr = finishIncr(childSpike({ filled_trim_events: recs }));
    expect(incr).toBeCloseTo(12.503, 2);
    // And the filled pocket march prices 127.243 on the
    // composed A interval model (base 29.191; 150.512/50.315
    // on base19 — only the ringLen source moves).
    const priced = estPocket(
      pocket(286.033, 64.131, [0, 0, 60, 70], { filled_trim_events: recs }),
      em635,
      st,
    );
    expect(priced).toBeCloseTo(127.443, 3);
  });

  test("tab+slot: knots reproduce the trimmed contour; pocket drops", () => {
    const recs = filledTrimEvents(loop(shape("tab")) as never, [N4], 8);
    expect(recs).not.toBeNull();
    expect(finishIncr(childTab({ filled_trim_events: recs }), em127))
      .toBeCloseTo(10.909, 3);
    const priced = estPocket(
      pocket(268, 8, [0, 0, 60, 60], { filled_trim_events: recs }),
      em127,
      st,
    );
    expect(priced).toBeCloseTo(52.266, 3); // composed A interval model (57.600 on base19)
  });

  test("rect+slot: filled contour linear, no emission", () => {
    expect(filledTrimEvents(loop(shape("none")) as never, [N4], 8)).toBeNull();
    expect(filledTrimEvents(loop(shape("spike")) as never, [], 64.131)).toBeNull();
  });

  test("two slots: one record per filled set, consumer picks by dia", () => {
    const recs = filledTrimEvents(loop(shape("tab", 2)) as never, [N4, N8], 8);
    expect(recs).not.toBeNull();
    expect(recs!.map((r) => r.min_dia_mm)).toEqual([4.001, 8.001]);
    expect(recs!.map((r) => r.perim_mm)).toEqual([260, 240]);
  });

  test("hostile emission inputs emit nothing", () => {
    const l = loop(shape("spike")) as never;
    expect(filledTrimEvents(l, [{ width_mm: Number.NaN, mouth_mm: 4, orig_mm: 32 }], 64.131)).toBeNull();
    expect(filledTrimEvents(l, [N4], Number.NaN)).toBeNull();
    expect(filledTrimEvents(l, Array(9).fill(N4), 64.131)).toBeNull();
    // Notch record that does not match the geometry: ledge
    // count / perim cross-check refuses, never invents.
    expect(filledTrimEvents(l, [{ width_mm: 4, mouth_mm: 4, orig_mm: 99 }], 64.131)).toBeNull();
  });
});
