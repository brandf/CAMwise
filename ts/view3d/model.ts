// ts/view3d/model.ts — SHIM (V4.10): the implementation moved to
// lib/execution/moves.ts (the move math, incl. the B1
// top-alignment stockTopMm). This file exists only so V3-era
// importers keep working until their own move; new code imports
// from the library.

export * from "../../lib/execution/moves.ts";
