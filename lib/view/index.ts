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
// viewJobData() (below, V4.10 slice E) derives it from the job.

import type { Job, JobLayer, LayoutPlacement, Move, Plan, SimSection, ToolpathSet, Workholding } from "../model/index.ts";
import { stockTopMm } from "../execution/index.ts";

/** The 3D view data for one job: the layer loops as line/arc
 * segments in the job frame, plus the stock box (the sheet the
 * job was laid out on). */
export interface View3dData {
  layers: JobLayer[];
  layout: LayoutPlacement[];
  stock: { xMm: number; yMm: number; topMm: number };
}

/** The sim playback data for one job: the moves in cut order
 * plus the sim's pitch and checkpoints. The moves are the
 * toolpaths' own moves (the operations array is in cut order —
 * the same order flattenToolpaths reads); the pitch and
 * checkpoints come from the job's sim section. The sim ENGINE
 * port is V4.12; the data it recorded is already in the job. */
export interface ViewSimData {
  moves: Move[];
  pitchMm: number;
  checkpoints: SimSection["checkpoints"];
}

/** Everything the frontend reads for one job, in one place.
 * The frontend never reaches past this type into the job
 * model — if the UI needs a field, it is added here first.
 * workholding is null until guides() runs (the frontend
 * already says "not yet available" for that case); plan is
 * null when planning failed (the job's tool_plan carries the
 * ranked plans + the chosen id, not a single plan — the
 * chosen one is picked out here, or null when there is none). */
export interface ViewJobData {
  job: Job;
  plan: Plan | null;
  toolpaths: ToolpathSet | null;
  workholding: Workholding | null;
  view3d: View3dData;
  sim: ViewSimData | null;
}

/** Derive the view data for a job (V4.10 slice E). The stock
 * box is the sheet the job was laid out on (suggested material
 * first, else the named material); its top is the B1 rule
 * (stockTopMm: material/suggested thickness, max-guarded with
 * the tallest part). A job with neither material has not been
 * laid out yet — that is a caller error, not a sheet to guess.
 * sim is null until the job has both a sim section and
 * toolpaths (a job that never ran the sim has no playback). */
export function viewJobData(job: Job): ViewJobData {
  const sheet = job.suggested_material ?? job.material;
  if (!sheet) {
    throw new Error("viewJobData: job has no material or suggested_material — run layout first");
  }
  return {
    job,
    plan: job.tool_plan.plans.find((p) => p.id === job.tool_plan.chosen) ?? null,
    toolpaths: job.toolpaths,
    workholding: job.workholding,
    view3d: {
      layers: job.layers,
      layout: job.layout,
      stock: { xMm: sheet.x, yMm: sheet.y, topMm: stockTopMm(job as unknown as Record<string, unknown>) },
    },
    sim:
      job.sim && job.toolpaths
        ? {
            moves: job.toolpaths.operations.flatMap((op) => op.moves),
            pitchMm: job.sim.pitch_mm,
            checkpoints: job.sim.checkpoints,
          }
        : null,
  };
}
