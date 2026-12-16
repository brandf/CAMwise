// v426assemblegrid: assemble() candidate grid — exact pins.
// Base behaviour pinned first-hand (probe2); M2 replaces the
// per-step full unused scan + shift/splice with an endpoint
// grid, output byte-identical.
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { assemble, segStart, segEnd, type Seg } from "./loops.ts";

const L = (x1: number, y1: number, x2: number, y2: number): Seg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const summ = (segs: Seg[]) => assemble(segs).map((l) => ({
  closed: l.closed, n: l.segs.length,
  pts: l.segs.map((s) => {
    const a = segStart(s), b = segEnd(s);
    return [a.x, a.y, b.x, b.y].map((v) => Math.round(v * 1e6) / 1e6 || 0);
  }),
}));
const rect = [L(0, 0, 10, 0), L(10, 0, 10, 10), L(10, 10, 0, 10), L(0, 10, 0, 0)];

describe("assemble exact pins (base)", () => {
  test("rect / shuffled+reversed / junction / sliver / open", () => {
    expect(summ(rect)).toEqual([{ closed: true, n: 4, pts: [[0, 0, 10, 0], [10, 0, 10, 10], [10, 10, 0, 10], [0, 10, 0, 0]] }]);
    expect(summ([rect[2]!, L(0, 0, 0, 10), rect[0]!, L(10, 10, 10, 0)]))
      .toEqual([{ closed: true, n: 4, pts: [[10, 10, 0, 10], [0, 10, 0, 0], [0, 0, 10, 0], [10, 0, 10, 10]] }]);
    // T junction: straightest continuation wins, spur left open.
    const tee = [L(0, 0, 10, 0), L(10, 0, 20, 0), L(10, 0, 10, 10), L(20, 0, 20, 10), L(20, 10, 10, 10), L(10, 10, 0, 10), L(0, 10, 0, 0)];
    expect(summ(tee)).toEqual([
      { closed: true, n: 6, pts: [[0, 0, 10, 0], [10, 0, 20, 0], [20, 0, 20, 10], [20, 10, 10, 10], [10, 10, 0, 10], [0, 10, 0, 0]] },
      { closed: false, n: 1, pts: [[10, 0, 10, 10]] },
    ]);
    expect(summ([...rect, L(0, 5, 10, 5), L(0, 5, 10, 5)])).toEqual(summ(rect));
    expect(summ([L(0, 0, 10, 0), L(10, 0, 10, 10)]))
      .toEqual([{ closed: false, n: 2, pts: [[0, 0, 10, 0], [10, 0, 10, 10]] }]);
  });

  test("gap tolerance / arcs / tie order", () => {
    expect(summ([L(0, 0, 10, 0), L(10.009, 0, 10.009, 10), L(10.009, 10, 0, 10), L(0, 10, 0, 0)])[0]!.closed).toBe(true);
    const g = summ([L(0, 0, 10, 0), L(10.011, 0, 10.011, 10), L(10.011, 10, 0, 10), L(0, 10, 0, 0)]);
    expect(g.map((l) => [l.closed, l.n])).toEqual([[false, 1], [false, 3]]);
    const arcs: Seg[] = [];
    for (let i = 0; i < 4; i++) arcs.push({ kind: "arc", c: { x: 0, y: 0 }, r: 10, a0: (i * Math.PI) / 2, a1: ((i + 1) * Math.PI) / 2, ccw: true });
    expect(summ([arcs[2]!, arcs[0]!, arcs[3]!, arcs[1]!]))
      .toEqual([{ closed: true, n: 4, pts: [[-10, 0, 0, -10], [0, -10, 10, 0], [10, 0, 0, 10], [0, 10, -10, 0]] }]);
    // Equal-dot continuations: family order decides (stable sort).
    expect(summ([L(0, 0, 10, 0), L(10, 0, 20, 5), L(10, 0, 20, -5), L(20, 5, 20, -5)]))
      .toEqual([{ closed: false, n: 4, pts: [[0, 0, 10, 0], [10, 0, 20, 5], [20, 5, 20, -5], [20, -5, 10, 0]] }]);
  });

  test("hostile: empty / single / nan / inf / huge", () => {
    expect(summ([])).toEqual([]);
    expect(summ([L(0, 0, 10, 0)])).toEqual([{ closed: false, n: 1, pts: [[0, 0, 10, 0]] }]);
    const nan = summ([L(NaN, 0, 10, 0), ...rect]);
    expect(nan.map((l) => [l.closed, l.n])).toEqual([[false, 5]]);
    expect(nan[0]!.pts.slice(1)).toEqual([[10, 0, 0, 0], [0, 0, 0, 10], [0, 10, 10, 10], [10, 10, 10, 0]]);
    const inf = summ([L(Infinity, 0, 10, 0), ...rect]);
    expect(inf.map((l) => [l.closed, l.n])).toEqual([[false, 5]]);
    const huge = rect.map((s) => s.kind === "line" ? L(s.p1.x + 2e7, s.p1.y, s.p2.x + 2e7, s.p2.y) : s);
    expect(summ(huge)[0]!.closed).toBe(true);
  });

  test("grid path: padded ngon / rects / arcs exact", () => {
    const ngon = (n: number, r = 100): Seg[] => {
      const pts = Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2;
        return { x: r * Math.cos(a), y: r * Math.sin(a) };
      });
      const segs: Seg[] = pts.map((p, i) => ({ kind: "line", p1: p, p2: pts[(i + 1) % n]! }));
      return segs.map((_, i) => segs[(i * 7919) % n]!);
    };
    const g = assemble(ngon(200));
    expect(g.length).toBe(1);
    expect(g[0]!.closed).toBe(true);
    expect(g[0]!.segs.length).toBe(200);
    const rects: Seg[] = [];
    for (let k = 0; k < 40; k++) {
      const x = (k % 8) * 30, y = Math.floor(k / 8) * 30;
      const c = [{ x, y }, { x: x + 10, y }, { x: x + 10, y: y + 10 }, { x, y: y + 10 }];
      for (let i = 0; i < 4; i++) rects.push({ kind: "line", p1: c[i]!, p2: c[(i + 1) % 4]! });
    }
    const shuffled = rects.map((_, i) => rects[(i * 7919) % rects.length]!);
    const rs = assemble(shuffled);
    expect(rs.length).toBe(40);
    expect(rs.every((l) => l.closed && l.segs.length === 4)).toBe(true);
    // First loop starts at first input seg (family order preserved).
    expect(segStart(rs[0]!.segs[0]!)).toEqual(segStart(shuffled[0]!));
  });

  test("cross-shift: translated / repeat / unmutated", () => {
    const tee = [L(0, 0, 10, 0), L(10, 0, 20, 0), L(10, 0, 10, 10), L(20, 0, 20, 10), L(20, 10, 10, 10), L(10, 10, 0, 10), L(0, 10, 0, 0)];
    const shifted = tee.map((s) => s.kind === "line" ? L(s.p1.x + 1000, s.p1.y - 500, s.p2.x + 1000, s.p2.y - 500) : s);
    const a = summ(tee), b = summ(shifted);
    expect(b.map((l) => [l.closed, l.n])).toEqual(a.map((l) => [l.closed, l.n]));
    expect(b[0]!.pts[0]).toEqual([1000, -500, 1010, -500]);
    const before = JSON.stringify(tee);
    expect(summ(tee)).toEqual(a);
    expect(summ(tee)).toEqual(a);
    expect(JSON.stringify(tee)).toBe(before);
  });

  test("source pin: endpoint grid candidate generation", () => {
    const src = readFileSync(new URL("./loops.ts", import.meta.url), "utf8");
    expect(src).toContain("assembleCandidates");
  });
});
