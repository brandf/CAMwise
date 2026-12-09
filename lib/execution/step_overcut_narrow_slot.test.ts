// Kerf-class extra decomposition (slugcensus §4.3,
// v426kerfextra): the fixable part, minimal case.
//
// Measured on fresh home-config jobs (battery
// v426kerfextra §0, direct grid index): eight_parts
// P02/P03/P04/P08 extra (19.55/21.2/18.45/21.2) is all
// corner wedge, tab floor dropped, ramp ~0. Kookabus P01
// extra 1491.099 decomposes as D13.80 slot centre strip
// 969.31 + D18.80 pocket corner wedges ~347 counted +
// divider-base strip 170.18 + ramp/chamfer 4.49. The
// D13.80 strip is the defect: the 60.5x1.6 slot (EM1.00,
// floor z8) shares both long edges with the deeper
// D18.80 pocket (floor z3), so the F13 step overcut puts
// the k=0 ring ON both slot walls (centres y=wall, disc
// reaching 0.5 into the slot from each side) and the
// k=1 ring at offset 0.9 collapses (slot half-width
// 0.8) — no clearing ring ever runs and a 0.6-wide strip
// stands full depth (58.6x0.6 counted per loop, len
// 13.8). The uniform k=0 ring (centres inset 0.5) would
// clear the whole slot: disc coverage [0,1.0] U [0.6,1.6].
//
// Acceptance: when the overcut k=0 ring is the ONLY ring
// (no k>=1 ring survives) and a uniform k=0 ring exists,
// the uniform clearing ring wins and no step overcut is
// reported — the overcut is boundary cleaning, it must
// not replace the sole clearing ring. When an inner ring
// survives (wide pocket), the overcut stands (F13).
//
// Run: bun test lib/execution/step_overcut_narrow_slot.test.ts
import { describe, test, expect } from "bun:test";
import { pocketRings, buildPocket } from "./toolpaths.ts";
import { loopPoints } from "../geometry/index.ts";
import type { Loop, Pt, Seg } from "../geometry/index.ts";

function rectLoop(x0: number, y0: number, x1: number, y1: number, layer = "L"): Loop {
  return {
    layer,
    closed: true,
    segs: [
      { kind: "line", p1: { x: x0, y: y0 }, p2: { x: x1, y: y0 } },
      { kind: "line", p1: { x: x1, y: y0 }, p2: { x: x1, y: y1 } },
      { kind: "line", p1: { x: x1, y: y1 }, p2: { x: x0, y: y1 } },
      { kind: "line", p1: { x: x0, y: y1 }, p2: { x: x0, y: y0 } },
    ],
  };
}
function rectRegion(name: string, x0: number, y0: number, x1: number, y1: number) {
  return { name, pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] as Pt[] };
}
function ringYs(segs: Seg[]): number[] {
  return [...new Set(loopPoints({ segs } as Loop).map((p) => Math.round(p.y * 1000) / 1000))].sort((a, b) => a - b);
}

describe("step overcut must not replace the sole clearing ring (kookabus D13.80 slot)", () => {
  test("60.5x1.6 slot, EM1.00, deeper both sides: uniform ring, no overcut, strip cleared", () => {
    const loop = rectLoop(0, 0, 60.5, 1.6, "P01_P01__POCKET_D13.80");
    const geom = { loop, pts: loopPoints(loop), islands: [] };
    const deeper = [rectRegion("deepA", 0, -10, 60.5, 0), rectRegion("deepB", 0, 1.6, 60.5, 11.6)];
    const r = pocketRings(geom as never, 0.5, 0.4, 0.5, 0.5, deeper as never);
    expect(r.rings.length).toBe(1);
    expect(r.rings[0]!.overcut).toBeFalsy();
    expect(r.stepOvercut).toBeUndefined();
    // Uniform ring: centres inset toolR from both walls.
    expect(ringYs(r.rings[0]!.segs!)).toEqual([0.5, 1.1]);

    // Flown path: bottom-level feeds stay off the walls.
    const EM100 = { id: "EM1.00", kind: "endmill", dia_mm: 1.0, feed_mm_s: 8, plunge_mm_s: 2.67, spindle_rpm: 20000, stepdown_mm: 0.5, stepover_mm: 0.4 };
    const layer = { layer: "P01_P01__POCKET_D13.80", operation: "pocket", part: "P01", start_depth: 0, cut_depth: 13.8, floor_z: 8 };
    const plan = { operation: "pocket", kind: "rough", layer: layer.layer, tool_id: "EM1.00", allowance_mm: 0, overcut_mm_per_side: 0, tabs: null };
    const part = { name: "P01", z_top: 21.8, top_z: 21.8 };
    const report: { layer: string; pass: string; into: string[]; maxMm: number }[] = [];
    const entries = buildPocket(layer as never, plan as never, EM100 as never, part as never, 26.8, [loop], undefined, null, deeper as never, report as never);
    const bottomFeeds = entries.flatMap((e) => e.moves).filter((m) => m.t === "feed" && Math.abs(m.z - 8) < 1e-9);
    expect(bottomFeeds.length).toBeGreaterThan(0);
    expect(bottomFeeds.every((m) => m.y >= 0.5 - 0.01 && m.y <= 1.1 + 0.01)).toBe(true);
    expect(report).toEqual([]);
  });

  test("wide slot with surviving inner rings: step overcut stands", () => {
    const loop = rectLoop(0, 0, 60.5, 3.0, "wide");
    const geom = { loop, pts: loopPoints(loop), islands: [] };
    const deeper = [rectRegion("deepA", 0, -10, 60.5, 0), rectRegion("deepB", 0, 3.0, 60.5, 13.0)];
    const r = pocketRings(geom as never, 0.5, 0.4, 0.5, 0.5, deeper as never);
    expect(r.rings.length).toBeGreaterThan(1);
    expect(r.rings[0]!.overcut).toBe(true);
    expect(r.stepOvercut?.into).toEqual(["deepA", "deepB"]);
    expect(ringYs(r.rings[0]!.segs!)).toContain(0);
    expect(ringYs(r.rings[0]!.segs!)).toContain(3.0);
  });
});
