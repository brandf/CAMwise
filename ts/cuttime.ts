// SHIM (V4.10): the implementation moved to the library (execution/cuttime.ts).
// This file exists only so V3-era importers keep working until
// their own move; new code imports from the library.

export * from "../lib/execution/cuttime.ts";
import { main } from "../lib/execution/cuttime.ts";

if (import.meta.main) main();
