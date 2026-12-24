// lib/app/design_handoff.test.ts — V5.9 Design -> Job Prep
// handoff (v428handoff) unit leg.
//
// Verify-first on base e431d213 (= v4 HEAD): the Design tab
// views/selects (V5.8a) and the agent edit loop verifies +
// commits a .brep.ts program with its exported STEP (V5.8b),
// but a verified design cannot move to Job Prep as a job with
// provenance — grep clean for sendDesign/design_handoff/
// handoff over lib+server+scripts (only an unrelated
// screenshot-coordinate comment), the MCP registry has no
// send tool, no /api/design/handoff, no tab send action.
// STEP export + job creation is manual and untracked: a job
// never knows which design revision it came from, and a later
// design edit is invisible to the job.
// Measured on base (probe in tmp-scratch, node_modules copied
// from v4 + designloop sibling incl. brepjs, never bun
// install): bench container Bottom program verifies
// 75398.223686 mm3 / 13 faces, its exported STEP plans
// single-part in ~2.5 s; the planned job.json records
// source_step + source_step_sha256 but no design provenance.
//
// Contract this leg pins (M2 implements it):
//   - sendDesignToJobPrep(source, {out, material, home}):
//     a .brep.ts program is verified (runProgram brep-valid +
//     classifyStep cuttable, the V5.8b gate), its verified
//     STEP exported beside it (<stem>.step, atomic rename —
//     a refused send never replaces the last verified STEP),
//     and a Job Prep job planned from that export. The
//     job.json design_handoff record carries program_id,
//     program_revision (sha256 of the program bytes),
//     step_path + step_sha256, anchor, author, sent_at;
//     source_step is the export and its recorded sha matches.
//     manifest.json stays byte-identical; validate-job passes.
//   - An unedited loaded STEP sends the same way with
//     kind "step" and program_revision = the STEP hash.
//   - Corrupt (design_program_invalid), uncuttable
//     (design_not_cuttable) and unknown-kind
//     (design_source_unknown) designs refuse by name with no
//     partial job dir left behind.
//   - A design edit after handoff does not change the job
//     (job.json byte-identical) and designHandoffStatus(jobDir)
//     names design_newer_revision_available with the current
//     revision; before any edit it names current. A job with
//     no handoff names no_design_handoff.
//   - MCP: sendDesignToJobPrep is a confirm-tier stage tool;
//     unconfirmed refuses confirmation_required and creates
//     nothing; readJob carries the handoff record + status;
//     rerun preserves the provenance record.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/design_handoff.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CamwiseError } from "../model/index.ts";
import { validateJobEnvelope } from "../execution/validate_job.ts";
import { editDesignProgram } from "./design_edit.ts";
import {
  designHandoffStatus, sendDesignToJobPrep,
} from "./design_handoff.ts";
import {
  callStageTool, CONFIRMATION_LADDER, mcpToolDescriptors,
} from "./libtools.ts";
import { readJobSummary } from "./mcp.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH_ROOT = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428handoff-unit-${process.pid}`);
const HOME = join(SCRATCH, "home");
const STATE_DIR = join(SCRATCH, "agent-state");
// In-repo so the program's bare "brepjs" import resolves.
const WORK = join(REPO, `.design-handoff-unit-${process.pid}`);
const BOTTOM_PROGRAM = join(
  REPO, "lib", "design", "programs", "container-bottom.brep.ts");
const SOURCE = join(WORK, "container-bottom.brep.ts");
const STEP = join(WORK, "container-bottom.step");
const ORIGINAL = readFileSync(BOTTOM_PROGRAM, "utf-8");
const THICKER = ORIGINAL.replace(
  "const THICKNESS_MM = 12;", "const THICKNESS_MM = 14;");
const BOTTOM_POCKET = ORIGINAL.replace(
  "at: [0, 0, THICKNESS_MM - POCKET_DEPTH_MM]", "at: [0, 0, 0]");
const JOB = join(SCRATCH, "handoff-job");

const sha = (p: string) =>
  createHash("sha256").update(readFileSync(p)).digest("hex");
const shaText = (s: string) =>
  createHash("sha256").update(s).digest("hex");

async function errorName(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof CamwiseError) return e.errorName;
    throw e;
  }
  throw new Error("expected a named refusal, call succeeded");
}

let prevHome: string | undefined;

beforeAll(() => {
  rmSync(WORK, { recursive: true, force: true });
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  mkdirSync(HOME, { recursive: true });
  mkdirSync(STATE_DIR, { recursive: true });
  prevHome = process.env.MLDXF_HOME;
  process.env.MLDXF_HOME = HOME;
  process.env.CAMWISE_AGENT_STATE_DIR = STATE_DIR;
  writeFileSync(SOURCE, ORIGINAL);
});

afterAll(() => {
  if (prevHome === undefined) delete process.env.MLDXF_HOME;
  else process.env.MLDXF_HOME = prevHome;
  delete process.env.CAMWISE_AGENT_STATE_DIR;
  rmSync(WORK, { recursive: true, force: true });
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe("Design -> Job Prep handoff (V5.9)", () => {
  test("verified program sends to a Job Prep job with provenance", async () => {
    const result = await sendDesignToJobPrep(SOURCE, {
      out: JOB, material: "150x150x12", home: HOME, author: "agent",
    });
    expect(result.job_dir).toBe(JOB);
    expect(result.kind).toBe("program");
    expect(result.program_id).toBe("container-bottom");
    expect(result.program_revision).toBe(shaText(ORIGINAL));
    expect(result.step_path).toBe(STEP);
    expect(result.step_sha256).toBe(sha(STEP));
    expect(result.anchor_id).toBe("part/Bottom");
    expect(result.status).toBe("current");
    expect(result.cuttability.layers).toEqual(
      ["DRILL_D5.00_THRU", "POCKET_D6.00", "PROFILE_THRU"]);

    const job = JSON.parse(readFileSync(join(JOB, "job.json"), "utf-8"));
    expect(job.job_id).toBe("handoff-job");
    expect(job.source_step).toBe(STEP);
    expect(job.source_step_sha256).toBe(result.step_sha256);
    expect(job.design_handoff).toEqual(result.design_handoff);
    expect(job.design_handoff.program_id).toBe("container-bottom");
    expect(job.design_handoff.program_revision).toBe(shaText(ORIGINAL));
    expect(job.design_handoff.step_sha256).toBe(sha(STEP));
    expect(job.design_handoff.source).toBe(SOURCE);
    expect(job.design_handoff.author).toBe("agent");
    expect(typeof job.design_handoff.sent_at).toBe("string");
    // manifest.json is the byte-identical copy; schema passes.
    expect(readFileSync(join(JOB, "manifest.json")))
      .toEqual(readFileSync(join(JOB, "job.json")));
    expect(validateJobEnvelope(join(JOB, "job.json")).ok).toBe(true);
    // Embedded input is the exported STEP byte-for-byte.
    expect(sha(join(JOB, "inputs", "input.step"))).toBe(result.step_sha256);

    const status = designHandoffStatus(JOB);
    expect(status.status).toBe("current");
    expect(status.current_revision).toBe(shaText(ORIGINAL));
    expect(status.design_handoff?.program_revision).toBe(shaText(ORIGINAL));

    const summary = readJobSummary(JOB) as unknown as Record<string, any>;
    expect(summary.design_handoff.program_revision).toBe(shaText(ORIGINAL));
    expect(summary.design_handoff_status).toBe("current");

    // A tampered provenance record fails job validation by
    // check name and surfaces design_handoff_corrupt, never
    // invented provenance.
    const tampered = join(SCRATCH, "tampered-job");
    mkdirSync(tampered, { recursive: true });
    writeFileSync(join(tampered, "job.json"), JSON.stringify({
      ...job,
      design_handoff: { ...job.design_handoff, program_revision: "nope" },
    }));
    const verdict = validateJobEnvelope(join(tampered, "job.json"));
    expect(verdict.ok).toBe(false);
    expect(JSON.stringify(verdict)).toContain("job.design_handoff");
    expect(designHandoffStatus(tampered).status)
      .toBe("design_handoff_corrupt");
  }, 180000);

  test("corrupt/uncuttable/unknown refuse by name, no partial job", async () => {
    const corrupt = join(WORK, "corrupt.brep.ts");
    writeFileSync(corrupt, "export default function build( {\n");
    const corruptOut = join(SCRATCH, "corrupt-job");
    expect(await errorName(sendDesignToJobPrep(corrupt, {
      out: corruptOut, home: HOME,
    }))).toBe("design_program_invalid");
    expect(existsSync(corruptOut)).toBe(false);
    expect(existsSync(join(WORK, "corrupt.step"))).toBe(false);

    const uncuttable = join(WORK, "bottom-pocket.brep.ts");
    writeFileSync(uncuttable, BOTTOM_POCKET);
    const uncuttableOut = join(SCRATCH, "uncuttable-job");
    expect(await errorName(sendDesignToJobPrep(uncuttable, {
      out: uncuttableOut, home: HOME,
    }))).toBe("design_not_cuttable");
    expect(existsSync(uncuttableOut)).toBe(false);
    expect(existsSync(join(WORK, "bottom-pocket.step"))).toBe(false);

    const unknownOut = join(SCRATCH, "unknown-job");
    expect(await errorName(sendDesignToJobPrep(join(WORK, "notes.txt"), {
      out: unknownOut, home: HOME,
    }))).toBe("design_source_unknown");
    expect(existsSync(unknownOut)).toBe(false);

    // A job with no handoff names it, never invents provenance.
    const plain = join(SCRATCH, "plain-job");
    mkdirSync(plain, { recursive: true });
    writeFileSync(join(plain, "job.json"), JSON.stringify({ job_id: "plain" }));
    const status = designHandoffStatus(plain);
    expect(status.status).toBe("no_design_handoff");
    expect(status.design_handoff).toBeNull();
  }, 180000);

  test("unedited STEP sends with STEP-hash revision; STEP change is newer", async () => {
    const stepSource = join(WORK, "loaded.step");
    copyFileSync(STEP, stepSource);
    const out = join(SCRATCH, "step-job");
    const result = await sendDesignToJobPrep(stepSource, {
      out, material: "150x150x12", home: HOME,
    });
    expect(result.kind).toBe("step");
    expect(result.program_revision).toBe(sha(stepSource));
    expect(result.step_sha256).toBe(sha(stepSource));
    expect(result.step_path).toBe(stepSource);
    const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8"));
    expect(job.source_step).toBe(stepSource);
    expect(job.design_handoff.kind).toBe("step");
    expect(designHandoffStatus(out).status).toBe("current");

    // Replace the loaded STEP with a different solid's export:
    // the job is unchanged, the newer revision is named.
    const jobSha = sha(join(out, "job.json"));
    const thickerStep = join(WORK, "thicker.step");
    const thickerProgram = join(WORK, "thicker.brep.ts");
    writeFileSync(thickerProgram, THICKER);
    await editDesignProgram(thickerProgram, THICKER, { author: "agent" });
    copyFileSync(join(WORK, "thicker.step"), thickerStep);
    copyFileSync(thickerStep, stepSource);
    expect(sha(join(out, "job.json"))).toBe(jobSha);
    const status = designHandoffStatus(out);
    expect(status.status).toBe("design_newer_revision_available");
    expect(status.current_revision).toBe(sha(stepSource));
    expect(status.design_handoff?.program_revision).not.toBe(sha(stepSource));
  }, 180000);

  test("design edit after handoff: job unchanged, newer revision named; MCP + rerun keep provenance", async () => {
    expect(CONFIRMATION_LADDER["sendDesignToJobPrep"]).toBe("confirm");
    const descriptor = mcpToolDescriptors()
      .find((d) => d.name === "sendDesignToJobPrep");
    expect(descriptor).toBeDefined();
    expect(descriptor!.confirmationTier).toBe("confirm");
    const schema = descriptor!.inputSchema as {
      properties: Record<string, unknown>; required: string[];
    };
    expect(schema.required).toEqual(["source"]);
    expect("confirm" in schema.properties).toBe(true);

    const mcpOut = join(SCRATCH, "mcp-job");
    expect(await errorName(callStageTool("sendDesignToJobPrep", {
      source: SOURCE, out: mcpOut, material: "150x150x12",
    }))).toBe("confirmation_required");
    expect(existsSync(mcpOut)).toBe(false);

    const envelope = await callStageTool("sendDesignToJobPrep", {
      source: SOURCE, out: mcpOut, material: "150x150x12", confirm: true,
    }) as { ok: boolean; design_handoff: Record<string, any> };
    expect(envelope.ok).toBe(true);
    expect(envelope.design_handoff.job_dir).toBe(mcpOut);
    expect(envelope.design_handoff.program_revision).toBe(shaText(ORIGINAL));
    expect(envelope.design_handoff.status).toBe("current");

    // Edit the design after handoff: the job never changes
    // silently; the newer revision is named/queryable.
    const jobSha = sha(join(mcpOut, "job.json"));
    const firstJobSha = sha(join(JOB, "job.json"));
    await editDesignProgram(SOURCE, THICKER, { author: "agent" });
    expect(sha(join(mcpOut, "job.json"))).toBe(jobSha);
    expect(sha(join(JOB, "job.json"))).toBe(firstJobSha);
    const status = designHandoffStatus(mcpOut);
    expect(status.status).toBe("design_newer_revision_available");
    expect(status.current_revision).toBe(shaText(THICKER));
    expect(status.design_handoff?.program_revision).toBe(shaText(ORIGINAL));
    const summary = readJobSummary(mcpOut) as unknown as Record<string, any>;
    expect(summary.design_handoff_status)
      .toBe("design_newer_revision_available");
    expect(summary.design_handoff.program_revision).toBe(shaText(ORIGINAL));

    // Rerun reproduces the job from its embedded STEP and
    // preserves the provenance record (still the old revision).
    const rerun = await callStageTool("rerun", {
      jobDir: mcpOut, confirm: true,
    }) as { ok: boolean };
    expect(rerun.ok).toBe(true);
    const job = JSON.parse(readFileSync(join(mcpOut, "job.json"), "utf-8"));
    expect(job.design_handoff.program_revision).toBe(shaText(ORIGINAL));
    expect(job.design_handoff.step_sha256)
      .toBe(envelope.design_handoff.step_sha256);
    expect(designHandoffStatus(mcpOut).status)
      .toBe("design_newer_revision_available");
    expect(validateJobEnvelope(join(mcpOut, "job.json")).ok).toBe(true);
  }, 300000);
});
