// kernel/kernel.ts — the kernel interface.
//
// The kernel is the only layer that touches Open CASCADE
// (occt-wasm 5.18.6, the V4.2 spike's finding). Its interface is
// the typed OcctKernel surface, narrowed to what the classifier
// needs (V4.2 spike: six needs, all covered in running code):
// import a STEP, walk sub-shapes, read surface/curve data,
// classify points on faces, tessellate, measure.
//
// The spike's gotchas are recorded here because they shape how
// the interface is USED, not just what it contains — the
// classifier port (V4.4) inherits them:
//   * surfaceData's plane normal ignores face orientation — use
//     surfaceNormal(face, u, v) for the true (oriented) normal.
//   * The UV-box centre is not interior on holed faces — sample
//     from the face's own tessellation, never from uvBounds.
//   * Wire order needs shapeOrientation — wires arrive in
//     orientation order, not geometric order.
//   * exportStep prints transfer statistics to stdout — SOLVED
//     in V4.5 (see createKernel): the Emscripten module is
//     created with `print` overridden to a no-op, so the OCCT
//     "Statistics on Transfer (Write)" chatter never reaches fd 1
//     and the CLI's --json contract (exactly one JSON object on
//     stdout) holds. `printErr` is left at its default, so real
//     WASM errors still surface on stderr. The worker shape the
//     V4.2 spike proposed does NOT fit this kernel: the
//     OcctWorker proxy lacks pointOnSurface, curvePointAtParam,
//     curveTangent, projectPointOnEdge, getFaceCylinderData,
//     outerWire, containsPoint, getSurfaceCenterOfMass,
//     vertexPosition, uvFromPoint, projectPointOnFace,
//     curveParameters, curveIsClosed and curveIsPeriodic — all
//     of which the classifier needs — so a worker-based kernel
//     cannot run the classifier. Print injection is the solve;
//     it is verified by lib/kernel/kernel.test.ts.
import { OcctKernel, BooleanOp, type InitOptions, type OcctModuleFactory } from "occt-wasm";
// @ts-expect-error -- occt-wasm.js is generated at build time, no .d.ts
import factoryDefault from "occt-wasm/dist/occt-wasm.js";
//
// Error policy: an occt failure throws OcctError (the wasm
// wrapper's own error). The kernel does NOT translate it — the
// translation to a named CamwiseError happens at the pipeline
// boundary (camwiseFromUnknown, model/errors.ts), so a kernel
// bug is never relabelled as a user-facing named error. The
// classifier maps OcctError to step_unreadable / no_solids /
// internal_error as appropriate (V4.4).
//
// Lifecycle: a kernel is created once per run
// (createKernel), shapes are released when done (release), and
// checkpoint()/releaseSince() scope allocations to one stage so
// a stage that forgets a handle does not leak the run. The
// kernel is a value, not a singleton — tests and the CLI each
// create their own.

import type {
  BoundingBox,
  BoundingBoxOptions,
  CurveData,
  CurveKind,
  Mesh,
  PointClassification,
  ShapeHandle,
  ShapeOrientation,
  ShapeType,
  StepExportOptions,
  SurfaceData,
  SurfaceKind,
  TessellateOptions,
  UVBounds,
  Vec3,
} from "./types.ts";

/** The kernel interface: the OcctKernel surface, narrowed to
 * what the classifier needs. Every method that takes a shape
 * takes a handle from this kernel; handles from another kernel
 * are meaningless. */
export interface Kernel {
  /** The underlying occt-wasm kernel, for the rare call the
   * interface does not cover yet. Reaching through here is a
   * porting smell — if a stage needs it regularly, the method
   * belongs on this interface. */
  readonly raw: OcctKernel;

  /** Import a STEP file into a shape handle. */
  importStep(data: string | ArrayBuffer): ShapeHandle;

  /** The shape's kind. */
  getShapeType(shape: ShapeHandle): ShapeType;
  /** The sub-shapes of one kind under a shape. */
  getSubShapes(shape: ShapeHandle, type: "vertex" | "edge" | "wire" | "face" | "shell" | "solid"): ShapeHandle[];
  /** The orientation of a sub-shape (wire order depends on it). */
  shapeOrientation(shape: ShapeHandle): ShapeOrientation;

  /** Surface kind and data for a face. surfaceData's plane
   * normal ignores orientation — use surfaceNormal for the
   * true normal. */
  surfaceType(face: ShapeHandle): SurfaceKind;
  surfaceData(face: ShapeHandle): SurfaceData;
  /** The true (oriented) surface normal at (u, v). */
  surfaceNormal(face: ShapeHandle, u: number, v: number): Vec3;
  /** The point on the face's underlying surface at (u, v).
   * The classifier needs it for Python's Face.center():
   * build123d returns the centre of mass for planar faces
   * but the surface point at the UV-box centre for
   * non-planar ones — the post-processing location (outer
   * edge vs pocket floor) and the flag text depend on it. */
  surfacePoint(face: ShapeHandle, u: number, v: number): Vec3;

  /** Curve kind, data, and evaluation for an edge. */
  curveType(edge: ShapeHandle): CurveKind;
  curveData(edge: ShapeHandle): CurveData;
  curveParameters(edge: ShapeHandle): { first: number; last: number };
  curvePointAtParam(edge: ShapeHandle, param: number): Vec3;
  /** The curve tangent at a parameter (loop building). */
  curveTangent(edge: ShapeHandle, param: number): Vec3;
  /** The edge's length, and whether it is closed / periodic. */
  curveLength(edge: ShapeHandle): number;
  curveIsClosed(edge: ShapeHandle): boolean;
  curveIsPeriodic(edge: ShapeHandle): boolean;
  /** The closest point on an edge to a point, with the tangent
   * and parameter there. */
  projectPointOnEdge(edge: ShapeHandle, point: Vec3): { point: Vec3; tangent: Vec3; parameter: number };

  /** Whether a (u, v) point is inside, on, or outside a face. */
  classifyPointOnFace(face: ShapeHandle, u: number, v: number): PointClassification;
  /** Whether a point is inside a solid (with tolerance). */
  containsPoint(shape: ShapeHandle, point: Vec3, tolerance?: number): boolean;

  /** Tessellate a shape into a mesh (positions / normals /
   * indices, grouped by face). Defaults: linearDeflection 0.1,
   * angularDeflection 0.5. */
  tessellate(shape: ShapeHandle, options?: TessellateOptions): Mesh;
  meshShape(shape: ShapeHandle, options?: TessellateOptions): Mesh;

  /** The shape's bounding box. The useTriangulation overload
   * is the fast path; the precise option is the exact one. */
  getBoundingBox(shape: ShapeHandle, options?: BoundingBoxOptions): BoundingBox;
  getVolume(shape: ShapeHandle): number;
  getSurfaceArea(shape: ShapeHandle): number;
  getSurfaceCenterOfMass(face: ShapeHandle): Vec3;
  vertexPosition(vertex: ShapeHandle): Vec3;

  /** The face's UV bounds. The box centre is NOT interior on
   * holed faces — sample from the tessellation instead. */
  uvBounds(face: ShapeHandle): UVBounds;
  /** Project a 3D point onto a face, returning [u, v]. */
  uvFromPoint(face: ShapeHandle, point: Vec3): { u: number; v: number };
  /** Project a 3D point onto a face, returning the closest
   * point on the face. */
  projectPointOnFace(face: ShapeHandle, point: Vec3): Vec3;
  /** A cylindrical face's radius and handedness (null when the
   * face is not a cylinder) — the classifier reads hole
   * diameters from this, not from a tessellation. */
  getFaceCylinderData(face: ShapeHandle): { radius: number; isDirect: boolean } | null;
  /** The face's outer wire (orientation-aware). */
  outerWire(face: ShapeHandle): ShapeHandle;

  /** Build a planar face bounded by a closed planar wire (on
   * the wire's plane — the wire's inner wires are NOT carried,
   * so the face is the wire's outline filled: a holed face's
   * outer-wire face is larger than the face). */
  makeFace(wire: ShapeHandle): ShapeHandle;
  /** Translate a shape by (dx, dy, dz). Returns a new shape;
   * the input is left untouched. A pure translation (unlike a
   * general transform) preserves wire orientation. */
  translate(shape: ShapeHandle, dx: number, dy: number, dz: number): ShapeHandle;
  /** Boolean union of coplanar faces, as the silhouette fuse
   * needs it: the result's faces are the union's connected
   * components, one face per component (disjoint faces stay
   * separate). The plain fuse/fuseAll keep every general-fuse
   * cell — a partial overlap comes back as the overlap plus the
   * two remainders (three faces) instead of one union face —
   * so this folds booleanOp with simplifyAngularTolerance,
   * which unifies same-domain faces and edges (verified
   * first-hand on container P01: a half-overlap fuse is 3
   * cells without it, 1 face with it, area the exact union).
   * One face is returned as-is (no boolean needed). */
  fuseFaces(faces: ShapeHandle[]): ShapeHandle;

  /** Apply a 3x4 transform matrix to a shape. */
  transform(shape: ShapeHandle, matrix: number[]): ShapeHandle;
  /** Re-tag a shape with a TopLoc_Location from a 3x4 matrix
   * (same 12-double layout as transform). Shares the
   * underlying topology instead of deep-copying it — a pure
   * move is O(1), and (unlike transform's copy rebuild) the
   * wire traversal direction is preserved, exactly like
   * Python's build123d moved() (V4.5: the copy rebuild
   * reverses the outer wire, which the DXF signature
   * records). A single composed matrix only: located
   * REPLACES the location, so a multi-step move must compose
   * its matrices first. */
  located(shape: ShapeHandle, matrix: number[]): ShapeHandle;
  /** Export a shape to STEP text. Silent on stdout: createKernel
   * injects a no-op `print` into the Emscripten module, so the
   * OCCT transfer statistics never reach fd 1 (V4.5). */
  exportStep(shape: ShapeHandle, options?: StepExportOptions): string;

  /** Release a handle's memory. */
  release(shape: ShapeHandle): void;
  /** Release all handles. */
  releaseAll(): void;
  /** Mark the current allocation point; releaseSince(mark)
   * releases everything allocated after it. */
  checkpoint(): number;
  releaseSince(mark: number): void;

  /** Whether the raw OCCT kernel object is still alive.
   * False after dispose, or after occt-wasm's
   * FinalizationRegistry collects a dropped wrapper and
   * deletes the raw kernel (v426kernelalloclean: heavy
   * allocation between solids can trigger that collection,
   * and the next kernel call then throws a raw Embind
   * deleted-object error mid-solid). A cheap checkpoint()
   * probe — no shape needed, no allocation of note; never
   * throws for a dead kernel, idempotent. Classifier-side
   * measurement code must still stay allocation-lean (the
   * pinchloberecord §4.5 record); this seam only turns a
   * silent death into a named failure at a solid boundary.
   * The kernel is caller-owned: a dead kernel cannot be
   * recreated here (its shapes are gone) — the caller must
   * create a fresh kernel and re-import. */
  isAlive(): boolean;

  /** Dispose the kernel itself. */
  [Symbol.dispose](): void;
}

/** The options for creating a kernel: the occt-wasm init
 * options (wasm path / buffer). No default is provided — the
 * caller (CLI or server) knows where the wasm lives. */
export type KernelOptions = InitOptions;

/** The Emscripten module factory with OCCT's stdout chatter
 * silenced: the factory receives `print: () => {}`, so the
 * "Statistics on Transfer (Write)" text exportStep emits never
 * reaches fd 1. `printErr` is untouched — real WASM errors
 * still surface on stderr. A caller that supplies its own
 * `createModule` owns the print behaviour (its factory is used
 * as-is). */
const quietFactory: OcctModuleFactory = (opts) =>
  factoryDefault({ ...opts, print: () => {} });

/** Create a kernel. Awaits the wasm module; throws OcctError
 * when the module cannot load. The caller owns the kernel and
 * disposes it (try/finally or `using`). */
export async function createKernel(options?: KernelOptions): Promise<Kernel> {
  const raw = await OcctKernel.init({
    ...options,
    createModule: options?.createModule ?? quietFactory,
  });
  const kernel: Kernel = {
    raw,
    importStep: (data) => raw.importStep(data),
    getShapeType: (shape) => raw.getShapeType(shape),
    getSubShapes: (shape, type) => raw.getSubShapes(shape, type),
    shapeOrientation: (shape) => raw.shapeOrientation(shape),
    surfaceType: (face) => raw.surfaceType(face),
    surfaceData: (face) => raw.surfaceData(face),
    surfaceNormal: (face, u, v) => raw.surfaceNormal(face, u, v),
    surfacePoint: (face, u, v) => raw.pointOnSurface(face, u, v),
    curveType: (edge) => raw.curveType(edge),
    curveData: (edge) => raw.curveData(edge),
    curveParameters: (edge) => raw.curveParameters(edge),
    curvePointAtParam: (edge, param) => raw.curvePointAtParam(edge, param),
    curveTangent: (edge, param) => raw.curveTangent(edge, param),
    curveLength: (edge) => raw.curveLength(edge),
    curveIsClosed: (edge) => raw.curveIsClosed(edge),
    curveIsPeriodic: (edge) => raw.curveIsPeriodic(edge),
    projectPointOnEdge: (edge, point) => raw.projectPointOnEdge(edge, point),
    classifyPointOnFace: (face, u, v) => raw.classifyPointOnFace(face, u, v),
    containsPoint: (shape, point, tolerance) => raw.containsPoint(shape, point, tolerance),
    tessellate: (shape, options) => raw.tessellate(shape, options),
    meshShape: (shape, options) => raw.meshShape(shape, options),
    getBoundingBox: (shape, options) => raw.getBoundingBox(shape, options as BoundingBoxOptions),
    getVolume: (shape) => raw.getVolume(shape),
    getSurfaceArea: (shape) => raw.getSurfaceArea(shape),
    getSurfaceCenterOfMass: (face) => raw.getSurfaceCenterOfMass(face),
    vertexPosition: (vertex) => raw.vertexPosition(vertex),
    uvBounds: (face) => raw.uvBounds(face),
    uvFromPoint: (face, point) => raw.uvFromPoint(face, point),
    projectPointOnFace: (face, point) => raw.projectPointOnFace(face, point),
    getFaceCylinderData: (face) => raw.getFaceCylinderData(face),
    outerWire: (face) => raw.outerWire(face),
    makeFace: (wire) => raw.makeFace(wire),
    translate: (shape, dx, dy, dz) => raw.translate(shape, dx, dy, dz),
    fuseFaces: (faces) => {
      if (faces.length === 0) throw new Error("fuseFaces: no faces");
      let acc = faces[0]!;
      for (const f of faces.slice(1)) {
        // booleanOp needs at least one argument and one tool;
        // the accumulator is the argument, the next face the
        // tool. simplifyAngularTolerance unifies the
        // same-domain cells (coplanar faces are 0 apart, so
        // 1e-6 rad unifies them while leaving any real dihedral
        // — degrees, not microradians — alone).
        acc = raw.booleanOp(BooleanOp.Fuse, [acc], [f], { simplifyAngularTolerance: 1e-6 }).result;
      }
      return acc;
    },
    transform: (shape, matrix) => raw.transform(shape, matrix),
    located: (shape, matrix) => raw.located(shape, matrix),
    exportStep: (shape, options) => raw.exportStep(shape, options),
    release: (shape) => raw.release(shape),
    releaseAll: () => raw.releaseAll(),
    checkpoint: () => raw.checkpoint(),
    releaseSince: (mark) => raw.releaseSince(mark),
    isAlive: () => {
      try {
        raw.checkpoint();
        return true;
      } catch (e) {
        // The Embind deleted-object error is the death
        // signal; anything else is a real kernel failure
        // and must not be relabelled as mere death.
        if (e instanceof Error && e.message.includes("deleted object")) return false;
        throw e;
      }
    },
    [Symbol.dispose]: () => raw[Symbol.dispose](),
  };
  return kernel;
}
