#!/usr/bin/env bun
// execution/validate_job.ts — re-homed from ts/validate_job.ts in V4.10, no logic change.
// This copy carries the B16 bottom-alignment rule + per-part facing (stockTopMm is the BOARD top). The generator provenance string "ts/toolpaths.ts" is intentionally unchanged (byte-identical job output).
/**
 * validate_job.ts — the executable form of docs-v3/job_model_v3.md.
 *
 * Validates a job dir's job.json against the v3 schema: version
 * invariants (toolpaths present <=> job_version 3), the toolpaths
 * section shape (operations, moves with first-class arcs, tabs,
 * skipped-loop aggregate, recomputed stats, recomputed motion
 * time when recorded (V3.14)), the Z model, the
 * `sim` section shape (V3.4 — stock, pitch, coarse flag, checkpoint
 * index), and the `gcode` section shape (V3.6 — one entry per post
 * run: post_id, file, sha256, verified, generated_at).
 *
 * Structural + cross-field checks only — it is NOT a geometry
 * checker. Geometry (offsets vs outlines, rapid clearance in
 * practice, no-straight-plunge) belongs to the independent checker
 * (~/workspace/v31-spike/check_toolpaths.py) and the sim (V3.4).
 *
 * Usage:
 *   bun ts/validate_job.ts <job-dir> [--json]
 *   bun ts/validate_job.ts --file <job.json> [--json]
 *   camwise validate-job <job-dir> [--json]   (CLI shell over this)
 *
 * Output contract (mirrors the CLI's): exactly one JSON object on
 * stdout, progress on stderr, exit 0/1/2 with named errors.
 *   ok:   {"ok": true, "job_version": 3, "checks": [...]}
 *   fail: {"ok": false, "error": "<named>", "message": "...",
 *          "checks": [...]} — checks lists every check run, each
 *          {name, ok, detail?}, so a failure names all failures,
 *          not just the first.
 */

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { summarizeToolpathsMotion } from "./moves.ts";
import type { ToolpathsIn } from "./moves.ts";
import { stockTopMm as sharedStockTopMm } from "./stock_top.ts";
import { validateFlipProbeConfig, validateStockProbeConfig } from "../model/index.ts";

const OPERATIONS = ["drill", "bore", "pocket", "facing", "profile", "finish", "vcarve", "chamfer", "countersink", "roundover", "engraving", "thread_milling", "keyhole", "tslot", "dovetail", "fluting", "ogee", "cove", "bead", "thumbnail", "astragal", "ovolo", "scotia", "cavetto", "tonguegroove", "fingerjoint", "halflap", "bridle", "dado", "mortise", "tenon", "biscuit", "pocketscrew", "hingecup", "camlock", "shelfpin", "ventslot", "orringgroove", "kerfbend", "penciltrace", "waterline", "flowline", "commonline", "foldvgroove", "rabbet", "spotdrill", "reamerfinish", "rigidtapping" ] as const;
// The generator's skip vocabulary (lib/execution/toolpaths.ts):
// the validator must accept every reason the generator can emit,
// or a job that hits one fails validation. "orphan_island",
// "island_too_small" and "zero_depth" predate the port (the B1-era
// list already rejected them — a latent gap in main too); B17 adds
// "island_clip_unresolved" and "finish_clipped_by_island"; V4.16
// adds "vcarve_needs_clearing" (a wide V-carve region whose inward
// offset pinched off — the flat has no boundary pass to trace).
// V4.24 slice 12 (g) adds "ledge_clip_unresolved" (a filled-loop
// run that clips to nothing at a filled notch, even after the
// 0.25 mm re-clip — the V3 clippedRuns port).
const SKIP_REASONS = ["flip_refused", "tool_too_large", "offset_failed", "open_loop", "orphan_island", "island_too_small", "zero_depth", "island_clip_unresolved", "ledge_clip_unresolved", "finish_clipped_by_island", "vcarve_needs_clearing", "contour_offset_vanished", "island_contour_vanished", "rest_contour_covered"] as const;
const MOVE_TYPES = ["rapid", "feed", "arc"] as const;
const EXPECTED_GENERATOR = "ts/toolpaths.ts";
const EXPECTED_TOOLPATHS_VERSION = 1;

type Check = { name: string; ok: boolean; detail?: string };

class NamedError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Canonical JSON: sorted keys, so two objects compare equal
 * regardless of key order (job.json itself is written sorted). */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isObj(v))
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function approx(a: number, b: number, eps = 0.001): boolean {
  return Math.abs(a - b) <= eps;
}

/** The job's parts with their z_top: multi-part jobs carry
 * parts[].z_top; single-part jobs carry parts: null + top-level
 * z_top (the generator normalises that to one implicit part). */
function partZTops(job: Record<string, unknown>): Map<string, number> | number {
  const parts = job.parts;
  if (Array.isArray(parts)) {
    const m = new Map<string, number>();
    for (const p of parts) {
      if (isObj(p) && typeof p.name === "string" && isFiniteNumber(p.z_top))
        m.set(p.name, p.z_top);
    }
    return m;
  }
  if (isFiniteNumber(job.z_top)) return job.z_top;
  return new Map<string, number>();
}

/** The stock top in job coords (B16, bottom-aligned Z): the board
 * thickness — the given material's thickness, else the tallest CUT
 * part's z_top. The stock top is the BOARD top, not the part top
 * (parts are bottom-aligned; stock thicker than a part is faced
 * off by that part's FACING layer). The rule lives in
 * lib/execution/stock_top.ts (B7: an uncuttable part never sets the
 * board, and the suggested material never sets it either).
 * Returns null when no part height can be determined. */
function stockTopMm(job: Record<string, unknown>): number | null {
  return sharedStockTopMm(job);
}

/** Owning part's top in job coords for a layer name: "P01_P01__POCKET_D1.50"
 * belongs to part "P01_P01"; a layer with no "__" belongs to the
 * single implicit part (top-level z_top). Under the bottom-aligned
 * Z model (B16) a part's top is its own z_top — the stock top
 * enters only for a facing layer, whose cut top IS the stock top
 * (handled in the Z check). Returns null when it cannot be
 * determined (the caller records a check failure). */
function zTopForLayer(layer: string, job: Record<string, unknown>): number | null {
  const zTops = partZTops(job);
  if (typeof zTops === "number") return zTops;
  const idx = layer.indexOf("__");
  if (idx < 0) return null;
  const z = zTops.get(layer.slice(0, idx));
  return z === undefined ? null : z;
}

function validateToolpaths(
  job: Record<string, unknown>,
  checks: Check[],
): void {
  const tp = job.toolpaths;
  const fail = (name: string, detail: string) => {
    checks.push({ name, ok: false, detail });
  };
  const pass = (name: string) => checks.push({ name, ok: true });

  if (!isObj(tp)) {
    fail("toolpaths.shape", "toolpaths is present but is not an object");
    return;
  }
  if (tp.version !== EXPECTED_TOOLPATHS_VERSION)
    fail("toolpaths.version", `version is ${JSON.stringify(tp.version)}, expected 1`);
  else pass("toolpaths.version");
  if (tp.generator !== EXPECTED_GENERATOR)
    fail("toolpaths.generator", `generator is ${JSON.stringify(tp.generator)}, expected ${JSON.stringify(EXPECTED_GENERATOR)}`);
  else pass("toolpaths.generator");

  const toolPlan = isObj(job.tool_plan) ? job.tool_plan : {};
  const chosen = toolPlan.chosen;
  if (typeof chosen === "string") {
    if (tp.plan !== chosen)
      fail("toolpaths.plan", `plan is ${JSON.stringify(tp.plan)} but tool_plan.chosen is ${JSON.stringify(chosen)}`);
    else pass("toolpaths.plan");
  } else {
    checks.push({ name: "toolpaths.plan", ok: true, detail: "job names no chosen plan; plan not cross-checked" });
  }

  // clearance = stockTop + 5.0 (B16, bottom-aligned Z)
  const stockTop = stockTopMm(job);
  if (!isFiniteNumber(tp.clearance_z_mm) || stockTop === null) {
    fail("toolpaths.clearance", `clearance_z_mm is ${JSON.stringify(tp.clearance_z_mm)} and the stock top is ${stockTop === null ? "unknown" : stockTop}`);
  } else if (!approx(tp.clearance_z_mm, stockTop + 5.0)) {
    fail("toolpaths.clearance", `clearance_z_mm is ${tp.clearance_z_mm} but the stock top + 5.0 is ${stockTop + 5.0}`);
  } else pass("toolpaths.clearance");
  const clearance = isFiniteNumber(tp.clearance_z_mm) ? tp.clearance_z_mm : Infinity;

  if (!Array.isArray(tp.cut_order) || !Array.isArray(job.cut_order) ||
      JSON.stringify(tp.cut_order) !== JSON.stringify(job.cut_order))
    fail("toolpaths.cut_order", `toolpaths cut_order ${JSON.stringify(tp.cut_order)} does not equal the job's cut_order ${JSON.stringify(job.cut_order)}`);
  else pass("toolpaths.cut_order");

  if (typeof tp.z_model !== "string" || !tp.z_model.includes("Z=0 at bottom of stock"))
    fail("toolpaths.z_model", `z_model is ${JSON.stringify(tp.z_model)}, expected the recorded Z convention`);
  else pass("toolpaths.z_model");

  const layerNames = new Set<string>();
  const layerSides = new Map<string, string>();
  const layerDepths = new Map<string, number>();
  const layerStarts = new Map<string, number>();
  if (Array.isArray(job.layers)) {
    for (const l of job.layers) {
      if (isObj(l) && typeof l.layer === "string") {
        layerNames.add(l.layer);
        if (typeof l.side === "string") layerSides.set(l.layer, l.side);
        // Plausible depth only (the estimator's cap, toolplan
        // plausibleDepth: finite 0..1000; bench max 30). An
        // absent/implausible depth stays out of the map and the
        // z_bottom check fails closed below instead of skipping
        // (v426nontoolplanconsumers: absent/NaN depth validated
        // any z_bottom, depth 1e9 widened the vcarve range to
        // z_bottom -50).
        if (isObj(l.est) && isFiniteNumber(l.est.depth_mm) &&
            l.est.depth_mm >= 0 && l.est.depth_mm <= 1000)
          layerDepths.set(l.layer, l.est.depth_mm);
        // The record's start_depth, same plausibility cap
        // (v426layerzexact): the generator flies the record,
        // so the Z model reads it instead of the layer
        // name's 2 dp _START<n> suffix — a legit start of
        // 5.001 (name START5.00) failed the approx check on
        // a correctly generated entry. Absent/implausible
        // stays out of the map and the name parse below
        // stands (old/hand jobs).
        if (isFiniteNumber(l.start_depth) &&
            l.start_depth >= 0 && l.start_depth <= 1000)
          layerStarts.set(l.layer, l.start_depth);
      }
      else if (typeof l === "string") layerNames.add(l);
    }
  }
  const layerDepth = (layer: string): number | null =>
    layerDepths.get(layer) ?? null;
  const planTools = new Set<string>();
  // V4.17: a rough whose finish is a bull-nose stops floor_stock
  // above the floor (the fillet zone belongs to the finish), so
  // its z_bottom_mm is the floor + the stock, not the floor.
  // Keyed by layer|kind — the rough entry and its plan layer
  // share both.
  const planFloorStock = new Map<string, number>();
  if (Array.isArray(toolPlan.plans)) {
    for (const p of toolPlan.plans) {
      if (isObj(p) && p.id === chosen && Array.isArray(p.layers)) {
        for (const l of p.layers) {
          if (isObj(l) && typeof l.layer === "string" && typeof l.kind === "string"
            && isFiniteNumber(l.floor_stock_mm) && l.floor_stock_mm > 0) {
            // Per-boundary stock (v428islandbasefillet):
            // a finish entry's bottom is its lowest
            // contour (min tangent; 0 = sharp boundary
            // finishes to the floor), a rough stops at
            // the scalar max.
            const stock = l.kind === "finish" &&
                isFiniteNumber(l.floor_stock_outer_mm) &&
                isFiniteNumber(l.floor_stock_island_mm)
              ? Math.min(l.floor_stock_outer_mm, l.floor_stock_island_mm)
              : l.floor_stock_mm;
            planFloorStock.set(`${l.layer}|${l.kind}`, stock);
          }
        }
      }
    }
  }

  if (!Array.isArray(tp.operations)) {
    fail("toolpaths.operations", "operations is not an array");
    return;
  }
  // Emission order: the generator emits the chosen plan's layers in
  // plan order — the planner's dependency-aware machining order
  // (V3.14 follow-up, item 1), so a bore follows the pocket it
  // opens on and a START pocket follows the pocket above it. The
  // check is that the operations' layer sequence, with consecutive
  // duplicates collapsed (one layer emits several entries), is a
  // subsequence of the chosen plan's layer sequence, and that every
  // plan layer with no operations recorded a skip (a layer whose
  // loops were all skipped emits no moves, but never silently).
  // The old check (operations grouped by cut_order) is gone: plan
  // order interleaves drills and pockets by design.
  const planLayers: string[] = [];
  if (Array.isArray(toolPlan.plans)) {
    for (const p of toolPlan.plans) {
      if (isObj(p) && p.id === chosen && Array.isArray(p.layers)) {
        for (const l of p.layers)
          if (isObj(l) && typeof l.layer === "string") planLayers.push(l.layer);
      }
    }
  }
  const seenLayers: string[] = [];
  for (const op of tp.operations) {
    const l = isObj(op) ? op.layer : undefined;
    if (typeof l === "string" && seenLayers[seenLayers.length - 1] !== l) seenLayers.push(l);
  }
  let pi = 0, orderOk = true;
  for (const l of seenLayers) {
    const at = planLayers.indexOf(l, pi);
    if (at < 0) { orderOk = false; break; }
    pi = at + 1;
  }
  if (!orderOk) {
    fail("toolpaths.order", `operations' layer sequence ${JSON.stringify(seenLayers)} is not in the chosen plan's order ${JSON.stringify(planLayers)}`);
  } else if (planLayers.length > 0) {
    const skippedLayers = new Set<string>();
    if (Array.isArray(tp.skipped))
      for (const s of tp.skipped)
        if (isObj(s) && typeof s.layer === "string") skippedLayers.add(s.layer);
    const missing = planLayers.filter((l) => !seenLayers.includes(l) && !skippedLayers.has(l));
    if (missing.length)
      fail("toolpaths.order", `plan layers with no operations and no recorded skip: ${missing.join(", ")}`);
    else pass("toolpaths.order");
  } else {
    checks.push({ name: "toolpaths.order", ok: true, detail: "job names no chosen plan; order not cross-checked" });
  }

  // B3 (V4.25 corpus-b3): the chosen plan's skipped layers —
  // pockets no standard tool admits, left uncut by design. The
  // record must be self-consistent: every skipped layer names a
  // job layer, is a pocket, carries a non-empty reason and detail
  // plus the numeric fields, and is NOT in the plan's layers (a
  // planned layer cannot be skipped). Absent skipped means no
  // skips (pre-B3 plans) — passes. This is a shape check only:
  // the admission itself (no tool fits) is the planner's job.
  {
    const planSkipped: unknown[] = [];
    if (Array.isArray(toolPlan.plans)) {
      for (const p of toolPlan.plans) {
        if (isObj(p) && p.id === chosen && Array.isArray(p.skipped)) {
          for (const s of p.skipped) planSkipped.push(s);
        }
      }
    }
    if (planSkipped.length === 0) {
      checks.push({ name: "toolplan.skipped", ok: true, detail: "chosen plan skips no layers" });
    } else {
      const planned = new Set(planLayers);
      const problems: string[] = [];
      for (const s of planSkipped) {
        if (!isObj(s)) { problems.push("a skipped entry is not an object"); continue; }
        const sl = s.layer;
        if (typeof sl !== "string" || sl === "") { problems.push("a skipped entry names no layer"); continue; }
        if (s.operation !== "pocket") problems.push(`${sl}: operation is ${JSON.stringify(s.operation)}, expected "pocket"`);
        if (typeof s.reason !== "string" || s.reason === "") problems.push(`${sl}: reason is empty`);
        if (typeof s.detail !== "string" || s.detail === "") problems.push(`${sl}: detail is empty`);
        if (!isFiniteNumber(s.min_width_mm)) problems.push(`${sl}: min_width_mm is not a finite number`);
        if (!isFiniteNumber(s.required_overcut_mm_per_side)) problems.push(`${sl}: required_overcut_mm_per_side is not a finite number`);
        if (!isFiniteNumber(s.overcut_limit_mm_per_side)) problems.push(`${sl}: overcut_limit_mm_per_side is not a finite number`);
        if (typeof s.closest_tool_id !== "string" || s.closest_tool_id === "") problems.push(`${sl}: closest_tool_id is empty`);
        if (!layerNames.has(sl)) problems.push(`${sl}: names no layer in the job`);
        if (planned.has(sl)) problems.push(`${sl}: is in the chosen plan's layers and skipped at once`);
      }
      if (problems.length) fail("toolplan.skipped", problems.join("; "));
      else {
        const names = planSkipped.map((s) => (isObj(s) ? String(s.layer) : "?")).join(", ");
        checks.push({ name: "toolplan.skipped", ok: true, detail: `${planSkipped.length} layer(s) skipped, no tool fits: ${names}` });
      }
    }
  }

  let nMoves = 0, nRapid = 0, nFeed = 0, nArc = 0;
  const aggSkipped: unknown[] = [];
  let opBad = false;
  tp.operations.forEach((entry: unknown, ei: number) => {
    const where = `operations[${ei}]`;
    if (!isObj(entry)) { fail(`${where}.shape`, "operation entry is not an object"); opBad = true; return; }
    // A fully-skipped layer record: the generator produced no
    // contour for any loop of the layer and recorded why in
    // `skipped` (V4.14: kookabus P03's through-cut — every loop's
    // inward offset pinched — is recorded as one empty entry so
    // the 1:1 plan-layer mapping stays auditable). It has no
    // moves, no tab positions, and no stepdown level to name, so
    // the three shape rules that assume a cutting entry are
    // waived for it; every other rule (operation, layer, tool,
    // feeds, z span, skip shape) still applies.
    const fullySkipped = Array.isArray(entry.moves) && entry.moves.length === 0 &&
      Array.isArray(entry.skipped) && entry.skipped.length > 0;
    if (typeof entry.operation !== "string" || !(OPERATIONS as readonly string[]).includes(entry.operation)) {
      fail(`${where}.operation`, `operation is ${JSON.stringify(entry.operation)}, expected one of ${OPERATIONS.join("|")}`); opBad = true;
    }
    if (entry.side !== undefined && entry.side !== "A" && entry.side !== "B") {
      fail(`${where}.side`, `side is ${JSON.stringify(entry.side)}, expected "A"|"B" or absent`); opBad = true;
    }
    if (typeof entry.layer !== "string" || (layerNames.size > 0 && !layerNames.has(entry.layer))) {
      fail(`${where}.layer`, `layer is ${JSON.stringify(entry.layer)} — not a layer in this job`); opBad = true;
    }
    if (typeof entry.tool_id !== "string" || (planTools.size > 0 && !planTools.has(entry.tool_id))) {
      fail(`${where}.tool_id`, `tool_id is ${JSON.stringify(entry.tool_id)} — not a tool in the chosen plan`); opBad = true;
    }
    for (const f of ["feed_mm_s", "plunge_mm_s", "spindle_rpm"]) {
      if (!isFiniteNumber(entry[f])) { fail(`${where}.${f}`, `${f} is ${JSON.stringify(entry[f])}, expected a finite number`); opBad = true; }
    }
    const passObj = entry.pass;
    if (!isObj(passObj) || (passObj.kind !== "rough" && passObj.kind !== "finish")) {
      fail(`${where}.pass`, `pass is ${JSON.stringify(passObj)}, expected {kind: "rough"|"finish", stepdown_index: int|null}`); opBad = true;
    } else {
      const isDrillBore = entry.operation === "drill" || entry.operation === "bore" || entry.operation === "spotdrill" || entry.operation === "reamerfinish" || entry.operation === "rigidtapping";
      const stepNull = passObj.stepdown_index === null;
      if (passObj.kind === "finish" && !stepNull) { fail(`${where}.pass`, `finish pass has stepdown_index ${JSON.stringify(passObj.stepdown_index)}, expected null`); opBad = true; }
      if (isDrillBore && !stepNull) { fail(`${where}.pass`, `drill/bore entry has stepdown_index ${JSON.stringify(passObj.stepdown_index)}, expected null`); opBad = true; }
      if (passObj.kind === "rough" && !isDrillBore && !Number.isInteger(passObj.stepdown_index) && !fullySkipped) {
        fail(`${where}.pass`, `rough pocket/profile entry has stepdown_index ${JSON.stringify(passObj.stepdown_index)}, expected an integer`); opBad = true;
      }
    }
    if (isObj(passObj) && passObj.kind === "finish" && entry.z_mm !== null) {
      fail(`${where}.z_mm`, `finish span has z_mm ${JSON.stringify(entry.z_mm)}, expected null`); opBad = true;
    }
    if (!isFiniteNumber(entry.z_top_mm) || !isFiniteNumber(entry.z_bottom_mm)) {
      fail(`${where}.z`, `z_top_mm/z_bottom_mm are ${JSON.stringify(entry.z_top_mm)}/${JSON.stringify(entry.z_bottom_mm)}, expected finite numbers`); opBad = true;
    } else {
      if (entry.z_bottom_mm > entry.z_top_mm + 0.001) { fail(`${where}.z`, `z_bottom_mm ${entry.z_bottom_mm} is above z_top_mm ${entry.z_top_mm}`); opBad = true; }
      // Z model (docs-v3/job_model_v3.md §3, B16 bottom-aligned):
      // pocket/profile cut from z_top_mm = part top (own z_top)
      // − start_depth down to z_bottom_mm = z_top_mm − cut_depth
      // (est.depth_mm); drill/bore peck/helix from the part top,
      // so z_top_mm is the part top and z_bottom_mm = part top
      // − start_depth − cut_depth, with z_mm the hole bottom;
      // a facing layer cuts from the STOCK top down to the part
      // top, so z_top_mm is stockTop and z_bottom_mm is the
      // part top. A vcarve entry cuts one centerline run or
      // one flat pass, so z_bottom_mm is the run's own max depth
      // — a range [z_top_mm − cut_depth, z_top_mm], not a point.
      // start_depth is the layer record's start_depth
      // (v426layerzexact; the name's _START<n> suffix is
      // 2 dp display, parsed only when the record carries
      // no plausible start, 0 when absent either way);
      // cut_depth is the layer's est.depth_mm.
      if (typeof entry.layer === "string") {
        const partZ = zTopForLayer(entry.layer, job);
        const estDepth = layerDepth(entry.layer);
        const startM = entry.layer.match(/_START([0-9]+(?:\.[0-9]+)?)/);
        const start = layerStarts.get(entry.layer) ??
          (startM ? Number(startM[1]) : 0);
        const isDrillBore = entry.operation === "drill" || entry.operation === "bore";
        const isFacing = entry.operation === "facing";
        const isVcarve = entry.operation === "vcarve";
        // Side-B synthetic layers (v428sidebtoolpaths) cut
        // from the flipped stock top (sheet thickness), as
        // do registration holes and the deferred profile:
        // its flipped band is [thickness-part_top,
        // thickness], never side-A Z on a short part
        // (v428kookabussidebgouge).
        const isSideBLayer = layerSides.get(entry.layer) === "bottom";
        const isBProfile = entry.side === "B" && entry.operation === "profile";
        const isRegistration = entry.layer.startsWith("FLIP_REGISTRATION");
        if (partZ !== null || isSideBLayer || isRegistration) {
          // A facing layer's cut top is the stock top, not the
          // part top (B16) — the facing clears the stock above
          // the part before any other cut of that part runs. When
          // the stock top cannot be determined there is no facing
          // expectation to check (topBase null skips the block).
          const topBase = isFacing || isSideBLayer || isRegistration || isBProfile ? stockTopMm(job) : partZ;
          if (topBase !== null) {
            const expTop = isFacing ? topBase : isDrillBore ? topBase : topBase - start;
            if (!approx(entry.z_top_mm, expTop))
              { fail(`${where}.z_top`, `z_top_mm is ${entry.z_top_mm} but the model gives ${expTop} (${isFacing ? `stock top ${topBase}` : isDrillBore ? `part top ${topBase}` : `part top ${topBase} − start_depth ${start}`})`); opBad = true; }
            if (estDepth === null && !isFacing) {
              // Fail closed: without a plausible est.depth_mm the
              // cut floor cannot be verified, so no z_bottom
              // validates. Facing is exempt — its floor is the
              // part top, checked below without the depth.
              fail(`${where}.z_bottom`, `z_bottom_mm is ${entry.z_bottom_mm} but layer ${entry.layer} carries no plausible est.depth_mm (finite 0..1000 expected), so the cut floor cannot be verified`);
              opBad = true;
            } else {
              if (isVcarve && estDepth !== null) {
                // A V-carve entry cuts one centerline run or one flat
                // pass: its bottom is the run's own max depth (z_top
                // minus the depth at the deepest point of that run),
                // which varies per entry — the layer's est.depth_mm
                // is the deepest any run goes (the layer's max
                // depth), so the bottom is a RANGE, not a point:
                // [z_top − estDepth, z_top]. A fully-skipped entry
                // sits at z_top (nothing cut) and satisfies the
                // range trivially. The exact-point rule below would
                // demand every run reach the layer floor, which no
                // V-carve run does except a flat pass.
                const lo = expTop - estDepth;
                // A depth deeper than the part puts the range
                // floor below the stock bottom (Z=0): the
                // descriptor is inconsistent even when the entry
                // bottom sits inside the widened range.
                if (lo < -0.001) {
                  fail(`${where}.z_bottom`, `est.depth_mm ${estDepth} puts the vcarve floor at ${lo}, below the stock bottom (z_top_mm ${expTop} − est.depth_mm ${estDepth})`);
                  opBad = true;
                } else if (entry.z_bottom_mm < lo - 0.001 || entry.z_bottom_mm > expTop + 0.001) {
                  fail(`${where}.z_bottom`, `z_bottom_mm is ${entry.z_bottom_mm} but the vcarve range is [${lo}, ${expTop}] (z_top_mm ${expTop} − est.depth_mm ${estDepth} to z_top_mm)`);
                  opBad = true;
                }
              } else {
                // Drill/bore start at the part top: the bottom is
                // part top − start_depth − cut_depth. Pocket/profile
                // already carry the start in z_top_mm, so the bottom
                // is z_top_mm − cut_depth. Facing starts at the stock
                // top and cuts down TO the part top (buildFacing's
                // z_bottom_mm = part.top_z): the bottom is the part
                // top, NOT stockTop − est.depth_mm — est.depth is a
                // plan-time estimate that stales when the stock-top
                // rule changes (B7: a pre-B7 job's recorded facing
                // depth no longer equals stock − part), and keying
                // the check on it blocked rebuilt pre-B7 jobs at
                // publish. On a fresh job the two agree. A rough
                // with floor stock (V4.17 bull-nose) stops that much
                // above the floor — the finish owns the fillet zone.
                const floorStock = isObj(passObj) && typeof passObj.kind === "string" && typeof entry.layer === "string"
                  ? (planFloorStock.get(`${entry.layer}|${passObj.kind}`) ?? 0)
                  : 0;
                const floorZ = isFacing ? (partZ ?? topBase) : (isDrillBore ? topBase - start : expTop) - (estDepth ?? 0);
                // A rough entry whose level sits below the stock is
                // the floor level (inner rings only, V4.17) — it
                // reaches the floor; a level at/above the stock
                // stops there (the wall ring never descends below
                // the fillet zone). Without floor stock both are
                // the floor, so the rule is unchanged.
                // Finish floor ring (v428pocketfloorfillet
                // ball route): a finish entry whose bottom
                // is the floor itself is the floor ring; the
                // wall finish stops at floor + stock.
                const reachesFloor = (isFiniteNumber(entry.z_mm) && entry.z_mm < floorZ + floorStock - 0.001) ||
                  (isObj(passObj) && passObj.kind === "finish" && isFiniteNumber(entry.z_bottom_mm) &&
                    Math.abs(entry.z_bottom_mm - floorZ) <= 0.001);
                const expBot = floorZ + (reachesFloor ? 0 : floorStock);
                // Same stock-bottom bound as the vcarve range: a
                // depth deeper than the part is inconsistent even
                // when z_bottom matches the below-bed expectation.
                if (floorZ < -0.001 && !isFacing)
                  { fail(`${where}.z_bottom`, `est.depth_mm ${estDepth} puts the cut floor at ${floorZ}, below the stock bottom`); opBad = true; }
                else if (!approx(entry.z_bottom_mm, expBot))
                  { fail(`${where}.z_bottom`, `z_bottom_mm is ${entry.z_bottom_mm} but the model gives ${expBot} (${isFacing ? `part top ${partZ} (facing cuts to the part top)` : isDrillBore ? `part top ${topBase} − start_depth ${start} − cut_depth ${estDepth}` : `z_top_mm ${expTop} − cut_depth ${estDepth}`}${floorStock > 0 ? (reachesFloor ? ` (floor level; floor stock ${floorStock} not applied)` : ` + floor stock ${floorStock}`) : ""})`); opBad = true; }
              }
            }
          }
        }
        if (isDrillBore && isFiniteNumber(entry.z_mm) && !approx(entry.z_mm, entry.z_bottom_mm)) {
          fail(`${where}.z_mm`, `drill/bore z_mm is ${entry.z_mm} but the hole bottom (z_bottom_mm) is ${entry.z_bottom_mm}`); opBad = true;
        }
      }
      if (isFiniteNumber(entry.z_mm) && (entry.z_mm < entry.z_bottom_mm - 0.001 || entry.z_mm > entry.z_top_mm + 0.001)) {
        fail(`${where}.z_mm`, `z_mm ${entry.z_mm} lies outside [z_bottom_mm, z_top_mm] = [${entry.z_bottom_mm}, ${entry.z_top_mm}]`); opBad = true;
      }
    }
    if (entry.tabs !== null) {
      if (entry.operation !== "profile" && entry.operation !== "commonline") {
        fail(`${where}.tabs`, `tabs set on a ${JSON.stringify(entry.operation)} entry — tabs belong only on profile/commonline entries`); opBad = true;
      } else if (!isObj(entry.tabs) || !Number.isInteger(entry.tabs.count) ||
          !isFiniteNumber(entry.tabs.length_mm) || !isFiniteNumber(entry.tabs.thickness_mm) ||
          !Array.isArray(entry.tabs.positions)) {
        fail(`${where}.tabs`, `tabs is ${JSON.stringify(entry.tabs)}, expected {count, length_mm, thickness_mm, positions: [{loop, s_mm}]}`); opBad = true;
      } else if (entry.tabs.count !== entry.tabs.positions.length && !fullySkipped) {
        fail(`${where}.tabs`, `tabs count is ${entry.tabs.count} but positions has ${entry.tabs.positions.length} entries`); opBad = true;
      } else {
        for (const pos of entry.tabs.positions) {
          if (!isObj(pos) || !Number.isInteger(pos.loop) || !isFiniteNumber(pos.s_mm)) {
            fail(`${where}.tabs`, `tab position is ${JSON.stringify(pos)}, expected {loop: int, s_mm: number}`); opBad = true; break;
          }
        }
      }
    }
    if (!fullySkipped && (!Array.isArray(entry.moves) || entry.moves.length === 0)) {
      fail(`${where}.moves`, "moves is not a non-empty array"); opBad = true;
    } else if (Array.isArray(entry.moves)) {
      // Previous move's end, for the bore rapid-down shape check.
      let prev: { x: number; y: number; z: number } | null = null;
      for (const m of entry.moves) {
        if (!isObj(m) || typeof m.t !== "string" || !(MOVE_TYPES as readonly string[]).includes(m.t)) {
          fail(`${where}.moves`, `move is ${JSON.stringify(m)}, expected {t: "rapid"|"feed"|"arc", x, y, z}`); opBad = true; break;
        }
        if (!isFiniteNumber(m.x) || !isFiniteNumber(m.y) || !isFiniteNumber(m.z)) {
          fail(`${where}.moves`, `move has non-finite coords: ${JSON.stringify(m)}`); opBad = true; break;
        }
        if (m.t === "arc" && (!isFiniteNumber(m.i) || !isFiniteNumber(m.j) || typeof m.cw !== "boolean")) {
          fail(`${where}.moves`, `arc move lacks finite i/j and boolean cw: ${JSON.stringify(m)}`); opBad = true; break;
        }
        if (m.t === "rapid" && m.z < clearance - 0.001) {
          // The one exception to rapids-at-clearance is a rapid-down
          // (V3.14 follow-up, item 1 for bores; V3.14 leftovers,
          // item 3 for peck drills): a straight vertical rapid from
          // the clearance plane down the cleared column, ending at
          // or above the pocket floor (hole bottom + cut depth). A
          // peck drill that opens on a pocket floor rapids down the
          // cleared column exactly like a bore does — the generator
          // emits below-clearance rapids only in those two
          // rapid-down branches, both behind the depends_on +
          // boreDiscCleared gate, so the shape conditions
          // (vertical, from clearance, above the floor) are the
          // real guard and the operation check just names the two
          // entries that may carry one. Anything else below
          // clearance is a rapid through stock.
          const estDepth = typeof entry.layer === "string" ? layerDepth(entry.layer) : null;
          const floorZ = isFiniteNumber(entry.z_bottom_mm) && estDepth !== null
            ? entry.z_bottom_mm + estDepth : null;
          const vertical = prev !== null
            && Math.abs(m.x - prev.x) <= 0.001 && Math.abs(m.y - prev.y) <= 0.001;
          const fromClearance = prev !== null && prev.z >= clearance - 0.001;
          const aboveFloor = floorZ !== null && m.z >= floorZ - 0.001;
          // Measured peck retract (v428peckdrill): a
          // vertical rapid UP out of the hole to the
          // recorded retract plane above the opening
          // (floorZ = opening) is the chip-clearing
          // retract — safe by shape, like rapid-down.
          const retractUp = prev !== null && m.z > prev.z &&
            floorZ !== null && m.z >= floorZ - 0.001;
          if (!((entry.operation === "bore" || entry.operation === "drill") && vertical && aboveFloor && (fromClearance || retractUp))) {
            fail(`${where}.moves`, `rapid at z=${m.z} is below clearance_z_mm ${clearance}`); opBad = true; break;
          }
        }
        prev = { x: m.x, y: m.y, z: m.z };
        nMoves++;
        if (m.t === "rapid") nRapid++;
        else if (m.t === "feed") nFeed++;
        else nArc++;
      }
    }
    if (!Array.isArray(entry.skipped)) {
      fail(`${where}.skipped`, "skipped is not an array"); opBad = true;
    } else {
      // Entry-level skips carry no layer (the entry's layer is
      // implied); the section-level aggregate carries it. The
      // aggregate comparison below attaches entry.layer.
      for (const s of entry.skipped) {
        if (!isObj(s) || !Number.isInteger(s.loop) ||
            typeof s.reason !== "string" || !(SKIP_REASONS as readonly string[]).includes(s.reason) ||
            typeof s.detail !== "string") {
          fail(`${where}.skipped`, `skip entry is ${JSON.stringify(s)}, expected {loop: int, reason: ${SKIP_REASONS.join("|")}, detail: string}`); opBad = true; break;
        }
        aggSkipped.push({ layer: entry.layer, loop: s.loop, reason: s.reason, detail: s.detail });
      }
    }
    if (!Array.isArray(entry.notes)) { fail(`${where}.notes`, "notes is not an array"); opBad = true; }
  });
  if (!opBad) pass("toolpaths.operations");

  if (!isObj(tp.stats)) {
    fail("toolpaths.stats", "stats is not an object");
  } else {
    const s = tp.stats;
    const expect = { operations: tp.operations.length, moves: nMoves, rapid: nRapid, feed: nFeed, arc: nArc };
    const bad = (Object.keys(expect) as (keyof typeof expect)[]).filter(
      (k) => s[k] !== expect[k]);
    if (bad.length)
      fail("toolpaths.stats", `stats mismatch: ${bad.map((k) => `${k} is ${JSON.stringify(s[k])}, recomputed ${expect[k]}`).join("; ")}`);
    else pass("toolpaths.stats");
  }

  if (!Array.isArray(tp.skipped)) {
    fail("toolpaths.skipped", "skipped is not an array");
  } else if (canonical(tp.skipped) !== canonical(aggSkipped)) {
    fail("toolpaths.skipped", `section-level skipped (${tp.skipped.length} entries) does not equal the concatenation of entry skipped (${aggSkipped.length} entries)`);
  } else pass("toolpaths.skipped");

  // V3.14 motion: optional (a pre-V3.14 job has none — still valid)
  // but when present it must be the duration model's own numbers,
  // recomputed here from the moves. Tolerance 0.15 s covers the
  // section's 0.1 s rounding on the total and on each breakdown
  // part; the parts' SUM gets a bound that scales with the part
  // count, because independently rounded parts drift by up to
  // 0.05 s each (Kookabus: 7 tools, 0.2 s).
  if (tp.motion_time_s === undefined && tp.motion_by_tool === undefined &&
      tp.motion_by_operation === undefined) {
    checks.push({ name: "toolpaths.motion", ok: true, detail: "no motion recorded (pre-V3.14 job)" });
  } else {
    try {
      const motion = summarizeToolpathsMotion(tp as unknown as ToolpathsIn);
      const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
      const close = (a: unknown, b: number) => typeof a === "number" && Math.abs(a - b) <= 0.15;
      const bad: string[] = [];
      if (!close(tp.motion_time_s, motion.totalSeconds))
        bad.push(`motion_time_s is ${JSON.stringify(tp.motion_time_s)}, recomputed ${motion.totalSeconds.toFixed(1)}`);
      for (const [key, recomputed] of [["motion_by_tool", motion.byTool], ["motion_by_operation", motion.byOperation]] as const) {
        const recorded = tp[key];
        if (!isObj(recorded)) bad.push(`${key} is not an object`);
        else if (Math.abs(sum(recorded as Record<string, number>) - motion.totalSeconds) > 0.05 * Object.keys(recorded).length + 0.01)
          bad.push(`${key} sums to ${sum(recorded as Record<string, number>).toFixed(1)}, expected ${motion.totalSeconds.toFixed(1)}`);
        else {
          const rk = Object.keys(recomputed).sort().join(",");
          const ck = Object.keys(recorded).sort().join(",");
          if (rk !== ck) bad.push(`${key} keys ${ck}, expected ${rk}`);
          else for (const k of Object.keys(recomputed))
            if (!close((recorded as Record<string, number>)[k], recomputed[k]))
              bad.push(`${key}.${k} is ${(recorded as Record<string, number>)[k]}, recomputed ${recomputed[k].toFixed(1)}`);
        }
      }
      if (bad.length) fail("toolpaths.motion", bad.join("; "));
      else pass("toolpaths.motion");
    } catch (e) {
      fail("toolpaths.motion", `cannot recompute motion: ${(e as Error).message}`);
    }
  }

  // Tear-out risk (V4.21e): a WARNING, never a refusal — this
  // check always passes; its detail carries the flagged loops (or
  // the all-clear) so the warning surfaces in the validation
  // report. The generator records tear_out_risks on the entries
  // whose loops flag; an entry without the key flags nothing (no
  // grain recorded, no risk, or a pre-(e) generator).
  const flagged: string[] = [];
  if (Array.isArray(tp.operations)) {
    for (const entry of tp.operations) {
      if (!isObj(entry) || !Array.isArray(entry.tear_out_risks)) continue;
      const layer = typeof entry.layer === "string" ? entry.layer : "?";
      for (const r of entry.tear_out_risks) {
        if (!isObj(r) || !Number.isInteger(r.loop) || typeof r.long_axis !== "string"
            || typeof r.grain !== "string" || !isFiniteNumber(r.long_edge_length_mm)
            || !isFiniteNumber(r.cross_angle_deg) || !isFiniteNumber(r.risk)) continue;
        flagged.push(`${layer} loop ${r.loop}: long edges along ${r.long_axis.toUpperCase()}, ${r.long_edge_length_mm} mm, vs grain ${r.grain.toUpperCase()} — cross-grain (cross ${r.cross_angle_deg}°, risk ${r.risk.toFixed(2)})`);
      }
    }
  }
  // De-duplicated: every level + the finish pass of one loop carry
  // the same record, so the report names each flagged loop once.
  const seen = new Set<string>();
  const once = flagged.filter((f) => (seen.has(f) ? false : (seen.add(f), true)));
  checks.push({
    name: "toolpaths.tear_out_risk", ok: true,
    detail: once.length
      ? `WARNING: ${once.length} high-risk exit edge(s): ${once.join("; ")}`
      : "no high-risk exit edges",
  });
}

/** The `sim` section (V3.4, docs-v3/job_model_v3.md §6.2): the stock
 * the sim ran against, the pitch actually used, the coarse flag +
 * reason, and the checkpoint index (null until V3.5 lands the delta
 * log). A sim section is only meaningful on a v3 job (it simulates
 * the toolpaths), and it carries no timestamps — a re-run of
 * `camwise sim --verify` must produce a byte-identical section. */
function validateSim(job: Record<string, unknown>, hasTp: boolean, checks: Check[]): void {
  const fail = (detail: string) => checks.push({ name: "job.sim", ok: false, detail });
  const sim = job.sim;
  if (sim === undefined || sim === null) {
    checks.push({ name: "job.sim", ok: true, detail: "no sim recorded" });
    return;
  }
  if (!isObj(sim)) { fail(`sim is ${JSON.stringify(sim)}, expected an object`); return; }
  if (!hasTp) { fail("sim is present but the job has no toolpaths — a sim simulates the toolpaths"); return; }
  const stock = sim.stock;
  if (!isObj(stock)) { fail(`sim.stock is ${JSON.stringify(stock)}, expected an object`); return; }
  for (const k of ["x_min", "y_min"] as const) {
    if (!isFiniteNumber(stock[k])) { fail(`sim.stock.${k} is ${JSON.stringify(stock[k])}, expected a finite number`); return; }
  }
  for (const k of ["x_mm", "y_mm", "top_mm"] as const) {
    if (!isFiniteNumber(stock[k]) || stock[k] <= 0) { fail(`sim.stock.${k} is ${JSON.stringify(stock[k])}, expected a positive finite number`); return; }
  }
  if (!(stock.suggested_thickness_mm === null || isFiniteNumber(stock.suggested_thickness_mm))) {
    fail(`sim.stock.suggested_thickness_mm is ${JSON.stringify(stock.suggested_thickness_mm)}, expected a finite number or null`); return;
  }
  if (!isFiniteNumber(sim.pitch_mm) || sim.pitch_mm <= 0) {
    fail(`sim.pitch_mm is ${JSON.stringify(sim.pitch_mm)}, expected a positive finite number`); return;
  }
  if (typeof sim.pitch_coarse !== "boolean") {
    fail(`sim.pitch_coarse is ${JSON.stringify(sim.pitch_coarse)}, expected a boolean`); return;
  }
  if (sim.pitch_coarse) {
    if (typeof sim.coarse_reason !== "string" || !sim.coarse_reason) {
      fail("sim.pitch_coarse is true but sim.coarse_reason is not a non-empty string"); return;
    }
  } else if (sim.coarse_reason !== null) {
    fail("sim.pitch_coarse is false but sim.coarse_reason is not null"); return;
  }
  // B17 verified-gate: the sim section carries the fingerprint of
  // the toolpaths it verified (sha256 of the toolpaths identity
  // bytes, stamped by the CLI on a PASS). Absent is fine — a
  // pre-gate sim section has no fingerprint and stays valid; it
  // just can never gate a post open (the gate, not the validator,
  // treats absence as closed). Present-but-malformed fails loudly:
  // a fingerprint that is not 64 hex chars could never match, so
  // a job carrying one is corrupt, not merely stale.
  if (sim.toolpaths_sha256 !== undefined && sim.toolpaths_sha256 !== null
      && (typeof sim.toolpaths_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sim.toolpaths_sha256))) {
    fail(`sim.toolpaths_sha256 is ${JSON.stringify(sim.toolpaths_sha256)}, expected 64 lowercase hex chars or absent (a pre-gate sim section)`); return;
  }
  // Side-B sim verdict (v428sidebsimverify, F2d): absent on a
  // one-sided job; present shape-checked so a malformed
  // verdict cannot ride into the verified gate. "residual"
  // is the pre-F2d stored shape — valid, never gate-opening.
  if (sim.side_b_sim !== undefined) {
    const sb = sim.side_b_sim;
    if (!isObj(sb)) { fail(`sim.side_b_sim is ${JSON.stringify(sb)}, expected an object or absent`); return; }
    if (sb.verdict !== "pass" && sb.verdict !== "fail" && sb.verdict !== "residual") {
      fail(`sim.side_b_sim.verdict is ${JSON.stringify(sb.verdict)}, expected "pass"|"fail"|"residual"`); return;
    }
    if (typeof sb.reason !== "string" || !sb.reason) {
      fail("sim.side_b_sim.reason is expected a non-empty string"); return;
    }
    if (sb.failures !== undefined) {
      if (!Array.isArray(sb.failures)) { fail("sim.side_b_sim.failures is expected an array"); return; }
      for (let i = 0; i < sb.failures.length; i++) {
        const f = sb.failures[i];
        if (!isObj(f) || typeof f.code !== "string" || !f.code || typeof f.message !== "string") {
          fail(`sim.side_b_sim.failures[${i}] is expected {code, message, part, layer, x_mm, y_mm}`); return;
        }
        for (const k of ["part", "layer"] as const) {
          if (f[k] !== null && typeof f[k] !== "string") {
            fail(`sim.side_b_sim.failures[${i}].${k} is ${JSON.stringify(f[k])}, expected a string or null`); return;
          }
        }
        for (const k of ["x_mm", "y_mm"] as const) {
          if (f[k] !== null && !isFiniteNumber(f[k])) {
            fail(`sim.side_b_sim.failures[${i}].${k} is ${JSON.stringify(f[k])}, expected a finite number or null`); return;
          }
        }
      }
    }
    if (sb.residual !== undefined) {
      if (!isObj(sb.residual)) { fail("sim.side_b_sim.residual is expected an object"); return; }
      for (const k of ["features_checked", "probes", "failed_probes", "gouge_mm3", "leftover_mm3", "worst_gouge_mm", "worst_leftover_mm"] as const) {
        if (!isFiniteNumber(sb.residual[k]) || (sb.residual[k] as number) < 0) {
          fail(`sim.side_b_sim.residual.${k} is ${JSON.stringify(sb.residual[k])}, expected a non-negative finite number`); return;
        }
      }
    }
    // Per-sheet cross-flip verdicts (v428sheetsidebsim):
    // multi-sheet two-sided only, shape-checked like the
    // aggregate so a malformed per-sheet verdict cannot
    // ride into the verified gate.
    if (sb.sheets !== undefined) {
      if (!Array.isArray(sb.sheets)) { fail("sim.side_b_sim.sheets is expected an array"); return; }
      for (let i = 0; i < sb.sheets.length; i++) {
        const s = sb.sheets[i];
        if (!isObj(s) || !Number.isInteger(s.sheet) || (s.sheet as number) < 0
          || (s.verdict !== "pass" && s.verdict !== "fail")
          || !Array.isArray(s.failures) || !isObj(s.residual)) {
          fail(`sim.side_b_sim.sheets[${i}] is expected {sheet, verdict, failures, residual}`); return;
        }
        for (let j = 0; j < s.failures.length; j++) {
          const f = s.failures[j];
          if (!isObj(f) || typeof f.code !== "string" || !f.code || typeof f.message !== "string") {
            fail(`sim.side_b_sim.sheets[${i}].failures[${j}] is expected {code, message, part, layer, x_mm, y_mm}`); return;
          }
        }
        for (const k of ["features_checked", "probes", "failed_probes", "gouge_mm3", "leftover_mm3", "worst_gouge_mm", "worst_leftover_mm"] as const) {
          if (!isFiniteNumber(s.residual[k]) || (s.residual[k] as number) < 0) {
            fail(`sim.side_b_sim.sheets[${i}].residual.${k} is ${JSON.stringify(s.residual[k])}, expected a non-negative finite number`); return;
          }
        }
      }
    }
  }
  // V3.5: checkpoints is null (a pre-V3.5 sim section — still
  // valid, the job just has no seek state) or the checkpoint index
  // into the delta log (docs-v3/job_model_v3.md §6.2,
  // docs-v3/sim_seek.md). The index is shape-checked AND
  // cross-checked: its move count must equal the toolpaths'
  // stats.moves (a log built for different toolpaths is stale),
  // its checkpoints must start at move 0 (chunk -1 / slice -1,
  // the initial stock) and end at the last move, in increasing
  // move order.
  // Two index shapes are accepted. Format 1 is the V3.5 shape
  // (chunks, chunk_cut_seconds, checkpoint entries {move,
  // time_s, chunk}) — still valid on already-written V3 jobs.
  // Format 2 is the V4.20 shape (lib/execution/sim_seek.ts
  // CheckpointIndex: slices, slice_cut_seconds, tier_digest,
  // final_tiers, checkpoint entries {move, time_s, slice}) —
  // the shape sim --verify writes today. The validator was
  // still demanding format 1, so every verified sim failed
  // publication with sim_invalid (found by the V4.13 port).
  const cp = sim.checkpoints;
  if (cp === null) {
    checks.push({ name: "job.sim", ok: true, detail: "no seek state (pre-V3.5 sim section)" });
    return;
  }
  if (!isObj(cp)) { fail(`sim.checkpoints is ${JSON.stringify(cp)}, expected null or an object`); return; }
  if (cp.file !== "sim/delta.bin") { fail(`sim.checkpoints.file is ${JSON.stringify(cp.file)}, expected "sim/delta.bin"`); return; }
  if (cp.format !== 1 && cp.format !== 2) { fail(`sim.checkpoints.format is ${JSON.stringify(cp.format)}, expected 1 (V3.5) or 2 (V4.20)`); return; }
  if (cp.format === 2) {
    for (const k of ["slice_cut_seconds", "checkpoint_cut_seconds"] as const) {
      if (!isFiniteNumber(cp[k]) || cp[k] <= 0) { fail(`sim.checkpoints.${k} is ${JSON.stringify(cp[k])}, expected a positive finite number`); return; }
    }
    if (!Number.isInteger(cp.slices) || (cp.slices as number) < 0) { fail(`sim.checkpoints.slices is ${JSON.stringify(cp.slices)}, expected a non-negative integer`); return; }
    if (!Number.isInteger(cp.bytes) || (cp.bytes as number) <= 0) { fail(`sim.checkpoints.bytes is ${JSON.stringify(cp.bytes)}, expected a positive integer`); return; }
    if (!Number.isInteger(cp.moves) || (cp.moves as number) < 0) { fail(`sim.checkpoints.moves is ${JSON.stringify(cp.moves)}, expected a non-negative integer`); return; }
    if (typeof cp.tier_digest !== "string" || !/^[0-9a-f]{16}$/.test(cp.tier_digest)) { fail(`sim.checkpoints.tier_digest is ${JSON.stringify(cp.tier_digest)}, expected 16 lowercase hex chars`); return; }
    if (!isObj(cp.final_tiers)) { fail(`sim.checkpoints.final_tiers is ${JSON.stringify(cp.final_tiers)}, expected an object`); return; }
    const cpSlices = cp.slices as number;
    const cpMoves = cp.moves as number;
    const tp = job.toolpaths as { stats?: { moves?: unknown } } | undefined;
    if (tp?.stats?.moves !== undefined && cpMoves !== tp.stats.moves) {
      fail(`sim.checkpoints.moves is ${cpMoves} but the toolpaths have ${tp.stats.moves} moves — the delta log is stale (built for different toolpaths)`); return;
    }
    if (!Array.isArray(cp.checkpoints) || !cp.checkpoints.length) { fail("sim.checkpoints.checkpoints is not a non-empty array"); return; }
    let prevMove = -1;
    let prevSlice = -1;
    for (let i = 0; i < cp.checkpoints.length; i++) {
      const c = cp.checkpoints[i] as Record<string, unknown>;
      if (!isObj(c)) { fail(`sim.checkpoints.checkpoints[${i}] is not an object`); return; }
      if (!Number.isInteger(c.move) || (c.move as number) < 0 || (c.move as number) > cpMoves) { fail(`sim.checkpoints.checkpoints[${i}].move is ${JSON.stringify(c.move)}, expected an integer in [0, ${cpMoves}]`); return; }
      if (!isFiniteNumber(c.time_s) || (c.time_s as number) < 0) { fail(`sim.checkpoints.checkpoints[${i}].time_s is ${JSON.stringify(c.time_s)}, expected a non-negative finite number`); return; }
      if (!Number.isInteger(c.slice) || (c.slice as number) < -1 || (c.slice as number) >= cpSlices) { fail(`sim.checkpoints.checkpoints[${i}].slice is ${JSON.stringify(c.slice)}, expected an integer in [-1, ${cpSlices - 1}]`); return; }
      if ((c.move as number) <= prevMove) { fail(`sim.checkpoints.checkpoints[${i}].move (${c.move}) does not increase over the previous checkpoint (${prevMove})`); return; }
      if ((c.slice as number) < prevSlice) { fail(`sim.checkpoints.checkpoints[${i}].slice (${c.slice}) decreases over the previous checkpoint (${prevSlice})`); return; }
      prevMove = c.move as number;
      prevSlice = c.slice as number;
    }
    const first = cp.checkpoints[0] as Record<string, unknown>;
    if (first.move !== 0 || first.slice !== -1) { fail(`the first checkpoint must be {move: 0, slice: -1} (the initial stock), got ${JSON.stringify(first)}`); return; }
    const last = cp.checkpoints[cp.checkpoints.length - 1] as Record<string, unknown>;
    if (last.move !== cpMoves) { fail(`the last checkpoint must sit at the last move (${cpMoves}), got ${JSON.stringify(last)}`); return; }
    checks.push({ name: "job.sim", ok: true });
    return;
  }
  for (const k of ["chunk_cut_seconds", "checkpoint_cut_seconds"] as const) {
    if (!isFiniteNumber(cp[k]) || cp[k] <= 0) { fail(`sim.checkpoints.${k} is ${JSON.stringify(cp[k])}, expected a positive finite number`); return; }
  }
  if (!Number.isInteger(cp.chunks) || (cp.chunks as number) < 0) { fail(`sim.checkpoints.chunks is ${JSON.stringify(cp.chunks)}, expected a non-negative integer`); return; }
  if (!Number.isInteger(cp.bytes) || (cp.bytes as number) <= 0) { fail(`sim.checkpoints.bytes is ${JSON.stringify(cp.bytes)}, expected a positive integer`); return; }
  if (!Number.isInteger(cp.moves) || (cp.moves as number) < 0) { fail(`sim.checkpoints.moves is ${JSON.stringify(cp.moves)}, expected a non-negative integer`); return; }
  const cpChunks = cp.chunks as number;
  const cpMoves = cp.moves as number;
  const tp = job.toolpaths as { stats?: { moves?: unknown } } | undefined;
  if (tp?.stats?.moves !== undefined && cpMoves !== tp.stats.moves) {
    fail(`sim.checkpoints.moves is ${cpMoves} but the toolpaths have ${tp.stats.moves} moves — the delta log is stale (built for different toolpaths)`); return;
  }
  if (!Array.isArray(cp.checkpoints) || !cp.checkpoints.length) { fail("sim.checkpoints.checkpoints is not a non-empty array"); return; }
  let prevMove = -1;
  let prevChunk = -1;
  for (let i = 0; i < cp.checkpoints.length; i++) {
    const c = cp.checkpoints[i] as Record<string, unknown>;
    if (!isObj(c)) { fail(`sim.checkpoints.checkpoints[${i}] is not an object`); return; }
    if (!Number.isInteger(c.move) || (c.move as number) < 0 || (c.move as number) > cpMoves) { fail(`sim.checkpoints.checkpoints[${i}].move is ${JSON.stringify(c.move)}, expected an integer in [0, ${cpMoves}]`); return; }
    if (!isFiniteNumber(c.time_s) || (c.time_s as number) < 0) { fail(`sim.checkpoints.checkpoints[${i}].time_s is ${JSON.stringify(c.time_s)}, expected a non-negative finite number`); return; }
    if (!Number.isInteger(c.chunk) || (c.chunk as number) < -1 || (c.chunk as number) >= cpChunks) { fail(`sim.checkpoints.checkpoints[${i}].chunk is ${JSON.stringify(c.chunk)}, expected an integer in [-1, ${cpChunks - 1}]`); return; }
    if ((c.move as number) <= prevMove) { fail(`sim.checkpoints.checkpoints[${i}].move (${c.move}) does not increase over the previous checkpoint (${prevMove})`); return; }
    if ((c.chunk as number) < prevChunk) { fail(`sim.checkpoints.checkpoints[${i}].chunk (${c.chunk}) decreases over the previous checkpoint (${prevChunk})`); return; }
    prevMove = c.move as number;
    prevChunk = c.chunk as number;
  }
  const first = cp.checkpoints[0] as Record<string, unknown>;
  if (first.move !== 0 || first.chunk !== -1) { fail(`the first checkpoint must be {move: 0, chunk: -1} (the initial stock), got ${JSON.stringify(first)}`); return; }
  const last = cp.checkpoints[cp.checkpoints.length - 1] as Record<string, unknown>;
  if (last.move !== cpMoves) { fail(`the last checkpoint must sit at the last move (${cpMoves}), got ${JSON.stringify(last)}`); return; }
  checks.push({ name: "job.sim", ok: true });
}

function validateGcode(job: Record<string, unknown>, hasTp: boolean, checks: Check[]): void {
  const fail = (detail: string) => checks.push({ name: "job.gcode", ok: false, detail });
  const gcode = job.gcode;
  // An empty list is absent: the plan writes "gcode": [] (and
  // "sim": null) into job.json at plan time, so a job with no
  // posted G-code yet still carries the key. Only a non-empty
  // list counts as posted G-code (and then needs toolpaths).
  if (gcode === undefined || gcode === null || (Array.isArray(gcode) && gcode.length === 0)) {
    checks.push({ name: "job.gcode", ok: true, detail: "no gcode recorded" });
    return;
  }
  if (!Array.isArray(gcode)) { fail(`gcode is ${JSON.stringify(gcode)}, expected an array of post runs`); return; }
  if (!hasTp) { fail("gcode is present but the job has no toolpaths — G-code is posted from the toolpaths"); return; }
  const seen = new Set<string>();
  for (const [i, e] of gcode.entries()) {
    if (!isObj(e)) { fail(`gcode[${i}] is ${JSON.stringify(e)}, expected an object`); return; }
    if (typeof e.post_id !== "string" || !e.post_id) {
      fail(`gcode[${i}].post_id is ${JSON.stringify(e.post_id)}, expected a non-empty string`); return;
    }
    // F1 slice (b): one entry per post PER SHEET on a
    // multi-sheet job (sheet absent = the single-sheet entry).
    if (e.sheet !== undefined && (!Number.isInteger(e.sheet) || (e.sheet as number) < 0)) {
      fail(`gcode[${i}].sheet is ${JSON.stringify(e.sheet)}, expected a non-negative integer sheet index or absent`); return;
    }
    if (e.side !== undefined && e.side !== "A" && e.side !== "B") {
      fail(`gcode[${i}].side is ${JSON.stringify(e.side)}, expected "A"|"B" or absent`); return;
    }
    const seenKey = `${e.post_id}\n${e.sheet === undefined ? "" : e.sheet}\n${e.side === undefined ? "" : e.side}`;
    if (seen.has(seenKey)) {
      fail(`gcode has two entries for post ${e.post_id}${e.sheet === undefined ? "" : ` sheet ${(e.sheet as number) + 1}`} — one entry per post run${e.sheet === undefined ? "" : " per sheet"}, latest replaces`); return;
    }
    seen.add(seenKey);
    if (typeof e.file !== "string" || !e.file) {
      fail(`gcode[${i}].file is ${JSON.stringify(e.file)}, expected a non-empty job-relative path`); return;
    }
    if (typeof e.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(e.sha256)) {
      fail(`gcode[${i}].sha256 is ${JSON.stringify(e.sha256)}, expected 64 lowercase hex chars`); return;
    }
    if (typeof e.verified !== "boolean") {
      fail(`gcode[${i}].verified is ${JSON.stringify(e.verified)}, expected a boolean`); return;
    }
    if (typeof e.generated_at !== "string" || !e.generated_at || !Number.isFinite(Date.parse(e.generated_at))) {
      fail(`gcode[${i}].generated_at is ${JSON.stringify(e.generated_at)}, expected an ISO-8601 timestamp`); return;
    }
    // B17 verified-gate: verified_reason names why the stamp is
    // false (sim_missing / sim_stale / sim_failed). It must be a string when
    // present, and a verified entry carrying one is contradictory
    // data — the reason names why the stamp is false.
    if (e.verified_reason !== undefined && e.verified_reason !== null && typeof e.verified_reason !== "string") {
      fail(`gcode[${i}].verified_reason is ${JSON.stringify(e.verified_reason)}, expected a string or absent`); return;
    }
    if (e.verified === true && e.verified_reason !== undefined && e.verified_reason !== null) {
      fail(`gcode[${i}] is verified but carries verified_reason ${JSON.stringify(e.verified_reason)} — the reason names why the stamp is false`); return;
    }
  }
  // File existence is NOT checked: the CLI validates the merged
  // job from a temp file (the .nc lives in the job dir, not in
  // /tmp), and a job.json copied without its files is still a
  // well-formed job.
  checks.push({ name: "job.gcode", ok: true });
}

export function validateJob(job: unknown): { job: Record<string, unknown>; checks: Check[] } {
  const checks: Check[] = [];
  if (!isObj(job)) {
    checks.push({ name: "job.shape", ok: false, detail: "job.json is not a JSON object" });
    return { job: {}, checks };
  }
  // v2 keys present with their v2 types (spot-check; the V2
  // battery owns the full v2 model).
  for (const [key, want] of [["layers", "array"], ["tool_plan", "object"], ["config_snapshot", "object"]] as const) {
    const v = job[key];
    const ok = want === "array" ? Array.isArray(v) : isObj(v);
    checks.push({ name: `job.${key}`, ok, ...(ok ? {} : { detail: `${key} is ${JSON.stringify(v)}, expected ${want}` }) });
  }

  const version = job.job_version;
  if (version !== 2 && version !== 3) {
    checks.push({ name: "job.job_version", ok: false, detail: `job_version is ${JSON.stringify(version)}, expected 2 or 3` });
    return { job, checks };
  }
  checks.push({ name: "job.job_version", ok: true });
  // Z-zero (docs-v3/z_zero.md): absent reads as "top" everywhere
  // (the historical post behaviour), so only a present-but-wrong
  // value fails — a job carrying any other frame must never be
  // published as if it were either.
  const zz = (job as { z_zero?: unknown }).z_zero;
  if (zz === undefined || zz === null || zz === "top" || zz === "bottom") {
    checks.push({ name: "job.z_zero", ok: true });
  } else {
    checks.push({ name: "job.z_zero", ok: false, detail: `z_zero is ${JSON.stringify(zz)}, expected "top" or "bottom"` });
  }
  // Grain direction (V4.21a): absent/null reads as "not
  // recorded" everywhere, so only a present-but-wrong value
  // fails — a job carrying any other value must never be
  // published as if it named an axis.
  const gd = (job as { grain_direction?: unknown }).grain_direction;
  if (gd === undefined || gd === null || gd === "x" || gd === "y") {
    checks.push({ name: "job.grain_direction", ok: true });
  } else {
    checks.push({ name: "job.grain_direction", ok: false, detail: `grain_direction is ${JSON.stringify(gd)}, expected "x" or "y"` });
  }
  // Cut direction (F11): the job-level record, absent/null
  // reads as "not recorded" (climb by default), so only a
  // present-but-wrong value fails — same rule as the grain.
  const cd = (job as { cut_direction?: unknown }).cut_direction;
  if (cd === undefined || cd === null || cd === "climb" || cd === "conventional") {
    checks.push({ name: "job.cut_direction", ok: true });
  } else {
    checks.push({ name: "job.cut_direction", ok: false, detail: `cut_direction is ${JSON.stringify(cd)}, expected "climb" or "conventional"` });
  }
  // Stock-zero probe (v428stockprobe): absent reads as off
  // everywhere, so only a present-but-hostile config fails —
  // re-validated with the config rules, named stock_probe_*.
  // Posted program records must carry the stamp shape.
  {
    const sp = (job as { stock_probe?: unknown }).stock_probe;
    if (sp === undefined || sp === null) {
      checks.push({ name: "job.stock_probe", ok: true });
    } else {
      try {
        const validated = validateStockProbeConfig(sp, "job");
        checks.push(
          validated === false
            ? { name: "job.stock_probe", ok: false, detail: "stock_probe is false on the job — the record is present only when opted in" }
            : { name: "job.stock_probe", ok: true },
        );
      } catch (e) {
        checks.push({
          name: "job.stock_probe", ok: false,
          detail: e instanceof Error ? e.message : String(e),
        });
      }
    }
    const programs = (job as { stock_probe_programs?: unknown }).stock_probe_programs;
    if (programs === undefined) {
      checks.push({ name: "job.stock_probe_programs", ok: true });
    } else if (
      Array.isArray(programs) && programs.every((p) =>
        isObj(p) && typeof p.file === "string" && typeof p.post_id === "string" &&
        typeof p.sha256 === "string" && typeof p.verified === "boolean" &&
        typeof p.generated_at === "string")
    ) {
      checks.push({ name: "job.stock_probe_programs", ok: true });
    } else {
      checks.push({
        name: "job.stock_probe_programs", ok: false,
        detail: "stock_probe_programs entries must carry file/post_id/sha256/verified/generated_at",
      });
    }
    // Flip re-register probe (v428flipprobe): same pattern.
    const fp = (job as { flip_probe?: unknown }).flip_probe;
    if (fp === undefined || fp === null) {
      checks.push({ name: "job.flip_probe", ok: true });
    } else {
      try {
        const validated = validateFlipProbeConfig(fp, "job");
        checks.push(
          validated === false
            ? { name: "job.flip_probe", ok: false, detail: "flip_probe is false on the job — the record is present only when opted in" }
            : { name: "job.flip_probe", ok: true },
        );
      } catch (e) {
        checks.push({
          name: "job.flip_probe", ok: false,
          detail: e instanceof Error ? e.message : String(e),
        });
      }
    }
    const flipPrograms = (job as { flip_probe_programs?: unknown }).flip_probe_programs;
    if (flipPrograms === undefined) {
      checks.push({ name: "job.flip_probe_programs", ok: true });
    } else if (
      Array.isArray(flipPrograms) && flipPrograms.every((pr) =>
        isObj(pr) && typeof pr.file === "string" && typeof pr.post_id === "string" &&
        pr.side === "B" &&
        typeof pr.sha256 === "string" && typeof pr.verified === "boolean" &&
        typeof pr.generated_at === "string")
    ) {
      checks.push({ name: "job.flip_probe_programs", ok: true });
    } else {
      checks.push({
        name: "job.flip_probe_programs", ok: false,
        detail: "flip_probe_programs entries must carry file/post_id/side B/sha256/verified/generated_at",
      });
    }
  }
  // Cut direction on the plan layers (F11): the planner emits
  // it from the resolved config, so a layer carrying anything
  // outside climb/conventional is tampered or hand-written —
  // absent reads as climb (the builders' `?? "climb"`), so
  // only a present-but-wrong value fails.
  {
    const bad: string[] = [];
    const tp = (job as { tool_plan?: unknown }).tool_plan;
    if (isObj(tp) && Array.isArray(tp["plans"])) {
      for (const plan of tp["plans"] as unknown[]) {
        if (!isObj(plan) || !Array.isArray(plan["layers"])) continue;
        for (const layer of plan["layers"] as unknown[]) {
          if (!isObj(layer)) continue;
          const v = layer["cut_direction"];
          if (v !== undefined && v !== null && v !== "climb" && v !== "conventional") {
            bad.push(`${String(plan["id"] ?? "?")}/${String(layer["layer"] ?? "?")}: ${JSON.stringify(v)}`);
          }
        }
      }
    }
    if (bad.length === 0) {
      checks.push({ name: "job.tool_plan.cut_direction", ok: true });
    } else {
      checks.push({ name: "job.tool_plan.cut_direction", ok: false, detail: `layer cut_direction outside "climb" or "conventional": ${bad.join("; ")}` });
    }
  }
  // Adaptive clearing on the plan layers (v428adaptiveclear):
  // absent reads as conventional rings; only "adaptive" (with
  // a positive finite engagement when present) is well-formed
  // — anything else is tampered/hand-written and the
  // generator refuses it by name too.
  {
    const bad: string[] = [];
    const tp = (job as { tool_plan?: unknown }).tool_plan;
    if (isObj(tp) && Array.isArray(tp["plans"])) {
      for (const plan of tp["plans"] as unknown[]) {
        if (!isObj(plan) || !Array.isArray(plan["layers"])) continue;
        for (const layer of plan["layers"] as unknown[]) {
          if (!isObj(layer)) continue;
          const v = layer["clearing"];
          if (v !== undefined && v !== "adaptive")
            bad.push(`${String(plan["id"] ?? "?")}/${String(layer["layer"] ?? "?")}: clearing ${JSON.stringify(v)}`);
          const eng = layer["adaptive_engagement_mm"];
          if (eng !== undefined &&
              !(typeof eng === "number" && Number.isFinite(eng) && eng > 0))
            bad.push(`${String(plan["id"] ?? "?")}/${String(layer["layer"] ?? "?")}: adaptive_engagement_mm ${JSON.stringify(eng)}`);
          // Chip-thinning feed-up (v428chipthinning): cap is
          // a multiplier >= 1, machine max a positive feed.
          const cap = layer["adaptive_feed_up_max"];
          if (cap !== undefined &&
              !(typeof cap === "number" && Number.isFinite(cap) && cap >= 1))
            bad.push(`${String(plan["id"] ?? "?")}/${String(layer["layer"] ?? "?")}: adaptive_feed_up_max ${JSON.stringify(cap)}`);
          const maxFeed = layer["adaptive_max_feed_mm_s"];
          if (maxFeed !== undefined &&
              !(typeof maxFeed === "number" && Number.isFinite(maxFeed) && maxFeed > 0))
            bad.push(`${String(plan["id"] ?? "?")}/${String(layer["layer"] ?? "?")}: adaptive_max_feed_mm_s ${JSON.stringify(maxFeed)}`);
        }
      }
    }
    if (bad.length === 0) {
      checks.push({ name: "job.tool_plan.clearing", ok: true });
    } else {
      checks.push({ name: "job.tool_plan.clearing", ok: false, detail: `layer clearing outside "adaptive" / engagement not positive / feed-up cap or max-feed hostile: ${bad.join("; ")}` });
    }
  }
  // Design handoff provenance (V5.9): absent/null reads as
  // "not sent from a design"; a present record must be
  // well-formed (kind, ids, sha256 revision + STEP hash) or
  // it is tampered/hand-written and must never publish as
  // provenance it does not carry.
  {
    const dh = (job as { design_handoff?: unknown }).design_handoff;
    if (dh === undefined || dh === null) {
      checks.push({ name: "job.design_handoff", ok: true });
    } else if (isObj(dh)) {
      const hex64 = /^[0-9a-f]{64}$/;
      const str = (v: unknown) => typeof v === "string" && v.length > 0;
      const bad: string[] = [];
      if (dh["kind"] !== "program" && dh["kind"] !== "step")
        bad.push(`kind ${JSON.stringify(dh["kind"])}`);
      for (const key of ["program_id", "source", "step_path", "author", "sent_at"])
        if (!str(dh[key])) bad.push(`${key} ${JSON.stringify(dh[key])}`);
      for (const key of ["program_revision", "step_sha256"])
        if (!(typeof dh[key] === "string" && hex64.test(dh[key] as string)))
          bad.push(`${key} ${JSON.stringify(dh[key])}`);
      for (const key of ["part_name", "anchor_id"])
        if (!(dh[key] === null || str(dh[key])))
          bad.push(`${key} ${JSON.stringify(dh[key])}`);
      checks.push({
        name: "job.design_handoff",
        ok: bad.length === 0,
        ...(bad.length === 0 ? {} : { detail: `design_handoff malformed: ${bad.join("; ")}` }),
      });
    } else {
      checks.push({
        name: "job.design_handoff", ok: false,
        detail: `design_handoff is ${JSON.stringify(dh)}, expected an object or absent`,
      });
    }
  }
  const hasTp = job.toolpaths !== undefined && job.toolpaths !== null;
  if (version === 3 && !hasTp) {
    checks.push({ name: "job.toolpaths_present", ok: false, detail: "job_version is 3 but toolpaths is absent" });
  } else if (version === 2 && hasTp) {
    checks.push({ name: "job.toolpaths_present", ok: false, detail: "job_version is 2 but toolpaths is present — presence of toolpaths IS the v3 marker" });
  } else {
    checks.push({ name: "job.toolpaths_present", ok: true });
  }
  if (hasTp) validateToolpaths(job, checks);

  // gcode: filled by V3.6 (see validateGcode above). Until V3.6
  // the section was rejected outright; now it is shape-checked,
  // exactly as V3.4 did for `sim`.
  validateGcode(job, hasTp, checks);
  validateSim(job, hasTp, checks);

  const mp = job.machine_profile;
  if (mp === undefined || mp === null) {
    checks.push({ name: "job.machine_profile.post_processor", ok: true, detail: "no machine_profile recorded" });
  } else if (isObj(mp)) {
    const pp = mp.post_processor;
    if (pp === undefined || pp === null || typeof pp === "string")
      checks.push({ name: "job.machine_profile.post_processor", ok: true });
    else
      checks.push({ name: "job.machine_profile.post_processor", ok: false, detail: `post_processor is ${JSON.stringify(pp)}, expected a string or null` });
  } else {
    checks.push({ name: "job.machine_profile.post_processor", ok: false, detail: `machine_profile is ${JSON.stringify(mp)}, expected an object or null` });
  }
  return { job, checks };
}

/** Validate a job.json file, in-process. Returns the CLI
 * envelope: {ok:true, job_version, has_toolpaths, checks} when
 * every check passes, the {ok:false, error, message, checks}
 * envelope otherwise (job_not_found / job_invalid for an
 * unreadable or unparseable file). main() prints it; the CLI
 * and assemble.ts call it directly. */
export function validateJobEnvelope(jobPath: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = readFileSync(jobPath, "utf-8");
  } catch {
    return {
      ok: false, error: "job_not_found",
      message: `${jobPath} does not exist — not a job dir (no job.json; re-run camwise plan on the source STEP)`,
      checks: [],
    };
  }
  let job: unknown;
  try {
    job = JSON.parse(raw);
  } catch (e: any) {
    return {
      ok: false, error: "job_invalid",
      message: `${jobPath} is not valid JSON: ${e?.message ?? e}`,
      checks: [{ name: "job.parse", ok: false, detail: String(e?.message ?? e) }],
    };
  }
  const { job: jobObj, checks } = validateJob(job);
  const failed = checks.filter((c) => !c.ok);
  if (failed.length === 0) {
    return {
      ok: true,
      job_version: jobObj.job_version ?? null,
      has_toolpaths: jobObj.toolpaths !== undefined && jobObj.toolpaths !== null,
      checks,
    };
  }
  // The error name is the first failing check's family: a version
  // mismatch names itself; a toolpaths failure is toolpaths_invalid;
  // a premature gcode/sim section names itself.
  let code = "job_invalid";
  const first = failed[0].name;
  if (first === "job.toolpaths_present") code = "job_version_mismatch";
  else if (first.startsWith("toolpaths.")) code = "toolpaths_invalid";
  else if (first === "job.gcode") code = "gcode_invalid";
  else if (first === "job.sim") code = "sim_invalid";
  return {
    ok: false, error: code,
    message: failed.map((c) => `${c.name}: ${c.detail ?? "failed"}`).join("; "),
    checks,
  };
}

export function main(): void {
  const argv = process.argv.slice(2);
  const jsonMode = argv.includes("--json");
  const rest = argv.filter((a) => a !== "--json");
  let jobPath: string | null = null;
  if (rest[0] === "--file" && rest[1]) {
    jobPath = rest[1];
  } else if (rest[0]) {
    jobPath = join(rest[0], "job.json");
  } else {
    console.log(JSON.stringify({ ok: false, error: "usage_error", message: "usage: bun ts/validate_job.ts <job-dir> [--json] | --file <job.json> [--json]" }));
    process.exit(1);
  }
  const body = validateJobEnvelope(jobPath);
  console.log(JSON.stringify(body));
  process.exit(body.ok === true ? 0 : body.error === "internal_error" ? 2 : 1);
}

if (import.meta.main) main();
