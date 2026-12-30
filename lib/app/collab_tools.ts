// app/collab_tools.ts — collaboration MCP tools
// (v429mcptools, V5 ship blocker c).
//
// Dec 29 live session: Brandon via Muse+MCP could plan and
// read a job, but the collaboration core was HTTP-only —
// threads and anchors had no MCP tool (undocumented API),
// there was no sim-verify tool (verify is schema validation
// only, the name oversold), and no way to open an existing
// job into the session. This registry wraps the existing
// implementations, no duplicated logic:
//   openJob       resolve + validate an existing job dir (by
//                 path, or by id under <home>/jobs), bind it
//                 as the session's default job, return its
//                 identity + anchor/thread counts + panel
//                 hash (#job=<id>, the panel's own route).
//   listAnchors   anchor_threads.readJobAnchors verbatim.
//   listThreads   anchor_threads.readThreads (orphaned named
//                 anchor_orphaned, corrupt threads_corrupt).
//   createThread  anchor_threads.createThread.
//   replyThread   anchor_threads.appendThreadMessage.
//   resolveThread anchor_threads.setThreadResolved.
//   simVerify     commands.cmdSim --verify (the CLI stage):
//                 real simulation, stamps sim/validation in
//                 job.json, result names the stock verdict
//                 per part (error, gouge oopsie volume, extra
//                 volume), clamp/holder verdicts, and whether
//                 the passing fingerprint stamped. A failing
//                 verdict throws the stage's named error
//                 (stock_extra, clamp_collision, …) after
//                 publishing diagnostics — never green.
//
// Tiers: discussion is auto (writes threads.json only, job
// outputs byte-unchanged, undo preserves it — the highlight
// precedent; anything a thread proposes runs through its own
// confirm-tier tool). openJob/list* read-only auto. simVerify
// writes job stamps: confirm-tier, panel approval + undo
// snapshot like the other writing stages.
//
// jobDir is optional on the job-scoped tools once openJob has
// bound a session default; with neither, usage_error names
// openJob. An explicit jobDir always wins over the default.

import { basename, join, resolve } from "node:path";
import {
  CamwiseError, homePaths, jobDirFromPath, readJob,
} from "../model/index.ts";
import {
  appendThreadMessage, createThread, readJobAnchors,
  readThreads, setThreadResolved,
} from "./anchor_threads.ts";
import { buildCommandContext, cmdSim } from "./commands.ts";

export interface CollabTool {
  name: string;
  tier: "auto" | "confirm";
  description: string;
  args: readonly {
    name: string;
    kind: "string" | "boolean";
    required?: boolean;
    description: string;
  }[];
}

const jobDirArg = {
  name: "jobDir", kind: "string" as const,
  description:
    "Path to the job directory (contains job.json). Optional " +
    "once openJob has bound a session default job.",
};
const authorArg = {
  name: "author", kind: "string" as const,
  description: "Author recorded on the thread event (default agent).",
};

export const COLLAB_TOOLS: readonly CollabTool[] = [
  {
    name: "openJob",
    tier: "auto",
    description:
      "Open an existing job into this MCP session: pass jobDir " +
      "(path) or jobId (id under <home>/jobs). Validates the " +
      "job (job_not_found/job_invalid by name), binds it as " +
      "the session default so later job-scoped tools may omit " +
      "jobDir, and returns job identity, anchor count, open/" +
      "total thread counts, and the panel hash (#job=<id>) " +
      "when the job lives under the home jobs root. Read-only.",
    args: [
      { ...jobDirArg, description: "Path to the existing job directory. Exactly one of jobDir/jobId." },
      {
        name: "jobId", kind: "string",
        description: "Job id under <home>/jobs (the panel's #job=<id>). Exactly one of jobDir/jobId.",
      },
    ],
  },
  {
    name: "listAnchors",
    tier: "auto",
    description:
      "List a job's discussion anchors (part/<name>, " +
      "<operation>/<layer>, clamp/<id>@<x>,<y>, " +
      "control/<data-role>) re-derived from job.json — the " +
      "ids createThread/highlight bind to. Read-only.",
    args: [jobDirArg],
  },
  {
    name: "listThreads",
    tier: "auto",
    description:
      "List a job's anchored discussion threads with messages, " +
      "anchor_status (orphaned named anchor_orphaned, snapshot " +
      "unmoved) and corrupt lines named threads_corrupt. " +
      "Read-only.",
    args: [jobDirArg],
  },
  {
    name: "createThread",
    tier: "auto",
    description:
      "Start a discussion thread on an anchor of the job " +
      "(anchorId from listAnchors). Unknown anchor refuses " +
      "anchor_unknown, empty body thread_body_required, " +
      "nothing written. Auto-tier: writes threads.json only, " +
      "job outputs byte-unchanged.",
    args: [
      jobDirArg,
      { name: "anchorId", kind: "string", required: true, description: "Anchor id, e.g. pocket/<layer> or part/<name>." },
      { name: "body", kind: "string", required: true, description: "First message body." },
      authorArg,
    ],
  },
  {
    name: "replyThread",
    tier: "auto",
    description:
      "Reply on an existing thread by threadId. Unknown " +
      "thread refuses thread_not_found, empty body " +
      "thread_body_required. Auto-tier: threads.json only.",
    args: [
      jobDirArg,
      { name: "threadId", kind: "string", required: true, description: "Thread id from listThreads/createThread." },
      { name: "body", kind: "string", required: true, description: "Reply body." },
      authorArg,
    ],
  },
  {
    name: "resolveThread",
    tier: "auto",
    description:
      "Resolve (resolved:true) or reopen (resolved:false) a " +
      "thread. A transition contradicting current state " +
      "refuses thread_already_resolved/thread_not_resolved. " +
      "Auto-tier: threads.json only.",
    args: [
      jobDirArg,
      { name: "threadId", kind: "string", required: true, description: "Thread id from listThreads." },
      { name: "resolved", kind: "boolean", required: true, description: "true resolves, false reopens." },
      authorArg,
    ],
  },
  {
    name: "simVerify",
    tier: "confirm",
    description:
      "Real simulation verification of a job's toolpaths — " +
      "the CLI `sim --verify` stage (verify/validateJob are " +
      "schema validation only). Simulates stock removal and " +
      "names the verdicts: stock verdict per part (error name " +
      "e.g. stock_extra, gouge oopsie_volume_mm3, " +
      "extra_volume_mm3), clamp/holder collision verdicts, " +
      "and whether the passing fingerprint stamped. Writes " +
      "sim/validation stamps to job.json; a failing verdict " +
      "throws its named error after publishing diagnostics. " +
      "Requires confirm:true and panel approval.",
    args: [jobDirArg],
  },
];

/** Ladder entries merged into CONFIRMATION_LADDER. */
export const COLLAB_TOOL_TIERS: Readonly<Record<string, "auto" | "confirm">> =
  Object.fromEntries(COLLAB_TOOLS.map((tool) => [tool.name, tool.tier]));

export function collabTool(name: string): CollabTool | undefined {
  return COLLAB_TOOLS.find((tool) => tool.name === name);
}

/** MCP descriptors generated from the registry. */
export function collabToolDescriptors(): Record<string, unknown>[] {
  return COLLAB_TOOLS.map((tool) => {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const arg of tool.args) {
      properties[arg.name] = { type: arg.kind, description: arg.description };
      if (arg.required) required.push(arg.name);
    }
    if (tool.tier === "confirm") {
      properties["confirm"] = {
        type: "boolean",
        description:
          "Explicit confirmation intent for this writing stage. Must be true; " +
          "without it the server refuses by name (confirmation_required) and writes nothing. " +
          "With it, the call blocks until a human approves in the agent panel " +
          "(confirmation_denied/confirmation_timeout on deny/timeout).",
      };
    }
    return {
      name: tool.name,
      description: tool.description,
      confirmationTier: tool.tier,
      inputSchema: {
        type: "object",
        properties,
        required,
        additionalProperties: false,
      },
      annotations:
        tool.tier === "auto"
          ? { readOnlyHint: tool.name !== "createThread" && tool.name !== "replyThread" && tool.name !== "resolveThread", idempotentHint: false }
          : { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    };
  });
}

function usageError(tool: string, message: string): CamwiseError {
  return new CamwiseError("usage_error", `${tool}: ${message}`, 1);
}

/** Validate call arguments against the declared schema.
 * Malformed shapes are usage_error before anything runs. */
export function validateCollabArgs(
  tool: CollabTool, args: Record<string, unknown>,
): void {
  const declared = new Map(tool.args.map((arg) => [arg.name, arg]));
  for (const key of Object.keys(args)) {
    if (key === "confirm" && tool.tier === "confirm") continue;
    if (!declared.has(key)) throw usageError(tool.name, `unknown argument: ${key}`);
  }
  for (const arg of tool.args) {
    const value = args[arg.name];
    if (value === undefined) {
      if (arg.required) throw usageError(tool.name, `missing required argument: ${arg.name}`);
      continue;
    }
    const ok = arg.kind === "string"
      ? typeof value === "string" && value.length > 0
      : typeof value === "boolean";
    if (!ok) throw usageError(tool.name, `argument ${arg.name} must be a ${arg.kind}`);
  }
  if (tool.name === "openJob" && (args.jobDir === undefined) === (args.jobId === undefined)) {
    throw usageError(tool.name, "pass exactly one of jobDir / jobId");
  }
}

/** Session context mcp.ts supplies: the open-job default
 * openJob binds, read by the other job-scoped tools. */
export interface CollabSession {
  openJobDir: string | null;
}

function resolveJobDir(
  tool: CollabTool, args: Record<string, unknown>, session: CollabSession,
): string {
  if (typeof args.jobDir === "string") {
    return jobDirFromPath(args.jobDir).root;
  }
  if (session.openJobDir !== null) return session.openJobDir;
  throw usageError(
    tool.name,
    "no job named: pass arguments.jobDir or openJob first to bind a session default job",
  );
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The named verdict sections of a simmed job: stock
 * validation verbatim (per-part error/gouge/extra), clamp and
 * holder verdicts, sim pitch + fingerprint presence. */
function simVerdictSections(job: Obj): Record<string, unknown> {
  const validation = isObj(job.validation) ? job.validation : null;
  const sim = isObj(job.sim) ? job.sim : {};
  return {
    stock: validation ?? { verdict: "pass", parts: [] },
    clamp_collision: isObj(job.clamp_collision)
      ? job.clamp_collision.verdict ?? null : null,
    holder_collision: isObj(job.holder_collision)
      ? job.holder_collision.verdict ?? null : null,
    sim: {
      pitch_mm: sim.pitch_mm ?? null,
      pitch_coarse: sim.pitch_coarse ?? null,
      fingerprint: typeof sim.toolpaths_sha256 === "string",
    },
  };
}

/** Run one collaboration tool. Throws the wrapped store /
 * stage named errors verbatim. */
export async function callCollabTool(
  name: string,
  args: Record<string, unknown>,
  session: CollabSession,
): Promise<Record<string, unknown>> {
  const tool = collabTool(name);
  if (!tool) {
    throw new CamwiseError("internal_error", `not a collaboration tool: ${name}`, 2);
  }
  validateCollabArgs(tool, args);
  if (tool.tier === "confirm" && args["confirm"] !== true) {
    throw new CamwiseError(
      "confirmation_required",
      `${name} is confirm-tier on the confirmation ladder (it writes job stamps) — re-call with arguments.confirm === true to run it; nothing was written`,
      1,
    );
  }

  if (name === "openJob") {
    let dir: string;
    let panelHash: string | null = null;
    if (typeof args.jobId === "string") {
      const jobId = args.jobId;
      // The id is one path segment under <home>/jobs — a
      // separator or dot segment is traversal, refused by name.
      if (jobId !== basename(jobId) || jobId === "." || jobId === "..") {
        throw usageError(name, `jobId must be a single job id, not a path: ${JSON.stringify(jobId)}`);
      }
      dir = join(homePaths().jobsDir, jobId);
      panelHash = `#job=${jobId}`;
    } else {
      dir = jobDirFromPath(args.jobDir as string).root;
      const jobsRoot = resolve(homePaths().jobsDir);
      if (resolve(dir, "..") === jobsRoot) {
        panelHash = `#job=${basename(resolve(dir))}`;
      }
    }
    const job = readJob(jobDirFromPath(dir));
    const anchors = readJobAnchors(dir);
    const { threads } = readThreads(dir);
    session.openJobDir = dir;
    return {
      ok: true, tool: name, job_dir: dir, job_id: job.job_id,
      panel_hash: panelHash,
      anchors: anchors.length,
      threads_open: threads.filter((t) => t.status === "open").length,
      threads_total: threads.length,
      parts: job.parts?.length ?? 0,
      layers: job.layers?.length ?? 0,
      stages: {
        toolpaths: job.toolpaths != null,
        gcode: (job.gcode?.length ?? 0) > 0,
        sim: job.sim != null,
        validation: job.validation != null,
      },
    };
  }

  const jobDir = resolveJobDir(tool, args, session);
  switch (name) {
    case "listAnchors":
      return { ok: true, tool: name, job_dir: jobDir, anchors: readJobAnchors(jobDir) };
    case "listThreads": {
      const { threads, corruptLines } = readThreads(jobDir);
      return {
        ok: true, tool: name, job_dir: jobDir, threads,
        corrupt_lines: corruptLines.length,
        ...(corruptLines.length > 0
          ? { error: "threads_corrupt", corrupt_line_numbers: corruptLines.slice(0, 20) }
          : {}),
      };
    }
    case "createThread": {
      const thread = await createThread(jobDir, {
        anchorId: args.anchorId,
        author: args.author ?? "agent",
        body: args.body,
      });
      return { ok: true, tool: name, job_dir: jobDir, thread };
    }
    case "replyThread": {
      const thread = await appendThreadMessage(jobDir, args.threadId as string, {
        author: args.author ?? "agent",
        body: args.body,
      });
      return { ok: true, tool: name, job_dir: jobDir, thread };
    }
    case "resolveThread": {
      const thread = await setThreadResolved(
        jobDir, args.threadId as string, args.resolved as boolean,
        { author: args.author ?? "agent" });
      return { ok: true, tool: name, job_dir: jobDir, thread };
    }
    case "simVerify": {
      const ctx = buildCommandContext({ json: true, configPath: null });
      let result;
      try {
        result = await cmdSim(
          { ...ctx, signal: null }, { job_dir: jobDir, verify: true });
      } catch (e) {
        // A failing verdict publishes its diagnostics before
        // throwing the named error (cmdSim) — surface the
        // named verdicts structured, never a bare green/red.
        // Early refusals (no toolpaths, invalid job) publish
        // nothing and rethrow by name.
        if (!(e instanceof CamwiseError)) throw e;
        let job: Obj = {};
        try {
          job = readJob(jobDirFromPath(jobDir)) as unknown as Obj;
        } catch { throw e; }
        if (!isObj(job.validation) && !isObj(job.clamp_collision)
          && !isObj(job.holder_collision)) throw e;
        return {
          ok: false, tool: name, job_dir: jobDir,
          error: e.errorName, message: e.message, verdict: "fail",
          ...simVerdictSections(job),
        };
      }
      const job = isObj(result.payload.job) ? result.payload.job : {};
      const validation = isObj(job.validation) ? job.validation : null;
      const verdict = typeof validation?.verdict === "string"
        ? validation.verdict : "pass";
      return {
        ok: true, tool: name, job_dir: jobDir, verdict,
        ...simVerdictSections(job),
      };
    }
    default:
      throw new CamwiseError("internal_error", `unhandled collaboration tool: ${name}`, 2);
  }
}
