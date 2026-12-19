// Proper-crossing (bowtie) outlines in generator assembly
// (pointtouchassemble §4.3): assemble chains by endpoints
// only, and a proper crossing is interior to both segments,
// so no junction is ever seen — the chain stays one
// self-crossing loop whose signed area is the DIFFERENCE of
// the lobes. A symmetric bowtie cancels to zero and the
// sliver filter drops the whole outline; an unequal bowtie
// keeps a shape that is neither lobe; a bowtie island
// vanishes inside its outer. Exactly one proper line-line
// crossing splits at the crossing into its two lobes,
// parity-oriented (even depth CCW, odd CW). Multi-crossing
// chains (pentagram — naive recursive split overlaps) and
// arc-involved crossings stay unchanged.
import { describe, expect, test } from "bun:test";
import { areaOf, assemble, loopPoints, type Loop, type Seg } from "./loops.ts";
import { groupLoopsByNesting, stepDeeperRegions } from "./step_overcut.ts";

const L = (x1: number, y1: number, x2: number, y2: number): Seg => ({
  kind: "line",
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});
const poly = (pts: [number, number][]): Seg[] =>
  pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return L(p[0], p[1], q[0], q[1]);
  });
const bowtie = poly([
  [0, 0],
  [20, 20],
  [20, 0],
  [0, 20],
]);
const areas = (loops: Loop[]): number[] =>
  loops.map((l) => Math.round(areaOf(loopPoints(l)) * 100) / 100).sort((a, b) => a - b);
const shift = (segs: Seg[], dx: number, dy: number): Seg[] =>
  segs.map((s) =>
    s.kind === "line"
      ? L(s.p1.x + dx, s.p1.y + dy, s.p2.x + dx, s.p2.y + dy)
      : { ...s, c: { x: s.c.x + dx, y: s.c.y + dy } },
  );

describe("proper-crossing outline assembly", () => {
  test("symmetric bowtie assembles as two CCW lobe loops, two regions", () => {
    const loops = assemble(bowtie);
    expect(loops).toHaveLength(2);
    expect(loops.every((l) => l.closed)).toBe(true);
    expect(areas(loops)).toEqual([100, 100]);
    const groups = groupLoopsByNesting(loops);
    expect(groups).toHaveLength(2);
    expect(groups.every((g) => g.islands.length === 0)).toBe(true);
    expect(stepDeeperRegions("deep", loops, "pocket")).toHaveLength(2);
  });

  test("reversed winding, shuffled/flipped segs, cross-shift give the same lobes", () => {
    expect(
      areas(
        assemble(
          poly([
            [0, 0],
            [0, 20],
            [20, 0],
            [20, 20],
          ]),
        ),
      ),
    ).toEqual([100, 100]);
    // CD, AB reversed, DA, BC
    expect(areas(assemble([L(20, 0, 0, 20), L(20, 20, 0, 0), L(0, 20, 0, 0), L(20, 20, 20, 0)]))).toEqual([
      100, 100,
    ]);
    expect(areas(assemble(shift(bowtie, 100, -40)))).toEqual([100, 100]);
  });

  test("unequal bowtie lobes keep both areas, not their difference", () => {
    const loops = assemble(
      poly([
        [0, 0],
        [30, 20],
        [30, 0],
        [0, 10],
      ]),
    );
    expect(loops).toHaveLength(2);
    expect(areas(loops)).toEqual([50, 200]);
  });

  test("bowtie island inside an outer splits into two CW islands", () => {
    const loops = assemble([
      ...poly([
        [0, 0],
        [60, 0],
        [60, 60],
        [0, 60],
      ]),
      ...shift(bowtie, 20, 20),
    ]);
    expect(loops).toHaveLength(3);
    expect(areas(loops)).toEqual([-100, -100, 3600]);
    const groups = groupLoopsByNesting(loops);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.islands).toHaveLength(2);
  });

  test("bowtie with an arc in one lobe splits, arc lobe area kept", () => {
    const loops = assemble([
      L(0, 0, 20, 20),
      L(20, 20, 20, 0),
      L(20, 0, 0, 20),
      { kind: "arc", c: { x: 0, y: 10 }, r: 10, a0: Math.PI / 2, a1: (3 * Math.PI) / 2, ccw: true },
    ]);
    expect(loops).toHaveLength(2);
    const [small, big] = areas(loops);
    expect(small).toBe(100);
    // triangle 100 + semicircle 50π, arc sampled at 5° steps
    expect(big!).toBeCloseTo(100 + 50 * Math.PI, 0);
  });

  test("multi-crossing pentagram subdivides (multicross composition); two-crossing hexagon unchanged", () => {
    const star: [number, number][] = [];
    for (let k = 0; k < 5; k++) {
      const a = Math.PI / 2 + (k * 4 * Math.PI) / 5;
      star.push([20 * Math.cos(a), 20 * Math.sin(a)]);
    }
    const loops = assemble(poly(star));
    // v426multicrossassemble in the same stack subdivides the
    // pentagram into its five point triangles.
    expect(loops).toHaveLength(5);
    expect(areas(loops)).toEqual([62.05, 62.05, 62.05, 62.05, 62.05]);
    const hex = assemble(
      poly([
        [0, 0],
        [30, 30],
        [30, 0],
        [0, 30],
        [0, 10],
        [20, 10],
      ]),
    );
    expect(hex).toHaveLength(1);
    expect(areas(hex)).toEqual([-100]);
  });

  test("line-arc crossing and near-vertex crossing stay unchanged", () => {
    const arcCross = assemble([
      L(0, 0, 20, 20),
      L(20, 20, 20, 0),
      { kind: "arc", c: { x: 20, y: 20 }, r: 20, a0: -Math.PI / 2, a1: Math.PI, ccw: false },
      L(0, 20, 0, 0),
    ]);
    expect(arcCross).toHaveLength(1);
    expect(areas(arcCross)).toEqual([-113.76]);
    // crossing ~0.007 mm from the origin vertex: inside the
    // 0.01 chaining tolerance, not a proven proper crossing
    const nearVertex = assemble(
      poly([
        [0, 0],
        [20, 20],
        [20, 0],
        [0.01, 0.005],
      ]),
    );
    expect(nearVertex).toHaveLength(1);
    expect(areas(nearVertex)).toEqual([-199.95]);
  });

  test("ordinary forms unchanged; NaN seg invents nothing", () => {
    expect(
      areas(
        assemble(
          poly([
            [0, 0],
            [20, 0],
            [20, 20],
            [0, 20],
          ]),
        ),
      ),
    ).toEqual([400]);
    expect(
      areas(
        assemble(
          poly([
            [0, 0],
            [0, 20],
            [20, 20],
            [20, 0],
          ]),
        ),
      ),
    ).toEqual([-400]);
    const withIsland = assemble([
      ...poly([
        [0, 0],
        [60, 0],
        [60, 60],
        [0, 60],
      ]),
      ...poly([
        [20, 20],
        [20, 40],
        [40, 40],
        [40, 20],
      ]),
    ]);
    expect(areas(withIsland)).toEqual([-400, 3600]);
    expect(groupLoopsByNesting(withIsland)[0]!.islands).toHaveLength(1);
    expect(assemble([L(0, 0, 20, 0), L(20, 0, 0, 0)])).toHaveLength(0);
    const open = assemble([L(0, 0, 20, 0), L(20, 0, 20, 20)]);
    expect(open).toHaveLength(1);
    expect(open[0]!.closed).toBe(false);
    const nan = assemble([
      L(NaN, 0, 1, 1),
      ...poly([
        [0, 0],
        [20, 0],
        [20, 20],
        [0, 20],
      ]),
    ]);
    expect(nan.filter((l) => l.closed)).toHaveLength(1);
    expect(areas(nan.filter((l) => l.closed))).toEqual([400]);
  });
});
