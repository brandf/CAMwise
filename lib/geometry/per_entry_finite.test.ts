// v426perentryfinite — per-entry finite partition on the
// prepared-rest threshold scan (preparedflatlazy §4.1
// shared finite flag; fallbacks preparedChords eager /
// diagonal theta-floor not needed if primary builds).
// preparedflatlazy 1b7933d2 is unmerged on this cohort-H
// base, so this slice builds its prepared-rest scan (lazy
// preparedFlat gate included) directly here WITH the
// per-entry partition and supersedes it on stack (keep
// ONE scan, this form). Census (probe vs preparedflatlazy
// tree, CPU-ms min-batch, load ~15-28): free swing (d6 r4
// theta pi/2, 55 samples) over densified circle rest
// n=1024: good 0.019-0.026, +1 NaN seg (poison)
// 3.58-4.53, NaN seg skipped as incident 3.30-3.81, +1
// far unbounded (1e200) seg 3.06-3.34, wall+NaN 3.86 —
// one bad entry flips finite=false, no tree builds, and
// every sample verbatim-scans the whole rest (a NaN min
// never early-exits). k NaN bad segs: k=1 3.66, 64 5.25,
// 512 5.41. Prepare n=1024 good 1.33 vs poison 0.41 —
// tree build ~0.9 once, repaid by one swing call.
// contourFactors level: densified rect + NaN line drops
// upstream (arcs []), +huge 1e200 circle exact and
// capped-fast — gain surface is the hostile direct
// predicate / skipped-incident form, verdict-identical.
// Derivation: finite recorded per entry (same guardBounded
// field set); tree/side over finite entries only, bad
// indices side-listed. guardRefusedAt at bounded
// sample/threshold scans bad non-skipped entries verbatim
// first — NaN dist returns false at once (Math.min
// poison, exact), minBad < threshold returns true, else
// the finite tree/flat scan decides; finite-entry dists
// are never NaN at a bounded sample, so the verbatim
// min verdict is reproduced bit-for-bit. Unbounded
// sample/threshold keeps the verbatim full-min unchanged.
// guardNeverRefuses: non-skipped bad still never skips;
// all-bad-skipped reads the finite support cap.
// M1: verdict pins pass; tree-over-finite and CPU budget
// fail (shared flag, no tree, verbatim per sample).
import { describe, expect, test } from "bun:test";
import {
  contourFactors,
  guardPrepareSegs,
  swingArcGouges,
  type ClassSeg,
  type GuardRest,
} from "./segments.ts";

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
  kind: "line",
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});

function circleDens(n: number, R = 60): ClassSeg[] {
  const segs: ClassSeg[] = [];
  for (let i = 0; i < n; i++) {
    const a0 = (2 * Math.PI * i) / n;
    const a1 = (2 * Math.PI * (i + 1)) / n;
    segs.push(
      line(R * Math.cos(a0), R * Math.sin(a0), R * Math.cos(a1), R * Math.sin(a1)),
    );
  }
  return segs;
}

function cpuMs(fn: () => unknown, reps: number): number {
  for (let i = 0; i < reps * 2; i++) fn();
  let best = Infinity;
  for (let b = 0; b < 5; b++) {
    const t0 = process.cpuUsage();
    for (let i = 0; i < reps; i++) fn();
    const t = process.cpuUsage(t0);
    best = Math.min(best, (t.user + t.system) / 1000 / reps);
  }
  return best;
}

// Free swing inside a big densified circle: samples at
// radius 2, threshold 5.95, rest at R=60 — never refuses
// unless a wall/bad-close seg says so.
const C = { x: 0, y: 0 };
const U0 = { x: 0, y: 1 };
const swing = (rest: GuardRest, skipA = -1, skipB = -1, skipC = -1): boolean =>
  swingArcGouges(C, 4, Math.PI / 2, U0, 6, rest, skipA, skipB, skipC);

const nanSeg = line(NaN, 0, 20, 0);
const wall = line(-6, 7, 6, 7); // top sample (0,2) is 5mm away < 5.95
const farBad = line(1e200, 1e200, 1e200 + 1, 1e200);
// Huge circle whose near edge passes through the sample
// ring: dist ~0, but centre/radius unbounded.
const closeBad: ClassSeg = { kind: "circle", c: { x: 0, y: 2 - 1e200 }, r: 1e200 };

describe("per-entry finite verdict pins (v426perentryfinite)", () => {
  test("NaN poison: wall refuses alone, never with a NaN rest seg", () => {
    expect(swing(guardPrepareSegs([wall, ...circleDens(256, 200)]))).toBe(true);
    expect(swing(guardPrepareSegs([wall, nanSeg, ...circleDens(256, 200)]))).toBe(false);
    expect(swing(guardPrepareSegs([nanSeg, wall, ...circleDens(256, 200)]))).toBe(false);
    expect(swing(guardPrepareSegs([nanSeg, ...circleDens(256)]))).toBe(false);
  });

  test("skipped incident NaN seg: verdict is the finite rest's", () => {
    // Bad seg at index 0, skipped as incident: wall decides.
    expect(swing(guardPrepareSegs([nanSeg, wall, ...circleDens(256, 200)]), 0)).toBe(true);
    expect(swing(guardPrepareSegs([nanSeg, ...circleDens(256)]), 0)).toBe(false);
    // Same rest unskipped poisons.
    expect(swing(guardPrepareSegs([nanSeg, wall, ...circleDens(256, 200)]))).toBe(false);
  });

  test("far unbounded seg: no poison, finite rest decides", () => {
    expect(swing(guardPrepareSegs([farBad, wall, ...circleDens(256, 200)]))).toBe(true);
    expect(swing(guardPrepareSegs([farBad, ...circleDens(256)]))).toBe(false);
  });

  test("close unbounded seg refuses; NaN anywhere still poisons", () => {
    expect(swing(guardPrepareSegs([closeBad, ...circleDens(256, 200)]))).toBe(true);
    // Ordering trap: close-bad first must not early-return
    // true before the NaN poison is seen, either order.
    expect(swing(guardPrepareSegs([closeBad, nanSeg, ...circleDens(256, 200)]))).toBe(false);
    expect(swing(guardPrepareSegs([nanSeg, closeBad, ...circleDens(256, 200)]))).toBe(false);
  });

  test("unbounded sample/threshold keeps verbatim verdict", () => {
    const rest: ClassSeg[] = [{ kind: "circle", c: { x: 0, y: 1.2e200 }, r: 1 }];
    expect(
      swingArcGouges({ x: 0, y: 0 }, 1e200, Math.PI / 2, U0, 1.5e200, guardPrepareSegs(rest), -1, -1, -1),
    ).toBe(true);
  });

  test("contourFactors huge-circle form exact (bad seg in wire order)", () => {
    const base: ClassSeg[] = [
      line(4, 0, 36, 0),
      { kind: "arc", c: { x: 36, y: 4 }, r: 4, a0: -90, a1: 0 },
      line(40, 4, 40, 7),
      { kind: "arc", c: { x: 36, y: 7 }, r: 4, a0: 0, a1: 90 },
      line(36, 11, 4, 11),
      { kind: "arc", c: { x: 4, y: 7 }, r: 4, a0: 90, a1: 180 },
      line(0, 7, 0, 4),
      { kind: "arc", c: { x: 4, y: 4 }, r: 4, a0: 180, a1: 270 },
    ];
    const form: ClassSeg[] = [
      base[0]!,
      { kind: "circle", c: { x: 36 - 1e200, y: 0 }, r: 1e200 },
      ...base.slice(1),
    ];
    expect(contourFactors(form).arcs).toEqual([
      [2 * Math.PI, 1e200],
      [Math.PI / 2, 4, 4],
      [Math.PI / 2, 4, 4],
      [Math.PI / 2, 4, 4],
      [Math.PI / 2, 4, 4],
    ]);
  });

  test("cross-shift: repeat byte-identical, input unmutated", () => {
    const form = [farBad, wall, ...circleDens(128, 200)];
    const snapshot = JSON.stringify(form);
    const first = swing(guardPrepareSegs(form));
    const second = swing(guardPrepareSegs(form));
    expect(second).toBe(first);
    expect(JSON.stringify(form)).toBe(snapshot);
    const poison = [nanSeg, wall, ...circleDens(128, 200)];
    expect(swing(guardPrepareSegs(poison))).toBe(swing(guardPrepareSegs(poison)));
  });
});

describe("per-entry finite tree + CPU budget (v426perentryfinite)", () => {
  test("tree builds over finite entries despite one bad seg", () => {
    const rest = guardPrepareSegs([nanSeg, ...circleDens(1024)]);
    expect(rest.finite).toBe(false);
    expect(rest.nodeLo.length).toBeGreaterThan(0);
    // Bad index 0 is in neither tree order nor side list.
    expect(Array.from(rest.order).includes(0)).toBe(false);
    expect(Array.from(rest.side).includes(0)).toBe(false);
    expect(rest.order.length + rest.side.length).toBe(1024);
  });

  test("poison/skipped/far-unbounded swing n=1024 < 0.1 CPU-ms/call (base 3.1-4.5)", () => {
    const poison = guardPrepareSegs([nanSeg, ...circleDens(1024)]);
    expect(cpuMs(() => swing(poison), 50)).toBeLessThan(0.1);
    const skipped = guardPrepareSegs([nanSeg, ...circleDens(1024)]);
    expect(cpuMs(() => swing(skipped, 0), 50)).toBeLessThan(0.1);
    const far = guardPrepareSegs([farBad, ...circleDens(1024)]);
    expect(cpuMs(() => swing(far), 50)).toBeLessThan(0.1);
  }, 120000);
});
