// execution/ — the public entry point for the layer.
//
// Everything above execution/ reaches the compute backend, the
// execution stages, and the execution engines through here —
// never by importing a deep file (the import lint enforces it).
//
// Two names stay out of this barrel on purpose (V4.10):
//   - `checkClamps`: the engine in clamp_check.ts (exported
//     here) and the stage stub in stages.ts (same name, the
//     (ctx, job) -> Job stage shape) are different functions.
//     The stage stub stays reachable by deep import until the
//     stages are wired; the public name is the engine.
//   - the CLI entry points (`main` in toolpaths.ts, cuttime.ts,
//     geometry.ts, sim_verify.ts, sim_seek_cli.ts, gcode.ts,
//     validate_job.ts): they are runnable files, not library
//     API — the ts/ wrappers call them by deep import.
//   - the post types (JobIn, PostContext, PostDef, ToolEntry,
//     OperationIn in posts/common.ts): ToolEntry and
//     OperationIn already name different shapes in model/ and
//     in moves.ts, so they stay deep-only; the post functions
//     are exported and their arguments pass structurally.

export * from "./compute.ts";
export * from "./moves.ts";
export * from "./sim.ts";
export * from "./sim_seek.ts";
export * from "./sim_playback.ts";
export * from "./sim_playback_gpu.ts";
export * from "./sim_gpu.ts";
export * from "./sim_gpu_v2.ts";
export * from "./sim_grid.ts";
export * from "./sim_raycast.ts";
export * from "./sim_mesh.ts";
export * from "./sim_cwsim.ts";
export * from "./gcode_parse.ts";
export * from "./gcode_verify.ts";
export * from "./stock_probe.ts";
export * from "./flip_probe.ts";
export { stockTopMm as sharedStockTopMm } from "./stock_top.ts";
export * from "./clamp_check.ts";
export { getPost, listPosts, DEFAULT_POST_ID, POSTS } from "./posts/registry.ts";
export { postJob, postJobStreaming, PostError, headerComments } from "./posts/common.ts";
export {
  generateToolpaths,
  runSim,
  postGcode,
  verifyGcode,
  EXECUTION_ORDER,
  runExecution,
} from "./stages.ts";
export type { ExecutionContext, ExecutionStageName } from "./stages.ts";
export { loadJobGeometry } from "./geometry.ts";
export type { JobLayerGeometry, LoadedJobGeometry } from "./geometry.ts";
export { geometryEnvelope } from "./geometry.ts";
export { toolpathsEnvelope } from "./toolpaths.ts";
export { cuttimeEnvelope, cuttimeForJob } from "./cuttime.ts";
export { simVerifyEnvelope } from "./sim_verify.ts";
export { simSeekEnvelope } from "./sim_seek_cli.ts";
export { gcodeEnvelope } from "./gcode.ts";
// NOTE: toolpathsIdentityBytes is NOT re-exported here —
// lib/app/assemble.ts already exports that name, and the root
// index re-exports every layer (a second export would collide).
// Direct importers use "./toolpaths_hash.ts".
export { toolpathsSha256, simGate, streamCanonicalJson, TOOLPATHS_MOTION_KEYS } from "./toolpaths_hash.ts";
export type { SimGateReason, SimGateResult } from "./toolpaths_hash.ts";
export { validateJobEnvelope, validateJob } from "./validate_job.ts";
export { buildStockOverlay, validateStock, validateStockJob, validateStockWithEntries, validationEntriesFromOps, readPostPlan, postPlanNamesFacing } from "./sim_validate.ts";
export { jobNeedsSideBVerify, verifySideBSim } from "./side_b_sim.ts";
export type { SideBSimResult, SideBSimSheetResult } from "./side_b_sim.ts";
export type { StockOverlay, OverlayVoid, OverlayPart, TabZone, PostPlanEntry, ToolpathEntryIn } from "./sim_validate.ts";
export {
  fillDisc,
  capsuleRowInterval,
  fillEvenOdd,
  applyDeclaredStepOvercut,
  outlineSpansByRow,
  rasteriseCapsule,
  rasteriseCapsuleMask,
} from "./sim_verify.ts";
