// v426shuffledrest — shuffled-rest median split on the
// prepared-rest threshold scan (swingrestunify §4.1;
// fallbacks preparedFlat gate / shared finite flag /
// scannercache §4 not needed if primary builds).
// swingrestunify ec8a00db is unmerged on this cohort-G
// base, so this slice builds its prepared-rest scan
// directly here WITH the median split in the tree build
// and supersedes it on stack (keep ONE scan, this form).
// Census (probe vs swingrestunify tree, deterministic
// candidate counts, 121 queries thr=2): rect40dens256
// wire split-half leaf entries 1236, shuffled 116732,
// bit-reversal 124388, reversed 1236; median-split 1236
// in every order. circle512: wire 320, shuffled 115352,
// median 320. Exact-candidate counts identical across
// orders/splits — verdict byte-identical by construction
// (node bbox contains its slice, exact dist decides).
// Coherence gate: mean consecutive bbox-centre jump /
// (diag/sqrt(n)) <= 1.28 wire/reversed across
// rect/circle/comb/star forms, >= 3.83 shuffled/bitrev;
// gate > 2 keeps wire rests on the current split-half
// tree exactly and median-partitions only incoherent
// rests. Skip indices are entry indices; `order` already
// indirection-maps them, so no skip remap is needed.
// M1 (this file, base API): verdict pins pass in every
// rest order; shuffled CPU budget fails (base full-scans
// every rest seg per sample, any order). M2 updates the
// API to guardPrepareSegs and adds the deterministic
// leaf-entry census.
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

function shuffled<T>(arr: T[], seed = 12345): T[] {
  const a = [...arr];
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

function bitRev<T>(arr: T[]): T[] {
  const n = arr.length;
  let bits = 0;
  while (1 << bits < n) bits++;
  const rev = (v: number): number => {
    let r = 0;
    for (let b = 0; b < bits; b++) r = (r << 1) | ((v >> b) & 1);
    return r;
  };
  return arr
    .map((_, i) => i)
    .sort((x, y) => rev(x) - rev(y))
    .map((i) => arr[i]!);
}

const orders = (segs: ClassSeg[]): [string, ClassSeg[]][] => [
  ["wire", segs],
  ["reversed", [...segs].reverse()],
  ["shuffle", shuffled(segs)],
  ["bitrev", bitRev(segs)],
];

// Free swing inside a big densified circle: samples near
// the centre, ~54mm from the rest, never refuses — every
// sample scans the whole rest on base.
const C = { x: 0, y: 0 };
const U0 = { x: 0, y: 1 };
const freeSwing = (rest: ClassSeg[]): boolean =>
  swingArcGouges(C, 4, Math.PI / 2, U0, 6, guardPrepareSegs(rest), -1, -1, -1);

function cpuMs(fn: () => unknown, reps: number): number {
  for (let i = 0; i < reps * 2; i++) fn();
  let best = Infinity;
  for (let b = 0; b < 9; b++) {
    const t0 = process.cpuUsage();
    for (let i = 0; i < reps; i++) fn();
    const t = process.cpuUsage(t0);
    best = Math.min(best, (t.user + t.system) / 1000 / reps);
  }
  return best;
}

describe("shuffled rest verdict pins (v426shuffledrest)", () => {
  test("free swing verdict identical in every rest order", () => {
    for (const [, ord] of orders(circleDens(512))) {
      expect(freeSwing(ord)).toBe(false);
    }
  });

  test("gouging wall verdict identical in every rest order", () => {
    // Wall at y=7 plus a densified far circle as filler
    // rest; top sample (0,2) is 5mm from the wall < 5.95.
    const rest = [line(-6, 7, 6, 7), ...circleDens(256, 200)];
    for (const [, ord] of orders(rest)) {
      expect(freeSwing(ord)).toBe(true);
    }
  });

  test("cross-shift: repeat byte-identical, input unmutated", () => {
    const form = shuffled(circleDens(256));
    const snapshot = JSON.stringify(form);
    const first = freeSwing(form);
    const second = freeSwing(form);
    expect(second).toBe(first);
    expect(JSON.stringify(form)).toBe(snapshot);
  });
});

// Deterministic traversal census over the prepared tree
// (replicates guardRefusedAt's node pruning, no early
// exit): leaf entries bbox-tested + exact candidates.
function leafCensus(
  rest: GuardRest,
  pts: { x: number; y: number }[],
  thr: number,
): { leaf: number; exact: number } {
  let leaf = 0;
  let exact = 0;
  const inflated = thr * (1 + 1e-12);
  const inflated2 = inflated * inflated;
  const gap2 = (node: number, p: { x: number; y: number }): number => {
    let dx = rest.nodeMinX[node]! - p.x;
    if (dx < 0) {
      dx = p.x - rest.nodeMaxX[node]!;
      if (dx < 0) dx = 0;
    }
    let dy = rest.nodeMinY[node]! - p.y;
    if (dy < 0) {
      dy = p.y - rest.nodeMaxY[node]!;
      if (dy < 0) dy = 0;
    }
    return dx * dx + dy * dy;
  };
  for (const p of pts) {
    if (rest.nodeLo.length && gap2(0, p) < inflated2) {
      const stack = [0];
      while (stack.length) {
        const node = stack.pop()!;
        const l = rest.nodeLeft[node]!;
        if (l < 0) {
          for (let k = rest.nodeLo[node]!; k < rest.nodeHi[node]!; k++) {
            const i = rest.order[k]!;
            leaf++;
            let dx = rest.minXs[i]! - p.x;
            if (dx < 0) {
              dx = p.x - rest.maxXs[i]!;
              if (dx < 0) dx = 0;
            }
            if (dx >= inflated) continue;
            let dy = rest.minYs[i]! - p.y;
            if (dy < 0) {
              dy = p.y - rest.maxYs[i]!;
              if (dy < 0) dy = 0;
            }
            if (
              dy < inflated &&
              !(dx > 0 && dy > 0 && dx * dx + dy * dy >= inflated2)
            )
              exact++;
          }
        } else {
          if (gap2(l, p) < inflated2) stack.push(l);
          const r = rest.nodeRight[node]!;
          if (gap2(r, p) < inflated2) stack.push(r);
        }
      }
    }
    leaf += rest.side.length;
  }
  return { leaf, exact };
}

describe("shuffled rest leaf census (v426shuffledrest)", () => {
  test("circle512 thr=2: shuffled leaf entries at wire level, exact identical", () => {
    const pts: { x: number; y: number }[] = [];
    for (let x = -55; x < 60; x += 7.3)
      for (let y = -55; y < 60; y += 7.3) pts.push({ x, y });
    const wire = leafCensus(guardPrepareSegs(circleDens(512)), pts, 2);
    expect(wire).toEqual({ leaf: 320, exact: 88 });
    for (const [, ord] of orders(circleDens(512)).slice(1)) {
      const got = leafCensus(guardPrepareSegs(ord), pts, 2);
      expect(got.exact).toBe(wire.exact);
      expect(got.leaf).toBeLessThanOrEqual(wire.leaf * 2);
    }
  });

  test("duplicate-centre hostile: median partition terminates, verdict exact", () => {
    // 200 coincident segs + wall: every centre key equal,
    // quickselect must still split and the wall refuse.
    const rest: ClassSeg[] = [line(-6, 7, 6, 7)];
    for (let i = 0; i < 200; i++) rest.push(line(100, 100, 101, 100));
    for (const [, ord] of orders(rest)) {
      expect(freeSwing(ord)).toBe(true);
    }
    const far: ClassSeg[] = [];
    for (let i = 0; i < 200; i++) far.push(line(100, 100, 101, 100));
    for (const [, ord] of orders(far)) {
      expect(freeSwing(ord)).toBe(false);
    }
  });
});

describe("shuffled rest CPU budget (v426shuffledrest)", () => {
  test("shuffled circle1024 free swing < 0.1 CPU-ms/call (base full scan)", () => {
    const rest = guardPrepareSegs(shuffled(circleDens(1024)));
    expect(
      cpuMs(() => swingArcGouges(C, 4, Math.PI / 2, U0, 6, rest, -1, -1, -1), 200),
    ).toBeLessThan(0.1);
  }, 120000);
});
