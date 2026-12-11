// v426polybandscancost — poly island band-scan classify cost
// (battery_v426polyislandbands §4.3): <=384 probes + <=64
// bisections per finite-max poly island <=256 segs, measured
// 2.8-5.9 s/island banded, ~2.1 s monotone, under fleet load;
// on stack adds to pinch arc/pocket scans + guard scans. The
// band-emission mechanism is DONE/READY awaiting cohort merge
// and not in this tree; the in-tree cost surface is the shared
// per-probe path every guard/band scan pays: offsetLoop's
// selfIntersects + parallel-curve/side guard.
//
// Census Dec 11, 2026 on base fbc6db86 (scratch
// v426polybandscancost/census2.ts; interleaved min-batch,
// loadavg ~22): per-probe op counts from code structure at
// 256 chord segs (blob256 d1.5, raw out 256): selfIntersects
// ~32k non-adjacent pairs x segsCross, guard ~512 samples x
// (distToLoop 256 distToSeg + pointInLoop 256 edge tests +
// incidentOffsets 256-seg scan) — ~400k primitive tests per
// probe, ~180M per 448-probe band scan, matching the filed
// seconds/island. Timing: blob48 probe 4.5 ms vs blob256
// 101 ms min-batch (ratio 22.4 for 5.3x segs — quadratic);
// uNotch8 32seg 11.4 ms vs 256seg 79.7 ms (ratio 7.0) while
// offsetLoopRaw alone is 0.27/1.54 ms — guard+selfIntersects
// is ~98% of probe cost at the 256-seg cap, and null probes
// pay it in full (uNotch8 256seg d1.5 raw forms, guard
// rejects). islandContourMaxMm uMixed8 (production 25-pt
// spline form, bisection only) 260 ms/call loaded;
// loopCollapseMm spike guard scan 60 ms/call loaded.
//
// Fix shape (M2): exact-result prefilters only — segment-bbox
// skip in selfIntersects (crossing/touch needs bbox overlap
// within 1e-9), edge-bbox lower-bound skip in distToLoop
// (exact min preserved), 0.01-grid bucket lookup for
// incidentOffsets/joinPts (exact <0.01 test retained),
// loop-bbox reject in pointInLoop guard samples. No probe
// count, step, or form/null verdict may move: pins below are
// base values and must reproduce exactly. Perf budgets use
// interleaved min-batch (filled_interval_perf pattern: median
// wall under fleet load measures the scheduler); the ratio
// budget is the load-immune leg.
//
// Run: bun test lib/geometry/offset_probe_cost.test.ts
import { describe, expect, test } from "bun:test";
import { loopCollapseMm, loopOutwardMaxMm, offsetLoop } from "./offset.ts";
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
function blobPts(n: number): Pt[] {
  const p: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI;
    p.push({ x: 30 + 20 * Math.cos(a), y: 30 + 12 * Math.sin(a) });
  }
  return p;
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
const SPIKE: Pt[] = [
  { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 40 }, { x: 31.5, y: 40 },
  { x: 30, y: 10 }, { x: 28.5, y: 40 }, { x: 0, y: 40 },
];

/** Interleaved min-batch ms/call for two probes (alternating
 * batches cancel load drift; min batch is closest to true
 * cost under fleet load). */
function interleavedMinMs(
  a: () => unknown, b: () => unknown,
  repsA: number, repsB: number, batches = 7,
): [number, number] {
  let bestA = Infinity, bestB = Infinity;
  for (let i = 0; i < batches; i++) {
    let t0 = performance.now();
    for (let k = 0; k < repsA; k++) a();
    bestA = Math.min(bestA, (performance.now() - t0) / repsA);
    t0 = performance.now();
    for (let k = 0; k < repsB; k++) b();
    bestB = Math.min(bestB, (performance.now() - t0) / repsB);
  }
  return [bestA, bestB];
}

describe("offsetLoop probe cost (v426polybandscancost)", () => {
  test("verdict pins: form/null + exact output shape unmoved", () => {
    const u32 = offsetLoop(loopOf(uPts(8, 4)), 1.5);
    expect(u32?.length).toBe(38);
    expect(u32?.map((s) => s.kind[0]).join("")).toBe(
      "allllallllallllallllllllllllallllallll",
    );
    expect(offsetLoop(loopOf(uPts(8, 4)), 3.175)).toBeNull();
    // Densified null probe: raw forms, guard rejects — the
    // expensive null the band scan pays 384 times.
    expect(offsetLoop(loopOf(uPts(8, 32)), 1.5)).toBeNull();
    const blob = offsetLoop(loopOf(blobPts(256)), 1.5);
    expect(blob?.length).toBe(256);
    expect(blob?.[0]).toEqual({
      kind: "line",
      p1: { x: 51.50031374496482, y: 30 },
      p2: { x: 51.49303594113915, y: 30.355811422382004 },
    });
    expect(offsetLoop(loopOf(blobPts(256)), -1.5)?.length).toBe(256);
    expect(offsetLoop(loopOf(dentPts(64)), 1.5)).toBeNull();
    expect(offsetLoop(loopOf(dentPts(64)), -0.5)?.length).toBe(64);
    // Mixed per-segment offsets incl. 0 (F13 step form):
    // incident-offset threshold semantics.
    const rect = loopOf([
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 0, y: 30 },
    ]);
    expect(offsetLoop(rect, [0, -2, -2, -2])?.length).toBe(4);
    expect(offsetLoop(rect, -2)?.length).toBe(4);
    expect(offsetLoop(rect, 2)?.length).toBe(8);
    // Guard-scan consumers: exact base doubles.
    expect(loopCollapseMm(loopOf(SPIKE), SPIKE)).toBe(9.524620056152344);
    expect(loopOutwardMaxMm(loopOf(uPts(8, 4)), uPts(8, 4)))
      .toBe(2.050531005859375);
    expect(loopOutwardMaxMm(loopOf(blobPts(48)), blobPts(48))).toBe(Infinity);
  });

  test("hostile/degenerate: base behaviour, finite, no invented geometry", () => {
    expect(offsetLoop(loopOf([{ x: 0, y: 0 }, { x: 10, y: 0 }]), 1)?.length)
      .toBe(4);
    expect(
      offsetLoop(loopOf([{ x: 0, y: 0 }, { x: NaN, y: 0 }, { x: 0, y: 10 }]), 1)
        ?.length,
    ).toBe(3);
    const huge = loopOf([
      { x: 0, y: 0 }, { x: 1e6, y: 0 }, { x: 1e6, y: 1e6 }, { x: 0, y: 1e6 },
    ]);
    const r = offsetLoop(huge, -2);
    expect(r?.length).toBe(4);
    expect(JSON.stringify(r)).not.toContain("null");
  });

  test("cross-shift: repeat probes byte-identical", () => {
    const loop = loopOf(blobPts(256));
    const first = JSON.stringify(offsetLoop(loop, 1.5));
    for (let i = 0; i < 3; i++) {
      expect(JSON.stringify(offsetLoop(loop, 1.5))).toBe(first);
    }
    expect(loopCollapseMm(loopOf(SPIKE), SPIKE))
      .toBe(loopCollapseMm(loopOf(SPIKE), SPIKE));
  });

  test("probe cost scaling: 256-seg vs 48-seg ratio under 12 (base 22.4)", () => {
    const b48 = loopOf(blobPts(48));
    const b256 = loopOf(blobPts(256));
    offsetLoop(b48, 1.5); offsetLoop(b256, 1.5); // warm
    const [t48, t256] = interleavedMinMs(
      () => offsetLoop(b48, 1.5), () => offsetLoop(b256, 1.5), 20, 5,
    );
    expect(t256 / t48).toBeLessThan(12);
  }, 60_000);

  test("256-seg probe under 8 ms min-batch (base ~101 ms loaded)", () => {
    // 448 band-scan probes at budget = 3.6 s worst-case loaded
    // ceiling; the fix target is ~1 ms/probe so a banded
    // island scan fits well under the filed 2.8-5.9 s.
    const b256 = loopOf(blobPts(256));
    offsetLoop(b256, 1.5);
    const [, t256] = interleavedMinMs(() => 0, () => offsetLoop(b256, 1.5), 1, 5);
    expect(t256).toBeLessThan(8);
  }, 60_000);
});
