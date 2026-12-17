// v426midvalidcuspscanindex: vanished-arc bridge midValid cusp
// scan index. offsetPieces' consecutive-vanished-arc bridge
// consults midValid(v,a) only at cusp run vertices (tangent
// |cross| <= 1e-9); each call scans distToLoop + pointInLoop
// over all sampled origPts. A chain of n r=3 scallop bites with
// sweep pi+0.002 (segDir 0.001 offsets cancel, cross ~2e-16)
// at d=5 gives n-1 cusps x ~37n pts: quadratic (n=400 census
// 5.91M qxe, ~4.1 s loaded). The index must return byte-
// identical pieces on every form below (pins measured on base
// dab3910a); RED on base is the source pin (no helper yet).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { offsetPieces } from "./offset.ts";
import { segReverse, type Loop, type Seg } from "./loops.ts";

const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const arc = (cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean): Seg =>
  ({ kind: "arc", c: { x: cx, y: cy }, r, a0, a1, ccw });

// n near-semicircle scallop bites r=3, sweep pi-delta, top edge
// traversed westward; delta=-0.002 is the cusp form.
function chain(n: number, delta = -0.002): Loop {
  const w = 6 * n;
  const segs: Seg[] = [line(0, 0, w + 40, 0), line(w + 40, 0, w + 40, 50), line(w + 40, 50, w + 20, 50)];
  let x = w + 20, y = 50;
  for (let i = 0; i < n; i++) {
    const cx = x - 3, cy = y;
    const a1 = -(Math.PI - delta);
    segs.push(arc(cx, cy, 3, 0, a1, false));
    x = cx + 3 * Math.cos(a1);
    y = cy + 3 * Math.sin(a1);
  }
  segs.push(line(x, y, 0, y), line(0, y, 0, 0));
  return { layer: "", segs, closed: true };
}
function scallop(n: number): Loop {
  const segs: Seg[] = [line(0, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 70, 50)];
  let x = 70;
  for (let i = 0; i < n; i++) { segs.push(arc(x - 3, 50, 3, 0, Math.PI, false)); x -= 6; }
  segs.push(line(x, 50, 0, 50), line(0, 50, 0, 0));
  return { layer: "", segs, closed: true };
}
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16);
}
function summ(loop: Loop, d: number): { pieces: number; pts: number; hash: string } {
  const pieces = offsetPieces(loop, d);
  return {
    pieces: pieces.length,
    pts: pieces.reduce((s, p) => s + p.length, 0),
    hash: hash(JSON.stringify(pieces)),
  };
}
function xform(loop: Loop, f: (x: number, y: number) => [number, number], s = 1): Loop {
  const segs = loop.segs.map((g) => {
    if (g.kind === "line") {
      const [x1, y1] = f(g.p1.x, g.p1.y), [x2, y2] = f(g.p2.x, g.p2.y);
      return line(x1, y1, x2, y2);
    }
    const [cx, cy] = f(g.c.x, g.c.y);
    return arc(cx, cy, g.r * s, g.a0, g.a1, g.ccw);
  });
  return { layer: "", segs, closed: true };
}

describe("midValid cusp scan index (v426midvalidcuspscanindex)", () => {
  test("cusp chain pins exact (index path, >16 cusp calls)", () => {
    expect(summ(chain(50), 5)).toEqual({ pieces: 60, pts: 4844, hash: "d1649282" });
    expect(summ(chain(50), 6.35)).toEqual({ pieces: 60, pts: 4844, hash: "c295c6ae" });
    expect(summ(chain(20), 5)).toEqual({ pieces: 30, pts: 2054, hash: "f6d83d8" });
  });

  test("controls: no-cusp delta, plain scallop, tiny d", () => {
    expect(summ(chain(50, 0), 5)).toEqual({ pieces: 60, pts: 4794, hash: "da958329" });
    expect(summ(chain(50, -0.001), 5)).toEqual({ pieces: 60, pts: 4844, hash: "98236f79" });
    expect(summ(scallop(3), 5)).toEqual({ pieces: 13, pts: 470, hash: "3eac1c0e" });
    expect(summ(chain(50), 0.01)).toEqual({ pieces: 110, pts: 9346, hash: "307693f1" });
    expect(summ(chain(50), -5)).toEqual({ pieces: 106, pts: 9162, hash: "ebddda67" });
  });

  test("hostile: NaN arc, negative r, NaN d, empty loop", () => {
    const nan = chain(50);
    (nan.segs[10] as { c: { x: number; y: number } }).c = { x: NaN, y: 50 };
    expect(summ(nan, 5)).toEqual({ pieces: 106, pts: 8982, hash: "88c89cf4" });
    const neg = chain(50);
    (neg.segs[10] as { r: number }).r = -3;
    expect(summ(neg, 5)).toEqual({ pieces: 60, pts: 4754, hash: "99d29bf9" });
    expect(offsetPieces(chain(50), NaN)).toEqual([]);
    expect(offsetPieces(chain(50), Infinity)).toEqual([]);
    expect(offsetPieces({ layer: "", segs: [], closed: true }, 5)).toEqual([]);
  });

  test("cross-shift: CW identical, translated, scaled, repeat, unmutated", () => {
    const base = chain(50);
    const before = JSON.stringify(base.segs);
    const cw: Loop = { ...base, segs: [...base.segs].reverse().map(segReverse) };
    expect(summ(cw, 5)).toEqual({ pieces: 60, pts: 4844, hash: "d1649282" });
    expect(summ(xform(base, (x, y) => [x + 1e5, y - 1e5]), 5))
      .toEqual({ pieces: 60, pts: 4844, hash: "ce41dd64" });
    expect(summ(xform(base, (x, y) => [x * 2, y * 2], 2), 10))
      .toEqual({ pieces: 60, pts: 4844, hash: "1c01395" });
    expect(summ(base, 5)).toEqual(summ(base, 5));
    expect(JSON.stringify(base.segs)).toBe(before);
  });

  test("source pin: midValid consults the cusp scan index", () => {
    const src = readFileSync(new URL("./offset.ts", import.meta.url), "utf8");
    expect(src).toContain("midValidIndex");
  });
});
