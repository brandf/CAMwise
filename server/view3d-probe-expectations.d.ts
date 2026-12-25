// Types for server/view3d-probe-expectations.js (plain JS so the
// probe page can load it as a classic script; the leg exercises
// the real module, so this declaration cannot silently drift
// from the behaviour it names).
export interface View3dProbeExpectations {
  moves: number;
  statsMoves: number | null;
  operations: number;
  layers: number;
  stockTopMm: number | null;
  planTotalLabel: string | null;
  finalMove: number;
  finalMinHeightMm: number | null;
  midMove: number;
  scrubIndex: number;
  expectedBackend: "cpu" | "gpu";
  gpuMinStorageBuffers: number;
}

export declare const GPU_V2_MIN_STORAGE_BUFFERS: number;
export declare function deriveView3dProbeExpectations(
  job: Record<string, unknown>,
  adapterMaxStorageBuffers: number | null,
): View3dProbeExpectations;
export declare function expectationMismatches(
  exp: View3dProbeExpectations,
  observed: Partial<View3dProbeExpectations>,
): string[];

declare const api: {
  GPU_V2_MIN_STORAGE_BUFFERS: number;
  deriveView3dProbeExpectations: typeof deriveView3dProbeExpectations;
  expectationMismatches: typeof expectationMismatches;
};
export default api;
