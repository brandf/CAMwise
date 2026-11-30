// SHIM (V4.10): the implementation moved to the library (execution/validate_job.ts).
// This file exists only so V3-era importers keep working until
// their own move; new code imports from the library.

export * from "../lib/execution/validate_job.ts";
import { main } from "../lib/execution/validate_job.ts";

if (import.meta.main) main();
