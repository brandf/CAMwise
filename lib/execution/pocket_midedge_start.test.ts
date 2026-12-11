// v426midedgestart: a pocket outline whose wire starts mid-edge
// (a collinear vertex at the wrap, split edge) flies 0 moves,
// while the same geometry starting at a corner flies the full
// pocket (outerringclassify battery §4.3: rect60x40 islRect
// depth7 corner 119.220 vs mid-edge 0; rect80x60 islC15 depth3
// corner 84.665 vs mid-edge 0). Census on base 92adf0bd:
// pocketRings returns 0 rings for every mid-edge-start form
// (rect/hex/L, CW, two/three collinear vertices, island host),
// while a collinear vertex in the MIDDLE of the wire, a
// near-collinear start (0.001 / 1e-7 off), a zero-length first
// segment, and an island's own mid-edge start all ring fine.
// Mechanism: fillNarrowSlots' mergeCollinear splices (i, 2) at
// i = last index for the wrap pair (last + first segment) —
// splice removes only the last segment there, leaving the first
// segment in place beside the merged one, so the loop handed to
// offsetLoop overlaps itself along the split edge and every
// ring offset rejects. The same wrap splice in the slot fill
// (splice(i, 3) for a notch triple wrapping the start) leaves
// part of the notch behind: every rotation of a narrow-slot
// outline whose fill or merge touches the wrap rings 0, the
// other rotations ring 11 with the same ledge.
//
// Run: bun test lib/execution/pocket_midedge_start.test.ts
import { describe, test, expect } from "bun:test";
import { pocketRings, pocketGeometry } from "./toolpaths.ts";
import type { Loop } from "../geometry/index.ts";

function loopFromPts(pts: [number, number][]): Loop {
  const segs = pts.map(([a, b], i) => {
    const [c, d] = pts[(i + 1) % pts.length]!;
    return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
  });
  return { layer: "P", segs, closed: true };
}

function ringsOf(pts: [number, number][], island?: [number, number][]) {
  const loops = island ? [loopFromPts(pts), loopFromPts(island)] : [loopFromPts(pts)];
  const outer = pocketGeometry(loops).outers[0]!;
  return pocketRings(outer, 3.175, 2.54, 3.175);
}

const RECT: [number, number][] = [[10, 20], [90, 20], [90, 80], [10, 80]];

describe("pocket mid-edge start (v426midedgestart)", () => {
  test("rect starting mid-edge rings identically to corner start", () => {
    const corner = ringsOf(RECT);
    expect(corner.rings.length).toBe(11);
    for (const pts of [
      [[50, 20], [90, 20], [90, 80], [10, 80], [10, 20]],
      [[90, 50], [90, 80], [10, 80], [10, 20], [90, 20]],
      [[50, 80], [10, 80], [10, 20], [90, 20], [90, 80]],
      [[10, 50], [10, 20], [90, 20], [90, 80], [10, 80]],
    ] as [number, number][][]) {
      const r = ringsOf(pts);
      expect(r.rings.length).toBe(corner.rings.length);
      expect(r.filled).toBe(false);
      expect(r.ledges).toEqual([]);
      // The merged loop is the corner-start loop up to rotation
      // (it starts at the merged edge), so the first ring's
      // segments match as a set.
      const key = (s: unknown) => JSON.stringify(s);
      expect(r.rings[0]!.segs!.map(key).sort()).toEqual(
        corner.rings[0]!.segs!.map(key).sort(),
      );
    }
  });

  test("CW mid-edge start and multiple collinear vertices ring", () => {
    const corner = ringsOf(RECT);
    const cw = ringsOf([[50, 20], [10, 20], [10, 80], [90, 80], [90, 20]]);
    expect(cw.rings.length).toBe(corner.rings.length);
    const two = ringsOf([[30, 20], [60, 20], [90, 20], [90, 80], [10, 80], [10, 20]]);
    expect(two.rings.length).toBe(corner.rings.length);
    expect(two.rings[0]!.segs).toEqual(corner.rings[0]!.segs);
    const three = ringsOf(
      [[25, 20], [45, 20], [65, 20], [90, 20], [90, 80], [10, 80], [10, 20]],
    );
    expect(three.rings.length).toBe(corner.rings.length);
  });

  test("hexagon and L outlines starting mid-edge ring", () => {
    const hex: [number, number][] = [[20, 50], [35, 20], [65, 20], [80, 50], [65, 80], [35, 80]];
    const hexCorner = ringsOf(hex);
    expect(hexCorner.rings.length).toBeGreaterThan(0);
    const hexMid = ringsOf([[50, 20], [65, 20], [80, 50], [65, 80], [35, 80], [20, 50], [35, 20]]);
    expect(hexMid.rings.length).toBe(hexCorner.rings.length);
    const ell: [number, number][] = [[10, 10], [70, 10], [70, 40], [40, 40], [40, 70], [10, 70]];
    const ellCorner = ringsOf(ell);
    const ellMid = ringsOf([[40, 10], [70, 10], [70, 40], [40, 40], [40, 70], [10, 70], [10, 10]]);
    expect(ellMid.rings.length).toBe(ellCorner.rings.length);
    expect(ellMid.rings.length).toBeGreaterThan(0);
  });

  test("mid-edge outer with an island rings and clips", () => {
    const isl: [number, number][] = [[20, 14], [40, 14], [40, 26], [20, 26]];
    const corner = ringsOf([[0, 0], [60, 0], [60, 40], [0, 40]], isl);
    expect(corner.rings.length).toBe(6);
    const mid = ringsOf([[30, 0], [60, 0], [60, 40], [0, 40], [0, 0]], isl);
    expect(mid.rings.length).toBe(corner.rings.length);
    expect(mid.rings.map((r) => r.runs.length)).toEqual(
      corner.rings.map((r) => r.runs.length),
    );
  });

  test("every rotation of a narrow-slot outline fills and rings", () => {
    // 80x60 rect with a 4 mm wide, 15 mm deep slot in the bottom
    // edge — narrower than the 6.35 mm tool, so fillNarrowSlots
    // fills it and records the ledge. Rotations whose notch
    // triple or collinear merge wraps the wire start ring 0 on
    // base; all rotations are the same geometry.
    const slot: [number, number][] = [
      [10, 20], [38, 20], [38, 35], [42, 35], [42, 20], [90, 20], [90, 80], [10, 80],
    ];
    for (let k = 0; k < slot.length; k++) {
      const rot = [...slot.slice(k), ...slot.slice(0, k)];
      const r = ringsOf(rot);
      expect(r.filled).toBe(true);
      expect(r.ledges).toEqual([{ x0: 38, y0: 20, x1: 42, y1: 35 }]);
      expect(r.rings.length).toBe(11);
    }
  });

  test("controls: collinear-middle, near-collinear, zero-length, island start", () => {
    const corner = ringsOf(RECT);
    // Collinear vertex in the middle of the wire already merges.
    const middle = ringsOf([[10, 20], [50, 20], [90, 20], [90, 80], [10, 80]]);
    expect(middle.rings.length).toBe(corner.rings.length);
    expect(middle.rings[0]!.segs).toEqual(corner.rings[0]!.segs);
    // Near-collinear starts are not merged (cross > 1e-9) and
    // ring with the split edge intact — unchanged either way.
    for (const dy of [0.001, 1e-7]) {
      const near = ringsOf([[50, 20 + dy], [90, 20], [90, 80], [10, 80], [10, 20]]);
      expect(near.rings.length).toBe(corner.rings.length);
      expect(near.rings[0]!.segs!.length).toBe(5);
    }
    // Zero-length first segment: no merge (dot = 0), rings stand.
    const zero = ringsOf([[50, 20], [50, 20], [90, 20], [90, 80], [10, 80], [10, 20]]);
    expect(zero.rings.length).toBe(corner.rings.length);
    // An island's own mid-edge start already rings/clips.
    const islMid = ringsOf(
      [[0, 0], [60, 0], [60, 40], [0, 40]],
      [[30, 14], [40, 14], [40, 26], [20, 26], [20, 14]],
    );
    expect(islMid.rings.length).toBe(6);
  });

  test("cross-shift: JSON round-trip of the loop rings the same", () => {
    const loop = loopFromPts([[50, 20], [90, 20], [90, 80], [10, 80], [10, 20]]);
    const revived = JSON.parse(JSON.stringify(loop)) as Loop;
    const outer = pocketGeometry([revived]).outers[0]!;
    const r = pocketRings(outer, 3.175, 2.54, 3.175);
    expect(r.rings.length).toBe(11);
  });
});
