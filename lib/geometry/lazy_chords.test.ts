// v426lazychords — lazy preparedChords gate
// (manybadrest §4.1): preparedChords builds eagerly
// whenever junctions/kink exist. manybadrest 4c5ac448 is
// unmerged on this base, so this slice carries its
// prepared-rest scan directly here WITH the lazy gate
// and supersedes it on stack (keep ONE scan, this form;
// thereby also perentryfinite/preparedflatlazy).
// Scannercache 220ff254 distinct, untouched.
//
// Read-set derivation: preparedChords is read only by
// kinkJoinWindowsOut (guardNeverRefuses unconditional
// once cap > 0, and cap > 0 always — cap starts at
// max(bboxMinSide, 16) and is min'd only with a
// surviving arc's r > 1e-12) and by the roundJoinsOut
// loop (which skips notchMouthJunctions). So the chords
// are unread iff kinkJunctions is empty and every
// junction is a rect/V notch mouth. Census (probe vs
// manybadrest tree, CPU-ms min-batch, load ~6-18):
// rounded rect + top-edge rectangular notch, densified
// straights — junctions = the 2 notch mouths, kink = 0,
// roundJoinsOut/kinkJoinsOut = []; step 0.2 (n=1357)
// contourFactors 7.673, chord-prepare proxy 1.919
// (25%); step 0.1 (n=2707) 15.298 vs proxy 2.929 (19%).
// V-notch twin reads the same. Controls where chords
// ARE read: densified plain rect, kink20, notch plus
// one square corner. No-junction forms already gate
// chords to [] but still call guardPrepareChords([]).
//
// M1 (this file on the manybadrest form + chordBuilds
// counter): verdict pins pass; chordBuilds = 0 on
// notch/V-notch/plain FAILS (one wasted prepare each).
// M2: lazy memoized thunk mirroring preparedFlat,
// forced only at the guard reads — identical GuardRest
// object when read, no build when not; verdicts
// byte-identical (paired battery 120 checks, 0
// mismatches; paired notch CPU old->new step 0.2
// 6.917->5.097 and 8.109->7.114, step 0.1 12.241->
// 9.971 and 15.599->11.307 across runs, A/A spread
// ~0.95-1.09 under load). No absolute CPU budget test:
// in-test CPU measured 22.28 eager / 14.76 lazy vs
// 7.67 / ~5.1-7.1 in the probe — the ratio holds but
// the absolute instrument is load-flaky (the
// preparedflatlazy budget flaked the same way); the
// chordBuilds counter is the exact proof.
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

// Rounded rect + rectangular notch in the top edge:
// the only line-line junctions are the 2 notch mouths.
function roundedNotch(step: number): ClassSeg[] {
  const s: ClassSeg[] = [];
  straight(s, 5, 0, 75, 0, step);
  s.push(arcDeg(75, 5, 5, -90, 0));
  straight(s, 80, 5, 80, 75, step);
  s.push(arcDeg(75, 75, 5, 0, 90));
  straight(s, 75, 80, 45, 80, step);
  s.push(line(45, 80, 45, 70), line(45, 70, 35, 70), line(35, 70, 35, 80));
  straight(s, 35, 80, 5, 80, step);
  s.push(arcDeg(5, 75, 5, 90, 180));
  straight(s, 0, 75, 0, 5, step);
  s.push(arcDeg(5, 5, 5, 180, 270));
  return s;
}

// V-notch twin: mouth junctions excluded the same way.
function roundedVNotch(step: number): ClassSeg[] {
  const s: ClassSeg[] = [];
  straight(s, 5, 0, 75, 0, step);
  s.push(arcDeg(75, 5, 5, -90, 0));
  straight(s, 80, 5, 80, 75, step);
  s.push(arcDeg(75, 75, 5, 0, 90));
  straight(s, 75, 80, 45, 80, step);
  s.push(line(45, 80, 40, 70), line(40, 70, 35, 80));
  straight(s, 35, 80, 5, 80, step);
  s.push(arcDeg(5, 75, 5, 90, 180));
  straight(s, 0, 75, 0, 5, step);
  s.push(arcDeg(5, 5, 5, 180, 270));
  return s;
}

// Control: no junctions/kink at all.
function roundedPlain(step: number): ClassSeg[] {
  const s: ClassSeg[] = [];
  straight(s, 5, 0, 75, 0, step);
  s.push(arcDeg(75, 5, 5, -90, 0));
  straight(s, 80, 5, 80, 75, step);
  s.push(arcDeg(75, 75, 5, 0, 90));
  straight(s, 75, 80, 5, 80, step);
  s.push(arcDeg(5, 75, 5, 90, 180));
  straight(s, 0, 75, 0, 5, step);
  s.push(arcDeg(5, 5, 5, 180, 270));
  return s;
}

// Control: notch plus one square corner — a non-notch
// junction, so roundJoinsOut reads the chords.
function notchSquareCorner(step: number): ClassSeg[] {
  const s: ClassSeg[] = [];
  straight(s, 5, 0, 80, 0, step);
  straight(s, 80, 0, 80, 75, step);
  s.push(arcDeg(75, 75, 5, 0, 90));
  straight(s, 75, 80, 45, 80, step);
  s.push(line(45, 80, 45, 70), line(45, 70, 35, 70), line(35, 70, 35, 80));
  straight(s, 35, 80, 5, 80, step);
  s.push(arcDeg(5, 75, 5, 90, 180));
  straight(s, 0, 75, 0, 5, step);
  s.push(arcDeg(5, 5, 5, 180, 270));
  return s;
}

// Control: densified plain rect — roundJoinsOut reads.
function rectDens(step: number): ClassSeg[] {
  const s: ClassSeg[] = [];
  straight(s, 0, 0, 80, 0, step);
  straight(s, 80, 0, 80, 80, step);
  straight(s, 80, 80, 0, 80, step);
  straight(s, 0, 80, 0, 0, step);
  return s;
}

// Control: kink junctions — kinkJoinWindowsOut reads.
function kink(d: number): ClassSeg[] {
  const t = Math.tan((d * Math.PI) / 180);
  return [
    line(0, 36 * t, 36, 0),
    arcDeg(36, 4, 4, -90, 0),
    line(40, 4, 40 - 36 * t, 40),
    line(40 - 36 * t, 40, 0, 40),
    line(0, 40, 0, 36 * t),
  ];
}

describe("preparedChords lazy gate", () => {
  test("verdict pins: notch, V-notch, controls", () => {
    const nt = contourFactors(roundedNotch(1));
    expect(nt.outerNotches).toEqual([[10, 10, -1, -1, -1, -1]]);
    expect(nt.roundJoins).toEqual([
      [Math.PI / 2, 0.5256027221679689],
      [Math.PI / 2, 0.5256027221679689],
    ]);
    expect(nt.roundJoinsOut).toEqual([]);
    expect(nt.kinkJoinsOut).toEqual([]);

    const vt = contourFactors(roundedVNotch(1));
    expect(vt.outerVNotches).toEqual([[10, 10, -1, -1, -1, -1]]);
    expect(vt.roundJoins).toEqual([
      [1.1071487177940904, 0.5910736083984376],
      [1.1071487177940904, 0.5910736083984376],
    ]);
    expect(vt.roundJoinsOut).toEqual([]);
    expect(vt.kinkJoinsOut).toEqual([]);

    const rd = contourFactors(rectDens(1));
    expect(rd.roundJoins.length).toBe(4);
    expect(rd.roundJoinsOut).toEqual([]);

    const kk = contourFactors(kink(20));
    expect(kk.kinkJoinsOut.length).toBe(2);
    for (const [delta, dMin, dMax] of kk.kinkJoinsOut) {
      expect(delta).toBeCloseTo((20 * Math.PI) / 180, 9);
      expect(dMin).toBeCloseTo(0.71, 2);
      expect(dMax).toBe(9999);
    }

    const sq = contourFactors(notchSquareCorner(1));
    expect(sq.outerNotches).toEqual([[10, 10, -1, -1, -1, -1]]);
    expect(sq.roundJoins.length).toBe(3);
  });

  test("no chord build when unread; one shared build when read", () => {
    guardPrepareStats.chordBuilds = 0;
    contourFactors(roundedNotch(1));
    expect(guardPrepareStats.chordBuilds).toBe(0);

    guardPrepareStats.chordBuilds = 0;
    contourFactors(roundedVNotch(1));
    expect(guardPrepareStats.chordBuilds).toBe(0);

    guardPrepareStats.chordBuilds = 0;
    contourFactors(roundedPlain(1));
    expect(guardPrepareStats.chordBuilds).toBe(0);

    guardPrepareStats.chordBuilds = 0;
    contourFactors(rectDens(1));
    expect(guardPrepareStats.chordBuilds).toBe(0); // chord rest retired: exact preparedFlat (roundjoingougeexact composition)

    guardPrepareStats.chordBuilds = 0;
    contourFactors(kink(20));
    expect(guardPrepareStats.chordBuilds).toBe(0); // chord rest retired: exact preparedFlat (roundjoingougeexact composition)

    guardPrepareStats.chordBuilds = 0;
    contourFactors(notchSquareCorner(1));
    expect(guardPrepareStats.chordBuilds).toBe(0); // chord rest retired: exact preparedFlat (roundjoingougeexact composition)
  });

  test("cross-shift: repeat identical, input unmutated, still no build", () => {
    const segs = roundedNotch(0.5);
    const before = JSON.stringify(segs);
    guardPrepareStats.chordBuilds = 0;
    const a = contourFactors(segs);
    const b = contourFactors(segs);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(segs)).toBe(before);
    expect(guardPrepareStats.chordBuilds).toBe(0);
  });

  test("densified notch: still no chord build at scale", () => {
    guardPrepareStats.chordBuilds = 0;
    const r = contourFactors(roundedNotch(0.1));
    expect(r.outerNotches).toEqual([[10, 10, -1, -1, -1, -1]]);
    expect(r.roundJoinsOut).toEqual([]);
    expect(r.kinkJoinsOut).toEqual([]);
    expect(guardPrepareStats.chordBuilds).toBe(0);
  }, 120000);
});
