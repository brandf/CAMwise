// kernel/types.ts — the narrow kernel vocabulary.
//
// This file re-exports exactly the occt-wasm types the rest of
// the library needs, under camwise names, and nothing else. The
// kernel is the only layer that imports occt-wasm; geometry and
// above never see the WASM surface (the import lint enforces
// it). The types are re-exported verbatim from occt-wasm's own
// declarations (dist/index.d.ts + types.d.ts, 5.18.6) — the
// kernel interface (kernel.ts) is the place that hides them.

export type {
  OcctKernel,
  ShapeHandle,
  Vec3,
  BoundingBox,
  Mesh,
  TessellateOptions,
  BoundingBoxOptions,
  SurfaceData,
  SurfaceKind,
  NurbsSurfaceData,
  NurbsSurfaceInput,
  CurveData,
  CurveKind,
  PointClassification,
  ShapeType,
  ShapeOrientation,
  UVBounds,
  StepExportOptions,
  InitOptions,
} from "occt-wasm";
