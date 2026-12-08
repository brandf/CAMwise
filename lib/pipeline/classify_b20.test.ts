// V4.25 corpus-b20: the DXF writer marks only genuinely closed
// discretised edges closed (port of V3 corpus-b20, BACKLOG.md:905).
//
// The writer (via segmentsToDxfEntities) set close=True on EVERY
// discretised edge, even open chains: SlingShot's FACING outline is
// 8 open edge-chains joining end-to-end, and each was written as a
// closed LWPOLYLINE. The verify loader no longer trusts the flag
// (B19 — lib/execution/geometry.ts adds no closing segment), so the
// risk is only the gadget/VCarve side, which selects closed vectors.
// The fix: closed is set only when the chain actually closes — its
// endpoints coincide, within the same 0.01 mm tolerance `assemble`
// uses to decide closed-ness (loops.ts).
//
// Run: bun test lib/pipeline/classify_b20.test.ts
import { describe, test, expect } from "bun:test";
import { segmentsToDxfEntities } from "./classify.ts";
import { parseLwpl, writeDxf, type ClassSeg } from "../geometry/index.ts";

function poly(pts: [number, number][]): ClassSeg {
  return { kind: "poly", pts: pts.map(([x, y]) => ({ x, y })) };
}

/** The written flag, read back from the DXF bytes (group 70). */
function writtenClosed(ents: Parameters<typeof writeDxf>[0], layers: string[]): boolean[] {
  return parseLwpl(writeDxf(ents, layers)).map((p) => p.closed);
}

describe("B20: writer marks only genuinely closed chains closed", () => {
  test("an open chain is written open (group 70 = 0)", () => {
    const layers = new Map<string, ClassSeg[]>([
      ["P01_P01__FACING", [poly([[0, 0], [10, 0], [10, 10]])]],
    ]);
    const { ents, layerNames } = segmentsToDxfEntities(layers);
    expect(ents).toEqual([
      { type: "LWPOLYLINE", layer: "P01_P01__FACING", pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], closed: false },
    ]);
    expect(writtenClosed(ents, layerNames)).toEqual([false]);
  });

  test("two open chains joining end-to-end (B19 SlingShot shape) are both written open", () => {
    const layers = new Map<string, ClassSeg[]>([
      ["P01_P01__FACING", [
        poly([[0, 0], [10, 0], [10, 10]]),
        poly([[10, 10], [20, 10], [20, 0]]),
      ]],
    ]);
    const { ents, layerNames } = segmentsToDxfEntities(layers);
    expect(ents.every((e) => e.type === "LWPOLYLINE" && !e.closed)).toBe(true);
    expect(writtenClosed(ents, layerNames)).toEqual([false, false]);
  });

  test("a genuinely closed chain (first point repeated at the end) stays closed", () => {
    const layers = new Map<string, ClassSeg[]>([
      ["P01_P01__PROFILE_THRU", [poly([[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]])]],
    ]);
    const { ents, layerNames } = segmentsToDxfEntities(layers);
    expect(ents).toEqual([
      { type: "LWPOLYLINE", layer: "P01_P01__PROFILE_THRU", pts: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }, { x: 0, y: 0 }], closed: true },
    ]);
    expect(writtenClosed(ents, layerNames)).toEqual([true]);
  });

  test("closed-ness is endpoint coincidence within assemble's 0.01 mm tolerance", () => {
    const layers = new Map<string, ClassSeg[]>([
      ["L", [
        poly([[0, 0], [10, 0], [0.005, 0]]), // 0.005 apart — closes
        poly([[0, 0], [10, 0], [0.02, 0]]), // 0.02 apart — stays open
      ]],
    ]);
    const { ents, layerNames } = segmentsToDxfEntities(layers);
    expect(ents.map((e) => (e.type === "LWPOLYLINE" ? e.closed : null))).toEqual([true, false]);
    expect(writtenClosed(ents, layerNames)).toEqual([true, false]);
  });

  test("a degenerate one-point poly is not closed; lines/arcs/circles are unaffected", () => {
    const layers = new Map<string, ClassSeg[]>([
      ["L", [
        poly([[5, 5]]),
        { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } },
        { kind: "circle", c: { x: 0, y: 0 }, r: 3 },
        { kind: "arc", c: { x: 0, y: 0 }, r: 3, a0: 0, a1: 90 },
      ]],
    ]);
    const { ents } = segmentsToDxfEntities(layers);
    expect(ents[0]).toEqual({ type: "LWPOLYLINE", layer: "L", pts: [{ x: 5, y: 5 }], closed: false });
    expect(ents[1]).toEqual({ type: "LINE", layer: "L", x1: 0, y1: 0, x2: 1, y2: 0 });
    expect(ents[2]).toEqual({ type: "CIRCLE", layer: "L", cx: 0, cy: 0, r: 3 });
    expect(ents[3]).toEqual({ type: "ARC", layer: "L", cx: 0, cy: 0, r: 3, a0: 0, a1: 90 });
  });
});
