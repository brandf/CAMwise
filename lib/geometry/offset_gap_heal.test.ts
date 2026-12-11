// Offset gap heal at a filled semicircular bite
// (v426offsetgapheal, contourlengthsegsum §4.1 residual).
//
// At d >= r the bite arc drops out of the outward offset and
// the raw walk's join arc (centre = east mouth vertex, radius
// d, end angle toward the west offset line's start) falls
// short of that start: the seg list gaps 6.180 mm at d = r = 5
// (join arc end (20.528,22.236) -> west line start (15,25)).
// contourMoves then flies the gap chord to the west line's
// END, cutting the west mouth corner: flown min distance to
// the part is 2.954 mm at d = 5 (gouge depth 2.046), 4.055 at
// d = 6.35 (gouge 2.295), while d = 4.9 flies the true offset
// at exactly 4.900 — the path is discontinuous in d at d = r.
// A chord heal (join arc end -> west line start) still gouges
// (midpoint 4.53 mm from the part at d = 5) and trips
// offsetLoopAll's midpoint guard into the split path.
//
// The true offset boundary is the two mouth-corner arcs:
// around (25,20) then around (15,20), radius d, meeting at
// the circles' intersection (20,20) at d = 5, (20,23.914) at
// d = 6.35 — the d -> r- limit of the surviving-arc contour.
// Healed length is the Steiner cap at d = r (157.124) and
// cap - (pi*r - 2*d*asin(r/d)) past it (161.412 at d = 6.35:
// mouth arcs sweep asin(r/d) each), so the estimator's bite
// term (which priced the gap-chord flown length) is replaced
// by that healed term in the same slice; hook (phi > pi) and shallow
// (phi < pi) concave arcs keep their existing terms/forms.
//
// Run: bun test lib/geometry/offset_gap_heal.test.ts
import { describe, test, expect } from "bun:test";
import { offsetLoopAll } from "./offset.ts";
import { segStart, segEnd, segReverse, dist, type Loop, type Seg } from "./loops.ts";

const bite: Loop = {
  layer: "P", closed: true,
  segs: [
    { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } },
    { kind: "line", p1: { x: 40, y: 0 }, p2: { x: 40, y: 20 } },
    { kind: "line", p1: { x: 40, y: 20 }, p2: { x: 25, y: 20 } },
    { kind: "arc", c: { x: 20, y: 20 }, r: 5, a0: 0, a1: Math.PI, ccw: false },
    { kind: "line", p1: { x: 15, y: 20 }, p2: { x: 0, y: 20 } },
    { kind: "line", p1: { x: 0, y: 20 }, p2: { x: 0, y: 0 } },
  ],
};

function segLen(s: Seg): number {
  if (s.kind === "line") return dist(s.p1, s.p2);
  let sp = s.ccw ? (s.a1 - s.a0) % (2 * Math.PI) : (s.a0 - s.a1) % (2 * Math.PI);
  if (sp < 0) sp += 2 * Math.PI;
  return s.r * (sp || 2 * Math.PI);
}
function maxGap(segs: Seg[]): number {
  let g = 0;
  segs.forEach((s, i) => {
    if (i < segs.length - 1) g = Math.max(g, dist(segEnd(s), segStart(segs[i + 1]!)));
  });
  return g;
}
function total(segs: Seg[]): number {
  return segs.reduce((a, s) => a + segLen(s), 0);
}

describe("offset gap heal (filled bite d>=r)", () => {
  test("d=r=5: continuous, Steiner-cap length, mouth arcs meet at (20,20)", () => {
    const lobes = offsetLoopAll(bite, 5);
    expect(lobes.length).toBe(1);
    const segs = lobes[0]!;
    expect(maxGap(segs)).toBeLessThan(1e-6);
    expect(total(segs)).toBeCloseTo(157.124, 2);
    const mouth = segs.filter(
      (s) => s.kind === "arc" && s.r === 5 && s.c.y === 20 && (s.c.x === 25 || s.c.x === 15),
    );
    expect(mouth.length).toBe(2);
    // East mouth arc ends where west mouth arc starts: (20,20).
    const east = mouth.find((s) => s.kind === "arc" && s.c.x === 25)!;
    const west = mouth.find((s) => s.kind === "arc" && s.c.x === 15)!;
    expect(segEnd(east).x).toBeCloseTo(20, 3);
    expect(segEnd(east).y).toBeCloseTo(20, 3);
    expect(segStart(west).x).toBeCloseTo(20, 3);
    expect(segStart(west).y).toBeCloseTo(20, 3);
    expect(segEnd(west)).toEqual({ x: 15, y: 25 });
  });

  test("d=6.35>r: continuous, healed length 161.412, meet at (20,23.914)", () => {
    const segs = offsetLoopAll(bite, 6.35)[0]!;
    expect(maxGap(segs)).toBeLessThan(1e-6);
    expect(total(segs)).toBeCloseTo(161.412, 2);
    const east = segs.find((s) => s.kind === "arc" && s.c.x === 25 && s.c.y === 20)!;
    expect(segEnd(east).x).toBeCloseTo(20, 3);
    expect(segEnd(east).y).toBeCloseTo(23.914, 2);
  });

  test("d<r control: surviving arc contour unchanged", () => {
    const segs = offsetLoopAll(bite, 3.175)[0]!;
    expect(maxGap(segs)).toBeLessThan(1e-6);
    expect(total(segs)).toBeCloseTo(145.657, 2);
    expect(segs.length).toBe(12);
  });

  test("two bites d=5: both heal, cap length", () => {
    const two: Loop = {
      layer: "P", closed: true,
      segs: [
        { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 70, y: 0 } },
        { kind: "line", p1: { x: 70, y: 0 }, p2: { x: 70, y: 20 } },
        { kind: "line", p1: { x: 70, y: 20 }, p2: { x: 55, y: 20 } },
        { kind: "arc", c: { x: 50, y: 20 }, r: 5, a0: 0, a1: Math.PI, ccw: false },
        { kind: "line", p1: { x: 45, y: 20 }, p2: { x: 25, y: 20 } },
        { kind: "arc", c: { x: 20, y: 20 }, r: 5, a0: 0, a1: Math.PI, ccw: false },
        { kind: "line", p1: { x: 15, y: 20 }, p2: { x: 0, y: 20 } },
        { kind: "line", p1: { x: 0, y: 20 }, p2: { x: 0, y: 0 } },
      ],
    };
    const segs = offsetLoopAll(two, 5)[0]!;
    expect(maxGap(segs)).toBeLessThan(1e-6);
    expect(total(segs)).toBeCloseTo(222.832, 2);
  });

  test("reversed (CW) input traversal heals identically", () => {
    const cw: Loop = { ...bite, segs: [...bite.segs].reverse().map(segReverse) };
    const segs = offsetLoopAll(cw, 5)[0]!;
    expect(maxGap(segs)).toBeLessThan(1e-6);
    expect(total(segs)).toBeCloseTo(157.124, 2);
  });

  // Re-pin on rebase (Dec 21): v426shallowconcavegap landed
  // since, healing the shallow window too — gap 1.616 -> 0.
  test("shallow concave arc (phi<pi): healed by shallowconcavegap, gap closed", () => {
    const r = 10, th = 0.6, cx = 20, cy = 20 + 10 * Math.cos(th / 2);
    const shallow: Loop = {
      layer: "P", closed: true,
      segs: [
        { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } },
        { kind: "line", p1: { x: 40, y: 0 }, p2: { x: 40, y: 20 } },
        { kind: "line", p1: { x: 40, y: 20 }, p2: { x: cx + r * Math.sin(th / 2), y: 20 } },
        {
          kind: "arc", c: { x: cx, y: cy }, r,
          a0: Math.atan2(20 - cy, r * Math.sin(th / 2)),
          a1: Math.atan2(20 - cy, -r * Math.sin(th / 2)), ccw: false,
        },
        { kind: "line", p1: { x: cx - r * Math.sin(th / 2), y: 20 }, p2: { x: 0, y: 20 } },
        { kind: "line", p1: { x: 0, y: 20 }, p2: { x: 0, y: 0 } },
      ],
    };
    const segs = offsetLoopAll(shallow, 10)[0]!;
    expect(maxGap(segs)).toBeLessThan(1e-9);
  });

  test("hostile: huge offset stays finite and continuous", () => {
    const segs = offsetLoopAll(bite, 1e6)[0]!;
    expect(Number.isFinite(total(segs))).toBe(true);
    expect(maxGap(segs)).toBeLessThan(1e-3);
  });
});
