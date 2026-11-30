// ts/z_zero.ts — SHIM (V4.10): the implementation moved to
// lib/model/z_zero.ts (the ZZero type itself lives in
// lib/model/config.ts). This file exists only so V3-era importers
// keep working until their own move; new code imports from the
// library.

export { zZeroOf, displayZ } from "../lib/model/z_zero.ts";
export type { ZZero } from "../lib/model/config.ts";
