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
  boundary?: FinishBoundary | null,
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
  for (let j = 0; j < grid.length; j++) {
    const row = grid[j]!;
    for (let i = 0; i < row.length; i++) {
      // Boundary-controlled finish (v428boundaryraster): the
      // intended floor is the surface only INSIDE the
      // classified trim boundary — outside it the neighbour
      // floor / stock top stands, so no surface column there.
      if (boundary && !pointInFinishBoundary(boundary, us[i]!, vs[j]!)) {
        // Edge columns straddling the boundary may hold no
        // inside sample (the lattice point in the column can
        // sit just outside), leaving F at stock top where
        // the ball legitimately cuts to the surface — a
        // false gouge (measured 197 columns on the trimmed
        // dome). Accept samples within 1.5 column pitches
        // of the boundary: the column's intended floor is
        // the surface over the part of it inside the
        // boundary, and the tangent ball's envelope stays
        // at/above the surface extension there. A real
        // neighbour-wall kiss is still refused pre-posting
        // (finish_edge_kiss), not excused here.
        const tolU = (1.5 * colPitch * (uMax - uMin)) / Math.max(1e-9, bbox[2] - bbox[0]);
        const tolV = (1.5 * colPitch * (vMax - vMin)) / Math.max(1e-9, bbox[3] - bbox[1]);
        if (!pointNearFinishBoundary(boundary, us[i]!, vs[j]!, tolU, tolV)) continue;
      }
      const sp = row[i]!;
      const { x, y, z } = sp.point;
      const ci = Math.floor((x - bbox[0]) / colPitch);
      const cj = Math.floor((y - bbox[1]) / colPitch);
      if (ci >= 0 && ci < nx && cj >= 0 && cj < ny) {
        const idx = cj * nx + ci;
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
  const hit = nurbsSurfaceUvAt(data, uv, x, y);
  return hit === null ? null : hit[2];
}

/** The inverse map with the UV kept: [u, v, z] of the surface
 * point above (x, y), or null outside the patch / no
 * convergence. The boundary-controlled sim probes read the UV
 * to test the classified trim boundary. */
export function nurbsSurfaceUvAt(
  data: NurbsSurfaceData,
  uv: [number, number, number, number],
  x: number,
  y: number,
): [number, number, number] | null {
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
    if (Math.abs(ex) < 1e-7 && Math.abs(ey) < 1e-7) return [u, v, sp.point.z];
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
  return [u, v, sp.point.z];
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
  /** Boundary-controlled finish (v428boundaryraster, opt-in
   * config finish_boundary_raster): the classified finish
   * region as UV trim polygons. Absent = whole-UV-patch
   * raster, byte-identical to before. Present only when the
   * classifier derived it from the face's trim wires (or a
   * stored job carries it explicitly); layout translation
   * does not move it (UV is frame-invariant). */
  boundary?: FinishBoundary;
  /** Constant-scallop finish (v428scallop, opt-in config
   * finish_constant_scallop_mm): the named scallop-height
   * target (mm) the raster's row spacing adapts to against
   * local across curvature. Absent = fixed-stepover raster,
   * byte-identical to before. Carried on the surface (like
   * the boundary) so estimator, generator and stored-job
   * reads share one record; layout translation does not
   * move it. */
  constantScallopMm?: number;
}

/** The named scallop target's honest range (mm): below
 * 0.001 the row spacing is under any finish need and the
 * pass count explodes; above 0.5 it is no longer a finish
 * scallop (spacing past the 0.5*dia cap for the standard
 * ball). Outside = refused by name, never clamped. */
export const FINISH_CONSTANT_SCALLOP_MIN_MM = 0.001;
export const FINISH_CONSTANT_SCALLOP_MAX_MM = 0.5;

/** Validate a stored constant-scallop target, or return null
 * when the surface carries none (fixed stepover). Hostile /
 * out-of-range targets refuse by name
 * (finish_constant_scallop_invalid) — never clamped to a
 * spacing the user did not name. */
export function validateFinishConstantScallop(surface: FinishSurface): number | null {
  const t = surface.constantScallopMm as number | undefined | null;
  if (t === undefined || t === null) return null;
  if (typeof t !== "number" || !Number.isFinite(t)
    || t < FINISH_CONSTANT_SCALLOP_MIN_MM || t > FINISH_CONSTANT_SCALLOP_MAX_MM) {
    throw new Error(
      `finish_constant_scallop_invalid: constant scallop target ${JSON.stringify(t)} mm is outside ` +
      `[${FINISH_CONSTANT_SCALLOP_MIN_MM}, ${FINISH_CONSTANT_SCALLOP_MAX_MM}] mm`,
    );
  }
  return t;
}

/** The classified finish boundary (v428boundaryraster): the
 * sculpted face's trim wires sampled into UV polygons — the
 * smallest honest boundary representation the classifier data
 * supports. The raster clips/segments passes to it; required
 * coverage is the region inside it, never silently clipped
 * further (an edge inset remains Brandon's sub-choice). */
export interface FinishBoundary {
  /** Where the boundary came from. Only the classifier's
   * trim derivation exists; anything else is refused by name
   * rather than guessed at. */
  source: "classified_trim";
  /** Outer trim polygon in UV, [u, v] vertices in wire order. */
  outer: [number, number][];
  /** Inner trim polygons (islands/holes in the finish face). */
  inners: [number, number][][];
}

function boundaryFail(why: string): never {
  throw new Error(`finish_boundary_invalid: ${why}`);
}

function polygonAreaUv(poly: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

function segmentsCrossUv(
  a: [number, number], b: [number, number], c: [number, number], d: [number, number],
): boolean {
  const orient = (p: [number, number], q: [number, number], r: [number, number]) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}

function checkSimplePolygon(poly: [number, number][], what: string): void {
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i]!, b = poly[(i + 1) % n]!;
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue; // adjacent edges share a vertex
      const c = poly[j]!, d = poly[(j + 1) % n]!;
      if (segmentsCrossUv(a, b, c, d)) boundaryFail(`${what} polygon is self-intersecting`);
    }
  }
}

function readBoundaryPolygon(v: unknown, what: string): [number, number][] {
  if (!Array.isArray(v) || v.length < 3 || v.length > 4096) {
    boundaryFail(`${what} must be an array of 3..4096 [u, v] vertices`);
  }
  const poly: [number, number][] = [];
  for (const pt of v as unknown[]) {
    if (!Array.isArray(pt) || pt.length !== 2
      || typeof pt[0] !== "number" || typeof pt[1] !== "number"
      || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
      boundaryFail(`${what} vertex ${JSON.stringify(pt)} is not a finite [u, v] pair`);
    }
    poly.push([pt[0], pt[1]]);
  }
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-12) {
      boundaryFail(`${what} has a degenerate (zero-length) edge at vertex ${i}`);
    }
  }
  return poly;
}

/** Validate a stored finish boundary against its surface, or
 * return null when the surface carries none (whole-patch).
 * Hostile/degenerate/self-intersecting/outside-patch
 * boundaries refuse by name (finish_boundary_invalid) —
 * never guessed, never silently widened to the whole patch
 * or clipped to something else. */
export function validateFinishBoundary(surface: FinishSurface): FinishBoundary | null {
  const b = surface.boundary as FinishBoundary | undefined | null;
  if (b === undefined || b === null) return null;
  if (typeof b !== "object" || Array.isArray(b)) boundaryFail("boundary is not an object");
  if (b.source !== "classified_trim") {
    boundaryFail(`boundary source ${JSON.stringify(b.source)} is not "classified_trim"`);
  }
  const outer = readBoundaryPolygon(b.outer, "boundary.outer");
  if (!Array.isArray(b.inners) || b.inners.length > 64) {
    boundaryFail("boundary.inners must be an array of at most 64 polygons");
  }
  const inners = (b.inners as unknown[]).map((p, i) => readBoundaryPolygon(p, `boundary.inners[${i}]`));
  const [uMin, uMax, vMin, vMax] = surface.uv;
  const epsU = 1e-6 * Math.max(1, Math.abs(uMax - uMin));
  const epsV = 1e-6 * Math.max(1, Math.abs(vMax - vMin));
  for (const [what, poly] of [["boundary.outer", outer], ...inners.map((p, i) => [`boundary.inners[${i}]`, p] as const)] as const) {
    for (const [u, v] of poly) {
      if (u < uMin - epsU || u > uMax + epsU || v < vMin - epsV || v > vMax + epsV) {
        boundaryFail(`${what} vertex (${u}, ${v}) lies outside the patch UV rect [${uMin}, ${uMax}] x [${vMin}, ${vMax}]`);
      }
    }
    checkSimplePolygon(poly, what);
  }
  const outerArea = Math.abs(polygonAreaUv(outer));
  const rectArea = Math.abs((uMax - uMin) * (vMax - vMin));
  if (!(outerArea > 1e-12 * rectArea)) boundaryFail("boundary.outer encloses no area");
  let innerArea = 0;
  for (let i = 0; i < inners.length; i++) {
    const inner = inners[i]!;
    innerArea += Math.abs(polygonAreaUv(inner));
    for (const [u, v] of inner) {
      if (!pointInPolygonUv(outer, u, v)) {
        boundaryFail(`boundary.inners[${i}] vertex (${u}, ${v}) lies outside boundary.outer`);
      }
    }
    for (let e = 0; e < inner.length; e++) {
      const a = inner[e]!, c = inner[(e + 1) % inner.length]!;
      for (let f = 0; f < outer.length; f++) {
        if (segmentsCrossUv(a, c, outer[f]!, outer[(f + 1) % outer.length]!)) {
          boundaryFail(`boundary.inners[${i}] crosses boundary.outer`);
        }
      }
      for (let j = i + 1; j < inners.length; j++) {
        const other = inners[j]!;
        for (let f = 0; f < other.length; f++) {
          if (segmentsCrossUv(a, c, other[f]!, other[(f + 1) % other.length]!)) {
            boundaryFail(`boundary.inners[${i}] crosses boundary.inners[${j}]`);
          }
        }
      }
    }
  }
  if (!(innerArea < outerArea)) boundaryFail("boundary inners enclose the whole outer polygon");
  return { source: "classified_trim", outer, inners };
}

function pointInPolygonUv(poly: [number, number][], u: number, v: number): boolean {
  // On-edge counts as inside (segment endpoints land ON the
  // boundary and are required coverage, not exclusions).
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    const dx = x2 - x1, dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((u - x1) * dx + (v - y1) * dy) / len2));
    if (Math.hypot(u - (x1 + t * dx), v - (y1 + t * dy)) < 1e-9) return true;
  }
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Is (u, v) inside the classified finish boundary (outer
 * minus inners; on-edge counts inside)? */
export function pointInFinishBoundary(boundary: FinishBoundary, u: number, v: number): boolean {
  if (!pointInPolygonUv(boundary.outer, u, v)) return false;
  for (const inner of boundary.inners) {
    if (pointInPolygonUv(inner, u, v)) {
      // On the inner edge itself is boundary, i.e. required
      // coverage; strictly inside the island is excluded.
      let onEdge = false;
      for (let i = 0; i < inner.length; i++) {
        const [x1, y1] = inner[i]!;
        const [x2, y2] = inner[(i + 1) % inner.length]!;
        const dx = x2 - x1, dy = y2 - y1;
        const len2 = dx * dx + dy * dy;
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((u - x1) * dx + (v - y1) * dy) / len2));
        if (Math.hypot(u - (x1 + t * dx), v - (y1 + t * dy)) < 1e-9) { onEdge = true; break; }
      }
      if (!onEdge) return false;
    }
  }
  return true;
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

/** Is (u, v) within (tolU, tolV) scaled-UV distance of the
 * boundary polygons (outer or inners)? The sim F sampler's
 * edge-column band (see sampleSurfaceColumns). */
export function pointNearFinishBoundary(
  boundary: FinishBoundary, u: number, v: number, tolU: number, tolV: number,
): boolean {
  for (const poly of [boundary.outer, ...boundary.inners]) {
    for (let i = 0; i < poly.length; i++) {
      const [x1, y1] = poly[i]!;
      const [x2, y2] = poly[(i + 1) % poly.length]!;
      const ax = x1 / tolU, ay = y1 / tolV, bx = x2 / tolU, by = y2 / tolV;
      const px = u / tolU, py = v / tolV;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      if (Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) < 1) return true;
    }
  }
  return false;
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
   * instead of a rapid retract). Boundary-controlled
   * (v428boundaryraster): one polyline per boundary segment —
   * a pass row clipped by the classified trim boundary, split
   * at islands — endpoints ON the boundary. */
  passes: Vec3[][];
  /** How each polyline connects from the previous one:
   * "start" (first, entry from clearance), "feed" (straight
   * feed at cutting depth — the serpentine connection, kept
   * only where the chord stays inside the boundary), or
   * "retract" (rapid up, across, feed down — the chord would
   * cross excluded region at depth). Estimator and generator
   * both price/emit exactly these links. Whole-patch rasters
   * are start + all-feed, as before. */
  links: ("start" | "feed" | "retract")[];
  /** The stepover used (mm, surface arc length). */
  stepoverMm: number;
  /** Boundary accounting (v428boundaryraster), present only
   * when the surface carries a boundary: motion/coverage
   * before-vs-after and any uncovered required region, by
   * name — required coverage is never silently clipped. */
  boundary?: {
    source: "classified_trim";
    /** Segments flown (= passes.length), points, feed mm
     * (segment lengths + feed links). */
    segments: number;
    points: number;
    feed_mm: number;
    /** The whole-UV-patch raster this replaced. */
    whole: { passes: number; points: number; feed_mm: number };
    /** Share of the UV patch outside the boundary, %. */
    excluded_uv_pct: number;
    /** Retract links (chord would cross excluded region). */
    retracts: number;
    /** Boundary-interior samples (stepover/2 grid) farther
     * than 0.75 x max(stepover, along pitch) from every
     * centre — required region the raster does not cover
     * (e.g. a sliver narrower than the stepover between pass
     * rows). Reported, never silently dropped. */
    uncovered_samples: number;
    /** Tangent/point intervals dropped (no length to fly). */
    dropped_point_segments: number;
  };
  /** Constant-scallop accounting (v428scallop), present only
   * when the surface carries a named target: rows/points/
   * feed/max-scallop before (the fixed-stepover raster at
   * stepoverMm, same boundary) vs after. On derivation
   * failure `fallback` names the reason and the flown
   * passes ARE the fixed raster — never a guessed spacing. */
  scallop?: {
    target_mm: number;
    /** Rows flown (before boundary segmentation). */
    rows: number;
    points: number;
    feed_mm: number;
    /** Modelled max scallop between adjacent rows
     * (exact cusp of the effective radius, sampled along
     * each row pair). Infinity where the concave radius is
     * at/below the ball radius (no honest scallop). */
    max_scallop_mm: number;
    min_spacing_mm: number;
    max_spacing_mm: number;
    fixed: { rows: number; points: number; feed_mm: number; max_scallop_mm: number };
    fallback?: string;
  };
}

/** One-line boundary accounting for plan/toolpath notes, or
 * null on a whole-patch raster. The estimator note and the
 * generator note carry the same words/numbers. */
export function finishBoundarySummary(raster: FinishRaster): string | null {
  const b = raster.boundary;
  if (!b) return null;
  return (
    `${b.segments} segments, ${b.points} points, feed ${b.feed_mm.toFixed(1)} mm ` +
    `(whole-patch ${b.whole.passes} passes, ${b.whole.points} points, feed ${b.whole.feed_mm.toFixed(1)} mm), ` +
    `excluded ${b.excluded_uv_pct.toFixed(1)}% of UV patch, ${b.retracts} retracts, ` +
    `uncovered required samples ${b.uncovered_samples}` +
    (b.uncovered_samples > 0
      ? " (boundary region narrower than the stepover between pass rows — reported, not silently clipped)"
      : "") +
    (b.dropped_point_segments > 0 ? `, ${b.dropped_point_segments} tangent point segment(s) dropped` : "")
  );
}

/** One-line constant-scallop accounting for plan/toolpath
 * notes, or null on a fixed-stepover raster. The estimator
 * note and the generator note carry the same words/numbers.
 * A derivation failure is named here with the fixed raster
 * standing — never a guessed spacing. */
export function finishConstantScallopSummary(raster: FinishRaster): string | null {
  const s = raster.scallop;
  if (!s) return null;
  if (s.fallback !== undefined) {
    return (
      `constant-scallop target ${s.target_mm} mm: derivation failed (${s.fallback}) — ` +
      `fixed-stepover raster stands (${s.rows} rows, feed ${s.feed_mm.toFixed(1)} mm), no guessed spacing`
    );
  }
  return (
    `constant-scallop target ${s.target_mm} mm: ${s.rows} rows, feed ${s.feed_mm.toFixed(1)} mm, ` +
    `max scallop ${s.max_scallop_mm.toFixed(4)} mm ` +
    `(fixed-stepover ${s.fixed.rows} rows, feed ${s.fixed.feed_mm.toFixed(1)} mm, ` +
    `max scallop ${s.fixed.max_scallop_mm.toFixed(4)} mm), ` +
    `row spacing ${s.min_spacing_mm.toFixed(3)}..${s.max_spacing_mm.toFixed(3)} mm`
  );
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
 *
 * Boundary-controlled (v428boundaryraster, opt-in): when the
 * surface carries a classified trim boundary, the same pass
 * rows (same stepover/scallop target, same along samples, same
 * exact centre offset) are segmented to the boundary —
 * interval endpoints land ON the boundary, so edge coverage
 * inside the classified region is preserved exactly, and no
 * centre flies outside it. Serpentine order is preserved
 * where the connecting chord stays inside the boundary; a
 * chord crossing excluded region retracts instead of cutting
 * across it at depth. Absent boundary = whole patch,
 * byte-identical passes.
 *
 * Constant-scallop (v428scallop, opt-in): when the surface
 * carries a named scallop target, row positions march across
 * the patch so the local arc spacing holds the target
 * against the local across curvature (effective radius
 * 1/R_eff = 1/R + kappa_across; spacing
 * 2*sqrt(2*R_eff*h - h^2), capped at R = 0.5*dia, the
 * existing stepover cap) instead of the fixed stepover
 * everywhere — tighter over convex crowns where the fixed
 * raster exceeds the target, wider in concave troughs where
 * it wastes rows. Edge rows still ride the patch boundary
 * (edge-kiss semantics unchanged), and the boundary
 * segmentation composes unchanged. Derivation failure
 * (concave radius at/below the ball, non-finite
 * metric/curvature, row-count explosion) falls back to the
 * fixed-stepover rows, named in the scallop summary —
 * never a guessed spacing. Absent target = fixed stepover,
 * byte-identical passes.
 */
// Constant-scallop raster cache: the planner prices the
// same surface across many candidate plans (note + estimate
// per candidate), and the derivation + fixed comparison is
// the expensive part. Keyed by surface identity + tool /
// stepover / pitch / target / boundary shape; the target
// and boundary validate on every call before the lookup,
// so a hostile record still refuses by name. Callers read
// the raster, never mutate it. Fixed-stepover rasters are
// not cached (off path untouched).
const scallopRasterCache = new WeakMap<FinishSurface, Map<string, FinishRaster>>();

export function finishRasterToolpaths(
  surface: FinishSurface,
  toolRadiusMm: number,
  stepoverMm: number,
  alongPitchMm = 0.5,
): FinishRaster {
  const target = validateFinishConstantScallop(surface);
  if (target === null) {
    return buildFinishRaster(surface, toolRadiusMm, stepoverMm, alongPitchMm, null).raster;
  }
  const boundary = validateFinishBoundary(surface);
  const cacheKey = [
    toolRadiusMm, stepoverMm, alongPitchMm, target,
    boundary === null ? "whole" : `b${boundary.outer.length}/${boundary.inners.map((i) => i.length).join(",")}`,
  ].join("|");
  const cached = scallopRasterCache.get(surface)?.get(cacheKey);
  if (cached !== undefined) return cached;
  const fixed = buildFinishRaster(surface, toolRadiusMm, stepoverMm, alongPitchMm, null, true);
  const adapted = buildFinishRaster(surface, toolRadiusMm, stepoverMm, alongPitchMm, target);
  const flown = (b: BuiltFinishRaster) => {
    let points = 0;
    let feed = 0;
    b.raster.passes.forEach((pass, i) => {
      points += pass.length;
      for (let k = 1; k < pass.length; k++) {
        feed += Math.hypot(pass[k]!.x - pass[k - 1]!.x, pass[k]!.y - pass[k - 1]!.y, pass[k]!.z - pass[k - 1]!.z);
      }
      if (i > 0 && b.raster.links[i] === "feed") {
        const prev = b.raster.passes[i - 1]!;
        const a = prev[prev.length - 1]!, c = pass[0]!;
        feed += Math.hypot(c.x - a.x, c.y - a.y, c.z - a.z);
      }
    });
    return { rows: b.rowAcross.length, points, feed_mm: feed, max_scallop_mm: b.rowStats.maxScallopMm };
  };
  const f = flown(fixed);
  const a = flown(adapted);
  adapted.raster.scallop = {
    target_mm: target,
    rows: a.rows,
    points: a.points,
    feed_mm: a.feed_mm,
    max_scallop_mm: a.max_scallop_mm,
    min_spacing_mm: adapted.rowStats.minSpacingMm,
    max_spacing_mm: adapted.rowStats.maxSpacingMm,
    fixed: f,
    ...(adapted.fallback !== undefined ? { fallback: adapted.fallback } : {}),
  };
  let perSurface = scallopRasterCache.get(surface);
  if (perSurface === undefined) {
    perSurface = new Map();
    scallopRasterCache.set(surface, perSurface);
  }
  perSurface.set(cacheKey, adapted.raster);
  return adapted.raster;
}

interface BuiltFinishRaster {
  raster: FinishRaster;
  rowAcross: number[];
  rowStats: { maxScallopMm: number; minSpacingMm: number; maxSpacingMm: number };
  fallback?: string;
}

function finishPointAt(
  surface: FinishSurface, direction: "u" | "v", along: number, across: number,
): SurfacePoint {
  const a = direction === "u" ? along : across;
  const b = direction === "u" ? across : along;
  return nurbsSurfacePointOriented(surface.nurbs, a, b, surface.normal);
}

/** Across curvature kappa (1/mm, convex toward the tool
 * positive) and across metric |dS/dacross| at a sample, by
 * finite difference of the oriented normal over ~0.3 mm of
 * arc. Null on a degenerate metric/normal. */
function acrossCurvature(
  surface: FinishSurface, direction: "u" | "v",
  along: number, across: number, acrossMin: number, acrossMax: number,
): { kappa: number; metric: number } | null {
  const sp = finishPointAt(surface, direction, along, across);
  const partial = direction === "u" ? sp.dv : sp.du;
  const metric = norm(partial);
  if (!(metric > 1e-9) || !Number.isFinite(metric)) return null;
  if (sp.normal.x === 0 && sp.normal.y === 0 && sp.normal.z === 0) return null;
  const delta = Math.min(0.3 / metric, (acrossMax - acrossMin) / 8);
  if (!(delta > 0)) return null;
  const lo = Math.max(acrossMin, across - delta);
  const hi = Math.min(acrossMax, across + delta);
  if (!(hi > lo)) return null;
  const a = finishPointAt(surface, direction, along, lo);
  const b = finishPointAt(surface, direction, along, hi);
  const arc = Math.hypot(
    b.point.x - a.point.x, b.point.y - a.point.y, b.point.z - a.point.z,
  );
  if (!(arc > 1e-9)) return null;
  const kappa = (
    (b.normal.x - a.normal.x) * partial.x
    + (b.normal.y - a.normal.y) * partial.y
    + (b.normal.z - a.normal.z) * partial.z
  ) / metric / arc;
  if (!Number.isFinite(kappa)) return null;
  return { kappa, metric };
}

/** Modelled scallop/spacing over adjacent row pairs,
 * sampled along each pair (boundary-interior samples only
 * when a boundary is present). The cusp height is the exact
 * effective-radius form R_eff - sqrt(R_eff^2 - (s/2)^2). */
function finishRowStats(
  surface: FinishSurface, direction: "u" | "v", rowAcross: number[],
  alongParams: number[], toolRadiusMm: number, boundary: FinishBoundary | null,
): { maxScallopMm: number; minSpacingMm: number; maxSpacingMm: number } {
  const [uMin, uMax, vMin, vMax] = surface.uv;
  const acrossMin = direction === "u" ? vMin : uMin;
  const acrossMax = direction === "u" ? vMax : uMax;
  const stride = Math.max(1, Math.ceil(alongParams.length / 25));
  const samples = alongParams.filter((_, i) => i % stride === 0 || i === alongParams.length - 1);
  let maxScallop = 0;
  let minSpacing = Infinity;
  let maxSpacing = 0;
  for (let k = 0; k + 1 < rowAcross.length; k++) {
    const a0 = rowAcross[k]!, a1 = rowAcross[k + 1]!;
    const mid = (a0 + a1) / 2;
    for (const along of samples) {
      if (boundary !== null) {
        const u = direction === "u" ? along : mid;
        const v = direction === "u" ? mid : along;
        if (!pointInFinishBoundary(boundary, u, v)) continue;
      }
      const pa = finishPointAt(surface, direction, along, a0).point;
      const pb = finishPointAt(surface, direction, along, a1).point;
      const spacing = Math.hypot(pb.x - pa.x, pb.y - pa.y, pb.z - pa.z);
      minSpacing = Math.min(minSpacing, spacing);
      maxSpacing = Math.max(maxSpacing, spacing);
      const cur = acrossCurvature(surface, direction, along, mid, acrossMin, acrossMax);
      if (cur === null) { maxScallop = Infinity; continue; }
      const denom = 1 / toolRadiusMm + cur.kappa;
      if (!(denom > 0)) { maxScallop = Infinity; continue; }
      const rEff = 1 / denom;
      const half = spacing / 2;
      const h = half >= rEff ? rEff : rEff - Math.sqrt(rEff * rEff - half * half);
      if (h > maxScallop) maxScallop = h;
    }
  }
  return {
    maxScallopMm: maxScallop,
    minSpacingMm: Number.isFinite(minSpacing) ? minSpacing : 0,
    maxSpacingMm: maxSpacing,
  };
}

/** March constant-scallop row positions across the patch:
 * each advance is the smallest, over along samples, of the
 * allowed arc spacing (target vs local curvature, capped
 * at R) over the local metric, checked at the row and at
 * the advance midpoint, with a 3% safety factor for
 * between-sample variation. Edge rows land exactly on the
 * patch boundary. Throws with the reason on derivation
 * failure — the caller falls back to fixed rows by name. */
function deriveConstantScallopRows(
  surface: FinishSurface, direction: "u" | "v", alongParams: number[],
  toolRadiusMm: number, targetMm: number,
): number[] {
  const [uMin, uMax, vMin, vMax] = surface.uv;
  const acrossMin = direction === "u" ? vMin : uMin;
  const acrossMax = direction === "u" ? vMax : uMax;
  const stride = Math.max(1, Math.ceil(alongParams.length / 25));
  const samples = alongParams.filter((_, i) => i % stride === 0 || i === alongParams.length - 1);
  const advanceAt = (across: number): number => {
    let adv = Infinity;
    for (const along of samples) {
      const cur = acrossCurvature(surface, direction, along, across, acrossMin, acrossMax);
      if (cur === null) {
        throw new Error("degenerate surface metric/normal across the patch");
      }
      const denom = 1 / toolRadiusMm + cur.kappa;
      if (!(denom > 0)) {
        throw new Error(
          `concave across radius at/below the ball radius ${toolRadiusMm} mm ` +
          `(curvature ${cur.kappa.toFixed(4)}/mm) — the ball does not fit the trough`,
        );
      }
      const rEff = 1 / denom;
      const allowed = targetMm >= rEff
        ? toolRadiusMm
        : Math.min(2 * Math.sqrt(2 * rEff * targetMm - targetMm * targetMm), toolRadiusMm);
      if (!(allowed >= 0.02)) {
        throw new Error(
          `required row spacing ${allowed.toFixed(4)} mm is below the 0.02 mm floor ` +
          `(target ${targetMm} mm on curvature ${cur.kappa.toFixed(4)}/mm)`,
        );
      }
      adv = Math.min(adv, allowed / cur.metric);
    }
    return adv * 0.97;
  };
  const rows = [acrossMin];
  while (rows[rows.length - 1]! < acrossMax) {
    if (rows.length > 5000) {
      throw new Error("row count would exceed 5000 at the named target");
    }
    const cur = rows[rows.length - 1]!;
    let adv = advanceAt(cur);
    adv = Math.min(adv, advanceAt(Math.min(acrossMax, cur + adv / 2)));
    if (!(adv > 1e-12 * Math.max(1, Math.abs(acrossMax - acrossMin)))) {
      throw new Error("row advance degenerates across the patch");
    }
    const remaining = acrossMax - cur;
    if (remaining <= adv) rows.push(acrossMax);
    else if (remaining < 1.6 * adv) rows.push(cur + remaining / 2);
    else rows.push(cur + adv);
  }
  // A tiny final interval (march landing just short of the
  // edge) wastes a near-duplicate row: redistribute the
  // last two intervals evenly — spacing stays under the
  // allowed advance that produced them.
  if (rows.length >= 3) {
    const n = rows.length;
    const last = rows[n - 1]! - rows[n - 2]!;
    const prev = rows[n - 2]! - rows[n - 3]!;
    if (last < 0.6 * prev) rows[n - 2] = (rows[n - 3]! + rows[n - 1]!) / 2;
  }
  return rows;
}

function buildFinishRaster(
  surface: FinishSurface,
  toolRadiusMm: number,
  stepoverMm: number,
  alongPitchMm: number,
  scallopTargetMm: number | null,
  wantRowStats = scallopTargetMm !== null,
): BuiltFinishRaster {
  const { nurbs, uv, normal } = surface;
  const [uMin, uMax, vMin, vMax] = uv;
  const boundary = validateFinishBoundary(surface);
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
  const alongMin = direction === "u" ? uMin : vMin;
  const alongMaxParam = direction === "u" ? uMax : vMax;
  const nSamples = Math.max(2, Math.ceil((alongMax * (alongMaxParam - alongMin)) / alongPitchMm) + 1);
  const alongParams = Array.from(
    { length: nSamples },
    (_, s) => alongMin + ((alongMaxParam - alongMin) * s) / (nSamples - 1),
  );
  const centreAt = (along: number, across: number): Vec3 => {
    const a = direction === "u" ? along : across;
    const b = direction === "u" ? across : along;
    const sp = nurbsSurfacePointOriented(nurbs, a, b, normal);
    return {
      x: sp.point.x + sp.normal.x * toolRadiusMm,
      y: sp.point.y + sp.normal.y * toolRadiusMm,
      z: sp.point.z + sp.normal.z * toolRadiusMm,
    };
  };
  const uvOf = (along: number, across: number): [number, number] =>
    direction === "u" ? [along, across] : [across, along];
  const acrossMin = direction === "u" ? vMin : uMin;
  const acrossMax = direction === "u" ? vMax : uMax;
  const fixedRowAcross = Array.from({ length: nPasses }, (_, k) => {
    const t = nPasses === 1 ? 0.5 : k / (nPasses - 1);
    return acrossMin + (acrossMax - acrossMin) * t;
  });
  // Constant-scallop rows (v428scallop): march against local
  // curvature/metric; derivation failure falls back to the
  // fixed rows by name, never a guessed spacing.
  let rowAcross = fixedRowAcross;
  let fallback: string | undefined;
  if (scallopTargetMm !== null) {
    try {
      rowAcross = deriveConstantScallopRows(
        surface, direction, alongParams, toolRadiusMm, scallopTargetMm,
      );
    } catch (e) {
      fallback = e instanceof Error ? e.message : String(e);
      rowAcross = fixedRowAcross;
    }
  }
  const rowStats = wantRowStats
    ? finishRowStats(surface, direction, rowAcross, alongParams, toolRadiusMm, boundary)
    : { maxScallopMm: 0, minSpacingMm: 0, maxSpacingMm: 0 };
  const rows: { across: number; pts: Vec3[] }[] = rowAcross.map((across) => ({
    across,
    pts: alongParams.map((along) => centreAt(along, across)),
  }));
  const polyLen = (pts: Vec3[]): number => {
    let len = 0;
    for (let i = 1; i < pts.length; i++) {
      len += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y, pts[i]!.z - pts[i - 1]!.z);
    }
    return len;
  };
  if (boundary === null) {
    const passes = rows.map((row, k) => (k % 2 === 1 ? [...row.pts].reverse() : row.pts));
    return {
      raster: {
        direction, passes, stepoverMm,
        links: passes.map((_, i) => (i === 0 ? "start" as const : "feed" as const)),
      },
      rowAcross, rowStats,
      ...(fallback !== undefined ? { fallback } : {}),
    };
  }
  // Whole-patch accounting (the before numbers).
  const wholePasses = rows.map((row, k) => (k % 2 === 1 ? [...row.pts].reverse() : row.pts));
  let wholeFeed = 0;
  let wholePoints = 0;
  let prevEnd: Vec3 | null = null;
  for (const pass of wholePasses) {
    wholePoints += pass.length;
    wholeFeed += polyLen(pass);
    if (prevEnd !== null) {
      const s = pass[0]!;
      wholeFeed += Math.hypot(s.x - prevEnd.x, s.y - prevEnd.y, s.z - prevEnd.z);
    }
    prevEnd = pass[pass.length - 1]!;
  }
  // Segment each row to the boundary: scanline intervals of
  // the along parameter inside outer-minus-inners at the
  // row's across value (half-open edge rule, so a row through
  // a vertex counts one crossing, a tangent row none).
  const polys = [boundary.outer, ...boundary.inners];
  interface Seg { pts: Vec3[]; startUv: [number, number]; endUv: [number, number] }
  const segments: Seg[] = [];
  let dropped = 0;
  rows.forEach((row, k) => {
    const crossings: number[] = [];
    for (const poly of polys) {
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
        const ca = direction === "u" ? p[1] : p[0];
        const cb = direction === "u" ? q[1] : q[0];
        const la = direction === "u" ? p[0] : p[1];
        const lb = direction === "u" ? q[0] : q[1];
        if ((ca <= row.across && row.across < cb) || (cb <= row.across && row.across < ca)) {
          crossings.push(la + ((lb - la) * (row.across - ca)) / (cb - ca));
        }
      }
    }
    crossings.sort((a, b) => a - b);
    const rowSegs: Seg[] = [];
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const a0 = Math.max(alongMin, crossings[i]!);
      const a1 = Math.min(alongMaxParam, crossings[i + 1]!);
      if (!(a1 - a0 > 1e-12)) { dropped++; continue; }
      const params = [a0, ...alongParams.filter((p) => p > a0 + 1e-12 && p < a1 - 1e-12), a1];
      const pts = params.map((along) => centreAt(along, row.across));
      rowSegs.push({
        pts,
        startUv: uvOf(a0, row.across),
        endUv: uvOf(a1, row.across),
      });
    }
    // Serpentine: odd rows run the other way (segments in
    // reverse order, each reversed).
    if (k % 2 === 1) {
      rowSegs.reverse();
      for (const seg of rowSegs) {
        seg.pts.reverse();
        [seg.startUv, seg.endUv] = [seg.endUv, seg.startUv];
      }
    }
    segments.push(...rowSegs);
  });
  if (!segments.length) {
    boundaryFail(
      "no raster segment lies inside the boundary at this stepover — " +
      "the classified finish region is narrower than the pass spacing; refusing rather than flying nothing silently",
    );
  }
  // Links: feed only where the straight chord stays inside
  // the boundary (sampled in UV); otherwise retract.
  const links: ("start" | "feed" | "retract")[] = segments.map((seg, i) => {
    if (i === 0) return "start";
    const prev = segments[i - 1]!;
    for (let s = 0; s <= 8; s++) {
      const t = s / 8;
      const u = prev.endUv[0] + (seg.startUv[0] - prev.endUv[0]) * t;
      const v = prev.endUv[1] + (seg.startUv[1] - prev.endUv[1]) * t;
      if (!pointInFinishBoundary(boundary, u, v)) return "retract";
    }
    return "feed";
  });
  const passes = segments.map((s) => s.pts);
  let points = 0;
  let feed = 0;
  segments.forEach((seg, i) => {
    points += seg.pts.length;
    feed += polyLen(seg.pts);
    if (links[i] === "feed") {
      const prev = segments[i - 1]!.pts;
      const a = prev[prev.length - 1]!, b = seg.pts[0]!;
      feed += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    }
  });
  // Uncovered required samples: boundary-interior grid at
  // stepover/2, nearest centre (bucketed) beyond threshold.
  const thresh = 0.75 * Math.max(
    scallopTargetMm !== null && fallback === undefined ? rowStats.maxSpacingMm : stepoverMm,
    alongPitchMm,
  );
  const buckets = new Map<string, Vec3[]>();
  for (const seg of segments) {
    for (const c of seg.pts) {
      const key = `${Math.floor(c.x / thresh)},${Math.floor(c.y / thresh)}`;
      const arr = buckets.get(key);
      if (arr) arr.push(c); else buckets.set(key, [c]);
    }
  }
  const nu = Math.max(1, Math.min(240, Math.ceil(lenU / (stepoverMm / 2))));
  const nv = Math.max(1, Math.min(240, Math.ceil(lenV / (stepoverMm / 2))));
  let uncovered = 0;
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j <= nv; j++) {
      const u = uMin + ((uMax - uMin) * i) / nu;
      const v = vMin + ((vMax - vMin) * j) / nv;
      if (!pointInFinishBoundary(boundary, u, v)) continue;
      const sp = nurbsSurfacePointOriented(nurbs, u, v, normal);
      const cx = Math.floor(sp.point.x / thresh), cy = Math.floor(sp.point.y / thresh);
      let best = Infinity;
      for (let a = cx - 1; a <= cx + 1; a++) {
        for (let b = cy - 1; b <= cy + 1; b++) {
          for (const c of buckets.get(`${a},${b}`) ?? []) {
            best = Math.min(best, Math.hypot(c.x - sp.point.x, c.y - sp.point.y));
          }
        }
      }
      if (best > thresh) uncovered++;
    }
  }
  const rectArea = Math.abs((uMax - uMin) * (vMax - vMin));
  const boundaryArea = Math.abs(polygonAreaUv(boundary.outer))
    - boundary.inners.reduce((acc, p) => acc + Math.abs(polygonAreaUv(p)), 0);
  return {
    raster: {
    direction, passes, links, stepoverMm,
    boundary: {
      source: boundary.source,
      segments: segments.length,
      points,
      feed_mm: feed,
      whole: { passes: wholePasses.length, points: wholePoints, feed_mm: wholeFeed },
      excluded_uv_pct: rectArea > 0 ? 100 * (1 - boundaryArea / rectArea) : 0,
      retracts: links.filter((l) => l === "retract").length,
      uncovered_samples: uncovered,
      dropped_point_segments: dropped,
    },
    },
    rowAcross, rowStats,
    ...(fallback !== undefined ? { fallback } : {}),
  };
}
