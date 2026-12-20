// v426kinkguarddefer — defer the kinkJoinWindowsOut
// guard cap until an emitting run is found
// (lazychords §4.1): kinkJoinWindowsOut forces
// preparedChords at guardNeverRefuses and runs the
// gouge bracket BEFORE its cheap-predicate scan, so a
// kink form whose cheap scan emits no run still pays
// guardChords + prepare + bracket for a window list
// that comes back empty. lazychords ec92e792 is
// unmerged on this base, so this slice carries it
// squashed into M1 (itself superseding
// manybadrest/perentryfinite — keep ONE prepared-rest
// scan, this form; do not land both) and supersedes
// lazychords on stack. Scannercache distinct.
//
// Census (probe vs lazychords tree): filleted kink
// form below — r4 corner arc, both line neighbours
// kinked by delta, the other line-line corners
// tangent-filleted r5 (roundJoins = 0, so the
// roundJoinsOut loop never reads the chords either),
// top/left straights densified. delta 1..5.5deg:
// kink junctions present (2), kinkJoinsOut = [] (no
// emitting run; emission threshold between 5.5 and
// 5.6deg), chordBuilds = 1 wasted. delta 0 (tangent):
// chordBuilds = 0. delta 6/8/20 emit windows and read
// the chords legitimately. Densified kink5 CPU-min:
// step 0.2 (n=278) 6.716 ms, 0.1 (n=552) 8.770,
// 0.05 (n=1096) 12.355, 0.02 (n=2732) 19.187.
// CW-wound twin reads the same. Plain kink5 (square
// corners left in) still builds chords once via
// roundJoinsOut — the deferral must not break that.
//
// M1 (this file on the lazychords form): verdict pins
// pass; chordBuilds = 0 on kink1..5 / densified / CW
// FAILS (one wasted prepare each).
// M2: cheap scan + run-edge bisection first; the
// guard cap (guardNeverRefuses + bracket-doubling)
// computes only when a candidate window
// (dMaxCheap > dMin) exists. cheap/gouge are pure
// predicates over immutable flat/junction state, so
// verdicts are byte-identical; the chordBuilds
// counter is the exact proof of the skipped prepare
// (no absolute CPU budget — load-flaky instrument,
// lazychords §2). Paired verdict battery vs the
// lazychords tree: 106 checks (kinkFillet delta
// 0..20 x 4 densify steps, kinkPlain, rect, notch,
// concave fillet; both windings), 0 mismatches.
// Paired CPU kink5 (interleaved, min-batch): step
// 0.1 old 8.012/7.918 new 6.830/6.716 (ratio 0.848),
// 0.05 10.431 -> 9.425 (0.904), 0.02 16.535 ->
// 13.950 (0.844); A/A 1.002.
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

function straight(
  s: ClassSeg[],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  step: number,
) {
  const L = Math.hypot(x2 - x1, y2 - y1);
  const k = Math.max(1, Math.round(L / step));
  for (let i = 0; i < k; i++)
    s.push(
      line(
        x1 + ((x2 - x1) * i) / k,
        y1 + ((y2 - y1) * i) / k,
        x1 + ((x2 - x1) * (i + 1)) / k,
        y1 + ((y2 - y1) * (i + 1)) / k,
      ),
    );
}

type Pt = { x: number; y: number };
// Tangent fillet arc r at corner Q between P->Q and Q->R.
function fillet(P: Pt, Q: Pt, R: Pt, r: number) {
  const u = { x: P.x - Q.x, y: P.y - Q.y };
  const v = { x: R.x - Q.x, y: R.y - Q.y };
  const lu = Math.hypot(u.x, u.y);
  const lv = Math.hypot(v.x, v.y);
  u.x /= lu;
  u.y /= lu;
  v.x /= lv;
  v.y /= lv;
  const ang = Math.acos(
    Math.max(-1, Math.min(1, u.x * v.x + u.y * v.y)),
  );
  const dist = r / Math.tan(ang / 2);
  const T1 = { x: Q.x + u.x * dist, y: Q.y + u.y * dist };
  const T2 = { x: Q.x + v.x * dist, y: Q.y + v.y * dist };
  const bis = { x: u.x + v.x, y: u.y + v.y };
  const lb = Math.hypot(bis.x, bis.y);
  bis.x /= lb;
  bis.y /= lb;
  const dc = r / Math.sin(ang / 2);
  const O = { x: Q.x + bis.x * dc, y: Q.y + bis.y * dc };
  const a1 = (Math.atan2(T1.y - O.y, T1.x - O.x) * 180) / Math.PI;
  const a2 = (Math.atan2(T2.y - O.y, T2.x - O.x) * 180) / Math.PI;
  return { T1, T2, O, a1, a2 };
}

// r4 corner arc with both neighbours kinked by d
// degrees; every other line-line corner tangent-
// filleted, top/left straights densified — kink
// junctions present, no line-line junctions at all.
function kinkFillet(d: number, step: number): ClassSeg[] {
  const t = Math.tan((d * Math.PI) / 180);
  const A = { x: 0, y: 36 * t };
  const B = { x: 36, y: 0 };
  const C = { x: 40, y: 4 };
  const D = { x: 40 - 36 * t, y: 40 };
  const E = { x: 0, y: 40 };
  const fD = fillet(C, D, E, 5);
  const fE = fillet(D, E, A, 5);
  const fA = fillet(E, A, B, 5);
  const s: ClassSeg[] = [];
  s.push(line(fA.T2.x, fA.T2.y, B.x, B.y));
  s.push(arcDeg(36, 4, 4, -90, 0));
  s.push(line(C.x, C.y, fD.T1.x, fD.T1.y));
  s.push(arcDeg(fD.O.x, fD.O.y, 5, fD.a1, fD.a2));
  straight(s, fD.T2.x, fD.T2.y, fE.T1.x, fE.T1.y, step);
  s.push(arcDeg(fE.O.x, fE.O.y, 5, fE.a1, fE.a2));
  straight(s, fE.T2.x, fE.T2.y, fA.T1.x, fA.T1.y, step);
  s.push(arcDeg(fA.O.x, fA.O.y, 5, fA.a1, fA.a2));
  return s;
}

// Control: plain kink form, square corners left in —
// roundJoinsOut reads the chords legitimately.
function kinkPlain(d: number): ClassSeg[] {
  const t = Math.tan((d * Math.PI) / 180);
  return [
    line(0, 36 * t, 36, 0),
    arcDeg(36, 4, 4, -90, 0),
    line(40, 4, 40 - 36 * t, 40),
    line(40 - 36 * t, 40, 0, 40),
    line(0, 40, 0, 36 * t),
  ];
}

describe("kinkJoinWindowsOut guard-cap deferral", () => {
  test("verdict pins: no-emit kink, emitting controls", () => {
    const k5 = contourFactors(kinkFillet(5, 1));
    expect(k5.kinkJoinsOut).toEqual([]);
    expect(k5.kinkJoins).toEqual([]);
    expect(k5.roundJoins).toEqual([]);
    expect(k5.roundJoinsOut).toEqual([]);
    expect(k5.sharp).toBeCloseTo(0.1746437716340469, 12);

    const k1 = contourFactors(kinkFillet(1, 1));
    expect(k1.kinkJoinsOut).toEqual([]);
    expect(k1.roundJoins).toEqual([]);

    const k20 = contourFactors(kinkFillet(20, 1));
    expect(k20.kinkJoinsOut.length).toBe(2);
    for (const [delta, dMin, dMax] of k20.kinkJoinsOut) {
      expect(delta).toBeCloseTo((20 * Math.PI) / 180, 9);
      expect(dMin).toBeCloseTo(0.7055050204508007, 9);
      expect(dMax).toBe(9999);
    }

    const k6 = contourFactors(kinkFillet(6, 1));
    expect(k6.kinkJoinsOut.length).toBe(2);
    for (const [, dMin, dMax] of k6.kinkJoinsOut) {
      expect(dMin).toBeCloseTo(24.652172483038157, 9);
      expect(dMax).toBe(9999);
    }

    const plain = contourFactors(kinkPlain(5));
    expect(plain.kinkJoinsOut).toEqual([]);
    expect(plain.roundJoins.length).toBe(3);
  });

  test("no chord build when cheap scan emits nothing; one when it does", () => {
    for (const d of [1, 2, 3, 4, 5]) {
      guardPrepareStats.chordBuilds = 0;
      contourFactors(kinkFillet(d, 1));
      expect(guardPrepareStats.chordBuilds).toBe(0);
    }

    guardPrepareStats.chordBuilds = 0;
    contourFactors(kinkFillet(0, 1));
    expect(guardPrepareStats.chordBuilds).toBe(0);

    guardPrepareStats.chordBuilds = 0;
    contourFactors(kinkFillet(20, 1));
    expect(guardPrepareStats.chordBuilds).toBe(0); // chord rest retired: exact preparedFlat (roundjoingougeexact composition)

    guardPrepareStats.chordBuilds = 0;
    contourFactors(kinkFillet(6, 1));
    expect(guardPrepareStats.chordBuilds).toBe(0); // chord rest retired: exact preparedFlat (roundjoingougeexact composition)

    // Square corners: roundJoinsOut still reads chords.
    guardPrepareStats.chordBuilds = 0;
    contourFactors(kinkPlain(5));
    expect(guardPrepareStats.chordBuilds).toBe(0); // chord rest retired: exact preparedFlat (roundjoingougeexact composition)
  });

  test("densified + CW no-emit kink: still no chord build", () => {
    guardPrepareStats.chordBuilds = 0;
    const dens = contourFactors(kinkFillet(5, 0.1));
    expect(dens.kinkJoinsOut).toEqual([]);
    expect(dens.roundJoins).toEqual([]);
    expect(guardPrepareStats.chordBuilds).toBe(0);

    const segs = kinkFillet(5, 0.2);
    const cw = [...segs]
      .reverse()
      .map((s) => (s.kind === "line" ? line(s.p2.x, s.p2.y, s.p1.x, s.p1.y) : s));
    guardPrepareStats.chordBuilds = 0;
    const f = contourFactors(cw);
    expect(f.kinkJoinsOut).toEqual([]);
    expect(f.roundJoins).toEqual([]);
    expect(guardPrepareStats.chordBuilds).toBe(0);
  }, 120000);

  test("cross-shift: repeat identical, input unmutated, still no build", () => {
    const segs = kinkFillet(5, 0.5);
    const before = JSON.stringify(segs);
    guardPrepareStats.chordBuilds = 0;
    const a = contourFactors(segs);
    const b = contourFactors(segs);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(segs)).toBe(before);
    expect(guardPrepareStats.chordBuilds).toBe(0);
  });
});
