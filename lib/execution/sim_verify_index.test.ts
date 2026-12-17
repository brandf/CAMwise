// v426simverifyindex: sim_verify/sim_validate loop queries
// (fillVCarve clearance, pocket/vcarve probe lattice,
// isBoundary, sim_validate loMap) indexed byte-identical.
// Run: bun test lib/execution/sim_verify_index.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { fillVCarve } from "./sim_verify.ts";
import { loopPoints, distToLoopExact } from "../geometry/index.ts";
import { vcarveFloorMm } from "./toolpaths.ts";
import type { Loop } from "../geometry/index.ts";

const gon = (n: number, R: number, cx = 50, cy = 50): Loop => ({
  layer: "V", closed: true,
  segs: Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI, b = ((i + 1) / n) * 2 * Math.PI;
    return {
      kind: "line" as const,
      p1: { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) },
      p2: { x: cx + R * Math.cos(b), y: cy + R * Math.sin(b) },
    };
  }),
});
const arcs = (n: number, R: number): Loop => ({
  layer: "V", closed: true,
  segs: Array.from({ length: n }, (_, i) => ({
    kind: "arc" as const, c: { x: 50, y: 50 }, r: R,
    a0: (i / n) * 2 * Math.PI, a1: ((i + 1) / n) * 2 * Math.PI, ccw: true,
  })),
});
const grid100 = () => ({
  nx: 100, ny: 100, pitchMm: 1, x0: 0, y0: 0, topMm: 12,
  heights: new Float32Array(10000).fill(12),
});
const fill = (loop: Loop, angle = 90, dia = 12) => {
  const F = new Float32Array(10000).fill(12);
  fillVCarve(grid100() as never, F, loop, loopPoints(loop), angle, dia, 12);
  return F;
};
const stats = (F: Float32Array) => {
  let s = 0, c = 0, mn = Infinity;
  for (const v of F) { s += v; if (v < 12) c++; if (v < mn) mn = v; }
  return { s, c, mn };
};

describe("fillVCarve exact pins (base)", () => {
  test("dense gon512 / arcs64 / gon64 sums, counts, cells", () => {
    const g = fill(gon(512, 45));
    expect(stats(g)).toEqual({ s: 86693.22647094727, c: 6376, mn: 6 });
    expect(g[50 * 100 + 50]).toBe(6);
    expect(g[50 * 100 + 94]).toBe(11.503077507019043);
    expect(g[0]).toBe(12);
    const a = fill(arcs(64, 45));
    expect(stats(a)).toEqual({ s: 86692.38416099548, c: 6368, mn: 6 });
    expect(a[50 * 100 + 94]).toBe(11.502808570861816);
    const s = fill(gon(64, 20));
    expect(stats(s)).toEqual({ s: 114507.49043655396, c: 1264, mn: 6 });
  }, 60_000);

  test("every lowered cell equals the exact-clearance floor", () => {
    for (const loop of [gon(128, 30), arcs(48, 30), gon(97, 12, 30, 70)]) {
      const F = fill(loop, 60, 10);
      for (let j = 0; j < 100; j++) for (let i = 0; i < 100; i++) {
        const v = F[j * 100 + i]!;
        if (v >= 12) continue;
        const fl = vcarveFloorMm(
          distToLoopExact({ x: i + 0.5, y: j + 0.5 }, loop), 60, 10, 12);
        expect(v).toBe(Math.fround(Math.min(12, fl)));
      }
    }
  }, 60_000);

  test("hostile: NaN seg / empty segs / bad dia throw as base", () => {
    const nan = gon(64, 20);
    (nan.segs[3] as { p1: { x: number } }).p1.x = NaN;
    expect(() => fill(nan)).toThrow();
    expect(() => fill({ layer: "V", closed: true, segs: [] })).not.toThrow();
    expect(() => fill(gon(64, 20), 90, -1)).toThrow();
    expect(() => fill(gon(64, 20), 90, NaN)).toThrow();
  }, 60_000);

  test("cross-shift: seg mutation + push honoured next call", () => {
    const loop = gon(64, 20);
    const before = stats(fill(loop));
    for (const s of loop.segs) if (s.kind === "line") {
      s.p1.x = 50 + (s.p1.x - 50) * 2; s.p1.y = 50 + (s.p1.y - 50) * 2;
      s.p2.x = 50 + (s.p2.x - 50) * 2; s.p2.y = 50 + (s.p2.y - 50) * 2;
    }
    const after = stats(fill(loop));
    expect(after.c).toBeGreaterThan(before.c);
    const small = gon(64, 10);
    const c1 = stats(fill(small)).c;
    small.segs.push(...gon(64, 40).segs);
    expect(stats(fill(small)).c).toBeGreaterThan(c1);
    // repeat + JSON round-trip identical
    const rt = JSON.parse(JSON.stringify(loop)) as Loop;
    expect(stats(fill(rt))).toEqual(after);
    expect(stats(fill(loop))).toEqual(after);
  }, 60_000);
});

describe("index wiring (RED on base)", () => {
  test("source pins: helper + all five sites", () => {
    const verify = readFileSync(new URL("./sim_verify.ts", import.meta.url), "utf8");
    const validate = readFileSync(new URL("./sim_validate.ts", import.meta.url), "utf8");
    expect(verify).toContain("sim_loop_index");
    expect(verify).toContain("loopRowCrossings");
    expect(validate).toContain("sim_loop_index");
    expect(validate).toContain("polyRowCrossings");
  });

  test("perf: dense gon2048 fill well under base", () => {
    const loop = gon(2048, 45);
    const fine = loopPoints(loop);
    const F = new Float32Array(10000).fill(12);
    const t = performance.now();
    fillVCarve(grid100() as never, F, loop, fine, 90, 12, 12);
    const ms = performance.now() - t;
    expect(stats(F).c).toBeGreaterThan(6000);
    expect(ms).toBeLessThan(1500);
  }, 120_000);
});
