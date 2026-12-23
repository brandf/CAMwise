// lib/ — the public entry point for the camwise library.
//
// One package, eight layers (V4_SCOPE.md §3 + V5.2 design),
// low to high:
//   kernel(0) < geometry(1) < model(2) < design(3) <
//   pipeline(4) < execution(5) < app(6)
// plus view/, a side consumer of execution + model only.
//
// A consumer imports a layer's index, never a deep file:
//   import { Job, readJob } from "./lib/model/index.ts";
//   import { createKernel } from "./lib/kernel/index.ts";
// The import lint (scripts/check-layer-imports.ts) enforces
// the direction and the entry points.

export * from "./kernel/index.ts";
export * from "./geometry/index.ts";
export * from "./model/index.ts";
export * from "./design/index.ts";
export * from "./pipeline/index.ts";
export * from "./execution/index.ts";
export * from "./app/index.ts";
export * from "./view/index.ts";
