// app/page_tools.ts — page navigation/automation tools
// (V5.6, v428pagetools).
//
// Agentic-first page driving: the agent proposes named page
// operations over stable anchors/data-role controls —
// navigate a tab, set a run-form field by control id, trigger
// plan/an action, read page state back as facts — instead of
// pro-CAD macro/click scripting (selectors, coordinates,
// injected markup: legacy baggage, never offered here). The
// confirmation ladder applies server-side: pageState and
// pageNavigate are auto (read-only / reversible), pageSetField
// and pageTrigger are confirm/Ask (confirm:true blocks for
// panel approval in lib/app/mcp.ts, the card naming the exact
// proposal via pageApprovalSummary), never-tier actions
// (serve/init/build-view3d) are refused by name and never
// listed. Unknown tab/control/action refuse by name and
// hostile values refuse page_value_invalid BEFORE any
// approval prompt or command publish, so a refused proposal
// never reaches the page. pageSetField also preflights the
// fresh heartbeat before approval (v429pagecontrol): a
// control the page does not report rendered — Result view
// with the Setup form behind Edit options, or another tab —
// refuses page_control_not_rendered with the true remedy,
// and no fresh heartbeat refuses page_unavailable, so an
// approval is never wasted on a proposal that cannot land.
// Values are only ever assigned to a
// control's .value by the page executor, never parsed as
// markup or script.
//
// Rendezvous (MCP process / web server / page are separate):
// file-based under the shared agent-state root, the
// confirm_undo discipline —
//   <root>/agent-page/commands/<id>.json  MCP side publishes
//   <root>/agent-page/results/<id>.json   web server writes
//                                         on page answer
//   <root>/agent-page/state.json          page heartbeat via
//                                         the web server
// A command is bound by sha256 over {id, tool, session_id,
// arguments digest}; the page echoes the binding through the
// server endpoint (mismatch refuses page_binding_mismatch
// there) and the MCP side re-validates the result file
// (forged/mismatched refuses page_result_forged, fail-closed).
// No page answering within CAMWISE_PAGE_TIMEOUT_MS (default
// 30s) refuses page_unavailable and the command is cleaned
// up; pageState serves only a fresh heartbeat
// (PAGE_STATE_FRESH_MS) — stale state is never served as
// fact. Page-reported state is sanitized on record: known
// tabs/fields only, strings capped and control-stripped, so a
// hostile field value cannot ride the state file back into
// the panel or the agent as anything but capped plain text.

import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, readdirSync, readFileSync, renameSync,
  rmSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { CamwiseError } from "../model/index.ts";
import { pageStateDir } from "./agent_state.ts";

export type PageTier = "auto" | "confirm" | "never";

/** Registered tabs (server/public/app.ts shell): the only
 * navigation targets. An unlisted tab is page_tab_unknown. */
export const PAGE_TABS = [
  "job-prep", "jobs", "design", "tools", "clamps-machine", "preferences",
] as const;

/** Page fields addressable bare or as control/<field>:
 * run-form fields (server/public/job-prep.ts name= hooks) plus
 * Design-tab fields (server/public/design.ts name= hooks,
 * v428highlightmcp — the V5.6 named residual). */
export const PAGE_FIELDS = [
  "step_path", "material", "plan", "mode", "min_tool", "only", "auto",
  "design_source", "design_program",
] as const;

export type PageField = (typeof PAGE_FIELDS)[number];

/** Page actions and their ladder tiers. plan/toolpaths/
 * guides/gcode trigger the page's own buttons (data-role
 * run-form submit / run-toolpaths / run-guides / run-gcode);
 * serve/init/build-view3d are never an agent operation, and
 * neither are the Design-tab buttons (design-load /
 * design-edit-apply / design-send-job-prep): clicking them as
 * Brandon would bypass the ladder — their agent paths are the
 * confirm-tier editDesignProgram / sendDesignToJobPrep tools,
 * and design_source/design_program are set via pageSetField. */
export const PAGE_ACTIONS: Readonly<Record<string, PageTier>> = {
  plan: "confirm",
  toolpaths: "confirm",
  guides: "confirm",
  gcode: "confirm",
  serve: "never",
  init: "never",
  "build-view3d": "never",
  "design-load": "never",
  "design-edit-apply": "never",
  "design-send-job-prep": "never",
};

export interface PageTool {
  name: string;
  tier: PageTier;
  description: string;
  args: readonly {
    name: string;
    kind: "string" | "boolean" | "number";
    required?: boolean;
    choices?: readonly string[];
    description: string;
  }[];
}

export const PAGE_TOOLS: readonly PageTool[] = [
  {
    name: "pageState",
    tier: "auto",
    description:
      "Read the web page Brandon is looking at as facts: current tab, " +
      "registered tabs, page field values (run-form + Design), open " +
      "job id, run status. " +
      "Read-only. Refuses page_unavailable when no page heartbeat is fresh.",
    args: [],
  },
  {
    name: "pageNavigate",
    tier: "auto",
    description:
      "Navigate the web page to a registered tab by id " +
      "(job-prep|jobs|design|tools|clamps-machine|preferences) and " +
      "return the resulting page state. Unknown tab refuses " +
      "page_tab_unknown.",
    args: [{
      name: "tab", kind: "string", required: true,
      choices: PAGE_TABS, description: "Registered tab id.",
    }],
  },
  {
    name: "pageSetField",
    tier: "confirm",
    description:
      "Propose setting one page field by control id " +
      "(run-form step_path|material|plan|mode|min_tool|only|auto, " +
      "Design-tab design_source|design_program, or the anchor " +
      "form control/<field>) on the page. Ask-tier: requires confirm:true " +
      "and panel approval naming the exact value. Unknown control refuses " +
      "page_control_unknown, hostile/invalid value page_value_invalid. " +
      "A control not rendered on the current view (e.g. Setup form " +
      "behind Edit options, or another tab) refuses " +
      "page_control_not_rendered BEFORE any approval card, naming " +
      "the true remedy; no fresh page heartbeat refuses " +
      "page_unavailable likewise.",
    args: [
      {
        name: "control", kind: "string", required: true,
        description: "Field control id, bare or control/<field>.",
      },
      {
        name: "value", kind: "string", required: true,
        description:
          "New value: string for text/select fields (design_program " +
          "is program text, capped), number for min_tool, boolean " +
          "for auto. Validated per field; values assign via .value " +
          "only, never injected as markup/script.",
      },
    ],
  },
  {
    name: "pageTrigger",
    tier: "confirm",
    description:
      "Propose triggering a page action (plan|toolpaths|guides|gcode) " +
      "through the page's own button. Ask-tier: requires confirm:true " +
      "and panel approval naming the action and current field values. " +
      "Unknown action refuses page_action_unknown, never-tier " +
      "tool_never_allowed, unavailable button page_action_unavailable.",
    args: [{
      name: "action", kind: "string", required: true,
      choices: Object.keys(PAGE_ACTIONS).filter(
        (a) => PAGE_ACTIONS[a] !== "never"),
      description: "Page action id.",
    }],
  },
];

/** Ladder entries for the page tools, merged into
 * CONFIRMATION_LADDER (lib/app/libtools.ts) so panel approval
 * enforcement covers them exactly like stage tools. */
export const PAGE_TOOL_TIERS: Readonly<Record<string, PageTier>> =
  Object.fromEntries(PAGE_TOOLS.map((tool) => [tool.name, tool.tier]));

export function pageTool(name: string): PageTool | undefined {
  return PAGE_TOOLS.find((tool) => tool.name === name);
}

/** MCP descriptors generated from the registry (all page
 * tools are auto/confirm; never-tier actions are not choices
 * and never-tier tools do not exist here). */
export function pageToolDescriptors(): Record<string, unknown>[] {
  return PAGE_TOOLS.map((tool) => {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const arg of tool.args) {
      properties[arg.name] = {
        // value is per-field typed; the schema says so loosely
        // and validatePageArgs enforces it by name.
        ...(tool.name === "pageSetField" && arg.name === "value"
          ? { type: ["string", "number", "boolean"] }
          : { type: arg.kind }),
        description: arg.description,
        ...(arg.choices ? { enum: [...arg.choices] } : {}),
      };
      if (arg.required) required.push(arg.name);
    }
    if (tool.tier === "confirm") {
      properties["confirm"] = {
        type: "boolean",
        description:
          "Explicit confirmation intent for this page proposal. Must be " +
          "true; without it the server refuses by name " +
          "(confirmation_required) and the page is untouched. With it, " +
          "the call blocks until a human approves in the agent panel " +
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

// ------------------------------------------------------------ validation

function usageError(tool: string, message: string): CamwiseError {
  return new CamwiseError("usage_error", `${tool}: ${message}`, 1);
}

function valueInvalid(control: string, message: string): CamwiseError {
  return new CamwiseError(
    "page_value_invalid", `pageSetField ${control}: ${message}`, 1);
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MARKUP = /[<>"'`]/;

/** Validate one field value; returns the normalized value.
 * Hostile shapes (markup/script, control chars, bad choice,
 * negative/non-finite number, wrong type) refuse
 * page_value_invalid by name. Empty string clears a text/
 * select field (the form's own omit-empty semantics). */
function validateFieldValue(
  control: PageField, value: unknown,
): string | number | boolean {
  if (control === "auto") {
    if (typeof value !== "boolean") {
      throw valueInvalid(control, "value must be a boolean");
    }
    return value;
  }
  if (control === "min_tool") {
    if (value === "") return "";
    if (typeof value !== "number" || !Number.isFinite(value) ||
        value < 0 || value > 1000) {
      throw valueInvalid(
        control, "value must be a finite number of mm between 0 and 1000");
    }
    return value;
  }
  if (control === "design_program") {
    // Program text: markup characters and newlines are
    // legitimate code; the value only ever assigns to the
    // editor textarea's .value (Apply is Brandon's click /
    // the confirm-tier editDesignProgram tool). Cap size and
    // refuse control chars other than newline/tab/CR.
    if (typeof value !== "string") {
      throw valueInvalid(control, "value must be a string");
    }
    if (value.length > 65536 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
      throw valueInvalid(
        control,
        "value must be program text up to 65536 chars without control characters");
    }
    return value;
  }
  if (typeof value !== "string") {
    throw valueInvalid(control, "value must be a string");
  }
  if (value.length > 512 || CONTROL_CHARS.test(value) || MARKUP.test(value)) {
    throw valueInvalid(
      control,
      "value carries markup/script or control characters — refused, never injected");
  }
  const trimmed = value.trim();
  switch (control) {
    case "design_source":
    case "step_path":
      if (trimmed !== "" && /^\w+:/.test(trimmed) &&
          !/^[A-Za-z]:[\\/]/.test(trimmed)) {
        throw valueInvalid(
          control, "value must be a filesystem path, not a URL/scheme");
      }
      return trimmed;
    case "material":
      if (trimmed !== "" &&
          !/^\d+(\.\d+)?x\d+(\.\d+)?x\d+(\.\d+)?$/.test(trimmed)) {
        throw valueInvalid(
          control, "value must be stock size WxDxT in mm (e.g. 300x170x12)");
      }
      return trimmed;
    case "plan":
      if (!["", "A", "B", "C"].includes(trimmed)) {
        throw valueInvalid(control, "value must be one of \"\"|A|B|C");
      }
      return trimmed;
    case "mode":
      if (!["full", "check", "dxf", "manifest"].includes(trimmed)) {
        throw valueInvalid(
          control, "value must be one of full|check|dxf|manifest");
      }
      return trimmed;
    case "only": {
      if (trimmed === "") return "";
      const ops = trimmed.split(",").map((op) => op.trim());
      // LayerOperation values (lib/model/job.ts).
      const known = [
         "pocket", "profile", "drill", "bore", "finish", "facing", "vcarve", "chamfer", "countersink", "roundover", "engraving", "thread_milling", "keyhole", "tslot", "dovetail", "fluting", "ogee", "cove", "bead", "thumbnail", "astragal", "ovolo", "scotia", "cavetto", "tonguegroove", "fingerjoint", "halflap", "rabbet", "dado", "mortise", "tenon", "biscuit", "pocketscrew", "hingecup", "camlock", "shelfpin", "ventslot", "orringgroove", "kerfbend", "penciltrace", "waterline", "flowline", "commonline", "leadinout", "foldvgroove", "bridle", "spotdrill", "reamerfinish", "rigidtapping",
      ];
      if (ops.some((op) => !known.includes(op))) {
        throw valueInvalid(
          control,
          `value must be a comma list of operations (${known.join(",")})`);
      }
      return ops.join(",");
    }
    default:
      return trimmed;
  }
}

/** Validate + normalize page-tool arguments. Unknown
 * tab/control/action and hostile values refuse by name here —
 * before any approval prompt or command publish. Malformed
 * argument shapes are usage_error. The confirm flag is the
 * ladder's, checked by the caller. */
export function validatePageArgs(
  tool: PageTool, args: Record<string, unknown>,
): Record<string, unknown> {
  const declared = new Set(tool.args.map((arg) => arg.name));
  for (const key of Object.keys(args)) {
    if (key === "confirm" && tool.tier === "confirm") continue;
    if (!declared.has(key)) throw usageError(tool.name, `unknown argument: ${key}`);
  }
  for (const arg of tool.args) {
    if (args[arg.name] === undefined) {
      if (arg.required) {
        throw usageError(tool.name, `missing required argument: ${arg.name}`);
      }
    }
  }
  switch (tool.name) {
    case "pageState":
      return {};
    case "pageNavigate": {
      const tab = args.tab;
      if (typeof tab !== "string" ||
          !(PAGE_TABS as readonly string[]).includes(tab)) {
        throw new CamwiseError(
          "page_tab_unknown",
          `unknown tab: ${JSON.stringify(tab ?? null)} — registered tabs are ${PAGE_TABS.join("|")}`,
          1,
        );
      }
      return { tab };
    }
    case "pageSetField": {
      const raw = args.control;
      const control = typeof raw === "string" && raw.startsWith("control/")
        ? raw.slice("control/".length) : raw;
      if (typeof control !== "string" ||
          !(PAGE_FIELDS as readonly string[]).includes(control)) {
        throw new CamwiseError(
          "page_control_unknown",
          `unknown control: ${JSON.stringify(raw ?? null)} — page fields are ${PAGE_FIELDS.join("|")} (bare or control/<field>)`,
          1,
        );
      }
      return {
        control,
        value: validateFieldValue(control as PageField, args.value),
      };
    }
    case "pageTrigger": {
      const action = args.action;
      if (typeof action !== "string" || !(action in PAGE_ACTIONS)) {
        throw new CamwiseError(
          "page_action_unknown",
          `unknown page action: ${JSON.stringify(action ?? null)} — actions are ${Object.keys(PAGE_ACTIONS).filter((a) => PAGE_ACTIONS[a] !== "never").join("|")}`,
          1,
        );
      }
      if (PAGE_ACTIONS[action] === "never") {
        throw new CamwiseError(
          "tool_never_allowed",
          `${action} is never-tier on the confirmation ladder — it is not an agent operation and the server will not run it`,
          1,
        );
      }
      return { action };
    }
    default:
      throw usageError(tool.name, "not a page tool");
  }
}

/** The exact proposal the panel approval card names, so the
 * human approves an outcome they can read — for a plan
 * trigger, the field values currently on the page (from the
 * fresh heartbeat; absent state is named, not invented). */
export function pageApprovalSummary(
  toolName: string, normalizedArgs: Record<string, unknown>,
): string {
  if (toolName === "pageSetField") {
    if (normalizedArgs.control === "design_program") {
      // Name the proposal by size; dumping a whole program
      // into the card would bury the decision.
      const text = String(normalizedArgs.value);
      return `set design_program = <${text.length} chars of program text> on the page (draft only; Apply stays Brandon's)`;
    }
    return `set ${String(normalizedArgs.control)} = ${JSON.stringify(normalizedArgs.value)} on the page`;
  }
  if (toolName === "pageTrigger") {
    const action = String(normalizedArgs.action);
    const fresh = readPageState();
    if (!fresh) {
      return `trigger ${action} on the page (no fresh page state reported)`;
    }
    const f = fresh.state.fields;
    const parts = PAGE_FIELDS
      .filter((field) => f[field] !== undefined && f[field] !== "")
      .map((field) => field === "design_program"
        ? `design_program=<${String(f[field]).length} chars>`
        : `${field}=${String(f[field])}`);
    return `trigger ${action} on the page (${fresh.state.tab}` +
      (parts.length ? `; ${parts.join(", ")}` : "") + ")";
  }
  return toolName;
}

// ------------------------------------------------------------ page state

export interface PageState {
  tab: string;
  tabs: string[];
  fields: Record<string, string | boolean>;
  job_id: string | null;
  status: string | null;
  run_enabled: boolean | null;
}

/** A heartbeat older than this is stale: pageState refuses
 * page_unavailable rather than serving it as fact. The panel
 * polls every ~2s while visible. */
export const PAGE_STATE_FRESH_MS = 10_000;

function cleanText(value: unknown, cap: number): string | null {
  if (typeof value !== "string") return null;
  const stripped = value.replace(/[\u0000-\u001f\u007f]/g, "");
  return stripped.length <= cap ? stripped : stripped.slice(0, cap - 1) + "…";
}

/** Sanitize page-reported state: known tabs/fields only,
 * strings capped + control-stripped. A state naming an
 * unknown tab, or not an object at all, refuses
 * page_state_invalid — the page's own report must name a
 * real tab or it is not page state. */
export function sanitizePageState(raw: unknown): PageState {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new CamwiseError(
      "page_state_invalid", "page state must be an object", 1);
  }
  const r = raw as Record<string, unknown>;
  const tab = typeof r.tab === "string" ? r.tab : "";
  if (!(PAGE_TABS as readonly string[]).includes(tab)) {
    throw new CamwiseError(
      "page_state_invalid",
      `page state names unknown tab: ${JSON.stringify(r.tab ?? null)}`,
      1,
    );
  }
  const tabs = Array.isArray(r.tabs)
    ? r.tabs.filter((t): t is string =>
        typeof t === "string" &&
        (PAGE_TABS as readonly string[]).includes(t))
    : [...PAGE_TABS];
  const fields: Record<string, string | boolean> = {};
  if (typeof r.fields === "object" && r.fields !== null) {
    for (const field of PAGE_FIELDS) {
      const value = (r.fields as Record<string, unknown>)[field];
      if (field === "auto") {
        if (typeof value === "boolean") fields[field] = value;
      } else if (field === "design_program") {
        if (typeof value === "string") {
          const stripped = value.replace(
            /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
          fields[field] = stripped.length <= 4096
            ? stripped : stripped.slice(0, 4095) + "…";
        }
      } else {
        const text = cleanText(value, 512);
        if (text !== null) fields[field] = text;
      }
    }
  }
  return {
    tab,
    tabs,
    fields,
    job_id: cleanText(r.job_id, 128),
    status: cleanText(r.status, 256),
    run_enabled: typeof r.run_enabled === "boolean" ? r.run_enabled : null,
  };
}

function statePath(): string {
  return join(pageStateDir(), "state.json");
}
function commandsDir(): string {
  return join(pageStateDir(), "commands");
}
function resultsDir(): string {
  return join(pageStateDir(), "results");
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${crypto.randomUUID()}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf-8");
  renameSync(tmp, path);
}

function readJson(path: string): unknown | null {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as unknown;
  } catch {
    return null;
  }
}

/** Record a page heartbeat (web server side). Sanitized
 * before it lands; returns the stored state. */
export function recordPageState(
  raw: unknown, nowMs: number = Date.now(),
): PageState {
  const state = sanitizePageState(raw);
  writeJsonAtomic(statePath(), {
    state,
    reported_at: new Date(nowMs).toISOString(),
    reported_ms: nowMs,
  });
  return state;
}

/** The fresh page state, or null when no heartbeat exists or
 * it is stale/corrupt. Read-only. */
export function readPageState(
  nowMs: number = Date.now(),
): {
  state: PageState; reported_at: string; age_ms: number;
  reported_ms: number;
} | null {
  const raw = readJson(statePath()) as Record<string, unknown> | null;
  if (!raw || typeof raw.reported_ms !== "number") return null;
  const age = nowMs - raw.reported_ms;
  if (age < 0 || age > PAGE_STATE_FRESH_MS) return null;
  try {
    return {
      state: sanitizePageState(raw.state),
      reported_at: typeof raw.reported_at === "string"
        ? raw.reported_at : new Date(raw.reported_ms).toISOString(),
      age_ms: age,
      reported_ms: raw.reported_ms,
    };
  } catch {
    return null;
  }
}

/** Pre-approval rendered-control preflight for pageSetField
 * (v429pagecontrol). The heartbeat's fields are exactly the
 * controls the page executor can find ([name=<field>] in the
 * DOM), so a field absent from a fresh heartbeat is not
 * rendered: refuse by name BEFORE the approval card (mcp.ts
 * gate) and again before publish (callPageTool), with the
 * remedy that is actually true — Edit options/Setup when
 * already on Job prep (completed job, form collapsed to the
 * summary bar), navigating to the control's tab otherwise.
 * No fresh heartbeat refuses page_unavailable: the page
 * cannot answer, so no approval is wasted finding out. The
 * executor keeps its own refusal for the race where the
 * view changes between heartbeat, approval, and execution. */
export async function assertPageControlRendered(
  control: string,
): Promise<void> {
  // A heartbeat predating this proposal may also predate a
  // view change (just navigated / just expanded): wait one
  // panel poll cycle for a heartbeat reported after the
  // proposal started before refusing on its absence. A
  // rendered control passes immediately; the executor
  // refusal covers the present-then-collapsed race.
  const startMs = Date.now();
  const deadlineMs = startMs + 2600;
  let fresh = readPageState();
  for (;;) {
    if (fresh && control in fresh.state.fields) return;
    if (fresh && fresh.reported_ms > startMs) break;
    if (Date.now() >= deadlineMs) break;
    await new Promise((r) => setTimeout(r, 100));
    fresh = readPageState();
  }
  if (!fresh) {
    throw new CamwiseError(
      "page_unavailable",
      `pageSetField ${control}: no fresh page heartbeat — the CAMwise page is not open (or is hidden) in a browser sharing this agent-state root; nothing was written and no approval was requested`,
      1,
    );
  }
  const home = control.startsWith("design_") ? "design" : "job-prep";
  const tab = fresh.state.tab;
  const remedy = tab === home
    ? home === "job-prep"
      ? "open Edit options (Setup) on Job prep first, then re-propose"
      : `render it on the ${home} tab first, then re-propose`
    : `navigate to ${home} first` +
      (home === "job-prep"
        ? " (and open Edit options/Setup if the form is collapsed)"
        : "") +
      ", then re-propose";
  throw new CamwiseError(
    "page_control_not_rendered",
    `control ${control} is not rendered on the ${tab} tab — ${remedy}; nothing was written and no approval was requested`,
    1,
  );
}

// ------------------------------------------------------------ commands

export interface PageCommand {
  id: string;
  tool: string;
  session_id: string;
  client: { name: string; version: string };
  arguments: Record<string, unknown>;
  binding: string;
  requested_at: string;
  expires_at: string;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.\-]*$/;
const POLL_MS = 100;

export function pageTimeoutMs(): number {
  const raw = Number(process.env.CAMWISE_PAGE_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 30_000;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function bindingFor(parts: {
  id: string;
  tool: string;
  session_id: string;
  arguments: Record<string, unknown>;
}): string {
  return sha256(canonical({
    id: parts.id,
    tool: parts.tool,
    session_id: parts.session_id,
    arguments_digest: sha256(canonical(parts.arguments)),
  }));
}

function asCommand(value: unknown): PageCommand | null {
  if (typeof value !== "object" || value === null) return null;
  const r = value as Record<string, unknown>;
  if (
    typeof r.id !== "string" || !SAFE_ID.test(r.id) ||
    typeof r.tool !== "string" || typeof r.session_id !== "string" ||
    typeof r.binding !== "string" ||
    typeof r.requested_at !== "string" || typeof r.expires_at !== "string" ||
    typeof r.arguments !== "object" || r.arguments === null
  ) return null;
  const client = (typeof r.client === "object" && r.client !== null)
    ? r.client as Record<string, unknown> : {};
  return {
    id: r.id,
    tool: r.tool,
    session_id: r.session_id,
    client: {
      name: typeof client.name === "string" ? client.name : "unknown",
      version: typeof client.version === "string" ? client.version : "",
    },
    arguments: r.arguments as Record<string, unknown>,
    binding: r.binding,
    requested_at: r.requested_at,
    expires_at: r.expires_at,
  };
}

/** Pending page commands for the page poll (web server side).
 * Expired, malformed, unknown-tool, and already-answered
 * commands are never offered. Read-only. */
export function listPendingPageCommands(
  nowMs: number = Date.now(),
): PageCommand[] {
  let names: string[];
  try {
    names = readdirSync(commandsDir());
  } catch {
    return [];
  }
  const out: PageCommand[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json")) continue;
    const cmd = asCommand(readJson(join(commandsDir(), name)));
    if (!cmd) continue;
    if (!pageTool(cmd.tool) || cmd.tool === "pageState") continue;
    if (Date.parse(cmd.expires_at) <= nowMs) continue;
    if (existsSync(join(resultsDir(), `${cmd.id}.json`))) continue;
    out.push(cmd);
  }
  return out;
}

/** Record the page's answer (web server side). Throws named
 * CamwiseErrors the server renders: page_command_not_found,
 * page_binding_mismatch, page_command_already_answered,
 * page_state_invalid. The answered state also lands as the
 * fresh heartbeat. */
export function answerPageCommand(
  id: string,
  answer: {
    binding: unknown;
    ok: unknown;
    error?: unknown;
    message?: unknown;
    state?: unknown;
  },
): { id: string; tool: string; ok: boolean } {
  if (!SAFE_ID.test(id)) {
    throw new CamwiseError(
      "page_command_not_found", `no pending page command: ${id}`, 1);
  }
  const cmd = asCommand(readJson(join(commandsDir(), `${id}.json`)));
  if (!cmd || cmd.id !== id) {
    throw new CamwiseError(
      "page_command_not_found", `no pending page command: ${id}`, 1);
  }
  if (typeof answer.binding !== "string" || answer.binding !== cmd.binding) {
    throw new CamwiseError(
      "page_binding_mismatch",
      `page command binding does not match the pending ${cmd.tool} command — an answer for a different command/session does not answer this one`,
      1,
    );
  }
  const resultPath = join(resultsDir(), `${id}.json`);
  if (existsSync(resultPath)) {
    throw new CamwiseError(
      "page_command_already_answered",
      `page command ${id} for ${cmd.tool} was already answered`,
      1,
    );
  }
  const ok = answer.ok === true;
  const state = answer.state !== undefined
    ? sanitizePageState(answer.state) : null;
  writeJsonAtomic(resultPath, {
    id,
    binding: cmd.binding,
    tool: cmd.tool,
    session_id: cmd.session_id,
    ok,
    error: ok ? null : cleanText(answer.error, 128) ?? "page_action_unavailable",
    message: cleanText(answer.message, 512),
    state,
    answered_at: new Date().toISOString(),
  });
  if (state) recordPageState(state);
  return { id, tool: cmd.tool, ok };
}

/** Run one page tool (MCP side). Validation and the ladder's
 * confirm flag are checked before anything is published; the
 * panel approval itself is mcp.ts's gate, which runs before
 * this for confirm-tier tools. pageState reads the heartbeat;
 * the rest publish a bound command and block for the page's
 * answer. Throws named CamwiseErrors. */
export async function callPageTool(
  name: string,
  args: Record<string, unknown>,
  session: { sessionId: string; client: { name: string; version: string } },
): Promise<Record<string, unknown>> {
  const tool = pageTool(name);
  if (!tool) {
    throw new CamwiseError("internal_error", `not a page tool: ${name}`, 2);
  }
  const normalized = validatePageArgs(tool, args);
  if (tool.tier === "confirm" && args["confirm"] !== true) {
    throw new CamwiseError(
      "confirmation_required",
      `${name} is confirm-tier on the confirmation ladder (it changes the page Brandon is looking at) — re-call with arguments.confirm === true to propose it for panel approval; the page was untouched`,
      1,
    );
  }
  if (name === "pageState") {
    const fresh = readPageState();
    if (!fresh) {
      throw new CamwiseError(
        "page_unavailable",
        "no fresh page heartbeat — the CAMwise page is not open (or is hidden) in a browser sharing this agent-state root; stale state is not served as fact",
        1,
      );
    }
    return {
      ok: true, tool: name, state: fresh.state,
      reported_at: fresh.reported_at, age_ms: fresh.age_ms,
    };
  }

  if (name === "pageSetField") {
    // Re-check at publish time: the view may have changed
    // while the approval card was up.
    await assertPageControlRendered(String(normalized.control));
  }

  const timeoutMs = pageTimeoutMs();
  const id = crypto.randomUUID();
  const now = Date.now();
  const command: PageCommand = {
    id,
    tool: name,
    session_id: session.sessionId,
    client: session.client,
    arguments: normalized,
    binding: bindingFor({
      id, tool: name, session_id: session.sessionId, arguments: normalized,
    }),
    requested_at: new Date(now).toISOString(),
    expires_at: new Date(now + timeoutMs).toISOString(),
  };
  const commandPath = join(commandsDir(), `${id}.json`);
  const resultPath = join(resultsDir(), `${id}.json`);
  writeJsonAtomic(commandPath, command);
  const cleanup = () => {
    rmSync(commandPath, { force: true });
    rmSync(resultPath, { force: true });
  };
  const deadline = now + timeoutMs;
  try {
    for (;;) {
      if (existsSync(resultPath)) {
        const raw = readJson(resultPath) as Record<string, unknown> | null;
        if (
          !raw || raw.id !== id || raw.binding !== command.binding ||
          raw.tool !== name || raw.session_id !== session.sessionId ||
          typeof raw.ok !== "boolean"
        ) {
          throw new CamwiseError(
            "page_result_forged",
            `${name}: page result does not match this command (binding/tool/session) — refused fail-closed, result not served as page state`,
            1,
          );
        }
        const state = raw.state !== null && raw.state !== undefined
          ? sanitizePageState(raw.state) : null;
        if (!raw.ok) {
          const errorName = cleanText(raw.error, 128) ?? "page_action_unavailable";
          const known = [
            "page_tab_unknown", "page_control_unknown",
            "page_control_not_rendered", "page_action_unknown",
            "page_action_unavailable", "page_value_invalid",
            "tool_never_allowed",
          ];
          throw new CamwiseError(
            (known.includes(errorName) ? errorName
              : "page_action_unavailable") as never,
            cleanText(raw.message, 512) ??
              `${name} was refused by the page (${errorName})`,
            1,
          );
        }
        return { ok: true, tool: name, ...normalized, state };
      }
      if (Date.now() >= deadline) {
        throw new CamwiseError(
          "page_unavailable",
          `${name}: no page answered within ${timeoutMs}ms — the CAMwise page is not open (or is hidden) in a browser sharing this agent-state root; nothing was applied`,
          1,
        );
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  } finally {
    cleanup();
  }
}
