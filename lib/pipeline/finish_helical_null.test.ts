// estFinish loops helical reader + both estimators'
// loop_rings readers crash on hostile stored records
// (bogusstartnull §4.2, v426finishhelicalnull).
//
// Census on base ce75833 (EM6.35, pocket perim 250.8,
// 2 loops, shrink 16, depth 8; absent 15.274633, legit
// rings/loops 15.352486): estFinish loops null / 'ab' /
// {length:2} / [null,loop] crash ('e.loops.length' /
// 'reduce is not a function' / 'l.perimeter_mm');
// loop_rings null / 'ab' / {length:2} / [null,ring] crash
// identically in estFinish (vanishing reader first) and
// estProfile (helical reader; absent 27.102999, legit
// 27.115466 at depth 6); a null notch inside an otherwise
// consistent ring crashes the vanishing reader
// ('n.width_mm'). Wider than the brief: estFinish's
// island clip-proof loop_rings readers crash too —
// bounds loop [null,ring] 'ring.bbox_mm', container
// 5/{length:2} not-iterable, attributed reader 'ab'
// 'rings.map is not a function', single-loop provenance
// reader rings null/[null] 'rings0.length' /
// 'rings0[0].perim_mm' — and estProfile's lobe-split
// loop_rings reader shares the helical crash. Already
// nominal on base: container 5 (helical), string/number
// records, NaN/string perimeters, hostile start_mm beside
// legit perimeters (estFinish never reads starts — legit
// price unmoved). Stored bench job.json carry no
// loop_rings/loops records (5 jobs); the classifier emits
// object records with finite fields, so no legit price
// moves. Bogus records price the absent form exactly —
// never invented per-loop geometry.
//
// Run: bun test lib/pipeline/finish_helical_null.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp term; fresh-measured.
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estProfile,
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
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const stTabs = toolplanSettings({
  ...CFG,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
});
stTabs._part_z_top = {};
const tool = makeEndmill(6.35, st);

const ring = (perim_mm: number, shrink = 8) => ({
  perim_mm,
  shrink,
  notches: [] as unknown[],
  collapse_mm: 9999,
});
const loop = (perimeter_mm: number) => ({
  perimeter_mm,
  start_mm: [0, 0],
  offset_mm: [1, 0],
});
function layer(
  name: string,
  operation: PlanInputLayer["operation"],
  est: Record<string, unknown>,
  depth = 8,
): PlanInputLayer {
  return {
    layer: name,
    operation,
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  } as PlanInputLayer;
}
const base = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
const finish = (est: Record<string, unknown>) =>
  estFinish(layer("POCKET", "pocket", est), tool, st, []);
const profile = (est: Record<string, unknown>, depth = 6) =>
  estProfile(layer("THROUGH_CUT", "profile", est, depth), tool, st);

const bogusRings: [string, unknown][] = [
  ["null container", null],
  ["string container", "ab"],
  ["array-like container", { length: 2 }],
  ["number container", 5],
  ["null first ring", [null, ring(215.4)]],
  ["null second ring", [ring(35.4), null]],
  ["undefined ring", [undefined, ring(215.4)]],
  ["string ring", ["x", ring(215.4)]],
  ["number ring", [5, ring(215.4)]],
  ["string perim", [{ ...ring(35.4), perim_mm: "35.4" }, ring(215.4)]],
];
const bogusLoops: [string, unknown][] = [
  ["null container", null],
  ["string container", "ab"],
  ["array-like container", { length: 2 }],
  ["number container", 5],
  ["null first record", [null, loop(215.4)]],
  ["null second record", [loop(35.4), null]],
  ["undefined record", [undefined, loop(215.4)]],
  ["string record", ["x", loop(215.4)]],
  ["NaN perimeter", [{ perimeter_mm: NaN }, loop(215.4)]],
  ["string perimeter", [{ perimeter_mm: "35.4" }, loop(215.4)]],
];

describe("estFinish: bogus loops/loop_rings price the absent form", () => {
  const absent = finish(base);
  test("controls: absent / legit rings / legit loops", () => {
    expect(absent).toBeCloseTo(15.274633, 6);
    expect(finish({ ...base, loop_rings: [ring(35.4), ring(215.4)] }))
      .toBeCloseTo(15.352486, 6);
    expect(finish({ ...base, loops: [loop(35.4), loop(215.4)] }))
      .toBeCloseTo(15.352486, 6);
  });
  test("null notch in consistent rings: legit price, no crash", () => {
    expect(finish({
      ...base,
      loop_rings: [{ ...ring(35.4), notches: [null] }, ring(215.4)],
    })).toBeCloseTo(15.352486, 6);
  });
  test("hostile start_mm beside legit perimeters: legit price unmoved", () => {
    expect(finish({
      ...base,
      loops: [
        { perimeter_mm: 35.4, start_mm: null },
        { perimeter_mm: 215.4, start_mm: [1e9, 0] },
      ],
    })).toBeCloseTo(15.352486, 6);
  });
  for (const [name, v] of bogusRings) {
    test(`loop_rings ${name} = absent`, () => {
      expect(finish({ ...base, loop_rings: v })).toBe(absent);
    });
  }
  for (const [name, v] of bogusLoops) {
    test(`loops ${name} = absent`, () => {
      expect(finish({ ...base, loops: v })).toBe(absent);
    });
  }
  test("cross-shift: same est legit -> bogus -> legit across runs", () => {
    const est: Record<string, unknown> = {
      ...base,
      loop_rings: [ring(35.4), ring(215.4)],
    };
    const legit = finish(est);
    est.loop_rings = [null, ring(215.4)];
    expect(finish(est)).toBe(absent);
    est.loop_rings = [ring(35.4), ring(215.4)];
    expect(finish(est)).toBe(legit);
  });
});

describe("estProfile: bogus loop_rings price the absent form", () => {
  const absent = profile(base);
  test("controls: absent / legit rings", () => {
    expect(absent).toBeCloseTo(27.134563, 6);
    expect(profile({ ...base, loop_rings: [ring(35.4), ring(215.4)] }))
      .toBeCloseTo(27.147030185718666, 6);
  });
  for (const [name, v] of bogusRings) {
    test(`loop_rings ${name} = absent`, () => {
      expect(profile({ ...base, loop_rings: v })).toBe(absent);
    });
  }
  test("lobe-split reader: bogus rings = absent rings", () => {
    // Mixed wires (profile_tabbed_lobesplit form): pinched
    // dumbbell outline + null wire priced from loop_rings.
    const seg = (x1: number, y1: number, x2: number, y2: number) => ({
      kind: "line", p1: [x1, y1], p2: [x2, y2],
    });
    const small = [
      seg(0, 0, 6, 0), seg(6, 0, 6, 5), seg(6, 5, 9, 5),
      seg(9, 5, 9, 0), seg(9, 0, 15, 0), seg(15, 0, 15, 12),
      seg(15, 12, 0, 12), seg(0, 12, 0, 0),
    ];
    const lobe = {
      perimeter_mm: 126, loop_count: 2, shrink: 12.566,
      loop_outlines: [small, null],
    };
    const bare = estProfile(
      layer("THROUGH_CUT", "profile", lobe, 10), tool, stTabs);
    for (const v of [null, "ab", [ring(78, 4.566), null]]) {
      expect(estProfile(
        layer("THROUGH_CUT", "profile", { ...lobe, loop_rings: v }, 10),
        tool, stTabs)).toBe(bare);
    }
  });
});

describe("estFinish clip-proof readers: bogus loop_rings = absent", () => {
  const isl = {
    perim_mm: 40, bbox_mm: [10, 10, 20, 20], start_mm: [10, 15],
    outward_mm: [1, 0], loop_index: 0, wall_gap_mm: 0.5,
  };
  const child = {
    perimeter_mm: 80, bbox_mm: [30, 30, 50, 50],
    start_mm: [30, 40], shrink: 8,
  };
  const clipBase = {
    ...base, island_count: 1, islands: [isl], child_outers: [child],
  };
  const absent = finish(clipBase);
  test("control: absent rings", () => {
    expect(absent).toBeCloseTo(24.868387, 6);
  });
  for (const [name, v] of bogusRings) {
    test(`clip loop_rings ${name} = absent`, () => {
      expect(finish({ ...clipBase, loop_rings: v })).toBe(absent);
    });
  }
  const single = {
    perimeter_mm: 120, loop_count: 1, shrink: 8,
    bbox_mm: [0, 0, 100, 100], island_count: 1,
    islands: [{ ...isl, bbox_mm: [35, 35, 45, 45] }],
    child_outers: [child],
  };
  const singleAbsent = finish(single);
  test("control: single-loop absent rings", () => {
    expect(singleAbsent).toBeCloseTo(4.619432, 6);
  });
  for (const [name, v] of [
    ["null container", null],
    ["null ring", [null]],
    ["string container", "a"],
    ["number container", 5],
  ] as [string, unknown][]) {
    test(`single loop_rings ${name} = absent`, () => {
      expect(finish({ ...single, loop_rings: v })).toBe(singleAbsent);
    });
  }
});
