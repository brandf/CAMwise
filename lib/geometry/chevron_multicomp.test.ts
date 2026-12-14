// v426chevronmulticomp — pattern-search inradius multi-component.
//
// Residual (chevroncollapseband battery §4.3): the band
// extension's inradius pattern search starts from the collapsing
// offset's centroid + up to 8 stride-sampled vertices + 0.85hi
// centroid + loop centroid — a local max. A band lobe component
// far from those starts can be missed, understating the bound
// toward hi (never inventing).
//
// Census form (battery §0): half-annulus outer r40 / inner r21
// (width 19, plateau clearance 9.5) with a far-end widened lobe
// (outer r40.6 from 155deg, width 19.6, inradius 9.8). Single
// collapse hi 9.456, area-at-lo 10.22 <= 1% bbox (gate passes),
// cap 10.874. Local-start search finds 9.8 for 5 of 6 seg-order
// rotations but only 9.500 for rotation 1 (start at the
// transition line): stride-7 sampling of the 59-pt collapsing
// walk skips the bump window and every centroid start lands in
// the 9.5 plateau basin. Same geometry, bound depends on where
// the loop's seg list happens to start — miss 0.300.
// Arc-length-uniform multi-start on the collapsing walk finds
// 9.800 for all rotations.
import { describe, expect, test } from "bun:test";
import { loopCollapseMm } from "./offset.ts";
import { loopPoints, type Loop, type Pt, type Seg } from "./loops.ts";

const line = (a: Pt, b: Pt): Seg => ({ kind: "line", p1: a, p2: b });
const pol = (r: number, deg: number): Pt => ({
  x: r * Math.cos((deg * Math.PI) / 180),
  y: r * Math.sin((deg * Math.PI) / 180),
});
const arc = (r: number, a: number, b: number, ccw = true): Seg => ({
  kind: "arc",
  c: { x: 0, y: 0 },
  r,
  a0: (a * Math.PI) / 180,
  a1: (b * Math.PI) / 180,
  ccw,
});

const annulusSegs: Seg[] = [
  arc(40, 0, 140),
  line(pol(40, 140), pol(40.6, 155)),
  arc(40.6, 155, 180),
  line(pol(40.6, 180), pol(21, 180)),
  arc(21, 180, 0, false),
  line(pol(21, 0), pol(40, 0)),
];

function collapse(segs: Seg[]): number {
  const loop: Loop = { layer: "", segs, closed: true };
  return loopCollapseMm(loop, loopPoints(loop));
}
function polyCollapse(coords: [number, number][]): number {
  const p = coords.map(([x, y]) => ({ x, y }));
  const segs = p.map((a, i) => ({
    kind: "line" as const,
    p1: a,
    p2: p[(i + 1) % p.length]!,
  }));
  return loopCollapseMm({ layer: "", segs, closed: true }, p);
}

describe("chevron multicomp (v426chevronmulticomp)", () => {
  test("far lobe missed by local starts (rotation 1) reaches inradius", () => {
    const rot1 = [...annulusSegs.slice(1), ...annulusSegs.slice(0, 1)];
    const c = collapse(rot1);
    expect(c).toBeGreaterThan(9.79);
    expect(c).toBeLessThanOrEqual(9.81);
  }, 60_000);

  test("bound is rotation-invariant across seg-list rotations", () => {
    const vals = annulusSegs.map((_, k) =>
      collapse([...annulusSegs.slice(k), ...annulusSegs.slice(0, k)]),
    );
    for (const v of vals) {
      expect(v).toBeGreaterThan(9.79);
      expect(Math.abs(v - vals[0]!)).toBeLessThan(0.01);
    }
  }, 60_000);

  test("single-component band forms unmoved (chevron, dumbbell)", () => {
    // Chevron band inradius 9.271 (chevroncollapseband pin).
    expect(polyCollapse([[40, 20], [0, 40], [10, 20], [0, 0]])).toBeCloseTo(9.271, 2);
    // Plain dumbbell: far rect lobe inradius 9.8, local starts
    // already find it — multi-start must not move it.
    const dumb: [number, number][] = [
      [0, 10.5], [24, 10.5], [24, 10.8], [44, 10.8], [44, 10.2],
      [68, 10.2], [68, 29.8], [44, 29.8], [44, 29.2], [24, 29.2],
      [24, 29.5], [0, 29.5],
    ];
    expect(polyCollapse(dumb)).toBeCloseTo(9.8, 2);
  });

  test("controls unmoved: convex rect, acute rhombus", () => {
    const rect = polyCollapse([[0, 0], [60, 0], [60, 40], [0, 40]]);
    expect(Math.ceil(rect * 1000) / 1000).toBe(20.026);
    const rhombus = polyCollapse([[30, 0], [0, 10], [-30, 0], [0, -10]]);
    // Composed with acutemiterloop (cohort B): the acute
    // seam no longer nulls the inward offset at ~1 — the
    // collapse reads the true inradius 300/sqrt(1000)=9.487
    // plus sliver tolerance.
    expect(rhombus).toBeGreaterThan(9.48);
    expect(rhombus).toBeLessThanOrEqual(9.52);
    expect(rhombus).toBeGreaterThan(0.8);
  });

  test("hostile descriptor values never invent a bound", () => {
    const nanSegs: Seg[] = [
      line({ x: NaN, y: 0 }, { x: 10, y: 0 }),
      line({ x: 10, y: 0 }, { x: 10, y: 10 }),
      line({ x: 10, y: 10 }, { x: NaN, y: 0 }),
    ];
    expect(Number.isNaN(collapse(nanSegs))).toBe(true);
    const huge = polyCollapse([[0, 0], [5e8, 0], [5e8, 5e8], [0, 5e8]]);
    expect(huge).toBeGreaterThan(100);
    const infSegs: Seg[] = [
      line({ x: 0, y: 0 }, { x: Infinity, y: 0 }),
      line({ x: Infinity, y: 0 }, { x: Infinity, y: 10 }),
      line({ x: Infinity, y: 10 }, { x: 0, y: 0 }),
    ];
    const inf = collapse(infSegs);
    expect(inf === Infinity || Number.isNaN(inf)).toBe(true);
  });

  test("cross-shift: repeat + JSON round-trip byte-identical", () => {
    const rot1 = [...annulusSegs.slice(1), ...annulusSegs.slice(0, 1)];
    const a = collapse(rot1);
    const roundTripped = JSON.parse(JSON.stringify(rot1)) as Seg[];
    expect(collapse(roundTripped)).toBe(a);
    expect(collapse(rot1)).toBe(a);
  }, 60_000);
});
