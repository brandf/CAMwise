// SHIM (V4.10): the implementation moved to the library (execution/gcode.ts).
// This file exists only so V3-era importers keep working until
// their own move; new code imports from the library.

export * from "../lib/execution/gcode.ts";
import { main } from "../lib/execution/gcode.ts";

if (import.meta.main) main();
