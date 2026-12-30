// lib/app/job_status.ts — truthful job stage status
// (v429jobstatus, hill-climb R1 major 4).
//
// R1 measured the Jobs badge reading "Complete" before
// toolpaths/G-code/sim existed, after undoing G-code, and on
// a design-handoff job with no layout/toolpaths: the server
// called every readable job.json (or the last finished run,
// which a finished PLAN earns) "complete".
//
// This derivation reads only the job object's stage sections
// — the same stamps the stages themselves write — so undo
// (which restores an earlier job.json) moves the status back
// on the next read, and no run record can make a planned job
// read Complete. "complete" requires G-code present with
// every entry verified (the round-trip stamp) and no failing
// verification verdict. Sim-verified requires the sim
// fingerprint: commands.ts defines it as "a FULLY passing
// sim ran for exactly these toolpaths"; a validation section
// alone can be stale against regenerated toolpaths, and a
// sim section alone is checkpoints, not a verdict.

export type JobStageStatus =
  | "no_plan"
  | "planned"
  | "toolpaths"
  | "sim_verified"
  | "gcode_unverified"
  | "complete"
  | "failed";

export interface JobStatus {
  status: JobStageStatus;
  /** Plain label for the Jobs badge — what stage the job is
   * actually at, and what is still missing. */
  label: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A verdict section that is present but not passing.
 * "pass" and "expected_extra" are the passing stock
 * verdicts (commands.ts); clamp/holder pass is "pass". An
 * unknown verdict value is not a pass — it fails loud. */
function verdictFailed(section: unknown): boolean {
  if (!isObj(section)) return false;
  const verdict = section["verdict"];
  if (verdict === undefined || verdict === null) return false;
  return verdict !== "pass" && verdict !== "expected_extra";
}

export function deriveJobStatus(job: unknown): JobStatus {
  const j: Obj = isObj(job) ? job : {};

  // A failing verification verdict dominates every later
  // stamp: verified G-code under a failed sim is not ready.
  if (
    verdictFailed(j["validation"]) ||
    verdictFailed(j["clamp_collision"]) ||
    verdictFailed(j["holder_collision"])
  ) {
    return { status: "failed", label: "Failed verification — do not cut" };
  }

  const gcode = Array.isArray(j["gcode"]) ? j["gcode"] : [];
  if (gcode.length > 0) {
    const allVerified = gcode.every(
      (e) => isObj(e) && e["verified"] === true,
    );
    return allVerified
      ? { status: "complete", label: "Complete — G-code verified" }
      : {
          status: "gcode_unverified",
          label: "G-code posted — unverified, do not run",
        };
  }

  const sim = isObj(j["sim"]) ? j["sim"] : null;
  const fingerprint = sim?.["toolpaths_sha256"];
  if (typeof fingerprint === "string" && fingerprint.length > 0) {
    return { status: "sim_verified", label: "Sim-verified — no G-code yet" };
  }

  const tp = isObj(j["toolpaths"]) ? j["toolpaths"] : null;
  const tpOps = tp && Array.isArray(tp["operations"])
    ? tp["operations"].length
    : 0;
  const tpStats = tp && isObj(tp["stats"]) ? tp["stats"] : null;
  const tpCount = typeof tpStats?.["operations"] === "number"
    ? tpStats["operations"]
    : tpOps;
  if (tp && tpCount > 0) {
    return {
      status: "toolpaths",
      label: "Toolpaths ready — not sim-verified",
    };
  }

  const toolPlan = isObj(j["tool_plan"]) ? j["tool_plan"] : null;
  const plans = toolPlan && Array.isArray(toolPlan["plans"])
    ? toolPlan["plans"]
    : [];
  if (plans.length === 0) {
    if (toolPlan && typeof toolPlan["error"] === "string" && toolPlan["error"]) {
      return { status: "failed", label: "Plan failed — no usable tool plan" };
    }
    return { status: "no_plan", label: "No plan yet — nothing to cut" };
  }

  const layout = Array.isArray(j["layout"]) ? j["layout"] : [];
  return layout.length > 0
    ? { status: "planned", label: "Planned — no toolpaths yet" }
    : { status: "planned", label: "Planned — no layout or toolpaths yet" };
}
