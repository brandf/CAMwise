// app/assemble.ts — the job assembly (V4.7).
//
// A port of mldxf.py's _assemble_job, _build_config_snapshot,
// _snapshot_libraries, _owned_tool_ids, _annotate_owned,
// _inventory_report_lines, _collect_outputs,
// _publish_job_validated, _refresh_toolpaths_motion and
// _update_report_toolpaths (plus the temp-sibling / fixup /
// swap machinery cmd_plan and cmd_rerun share).
//
// What it does, in the Python CLI's order: take a finished
// stages run in a temp sibling dir and turn it into a v2/v3
// job — write inputs/ (the embedded STEP unless --no-embed,
// parts.json when one was used, config.json = the snapshot),
// annotate every plan tool with owned: true/false from the
// snapshotted inventory, append the inventory section to
// report.md, collect outputs (every file with a sha256,
// sorted by relative path, job.json + manifest.json
// excluded), and publish job.json + manifest.json as
// byte-identical canonical JSON.
//
// Canonical JSON is Python's _canonical_json_bytes: sorted
// keys, 2-space indent, trailing newline. (One cross-language
// caveat the parity harness normalizes: Python writes an
// integral float as "20.0" where JSON.stringify writes "20" —
// the files agree as parsed JSON, not byte-for-byte.)
//
// job_version: the v3 schema's rule is toolpaths present ⟺
// job_version 3 (job_model_v3.md §10), so the plan publishes
// 2 (no toolpaths yet) and the toolpaths command bumps it to
// 3 — exactly like the Python CLI. (An earlier V4.7 design
// published 3 from plan time because the library's Job is the
// v3 shape; that made the published job invalid by the
// schema's own rule, and `validate-job` refused it. Fixed:
// the Job type is 2 | 3, readJob accepts both, and the plan
// writes 2.)
//
// The single-part job is FLAT (job_model_v3.md §8): parts:
// null is not a key at all — the flat job omits parts,
// layout, spacing, registration_pins, usable_area_mm,
// toolpaths, gcode, sim and clamp_margin_mm, and carries the
// part's fields at the top level (z_top, stock, holes,
// pocket_count, post_process) with unprefixed layers. The
// flat shape is built here from the multi-shaped Job +
// per-part manifest (assembleSinglePart); the multi-shaped
// job is published as-is (assembleJob).

import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { decodeDxfBytes, extractEntities, pyFormatFixed } from "../geometry/index.ts";
import {
  CAMWISE_VERSION,
  addGeneratorSkipsToManifest,
  dedupeGeneratorSkips,
  facingStockTopMm,
  formatToolPlanReport,
  manifestTxt,
  sanitizeVCarveStatsInPlace,
  stepOvercutManifestLines,
  toolplanSettings,
  zeroDepthFacingSkips,
  type PartManifest,
} from "../pipeline/index.ts";
import {
  CamwiseError,
  compareRelPaths,
  effectiveCutDirection,
  effectiveGrainDirection,
  effectivePartGrain,
  effectiveFlipProbe,
  effectiveStockProbe,
  effectiveZZero,
  loadClamps,
  loadMachine,
  loadPreferences,
  loadTools,
  resolveHome,
  type ConfigSnapshot,
  type Job,
  type LibraryEntry,
  type Machine,
  type Preferences,
  type ResolvedConfig,
  type RunConfig,
  type ToolPlan,
} from "../model/index.ts";
import { cuttimeForJob, streamCanonicalJson, validateJobEnvelope } from "../execution/index.ts";
import { ACTIVITY_LOG_FILE } from "./activity_log.ts";
import { THREADS_FILE } from "./anchor_threads.ts";
import { HIGHLIGHTS_FILE } from "./highlight_intents.ts";

// ---------------------------------------------------------------- canonical JSON

/** Canonical JSON bytes (mldxf.py _canonical_json_bytes):
 * sorted keys, 2-space indent, trailing newline. job.json,
 * manifest.json (its byte-identical copy) and
 * inputs/config.json are all written in this form.
 * Streamed into chunks (v428kookabusgcodeoom): byte-identical
 * to JSON.stringify(sortDeep(obj), null, 2) + "\n" — the
 * hashstream writer in lib/execution/toolpaths_hash.ts pins
 * that equivalence — without building the sortDeep copy
 * (a second 1.5M-move job beside the first, 1093 MB peak
 * RSS on fresh kookabus). Callers writing a file should use
 * writeCanonicalJsonFile and never hold the string at all. */
export function canonicalJsonBytes(obj: unknown): string {
  const chunks: string[] = [];
  streamCanonicalJson((c) => chunks.push(c), obj);
  return chunks.join("");
}

/** Write canonical JSON bytes straight to a file in chunks:
 * O(chunk) memory over the object, byte-identical to
 * canonicalJsonBytes. */
export function writeCanonicalJsonFile(path: string, obj: unknown): void {
  const fd = openSync(path, "w");
  try {
    streamCanonicalJson((c) => writeSync(fd, c, null, "utf-8"), obj);
  } finally {
    closeSync(fd);
  }
}

/** ISO-8601 with the local offset (mldxf.py _now_iso):
 * "2026-11-27T01:23:45-08:00". */
export function nowIso(): string {
  const d = new Date();
  const pad = (n: number, w = 2): string => String(n).padStart(w, "0");
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

export function sha256File(path: string): string {
  // Chunked (v428kookabusgcodeoom): outputs include 50 MB
  // G-code files; never hold one whole to hash it.
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(1 << 20);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function sha256Bytes(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

// ---------------------------------------------------------------- temp dirs / swap

/** A fresh temporary sibling dir for an atomic job write
 * (mldxf.py _make_temp_sibling): same parent as the final
 * dir, so the rename is on one filesystem. The parent is
 * created if needed. */
export function makeTempSibling(outdir: string): string {
  const parent = dirname(resolve(outdir));
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, `.${basename(outdir)}.tmp-`));
}

/** Replace the temp outdir path with the final outdir path in
 * every file under tmpdir (mldxf.py _fixup_outdir_paths).
 * The stages record the outdir in per-part manifests
 * (parts/<name>/manifest.json: source_step is the exported
 * per-part STEP under the outdir), so a temp-dir run would
 * otherwise leave stale temp paths in the finished job.
 * Returns the files changed. */
export function fixupOutdirPaths(tmpdir: string, oldPath: string, newPath: string): string[] {
  if (oldPath === newPath) return [];
  const oldB = Buffer.from(oldPath, "utf-8");
  const newB = Buffer.from(newPath, "utf-8");
  const changed: string[] = [];
  for (const file of allFiles(tmpdir)) {
    const data = readFileSync(file);
    if (data.includes(oldB)) {
      writeFileSync(file, Buffer.concat(splitReplace(data, oldB, newB)));
      changed.push(file);
    }
  }
  return changed;
}

function splitReplace(data: Buffer, oldB: Buffer, newB: Buffer): Buffer[] {
  const parts: Buffer[] = [];
  let start = 0;
  for (;;) {
    const idx = data.indexOf(oldB, start);
    if (idx === -1) break;
    parts.push(data.subarray(start, idx));
    parts.push(newB);
    start = idx + oldB.length;
  }
  parts.push(data.subarray(start));
  return parts;
}

/** Guard: no file under tmpdir may still contain `needle`
 * (the temp path) — a missed embedding would ship a job
 * pointing at a deleted temp dir. Fails as an internal error
 * (a bug). */
export function assertNoPath(tmpdir: string, needle: string): void {
  const needleB = Buffer.from(needle, "utf-8");
  const hits: string[] = [];
  for (const file of allFiles(tmpdir)) {
    if (readFileSync(file).includes(needleB)) hits.push(file);
  }
  if (hits.length > 0) {
    throw new CamwiseError(
      "internal_error",
      `temp outdir path still present in ${hits.join(", ")} after fixup — refusing to publish the job`,
      2,
    );
  }
}

/** Atomically replace outdir with tmpdir (mldxf.py
 * _swap_into_place): move any existing outdir aside first,
 * rename tmpdir in, then delete the backup. A failure
 * mid-swap restores the old dir; a failed run never touches
 * the old dir at all. Two files survive the swap by design:
 * the MCP activity log (V5.11a) is an append-only flight
 * recorder, threads.json (V5.4a) is the anchored
 * discussion, and highlights.json (V5.5) is the agent's
 * pointing — a plan/rerun rewrite of a job dir carries
 * all three over byte-for-byte instead of erasing the record
 * of how the job got there, the conversation about it, or
 * what the agent was pointing at. Threads/highlights then
 * re-resolve against the new job.json or orphan by name;
 * they are never silently re-pointed. */
export function swapIntoPlace(tmpdir: string, outdir: string): void {
  if (existsSync(outdir)) {
    const parent = dirname(resolve(outdir));
    const backup = mkdtempSync(join(parent, `.${basename(outdir)}.backup-`));
    rmSync(backup, { recursive: true, force: true });
    renameSync(outdir, backup);
    try {
      renameSync(tmpdir, outdir);
    } catch (e) {
      renameSync(backup, outdir);
      throw e;
    }
    for (const kept of [ACTIVITY_LOG_FILE, THREADS_FILE, HIGHLIGHTS_FILE]) {
      const prior = join(backup, kept);
      if (existsSync(prior)) copyFileSync(prior, join(outdir, kept));
    }
    rmSync(backup, { recursive: true, force: true });
  } else {
    renameSync(tmpdir, outdir);
  }
}

/** Every file under a dir, sorted by relative posix path
 * (mldxf.py's sorted rglob — component-wise, see
 * compareRelPaths in model/job-store.ts). */
export function allFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) out.push(p);
    }
  };
  walk(root);
  out.sort((a, b) =>
    compareRelPaths(relative(root, a).split(sep).join("/"), relative(root, b).split(sep).join("/")),
  );
  return out;
}

/** outputs (§3.3): every file the job wrote, each with a
 * sha256, sorted by relative path. job.json and the top-level
 * manifest.json are excluded: manifest.json is a byte-identical
 * copy of job.json, so its hash equals job.json's hash, which
 * cannot list itself. The MCP activity log (V5.11a) and
 * threads.json (V5.4a) and highlights.json (V5.5) are
 * excluded too: none is a stage output — recording a hash
 * would stale on the very next tool call / thread reply /
 * highlight and make a discussed job differ from the same
 * job planned by CLI. Plan outputs are byte-unchanged by
 * discussion/pointing except those files themselves. */
export function collectOutputs(jobDir: string): { file: string; sha256: string }[] {
  return allFiles(jobDir)
    .map((p) => relative(jobDir, p).split(sep).join("/"))
    .filter((rel) => rel !== "job.json" && rel !== "manifest.json" && rel !== ACTIVITY_LOG_FILE && rel !== THREADS_FILE && rel !== HIGHLIGHTS_FILE)
    .map((rel) => ({ file: rel, sha256: sha256File(join(jobDir, rel)) }));
}

// ---------------------------------------------------------------- snapshot

export interface CliFlags {
  mode: string;
  only: string;
  minTool: number;
  material: string | null;
  plan: string;
  auto: boolean;
  /** B15: the recorded orientation choice (--orient-choice),
   * null when none was given. */
  orientChoice: string | null;
  parts: string | null;
  pathKind: string;
}

const INIT_HINT = "run 'camwise init' to create it from the shipped examples";

/** Best-effort snapshot of the four home library files
 * (mldxf.py _snapshot_libraries): each entry carries its
 * version where the file has one (machine/tools/clamps;
 * preferences has none), the sha256 of the file bytes, and
 * the validated contents. The snapshot itself is best-effort
 * (absence recorded explicitly, never silently defaulted);
 * the one library the pipeline reads is tools.json as the
 * tool crib (v428toolcrib, loaded in planConfig, where an
 * invalid crib refuses tool_crib_invalid before outputs). */
export function snapshotLibraries(home?: string | null): { libraries: Record<string, LibraryEntry>; home: string | null } {
  const h = home ?? resolveHome();
  const libraries: Record<string, LibraryEntry> = {};
  const specs: [string, string, (home: string) => unknown][] = [
    ["machine", "machine.json", (hh) => loadMachine(hh)],
    ["tools", "tools.json", (hh) => loadTools(hh)],
    ["clamps", "clamps.json", (hh) => loadClamps(hh)],
    ["preferences", "preferences.json", (hh) => loadPreferences(hh)],
  ];
  for (const [key, filename, loader] of specs) {
    const path = join(h, filename);
    let raw: Buffer;
    try {
      raw = readFileSync(path);
    } catch {
      libraries[key] = {
        status: "unavailable",
        detail: `${filename} not found in ${h} — ${INIT_HINT}`,
      };
      continue;
    }
    const sha = sha256Bytes(raw);
    try {
      const data = loader(h);
      libraries[key] = {
        status: "loaded",
        sha256: sha,
        version:
          data !== null && typeof data === "object" && "version" in (data as Record<string, unknown>)
            ? ((data as Record<string, unknown>)["version"] as number | null)
            : null,
        contents: data,
      };
    } catch (e) {
      libraries[key] = {
        status: "invalid",
        sha256: sha,
        detail: e instanceof Error ? e.message : String(e),
      };
    }
  }
  return { libraries, home: h };
}

/** The resolved config for a plan run (mldxf.py
 * _build_config_snapshot): the CLI flags that affect the
 * run, the --config file (path, sha256, contents) when one
 * was given, and the four home library files — plus the
 * precedence order they were resolved in. Returns the
 * snapshot and the machine profile (the loaded machine
 * contents, or null). */
export function buildConfigSnapshot(
  flags: CliFlags,
  configFilePath: string | null,
  configFileContents: unknown,
  home?: string | null,
): { snapshot: ConfigSnapshot; machineProfile: Machine | null } {
  const { libraries, home: resolvedHome } = snapshotLibraries(home);
  let configFile: ConfigSnapshot["config_file"] = null;
  if (configFilePath !== null) {
    const raw = readFileSync(configFilePath);
    configFile = {
      path: configFilePath,
      sha256: sha256Bytes(raw),
      contents: JSON.parse(raw.toString("utf-8")) as unknown,
    };
  }
  const parts =
    flags.pathKind === "multi" && flags.parts !== null ? basename(flags.parts) : null;
  const prefsEntry = libraries["preferences"];
  const prefsContents =
    prefsEntry?.status === "loaded" ? (prefsEntry.contents as Preferences | null) : null;
  const { zZero, source } = effectiveZZero(
    configFile?.contents as RunConfig | null,
    prefsContents,
  );
  // V4.21a: the sheet's grain direction, resolved from the
  // --config file — recorded on the snapshot (and, below, on
  // the job) only when supplied, so a job without grain keeps
  // its snapshot byte-identical to before.
  const grainDirection = effectiveGrainDirection(configFile?.contents as RunConfig | null);
  // F11: the per-layer cut direction, resolved the same way —
  // recorded only when supplied, so a job without a configured
  // direction keeps its snapshot byte-identical to before.
  const cutDirection = effectiveCutDirection(configFile?.contents as RunConfig | null);
  // Per-part grain constraint (v428grainconstraint),
  // resolved the same way — recorded only when supplied.
  const partGrain = effectivePartGrain(configFile?.contents as RunConfig | null);
  // Stock-zero probe (v428stockprobe): config file wins home
  // preferences, explicit false off — recorded only when
  // opted in, so other snapshots stay byte-identical. Raw
  // contents are re-validated inside effectiveStockProbe: a
  // hostile probe config refuses at plan time by name.
  const stockProbe = effectiveStockProbe(
    configFile?.contents as RunConfig | null,
    prefsContents,
  );
  // Flip re-register probe (v428flipprobe): same resolution;
  // hostile tolerance refuses at plan time by name.
  const flipProbe = effectiveFlipProbe(
    configFile?.contents as RunConfig | null,
    prefsContents,
  );
  const snapshot: ConfigSnapshot = {
    precedence: [
      "code defaults (lib/model/config.ts / lib/pipeline/toolplan.ts)",
      "tool crib (home tools.json per-tool defaults, v428toolcrib)",
      "config file (--config; toolplan.tool_overrides win over the crib)",
      "CLI flags",
    ],
    z_zero: zZero,
    z_zero_source: source,
    ...(grainDirection !== null ? { grain_direction: grainDirection } : {}),
    ...(cutDirection !== null ? { cut_direction: cutDirection } : {}),
    ...(partGrain !== null ? { part_grain: partGrain } : {}),
    ...(stockProbe !== null ? { stock_probe: stockProbe } : {}),
    ...(flipProbe !== null ? { flip_probe: flipProbe } : {}),
    cli_flags: {
      mode: flags.mode,
      only: flags.only || "",
      min_tool: flags.minTool,
      material: flags.material,
      plan: flags.plan || "",
      auto: Boolean(flags.auto),
      // B15: recorded only when a choice was given, so a run
      // without one keeps its snapshot byte-identical to before.
      ...(flags.orientChoice !== null ? { orient_choice: flags.orientChoice } : {}),
      parts,
      path: flags.pathKind,
    },
    config_file: configFile,
    home: resolvedHome,
    libraries,
    notes: [
      "preferences.json is recorded for provenance and supplies the Z-zero fallback (docs-v3/z_zero.md); " +
        "nothing else in it affects the run — the run's effective config is code defaults + the tool crib " +
        "(home tools.json per-tool defaults) + the --config file + CLI flags.",
    ],
  };
  const machineEntry = libraries["machine"];
  const machineProfile =
    machineEntry?.status === "loaded" ? (machineEntry.contents as Machine) : null;
  return { snapshot, machineProfile };
}

// ---------------------------------------------------------------- owned / inventory

/** (owned_ids, inventory_recorded, tools_status) from a
 * config snapshot's tools entry (mldxf.py _owned_tool_ids):
 * the ids in the *snapshotted* tools.json, never the live
 * file — so a rerun reproduces the same flags even after the
 * live inventory changes. */
export function ownedToolIds(
  configSnapshot: ConfigSnapshot | Record<string, unknown> | null,
): { ownedIds: Set<string>; inventoryRecorded: boolean; toolsStatus: string | undefined } {
  const snap = (configSnapshot ?? {}) as Record<string, unknown>;
  const libraries = (snap["libraries"] ?? {}) as Record<string, unknown>;
  const toolsEntry = (libraries["tools"] ?? {}) as Record<string, unknown>;
  const status = toolsEntry["status"] as string | undefined;
  if (status !== "loaded") return { ownedIds: new Set(), inventoryRecorded: false, toolsStatus: status };
  const contents = (toolsEntry["contents"] ?? {}) as Record<string, unknown>;
  const entries = (contents["tools"] ?? []) as unknown[];
  const ids = new Set<string>();
  for (const e of entries) {
    if (typeof e === "object" && e !== null && typeof (e as Record<string, unknown>)["id"] === "string") {
      ids.add((e as Record<string, unknown>)["id"] as string);
    }
  }
  return { ownedIds: ids, inventoryRecorded: ids.size > 0, toolsStatus: "loaded" };
}

/** Add owned: true/false to every tool entry in every plan
 * of the job (mldxf.py _annotate_owned): tool_plan.plans
 * (all of them, not just Plan A) and per-part plans if the
 * manifest carries any (parts[].tool_plan). A tool id absent
 * from the inventory is owned: false. Ranking and times are
 * untouched — display data only. Returns the number of tools
 * annotated. */
export function annotateOwned(job: Record<string, unknown>, ownedIds: Set<string>): number {
  let total = 0;
  const annotatePlan = (plan: unknown): void => {
    if (typeof plan !== "object" || plan === null) return;
    const tools = (plan as Record<string, unknown>)["tools"];
    if (!Array.isArray(tools)) return;
    for (const tool of tools) {
      if (typeof tool === "object" && tool !== null) {
        (tool as Record<string, unknown>)["owned"] = ownedIds.has(
          (tool as Record<string, unknown>)["id"] as string,
        );
        total += 1;
      }
    }
  };
  const toolPlan = (job["tool_plan"] ?? {}) as Record<string, unknown>;
  for (const plan of (toolPlan["plans"] as unknown[]) ?? []) annotatePlan(plan);
  for (const part of (job["parts"] as unknown[]) ?? []) {
    if (typeof part !== "object" || part === null) continue;
    const ptp = (part as Record<string, unknown>)["tool_plan"];
    if (typeof ptp === "object" && ptp !== null) {
      const plans = (ptp as Record<string, unknown>)["plans"];
      if (Array.isArray(plans)) {
        for (const plan of plans) annotatePlan(plan);
      } else if (Array.isArray((ptp as Record<string, unknown>)["tools"])) {
        annotatePlan(ptp);
      }
    }
  }
  return total;
}

/** The STOCK PROBE flag/report line (v428stockprobe): the
 * configured cycle in one line — kind, axes, corner, frame,
 * compensation, offset-update method with its unproven
 * label. Derived from the snapshot config only, so it is
 * rerun-stable; absent config emits nothing anywhere. */
export function stockProbeFlag(cfg: {
  kind: string; axes: string[]; corner: string; z_zero: string;
  offset_update: string; feed_mm_min: number;
  stylus_radius_mm?: number; plate_thickness_mm?: number;
}): string {
  const compensation = [
    ...(cfg.axes.some((a) => a !== "z")
      ? [`stylus radius ${cfg.stylus_radius_mm} mm`]
      : []),
    ...(cfg.axes.includes("z")
      ? [`plate ${cfg.plate_thickness_mm} mm`]
      : []),
  ].join(", ");
  return (
    `STOCK PROBE: ${cfg.kind} ${cfg.axes.join("/")} at ${cfg.corner.replace("_", "-")} corner, ` +
    `z-zero ${cfg.z_zero}, feed ${cfg.feed_mm_min} mm/min, ${compensation}; ` +
    `offset update ${cfg.offset_update}` +
    (cfg.offset_update === "g10_l20_1"
      ? " (UNPROVEN on this machine — dry-run the probe program before trusting G54)"
      : " (operator sets DRO at each M0 gate)") +
    `; probe program posts beside the cutting .nc at gcode time`
  );
}

/** The FLIP PROBE flag/report line (v428flipprobe). */
export function flipProbeFlag(cfg: { tolerance_mm: number }): string {
  return (
    `FLIP PROBE: side-B re-register probe, tolerance ${cfg.tolerance_mm} mm; ` +
    `after the flip, run the re-register program before side B cuts and confirm ` +
    `every touch reads expected +/- ${cfg.tolerance_mm} mm at its M0 gate ` +
    `(out-of-tolerance/missed = re-seat on dowels/fence and re-run, never cut); ` +
    `program posts beside the side-B .nc at gcode time`
  );
}

/** The inventory section appended to report.md during
 * assembly (mldxf.py _inventory_report_lines). Derived from
 * the snapshot only, so it is rerun-stable. */
export function inventoryReportLines(
  job: Record<string, unknown>,
  inventoryRecorded: boolean,
  toolsStatus: string | undefined,
): string[] {
  const lines: string[] = ["", "## Tool inventory (advisory — never constraining)", ""];
  const toolPlan = (job["tool_plan"] ?? {}) as Record<string, unknown>;
  const plans = (toolPlan["plans"] as Record<string, unknown>[]) ?? [];
  if (!inventoryRecorded) {
    let reason: string;
    if (toolsStatus === "loaded") {
      reason = "No tool inventory recorded yet (tools.json is empty)";
    } else if (toolsStatus === "invalid") {
      reason = "The tool inventory in this job's config snapshot could not be read (tools.json is invalid)";
    } else {
      reason = "No tool inventory was available when this job was planned (tools.json missing or unreadable)";
    }
    lines.push(
      `${reason}, so ownership is unknown for every tool — all tools show owned: false in job.json and the plan is exactly as in V1 (ranking and times unchanged).`,
      "",
      "Record the tools you own (MLDXF_HOME/tools.json, or the Tools tab in the web UI) and re-run to see owned vs not-owned here.",
    );
    return lines;
  }
  lines.push(
    'Tools are shown owned-first in each plan; a tool marked "not in your inventory — check before you cut" is flagged, never dropped and never a failure — the plan still stands.',
    "",
  );
  for (const plan of plans) {
    const tools = (plan["tools"] as Record<string, unknown>[]) ?? [];
    const ordered = [...tools].sort((a, b) =>
      (a["owned"] === true ? 0 : 1) - (b["owned"] === true ? 0 : 1),
    );
    const rendered = ordered.map((t) => {
      const name = (t["name"] as string) ?? (t["id"] as string) ?? "?";
      return t["owned"]
        ? `${name} (owned)`
        : `${name} (not in your inventory — check before you cut)`;
    });
    const minutes = ((plan["total_seconds"] as number) ?? 0) / 60.0;
    lines.push(
      `- Plan ${plan["id"] ?? "?"}: ${rendered.join("; ")} — ${tools.length} tool(s), ` +
        `${plan["tool_changes"] ?? 0} change(s), ${minutes.toFixed(1)} min`,
    );
  }
  if (plans.length > 0) lines.push("");
  return lines;
}

/** 'unknown' | 'empty' | 'recorded' — whether the manifest
 * carries owned info and whether an inventory was recorded
 * behind it (mldxf.py _inventory_state). */
export function inventoryState(manifest: Record<string, unknown>): "unknown" | "empty" | "recorded" {
  const toolPlan = (manifest["tool_plan"] ?? {}) as Record<string, unknown>;
  const plans = (toolPlan["plans"] as Record<string, unknown>[]) ?? [];
  const hasOwned = plans.some((p) =>
    ((p["tools"] as Record<string, unknown>[]) ?? []).some(
      (t) => typeof t === "object" && t !== null && "owned" in t,
    ),
  );
  if (!hasOwned) return "unknown";
  const snapshot = manifest["config_snapshot"];
  if (typeof snapshot === "object" && snapshot !== null) {
    const { inventoryRecorded } = ownedToolIds(snapshot as ConfigSnapshot);
    return inventoryRecorded ? "recorded" : "empty";
  }
  const anyOwned = plans.some((p) =>
    ((p["tools"] as Record<string, unknown>[]) ?? []).some((t) => t["owned"] === true),
  );
  return anyOwned ? "recorded" : "empty";
}

/** (text, n_unowned) — a plan's tools for human display
 * (mldxf.py _display_tools): owned first (stable — original
 * relative order kept inside each group), owned marked
 * "(owned)", not-owned marked "(not in your inventory —
 * check before you cut)". */
export function displayTools(plan: Record<string, unknown>): { text: string; nUnowned: number } {
  const tools = (plan["tools"] as Record<string, unknown>[]) ?? [];
  const ordered = [...tools].sort((a, b) =>
    (a["owned"] === true ? 0 : 1) - (b["owned"] === true ? 0 : 1),
  );
  const parts: string[] = [];
  let nUnowned = 0;
  for (const t of ordered) {
    const name = (t["name"] as string) ?? (t["id"] as string) ?? "?";
    if (t["owned"]) {
      parts.push(`${name} (owned)`);
    } else {
      parts.push(`${name} (not in your inventory — check before you cut)`);
      nUnowned += 1;
    }
  }
  return { text: parts.join(" + "), nUnowned };
}

// ---------------------------------------------------------------- plan totals

/** Inject total_seconds into every plan of a publishable job
 * object (the TS Plan type derives it, never stores it —
 * model/job.ts planTotalSeconds; the assembled file must
 * carry it, as the Python job does). Operates on a plain
 * object (the publishable copy), never on the typed Job. */
export function injectPlanTotals(job: Record<string, unknown>): void {
  const inject = (plan: unknown): void => {
    if (typeof plan !== "object" || plan === null) return;
    const p = plan as Record<string, unknown>;
    const cutting = p["cutting_seconds"];
    const change = p["change_seconds"];
    if (typeof cutting === "number" && typeof change === "number") {
      p["total_seconds"] = cutting + change;
    }
  };
  const toolPlan = (job["tool_plan"] ?? {}) as Record<string, unknown>;
  for (const plan of (toolPlan["plans"] as unknown[]) ?? []) inject(plan);
  for (const part of (job["parts"] as unknown[]) ?? []) {
    if (typeof part !== "object" || part === null) continue;
    const ptp = (part as Record<string, unknown>)["tool_plan"];
    if (typeof ptp === "object" && ptp !== null) {
      const plans = (ptp as Record<string, unknown>)["plans"];
      if (Array.isArray(plans)) {
        for (const plan of plans) inject(plan);
      } else {
        inject(ptp);
      }
    }
  }
}

// ---------------------------------------------------------------- assembly

export interface AssembleInput {
  /** The resolved run config (for the flat manifest.txt's
   * toolplan settings). */
  config: ResolvedConfig;
  /** The temp sibling dir holding the finished stages run. */
  tmpdir: string;
  /** The final job id (the outdir's basename). */
  jobId: string;
  /** The STEP path as given on the command line. */
  sourceStep: string;
  sourceStepSha256: string;
  inputsEmbedded: boolean;
  configSnapshot: ConfigSnapshot;
  machineProfile: Machine | null;
  /** The source STEP file to embed (null when --no-embed). */
  stepSource: string | null;
  /** The parts.json file to embed (multi only, null otherwise). */
  partsSource: string | null;
}

/** Turn a finished stages run in tmpdir into a v3 job
 * (mldxf.py _assemble_job, multi-shaped): write inputs/,
 * annotate owned, append the inventory section to report.md,
 * collect outputs, and publish job.json + manifest.json as
 * byte-identical canonical JSON. Returns the publishable job
 * object (with total_seconds injected — the same object the
 * --json envelope carries). The caller owns the swap into
 * place. */
export function assembleJob(
  job: Job,
  input: AssembleInput,
): Record<string, unknown> {
  const tmpdir = input.tmpdir;
  // The publishable object is a plain copy of the Job: the
  // typed Job never stores total_seconds, and the assembly
  // overrides the temp-dir job_id / created_at with the
  // final run's values.
  const published: Record<string, unknown> = JSON.parse(JSON.stringify(job)) as Record<string, unknown>;
  // Publish seam (v426producerstatsseams): the JSON clone is a
  // verbatim copy — sanitize the published layers' ests so
  // job.json/manifest.json never carry hostile vcarve stats.
  // The caller's Job is not rewritten.
  for (const L of (published["layers"] as { est?: unknown }[] | undefined) ?? []) {
    if (L.est !== null && typeof L.est === "object") {
      sanitizeVCarveStatsInPlace(L.est as Parameters<typeof sanitizeVCarveStatsInPlace>[0]);
    }
  }
  published["job_version"] = 2;
  published["job_id"] = input.jobId;
  published["cli_version"] = CAMWISE_VERSION;
  published["created_at"] = nowIso();
  published["source_step"] = input.sourceStep;
  published["source_step_sha256"] = input.sourceStepSha256;
  published["inputs_embedded"] = input.inputsEmbedded;
  published["config_snapshot"] = input.configSnapshot;
  published["machine_profile"] = input.machineProfile;
  published["z_zero"] = input.configSnapshot.z_zero;
  // V4.21a: the snapshot is the authority at assembly (the
  // z_zero precedent) — the job's grain comes from it, not
  // from the stages-built Job, so both agree by construction.
  if (input.configSnapshot.grain_direction !== undefined) {
    published["grain_direction"] = input.configSnapshot.grain_direction;
  }
  // F11: the job's cut direction comes from the snapshot the
  // same way — recorded only when the run configured one.
  if (input.configSnapshot.cut_direction !== undefined) {
    published["cut_direction"] = input.configSnapshot.cut_direction;
  }
  // Stock-zero probe (v428stockprobe): job record + flag
  // from the snapshot, only when opted in.
  if (input.configSnapshot.stock_probe !== undefined) {
    published["stock_probe"] = input.configSnapshot.stock_probe;
    const flags = Array.isArray(published["flags"]) ? published["flags"] as string[] : [];
    if (!flags.some((f) => f.startsWith("STOCK PROBE"))) {
      flags.push(stockProbeFlag(input.configSnapshot.stock_probe));
    }
    published["flags"] = flags;
  }
  if (input.configSnapshot.flip_probe !== undefined) {
    published["flip_probe"] = input.configSnapshot.flip_probe;
    const flags = Array.isArray(published["flags"]) ? published["flags"] as string[] : [];
    if (!flags.some((f) => f.startsWith("FLIP PROBE"))) {
      flags.push(flipProbeFlag(input.configSnapshot.flip_probe));
    }
    published["flags"] = flags;
  }
  published["workholding"] = null;

  const inputsDir = join(tmpdir, "inputs");
  mkdirSync(inputsDir, { recursive: true });
  if (input.inputsEmbedded && input.stepSource !== null) {
    copyFileSync(input.stepSource, join(inputsDir, "input.step"));
  }
  if (input.partsSource !== null) {
    copyFileSync(input.partsSource, join(inputsDir, "parts.json"));
  }
  writeFileSync(join(inputsDir, "config.json"), canonicalJsonBytes(input.configSnapshot));

  const { ownedIds, inventoryRecorded, toolsStatus } = ownedToolIds(input.configSnapshot);
  annotateOwned(published, ownedIds);
  injectPlanTotals(published);
  const reportPath = join(tmpdir, "report.md");
  if (existsSync(reportPath)) {
    let text = readFileSync(reportPath, "utf-8");
    if (text !== "" && !text.endsWith("\n")) text += "\n";
    const section = inventoryReportLines(published, inventoryRecorded, toolsStatus);
    if (input.configSnapshot.stock_probe !== undefined) {
      section.push(
        "", "## Stock probe (zeroing)", "",
        `- ${stockProbeFlag(input.configSnapshot.stock_probe)}`,
        "- Run the probe program before the cutting program; confirm every touch at its M0 gate. Record the old G54 first — recovery is restore-or-re-run (setup packet carries the touch points).",
      );
    }
    if (input.configSnapshot.flip_probe !== undefined) {
      section.push(
        "", "## Flip probe (side-B re-register)", "",
        `- ${flipProbeFlag(input.configSnapshot.flip_probe)}`,
        "- Run the re-register program after flipping onto the dowels/fence and before the side-B cutting program; confirm every touch in tolerance at its M0 gate (setup packet carries expected readings).",
      );
    }
    writeFileSync(reportPath, `${text}${section.join("\n")}\n`);
  }
  published["outputs"] = collectOutputs(tmpdir);
  writeCanonicalJsonFile(join(tmpdir, "job.json"), published);
  copyFileSync(join(tmpdir, "job.json"), join(tmpdir, "manifest.json"));
  return published;
}

/** The flat single-part job (job_model_v3.md §8):
 * parts/layout/spacing/registration_pins/usable_area_mm/
 * toolpaths/gcode/sim/clamp_margin_mm are ABSENT (not null)
 * and the part's fields sit at the top level (z_top, stock,
 * holes, pocket_count, post_process) with unprefixed layers
 * (no `part` field on a layer). The per-part manifest
 * supplies post_process + suggested_material; the per-part
 * report.md becomes the top-level report (copied up before
 * the inventory section is appended); the per-part DXF
 * becomes the top-level DXF; manifest.txt (+ the plan
 * fallbacks) are regenerated unprefixed from the chosen
 * plan; the parts/ dir is removed. */
export function assembleSinglePart(
  job: Job,
  partManifest: PartManifest,
  input: AssembleInput,
  /** In dxf mode the flat job carries no manifest at all:
   * the DXF + report.md are copied up, parts/ is dropped,
   * and nothing is published (no manifest.txt, no inputs/,
   * no job.json / manifest.json). */
  mode: "full" | "dxf" | "manifest" = "full",
): Record<string, unknown> {
  const tmpdir = input.tmpdir;
  const part = job.parts[0]!;
  const prefix = `${part.name}__`;
  // The flat layers are the Job's (plan-ordered) layers with
  // the single prefix stripped and the `part` field dropped.
  // depends_on names a layer in the same part, so it takes
  // the strip too — Python's flat layer carries
  // depends_on 'POCKET_D5.00', not the prefixed name (the
  // conversion's multi path prefixes it; the flat assembly
  // must strip it back).
  const flatLayers = (job.layers as unknown as Record<string, unknown>[]).map((L) => {
    const { part: _dropped, layer, depends_on, ...rest } = L as Record<string, unknown> & {
      layer: string;
      depends_on?: string;
    };
    void _dropped;
    // Flat-copy seam (v426producerstatsseams): clone + sanitize
    // the est so the published flat job carries no hostile
    // vcarve stats and the caller's Job is not rewritten.
    const flatEst =
      rest["est"] !== null && typeof rest["est"] === "object"
        ? { ...(rest["est"] as Record<string, unknown>) }
        : rest["est"];
    if (flatEst !== null && typeof flatEst === "object") {
      sanitizeVCarveStatsInPlace(flatEst as Parameters<typeof sanitizeVCarveStatsInPlace>[0]);
    }
    const flat: Record<string, unknown> = {
      ...rest,
      ...(flatEst !== undefined ? { est: flatEst } : {}),
      layer: typeof layer === "string" && layer.startsWith(prefix) ? layer.slice(prefix.length) : layer,
    };
    if (typeof depends_on === "string") {
      flat.depends_on = depends_on.startsWith(prefix) ? depends_on.slice(prefix.length) : depends_on;
    }
    return flat;
  });
  const flatToolPlan = JSON.parse(JSON.stringify(job.tool_plan)) as ToolPlan;
  for (const plan of flatToolPlan.plans) {
    for (const entry of plan.layers) {
      if (entry.layer.startsWith(prefix)) entry.layer = entry.layer.slice(prefix.length);
    }
  }
  const flat: Record<string, unknown> = {
    job_version: 2,
    job_id: input.jobId,
    cli_version: CAMWISE_VERSION,
    created_at: nowIso(),
    source_step: input.sourceStep,
    source_step_sha256: input.sourceStepSha256,
    units: "mm",
    config_snapshot: input.configSnapshot,
    z_zero: input.configSnapshot.z_zero,
    // V4.21a: the flat job carries the grain like the multi
    // job (emitted only when supplied).
    ...(input.configSnapshot.grain_direction !== undefined
      ? { grain_direction: input.configSnapshot.grain_direction }
      : {}),
    // F11: the flat job carries the cut direction the same way.
    ...(input.configSnapshot.cut_direction !== undefined
      ? { cut_direction: input.configSnapshot.cut_direction }
      : {}),
    // Stock-zero probe (v428stockprobe): flat job carries it
    // like the multi job, flag included, only when opted in.
    ...(input.configSnapshot.stock_probe !== undefined
      ? { stock_probe: input.configSnapshot.stock_probe }
      : {}),
    ...(input.configSnapshot.flip_probe !== undefined
      ? { flip_probe: input.configSnapshot.flip_probe }
      : {}),
    material: job.material,
    layers: flatLayers,
    flags: [
      ...job.flags,
      ...(input.configSnapshot.stock_probe !== undefined &&
          !job.flags.some((f) => f.startsWith("STOCK PROBE"))
        ? [stockProbeFlag(input.configSnapshot.stock_probe)]
        : []),
      ...(input.configSnapshot.flip_probe !== undefined &&
          !job.flags.some((f) => f.startsWith("FLIP PROBE"))
        ? [flipProbeFlag(input.configSnapshot.flip_probe)]
        : []),
    ],
    // B15: the recorded orientation answer rides the flat job
    // like the multi job (emitted only when auto-orient was
    // ambiguous — a job without one is byte-identical to before).
    ...(job.orientation_choice !== undefined
      ? { orientation_choice: job.orientation_choice }
      : {}),
    cut_order: job.cut_order,
    inputs_embedded: input.inputsEmbedded,
    machine_profile: input.machineProfile,
    workholding: null,
    z_top: partManifest.z_top,
    stock: partManifest.stock,
    holes: partManifest.holes,
    pocket_count: partManifest.pocket_count,
    // Second-side census (v428bottomcensus), conditional.
    ...(partManifest.bottom_features ? { bottom_features: partManifest.bottom_features } : {}),
    post_process: partManifest.post_process,
    suggested_material: partManifest.suggested_material,
    tool_plan: flatToolPlan,
  };

  // The per-part artifacts become the top-level ones: the
  // per-part report.md is the report, the per-part DXF is
  // the DXF (already unprefixed), and manifest.txt (+ the
  // plan fallbacks) are regenerated unprefixed from the
  // chosen plan. The parts/ dir goes away.
  const partDir = join(tmpdir, "parts", part.name);
  const stem = basename(input.sourceStep).replace(/\.step$/i, "");
  if (existsSync(join(partDir, "report.md"))) {
    copyFileSync(join(partDir, "report.md"), join(tmpdir, "report.md"));
    if (flatToolPlan.plans.length > 0) {
      // The per-part report was written before the plan ran:
      // its Layers list is in no-plan order and it carries no
      // tool-plan section. Python's single-part report is
      // written after the plan — layers in cut order, then the
      // plan section before Holes. Reorder the layer lines to
      // the flat plan order and splice the section in (the
      // flat plan's names are already stripped, like the
      // report's). The multi path needs no such surgery: its
      // merged report is built after the plan by buildReport.
      const flatChosen =
        flatToolPlan.plans.find((p) => p.id === job.tool_plan.chosen) ?? flatToolPlan.plans[0]!;
      const reportPlans = [
        flatChosen,
        ...flatToolPlan.plans.filter((p) => p.id !== flatChosen.id),
      ];
      const flatOrder = new Map(
        flatLayers.map((L, i) => [String((L as Record<string, unknown>)["layer"]), i]),
      );
      const lines = readFileSync(join(tmpdir, "report.md"), "utf-8").split("\n");
      const layersIdx = lines.findIndex((l) => l.startsWith("Layers ("));
      const holesIdx = lines.findIndex((l) => l.startsWith("Holes ("));
      if (layersIdx >= 0 && holesIdx > layersIdx) {
        const layerLineIdx: number[] = [];
        for (let i = layersIdx + 1; i < holesIdx; i++) {
          if (lines[i]!.startsWith("- ")) layerLineIdx.push(i);
        }
        const layerName = (line: string): string => line.slice(2).split(":")[0]!;
        const sorted = [...layerLineIdx].sort((a, b) => {
          const oa = flatOrder.get(layerName(lines[a]!)) ?? 1e9;
          const ob = flatOrder.get(layerName(lines[b]!)) ?? 1e9;
          return oa - ob;
        });
        const sortedLines = sorted.map((i) => lines[i]!);
        layerLineIdx.forEach((idx, k) => {
          lines[idx] = sortedLines[k]!;
        });
        const planLines = formatToolPlanReport({ plans: reportPlans, error: job.tool_plan.error });
        lines.splice(
          holesIdx,
          0,
          "Tool plan (recommendations from standard sizes — review against your VCarve library):",
          ...planLines,
          "",
        );
        writeFileSync(join(tmpdir, "report.md"), lines.join("\n"));
      }
    }
  }
  if (existsSync(join(partDir, `${part.name}.dxf`))) {
    copyFileSync(join(partDir, `${part.name}.dxf`), join(tmpdir, `${stem}.dxf`));
  }
  // manifest.txt, regenerated unprefixed (the conversion
  // wrote the prefixed merge; the flat job carries the
  // classifier's unprefixed layers). The plan's layers are
  // the flat layers above; the settings come from the
  // resolved config the run used.
  const toolPlan = job.tool_plan;
  const settings = toolplanSettings(input.config.toolplan, input.config.cut_direction, input.config.grain_direction, input.config.tool_crib, input.config.dogbone_relief);
  const flatLayersForTxt = flatLayers as unknown as Parameters<typeof manifestTxt>[1];
  if (mode !== "dxf" && toolPlan.plans.length > 0) {
    // manifestTxt looks the plan's layers up by name, so the
    // FLAT plan (its layer names stripped, like the flat
    // layers) is what renders — the Job's plan still carries
    // the single prefix on its layer names.
    const flatChosen =
      flatToolPlan.plans.find((p) => p.id === toolPlan.chosen) ?? flatToolPlan.plans[0] ?? null;
    if (flatChosen !== null) {
      // B7 (M3 follow-up): a zero-depth facing is known at plan
      // time — carry its generator skip in the plan-time manifest
      // (manifestTxt's 6th parameter), or the toolpaths-time
      // rewrite adds it and the manifest changes after the plan
      // (v25 test 14 byte-identity). The detail matches the
      // generator's exactly, so the merge dedupes it. The flat
      // layers are unprefixed; the single part's top is the
      // fallback when a layer names no (matching) part.
      const genSkipped = zeroDepthFacingSkips(
        flatLayersForTxt,
        facingStockTopMm(job.material?.thickness ?? null, flatLayersForTxt, job.parts),
        job.parts,
        job.parts.length === 1 ? (job.parts[0]?.z_top ?? null) : null,
      );
      // F13: recompute the # overcut: lines from the flat DXF
      // when it exists; in manifest mode there is no DXF, so
      // carry the conversion's prefixed lines across, stripped
      // of the single part's prefix, rather than dropping them.
      const flatDxfPath = join(tmpdir, `${stem}.dxf`);
      const flatEnts = existsSync(flatDxfPath)
        ? extractEntities(decodeDxfBytes(readFileSync(flatDxfPath)))
        : null;
      const carriedOvercut = (file: string): string[] => {
        const path = join(tmpdir, file);
        if (!existsSync(path)) return [];
        const strip = (name: string): string =>
          name.startsWith(prefix) ? name.slice(prefix.length) : name;
        return readFileSync(path, "utf-8")
          .split("\n")
          .filter((line) => line.startsWith("# overcut: "))
          .map((line) => {
            const fields = line.slice("# overcut: ".length).split("|");
            fields[0] = strip(fields[0]!);
            if (fields[1]?.startsWith("into=")) {
              fields[1] = `into=${fields[1].slice(5).split(",").map(strip).join(",")}`;
            }
            return `# overcut: ${fields.join("|")}`;
          });
      };
      const overcutFor = (plan: typeof flatChosen, file: string): string[] =>
        flatEnts
          ? stepOvercutManifestLines(plan, flatLayersForTxt, flatEnts)
          : carriedOvercut(file);
      writeFileSync(
        join(tmpdir, "manifest.txt"),
        manifestTxt(flatChosen, flatLayersForTxt, `${stem}.dxf`, settings, job.flags, genSkipped, overcutFor(flatChosen, "manifest.txt")),
      );
      for (const pl of flatToolPlan.plans) {
        if (pl.id !== flatChosen.id) {
          writeFileSync(
            join(tmpdir, `manifest_plan_${pl.id}.txt`),
            manifestTxt(pl, flatLayersForTxt, `${stem}.dxf`, settings, job.flags, genSkipped, overcutFor(pl, `manifest_plan_${pl.id}.txt`)),
          );
        }
      }
    }
  } else if (mode !== "dxf") {
    writeFileSync(
      join(tmpdir, "manifest.txt"),
      `# dxf: ${stem}.dxf\n` +
        flatLayersForTxt
          .map(
            (L) =>
              `${L.layer}|${L.operation}|${pyFormatFixed(L.start_depth, 3)}|${pyFormatFixed(L.cut_depth, 3)}|${(L as unknown as Record<string, unknown>)["part"] ?? ""}`,
          )
          .join("\n") +
        "\n",
    );
  }
  rmSync(join(tmpdir, "parts"), { recursive: true, force: true });

  // The common assembly on the flat object: inputs/,
  // owned, inventory section, outputs, canonical publish.
  // (The flat object is assembled by the same steps as the
  // multi job, minus the Job-shaped fields.) In dxf mode
  // there is no job to publish — the flat object is returned
  // for the caller's counts only.
  if (mode === "dxf") return flat;
  const inputsDir = join(tmpdir, "inputs");
  mkdirSync(inputsDir, { recursive: true });
  if (input.inputsEmbedded && input.stepSource !== null) {
    copyFileSync(input.stepSource, join(inputsDir, "input.step"));
  }
  if (input.partsSource !== null) {
    copyFileSync(input.partsSource, join(inputsDir, "parts.json"));
  }
  writeFileSync(join(inputsDir, "config.json"), canonicalJsonBytes(input.configSnapshot));
  const { ownedIds, inventoryRecorded, toolsStatus } = ownedToolIds(input.configSnapshot);
  annotateOwned(flat, ownedIds);
  injectPlanTotals(flat);
  const reportPath = join(tmpdir, "report.md");
  if (existsSync(reportPath)) {
    let text = readFileSync(reportPath, "utf-8");
    if (text !== "" && !text.endsWith("\n")) text += "\n";
    const section = inventoryReportLines(flat, inventoryRecorded, toolsStatus);
    writeFileSync(reportPath, `${text}${section.join("\n")}\n`);
  }
  flat["outputs"] = collectOutputs(tmpdir);
  writeCanonicalJsonFile(join(tmpdir, "job.json"), flat);
  copyFileSync(join(tmpdir, "job.json"), join(tmpdir, "manifest.json"));
  return flat;
}

/** The outdir string the original run recorded, recovered
 * from a per-part manifest's source_step
 * (<outdir>/parts/<name>.step) (mldxf.py
 * _rerun_fixup_target), so a rerun invoked with a different
 * path form still reproduces the recorded paths byte-for-byte.
 * Falls back to the job dir as given. */
export function rerunFixupTarget(jobDir: string): string {
  const partsDir = join(jobDir, "parts");
  if (existsSync(partsDir)) {
    const names = readdirSync(partsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    for (const name of names) {
      const manPath = join(partsDir, name, "manifest.json");
      if (!existsSync(manPath)) continue;
      try {
        const data = JSON.parse(readFileSync(manPath, "utf-8")) as Record<string, unknown>;
        const src = data["source_step"];
        if (typeof src === "string" && src !== "") {
          return dirname(dirname(src));
        }
      } catch {
        continue;
      }
    }
  }
  return jobDir;
}

// ---------------------------------------------------------------- publish / motion / report

/** Validate a merged job (the V3.2 pattern) and publish it
 * as job.json + manifest.json (byte-identical)
 * (mldxf.py _publish_job_validated). A failed validation
 * means the writer and the schema disagree, so the old job
 * is left untouched and the failure is an internal error
 * (exit 2). */
export async function publishJobValidated(
  jobDir: string,
  job: Record<string, unknown>,
  /** The error name when the validator fails without naming
   * one (mldxf.py: cmd_toolpaths uses "toolpaths_invalid",
   * cmd_sim "sim_invalid", cmd_gcode "gcode_invalid"). */
  defaultError: string = "gcode_invalid",
): Promise<void> {
  const tmp = join(tmpdir(), `camwise_validate_${process.pid}_${Date.now()}.json`);
  try {
    // Streamed (v428kookabusgcodeoom): the canonical bytes of
    // a 1.5M-move job are 188 MB; they go to the temp file in
    // chunks and are copied into place, never held as a
    // string (plus sortDeep copy) beside the job.
    writeCanonicalJsonFile(tmp, job);
    // Validated in-process (V4.10): a validation failure is
    // an internal error (exit 2) whatever the validator named
    // it, and the caller's default name applies when the body
    // names none.
    const vbody = validateJobEnvelope(tmp);
    if (vbody["ok"] !== true) {
      const name = typeof vbody["error"] === "string" ? vbody["error"] : defaultError;
      const message = typeof vbody["message"] === "string" ? vbody["message"] : "no detail";
      throw new CamwiseError(
        name as CamwiseError["errorName"],
        `job failed job-model validation (a writer/schema disagreement, not a user mistake): ${message}`,
        2,
      );
    }
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  copyFileSync(tmp, join(jobDir, "job.json"));
  copyFileSync(tmp, join(jobDir, "manifest.json"));
  rmSync(tmp, { force: true });
}

/** Canonical bytes of a toolpaths section minus the derived
 * motion fields (mldxf.py _toolpaths_identity_bytes, V3.14).
 * Motion is a deterministic function of the moves, so it
 * carries no identity of its own: the rerun comparison guards
 * the moves, and a pre-V3.14 job (no motion recorded) must
 * still rerun clean against a regenerated section that
 * carries it. */
export function toolpathsIdentityBytes(
  section: Record<string, unknown> | null | undefined,
): string {
  const stripped: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(section ?? {})) {
    if (k !== "motion_time_s" && k !== "motion_by_tool" && k !== "motion_by_operation") {
      stripped[k] = v;
    }
  }
  const chunks: string[] = [];
  streamCanonicalJson((c) => chunks.push(c), stripped);
  return chunks.join("");
}

/** Recompute the derived motion fields from the toolpaths as
 * they sit now (mldxf.py _refresh_toolpaths_motion) and store
 * them on the in-memory job. A silent no-op when there are no
 * toolpaths or the recomputation fails — the stale fields are
 * left alone, so the validator still fails honestly. */
export async function refreshToolpathsMotion(
  jobDir: string,
  job: Record<string, unknown>,
): Promise<void> {
  const tp = job["toolpaths"];
  if (typeof tp !== "object" || tp === null) return;
  if (!Array.isArray((tp as Record<string, unknown>)["operations"])) return;
  let body: Record<string, unknown>;
  try {
    // In-memory (v428kookabusgcodeoom): the caller holds the
    // job; re-reading job.json was a second full parse.
    body = cuttimeForJob(job, false, jobDir);
  } catch {
    return;
  }
  if (body["ok"] !== true) return;
  const t = tp as Record<string, unknown>;
  if (typeof body["motion_time_s"] === "number") t["motion_time_s"] = body["motion_time_s"];
  if (typeof body["motion_by_tool"] === "object" && body["motion_by_tool"] !== null) {
    t["motion_by_tool"] = body["motion_by_tool"];
  }
  if (typeof body["motion_by_operation"] === "object" && body["motion_by_operation"] !== null) {
    t["motion_by_operation"] = body["motion_by_operation"];
  }
}

/** The plan the toolpaths were generated from
 * (mldxf.py _chosen_plan_for_toolpaths): the toolpaths'
 * plan, falling back to the chosen plan, then plans[0]. */
export function chosenPlanForToolpaths(
  job: Record<string, unknown>,
): Record<string, unknown> | null {
  const tp = (job["toolpaths"] ?? {}) as Record<string, unknown>;
  const toolPlan = (job["tool_plan"] ?? {}) as Record<string, unknown>;
  const plans = (toolPlan["plans"] as Record<string, unknown>[]) ?? [];
  if (plans.length === 0) return null;
  const want = (tp["plan"] as string) ?? (toolPlan["chosen"] as string);
  for (const p of plans) {
    if (p["id"] === want) return p;
  }
  return plans[0]!;
}

/** The estimate-vs-motion lines (mldxf.py
 * _toolpaths_motion_lines, V3.14), shared by `camwise job`
 * and report.md so both print the same words. [] when the
 * job has no toolpaths; when the toolpaths predate V3.14 (no
 * motion recorded) it says so instead of inventing a number. */
export function toolpathsMotionLines(job: Record<string, unknown>, indent = ""): string[] {
  const tp = job["toolpaths"];
  if (tp === null || tp === undefined) return [];
  const t = tp as Record<string, unknown>;
  const motion = t["motion_time_s"];
  if (motion === null || motion === undefined) {
    return [
      `${indent}motion time: not recorded — this job's toolpaths predate V3.14; re-run \`camwise toolpaths\` to measure it`,
    ];
  }
  const m = motion as number;
  const lines: string[] = [
    `${indent}motion time (measured from the toolpaths): ${m.toFixed(1)} s (${(m / 60.0).toFixed(1)} min) — feed/plunge per move, arcs by true length, rapids at 50 mm/s`,
  ];
  const byTool = (t["motion_by_tool"] ?? {}) as Record<string, number>;
  const toolEntries = Object.entries(byTool).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (toolEntries.length > 0) {
    lines.push(
      `${indent}  by tool: ` + toolEntries.map(([k, s]) => `${k} ${s.toFixed(1)} s`).join(", "),
    );
  }
  const plan = chosenPlanForToolpaths(job);
  if (plan !== null) {
    const cut = Number(plan["cutting_seconds"] ?? 0);
    const total = Number(plan["total_seconds"] ?? 0);
    const changes = Number(plan["tool_changes"] ?? 0);
    // B24: the change cost is the plan's own effective rate (300 s
    // by default), not the old 120 s wall clock — the fallback only
    // fires for a plan that predates the field.
    const rate = Number(plan["tool_change_seconds"] ?? 300);
    const changeS = Number(plan["change_seconds"] ?? changes * rate);
    const delta = m - cut;
    const pct = cut !== 0 ? (100.0 * delta) / cut : 0.0;
    const fmt = (n: number): string => {
      const s = n.toFixed(1);
      return n > 0 && !s.startsWith("-") ? `+${s}` : s;
    };
    if (total) {
      const totalPct = (100.0 * (m + changeS - total)) / total;
      lines.push(
        `${indent}plan estimate (Plan ${plan["id"] ?? "?"}): ${cut.toFixed(1)} s cutting, ` +
          `${total.toFixed(1)} s (${(total / 60.0).toFixed(1)} min) with ${changes} change${changes !== 1 ? "s" : ""} — ` +
          `motion is ${fmt(delta)} s (${fmt(pct)}%) vs the cutting estimate; motion + changes ` +
          `${(m + changeS).toFixed(1)} s vs plan total (${fmt(totalPct)}%)`,
      );
    } else {
      lines.push(
        `${indent}plan estimate (Plan ${plan["id"] ?? "?"}): ${cut.toFixed(1)} s cutting — motion is ${fmt(delta)} s (${fmt(pct)}%) vs the estimate`,
      );
    }
  }
  // Generator skips (V4.24 slice 12g): loops the generator could not
  // cut, recorded in toolpaths.skipped — the same distinct skips the
  // manifest carries on its # skipped: lines, so the report and the
  // manifest agree. A job with no skips adds no line noise.
  const rawSkipped = t["skipped"];
  if (Array.isArray(rawSkipped) && rawSkipped.length > 0) {
    const skipped = dedupeGeneratorSkips(
      (rawSkipped as Record<string, unknown>[]).map((s) => ({
        layer: String(s["layer"] ?? "?"),
        reason: String(s["reason"] ?? "?"),
        detail: typeof s["detail"] === "string" ? s["detail"] : "",
      })),
    );
    if (skipped.length > 0) {
      lines.push(`${indent}${skipped.length} skipped loop(s) left uncut by the generator (see manifest.txt # skipped: lines):`);
      for (const s of skipped) {
        lines.push(`${indent}  - ${s.layer}: ${s.reason}: ${s.detail}`);
      }
    }
  }
  lines.push(
    `${indent}motion time is the toolpath clock, not a machine measurement — the live cut settles what the machine actually takes`,
  );
  return lines;
}

/** The report.md section (mldxf.py _toolpaths_report_section,
 * V3.14). [] when the job has no toolpaths. */
export function toolpathsReportSection(job: Record<string, unknown>): string[] {
  const lines = toolpathsMotionLines(job);
  if (lines.length === 0) return [];
  return ["", "## Toolpaths (V3.14)", "", ...lines, ""];
}

/** Replace-or-append the Toolpaths (V3.14) section in
 * report.md (mldxf.py _update_report_toolpaths) and refresh
 * job["outputs"] hashes for the files this step changed.
 * No-op when the job has no toolpaths or no report.md.
 * Mutates job in place; the caller republishes job.json +
 * manifest.json after calling this. */
export function updateReportToolpaths(jobDir: string, job: Record<string, unknown>): void {
  const section = toolpathsReportSection(job);
  if (section.length === 0) return;
  const reportPath = join(jobDir, "report.md");
  if (!existsSync(reportPath)) return;
  const heading = "## Toolpaths (V3.14)";
  let text = readFileSync(reportPath, "utf-8");
  const start = text.indexOf(heading);
  if (start !== -1) {
    const rest = text.slice(start + heading.length);
    const nxt = rest.indexOf("\n## ");
    text = text.slice(0, start) + (nxt !== -1 ? rest.slice(nxt + 1) : "");
  }
  if (text !== "" && !text.endsWith("\n")) text += "\n";
  writeFileSync(reportPath, text + section.join("\n"));
  job["outputs"] = collectOutputs(jobDir);
}

/** Rewrite manifest.txt with the generator skips (V4.24 slice 12g).
 * The manifest is written at plan time, before toolpaths exist, so
 * the toolpaths command (and the rerun's toolpaths round-trip) call
 * this after generating toolpaths. No-op when the job has no
 * toolpaths or the dir has no manifest.txt; idempotent (see
 * addGeneratorSkipsToManifest). The fallback manifest_plan_<id>.txt
 * files describe un-generated plans and are left alone — toolpaths
 * exist only for the chosen plan. Call BEFORE updateReportToolpaths
 * so the refreshed outputs hashes cover the rewritten manifest. */
export function updateManifestSkips(jobDir: string, job: Record<string, unknown>): void {
  const tp = job["toolpaths"];
  if (tp === null || tp === undefined) return;
  const t = tp as Record<string, unknown>;
  const skipped = Array.isArray(t["skipped"]) ? (t["skipped"] as Record<string, unknown>[]) : [];
  // B3: the chosen plan's skipped layers ride on the manifest
  // too (manifestTxt renders them at plan time) — merge them
  // with the generator skips, or the toolpaths-time rewrite
  // strips them (addGeneratorSkipsToManifest drops every
  // `# skipped:` line and re-adds only the skips it is given).
  const plan = job["tool_plan"] as
    | { chosen?: unknown; plans?: { id?: unknown; skipped?: Record<string, unknown>[] }[] }
    | undefined;
  const chosenPlan = (plan?.plans ?? []).find((p) => p.id === plan?.chosen);
  const planSkipped = Array.isArray(chosenPlan?.skipped) ? chosenPlan.skipped : [];
  const manifestPath = join(jobDir, "manifest.txt");
  if (!existsSync(manifestPath)) return;
  const text = readFileSync(manifestPath, "utf-8");
  writeFileSync(
    manifestPath,
    addGeneratorSkipsToManifest(
      text,
      [
        ...planSkipped.map((s) => ({
          layer: String(s["layer"] ?? "?"),
          reason: String(s["reason"] ?? "?"),
          detail: typeof s["detail"] === "string" ? s["detail"] : "",
        })),
        ...skipped.map((s) => ({
          layer: String(s["layer"] ?? "?"),
          reason: String(s["reason"] ?? "?"),
          detail: typeof s["detail"] === "string" ? s["detail"] : "",
        })),
      ],
    ),
  );
}

function repoRoot(): string {
  return join(import.meta.dir, "..", "..");
}
