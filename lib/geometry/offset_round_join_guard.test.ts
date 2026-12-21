// v426offsetroundjoinguard — outward round-join guard dist index.
// Census (brief): the round-join guard rescans
// distToLoop(p, pts) O(pts) per arc sample (filletstar50
// d=1: joins 138, queries 218, pts 7000, guardMs 321 of
// rawMs 356; gon800: queries 1600, guardMs 775 of 785;
// zig100 d=2: joins 12, queries 74, pts 3972, guardMs
// 397 of 400). Fix indexes sampled pts in a lazy
// threshold grid; boolean verdict identical.
// Pins below are exact on base 5bb10b1c.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { offsetLoop, offsetLoopRaw } from "./offset.ts";
import { areaOf, loopPoints, type Loop, type Pt, type Seg } from "./loops.ts";

function sub(a: Pt, b: Pt): Pt { return { x: a.x - b.x, y: a.y - b.y }; }
function norm(a: Pt): Pt { const l = Math.hypot(a.x, a.y) || 1; return { x: a.x / l, y: a.y / l }; }

// Star with fillet arcs at every vertex (valley arcs are
// long-sweep, so sampled pts is dense); outward d=1
// round-join guard is the census form. fillet=0: sharp
// polygon star (steps per join multiply queries).
function star(n: number, rIn: number, rOut: number, fillet: number): Loop {
  const verts: Pt[] = [];
  for (let i = 0; i < 2 * n; i++) {
    const a = Math.PI * i / n;
    verts.push({ x: (i % 2 ? rIn : rOut) * Math.cos(a), y: (i % 2 ? rIn : rOut) * Math.sin(a) });
  }
  if (!fillet) {
    return {
      layer: "", closed: true,
      segs: verts.map((v, i) => ({ kind: "line" as const, p1: v, p2: verts[(i + 1) % verts.length]! })),
    };
  }
  const segs: Seg[] = [];
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i]!, prev = verts[(i + verts.length - 1) % verts.length]!, next = verts[(i + 1) % verts.length]!;
    const u1 = norm(sub(v, prev)), u2 = norm(sub(next, v));
    const p1 = { x: v.x - u1.x * fillet, y: v.y - u1.y * fillet };
    const p2 = { x: v.x + u2.x * fillet, y: v.y + u2.y * fillet };
    const uq = norm(sub(v, prev));
    segs.push({ kind: "line", p1: { x: prev.x + uq.x * fillet, y: prev.y + uq.y * fillet }, p2: p1 });
    segs.push({
      kind: "arc", c: v, r: fillet,
      a0: Math.atan2(p1.y - v.y, p1.x - v.x),
      a1: Math.atan2(p2.y - v.y, p2.x - v.x),
      ccw: i % 2 === 0,
    });
  }
  return { layer: "", segs, closed: true };
}

function gon(n: number, r: number): Loop {
  const verts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = 2 * Math.PI * i / n;
    verts.push({ x: r * Math.cos(a), y: r * Math.sin(a) });
  }
  return {
    layer: "", closed: true,
    segs: verts.map((v, i) => ({ kind: "line" as const, p1: v, p2: verts[(i + 1) % n]! })),
  };
}

function zigzag(nTeeth: number, r = 2, dx = 10, dy = 10, H = 30): Loop {
  const verts: Pt[] = [];
  for (let i = 0; i <= 2 * nTeeth; i++) verts.push({ x: i * dx, y: H + (i % 2 ? dy : 0) });
  const W = 2 * nTeeth * dx;
  const chain: Seg[] = [];
  let cur = verts[0]!;
  for (let i = 1; i < verts.length - 1; i++) {
    const v = verts[i]!, prev = verts[i - 1]!, next = verts[i + 1]!;
    const u1 = norm(sub(v, prev)), u2 = norm(sub(next, v));
    let sweep = Math.atan2(u2.y, u2.x) - Math.atan2(-u1.y, -u1.x);
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    const bis = norm({ x: -u1.x + u2.x, y: -u1.y + u2.y });
    const t = r / Math.tan(Math.abs(sweep) / 2);
    const p1 = { x: v.x - u1.x * t, y: v.y - u1.y * t };
    const p2 = { x: v.x + u2.x * t, y: v.y + u2.y * t };
    const dc = r / Math.sin(Math.abs(sweep) / 2);
    const c = { x: v.x + bis.x * dc, y: v.y + bis.y * dc };
    chain.push({ kind: "line", p1: cur, p2: p1 });
    chain.push({
      kind: "arc", c, r,
      a0: Math.atan2(p1.y - c.y, p1.x - c.x),
      a1: Math.atan2(p2.y - c.y, p2.x - c.x),
      ccw: i % 2 === 0,
    });
    cur = p2;
  }
  chain.push({ kind: "line", p1: cur, p2: verts[verts.length - 1]! });
  const rev = chain.reverse().map((s) => s.kind === "line"
    ? { kind: "line" as const, p1: s.p2, p2: s.p1 }
    : { kind: "arc" as const, c: s.c, r: s.r, a0: s.a1, a1: s.a0, ccw: !s.ccw });
  return {
    layer: "", closed: true,
    segs: [
      { kind: "line", p1: { x: 0, y: 0 }, p2: { x: W, y: 0 } },
      { kind: "line", p1: { x: W, y: 0 }, p2: verts[verts.length - 1]! },
      ...rev,
      { kind: "line", p1: verts[0]!, p2: { x: 0, y: 0 } },
    ],
  };
}

function rect(w: number, h: number): Loop {
  const v = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  return {
    layer: "", closed: true,
    segs: v.map((p, i) => ({ kind: "line" as const, p1: p, p2: v[(i + 1) % 4]! })),
  };
}

function summ(out: Seg[] | null): unknown {
  return out
    ? [out.length, out.filter((s) => s.kind === "arc").length,
       +areaOf(loopPoints({ segs: out })).toFixed(6), JSON.stringify(out).length]
    : null;
}

describe("v426offsetroundjoinguard", () => {
  test("dense outward guard pins exact", () => {
    expect(summ(offsetLoopRaw(star(8, 8 * 1.2 - 20, 8 * 1.2, 2), 1))).toEqual([48, 32, 763.733343, 6110]);
    expect(summ(offsetLoopRaw(star(20, 4, 24, 2), 1))).toEqual([93, 53, 1497.761594, 11830]);
    expect(summ(offsetLoopRaw(star(20, 4, 24, 2), 2))).toEqual([60, 20, 2173.392108, 7461]);
    expect(summ(offsetLoopRaw(star(20, 4, 24, 2), 0.5))).toEqual([60, 20, 1013.970265, 7519]);
    expect(summ(offsetLoopRaw(star(50, 30, 60, 0), 1))).toEqual([150, 50, 8341.702398, 18735]);
    expect(summ(offsetLoopRaw(star(100, 60, 120, 0), 1))).toEqual([300, 100, 33191.096462, 37398]);
    expect(summ(offsetLoopRaw(gon(400, 100), 1))).toEqual([400, 0, 32046.088352, 48273]);
    expect(summ(offsetLoopRaw(zigzag(50, 2), 2))).toEqual([157, 54, 39789.433169, 15376]);
  });

  test("denser outward guard pins exact", () => {
    expect(summ(offsetLoopRaw(star(50, 40, 60, 2), 1))).toEqual([256, 156, 10526.187136, 32748]);
    expect(summ(offsetLoopRaw(gon(800, 100), 1))).toEqual([800, 0, 32047.062079, 96563]);
    expect(summ(offsetLoopRaw(zigzag(100, 2), 2))).toEqual([307, 104, 79445.46332, 30325]);
  });

  test("small / per-seg / opts / inward controls exact", () => {
    expect(summ(offsetLoopRaw(rect(40, 60), 5))).toEqual([8, 4, 3478.440168, 591]);
    expect(summ(offsetLoopRaw(rect(40, 60), 5, { join: "miter" }))).toEqual([4, 0, 3500, 233]);
    expect(summ(offsetLoopRaw(rect(40, 60), -5, { join: "round" }))).toEqual([16, 4, 1478.440168, 1035]);
    expect(summ(offsetLoopRaw(star(20, 4, 24, 2), -0.5))).toEqual([60, 20, -259.696807, 7589]);
    const sharp = star(50, 30, 60, 0);
    expect(summ(offsetLoopRaw(sharp, sharp.segs.map((_, i) => i % 2 ? 2 : 1))))
      .toEqual([150, 50, 8896.367506, 18742]);
    expect(summ(offsetLoopRaw(sharp, sharp.segs.map((_, i) => i % 2 ? 0 : 1))))
      .toEqual([150, 50, 7136.366574, 17824]);
    expect(summ(offsetLoop(gon(400, 100), 1))).toEqual([400, 0, 32046.088352, 48273]);
    expect(summ(offsetLoop(star(50, 30, 60, 0), 1))).toEqual([150, 50, 8341.702398, 18735]);
  });

  test("hostile exact", () => {
    expect(offsetLoopRaw(rect(40, 60), NaN)).toBeNull();
    expect(offsetLoopRaw(rect(40, 60), Infinity)).toBeNull();
    expect(summ(offsetLoopRaw(rect(40, 60), 1e6))).toEqual([8, 4, 3137806741315.694, 659]);
    expect(summ(offsetLoopRaw(rect(40, 60), 1e-9))).toEqual([4, 0, 2400, 408]);
    // joinR <= 0.05: threshold <= 0, guard never gouges.
    expect(summ(offsetLoopRaw(rect(40, 60), 0.01))).toEqual([4, 0, 2402.0004, 348]);
    const nanLoop = rect(40, 60);
    (nanLoop.segs[1] as { p2: Pt }).p2 = { x: NaN, y: 60 };
    // Suite-debt chunk17: non-finite loop coords refuse
    // uniform (null), no NaN ring invented.
    expect(offsetLoopRaw(nanLoop, 5)).toBeNull();
    expect(offsetLoopRaw(rect(40, 60), [1, 2])).toBeNull();
    expect(offsetLoopRaw(rect(40, 60), [1, NaN, 1, 1])).toBeNull();
    const shifted: Loop = {
      layer: "", closed: true,
      segs: gon(400, 100).segs.map((s) => s.kind === "line"
        ? { kind: "line" as const, p1: { x: s.p1.x + 1e6, y: s.p1.y - 1e6 }, p2: { x: s.p2.x + 1e6, y: s.p2.y - 1e6 } }
        : s),
    };
    expect(summ(offsetLoopRaw(shifted, 1))).toEqual([400, 0, 32046.088379, 48504]);
  });

  test("cross-shift exact", () => {
    const base = star(50, 30, 60, 0);
    const before = JSON.stringify(base);
    const rev: Loop = {
      layer: "", closed: true,
      segs: [...base.segs].reverse().map((s) => s.kind === "line"
        ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s),
    };
    expect(summ(offsetLoopRaw(rev, 1))).toEqual([150, 50, 8341.702398, 18735]);
    const rot: Loop = {
      layer: "", closed: true,
      segs: [...base.segs.slice(37), ...base.segs.slice(0, 37)],
    };
    expect(summ(offsetLoopRaw(rot, 1))).toEqual([150, 50, 8341.702398, 18735]);
    expect(summ(offsetLoopRaw(base, 1))).toEqual([150, 50, 8341.702398, 18735]);
    expect(JSON.stringify(base)).toBe(before);
    const g = gon(400, 100);
    const gb = JSON.stringify(g);
    expect(summ(offsetLoopRaw(g, 1))).toEqual([400, 0, 32046.088352, 48273]);
    expect(JSON.stringify(g)).toBe(gb);
  });

  test("source pin: outward join guard exact capped scan", () => {
    const src = readFileSync(new URL("./offset.ts", import.meta.url), "utf8");
    expect(src).toContain("distToSegsCapped(p, joinR - 0.05)"); // exact guard, chord grid retired
    expect(src).not.toContain("guardD = distToLoop(p, pts)");
  });
});
