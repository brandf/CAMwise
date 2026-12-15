// v426diagthetafloor — theta floor for convex line-line
// junctions (kinkjoininward §4.1): densifying a slanted
// (diagonal) neighbour splits it into collinear pieces
// whose endpoints round at ulp(coord), so consecutive
// piece tangents differ by float-noise turns ~1e-13 rad.
// contourFactors gated junctions on theta > 0 with no
// floor (the kink junctions next to arcs already carry
// a 1e-4 floor), so every positive-noise split became a
// spurious roundJoins entry paying a roundJoinDMax
// bisection plus a roundJoinsOut guard scan — verdict-
// adjacent, not pure cost: the entry carries theta and
// a dMax the estimator can charge on, and the scalar
// round accumulates theta + 2tan(theta/2) per split.
// kinkjoininward 4c5fd4d4 is unmerged on this base, so
// this slice carries it squashed into M1 (itself
// superseding kinkguarddefer/lazychords — keep ONE
// prepared-rest scan, this form; do not land both) and
// supersedes it on stack. Scannercache distinct.
//
// Census (probe vs kinkjoininward tree): rotated rect
// 80x50 densified k/side, ang = 0.6: k = 1 roundJoins
// 4; k = 10 19 (15 spurious, max theta 1.7e-15); k = 64
// 115 (111, 1.3e-14); k = 100 170 (166, 4.4e-14);
// k = 256 364 (360, 1.0e-13), CPU-min 238.7 ms/call.
// ang = 0.123 / pi/7 / 1.0 same shape (k = 256 spurious
// 388/419/391, max theta <= 9.7e-14). Diamond k = 100:
// 148 (144 spurious); k = 256 exact-binary splits: 4.
// Axis rect densified: 4 at every k (exact collinear).
// Shallow real corners theta 1e-5/1e-4/1e-3/1e-2 all
// present. Noise theta ~ ulp(coord)/segLen: <= 1e-13
// at k = 256, ~1e-11 even at k = 65536 or 100x coord
// scale. Floor 1e-9: >10x above noise, 1e4x below the
// smallest real shallow control and the kink floor.
// Dropped round term per junction <= 2e-9; aggregate
// <= ~2x total dropped turn. sharp untouched (the turn
// still sums); only round accumulation + junctions push
// are gated, which also kills the roundJoinsOut scan
// per spurious junction.
//
// M1 (this file on the kinkjoininward form): verdict
// pins pass (k = 1 corners, shallow 1e-5/1e-4, axis
// densified); roundJoins = 4 on densified diagonal
// k = 64/100/256, diamond k = 100, CW twin FAILS
// (115/170/364/148/... spurious entries).
// M2: theta > 1e-9 gate in the contourFactors walk.
// Paired verdict battery vs kinkjoininward tree: 48
// checks (rotRect 6 ang x k 1/3/10/64/100, diamond,
// shallow eps 0..2, notch, CW, fillet/concave-arc),
// 0 mismatches — 26 byte-identical; the rest differ
// only by 1584 spurious theta <= 1e-9 roundJoins
// entries removed and round delta <= 3.7e-12 (bound
// 2e-9/dropped). Paired CPU rotRect k = 256
// (interleaved min): old 237.1 new 13.3 ms (0.056).
import { describe, expect, test } from "bun:test";
import { contourFactors, type ClassSeg } from "./segments.ts";

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
  kind: "line",
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});

type Pt2 = [number, number];

function densPoly(verts: Pt2[], k: number): ClassSeg[] {
  const s: ClassSeg[] = [];
  for (let e = 0; e < verts.length; e++) {
    const a = verts[e]!;
    const b = verts[(e + 1) % verts.length]!;
    for (let i = 0; i < k; i++)
      s.push(
        line(
          a[0] + ((b[0] - a[0]) * i) / k,
          a[1] + ((b[1] - a[1]) * i) / k,
          a[0] + ((b[0] - a[0]) * (i + 1)) / k,
          a[1] + ((b[1] - a[1]) * (i + 1)) / k,
        ),
      );
  }
  return s;
}

function rotRect(ang: number, w = 80, h = 50): Pt2[] {
  const c = Math.cos(ang);
  const sn = Math.sin(ang);
  return [
    [0, 0],
    [w * c, w * sn],
    [w * c - h * sn, w * sn + h * c],
    [-h * sn, h * c],
  ];
}

const diamond: Pt2[] = [
  [0, 40],
  [60, 0],
  [120, 40],
  [60, 80],
];

function reversed(segs: ClassSeg[]): ClassSeg[] {
  return [...segs].reverse().map((s) =>
    s.kind === "line" ? line(s.p2.x, s.p2.y, s.p1.x, s.p1.y) : s,
  );
}

describe("diagonal densified theta floor", () => {
  test("verdict pins: corners, shallow real corner, axis densified", () => {
    const plain = contourFactors(densPoly(rotRect(0.6), 1));
    expect(plain.roundJoins.length).toBe(4);
    for (const [theta] of plain.roundJoins)
      expect(Math.abs(theta - Math.PI / 2)).toBeLessThan(1e-12);
    expect(Math.abs(plain.round - (2 * Math.PI + 8))).toBeLessThan(1e-12);
    // Shallow real corners above the floor stay junctions:
    // eps 0.0002 -> theta ~1e-5, eps 0.002 -> theta ~1e-4.
    for (const eps of [0.0002, 0.002, 0.02]) {
      const f = contourFactors(
        densPoly(
          [
            [0, 0],
            [80, 0],
            [80, 50],
            [40, 50 + eps],
            [0, 50],
          ],
          1,
        ),
      );
      expect(f.roundJoins.length).toBe(5);
      expect(Math.min(...f.roundJoins.map((r) => r[0]))).toBeGreaterThan(9e-6);
    }
    // Axis-aligned densified splits are exact collinear.
    expect(
      contourFactors(
        densPoly(
          [
            [0, 0],
            [80, 0],
            [80, 50],
            [0, 50],
          ],
          100,
        ),
      ).roundJoins.length,
    ).toBe(4);
    // Exact-binary diamond splits stay clean.
    expect(contourFactors(densPoly(diamond, 256)).roundJoins.length).toBe(4);
  });

  test("densified diagonal splits carry no spurious junctions", () => {
    for (const k of [64, 100, 256]) {
      const f = contourFactors(densPoly(rotRect(0.6), k));
      expect(f.roundJoins.length).toBe(4);
      expect(f.roundJoinsOut.length).toBe(0);
      expect(Math.abs(f.round - (2 * Math.PI + 8))).toBeLessThan(1e-9);
      expect(Math.abs(f.sharp - 8)).toBeLessThan(1e-9);
    }
    for (const ang of [0.123, Math.PI / 7, 1.0]) {
      const f = contourFactors(densPoly(rotRect(ang), 64));
      expect(f.roundJoins.length).toBe(4);
    }
    expect(contourFactors(densPoly(diamond, 100)).roundJoins.length).toBe(4);
  });

  test("CW-wound densified diagonal twin", () => {
    const f = contourFactors(reversed(densPoly(rotRect(0.6), 64)));
    expect(f.roundJoins.length).toBe(4);
    expect(Math.abs(f.round - (2 * Math.PI + 8))).toBeLessThan(1e-9);
  });
});
