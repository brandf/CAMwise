// The named-error union — defined once, here (V4_SCOPE.md §3.2).
//
// Today named errors are strings produced by Python (mldxf.py
// `fail(...)` / CliError) and re-typed by the server
// (server/server.ts `httpStatusForCliError`, `errorResponse`). V4
// defines them once in model/; the CLI's JSON envelope and the
// server's HTTP errors are two renderings of the same union.
//
// Every name below is verified against the code that produces it:
// mldxf.py `fail("...")` call sites, the server's error paths, and
// the V3 scope. `guides_unrestrained` is deliberately ABSENT —
// the V3.16 contact-balance rebuild deleted that refusal; an
// unproven placement warns with the numbers instead. `cancelled`
// is a run state (server RunStatus), not an error name, and is
// likewise absent.
//
// Exit codes (mldxf.py CliError): 1 for a user error, 2 for an
// internal error. HTTP statuses (server/server.ts): 500 for
// internal_error, 404 for not_found, 400 for everything else.

/** Every named error the library can produce. */
export type CamwiseErrorName =
  | "usage_error"
  | "internal_error"
  // config / home
  | "config_error"
  | "config_file_not_found"
  | "home_not_initialized"
  | "home_already_initialized"
  // jobs
  | "job_not_found"
  | "job_invalid"
  // STEP input
  | "step_file_not_found"
  | "step_unreadable"
  | "no_solids"
  // MCP confirmation ladder (V5.7 library tools, lib/app/libtools.ts)
  | "confirmation_required"
  | "tool_never_allowed"
  // Confirmation ladder UI+enforcement, undo (V5.11b,
  // lib/app/confirm_undo.ts): panel deny/timeout/forged
  // decision refuse the MCP call; endpoint/undo refusals are
  // rendered by the web server from the same union.
  | "confirmation_denied"
  | "confirmation_timeout"
  | "confirmation_forged"
  | "approval_not_found"
  | "approval_binding_mismatch"
  | "approval_already_decided"
  | "approval_expired"
  | "approval_tool_never_allowed"
  | "undo_not_found"
  | "undo_already_undone"
  | "undo_intervening_edit"
  // MCP sessions/auth/localhost (V5.10, lib/app/mcp.ts)
  | "mcp_session_required"
  | "mcp_session_unknown"
  | "mcp_session_already_initialized"
  | "mcp_bind_forbidden"
  // MCP activity log (V5.11a, lib/app/activity_log.ts):
  // surfaced by name in the readJob/setup summary when the
  // log carries corrupt lines; tolerated, never thrown.
  | "activity_log_corrupt"
  // Anchor model + threads (V5.4a, lib/app/anchor_threads.ts):
  // unknown anchor / orphaned anchor / corrupt thread lines /
  // thread state transitions refuse or surface by name.
  | "anchor_unknown"
  | "anchor_orphaned"
  | "threads_corrupt"
  | "thread_not_found"
  | "thread_already_resolved"
  | "thread_not_resolved"
  | "thread_body_required"
  // Highlight intents (V5.5, lib/app/highlight_intents.ts):
  // unknown intent / unknown or non-active highlight refuse
  // by name; corrupt lines surface named, never thrown.
  | "highlight_action_unknown"
  | "highlight_intent_unknown"
  | "highlight_not_found"
  | "highlight_not_active"
  | "highlights_corrupt"
  // Page navigation/automation tools (V5.6,
  // lib/app/page_tools.ts): unknown tab/control/action,
  // hostile value, control not rendered, unavailable action/
  // page, and the bound command rendezvous refusals.
  | "page_tab_unknown"
  | "page_control_unknown"
  | "page_control_not_rendered"
  | "page_action_unknown"
  | "page_action_unavailable"
  | "page_value_invalid"
  | "page_unavailable"
  | "page_state_invalid"
  | "page_command_not_found"
  | "page_binding_mismatch"
  | "page_command_already_answered"
  | "page_result_forged"
  // design programs (V5.2 brepjs verify loop, lib/design/)
  | "design_program_invalid"
  | "design_solid_invalid"
  | "design_kernel_conflict"
  // Clean first-run (v429brepfirstrun): brepjs is a
  // design-only dependency, loaded lazily — absent/stale
  // install refuses design entry points by this name with
  // the bun install / setup remedy, while non-design entry
  // points (init, MCP tools/list/readJob, plan) never load it.
  | "design_dependency_missing"
  // Design tab (V5.8a, lib/app/design_tab.ts): a source that
  // is neither a .brep.ts program nor a STEP refuses by name;
  // a corrupt stored selection surfaces named, never invented.
  | "design_source_unknown"
  | "design_selection_corrupt"
  // Agent design edit loop (V5.8b, lib/app/design_edit.ts):
  // a verified solid classify cannot cut, and a verified
  // candidate that cannot be committed — both refuse by
  // name with the last-good build preserved.
  | "design_not_cuttable"
  | "design_edit_unwritable"
  // Design -> Job Prep handoff (V5.9, lib/app/design_handoff.ts):
  // a verified design whose export/job cannot land (or whose
  // output dir is not a job dir), and a source that changed
  // mid-verify — both refuse by name with no partial job.
  | "design_handoff_unwritable"
  | "design_revision_changed"
  // v-carve inlay pair (v428inlaypair, VCb): hostile pair
  // parameters refuse by name at config/classify time —
  // never a guessed plug.
  | "inlay_pair_glue_gap_negative"
  | "inlay_pair_start_depth_negative"
  | "inlay_pair_plug_stock_invalid"
  | "inlay_pair_start_depth_too_deep"
  | "inlay_pair_start_depth_too_shallow"
  | "inlay_pair_plug_stock_too_thin"
  | "inlay_pair_glue_gap_too_large"
  | "inlay_pair_outline_unsupported"
  // v-carve inlay plug split (v428inlayplugjob, VCc): the
  // pair split into female + plug jobs refuses by name
  // before any swap — no partial plug job, never an
  // unsplit pair cut into the female stock.
  | "inlay_plug_job_missing_female"
  | "inlay_plug_job_missing_male"
  | "inlay_plug_job_multipart_unsupported"
  | "inlay_plug_job_unsupported_shape"
  | "inlay_plug_job_unwritable"
  | "inlay_plug_job_rerun_unsupported"
  // Multi-part inlay split (v428inlaymultipart, VCd): the
  // nested plug pack cannot fit the given material.
  | "inlay_plug_job_plug_oversize"
  // Plug profile cut (v428plugprofilecut): the profile
  // kerf around a plug outline cannot fit the plug
  // stock/sheet (or would gouge a neighbouring plug).
  | "inlay_plug_job_plug_profile_oversize"
  // planning
  | "fit_error"
  | "plan_failed"
  // workholding
  | "t_track_placeholder"
  | "clamp_no_slot"
  | "guides_failed"
  // sim verify: tool cylinder overlaps a placed clamp box
  // (v428clampcollision, COa)
  | "clamp_collision"
  // sim verify: holder/shank cylinder overlaps a clamp box
  // or the stock top (v428holdercollision, COb)
  | "holder_collision"
  // guides (mldxf_guides.py — verified against its GuidesError
  // names; V4.8 ports the module whole)
  | "guides_margin_too_small"
  | "guides_no_material"
  | "guides_no_clamps"
  | "guides_sheet_exceeds_bed"
  | "guides_multi_sheet_unassigned"
  | "guides_no_dxf"
  | "guides_inputs_missing"
  // guides placement vs flown toolpaths (v428clampplacement):
  // every loop-clear candidate overlaps a tool cylinder, so no
  // clamp can be placed without sitting in the toolpath
  | "guides_clamp_toolpath_collision"
  // guides placement vs holder cylinder (v428holderguides):
  // no loop-clear candidate clears the holder cylinder (the
  // holder is the binding constraint), so no clamp can be
  // placed without sitting inside it
  | "guides_clamp_holder_collision"
  // guides placement on an inlay plug blank
  // (v428plugclampguide): no slot position places a clamp
  // outside every plug outline clear of the profile kerf
  // (tool + holder cylinders) — guides refuse rather than
  // place a clamp on the plug or in its kerf, or offer
  // place-by-hand over the released plug
  | "guides_plug_clamp_collision"
  // guides placement vs filled cut areas
  // (v428clampbenchhome): every loop-clear candidate sits
  // inside a pocket/facing/bottom-pocket flown area, so
  // no clamp can be placed without sitting in the cut
  | "guides_clamp_cut_area_collision"
  // guides clamp balance (v428loopkeepout single-clamp,
  // v428clampbalancewarn rated): only one clamp position
  // clears every keep-out on a sheet that calls for >= 2
  // (a single contact can never balance a moment), or
  // >= 2 clamps place but the rated balance is
  // INSUFFICIENT (known capacity short, no unknown could
  // cover it; pin/edge-push provide no hold-down) —
  // guides refuse with the binding constraint decomposed
  // rather than emit a verified-clear but under-clamped
  // plan
  | "guides_clamp_balance_insufficient"
  // tool crib (v428toolcrib): malformed home crib, and a
  // config override naming a tool in no crib
  | "tool_crib_invalid"
  | "tool_crib_unknown_tool"
  // feeds/speeds by material (v428feedsspeeds): unknown
  // material class, and a chipload explicitly removed for
  // the chosen class — refused by name, never invented
  | "feeds_speeds_unknown_material"
  | "feeds_speeds_missing_chipload"
  // side-B toolpaths (v428sidebtoolpaths, F2c): a bottom
  // feature colliding with the flip datum, a through
  // feature censused as bottom work, or a two-sided job
  // whose plan predates side-B synthesis
  | "side_b_feature_collides_dowel"
  | "side_b_feature_collides_fence"
  | "side_b_through_feature"
  | "side_b_plan_missing"
  // side-B sim+verify (v428sidebsimverify, F2d): the
  // cross-flip stock simulation's named failures — a datum
  // that does not mirror onto itself, a bottom feature
  // deeper than the stock, through work double-cut on
  // side B, and residual gouge / leftover vs the solid
  | "side_b_misregistered"
  | "side_b_pocket_deeper_than_stock"
  | "side_b_double_cut"
  | "side_b_gouge"
  | "side_b_leftover"
  // non-rectangular bottom pocket (v428sidebnonrect, F2e):
  // a flown side-B pocket whose census outline is missing
  // or degenerate — never bbox-cut, never verified
  | "side_b_outline_degenerate"
  // toolpaths / rerun
  | "tool_invalid"
  | "toolpaths_unavailable"
  | "rerun_toolpaths_mismatch"
  | "rerun_source_missing"
  | "rerun_inputs_missing"
  | "rerun_inputs_changed"
  | "rerun_guides_unreplayable"
  | "rerun_config_override"
  // G-code / sim
  | "gcode_unverified"
  | "post_limit_exceeded"
  | "sim_mismatch"
  | "sim_unavailable"
  // environment / server
  | "bun_missing"
  | "bun_not_found"
  | "server_failed"
  | "server_not_built"
  | "not_found";

/** A library failure: the machine-readable name, a human message,
 * and the CLI exit code (1 user error, 2 internal error). */
export class CamwiseError extends Error {
  readonly errorName: CamwiseErrorName;
  readonly exitCode: 1 | 2;

  constructor(errorName: CamwiseErrorName, message: string, exitCode?: 1 | 2) {
    super(message);
    this.name = "CamwiseError";
    this.errorName = errorName;
    this.exitCode = exitCode ?? (errorName === "internal_error" ? 2 : 1);
  }
}

/** The CLI JSON envelope (mldxf.py): success carries `ok: true`
 * plus the command's fields; failure is exactly one object. */
export type CliEnvelope<T extends Record<string, unknown>> =
  | ({ ok: true } & T)
  | { ok: false; error: CamwiseErrorName; message: string };

/** Render a library failure as the CLI JSON envelope. */
export function toCliEnvelope(error: CamwiseError): {
  ok: false;
  error: CamwiseErrorName;
  message: string;
} {
  return { ok: false, error: error.errorName, message: error.message };
}

/** The HTTP status for a named error (server/server.ts). */
export function httpStatusFor(errorName: CamwiseErrorName): number {
  if (errorName === "internal_error") return 500;
  if (errorName === "not_found") return 404;
  return 400;
}

/** The server's error body: the same shape as the CLI envelope's
 * failure case. */
export type HttpErrorBody = { ok: false; error: CamwiseErrorName; message: string };

/** Render a library failure as an HTTP error (status + body). */
export function toHttpError(error: CamwiseError): { status: number; body: HttpErrorBody } {
  return { status: httpStatusFor(error.errorName), body: toCliEnvelope(error) };
}

/** Normalize an unknown thrown value to a CamwiseError. A
 * CamwiseError passes through unchanged; anything else is an
 * internal error carrying the original message. Layer boundaries
 * that know the context map to a more specific name first (e.g.
 * pipeline's classify maps a kernel import failure to
 * step_unreadable) and only then fall through to this. */
export function camwiseFromUnknown(error: unknown): CamwiseError {
  if (error instanceof CamwiseError) return error;
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return new CamwiseError("internal_error", message, 2);
}

/** Library-level cancellation (V4.10 slice C): a run's
 * AbortSignal, checked at the stage boundaries and inside the
 * long loops (classify per part, orient per orientation,
 * toolpaths per plan layer, sim per 1024 moves and per seek
 * chunk). A no-op when the signal is absent (the CLI never
 * cancels) and when it is not aborted — so an uncancelled run
 * is byte-identical to one with no signal at all. `cancelled`
 * is deliberately NOT a CamwiseErrorName (see the union's note
 * — it is a run state): the abort throws the signal's own
 * AbortError, and the server's run completion maps an aborted
 * run to interrupted. */
export function throwIfCancelled(signal?: AbortSignal | null): void {
  signal?.throwIfAborted();
}

/** Yield to the event loop (V4.10 slice C): one macrotask
 * turn, so a pending cancel HTTP request (or any other
 * event-loop work) can run and set the run's abort flag
 * mid-classification. Without this the long loops are one
 * synchronous stretch — the cancel handler never runs, the
 * flag is never set, and throwIfCancelled never fires until
 * the whole plan finishes (the fresh-Kookabus cancel POST
 * timed out at 60s that way). setImmediate, not a timer:
 * the yield is one turn, ~0ms of delay. Values are
 * untouched — this changes timing only, never results. */
export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
