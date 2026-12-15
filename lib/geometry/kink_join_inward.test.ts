// v426kinkjoininward — defer the inward kinkJoinWindows
// preparedFlat force until a candidate window exists
// (kinkguarddefer §4.1): the call site passes
// preparedFlat() eagerly, so a kink form whose cheap
// scan emits no candidate window still pays the
// O(n log n) guard prepare for an empty list — when
// preparedFlat is otherwise unread (no line-line
// junctions for roundJoins, no swing read).
// kinkguarddefer 09493e25 is unmerged on this base, so
// this slice carries it squashed into M1 (itself
// superseding lazychords ec92e792/manybadrest/
// perentryfinite — keep ONE prepared-rest scan, this
// form; do not land both) and supersedes it on stack.
// Scannercache distinct.
//
// Census (probe vs kinkguarddefer tree): the filleted
// kink form is dead for this surface — tangent fillet
// arcs take the swing fast path and read preparedFlat
// (builds = 1 even at delta 0). Sound form below:
// stadium, two r10 semicircle arcs (theta = pi, the
// swing caller skips theta >= pi), right centre shifted
// up h so the slanted straights kink delta = atan(h/64)
// at the arc ends; straights densified exact-binary
// (collinear splits, no line-line junctions,
// roundJoins = 0). h = 0.5/1/2 (delta 0.45/0.90/1.79deg):
// 2 kink junctions, kinkJoins = [] (no candidate
// window; emission between h = 2 and h = 3),
// chordBuilds = 0, builds = 1 wasted. h = 0 (tangent):
// builds = 0. h = 3/8/16 emit kinkJoins windows and
// read the rest legitimately (guard truncation).
// Densified h = 2 CPU-min: k = 64 (n = 130) 5.852 ms,
// 256 (n = 514) 8.101, 1024 (n = 2050) 12.817,
// 4096 (n = 8194) 50.216. CW twin builds = 1 wasted.
// Plain rect still builds once via roundJoins.
//
// M1 (this file on the kinkguarddefer form): verdict
// pins pass; builds = 0 on h = 0.5/1/2 / densified / CW
// FAILS (one wasted prepare each).
// M2: kinkJoinWindows takes the preparedFlat thunk;
// cheap scan + run-edge bisection first; kinkDirs /
// gouge bracket (and the preparedFlat force) only when
// a candidate window (dMaxCheap > dMin) exists — the
// mirror of the kinkJoinWindowsOut deferral. cheap /
// gouge are pure predicates over immutable flat /
// junction state, so verdicts are byte-identical; the
// builds counter is the exact proof of the skipped
// prepare (no absolute CPU budget — load-flaky
// instrument, lazychords §2). Paired verdict battery
// vs the kinkguarddefer tree: 116 checks (stadium
// h 0..24 x k 1/64/256, kinkFillet delta 0..20 x 2
// steps, rect, notch, concave fillet; both windings),
// 0 mismatches; builds 1 -> 0 exactly on the
// no-candidate stadium forms. Paired CPU stadium h = 2
// (interleaved, min-batch): k = 256 old 7.347 new
// 5.895 (ratio 0.802), 1024 11.380 -> 7.650 (0.672),
// 4096 27.242 -> 18.462 (0.678).
import { describe, expect, test } from "bun:test";
import {
  contourFactors,
  guardPrepareStats,
  type ClassSeg,
} from "./segments.ts";

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
  kind: "line",
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});
const arcDeg = (
  cx: number,
  cy: number,
  r: number,
  a0: number,
  a1: number,
): ClassSeg => ({ kind: "arc", c: { x: cx, y: cy }, r, a0, a1 });

// Stadium with the right semicircle centre shifted up
// h: slanted straights kinked atan(h/64) at the arc
// ends, densified into k exact-binary collinear splits
// per straight — kink junctions present, no line-line
// junctions, swing skipped (theta = pi).
function stadiumKink(h: number, k: number): ClassSeg[] {
  const s: ClassSeg[] = [];
  for (let i = 0; i < k; i++)
    s.push(
      line(
        (64 * i) / k,
        -10 + (h * i) / k,
        (64 * (i + 1)) / k,
        -10 + (h * (i + 1)) / k,
      ),
    );
  s.push(arcDeg(64, h, 10, -90, 90));
  for (let i = 0; i < k; i++)
    s.push(
      line(
        64 - (64 * i) / k,
        10 + h - (h * i) / k,
        64 - (64 * (i + 1)) / k,
        10 + h - (h * (i + 1)) / k,
      ),
    );
  s.push(arcDeg(0, 0, 10, 90, 270));
  return s;
}

// Control: plain rect — roundJoins reads the rest.
function rect(): ClassSeg[] {
  return [
    line(0, 0, 80, 0),
    line(80, 0, 80, 80),
    line(80, 80, 0, 80),
    line(0, 80, 0, 0),
  ];
}

describe("kinkJoinWindows preparedFlat deferral", () => {
  test("verdict pins: no-candidate kink, emitting controls", () => {
    const h2 = contourFactors(stadiumKink(2, 64));
    expect(h2.kinkJoins).toEqual([]);
    expect(h2.kinkJoinsOut).toEqual([]);
    expect(h2.roundJoins).toEqual([]);
    expect(h2.arcs).toEqual([
      [Math.PI, 10],
      [Math.PI, 10],
    ]);
    expect(h2.sharp).toBeCloseTo(0, 12);

    const h3 = contourFactors(stadiumKink(3, 64));
    expect(h3.kinkJoins.length).toBe(2);
    for (const [delta, dMin, dMax] of h3.kinkJoins) {
      expect(delta).toBeCloseTo(Math.atan(3 / 64), 9);
      expect(dMin).toBeCloseTo(9.973434387356974, 9);
      expect(dMax).toBeCloseTo(9.994515871512704, 9);
    }

    const h8 = contourFactors(stadiumKink(8, 64));
    expect(h8.kinkJoins.length).toBe(2);
    for (const [, dMin, dMax] of h8.kinkJoins) {
      expect(dMin).toBeCloseTo(4.048417171579786, 9);
      expect(dMax).toBeCloseTo(6.754166483879089, 9);
    }

    const r = contourFactors(rect());
    expect(r.roundJoins.length).toBe(4);
    expect(r.kinkJoins).toEqual([]);
  });

  test("no preparedFlat build when cheap scan emits no candidate; one when it does", () => {
    for (const h of [0.5, 1, 2]) {
      guardPrepareStats.builds = 0;
      contourFactors(stadiumKink(h, 64));
      expect(guardPrepareStats.builds).toBe(0);
    }

    guardPrepareStats.builds = 0;
    contourFactors(stadiumKink(0, 64));
    expect(guardPrepareStats.builds).toBe(0);

    for (const h of [3, 8, 16]) {
      guardPrepareStats.builds = 0;
      contourFactors(stadiumKink(h, 64));
      expect(guardPrepareStats.builds).toBe(1);
    }

    // Square corners: roundJoins still reads the rest.
    guardPrepareStats.builds = 0;
    contourFactors(rect());
    expect(guardPrepareStats.builds).toBe(1);
  });

  test("densified + CW no-candidate kink: still no build", () => {
    guardPrepareStats.builds = 0;
    const dens = contourFactors(stadiumKink(2, 1024));
    expect(dens.kinkJoins).toEqual([]);
    expect(dens.roundJoins).toEqual([]);
    expect(guardPrepareStats.builds).toBe(0);

    const segs = stadiumKink(2, 256);
    const cw = [...segs]
      .reverse()
      .map((s) => (s.kind === "line" ? line(s.p2.x, s.p2.y, s.p1.x, s.p1.y) : s));
    guardPrepareStats.builds = 0;
    const f = contourFactors(cw);
    expect(f.kinkJoins).toEqual([]);
    expect(f.roundJoins).toEqual([]);
    expect(guardPrepareStats.builds).toBe(0);
  }, 120000);

  test("cross-shift: repeat identical, input unmutated, still no build", () => {
    const segs = stadiumKink(2, 256);
    const before = JSON.stringify(segs);
    guardPrepareStats.builds = 0;
    const a = contourFactors(segs);
    const b = contourFactors(segs);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(segs)).toBe(before);
    expect(guardPrepareStats.builds).toBe(0);
  });
});
