// V4.24 slice 4: `filled` means a slot was actually filled.
// pocketRings used to report filled=true whenever the seg count
// changed — including a pure collinear merge, which changes no
// geometry. Eight-parts P08 (a 5-seg loop whose right side is
// split into two collinear segments) merged to 4 segs with no
// ledges, was treated as filled, and its single ring was
// traversed twice per level for no reason.
//
// Run: bun test lib/execution/pocket_filled.test.ts
import { describe, test, expect } from "bun:test";
import { pocketRings, pocketGeometry } from "./toolpaths.ts";
import type { Loop } from "../geometry/index.ts";

function loopFromPts(layer: string, pts: [number, number][]): Loop {
  const segs = pts.map(([a, b], i) => {
    const [c, d] = pts[(i + 1) % pts.length]!;
    return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
  });
  return { layer, segs, closed: true };
}

describe("pocketRings filled means a slot was filled (V4.24 slice 4)", () => {
  test("P08: collinear-split side merges but the pocket is not filled", () => {
    // Eight-parts P08_P08__POCKET_D4.00, local coords: 15x10
    // rectangle whose right side is split into two collinear
    // segments (31.35->36.35, 36.35->41.35 in the job).
    const five = loopFromPts("P", [[0, 0], [15, 0], [15, 5], [15, 10], [0, 10]]);
    const four = loopFromPts("P", [[0, 0], [15, 0], [15, 10], [0, 10]]);
    expect(five.segs.length).toBe(5);
    const o5 = pocketGeometry([five]).outers[0]!;
    const o4 = pocketGeometry([four]).outers[0]!;
    const r5 = pocketRings(o5, 3.175, 2.54, 3.175);
    const r4 = pocketRings(o4, 3.175, 2.54, 3.175);
    // No slot was filled: no ledges, not filled — the old
    // seg-count test reported filled=true here.
    expect(r5.ledges).toEqual([]);
    expect(r5.filled).toBe(false);
    expect(r4.filled).toBe(false);
    // The rings are identical either way: the merge changes no
    // geometry, so only the flag flips.
    expect(r5.rings.length).toBe(r4.rings.length);
    expect(r5.rings.length).toBe(1);
    expect(r5.rings[0]!.segs).toEqual(r4.rings[0]!.segs);
  });

  test("a genuine narrow slot still reports filled with its ledge", () => {
    // 20x10 rectangle with a 2 mm wide, 4 mm deep concave slot
    // in the top edge — narrower than the 6.35 mm tool, sides
    // longer than the end wall, so fillNarrowSlots fills it.
    const slotted = loopFromPts("P", [
      [0, 0], [20, 0], [20, 10], [10, 10], [10, 6], [8, 6], [8, 10], [0, 10],
    ]);
    const o = pocketGeometry([slotted]).outers[0]!;
    const r = pocketRings(o, 3.175, 2.54, 3.175);
    expect(r.ledges.length).toBe(1);
    expect(r.ledges[0]).toEqual({ x0: 8, y0: 6, x1: 10, y1: 10 });
    expect(r.filled).toBe(true);
  });
});
