// B24: overcut — a pocket narrower than the tool still cuts when
// the planner overcuts it (wall offset = toolR - overcut).
//
// Run: bun test lib/execution/b24_cost.test.ts
import { describe, test, expect } from "bun:test";
import { pocketRings, pocketGeometry } from "./toolpaths.ts";
import type { Loop } from "../geometry/index.ts";

function rectLoop(layer: string, x0: number, y0: number, x1: number, y1: number): Loop {
  const pts: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const segs = pts.map(([a, b], i) => {
    const [c, d] = pts[(i + 1) % pts.length]!;
    return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
  });
  return { layer, segs, closed: true };
}

describe("B24 overcut annulus", () => {
  // The real container's Bottom step pocket: a 5.03 mm annulus
  // around the rib (46x46 outer, 35.94x35.94 island), cut with the
  // 1/4 in (6.35 mm) tool — overcut 0.66 mm/side.
  const outer = rectLoop("P", 0, 0, 46, 46);
  const island = rectLoop("P", 5.03, 5.03, 40.97, 40.97);
  const geom = pocketGeometry([outer, island]);
  const o = geom.outers[0]!;

  test("island classified by containment", () => {
    expect(geom.outers.length).toBe(1);
    expect(o.islands.length).toBe(1);
  });

  test("no ring fits at the full wall offset (tool wider than the channel)", () => {
    // wallOff = toolR = 3.175: the ring would sit 3.175 mm from
    // each wall, but the channel is only 5.03 mm wide — the ring
    // cannot clear the island, so the pocket would cut nothing.
    const rings = pocketRings(o, 3.175, 2.54, 3.175);
    expect(rings.rings.length).toBe(0);
  });

  test("exactly one whole centreline ring at wall offset toolR - overcut", () => {
    // wallOff = 3.175 - 0.66 = 2.515: the first ring runs down the
    // annulus centreline (2.515 mm from each wall), the tool disc
    // overlapping each wall by 0.66 mm. The next ring would fall
    // inside the island, so there is exactly one, and it is whole
    // (segs, not clipped runs).
    const rings = pocketRings(o, 2.515, 2.54, 3.175);
    expect(rings.rings.length).toBe(1);
    expect(rings.rings[0]!.segs).not.toBeNull();
    expect(rings.rings[0]!.runs.length).toBe(0);
  });
});

describe("B24 overcut hexagon (centreline collapse)", () => {
  // The Kookabus P03 D8.60 pocket: four hexagonal regions, each
  // 6.58 x 5.7 mm (apothem 2.85), cut with the 1/4 in (6.35 mm)
  // tool — overcut 0.325 mm/side, so wallOff = 2.85, exactly the
  // apothem. The offset collapses to a point and pocketRings
  // returns zero rings (the toolpaths fail validation); backing
  // off 0.01 mm (the centreline nudge buildPocket applies for
  // overcut pockets) restores a valid ring.
  const hex: Loop = {
    layer: "P",
    closed: true,
    segs: [
      { kind: "line", p1: { x: 342.395, y: 76.5 }, p2: { x: 344.041, y: 79.35 } },
      { kind: "line", p1: { x: 344.041, y: 79.35 }, p2: { x: 342.395, y: 82.2 } },
      { kind: "line", p1: { x: 342.395, y: 82.2 }, p2: { x: 339.105, y: 82.2 } },
      { kind: "line", p1: { x: 339.105, y: 82.2 }, p2: { x: 337.459, y: 79.35 } },
      { kind: "line", p1: { x: 337.459, y: 79.35 }, p2: { x: 339.105, y: 76.5 } },
      { kind: "line", p1: { x: 339.105, y: 76.5 }, p2: { x: 342.395, y: 76.5 } },
    ],
  };
  const geom = pocketGeometry([hex]);
  const o = geom.outers[0]!;

  test("no ring at the exact apothem (wall offset = toolR - overcut)", () => {
    const rings = pocketRings(o, 2.85, 2.54, 3.175);
    expect(rings.rings.length).toBe(0);
  });

  test("one ring with the 0.01 mm centreline nudge", () => {
    const rings = pocketRings(o, 2.84, 2.54, 3.175);
    expect(rings.rings.length).toBe(1);
    expect(rings.rings[0]!.segs).not.toBeNull();
  });
});
