// SHIM (V4.10): the implementation moved to the library (execution/toolpaths.ts).
// This file exists only so V3-era importers keep working until
// their own move; new code imports from the library.

export * from "../lib/execution/toolpaths.ts";
import { main } from "../lib/execution/toolpaths.ts";

if (import.meta.main) main();
