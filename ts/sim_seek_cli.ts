// SHIM (V4.10): the implementation moved to the library (execution/sim_seek_cli.ts).
// This file exists only so V3-era importers keep working until
// their own move; new code imports from the library.

export * from "../lib/execution/sim_seek_cli.ts";
import { main } from "../lib/execution/sim_seek_cli.ts";

if (import.meta.main) void main();
