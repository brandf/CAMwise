// v426preparedflatlazy — lazy preparedFlat gate
// (shuffledrest §4.3 / swingrestunify §4.2): preparedFlat
// builds whenever arcs exist, even if no guard mirror
// ever reads it. shuffledrest d4550160 is unmerged on
// this base, so this slice builds its prepared-rest scan
// directly here WITH the lazy gate and supersedes it on
// stack (keep ONE scan, this form; thereby also
// swingrestunify/guardringgrid/guardbelowlong/
// swingrestbbox/seggougescan). Scannercache 220ff254
// supersedes rawprobefloor — distinct surface, untouched.
//
// Census (probe vs shuffledrest tree, CPU-ms min-batch,
// load ~33): stadium/slot densified (two theta=pi arcs,
// axis straights split 0.1, n=1402) — swing caller skips
// theta>=pi, no junctions/kink, preparedFlat built and
// never read; contourFactors 8.102, guardPrepareSegs
// alone 1.579 (19.5%). Step 0.02 (n=7002): 22.242 vs
// 8.832 (39.7%). Crescent analytic-reject (outer arc
// theta 2.967 r30 -> [theta,30,30] never emits): the
// swing analytic gate returns before touching the rest.
// Controls where the rest IS read: rounded rect (swing
// guard), densified rect (round joins) — exactly one
// shared build. Circles/scallop hit the degenerate cap
// before preparedFlat: not reachable waste.
//
// M1 (this file on the shuffledrest form): verdict pins
// pass; builds=0 on stadium/crescent FAILS (one wasted
// prepare each) and the stadium CPU budget fails. M2:
// lazy memoized getter + swingInterval thunk forced
// only after the analytic gate + cheap scan pass —
// identical GuardRest object when read, no build when
// not; verdicts byte-identical by construction.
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

// Stadium/slot: two semicircle arcs (theta=pi exactly —
// the swing caller skips theta>=pi) + densified straights.
function stadium(step: number, L = 70, r = 10): ClassSeg[] {
  const s: ClassSeg[] = [];
  straight(s, 0, -r, L, -r, step);
  s.push(arcDeg(L, 0, r, -90, 90));
  straight(s, L, r, 0, r, step);
  s.push(arcDeg(0, 0, r, 90, 270));
  return s;
}

// Crescent: outer convex arc theta=170deg r30 with
// concave-kink line neighbours (analytic gate rejects:
// [theta,30,30] never emits), inner arc theta>pi.
function crescent(): ClassSeg[] {
  const s: ClassSeg[] = [];
  const eB = {
    x: 30 * Math.cos((-85 * Math.PI) / 180),
    y: 30 * Math.sin((-85 * Math.PI) / 180),
  };
  const eT = {
    x: 30 * Math.cos((85 * Math.PI) / 180),
    y: 30 * Math.sin((85 * Math.PI) / 180),
  };
  straight(s, -10, -35, eB.x, eB.y, 100);
  s.push(arcDeg(0, 0, 30, -85, 85));
  straight(s, eT.x, eT.y, -10, 35, 100);
  const r = Math.hypot(30, 35);
  const aT = (Math.atan2(35, 30) * 180) / Math.PI;
  const aB = (Math.atan2(-35, 30) * 180) / Math.PI;
  s.push(arcDeg(-40, 0, r, aT, aB));
  return s;
}

// Control: rounded rect, long tangent straights — swing
// guard reads the rest.
function roundedRect(): ClassSeg[] {
  const s: ClassSeg[] = [];
  const W = 80;
  const H = 80;
  const r = 5;
  straight(s, r, 0, W - r, 0, 100);
  s.push(arcDeg(W - r, r, r, -90, 0));
  straight(s, W, r, W, H - r, 100);
  s.push(arcDeg(W - r, H - r, r, 0, 90));
  straight(s, W - r, H, r, H, 100);
  s.push(arcDeg(r, H - r, r, 90, 180));
  straight(s, 0, H - r, 0, r, 100);
  s.push(arcDeg(r, r, r, 180, 270));
  return s;
}

// Control: densified plain rect — round joins read it.
function rectDens(step: number): ClassSeg[] {
  const s: ClassSeg[] = [];
  straight(s, 0, 0, 80, 0, step);
  straight(s, 80, 0, 80, 80, step);
  straight(s, 80, 80, 0, 80, step);
  straight(s, 0, 80, 0, 0, step);
  return s;
}

function cpuMsPerCall(fn: () => unknown, reps: number): number {
  let best = Infinity;
  for (let b = 0; b < 5; b++) {
    const t0 = process.cpuUsage();
    for (let i = 0; i < reps; i++) fn();
    const u = process.cpuUsage(t0);
    best = Math.min(best, (u.user + u.system) / 1000 / reps);
  }
  return best;
}

describe("preparedFlat lazy gate", () => {
  test("verdict pins: stadium, crescent, controls", () => {
    const st = contourFactors(stadium(0.1));
    expect(st.arcs).toEqual([
      [Math.PI, 10],
      [Math.PI, 10],
    ]);
    expect(st.roundJoins).toEqual([]);
    expect(st.kinkJoins).toEqual([]);
    expect(st.sharp).toBeCloseTo(0, 12);

    const cr = contourFactors(crescent());
    expect(cr.arcs.length).toBe(2);
    expect(cr.arcs[0]![0]).toBeCloseTo(2.9670597283903604, 12);
    expect(cr.arcs[0]![1]).toBe(30);
    expect(cr.arcs[0]![2]).toBe(30);
    expect(cr.roundJoins).toEqual([]);
    expect(cr.kinkJoins).toEqual([]);

    const rr = contourFactors(roundedRect());
    expect(rr.arcs).toEqual([
      [Math.PI / 2, 5],
      [Math.PI / 2, 5],
      [Math.PI / 2, 5],
      [Math.PI / 2, 5],
    ]);

    const rd = contourFactors(rectDens(0.1));
    expect(rd.roundJoins.length).toBe(4);
    expect(rd.sharp).toBeCloseTo(8, 12);
  });

  test("no build when the rest is never read; one shared build when read", () => {
    guardPrepareStats.builds = 0;
    contourFactors(stadium(0.1));
    expect(guardPrepareStats.builds).toBe(0);

    guardPrepareStats.builds = 0;
    contourFactors(crescent());
    expect(guardPrepareStats.builds).toBe(0);

    guardPrepareStats.builds = 0;
    contourFactors(roundedRect());
    expect(guardPrepareStats.builds).toBe(1);

    guardPrepareStats.builds = 0;
    contourFactors(rectDens(0.1));
    expect(guardPrepareStats.builds).toBe(1);
  });

  test("cross-shift: repeat identical, input unmutated, still no build", () => {
    const segs = stadium(0.1);
    const before = JSON.stringify(segs);
    guardPrepareStats.builds = 0;
    const a = contourFactors(segs);
    const b = contourFactors(segs);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(segs)).toBe(before);
    expect(guardPrepareStats.builds).toBe(0);
  });

  test("stadium densified CPU budget", () => {
    const segs = stadium(0.05);
    for (let i = 0; i < 3; i++) contourFactors(segs);
    const ms = cpuMsPerCall(() => contourFactors(segs), 10);
    // Paired interleaved census (step 0.05, n=2802):
    // M1 form 9.633 CPU-ms/call vs lazy 4.898 (ratio
    // 0.508; step 0.02: 20.417 vs 10.292). Budget sits
    // between, clearing the prepare share with headroom.
    expect(ms).toBeLessThan(7.5);
  }, 120000);
});
