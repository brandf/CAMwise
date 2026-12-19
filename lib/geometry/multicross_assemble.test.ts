// Multi-crossing chains in assemble: a closed all-line chain
// crossing itself >= 2 times (pentagram, heptagram,
// two-crossing forms) subdivides into its odd-winding faces
// instead of chaining as one self-crossing loop whose signed
// area is a lobe difference. Exactly-one crossing stays
// unchanged here (the bowtie slice owns that form).

import { describe, expect, test } from "bun:test";
import { assemble, loopArea, segReverse, type Pt, type Seg } from "./loops.ts";

const chain = (pts: Pt[]): Seg[] =>
  pts.map((p, i) => ({ kind: "line", p1: p, p2: pts[(i + 1) % pts.length]! }));

const star = (n: number, k: number, r: number, cx = 0, cy = 0): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = Math.PI / 2 + (2 * Math.PI * k * i) / n;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });

const areas = (segs: Seg[]): number[] =>
  assemble(segs)
    .map((l) => loopArea(l))
    .sort((a, b) => a - b);

const close = (got: number[], want: number[]) => {
  expect(got).toHaveLength(want.length);
  got.forEach((g, i) => expect(g).toBeCloseTo(want[i]!, 3));
};

describe("multi-crossing assemble", () => {
  test("pentagram splits into its five point triangles", () => {
    const loops = assemble(chain(star(5, 2, 20)));
    expect(loops).toHaveLength(5);
    for (const l of loops) {
      expect(l.closed).toBe(true);
      expect(l.segs).toHaveLength(3);
      expect(loopArea(l)).toBeCloseTo(62.0541, 3); // CCW outer
    }
  });

  test("reversed, shuffled/flipped, cross-shifted pentagram", () => {
    const pts = star(5, 2, 20, 100, -50);
    close(areas(chain([...pts].reverse())), Array(5).fill(62.0541));
    const segs = chain(pts);
    const shuffled = [segs[3]!, segReverse(segs[0]!), segs[2]!, segReverse(segs[4]!), segs[1]!];
    close(areas(shuffled), Array(5).fill(62.0541));
  });

  test("two-crossing chain splits into three lobes", () => {
    const pts: Pt[] = [
      { x: 0, y: 0 },
      { x: 30, y: 30 },
      { x: 30, y: 0 },
      { x: 0, y: 30 },
      { x: 15, y: 45 },
    ];
    close(areas(chain(pts)), [112.5, 112.5, 225]);
  });

  test("heptagram 7/3: seven points plus winding-3 centre", () => {
    close(areas(chain(star(7, 3, 20))), [...Array(7).fill(46.6425), 66.7672]);
  });

  test("pentagram nested in an outer square is five CW islands", () => {
    const outer = chain([
      { x: -30, y: -30 },
      { x: 30, y: -30 },
      { x: 30, y: 30 },
      { x: -30, y: 30 },
    ]);
    close(areas([...outer, ...chain(star(5, 2, 20))]), [...Array(5).fill(-62.0541), 3600]);
  });

  test("exactly-one crossing splits as bowtie lobes (bowtie composition)", () => {
    // v426bowtieassemble in the same stack splits the
    // exactly-one crossing into its two lobes.
    expect(
      assemble(
        chain([
          { x: 0, y: 0 },
          { x: 20, y: 20 },
          { x: 20, y: 0 },
          { x: 0, y: 20 },
        ]),
      ),
    ).toHaveLength(2);
    close(
      areas(
        chain([
          { x: 0, y: 0 },
          { x: 40, y: 20 },
          { x: 0, y: 40 },
          { x: 40, y: 40 },
          { x: 0, y: 20 },
        ]),
      ),
      [200, 600],
    );
  });

  test("arc-involved and near-vertex multi-crossings unchanged", () => {
    const pts = star(5, 2, 20);
    const segs = chain(pts);
    const a = pts[0]!;
    const b = pts[1]!;
    const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    segs[0] = {
      kind: "arc",
      c,
      r: Math.hypot(a.x - b.x, a.y - b.y) / 2,
      a0: Math.atan2(a.y - c.y, a.x - c.x),
      a1: Math.atan2(b.y - c.y, b.x - c.x),
      ccw: true,
    };
    expect(assemble(segs)).toHaveLength(1);
    expect(assemble(chain(star(5, 2, 0.02)))).toHaveLength(1);
  });

  test("ordinary, open, repeated-vertex and hostile forms unchanged", () => {
    const square = chain([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ]);
    const island = chain([
      { x: 3, y: 3 },
      { x: 3, y: 7 },
      { x: 7, y: 7 },
      { x: 7, y: 3 },
    ]);
    close(areas([...square, ...island]), [-16, 100]);
    expect(assemble(square.slice(0, 3))).toHaveLength(1);
    // hexagram chains as its two triangles already
    close(areas(chain(star(6, 2, 20))), [519.615, 519.615]);
    const nan: Seg[] = [
      { kind: "line", p1: { x: NaN, y: 0 }, p2: { x: 5, y: 5 } },
      ...square,
    ];
    const nanLoops = assemble(nan);
    expect(nanLoops).toHaveLength(2); // NaN chain kept open, square intact
    expect(nanLoops.map((l) => loopArea(l))).toContain(100);
  });
});
