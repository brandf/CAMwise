// V4.26 facingreplicationgridindex (guard-index fallback
// census, facinggridindex residual): facingRasterReplication
// (the estimator twin of execution facingRaster) keep(x,y)
// = pointInLoop(p, pts) && distToLoopExact(p, loop) >=
// toolR - 0.01 over a 0.5 mm x-grid x raster lines + snap
// bisection — both halves O(items) per query, ~3078 queries
// at 80x40/stepover 2.54, so a dense outline (gon500,
// arc180segs) is quadratic in the estimator. M2 indexes
// both halves at this one site (y-bucket inside index +
// AABB dist-boolean tree, verbatim leaf/fallback, exact
// verdicts); grid/lines/runs/snap/connectSafe/cache and
// every price are byte-identical. Pins below are base
// (dab3910a) first-hand values; RED on base is the source
// pin only.
//
// Run: bun test lib/pipeline/facing_replication_grid_index.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import {
  facingConnectFeed,
  facingFlownLineCount,
  facingFlownRasterLength,
  facingRasterEnds,
} from "./toolplan.ts";

type Tuple = number[];

function gon(n: number, rx = 40, ry = 20, cx = 40, cy = 20): Tuple[] {
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts.map((p, i) => {
    const q = pts[(i + 1) % n]!;
    return [0, p[0], p[1], q[0], q[1]];
  });
}
function rect(w = 80, h = 40): Tuple[] {
  return [
    [0, 0, 0, w, 0],
    [0, w, 0, w, h],
    [0, w, h, 0, h],
    [0, 0, h, 0, 0],
  ];
}
function comb(teeth = 25): Tuple[] {
  const pts: [number, number][] = [
    [0, 0],
    [100, 0],
    [100, 10],
  ];
  const tw = 100 / teeth;
  for (let i = teeth - 1; i >= 0; i--) {
    const x1 = i * tw + tw * 0.75;
    const x0 = i * tw + tw * 0.25;
    pts.push([x1, 10], [x1, 40], [x0, 40], [x0, 10]);
  }
  pts.push([0, 10]);
  return pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return [0, p[0], p[1], q[0], q[1]];
  });
}
function arcs(n = 180, r = 40, ccw = true): Tuple[] {
  const out: Tuple[] = [];
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2;
    const a1 = ((i + 1) / n) * Math.PI * 2;
    out.push(ccw ? [1, r, r, r, a0, a1, 1] : [1, r, r, r, -a0, -a1, 0]);
  }
  return out;
}
function run(outlines: Tuple[][], toolR = 3.175, stepover = 2.54) {
  const est = { facing_outlines_mm: outlines } as never;
  return {
    len: facingFlownRasterLength(est, toolR, stepover),
    lines: facingFlownLineCount(est, toolR, stepover),
    ends: facingRasterEnds(est, toolR, stepover),
    connect: facingConnectFeed(est, toolR, stepover),
  };
}

describe("facingreplicationgridindex pins (base values)", () => {
  test("dense outlines", () => {
    expect(run([gon(200)])).toEqual({
      len: 765.552734375,
      lines: 15,
      ends: { first: [38.775390625, 3.175], last: [41.224609375, 36.825] },
      connect: { passes: 0, connectLen: 0 },
    });
    expect(run([gon(500)]).len).toBe(765.6279296875);
    expect(run([gon(500)]).lines).toBe(15);
    expect(run([arcs(180)])).toEqual({
      len: 1682.7099609375,
      lines: 31,
      ends: { first: [39.14208984375, 3.175], last: [40.85791015625, 76.825] },
      connect: { passes: 0, connectLen: 0 },
    });
    expect(run([arcs(180, 40, false)]).len).toBe(1682.7099609375);
    expect(run([comb(25)])).toEqual({
      len: 281.009765625,
      lines: 3,
      ends: { first: [3.1650390625, 3.175], last: [96.8349609375, 6.825] },
      connect: { passes: 0, connectLen: 0 },
    });
    expect(run([gon(500, 7, 7, 7, 7)]).len).toBe(19.6513671875);
    expect(run([gon(500, 7, 7, 7, 7)]).lines).toBe(5);
    // Multi-outline: per-outer sums, ends span both.
    expect(run([gon(200), gon(200, 40, 20, 140, 20)])).toEqual({
      len: 1531.10546875,
      lines: 30,
      ends: { first: [38.775390625, 3.175], last: [141.224609375, 36.825] },
      connect: { passes: 0, connectLen: 0 },
    });
  }, 60000);

  test("clean small / empty (verbatim fallback forms)", () => {
    expect(run([rect()])).toEqual({
      len: 1105.048828125,
      lines: 15,
      ends: { first: [3.1650390625, 3.175], last: [76.8349609375, 36.825] },
      connect: { passes: 0, connectLen: 0 },
    });
    expect(run([gon(8)]).len).toBe(669.388671875);
    expect(run([gon(65)]).len).toBe(761.68212890625);
    // facingpolypins: empty outline contributes zero
    // counts, never nulls replication.
    expect(run([[]])).toEqual({
      len: 0,
      lines: 0,
      ends: null,
      connect: { passes: 0, connectLen: 0 },
    });
    expect(run([[[1, 40, 40, 40, 0, Math.PI * 2, 1]]]).len).toBe(
      1682.7099609375,
    );
  });

  test("hostile outlines price the absent form; tiny tool stands", () => {
    const nanSeg: Tuple[] = [
      [0, 0, 0, NaN, 0],
      [0, 80, 0, 80, 40],
      [0, 80, 40, 0, 40],
      [0, 0, 40, 0, 0],
    ];
    expect(run([nanSeg]).len).toBeNull();
    expect(run([[[1, 40, 40, -40, 0, Math.PI * 2, 1]]]).len).toBeNull();
    const hugeSeg: Tuple[] = [
      [0, 0, 0, 1e9, 0],
      [0, 80, 0, 80, 40],
      [0, 80, 40, 0, 40],
      [0, 0, 40, 0, 0],
    ];
    expect(run([hugeSeg]).len).toBeNull();
    // Double-wound outline: parity even, no runs.
    expect(run([[...gon(200), ...gon(200)]])).toEqual({
      len: 0,
      lines: 0,
      ends: null,
      connect: { passes: 0, connectLen: 0 },
    });
    // Tiny tool/stepover: dense grid, connect passes stand.
    const tiny = run([gon(200)], 0.1, 0.16);
    expect(tiny.len).toBe(15602.9755859375);
    expect(tiny.lines).toBe(251);
    expect(run([gon(200)], 0.005, 2.54).connect).toEqual({
      passes: 17,
      connectLen: 140.71895279228698,
    });
    expect(run([gon(200)], 0, 2.54).len).toBe(979.0986328125);
  }, 60000);

  test("cross-shift: translated / reversed / scaled / repeat / unmutated", () => {
    const shifted = run([gon(200, 40, 20, 100040, 100020)]);
    expect(shifted.len).toBe(765.552734375);
    expect(shifted.ends).toEqual({
      first: [100038.775390625, 100003.175],
      last: [100041.224609375, 100036.825],
    });
    const reversed = [...gon(200)]
      .reverse()
      .map((s) => [0, s[3]!, s[4]!, s[1]!, s[2]!]);
    expect(run([reversed]).len).toBe(765.552734375);
    expect(run([gon(200, 80, 40, 80, 40)], 6.35, 5.08).len).toBe(
      1525.7529296875,
    );
    const outline = gon(500);
    const before = JSON.stringify(outline);
    const a = run([outline]);
    const b = run([outline]);
    expect(b).toEqual(a);
    expect(JSON.stringify(outline)).toBe(before);
  }, 60000);

  test("source pin: keep() halves are indexed at this site", () => {
    const src = readFileSync(
      new URL("./toolplan.ts", import.meta.url),
      "utf8",
    );
    expect(src.includes("facingReplicationDistIndex")).toBe(true);
    expect(src.includes("facingReplicationInsideIndex")).toBe(true);
  });
});
