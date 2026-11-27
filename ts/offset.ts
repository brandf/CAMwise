// ts/offset.ts — SHIM (V4.10): the implementation moved to the
// library (lib/geometry/offset.ts for the offsetter + queries,
// lib/geometry/loops.ts for the loop primitives, lib/geometry/
// dxf_read.ts for the DXF parsing). This file exists only so
// V3-era importers keep working until their own move; new code
// imports from the library. The export surface below is the old
// one, name for name (pointInPolygon is the offsetter's Pt-taking
// ray cast, renamed pointInLoop in the library to avoid the
// px/py version in segments.ts; fmt is the offsetter's
// 3-decimal debug formatter, renamed fmtTrace in the library
// to avoid the 2-decimal fmt in segments.ts).

export { parseDxf, entitiesToSegs, parseLwpl } from "../lib/geometry/dxf_read.ts";
export {
  repairArcsInLayer,
  assemble,
  loopPoints,
  segPoints,
  areaOf,
  dist,
  norm,
  TAU,
  segStart,
  segEnd,
  segReverse,
  segDirStart,
  segDirEnd,
} from "../lib/geometry/loops.ts";
export {
  distToLoop,
  distToSeg,
  offsetLoop,
  nestingDepth,
  selfIntersects,
  branchAngle,
  offsetSeg,
  onSeg,
  lineLineIntersect,
  segIntersectCandidates,
  segsCross,
} from "../lib/geometry/offset.ts";
export { pointInLoop as pointInPolygon, fmtTrace as fmt } from "../lib/geometry/offset.ts";
export type { Pt, Seg, Loop } from "../lib/geometry/loops.ts";
