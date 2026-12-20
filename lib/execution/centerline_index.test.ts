// v426centerlineindex — vcarveCenterline guard index.
//
// Census (base dab3910a): the pitch grid pays
// pointInLoop O(pts) per cell + closestBoundaryPoint /
// closestSecondFoot O(segs) per inside cell, and
// refineVCarveChains pays vcarveRidgeFeet (2 scans) +
// up to 201 distToLoopExact scans per ridge point —
// quadratic in outline density in every half
// (gon200 40x20 p.25: grid 13041, ridge 9637, refine
// 9637x103x200 = 198.5M seg items; arc72 r10 p.5:
// 16.5M arc items). Pins below are exact base
// summaries; RED = source pin (no centerlineIndex)
// + perf (gon500 40x20 p.5, base 16.4s load-inflated).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Loop, Pt, Seg } from "../geometry/loops.ts";
import { vcarveCenterline, vcarveCenterlineStats } from "./toolpaths.ts";

function gon(n: number, w: number, h: number, ox = 0, oy = 0): Loop {
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push({ x: ox + w / 2 + (w / 2) * Math.cos(a), y: oy + h / 2 + (h / 2) * Math.sin(a) });
  }
  return { layer: "", closed: true, segs: pts.map((a, i) => ({ kind: "line" as const, p1: a, p2: pts[(i + 1) % n]! })) };
}
function rect(w: number, h: number): Loop {
  const p = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  return { layer: "", closed: true, segs: p.map((a, i) => ({ kind: "line" as const, p1: a, p2: p[(i + 1) % 4]! })) };
}
function arcGon(n: number, r: number): Loop {
  const segs: Seg[] = [];
  for (let i = 0; i < n; i++)
    segs.push({ kind: "arc", c: { x: 0, y: 0 }, r, a0: (2 * Math.PI * i) / n, a1: (2 * Math.PI * (i + 1)) / n, ccw: true });
  return { layer: "", segs, closed: true };
}
function comb(teeth: number): Loop {
  const p: Pt[] = [{ x: 0, y: 0 }];
  const tw = 40 / teeth;
  for (let i = 0; i < teeth; i++)
    p.push({ x: i * tw + tw * 0.5, y: 0 }, { x: i * tw + tw * 0.5, y: 15 }, { x: (i + 1) * tw, y: 15 }, { x: (i + 1) * tw, y: 0 });
  p.push({ x: 40, y: 20 }, { x: 0, y: 20 });
  return { layer: "", closed: true, segs: p.map((a, i) => ({ kind: "line" as const, p1: a, p2: p[(i + 1) % p.length]! })) };
}
function summary(loop: Loop, pitch: number) {
  const { chains, pitchMm } = vcarveCenterline(loop, pitch);
  let pts = 0, sx = 0, sy = 0, sc = 0, mc = 0;
  for (const c of chains) for (const p of c) { pts++; sx += p.x; sy += p.y; sc += p.clearance; mc = Math.max(mc, p.clearance); }
  return { pitchMm, chains: chains.length, pts, sx, sy, sc, mc, lens: chains.map((c) => c.length) };
}

describe("centerline index (v426centerlineindex)", () => {
  test("dense gon/comb/arc exact pins", () => {
    expect(summary(gon(65, 20, 10), 0.25)).toEqual({
      pitchMm: 0.25, chains: 24, pts: 2273,
      sx: 22756.722708167923, sy: 11367.227521634699,
      sc: 4999.486080486054, mc: 4.9939362990969585,
      lens: [1181, 201, 145, 131, 70, 62, 61, 53, 52, 51, 46, 45, 38, 35, 30, 19, 15, 15, 7, 5, 3, 3, 3, 2],
    });
    expect(summary(gon(200, 20, 10), 0.25)).toEqual({
      pitchMm: 0.25, chains: 16, pts: 2313,
      sx: 23130.000000000004, sy: 11564.999999999995,
      sc: 5001.446359071044, mc: 4.9998457691971705,
      lens: [1276, 249, 95, 90, 90, 81, 77, 75, 74, 54, 41, 36, 29, 23, 16, 7],
    });
    // Composed with vcarvecenterlinesplit: co-arc canonicalize
    // merges the 72 arcs to one circle; centerline is its centre.
    expect(summary(arcGon(72, 5), 0.5)).toEqual({
      pitchMm: 0.5, chains: 1, pts: 5,
      sx: -1.1102230246251565e-16, sy: 5.551115123125783e-17,
      sc: 23.267949192431118, mc: 5, lens: [5],
    });
    expect(summary(comb(20), 0.5)).toEqual({
      pitchMm: 0.5, chains: 21, pts: 983,
      sx: 19324.267455625763, sy: 10985.34373014196,
      sc: 880.1478169895405, mc: 2.524632625495704,
      lens: [98, 82, 65, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 18, 10, 6, 4],
    });
  }, 300_000);

  test("clean small/rect/empty exact pins", () => {
    expect(summary(rect(20, 10), 0.5)).toEqual({
      pitchMm: 0.5, chains: 3, pts: 57, sx: 570, sy: 285, sc: 195, mc: 5, lens: [39, 9, 9],
    });
    expect(summary(gon(8, 20, 10), 0.5)).toEqual({
      pitchMm: 0.5, chains: 5, pts: 121,
      sx: 1209.9999999999998, sy: 605, sc: 331.8499188005552,
      mc: 4.896097780374765, lens: [43, 26, 18, 17, 17],
    });
    expect(vcarveCenterline({ layer: "", segs: [], closed: true }, 0.125))
      .toEqual({ chains: [], pitchMm: 0.125 });
  }, 120_000);

  test("hostile NaN/null/neg-pitch/neg-r stand as base", () => {
    const nanLoop = {
      layer: "", closed: true,
      segs: [
        { kind: "line", p1: { x: NaN, y: 0 }, p2: { x: 10, y: 0 } },
        { kind: "line", p1: { x: 10, y: 0 }, p2: { x: 10, y: 10 } },
        { kind: "line", p1: { x: 10, y: 10 }, p2: { x: 0, y: 10 } },
      ],
    } as never;
    expect(vcarveCenterline(nanLoop, 0.5)).toEqual({ chains: [], pitchMm: 0.5 });
    expect(() => vcarveCenterline({ layer: "", closed: true, segs: [null] } as never, 0.5))
      .toThrow(TypeError);
    expect(() => vcarveCenterline(
      { layer: "", closed: true, segs: [{ kind: "line", p1: null, p2: { x: 1, y: 1 } }] } as never, 0.5))
      .toThrow(TypeError);
    const negPitch = vcarveCenterline(rect(4, 2), -1);
    expect(negPitch.pitchMm).toBe(0.125);
    expect(negPitch.chains.length).toBe(3);
    expect(negPitch.chains.reduce((t, c) => t + c.length, 0)).toBe(45);
    // Negative-radius arc loop: verbatim dist half.
    // Composed pin (vcarvecenterlinesplit canonicalize on neg-r).
    expect(summary(arcGon(72, -10), 0.5)).toEqual({
      pitchMm: 0.5, chains: 5, pts: 1246,
      sx: -16.791597346791196, sy: -23.2088704306588,
      sc: 21064.241114958266, mc: 20.259142264341598, lens: [821, 393, 17, 13, 2],
    });
  }, 300_000);

  test("cross-shift shift1e6 / repeat / stats exact", () => {
    const shifted = summary(gon(65, 20, 10, 1e6, 1e6), 0.5);
    expect(shifted.chains).toBe(7);
    expect(shifted.pts).toBe(521);
    expect(shifted.sc).toBe(1233.2992789146883);
    expect(shifted.mc).toBe(4.993936299075264);
    const a = vcarveCenterline(comb(20), 0.5);
    const b = vcarveCenterline(comb(20), 0.5);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(vcarveCenterlineStats(gon(65, 20, 10), 6, 90, 0.25)).toEqual({
      feedMm: 793.611100272397, runs: 24,
      firstDepthMm: 30.947486472512242, lastDepthMm: 21.130269806922723,
      acrossMm: 155.90208577942235,
      firstPt: { x: 8.121581149555507, y: 0.1804620620464929 },
      lastPt: { x: 7.533628001616149, y: 9.755614202310193 },
    });
  }, 300_000);

  test("RED source + perf: dense gon500 indexed", () => {
    const t0 = performance.now();
    const s = summary(gon(500, 40, 20), 0.5);
    const ms = performance.now() - t0;
    expect(s).toEqual({
      pitchMm: 0.5, chains: 16, pts: 2313,
      sx: 46260.00000000001, sy: 23129.999999999993,
      sc: 9995.55500428996, mc: 9.999950651044477,
      lens: [1276, 249, 95, 90, 90, 81, 77, 75, 74, 54, 41, 36, 29, 23, 16, 7],
    });
    expect(ms).toBeLessThan(4000);
    const src = readFileSync("lib/execution/toolpaths.ts", "utf8");
    expect(src).toContain("centerlineIndex");
  }, 300_000);
});
