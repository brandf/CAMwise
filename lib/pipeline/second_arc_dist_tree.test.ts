// islandWallGapSecondArcMm per-arc + inline rescan AABB
// index (v426secondarcdisttree, linefacedisttree
// 7ad9de93 §4.1 census): per outer arc/circle,
// islandWallGapMm([arc], island) = A x (P island sample
// pts + arcSamples x I island items), plus the inline
// lineface rescan L lines x (2 endpoint queries x I +
// P sample scan) with 181 circle pts (per-arc first
// half uses 180 — not identical, extra pt flagged),
// proving/collinear skips + early return null. Census:
// proving gap/face residual dominates (wallgap/lineface
// owners), this site is 22-43% of SecondArc total in
// dense regimes (arcs180 x gon500 perArc 178.7 of
// 416.8ms; arcs90+gon500lines perArc+inline 205.8 of
// 921.8). The fix indexes both halves with one AABB
// builder (point tree over flattened island items,
// sample tree over islandPts181, subarc-bbox + radial
// bound for arc queries, segment-to-rect for lines,
// prune only past best + 1e-7 + 1e-9*best, line half
// + 0.0015 interior slack, verbatim leaf/fallback
// few/small/non-finite/huge/negative-r/NaN) —
// identical gap/face/null every input. Pins exact on
// base 5bb10b1c; RED is the source pin.
//
// Run: bun test lib/pipeline/second_arc_dist_tree.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { islandWallGapSecondArcMm } from "./classify.ts";
import type { ClassSeg } from "../geometry/segments.ts";
import type { Pt } from "../geometry/loops.ts";

const gon = (n: number, r: number, cx = 0, cy = 0): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
const lines = (pts: Pt[]): ClassSeg[] =>
  pts.map((p, i) => ({ kind: "line", p1: p, p2: pts[(i + 1) % pts.length]! }));
const rect = (x0: number, y0: number, x1: number, y1: number): ClassSeg[] =>
  lines([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]);
const arcs = (n: number, r: number, cx = 0, cy = 0): ClassSeg[] =>
  Array.from({ length: n }, (_, i) => ({
    kind: "arc" as const, c: { x: cx, y: cy }, r,
    a0: (i * 360) / n, a1: ((i + 1) * 360) / n,
  }));
const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const sa = (o: ClassSeg[], i: ClassSeg[]) =>
  JSON.stringify(islandWallGapSecondArcMm(o, i));

describe("secondArcDistTree source pin (RED on base)", () => {
  test("classify.ts carries the secondArcDistTree index", () => {
    const src = readFileSync(new URL("./classify.ts", import.meta.url), "utf8");
    expect(src.includes("secondArcDistTree")).toBe(true);
  }, 180000);
});

describe("dense SecondArc exact (base pins)", () => {
  test("arcs180+rect x gon500 / poly2000 / circle45", () => {
    expect(sa([...arcs(180, 50), ...rect(-60, -60, 60, 60)], lines(gon(500, 45))))
      .toBe('{"gap":5,"face":[49.98709215432949,1.513478759207223,49.886603525689196,3.5109526728075964],"clip":null}');
    expect(sa([...arcs(180, 50), ...rect(-60, -60, 60, 60)], [{ kind: "poly", pts: gon(2000, 45) }]))
      .toBe('{"gap":5,"face":[49.98709214683392,1.5134790067700903,49.88660350830107,3.51095291987279],"clip":null}');
    expect(sa([...arcs(180, 50), ...rect(-60, -60, 60, 60)], [{ kind: "circle", c: { x: 0, y: 0 }, r: 45 }]))
      .toBe('{"gap":4.999999999999993,"face":[49.98432407996679,1.6022940644124688,49.88028647316904,3.5995862754751853],"clip":null}');
  }, 180000);
  test("mixed lines+arcs dense (inline rescan)", () => {
    expect(sa([...arcs(90, 50), ...lines(gon(500, 55))], lines(gon(500, 45))))
      .toBe('{"gap":5,"face":[49.93327182314714,2.7691812933969553,49.78261821539584,4.763499094167815],"clip":null}');
    expect(sa([...arcs(36, 50), ...lines(gon(500, 52))], lines(gon(500, 45))))
      .toBe('{"gap":4.999999999999993,"face":[48.95061439826396,10.239011184312348,48.50207287598176,12.188064929797262],"clip":null}');
    expect(sa([...arcs(90, 50), ...lines(gon(250, 55))], arcs(180, 45)))
      .toBe('{"gap":4.999999999999993,"face":[49.94795898673534,2.4902596369464405,49.80844603924708,4.485387737466089],"clip":null}');
  }, 180000);
  test("lazy inline (few arcs, many lines) + early returns", () => {
    expect(sa([...arcs(4, 50), ...lines(gon(500, 55))], lines(gon(500, 45))))
      .toBe('{"gap":4.999999999999993,"face":[1.000000000000003,50,-0.9999999999999969,50],"clip":null}');
    const provingArc: ClassSeg = { kind: "arc", c: { x: 0, y: 0 }, r: 47, a0: -10, a1: 10 };
    expect(sa([provingArc, ...arcs(36, 55), line(50, -20, 50, 20), ...lines(gon(500, 60))], lines(gon(500, 45))))
      .toBe("null");
    expect(sa([provingArc, ...arcs(4, 55), ...lines(gon(20, 60)), line(50, -20, 50, 20), ...lines(gon(500, 61))], lines(gon(500, 45))))
      .toBe("null");
  }, 180000);
  test("proving line / collinear skip / touching / dup", () => {
    const arc58: ClassSeg = { kind: "arc", c: { x: 0, y: 0 }, r: 58, a0: -20, a1: 20 };
    expect(sa([...rect(-50, -50, 50, 50), arc58], rect(30, -10, 45, 10)))
      .toBe('{"gap":11.902277713535561,"face":[56.40191900603815,-13.558153725205845,56.83577992553645,-11.605779605695936],"clip":null}');
    expect(sa([...rect(-50, -50, 50, 50), line(50, -10, 50, 10), arc58], rect(30, -10, 45, 10)))
      .toBe('{"gap":11.902277713535561,"face":[56.40191900603815,-13.558153725205845,56.83577992553645,-11.605779605695936],"clip":null}');
    expect(sa([...lines(gon(500, 50)), arc58], rect(30, -10, 45, 10))).toBe("null");
    expect(sa([...arcs(36, 50), ...rect(-60, -60, 60, 60)], lines(gon(250, 50))))
      .toBe('{"gap":0,"face":[48.67784794360948,11.46591119705863,48.18046816928198,13.40307751931646],"clip":null}');
    expect(sa([...arcs(36, 50), ...arcs(36, 50), line(0, 0, 0, 0), line(60, -60, 60, 60)], lines(gon(250, 45))))
      .toBe('{"gap":4.999999999999993,"face":[48.67784796088261,11.46591112372656,48.18046818947341,13.403077446733679],"clip":null}');
  }, 180000);
});

describe("hostile exact (base pins)", () => {
  test("outer hostile arcs/lines", () => {
    expect(sa([{ kind: "arc", c: { x: 0, y: 0 }, r: -50, a0: 0, a1: 90 }, ...arcs(36, 50)], lines(gon(250, 45))))
      .toBe('{"gap":4.999999999999993,"face":[48.67784796088261,11.46591112372656,48.18046818947341,13.403077446733679],"clip":null}');
    expect(sa([{ kind: "arc", c: { x: NaN, y: 0 }, r: 50, a0: 0, a1: 90 }, ...arcs(36, 50)], lines(gon(250, 45))))
      .toBe("null");
    expect(sa([{ kind: "arc", c: { x: 1e9, y: 0 }, r: 50, a0: 0, a1: 90 }, ...arcs(36, 50)], lines(gon(250, 45))))
      .toBe('{"gap":4.999999999999993,"face":[48.67784796088261,11.46591112372656,48.18046818947341,13.403077446733679],"clip":null}');
    expect(sa([...arcs(36, 50), line(NaN, 0, 60, 0), ...lines(gon(250, 55))], lines(gon(250, 45))))
      .toBe("null");
    expect(sa([], lines(gon(10, 45)))).toBe("null");
    expect(sa([{ kind: "circle", c: { x: 0, y: 0 }, r: 50 }, ...rect(-60, -60, 60, 60)], lines(gon(250, 45))))
      .toBe("null");
    expect(sa([
      { kind: "circle", c: { x: 0, y: 0 }, r: 50 },
      { kind: "circle", c: { x: 0, y: 0 }, r: 55 },
    ], lines(gon(250, 45))))
      .toBe('{"gap":9.999999999999993,"face":[55.0000000000058,-0.9999999996812032,54.9999999999942,1.0000000003187968],"clip":null}');
  }, 180000);
  test("island hostile", () => {
    expect(sa(arcs(36, 50), [])).toBe("null");
    expect(sa(arcs(36, 50), [{ kind: "poly", pts: [{ x: 0, y: 0 }] }])).toBe("null");
    expect(sa(arcs(36, 50), [{ kind: "poly", pts: [] }])).toBe("null");
    expect(sa([...arcs(36, 50), ...rect(-60, -60, 60, 60)],
      [line(NaN, 0, 10, 0), ...lines(gon(250, 45))])).toBe("null");
    expect(sa([...arcs(36, 50), ...rect(-60, -60, 60, 60)],
      [line(Infinity, 0, 10, 0), ...lines(gon(250, 45))])).toBe("null");
    expect(sa([...arcs(180, 50), ...rect(-60, -60, 60, 60)],
      [{ kind: "circle", c: { x: 0, y: 0 }, r: -45 }])).toBe("null");
    expect(sa([...arcs(36, 50), ...rect(-60, -60, 60, 60)], lines(gon(250, 45, 1e9, 0))))
      .toBe('{"gap":999999905,"face":[50.000000000006374,-0.9999999996812032,49.999999999993626,1.0000000003187968],"clip":null}');
  }, 180000);
});

describe("cross-shift exact (base pins)", () => {
  test("translated / 1e6 / reversed / scale2 / small / repeat", () => {
    expect(sa([...arcs(90, 50, 1000, -500), ...rect(940, -560, 1060, -440)], lines(gon(250, 45, 1000, -500))))
      .toBe('{"gap":4.999999999999929,"face":[1049.7310683593673,-494.7254535895571,1049.48040191484,-492.74122418407296],"clip":null}');
    expect(sa([...arcs(90, 50, 1e6, 1e6), ...rect(1e6 - 60, 1e6 - 60, 1e6 + 60, 1e6 + 60)], lines(gon(250, 45, 1e6, 1e6))))
      .toBe('{"gap":5.000000000012079,"face":[1000049.731069017,1000005.2745402099,1000049.4804028198,1000007.2587696468],"clip":null}');
    expect(sa([...arcs(90, 50), ...rect(-60, -60, 60, 60)].reverse(), lines(gon(250, 45)).reverse()))
      .toBe('{"gap":5,"face":[49.48040183120467,-7.258776386039027,49.7310682985943,-5.274546983443048],"clip":null}');
    expect(sa([...arcs(90, 100), ...rect(-120, -120, 120, 120)], lines(gon(250, 90))))
      .toBe('{"gap":10,"face":[99.59546340844197,9.041220518143412,99.39473997774049,11.031122552005236],"clip":null}');
    expect(sa([...arcs(4, 50), ...rect(-60, -60, 60, 60)], rect(-10, -10, 10, 10)))
      .toBe('{"gap":35.85786437626905,"face":[-34.64823100379934,36.0624470648812,-36.06244461614661,34.64823355248228],"clip":null}');
    const outer = [...arcs(90, 50), ...lines(gon(250, 55))];
    const island = lines(gon(250, 45));
    const before = JSON.stringify([outer, island]);
    const first = sa(outer, island);
    expect(sa(outer, island)).toBe(first);
    expect(JSON.stringify([outer, island])).toBe(before);
  }, 180000);
});
