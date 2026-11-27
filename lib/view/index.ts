// view/ — the read-only frontend contract (V4_SCOPE.md §3).
//
// view/ is not a layer above app/: it is a side consumer that
// reads execution + model and renders them. It may import
// execution/ and model/ only — never kernel/, geometry/,
// pipeline/, or app/ (the import lint enforces it). It never
// writes a job, never runs a stage, never touches the STEP.
//
// What the view needs from a job is defined here, as the
// ViewJobData shape: the frontend (server/public/, V3.3's
// ts/view3d/) renders from this, not from the raw job.json —
// so the job model can move without the frontend chasing it.
// The shape is derived from the job (V4.7 / V4.10 port the
// derivation); this file fixes what the frontend is allowed to
// depend on.

import type { Job, JobLayer, LayoutPlacement, Move, Plan, SimSection, ToolpathSet, Workholding } from "../model/index.ts";

/** The 3D view data for one job: the layer loops as line/arc
 * segments in the job frame, plus the stock box. Built by
 * build-view3d (ts/geometry.ts + ts/view3d/, V3.3); the
 * derivation lands in V4.10. */
export interface View3dData {
  layers: JobLayer[];
  layout: LayoutPlacement[];
  stock: { xMm: number; yMm: number; topMm: number };
}

/** The sim playback data for one job: the moves in cut order
 * plus the sim's pitch and checkpoints. Derived by the sim
 * port (V4.12). */
export interface ViewSimData {
  moves: Move[];
  pitchMm: number;
  checkpoints: SimSection["checkpoints"];
}

/** Everything the frontend reads for one job, in one place.
 * The frontend never reaches past this type into the job
 * model — if the UI needs a field, it is added here first. */
export interface ViewJobData {
  job: Job;
  plan: Plan;
  toolpaths: ToolpathSet | null;
  workholding: Workholding;
  view3d: View3dData;
  sim: ViewSimData | null;
}

/** Derive the view data for a job. Lands in V4.10 (unify the
 * TS stages) — until then the frontend reads the job directly,
 * as it does today. */
export function viewJobData(job: Job): ViewJobData {
  void job;
  throw new Error("viewJobData lands in V4.10 (unify TS stages)");
}
