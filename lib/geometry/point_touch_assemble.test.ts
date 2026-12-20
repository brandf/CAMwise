// Point-touching outlines in generator assembly
// (sharedstepchild §4.5 / sharedstepexpandnull §4.6): two
// lobes touching at one point (pinch/tangent, no proper
// crossing) chain straightest-through the junction into a
// single figure-eight whose lobe areas cancel, and the
// zero-area sliver filter then drops the whole outline —
// a point-touching deeper pocket vanishes before step
// overcut ever sees it. Tangent circles survive assembly
// but nestingDepth probes only the first point, which lies
// on the other circle's boundary and ray-casts as inside,
// so the second lobe groups as an island of the first.
import { describe, expect, test } from "bun:test";
import { areaOf, assemble, loopPoints, type Loop, type Seg } from "./loops.ts";
import { groupLoopsByNesting, stepDeeperRegions, stepOvercutOffsets } from "./step_overcut.ts";

const L = (x1: number, y1: number, x2: number, y2: number): Seg => ({
  kind: "line",
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});
const rect = (x0: number, y0: number, x1: number, y1: number): Seg[] => [
  L(x0, y0, x1, y0),
  L(x1, y0, x1, y1),
  L(x1, y1, x0, y1),
  L(x0, y1, x0, y0),
];
const cw = (segs: Seg[]): Seg[] =>
  [...segs].reverse().map((s) => (s.kind === "line" ? L(s.p2.x, s.p2.y, s.p1.x, s.p1.y) : s));
const circ = (cx: number, cy: number, r: number): Seg[] => [
  { kind: "arc", c: { x: cx, y: cy }, r, a0: 0, a1: Math.PI, ccw: true },
  { kind: "arc", c: { x: cx, y: cy }, r, a0: Math.PI, a1: 2 * Math.PI, ccw: true },
];
const areas = (loops: Loop[]): number[] =>
  loops.map((l) => Math.round(areaOf(loopPoints(l)) * 100) / 100).sort((a, b) => a - b);
const shift = (segs: Seg[], dx: number, dy: number): Seg[] =>
  segs.map((s) =>
    s.kind === "line"
      ? L(s.p1.x + dx, s.p1.y + dy, s.p2.x + dx, s.p2.y + dy)
      : { ...s, c: { x: s.c.x + dx, y: s.c.y + dy } },
  );

describe("point-touching outline assembly", () => {
  test("corner-touching squares assemble as two CCW loops, two regions", () => {
    const loops = assemble([...rect(0, 0, 20, 20), ...rect(20, 20, 40, 40)]);
    expect(loops).toHaveLength(2);
    expect(loops.every((l) => l.closed)).toBe(true);
    expect(areas(loops)).toEqual([400, 400]);
    const groups = groupLoopsByNesting(loops);
    expect(groups).toHaveLength(2);
    expect(groups.every((g) => g.islands.length === 0)).toBe(true);
    expect(stepDeeperRegions("deep", loops, "pocket")).toHaveLength(2);
  });

  test("shuffled segment order and CW-drawn second lobe give the same two loops", () => {
    const a = [...rect(0, 0, 20, 20), ...rect(20, 20, 40, 40)];
    const shuffled = [a[5]!, a[2]!, a[7]!, a[0]!, a[4]!, a[1]!, a[6]!, a[3]!];
    expect(areas(assemble(shuffled))).toEqual([400, 400]);
    expect(areas(assemble([...rect(0, 0, 20, 20), ...cw(rect(20, 20, 40, 40))]))).toEqual([400, 400]);
  });

  test("cross-shifted corner-touch squares assemble identically", () => {
    const loops = assemble(shift([...rect(0, 0, 20, 20), ...rect(20, 20, 40, 40)], 100, -40));
    expect(areas(loops)).toEqual([400, 400]);
    expect(groupLoopsByNesting(loops)).toHaveLength(2);
  });

  test("apex-touching triangles assemble as two loops", () => {
    const loops = assemble([
      L(0, 0, 20, 0), L(20, 0, 10, 10), L(10, 10, 0, 0),
      L(10, 10, 20, 20), L(20, 20, 0, 20), L(0, 20, 10, 10),
    ]);
    expect(loops).toHaveLength(2);
    expect(areas(loops)).toEqual([100, 100]);
  });

  test("three chained corner-touching squares assemble as three loops", () => {
    const loops = assemble([...rect(0, 0, 20, 20), ...rect(20, 20, 40, 40), ...rect(40, 40, 60, 60)]);
    expect(loops).toHaveLength(3);
    expect(areas(loops)).toEqual([400, 400, 400]);
  });

  test("square with a tangent circle lobe keeps both lobe areas", () => {
    const loops = assemble([...rect(0, 0, 20, 20), ...circ(30, 20, 10)]);
    expect(loops).toHaveLength(2);
    const got = areas(loops);
    expect(got[0]).toBeCloseTo(313.76, 1);
    expect(got[1]).toBe(400);
    expect(groupLoopsByNesting(loops)).toHaveLength(2);
  });

  test("tangent circles group as two outers, not outer-plus-island", () => {
    const loops = assemble([...circ(10, 10, 10), ...circ(30, 10, 10)]);
    expect(loops).toHaveLength(2);
    const groups = groupLoopsByNesting(loops);
    expect(groups).toHaveLength(2);
    expect(groups.every((g) => g.islands.length === 0)).toBe(true);
    expect(stepDeeperRegions("deep", loops, "pocket")).toHaveLength(2);
  });

  test("island touching its outer at a corner stays an island, winding preserved", () => {
    const loops = assemble([...rect(0, 0, 40, 40), ...cw(rect(20, 20, 40, 40))]);
    expect(areas(loops)).toEqual([-400, 1600]);
    const groups = groupLoopsByNesting(loops);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.islands).toHaveLength(1);
  });

  test("point-touching deeper region still overcuts a shared host face", () => {
    // Host 0..40 x 20..40 shares face y=20, x 20..40 with the
    // upper lobe of a corner-touching deeper pair below it.
    const host: Loop = { layer: "H", closed: true, segs: rect(0, 20, 40, 40) };
    const deeper = stepDeeperRegions(
      "deep",
      assemble([...rect(0, -20, 20, 0), ...rect(20, 0, 40, 20)]),
      "pocket",
    );
    expect(deeper).toHaveLength(2);
    const oc = stepOvercutOffsets(host, deeper, 3.175);
    expect(oc.into).toEqual(["deep"]);
    expect(Math.min(...oc.overcutDepth)).toBeCloseTo(0, 2);
  });

  test("hairline L strip corners within tolerance are not a pinch", () => {
    // Batch4 fullpass regression: the notch L island (0.001
    // thick) has inner/outer corners 0.0014 apart, inside the
    // 0.01 repeated-vertex tolerance. Splitting there dropped
    // the horizontal strip (2-segment rest lobe, area 0) and
    // the finish contour gouged the notch wall (36 -> 30
    // moves, est_finish_clip pin). The chain must stay whole:
    // one closed loop, 5 chained segments, area 0.036.
    const loops = assemble([
      L(14, 43.995, 43.996, 43.995), L(43.996, 43.995, 43.996, 65),
      L(43.996, 65, 43.995, 65), L(43.995, 65, 43.995, 43.996),
      L(43.995, 43.996, 14, 43.996), L(14, 43.996, 14, 43.995),
    ]);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.closed).toBe(true);
    expect(loops[0]!.segs).toHaveLength(5);
    expect(areaOf(loopPoints(loops[0]!))).toBeCloseTo(0.0360025, 6);
  });

  test("ordinary forms unchanged: plain loop, island, notch, sliver, open, NaN", () => {
    expect(areas(assemble(rect(0, 0, 20, 20)))).toEqual([400]);
    expect(areas(assemble([...rect(0, 0, 40, 40), ...cw(rect(10, 10, 30, 30))]))).toEqual([-400, 1600]);
    const notch = assemble([
      L(0, 0, 40, 0), L(40, 0, 40, 20), L(40, 20, 22, 20), L(22, 20, 22, 10),
      L(22, 10, 18, 10), L(18, 10, 18, 20), L(18, 20, 0, 20), L(0, 20, 0, 0),
    ]);
    expect(areas(notch)).toEqual([760]);
    // Duplicated segment builds an out-and-back sliver: still dropped.
    expect(areas(assemble([...rect(0, 0, 20, 20), L(0, 10, 20, 10), L(20, 10, 0, 10)]))).toEqual([400]);
    const open = assemble([L(0, 0, 20, 0), L(20, 0, 20, 20)]);
    expect(open).toHaveLength(1);
    expect(open[0]!.closed).toBe(false);
    const nan = assemble([...rect(0, 0, 20, 20), L(NaN, 0, 10, 10)]);
    expect(nan.filter((l) => l.closed)).toHaveLength(1);
    expect(areas(nan.filter((l) => l.closed))).toEqual([400]);
  });
});
