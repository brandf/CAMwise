// v426guardringgrid — segments.ts gouge-guard mirrors,
// large-threshold ring-expansion grid (guardrestgrid §4.2;
// fallbacks scanner-cache / grid-below-64 not needed).
// guardrestgrid (790e8611, cohort-F) is unmerged: on this
// cohort-G base joinArcGouges (roundJoinDMax),
// kinkJoinWindows' and kinkJoinWindowsOut's gougeRefused,
// and the roundJoinsOut outward guard still full-scan the
// rest of the boundary per arc sample — guardD = min over
// every rest seg/chord, although only the verdict
// guardD < threshold is read. Census on base 7d3a5768
// (CPU-ms min-batch): contourFactors star128 (256 segs,
// ~171deg turns, 35 samples/junction, inward + outward
// guards) 718.3, blob256 141.9, blob512 523.2, kink12.5
// densified x64 (257 segs) 38.3, rect4 0.42 — cost is
// junctions x bisection probes x samples x rest, and at
// large thresholds (blob dMax ~26.6) a plain coarse-grid
// square scan still checks every candidate in the square
// in cell order. Fix shape (census/profile-driven): exact
// threshold scan over a shared prepared rest — a bbox
// tree over wire-order entries queried best-first by bbox
// lower bound (ring expansion generalized; cell-ring
// machinery profiled at ~55% of blob guard time, the tree
// keeps the ordering without cells; bbox scan below tree
// size), a support-bound cap deciding never-refusing
// bracket-doubling probes, early exit on dist < threshold;
// non-finite/unbounded rest, sample, or threshold falls
// back to the verbatim full-min scan (a NaN dist poisons
// Math.min to NaN and the sample never refuses — the
// generator verdict, preserved bit-for-bit). Verdict pins
// below pass on base; CPU budgets fail on base.
import { describe, expect, test } from "bun:test";
import { contourFactors, type ClassSeg } from "./segments.ts";

function blob(n: number, r = 60, wob = 0.15): ClassSeg[] {
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    const rr = r * (1 + wob * Math.sin(3 * a + 1));
    pts.push({ x: rr * Math.cos(a), y: rr * Math.sin(a) });
  }
  return pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % n]! }));
}

function star(n: number, r1 = 60, r2 = 45): ClassSeg[] {
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < 2 * n; i++) {
    const a = (Math.PI * i) / n;
    const rr = i % 2 ? r2 : r1;
    pts.push({ x: rr * Math.cos(a), y: rr * Math.sin(a) });
  }
  return pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! }));
}

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
  kind: "line",
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});

function densify(s: ClassSeg, k: number): ClassSeg[] {
  if (s.kind !== "line") return [s];
  const out: ClassSeg[] = [];
  for (let i = 0; i < k; i++) {
    out.push(
      line(
        s.p1.x + ((s.p2.x - s.p1.x) * i) / k,
        s.p1.y + ((s.p2.y - s.p1.y) * i) / k,
        s.p1.x + ((s.p2.x - s.p1.x) * (i + 1)) / k,
        s.p1.y + ((s.p2.y - s.p1.y) * (i + 1)) / k,
      ),
    );
  }
  return out;
}

// kinkstub probe shape, lines densified x64 so the kink
// guards scan a ~255-seg rest / ~256 chords.
function kinkDensified(d: number): ClassSeg[] {
  const t = Math.tan((d * Math.PI) / 180);
  const shape: ClassSeg[] = [
    line(0, 36 * t, 36, 0),
    { kind: "arc", c: { x: 36, y: 4 }, r: 4, a0: -90, a1: 0 },
    line(40, 4, 40 - 36 * t, 40),
    line(40 - 36 * t, 40, 0, 40),
    line(0, 40, 0, 36 * t),
  ];
  return shape.flatMap((s) => densify(s, 64));
}

function cpuMs(fn: () => unknown, reps: number): number {
  fn();
  let best = Infinity;
  for (let b = 0; b < 5; b++) {
    const t0 = process.cpuUsage();
    for (let i = 0; i < reps; i++) fn();
    const t = process.cpuUsage(t0);
    best = Math.min(best, (t.user + t.system) / 1000 / reps);
  }
  return best;
}

describe("guard ring grid verdict pins (v426guardringgrid)", () => {
  test("blob256 roundJoins exact, roundJoinsOut empty (large threshold)", () => {
    const f = contourFactors(blob(256));
    expect(f.sharp).toBeCloseTo(6.2842, 3);
    expect(f.roundJoins.length).toBe(202);
    expect(f.roundJoins[0]).toEqual([0.05022305721589928, 26.649157501276168]);
    expect(f.roundJoinsOut).toEqual([]);
    expect(f.kinkJoins).toEqual([]);
    expect(f.kinkJoinsOut).toEqual([]);
  }, 120000);

  test("star128 roundJoins + roundJoinsOut exact", () => {
    const f = contourFactors(star(128));
    expect(f.roundJoins.length).toBe(128);
    expect(f.roundJoins[0]).toEqual([2.9947426777677424, 1.4911285400390626]);
    expect(f.roundJoinsOut.length).toBe(128);
    expect(f.roundJoinsOut[0]).toEqual([2.9947426777677424, 1.5048843383789063]);
  }, 120000);

  test("densified kink12.5 windows exact (kink + kinkOut guards, large rest)", () => {
    const f = contourFactors(kinkDensified(12.5));
    expect(f.kinkJoins).toEqual([
      [0.21816615649929116, 1.3685153792612255, 2.205105781555176],
      [0.21816615649929263, 1.3685153792612255, 2.205105781555176],
    ]);
    expect(f.kinkJoinsOut).toEqual([
      [0.21816615649929116, 2.0900224754586816, 9999],
      [0.21816615649929263, 2.0900224754586816, 9999],
    ]);
  }, 120000);

  test("hostile/degenerate: NaN seg, huge rect, empty, lone line", () => {
    const nanForm: ClassSeg[] = [
      line(0, 0, 100, 0),
      line(100, 0, 100, 60),
      line(NaN, 60, 0, 60),
      line(0, 60, 0, 0),
    ];
    expect(contourFactors(nanForm).sharp).toBe(2 * Math.PI);
    expect(contourFactors(nanForm).roundJoins).toEqual([]);
    const huge: ClassSeg[] = [
      line(0, 0, 1e6, 0),
      line(1e6, 0, 1e6, 6e5),
      line(1e6, 6e5, 0, 6e5),
      line(0, 6e5, 0, 0),
    ];
    expect(contourFactors(huge).roundJoins).toEqual([
      [Math.PI / 2, 300000.1],
      [Math.PI / 2, 300000.1],
      [Math.PI / 2, 300000.1],
      [Math.PI / 2, 300000.1],
    ]);
    expect(contourFactors([]).sharp).toBe(0);
    expect(contourFactors([line(0, 0, 10, 0)]).roundJoins).toEqual([]);
  });

  test("cross-shift: repeat byte-identical, input unmutated", () => {
    const segs = kinkDensified(12.5);
    const before = JSON.stringify(segs);
    const a = contourFactors(segs);
    const b = contourFactors(segs);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(segs)).toBe(before);
    expect(a.kinkJoins[0]![2]).toBe(2.205105781555176);
  }, 120000);
});

describe("guard ring grid CPU budgets (v426guardringgrid)", () => {
  test("star128 contourFactors < 90 CPU-ms (base 718)", () => {
    const segs = star(128);
    expect(cpuMs(() => contourFactors(segs), 2)).toBeLessThan(90);
  }, 120000);

  test("blob256 contourFactors < 45 CPU-ms (base 142, large threshold)", () => {
    const segs = blob(256);
    expect(cpuMs(() => contourFactors(segs), 3)).toBeLessThan(45);
  }, 120000);

  test("kink12.5 densified contourFactors < 18 CPU-ms (base 38)", () => {
    const segs = kinkDensified(12.5);
    expect(cpuMs(() => contourFactors(segs), 5)).toBeLessThan(18);
  }, 120000);
});
