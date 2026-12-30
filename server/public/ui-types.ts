// ui-types.ts — shared types for the TypeScript-converted public UI
// (V4.10 slice D).
//
// Type-only: this file is never served to the browser. Every public
// file imports it with `import type`, which the Bun transpiler
// strips, so the runtime shape of the IIFE-wrapped UI files is
// unchanged. The lib types are the canonical model; the Ui* types
// below are the WIRE shapes the server API actually returns and
// accepts, which differ from the lib model in the places noted —
// do not "fix" the wire names to match the lib (the API validator
// refuses unknown keys, and the UI would break at runtime).

import type {
  BalanceVerdict,
  ClampContactType,
  Job,
  JobLayer,
  LayoutPlacement,
  Machine,
  MachineSlot,
  OrientationPenalties,
  Plan,
  PlanLayer,
  PlanTool,
  PlacedClamp,
  PivotBalance,
  SuggestedMaterial,
  ToolpathSet,
  ToolplanConfig,
  TTrack,
  Workholding,
  WorkholdingBalance,
  WorstCut,
  ZZero,
} from "../../lib/model/index.ts";
import type { ToolEntry, ToolFeeds, ToolsFile } from "../../lib/model/index.ts";

export type {
  BalanceVerdict,
  ClampContactType,
  Job,
  JobLayer,
  LayoutPlacement,
  Machine,
  MachineSlot,
  OrientationPenalties,
  Plan,
  PlanLayer,
  PlanTool,
  PlacedClamp,
  PivotBalance,
  SuggestedMaterial,
  ToolEntry,
  ToolFeeds,
  ToolpathSet,
  ToolsFile,
  ToolplanConfig,
  TTrack,
  Workholding,
  WorkholdingBalance,
  WorstCut,
  ZZero,
};

/** One registered tab in the app shell. */
export interface Tab {
  id: string;
  label: string;
  render: (el: HTMLElement, opts?: { jobId?: string }) => void;
  openJob?: (jobId: string) => void;
}

/** The app shell surface the public tabs use (window.App). */
export interface AppShell {
  tabs: Tab[];
  registerTab: (tab: Tab) => void;
  showTab: (id: string) => void;
  currentTab: () => string | null;
  isCurrentTab: (id: string) => boolean;
}

/** The Job Prep tab object (window.MldxfJobPrep). openJob takes
 * the same LoadOptions loadJob takes (silent / subTab /
 * scrollTo) — the Jobs tab opens a job straight at its
 * downloads section with it. */
export interface JobPrepTab extends Tab {
  id: "job-prep";
  render: (el: HTMLElement, opts?: { jobId?: string }) => void;
  openJob: (jobId: string, opts?: { silent?: boolean; subTab?: string; scrollTo?: string }) => void;
}

/** The Jobs tab object (window.MldxfJobs). */
export interface JobsTab extends Tab {
  id: "jobs";
  render: (el: HTMLElement) => void;
  openJob: (jobId: string) => void;
  /** jobId is the job's directory/API id (V5.4b thread UI):
   * stamped on the preview host so anchored elements resolve
   * to the right job — job.json's own job_id is not the API
   * id. Optional for standalone harness renders. */
  buildLayoutPreview: (job: Job, jobId?: string) => HTMLElement;
}

/** The 3D viewer bundle (window.MldxfView3d). Slice E owns its
 * entry; the shape here is the mount surface job-prep calls. */
export interface View3dMountOptions {
  jobId: string;
  job: unknown;
  geometryUrl: string;
}
export interface View3dBundle {
  mount: (host: HTMLElement, opts: View3dMountOptions) => void;
  /** Design tab part meshes (V5.8a), same bundle. */
  mountDesign?: (
    host: HTMLElement,
    opts: {
      parts: DesignPart[];
      selectedAnchorId: string | null;
      onSelect: (anchorId: string) => void;
    },
  ) => { destroy: () => void; setSelected: (anchorId: string | null) => void };
}

/** One design part as POST /api/design/load returns it (V5.8a):
 * stable anchor part/<name>, facts, mesh for the 3D view. */
export interface DesignPart {
  name: string;
  label: string;
  anchor_id: string;
  data_role: "part";
  volume_mm3: number;
  bbox_mm: {
    xmin: number; ymin: number; zmin: number;
    xmax: number; ymax: number; zmax: number;
  };
  face_count: number;
  mesh: { positions: number[]; indices: number[] };
}
export interface DesignSelection {
  source: string;
  anchor_id: string;
  part: string;
  author: string;
  updated_at: string;
}
export interface DesignLoad {
  source: string;
  kind: "program" | "step";
  parts: DesignPart[];
  /** Last-good program text (V5.8b editor), program kind only. */
  program_text?: string;
  selection: DesignSelection | null;
  selection_status: "anchored" | "orphaned" | null;
  selection_error?: "anchor_orphaned" | "design_selection_corrupt";
}

/** The Design tab object (window.MldxfDesign, V5.8a). */
export interface DesignTab extends Tab {
  id: "design";
  render: (el: HTMLElement) => void;
}

/** Host contract for the standalone agent-panel library
 * (V5.13, v428panellib): every field explicit, missing or
 * invalid fields refused by name before any DOM/timer
 * exists. endpoint is the agent API base URL (the panel
 * fetches <endpoint>/api/...); theme.vars apply to the
 * panel element ({} inherits host CSS vars); jobContext is
 * a fixed jobId or discovery from the anchor host under
 * anchorRoot; pageTools true only when the host provides
 * the tab/run-form registry. */
export interface AgentPanelHostContract {
  endpoint: string;
  author: string;
  theme: { vars?: Record<string, string> };
  jobContext: { jobId: string } | { discover: true };
  anchorRoot: HTMLElement;
  pageTools: boolean;
  placement?: "inside" | "after-host";
  storageKey?: string;
  pollMs?: number;
}

/** A mounted panel: element, manual re-sync, teardown
 * (listeners/timer/decorations removed). */
export interface AgentPanelHandle {
  element: HTMLElement;
  refresh: () => void;
  unmount: () => void;
}

/** The standalone agent-panel library
 * (window.CamwiseAgentPanel, server/public/agent-panel-lib.ts).
 * Loading it mounts nothing; mount(host, contract) is the
 * whole API. One panel per page; same-host mount is
 * idempotent, a different host refuses
 * agent_panel_already_mounted. */
export interface CamwiseAgentPanelLib {
  mount: (
    host: HTMLElement, contract: AgentPanelHostContract,
  ) => AgentPanelHandle;
}

/** The CAMwise app's panel host adapter surface
 * (window.MldxfAgentPanel, V5.3a; thin adapter over the
 * library since V5.13). */
export interface AgentPanel {
  mount: () => AgentPanelHandle;
}

/** One job's agent activity as GET /api/agent/activity returns
 * it: the activity_log summary plus per-session rollups read
 * from <jobDir>/activity.jsonl. Read-only wire shape. */
export interface AgentActivitySession {
  session_id: string;
  client: { name: string; version: string };
  entries: number;
  last_tool: string | null;
  last_outcome: string | null;
  last_ts: string | null;
}
/** One normalized recent entry (V5.3b): prose conversation vs
 * tool-result fact, hostile fields already sanitized server
 * side, argument keys + human values — never raw arguments. */
export interface AgentActivityEntry {
  seq: number;
  ts: string;
  session_id: string;
  client: { name: string; version: string };
  kind: "tool_result" | "prose";
  tool: string | null;
  tier: string | null;
  outcome: string;
  error: string | null;
  duration_ms: number;
  message: string | null;
  argument_keys: string[];
  /** Human key = value pairs (v429paneloutcome). */
  argument_values?: { key: string; value: string }[];
  /** Panel approval decision (V5.11b), null when none. */
  approval_decision?: string | null;
  undo_id?: string | null;
}
/** A confirm-tier call blocked on panel approval (V5.11b).
 * Never-tier is never offered. Binding echoes back on POST. */
export interface AgentPendingApproval {
  id: string;
  tool: string;
  tier: string;
  session_id: string;
  client: { name: string; version: string };
  job_dir: string | null;
  /** Job basename for the human card (v429approvalcards). */
  job_name?: string | null;
  argument_keys: string[];
  /** Human key = value pairs (v429approvalcards). */
  argument_values?: { key: string; value: string }[];
  /** Plain-words proposal (V5.6 page tools), null otherwise. */
  summary?: string | null;
  binding: string;
  requested_at: string;
  expires_at: string;
}
/** A finished confirm-tier outcome (v429paneloutcome): the
 * panel banner's record — approved+done, denied, or failed
 * with the named error. Newest first in the payload. */
export interface AgentOutcome {
  id: string;
  tool: string;
  decision: "approved" | "denied" | "timeout" | "forged";
  outcome: "ok" | "refused" | "error";
  error: string | null;
  message: string | null;
  job_dir: string | null;
  job_name: string | null;
  /** True when job_dir holds a written job (job.json) the
   * banner may open; a denied/failed plan to a fresh out
   * names the out job but offers no Open job
   * (v429panelreflect). Absent on older records. */
  job_openable?: boolean;
  client: { name: string; version: string };
  argument_values: { key: string; value: string }[];
  summary: string | null;
  finished_at: string;
}
/** An undoable agent action (V5.11b). */
export interface AgentUndoable {
  id: string;
  tool: string;
  job_dir: string;
  job_name?: string | null;
  session_id: string;
  created_at: string;
}
/** One discussion thread as GET /api/jobs/:id/threads returns
 * it (V5.4a model, V5.4b panel UI). anchor is the current
 * anchor when anchored, the creation snapshot unchanged when
 * orphaned (anchor_error "anchor_orphaned", never re-pointed). */
export interface AgentThreadAnchor {
  id: string;
  data_role: string;
  kind: "part" | "feature" | "clamp" | "control";
  part: string | null;
  feature: string;
  label: string;
}
export interface AgentThreadMessage {
  author: string;
  body: string;
  ts: string;
}
export interface AgentThread {
  id: string;
  anchor: AgentThreadAnchor;
  anchor_status: "anchored" | "orphaned";
  anchor_error?: "anchor_orphaned";
  status: "open" | "resolved";
  messages: AgentThreadMessage[];
  created_at: string;
  updated_at: string;
}
/** One highlight intent as GET /api/jobs/:id/highlights
 * returns it (V5.5). anchor is the current anchor when
 * anchored, the creation snapshot unchanged when orphaned
 * (anchor_error "anchor_orphaned", never re-pointed);
 * supersedes/superseded_by name the replacement both ways. */
export interface AgentHighlight {
  id: string;
  anchor: AgentThreadAnchor;
  anchor_status: "anchored" | "orphaned";
  anchor_error?: "anchor_orphaned";
  intent: "show" | "problem" | "changed" | "suggest";
  message: string;
  author: string;
  status: "active" | "dismissed" | "superseded";
  supersedes: string | null;
  superseded_by?: string;
  created_at: string;
  updated_at: string;
}
/** Page state as the page reports it (V5.6 page tools):
 * current tab, registered tabs, run-form field values, open
 * job id, run status — facts, sanitized server-side. */
export interface AgentPageState {
  tab: string;
  tabs: string[];
  fields: Record<string, string | boolean>;
  job_id: string | null;
  status: string | null;
  run_enabled: boolean | null;
}
/** One bound page command from GET /api/agent/page/commands
 * (V5.6). Arguments are data: assigned via .value /
 * textContent only, never markup or script. */
export interface AgentPageCommand {
  id: string;
  tool: string;
  session_id: string;
  client: { name: string; version: string };
  arguments: Record<string, unknown>;
  binding: string;
  requested_at: string;
  expires_at: string;
}
export interface AgentActivityJob {
  id: string;
  activity: {
    file: string;
    entries: number;
    last_seq: number | null;
    last_tool: string | null;
    last_outcome: string | null;
    last_error: string | null;
    last_ts: string | null;
    corrupt_lines: number;
    error?: string;
  };
  sessions: AgentActivitySession[];
  recent: AgentActivityEntry[];
  recent_truncated: boolean;
  corrupt_line_numbers: number[];
}

declare global {
  interface Window {
    App: AppShell;
    MldxfJobPrep: JobPrepTab;
    MldxfJobs: JobsTab;
    MldxfDesign: DesignTab;
    MldxfView3d?: View3dBundle;
    MldxfAgentPanel: AgentPanel;
    CamwiseAgentPanel: CamwiseAgentPanelLib;
  }
}

/**
 * The home's machine.json as the API returns it. The wire allows
 * post_processor null ("no post selected"); the lib Machine type
 * requires a string — do not narrow the wire to the lib here.
 */
export interface UiMachine extends Omit<Machine, "post_processor"> {
  post_processor: string | null;
}

/**
 * One entry in the home's clamps.json library, as the API returns
 * and accepts it. One wire/lib mismatch, deliberate:
 * - the wire allows method "vise"; the lib ClampMethod union
 *   omits it.
 * The rated hold-down field is `hold_force_n` on the wire and
 * in the lib ClampEntry type (v428clampbalancewarn aligned
 * the lib, which previously read only a `hold_down_force_n`
 * alias config never recorded).
 */
export interface UiClampEntry {
  id: string;
  method: "t_track_clamp" | "tape" | "glue" | "screw" | "pin" | "vise";
  type?: ClampContactType;
  count: number;
  footprint_mm: [number, number];
  keep_out_mm: number;
  t_track: boolean;
  hold_force_n?: number;
  lateral_capacity_n?: number | null;
  friction_mu?: number | null;
  notes?: string;
}

export interface UiClampsFile {
  version: number;
  clamps: UiClampEntry[];
}

/**
 * The home's preferences.json as the API returns it. This is the
 * full file (RunConfig-shaped plus the preferences-only keys
 * units / inventory_mode / material); the lib Preferences type is
 * the validated subset only. `only` is a list on the wire (the
 * lib RunConfig types it as a string for the --config file).
 */
export interface UiPreferences {
  units?: "mm";
  inventory_mode?: "advisory";
  clamp_margin_mm?: number;
  web_min_mm?: number;
  min_tool_mm?: number;
  max_drill_mm?: number;
  pin_diameter_mm?: number;
  pin_clearance_mm?: number;
  tol_mm?: number;
  orientation_tie_minutes?: number;
  two_sided?: boolean;
  material?: string | null;
  only?: string[] | null;
  stock_size_mm?: [number, number, number] | null;
  orientation_penalties?: Partial<OrientationPenalties>;
  toolplan?: Partial<ToolplanConfig>;
  post_method_overrides?: Record<string, string>;
  vcarve?: {
    gadget_mode?: "full" | "check" | "dxf" | "manifest";
    material_thickness_from_step?: boolean;
    post_processor?: string;
    z_zero?: ZZero;
  };
}

/** The feeds override as the wire carries it. The lib ToolFeeds
 * type requires all three fields, but the wire accepts a partial
 * dict (the form sends only the keys the user filled, and the
 * validator accepts it) and carries two more keys the lib type
 * omits (stepdown_mm, stepover_pct). */
export type UiToolFeeds = Partial<ToolFeeds> & {
  stepdown_mm?: number;
  stepover_pct?: number;
};
export type FieldKind =
  | "bool"
  | "select"
  | "numlist"
  | "int"
  | "num"
  | "nullable-num"
  | "text"
  | "nullable-text";

export interface FieldSpec {
  label: string;
  kind: FieldKind;
  get: () => any;
  set: (v: any) => void;
  hint?: string;
  options?: (string | string[])[];
  disabled?: boolean;
  desc?: string;
  wide?: boolean;
  sentinel?: string;
}
