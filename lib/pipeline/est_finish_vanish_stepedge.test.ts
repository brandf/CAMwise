// Step-edge rescue of a vanishing finish loop
// (islandvanishloopattr §4.2, v426vanishstepedge).
//
// Census §0 (battery log, base 22204d8, EM6.35 toolR 3.175):
// the collapse proof in estFinish drops a vanishing pocket
// loop's flat + entry regardless of siblings, but the
// generator's F13 step overcut can make such a loop fly: a
// circle r3 (collapse 3.0 <= toolR, uniform offset null)
// surrounded by a deeper annulus sharing its whole arc flies
// the offset-0 ring r3 (buildPocket finish: 5 moves, helical
// + flat arcs, no skip; annulus width 0.5 flies r0.325,
// width 0.1 flies nothing — extent must exceed
// toolR - collapse). A two-arc lens likewise flies whole-
// surround. Line-shared forms do NOT rescue: rect 20x6 with
// a deeper sibling on one/both long walls, a short wall, or
// part of a long wall flies 0 (the shared interval is
// shortened by toolR at each end and the uniform-offset
// shoulders cross the opposite wall's offset), and stadium /
// rounded-rect / polygon surrounds fly 0. Stored records
// (perim/shrink/collapse/bbox) cannot distinguish the arc
// loop that flies from the rect that does not, so the guard
// mirrors the island-clip step-edge guard: a qualifying
// sibling that could share the loop's boundary (bbox
// touching/overlapping/containing the loop bbox, invalid
// bbox, or unknown sibling set) blocks the drop and the loop
// prices at the offset-0 bound — flat perim_i (the ring
// offset is in [0, toolR], so its length is at most the
// outline perimeter for shrink >= 0) + hypot(perim_i, depth)
// helical + one entry. The rect form over-prices by that
// bound (the clip guard's phantom class); the circle form
// prices its flown contour exactly at full extent. No
// sibling / far / shallower / other-part / own-deeper-layer
// (same outline: the march exits at once) / outline-profile
// (strictly containing the merged bbox: its boundary cannot
// touch a loop inside it) siblings keep the drop, as does a
// through-cut (buildProfile has no F13 deeper regions).
// Planner reachability is nil today (finishVariant's
// min-width gate + smaller finish tool; bull-nose same dia
// as a fitting rough) — estimator exactness on
// fresh/hand records, stored five-job census 0 loop_rings.
//
// Run: bun test lib/pipeline/est_finish_vanish_stepedge.test.ts
import { describe, test, expect } from "bun:test";
import { buildPocket, pocketRings } from "../execution/toolpaths.ts";
import { loopPoints } from "../geometry/index.ts";
import {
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
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
// EM6.35: feed 30, plunge 10, toolR 3.175, gap 5, depth 8:
// one entry bundle 0.960 s, each extra entered contour +0.960.
const tool = makeEndmill(6.35, st);
const ENTRY = 0.96;
const bound = (perim: number) =>
  (perim + Math.hypot(perim, 8)) / 30 + ENTRY;

type Bbox = [number, number, number, number];
function layer(
  name: string,
  operation: PlanInputLayer["operation"],
  est: PlanInputLayer["est"],
  extra: Partial<PlanInputLayer> = {},
): PlanInputLayer {
  return {
    layer: name,
    operation,
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    floor_z: 0,
    est: { depth_mm: 8, ...est },
    ...extra,
  };
}
// Circle r3: perim 18.850, shrink 2*pi, collapse 3.0.
const CIRC: PlanInputLayer["est"] = {
  perimeter_mm: 18.85,
  loop_count: 1,
  shrink: 6.283,
  bbox_mm: [-3, -3, 3, 3],
  loop_rings: [{
    perim_mm: 18.85, shrink: 6.283, notches: [], collapse_mm: 3.0,
    bbox_mm: [-3, -3, 3, 3] as Bbox,
  }],
};
const circ = (est: PlanInputLayer["est"] = CIRC) => layer("POCKET", "pocket", est);
const deeper = (bbox: Bbox | null, extra: Partial<PlanInputLayer> = {}) =>
  layer("DEEP", "pocket",
    { perimeter_mm: 240, loop_count: 1, shrink: 8, bbox_mm: bbox },
    { floor_z: -5, ...extra });
const ANNULUS = deeper([-30, -30, 30, 30]);

describe("generator: whole-arc step edge rescues a vanishing loop", () => {
  const circle = {
    layer: "L", closed: true,
    segs: [{ kind: "arc", c: { x: 0, y: 0 }, r: 3, a0: 0, a1: Math.PI * 2, ccw: true }],
  };
  const geom = { loop: circle, pts: loopPoints(circle as never), islands: [] };
  const annulus = {
    name: "deep",
    pts: [{ x: -30, y: -30 }, { x: 30, y: -30 }, { x: 30, y: 30 }, { x: -30, y: 30 }],
    islands: [loopPoints(circle as never)],
  };
  test("circle r3 + deeper annulus flies the offset-0 ring; alone vanishes", () => {
    const rescued = pocketRings(geom as never, 3.175, 2.54, 3.175, 3.175, [annulus] as never);
    expect(rescued.rings.length).toBe(1);
    expect(rescued.rings[0]!.overcut).toBe(true);
    const plain = pocketRings(geom as never, 3.175, 2.54, 3.175, 3.175, undefined as never);
    expect(plain.rings.length).toBe(0);
    const EM = {
      id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
      plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54,
    };
    const entries = buildPocket(
      { layer: "POCKET", operation: "pocket", part: "P01", start_depth: 0, cut_depth: 8, floor_z: 0 } as never,
      { operation: "pocket", kind: "finish", layer: "POCKET", tool_id: "EM6.35", allowance_mm: 0, tabs: null } as never,
      EM as never, { name: "P01", z_top: 8, top_z: 8 } as never, 13,
      [circle] as never, undefined, null, [annulus] as never, [] as never,
    );
    expect(entries.flatMap((e) => e.moves).length).toBe(5);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
  });
  test("rect 20x6 + deeper long wall does not rescue (shoulders cross)", () => {
    const rect = {
      layer: "L", closed: true,
      segs: [
        { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
        { kind: "line", p1: { x: 20, y: 0 }, p2: { x: 20, y: 6 } },
        { kind: "line", p1: { x: 20, y: 6 }, p2: { x: 0, y: 6 } },
        { kind: "line", p1: { x: 0, y: 6 }, p2: { x: 0, y: 0 } },
      ],
    };
    const g = { loop: rect, pts: loopPoints(rect as never), islands: [] };
    const south = { name: "deep", pts: [{ x: 0, y: -20 }, { x: 20, y: -20 }, { x: 20, y: 0 }, { x: 0, y: 0 }] };
    const north = { name: "deepB", pts: [{ x: 0, y: 6 }, { x: 20, y: 6 }, { x: 20, y: 26 }, { x: 0, y: 26 }] };
    for (const d of [[south], [south, north]]) {
      expect(pocketRings(g as never, 3.175, 2.54, 3.175, 3.175, d as never).rings.length).toBe(0);
    }
  });
});

describe("estFinish: sibling-aware vanishing-loop proof", () => {
  test("deeper annulus sibling guards the drop: offset-0 bound", () => {
    expect(estFinish(circ(), tool, st, [ANNULUS])).toBeCloseTo(bound(18.85), 9);
  });
  test("unknown siblings guard (clip-guard precedent)", () => {
    expect(estFinish(circ(), tool, st, undefined)).toBeCloseTo(bound(18.85), 9);
  });
  test("invalid-bbox qualifying sibling guards", () => {
    expect(estFinish(circ(), tool, st, [deeper(null)])).toBeCloseTo(bound(18.85), 9);
    expect(
      estFinish(circ(), tool, st, [deeper([NaN, 0, 10, 10] as Bbox)]),
    ).toBeCloseTo(bound(18.85), 9);
  });
  test("touching deeper sibling guards (rect form: bound is the phantom cap)", () => {
    // Rect 20x6, deeper on the south wall: generator flies 0
    // (above), records cannot rule out the arc form, so the
    // price is the offset-0 bound and no more.
    const rect = layer("POCKET", "pocket", {
      perimeter_mm: 52, loop_count: 1, shrink: 8, bbox_mm: [0, 0, 20, 6],
      loop_rings: [{
        perim_mm: 52, shrink: 8, notches: [], collapse_mm: 3.0,
        bbox_mm: [0, 0, 20, 6] as Bbox,
      }],
    });
    expect(estFinish(rect, tool, st, [deeper([0, -20, 20, 0])]))
      .toBeCloseTo(bound(52), 9);
    expect(estFinish(rect, tool, st, [])).toBe(0);
  });
  test("multi-loop: rescued vanishing loop + clean loop, per-loop guard", () => {
    const multi = layer("POCKET", "pocket", {
      perimeter_mm: 258.85, loop_count: 2, shrink: 14.283,
      bbox_mm: [-3, -3, 150, 20],
      loop_rings: [
        { perim_mm: 18.85, shrink: 6.283, notches: [], collapse_mm: 3.0, bbox_mm: [-3, -3, 3, 3] as Bbox },
        { perim_mm: 240, shrink: 8, notches: [], collapse_mm: 9999, bbox_mm: [50, 0, 150, 20] as Bbox },
      ],
    });
    // Flat: clean contour 214.6 + rescued perim 18.85.
    // Helical: per-loop hypot (helicalunequal) — clean
    // hypot(214.6, 8), rescued hypot(perim, depth) in place
    // of its non-positive contour_i share. Two entries.
    const got = estFinish(multi, tool, st, [ANNULUS]);
    expect(got).toBeCloseTo(
      (214.6 + 18.85 + Math.hypot(214.6, 8) + Math.hypot(18.85, 8)) / 30
        + 2 * ENTRY,
      6,
    );
    // A deeper sibling near only the clean loop does not
    // guard the vanishing loop's drop (ring bbox places it).
    const nearClean = deeper([150, 0, 190, 20]);
    const dropped = estFinish(multi, tool, st, [nearClean]);
    expect(dropped).toBeCloseTo(estFinish(multi, tool, st, []), 9);
    expect(got).toBeGreaterThan(dropped);
  });
  test("no ring bbox: merged bbox places the loop (over-approx)", () => {
    const noRingBox = circ({
      ...CIRC,
      loop_rings: [{ perim_mm: 18.85, shrink: 6.283, notches: [], collapse_mm: 3.0 }],
    });
    expect(estFinish(noRingBox, tool, st, [ANNULUS])).toBeCloseTo(bound(18.85), 9);
    expect(estFinish(noRingBox, tool, st, [deeper([100, 100, 160, 160])])).toBe(0);
  });
  test("single-loop contourPerim <= 0 without records guards the same way", () => {
    const noRings = circ({
      perimeter_mm: 18.85, loop_count: 1, shrink: 6.283, bbox_mm: [-3, -3, 3, 3],
    });
    expect(estFinish(noRings, tool, st, [ANNULUS])).toBeCloseTo(bound(18.85), 9);
    expect(estFinish(noRings, tool, st, [])).toBe(0);
  });
  test("controls: drop stands without a possible step edge", () => {
    expect(estFinish(circ(), tool, st, [])).toBe(0);
    // Far deeper sibling cannot share the boundary.
    expect(estFinish(circ(), tool, st, [deeper([100, 100, 160, 160])])).toBe(0);
    // Shallower / same-floor pocket cannot overcut.
    expect(estFinish(circ(), tool, st, [deeper([-30, -30, 30, 30], { floor_z: 5 })])).toBe(0);
    expect(estFinish(circ(), tool, st, [deeper([-30, -30, 30, 30], { floor_z: 0 })])).toBe(0);
    // Other part.
    expect(estFinish(circ(), tool, st, [deeper([-30, -30, 30, 30], { part: "P02" })])).toBe(0);
    // Hostile floor: NaN is not strictly deeper.
    expect(estFinish(circ(), tool, st, [deeper([-30, -30, 30, 30], { floor_z: NaN })])).toBe(0);
    // Own deeper layer (same outline identity): march exits.
    const own = layer("DEEP", "pocket",
      { perimeter_mm: 18.85, loop_count: 1, shrink: 6.283, bbox_mm: [-3, -3, 3, 3] },
      { floor_z: -5 });
    expect(estFinish(circ(), tool, st, [own])).toBe(0);
    // Outline profile strictly containing the merged bbox.
    const outline = layer("PROFILE_THRU", "profile",
      { perimeter_mm: 240, loop_count: 1, shrink: 8, bbox_mm: [-30, -30, 30, 30] });
    expect(estFinish(circ(), tool, st, [outline])).toBe(0);
    // A profile whose bbox reaches the loop without strictly
    // containing the merged bbox can share its boundary.
    const slotProfile = layer("SLOT", "profile",
      { perimeter_mm: 240, loop_count: 1, shrink: 8, bbox_mm: [-3, -30, 30, 30] });
    expect(estFinish(circ(), tool, st, [slotProfile])).toBeCloseTo(bound(18.85), 9);
  });
  test("through-cut vanishing loop: no F13, drop stands beside a sibling", () => {
    const tc = layer("THROUGH_CUT", "profile", CIRC);
    expect(estFinish(tc, tool, st, [ANNULUS])).toBe(0);
    expect(estFinish(tc, tool, st, undefined)).toBe(0);
  });
  test("hostile records never invent more than the bound", () => {
    // Fabricated huge sibling bbox: still only the perim bound.
    expect(estFinish(circ(), tool, st, [deeper([-1e6, -1e6, 1e6, 1e6])]))
      .toBeCloseTo(bound(18.85), 9);
    // Bogus collapse proves no vanishing: price as today
    // beside the sibling (contourPerim <= 0 single loop: 0).
    const bogus = circ({
      ...CIRC,
      loop_rings: [{ perim_mm: 18.85, shrink: 6.283, notches: [], collapse_mm: NaN, bbox_mm: [-3, -3, 3, 3] as Bbox }],
    });
    expect(estFinish(bogus, tool, st, [ANNULUS]))
      .toBe(estFinish(bogus, tool, st, []));
  });
  test("island + child-host composition stands", () => {
    // Island inside the vanishing loop prices as today in
    // this tree (islandvanishloopattr drops it beside the
    // main drop on the composed tree — all-vanishing +
    // island reads 0 there; the guard must compose there
    // too, battery §4). Rescued main + island both price.
    const isl = {
      perim_mm: 6.283, bbox_mm: [-1, -1, 1, 1] as Bbox,
      start_mm: [1, 0] as [number, number],
      outward_mm: [1, 0] as [number, number],
      loop_index: 0,
    };
    const withIsl = circ({ ...CIRC, islands: [isl], island_count: 1 });
    const islContour = 6.283 + 2 * Math.PI * 3.175;
    const islPrice = (islContour + Math.hypot(islContour, 8)) / 30;
    expect(estFinish(withIsl, tool, st, [ANNULUS]))
      .toBeCloseTo(bound(18.85) + islPrice + ENTRY, 6);
    // Child-host drop unmoved: a vanishing child prices
    // nothing beside a deeper sibling (brief hostile case).
    const withChild = layer("POCKET", "pocket", {
      perimeter_mm: 240, loop_count: 1, shrink: 8, bbox_mm: [0, 0, 100, 20],
      child_outers: [{
        perimeter_mm: 52, shrink: 8, collapse_mm: 3.0,
        bbox_mm: [10, 5, 30, 11] as Bbox,
        start_mm: [10, 5] as [number, number],
      }],
    });
    expect(estFinish(withChild, tool, st, [deeper([0, -20, 100, 0])]))
      .toBe(estFinish(withChild, tool, st, []));
  });
  test("cross-shift: sibling order / repeated calls are stable, no mutation", () => {
    const sibs = [deeper([100, 100, 160, 160]), ANNULUS];
    const snapshot = JSON.stringify(sibs);
    const a = estFinish(circ(), tool, st, sibs);
    const b = estFinish(circ(), tool, st, [...sibs].reverse());
    const c = estFinish(circ(), tool, st, sibs);
    expect(a).toBe(b);
    expect(a).toBe(c);
    expect(JSON.stringify(sibs)).toBe(snapshot);
  });
});
