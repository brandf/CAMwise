// v426stepextentindex — stepExtent sample x region index.
//
// stepExtent answered onBoundary / inRegion per sample x
// region with exact distToLoop + pointInLoop scans over every
// region point, repeated at every 0.02 mm march step: samples
// x march-steps x region-pts. Dense discretised outlines
// (DXF arcs/splines) make that quadratic guard/dist the hot
// path. The index answers the same threshold/boolean queries
// from a keep-all edge grid, byte-identical.
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { stepOvercutOffsets, type StepDeeperRegion } from "./step_overcut.ts";
import type { Loop, Pt } from "./index.ts";

const TOOL_R = 3.175;
const rectLoop = (x0: number, y0: number, x1: number, y1: number): Loop => ({
  layer: "L",
  closed: true,
  segs: [
    { kind: "line", p1: { x: x0, y: y0 }, p2: { x: x1, y: y0 } },
    { kind: "line", p1: { x: x1, y: y0 }, p2: { x: x1, y: y1 } },
    { kind: "line", p1: { x: x1, y: y1 }, p2: { x: x0, y: y1 } },
    { kind: "line", p1: { x: x0, y: y1 }, p2: { x: x0, y: y0 } },
  ],
});
const rp = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];
// Subdivided rectangle perimeter (dense discretised outline).
function denseRect(x0: number, y0: number, x1: number, y1: number, nPer: number): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < nPer; i++) pts.push({ x: x0 + ((x1 - x0) * i) / nPer, y: y0 });
  for (let i = 0; i < nPer; i++) pts.push({ x: x1, y: y0 + ((y1 - y0) * i) / nPer });
  for (let i = 0; i < nPer; i++) pts.push({ x: x1 - ((x1 - x0) * i) / nPer, y: y1 });
  for (let i = 0; i < nPer; i++) pts.push({ x: x0, y: y1 - ((y1 - y0) * i) / nPer });
  return pts;
}
function gon(cx: number, cy: number, r: number, n: number): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

describe("v426stepextentindex stepExtent index", () => {
  test("exact pins: shared / shallow / notch / dense / annulus", () => {
    const shared = stepOvercutOffsets(rectLoop(0, 0, 20, 10),
      [{ name: "deep", pts: denseRect(0, -10, 20, 0, 4) }], TOOL_R);
    expect(shared.overcutDepth).toEqual([Infinity, 0, Infinity, Infinity, Infinity, Infinity]);
    expect(shared.into).toEqual(["deep"]);
    expect(shared.segs[1]).toEqual({
      kind: "line", p1: { x: 3.175, y: 0 }, p2: { x: 16.825000000000003, y: 0 },
    });

    const shallow = stepOvercutOffsets(rectLoop(0, 0, 20, 10),
      [{ name: "deep", pts: denseRect(0, -1, 20, 0, 4) }], TOOL_R);
    expect(shallow.overcutDepth).toEqual(
      [Infinity, 2.1749999999999994, Infinity, Infinity, Infinity, Infinity]);
    expect(shallow.into).toEqual(["deep"]);

    const notch = stepOvercutOffsets(rectLoop(20, 20, 80, 80),
      [{ name: "deep", pts: rp(80, 20, 140, 80), islands: [rp(81, 50.06, 91, 50.24)] }], TOOL_R);
    expect(notch.overcutDepth).toEqual(
      [Infinity, Infinity, 2.1549999999999994, Infinity, Infinity, Infinity]);
    expect(notch.into).toEqual(["deep"]);

    const dense = stepOvercutOffsets(rectLoop(0, 0, 100, 50),
      [{ name: "deep", pts: denseRect(0, -50, 100, 0, 512) }], TOOL_R);
    expect(dense.overcutDepth).toEqual([Infinity, 0, Infinity, Infinity, Infinity, Infinity]);
    expect(dense.into).toEqual(["deep"]);

    const circle: Loop = {
      layer: "L", closed: true,
      segs: [{ kind: "arc", c: { x: 0, y: 0 }, r: 15, a0: 0, a1: 2 * Math.PI, ccw: true }],
    };
    const annulus = stepOvercutOffsets(circle,
      [{ name: "deep", pts: gon(0, 0, 25, 720), islands: [gon(0, 0, 15, 720)] }], TOOL_R);
    expect(annulus.overcutDepth).toEqual([0]);
    expect(annulus.into).toEqual(["deep"]);
  }, 60_000);

  test("hostile: NaN / inf / huge / empty / degenerate verbatim", () => {
    const none = [Infinity, Infinity, Infinity, Infinity];
    const cases: StepDeeperRegion[][] = [
      [{ name: "deep", pts: [{ x: NaN, y: -10 }, { x: 20, y: -10 }, { x: 20, y: 0 }, { x: 0, y: 0 }] }],
      [{ name: "deep", pts: [{ x: -Infinity, y: -10 }, { x: 20, y: -10 }, { x: 20, y: 0 }, { x: 0, y: 0 }] }],
      [{ name: "deep", pts: rp(0, -1e308, 20, 0) }],
      [{ name: "deep", pts: [] }],
      [{ name: "deep", pts: [{ x: 10, y: 0 }] }],
    ];
    for (const regions of cases) {
      const oc = stepOvercutOffsets(rectLoop(0, 0, 20, 10), regions, TOOL_R);
      expect(oc.overcutDepth).toEqual(none);
      expect(oc.into).toEqual([]);
    }
    // Duplicate points still overcut fully.
    const dup = stepOvercutOffsets(rectLoop(0, 0, 20, 10), [{
      name: "deep",
      pts: [{ x: 0, y: -10 }, { x: 0, y: -10 }, { x: 20, y: -10 },
        { x: 20, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }],
    }], TOOL_R);
    expect(dup.overcutDepth).toEqual([Infinity, 0, Infinity, Infinity, Infinity, Infinity]);
    // Huge island still caps at the notch face; NaN island invents nothing.
    const huge = stepOvercutOffsets(rectLoop(20, 20, 80, 80),
      [{ name: "deep", pts: rp(80, 20, 140, 80), islands: [rp(81, 50.06, 1e9, 50.24)] }], TOOL_R);
    expect(huge.overcutDepth).toEqual(
      [Infinity, Infinity, 2.1549999999999994, Infinity, Infinity, Infinity]);
    const nanIsl = stepOvercutOffsets(rectLoop(20, 20, 80, 80),
      [{ name: "deep", pts: rp(80, 20, 140, 80),
        islands: [[{ x: NaN, y: 50 }, { x: 91, y: 50 }, { x: 91, y: 51 }]] }], TOOL_R);
    expect(nanIsl.overcutDepth).toEqual([Infinity, Infinity, 0, Infinity, Infinity, Infinity]);
    for (const d of nanIsl.overcutDepth) expect(Number.isNaN(d)).toBe(false);
  }, 60_000);

  test("cross-shift: replace / push / in-place mutation / interleave / repeat", () => {
    const reg: StepDeeperRegion = { name: "deep", pts: rp(0, -1, 20, 0) };
    expect(stepOvercutOffsets(rectLoop(0, 0, 20, 10), [reg], TOOL_R).overcutDepth[1])
      .toBe(2.1749999999999994);
    reg.pts = rp(0, -10, 20, 0);
    expect(stepOvercutOffsets(rectLoop(0, 0, 20, 10), [reg], TOOL_R).overcutDepth[1]).toBe(0);

    const reg2: StepDeeperRegion = { name: "deep", pts: rp(80, 20, 140, 80), islands: [] };
    expect(stepOvercutOffsets(rectLoop(20, 20, 80, 80), [reg2], TOOL_R).overcutDepth[2]).toBe(0);
    reg2.islands!.push(rp(81, 50.06, 91, 50.24));
    expect(stepOvercutOffsets(rectLoop(20, 20, 80, 80), [reg2], TOOL_R).overcutDepth[2])
      .toBe(2.1549999999999994);

    // In-place coord mutation of a dense (indexed-size) region.
    const denseReg: StepDeeperRegion = { name: "deep", pts: denseRect(0, -1, 20, 0, 64) };
    expect(stepOvercutOffsets(rectLoop(0, 0, 20, 10), [denseReg], TOOL_R).overcutDepth[1])
      .toBe(2.1749999999999994);
    for (const p of denseReg.pts) if (p.y === -1) p.y = -10;
    expect(stepOvercutOffsets(rectLoop(0, 0, 20, 10), [denseReg], TOOL_R).overcutDepth[1]).toBe(0);

    // Interleaved regions stay independent; repeat is JSON-identical.
    const a: StepDeeperRegion = { name: "a", pts: denseRect(0, -10, 20, 0, 64) };
    const b: StepDeeperRegion = { name: "b", pts: denseRect(0, -1, 20, 0, 64) };
    const first = stepOvercutOffsets(rectLoop(0, 0, 20, 10), [a], TOOL_R);
    expect(stepOvercutOffsets(rectLoop(0, 0, 20, 10), [b], TOOL_R).overcutDepth[1])
      .toBe(2.1749999999999994);
    const again = stepOvercutOffsets(rectLoop(0, 0, 20, 10), [a], TOOL_R);
    expect(JSON.stringify(again)).toBe(JSON.stringify(first));
    const reloaded = JSON.parse(JSON.stringify([a])) as StepDeeperRegion[];
    expect(JSON.stringify(stepOvercutOffsets(rectLoop(0, 0, 20, 10), reloaded, TOOL_R)))
      .toBe(JSON.stringify(first));
  }, 60_000);

  test("source pin + perf: dense region extent is indexed, not scanned", () => {
    const src = readFileSync(new URL("./step_overcut.ts", import.meta.url), "utf8");
    expect(src).toContain("stepExtentIndex");
    const region: StepDeeperRegion = { name: "deep", pts: denseRect(0, -50, 100, 0, 1024) };
    const t0 = performance.now();
    const oc = stepOvercutOffsets(rectLoop(0, 0, 100, 50), [region], TOOL_R);
    const ms = performance.now() - t0;
    expect(oc.overcutDepth).toEqual([Infinity, 0, Infinity, Infinity, Infinity, Infinity]);
    expect(ms).toBeLessThan(500);
  }, 60_000);
});
