// v426manybadrest — many-bad rests on the prepared-rest
// threshold scan (perentryfinite §4.3: k non-NaN bad
// entries scan verbatim per sample O(k); a bad-entry prune
// whose bbox gap cannot overflow, census first).
// perentryfinite 2f9dcb7a is unmerged on this cohort-H
// base, so this slice carries its prepared-rest scan
// (per-entry finite partition included) directly here WITH
// the many-bad prune and supersedes it on stack (keep ONE
// scan, this form). Census (probe vs perentryfinite tree,
// CPU-ms min-batch, load ~16-22; free swing d6 r4 theta
// pi/2, 55 samples, threshold 5.95, densified circle rest
// n=1024 + k bad; good swing 0.010): far line cluster
// k=512 1.594 / k=1024 2.578, scattered radius-1e200
// k=512 1.496, far circle 1.071, far arc 5.695, far poly
// 3.901, far long line (dy~1e160) 1.563, Inf-centre arc
// 5.434 (dist always Inf — inert), NaN seg last after 512
// far + wall 1.399 (verbatim order), huge-dx NaN line
// 0.0055 at any k (first entry poisons), near-tangent
// circle (bbox gap 1.4e184 << scale 2e200) k=512 1.203.
// Derivation: partition bad entries at prepare into inert
// (dist provably Inf: arc/circle Inf centre + finite
// r/angles, circle finite centre + Inf r — dropped from
// the refused scan, kept in `bad`), prunable (all fields
// finite |field|<=1e300, edge dx/dy finite — median bbox
// tree; a node prunes when max axis bbox gap, never
// squared so it cannot overflow, is >= threshold*(1+1e-4)
// and >= 1e-9 * node entry scale and the per-axis
// line-numerator bound holds, so every dist in the node
// is non-NaN and >= threshold), and verbatim (the rest,
// scanned first; NaN poisons at once). Refusal from
// either bad part only after both are seen (close-bad +
// later-NaN trap). Near-tangent gap<<scale descends to
// verbatim leaves.
// M1: verdict pins pass; bad-tree structure + CPU budgets
// fail (verbatim O(k) per sample).
import { describe, expect, test } from "bun:test";
import {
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

const K = 512;
const wall = line(-6, 7, 6, 7); // top sample (0,2) is 5mm away < 5.95
const nanSeg = line(NaN, 0, 20, 0);
const closeBad: ClassSeg = { kind: "circle", c: { x: 0, y: 2 - 1e200 }, r: 1e200 };
const farLines = (k: number): ClassSeg[] =>
  Array.from({ length: k }, (_, i) => line(1e200, i * 10, 1e200, i * 10 + 1));
const farScattered = (k: number): ClassSeg[] =>
  Array.from({ length: k }, (_, i) => {
    const a = (2 * Math.PI * i) / k;
    const x = 1e200 * Math.cos(a);
    const y = 1e200 * Math.sin(a);
    return line(x, y, x, y + 1);
  });
const farArcs = (k: number): ClassSeg[] =>
  Array.from({ length: k }, (_, i) => ({
    kind: "arc",
    c: { x: 1e200, y: i * 10 },
    r: 1,
    a0: 0,
    a1: 90,
  }) as ClassSeg);
const farPolys = (k: number): ClassSeg[] =>
  Array.from({ length: k }, (_, i) => ({
    kind: "poly",
    pts: [
      { x: 1e200, y: i * 10 },
      { x: 1e200, y: i * 10 + 1 },
      { x: 1e200, y: i * 10 + 2 },
    ],
  }) as ClassSeg);
const infArcs = (k: number): ClassSeg[] =>
  Array.from({ length: k }, (_, i) => ({
    kind: "arc",
    c: { x: Infinity, y: i * 10 },
    r: 5,
    a0: 0,
    a1: 90,
  }) as ClassSeg);
const hugeDxNaN = (k: number): ClassSeg[] =>
  Array.from({ length: k }, (_, i) =>
    line(1e200, 1e200 + i * 10, 2e200, -1e200 + i * 10),
  );
const nearTangent = (k: number): ClassSeg[] =>
  Array.from({ length: k }, (_, i) => ({
    kind: "circle",
    c: { x: 1e200, y: i * 10 },
    r: 1e200 - 1.4e184,
  }) as ClassSeg);

describe("many-bad verdict pins (v426manybadrest)", () => {
  test("many far bad: finite rest decides, either order", () => {
    expect(swing(guardPrepareSegs([...farLines(K), ...circleDens(1024)]))).toBe(false);
    expect(swing(guardPrepareSegs([wall, ...farLines(K), ...circleDens(256, 200)]))).toBe(true);
    expect(swing(guardPrepareSegs([...farLines(K), wall, ...circleDens(256, 200)]))).toBe(true);
    expect(swing(guardPrepareSegs([...farScattered(K), ...circleDens(1024)]))).toBe(false);
    expect(swing(guardPrepareSegs([...farArcs(K), wall, ...circleDens(256, 200)]))).toBe(true);
    expect(swing(guardPrepareSegs([...farPolys(K), ...circleDens(1024)]))).toBe(false);
  });

  test("NaN among many far poisons, wherever it sits", () => {
    expect(
      swing(guardPrepareSegs([wall, ...farLines(K), nanSeg, ...circleDens(256, 200)])),
    ).toBe(false);
    expect(
      swing(guardPrepareSegs([nanSeg, wall, ...farLines(K), ...circleDens(256, 200)])),
    ).toBe(false);
    // Skipped incident NaN among many far: wall decides.
    expect(
      swing(guardPrepareSegs([nanSeg, ...farLines(K), wall, ...circleDens(256, 200)]), 0),
    ).toBe(true);
  });

  test("close bad among many far refuses; NaN still poisons", () => {
    expect(swing(guardPrepareSegs([...farLines(K), closeBad, ...circleDens(256, 200)]))).toBe(true);
    expect(
      swing(guardPrepareSegs([...farLines(K), closeBad, nanSeg, ...circleDens(256, 200)])),
    ).toBe(false);
    // Skipped close bad among many far: finite rest decides.
    expect(
      swing(guardPrepareSegs([closeBad, ...farLines(K), ...circleDens(1024)]), 0),
    ).toBe(false);
  });

  test("inert Inf forms never poison or refuse", () => {
    expect(swing(guardPrepareSegs([...infArcs(K), ...circleDens(1024)]))).toBe(false);
    expect(swing(guardPrepareSegs([wall, ...infArcs(K), ...circleDens(256, 200)]))).toBe(true);
    const infCircles: ClassSeg[] = Array.from({ length: K }, (_, i) => ({
      kind: "circle",
      c: { x: -Infinity, y: i * 10 },
      r: 3,
    }));
    expect(swing(guardPrepareSegs([wall, ...infCircles, ...circleDens(256, 200)]))).toBe(true);
    const infR: ClassSeg[] = Array.from({ length: K }, () => ({
      kind: "circle",
      c: { x: 0, y: 0 },
      r: Infinity,
    }));
    expect(swing(guardPrepareSegs([wall, ...infR, ...circleDens(256, 200)]))).toBe(true);
  });

  test("huge-dx NaN-dist lines poison; near-tangent circles do not", () => {
    expect(swing(guardPrepareSegs([wall, ...hugeDxNaN(K), ...circleDens(256, 200)]))).toBe(false);
    expect(swing(guardPrepareSegs([...nearTangent(K), ...circleDens(1024)]))).toBe(false);
    expect(swing(guardPrepareSegs([wall, ...nearTangent(K), ...circleDens(256, 200)]))).toBe(true);
  });

  test("cross-shift: repeat byte-identical, input unmutated", () => {
    const form = [...farLines(64), wall, ...circleDens(128, 200)];
    const snapshot = JSON.stringify(form);
    const first = swing(guardPrepareSegs(form));
    const second = swing(guardPrepareSegs(form));
    expect(second).toBe(first);
    expect(JSON.stringify(form)).toBe(snapshot);
  });
});

describe("many-bad tree + CPU budget (v426manybadrest)", () => {
  test("bad entries partition: prunable tree + verbatim + inert", () => {
    const rest = guardPrepareSegs([
      ...farLines(K),
      nanSeg,
      ...infArcs(8),
      ...circleDens(256),
    ]) as GuardRest & {
      badOrder?: Int32Array;
      badVerbatim?: Int32Array;
      badInert?: number;
    };
    expect(rest.bad.length).toBe(K + 1 + 8);
    expect(rest.badOrder?.length).toBe(K);
    expect(Array.from(rest.badVerbatim ?? [])).toEqual([K]);
    expect(rest.badInert).toBe(8);
  });

  test("k=512 far/inert/NaN-last swing < 0.1 CPU-ms/call (base 1.4-5.7)", () => {
    const cluster = guardPrepareSegs([...farLines(K), ...circleDens(1024)]);
    expect(cpuMs(() => swing(cluster), 50)).toBeLessThan(0.1);
    const scattered = guardPrepareSegs([...farScattered(K), ...circleDens(1024)]);
    expect(cpuMs(() => swing(scattered), 50)).toBeLessThan(0.1);
    const arcs = guardPrepareSegs([...farArcs(K), ...circleDens(1024)]);
    expect(cpuMs(() => swing(arcs), 50)).toBeLessThan(0.1);
    const polys = guardPrepareSegs([...farPolys(K), ...circleDens(1024)]);
    expect(cpuMs(() => swing(polys), 50)).toBeLessThan(0.1);
    const inert = guardPrepareSegs([...infArcs(K), ...circleDens(1024)]);
    expect(cpuMs(() => swing(inert), 50)).toBeLessThan(0.1);
    const nanLast = guardPrepareSegs([
      wall,
      ...farLines(K),
      nanSeg,
      ...circleDens(256, 200),
    ]);
    expect(cpuMs(() => swing(nanLast), 50)).toBeLessThan(0.1);
  }, 120000);
});
