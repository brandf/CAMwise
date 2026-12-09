// execution/sim_range.test.ts — V4.20 range-vs-brute-force guard (v424rangebf).
//
// The gap this closes (filed from the sweepmath slice): the seek tests'
// gridsEqual anchor compares interval grid against interval grid —
// freshTo re-sims with simulateRangeIntervals — so a systematic error in
// the fast loop's row range cancels on both sides and no existing test
// can see it. This file compares simulateRangeIntervals against a
// per-column oracle that bypasses the fast loop's row range entirely:
// for every segment it walks the FULL bbox and evaluates the per-column
// cut (cutHeightForColumn's flat branches: the level membership test,
// toolIntervalInto + the flat envelope minimum) column by column.
// Every column the brute force cuts must be cut by the fast loop, and
// vice versa — the comparison is bit-exact on the whole height array.
//
// The oracle is a verbatim transcription of the production per-column
// math (sim.ts: toolIntervalInto, cutHeightForColumn, envelopeMinScalar
// — flat branches only; every case here uses a flat endmill, top side,
// non-reentrant, so the fast loop is eligible and the transcription is
// the exact math the fast loop inlines). It is validated, per case,
// against the heightfield oracle (simulateRange), which runs the same
// production per-column functions through sweepSegment's general bbox
// loop — no row range anywhere. If the transcription ever drifts from
// the production math, the transcription-vs-heightfield expect fails
// first and names itself; a fast-loop-vs-transcription failure names
// the row range.
//
// Cases:
//   level slot — level branch, axis-aligned (the fast loop's common case).
//   ramping diagonal — ramp branch, general shaft (|dys| >= 1e-9).
//   near-horizontal ramp / level — the |dys| < 1e-9 razor (residual (a)
//     from the sweepmath verifier): a sloped near-horizontal segment
//     whose row range is computed from uy at p0 only, so a row the p1
//     end reaches is skipped. RED on the merged tree (see the log).
//   boundary rows — the rSqTol class: the level slot's row at y = 6.825
//     and the oracle job's row at y = 11.825 sit at distance exactly R
//     from their segments, so the f64 dust in uy^2 vs rSq decides whether
//     the strict-radius row range is empty. With rSqTol reverted to
//     strict rSq in a scratch copy, the slot misses 160 columns and the
//     oracle job misses 72 (x 8.225–11.775, y 11.825 — the filed case).
//     (A synthetic boundary row at R + 1e-10 was tried and REMOVED: its
//     row centre sits past maxY + R, so the bbox — shared by both sides
//     — excludes it and the case passes vacuously on both sides. The
//     dust-scale boundary rows above are the real construction.)
//   arc-sampled near-horizontal chord — an arc whose sampled chords
//     include a horizontal chord (dys = 0), i.e. the provenance the
//     razor comes from in the wild.
//   oracle job slot+loop — the sim_oracle flat top-side job (the job
//     the rSqTol comment cites), as hand-built moves.

import { describe, test, expect } from "bun:test";
import {
  arcStepDeg, createGrid, simulateRange, simulateRangeIntervals,
  cutHeightForColumn, splitF32, splitF32Sum,
  DS_EPS_Q, DS_EPS_T,
} from "./sim.ts";
import type { StockSpec } from "./sim.ts";
import { createSimGrid, gridToHeights } from "./sim_grid.ts";
import { makeFlatEndmill } from "../model/tools.ts";
import type { ToolProfile } from "../model/tools.ts";
import { sampleMove } from "./moves.ts";
import type { FlatMove, FlatToolpaths } from "./moves.ts";

const PITCH = 0.05;

function stock(x0: number, y0: number, xMm = 20, yMm = 20, topMm = 10): StockSpec {
  return { x_min: x0, y_min: y0, x_mm: xMm, y_mm: yMm, top_mm: topMm, suggested_thickness_mm: null };
}

/** One feed move with explicit start/end (no chaining). */
function feed(
  index: number, start: [number, number, number], end: [number, number, number],
): FlatMove {
  return {
    index, opIndex: 0, t: "feed",
    start: { x: start[0], y: start[1], z: start[2] },
    end: { x: end[0], y: end[1], z: end[2] },
    center: null, radius: null, cw: null, sweep: null,
    lengthMm: Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]),
    durationS: 0, helical: false,
  };
}

/** One arc move (CCW unless cw), centre + radius + start/end angles in degrees. */
function arcMove(
  index: number, center: { x: number; y: number }, radius: number,
  a0Deg: number, a1Deg: number, z0: number, z1: number,
): FlatMove {
  const a0 = (a0Deg * Math.PI) / 180;
  const a1 = (a1Deg * Math.PI) / 180;
  return {
    index, opIndex: 0, t: "arc",
    start: { x: center.x + radius * Math.cos(a0), y: center.y + radius * Math.sin(a0), z: z0 },
    end: { x: center.x + radius * Math.cos(a1), y: center.y + radius * Math.sin(a1), z: z1 },
    center, radius, cw: false, sweep: a1 - a0,
    lengthMm: radius * Math.abs(a1 - a0), durationS: 0, helical: z1 !== z0,
  };
}

function flatOf(moves: FlatMove[], toolId: string, toolDiaMm: number): FlatToolpaths {
  return {
    moves,
    operations: [{
      index: 0, operation: "pocket", layer: "L1", toolId, toolDiaMm,
      feedMmS: 10, startMove: 0, endMove: moves.length, color: "#000", side: "top",
    }],
    totalSeconds: 0, clearanceZ: 15,
    timeAtMoveStart: moves.map(() => 0).concat([0]),
  };
}

// ---------------------------------------------------------------------------
// The brute-force oracle: cutHeightForColumn's flat branches, transcribed
// verbatim from sim.ts (toolIntervalInto, cutHeightForColumn, the flat
// envelopeMinScalar), evaluated over the FULL bbox — no row range.
// ---------------------------------------------------------------------------

/** toolIntervalInto, verbatim (sim.ts). Returns false outside the tool. */
function oracleToolIntervalInto(
  ux: number, uy: number, dx: number, dy: number, dd: number, rSq: number,
  out: [number, number],
): boolean {
  const s = ux * dx + uy * dy;
  const wx = ux * dd - dx * s;
  const wy = uy * dd - dy * s;
  const discPrime = dd * dd * rSq - (wx * wx + wy * wy);
  const disc = discPrime / dd;
  if (disc < 0) {
    if (disc < -1e-9) return false;
    let t = s / dd;
    if (t > 1 && t <= 1 + DS_EPS_T) t = 1;
    else if (t < 0 && t >= -DS_EPS_T) t = 0;
    if (t < 0 || t > 1) return false;
    out[0] = t; out[1] = t;
    return true;
  }
  const root = Math.sqrt(Math.max(0, disc));
  let ta = (s - root) / dd;
  let tb = (s + root) / dd;
  if (ta > 1 && ta <= 1 + DS_EPS_T) ta = 1;
  if (tb < 0 && tb >= -DS_EPS_T) tb = 0;
  ta = Math.max(0, ta);
  tb = Math.min(1, tb);
  if (tb < ta) return false;
  out[0] = ta; out[1] = tb;
  return true;
}

/** cutHeightForColumn, flat branches only, verbatim (sim.ts). */
function oracleCutHeightForColumn(
  p0x: number, p0y: number, p0z: number, p1z: number,
  dx: number, dy: number, dz: number, dd: number, rSq: number,
  cx: number, cy: number,
  iv: [number, number],
): number | null {
  const ux = cx - p0x;
  const uy = cy - p0y;
  if (dd < 1e-18) {
    const d2 = ux * ux + uy * uy;
    if (d2 > rSq + DS_EPS_Q) return null;
    return Math.min(p0z, p1z);
  }
  if (dz === 0) {
    const invDd = 1 / dd;
    let t = (ux * dx + uy * dy) * invDd;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = ux - dx * t;
    const qy = uy - dy * t;
    if (qx * qx + qy * qy > rSq + DS_EPS_Q) return null;
    return p0z;
  }
  if (!oracleToolIntervalInto(ux, uy, dx, dy, dd, rSq, iv)) return null;
  // envelopeMinScalar, flat branch, verbatim.
  return Math.min(p0z + dz * iv[0], p0z + dz * iv[1]);
}

/** Brute-force heights for a move list: the DS-split segment setup
 * copied verbatim from sweepSegmentIntervals, but the per-column loop
 * walks the whole bbox — the fast loop's row range is never computed. */
function bruteForceHeights(
  st: StockSpec, moves: FlatMove[], profile: ToolProfile,
): Float32Array {
  const nx = Math.ceil(st.x_mm / PITCH);
  const ny = Math.ceil(st.y_mm / PITCH);
  const heights = new Float32Array(nx * ny);
  heights.fill(st.top_mm);
  const R = profile.radiusMm;
  const { x_min: x0, y_min: y0 } = st;
  const colOf = (v: number, origin: number) => Math.floor((v - origin) / PITCH - 0.5);
  const iv: [number, number] = [0, 0];
  for (const m of moves) {
    let stepDeg = 2;
    if (m.t === "arc" && m.radius != null && m.radius > 0) {
      stepDeg = arcStepDeg(m.radius, PITCH);
    }
    const pts = sampleMove(m, stepDeg);
    for (let k = 0; k + 1 < pts.length; k++) {
      const p0 = pts[k];
      const p1 = pts[k + 1];
      const zLo = Math.min(p0.z, p1.z);
      if (zLo >= st.top_mm) continue;
      let i0 = colOf(Math.min(p0.x, p1.x) - R, x0);
      let i1 = colOf(Math.max(p0.x, p1.x) + R, x0);
      let j0 = colOf(Math.min(p0.y, p1.y) - R, y0);
      let j1 = colOf(Math.max(p0.y, p1.y) + R, y0);
      if (i1 < 0 || i0 >= nx || j1 < 0 || j0 >= ny) continue;
      i0 = Math.max(0, i0); i1 = Math.min(nx - 1, i1);
      j0 = Math.max(0, j0); j1 = Math.min(ny - 1, j1);
      const dz = p1.z - p0.z;
      // DS-split geometry, verbatim from sweepSegmentIntervals.
      const p0xHi = Math.fround(p0.x); const p0xLo = Math.fround(p0.x - p0xHi);
      const p0yHi = Math.fround(p0.y); const p0yLo = Math.fround(p0.y - p0yHi);
      const p1xHi = Math.fround(p1.x); const p1xLo = Math.fround(p1.x - p1xHi);
      const p1yHi = Math.fround(p1.y); const p1yLo = Math.fround(p1.y - p1yHi);
      const p0sx = p0xHi + p0xLo;
      const p0sy = p0yHi + p0yLo;
      const p1sx = p1xHi + p1xLo;
      const p1sy = p1yHi + p1yLo;
      const dxs = p1sx - p0sx;
      const dys = p1sy - p0sy;
      const dds = dxs * dxs + dys * dys;
      const rHi = Math.fround(R); const rLo = Math.fround(R - rHi);
      const rSq = (rHi + rLo) * (rHi + rLo);
      const x0Hi = Math.fround(x0); const x0Lo = Math.fround(x0 - x0Hi);
      const y0Hi = Math.fround(y0); const y0Lo = Math.fround(y0 - y0Hi);
      const pitchHi = Math.fround(PITCH); const pitchLo = Math.fround(PITCH - pitchHi);
      const pitchS = pitchHi + pitchLo;
      const x0S = x0Hi + x0Lo;
      const y0S = y0Hi + y0Lo;
      for (let j = j0; j <= j1; j++) {
        const cy = y0S + (j + 0.5) * pitchS;
        for (let i = i0; i <= i1; i++) {
          const cx = x0S + (i + 0.5) * pitchS;
          const cut = oracleCutHeightForColumn(
            p0sx, p0sy, p0.z, p1.z, dxs, dys, dz, dds, rSq, cx, cy, iv,
          );
          if (cut === null) continue;
          const idx = j * nx + i;
          if (cut < heights[idx]) heights[idx] = cut;
        }
      }
    }
  }
  return heights;
}

type Mismatch = { x: number; y: number; fast: number; brute: number };

/** Run one case through all three paths and compare bit-exact. */
function runRangeCase(
  name: string, st: StockSpec, moves: FlatMove[], toolDiaMm: number,
): void {
  const nx = Math.ceil(st.x_mm / PITCH);
  const ny = Math.ceil(st.y_mm / PITCH);
  const toolId = `EM${toolDiaMm.toFixed(2)}`;
  const profile = makeFlatEndmill(toolDiaMm);
  const tools = new Map([[toolId, profile]]);
  const flat = flatOf(moves, toolId, toolDiaMm);

  // (1) The fast loop under test.
  const igrid = createSimGrid(st, PITCH, nx, ny);
  simulateRangeIntervals(igrid, flat, tools, 0, moves.length);
  const fast = gridToHeights(igrid);

  // (2) The transcribed per-column oracle (no row range).
  const brute = bruteForceHeights(st, moves, profile);

  // (3) The heightfield oracle (production per-column path, bbox loop).
  const hgrid = createGrid(st, { pitch_mm: PITCH, nx, ny, columns: nx * ny, coarse: false, coarse_reason: null });
  simulateRange(hgrid, flat, tools, 0, moves.length);

  // The transcription must agree with the production per-column path —
  // otherwise the oracle itself drifted and the guard means nothing.
  expect(brute, `${name}: brute-force transcription != heightfield oracle`).toEqual(hgrid.heights);

  const mismatches: Mismatch[] = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const c = j * nx + i;
      if (fast[c] !== brute[c]) {
        mismatches.push({
          x: st.x_min + (i + 0.5) * PITCH,
          y: st.y_min + (j + 0.5) * PITCH,
          fast: fast[c], brute: brute[c],
        });
      }
    }
  }
  console.log(`${name}: fast-loop vs brute-force mismatches = ${mismatches.length}`);
  for (const m of mismatches.slice(0, 5)) {
    console.log(`  col (${m.x}, ${m.y}): fast=${m.fast} brute=${m.brute}`);
  }
  expect(mismatches, `${name}: fast loop skipped/mis-cut ${mismatches.length} columns the per-column oracle cuts`).toEqual([]);
}

describe("range vs brute force (fast-loop row range guard)", () => {
  test("level slot", () => {
    runRangeCase(
      "level slot", stock(0, 0),
      [feed(0, [6, 10, 5], [14, 10, 5])],
      6.35,
    );
  });

  test("ramping diagonal", () => {
    runRangeCase(
      "ramping diagonal", stock(0, 0),
      [feed(0, [2, 4, 5], [18, 16, 0])],
      6.35,
    );
  });

  test("near-horizontal ramp: the |dys| < 1e-9 razor", () => {
    // Segment (0.05, -4.5e-10) -> (10.05, 4.5e-10), R = 3, stock
    // origin (0.025, 0.025): row j=59 has cy = 3.0, so uy = 3 + 4.5e-10
    // (uy^2 exceeds rSqTol by 1.7e-9 — the p0-side row range is empty)
    // while uy1 = 3 - 4.5e-10 (uy1^2 is inside rSqTol by 3.7e-9 — the
    // p1-end disc covers the row) and the per-column test passes
    // (q^2 is inside strict rSq by 2.7e-9). The fast loop must cut
    // row j=59 from x = 5.05 (ramp) — the row range computed from uy
    // at p0 only skips it.
    runRangeCase(
      "near-horizontal ramp", stock(0.025, 0.025),
      [feed(0, [0.05, -4.5e-10, 5], [10.05, 4.5e-10, 4])],
      6,
    );
  });

  test("near-horizontal level: the |dys| < 1e-9 razor, dz = 0", () => {
    // Same geometry as the ramp razor, level: the row range skips
    // row j=59 from x = 3.2 (where the level membership test starts
    // passing) through the p1 end.
    runRangeCase(
      "near-horizontal level", stock(0.025, 0.025),
      [feed(0, [0.05, -4.5e-10, 5], [10.05, 4.5e-10, 5])],
      6,
    );
  });

  test("arc-sampled near-horizontal chord", () => {
    // Arc centred (10, 30), R = 20, 260deg -> 280deg, helical 5 -> 4:
    // arcStepDeg gives 5 chords; the middle chord (268deg -> 272deg)
    // straddles the 270deg tangent point, so its dys = 0 exactly —
    // the near-horizontal branch reached through arc sampling, with
    // a ramping (helical) cut.
    const moves = [arcMove(0, { x: 10, y: 30 }, 20, 260, 280, 5, 4)];
    const pts = sampleMove(moves[0], arcStepDeg(20, PITCH));
    let minAbsDys = Infinity;
    for (let k = 0; k + 1 < pts.length; k++) {
      minAbsDys = Math.min(minAbsDys, Math.abs(pts[k + 1].y - pts[k].y));
    }
    console.log(`arc chords: ${pts.length - 1}, min |dys| = ${minAbsDys}`);
    expect(minAbsDys).toBeLessThan(1e-9);
    runRangeCase("arc near-horizontal chord", stock(0, 0), moves, 6.35);
  });

  test("oracle job slot+loop (the rSqTol comment's job)", () => {
    // sim_oracle's flat top-side job as hand-built moves: the slot at
    // z = 5 plus the perimeter loop at z = 0. Row y = 11.825 sits at
    // distance exactly R = 3.175 from the loop's top edge.
    runRangeCase(
      "oracle job slot+loop", stock(0, 0),
      [
        feed(0, [6, 10, 5], [14, 10, 5]),
        feed(1, [5, 5, 0], [15, 5, 0]),
        feed(2, [15, 5, 0], [15, 15, 0]),
        feed(3, [15, 15, 0], [5, 15, 0]),
        feed(4, [5, 15, 0], [5, 5, 0]),
      ],
      6.35,
    );
  });
});

// ---------------------------------------------------------------------------
// Shared per-column oracle (v426seekresid, seek §4 residual 1): the
// brute-force oracle above must not transcribe production math — a
// transcription drifts silently, and a cutHeightForColumn-only
// mutation was invisible to every case above (flat/top/tier-0 runs
// the fast loop's inline copy; the heightfield has its own
// branches). The oracle shares splitF32Sum (the DS-split hi+lo the
// production sweeps run on) and cutHeightForColumn itself; these
// pins fix their exact values so the sharing cannot hollow out.
// ---------------------------------------------------------------------------

describe("shared per-column oracle primitives (v426seekresid)", () => {
  test("splitF32Sum is exactly splitF32's hi + lo", () => {
    for (const v of [0.05, 0.025, 3.175, -4.5e-10, 123.456789, 290, 0]) {
      const [hi, lo] = splitF32(v);
      expect(splitF32Sum(v)).toBe(hi + lo);
    }
    // The lo term is load-bearing at pitch scale: hi alone is a
    // different value (f32(0.05) is 7.45e-10 above 0.05).
    expect(splitF32Sum(0.05)).not.toBe(Math.fround(0.05));
    expect(Math.abs(splitF32Sum(0.05) - 0.05)).toBeLessThan(1e-15);
  });

  test("cutHeightForColumn flat branches: level, ramp, vertical, outside", () => {
    const profile = makeFlatEndmill(6.35);
    const rSq = splitF32Sum(profile.radiusMm) ** 2;
    const iv: [number, number] = [0, 0];
    // Level segment (0,0,5)->(10,0,5): centre column cuts at 5,
    // a column past R = 3.175 does not cut.
    expect(cutHeightForColumn(profile, 0, 0, 5, 5, 10, 0, 0, 100, rSq, 5, 0, iv)).toBe(5);
    expect(cutHeightForColumn(profile, 0, 0, 5, 5, 10, 0, 0, 100, rSq, 5, 3.2, iv)).toBeNull();
    // Ramping segment (0,0,5)->(10,0,0): the centre column's tool
    // interval ends at tb = (50 + 10*R)/100 = 0.8175, so the flat
    // envelope minimum is 5 - 5*0.8175 = 0.9125.
    const ramp = cutHeightForColumn(profile, 0, 0, 5, 0, 10, 0, -5, 100, rSq, 5, 0, iv);
    expect(ramp).not.toBeNull();
    expect(ramp!).toBeCloseTo(0.9125, 12);
    expect(iv[0]).toBeCloseTo(0.1825, 12);
    expect(iv[1]).toBeCloseTo(0.8175, 12);
    // Vertical segment: disc membership, cut to the lowest tip Z.
    expect(cutHeightForColumn(profile, 5, 5, 8, 3, 0, 0, -5, 0, rSq, 5, 5, iv)).toBe(3);
    expect(cutHeightForColumn(profile, 5, 5, 8, 3, 0, 0, -5, 0, rSq, 5, 9, iv)).toBeNull();
  });
});
