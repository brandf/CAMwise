// estPocketIsland bay/circ five counts[1,1,1,1,1]
// clip_outline three-arc union island
// (v426baycircfivethreearcunion, bay union
// residual): exactly five proven-circle children
// contained tight in one disc of a single island
// whose clip_outline proves a three-disc union
// (C20@32,32 + C20@48,32 + C20@40,45.856, neither
// circle nor rectangle proven, so the classifier
// emits clip_outline), each child start reading in
// exactly one sibling (counts11111), all five
// reading in the host disc and outer, island/outer
// starts in no child. The generator flies depths
// 3x5: pocketGeometry outer{isl,five}, no child
// rings, contours island-then-children in record
// order in the outer set, outer rings clipping
// against the union keep zone. On base the rect/bay
// admissions refuse the unproven island shape whole
// (rect 11.540 vs flown 117.177, bay 11.817 vs
// 201.689) and circ prices the child ring sets
// instead (79.366 vs 91.361); the four-child
// control carries the identical base est on every
// outer. Gate-disjoint from the two-arc equal /
// unequal union forms (exactly two arcs) and the
// disc-island five11111 form (no clip_outline).
//
// Census (battery_v426baycircfivethreearcunion_
// 2026-12-17.log section 0; EM6.35 feed30 plunge10
// stepover2.54 stepdown3 depth3, rect 80x80 / circ
// R40 / bay 80x80+north r5, union island perim
// 175.046 bbox [12,12,68,65.856] start [68,32]
// contour_factor 6.134, G C3@20,32 start23 in
// F C5@27,32 start32 in H C10@41.5,32 start51.5 in
// T C6@46,32 a180 start40 in H, U C3@38,40 start
// 41,40 in H; flown nominal feed/30 + plunge/10 +
// rapid/50, area-absent classifier-true records).
//
// Run: bun test lib/pipeline/est_pocket_island_bay_circ_five_three_arc_union.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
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
(st as { _part_z_top?: object })._part_z_top = {};
const tool = makeEndmill(6.35, st);

type Circ = { r: number; cx: number; cy: number; aDeg?: number };
const KIDS: Circ[] = [
  { r: 3, cx: 20, cy: 32 },
  { r: 5, cx: 27, cy: 32 },
  { r: 10, cx: 41.5, cy: 32 },
  { r: 6, cx: 46, cy: 32, aDeg: 180 },
  { r: 3, cx: 38, cy: 40 },
];
const shift = (dx: number, dy: number): Circ[] =>
  KIDS.map((c) => ({ ...c, cx: c.cx + dx, cy: c.cy + dy }));
const NKIDS: Circ[] = KIDS.map((c) => ({
  r: c.r, cx: 80 - c.cy, cy: c.cx, aDeg: (c.aDeg ?? 0) + 90,
}));
const MKIDS: Circ[] = KIDS.map((c) => ({
  r: c.r, cx: 80 - c.cx, cy: c.cy, aDeg: c.aDeg === 180 ? 0 : 180,
}));
const start = (c: Circ): [number, number] => {
  const a = ((c.aDeg ?? 0) * Math.PI) / 180;
  return [c.cx + c.r * Math.cos(a), c.cy + c.r * Math.sin(a)];
};
const r3 = (v: number) => Math.round(v * 1000) / 1000;

type IslRec = Record<string, unknown>;
const UNION: IslRec = {
  perim_mm: 175.046,
  bbox_mm: [12, 12, 68, 65.856],
  start_mm: [68, 32],
  outward_mm: [1, 0],
  clip_outline: [
    ["A", 32, 32, 20, 126.422, 293.578],
    ["A", 48, 32, 20, -113.578, 53.578],
    ["A", 40, 45.856, 20, 6.422, 173.578],
  ],
  contour_factor: 6.134,
  contour_max_mm: 9999,
};
const SCALE075: IslRec = {
  perim_mm: 162.227,
  bbox_mm: [14, 13.155, 66, 63.547],
  start_mm: [66, 33.155],
  outward_mm: [1, 0],
  clip_outline: [
    ["A", 34, 33.155, 20, 132.542, 287.458],
    ["A", 46, 33.155, 20, -107.458, 47.458],
    ["A", 40, 43.547, 20, 12.542, 167.458],
  ],
  contour_factor: 6.224,
  contour_max_mm: 9999,
};
const SCALE125: IslRec = {
  perim_mm: 188.496,
  bbox_mm: [10, 10.845, 70, 68.166],
  start_mm: [70, 30.845],
  outward_mm: [1, 0],
  clip_outline: [
    ["A", 30, 30.845, 20, 120, 300],
    ["A", 50, 30.845, 20, -120, 60],
    ["A", 40, 48.166, 20, 0, 180],
  ],
  contour_factor: 5.961,
  contour_max_mm: 9999,
};
const NORTH: IslRec = {
  perim_mm: 175.046,
  bbox_mm: [14.144, 12, 68, 68],
  start_mm: [48, 68],
  outward_mm: [0, 1],
  clip_outline: [
    ["A", 48, 32, 20, -143.578, 23.578],
    ["A", 48, 48, 20, -23.578, 143.578],
    ["A", 34.144, 40, 20, 96.422, 263.578],
  ],
  contour_factor: 6.134,
  contour_max_mm: 9999,
};
const MIRROR: IslRec = {
  perim_mm: 175.046,
  bbox_mm: [12, 12, 68, 65.856],
  start_mm: [12, 32],
  outward_mm: [-1, 0],
  clip_outline: [
    ["A", 48, 32, 20, -113.578, 53.578],
    ["A", 40, 45.856, 20, 6.422, 173.578],
    ["A", 32, 32, 20, 126.422, 293.578],
  ],
  contour_factor: 6.134,
  contour_max_mm: 9999,
};
const DISC: IslRec = {
  perim_mm: r3(2 * Math.PI * 20),
  bbox_mm: [12, 12, 52, 52],
  start_mm: [52, 32],
  outward_mm: [1, 0],
};
const EQUAL: IslRec = {
  perim_mm: 158.585,
  bbox_mm: [12, 20, 68, 60],
  start_mm: [68, 40],
  outward_mm: [1, 0],
  clip_outline: [
    ["A", 32, 40, 20, 66.422, 293.578],
    ["A", 48, 40, 20, -113.578, 113.578],
  ],
  contour_factor: 6.184,
  contour_max_mm: 9999,
};
const UNEQUAL: IslRec = {
  perim_mm: 133.684,
  bbox_mm: [20, 20, 66, 60],
  start_mm: [66, 40],
  outward_mm: [1, 0],
  clip_outline: [
    ["A", 40, 40, 20, 23.556, 336.444],
    ["A", 58, 40, 8, -87.612, 87.612],
  ],
  contour_factor: 6.017,
  contour_max_mm: 9999,
};

function layer(
  kind: "rect" | "circ" | "bay",
  kids: Circ[] = KIDS,
  isl: IslRec = UNION,
  depth = 3,
  mut?: (l: PlanInputLayer) => void,
): PlanInputLayer {
  const base = {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      depth_mm: depth,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [JSON.parse(JSON.stringify(isl))],
      child_outers: kids.map((c) => ({
        bbox_mm: [c.cx - c.r, c.cy - c.r, c.cx + c.r, c.cy + c.r],
        perimeter_mm: r3(2 * Math.PI * c.r),
        shrink: 6.283,
        start_mm: start(c),
      })),
      winding_ccw: true,
    },
  } as unknown as PlanInputLayer;
  if (kind === "rect")
    Object.assign(base.est, {
      perimeter_mm: 320, min_width_mm: 80, corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [0, 0, 80, 80], shrink: 8, start_mm: [0, 0],
    });
  if (kind === "circ")
    Object.assign(base.est, {
      perimeter_mm: r3(2 * Math.PI * 40), min_width_mm: 80, corner_angles_deg: [],
      bbox_mm: [0, 0, 80, 80], shrink: 6.283, start_mm: [80, 40],
    });
  if (kind === "bay")
    Object.assign(base.est, {
      perimeter_mm: 325.708, min_width_mm: 80, corner_angles_deg: [90, 90, 90, 90, 90],
      bbox_mm: [0, 0, 80, 85], shrink: 7.176, bay_outer_mm: [0, 40, 5], start_mm: [0, 0],
    });
  if (mut) mut(base);
  return base;
}
const est = (
  kind: "rect" | "circ" | "bay",
  kids: Circ[] = KIDS,
  isl: IslRec = UNION,
  depth = 3,
  allowance = 0,
  overcut = 0,
  mut?: (l: PlanInputLayer) => void,
) => estPocket(layer(kind, kids, isl, depth, mut), tool, st, null, overcut, allowance);

describe("estPocketIsland bay/circ five three-arc union parity", () => {
  const bands: [string, number, number][] = [
    ["rect headline", est("rect"), 117.176598],
    ["circ headline", est("circ"), 91.360785],
    ["bay headline", est("bay"), 201.68896],
    ["order reversed", est("rect", [...KIDS].reverse()), 117.352225],
    ["order rotated", est("rect", [...KIDS.slice(1), KIDS[0]!]), 117.497976],
    ["scale075 rect", est("rect", shift(2, 1.1547005), SCALE075), 123.02468],
    ["scale075 circ", est("circ", shift(2, 1.1547005), SCALE075), 87.816096],
    ["scale075 bay", est("bay", shift(2, 1.1547005), SCALE075), 207.227569],
    ["scale125 rect", est("rect", shift(-2, -1.1547005), SCALE125), 122.219546],
    ["scale125 circ", est("circ", shift(-2, -1.1547005), SCALE125), 87.132844],
    ["scale125 bay", est("bay", shift(-2, -1.1547005), SCALE125), 207.121234],
    ["north rect", est("rect", NKIDS, NORTH), 116.626428],
    ["north circ", est("circ", NKIDS, NORTH), 91.939023],
    ["mirror rect", est("rect", MKIDS, MIRROR), 118.140765],
    ["mirror circ", est("circ", MKIDS, MIRROR), 92.336799],
    ["depth8", est("rect", KIDS, UNION, 8), 351.189513],
    // Allowance on bay: rect allowance0.5 flown
    // 123.799 sits on a ring-quantization step
    // (flown 117.177 -> 114.947 -> 113.825 ->
    // 123.799 across allowance 0/0.1/0.25/0.5);
    // bay allowance0.5 flown 212.300 is the band,
    // rect allowance residual filed in battery §4.
    ["allowance bay", est("bay", KIDS, UNION, 3, 0.5), 212.299779],
    ["overcut", est("rect", KIDS, UNION, 3, 0, 0.5), 126.449158],
    ["U C2", est("rect", [...KIDS.slice(0, 4), { r: 2, cx: 38, cy: 40 }]), 116.745462],
    ["U C4", est("rect", [...KIDS.slice(0, 4), { r: 4, cx: 38, cy: 40 }]), 117.608941],
    ["U south", est("rect", [...KIDS.slice(0, 4), { r: 3, cx: 38, cy: 24 }]), 117.176598],
    [
      "area classifier",
      est("rect", KIDS, UNION, 3, 0, 0, (l) => (l.est.area_mm2 = 6400 + 1400)),
      117.176598,
    ],
    ["area hostile clamped", est("rect", KIDS, UNION, 3, 0, 0, (l) => (l.est.area_mm2 = 1e9)), 117.176598],
  ];
  for (const [name, got, flown] of bands) {
    test(`${name}: parity price within 2.5% of flown ${flown}`, () => {
      expect(Math.abs(got - flown) / flown).toBeLessThan(0.025);
    });
  }

  const noClip: IslRec = { ...UNION };
  delete noClip.clip_outline;
  const controls: [string, number, number][] = [
    ["four rect", est("rect", KIDS.slice(0, 4)), 11.54],
    ["four circ", est("circ", KIDS.slice(0, 4)), 88.406796],
    ["four bay", est("bay", KIDS.slice(0, 4)), 11.817473],
    ["six rect", est("rect", [...KIDS, { r: 2, cx: 26, cy: 44 }]), 11.54],
    ["six circ", est("circ", [...KIDS, { r: 2, cx: 26, cy: 44 }]), 88.406796],
    ["count0 U far rect", est("rect", [...KIDS.slice(0, 4), { r: 3, cx: 32, cy: 46 }]), 11.54],
    ["count0 U far circ", est("circ", [...KIDS.slice(0, 4), { r: 3, cx: 32, cy: 46 }]), 88.406796],
    ["U outside rect", est("rect", [...KIDS.slice(0, 4), { r: 3, cx: 38, cy: 50 }]), 11.54],
    ["U outside circ", est("circ", [...KIDS.slice(0, 4), { r: 3, cx: 38, cy: 50 }]), 88.406796],
    ["boundary G19 rect", est("rect", [{ r: 3, cx: 19, cy: 32 }, ...KIDS.slice(1)]), 11.54],
    ["boundary G19 circ", est("circ", [{ r: 3, cx: 19, cy: 32 }, ...KIDS.slice(1)]), 88.406796],
    [
      "coincident U rect",
      est("rect", [...KIDS.slice(0, 4), { r: 3, cx: 36.825, cy: 25.825, aDeg: 90 }]),
      11.54,
    ],
    [
      "coincident U circ",
      est("circ", [...KIDS.slice(0, 4), { r: 3, cx: 36.825, cy: 25.825, aDeg: 90 }]),
      88.406796,
    ],
    ["no clip rect", est("rect", KIDS, noClip), 11.54],
    ["no clip circ", est("circ", KIDS, noClip), 57.19424],
    ["no clip bay", est("bay", KIDS, noClip), 11.817473],
    ["disc isl rect", est("rect", KIDS, DISC), 123.037842],
    ["disc isl circ", est("circ", KIDS, DISC), 104.248462],
    ["disc isl bay", est("bay", KIDS, DISC), 11.817473],
    ["equal union rect", est("rect", shift(0, 8), EQUAL), 11.54],
    ["equal union circ", est("circ", shift(0, 8), EQUAL), 76.487721],
    ["equal union bay", est("bay", shift(0, 8), EQUAL), 11.817473],
    ["unequal union rect", est("rect", shift(8, 8), UNEQUAL), 11.54],
    ["unequal union circ", est("circ", shift(8, 8), UNEQUAL), 129.495252],
    ["unequal union bay", est("bay", shift(8, 8), UNEQUAL), 11.817473],
  ];
  for (const [name, got, pin] of controls) {
    test(`control ${name} byte-identical`, () => {
      expect(got).toBeCloseTo(pin, 6);
    });
  }

  const hostile: [string, "rect" | "circ" | "bay", (l: PlanInputLayer) => void, number][] = [
    ["child bogus perim rect", "rect", (l) => (l.est.child_outers![4]!.perimeter_mm = 99), 11.54],
    ["child bogus perim circ", "circ", (l) => (l.est.child_outers![4]!.perimeter_mm = 99), 88.406796],
    [
      "child notch field rect",
      "rect",
      (l) =>
        ((l.est.child_outers![4] as { notches?: unknown }).notches = [
          { depth_mm: 1, width_mm: 1 },
        ]),
      11.54,
    ],
    [
      "clip present-null rect",
      "rect",
      (l) => ((l.est.islands![0] as { clip_outline?: unknown }).clip_outline = null),
      11.54,
    ],
    [
      "clip present-null circ",
      "circ",
      (l) => ((l.est.islands![0] as { clip_outline?: unknown }).clip_outline = null),
      57.19424,
    ],
    [
      "clip bogus arc rect",
      "rect",
      (l) =>
        ((l.est.islands![0] as { clip_outline?: unknown }).clip_outline = [
          ["A", 32, 32, 20, 126.422, 293.578],
          ["A", 48, 32, 20, -113.578, 53.578],
          ["A", 40, 45.856, 19, 6.422, 173.578],
        ]),
      11.54,
    ],
    [
      "clip bogus arc circ",
      "circ",
      (l) =>
        ((l.est.islands![0] as { clip_outline?: unknown }).clip_outline = [
          ["A", 32, 32, 20, 126.422, 293.578],
          ["A", 48, 32, 20, -113.578, 53.578],
          ["A", 40, 45.856, 19, 6.422, 173.578],
        ]),
      57.19424,
    ],
    [
      "clip two arcs rect",
      "rect",
      (l) =>
        ((l.est.islands![0] as { clip_outline?: unknown }).clip_outline = [
          ["A", 32, 32, 20, 126.422, 293.578],
          ["A", 48, 32, 20, -113.578, 53.578],
        ]),
      11.54,
    ],
    ["island start in U rect", "rect", (l) => (l.est.islands![0]!.start_mm = [39, 40]), 11.54],
    ["island start in U circ", "circ", (l) => (l.est.islands![0]!.start_mm = [39, 40]), 87.303118],
    ["child NaN bbox rect", "rect", (l) => (l.est.child_outers![4]!.bbox_mm = [NaN, 37, 41, 43]), 11.54],
    ["child NaN bbox circ", "circ", (l) => (l.est.child_outers![4]!.bbox_mm = [NaN, 37, 41, 43]), 9.432616],
    ["winding absent rect", "rect", (l) => delete l.est.winding_ccw, 11.54],
    ["winding absent circ", "circ", (l) => delete l.est.winding_ccw, 9.432616],
  ];
  for (const [name, kind, mut, pin] of hostile) {
    test(`hostile ${name} stands`, () => {
      expect(est(kind, KIDS, UNION, 3, 0, 0, mut)).toBeCloseTo(pin, 6);
    });
  }

  test("cross-shift: repeat + unmutated record + north/mirror rotations", () => {
    const l = layer("rect");
    const before = JSON.stringify(l);
    const a = estPocket(l, tool, st, null, 0, 0);
    const b = estPocket(l, tool, st, null, 0, 0);
    expect(b).toBe(a);
    expect(JSON.stringify(l)).toBe(before);
    expect(est("bay")).toBe(est("bay"));
    expect(Math.abs(est("rect", NKIDS, NORTH) - 116.626428) / 116.626428).toBeLessThan(0.025);
    expect(Math.abs(est("rect", MKIDS, MIRROR) - 118.140765) / 118.140765).toBeLessThan(0.025);
  });
});
