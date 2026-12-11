// NURBS surface evaluator tests (V4.15).
//
// Three independent checks, in increasing strength:
//   1. Exact cases: a bilinear planar patch (point, partials, normal
//      known in closed form) and affine invariance (translating all
//      poles translates every evaluated point by the same vector —
//      the partition-of-unity property).
//   2. A tensor-product Bezier patch evaluated against an independent
//      Bernstein-polynomial implementation in the test, with the
//      partials checked against central finite differences.
//   3. The real fixture: the sculpted dome's B-spline face read back
//      through the kernel — the evaluator's points and normals agree
//      with the kernel's own surfacePoint / surfaceNormal, and the
//      height inversion agrees with the kernel at sampled (x, y).
//
// Run: bun test lib/geometry/nurbs.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { readFileSync } from "node:fs";
import type { NurbsSurfaceData } from "../kernel/index.ts";
import {
  nurbsSurfacePoint,
  nurbsSurfaceHeightAt,
  finishRasterToolpaths,
  type FinishSurface,
  sampleSurfaceColumns,
  nurbsUvDomain,
  expandKnots,
  type Vec3,
} from "./nurbs.ts";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "../pipeline/kernel_teardown.ts";

const REPO = new URL("../../", import.meta.url).pathname;

function approx(a: Vec3, b: Vec3, tol: number): boolean {
  return (
    Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.abs(a.z - b.z) <= tol
  );
}

/** Bilinear patch: the rectangle [0,60]x[0,40] at z=5. */
function planarPatch(): NurbsSurfaceData {
  return {
    degreeU: 1,
    degreeV: 1,
    poles: [
      [
        { x: 0, y: 0, z: 5 },
        { x: 0, y: 40, z: 5 },
      ],
      [
        { x: 60, y: 0, z: 5 },
        { x: 60, y: 40, z: 5 },
      ],
    ],
    knotsU: [0, 1],
    knotsV: [0, 1],
    multiplicitiesU: [2, 2],
    multiplicitiesV: [2, 2],
    periodicU: false,
    periodicV: false,
  };
}

/** Tensor-product Bezier patch: z = x^2/100 + y^2/200 over [0,10]x[0,10],
 * built as a degree-2 x degree-2 Bezier with the exact control net for
 * that paraboloid (control points at x,y in {0,5,10}). */
function paraboloidPatch(): NurbsSurfaceData {
  const xs = [0, 5, 10];
  const ys = [0, 5, 10];
  // Bezier control points for z = x^2/100 + y^2/200: the x^2/100 term
  // needs control z values 0, 0.125, 1.0 at x = 0, 5, 10 (Bernstein:
  // 2*t*(1-t)*0.125 + t^2*1.0 = 0.25t(1-t) + t^2 = t^2/4 + 3t^2/4...
  // checked below against the direct Bernstein evaluation instead).
  // The exact control values: for f(t) = (10t)^2/100 = t^2 on [0,1],
  // the degree-2 Bezier controls are 0, 0, 1 (since B(t) = 2t(1-t)*b1
  // + t^2*b2 = t^2 requires b1 = 0, b2 = 1). For g(t) = (10t)^2/200 =
  // t^2/2: controls 0, 0, 0.5.
  const poles: Vec3[][] = xs.map((x) =>
    ys.map((y) => {
      const bx = x === 0 ? 0 : x === 5 ? 0 : 1;
      const by = y === 0 ? 0 : y === 5 ? 0 : 0.5;
      return { x, y, z: bx + by } as Vec3;
    }),
  );
  return {
    degreeU: 2,
    degreeV: 2,
    poles,
    knotsU: [0, 1],
    knotsV: [0, 1],
    multiplicitiesU: [3, 3],
    multiplicitiesV: [3, 3],
    periodicU: false,
    periodicV: false,
  };
}

/** Independent Bernstein evaluation of a tensor-product Bezier patch. */
function bernstein(n: number, i: number, t: number): number {
  const binom = (nn: number, k: number): number => {
    let c = 1;
    for (let q = 0; q < k; q++) c = (c * (nn - q)) / (q + 1);
    return c;
  };
  return binom(n, i) * t ** i * (1 - t) ** (n - i);
}

function bezierPoint(data: NurbsSurfaceData, u: number, v: number): Vec3 {
  const p = data.degreeU;
  const q = data.degreeV;
  const out: Vec3 = { x: 0, y: 0, z: 0 };
  for (let i = 0; i <= p; i++) {
    for (let j = 0; j <= q; j++) {
      const b = bernstein(p, i, u) * bernstein(q, j, v);
      const pole = data.poles[i]![j]!;
      out.x += b * pole.x;
      out.y += b * pole.y;
      out.z += b * pole.z;
    }
  }
  return out;
}

describe("nurbs evaluator: exact cases", () => {
  test("bilinear planar patch: point, partials, normal", () => {
    const data = planarPatch();
    const sp = nurbsSurfacePoint(data, 0.25, 0.75);
    expect(approx(sp.point, { x: 15, y: 30, z: 5 }, 1e-12)).toBe(true);
    expect(approx(sp.du, { x: 60, y: 0, z: 0 }, 1e-12)).toBe(true);
    expect(approx(sp.dv, { x: 0, y: 40, z: 0 }, 1e-12)).toBe(true);
    expect(approx(sp.normal, { x: 0, y: 0, z: 1 }, 1e-12)).toBe(true);
    // Corners and edges evaluate exactly.
    expect(approx(nurbsSurfacePoint(data, 0, 0).point, { x: 0, y: 0, z: 5 }, 1e-12)).toBe(true);
    expect(approx(nurbsSurfacePoint(data, 1, 1).point, { x: 60, y: 40, z: 5 }, 1e-12)).toBe(true);
  });

  test("affine invariance: translating the poles translates the point", () => {
    const data = planarPatch();
    const shifted: NurbsSurfaceData = {
      ...data,
      poles: data.poles.map((row) =>
        row.map((p) => ({ x: p.x + 100, y: p.y - 50, z: p.z + 7 }) as Vec3),
      ),
    };
    const a = nurbsSurfacePoint(data, 0.37, 0.61);
    const b = nurbsSurfacePoint(shifted, 0.37, 0.61);
    expect(
      approx(b.point, { x: a.point.x + 100, y: a.point.y - 50, z: a.point.z + 7 }, 1e-12),
    ).toBe(true);
  });

  test("expandKnots expands multiplicities in order", () => {
    expect(expandKnots([0, 0.5, 1], [3, 1, 3])).toEqual([0, 0, 0, 0.5, 1, 1, 1]);
  });
});

describe("nurbs evaluator: Bezier patch vs Bernstein + finite differences", () => {
  test("point matches the independent Bernstein evaluation", () => {
    const data = paraboloidPatch();
    for (const [u, v] of [
      [0, 0],
      [0.5, 0.5],
      [1, 1],
      [0.23, 0.77],
      [0.9, 0.1],
    ] as [number, number][]) {
      const a = nurbsSurfacePoint(data, u, v).point;
      const b = bezierPoint(data, u, v);
      expect(approx(a, b, 1e-9)).toBe(true);
    }
  });

  test("partials match central finite differences", () => {
    const data = paraboloidPatch();
    const h = 1e-5;
    for (const [u, v] of [
      [0.5, 0.5],
      [0.23, 0.77],
      [0.9, 0.1],
    ] as [number, number][]) {
      const sp = nurbsSurfacePoint(data, u, v);
      const px = nurbsSurfacePoint(data, u + h, v).point;
      const mx = nurbsSurfacePoint(data, u - h, v).point;
      const py = nurbsSurfacePoint(data, u, v + h).point;
      const my = nurbsSurfacePoint(data, u, v - h).point;
      const fdDu: Vec3 = {
        x: (px.x - mx.x) / (2 * h),
        y: (px.y - mx.y) / (2 * h),
        z: (px.z - mx.z) / (2 * h),
      };
      const fdDv: Vec3 = {
        x: (py.x - my.x) / (2 * h),
        y: (py.y - my.y) / (2 * h),
        z: (py.z - my.z) / (2 * h),
      };
      expect(approx(sp.du, fdDu, 1e-4)).toBe(true);
      expect(approx(sp.dv, fdDv, 1e-4)).toBe(true);
      // The paraboloid's analytic partials, by the chain rule
      // (du is dS/du, and dx/du = 10 on this patch): dz/du =
      // (dz/dx)(dx/du) = (x/50)*10 = x/5; dz/dv = (y/100)*10 = y/10.
      const { x, y } = sp.point;
      expect(Math.abs(sp.du.z - x / 5)).toBeLessThan(1e-6);
      expect(Math.abs(sp.dv.z - y / 10)).toBeLessThan(1e-6);
    }
  });
});

describe("finish raster", () => {
  test("planar patch: passes along the long axis, centres offset by R", () => {
    const data = planarPatch();
    const surface: FinishSurface = {
      kind: "bspline",
      nurbs: data,
      uv: [0, 1, 0, 1],
      bbox: [0, 0, 60, 40],
      normal: { x: 0, y: 0, z: 1 },
      centerUv: [0.5, 0.5],
    };
    const R = 3.175;
    const stepover = Math.sqrt(8 * R * 0.01);
    const raster = finishRasterToolpaths(surface, R, stepover);
    expect(raster.direction).toBe("u");
    // across 40 mm at <= 0.504 mm: ceil(40/0.504)+1 = 81 passes.
    expect(raster.passes.length).toBe(81);
    for (const pass of raster.passes) {
      for (const p of pass) {
        // Flat surface at z=5, normal +Z: every centre is at 5+R.
        expect(Math.abs(p.z - (5 + R))).toBeLessThan(1e-9);
      }
    }
    // Serpentine: pass 0 runs +x, pass 1 runs -x.
    expect(raster.passes[0]![0]!.x).toBeLessThan(raster.passes[0]!.at(-1)!.x);
    expect(raster.passes[1]![0]!.x).toBeGreaterThan(raster.passes[1]!.at(-1)!.x);
    // The stepover never exceeds the target.
    const ys = raster.passes.map((p) => p[0]!.y);
    for (let k = 1; k < ys.length; k++) {
      expect(ys[k]! - ys[k - 1]!).toBeLessThanOrEqual(stepover + 1e-9);
    }
  });

});

describe("nurbs evaluator: sculpted dome vs the kernel", () => {
  let kernel: Kernel;
  // Leg-timeout-safe teardown (v426dispose16suites): a
  // timed-out leg keeps a live kernel until it settles;
  // normal teardown still disposes synchronously.
  const teardown = createKernelTeardown();
  let data: NurbsSurfaceData;
  let uv: [number, number, number, number];

  // Explicit 60_000 hook timeout (v426hooktimeoutcensus):
  // createKernel first call 7.8-8.0 s under parallel load vs
  // bun's 5 s default; record in kernel_hook_timeout_pin.test.ts.
  beforeAll(async () => {
    kernel = await createKernel();
    const shape = kernel.importStep(readFileSync(`${REPO}test/sculpted_dome.step`, "utf-8"));
    const faces = kernel.getSubShapes(shape, "face");
    let found: NurbsSurfaceData | null = null;
    let foundUv: [number, number, number, number] | null = null;
    for (const f of faces) {
      const sd = kernel.surfaceData(f);
      if (sd.kind === "bspline") {
        found = sd.bspline;
        const b = kernel.uvBounds(f);
        foundUv = [b.uMin, b.uMax, b.vMin, b.vMax];
        break;
      }
    }
    if (found === null || foundUv === null) throw new Error("no bspline face in the dome fixture");
    data = found;
    uv = foundUv;
  }, 60_000);

  afterAll(() => {
    teardown.dispose(kernel);
  });

  test("points and normals agree with the kernel", () => {
    const shape = kernel.importStep(readFileSync(`${REPO}test/sculpted_dome.step`, "utf-8"));
    const faces = kernel.getSubShapes(shape, "face");
    let face: ReturnType<typeof kernel.getSubShapes>[number] | null = null;
    for (const f of faces) {
      if (kernel.surfaceData(f).kind === "bspline") {
        face = f;
        break;
      }
    }
    if (face === null) throw new Error("no bspline face");
    let worstP = 0;
    let worstN = 0;
    for (let a = 0; a <= 4; a++) {
      for (let b = 0; b <= 4; b++) {
        const u = uv[0] + ((uv[1] - uv[0]) * a) / 4;
        const v = uv[2] + ((uv[3] - uv[2]) * b) / 4;
        const sp = nurbsSurfacePoint(data, u, v);
        const kp = kernel.surfacePoint(face, u, v);
        const kn = kernel.surfaceNormal(face, u, v);
        const dp = Math.sqrt(
          (sp.point.x - kp.x) ** 2 + (sp.point.y - kp.y) ** 2 + (sp.point.z - kp.z) ** 2,
        );
        // The normal may point either way (parametrisation sign);
        // compare the absolute alignment.
        const dot = Math.abs(
          sp.normal.x * kn.x + sp.normal.y * kn.y + sp.normal.z * kn.z,
        );
        worstP = Math.max(worstP, dp);
        worstN = Math.max(worstN, 1 - dot);
      }
    }
    expect(worstP).toBeLessThan(1e-6);
    expect(worstN).toBeLessThan(1e-6);
  }, 60_000);

  test("height inversion agrees with the kernel", () => {
    const [uMin, uMax, vMin, vMax] = uv;
    for (const [a, b] of [
      [0.25, 0.25],
      [0.5, 0.5],
      [0.75, 0.25],
      [0.1, 0.9],
    ] as [number, number][]) {
      const u = uMin + (uMax - uMin) * a;
      const v = vMin + (vMax - vMin) * b;
      const sp = nurbsSurfacePoint(data, u, v);
      const h = nurbsSurfaceHeightAt(data, uv, sp.point.x, sp.point.y);
      expect(h).not.toBeNull();
      expect(Math.abs(h! - sp.point.z)).toBeLessThan(1e-6);
    }
    // Outside the patch: null.
    expect(nurbsSurfaceHeightAt(data, uv, -5, 20)).toBeNull();
    expect(nurbsSurfaceHeightAt(data, uv, 30, 45)).toBeNull();
  }, 60_000);

  test("column heights cover the footprint and stay in range", () => {
    const cols = sampleSurfaceColumns(data, uv, 0.25, 0.1, [0, 0, 60, 40]);
    expect(cols).not.toBeNull();
    const missing = cols!.heights.filter((h) => h === null).length;
    expect(missing).toBe(0);
    const zs = cols!.heights as number[];
    // The B-spline fit undershoots its poles both ways: the peak is
    // 11.98 (not the 12.0 pole) and the rim dips to ~9.959 (not the
    // 10.0 pole) — the column heights track the true surface, not the
    // pole values. Bounds from the kernel's own surfacePoint grid.
    expect(Math.min(...zs)).toBeGreaterThanOrEqual(9.9);
    expect(Math.min(...zs)).toBeLessThanOrEqual(10.0);
    expect(Math.max(...zs)).toBeGreaterThanOrEqual(11.9);
    expect(Math.max(...zs)).toBeLessThanOrEqual(11.99);
    // The UV domain is the unit square for this fixture.
    expect(nurbsUvDomain(data)).toEqual([0, 1, 0, 1]);
  }, 60_000);
  test("dome: centres sit R above the surface along the normal", () => {
    const surface: FinishSurface = {
      kind: "bspline",
      nurbs: data,
      uv,
      bbox: [0, 0, 60, 40],
      normal: { x: 0, y: 0, z: 1 },
      centerUv: [0.5, 0.5],
    };
    const R = 3.175;
    const raster = finishRasterToolpaths(surface, R, Math.sqrt(8 * R * 0.01));
    expect(raster.direction).toBe("u");
    expect(raster.passes.length).toBeGreaterThan(70);
    // Every sampled centre is R above the surface along the
    // oriented normal — so the VERTICAL gap to the surface point
    // directly below it is R/nz (the below-point sits at a
    // shifted parameter on a sloped surface), with nz in (0.9, 1]
    // on this gentle dome: dz in [R, R/0.9].
    for (let k = 0; k < raster.passes.length; k += 10) {
      const pass = raster.passes[k]!;
      for (let s = 0; s < pass.length; s += 10) {
        const p = pass[s]!;
        // Centres at the patch corners can sit a hair OUTSIDE the
        // footprint (the B-spline fit's rim normal tilts slightly
        // outward) — no surface exists there, so the inversion
        // correctly returns null; the verifier's probes are inset
        // and never query those.
        if (p.x < 0 || p.x > 60 || p.y < 0 || p.y > 40) continue;
        const hz = nurbsSurfaceHeightAt(data, uv, p.x, p.y);
        expect(hz).not.toBeNull();
        const dz = p.z - hz!;
        expect(dz).toBeGreaterThanOrEqual(R - 1e-6);
        expect(dz).toBeLessThanOrEqual(R / 0.9);
      }
    }
  }, 60_000);
});
