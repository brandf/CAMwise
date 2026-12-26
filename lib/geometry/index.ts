// geometry/ — the public entry point for the layer.
//
// Everything above geometry/ reaches loops and the DXF writer
// through here — never by importing a deep file (the import lint
// enforces it). Within the layer, modules import each other
// directly.

export * from "./bbox.ts";
export * from "./loops.ts";
export * from "./segments.ts";
export * from "./dxf.ts";
export * from "./dxf_read.ts";
export * from "./offset.ts";
export * from "./step_overcut.ts";
export * from "./signature.ts";
export * from "./nurbs.ts";
export * from "./lead_in.ts";
export * from "./partial_chamfer.ts";
export * from "./partial_roundover.ts";
export * from "./dogbone.ts";
export * from "./engraving.ts";
