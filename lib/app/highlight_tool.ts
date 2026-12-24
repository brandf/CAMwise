// app/highlight_tool.ts — highlight MCP tool
// (v428highlightmcp, Round 2 item 17).
//
// V5.5 (highlight_intents.ts) landed anchor-bound highlight
// intents + panel rendering, but only over HTTP: an external
// MCP agent could not point at what it was discussing. This
// registry exposes the same store as one MCP tool —
// create (superseding the anchor's active highlight, named
// both ways) / dismiss / list — generated descriptor, ladder
// tier declared once here and merged into CONFIRMATION_LADDER
// (lib/app/libtools.ts).
//
// Tier: auto. A highlight is pointing, not a job mutation —
// the only job file written is highlights.json (job outputs
// byte-unchanged, swap/undo preserve it), a suggest highlight
// applies nothing, and dismiss reverses it. That is the
// pageNavigate reasoning (reversible), not the pageSetField /
// stage-write reasoning (Ask). The human still approves
// outcomes: anything a suggest highlight proposes runs
// through its own confirm-tier tool.
//
// Refusals by name, nothing written: highlight_action_unknown,
// highlight_intent_unknown, anchor_unknown,
// highlight_not_found, highlight_not_active, usage_error for
// malformed argument shapes. List surfaces orphaned anchors
// (anchor_orphaned, snapshot unmoved) and corrupt lines
// (highlights_corrupt + line numbers) exactly like the HTTP
// GET, never re-pointed or silently dropped. Message text is
// stored verbatim (capped by the store) and rendered
// textContent-only by the panel — hostile text stays literal.

import { CamwiseError, jobDirFromPath } from "../model/index.ts";
import {
  createHighlight, dismissHighlight, HIGHLIGHT_INTENTS,
  readHighlights,
} from "./highlight_intents.ts";

export const HIGHLIGHT_ACTIONS = ["create", "dismiss", "list"] as const;
export type HighlightAction = (typeof HIGHLIGHT_ACTIONS)[number];

export interface HighlightTool {
  name: string;
  tier: "auto";
  description: string;
  args: readonly {
    name: string;
    kind: "string";
    required?: boolean;
    choices?: readonly string[];
    description: string;
  }[];
}

export const HIGHLIGHT_TOOLS: readonly HighlightTool[] = [
  {
    name: "highlight",
    tier: "auto",
    description:
      "Point at a job anchor in Brandon's panel: action create emits a " +
      "highlight intent (show|problem|changed|suggest) bound to anchorId " +
      "(e.g. pocket/<layer>, part/<name>, control/<data-role>), superseding " +
      "the anchor's active highlight (named both ways); dismiss clears an " +
      "active highlight by highlightId; list reads all highlights with " +
      "anchor_status (orphaned anchors named anchor_orphaned, corrupt " +
      "lines highlights_corrupt). Auto-tier: pointing only — writes " +
      "highlights.json, job outputs byte-unchanged, suggest applies " +
      "nothing. Unknown action/intent/anchor/highlight refuse by name " +
      "(highlight_action_unknown/highlight_intent_unknown/anchor_unknown/" +
      "highlight_not_found/highlight_not_active).",
    args: [
      {
        name: "jobDir", kind: "string", required: true,
        description: "Path to the job directory (contains job.json).",
      },
      {
        name: "action", kind: "string", required: true,
        choices: HIGHLIGHT_ACTIONS,
        description: "create | dismiss | list.",
      },
      {
        name: "anchorId", kind: "string",
        description: "Anchor id for create (required there).",
      },
      {
        name: "intent", kind: "string", choices: HIGHLIGHT_INTENTS,
        description: "Highlight intent for create (required there).",
      },
      {
        name: "message", kind: "string",
        description: "Message for create; rendered as literal text.",
      },
      {
        name: "highlightId", kind: "string",
        description: "Highlight id for dismiss (required there).",
      },
      {
        name: "author", kind: "string",
        description: "Author recorded on the event (default agent).",
      },
    ],
  },
];

/** Ladder entries merged into CONFIRMATION_LADDER. */
export const HIGHLIGHT_TOOL_TIERS: Readonly<Record<string, "auto">> =
  Object.fromEntries(HIGHLIGHT_TOOLS.map((tool) => [tool.name, tool.tier]));

export function highlightTool(name: string): HighlightTool | undefined {
  return HIGHLIGHT_TOOLS.find((tool) => tool.name === name);
}

/** MCP descriptors generated from the registry. */
export function highlightToolDescriptors(): Record<string, unknown>[] {
  return HIGHLIGHT_TOOLS.map((tool) => {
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
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    };
  });
}

function usageError(message: string): CamwiseError {
  return new CamwiseError("usage_error", `highlight: ${message}`, 1);
}

/** Validate + normalize arguments. Malformed shapes are
 * usage_error; an unknown action is highlight_action_unknown.
 * Intent/anchor/highlight existence is the store's named
 * refusal, checked there against the job. */
export function validateHighlightArgs(
  tool: HighlightTool, args: Record<string, unknown>,
): Record<string, unknown> {
  const declared = new Set(tool.args.map((arg) => arg.name));
  for (const key of Object.keys(args)) {
    if (!declared.has(key)) throw usageError(`unknown argument: ${key}`);
  }
  for (const arg of tool.args) {
    const value = args[arg.name];
    if (value === undefined) {
      if (arg.required) {
        throw usageError(`missing required argument: ${arg.name}`);
      }
      continue;
    }
    if (typeof value !== "string" || value.length === 0) {
      throw usageError(`argument ${arg.name} must be a non-empty string`);
    }
  }
  const action = args.action as string;
  if (!(HIGHLIGHT_ACTIONS as readonly string[]).includes(action)) {
    throw new CamwiseError(
      "highlight_action_unknown",
      `unknown highlight action: ${JSON.stringify(action)} ` +
      `(known: ${HIGHLIGHT_ACTIONS.join(", ")})`,
      1,
    );
  }
  if (action === "create") {
    if (args.anchorId === undefined) {
      throw usageError("create requires anchorId");
    }
    if (args.intent === undefined) throw usageError("create requires intent");
  }
  if (action === "dismiss" && args.highlightId === undefined) {
    throw usageError("dismiss requires highlightId");
  }
  return { ...args };
}

/** Run the highlight tool against the V5.5 store. Throws the
 * store's named errors; list mirrors the HTTP GET shape
 * (corrupt named, never thrown). */
export async function callHighlightTool(
  name: string, args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const tool = highlightTool(name);
  if (!tool) {
    throw new CamwiseError("internal_error", `not a highlight tool: ${name}`, 2);
  }
  const normalized = validateHighlightArgs(tool, args);
  const jobDir = jobDirFromPath(normalized.jobDir as string).root;
  const action = normalized.action as HighlightAction;
  if (action === "list") {
    const { highlights, corruptLines } = readHighlights(jobDir);
    return {
      ok: true, tool: name, action, job_dir: jobDir, highlights,
      corrupt_lines: corruptLines.length,
      ...(corruptLines.length > 0
        ? {
            error: "highlights_corrupt",
            corrupt_line_numbers: corruptLines.slice(0, 20),
          }
        : {}),
    };
  }
  if (action === "create") {
    const highlight = await createHighlight(jobDir, {
      anchorId: normalized.anchorId,
      intent: normalized.intent,
      message: normalized.message,
      author: normalized.author ?? "agent",
    });
    return { ok: true, tool: name, action, job_dir: jobDir, highlight };
  }
  const highlight = await dismissHighlight(
    jobDir, normalized.highlightId as string,
    { author: normalized.author ?? "agent" });
  return { ok: true, tool: name, action, job_dir: jobDir, highlight };
}
