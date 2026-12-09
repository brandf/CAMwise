// V4.14 follow-up — trimming/splitting offsetter (Clipper-style).
//
// offsetLoop returns null when a through-cut loop pinches at a neck
// narrower than the tool (kookabus P02 loops 0/2/3, P03 loop 0).
// offsetLoopAll trims/splits at the pinch so the cuttable parts
// still cut instead of the whole loop dropping; loops that still
// cannot be cut return [] and stay honestly offset_failed.
//
// Synthetic cases pin the exact lobe areas; the real kookabus cases
// use the in-repo bra20 fixture DXF (test/external/kookabus_bra20_out)
// and pin the lobe counts/areas measured against a 0.02 mm grid
// ground truth of the eroded region (see battery_trimoffset log).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { offsetLoop, offsetLoopAll } from "./offset.ts";
import { readDxfLoops } from "./dxf_read.ts";
import { areaOf, loopPoints, segReverse, type Loop, type Pt } from "./loops.ts";

function polyLoop(pts: Pt[]): Loop {
  const segs = pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! }));
  return { layer: "", segs, closed: true };
}

// Dog-bone: two 5x4 blocks joined by a corridor [5,6] x [2-neck, 2+neck].
function dogbone(neckHalf: number): Loop {
  const cy = 2, y0 = cy - neckHalf, y1 = cy + neckHalf;
  return polyLoop([
    { x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: y0 }, { x: 6, y: y0 },
    { x: 6, y: 0 }, { x: 11, y: 0 }, { x: 11, y: 4 }, { x: 6, y: 4 },
    { x: 6, y: y1 }, { x: 5, y: y1 }, { x: 5, y: 4 }, { x: 0, y: 4 },
  ]);
}

function lobeAreas(lobes: ReturnType<typeof offsetLoopAll>): number[] {
  return lobes.map((s) => Math.abs(areaOf(loopPoints({ segs: s }))));
}

describe("offsetLoopAll (trimming offsetter)", () => {
  test("0.36 mm neck vs 0.25 tool splits into the two blocks", () => {
    const all = offsetLoopAll(dogbone(0.18), -0.25);
    expect(all.length).toBe(2);
    // 15.759, not exactly 15.750: the lobes keep the true arc stubs
    // around the corridor corners (the ideal rectangle has sharp corners).
    for (const a of lobeAreas(all)) expect(a).toBeCloseTo(15.76, 1);
  });

  test("0.01 mm waist vs 0.25 tool splits into the two blocks", () => {
    // The plain offset is null here (the snake fails the guards);
    // the splitter still recovers both lobes.
    expect(offsetLoop(dogbone(0.005), -0.25)).toBeNull();
    const all = offsetLoopAll(dogbone(0.005), -0.25);
    expect(all.length).toBe(2);
    for (const a of lobeAreas(all)) expect(a).toBeCloseTo(15.75, 2);
  });

  test("0.40 mm neck vs 0.50 tool splits into the two blocks", () => {
    const all = offsetLoopAll(dogbone(0.2), -0.5);
    expect(all.length).toBe(2);
    for (const a of lobeAreas(all)) expect(a).toBeCloseTo(12.0, 1);
  });

  test("uncuttable tiny square returns no lobes", () => {
    const tiny = polyLoop([{ x: 0, y: 0 }, { x: 0.4, y: 0 }, { x: 0.4, y: 0.4 }, { x: 0, y: 0.4 }]);
    expect(offsetLoop(tiny, -0.25)).toBeNull();
    expect(offsetLoopAll(tiny, -0.25)).toEqual([]);
  });

  test("plain square takes the fast path, byte-identical to offsetLoop", () => {
    const sq = polyLoop([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]);
    const single = offsetLoop(sq, -0.25);
    expect(single).not.toBeNull();
    const all = offsetLoopAll(sq, -0.25);
    expect(all.length).toBe(1);
    expect(JSON.stringify(all[0])).toBe(JSON.stringify(single));
  });

  test("CW input splits the same as CCW", () => {
    const db = dogbone(0.18);
    const cw: Loop = { ...db, segs: [...db.segs].reverse().map(segReverse) };
    const all = offsetLoopAll(cw, -0.25);
    expect(all.length).toBe(2);
    for (const a of lobeAreas(all)) expect(a).toBeCloseTo(15.76, 1);
  });

  test("outward offset of a pinched loop stays one lobe", () => {
    const all = offsetLoopAll(dogbone(0.18), 0.25);
    expect(all.length).toBe(1);
    expect(lobeAreas(all)[0]!).toBeGreaterThan(44); // original area 44, expanded
  });

  test("kookabus real loops from the bra20 fixture DXF", () => {
    const byLayer = readDxfLoops(
      readFileSync("test/external/kookabus_bra20_out/kookabus-03-enclosure.dxf", "utf8"),
    );
    const p02 = byLayer.get("P02_P02__THROUGH_CUT")!;
    const p03 = byLayer.get("P03_P03__THROUGH_CUT")!;
    // 4 true loops. (Was pinned 10: the reader's spurious closing
    // chords on the legacy closed=true edge-chains shortcut loops
    // 0/2 and stranded 6 open fragments — overcut triage, battery
    // §0. The lobe assertions below are unchanged on the true loops.)
    expect(p02.length).toBe(4);
    expect(p03.length).toBe(1);

    // Loop 0: 0.01 mm waists — one cuttable pocket (~0.24 mm2).
    const l0 = offsetLoopAll(p02[0]!, -0.25);
    expect(l0.length).toBe(1);
    expect(lobeAreas(l0)[0]!).toBeCloseTo(0.25, 1);

    // Loop 2: eroded region is genuinely empty — still uncuttable.
    expect(offsetLoopAll(p02[2]!, -0.25)).toEqual([]);

    // Loop 3: zigzag strip — exactly the two real pockets (~0.02 each);
    // the lens slivers between nearly-parallel offset branches are not lobes.
    const l3 = offsetLoopAll(p02[3]!, -0.25);
    expect(l3.length).toBe(2);
    for (const a of lobeAreas(l3)) expect(a).toBeCloseTo(0.02, 1);

    // P03: notched slot vs 1.00 mm tool — the bottom lobe cuts,
    // the 0.41 mm top bar stays honestly uncut.
    const p3 = offsetLoopAll(p03[0]!, -0.5);
    expect(p3.length).toBe(1);
    expect(lobeAreas(p3)[0]!).toBeCloseTo(34.24, 1);
  });
});
