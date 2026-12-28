#!/usr/bin/env bun
// execution/sim.ts — re-homed from ts/sim.ts in V4.10, no logic change.
// This copy carries the B16 bottom-alignment rule (stockTopMm is the BOARD top, not the part top).
// V3.4 cut-simulation engine — dexel stock + CPU backend
// (V3_SCOPE.md §5.2, §5.4).
//
// Stock model: a 2D grid of vertical columns (dexels); each column
// stores its current top height in one Float32Array. A move lowers
// every column under the tool footprint to the tool envelope's height
// at that column. Dexel is the scoped call over voxel: voxel at
// 0.05 mm pitch on the container sheet is 1.08B cells dense, dexel is
// 5.4M columns / 21.6 MB — and the dexel's one blind spot,
// overhangs, cannot occur in a 2.5D prismatic job (the classifier
// only emits vertical walls; there are no undercuts for a dexel to
// miss).
//
// Sweep (the hot loop): each move is a segment (arcs are sampled
// from the true circle at a sagitta-bounded step — the chord error
// stays under pitch/4, inside the verification tolerance).
// For each column under the segment, the cut height is the minimum
// over the segment of z(t) + h(d(t)) — tool tip Z plus the profile
// envelope at the column's distance from the tool axis. That
// function is convex in t (h is convex non-decreasing in d, d is
// convex in t, z is linear), so:
//   - flat endmill (h = 0): the minimum is at one end of the
//     t-interval where the column is under the tool — exact, one
//     quadratic solve per column, no sampling;
//   - profiled tools (ball-nose, V-bit, bull-nose): ternary search
//     on the same interval — exact enough (16 iterations) and only
//     paid for tools that need it (all V3.1 jobs are flat).
// No per-sample disc stamping: a long straight move costs one pass
// over its footprint bbox, not (length / step) disc stamps.
//
// Rapids are simulated like any other move: a rapid at clearance is
// above the stock top, so its envelope never reaches a column and it
// cuts nothing (the segment is skipped outright when its lowest tip
// Z is at or above the stock top). A rapid that WOULD cross stock is
// therefore simulated as the gouge it is — the verifier catches it.
//
// The engine is a pure function of the job's toolpaths: same job +
// same config snapshot -> same dexel grid (deterministic). It runs
// in Bun (headless verifier), in the browser (the 3D view), and in
// tests — no I/O, no DOM, no Node/Bun APIs here. The browser runs it
// operation by operation (simulateRange) so the UI stays responsive;
// the headless path runs it in one call.
//
// Adaptive pitch (scope §5.2): pitch starts at 0.05 mm and doubles
// until the column count is under ~25M (~100 MB). The pitch actually
// used is recorded in job.json as sim.pitch_mm, so a coarse sim is
// never mistaken for a fine one. The floor rule: pitch never coarser
// than smallest-tool-diameter / 10 on jobs where the tool fits that
// budget; on jobs where it does not (Kookabus: 0.05 mm would need
// 28.2M columns), the sim says so (pitch_coarse + a reason).

import { flattenToolpaths, iterateFlatMoves, sampleMove } from "./moves.ts";
import type { FlatMove, FlatToolpaths } from "./moves.ts";
import { throwIfCancelled, toolTableFromPlan } from "../model/index.ts";
import type { ToolProfile, PlanToolIn } from "../model/index.ts";
import { stockTopMm as sharedStockTopMm } from "./stock_top.ts";

export const BASE_PITCH_MM = 0.05;
export const MAX_COLUMNS = 25_000_000;
/** Verification tolerance is stated by the verifier (pitch + eps);
 * the engine itself carries no tolerance. */

// ---------------------------------------------------------------- stock

export type StockSpec = {
  x_min: number;
  y_min: number;
  /** Sheet size in mm (job coordinates; origin at the sheet corner). */
  x_mm: number;
  y_mm: number;
  /** Stock top in mm (Z=0 at the bottom of stock). */
  top_mm: number;
  /** The purchase suggestion's thickness, when the job records one —
   * NOT the sim stock top (see stockSpecFromJob). */
  suggested_thickness_mm: number | null;
};

/** The stock the sim runs against, from the job (never re-derived
 * downstream — the sim section records this, so a re-run can be
 * checked against the same stock).
 *
 * Sheet XY comes from suggested_material (the sheet the parts were
 * laid out on); the stock TOP is the board thickness (B16,
 * bottom-aligned Z): the given material's thickness, else the
 * tallest CUT part's z_top (B7 — lib/execution/stock_top.ts). The stock
 * top is the BOARD top, not the part top — parts sit on the stock
 * bottom (Z=0) with their own tops at their own z_top, and stock
 * thicker than a part is faced off by that part's FACING layer
 * before any other cut. The toolpaths cut from the part top down
 * (facing from stockTop down to the part top), and a rapid at
 * clearance (stockTop + 5) assumes nothing stands above stockTop.
 * Simming against the part top instead would show every pocket
 * starting under uncut stock the toolpaths never address —
 * that was the B1 defect (top-alignment put the part top at the
 * stock top and left a skin under the part). */
export type GeomBounds = { x_min: number; x_max: number; y_min: number; y_max: number };

/** Stock spec from a job. The stock is the suggested sheet
 * (x_mm x y_mm), and its top is the board thickness (B16): the
 * given material's thickness, else the tallest CUT part's z_top.
 * The rule lives in lib/execution/stock_top.ts (B7: an uncuttable
 * part never sets the board, and the suggested material never sets
 * it either — the suggestion still sizes the sheet in X/Y). The
 * stock top is the BOARD top, not the part top — parts are
 * bottom-aligned, their tops at their own z_top.
 * Placement: anchored at (0,0) when the geometry fits inside the
 * (0,0)-anchored sheet (the container case: parts laid out at
 * (21.35,21.35) on a 160x90 sheet). When the geometry extends outside
 * it (the machined case: a single part centred on the origin,
 * x -60..60 on a 120x80 sheet, layout None), the sheet shifts
 * minimally to contain the geometry. Without geometry bounds the
 * old (0,0) placement is kept. */
export function stockSpecFromJob(job: Record<string, unknown>, geomBounds?: GeomBounds | null): StockSpec {
  const parts = job.parts as { z_top?: unknown }[] | null | undefined;
  let maxZ: number | null = null;
  if (Array.isArray(parts) && parts.length) {
    for (const p of parts) {
      if (typeof p.z_top === "number" && Number.isFinite(p.z_top)) {
        maxZ = maxZ === null ? p.z_top : Math.max(maxZ, p.z_top);
      }
    }
  } else if (typeof job.z_top === "number" && Number.isFinite(job.z_top)) {
    maxZ = job.z_top as number;
  }
  if (maxZ === null) {
    throw new Error("job has no part z_top (or top-level z_top) — cannot determine the stock top");
  }
  const mat = job.material as { thickness?: unknown; x?: unknown; y?: unknown } | null | undefined;
  const sug = job.suggested_material as { x?: unknown; y?: unknown; thickness?: unknown } | null | undefined;
  let xMm: number | null = null;
  let yMm: number | null = null;
  let sugThick: number | null = null;
  if (sug && typeof sug === "object") {
    if (typeof sug.x === "number" && Number.isFinite(sug.x) && sug.x > 0) xMm = sug.x;
    if (typeof sug.y === "number" && Number.isFinite(sug.y) && sug.y > 0) yMm = sug.y;
    if (typeof sug.thickness === "number" && Number.isFinite(sug.thickness)) sugThick = sug.thickness;
  }
  // V4.17: a job planned with --material has no suggested sheet
  // (suggested_material is null — the material was given, not
  // suggested), so the sheet size must come from the given
  // material, not the 100x100 fallback below. Without this a
  // part wider than 100 mm overflows the sim stock (the
  // machined-bullnose fixture: a 120 mm part on a 100 mm sim
  // sheet) and the stock validation reads the wrong stock.
  // The suggested sheet still wins when it exists (it is the
  // packed sheet for jobs planned without --material).
  if (xMm === null && mat && typeof mat === "object" && typeof mat.x === "number" && Number.isFinite(mat.x) && mat.x > 0) xMm = mat.x;
  if (yMm === null && mat && typeof mat === "object" && typeof mat.y === "number" && Number.isFinite(mat.y) && mat.y > 0) yMm = mat.y;
  // B16: the stock top is the board thickness — the shared rule
  // (lib/execution/stock_top.ts, B7). The maxZ check above still
  // throws when no part height exists at all, as before.
  const sharedTop = sharedStockTopMm(job);
  if (sharedTop === null) {
    throw new Error("job has no part z_top (or top-level z_top) — cannot determine the stock top");
  }
  const topMm = sharedTop;
  if (xMm === null || yMm === null) {
    // No suggested sheet: fall back to the laid-out footprint.
    const layout = job.layout as { x_mm?: unknown; y_mm?: unknown; w_mm?: unknown; d_mm?: unknown }[] | null | undefined;
    if (Array.isArray(layout) && layout.length) {
      let xMax = 0, yMax = 0;
      for (const e of layout) {
        if (typeof e.x_mm === "number" && typeof e.w_mm === "number") xMax = Math.max(xMax, e.x_mm + e.w_mm);
        if (typeof e.y_mm === "number" && typeof e.d_mm === "number") yMax = Math.max(yMax, e.y_mm + e.d_mm);
      }
      if (xMm === null) xMm = xMax > 0 ? xMax : 100;
      if (yMm === null) yMm = yMax > 0 ? yMax : 100;
    } else {
      if (xMm === null) xMm = 100;
      if (yMm === null) yMm = 100;
    }
  }
  // Origin: (0,0) unless the geometry extends outside the
  // (0,0)-anchored sheet, in which case shift minimally to
  // contain it. (If the geometry is wider than the sheet the job
  // does not fit; the shift still aligns one edge and the
  // verifier flags the overflowing features as uncut.)
  let xMin = 0, yMin = 0;
  if (geomBounds) {
    if (geomBounds.x_min < xMin) xMin = geomBounds.x_min;
    if (geomBounds.x_max > xMin + xMm) xMin = geomBounds.x_max - xMm;
    if (geomBounds.y_min < yMin) yMin = geomBounds.y_min;
    if (geomBounds.y_max > yMin + yMm) yMin = geomBounds.y_max - yMm;
  }
  return { x_min: xMin, y_min: yMin, x_mm: xMm, y_mm: yMm, top_mm: topMm, suggested_thickness_mm: sugThick };
}

export type PitchChoice = {
  pitch_mm: number;
  nx: number;
  ny: number;
  columns: number;
  /** True when the pitch is coarser than smallest-tool-diameter / 10
   * (the job's smallest tool does not fit the pitch budget). */
  coarse: boolean;
  coarse_reason: string | null;
};

/** Adaptive pitch: 0.05 mm, doubling until the column count is under
 * MAX_COLUMNS. The floor (smallest tool / 10) is a reporting rule,
 * not a second constraint — on a job where the floor would bust the
 * budget, the budget wins and the sim says so (coarse + reason). */
export function choosePitch(stock: StockSpec, smallestToolDiaMm: number): PitchChoice {
  let pitch = BASE_PITCH_MM;
  let nx = Math.max(1, Math.ceil(stock.x_mm / pitch));
  let ny = Math.max(1, Math.ceil(stock.y_mm / pitch));
  while (nx * ny > MAX_COLUMNS && pitch < 6.4) {
    pitch *= 2;
    nx = Math.max(1, Math.ceil(stock.x_mm / pitch));
    ny = Math.max(1, Math.ceil(stock.y_mm / pitch));
  }
  const floor = smallestToolDiaMm / 10;
  const coarse = pitch > floor + 1e-9;
  return {
    pitch_mm: pitch,
    nx,
    ny,
    columns: nx * ny,
    coarse,
    coarse_reason: coarse
      ? `pitch ${pitch} mm is coarser than smallest-tool-diameter/10 (${floor} mm); ${BASE_PITCH_MM} mm would need ${Math.ceil(stock.x_mm / BASE_PITCH_MM) * Math.ceil(stock.y_mm / BASE_PITCH_MM)} columns, over the ${MAX_COLUMNS} budget`
      : null,
  };
}

// ---------------------------------------------------------------- grid

export type DexelGrid = {
  nx: number;
  ny: number;
  pitchMm: number;
  x0: number;
  y0: number;
  topMm: number;
  /** Column heights, row-major: heights[j * nx + i], i = x, j = y.
   * Column (i, j) covers the square centred at
   * (x0 + (i + 0.5) * pitch, y0 + (j + 0.5) * pitch). */
  heights: Float32Array;
};

export function createGrid(stock: StockSpec, pitch: PitchChoice): DexelGrid {
  const heights = new Float32Array(pitch.columns);
  heights.fill(stock.top_mm);
  return {
    nx: pitch.nx, ny: pitch.ny, pitchMm: pitch.pitch_mm,
    x0: stock.x_min, y0: stock.y_min, topMm: stock.top_mm, heights,
  };
}

/** Height of the column nearest (x, y) — the verifier's probe read. */
export function heightAt(grid: DexelGrid, x: number, y: number): number {
  const i = Math.min(grid.nx - 1, Math.max(0, Math.floor((x - grid.x0) / grid.pitchMm - 0.5)));
  const j = Math.min(grid.ny - 1, Math.max(0, Math.floor((y - grid.y0) / grid.pitchMm - 0.5)));
  return grid.heights[j * grid.nx + i];
}

// ---------------------------------------------------------------- sweep

export type SimStats = {
  movesSimulated: number;
  /** Columns lowered at least once (writes where the height dropped). */
  loweredWrites: number;
};

// ---------------------------------------------------------------- delta log
//
// V3.5 (docs-v3/sim_seek.md): the seek builder records, per move
// chunk, the columns the sim lowered and their pre-chunk heights —
// an undo log. The recorder is an OPTIONAL hook on the hot loop:
// it only fires on an actual lowering (never on a column merely
// tested), so a sim run without a recorder pays nothing for it.
// The mark array records, per column, the chunk id that last
// recorded it; a column lowered twice in one chunk is recorded
// once, with its pre-chunk height — reverting the chunk restores
// the grid to its pre-chunk state exactly, however many times the
// column was lowered inside the chunk.

export type DeltaRecorder = {
  /** Per-column chunk id of the last recording (grid-sized). */
  mark: Int32Array;
  /** The chunk currently being recorded. */
  chunkId: number;
  /** Columns recorded in the current chunk (first-touch order). */
  cols: number[];
  /** Pre-chunk heights for `cols`, parallel. */
  olds: number[];
};

/** A recorder for a grid of `columns` columns. Marks start at -1,
 * so chunk id 0 is the first real chunk. */
export function createDeltaRecorder(columns: number): DeltaRecorder {
  const mark = new Int32Array(columns);
  mark.fill(-1);
  return { mark, chunkId: 0, cols: [], olds: [] };
}

/** Start recording a new chunk: the recorded lists reset, the chunk
 * id advances. The mark array is NOT cleared — chunk ids
 * distinguish chunks, so a column recorded in an earlier chunk is
 * recorded again (with its new pre-chunk height) when it is
 * lowered in this one. */
export function beginDeltaChunk(rec: DeltaRecorder, chunkId: number): void {
  rec.chunkId = chunkId;
  rec.cols.length = 0;
  rec.olds.length = 0;
}

/** Record one lowering, inline in the sweep: only the FIRST
 * lowering of a column in the current chunk is recorded, with the
 * height BEFORE the lowering (the caller passes the pre-write
 * height). Called only when the height actually drops. */
function recordLowering(
  rec: DeltaRecorder | null | undefined,
  idx: number,
  oldHeight: number,
): void {
  if (!rec) return;
  if (rec.mark[idx] !== rec.chunkId) {
    rec.mark[idx] = rec.chunkId;
    rec.cols.push(idx);
    rec.olds.push(oldHeight);
  }
}

/** Arc sampling step (degrees) for an arc of the given radius at
 * the given pitch: the chord sagitta stays under pitch/4, clamped
 * to [0.5, 10] deg — small arcs take big steps, big arcs take small
 * ones. The SIM and the VERIFIER both use this rule, so the
 * verifier's capsule rasterisation samples exactly the chords the
 * sim swept (a coarser step in the verifier would leave a thin
 * band the sim cut but the intended-floor map did not cover). */
export function arcStepDeg(radiusMm: number, pitchMm: number): number {
  if (!(radiusMm > 0)) return 2;
  // Sagitta R*theta^2/8 <= pitch/4  =>  theta <= sqrt(2*pitch/R).
  const theta = Math.sqrt((2 * pitchMm) / radiusMm) * 180 / Math.PI;
  return Math.max(0.5, Math.min(10, theta));
}
/** Double-single (DS) geometry — V4.12. The f32 noise floor on
 * edge-exact columns (disc ≈ 0) flips CPU↔GPU entry decisions:
 * the EM0.50's sloped profile moves run axis-aligned to the grid,
 * so whole runs of columns sit exactly on the tool edge, and f32
 * disc noise (six orders above the fixed −1e-9 tangent
 * tolerance) flips 129,905 set mismatches on Kookabus. The fix
 * is f64-grade coordinates in the kernel, packed as (hi, lo) f32
 * pairs — double-single arithmetic — with the oracle evaluating
 * the SAME split inputs in f64, so the two sides agree to
 * DS-arithmetic error (~1e-13), not to input-representation
 * error (~1e-5 mm at x ~ 500). A scale-aware disc tolerance was
 * tried and reverted (it regressed the container tests) — do not
 * retry it; the tolerance here is only the exact-touch clamp
 * below, shared by both sides. */
/** Endpoint-touch clamp, in t units (ta/tb/t): a computed endpoint
 * within this of 0/1 is clamped onto the segment. Exact-touch
 * columns cluster at ta = 1 exactly, and without the clamp the
 * oracle's f64 ta (1 ± 1e-14) and the kernel's DS ta (1 ± 1e-13)
 * coin-flip the boundary ~25–50% of the time per column; the
 * clamp collapses the disagreement window to
 * [1+ε_t−1e-13, 1+ε_t+1e-13], where no geometry clusters. ~2 nm
 * in distance — eight orders below the machined through-cut
 * regression margin (0.305 mm). */
export const DS_EPS_T = 1e-9;
/** Edge-touch clamp, in mm² (q²/d² − R²): a column within this of
 * the tool edge counts as inside. Same reasoning as DS_EPS_T for
 * the fast/vertical membership tests. */
export const DS_EPS_Q = 1e-9;
/** Split a f64 value into a f32 (hi, lo) pair: hi is the f32
 * rounding, lo the (exactly representable, by Sterbenz) remainder
 * rounded to f32. hi + lo reproduces the f64 value to ~1e-13
 * relative — the DS representation the kernel's arithmetic
 * evaluates and the oracle mirrors. */
export function splitF32(v: number): [number, number] {
  const hi = Math.fround(v);
  const lo = Math.fround(v - hi);
  return [hi, lo];
}

/** The DS-split value the CPU sweeps run on: splitF32's hi + lo,
 * summed without allocating the pair. The single spelling of the
 * split for every CPU consumer (sweepSegment,
 * sweepSegmentIntervals, and the sim_range brute-force oracle) —
 * v426seekresid: the three sites previously spelled it three ways
 * (splitF32 destructures, inline Math.fround pairs, and a verbatim
 * test transcription), so a split change could drift between the
 * oracle and production silently. Identical arithmetic to
 * splitF32(v)[0] + splitF32(v)[1]. */
export function splitF32Sum(v: number): number {
  const hi = Math.fround(v);
  return hi + Math.fround(v - hi);
}

/** Tool interval [ta, tb] for a column, written into `out` (scalar
 * form — v424sweep: the interval oracle's per-column call used to
 * allocate a [ta, tb] array here, 1 of the ~4 objects per bbox
 * column). Returns false when the column is outside the tool.
 * The math is unchanged from toolInterval below — the single
 * implementation; toolInterval is the allocating wrapper for the
 * heightfield sweep. */
function toolIntervalInto(
  ux: number, uy: number, dx: number, dy: number, dd: number, rSq: number,
  out: [number, number],
): boolean {
  const s = ux * dx + uy * dy;
  // The discriminant via the w-formulation: w = u·dd − d·s is the
  // (unnormalised) perpendicular offset, and
  // disc′ = dd²·R² − |w|² = dd·disc, so disc = disc′/dd. The
  // direct form s² − dd·(|u|² − R²) cancels two ~1e7 terms on
  // 60 mm segments, and its f64 error (~1.4e-9) is marginal
  // against the −1e-9 tangent tolerance; the w-form's is ~1e-11
  // there, and its f32 error (6.6e-3 at dd ≥ 1000, vs 2.0 for
  // the direct form) is what the kernel's DS trigger bounds.
  const wx = ux * dd - dx * s;
  const wy = uy * dd - dy * s;
  const discPrime = dd * dd * rSq - (wx * wx + wy * wy);
  const disc = discPrime / dd;
  if (disc < 0) {
    // Floating-point dust around a tangent touch: treat a tiny
    // negative as zero (the column is grazed, not cut — the
    // interval collapses to a point and the envelope there is
    // above any cut that matters). But only when the tangent
    // point is actually ON the segment: a column whose closest
    // approach on the infinite line is past the endpoint (t
    // outside [0,1]) is further than R from the endpoint itself,
    // so clamping t into [0,1] would invent a graze at the
    // endpoint and cut a column the tool never reaches (the
    // machined through-cut's descent grazed three such columns
    // to its end Z).
    if (disc < -1e-9) return false;
    let t = s / dd;
    // Exact-endpoint tangent: clamp a t within DS_EPS_T of an
    // endpoint onto it, so the oracle and the kernel's DS
    // interval agree instead of coin-flipping the boundary.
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

/** Allocating form of toolIntervalInto, for the heightfield sweep
 * (which keeps the [ta, tb] pair as a value). */
function toolInterval(
  ux: number, uy: number, dx: number, dy: number, dd: number, rSq: number,
): [number, number] | null {
  const out: [number, number] = [0, 0];
  if (!toolIntervalInto(ux, uy, dx, dy, dd, rSq, out)) return null;
  return out;
}

/** Lowest envelope height over the segment for a column inside the
 * tool interval [ta, tb]. Flat tools: exact endpoint minimum.
 * Profiled tools: ternary search on the convex envelope (16
 * iterations — the interval is already short). Scalar form — no
 * closures, so the interval oracle's per-column call allocates
 * nothing (v424sweep: envelopeMin's zAt/f closures were 2 of the
 * ~4 objects per bbox column). The arithmetic is unchanged from
 * envelopeMin below — the single implementation. */
function envelopeMinScalar(
  profile: ToolProfile, ta: number, tb: number,
  p0x: number, p0y: number, p0z: number, dx: number, dy: number, dz: number,
  cx: number, cy: number,
): number {
  if (profile.kind === "flat" || profile.kind === "t-slot" || profile.kind === "dovetail") {
    // Heightfield form of a re-entrant T-slot/keyhole
    // head (v428keyholeslot): one height per column
    // cannot carry the lip roof, so the head disc cuts
    // the column to the tip like a flat tool of head
    // radius. The interval sweep is the authority for
    // lip preservation; the heightfield (gcode
    // round-trip) applies the same form to both grids.
    return Math.min(p0z + dz * ta, p0z + dz * tb);
  }
  let lo = ta, hi = tb;
  for (let k = 0; k < 16; k++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    const px1 = p0x + dx * m1;
    const py1 = p0y + dy * m1;
    const f1 = p0z + dz * m1 + profile.heightAt(Math.hypot(cx - px1, cy - py1));
    const px2 = p0x + dx * m2;
    const py2 = p0y + dy * m2;
    const f2 = p0z + dz * m2 + profile.heightAt(Math.hypot(cx - px2, cy - py2));
    if (f1 < f2) hi = m2;
    else lo = m1;
  }
  const tm = (lo + hi) / 2;
  const pxm = p0x + dx * tm;
  const pym = p0y + dy * tm;
  return p0z + dz * tm + profile.heightAt(Math.hypot(cx - pxm, cy - pym));
}

/** Object form of envelopeMinScalar, for the heightfield sweep
 * (which passes the segment endpoints as objects). */
function envelopeMin(
  profile: ToolProfile, ta: number, tb: number,
  p0: { x: number; y: number; z: number }, dx: number, dy: number, dz: number,
  cx: number, cy: number,
): number {
  return envelopeMinScalar(profile, ta, tb, p0.x, p0.y, p0.z, dx, dy, dz, cx, cy);
}

/** Sweep one straight segment (p0 -> p1, tool tip Z in p.z) across
 * the grid. Returns the number of columns lowered. */
function sweepSegment(
  grid: DexelGrid,
  p0: { x: number; y: number; z: number },
  p1: { x: number; y: number; z: number },
  profile: ToolProfile,
  rec?: DeltaRecorder | null,
): number {
  const R = profile.radiusMm;
  const zLo = Math.min(p0.z, p1.z);
  // The envelope's lowest point is the tip Z on the centreline
  // (h(0) = 0 for every profile). If even that is at or above the
  // stock top, the segment cannot cut anything — this is what makes
  // clearance rapids ~free.
  if (zLo >= grid.topMm) return 0;
  const { nx, ny, pitchMm: pitch, x0, y0, heights } = grid;
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const dz = p1.z - p0.z;
  const dd = dx * dx + dy * dy;
  const colOf = (v: number, origin: number) => Math.floor((v - origin) / pitch - 0.5);
  let i0 = colOf(Math.min(p0.x, p1.x) - R, x0);
  let i1 = colOf(Math.max(p0.x, p1.x) + R, x0);
  let j0 = colOf(Math.min(p0.y, p1.y) - R, y0);
  let j1 = colOf(Math.max(p0.y, p1.y) + R, y0);
  if (i1 < 0 || i0 >= nx || j1 < 0 || j0 >= ny) return 0;
  i0 = Math.max(0, i0); i1 = Math.min(nx - 1, i1);
  j0 = Math.max(0, j0); j1 = Math.min(ny - 1, j1);
  // DS-split geometry (V4.12): every geometric input is split to
  // (hi, lo) f32 pairs and the sweep runs on hi+lo — the f64
  // values the kernel's DS arithmetic represents. The bbox above
  // stays on the original f64 (shared with the pre-pass/host
  // bins), and z stays f64 (cut heights are f32-rounded at
  // storage, and z never decides membership). The branch tests
  // (dd < 1e-18, dz === 0) stay on the original values — the
  // kernel tests the same conditions on its f32 values, and the
  // two agree for every real segment (dd = 0 or dd ≫ 1e-18).
  const p0sx = splitF32Sum(p0.x);
  const p0sy = splitF32Sum(p0.y);
  const dxs = splitF32Sum(p1.x) - p0sx;
  const dys = splitF32Sum(p1.y) - p0sy;
  const dds = dxs * dxs + dys * dys;
  const rS = splitF32Sum(R);
  const rSq = rS * rS;
  const pitchS = splitF32Sum(pitch);
  const x0S = splitF32Sum(x0);
  const y0S = splitF32Sum(y0);
  const p0s = { x: p0sx, y: p0sy, z: p0.z };
  let lowered = 0;
  if (dd < 1e-18) {
    // Vertical (or stationary) move: one disc at the XY, cut to the
    // lowest tip Z + the profile height at each column's radius.
    const zMin = zLo;
    for (let j = j0; j <= j1; j++) {
      const cy = y0S + (j + 0.5) * pitchS;
      const ddy = cy - p0sy;
      const row = j * nx;
      for (let i = i0; i <= i1; i++) {
        const cx = x0S + (i + 0.5) * pitchS;
        const ddx = cx - p0sx;
        const d2 = ddx * ddx + ddy * ddy;
        if (d2 > rSq + DS_EPS_Q) continue;
        const idx = row + i;
        const cut = profile.kind === "flat" || profile.kind === "t-slot" || profile.kind === "dovetail"
          ? zMin
          : zMin + profile.heightAt(Math.sqrt(d2));
        if (cut < heights[idx]) {
          recordLowering(rec, idx, heights[idx]);
          heights[idx] = cut;
          lowered++;
        }
      }
    }
    return lowered;
  }
  if ((profile.kind === "flat" || profile.kind === "t-slot" || profile.kind === "dovetail") && dz === 0) {
    // FAST PATH — the overwhelmingly common case (level clearing
    // rings, level profile passes, planar arcs): the envelope is
    // flat at p0.z, so every column under the tool is cut to p0.z
    // and the only question per column is membership — closest
    // approach, squared, no sqrt, no per-column function call, and
    // no per-column division (1/dd is hoisted to a multiply).
    // (Spike: this is what takes the container from 25x to well
    // over the 50x target; the general path below pays a quadratic
    // solve + envelope evaluation per column.)
    const cutZ = p0.z;
    const invDd = 1 / dds;
    for (let j = j0; j <= j1; j++) {
      const cy = y0S + (j + 0.5) * pitchS;
      const uy = cy - p0sy;
      const row = j * nx;
      for (let i = i0; i <= i1; i++) {
        const cx = x0S + (i + 0.5) * pitchS;
        const ux = cx - p0sx;
        let t = (ux * dxs + uy * dys) * invDd;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ux - dxs * t;
        const qy = uy - dys * t;
        if (qx * qx + qy * qy > rSq + DS_EPS_Q) continue;
        const idx = row + i;
        if (cutZ < heights[idx]) {
          recordLowering(rec, idx, heights[idx]);
          heights[idx] = cutZ;
          lowered++;
        }
      }
    }
    return lowered;
  }
  for (let j = j0; j <= j1; j++) {
    const cy = y0S + (j + 0.5) * pitchS;
    const uy = cy - p0sy;
    const row = j * nx;
    for (let i = i0; i <= i1; i++) {
      const cx = x0S + (i + 0.5) * pitchS;
      const ux = cx - p0sx;
      const iv = toolInterval(ux, uy, dxs, dys, dds, rSq);
      if (!iv) continue;
      const idx = row + i;
      const cut = envelopeMin(profile, iv[0], iv[1], p0s, dxs, dys, dz, cx, cy);
      if (cut < heights[idx]) {
        recordLowering(rec, idx, heights[idx]);
        heights[idx] = cut;
        lowered++;
      }
    }
  }
  return lowered;
}

// ---------------------------------------------------------------- interval oracle (V4.20)
//
// The multi-interval oracle (V4_SIM_SPEC.md §10): the reference
// implementation of the sweep semantics on the SimGrid (§3). The
// GPU kernel is verified AGAINST it (the banded equivalence, §12).
// Same algorithms as the heightfield sweep above (same
// toolInterval / envelopeMin math, same arc sampling), applied to
// per-column interval lists instead of one height per column.
//
// Tier rules (§3.4, §5.4 — lazy promotion in place): when a cut in
// a chunk needs a higher tier, the oracle reallocs that chunk's
// planes, copies the current intervals over, and keeps going — no
// discarded work, same final tiers and values as the GPU's
// bail-and-redo. A top non-reentrant cut needs Tier 0; a
// bottom-side cut needs Tier 1 (the chunk is promoted first); a
// re-entrant (T-slot) cut needs Tier 2 (a split that finds no
// empty slot promotes the chunk — never a silent truncation; over
// the limit of 8 it refuses with sim_intervals_exceeded).

import {
  CHUNK_COLS, CHUNK_COLUMNS, MAX_INTERVALS, SimIntervalsExceededError,
  allocateChunk, chunkIndex, createSimGrid, promoteChunk,
} from "./sim_grid.ts";
import type { SimGrid, ChunkPlanes } from "./sim_grid.ts";
import {
  isReentrant, beadLowerHeightAtOffsetMm,
  beadUpperHeightAtOffsetMm, astragalUpperHeightAtOffsetMm, astragalLowerHeightAtOffsetMm, ovoloUpperHeightAtOffsetMm, ovoloLowerHeightAtOffsetMm, scotiaUpperHeightAtOffsetMm, scotiaLowerHeightAtOffsetMm, cavettoUpperHeightAtOffsetMm, cavettoLowerHeightAtOffsetMm, tonguegrooveVoidIntervalsAtOffsetMm, fingerjointVoidIntervalsAtOffsetMm, halflapVoidIntervalsAtOffsetMm, rabbetVoidIntervalsAtOffsetMm, bridleVoidIntervalsAtOffsetMm,
} from "../model/index.ts";

/** Which side of the stock a segment cuts (the move's side
 * metadata — OpMeta.side). A bottom cut is a top cut on the
 * flipped stock (§4.7): the segment's Z is flipped (z' = topMm −
 * z) and the same Tier 0 math runs on the flipped plane. */
export type CutSide = "top" | "bottom";

/** Endpoint-aware delta recorder (the v2 log's shape, §6.3): the
 * mark is per (chunk, local column, endpoint) — one interval has
 * two endpoints, and a top-side cut and a bottom-side cut can
 * write different endpoints of the same interval in one slice, so
 * a per-slot mark would drop the second write. The marks are
 * per-chunk bitmask arrays (one Uint16 per local column, bit e =
 * endpoint e written in the current slice) — the §6.2 dedupe as
 * mark arrays, not a Map: the old Map keyed by (chunk, localCol,
 * endpoint) grew to one entry per distinct (column, endpoint)
 * EVER recorded (27.7M keys ≈ 2–3 GB for Kookabus). A chunk's
 * array is 128 KB, allocated lazily on its first write, so the
 * total is bounded by allocated chunks × 128 KB; the bits are
 * cleared per slice from markKeys, so no sliceId is stored. */
export type IntervalRecorder = {
  /** chunkIdx → the chunk's endpoint bitmask array (128 KB). */
  marks: Map<number, Uint16Array>;
  /** The (chunk, localCol) pairs recorded in the current slice,
   * as chunkIdx * 65536 + localCol — the clear list for
   * beginIntervalSlice (one entry per recorded (column,
   * endpoint), parallel to endpoints). */
  markKeys: number[];
  /** Grid columns recorded in this slice (first-touch order). */
  cols: number[];
  /** Endpoint per recorded entry, parallel to cols. */
  endpoints: number[];
  /** Pre-slice heights for the entries, parallel. */
  olds: number[];
  /** Record cols/olds values (default true). A manager with
   * retainDeltaLog off sets this false: the marks, markKeys and
   * endpoints still record (entry/changed totals stay exact),
   * but the two value arrays — whose backing stores retain the
   * largest slice's capacity for the whole run — are not grown
   * for entries nobody will gather. */
  recordValues: boolean;
};

export function createIntervalRecorder(): IntervalRecorder {
  return { marks: new Map(), markKeys: [], cols: [], endpoints: [], olds: [], recordValues: true };
}

export function beginIntervalSlice(rec: IntervalRecorder, sliceId: number): void {
  // Clear the previous slice's marks (the recorded (chunk,
  // localCol, endpoint) triples) — the marks are per-slice, and
  // the clear is O(recorded entries), not O(grid). The sliceId
  // is accepted for the caller's convenience and not stored.
  void sliceId;
  for (let k = 0; k < rec.markKeys.length; k++) {
    const key = rec.markKeys[k];
    const arr = rec.marks.get((key / CHUNK_COLUMNS) | 0);
    if (arr) arr[key % CHUNK_COLUMNS] &= ~(1 << rec.endpoints[k]);
  }
  rec.markKeys.length = 0;
  rec.cols.length = 0;
  rec.endpoints.length = 0;
  rec.olds.length = 0;
}

function recordIntervalWrite(
  rec: IntervalRecorder | null | undefined,
  chunkIdx: number,
  localCol: number,
  endpoint: number,
  gridCol: number,
  oldHeight: number,
): void {
  if (!rec) return;
  let arr = rec.marks.get(chunkIdx);
  if (!arr) {
    arr = new Uint16Array(CHUNK_COLUMNS);
    rec.marks.set(chunkIdx, arr);
  }
  const bit = 1 << endpoint;
  if ((arr[localCol] & bit) === 0) {
    arr[localCol] |= bit;
    rec.markKeys.push(chunkIdx * CHUNK_COLUMNS + localCol);
    if (rec.recordValues) {
      rec.cols.push(gridCol);
      rec.olds.push(oldHeight);
    }
    rec.endpoints.push(endpoint);
  }
}

/** The T-slot band at one column under one segment (§4.6): the
 * [cLo, cHi] the tool's HEAD occupies there, or null when the head
 * never reaches the column. The band is the head only — between
 * the neck and the head top — because the neck is a smooth shank
 * passing through the pre-cut slot: it removes nothing (the
 * generator must cut the neck slot first with a straight tool;
 * the verifier flags it when it is missing). Exact (no sampling):
 * the head t-range is toolInterval at the head radius; z(t) is
 * linear, so the band bounds are at the range endpoints. For a
 * level segment this is [z+headBottom, z+headTop] wherever the
 * head reaches, and nothing outside the head radius. For a
 * vertical segment (a plunge) it is the head's swept union over
 * the move's z-range: [zMin+headBottom, zMax+headTop] (§4.6
 * step 1, §3.5 — the cross-section swept along the segment). */
/** T-slot band [lo, hi] for a column, written into `out` (scalar
 * form — v424sweep: the interval oracle's per-column call used to
 * allocate the [lo, hi] array, the toolInterval [ta, tb] array,
 * and the zAt closure — 3 objects per bbox column on the reentrant
 * path). Returns false when the column is outside the head. The
 * arithmetic is unchanged from tslotBand — the single
 * implementation, with the interval written into the caller-owned
 * `iv` scratch instead of a fresh array. */
function tslotBandInto(
  profile: ToolProfile,
  p0x: number, p0y: number, p0z: number,
  dx: number, dy: number, dz: number, dd: number,
  cx: number, cy: number,
  iv: [number, number], out: [number, number],
): boolean {
  const headR = profile.headRadiusMm!;
  const hb = profile.headBottomMm!;
  const ht = profile.headTopMm!;
  // The head radius is f32 on the kernel side (the cross-section
  // table holds one f32 per value, with no lo word packed), so
  // the oracle uses the f32 head radius here — not the DS-split
  // one — and the two sides agree on it exactly.
  const headR32 = Math.fround(headR);
  const headRsq = headR32 * headR32;
  const ux = cx - p0x;
  const uy = cy - p0y;
  if (dd < 1e-18) {
    // Vertical (or stationary) move: one disc at the XY. The
    // band is the head's SWEPT union over the move (§4.6 step 1):
    // the head occupies [z+hb, z+ht] at every z the tip passes
    // through, so the union is [zMin+hb, zMax+ht]. (The old code
    // used the lowest tip for both ends — [zMin+hb, zMin+ht] —
    // so a plunge under-cut by the plunge depth: the head's path
    // above the final tip was never removed.)
    const zMin = Math.min(p0z, p0z + dz);
    const zMax = Math.max(p0z, p0z + dz);
    const d2 = ux * ux + uy * uy;
    if (d2 > headRsq + DS_EPS_Q) return false;
    out[0] = zMin + hb; out[1] = zMax + ht;
    return true;
  }
  if (!toolIntervalInto(ux, uy, dx, dy, dd, headRsq, iv)) return false;
  const zLoHead = Math.min(p0z + dz * iv[0], p0z + dz * iv[1]);
  const zHiHead = Math.max(p0z + dz * iv[0], p0z + dz * iv[1]);
  out[0] = zLoHead + hb; out[1] = zHiHead + ht;
  return true;
}

/** The interval a dovetail cutter removes from the
 * column at (cx, cy) sweeping the segment (p0 + t*delta,
 * z0 + t*dz), in the top-side frame (cutter above the
 * tip) — v428dovetailgroove. The trapezoid profile
 * reaches height h(d) = min(cutterHeight,
 * (headR - d)/tan(angle)) above the tip at centreline
 * distance d (full height inside the neck radius). A
 * level/ramping traverse removes [z(t*), z(t*) + h(d)]
 * at the closest point t*; a vertical plunge/retract
 * removes the swept union [zMin, zMax + h(d)]. Returns
 * false when the column stands outside the head disc.
 * f32 inputs like tslotBandInto (DS-split geometry) so
 * the GPU kernel sees the same band. */
export function dovetailBandInto(
  profile: ToolProfile,
  p0x: number, p0y: number, z0: number,
  dx: number, dy: number, dz: number, dd: number,
  cx: number, cy: number,
  out: [number, number],
  hOut?: [number, number],
): boolean {
  const headR = Math.fround(profile.headRadiusMm!);
  const cutterH = profile.headTopMm! - profile.headBottomMm!;
  const tanA = (profile.headRadiusMm! - profile.neckRadiusMm!) / cutterH;
  const relx = cx - p0x;
  const rely = cy - p0y;
  let t = 0;
  if (dd > 0) {
    t = (relx * dx + rely * dy) / dd;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
  }
  const qx = relx - t * dx;
  const qy = rely - t * dy;
  const dSq = qx * qx + qy * qy;
  if (dSq > headR * headR + 1e-6) return false;
  const d = Math.sqrt(Math.max(0, dSq));
  const h = Math.min(cutterH, Math.max(0, (headR - d) / tanA));
  if (hOut) hOut[0] = h;
  if (dd < 1e-18) {
    out[0] = Math.min(z0, z0 + dz);
    out[1] = Math.max(z0, z0 + dz) + h;
  } else {
    const z = z0 + t * dz;
    out[0] = z;
    out[1] = z + h;
  }
  return true;
}

/** Apply a top-side non-reentrant cut (height c) to one column's
 * intervals: every live interval's hi becomes min(hi, c). Returns
 * true when any interval changed. */
function applyTopCut(
  chunk: ChunkPlanes,
  localCol: number,
  cut: number,
  grid: SimGrid,
  gridCol: number,
  chunkIdx: number,
  rec?: IntervalRecorder | null,
): boolean {
  // The planes are f32, and the GPU kernel computes in f32 — so a
  // cut that rounds back to the stored f32 value is a no-op, not a
  // lowering. Comparing the f64 cut against the f32 plane records
  // a phantom entry (old == new) whenever a level pass re-cuts a
  // column already at that height (the f64 z sits a hair below its
  // f32 rounding — e.g. 15.8 < 15.8000002). The GPU never records
  // those (its f32 cut equals the stored value), so the CPU log
  // carried 37.8M phantoms on Kookabus (slices 10–11 alone:
  // 867,148 + 1,686,611). Round the cut to f32 first (the Slice 5
  // precedent: round to f32 where the GPU is f32) — the stored
  // height is unchanged (the plane already rounds it), only the
  // phantom records go away.
  const cut32 = Math.fround(cut);
  let changed = false;
  if (chunk.tier === 0) {
    const hi = chunk.planes[0][localCol];
    if (cut32 < hi) {
      recordIntervalWrite(rec, chunkIdx, localCol, 1, gridCol, hi);
      chunk.planes[0][localCol] = cut32;
      changed = true;
    }
    return changed;
  }
  for (let s = 0; s < chunk.depth; s++) {
    const hi = chunk.planes[2 * s + 1][localCol];
    if (cut32 < hi) {
      recordIntervalWrite(rec, chunkIdx, localCol, 2 * s + 1, gridCol, hi);
      chunk.planes[2 * s + 1][localCol] = cut32;
      changed = true;
    }
  }
  return changed;
}

/** Apply a bottom-side non-reentrant cut (flipped cut height c')
 * to one column's intervals: the flipped top cut lowers the
 * flipped hi, which raises the bottommost live interval's lo to
 * max(lo, topMm − c'). Returns true when the interval changed. */
function applyBottomCut(
  chunk: ChunkPlanes,
  localCol: number,
  flippedCut: number,
  grid: SimGrid,
  gridCol: number,
  chunkIdx: number,
  rec?: IntervalRecorder | null,
): boolean {
  // The flipped cut lowers the flipped hi; clamped at the flipped
  // stock bottom (0), so a through-plunge (flipped cut < 0) empties
  // the interval instead of inverting it: newLo ≤ topMm always.
  const newLo = Math.min(grid.topMm, grid.topMm - flippedCut);
  // Same f32 rule as applyTopCut (above): a flipped cut that
  // rounds back to the stored lo is a no-op, not a raising.
  const newLo32 = Math.fround(newLo);
  for (let s = 0; s < chunk.depth; s++) {
    const lo = chunk.planes[2 * s][localCol];
    const hi = chunk.planes[2 * s + 1][localCol];
    if (lo > hi) continue; // empty slot
    if (newLo32 > lo) {
      recordIntervalWrite(rec, chunkIdx, localCol, 2 * s, gridCol, lo);
      chunk.planes[2 * s][localCol] = newLo32;
      return true;
    }
    return false; // only the bottommost live interval
  }
  return false;
}

/** Apply a T-slot band [cLo, cHi] to one column's intervals
 * (§4.6 step 2): the band's intersection is removed from each
 * live interval — the lower piece stays in the slot, the upper
 * piece moves to the next empty slot above it. A piece is kept
 * only when it has positive thickness (a zero-thickness piece
 * carries no material). Returns false when a kept upper piece
 * finds no empty slot (the caller promotes the chunk and retries). */
function applyBand(
  chunk: ChunkPlanes,
  localCol: number,
  cLo: number,
  cHi: number,
  grid: SimGrid,
  gridCol: number,
  chunkIdx: number,
  rec?: IntervalRecorder | null,
): boolean {
  for (let s = 0; s < chunk.depth; s++) {
    const lo = chunk.planes[2 * s][localCol];
    const hi = chunk.planes[2 * s + 1][localCol];
    if (lo > hi) continue; // empty slot
    if (cHi <= lo || cLo >= hi) continue; // band misses this interval
    const lowerHi = Math.min(hi, cLo);
    const upperLo = Math.max(lo, cHi);
    const lowerKept = lo < lowerHi;
    const upperKept = upperLo < hi;
    if (!lowerKept && !upperKept) {
      // The band swallows the whole interval.
      recordIntervalWrite(rec, chunkIdx, localCol, 2 * s, gridCol, lo);
      recordIntervalWrite(rec, chunkIdx, localCol, 2 * s + 1, gridCol, hi);
      chunk.planes[2 * s][localCol] = grid.topMm;
      chunk.planes[2 * s + 1][localCol] = 0;
      continue;
    }
    if (upperKept) {
      // The upper piece needs an empty slot above s. Slots are
      // in Z order (§3.1: slot 0 is the lowest interval), and
      // the piece belongs IMMEDIATELY above slot s: every
      // occupied slot above s is above the piece (its lo is at
      // least slot s's old hi — the piece's hi), so the piece
      // goes at s+1. When the next empty slot e is further up,
      // shift the intervals in s+1..e-1 up by one (defect (b):
      // the old code put the piece at e, above occupied slots
      // that sit below it in Z, so the slots went out of Z
      // order and gridColumnTop — which reads the topmost slot
      // by index — read the wrong top).
      let e = -1;
      for (let k = s + 1; k < chunk.depth; k++) {
        if (chunk.planes[2 * k][localCol] > chunk.planes[2 * k + 1][localCol]) { e = k; break; }
      }
      if (e < 0) return false;
      if (e > s + 1) {
        // Shift down (from e to s+2): each interval moves to
        // the next slot up, recording the write (the old value
        // is the destination's current value — the interval it
        // held before this move). Descending, so no interval is
        // overwritten before it is copied.
        for (let k = e; k > s + 1; k--) {
          const m = k - 1;
          recordIntervalWrite(rec, chunkIdx, localCol, 2 * k, gridCol, chunk.planes[2 * k][localCol]);
          recordIntervalWrite(rec, chunkIdx, localCol, 2 * k + 1, gridCol, chunk.planes[2 * k + 1][localCol]);
          chunk.planes[2 * k][localCol] = chunk.planes[2 * m][localCol];
          chunk.planes[2 * k + 1][localCol] = chunk.planes[2 * m + 1][localCol];
        }
        e = s + 1;
      }
      recordIntervalWrite(rec, chunkIdx, localCol, 2 * e, gridCol, chunk.planes[2 * e][localCol]);
      recordIntervalWrite(rec, chunkIdx, localCol, 2 * e + 1, gridCol, chunk.planes[2 * e + 1][localCol]);
      chunk.planes[2 * e][localCol] = upperLo;
      chunk.planes[2 * e + 1][localCol] = hi;
    }
    if (lowerKept) {
      if (lowerHi < hi) {
        recordIntervalWrite(rec, chunkIdx, localCol, 2 * s + 1, gridCol, hi);
        chunk.planes[2 * s + 1][localCol] = lowerHi;
      }
    } else {
      // No lower piece: the slot becomes empty.
      recordIntervalWrite(rec, chunkIdx, localCol, 2 * s, gridCol, lo);
      recordIntervalWrite(rec, chunkIdx, localCol, 2 * s + 1, gridCol, hi);
      chunk.planes[2 * s][localCol] = grid.topMm;
      chunk.planes[2 * s + 1][localCol] = 0;
    }
  }
  return true;
}

/** Sweep one straight segment across an interval grid. The cut
 * math is the heightfield sweep's (same branches, same envelope);
 * the write is interval application with lazy promotion (§5.4).
 * Returns the number of columns changed. */
function sweepSegmentIntervals(
  grid: SimGrid,
  p0: { x: number; y: number; z: number },
  p1: { x: number; y: number; z: number },
  profile: ToolProfile,
  side: CutSide,
  rec?: IntervalRecorder | null,
): number {
  const R = profile.radiusMm;
  const reentrant = isReentrant(profile);
  // The envelope's lowest point is the tip Z on the centreline
  // (h(0) = 0 for every profile). For a top cut, if even that is
  // at or above the stock top, the segment cannot cut anything.
  // (A bottom cut's flipped tip is topMm − zLo; the same test in
  // the flipped frame is zLo ≤ 0 — a bottom cut below the stock
  // bottom cannot cut anything either.)
  const zLo = Math.min(p0.z, p1.z);
  const zHi = Math.max(p0.z, p1.z);
  // A top segment entirely above the stock cuts nothing (a
  // rapid in free space); a bottom segment entirely below
  // the stock likewise (a rapid under the stock). A bottom
  // segment AT the stock top is the opposite: the tool from
  // below reaches through the whole stock (the flipped
  // profile's bottom pass, v428sidebsimverify) and empties
  // the column — it must not early-out.
  if (side === "top" && zLo >= grid.topMm) return 0;
  if (side === "bottom" && zHi <= 0) return 0;
  const { nx, ny, pitchMm: pitch, x0, y0 } = grid;
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const dz = p1.z - p0.z;
  const dd = dx * dx + dy * dy;
  const colOf = (v: number, origin: number) => Math.floor((v - origin) / pitch - 0.5);
  let i0 = colOf(Math.min(p0.x, p1.x) - R, x0);
  let i1 = colOf(Math.max(p0.x, p1.x) + R, x0);
  let j0 = colOf(Math.min(p0.y, p1.y) - R, y0);
  let j1 = colOf(Math.max(p0.y, p1.y) + R, y0);
  if (i1 < 0 || i0 >= nx || j1 < 0 || j0 >= ny) return 0;
  i0 = Math.max(0, i0); i1 = Math.min(nx - 1, i1);
  j0 = Math.max(0, j0); j1 = Math.min(ny - 1, j1);
  // DS-split geometry (V4.12) — as in sweepSegment: the bbox
  // above stays on the original f64, z stays f64, and the sweep
  // runs on hi+lo via splitF32Sum (v426seekresid: the shared
  // spelling — no [hi, lo] array allocations, and the sim_range
  // oracle runs the identical function, so the split cannot
  // drift between oracle and production). The radius is split
  // once here and the squared radius passed to
  // cutHeightForColumn (it used to split it again on every
  // column); tslotBand takes the f32 head radius (see its note).
  const p0sx = splitF32Sum(p0.x);
  const p0sy = splitF32Sum(p0.y);
  const p1sx = splitF32Sum(p1.x);
  const p1sy = splitF32Sum(p1.y);
  const dxs = p1sx - p0sx;
  const dys = p1sy - p0sy;
  const dds = dxs * dxs + dys * dys;
  const rS = splitF32Sum(R);
  const rSq = rS * rS;
  const pitchS = splitF32Sum(pitch);
  const x0S = splitF32Sum(x0);
  const y0S = splitF32Sum(y0);
  // Caller-owned scratch for the per-column tool interval and the
  // T-slot band (one pair per segment, not per column — the old
  // form allocated both fresh on every column).
  const iv: [number, number] = [0, 0];
  const band: [number, number] = [0, 0];
  // The bottom side's flipped Z, per segment (the old form built
  // the fp0/fp1 point objects on every column — they do not depend
  // on the column at all).
  const fp0z = grid.topMm - p0.z;
  const fp1z = grid.topMm - p1.z;
  // The tier this segment needs in any chunk it touches.
  const needTier = Math.max(
    reentrant || profile.kind === "bead" || profile.kind === "astragal" || profile.kind === "ovolo" || profile.kind === "scotia" || profile.kind === "cavetto" || profile.kind === "tonguegroove" || profile.kind === "fingerjoint" || profile.kind === "halflap" || profile.kind === "rabbet" || profile.kind === "bridle" ? 2 : 0,
    side === "bottom" ? 1 : 0);
  let changed = 0;
  const applyColumn = (i: number, j: number, cx: number, cy: number): void => {
    // chunkOfColumn's arithmetic inline (v424sweep — the call
    // allocated a {cx, cy, localCol} object on every column).
    const ccx = (i / CHUNK_COLS) | 0;
    const ccy = (j / CHUNK_COLS) | 0;
    const localCol = (j - ccy * CHUNK_COLS) * CHUNK_COLS + (i - ccx * CHUNK_COLS);
    const chunkIdx = chunkIndex(grid, ccx, ccy);
    let chunk = grid.chunks[chunkIdx];
    if (!chunk) {
      chunk = allocateChunk(grid, ccx, ccy, Math.max(0, needTier) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
    } else if (chunk.tier < needTier) {
      chunk = promoteChunk(grid, ccx, ccy, needTier as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
    }
    const gridCol = j * nx + i;
    if (profile.kind === "bead" && profile.beadShape) {
      // Bead bit (v428beadedge): re-entrant form profile
      // — at column offset o from the wall outline
      // (distance to the centre traverse minus the
      // bearing radius) the bit removes TWO bands: the
      // recess below the bead [tip, tip+lower(o)] and
      // the void above the bead/quirk
      // [tip+upper(o), tip+height], leaving the bead
      // standing between them. heightAt alone (the
      // upper envelope) would leave the recess web.
      // Bottom side: the profile hangs below the tip
      // (ledge) in the side-A frame, bands mirrored.
      // A plunge/retract sweeps the union over the
      // tip z-range. Band edges f32 like the reentrant
      // path.
      const shape = profile.beadShape;
      const bearing = profile.radiusMm - shape.profile_width_mm;
      const relx = cx - p0sx;
      const rely = cy - p0sy;
      let t = 0;
      if (dds > 0) {
        t = (relx * dxs + rely * dys) / dds;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
      }
      const qx = relx - t * dxs;
      const qy = rely - t * dys;
      const d = Math.sqrt(qx * qx + qy * qy);
      const o = d - bearing;
      if (o > shape.profile_width_mm) return;
      const recShape = {
        width_mm: shape.profile_width_mm,
        height_mm: shape.profile_height_mm,
        bead_radius_mm: shape.bead_radius_mm,
        quirk_radius_mm: shape.quirk_radius_mm,
      };
      const upper = beadUpperHeightAtOffsetMm(recShape, o);
      const lower = beadLowerHeightAtOffsetMm(recShape, o);
      const zMin = Math.min(p0.z, p0.z + dz);
      const zMax = Math.max(p0.z, p0.z + dz);
      const bands: [number, number][] = side !== "bottom"
        ? [
            ...(lower > 0 ? [[zMin, zMax + lower] as [number, number]] : []),
            [zMin + upper, zMax + shape.profile_height_mm],
          ]
        : [
            [zMin - shape.profile_height_mm, zMax - upper],
            ...(lower > 0 ? [[zMin - lower, zMax] as [number, number]] : []),
          ];
      for (const [bLo, bHi] of bands) {
        const cLo = Math.fround(bLo);
        const cHi = Math.fround(bHi);
        if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
          if (chunk.tier >= MAX_INTERVALS) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
          chunk = promoteChunk(grid, ccx, ccy, (chunk.tier + 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
          if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
        }
      }
      changed++;
      return;
    }
    if (profile.kind === "astragal" && profile.astragalShape) {
      // Astragal bit (v428astragaledge): re-entrant
      // form profile — at column offset o from the
      // wall outline (distance to the centre traverse
      // minus the bearing radius) the bit removes TWO
      // bands: the bottom-quirk recess
      // [tip, tip+lower(o)] and the void above the
      // half-round/top quirk [tip+upper(o),
      // tip+height], leaving the half-round standing
      // between them. heightAt alone (the upper
      // envelope) would leave the recess web.
      // Bottom side: the profile hangs below the tip
      // (ledge) in the side-A frame, bands mirrored.
      // A plunge/retract sweeps the union over the
      // tip z-range. Band edges f32 like the reentrant
      // path.
      const shape = profile.astragalShape;
      const bearing = profile.radiusMm - shape.profile_width_mm;
      const relx = cx - p0sx;
      const rely = cy - p0sy;
      let t = 0;
      if (dds > 0) {
        t = (relx * dxs + rely * dys) / dds;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
      }
      const qx = relx - t * dxs;
      const qy = rely - t * dys;
      const d = Math.sqrt(qx * qx + qy * qy);
      const o = d - bearing;
      if (o > shape.profile_width_mm) return;
      const recShape = {
        width_mm: shape.profile_width_mm,
        height_mm: shape.profile_height_mm,
        bead_radius_mm: shape.bead_radius_mm,
        top_quirk_radius_mm: shape.top_quirk_radius_mm,
        bottom_quirk_radius_mm: shape.bottom_quirk_radius_mm,
        ledge_mm: shape.bead_radius_mm +
          shape.bottom_quirk_radius_mm,
      };
      const upper = astragalUpperHeightAtOffsetMm(recShape, o);
      const lower = astragalLowerHeightAtOffsetMm(recShape, o);
      const zMin = Math.min(p0.z, p0.z + dz);
      const zMax = Math.max(p0.z, p0.z + dz);
      const bands: [number, number][] = side !== "bottom"
        ? [
            ...(lower > 0 ? [[zMin, zMax + lower] as [number, number]] : []),
            [zMin + upper, zMax + shape.profile_height_mm],
          ]
        : [
            [zMin - shape.profile_height_mm, zMax - upper],
            ...(lower > 0 ? [[zMin - lower, zMax] as [number, number]] : []),
          ];
      for (const [bLo, bHi] of bands) {
        const cLo = Math.fround(bLo);
        const cHi = Math.fround(bHi);
        if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
          if (chunk.tier >= MAX_INTERVALS) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
          chunk = promoteChunk(grid, ccx, ccy, (chunk.tier + 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
          if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
        }
      }
      changed++;
      return;
    }
    if (profile.kind === "ovolo" && profile.ovoloShape) {
      // Ovolo bit (v428ovoloedge): single-band
      // form profile — at column offset o from the
      // wall outline (distance to the centre traverse
      // minus the bearing radius) the bit removes the
      // void above the bottom-fillet/crown/top-fillet
      // surface [tip+upper(o), tip+height]; the
      // monotonic profile has no lower recess band
      // (lower(o) is identically 0).
      // Bottom side: the profile hangs below the tip
      // (ledge) in the side-A frame, bands mirrored.
      // A plunge/retract sweeps the union over the
      // tip z-range. Band edges f32 like the reentrant
      // path.
      const shape = profile.ovoloShape;
      const bearing = profile.radiusMm - shape.profile_width_mm;
      const relx = cx - p0sx;
      const rely = cy - p0sy;
      let t = 0;
      if (dds > 0) {
        t = (relx * dxs + rely * dys) / dds;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
      }
      const qx = relx - t * dxs;
      const qy = rely - t * dys;
      const d = Math.sqrt(qx * qx + qy * qy);
      const o = d - bearing;
      if (o > shape.profile_width_mm) return;
      const recShape = {
        width_mm: shape.profile_width_mm,
        height_mm: shape.profile_height_mm,
        crown_radius_mm: shape.crown_radius_mm,
        top_fillet_radius_mm: shape.top_fillet_radius_mm,
        bottom_fillet_radius_mm: shape.bottom_fillet_radius_mm,
        ledge_mm: shape.bottom_fillet_centre_mm[0],
      };
      const upper = ovoloUpperHeightAtOffsetMm(recShape, o);
      const lower = ovoloLowerHeightAtOffsetMm(recShape, o);
      const zMin = Math.min(p0.z, p0.z + dz);
      const zMax = Math.max(p0.z, p0.z + dz);
      const bands: [number, number][] = side !== "bottom"
        ? [
            ...(lower > 0 ? [[zMin, zMax + lower] as [number, number]] : []),
            [zMin + upper, zMax + shape.profile_height_mm],
          ]
        : [
            [zMin - shape.profile_height_mm, zMax - upper],
            ...(lower > 0 ? [[zMin - lower, zMax] as [number, number]] : []),
          ];
      for (const [bLo, bHi] of bands) {
        const cLo = Math.fround(bLo);
        const cHi = Math.fround(bHi);
        if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
          if (chunk.tier >= MAX_INTERVALS) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
          chunk = promoteChunk(grid, ccx, ccy, (chunk.tier + 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
          if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
        }
      }
      changed++;
      return;
    }
    if (profile.kind === "scotia" && profile.scotiaShape) {
      // Scotia bit (v428scotiaedge): single-band
      // form profile — at column offset o from the
      // wall outline (distance to the centre traverse
      // minus the bearing radius) the bit removes the
      // void above the bottom-fillet/scoop/top-fillet
      // surface [tip+upper(o), tip+height]; the
      // monotonic profile has no lower recess band
      // (lower(o) is identically 0).
      // Bottom side: the profile hangs below the tip
      // (ledge) in the side-A frame, bands mirrored.
      // A plunge/retract sweeps the union over the
      // tip z-range. Band edges f32 like the reentrant
      // path.
      const shape = profile.scotiaShape;
      const bearing = profile.radiusMm - shape.profile_width_mm;
      const relx = cx - p0sx;
      const rely = cy - p0sy;
      let t = 0;
      if (dds > 0) {
        t = (relx * dxs + rely * dys) / dds;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
      }
      const qx = relx - t * dxs;
      const qy = rely - t * dys;
      const d = Math.sqrt(qx * qx + qy * qy);
      const o = d - bearing;
      if (o > shape.profile_width_mm) return;
      const recShape = {
        width_mm: shape.profile_width_mm,
        height_mm: shape.profile_height_mm,
        scoop_radius_mm: shape.scoop_radius_mm,
        top_fillet_radius_mm: shape.top_fillet_radius_mm,
        bottom_fillet_radius_mm: shape.bottom_fillet_radius_mm,
        ledge_mm: shape.bottom_fillet_centre_mm[0],
      };
      const upper = scotiaUpperHeightAtOffsetMm(recShape, o);
      const lower = scotiaLowerHeightAtOffsetMm(recShape, o);
      const zMin = Math.min(p0.z, p0.z + dz);
      const zMax = Math.max(p0.z, p0.z + dz);
      const bands: [number, number][] = side !== "bottom"
        ? [
            ...(lower > 0 ? [[zMin, zMax + lower] as [number, number]] : []),
            [zMin + upper, zMax + shape.profile_height_mm],
          ]
        : [
            [zMin - shape.profile_height_mm, zMax - upper],
            ...(lower > 0 ? [[zMin - lower, zMax] as [number, number]] : []),
          ];
      for (const [bLo, bHi] of bands) {
        const cLo = Math.fround(bLo);
        const cHi = Math.fround(bHi);
        if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
          if (chunk.tier >= MAX_INTERVALS) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
          chunk = promoteChunk(grid, ccx, ccy, (chunk.tier + 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
          if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
        }
      }
      changed++;
      return;
    }
    if (profile.kind === "cavetto" && profile.cavettoShape) {
      // Cavetto bit (v428cavettoedge): single-band
      // form profile — at column offset o from the
      // wall outline (distance to the centre traverse
      // minus the bearing radius) the bit removes the
      // void above the bottom-fillet/arc/top-ledge/band
      // surface [tip+upper(o), tip+height]; the
      // monotonic profile has no lower recess band
      // (lower(o) is identically 0).
      // Bottom side: the profile hangs below the tip
      // (ledge) in the side-A frame, bands mirrored.
      // A plunge/retract sweeps the union over the
      // tip z-range. Band edges f32 like the reentrant
      // path.
      const shape = profile.cavettoShape;
      const bearing = profile.radiusMm - shape.profile_width_mm;
      const relx = cx - p0sx;
      const rely = cy - p0sy;
      let t = 0;
      if (dds > 0) {
        t = (relx * dxs + rely * dys) / dds;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
      }
      const qx = relx - t * dxs;
      const qy = rely - t * dys;
      const d = Math.sqrt(qx * qx + qy * qy);
      const o = d - bearing;
      if (o > shape.profile_width_mm) return;
      const recShape = {
        width_mm: shape.profile_width_mm,
        height_mm: shape.profile_height_mm,
        arc_radius_mm: shape.arc_radius_mm,
        bottom_fillet_radius_mm: shape.bottom_fillet_radius_mm,
        ledge_mm: shape.ledge_mm,
        top_ledge_mm: shape.top_ledge_mm,
        top_band_mm: shape.top_band_mm,
      };
      const upper = cavettoUpperHeightAtOffsetMm(recShape, o);
      const lower = cavettoLowerHeightAtOffsetMm(recShape, o);
      const zMin = Math.min(p0.z, p0.z + dz);
      const zMax = Math.max(p0.z, p0.z + dz);
      const bands: [number, number][] = side !== "bottom"
        ? [
            ...(lower > 0 ? [[zMin, zMax + lower] as [number, number]] : []),
            [zMin + upper, zMax + shape.profile_height_mm],
          ]
        : [
            [zMin - shape.profile_height_mm, zMax - upper],
            ...(lower > 0 ? [[zMin - lower, zMax] as [number, number]] : []),
          ];
      for (const [bLo, bHi] of bands) {
        const cLo = Math.fround(bLo);
        const cHi = Math.fround(bHi);
        if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
          if (chunk.tier >= MAX_INTERVALS) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
          chunk = promoteChunk(grid, ccx, ccy, (chunk.tier + 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
          if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
        }
      }
      changed++;
      return;
    }
    if (profile.kind === "tonguegroove" && profile.tonguegrooveShape) {
      // Tonguegroove bit set (v428tonguegrooveedge):
      // disc-band form profile — at column offset o
      // from the wall outline (distance to the centre
      // traverse minus the bearing radius) the bit
      // removes exactly the validated void intervals
      // (tongue: two cheek bands; groove: one channel
      // band); tongue/lips between/around them stay.
      // Bottom side: bands mirrored below the tip.
      // A plunge/retract sweeps the union over the
      // tip z-range. Band edges f32 like the
      // reentrant path.
      const shape = profile.tonguegrooveShape;
      const bearing = profile.radiusMm - shape.profile_width_mm;
      const relx = cx - p0sx;
      const rely = cy - p0sy;
      let t = 0;
      if (dds > 0) {
        t = (relx * dxs + rely * dys) / dds;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
      }
      const qx = relx - t * dxs;
      const qy = rely - t * dys;
      const d = Math.sqrt(qx * qx + qy * qy);
      const o = d - bearing;
      if (o > shape.profile_width_mm) return;
      const recShape = {
        joint: shape.joint,
        width_mm: shape.profile_width_mm,
        height_mm: shape.profile_height_mm,
        band_thickness_mm: shape.band_thickness_mm,
        centre_offset_mm: shape.centre_offset_mm,
        face_cheek_mm: shape.face_cheek_mm,
        tip_cheek_mm: shape.tip_cheek_mm,
      };
      const zMin = Math.min(p0.z, p0.z + dz);
      const zMax = Math.max(p0.z, p0.z + dz);
      const bands: [number, number][] =
        tonguegrooveVoidIntervalsAtOffsetMm(recShape, o).map(
          ([a, b]) => side !== "bottom"
            ? [zMin + a, zMax + b] as [number, number]
            : [zMin - b, zMax - a] as [number, number]);
      for (const [bLo, bHi] of bands) {
        const cLo = Math.fround(bLo);
        const cHi = Math.fround(bHi);
        if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
          if (chunk.tier >= MAX_INTERVALS) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
          chunk = promoteChunk(grid, ccx, ccy, (chunk.tier + 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
          if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
        }
      }
      changed++;
      return;
    }
    if (profile.kind === "fingerjoint" && profile.fingerjointShape) {
      // Fingerjoint bit set (v428fingerjointedge):
      // disc-band form profile — at column offset o
      // from the wall outline (distance to the centre
      // traverse minus the bearing radius) the bit
      // removes exactly the validated void intervals
      // (pins: void bands between/around;
      // sockets: channel bands); pins/lands between/around them stay.
      // Bottom side: bands mirrored below the tip.
      // A plunge/retract sweeps the union over the
      // tip z-range. Band edges f32 like the
      // reentrant path.
      const shape = profile.fingerjointShape;
      const bearing = profile.radiusMm - shape.profile_width_mm;
      const relx = cx - p0sx;
      const rely = cy - p0sy;
      let t = 0;
      if (dds > 0) {
        t = (relx * dxs + rely * dys) / dds;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
      }
      const qx = relx - t * dxs;
      const qy = rely - t * dys;
      const d = Math.sqrt(qx * qx + qy * qy);
      const o = d - bearing;
      if (o > shape.profile_width_mm) return;
      const recShape = {
        joint: shape.joint,
        width_mm: shape.profile_width_mm,
        height_mm: shape.profile_height_mm,
        band_width_mm: shape.band_width_mm,
        count: shape.count,
        pitch_mm: shape.pitch_mm,
        centre_offset_mm: shape.centre_offset_mm,
        face_cheek_mm: shape.face_cheek_mm,
        tip_cheek_mm: shape.tip_cheek_mm,
      };
      const zMin = Math.min(p0.z, p0.z + dz);
      const zMax = Math.max(p0.z, p0.z + dz);
      const bands: [number, number][] =
        fingerjointVoidIntervalsAtOffsetMm(recShape, o).map(
          ([a, b]) => side !== "bottom"
            ? [zMin + a, zMax + b] as [number, number]
            : [zMin - b, zMax - a] as [number, number]);
      for (const [bLo, bHi] of bands) {
        const cLo = Math.fround(bLo);
        const cHi = Math.fround(bHi);
        if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
          if (chunk.tier >= MAX_INTERVALS) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
          chunk = promoteChunk(grid, ccx, ccy, (chunk.tier + 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
          if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
        }
      }
      changed++;
      return;
    }
    if (profile.kind === "halflap" && profile.halflapShape) {
      // Halflap bit set (v428halflapedge):
      // disc-band form profile — at column offset o
      // from the wall outline (distance to the centre
      // traverse minus the bearing radius) the bit
      // removes exactly the validated void intervals
      // (the lap-depth waste band); lap material below it stays.
      // Bottom side: bands mirrored below the tip.
      // A plunge/retract sweeps the union over the
      // tip z-range. Band edges f32 like the
      // reentrant path.
      const shape = profile.halflapShape;
      const bearing = profile.radiusMm - shape.profile_width_mm;
      const relx = cx - p0sx;
      const rely = cy - p0sy;
      let t = 0;
      if (dds > 0) {
        t = (relx * dxs + rely * dys) / dds;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
      }
      const qx = relx - t * dxs;
      const qy = rely - t * dys;
      const d = Math.sqrt(qx * qx + qy * qy);
      const o = d - bearing;
      if (o > shape.profile_width_mm) return;
      const recShape = {
        joint: shape.joint,
        width_mm: shape.profile_width_mm,
        height_mm: shape.profile_height_mm,
        lap_thickness_mm: shape.lap_thickness_mm,
        lap_depth_mm: shape.lap_depth_mm,
      };
      const zMin = Math.min(p0.z, p0.z + dz);
      const zMax = Math.max(p0.z, p0.z + dz);
      const bands: [number, number][] =
        halflapVoidIntervalsAtOffsetMm(recShape, o).map(
          ([a, b]) => side !== "bottom"
            ? [zMin + a, zMax + b] as [number, number]
            : [zMin - b, zMax - a] as [number, number]);
      for (const [bLo, bHi] of bands) {
        const cLo = Math.fround(bLo);
        const cHi = Math.fround(bHi);
        if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
          if (chunk.tier >= MAX_INTERVALS) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
          chunk = promoteChunk(grid, ccx, ccy, (chunk.tier + 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
          if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
        }
      }
      changed++;
      return;
    }
    if (profile.kind === "rabbet" && profile.rabbetShape) {
      // Rabbet bit set (v428rabbetedge):
      // disc-band form profile — at column offset o
      // from the wall outline (distance to the centre
      // traverse minus the bearing radius) the bit
      // removes exactly the validated void intervals
      // (the depth waste band); remaining material below it stays.
      // Bottom side: bands mirrored below the tip.
      // A plunge/retract sweeps the union over the
      // tip z-range. Band edges f32 like the
      // reentrant path.
      const shape = profile.rabbetShape;
      const bearing = profile.radiusMm - shape.profile_width_mm;
      const relx = cx - p0sx;
      const rely = cy - p0sy;
      let t = 0;
      if (dds > 0) {
        t = (relx * dxs + rely * dys) / dds;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
      }
      const qx = relx - t * dxs;
      const qy = rely - t * dys;
      const d = Math.sqrt(qx * qx + qy * qy);
      const o = d - bearing;
      if (o > shape.profile_width_mm) return;
      const recShape = {
        joint: shape.joint,
        width_mm: shape.profile_width_mm,
        height_mm: shape.profile_height_mm,
        remaining_thickness_mm: shape.remaining_thickness_mm,
        depth_mm: shape.depth_mm,
      };
      const zMin = Math.min(p0.z, p0.z + dz);
      const zMax = Math.max(p0.z, p0.z + dz);
      const bands: [number, number][] =
        rabbetVoidIntervalsAtOffsetMm(recShape, o).map(
          ([a, b]) => side !== "bottom"
            ? [zMin + a, zMax + b] as [number, number]
            : [zMin - b, zMax - a] as [number, number]);
      for (const [bLo, bHi] of bands) {
        const cLo = Math.fround(bLo);
        const cHi = Math.fround(bHi);
        if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
          if (chunk.tier >= MAX_INTERVALS) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
          chunk = promoteChunk(grid, ccx, ccy, (chunk.tier + 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
          if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
        }
      }
      changed++;
      return;
    }
    if (profile.kind === "bridle" && profile.bridleShape) {
      // Bridle bit set (v428bridleedge): paired
      // cheek discs / channel disc — at column
      // distance d from the axis contour-loop
      // segment the bit removes exactly the
      // validated void intervals (cheek bands /
      // channel band) when d <= dia/2; tenon/lips
      // between/around them stay. Bottom side:
      // bands mirrored below the tip. A plunge/
      // retract sweeps the union over the tip
      // z-range. Band edges f32 like the reentrant
      // path.
      const shape = profile.bridleShape;
      const relx = cx - p0sx;
      const rely = cy - p0sy;
      let t = 0;
      if (dds > 0) {
        t = (relx * dxs + rely * dys) / dds;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
      }
      const qx = relx - t * dxs;
      const qy = rely - t * dys;
      const d = Math.sqrt(qx * qx + qy * qy);
      if (d > profile.radiusMm) return;
      const recShape = {
        joint: shape.joint,
        width_mm: shape.profile_width_mm,
        height_mm: shape.profile_height_mm,
        band_thickness_mm: shape.band_thickness_mm,
        centre_offset_mm: shape.centre_offset_mm,
        face_cheek_mm: shape.face_cheek_mm,
        tip_cheek_mm: shape.tip_cheek_mm,
        span_length_mm: shape.span_length_mm,
        corner_radius_mm: shape.corner_radius_mm,
      };
      const zMin = Math.min(p0.z, p0.z + dz);
      const zMax = Math.max(p0.z, p0.z + dz);
      const bands: [number, number][] =
        bridleVoidIntervalsAtOffsetMm(recShape, 0).map(
          ([a, b]) => side !== "bottom"
            ? [zMin + a, zMax + b] as [number, number]
            : [zMin - b, zMax - a] as [number, number]);
      for (const [bLo, bHi] of bands) {
        const cLo = Math.fround(bLo);
        const cHi = Math.fround(bHi);
        if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
          if (chunk.tier >= MAX_INTERVALS) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
          chunk = promoteChunk(grid, ccx, ccy, (chunk.tier + 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
          if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
            throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
          }
        }
      }
      changed++;
      return;
    }
    if (reentrant) {
      const isDovetail = profile.kind === "dovetail";
      if (isDovetail
        ? !dovetailBandInto(profile, p0sx, p0sy, p0.z, dxs, dys, dz, dds, cx, cy, band, iv)
        : !tslotBandInto(profile, p0sx, p0sy, p0.z, dxs, dys, dz, dds, cx, cy, iv, band)) return;
      // The band edges are f32 in the GPU kernel (WGSL) — round
      // them here so the oracle sees the same edges the GPU
      // sees. Without this, the f64 edge sits a sub-f32 sliver
      // above the f32 lo the band just stored for its own upper
      // piece, and applyBand's loop re-visits that slot in the
      // same call, sees a phantom overlap, and needs a phantom
      // slot — the two-tier climb threw sim_intervals_exceeded
      // on exactly this (band hi 9.831795765616162 vs stored
      // f32 lo 9.831795692443848, a 7e-8 sliver). The GPU cannot
      // see it: its band and its planes are both f32, so the
      // re-visit comparison is exact.
      // Bottom side (v428keyholeslot): moves are in
      // the original frame (tool below the stock), so
      // the head hangs BELOW the tip: the band shifts
      // down by headBottom+headTop from the top-side
      // form. (The side-agnostic band cut the web
      // above a bottom keyhole's floor; flipping about
      // the stock top instead double-counts the
      // approach plunge and removes the web.)
      // Dovetail bottom: the trapezoid hangs below the
      // tip, so the shift is the band height itself
      // (h(d)), not a constant.
      const bandShift = side !== "bottom" ? 0
        : isDovetail ? iv[0]
        : (profile.headBottomMm ?? 0) + (profile.headTopMm ?? 0);
      const cLo = Math.fround(band[0] - bandShift);
      const cHi = Math.fround(band[1] - bandShift);
      // A split that finds no empty slot promotes the chunk and
      // retries (lazy promotion, §5.4 — never a silent truncation).
      if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
        if (chunk.tier >= MAX_INTERVALS) {
          throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
        }
        chunk = promoteChunk(grid, ccx, ccy, (chunk.tier + 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
        if (!applyBand(chunk, localCol, cLo, cHi, grid, gridCol, chunkIdx, rec)) {
          throw new SimIntervalsExceededError(chunkIdx, chunk.tier + 1);
        }
      }
      changed++;
      return;
    }
    if (side === "top") {
      const cut = cutHeightForColumn(profile, p0sx, p0sy, p0.z, p1.z, dxs, dys, dz, dds, rSq, cx, cy, iv);
      if (cut === null) return;
      if (applyTopCut(chunk, localCol, cut, grid, gridCol, chunkIdx, rec)) changed++;
    } else {
      // Bottom side: flip the segment into the flipped frame and
      // run the identical Tier 0 math on the flipped plane.
      // NOTE (F2): flattenToolpaths anchors the first move of a job
      // at clearanceZ ABOVE the stock, and chains every later move
      // from the previous op's end — so a bottom-side op that
      // starts the job (or follows a top-side op) transits through
      // the stock and is simulated here as the gouge it is. The F2
      // generator must anchor bottom ops below the stock (a
      // separate setup after the part flip); the sim does not
      // paper over the transit.
      const cut = cutHeightForColumn(profile, p0sx, p0sy, fp0z, fp1z, dxs, dys, -dz, dds, rSq, cx, cy, iv);
      if (cut === null) return;
      if (applyBottomCut(chunk, localCol, cut, grid, gridCol, chunkIdx, rec)) changed++;
    }
  };
  if (dd < 1e-18) {
    // Vertical (or stationary) move: one disc at the XY.
    for (let j = j0; j <= j1; j++) {
      const cy = y0S + (j + 0.5) * pitchS;
      const ddy = cy - p0sy;
      for (let i = i0; i <= i1; i++) {
        const cx = x0S + (i + 0.5) * pitchS;
        const ddx = cx - p0sx;
        if (ddx * ddx + ddy * ddy > rSq + DS_EPS_Q) continue;
        applyColumn(i, j, cx, cy);
      }
    }
    return changed;
  }
  // Fast scanline loop (v424sweepmath): the general path's hot
  // case — flat tool, top side, non-reentrant, ramping or level —
  // Kookabus heavy slices and the M1 workload. Three changes,
  // all bit-identical (the per-column FP ops are toolIntervalInto
  // + the flat envelopeMin, copied verbatim below; only the loop
  // scaffolding changes):
  // (1) Per row, the swept capsule's cross-section (the exact
  // stadium interval: shaft ∩ foot-range ∪ the two endpoint
  // discs, widened by one column each side) replaces the bbox
  // row — columns outside the capsule pay nothing at all.
  // (2) The chunk is resolved once per 256-column band per row,
  // not per column (two float divisions + chunkIndex per column
  // today); localCol/gridCol advance by 1 within a band.
  // (3) The per-column body is inlined (no closure call, no
  // cutHeightForColumn/toolIntervalInto/envelopeMinScalar/
  // applyTopCut calls, no iv-array traffic) for tier-0 chunks.
  // Tier>0 bands fall back to applyColumn (the multi-slot
  // applyTopCut loop). The row range is a SUPERSET of the
  // columns that can cut: the range is derived from the
  // direct-form disc while toolIntervalInto evaluates the w-form
  // disc, and the two differ by ~1e-9 in disc units — a full
  // column (0.05 mm) of widening covers that by orders of
  // magnitude, plus the tangent-dust band (disc in [-1e-9, 0))
  // and the DS_EPS_T endpoint clamps — and the range uses the
  // tolerance-expanded radius rSqTol (see below), so rows whose
  // strict cross-section is empty but whose tolerance band holds
  // a column are not skipped. Skipped columns provably return
  // false from toolIntervalInto.
  if (!reentrant && side === "top" && profile.kind === "flat") {
    const p0z = p0.z;
    // The row range uses the tolerance-expanded squared radius:
    // the per-column membership tests accept a column within
    // DS_EPS_Q of the tool edge (|q|² <= rSq + DS_EPS_Q on the
    // level path; the disc dust band on the ramp path), so a row
    // whose strict cross-section is empty can still hold columns
    // the per-column test passes (a column exactly at distance R
    // from a segment — sim_oracle's flat top-side job missed 72
    // such columns before this). rSqTol covers both tolerances
    // (the dust band is ~100x narrower than the DS_EPS_Q band in
    // distance terms). The per-column bodies below still use the
    // strict rSq, verbatim.
    const rSqTol = rSq + DS_EPS_Q;
    const sqrtDdRTol = Math.sqrt(rSqTol * dds);
    // (dds*dds)*rSq is loop-invariant (it is the first term of
    // the per-column discPrime) — computed once per segment
    // instead of once per column. Same expression, same value.
    const ddSqRsq = dds * dds * rSq;
    // A level segment's membership test needs 1/dd (cutHeight-
    // ForColumn computes it per column — the value is identical
    // for every column of the segment, so it is hoisted here),
    // and its cut is the constant f32(p0z).
    const invDd = 1 / dds;
    const level = dz === 0;
    const levelCut32 = Math.fround(p0z);
    for (let j = j0; j <= j1; j++) {
      const cy = y0S + (j + 0.5) * pitchS;
      const uy = cy - p0sy;
      // uy*dys and uy*dds are loop-invariant per row (they recur
      // in every column's s/wy and in the foot-range below) —
      // computed once per row. Same expressions, same values.
      const uyDy = uy * dys;
      const uyDd = uy * dds;
      // Row range: the capsule cross-section at height cy.
      let xLo = Infinity;
      let xHi = -Infinity;
      if (dys === 0 || Math.abs(dys) < 1e-9) {
        // (Near-)horizontal segment: [min(p0x,p1x) - s,
        // max(p0x,p1x) + s]. For |dy| < 1e-9 the segment is
        // horizontal to within 1e-9 mm over its length, so the
        // horizontal cross-section covers the true one (and the
        // one-column widening below covers the residual); this
        // also keeps the shaft arithmetic below away from a
        // denormal dy (where (dx·uy)/dy overflows).
        // The half-width carries uy at BOTH ends (v424rangebf):
        // the p1-end disc can cover a row the p0-side range
        // calls empty (uy^2 > rSqTol while uy1^2 < rSqTol) —
        // the |dys| < 1e-9 razor, which skipped a whole row
        // (101 ramp / 138 level columns in sim_range.test.ts).
        // Where it matters (the row near the disc edge, so the
        // segment cannot cross the row height) the endpoint
        // minimum IS the true minimum over the segment; where
        // the segment crosses the row height the residual is
        // ~dys^2, covered by the widening below. When dys = 0
        // the two ends coincide — no change.
        const uy1 = cy - p1sy;
        const s2 = rSqTol - Math.min(uy * uy, uy1 * uy1);
        if (s2 >= 0) {
          const s = Math.sqrt(s2);
          xLo = Math.min(p0sx, p1sx) - s;
          xHi = Math.max(p0sx, p1sx) + s;
        }
      } else {
        // Shaft: points at height cy within R of the segment
        // LINE, with the perpendicular foot on the segment.
        const xc = p0sx + (dxs * uy) / dys;
        const hw = sqrtDdRTol / Math.abs(dys);
        let sLo = xc - hw;
        let sHi = xc + hw;
        if (dxs === 0) {
          // Vertical segment: the foot parameter is independent
          // of x — the shaft applies only when the row crosses
          // the segment's span.
          const t = uy / dys;
          if (t < 0 || t > 1) { sLo = Infinity; sHi = -Infinity; }
        } else {
          // Foot parameter t(x) in [0, 1].
          const xT0 = p0sx - uyDy / dxs;
          const xT1 = p0sx + (dds - uyDy) / dxs;
          const tLo = Math.min(xT0, xT1);
          const tHi = Math.max(xT0, xT1);
          sLo = Math.max(sLo, tLo);
          sHi = Math.min(sHi, tHi);
        }
        if (sLo <= sHi) { xLo = sLo; xHi = sHi; }
        // Endpoint discs.
        const d02 = rSqTol - uy * uy;
        if (d02 >= 0) {
          const s0 = Math.sqrt(d02);
          xLo = Math.min(xLo, p0sx - s0);
          xHi = Math.max(xHi, p0sx + s0);
        }
        const uy1 = cy - p1sy;
        const d12 = rSqTol - uy1 * uy1;
        if (d12 >= 0) {
          const s1 = Math.sqrt(d12);
          xLo = Math.min(xLo, p1sx - s1);
          xHi = Math.max(xHi, p1sx + s1);
        }
      }
      if (xLo > xHi) continue;
      // One column of widening each side (see the note above).
      let iLo = colOf(xLo, x0) - 1;
      let iHi = colOf(xHi, x0) + 1;
      if (iLo < i0) iLo = i0;
      if (iHi > i1) iHi = i1;
      if (iLo > iHi) continue;
      const ccy = (j / CHUNK_COLS) | 0;
      const ccxLo = (iLo / CHUNK_COLS) | 0;
      const ccxHi = (iHi / CHUNK_COLS) | 0;
      for (let ccx = ccxLo; ccx <= ccxHi; ccx++) {
        const bandLo = Math.max(iLo, ccx * CHUNK_COLS);
        const bandHi = Math.min(iHi, (ccx + 1) * CHUNK_COLS - 1);
        const chunkIdx = chunkIndex(grid, ccx, ccy);
        let chunk = grid.chunks[chunkIdx];
        if (!chunk) {
          chunk = allocateChunk(grid, ccx, ccy, 0);
        }
        if (chunk.tier !== 0) {
          // Tier>0 band: the existing path (multi-slot apply).
          for (let i = bandLo; i <= bandHi; i++) {
            const cx = x0S + (i + 0.5) * pitchS;
            applyColumn(i, j, cx, cy);
          }
          continue;
        }
        const plane0 = chunk.planes[0];
        let localCol = (j - ccy * CHUNK_COLS) * CHUNK_COLS + (bandLo - ccx * CHUNK_COLS);
        let gridCol = j * nx + bandLo;
        // The level/ramp dispatch is per band (256 columns), not
        // per column: a per-column branch on the loop-invariant
        // level flag costs ~1.7x on the ramp loop (m2_m1b/c vs
        // m2_m1). Each inner loop below is the verbatim per-column
        // math for its case (see the fast-loop note above).
        if (level) {
          for (let i = bandLo; i <= bandHi; i++) {
            const cx = x0S + (i + 0.5) * pitchS;
            const ux = cx - p0sx;
            // cutHeightForColumn, flat level branch, verbatim.
            let t = (ux * dxs + uyDy) * invDd;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const qx = ux - dxs * t;
            const qy = uy - dys * t;
            if (qx * qx + qy * qy <= rSq + DS_EPS_Q) {
              // applyTopCut, tier-0 branch, verbatim (the cut
              // is the constant f32(p0z) here).
              const hi = plane0[localCol];
              if (levelCut32 < hi) {
                if (rec) recordIntervalWrite(rec, chunkIdx, localCol, 1, gridCol, hi);
                plane0[localCol] = levelCut32;
                changed++;
              }
            }
            localCol++;
            gridCol++;
          }
        } else {
          for (let i = bandLo; i <= bandHi; i++) {
            const cx = x0S + (i + 0.5) * pitchS;
            const ux = cx - p0sx;
            // toolIntervalInto, verbatim (w-form disc, tangent
            // dust branch, endpoint clamps) — sim.ts:383. ta/tb
            // stay at their initial (invalid) values when the
            // column is outside the tool.
            const s = ux * dxs + uyDy;
            const wx = ux * dds - dxs * s;
            const wy = uyDd - dys * s;
            const discPrime = ddSqRsq - (wx * wx + wy * wy);
            const disc = discPrime / dds;
            let ta = 0;
            let tb = -1;
            if (disc < 0) {
              if (disc >= -1e-9) {
                let t = s / dds;
                if (t > 1 && t <= 1 + DS_EPS_T) t = 1;
                else if (t < 0 && t >= -DS_EPS_T) t = 0;
                if (t >= 0 && t <= 1) { ta = t; tb = t; }
              }
            } else {
              const root = Math.sqrt(Math.max(0, disc));
              ta = (s - root) / dds;
              tb = (s + root) / dds;
              if (ta > 1 && ta <= 1 + DS_EPS_T) ta = 1;
              if (tb < 0 && tb >= -DS_EPS_T) tb = 0;
              ta = Math.max(0, ta);
              tb = Math.min(1, tb);
            }
            if (tb >= ta) {
              // envelopeMinScalar, flat branch, verbatim.
              const cut = Math.min(p0z + dz * ta, p0z + dz * tb);
              // applyTopCut, tier-0 branch, verbatim.
              const cut32 = Math.fround(cut);
              const hi = plane0[localCol];
              if (cut32 < hi) {
                if (rec) recordIntervalWrite(rec, chunkIdx, localCol, 1, gridCol, hi);
                plane0[localCol] = cut32;
                changed++;
              }
            }
            localCol++;
            gridCol++;
          }
        }
      }
    }
    return changed;
  }
  // General / fast paths share the column loop; the cut height is
  // per-column (the fast path's membership-only test is the
  // general path with a flat level segment — the oracle keeps the
  // same three branches as sweepSegment for bit-agreement with the
  // heightfield oracle on Tier 0).
  for (let j = j0; j <= j1; j++) {
    const cy = y0S + (j + 0.5) * pitchS;
    for (let i = i0; i <= i1; i++) {
      const cx = x0S + (i + 0.5) * pitchS;
      applyColumn(i, j, cx, cy);
    }
  }
  return changed;
}

/** The cut height for one column under one segment, or null when
 * the column is outside the tool. The heightfield sweep's math
 * (vertical disc / flat level fast path / general tool-interval +
 * envelope-min), factored out so the interval oracle shares it.
 * Scalar form (v424sweep): every input is a scalar, the squared
 * DS-split radius is passed in (the caller splits it once per
 * segment), and the tool interval is written into the caller-owned
 * `iv` scratch — so the per-column call allocates NOTHING. The
 * old form split the radius from the profile on every column (1
 * array), allocated the tool interval (1 array), and closed over
 * zAt/f in envelopeMin (1-2 closures) — 4 objects per bbox column
 * on the general path. The arithmetic is unchanged.
 * Exported for the sim_range brute-force oracle (v426seekresid):
 * the oracle evaluates THIS function over the full bbox instead of
 * transcribing it, so the per-column math cannot drift between
 * oracle and production; the guard's subject is the fast loop's
 * row range (and its deliberate inline copy of this math), which
 * the full-bbox walk bypasses. */
export function cutHeightForColumn(
  profile: ToolProfile,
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
    const zMin = Math.min(p0z, p1z);
    return profile.kind === "flat" || profile.kind === "t-slot" || profile.kind === "dovetail"
      ? zMin : zMin + profile.heightAt(Math.sqrt(d2));
  }
  if ((profile.kind === "flat" || profile.kind === "t-slot" || profile.kind === "dovetail") && dz === 0) {
    const invDd = 1 / dd;
    let t = (ux * dx + uy * dy) * invDd;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = ux - dx * t;
    const qy = uy - dy * t;
    if (qx * qx + qy * qy > rSq + DS_EPS_Q) return null;
    return p0z;
  }
  if (!toolIntervalInto(ux, uy, dx, dy, dd, rSq, iv)) return null;
  return envelopeMinScalar(profile, iv[0], iv[1], p0x, p0y, p0z, dx, dy, dz, cx, cy);
}

/** Build an interval grid for a prepared sim (all chunks
 * unallocated — the pre-pass allocates, §5.1; the oracle
 * allocates lazily on first touch, §5.4). */
export function prepareSimGrid(prep: PreparedSim): SimGrid {
  return createSimGrid(prep.stock, prep.pitch.pitch_mm, prep.pitch.nx, prep.pitch.ny);
}

/** Simulate flat moves [startMove, endMove) into an interval grid
 * (cut order) — the interval oracle's range driver, mirroring
 * simulateRange (same arc sampling, same cancellation cadence).
 * Returns the run stats. */
export function simulateRangeIntervals(
  grid: SimGrid,
  flat: FlatToolpaths,
  tools: Map<string, ToolProfile>,
  startMove: number,
  endMove: number,
  recorder?: IntervalRecorder | null,
  signal?: AbortSignal | null,
): SimStats {
  const stats: SimStats = { movesSimulated: 0, loweredWrites: 0 };
  const end = Math.max(startMove, Math.min(endMove, flat.moves.length));
  for (let mi = Math.max(0, startMove); mi < end; mi++) {
    if ((mi & 1023) === 0) throwIfCancelled(signal);
    const m: FlatMove = flat.moves[mi];
    const op = flat.operations[m.opIndex];
    const tool = tools.get(op.toolId);
    if (!tool) {
      throw new Error(`tool ${op.toolId} is used by the toolpaths but has no resolved profile`);
    }
    const side: CutSide = op.side === "bottom" ? "bottom" : "top";
    let stepDeg = 2;
    if (m.t === "arc" && m.radius != null && m.radius > 0) {
      stepDeg = arcStepDeg(m.radius, grid.pitchMm);
    }
    const pts = sampleMove(m, stepDeg);
    for (let k = 0; k + 1 < pts.length; k++) {
      stats.loweredWrites += sweepSegmentIntervals(grid, pts[k], pts[k + 1], tool, side, recorder);
    }
    stats.movesSimulated++;
  }
  return stats;
}

/** Simulate every move of a prepared job into an interval grid. */
export function simulateAllIntervals(prep: PreparedSim, grid?: SimGrid): { grid: SimGrid; stats: SimStats } {
  const g = grid ?? prepareSimGrid(prep);
  const stats = simulateRangeIntervals(g, prep.flat, prep.tools, 0, prep.flat.moves.length);
  return { grid: g, stats };
}

// ---------------------------------------------------------------- run

export type PreparedSim = {
  stock: StockSpec;
  pitch: PitchChoice;
  grid: DexelGrid;
  flat: FlatToolpaths;
  tools: Map<string, ToolProfile>;
  smallestToolDiaMm: number;
};

/** Prepare a job for simulation: stock + pitch + grid + flattened
 * toolpaths + resolved tool table. Throws on a job without a v1
 * toolpaths section, on a tool the plan does not name, or on a job
 * with no determinable stock. Pure except for the throw — the
 * caller owns the job object. */
/** Prepare a sim from a job: flatten the toolpaths, build the tool
 * table, choose the pitch, create the grid. geomBounds (the DXF
 * geometry bounds, when the caller has them) places the stock so
 * it contains the geometry; without them the stock is anchored at
 * (0,0). */
/** prepareSim without the flattened moves or the grid
 * (v428kookabusgcodeoom): stock + pitch + tool table only, for
 * callers that stream moves through simulateFlatMoveStream
 * instead of materialising the flat array (the G-code
 * round-trip on a 1.5M-move job). Tool ids come from the
 * operations in first-seen order — the same set/order
 * flattenToolpaths' metas carry — so the tool table and
 * smallest-tool pitch inputs are identical. Move-level
 * validation (finite coords, arc radius) happens when the
 * caller streams the moves, not here. */
export type PreparedSimMeta = {
  stock: StockSpec;
  pitch: PitchChoice;
  tools: Map<string, ToolProfile>;
  smallestToolDiaMm: number;
};
export function prepareSimMeta(
  job: Record<string, unknown>,
  geomBounds?: GeomBounds | null,
): PreparedSimMeta {
  const tp = job.toolpaths as Parameters<typeof flattenToolpaths>[0] | undefined;
  if (!tp || typeof tp !== "object") {
    throw new Error("job has no toolpaths section — run `camwise toolpaths` first");
  }
  if (tp.version !== 1 || !Array.isArray(tp.operations)) {
    throw new Error("toolpaths section is not a version-1 section");
  }
  const plan = job.tool_plan as { chosen?: unknown; plans?: { id?: unknown; tools?: PlanToolIn[] }[] } | undefined;
  const chosen = typeof plan?.chosen === "string" ? plan.chosen : null;
  const planEntry = (plan?.plans ?? []).find((p) => p.id === chosen);
  if (!planEntry || !Array.isArray(planEntry.tools)) {
    throw new Error(`job names no chosen plan with tools (chosen=${JSON.stringify(chosen)})`);
  }
  const toolIds = [...new Set(tp.operations.map((op) => op.tool_id))];
  const tools = toolTableFromPlan(planEntry.tools, toolIds);
  let smallest = Infinity;
  for (const t of tools.values()) smallest = Math.min(smallest, t.diameterMm);
  if (!Number.isFinite(smallest)) {
    throw new Error("job uses no tools — nothing to simulate");
  }
  const stock = stockSpecFromJob(job, geomBounds);
  const pitch = choosePitch(stock, smallest);
  return { stock, pitch, tools, smallestToolDiaMm: smallest };
}

export function prepareSim(job: Record<string, unknown>, geomBounds?: GeomBounds | null): PreparedSim {
  const tp = job.toolpaths as Parameters<typeof flattenToolpaths>[0] | undefined;
  if (!tp || typeof tp !== "object") {
    throw new Error("job has no toolpaths section — run `camwise toolpaths` first");
  }
  const flat = flattenToolpaths(tp);
  const plan = job.tool_plan as { chosen?: unknown; plans?: { id?: unknown; tools?: PlanToolIn[] }[] } | undefined;
  const chosen = typeof plan?.chosen === "string" ? plan.chosen : null;
  const planEntry = (plan?.plans ?? []).find((p) => p.id === chosen);
  if (!planEntry || !Array.isArray(planEntry.tools)) {
    throw new Error(`job names no chosen plan with tools (chosen=${JSON.stringify(chosen)})`);
  }
  const toolIds = [...new Set(flat.operations.map((op) => op.toolId))];
  const tools = toolTableFromPlan(planEntry.tools, toolIds);
  let smallest = Infinity;
  for (const t of tools.values()) smallest = Math.min(smallest, t.diameterMm);
  if (!Number.isFinite(smallest)) {
    throw new Error("job uses no tools — nothing to simulate");
  }
  const stock = stockSpecFromJob(job, geomBounds);
  const pitch = choosePitch(stock, smallest);
  const grid = createGrid(stock, pitch);
  return { stock, pitch, grid, flat, tools, smallestToolDiaMm: smallest };
}

/** Simulate flat moves [startMove, endMove) into the grid (cut
 * order). Arcs are sampled from the true circle at a sagitta-bounded
 * step: the step angle is chosen per arc so the chord sagitta stays
 * under pitch/4 (0.0125 mm at 0.05 mm pitch), clamped to [0.5, 10]
 * deg — small arcs take big steps, big arcs take small ones, and the
 * chord error never approaches the verification tolerance. Returns
 * the run stats for the range. The caller loops over operations
 * (flat.operations[].startMove/endMove) when it wants to yield
 * between operations — the engine itself never yields.
 *
 * `recorder` (V3.5, optional): when given, every lowering in this
 * range is recorded into the current chunk (see DeltaRecorder) —
 * the seek builder passes one recorder per chunk. A run without a
 * recorder is the V3.4 behaviour, unchanged. */
export function simulateRange(
  grid: DexelGrid,
  flat: FlatToolpaths,
  tools: Map<string, ToolProfile>,
  startMove: number,
  endMove: number,
  recorder?: DeltaRecorder | null,
  signal?: AbortSignal | null,
): SimStats {
  const stats: SimStats = { movesSimulated: 0, loweredWrites: 0 };
  const end = Math.max(startMove, Math.min(endMove, flat.moves.length));
  for (let mi = Math.max(0, startMove); mi < end; mi++) {
    // Cancellation lands every 1024 moves (V4.10 slice C): the
    // sweep is one synchronous call, so without this a cancel
    // during a Kookabus sim would wait out the whole sweep.
    if ((mi & 1023) === 0) throwIfCancelled(signal);
    const m: FlatMove = flat.moves[mi];
    const op = flat.operations[m.opIndex];
    const tool = tools.get(op.toolId);
    if (!tool) {
      throw new Error(`tool ${op.toolId} is used by the toolpaths but has no resolved profile`);
    }
    let stepDeg = 2;
    if (m.t === "arc" && m.radius != null && m.radius > 0) {
      stepDeg = arcStepDeg(m.radius, grid.pitchMm);
    }
    const pts = sampleMove(m, stepDeg);
    for (let k = 0; k + 1 < pts.length; k++) {
      stats.loweredWrites += sweepSegment(grid, pts[k], pts[k + 1], tool, recorder);
    }
    stats.movesSimulated++;
  }
  return stats;
}

/** Simulate a stream of flattened moves into the grid, in cut
 * order (v428kookabusgcodeoom): the same sweep, arc sampling
 * and cancellation cadence as simulateRange, but moves arrive
 * from an iterable (iterateFlatMoves over the job, or the
 * G-code parser's move stream) so a 1.5M-move job never
 * materialises a flat array beside the job and parsed copies.
 * Each entry names its tool; a tool with no resolved profile
 * throws, exactly as simulateRange. */
export function simulateFlatMoveStream(
  grid: DexelGrid,
  stream: Iterable<{ move: FlatMove; toolId: string }>,
  tools: Map<string, ToolProfile>,
  signal?: AbortSignal | null,
): SimStats {
  const stats: SimStats = { movesSimulated: 0, loweredWrites: 0 };
  let mi = 0;
  for (const { move: m, toolId } of stream) {
    if ((mi & 1023) === 0) throwIfCancelled(signal);
    const tool = tools.get(toolId);
    if (!tool) {
      throw new Error(`tool ${toolId} is used by the toolpaths but has no resolved profile`);
    }
    let stepDeg = 2;
    if (m.t === "arc" && m.radius != null && m.radius > 0) {
      stepDeg = arcStepDeg(m.radius, grid.pitchMm);
    }
    const pts = sampleMove(m, stepDeg);
    for (let k = 0; k + 1 < pts.length; k++) {
      stats.loweredWrites += sweepSegment(grid, pts[k], pts[k + 1], tool);
    }
    stats.movesSimulated++;
    mi++;
  }
  return stats;
}

/** Stream a job's own toolpaths into the grid (the toolpath
 * side of the round-trip): iterateFlatMoves + the sweep
 * above, O(1) extra memory over the job itself. Returns the
 * move count streamed. */
export function simulateJobToolpathsStream(
  grid: DexelGrid,
  job: Record<string, unknown>,
  tools: Map<string, ToolProfile>,
  signal?: AbortSignal | null,
): number {
  const tp = job.toolpaths as Parameters<typeof flattenToolpaths>[0];
  const stats = simulateFlatMoveStream(
    grid,
    (function* () {
      for (const { move, op } of iterateFlatMoves(tp)) {
        yield { move, toolId: op.toolId };
      }
    })(),
    tools,
    signal,
  );
  return stats.movesSimulated;
}

/** Simulate every move of a prepared job. */
export function simulateAll(prep: PreparedSim): SimStats {
  return simulateRange(prep.grid, prep.flat, prep.tools, 0, prep.flat.moves.length);
}

// ---------------------------------------------------------------- mesh

export type StockMesh = {
  positions: Float32Array;
  indices: Uint32Array;
  /** Grid stride used for the top surface (1 = every column). */
  stride: number;
  vertexCount: number;
  triangleCount: number;
};

/** The simmed stock as a render mesh: the top heightfield (at an
 * adaptive stride so the vertex count stays under maxVerts), skirts
 * down to Z=0 on all four sides, and a single bottom quad — so the
 * stock reads as a solid in the 3D view, not a floating sheet.
 * Positions are job coordinates (mm), Z=0 at the stock bottom. */
export function dexelToMesh(grid: DexelGrid, maxVerts = 120_000): StockMesh {
  const { nx, ny, pitchMm: pitch, x0, y0, heights } = grid;
  let stride = 1;
  const vertsAt = (s: number) =>
    (Math.floor((nx - 1) / s) + 1) * (Math.floor((ny - 1) / s) + 1);
  while (vertsAt(stride) > maxVerts && stride < 64) stride *= 2;
  const cols = Math.floor((nx - 1) / stride) + 1;
  const rows = Math.floor((ny - 1) / stride) + 1;
  const positions: number[] = [];
  const indices: number[] = [];
  // Top surface.
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const gi = Math.min(nx - 1, i * stride);
      const gj = Math.min(ny - 1, j * stride);
      positions.push(
        x0 + (gi + 0.5) * pitch,
        y0 + (gj + 0.5) * pitch,
        heights[gj * nx + gi],
      );
    }
  }
  const topIndex = (i: number, j: number) => j * cols + i;
  for (let j = 0; j + 1 < rows; j++) {
    for (let i = 0; i + 1 < cols; i++) {
      const a = topIndex(i, j), b = topIndex(i + 1, j);
      const c = topIndex(i, j + 1), d = topIndex(i + 1, j + 1);
      indices.push(a, b, d, a, d, c);
    }
  }
  let nextVert = rows * cols;
  // Skirts: each side is a strip from the top edge down to Z=0.
  const skirt = (edge: { x: number; y: number; z: number }[]) => {
    const base = nextVert;
    for (const p of edge) positions.push(p.x, p.y, p.z);
    for (const p of edge) positions.push(p.x, p.y, 0);
    nextVert += edge.length * 2;
    for (let k = 0; k + 1 < edge.length; k++) {
      const t0 = base + k, t1 = base + k + 1;
      const b0 = base + edge.length + k, b1 = base + edge.length + k + 1;
      indices.push(t0, b0, b1, t0, b1, t1);
    }
  };
  const edgePts = (fixed: "x" | "y", at: number, count: number): { x: number; y: number; z: number }[] => {
    const out: { x: number; y: number; z: number }[] = [];
    for (let k = 0; k < count; k++) {
      const gi = fixed === "x" ? at : Math.min(nx - 1, k * stride);
      const gj = fixed === "y" ? at : Math.min(ny - 1, k * stride);
      out.push({
        x: x0 + (gi + 0.5) * pitch,
        y: y0 + (gj + 0.5) * pitch,
        z: heights[gj * nx + gi],
      });
    }
    return out;
  };
  skirt(edgePts("y", 0, cols));
  skirt(edgePts("y", ny - 1, cols));
  skirt(edgePts("x", 0, rows));
  skirt(edgePts("x", nx - 1, rows));
  // Bottom: one quad at Z=0.
  const bBase = nextVert;
  positions.push(
    x0, y0, 0,
    x0 + nx * pitch, y0, 0,
    x0 + nx * pitch, y0 + ny * pitch, 0,
    x0, y0 + ny * pitch, 0,
  );
  nextVert += 4;
  indices.push(bBase, bBase + 2, bBase + 1, bBase, bBase + 3, bBase + 2);
  return {
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
    stride,
    vertexCount: nextVert,
    triangleCount: indices.length / 3,
  };
}
