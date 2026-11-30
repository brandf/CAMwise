// SHIM (V4.10): the implementation moved to the library (execution/geometry.ts).
// This file exists only so V3-era importers keep working until
// their own move; new code imports from the library.

export * from "../lib/execution/geometry.ts";
import { main } from "../lib/execution/geometry.ts";

if (import.meta.main) main();
