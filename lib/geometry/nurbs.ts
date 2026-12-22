// NURBS surface evaluation (V4.15) — the shared evaluator for ball-nose
// finishing.
//
// The classifier carries a detected sculpted surface as its NURBS data
// (the kernel's surfaceData bspline branch: degrees, poles, knots,
// multiplicities, weights, periodic flags — the occt-wasm
// NurbsSurfaceData shape). Everything downstream — the toolpath
// generator (tool centre = surface point + outward normal x R), the
// sim verifier (the intended-floor map over the surface), and the
// layout pole transform — reads the surface through this module, so the
// surface is evaluated in ONE place and the generator and the verifier
// cannot disagree about where the surface is.
//
// Method: The NURBS Book (Piegl & Tiller), algorithms A2.1 (findSpan),
// A2.2 (basisFuns) and A2.3 (dersBasisFuns) — the rational surface
// evaluated in homogeneous form, derivatives by the quotient rule.
// No kernel dependency: this is pure TypeScript, so the generator and
// the verifier can use it without an OCCT session.

import type { NurbsSurfaceData, Vec3 } from "../kernel/index.ts";

export type { Vec3 } from "../kernel/index.ts";

/** A surface point with its first partials and unit normal. */
export interface SurfacePoint {
  /** The surface point S(u, v). */
  point: Vec3;
  /** dS/du. */
  du: Vec3;
  /** dS/dv. */
  dv: Vec3;
  /** Unit normal du x dv / |du x dv| — {x:0,y:0,z:0} where the partials
   * are (numerically) parallel, i.e. the normal is undefined there.
   * The sign follows the parametrisation; the caller flips it against
   * the face's oriented normal (see nurbsSurfacePointOriented). */
  normal: Vec3;
}

/** Expand a knot list + multiplicities into the full knot vector. */
export function expandKnots(knots: number[], multiplicities: number[]): number[] {
  if (knots.length !== multiplicities.length) {
    throw new Error(
      `NURBS knot/multiplicity length mismatch: ${knots.length} knots, ${multiplicities.length} multiplicities`,
    );
  }
  const out: number[] = [];
  for (let i = 0; i < knots.length; i++) {
    const m = multiplicities[i]!;
    if (!Number.isFinite(m) || m < 1 || Math.floor(m) !== m) {
      throw new Error(`NURBS multiplicity ${m} at knot ${i} is not a positive integer`);
    }
    for (let k = 0; k < m; k++) out.push(knots[i]!);
  }
  return out;
}

/** A2.1: the knot span index for u in [U[p], U[n+1]]. n = #poles - 1. */
function findSpan(n: number, p: number, u: number, U: number[]): number {
  if (u >= U[n + 1]!) return n;
  if (u <= U[p]!) return p;
  let low = p;
  let high = n + 1;
  let mid = Math.floor((low + high) / 2);
  while (u < U[mid]! || u >= U[mid + 1]!) {
    if (u < U[mid]!) high = mid;
    else low = mid;
    mid = Math.floor((low + high) / 2);
  }
  return mid;
}

/** A2.2: the non-vanishing basis functions N[i-p..i] at u. */
function basisFuns(span: number, u: number, p: number, U: number[]): number[] {
  const N = new Array<number>(p + 1).fill(0);
  const left = new Array<number>(p + 1).fill(0);
  const right = new Array<number>(p + 1).fill(0);
  N[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[span + 1 - j]!;
    right[j] = U[span + j]! - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const temp = N[r]! / (right[r + 1]! + left[j - r]!);
      N[r] = saved + right[r + 1]! * temp;
      saved = left[j - r]! * temp;
    }
    N[j] = saved;
  }
  return N;
}

/**
 * First derivative of the degree-p basis functions from the degree
 * (p-1) basis functions (Piegl & Tiller eq. 2.7): dN[i]/du =
 * p * ( N[i]_{p-1} / (U[i+p+1] - U[i+1]) - N[i+1]_{p-1} /
 * (U[i+p+2] - U[i+2]) ), where N[*]_{p-1} are the degree-(p-1)
 * basis functions over the same knot vector.
 */
function derivativeFromLowerDegree(span: number, u: number, p: number, U: number[]): number[] {
  if (p === 0) return [0];
  const low = basisFuns(span, u, p - 1, U); // N[span-(p-1) .. span] at degree p-1
  const dN: number[] = [];
  for (let i = 0; i <= p; i++) {
    const idx = span - p + i; // control-point index of N[i]
    // 0-based form of Piegl & Tiller eq. 2.7:
    //   dN[idx]/du = p * ( N[idx]_{p-1} / (U[idx+p] - U[idx])
    //                  - N[idx+1]_{p-1} / (U[idx+p+1] - U[idx+1]) )
    const denomA = U[idx + p]! - U[idx]!;
    const denomB = U[idx + p + 1]! - U[idx + 1]!;
    // low[j] is N[span-(p-1)+j] at degree p-1; N[idx] is low[i-1]
    // (i=0 -> absent, 0) and N[idx+1] is low[i].
    const nA = i === 0 ? 0 : low[i - 1]!;
    const nB = i === p ? 0 : low[i]!;
    const termA = denomA === 0 ? 0 : nA / denomA;
    const termB = denomB === 0 ? 0 : nB / denomB;
    dN.push(p * (termA - termB));
  }
  return dN;
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}
function norm(a: Vec3): number {
  return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
}

/**
 * Evaluate the rational NURBS surface at (u, v) — point, first
 * partials, and unit normal. The parameter is clamped into the
 * surface's domain (the first/last knot) so a sample on the patch
 * boundary does not fall outside the knot vector.
 */
export function nurbsSurfacePoint(data: NurbsSurfaceData, u: number, v: number): SurfacePoint {
  const pU = data.degreeU;
  const pV = data.degreeV;
  const poles = data.poles;
  const nU = poles.length - 1;
  const nV = poles[0]!.length - 1;
  const U = expandKnots(data.knotsU, data.multiplicitiesU);
  const V = expandKnots(data.knotsV, data.multiplicitiesV);
  const uClamped = Math.min(Math.max(u, U[pU]!), U[nU + 1]!);
  const vClamped = Math.min(Math.max(v, V[pV]!), V[nV + 1]!);
  const spanU = findSpan(nU, pU, uClamped, U);
  const spanV = findSpan(nV, pV, vClamped, V);
  const uBasis = {
    span: spanU,
    n: basisFuns(spanU, uClamped, pU, U),
    dn: derivativeFromLowerDegree(spanU, uClamped, pU, U),
  };
  const vBasis = {
    span: spanV,
    n: basisFuns(spanV, vClamped, pV, V),
    dn: derivativeFromLowerDegree(spanV, vClamped, pV, V),
  };
  return evalWithBases(data, uBasis, vBasis);
}

/** One direction's basis functions at a parameter value. */
export interface BasisSet {
  span: number;
  /** The non-vanishing basis functions N[span-p..span]. */
  n: number[];
  /** Their first derivatives. */
  dn: number[];
}

/**
 * Evaluate the surface from precomputed basis sets — the inner loop
 * of the grid evaluator (nurbsSurfaceGrid): the basis functions are
 * computed once per grid line, not once per grid point, so a dense
 * UV grid costs ~42 multiply-adds per point instead of four basis
 * derivations plus knot expansion.
 */
export function evalWithBases(data: NurbsSurfaceData, uBasis: BasisSet, vBasis: BasisSet): SurfacePoint {
  const pU = data.degreeU;
  const pV = data.degreeV;
  const poles = data.poles;
  const w = (i: number, j: number): number => data.weights?.[i]?.[j] ?? 1;
  const P = (i: number, j: number): Vec3 => poles[i]![j]!;
  // Homogeneous sums: A = sum N_i N_j w P, W = sum N_i N_j w,
  // and the same with dN in u / in v.
  let W = 0;
  let Wu = 0;
  let Wv = 0;
  let Ax = 0;
  let Ay = 0;
  let Az = 0;
  let Aux = 0;
  let Auy = 0;
  let Auz = 0;
  let Avx = 0;
  let Avy = 0;
  let Avz = 0;
  for (let a = 0; a <= pU; a++) {
    const i = uBasis.span - pU + a;
    for (let b = 0; b <= pV; b++) {
      const j = vBasis.span - pV + b;
      const wij = w(i, j);
      const Pij = P(i, j);
      const bU = uBasis.n[a]!;
      const bV = vBasis.n[b]!;
      const dbu = uBasis.dn[a]!;
      const dbv = vBasis.dn[b]!;
      const c = bU * bV * wij;
      W += c;
      Wu += dbu * bV * wij;
      Wv += bU * dbv * wij;
      Ax += c * Pij.x;
      Ay += c * Pij.y;
      Az += c * Pij.z;
      Aux += dbu * bV * wij * Pij.x;
      Auy += dbu * bV * wij * Pij.y;
      Auz += dbu * bV * wij * Pij.z;
      Avx += bU * dbv * wij * Pij.x;
      Avy += bU * dbv * wij * Pij.y;
      Avz += bU * dbv * wij * Pij.z;
    }
  }
  const point: Vec3 = { x: Ax / W, y: Ay / W, z: Az / W };
  const du: Vec3 = {
    x: (Aux - point.x * Wu) / W,
    y: (Auy - point.y * Wu) / W,
    z: (Auz - point.z * Wu) / W,
  };
  const dv: Vec3 = {
    x: (Avx - point.x * Wv) / W,
    y: (Avy - point.y * Wv) / W,
    z: (Avz - point.z * Wv) / W,
  };
  const n = cross(du, dv);
  const len = norm(n);
  const normal: Vec3 = len < 1e-12 ? { x: 0, y: 0, z: 0 } : { x: n.x / len, y: n.y / len, z: n.z / len };
  return { point, du, dv, normal };
}

/**
 * Evaluate the surface on a tensor UV grid — rows indexed by vs,
 * columns by us — with the basis functions hoisted per grid line.
 * The grid evaluator is the sampling path (sampleSurfaceColumns and
 * the toolpath generator both build their grids first, then evaluate
 * once); the per-point nurbsSurfacePoint is the probe path.
 */
export function nurbsSurfaceGrid(
  data: NurbsSurfaceData,
  us: number[],
  vs: number[],
): SurfacePoint[][] {
  const pU = data.degreeU;
  const pV = data.degreeV;
  const poles = data.poles;
  const nU = poles.length - 1;
  const nV = poles[0]!.length - 1;
  const U = expandKnots(data.knotsU, data.multiplicitiesU);
  const V = expandKnots(data.knotsV, data.multiplicitiesV);
  const uBases = us.map((u) => {
    const uc = Math.min(Math.max(u, U[pU]!), U[nU + 1]!);
    const span = findSpan(nU, pU, uc, U);
    return {
      span,
      n: basisFuns(span, uc, pU, U),
      dn: derivativeFromLowerDegree(span, uc, pU, U),
    };
  });
  const vBases = vs.map((v) => {
    const vc = Math.min(Math.max(v, V[pV]!), V[nV + 1]!);
    const span = findSpan(nV, pV, vc, V);
    return {
      span,
      n: basisFuns(span, vc, pV, V),
      dn: derivativeFromLowerDegree(span, vc, pV, V),
    };
  });
  return vBases.map((vb) => uBases.map((ub) => evalWithBases(data, ub, vb)));
}

/**
 * Evaluate the surface point with the normal oriented to agree with
 * the face's oriented normal (the classifier's FaceRec.normal at the
 * face centre). The NURBS parametrisation's normal (du x dv) points
 * either way depending on the pole order; the tool offset must go
 * AWAY from the solid, i.e. along the oriented normal.
 */
export function nurbsSurfacePointOriented(
  data: NurbsSurfaceData,
  u: number,
  v: number,
  orientedNormal: Vec3,
): SurfacePoint {
  const sp = nurbsSurfacePoint(data, u, v);
  if (sp.normal.x === 0 && sp.normal.y === 0 && sp.normal.z === 0) return sp;
  const dot =
    sp.normal.x * orientedNormal.x + sp.normal.y * orientedNormal.y + sp.normal.z * orientedNormal.z;
  if (dot < 0) {
    return {
      point: sp.point,
      du: sp.du,
      dv: sp.dv,
      normal: { x: -sp.normal.x, y: -sp.normal.y, z: -sp.normal.z },
    };
  }
  return sp;
}

/** The UV domain of a NURBS surface: [uMin, uMax] x [vMin, vMax]. */
export function nurbsUvDomain(data: NurbsSurfaceData): [number, number, number, number] {
  const U = expandKnots(data.knotsU, data.multiplicitiesU);
  const V = expandKnots(data.knotsV, data.multiplicitiesV);
  return [U[data.degreeU]!, U[data.poles.length - 1 + 1]!, V[data.degreeV]!, V[data.poles[0]!.length - 1 + 1]!];
}

/**
 * Sample the surface on a UV grid fine enough that neighbouring
 * samples are ~pitchMm apart in arc length (adaptive per row/column
 * from the local metric), and reduce each sample into its XY column
 * (pitch colPitch, origin x0/y0) keeping the MINIMUM z per column.
 * The result is the intended-floor map's surface term: a column's
 * target height is the lowest surface point over that column, so a
 * correct cut never reads as gouge (the within-column sag is
 * ~1e-4 mm at the sampling pitch used).
 *
 * Returns null when a sample's partials degenerate so badly the
 * metric cannot be formed (the caller then keeps the text-only
 * post-processing — the surface is not finishable this way).
 */
export interface SurfaceColumnHeights {
  x0: number;
  y0: number;
  pitch: number;
  nx: number;
  ny: number;
  /** Row-major heights[j * nx + i]; null where no sample fell. */
  heights: (number | null)[];
}

export function sampleSurfaceColumns(
  data: NurbsSurfaceData,
  uv: [number, number, number, number],
  samplePitchMm: number,
  colPitch: number,
  bbox: [number, number, number, number],
): SurfaceColumnHeights | null {
  const [uMin, uMax, vMin, vMax] = uv;
  // The sample pitch must not exceed the column pitch: a sample
  // covers one column, so a coarser sample grid leaves columns
  // with no sample at all (measured: 0.25 mm samples vs 0.1 mm
  // columns left 200,958 of 240,000 columns empty on the dome).
  // 0.8 x the column pitch leaves margin for the metric's
  // variation along a grid line.
  const pitch = Math.min(samplePitchMm, colPitch * 0.8);
  // Adaptive UV grids: walk each direction with steps sized from
  // the local metric (|dS/du| along the v-midline, |dS/dv| along
  // the u-midline), landing exactly on the patch boundary so the
  // edge columns get their samples.
  const us = adaptiveParamGrid(data, uv, pitch, "u");
  const vs = adaptiveParamGrid(data, uv, pitch, "v");
  if (us === null || vs === null) return null;
  const nx = Math.max(1, Math.ceil((bbox[2] - bbox[0]) / colPitch));
  const ny = Math.max(1, Math.ceil((bbox[3] - bbox[1]) / colPitch));
  const heights: (number | null)[] = new Array<number | null>(nx * ny).fill(null);
  const grid = nurbsSurfaceGrid(data, us, vs);
  for (const row of grid) {
    for (const sp of row) {
      const { x, y, z } = sp.point;
      const i = Math.floor((x - bbox[0]) / colPitch);
      const j = Math.floor((y - bbox[1]) / colPitch);
      if (i >= 0 && i < nx && j >= 0 && j < ny) {
        const idx = j * nx + i;
        const prev = heights[idx];
        if (prev === null || z < prev) heights[idx] = z;
      }
    }
  }
  return { x0: bbox[0], y0: bbox[1], pitch: colPitch, nx, ny, heights };
}

/**
 * An adaptive parameter grid for one direction: steps sized so
 * neighbouring samples are ~pitchMm apart in arc length, from the
 * local metric measured on the patch midline of the other
 * direction, landing exactly on the domain end. Returns null when
 * the metric degenerates (the surface is not finishable this way).
 */
function adaptiveParamGrid(
  data: NurbsSurfaceData,
  uv: [number, number, number, number],
  pitchMm: number,
  dir: "u" | "v",
): number[] | null {
  const [uMin, uMax, vMin, vMax] = uv;
  const uMid = (uMin + uMax) / 2;
  const vMid = (vMin + vMax) / 2;
  const grid: number[] = [];
  if (dir === "u") {
    let u = uMin;
    let guard = 0;
    while (u < uMax && guard++ < 100000) {
      grid.push(u);
      const sp = nurbsSurfacePoint(data, u, vMid);
      const len = norm(sp.du);
      if (!(len > 1e-9)) return null;
      u += Math.min(pitchMm / len, uMax - u);
    }
    grid.push(uMax);
    return grid;
  }
  let v = vMin;
  let guard = 0;
  while (v < vMax && guard++ < 100000) {
    grid.push(v);
    const sp = nurbsSurfacePoint(data, uMid, v);
    const len = norm(sp.dv);
    if (!(len > 1e-9)) return null;
    v += Math.min(pitchMm / len, vMax - v);
  }
  grid.push(vMax);
  return grid;
}

/**
 * Height of the surface above (x, y) — the inverse of S(u, v) for a
 * surface that is a heightfield over its footprint bbox. Newton
 * iteration on the 2D map (x(u,v), y(u,v)) -> (x, y), seeded from a
 * coarse UV grid search; the Jacobian is the 2x2 of the partials'
 * XY components. Returns null when the point is outside the patch
 * or the iteration does not converge (the caller treats that column
 * as not on the surface).
 */
export function nurbsSurfaceHeightAt(
  data: NurbsSurfaceData,
  uv: [number, number, number, number],
  x: number,
  y: number,
): number | null {
  const [uMin, uMax, vMin, vMax] = uv;
  // Seed: the coarse-grid sample nearest (x, y).
  let bestU = (uMin + uMax) / 2;
  let bestV = (vMin + vMax) / 2;
  let bestD = Infinity;
  const seedSteps = 16;
  for (let a = 0; a <= seedSteps; a++) {
    for (let b = 0; b <= seedSteps; b++) {
      const u = uMin + ((uMax - uMin) * a) / seedSteps;
      const v = vMin + ((vMax - vMin) * b) / seedSteps;
      const sp = nurbsSurfacePoint(data, u, v);
      const d = (sp.point.x - x) ** 2 + (sp.point.y - y) ** 2;
      if (d < bestD) {
        bestD = d;
        bestU = u;
        bestV = v;
      }
    }
  }
  // Newton: solve S_xy(u, v) = (x, y).
  let u = bestU;
  let v = bestV;
  for (let it = 0; it < 20; it++) {
    const sp = nurbsSurfacePoint(data, u, v);
    const ex = sp.point.x - x;
    const ey = sp.point.y - y;
    if (Math.abs(ex) < 1e-7 && Math.abs(ey) < 1e-7) return sp.point.z;
    const a = sp.du.x;
    const b = sp.dv.x;
    const c = sp.du.y;
    const d = sp.dv.y;
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-12) return null;
    const du = (-d * ex + b * ey) / det;
    const dv = (c * ex - a * ey) / det;
    u += du;
    v += dv;
    if (u < uMin - 1e-6 || u > uMax + 1e-6 || v < vMin - 1e-6 || v > vMax + 1e-6) return null;
  }
  const sp = nurbsSurfacePoint(data, u, v);
  if (Math.abs(sp.point.x - x) > 1e-4 || Math.abs(sp.point.y - y) > 1e-4) return null;
  return sp.point.z;
}

export { sub };

/**
 * The NURBS payload of a finish layer (V4.15): a detected sculpted
 * surface the classifier decided is finishable from above, carried
 * on the layer so the toolplan (footprint vs ball-nose), the
 * toolpath generator (tool centre = surface point + outward normal
 * x R) and the sim verifier (the intended-floor map over the
 * surface) all read the SAME surface — the classifier's
 * surfaceData, not a re-derived copy.
 *
 * Coordinates are the part-local frame the classifier wrote (the
 * searched + bottom-aligned solid's frame); layout() translates
 * the poles + bbox by (dx, dy) into sheet frame for multi-part
 * jobs, exactly as it translates est.bbox_mm. Single-part jobs
 * never run layout(), so the poles are already in job frame.
 */
export interface FinishSurface {
  /** The kernel surfaceData kind this was read from ("bspline",
   * or "bezier" when the bezier branch carried NURBS data). */
  kind: "bspline" | "bezier";
  /** The NURBS data (degrees, poles, knots, multiplicities,
   * weights) — the occt-wasm NurbsSurfaceData shape, with poles
   * as {x, y, z} objects. */
  nurbs: NurbsSurfaceData;
  /** The face's UV bounds [uMin, uMax, vMin, vMax]. */
  uv: [number, number, number, number];
  /** The face's XY footprint bbox [xMin, yMin, xMax, yMax]. */
  bbox: [number, number, number, number];
  /** The face's oriented normal at its centre (surfaceNormal at
   * the centre UV) — the direction the tool offset goes, away
   * from the solid. The NURBS parametrisation's normal may
   * point either way; the generator flips against this. */
  normal: Vec3;
  /** The UV of the face centre (where `normal` was read). */
  centerUv: [number, number];
}

/**
 * Check a surface is a top-facing heightfield: the oriented normal
 * (flipped to agree with the face's oriented normal) points up
 * (z >= minZ) at every sample of a coarse grid, so the surface is
 * single-valued in z over its footprint and a ball-nose can finish
 * it from above. Returns the minimum oriented z, or null when a
 * sample's normal degenerates (parallel partials) — the caller
 * then keeps the text-only post-processing.
 *
 * minZ 0.2 admits slopes up to ~78 deg from vertical; a vertical
 * wall (nz ~ 0) or an overhang (nz < 0 on a top-facing face) fails
 * the check and stays manual.
 */
export function surfaceTopHeightfieldMinZ(
  data: NurbsSurfaceData,
  uv: [number, number, number, number],
  orientedNormal: Vec3,
  minZ = 0.2,
  steps = 8,
): number | null {
  const [uMin, uMax, vMin, vMax] = uv;
  let min = Infinity;
  for (let a = 0; a <= steps; a++) {
    for (let b = 0; b <= steps; b++) {
      const u = uMin + ((uMax - uMin) * a) / steps;
      const v = vMin + ((vMax - vMin) * b) / steps;
      const sp = nurbsSurfacePointOriented(data, u, v, orientedNormal);
      if (sp.normal.x === 0 && sp.normal.y === 0 && sp.normal.z === 0) return null;
      if (sp.normal.z < minZ) return null;
      if (sp.normal.z < min) min = sp.normal.z;
    }
  }
  return min;
}

/** A constant-stepover raster over a finish surface: the
 * tool-centre polylines, one per pass, in cut order. */
export interface FinishRaster {
  /** "u": passes run along u (constant v, stepped across v);
   * "v": passes run along v. The pass direction is the patch's
   * long direction (fewer, longer passes). */
  direction: "u" | "v";
  /** Tool-centre polylines, serpentine-ordered (alternate passes
   * run in opposite directions, so the generator connects each
   * pass to the next with a short feed along the surface edge
   * instead of a rapid retract). */
  passes: Vec3[][];
  /** The stepover used (mm, surface arc length). */
  stepoverMm: number;
}

/**
 * Build the constant-stepover raster for a finish surface (V4.15)
 * — the ONE source of truth for the finish geometry: the toolpath
 * generator emits these polylines as moves, and the planner's
 * estFinish prices the same polylines, so the estimate and the
 * generated path cannot disagree about the pass count or length.
 *
 * Passes run along the patch's long direction, stepped across the
 * short direction by `stepoverMm` of SURFACE arc length: the step
 * in the stepover parameter is stepover / max|dS/dparam| over a
 * coarse grid, so the surface stepover never exceeds the target
 * anywhere on the patch (conservative where the metric stretches).
 * Along a pass, samples are ~alongPitchMm apart in arc length by
 * the same rule. The tool centre is the surface point + the
 * oriented normal x toolRadiusMm — the exact offset, not a grid
 * approximation.
 *
 * The edge passes run ON the patch boundary (no inset): the
 * surface's own edge is the cut boundary. Where the surface meets
 * a neighbour wall ABOVE the edge, the ball kisses the wall's
 * base — generation refuses that pre-posting by name
 * (finish_edge_kiss, v427ballnoseedgekiss) rather than leaving
 * it to a downstream sim-verify gouge; the dome fixture's edge
 * is the plate side, which sits BELOW the rim, so no kiss there.
 */
export function finishRasterToolpaths(
  surface: FinishSurface,
  toolRadiusMm: number,
  stepoverMm: number,
  alongPitchMm = 0.5,
): FinishRaster {
  const { nurbs, uv, normal } = surface;
  const [uMin, uMax, vMin, vMax] = uv;
  // Metric maxima over a coarse grid (the step sizing rule).
  const gridSteps = 16;
  const us = Array.from({ length: gridSteps + 1 }, (_, i) => uMin + ((uMax - uMin) * i) / gridSteps);
  const vs = Array.from({ length: gridSteps + 1 }, (_, i) => vMin + ((vMax - vMin) * i) / gridSteps);
  const grid = nurbsSurfaceGrid(nurbs, us, vs);
  let maxDu = 0;
  let maxDv = 0;
  for (const row of grid) {
    for (const sp of row) {
      maxDu = Math.max(maxDu, norm(sp.du));
      maxDv = Math.max(maxDv, norm(sp.dv));
    }
  }
  if (!(maxDu > 1e-9) || !(maxDv > 1e-9)) {
    throw new Error("finish raster: degenerate surface metric (a partial vanishes)");
  }
  const lenU = maxDu * (uMax - uMin);
  const lenV = maxDv * (vMax - vMin);
  const direction: "u" | "v" = lenU >= lenV ? "u" : "v";
  const acrossLen = direction === "u" ? lenV : lenU;
  const alongMax = direction === "u" ? maxDu : maxDv;
  // ceil(L/s) + 1 passes, endpoints inclusive: the spacing is
  // L / ceil(L/s) <= s, so the surface stepover never exceeds
  // the target (ceil(L/s) passes alone would space them at
  // L / (ceil(L/s) - 1) > s when L/s is not an integer).
  const nPasses = Math.max(2, Math.ceil(acrossLen / stepoverMm) + 1);
  const passes: Vec3[][] = [];
  for (let k = 0; k < nPasses; k++) {
    const t = nPasses === 1 ? 0.5 : k / (nPasses - 1);
    const across = direction === "u" ? vMin + (vMax - vMin) * t : uMin + (uMax - uMin) * t;
    // Sample the pass at ~alongPitchMm arc length.
    const alongSpan = direction === "u" ? uMax - uMin : vMax - vMin;
    const nSamples = Math.max(2, Math.ceil((alongMax * alongSpan) / alongPitchMm) + 1);
    const pts: Vec3[] = [];
    for (let s = 0; s < nSamples; s++) {
      const a = direction === "u" ? uMin + ((uMax - uMin) * s) / (nSamples - 1) : across;
      const b = direction === "u" ? across : vMin + ((vMax - vMin) * s) / (nSamples - 1);
      const sp = nurbsSurfacePointOriented(nurbs, a, b, normal);
      pts.push({
        x: sp.point.x + sp.normal.x * toolRadiusMm,
        y: sp.point.y + sp.normal.y * toolRadiusMm,
        z: sp.point.z + sp.normal.z * toolRadiusMm,
      });
    }
    // Serpentine: alternate passes run in opposite directions.
    if (k % 2 === 1) pts.reverse();
    passes.push(pts);
  }
  return { direction, passes, stepoverMm };
}
