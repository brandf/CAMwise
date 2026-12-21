// v426rawprobefloor — raw offset probe floor
// (battery_v426polybandscancost §4.1): after that slice
// cheapens offsetLoop's guard, offsetLoopRawDetailed is the
// probe floor at cap (blob256 raw 3.5 of 5.5 CPU-ms on its
// tree). That slice is unmerged, so on this base (fbc6db86)
// census first-hand (scratch v426rawprobefloor/census.ts,
// CPU-ms min-batch, loadavg ~15) separates raw from guard:
//   blob256 raw d1.5            6.128 CPU-ms
//   blob256 raw d1.5 miter      0.200  (join guard off)
//   blob256 raw d-1.5           0.482  (no round join)
//   blob256 raw d-1.5 round     6.789  (full-seg guard)
//   u256 raw d1.5 / miter       1.644 / 0.197
//   blob48 raw d1.5             0.387
//   arc128 raw d1.5             0.354
// The join gouge guard is ~97% of raw cost at cap: every
// vertex samples its join arc (5-degree steps) and each
// sample scans the FULL boundary (distToLoop over pts
// outward; distToSegFull over segs inward/swing), although
// only the verdict guardD < joinR - 0.05 is read. The
// trim-arcs block likewise reads only distToLoop >=
// trimTol - 0.05. Fix shape (M2): exact-result prefilters
// inside offsetLoopRawDetailed only — per-edge/seg bbox
// lower-bound skip + capped threshold scan (early exit
// only when the boundary is all-finite, so NaN propagation
// matches the full scan), sweep-fix kept.find -> Map.
// No verdict/output may move: pins below are base values.
// Perf budgets are CPU-ms min-batch (wall at fleet load
// measures the scheduler); ratio leg is load-immune-ish.
//
// Run: bun test lib/geometry/offset_raw_cost.test.ts
import { describe, expect, test } from "bun:test";
import { offsetLoopRaw } from "./offset.ts";
import type { Loop, Pt } from "./loops.ts";

function loopOf(pts: Pt[]): Loop {
  return {
    layer: "",
    closed: true,
    segs: pts.map((a, i) => ({
      kind: "line" as const,
      p1: a,
      p2: pts[(i + 1) % pts.length]!,
    })),
  };
}
function blobPts(n: number): Pt[] {
  const p: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI;
    p.push({ x: 30 + 20 * Math.cos(a), y: 30 + 12 * Math.sin(a) });
  }
  return p;
}
function uPts(w: number, sub: number): Pt[] {
  const x0 = 30 - w / 2, x1 = 30 + w / 2;
  const c: Pt[] = [
    { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 60 }, { x: x1, y: 60 },
    { x: x1, y: 20 }, { x: x0, y: 20 }, { x: x0, y: 60 }, { x: 0, y: 60 },
  ];
  const pts: Pt[] = [];
  for (let i = 0; i < c.length; i++) {
    const a = c[i]!, b = c[(i + 1) % c.length]!;
    for (let k = 0; k < sub; k++) {
      pts.push({ x: a.x + ((b.x - a.x) * k) / sub, y: a.y + ((b.y - a.y) * k) / sub });
    }
  }
  return pts;
}
function dentPts(n: number): Pt[] {
  const p: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI;
    const r = 20 - 14 * Math.exp(-Math.pow((a - Math.PI / 2) / 0.18, 2));
    p.push({ x: 30 + r * Math.cos(a), y: 30 + r * Math.sin(a) });
  }
  return p;
}
function arcCircle(n: number): Loop {
  const segs: Loop["segs"] = [];
  for (let i = 0; i < n; i++) {
    segs.push({
      kind: "arc", c: { x: 30, y: 30 }, r: 25,
      a0: (i / n) * 2 * Math.PI, a1: ((i + 1) / n) * 2 * Math.PI, ccw: true,
    });
  }
  return { layer: "", closed: true, segs };
}
function roundedRect(): Loop {
  const r = 3, W = 60, H = 40;
  return {
    layer: "", closed: true,
    segs: [
      { kind: "line", p1: { x: r, y: 0 }, p2: { x: W - r, y: 0 } },
      { kind: "arc", c: { x: W - r, y: r }, r, a0: -Math.PI / 2, a1: 0, ccw: true },
      { kind: "line", p1: { x: W, y: r }, p2: { x: W, y: H - r } },
      { kind: "arc", c: { x: W - r, y: H - r }, r, a0: 0, a1: Math.PI / 2, ccw: true },
      { kind: "line", p1: { x: W - r, y: H }, p2: { x: r, y: H } },
      { kind: "arc", c: { x: r, y: H - r }, r, a0: Math.PI / 2, a1: Math.PI, ccw: true },
      { kind: "line", p1: { x: 0, y: H - r }, p2: { x: 0, y: r } },
      { kind: "arc", c: { x: r, y: r }, r, a0: Math.PI, a1: (3 * Math.PI) / 2, ccw: true },
    ],
  };
}

/** Interleaved min-batch CPU-ms/call (alternating batches
 * cancel drift; CPU time, not wall — fleet load). */
function interleavedMinCpuMs(
  a: () => unknown, b: () => unknown,
  repsA: number, repsB: number, batches = 5,
): [number, number] {
  let bestA = Infinity, bestB = Infinity;
  for (let i = 0; i < batches; i++) {
    let c0 = process.cpuUsage();
    for (let k = 0; k < repsA; k++) a();
    let c = process.cpuUsage(c0);
    bestA = Math.min(bestA, (c.user + c.system) / 1000 / repsA);
    c0 = process.cpuUsage();
    for (let k = 0; k < repsB; k++) b();
    c = process.cpuUsage(c0);
    bestB = Math.min(bestB, (c.user + c.system) / 1000 / repsB);
  }
  return [bestA, bestB];
}

describe("offsetLoopRaw probe floor (v426rawprobefloor)", () => {
  test("verdict pins: exact raw output shape unmoved", () => {
    const blob = offsetLoopRaw(loopOf(blobPts(256)), 1.5);
    expect(blob?.length).toBe(256);
    expect(blob?.[0]).toEqual({
      kind: "line",
      p1: { x: 51.50031374496482, y: 30 },
      p2: { x: 51.49303594113915, y: 30.355811422382004 },
    });
    // Inward round join: full-seg gouge guard path.
    const roundIn = offsetLoopRaw(loopOf(blobPts(256)), -1.5, { join: "round" });
    expect(roundIn?.length).toBe(256);
    expect(roundIn?.every((s) => s.kind === "line")).toBe(true);
    expect(roundIn?.[0]).toEqual({
      kind: "line",
      p1: { x: 48.49968625503518, y: 30 },
      p2: { x: 48.49491680670902, y: 30.233178062167887 },
    });
    // U-notch densified: join arcs at the 6 convex corners,
    // gouge/miter verdicts at the notch — exact kind string.
    const u256 = offsetLoopRaw(loopOf(uPts(8, 32)), 1.5);
    expect(u256?.length).toBe(262);
    expect(u256?.map((s) => s.kind[0]).join("")).toBe(
      "a" + "l".repeat(32) + "a" + "l".repeat(32) + "a" + "l".repeat(32) +
      "a" + "l".repeat(96) + "a" + "l".repeat(32) + "a" + "l".repeat(32),
    );
    const u32 = offsetLoopRaw(loopOf(uPts(8, 4)), 1.5);
    expect(u32?.length).toBe(38);
    expect(u32?.map((s) => s.kind[0]).join("")).toBe(
      "allllallllallllallllllllllllallllallll",
    );
    // Arc-heavy loop: sweep-fix path, exact first arc.
    const arcs = offsetLoopRaw(arcCircle(128), 1.5);
    expect(arcs?.length).toBe(128);
    expect(arcs?.[0]).toEqual({
      kind: "arc", c: { x: 30, y: 30 }, r: 26.5,
      a0: 0, a1: 0.04908738521234052, ccw: true,
    });
    // Trim-arcs: corner arcs (r=3) eroded past at d=-5 drop
    // to the miter rect — exact 4 lines.
    expect(offsetLoopRaw(roundedRect(), -5)).toEqual([
      { kind: "line", p1: { x: 5, y: 5 }, p2: { x: 55, y: 5 } },
      { kind: "line", p1: { x: 55, y: 5 }, p2: { x: 55, y: 35 } },
      { kind: "line", p1: { x: 55, y: 35 }, p2: { x: 5, y: 35 } },
      { kind: "line", p1: { x: 5, y: 35 }, p2: { x: 5, y: 5 } },
    ]);
    expect(offsetLoopRaw(loopOf(dentPts(64)), 1.5)?.length).toBe(70);
    expect(offsetLoopRaw(loopOf(dentPts(64)), -0.5)?.length).toBe(64);
    // Mixed per-segment offsets incl. 0 (F13 step form).
    const rect = loopOf([
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 0, y: 30 },
    ]);
    expect(offsetLoopRaw(rect, [0, -2, -2, -2])?.length).toBe(4);
    expect(offsetLoopRaw(rect, 2)?.length).toBe(8);
  });

  test("hostile/degenerate + cross-shift repeat byte-identical", () => {
    expect(offsetLoopRaw(loopOf([{ x: 0, y: 0 }, { x: 10, y: 0 }]), 1)?.length)
      .toBe(4);
    // Suite-debt chunk17: non-finite loop coords refuse
    // uniform (null), no NaN ring invented.
    expect(
      offsetLoopRaw(loopOf([{ x: 0, y: 0 }, { x: NaN, y: 0 }, { x: 0, y: 10 }]), 1),
    ).toBeNull();
    const huge = loopOf([
      { x: 0, y: 0 }, { x: 1e6, y: 0 }, { x: 1e6, y: 1e6 }, { x: 0, y: 1e6 },
    ]);
    expect(offsetLoopRaw(huge, 1)?.length).toBe(8);
    // Cross-shift: same loop object reused across calls
    // (state carried) and fresh form — byte-identical.
    const loop = loopOf(blobPts(64));
    const j1 = JSON.stringify(offsetLoopRaw(loop, 1.5));
    const j2 = JSON.stringify(offsetLoopRaw(loop, 1.5));
    const j3 = JSON.stringify(offsetLoopRaw(loopOf(blobPts(64)), 1.5));
    expect(j2).toBe(j1);
    expect(j3).toBe(j1);
  });

  test("raw cost budget at cap: join guard must not scan full boundary per sample", () => {
    const blob256 = loopOf(blobPts(256));
    const blob48 = loopOf(blobPts(48));
    // Warm JIT on both forms before measuring.
    offsetLoopRaw(blob256, 1.5);
    offsetLoopRaw(blob48, 1.5);
    const [ms256, ms48] = interleavedMinCpuMs(
      () => offsetLoopRaw(blob256, 1.5),
      () => offsetLoopRaw(blob48, 1.5),
      30, 100,
    );
    // Base: 6.128 CPU-ms, ratio 15.8. Budget: 2.0 CPU-ms
    // (>3x under base; miter floor is 0.200) and ratio < 10.
    expect(ms256).toBeLessThan(2.0);
    expect(ms256 / ms48).toBeLessThan(10);
  }, 60_000);

  test("raw cost budget: inward round-join full-seg guard + densified U", () => {
    const blob256 = loopOf(blobPts(256));
    const u256 = loopOf(uPts(8, 32));
    offsetLoopRaw(blob256, -1.5, { join: "round" });
    offsetLoopRaw(u256, 1.5);
    const [msRound, msU] = interleavedMinCpuMs(
      () => offsetLoopRaw(blob256, -1.5, { join: "round" }),
      () => offsetLoopRaw(u256, 1.5),
      30, 50,
    );
    // Base: 6.789 and 1.644 CPU-ms. Budgets >3x / >2x under.
    expect(msRound).toBeLessThan(2.0);
    expect(msU).toBeLessThan(0.8);
  }, 60_000);
});
