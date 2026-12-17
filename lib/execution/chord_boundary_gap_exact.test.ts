// v426chordboundarygapexact: chordBoundaryGap (the
// outer-wall side of buildPocket's island-chord check)
// chords every outer segment at 2 deg. A boss arc
// bulging into the pocket is cut by its chords, so the
// gap over-reads: a forward clearing chord whose exact
// wall clearance is below wallOff - 0.01 reads safe and
// the disc gouges the wall. A circular/bay wall read
// from inside under-reads the other way: a safe chord
// is refused and the strip stays standing. Exact
// line-to-seg distance (segOutlineSegDist, the lead-in
// helper) decides both.
//
// Census (base): boss arc R2000 span17deg top y80,
// chord x+-50, threshold 0.49 (toolR 0.5):
//   y80.3 exact 0.300 chorded 0.572 (false-safe)
//   y79.9 exact 0 (crosses arc) chorded 0.172
// inside chord x+-20 y79.4 exact 0.500 chorded 0.328
// (false-refuse). R sweep at y=top+0.3 exact 0.300,
// chorded R200 0.327 / R1000 0.436 / R2000 0.572 /
// R4000 0.843. Rect outer exact == chorded.
//
// Run: bun test lib/execution/chord_boundary_gap_exact.test.ts
import { describe, test, expect } from "bun:test";
import { buildPocket, chordBoundaryGap } from "./toolpaths.ts";
import type { Loop } from "../geometry/index.ts";

const D = Math.PI / 180;
const boss = (cx = 0, dy = 0): Loop => ({
  layer: "P", closed: true,
  segs: [{ kind: "arc", c: { x: cx, y: -1920 + dy }, r: 2000, a0: 81.5 * D, a1: 98.5 * D, ccw: true }],
});
function loopFromPts(pts: [number, number][]): Loop {
  return {
    layer: "P", closed: true,
    segs: pts.map(([a, b], i) => {
      const [c, d] = pts[(i + 1) % pts.length]!;
      return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
    }),
  };
}
const rect = (x0: number, y0: number, x1: number, y1: number): Loop =>
  loopFromPts([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);

describe("chordBoundaryGap exact (v426chordboundarygapexact)", () => {
  test("boss wall: false-safe chord reads exact clearance", () => {
    // Exact 0.300 < 0.49 threshold; base chorded 0.572
    // flies the forward chord and gouges 0.2 into the wall.
    expect(chordBoundaryGap({ x: -50, y: 80.3 }, { x: 50, y: 80.3 }, boss()))
      .toBeCloseTo(0.3, 9);
    expect(chordBoundaryGap({ x: -50, y: 80.3 }, { x: 50, y: 80.3 }, boss()))
      .toBeLessThan(0.49);
    // Chord crossing the arc lens: exact 0, base 0.172.
    expect(chordBoundaryGap({ x: -50, y: 79.9 }, { x: 50, y: 79.9 }, boss()))
      .toBe(0);
    // Tangent at the arc top.
    expect(chordBoundaryGap({ x: -50, y: 80 }, { x: 50, y: 80 }, boss()))
      .toBeCloseTo(0, 9);
  });

  test("inside wall: false-refused safe chord reads exact clearance", () => {
    // Exact 0.500 >= 0.49; base chorded 0.328 refuses the
    // clearing chord (backward flat, strip standing).
    const gap = chordBoundaryGap({ x: -20, y: 79.4 }, { x: 20, y: 79.4 }, boss());
    expect(gap).toBeCloseTo(0.499972, 5);
    expect(gap).toBeGreaterThanOrEqual(0.49);
  });

  test("controls: threshold, far, rect and line walls unchanged", () => {
    expect(chordBoundaryGap({ x: -50, y: 80.49 }, { x: 50, y: 80.49 }, boss()))
      .toBeCloseTo(0.49, 9);
    expect(chordBoundaryGap({ x: -50, y: 80.8 }, { x: 50, y: 80.8 }, boss()))
      .toBeCloseTo(0.8, 9);
    expect(chordBoundaryGap({ x: -50, y: 90 }, { x: 50, y: 90 }, boss()))
      .toBeCloseTo(10, 9);
    // Rect outer: line segs, exact == chorded on base.
    expect(chordBoundaryGap({ x: 25, y: 23.8 }, { x: 25, y: 36.2 }, rect(0, 0, 100, 60)))
      .toBeCloseTo(23.8, 9);
    expect(chordBoundaryGap({ x: 25, y: 30 }, { x: 75, y: 30 }, rect(0, 0, 100, 60)))
      .toBeCloseTo(25, 9);
    // R200 boss: sagitta small, base already refused;
    // exact value is the same 0.300.
    const small: Loop = {
      layer: "P", closed: true,
      segs: [{ kind: "arc", c: { x: 0, y: -120 }, r: 200, a0: 81.5 * D, a1: 98.5 * D, ccw: true }],
    };
    expect(chordBoundaryGap({ x: -50, y: 80.3 }, { x: 50, y: 80.3 }, small))
      .toBeCloseTo(0.3, 9);
  });

  test("cross-shift: translated and repeated reads identical, unmutated", () => {
    const loop = boss(50, 10);
    const before = JSON.stringify(loop);
    const a = { x: 0, y: 90.3 }, b = { x: 100, y: 90.3 };
    expect(chordBoundaryGap(a, b, loop)).toBeCloseTo(0.3, 9);
    expect(chordBoundaryGap(a, b, loop)).toBeCloseTo(0.3, 9);
    expect(chordBoundaryGap(b, a, loop)).toBeCloseTo(0.3, 9);
    expect(JSON.stringify(loop)).toBe(before);
    expect(a).toEqual({ x: 0, y: 90.3 });
  });

  test("hostile: NaN / neg-r / empty / huge keep chorded verdicts", () => {
    // NaN chord or arc centre: NaN poison, comparison
    // false, chord refused exactly as on base.
    expect(Number.isNaN(chordBoundaryGap({ x: NaN, y: 80.3 }, { x: 50, y: 80.3 }, boss())))
      .toBe(true);
    const nanArc: Loop = {
      layer: "P", closed: true,
      segs: [{ kind: "arc", c: { x: NaN, y: 0 }, r: 2000, a0: 81.5 * D, a1: 98.5 * D, ccw: true }],
    };
    expect(Number.isNaN(chordBoundaryGap({ x: -50, y: 80.3 }, { x: 50, y: 80.3 }, nanArc)))
      .toBe(true);
    // Negative radius: verbatim chorded value from base.
    const negR: Loop = {
      layer: "P", closed: true,
      segs: [{ kind: "arc", c: { x: 0, y: -1920 }, r: -2000, a0: 81.5 * D, a1: 98.5 * D, ccw: true }],
    };
    expect(chordBoundaryGap({ x: -50, y: 80.3 }, { x: 50, y: 80.3 }, negR))
      .toBeCloseTo(3985.9066639480466, 6);
    // Empty loop: Infinity, as on base.
    expect(chordBoundaryGap({ x: -50, y: 80.3 }, { x: 50, y: 80.3 },
      { layer: "P", closed: true, segs: [] })).toBe(Infinity);
    // Huge radius beyond admission: chorded fallback,
    // not the exact 0.300.
    const huge: Loop = {
      layer: "P", closed: true,
      segs: [{ kind: "arc", c: { x: 0, y: 80 - 1e12 }, r: 1e12, a0: 81.5 * D, a1: 98.5 * D, ccw: true }],
    };
    expect(chordBoundaryGap({ x: -50, y: 80.3 }, { x: 50, y: 80.3 }, huge))
      .toBeGreaterThan(1e6);
  });

  test("integration control: slit-island forward chords still fly (rect outer)", () => {
    // pocket_island_chord exemplar: contour vanished,
    // island-safe chords beside the slit island clear the
    // strip. Rect outer is line segs, so exact == chorded
    // and the flown chords must not move.
    const slit = loopFromPts([
      [30, 22], [70, 22], [70, 28], [45, 28],
      [45, 32], [70, 32], [70, 38], [30, 38],
    ]);
    const entries = buildPocket(
      { layer: "P", operation: "pocket", part: "P", start_depth: 0, cut_depth: 3, floor_z: 7 },
      { operation: "pocket", kind: "endmill", layer: "P", tool_id: "EM9.53", allowance_mm: 0, tabs: null },
      {
        id: "EM9.53", kind: "endmill" as const, dia_mm: 9.525,
        feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
        stepdown_mm: 3, stepover_mm: 3.81,
      },
      { name: "P", z_top: 10, top_z: 10 },
      15,
      [rect(0, 0, 100, 60), slit],
    );
    expect(entries[0]!.skipped[0]!.reason).toBe("island_too_small");
    let chords = 0;
    let prev: { x: number; y: number } | null = null;
    for (const m of entries[0]!.moves) {
      if (prev && m.t === "feed" &&
        Math.abs(m.y - prev.y) > 11 && Math.abs(m.x - prev.x) < 1 &&
        ((prev.x > 23 && prev.x < 27) || (prev.x > 73 && prev.x < 77))) chords++;
      prev = { x: m.x, y: m.y };
    }
    expect(chords).toBeGreaterThanOrEqual(2);
  });
});
