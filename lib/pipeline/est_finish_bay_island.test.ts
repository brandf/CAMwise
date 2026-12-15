// Bay+island finish residual (v426bayislandfinish,
// bayhostcompose §4.3): bay+disc-island finish est 30.685 vs
// flown 31.609 on the composed (bayhostcompose) tree, filed
// as an island contour/helical residual; rect-island bay
// finish refuses the gross-area proof (disc approx) and
// keeps the shrink-form contour.
//
// Census on base fbc6db86 (probe3.ts, EM6.35 feed30 plunge10
// depth3 gap5, generator toolpathsEnvelope, finish pass;
// flownNominal = flown feed/plunge + the estimator's nominal
// rapid bundle APPROACH10 + (entered-1)*(gap+depth+10) +
// (gap+depth), all /50 — the convention every estFinish pin
// uses, est_finish_island §0):
//   bay+disc15    est 30.685397 flown 31.609174
//                 feed 868.961 plunge 10 rapid 82.190
//                 (horiz 66.190) flownNominal 30.685380
//   rect+disc15   est 28.974963 flownNominal 28.974949 exact
//   bay+rect30    est 31.246454 flownNominal 32.401953
//   rect+rect30   est 30.691522 flownNominal 30.691522 exact
//   bay+disc10near est 28.591495 flownNominal 28.591483
//   bay+disc5far  est 26.498201 flownNominal 26.498194
//   bay+2disc10   est 34.972047 flownNominal 34.972025
// Decomposition: the island contour/helical term is EXACT
// (rect host est == flownNominal to 1.5e-5, disc and rect
// islands alike; island feed 228.433 = contour 114.197 +
// hypot(contour,3)). The bay host reads a constant -1.1555
// vs flownNominal in every form — the bay contour
// shrink-form gap bayhostcompose's bayRingLen closes
// (composed tree, measured read-only: bay+disc15 est
// 30.685397 == flownNominal; bay+rect30 est 31.246454,
// still -1.1555, the gross-area refusal). The filed -0.924
// is (nominalRapid 36 - actualRapid 82.190)/50: the
// inter-contour horizontal rapid (66.190 mm start-to-start)
// priced at the nominal APPROACH_MM convention, identical
// on a rect host (rect+disc15 est-flownActual -0.924 too)
// and varying with island position (horiz 28.708 rect30 /
// 34.396 near / 93.393 far) — not an island contour term
// and not bay-specific. Pricing true horizontals only for
// a bay host would break the convention every other finish
// contour (rect island, child, multi-loop) prices under;
// that is a global convention change, not this slice.
//
// The one real composed gap is the rect-island gross-area
// refusal: bayhostcompose's estFinish gross = net +
// sum(pi/4*bbox) proves a disc island and refuses a rect
// one (error 900-706.858=193.142 >> proof tol ~12.9), so
// the bay contour stays shrink-form (-1.1555 s here). The
// island area is provable from the record for the two
// exact forms: disc (square bbox, perim = pi*span) area
// pi/4*w*h; convex rect (perim = 2(w+h) with contour_factor
// 2*pi — a convex body in its bbox has perim <= 2(w+h) with
// equality only for the rectangle itself; an L island also
// reads perim 2(w+h) but its concave corner drops F below
// 2*pi) area w*h. Without contour_factor (old stored
// record) the rect form is unprovable and refuses, exactly
// as composed today. islandGrossAreaMm2 carries that proof
// for stack wiring into bayhostcompose's gross loop (the
// baycentreoffset helper precedent: neither bayRingLen nor
// the gross loop is in base fbc6db86, and duplicating
// bayhostcompose's contour here would collide at stack);
// on this base estFinish prices as today, decision-pinned
// below. At stack: bay+rect30 gross = net+900 exact admits
// the bay contour, est 31.246454 -> 32.401953 ==
// flownNominal; bay+disc15 unchanged 30.685397.
//
// Run: bun test lib/pipeline/est_finish_bay_island.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  islandGrossAreaMm2,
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
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

type B = [number, number, number, number];
const disc = (cx: number, cy: number, r: number, extra: object = {}) => ({
  perim_mm: Math.round(2 * Math.PI * r * 1000) / 1000,
  bbox_mm: [cx - r, cy - r, cx + r, cy + r] as B,
  start_mm: [cx + r, cy] as [number, number],
  outward_mm: [1, 0] as [number, number],
  ...extra,
});
const rectIsl = (extra: object = {}) => ({
  perim_mm: 120,
  bbox_mm: [25, 25, 55, 55] as B,
  start_mm: [25, 25] as [number, number],
  outward_mm: [-Math.SQRT1_2, -Math.SQRT1_2] as [number, number],
  ...extra,
});

function host(
  kind: "bay" | "rect",
  islands: object[] | null,
  islArea: number,
  extra: object = {},
): PlanInputLayer {
  const perim = kind === "bay" ? 2 * 160 - 10 + Math.PI * 5 : 320;
  const gross = kind === "bay" ? 6400 + (Math.PI * 25) / 2 : 6400;
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: Math.round((gross - islArea) * 1000) / 1000,
      perimeter_mm: Math.round(perim * 1000) / 1000,
      min_width_mm: 80,
      depth_mm: 3,
      corner_angles_deg: kind === "bay" ? [90, 90, 90, 90, 90] : [90, 90, 90, 90],
      bbox_mm: kind === "bay" ? [0, 0, 80, 85] : [0, 0, 80, 80],
      shrink: kind === "bay" ? 7.176 : 8,
      loop_count: 1,
      notches: [],
      loop_rings: [
        {
          perim_mm: Math.round(perim * 1000) / 1000,
          shrink: kind === "bay" ? 7.176 : 8,
          notches: [],
          collapse_mm: kind === "bay" ? 35.051 : 40.001,
          start_mm: [0, 0],
        },
      ],
      ...(islands ? { island_count: islands.length, islands } : {}),
      start_mm: [0, 0],
      winding_ccw: true,
      ...extra,
    } as PlanInputLayer["est"],
  };
}

describe("bay+island finish (v426bayislandfinish)", () => {
  // Decision pins on this base: island contour/helical exact
  // (rect host == flownNominal), bay host a constant -1.1555
  // shrink-form gap bayhostcompose closes for disc islands
  // at stack; the -0.924 vs flownActual is the nominal
  // approach convention, rect host identical.
  const pins: [string, PlanInputLayer, number][] = [
    ["bay+disc15", host("bay", [disc(40, 40, 15)], Math.PI * 225), 30.685397],
    ["rect+disc15", host("rect", [disc(40, 40, 15)], Math.PI * 225), 28.974963],
    ["bay+rect30", host("bay", [rectIsl()], 900), 31.246454],
    ["rect+rect30", host("rect", [rectIsl()], 900), 30.691522],
    ["bay+disc10near", host("bay", [disc(20, 20, 10)], Math.PI * 100), 28.591495],
    ["bay+disc5far", host("bay", [disc(65, 65, 5)], Math.PI * 25), 26.498201],
    [
      "bay+2disc10",
      host("bay", [disc(25, 40, 10), disc(55, 40, 10)], 2 * Math.PI * 100),
      34.972047,
    ],
  ];
  for (const [name, l, pin] of pins) {
    test(`${name}: decision pin`, () => {
      expect(estFinish(l, tool, st, [])).toBeCloseTo(pin, 6);
    });
  }

  test("hostile/cross-shift: absent/degenerate island records price the bare bay", () => {
    const bare = 21.055442;
    expect(estFinish(host("bay", null, Math.PI * 225), tool, st, [])).toBeCloseTo(bare, 6);
    // island_count without records (old stored): never invented.
    expect(
      estFinish(host("bay", null, Math.PI * 225, { island_count: 1 }), tool, st, []),
    ).toBeCloseTo(bare, 6);
    for (const bad of [
      disc(40, 40, 15, { perim_mm: Number.NaN }),
      disc(40, 40, 15, { perim_mm: -5 }),
      disc(40, 40, 15, { perim_mm: 1e12 }),
    ]) {
      expect(estFinish(host("bay", [bad], Math.PI * 225), tool, st, [])).toBeCloseTo(bare, 6);
    }
    // Repeat plan byte-identical (cross-shift).
    const l = host("bay", [disc(40, 40, 15)], Math.PI * 225);
    expect(estFinish(l, tool, st, [])).toBe(estFinish(l, tool, st, []));
  });

  // The gross-area proof helper for stack wiring: exact
  // island area for the provable forms, null (refuse) else.
  test("disc island area: pi/4*w*h, with or without contour_factor", () => {
    expect(islandGrossAreaMm2(disc(40, 40, 15) as never)).toBeCloseTo(Math.PI * 225, 6);
    expect(
      islandGrossAreaMm2(disc(40, 40, 15, { contour_factor: 6.283 }) as never),
    ).toBeCloseTo(Math.PI * 225, 6);
  });

  test("disc claim with non-cap contour_factor refuses (concave/NaN/huge)", () => {
    // Dented octagon: same 30x30 bbox, perim pi*30, F 6.018,
    // true area 232.458 — not the disc 706.858.
    for (const contour_factor of [6.018, 5.425, Number.NaN, 1e12]) {
      expect(
        islandGrossAreaMm2(disc(40, 40, 15, { contour_factor }) as never),
      ).toBeNull();
    }
  });

  test("convex rect island area: w*h (square and non-square)", () => {
    expect(islandGrossAreaMm2(rectIsl({ contour_factor: 6.283 }) as never)).toBeCloseTo(900, 6);
    const wide = {
      perim_mm: 120,
      bbox_mm: [20, 30, 60, 50] as B,
      start_mm: [20, 30] as [number, number],
      outward_mm: [-Math.SQRT1_2, -Math.SQRT1_2] as [number, number],
      contour_factor: 6.283,
    };
    expect(islandGrossAreaMm2(wide as never)).toBeCloseTo(800, 6);
  });

  test("unprovable forms refuse: rect without F, concave F, rounded/stadium perim", () => {
    // Old stored record predating contour_factor: an L island
    // reads the same perim/bbox — refuse, as composed today.
    expect(islandGrossAreaMm2(rectIsl() as never)).toBeNull();
    // Concave island (U-notch F 5.425): perim 2(w+h) is not area.
    expect(islandGrossAreaMm2(rectIsl({ contour_factor: 5.425 }) as never)).toBeNull();
    // Rounded rect: perim between disc and rect forms.
    const rounded = { ...rectIsl({ contour_factor: 6.283 }), perim_mm: 110 };
    expect(islandGrossAreaMm2(rounded as never)).toBeNull();
    // Non-square bbox with disc perim claim.
    const fakeDisc = {
      perim_mm: Math.round(Math.PI * 40 * 1000) / 1000,
      bbox_mm: [20, 30, 60, 50] as B,
      start_mm: [60, 40] as [number, number],
      outward_mm: [1, 0] as [number, number],
      contour_factor: 6.283,
    };
    expect(islandGrossAreaMm2(fakeDisc as never)).toBeNull();
  });

  test("hostile records refuse, never invent an area", () => {
    for (const bad of [
      { ...disc(40, 40, 15), perim_mm: Number.NaN },
      { ...disc(40, 40, 15), perim_mm: -94.248 },
      { ...disc(40, 40, 15), perim_mm: 1e12 },
      { ...disc(40, 40, 15), bbox_mm: [Number.NaN, 25, 55, 55] as B },
      { ...disc(40, 40, 15), bbox_mm: [55, 25, 25, 55] as B },
      { ...rectIsl({ contour_factor: Number.NaN }) },
      { ...rectIsl({ contour_factor: 1e12 }) },
      null,
      undefined,
      "island",
      {},
    ]) {
      expect(islandGrossAreaMm2(bad as never)).toBeNull();
    }
  });
});
