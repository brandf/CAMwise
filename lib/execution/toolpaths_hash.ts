// execution/toolpaths_hash.ts — B17 verified-gate: the toolpaths fingerprint.
//
// The fingerprint is sha256 of the toolpaths identity bytes: canonical
// JSON of the toolpaths section minus the derived motion fields
// (mldxf.py _toolpaths_identity_bytes, V3.14). Motion is a deterministic
// function of the moves, so it carries no identity of its own: the
// rerun comparison guards the moves, and a pre-V3.14 job (no motion
// recorded) must still rerun clean against a regenerated section that
// carries it. A regeneration that changes nothing re-derives the same
// fingerprint, so the gate keys on content, not on regenerating.
//
// The canonicalisation (sorted keys, 2-space indent, trailing newline)
// is spelled out here rather than imported from lib/app/assemble.ts:
// lib/execution sits below lib/app in the layer order and must not
// import it. The two spellings must agree byte-for-byte — the gate
// test pins that (lib/app/gcode_verify_gate.test.ts, "identity bytes
// agree across layers").
//
// The gate (simGate, the _sim_gate of mldxf.py): open only when the
// job's sim section carries a fingerprint equal to the sha256 of the
// current toolpaths' identity bytes. `sim` is written only by cmd_sim
// on a PASS, so a matching fingerprint means a passing sim ran for
// exactly these toolpaths. Closed when there is no sim section
// (sim_missing), when the sim predates the fingerprint (sim_stale),
// or when the toolpaths changed since the sim ran (sim_stale). A sim
// recorded before the fingerprint existed has none and can never gate
// a post open — absence is closed, not skipped (the validator says
// so: validate_job.ts).

import { createHash } from "node:crypto";

/** The derived motion fields, stripped from the identity bytes
 * (V3.14 — see the header). */
export const TOOLPATHS_MOTION_KEYS = [
  "motion_time_s",
  "motion_by_tool",
  "motion_by_operation",
] as const;

/** Sort an object's keys recursively (arrays keep their order;
 * undefined values drop, as JSON.stringify drops them). The same
 * rule as lib/app/assemble.ts's sortDeep, duplicated here for the
 * layer reason in the header. */
function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v === undefined) continue;
      out[key] = sortDeep(v);
    }
    return out;
  }
  return value;
}

/** Canonical JSON bytes: sorted keys, 2-space indent, trailing
 * newline (the job.json form). */
function canonicalJsonBytes(obj: unknown): string {
  return `${JSON.stringify(sortDeep(obj), null, 2)}\n`;
}

/** Canonical bytes of a toolpaths section minus the derived motion
 * fields (mldxf.py _toolpaths_identity_bytes, V3.14). */
export function toolpathsIdentityBytes(
  section: Record<string, unknown> | null | undefined,
): string {
  const stripped: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(section ?? {})) {
    if (!(TOOLPATHS_MOTION_KEYS as readonly string[]).includes(k)) {
      stripped[k] = v;
    }
  }
  return canonicalJsonBytes(stripped);
}

/** sha256 of the toolpaths identity bytes (B17 verified-gate): the
 * fingerprint of the toolpaths as they sit in the job. Null when
 * the job carries no toolpaths section. */
export function toolpathsSha256(toolpaths: unknown): string | null {
  if (typeof toolpaths !== "object" || toolpaths === null || Array.isArray(toolpaths)) {
    return null;
  }
  return createHash("sha256")
    .update(toolpathsIdentityBytes(toolpaths as Record<string, unknown>), "utf-8")
    .digest("hex");
}

/** Why the gate is closed. `sim_missing`: no sim section at all;
 * `sim_stale`: a sim exists but its fingerprint is absent or does
 * not match the current toolpaths. */
export type SimGateReason = "sim_missing" | "sim_stale";

/** The B17 verified-gate: (open, reason, message). Open only when
 * job["sim"] carries a toolpaths fingerprint equal to the sha256 of
 * the current toolpaths' identity bytes. */
export type SimGateResult = {
  open: boolean;
  reason: SimGateReason | null;
  message: string | null;
};

export function simGate(job: Record<string, unknown>): SimGateResult {
  const sim = job.sim;
  if (typeof sim !== "object" || sim === null || Array.isArray(sim)) {
    return {
      open: false,
      reason: "sim_missing",
      message:
        "no sim verification recorded for this job — no toolpaths " +
        "fingerprint to match against; run `camwise sim --verify` " +
        "to record one",
    };
  }
  const recorded = (sim as Record<string, unknown>).toolpaths_sha256;
  if (typeof recorded !== "string" || recorded === "") {
    return {
      open: false,
      reason: "sim_stale",
      message:
        "the recorded sim predates the toolpaths fingerprint " +
        "— re-run `camwise sim --verify` to record one",
    };
  }
  const current = toolpathsSha256(job.toolpaths);
  if (current === null) {
    return {
      open: false,
      reason: "sim_stale",
      message:
        "the job carries no toolpaths to match the sim " +
        "against — re-run `camwise sim --verify`",
    };
  }
  if (recorded !== current) {
    return {
      open: false,
      reason: "sim_stale",
      message:
        `the toolpaths changed after the sim ran (sim ` +
        `fingerprint ${recorded.slice(0, 12)}…, current ` +
        `${current.slice(0, 12)}…) — re-run ` +
        "`camwise sim --verify`",
    };
  }
  return { open: true, reason: null, message: null };
}
