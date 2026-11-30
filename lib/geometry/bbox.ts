// geometry/bbox.ts — bounding-box operations (V4.5).
//
// The solid bbox is the UNION of the per-face bboxes, NOT
// kernel.getBoundingBox(solid): the kernel's whole-shape box
// adds a uniform +/-1e-7 tolerance gap, while Python's
// build123d bounding_box() uses BRepBndLib.AddOptimal —
// per-face optimal boxes unioned, which the per-face precise
// boxes reproduce bit-identically (V4.4: machined BSpline
// faces -2.0000001/14.0000001 on both sides). Every bbox a
// stage reasons about (rotation centre, material prune,
// bottom-align, stock) is this union, never the whole-shape
// box.
import type { BoundingBox, Kernel, ShapeHandle, Vec3 } from "../kernel/index.ts";

/** The union of a list of boxes (component-wise min/max).
 * The identity is the empty box (infinities) — the same
 * reduce classifySolid used inline before V4.5. */
export function unionBoundingBoxes(boxes: BoundingBox[]): BoundingBox {
  return boxes.reduce(
    (u, f) => ({
      xmin: Math.min(u.xmin, f.xmin),
      ymin: Math.min(u.ymin, f.ymin),
      zmin: Math.min(u.zmin, f.zmin),
      xmax: Math.max(u.xmax, f.xmax),
      ymax: Math.max(u.ymax, f.ymax),
      zmax: Math.max(u.zmax, f.zmax),
    }),
    {
      xmin: Infinity,
      ymin: Infinity,
      zmin: Infinity,
      xmax: -Infinity,
      ymax: -Infinity,
      zmax: -Infinity,
    },
  );
}

/** A solid's bbox: the union of its faces' precise boxes.
 * Bit-identical to Python's solid.bounding_box() (V4.4). */
export function solidBoundingBox(kernel: Kernel, solid: ShapeHandle): BoundingBox {
  const faces = kernel.getSubShapes(solid, "face");
  return unionBoundingBoxes(faces.map((f) => kernel.getBoundingBox(f)));
}

/** A bbox's centre — Python's (bb.min + bb.max) / 2, the
 * point rotations happen about (orient_search.rotate_solid,
 * auto_orient.rot_about_centre). */
export function bboxCentre(bb: BoundingBox): Vec3 {
  return {
    x: (bb.xmin + bb.xmax) / 2,
    y: (bb.ymin + bb.ymax) / 2,
    z: (bb.zmin + bb.zmax) / 2,
  };
}
