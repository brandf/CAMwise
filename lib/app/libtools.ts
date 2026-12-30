// app/libtools.ts — library stage tools + confirmation ladder
// (V5.7, v428libtools).
//
// Agentic-first: the agent drives the library stages directly
// as structured MCP tools — classify -> plan -> toolpaths ->
// verify — not through click-driven operation trees. The
// registry below is the single declaration of each stage
// tool (name, handler, argument specs, confirmation tier);
// the MCP descriptors (inputSchema, annotations, tier) are
// GENERATED from it, so tools/list cannot drift from what
// the server will actually run or refuse.
//
// Confirmation ladder, server-enforced (the policy table is
// CONFIRMATION_LADDER, derived from the registry):
//   auto    read-only / writes nothing — runs immediately
//           (readJob, classify, verify, inspectJob, geometry).
//   confirm writes a job dir — requires the explicit flag
//           arguments.confirm === true (agent intent) AND a
//           human panel approval (V5.11b, lib/app/mcp.ts gate
//           over lib/app/confirm_undo.ts); without the flag
//           the call is refused by name
//           (confirmation_required), on panel deny/timeout
//           confirmation_denied/confirmation_timeout, before
//           the handler runs, so nothing is written
//           (plan, toolpaths, guides, gcode, rerun).
//   never   not an agent operation at all — refused by name
//           (tool_never_allowed) and never listed
//           (serve starts a server, init writes the home
//           libraries, build-view3d writes the server bundle).
//
// Handler results are the CLI --json envelope verbatim
// ({ok:true, ...payload} / {ok:false, error, message}):
// the same handlers, the same context builder, so
// callStageTool is byte-equal the direct CLI/library call on
// the same job. The MCP wire compacts that envelope to a
// summary + pointers before it leaves the server
// (mcp.ts summarizeStageResult, v429mcpresponsesummary) —
// the full job.json never rides a tool response.
// Malformed arguments (missing, wrong type,
// unknown key, bad choice) are usage_error by name, checked
// against the generated schema before any handler runs.

import { CamwiseError } from "../model/index.ts";
import { PAGE_TOOL_TIERS } from "./page_tools.ts";
import { HIGHLIGHT_TOOL_TIERS } from "./highlight_tool.ts";
import { COLLAB_TOOL_TIERS } from "./collab_tools.ts";
import {
  buildCommandContext,
  cmdCheck,
  cmdEditDesignProgram,
  cmdGcode,
  cmdGeometry,
  cmdGuides,
  cmdJob,
  cmdPlan,
  cmdRerun,
  cmdSendDesignToJobPrep,
  cmdToolpaths,
  cmdValidateJob,
  type CmdCtx,
  type HandlerResult,
} from "./commands.ts";

export type ConfirmationTier = "auto" | "confirm" | "never";

type ArgKind = "string" | "boolean" | "number";

interface StageArg {
  /** MCP argument name (camelCase). */
  name: string;
  /** Handler argument key (the CLI dest). "config" is
   * special: it becomes the context's configPath. */
  dest: string;
  kind: ArgKind;
  required?: boolean;
  choices?: readonly string[];
  description: string;
}

interface StageTool {
  name: string;
  tier: ConfirmationTier;
  description: string;
  args: readonly StageArg[];
  /** Absent for never-tier (refused before dispatch) and
   * readJob (its summary body lives in mcp.ts). */
  handler?: (ctx: CmdCtx, args: Record<string, unknown>) => Promise<HandlerResult>;
}

const jobDirArg: StageArg = {
  name: "jobDir",
  dest: "job_dir",
  kind: "string",
  required: true,
  description: "Path to the job directory (contains job.json).",
};

const planArgs: readonly StageArg[] = [
  { name: "step", dest: "step", kind: "string", required: true, description: "Path to the STEP file." },
  { name: "parts", dest: "parts", kind: "string", description: "Parts config file (JSON)." },
  { name: "only", dest: "only", kind: "string", description: "Comma-separated part names to include." },
  { name: "minTool", dest: "min-tool", kind: "number", description: "Minimum tool diameter, mm." },
  { name: "material", dest: "material", kind: "string", description: "Stock size WxDxT, mm." },
  { name: "plan", dest: "plan", kind: "string", description: "Tool plan to choose (A|B|C)." },
  { name: "auto", dest: "auto", kind: "boolean", description: "Auto-orient parts." },
  {
    name: "orientChoice",
    dest: "orient-choice",
    kind: "string",
    choices: ["+X", "-X", "+Y", "-Y", "+Z", "-Z", "as-is"],
    description: "Recorded answer to an auto-orient ambiguity.",
  },
  { name: "config", dest: "config", kind: "string", description: "Run config file (JSON); missing file is a hard error." },
];

/** The stage registry: one declaration per tool. Order is
 * the tools/list order (readJob first, then pipeline order). */
export const STAGE_TOOLS: readonly StageTool[] = [
  {
    name: "readJob",
    tier: "auto",
    description:
      "Read a CAMwise job dir and return structured job state (parts, layers, " +
      "layout, tool plan, stage presence, gcode stamps, flags). Read-only; " +
      "writes nothing. Named errors: job_not_found, job_invalid.",
    args: [jobDirArg],
  },
  {
    name: "classify",
    tier: "auto",
    description:
      "Classify a STEP file (features, layers, tool plans) and write nothing — " +
      "the CLI `check` stage. Returns a compact classification summary (counts + flags), not a job dump.",
    args: planArgs,
    handler: cmdCheck,
  },
  {
    name: "plan",
    tier: "confirm",
    description:
      "Full pipeline: classify, lay out, plan tools, write the job dir — " +
      "the CLI `plan` stage. Writes; requires confirm:true and panel approval. Returns a compact job summary + next steps; full record in job.json / readJob.",
    args: [
      ...planArgs,
      { name: "out", dest: "out", kind: "string", description: "Output job directory." },
      {
        name: "mode",
        dest: "mode",
        kind: "string",
        choices: ["full", "dxf", "manifest"],
        description: "Plan mode (default full; classify covers check).",
      },
      { name: "noEmbed", dest: "no-embed", kind: "boolean", description: "Do not embed inputs in the job dir." },
    ],
    handler: cmdPlan,
  },
  {
    name: "toolpaths",
    tier: "confirm",
    description:
      "Generate toolpaths for a finished job, rewriting its job.json — " +
      "the CLI `toolpaths` stage. Writes; requires confirm:true and panel approval. Returns a compact summary (stats, skipped loops) + job summary, not the moves.",
    args: [jobDirArg],
    handler: cmdToolpaths,
  },
  {
    name: "verify",
    tier: "auto",
    description:
      "Schema validation only: validate a job dir's job.json " +
      "against the schema — the CLI `validate-job` stage. " +
      "NOT simulation verification; use simVerify for gouge/" +
      "stock verdicts. Read-only; writes nothing. Returns check counts + failed checks.",
    args: [jobDirArg],
    handler: cmdValidateJob,
  },
  {
    name: "validateJob",
    tier: "auto",
    description:
      "Schema validation only (the honest name for verify): " +
      "validate a job dir's job.json against the schema — " +
      "the CLI `validate-job` stage. NOT simulation " +
      "verification; use simVerify for gouge/stock verdicts. " +
      "Read-only; writes nothing. Returns check counts + failed checks.",
    args: [jobDirArg],
    handler: cmdValidateJob,
  },
  {
    name: "inspectJob",
    tier: "auto",
    description: "Read-only inspect of a job dir — the CLI `job` stage, returned as a compact job summary (full record stays in job.json).",
    args: [jobDirArg],
    handler: cmdJob,
  },
  {
    name: "geometry",
    tier: "auto",
    description: "Layer geometry summary (per-layer loop counts + Z depths + bounds; loops stay in the job DXF), read-only — the CLI `geometry` stage.",
    args: [jobDirArg],
    handler: cmdGeometry,
  },
  {
    name: "guides",
    tier: "confirm",
    description:
      "Workholding guides (slot-based clamp placement) for a finished job — " +
      "the CLI `guides` stage. Writes; requires confirm:true and panel approval. Returns clamp placements + balance verdict + job summary.",
    args: [jobDirArg],
    handler: cmdGuides,
  },
  {
    name: "gcode",
    tier: "confirm",
    description:
      "Post G-code through a native post, round-trip verified, entry recorded — " +
      "the CLI `gcode` stage. Writes; requires confirm:true and panel approval. Returns posted entries + round-trip numbers + job summary.",
    args: [
      jobDirArg,
      { name: "post", dest: "post", kind: "string", description: "Post-processor id (e.g. masso-mm)." },
      { name: "verifyOnly", dest: "verify", kind: "boolean", description: "Verify the recorded post only; write no new G-code." },
    ],
    handler: cmdGcode,
  },
  {
    name: "rerun",
    tier: "confirm",
    description:
      "Reproduce a job from its job.json config snapshot — the CLI `rerun` " +
      "stage. Writes; requires confirm:true and panel approval. Returns a compact job summary + next steps.",
    args: [jobDirArg],
    handler: cmdRerun,
  },
  {
    name: "editDesignProgram",
    tier: "confirm",
    description:
      "Agent design edit loop (V5.8b): propose a whole .brep.ts design program; " +
      "the machine verifies brep validity (V5.2 runProgram) AND cuttability " +
      "(classify the exported STEP: layers present, no no-toolpath flag) and " +
      "commits program + verified STEP (<stem>.step) only on both. A failed " +
      "edit refuses by name (design_program_invalid/design_solid_invalid/" +
      "design_not_cuttable) and the last-good program + STEP stay byte-for-byte. " +
      "Writes; requires confirm:true and panel approval.",
    args: [
      {
        name: "source", dest: "source", kind: "string", required: true,
        description: "Path to the .brep.ts design program to edit (created if absent).",
      },
      {
        name: "program", dest: "program", kind: "string", required: true,
        description: "Full replacement .brep.ts program text (default-export build returning one brepjs solid; partName export names the part).",
      },
      { name: "material", dest: "material", kind: "string", description: "Stock size WxDxT, mm, the cuttability classify must fit." },
      { name: "config", dest: "config", kind: "string", description: "Run config file (JSON); missing file is a hard error." },
    ],
    handler: cmdEditDesignProgram,
  },
  {
    name: "sendDesignToJobPrep",
    tier: "confirm",
    description:
      "Design -> Job Prep handoff (V5.9): send a verified design (.brep.ts " +
      "program or unedited STEP) to Job Prep — verify brep validity + " +
      "cuttability (classify the exported STEP: layers present, no " +
      "no-toolpath flag), export the verified STEP beside the program, plan " +
      "the job from that export, and record provenance in job.json " +
      "(design_handoff: program id + program revision sha256 — the STEP " +
      "hash for an unedited STEP — + STEP path/hash). A corrupt/unverified " +
      "design refuses by name (design_program_invalid/design_not_cuttable) " +
      "with no partial job. Later design edits never change the job; " +
      "readJob names design_newer_revision_available. Writes; requires " +
      "confirm:true and panel approval.",
    args: [
      {
        name: "source", dest: "source", kind: "string", required: true,
        description: "Path to the .brep.ts design program or .step/.stp file to send.",
      },
      { name: "out", dest: "out", kind: "string", description: "Output Job Prep job directory (default <home>/jobs/<id>)." },
      { name: "material", dest: "material", kind: "string", description: "Stock size WxDxT, mm, the design must fit." },
      { name: "config", dest: "config", kind: "string", description: "Run config file (JSON); missing file is a hard error." },
    ],
    handler: cmdSendDesignToJobPrep,
  },
  // Never-tier: declared so the refusal is by name and the
  // policy table is complete; never listed, never dispatched.
  {
    name: "serve",
    tier: "never",
    description: "Start the web server. Never an agent tool call.",
    args: [],
  },
  {
    name: "init",
    tier: "never",
    description: "Copy example libraries into the home dir. Never an agent tool call.",
    args: [],
  },
  {
    name: "build-view3d",
    tier: "never",
    description: "Build the 3D view bundle into the server tree. Never an agent tool call.",
    args: [],
  },
];

/** The confirmation-ladder policy table, derived from the
 * stage registry plus the page-tool registry (V5.6,
 * lib/app/page_tools.ts) and the highlight-tool registry
 * (v428highlightmcp) — server-enforced on every
 * tools/call, and the table panel approval checks, so an
 * Ask-tier page proposal is offered/decided exactly like an
 * Ask-tier stage write and a forged never-tier request is
 * refused the same way. */
export const CONFIRMATION_LADDER: Readonly<Record<string, ConfirmationTier>> = {
  ...Object.fromEntries(STAGE_TOOLS.map((tool) => [tool.name, tool.tier])),
  ...PAGE_TOOL_TIERS,
  ...HIGHLIGHT_TOOL_TIERS,
  ...COLLAB_TOOL_TIERS,
};

export function stageTool(name: string): StageTool | undefined {
  return STAGE_TOOLS.find((tool) => tool.name === name);
}

/** MCP tool descriptors generated from the registry
 * (auto + confirm tiers; never-tier is not listed). The
 * confirmation tier rides on the descriptor so a client can
 * see the ladder before it calls. */
export function mcpToolDescriptors(): Record<string, unknown>[] {
  return STAGE_TOOLS.filter((tool) => tool.tier !== "never").map((tool) => {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const arg of tool.args) {
      properties[arg.name] = {
        type: arg.kind,
        description: arg.description,
        ...(arg.choices ? { enum: [...arg.choices] } : {}),
      };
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
          ? { readOnlyHint: true, idempotentHint: true }
          : { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    };
  });
}

function usageError(tool: string, message: string): CamwiseError {
  return new CamwiseError("usage_error", `${tool}: ${message}`, 1);
}

/** Validate call arguments against the tool's declared
 * schema. Anything malformed is usage_error by name —
 * before the ladder, before the handler, before any write. */
export function validateStageArgs(tool: StageTool, args: Record<string, unknown>): void {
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
    const ok =
      arg.kind === "string"
        ? typeof value === "string" && value.length > 0
        : arg.kind === "boolean"
          ? typeof value === "boolean"
          : typeof value === "number" && Number.isFinite(value);
    if (!ok) throw usageError(tool.name, `argument ${arg.name} must be a ${arg.kind}`);
    if (arg.choices && !(arg.choices as readonly string[]).includes(value as string)) {
      throw usageError(tool.name, `argument ${arg.name} must be one of ${arg.choices.join("|")}`);
    }
  }
}

/** Run one stage tool. Throws named CamwiseErrors:
 * tool_never_allowed (never-tier), confirmation_required
 * (confirm-tier without confirm:true), usage_error
 * (malformed args), or the stage's own named error.
 * Returns the CLI --json success envelope verbatim.
 * readJob is dispatched by mcp.ts (summary body) and never
 * reaches here. */
export async function callStageTool(
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const tool = stageTool(name);
  if (tool?.tier === "never") {
    throw new CamwiseError(
      "tool_never_allowed",
      `${name} is never-tier on the confirmation ladder — it is not an agent operation and the server will not run it`,
      1,
    );
  }
  if (tool === undefined || tool.handler === undefined) {
    // mcp.ts answers unknown tools at the protocol level;
    // reaching here without a handler is a wiring bug.
    throw new CamwiseError("internal_error", `stage tool has no handler: ${name}`, 2);
  }
  validateStageArgs(tool, args);
  if (tool.tier === "confirm" && args["confirm"] !== true) {
    throw new CamwiseError(
      "confirmation_required",
      `${name} is confirm-tier on the confirmation ladder (it writes a job dir) — re-call with arguments.confirm === true to run it; nothing was written`,
      1,
    );
  }
  const handlerArgs: Record<string, unknown> = {};
  let configPath: string | null = null;
  for (const arg of tool.args) {
    const value = args[arg.name];
    if (value === undefined) continue;
    if (arg.dest === "config") configPath = value as string;
    else handlerArgs[arg.dest] = value;
  }
  const ctx = buildCommandContext({ json: true, configPath });
  const result = await tool.handler({ ...ctx, signal: null }, handlerArgs);
  return { ok: true, ...result.payload };
}
