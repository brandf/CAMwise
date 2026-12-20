// extendVCarveChainEnds walk index (v426chainendwalkindex):
// the chain-end extension walk paid pointInLoop O(pts) +
// distToLoopExact O(segs) per 0.1mm step (<=21 queries per
// chain end, ~26/chain measured on a real comb), rescanning
// an unchanged loop for every chain — comb50 subdiv20 is
// 1050 pip + 1000 dist queries over 4060 segs. The fix lazily
// builds, after 16 verbatim queries of each half, a y-band
// point-in-loop index and an AABB BVH exact-min distance
// index (verbatim leaf, prune only past best + margin),
// gated to finite |coords| <= 1e7 with verbatim fallback for
// hostile/huge/small inputs. Byte-identical extended chains.
//
// Run: bun test lib/execution/chain_end_walk_index.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { extendVCarveChainEnds, vcarveCenterlineStats } from "./toolpaths.ts";
import type { Loop, Seg } from "../geometry/index.ts";

const line = (x1: number, y1: number, x2: number, y2: number): Seg => ({
  kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
});
const loopOf = (segs: Seg[]): Loop => ({ layer: "t", segs, closed: true });

function comb(teeth: number, sub: number, cx = 0, cy = 0): Loop {
  const pts: [number, number][] = [[0, 0]];
  for (let i = 0; i < teeth; i++) {
    const x = i * 4;
    pts.push([x + 2, 0], [x + 2, 8], [x + 4, 8], [x + 4, 0]);
  }
  pts.push([teeth * 4, -4], [0, -4]);
  const segs: Seg[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
    for (let k = 0; k < sub; k++) {
      segs.push(line(
        cx + a[0] + ((b[0] - a[0]) * k) / sub, cy + a[1] + ((b[1] - a[1]) * k) / sub,
        cx + a[0] + ((b[0] - a[0]) * (k + 1)) / sub, cy + a[1] + ((b[1] - a[1]) * (k + 1)) / sub,
      ));
    }
  }
  return loopOf(segs);
}
const toothChains = (teeth: number, cx = 0, cy = 0) =>
  Array.from({ length: teeth }, (_, i) => [
    { x: cx + 3 + 4 * i, y: cy + 1, clearance: 1 },
    { x: cx + 3 + 4 * i, y: cy + 2, clearance: 1 },
  ]);

function gon(n: number, r = 40): Loop {
  const segs: Seg[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI, b = ((i + 1) / n) * 2 * Math.PI;
    segs.push(line(r * Math.cos(a), r * Math.sin(a), r * Math.cos(b), r * Math.sin(b)));
  }
  return loopOf(segs);
}
function arcGon(n: number, r = 10): Loop {
  const segs: Seg[] = [];
  for (let i = 0; i < n; i++) {
    segs.push({ kind: "arc", c: { x: 0, y: 0 }, r, a0: (i / n) * 2 * Math.PI, a1: ((i + 1) / n) * 2 * Math.PI, ccw: true });
  }
  return loopOf(segs);
}
function subdivRect(w: number, h: number, k: number): Loop {
  const c: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h]];
  const segs: Seg[] = [];
  for (let e = 0; e < 4; e++) {
    const [x1, y1] = c[e]!, [x2, y2] = c[(e + 1) % 4]!;
    for (let i = 0; i < k; i++) {
      segs.push(line(x1 + ((x2 - x1) * i) / k, y1 + ((y2 - y1) * i) / k,
        x1 + ((x2 - x1) * (i + 1)) / k, y1 + ((y2 - y1) * (i + 1)) / k));
    }
  }
  return loopOf(segs);
}
function stadium(): Loop {
  const segs: Seg[] = [line(0, -5, 20, -5)];
  for (let i = 0; i < 36; i++) {
    segs.push({ kind: "arc", c: { x: 20, y: 0 }, r: 5, a0: -Math.PI / 2 + (i / 36) * Math.PI, a1: -Math.PI / 2 + ((i + 1) / 36) * Math.PI, ccw: true });
  }
  segs.push(line(20, 5, 0, 5));
  for (let i = 0; i < 36; i++) {
    segs.push({ kind: "arc", c: { x: 0, y: 0 }, r: 5, a0: Math.PI / 2 + (i / 36) * Math.PI, a1: Math.PI / 2 + ((i + 1) / 36) * Math.PI, ccw: true });
  }
  return loopOf(segs);
}
type Pt3 = { x: number; y: number; clearance: number };
const summ = (out: Pt3[][]) => ({
  chains: out.length,
  pts: out.reduce((a, c) => a + c.length, 0),
  sumX: out.flat().reduce((a, p) => a + p.x, 0),
  sumY: out.flat().reduce((a, p) => a + p.y, 0),
  sumC: out.flat().reduce((a, p) => a + p.clearance, 0),
  first: out[0]?.[0],
  last: out[out.length - 1]?.[out[out.length - 1]!.length - 1],
});

describe("extendVCarveChainEnds walk index", () => {
  test("exact pins: dense comb / arc / gon extended chains", () => {
    // 1030 segs, 25 chains, 525 pip + 500 dist queries: indexed.
    // Drain batch7 composition re-pin: HEAD canonicalCenterlineLoop
    // (vcarvecenterlinesplit) aims the walk at canonical joints;
    // verbatim walk at the M1 landing commit gives these same
    // values (index identical), stats below == HEAD exactly.
    expect(summ(extendVCarveChainEnds(toothChains(25), comb(25, 10)))).toEqual({
      chains: 25, pts: 875,
      sumX: 44464.13320728006, sumY: 1764.1332072800606, sumC: 714.1332072800549,
      first: { x: 2.08076118445749, y: 0.0807611844574885, clearance: 0.08076118445749003 },
      last: { x: 99, y: 4.000000000000002, clearance: 1 },
    });
    // 200 arc segs: BVH arc bbox + verbatim arc leaf.
    expect(summ(extendVCarveChainEnds(
      [[{ x: -1, y: 0, clearance: 9 }, { x: 1, y: 0, clearance: 9 }]], arcGon(200),
    ))).toEqual({
      chains: 1, pts: 42,
      sumX: -4.884981308350689e-15, sumY: 0, sumC: 336,
      first: { x: -3.0000000000000018, y: 0, clearance: 6.999999999999998 },
      last: { x: 3.0000000000000018, y: 0, clearance: 6.999999999999998 },
    });
    // Negative-radius arcs: verbatim fallback; HEAD canonical
    // loop reads neg-r clearance 13 (batch7 composition re-pin).
    expect(summ(extendVCarveChainEnds(
      [[{ x: -1, y: 0, clearance: 9 }, { x: 1, y: 0, clearance: 9 }]], arcGon(200, -10),
    ))).toEqual({
      chains: 1, pts: 42,
      sumX: -4.884981308350689e-15, sumY: 0, sumC: 500,
      first: { x: -3.0000000000000018, y: 0, clearance: 13.000000000000002 },
      last: { x: 3.0000000000000018, y: 0, clearance: 13.000000000000002 },
    });
    expect(summ(extendVCarveChainEnds(
      [[{ x: 0, y: 0, clearance: 40 }, { x: 1, y: 0, clearance: 39 }]], gon(2000),
    ))).toEqual({
      chains: 1, pts: 42,
      sumX: 21.00000000000002, sumY: 0, sumC: 1616.9981025689442,
      first: { x: -2.0000000000000004, y: 0, clearance: 37.99995311938873 },
      last: { x: 3.0000000000000018, y: 0, clearance: 36.999954353089024 },
    });
  }, 120000);

  test("exact stats pins: subdivided rect / comb / stadium", () => {
    expect(vcarveCenterlineStats(subdivRect(20, 10, 50), 6, 90, 0.5)).toEqual({
      feedMm: 47.27220205818275, runs: 3, firstDepthMm: 8.247308806541888,
      lastDepthMm: 0.22720779386421552, acrossMm: 29.75056896123221,
      firstPt: { x: 0.07573593128807157, y: 0.07573593128807157 },
      lastPt: { x: 19.924264068711928, y: 9.924264068711928 },
    });
    expect(vcarveCenterlineStats(comb(6, 1), 6, 90, 0.5)).toEqual({
      feedMm: 185.99835530591548, runs: 14, firstDepthMm: 5.151149725851984,
      lastDepthMm: 8.887994930711095, acrossMm: 122.90364148016621,
      firstPt: { x: 0.07573593128807157, y: -3.9242640687119277 },
      lastPt: { x: 21.085786437626908, y: -1.0857864376269049 },
    });
    expect(vcarveCenterlineStats(stadium(), 6, 90, 0.5)).toEqual({
      feedMm: 85.16960789750118, runs: 4, firstDepthMm: 10.077697308421712,
      lastDepthMm: 5.505222133581237, acrossMm: 56.81618980951244,
      firstPt: { x: 17.497670399800047, y: -2.6752149685672983 },
      lastPt: { x: 20.00055889814638, y: -4.915561223163819 },
    });
  }, 120000);

  test("hostile: NaN / null / huge / empty / dup keep base behaviour", () => {
    expect(extendVCarveChainEnds(
      [[{ x: 0, y: 0, clearance: 1 }, { x: 1, y: 0, clearance: 1 }]], loopOf([]),
    )).toEqual([[{ x: 0, y: 0, clearance: 1 }, { x: 1, y: 0, clearance: 1 }]]);
    expect(extendVCarveChainEnds([[{ x: 1, y: 1, clearance: 1 }]], comb(6, 1)))
      .toEqual([[{ x: 1, y: 1, clearance: 1 }]]);
    expect(extendVCarveChainEnds(
      [[{ x: 3, y: 1, clearance: 1 }, { x: 3, y: 1, clearance: 1 }]], comb(25, 10),
    )).toEqual([[{ x: 3, y: 1, clearance: 1 }, { x: 3, y: 1, clearance: 1 }]]);
    // NaN chain end: head direction NaN, walk adds nothing there.
    const nanEnd = extendVCarveChainEnds(
      [[{ x: NaN, y: 1, clearance: 1 }, { x: 3, y: 2, clearance: 1 }]], comb(25, 10),
    );
    // HEAD canonical loop: NaN end adds nothing either end.
    expect(nanEnd[0]!.length).toBe(2);
    expect(nanEnd[0]![1]).toEqual({ x: 3, y: 2, clearance: 1 });
    // Dense NaN seg: index validation fails, verbatim walk keeps
    // the NaN-clearance poison (NaN < 0.05 is false, appended).
    const nanSeg = comb(25, 10);
    (nanSeg.segs[7] as { p2: { x: number; y: number } }).p2 = { x: NaN, y: 0 };
    const nanOut = extendVCarveChainEnds(toothChains(25), nanSeg);
    expect(nanOut.reduce((a, c) => a + c.length, 0)).toBe(875);
    expect(Number.isNaN(nanOut[0]![0]!.clearance)).toBe(false);
    // Huge coords (|c| > 1e7 gate): verbatim, exact pin.
    expect(summ(extendVCarveChainEnds(
      toothChains(25, 2e6, -2e6), comb(25, 10, 2e6, -2e6),
    ))).toEqual({
      chains: 25, pts: 875,
      sumX: 1750044464.1332083, sumY: -1749998235.8667917, sumC: 714.1332072787918,
      first: { x: 2000002.0807611845, y: -1999999.9192388155, clearance: 0.08076118445023894 },
      last: { x: 2000099, y: -1999995.9999999981, clearance: 1 },
    });
    // Present-null poisons: null seg / null point throw TypeError.
    expect(() => extendVCarveChainEnds(
      toothChains(2), loopOf([line(0, 0, 20, 0), null as unknown as Seg]),
    )).toThrow(TypeError);
    expect(() => extendVCarveChainEnds(
      toothChains(2),
      loopOf([{ kind: "line", p1: null, p2: { x: 1, y: 1 } } as unknown as Seg]),
    )).toThrow(TypeError);
  }, 120000);

  test("cross-shift: translated / repeat / mutation re-read", () => {
    expect(summ(extendVCarveChainEnds(
      toothChains(25, 1024, -1024), comb(25, 10, 1024, -1024),
    ))).toEqual({
      chains: 25, pts: 875,
      sumX: 940464.1332072789, sumY: -894235.866792721, sumC: 714.1332072798264,
      first: { x: 1026.0807611844562, y: -1023.9192388155424, clearance: 0.08076118445615066 },
      last: { x: 1123, y: -1019.9999999999995, clearance: 1 },
    });
    const loop = comb(25, 10);
    const a = extendVCarveChainEnds(toothChains(25), loop);
    const b = extendVCarveChainEnds(toothChains(25), loop);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    // Mutate the same loop object in place (+4 x on every seg):
    // the next call re-reads it, matching a fresh shifted loop.
    for (const s of loop.segs) {
      if (s.kind === "line") {
        s.p1 = { x: s.p1.x + 4, y: s.p1.y };
        s.p2 = { x: s.p2.x + 4, y: s.p2.y };
      }
    }
    const mutated = extendVCarveChainEnds(toothChains(25, 4, 0), loop);
    expect(JSON.stringify(mutated)).not.toBe(JSON.stringify(a));
    expect(JSON.stringify(mutated)).toBe(
      JSON.stringify(extendVCarveChainEnds(toothChains(25, 4, 0), comb(25, 10, 4, 0))));
  }, 120000);

  test("perf: dense comb100 walk is indexed, not O(chains x segs)", () => {
    const loop = comb(100, 2);
    const t0 = performance.now();
    const out = extendVCarveChainEnds(toothChains(100), loop);
    const ms = performance.now() - t0;
    expect(summ(out)).toEqual({
      chains: 100, pts: 3500,
      sumX: 702856.5328291169, sumY: 7056.532829120241, sumC: 2856.5328291203255,
      first: { x: 2.08076118445749, y: 0.0807611844574885, clearance: 0.08076118445749003 },
      last: { x: 399, y: 4.000000000000002, clearance: 1 },
    });
    expect(ms).toBeLessThan(1000);
    const src = readFileSync(new URL("./toolpaths.ts", import.meta.url), "utf8");
    expect(src).toContain("chainEndWalkIndex");
  }, 120000);
});
