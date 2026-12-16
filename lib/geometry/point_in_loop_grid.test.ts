// pointInLoop y-band index in the offsetLoop side guard +
// midpointsOnOffsetBoundary: verdicts byte-identical to the
// verbatim ray-cast scan, only the candidate set shrinks.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { offsetLoop, pointInLoop } from "./offset.ts";
import { areaOf, loopPoints, type Loop, type Pt } from "./loops.ts";

function polyLoop(pts: Pt[]): Loop {
  return {
    layer: "",
    closed: true,
    segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
  };
}
const gon = (n: number, r = 100, cx = 0, cy = 0): Pt[] =>
  Array.from({ length: n }, (_, i) => ({
    x: cx + r * Math.cos((2 * Math.PI * i) / n),
    y: cy + r * Math.sin((2 * Math.PI * i) / n),
  }));
function verdict(pts: Pt[], d: number | number[]): [number, number] | null {
  const out = offsetLoop(polyLoop(pts), d);
  return out ? [out.length, +Math.abs(areaOf(loopPoints({ segs: out }))).toFixed(6)] : null;
}
const sq: Pt[] = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }];

describe("pointInLoop grid guard", () => {
  test("clean/mixed verdicts exact", () => {
    expect(verdict(sq, -3)).toEqual([4, 1156]);
    expect(verdict(sq, 3)).toEqual([8, 2108.238461]);
    expect(verdict(sq, [-3, 0, -3, -3])).toEqual([4, 1258]);
    expect(pointInLoop({ x: 20, y: 20 }, sq)).toBe(true);
    expect(pointInLoop({ x: -1, y: 20 }, sq)).toBe(false);
    expect(pointInLoop({ x: 20, y: 0 }, sq)).toBe(true);
    expect(pointInLoop({ x: 0, y: 20 }, sq)).toBe(true);
  });

  test("dense gon/star/comb verdicts exact (band path)", () => {
    expect(verdict(gon(200), -3)).toEqual([200, 29554.15766]);
    expect(verdict(gon(200), 3)).toEqual([200, 33323.913815]);
    const star = Array.from({ length: 200 }, (_, i) => {
      const r = i % 2 ? 55 : 100, a = (Math.PI * i) / 100;
      return { x: r * Math.cos(a), y: r * Math.sin(a) };
    });
    expect(verdict(star, -3)).toBeNull();
    expect(verdict(star, 3)).toEqual([300, 32810.083081]);
    // Comb: tall vertical teeth span most y-bands (always-scan list).
    const comb: Pt[] = [{ x: 0, y: 0 }];
    for (let i = 0; i < 60; i++) {
      const x = i * 4;
      comb.push({ x, y: 80 }, { x: x + 2, y: 80 }, { x: x + 2, y: 10 }, { x: x + 4, y: 10 });
    }
    comb.push({ x: 240, y: 0 });
    expect(verdict(comb, -0.4)).toEqual([242, 7240.64]);
    expect(verdict(comb, -1)).toBeNull();
    expect(verdict(comb, 0.4)).toEqual([365, 14356.397025]);
  }, 60000);

  test("hostile verdicts exact", () => {
    expect(verdict(sq, NaN)).toBeNull();
    expect(verdict(sq, Infinity)).toBeNull();
    expect(pointInLoop({ x: NaN, y: 20 }, sq)).toBe(false);
    const dup: Pt[] = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }];
    expect(verdict(dup, -3)).toEqual([4, 1156]);
    expect(verdict(sq.map((p) => ({ x: p.x + 1e9, y: p.y + 1e9 })), -3)).toEqual([4, 1152]);
    expect(verdict(gon(200, 100, 1e8, 1e8), -3)).toEqual([200, 29554]);
    const pinch: Pt[] = [
      { x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 20 }, { x: 26, y: 20 },
      { x: 26, y: 24 }, { x: 50, y: 24 }, { x: 50, y: 44 }, { x: 0, y: 44 },
      { x: 0, y: 24 }, { x: 24, y: 24 }, { x: 24, y: 20 }, { x: 0, y: 20 },
    ];
    expect(verdict(pinch, -13)).toBeNull();
  }, 60000);

  test("cross-shift: translated/scaled/reversed/rotated/repeat, input unmutated", () => {
    const base = gon(200);
    const snapshot = JSON.stringify(base);
    expect(verdict(base, -3)).toEqual([200, 29554.15766]);
    expect(verdict(base, -3)).toEqual([200, 29554.15766]);
    expect(JSON.stringify(base)).toBe(snapshot);
    expect(verdict(gon(200, 100, 500, -700), -3)).toEqual([200, 29554.15766]);
    expect(verdict(gon(200, 200), -6)).toEqual([200, 118216.630641]);
    expect(verdict([...base].reverse(), -3)).toEqual([200, 29554.15766]);
    expect(verdict([...base.slice(37), ...base.slice(0, 37)], -3)).toEqual([200, 29554.15766]);
  }, 60000);

  test("source pin: y-band pointInLoop index in offset guard", () => {
    const src = readFileSync(new URL("./offset.ts", import.meta.url), "utf8");
    expect(/pointInLoopIndexed/.test(src)).toBe(true);
    expect(/y-band/.test(src)).toBe(true);
  });
});
