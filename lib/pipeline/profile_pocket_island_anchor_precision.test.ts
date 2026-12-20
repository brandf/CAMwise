// V4.26 profilepocketislandanchor3dp (facinganchor3dp /
// descriptorbbox3dp residual): facing anchors, descriptors
// and bbox/shrink are exact, but profile/pocket/island
// anchors still emit/copy at 3 dp — pocket loop_rings
// start/outward/offset, island start/outward, child start,
// pocket outer start_mm, through-cut loops start/offset,
// profile farthest start/outward + profile_anchors — and
// layout() re-rounds every translated anchor to 3 dp.
//
// Census (Dec 17, 2026, base 358f1294; battery log §0):
// general rotated rects x 6 dias (7200 cases, exact vs
// 3 dp anchors, all other est fields identical): anchor
// shift <= 0.0007 mm, entry/exit shift <= 0.0289 mm (the
// pocket exit march amplifies the offset-direction error:
// start - (wallOff+march)*v), est delta <= 2.9e-14 s —
// continuous pricing is immaterial. The gates are not:
// - Filled-pocket corner gate (estPocketFilled sequence
//   rotation + entryExit filled identity, both
//   |start-bbox corner| <= 0.01 against the EXACT bbox):
//   a start truly 0.0104 mm from the BR corner rounds to
//   exactly 0.01 and flips rotation on — two-top 300x40
//   estPocket 597.844 -> 601.197 (+3.352 s), entry/exit
//   centroid (150,20) -> sequence (220.835,36.825) /
//   (281.585,18.415). Sweep dx in [0.008,0.012]: 250/2000
//   flips > 0.1 s. The reverse flip (truly inside the
//   gate, rounded out) is the same band.
// - Coincident-loop equality (estProfile tabbed
//   coincident skip + start drop, equal start_mm AND
//   offset_mm): two distinct wires 0.00009 mm apart in
//   start and offset round to equal records and price
//   the phantom coincident skip — 66.869 -> 63.089
//   (-3.780 s). Truly coincident starts round identically,
//   so exact emission loses no true positive.
// - Island/child general forms: estPocket/estFinish
//   delta 0 in the census forms (start is continuous /
//   unread there); the child rect-corner gate
//   (|start-bbox corner| <= 0.01) is the same band shape.
// - Stored five-job records carry NO anchors at all
//   (scanned job.json x5) — replan pins cannot move from
//   emission; old 3 dp records price exactly as before
//   (the record is the record).
// Fix (M2): anchors emit exact like facing (helper
// defaults flip to exact; profileFarthestMm exact),
// layout translation unrounded for every anchor surface;
// merge/fix-up copies already carry records raw. Old
// estimates carrying 3 dp anchors price exactly as
// before at the same placement (only emission and the
// layout shift change).
//
// Run: bun test lib/pipeline/profile_pocket_island_anchor_precision.test.ts
import { describe, test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  entryExit,
  estPocket,
  estProfile,
  makeEndmill,
  toolplanSettings,
  type AssignedEntry,
  type PlanInputLayer,
} from "./toolplan.ts";
import {
  loopOffsetDirMm,
  loopStartMm,
  loopStartOutwardMm,
  mergeLayerEstimate,
  profileFarthestMm,
} from "./classify.ts";
import { layout, translateProfileAnchors } from "./stages.ts";
import {
  translateChildOuters,
  translateIslands,
  translateLoopRings,
} from "./nested_bbox.ts";
import { jobDirFromPath } from "../model/job-store.ts";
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
const SETTINGS = toolplanSettings(CFG);
(SETTINGS as { _part_z_top?: unknown })._part_z_top = {};
const r3 = (v: number) => Math.round(v * 1000) / 1000;

// General-coordinate rect wire (start = first vertex).
const X0 = 0.123456789;
const Y0 = 0.234567891;
const X1 = 120.123456789;
const Y1 = 80.234567891;
const PTS: Pt[] = [
  { x: X0, y: Y0 },
  { x: X1, y: Y0 },
  { x: X1, y: Y1 },
  { x: X0, y: Y1 },
];
const SEGS: ClassSeg[] = PTS.map((p, i) => ({
  kind: "line",
  p1: p,
  p2: PTS[(i + 1) % 4]!,
}));

function layer(op: string, est: Record<string, unknown>): PlanInputLayer {
  return {
    layer: "L",
    part: "P",
    operation: op,
    start_depth: 0,
    cut_depth: 6,
    est,
  } as PlanInputLayer;
}
function entry(op: string, est: Record<string, unknown>): AssignedEntry {
  return {
    layer: "L",
    operation: op,
    tool: makeEndmill(6.35, SETTINGS),
    tool_id: "EM6.35",
    kind: "endmill",
    note: "",
    seconds: 100,
    allowance_mm: 0,
    overcut_mm_per_side: 0,
    depends_on_entry: null,
    _L: layer(op, est),
  } as AssignedEntry;
}

describe("profile/pocket/island anchors exact (v426profilepocketislandanchor3dp)", () => {
  test("emission helpers default exact (pocket/island/child/through-cut sites)", () => {
    expect(loopStartMm(SEGS)).toEqual([X0, Y0]);
    const [start, outward] = loopStartOutwardMm(SEGS, PTS);
    expect(start).toEqual([X0, Y0]);
    // CCW rect, start BL, travel +x: outward (0,-1) exact.
    expect(outward).toEqual([0, -1]);
    // Corner offset v = uPrev + uNext = (-1,-1) exact.
    expect(loopOffsetDirMm(SEGS, PTS)).toEqual([-1, -1]);
    // Lone circle: east point exact, not 3 dp.
    const circ: ClassSeg[] = [
      { kind: "circle", c: { x: 40.123456789, y: 35.987654321 }, r: 21.345678912 },
    ];
    expect(loopStartMm(circ)).toEqual([40.123456789 + 21.345678912, 35.987654321]);
    // Explicit 3 dp form still available (old-record model).
    expect(loopStartMm(SEGS, false)).toEqual([r3(X0), r3(Y0)]);
  });

  test("profile farthest anchor exact (start + outward)", () => {
    const a = profileFarthestMm(SEGS, PTS)!;
    // Farthest tied corner picked by the traversal rule;
    // whichever corner, its coords are the exact vertex
    // and the outward is the exact unit radial.
    expect(PTS.some((p) => p.x === a.start_mm[0] && p.y === a.start_mm[1])).toBe(true);
    const cx = (X0 + X1) / 2;
    const cy = (Y0 + Y1) / 2;
    const dx = a.start_mm[0] - cx;
    const dy = a.start_mm[1] - cy;
    const m = Math.hypot(dx, dy);
    expect(a.outward_mm[0]).toBeCloseTo(dx / m, 12);
    expect(a.outward_mm[1]).toBeCloseTo(dy / m, 12);
    const circ: ClassSeg[] = [
      { kind: "circle", c: { x: 40.123456789, y: 35.987654321 }, r: 21.345678912 },
    ];
    expect(profileFarthestMm(circ, PTS)).toEqual({
      start_mm: [40.123456789 + 21.345678912, 35.987654321],
      outward_mm: [1, 0],
    });
  });

  test("filled corner gate: exact start outside 0.01 does not rotate", () => {
    // two-top 300x40 (filled_seq_rotation form). Start
    // truly 0.0104 mm from the BR corner: exact record
    // prices the BL order + centroid entry/exit; the
    // 3 dp record (299.99, 0) sits exactly on the gate
    // and flips rotation + sequence anchors on. The
    // 3 dp price is the old-record price, pinned as-is.
    const ledges: [number, number, number, number][] = [
      [74, 36, 76, 40],
      [224, 36, 226, 40],
    ];
    const notches = ledges.map(([x0, y0, x1, y1]) => ({
      width_mm: 2,
      mouth_mm: 2,
      orig_mm: 10,
      bbox_mm: [x0, y0, x1, y1] as [number, number, number, number],
    }));
    const est = (start: [number, number]) => ({
      area_mm2: 11984,
      perimeter_mm: 696,
      min_width_mm: 40,
      depth_mm: 6,
      bbox_mm: [0, 0, 300, 40],
      shrink: 8,
      loop_count: 1,
      notches,
      loop_rings: [
        { perim_mm: 696, shrink: 8, notches, collapse_mm: 20, start_mm: start },
      ],
    });
    const tool = makeEndmill(6.35, SETTINGS);
    const exact = est([299.9896, 0.0004]);
    const rounded = est([299.99, 0]);
    expect(estPocket(layer("pocket", exact), tool, SETTINGS)).toBeCloseTo(
      597.8444098791107,
      9,
    );
    expect(estPocket(layer("pocket", rounded), tool, SETTINGS)).toBeCloseTo(
      601.1965719151779,
      9,
    );
    expect(entryExit(entry("pocket", exact))).toEqual({
      entry: [150, 20],
      exit: [150, 20],
    });
    expect(entryExit(entry("pocket", rounded))).toEqual({
      entry: [220.835, 36.825],
      exit: [281.585, 18.415],
    });
  });

  test("coincident-loop equality: distinct exact starts do not skip", () => {
    const tc = (
      s1: [number, number],
      o1: [number, number],
      s2: [number, number],
      o2: [number, number],
    ) => ({
      perimeter_mm: 360,
      min_width_mm: 20,
      depth_mm: 12,
      shrink: 8,
      loop_count: 2,
      loop_rings: [
        { perim_mm: 180, shrink: 8, notches: [], collapse_mm: 20 },
        { perim_mm: 180, shrink: 8, notches: [], collapse_mm: 20 },
      ],
      loops: [
        { min_width_mm: 20, perimeter_mm: 180, start_mm: s1, offset_mm: o1 },
        { min_width_mm: 20, perimeter_mm: 180, start_mm: s2, offset_mm: o2 },
      ],
    });
    const s1: [number, number] = [10.0004, 20.0004];
    const o1: [number, number] = [-0.70710678, 0.70710678];
    const s2: [number, number] = [10.00049, 20.00049];
    const o2: [number, number] = [-0.70710629, 0.70710629];
    const tool = makeEndmill(6.35, SETTINGS);
    // Distinct wires: no coincident skip/drop.
    expect(estProfile(layer("profile", tc(s1, o1, s2, o2)), tool, SETTINGS)).toBeCloseTo(
      66.9010125180738, // +2x capramp3d contours
      9,
    );
    // The 3 dp records are equal — the old-record price
    // (phantom coincident) stands for old estimates.
    const r = (p: [number, number]): [number, number] => [r3(p[0]), r3(p[1])];
    expect(
      estProfile(layer("profile", tc(r(s1), r(o1), r(s2), r(o2))), tool, SETTINGS),
    ).toBeCloseTo(63.12099469898292, 9);
    // Truly coincident exact starts still skip.
    expect(estProfile(layer("profile", tc(s1, o1, s1, o1)), tool, SETTINGS)).toBeCloseTo(
      63.12099469898292, // +2x capramp3d
      9,
    );
  });

  test("merge copies anchors raw (first side + concat surfaces)", () => {
    const e0: Record<string, unknown> = {
      area_mm2: 100,
      perimeter_mm: 40,
      start_mm: [X0, Y0],
      outward_mm: [-0.8320502943378437, 0.5547001962252291],
      profile_anchors: [[X0, Y1, -0.8320502943378437, 0.5547001962252291]],
      loops: [{ min_width_mm: 20, perimeter_mm: 180, start_mm: [X0, Y0], offset_mm: [-1, -1] }],
      loop_rings: [
        { perim_mm: 180, shrink: 8, notches: [], start_mm: [X0, Y0], outward_mm: [0, -1], offset_mm: [-1, -1] },
      ],
    };
    mergeLayerEstimate(e0 as never, {
      area_mm2: 100,
      perimeter_mm: 40,
      start_mm: [1.123456789, 2.234567891],
      outward_mm: [1, 0],
      profile_anchors: [[1.123456789, 2.234567891, 1, 0]],
      loops: [{ min_width_mm: 20, perimeter_mm: 180, start_mm: [1.123456789, 2.234567891], offset_mm: [1, 0] }],
      loop_rings: [
        { perim_mm: 180, shrink: 8, notches: [], start_mm: [1.123456789, 2.234567891], outward_mm: [1, 0], offset_mm: [1, 0] },
      ],
    } as never);
    expect(e0.start_mm).toEqual([X0, Y0]);
    expect(e0.profile_anchors).toEqual([
      [X0, Y1, -0.8320502943378437, 0.5547001962252291],
      [1.123456789, 2.234567891, 1, 0],
    ]);
    expect((e0.loops as { start_mm: unknown }[])[1]!.start_mm).toEqual([
      1.123456789,
      2.234567891,
    ]);
    expect((e0.loop_rings as { start_mm: unknown }[])[1]!.start_mm).toEqual([
      1.123456789,
      2.234567891,
    ]);
  });

  test("layout translation unrounded for every anchor surface", () => {
    const dx = 10.0004;
    const dy = 20.0006;
    expect(translateProfileAnchors([[X0, Y1, -0.8320502943378437, 0.5547001962252291]], dx, dy)).toEqual([
      [X0 + dx, Y1 + dy, -0.8320502943378437, 0.5547001962252291],
    ]);
    const isl = translateIslands(
      [{ perim_mm: 94.248, bbox_mm: [45, 25, 75, 55], start_mm: [75.123456789, 40.234567891], outward_mm: [1, 0] }] as never,
      dx,
      dy,
    );
    expect(isl[0]!.start_mm).toEqual([75.123456789 + dx, 40.234567891 + dy]);
    const child = translateChildOuters(
      [{ bbox_mm: [50, 30, 70, 50], perimeter_mm: 80, shrink: 8, start_mm: [50.123456789, 30.234567891] }] as never,
      dx,
      dy,
    );
    expect(child[0]!.start_mm).toEqual([50.123456789 + dx, 30.234567891 + dy]);
    const rings = translateLoopRings(
      [{ perim_mm: 180, shrink: 8, notches: [], start_mm: [X0, Y0], outward_mm: [0, -1], offset_mm: [-1, -1] }] as never,
      dx,
      dy,
    );
    expect(rings[0]!.start_mm).toEqual([X0 + dx, Y0 + dy]);

    // Full layout(): profile/pocket start_mm and
    // through-cut loops[].start_mm shift unrounded too.
    const config = {
      clamp_margin_mm: 15,
      material: null,
      cut_direction: null,
      web_min_mm: 5,
      pin_clearance_mm: 3,
      pin_diameter_mm: 6,
      toolplan: CFG,
    } as never;
    const anchorEst = {
      area_mm2: 9600,
      perimeter_mm: 400,
      min_width_mm: 80,
      bbox_mm: [X0, Y0, X1, Y1],
      start_mm: [X0, Y1],
      outward_mm: [-0.8320502943378437, 0.5547001962252291],
      profile_anchors: [[X0, Y1, -0.8320502943378437, 0.5547001962252291]],
      loops: [{ min_width_mm: 20, perimeter_mm: 180, start_mm: [X0, Y0], offset_mm: [-1, -1] }],
    };
    const job = {
      flags: [],
      parts: [
        {
          name: "P01",
          footprint_mm: [120, 80],
          z_top: 10,
          stock: { x_min: 0, y_min: 0, x_max: 120, y_max: 80, z_min: 0, z_max: 10 },
          holes: [],
        },
      ],
      layers: [
        { layer: "P01__PROFILE_THRU", part: "P01", operation: "profile", start_depth: 0, cut_depth: 10, segment_count: 8, est: { ...anchorEst } },
        { layer: "P01__POCKET", part: "P01", operation: "pocket", start_depth: 0, cut_depth: 5, segment_count: 4, est: { ...anchorEst } },
      ],
    } as never;
    const dir = jobDirFromPath(mkdtempSync(join(tmpdir(), "ppia-anchor-")));
    const out = layout({ config, dir, kernel: null } as never, job, {});
    const pdx = out.parts[0]!.stock.x_min;
    const pdy = out.parts[0]!.stock.y_min;
    for (const op of ["profile", "pocket"]) {
      const est = out.layers.find((l) => l.operation === op)!.est as Record<string, unknown>;
      expect((est.start_mm as number[])[0]).toBe(X0 + pdx);
      expect((est.start_mm as number[])[1]).toBe(Y1 + pdy);
      expect((est.profile_anchors as number[][])[0]![0]).toBe(X0 + pdx);
      expect((est.loops as { start_mm: number[] }[])[0]!.start_mm[0]).toBe(X0 + pdx);
      expect((est.loops as { start_mm: number[] }[])[0]!.start_mm[1]).toBe(Y0 + pdy);
    }
  });
});
