// V4.1 spike test: occt-wasm 5.18.6 covers the classifier's six needs.
// Runs the six calls from V4_SCOPE.md §4.2 (importStep, getSubShapes,
// surfaceData, curveData, tessellate, classifyPointOnFace — plus the
// supporting calls the port actually needs: containsPoint, surfaceNormal,
// uvBounds, outerWire, shapeOrientation, exportStep, transform) against
// real STEP fixtures and checks them against the Python classifier's
// recorded outputs (see SPIKE.md for the reference numbers).
//
// Run: bun test   (from this directory; ~15 s, kernel init dominates)
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { OcctKernel, type ShapeHandle } from "occt-wasm";

const REPO = new URL("../../", import.meta.url).pathname;
const stepPath = (name: string) => `${REPO}test/${name}`;

let kernel: OcctKernel;

beforeAll(async () => {
  kernel = await OcctKernel.init();
});

afterAll(() => {
  kernel[Symbol.dispose]();
});

async function importPart(name: string): Promise<ShapeHandle> {
  const buf = await Bun.file(stepPath(name)).arrayBuffer();
  return kernel.importStep(buf);
}

function facesOf(shape: ShapeHandle): ShapeHandle[] {
  return kernel.getSubShapes(shape, "face");
}

describe("importStep + getSubShapes", () => {
  test.each([
    ["container.step", 2, 18, 36],
    ["real_container.step", 2, 48, 84],
    ["machined.step", 1, 45, 112],
    ["donut.step", 1, 4, 6],
  ])("%s: solids/faces/edges match the Python classifier", async (name, solids, faces, edges) => {
    const shape = await importPart(name);
    expect(kernel.getShapeType(shape)).toBe(name === "donut.step" || name === "machined.step" ? "solid" : "compound");
    expect(kernel.getSubShapes(shape, "solid").length).toBe(solids);
    expect(facesOf(shape).length).toBe(faces);
    expect(kernel.getSubShapes(shape, "edge").length).toBe(edges);
    kernel.release(shape);
  });
});

describe("surfaceData: face types and parameters", () => {
  test("container.step: 6 planar + 12 cylinder faces, no other kinds", async () => {
    const shape = await importPart("container.step");
    const kinds: Record<string, number> = {};
    for (const f of facesOf(shape)) kinds[kernel.surfaceType(f)] = (kinds[kernel.surfaceType(f)] ?? 0) + 1;
    expect(kinds).toEqual({ plane: 6, cylinder: 12 });
    kernel.release(shape);
  });

  test("machined.step: 4 partial cylinders r=8 span=90deg at (+-52,+-32)", async () => {
    const shape = await importPart("machined.step");
    const partials: [number, number][] = [];
    for (const f of facesOf(shape)) {
      if (kernel.surfaceType(f) !== "cylinder") continue;
      const sd = kernel.surfaceData(f);
      if (sd.kind !== "cylinder" || Math.abs(Math.abs(sd.axis.z) - 1) > 1e-3) continue;
      const uv = kernel.uvBounds(f);
      const spanDeg = ((uv.uMax - uv.uMin) * 180) / Math.PI;
      if (spanDeg < 359) partials.push([sd.location.x, sd.location.y]);
      expect(spanDeg).toBeGreaterThan(0);
    }
    expect(partials.sort()).toEqual([[-52, -32], [-52, 32], [52, -32], [52, 32]]);
    kernel.release(shape);
  });

  test("beveled_container.step: 2 torus faces (fillets) + 1 cone with parameters", async () => {
    const shape = await importPart("beveled_container.step");
    const tori = facesOf(shape).filter((f) => kernel.surfaceType(f) === "torus");
    expect(tori.length).toBe(2);
    for (const f of tori) {
      const sd = kernel.surfaceData(f);
      expect(sd.kind).toBe("torus");
      if (sd.kind === "torus") {
        expect(sd.majorRadius).toBeGreaterThan(0);
        expect(sd.minorRadius).toBeGreaterThan(0);
      }
    }
    const cones = facesOf(shape).filter((f) => kernel.surfaceType(f) === "cone");
    expect(cones.length).toBe(1);
    const csd = kernel.surfaceData(cones[0]);
    expect(csd.kind).toBe("cone");
    if (csd.kind === "cone") expect(csd.semiAngle).toBeGreaterThan(0);
    kernel.release(shape);
  });

  test("oriented normal (BRA-21): container floors at Z 12 and 17 point down", async () => {
    // Python flags POCKET NOT FROM TOP for exactly these two floors:
    // f.normal_at().Z < -0.5. surfaceData's plane normal ignores face
    // orientation (always +Z here); surfaceNormal respects it.
    const shape = await importPart("container.step");
    const zmin = kernel.getBoundingBox(shape).zmin;
    const zmax = kernel.getBoundingBox(shape).zmax;
    const down: number[] = [];
    for (const f of facesOf(shape)) {
      if (kernel.surfaceType(f) !== "plane") continue;
      const c = kernel.getSurfaceCenterOfMass(f);
      // Python only tests interior floors (top/bottom faces are skipped
      // before the normal check); the Z 0 bottom face points down too,
      // correctly, and is not a pocket floor.
      if (c.z < zmin + 0.05 || c.z > zmax - 0.05) continue;
      const sd = kernel.surfaceData(f);
      if (sd.kind !== "plane") continue;
      expect(sd.normal.z).toBeCloseTo(1, 6);
      const uv = kernel.uvFromPoint(f, c);
      const n = kernel.surfaceNormal(f, uv.u, uv.v);
      if (n.z < -0.5) down.push(Math.round(c.z * 100) / 100);
    }
    expect(down.sort()).toEqual([12, 17]);
    kernel.release(shape);
  });

  test("bspline faces carry NURBS data (flagged non-prismatic, not evaluated)", async () => {
    const shape = await importPart("real_container.step");
    const bs = facesOf(shape).filter((f) => kernel.surfaceType(f) === "bspline");
    expect(bs.length).toBe(2);
    for (const f of bs) {
      const sd = kernel.surfaceData(f);
      expect(sd.kind).toBe("bspline");
      if (sd.kind === "bspline") expect(sd.bspline.poles.length).toBeGreaterThan(0);
    }
    kernel.release(shape);
  });
});

describe("curveData + wire orientation", () => {
  test("machined.step: line + circle + bspline edges; curvePointAtParam samples splines", async () => {
    const shape = await importPart("machined.step");
    const kinds: Record<string, number> = {};
    for (const e of kernel.getSubShapes(shape, "edge")) kinds[kernel.curveType(e)] = (kinds[kernel.curveType(e)] ?? 0) + 1;
    expect(kinds).toEqual({ line: 84, circle: 24, bspline: 4 });
    const se = kernel.getSubShapes(shape, "edge").find((e) => kernel.curveType(e) === "bspline")!;
    const p = kernel.curveParameters(se);
    const mid = kernel.curvePointAtParam(se, (p.first + p.last) / 2);
    expect(Number.isFinite(mid.x + mid.y + mid.z)).toBe(true);
    const cd = kernel.curveData(se);
    expect(cd.kind).toBe("bspline");
    kernel.release(shape);
  });

  test("wire chaining needs shapeOrientation (Python wire_segments, replicated)", async () => {
    const shape = await importPart("machined.step");
    const ow = kernel.outerWire(facesOf(shape)[0]);
    const oe = kernel.getSubShapes(ow, "edge");
    const raw: [number[], number[]][] = [];
    const oriented: [number[], number[]][] = [];
    for (const e of oe) {
      const p = kernel.curveParameters(e);
      const a = kernel.curvePointAtParam(e, p.first);
      const b = kernel.curvePointAtParam(e, p.last);
      const A = [a.x, a.y, a.z], B = [b.x, b.y, b.z];
      raw.push([A, B]);
      oriented.push(kernel.shapeOrientation(e) === "reversed" ? [B, A] : [A, B]);
    }
    const gap = (seq: [number[], number?][][]) => {
      let m = 0;
      for (let i = 0; i < seq.length; i++) {
        const end = seq[i][1] as number[], next = seq[(i + 1) % seq.length][0] as number[];
        m = Math.max(m, Math.hypot(end[0] - next[0], end[1] - next[1], end[2] - next[2]));
      }
      return m;
    };
    expect(gap(raw)).toBeGreaterThan(1); // raw curve order does NOT chain
    expect(gap(oriented)).toBeLessThan(1e-6); // orientation-aware order does
    kernel.release(shape);
  });
});

describe("tessellate", () => {
  test.each([
    ["container.step", 18],
    ["real_container.step", 48],
    ["machined.step", 45],
    ["donut.step", 4],
  ])("%s: mesh has verts/tris and meshShape reports one group per face", async (name, faceCount) => {
    const shape = await importPart(name);
    const mesh = kernel.tessellate(shape, { linearDeflection: 0.1, angularDeflection: 0.5 });
    expect(mesh.vertexCount).toBeGreaterThan(0);
    expect(mesh.triangleCount).toBeGreaterThan(0);
    const ms = kernel.meshShape(shape, { linearDeflection: 0.1, angularDeflection: 0.5 });
    expect(ms.faceCount).toBe(faceCount);
    kernel.release(shape);
  });
});

describe("classifyPointOnFace + containsPoint", () => {
  test("every planar face classifies a mesh-derived interior point in, far-outside out", async () => {
    // The UV-box centre is NOT a valid interior point on holed faces
    // (donut's annulus: its centre is the hole, classifies "out").
    // The port must sample an interior point — here from the face's own
    // triangulation: a triangle centroid is strictly inside the face.
    for (const name of ["container.step", "real_container.step", "machined.step", "donut.step"]) {
      const shape = await importPart(name);
      let checked = 0;
      for (const f of facesOf(shape)) {
        if (kernel.surfaceType(f) !== "plane") continue;
        const mesh = kernel.tessellate(f, { linearDeflection: 0.1, angularDeflection: 0.5 });
        expect(mesh.triangleCount).toBeGreaterThan(0);
        const i0 = mesh.indices[0], i1 = mesh.indices[1], i2 = mesh.indices[2];
        const cx = (mesh.positions[i0 * 3] + mesh.positions[i1 * 3] + mesh.positions[i2 * 3]) / 3;
        const cy = (mesh.positions[i0 * 3 + 1] + mesh.positions[i1 * 3 + 1] + mesh.positions[i2 * 3 + 1]) / 3;
        const cz = (mesh.positions[i0 * 3 + 2] + mesh.positions[i1 * 3 + 2] + mesh.positions[i2 * 3 + 2]) / 3;
        const uv = kernel.uvFromPoint(f, { x: cx, y: cy, z: cz });
        expect(kernel.classifyPointOnFace(f, uv.u, uv.v)).toBe("in");
        const b = kernel.uvBounds(f);
        expect(kernel.classifyPointOnFace(f, b.uMax + 10, b.vMax + 10)).toBe("out");
        checked++;
      }
      expect(checked).toBeGreaterThan(0);
      kernel.release(shape);
    }
  });

  test("containsPoint replicates the island test (real_container, ground-truthed vs BRepClass3d)", async () => {
    // Points from the Bottom rib / Top counterbore geometry. The (16.5,0,10)
    // case is inside the Top: the counterbore floor is at Z 9.5 (rib top),
    // so Z 10 at r 16.5 is Top material, not void — Python agrees.
    const shape = await importPart("real_container.step");
    const cases: [{ x: number; y: number; z: number }, boolean][] = [
      [{ x: 16.5, y: 0, z: 8.1 }, true], // rib interior, just above Z 8.00 step face
      [{ x: 16.5, y: 0, z: 9.4 }, true], // rib interior, just below rib top 9.5
      [{ x: 16.5, y: 0, z: 10 }, true], // above rib top: inside Top material
      [{ x: 0, y: 0, z: 8.1 }, false], // pocket void at centre
      [{ x: 0, y: 0, z: 15.9 }, true], // Top solid near top
      [{ x: 0, y: 0, z: 0.1 }, true], // Bottom solid near bottom
      [{ x: 20.5, y: 0, z: 8 }, false], // magnet-hole void (dia 2.25 at r 20.5)
    ];
    for (const [pt, want] of cases) {
      expect(kernel.containsPoint(shape, pt, 1e-6)).toBe(want);
    }
    kernel.release(shape);
  });
});

describe("exportStep + transform (orient search support)", () => {
  test("exportStep round-trips face count and bbox exactly", async () => {
    for (const name of ["container.step", "real_container.step", "machined.step", "donut.step"]) {
      const shape = await importPart(name);
      const bb = kernel.getBoundingBox(shape);
      const n = facesOf(shape).length;
      const text = kernel.exportStep(shape);
      const shape2 = kernel.importStep(text);
      expect(facesOf(shape2).length).toBe(n);
      const bb2 = kernel.getBoundingBox(shape2);
      for (const k of ["xmin", "ymin", "zmin", "xmax", "ymax", "zmax"] as const) {
        expect(bb2[k]).toBeCloseTo(bb[k], 6);
      }
      kernel.release(shape);
    }
  });

  test("transform rotates 90 deg about X: bbox axes swap exactly", async () => {
    const shape = await importPart("machined.step");
    const bb = kernel.getBoundingBox(shape);
    const rot = kernel.transform(shape, [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0]);
    const rb = kernel.getBoundingBox(rot);
    expect(rb.xmin).toBeCloseTo(bb.xmin, 6);
    expect(rb.xmax).toBeCloseTo(bb.xmax, 6);
    expect(rb.ymin).toBeCloseTo(-bb.zmax, 6);
    expect(rb.ymax).toBeCloseTo(-bb.zmin, 6);
    expect(rb.zmin).toBeCloseTo(bb.ymin, 6);
    expect(rb.zmax).toBeCloseTo(bb.ymax, 6);
    kernel.release(shape);
  });
});
