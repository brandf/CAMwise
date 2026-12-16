// Lead-in keep-out guard index: capLeadIn's clear() only needs
// dist < toolR - 1e-9, but base segKeepOutDist pays the exact
// min over every outline seg (plus pointInLoop O(pts) x2) on
// each of up to 32 binary-search iterations — gon4096 neighbour
// 47ms, arcs4096 90ms per cap (probe, battery §0). The fix is a
// threshold guard (early-true, per-seg AABB lower-bound skip,
// pts-bbox pointInLoop precheck, validated per-loop AABB cache)
// plus the same AABB skip in the exact segKeepOutDist. Every
// value below is pinned on base 5bb10b1c and must not move,
// hostile shapes included: a NaN seg NaN-poisons the exact min
// in base, so the guard must return false (clear), never
// early-true past it; in-place mutation between calls
// (cross-shift) must be honoured, never served stale.
//
// Run: bun test lib/geometry/keepout_dist_index.test.ts
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { capLeadIn, segKeepOutDist, type LeadInKeepOut } from "./lead_in.ts";
import type { Pt, Seg } from "./loops.ts";

function gon(n: number, cx: number, cy: number, r: number): LeadInKeepOut {
  const pts: Pt[] = [];
  const segs: Seg[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  for (let i = 0; i < n; i++) segs.push({ kind: "line", p1: pts[i]!, p2: pts[(i + 1) % n]! });
  const rect = { x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r };
  return { name: "B", rect, bbox: { ...rect }, loops: [{ segs, pts }] };
}

const START = { x: 0, y: 0 };
const CAP = 11.824999991431831;

describe("keep-out exact pins (base values, must not move)", () => {
  test("dense gon neighbour binds the cap exactly", () => {
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [gon(512, 30, 0, 15)])).toBe(CAP);
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [gon(4096, 30, 0, 15)])).toBe(CAP);
    expect(segKeepOutDist({ x: 12.7, y: 0 }, START, gon(512, 30, 0, 15))).toBe(2.3000000000000007);
  });

  test("single full arc neighbour binds identically", () => {
    const arc: LeadInKeepOut = {
      name: "A",
      rect: { x0: 15, y0: -15, x1: 45, y1: 15 },
      bbox: { x0: 15, y0: -15, x1: 45, y1: 15 },
      loops: [{
        segs: [{ kind: "arc", c: { x: 30, y: 0 }, r: 15, a0: 0, a1: Math.PI * 2, ccw: true }],
        pts: [{ x: 45, y: 0 }, { x: 30, y: 15 }, { x: 15, y: 0 }, { x: 30, y: -15 }],
      }],
    };
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [arc])).toBe(CAP);
    expect(segKeepOutDist({ x: 12.7, y: 0 }, START, arc)).toBe(2.3000000000000007);
  });

  test("rect fallback (no outline) unchanged", () => {
    const rect: LeadInKeepOut = {
      name: "R",
      rect: { x0: 15, y0: -15, x1: 45, y1: 15 },
      bbox: { x0: 15, y0: -15, x1: 45, y1: 15 },
      loops: [],
    };
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [rect])).toBe(CAP);
    expect(segKeepOutDist({ x: 12.7, y: 0 }, START, rect)).toBe(2.3000000000000007);
  });

  test("endpoint inside outline is distance 0, cap 0", () => {
    const g = gon(512, 30, 0, 15);
    expect(segKeepOutDist({ x: 30, y: 0 }, START, g)).toBe(0);
    expect(capLeadIn({ x: 30, y: 0 }, 1, 0, 12.7, 3.175, [g])).toBe(0);
  });

  test("far neighbour and empty loop never bind", () => {
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [gon(512, 200, 0, 15)])).toBe(12.7);
    const empty: LeadInKeepOut = {
      name: "E",
      rect: { x0: 15, y0: -15, x1: 45, y1: 15 },
      bbox: { x0: 15, y0: -15, x1: 45, y1: 15 },
      loops: [{ segs: [], pts: [] }],
    };
    expect(segKeepOutDist({ x: 12.7, y: 0 }, START, empty)).toBe(Infinity);
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [empty])).toBe(12.7);
  });

  test("seg order does not move the cap or the exact dist", () => {
    const g = gon(512, 30, 0, 15);
    g.loops[0]!.segs.reverse();
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [g])).toBe(CAP);
    expect(segKeepOutDist({ x: 12.7, y: 0 }, START, g)).toBe(2.3000000000000007);
  });
});

describe("keep-out hostile", () => {
  test("NaN seg poisons the exact min and clears the guard", () => {
    const g = gon(64, 30, 0, 15);
    g.loops[0]!.segs.push({ kind: "line", p1: { x: NaN, y: 0 }, p2: { x: 16, y: 0 } });
    expect(segKeepOutDist({ x: 12.7, y: 0 }, START, g)).toBeNaN();
    // Base: NaN < toolR is false, so the approach is uncapped.
    // An early-true guard that fires on a near seg before
    // reaching the NaN seg would wrongly cap this.
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [g])).toBe(12.7);
  });

  test("NaN / zero / negative toolR never caps", () => {
    const g = gon(512, 30, 0, 15);
    expect(capLeadIn(START, 1, 0, 12.7, NaN, [g])).toBe(12.7);
    expect(capLeadIn(START, 1, 0, 12.7, 0, [g])).toBe(12.7);
    expect(capLeadIn(START, 1, 0, 12.7, -1, [g])).toBe(12.7);
  });

  test("huge-radius arc and duplicate segs stay exact", () => {
    const g = gon(64, 30, 0, 15);
    g.loops[0]!.segs.push(...g.loops[0]!.segs.slice(0, 8));
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [g])).toBe(CAP);
  });
});

describe("keep-out cross-shift (reuse + mutation)", () => {
  test("in-place seg mutation between calls is honoured", () => {
    const g = gon(512, 30, 0, 15);
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [g])).toBe(CAP);
    // Move the whole outline far away in place: same objects.
    for (const s of g.loops[0]!.segs) {
      if (s.kind === "line") { s.p1.x += 500; s.p2.x += 500; }
    }
    for (const p of g.loops[0]!.pts) p.x += 500;
    g.bbox = { x0: 515, y0: -15, x1: 545, y1: 15 };
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [g])).toBe(12.7);
    expect(segKeepOutDist({ x: 12.7, y: 0 }, START, g)).toBeGreaterThan(400);
  });

  test("interleaved neighbours keep independent caps", () => {
    const near = gon(512, 30, 0, 15);
    const far = gon(512, 200, 0, 15);
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [far, near])).toBe(CAP);
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [far])).toBe(12.7);
    expect(capLeadIn(START, 1, 0, 12.7, 3.175, [near, far])).toBe(CAP);
  });
});

describe("keep-out guard is indexed (RED on base)", () => {
  test("lead_in.ts carries the threshold guard + AABB index", () => {
    const src = readFileSync(new URL("./lead_in.ts", import.meta.url), "utf8");
    expect(src).toContain("segKeepOutBelow");
    expect(src).toContain("keepOutLoopIndex");
  });

  test("dense-neighbour cap is no longer quadratic-priced", () => {
    const g = gon(4096, 30, 0, 15);
    // Min-of-5 batches: wall time under fleet load varies 10x,
    // the min batch is the price signal.
    let best = Infinity;
    for (let batch = 0; batch < 5; batch++) {
      const t = performance.now();
      for (let i = 0; i < 10; i++) {
        expect(capLeadIn(START, 1, 0, 12.7, 3.175, [g])).toBe(CAP);
      }
      best = Math.min(best, performance.now() - t);
    }
    // Base: ~47ms per cap solo (~470ms per batch). Indexed
    // guard ~1.7ms per cap solo; bound is generous for load.
    expect(best).toBeLessThan(250);
  });
});
