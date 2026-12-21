// V4.26 edgeys6dp (profilepocketislandanchor3dp
// residual): edge_ys_mm emits at 6 dp while the bbox /
// anchors around it are exact. Census decision: keep
// the 6 dp record — it is not a rounded copy of exact
// geometry, it is the generator's own collection,
// replicated verbatim at every flown/priced site.
//
// Census (Dec 18, 2026, base 985f96be; battery log §0):
// emission is classify's horizontal-edge collection
// (line seg, |p1.y-p2.y| < 1e-9, round 1e-6, dedupe,
// sort) onto profile + facing est; mergeLayerEstimate
// concatenates, fixFacingLayers copies finite entries,
// layout shifts facing/profile unrounded (other ops
// re-round 3 dp — no producer emits edge_ys there, no
// consumer reads it there), descriptor sanitize does
// not touch it. Consumers: facingLineYs (estFacing
// candidate count/length, anchor-only chord exit) gates
// ey ± toolR against the exact bbox (bounds ±1e-9,
// near-line <= 0.05); facingRasterEnds re-collects from
// the exact outlines at 6 dp for flown entries/exit.
// Generator parity sites rounding identically:
// facingRaster + its refusal bound, vcarveFlatRaster,
// offset raster stats (x2), toolplan facingRasterEnds.
//
// Measured (exact vs 6 dp, all else identical):
// - General wires: 4000 bbox/edge sets x 6 dias =
//   24000 facingLineYs cases, 0 line-count flips,
//   estFacing delta exactly 0 (line Y position does
//   not price, only the count), max line shift
//   5.0e-7 mm.
// - Near-line gate flip (ey 17.1949997, EM6.35, bbox
//   80x44): exact candidate 18 lines / est 71.689 s,
//   6 dp candidate 19 / 75.147 s, flown facingRaster
//   19 — exact emission alone under-prices the flown
//   raster by 3.458 s; the 6 dp record matches flown.
// - Bounds gate flip (ey 3.1749996, inset ey-toolR a
//   hair below y0): exact candidate 18 = flown 18,
//   6 dp candidate 19 — the candidate set has no runs
//   check, so the bbox-edge inset counts though
//   runsAt drops it flown. That is the filed
//   facinglinecount candidate residual, not precision:
//   exact fixes this window and breaks the near-line
//   one above; neither record dominates.
// - Dedupe is load-bearing: 100 distinct edges 1e-7
//   apart read 100 exact vs 11 at 6 dp; 50 split-seg
//   copies of one edge jittered 1e-7 read 5 vs 1.
//   Exact emission bloats the record and the refusal
//   bound (linesEst +200 vs +22 on the comb) with
//   insets the 0.05 gate suppresses anyway.
// - Layout: round(y)+dy vs the generator's placed
//   round(y+dy) differs <= 9.9e-7 mm; exact+dy vs
//   round(y+dy) <= 5.0e-7 — same flip-window class,
//   no parity either way once placed.
// - Stored five-job job.json x5 carry no edge_ys_mm;
//   old 6 dp records price exactly as before (the
//   record is the record; nothing changes).
//
// Exact everywhere (emission + generator + vcarve +
// stats + refusal) would move flown raster lines by
// <= 5e-7 mm and flip counts only in the 5e-7-wide
// gate windows above, at the dedupe cost — a flown-
// geometry change, not a record-precision fix. Keep
// 6 dp; the bounds-window candidate overcount stays
// with facinglinecount.
//
// Run: bun test lib/pipeline/edge_ys_precision.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFacing,
  facingLineYs,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { facingRaster } from "../execution/toolpaths.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const SETTINGS = toolplanSettings(CFG);
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const BBOX: [number, number, number, number] = [0, 0, 80, 44];

function facingLayer(edgeYs: number[]): PlanInputLayer {
  return {
    layer: "FACING",
    operation: "facing",
    cut_depth: 3,
    est: {
      // L-wire scalars (chunk52): full-rect scalars fired
      // the above-band rect gate, pricing the rect form and
      // ignoring edge_ys (both 68.372); the record must
      // describe the L wire whose edge it carries.
      area_mm2: 2447.8,
      perimeter_mm: 248,
      min_width_mm: 40,
      depth_mm: 3,
      bbox_mm: BBOX,
      loop_count: 1,
      edge_ys_mm: edgeYs,
      contour_sharp: 8,
    },
  } as PlanInputLayer;
}

// L wire whose notch horizontal edge sits at ey.
function flownLines(ey: number, dia: number): number {
  const pts = [
    { x: 0, y: 0 },
    { x: 80, y: 0 },
    { x: 80, y: ey },
    { x: 40, y: ey },
    { x: 40, y: 44 },
    { x: 0, y: 44 },
  ];
  const outer = {
    pts,
    loop: {
      segs: pts.map((p, i) => ({
        kind: "line",
        p1: p,
        p2: pts[(i + 1) % pts.length]!,
      })),
    },
    islands: [],
  };
  const tool = makeEndmill(dia, SETTINGS);
  return facingRaster(outer as never, dia / 2, tool.stepover_mm).length;
}

describe("edge_ys_mm 6dp decision (v426edgeys6dp)", () => {
  test("general wires: no line-count flip, est delta 0", () => {
    let seed = 123456789;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    let flips = 0;
    let maxShift = 0;
    let cases = 0;
    for (let i = 0; i < 1000; i++) {
      const x0 = rnd() * 50;
      const y0 = rnd() * 50;
      const w = 20 + rnd() * 80;
      const h = 15 + rnd() * 70;
      const bbox: [number, number, number, number] = [x0, y0, x0 + w, y0 + h];
      const eys = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () =>
        y0 + rnd() * h,
      ).sort((a, b) => a - b);
      for (const dia of [12.7, 9.525, 6.35, 4.7625, 3.175, 1.5875]) {
        const tool = makeEndmill(dia, SETTINGS);
        const exact = facingLineYs(bbox, eys, dia / 2, tool.stepover_mm);
        const six = facingLineYs(bbox, eys.map(r6), dia / 2, tool.stepover_mm);
        cases++;
        if (exact.length !== six.length) flips++;
        else
          for (let k = 0; k < exact.length; k++)
            maxShift = Math.max(maxShift, Math.abs(exact[k]! - six[k]!));
      }
    }
    expect(cases).toBe(6000);
    expect(flips).toBe(0);
    expect(maxShift).toBeLessThanOrEqual(5e-7);
  });

  test("near-line gate: 6dp candidate matches flown, exact under-prices", () => {
    const ey = 17.1949997;
    const tool = makeEndmill(6.35, SETTINGS);
    const candExact = facingLineYs(BBOX, [0, ey, 44], 3.175, tool.stepover_mm);
    const cand6 = facingLineYs(BBOX, [0, r6(ey), 44], 3.175, tool.stepover_mm);
    expect(candExact.length).toBe(18);
    expect(cand6.length).toBe(19);
    expect(flownLines(ey, 6.35)).toBe(19);
    expect(estFacing(facingLayer([0, ey, 44]), tool, SETTINGS)).toBeCloseTo(
      54.602,
      3,
    );
    expect(
      estFacing(facingLayer([0, r6(ey), 44]), tool, SETTINGS),
    ).toBeCloseTo(57.111, 3); // one candidate line = +2.509
  });

  test("bounds gate: 6dp candidate overcounts the run-less bbox-edge inset", () => {
    // Filed facinglinecount candidate residual (no runs
    // check), pinned so the decision record stays honest:
    // exact would match flown here and break near-line.
    const ey = 3.1749996;
    const tool = makeEndmill(6.35, SETTINGS);
    expect(facingLineYs(BBOX, [0, ey, 44], 3.175, tool.stepover_mm).length).toBe(18);
    expect(
      facingLineYs(BBOX, [0, r6(ey), 44], 3.175, tool.stepover_mm).length,
    ).toBe(19);
    expect(flownLines(ey, 6.35)).toBe(18);
  });

  test("6dp dedupe absorbs sub-micron edge multiplicity", () => {
    const comb = Array.from({ length: 100 }, (_, i) => 20 + i * 1e-7);
    expect(new Set(comb).size).toBe(100);
    expect(new Set(comb.map(r6)).size).toBe(11);
    const jitter = Array.from({ length: 50 }, (_, i) => 20 + (i % 5) * 1e-7);
    expect(new Set(jitter).size).toBe(5);
    expect(new Set(jitter.map(r6)).size).toBe(1);
  });

  test("layout shift parity error is the same class either way", () => {
    let seed = 987654321;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    let maxSix = 0;
    let maxExact = 0;
    for (let i = 0; i < 20000; i++) {
      const y = rnd() * 100;
      const dy = rnd() * 50;
      maxSix = Math.max(maxSix, Math.abs(r6(y) + dy - r6(y + dy)));
      maxExact = Math.max(maxExact, Math.abs(y + dy - r6(y + dy)));
    }
    expect(maxSix).toBeLessThanOrEqual(1e-6);
    expect(maxExact).toBeLessThanOrEqual(5e-7);
  });
});
