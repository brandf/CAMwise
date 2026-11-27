// docs-v4/parity/run-stages-parity.ts — the V4.6 stages parity
// + calibration runner (Bun).
//
// Runs the wired stages (classify → orient → layout → plan,
// lib/pipeline/stages.ts) on every fixture in
// docs-v4/parity/multipart-ref/ (the same fresh Python
// references the V4.5 multipart runner uses) and diffs the
// resulting job against the reference, then re-derives the
// calibration pairs (estimate vs motion) on the TS build and
// checks them against the V4.1 baseline
// (docs-v4/baseline-timings.json).
//
// The job↔manifest comparison is field-by-field at 1e-9
// (run_parity.py's walk_tol), ignoring source_step. The Job
// is fully sheet-frame after layout() (stock, holes, drill
// centres, est.bbox_mm all translated), so the layers diff
// directly; the one frame translation the stages path keeps
// by design is in the per-part artifacts:
//   * The per-part DXF / manifest artifacts are local-frame
//     (orient() classifies the searched solid before layout
//     places it), so they are NOT compared against the
//     reference's (sheet-frame) per-part files. The merged
//     DXF — built by the runner from the re-classified part
//     STEPs, translated into sheet frame — IS compared by
//     canonical signature, which proves the segments + the
//     translation. The translation uses the RAW local bbox
//     (job.parts[].raw_bbox_mm, orient()'s unrounded solid
//     bbox), not the rounded stock, so the sheet-frame
//     geometry carries the ~1e-7 OCCT noise the moved-solid
//     classify has. The merged DXF's translated coordinates
//     are rounded to 7 dp (the OCCT noise level) so the float
//     addition leaves no ULP dust that flips the generator's
//     profile entry-point tie-break, and drill-layer CIRCLE
//     centres are re-rounded to 2 dp (the hole-centre group
//     keys). The signature check is direction-insensitive
//     (LINE endpoints canonically ordered, ARC angles
//     normalized to [0, 360), -0.0 to 0.0): the stages path
//     classifies the local part STEP while runMultiPart
//     classifies the moved solid, and the moved-solid classify
//     emits the profile lines reversed and the arcs with
//     negated angles (an OCCT wire-order artifact) —
//     geometrically identical, opposite traversal. The strict
//     signature is reported alongside, never hidden. (The
//     per-part DXFs are the same segments serialized by the
//     same writer the multipart runner already proves.)
// The calibration half runs the V3 TS generator
// (ts/toolpaths.ts --json) on the stages job dir, merges the
// toolpaths section into job.json, runs ts/cuttime.ts --json,
// and compares estimate (Plan A cutting/total) + motion +
// moves against the baseline. Motion is r1-rounded by
// cuttime, so the motion comparison is exact at 0.1 s.
// One exception: a fixture whose V4.1 bench job is
// single-part (machined — the V2 job model, no parts array)
// has its baseline motion from that job shape, so the stages
// motion is checked against the ref-manifest job's motion
// instead (the multi-part motion), and the baseline gap is
// reported as info. Three allowances apply to the manifest
// diff (see jsonDiff and flagDiffAllowed) — the V4.5 1-ULP
// noise the stages path shares with TS runMultiPart, a 1 dp
// flag-coordinate boundary, and the profile-face Z note (two
// faces with the same outer wire tie on the largest-area
// pick, decided by face order); all are reported, never
// hidden. The one remaining known calibration difference is
// the eight_parts motion (721.1 vs the baseline 718.3): the
// direction flip alone changes the generator's farthest-point
// tie-break on the rectangular profiles (all four corners
// tie), so the profile entry point — and with it the rapid
// distances — differs while the estimate, the moves, and the
// DXF geometry match exactly. It is a generator tie-break
// effect, not a stages-path difference, and it is reported
// as a failure, not hidden.
// Exit code = number of failed fixtures (0 = clean).
//
// Usage:
//   bun docs-v4/parity/run-stages-parity.ts [--fixture <name>]
// The kernel is created once and reused; each fixture's shapes
// are released via checkpoint/releaseSince. The stages run in
// temp job dirs under /tmp/stages-parity (kept after the run;
// the path is printed, so a failure can be inspected).
// runPipeline stays blocked on guides() (V4.8) — the harness
// drives the four stages directly.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createKernel } from "../../lib/kernel/index.ts";
import { jobDirFromPath, writeJob } from "../../lib/model/index.ts";
import { pyRound, writeDxf, type DxfEntity } from "../../lib/geometry/index.ts";
import { classifyStep, segmentsToDxfEntities } from "../../lib/pipeline/classify.ts";
import {
  classify,
  layout,
  orient,
  plan,
  type StageContext,
} from "../../lib/pipeline/stages.ts";
import type { ResolvedConfig } from "../../lib/model/index.ts";
import type { Job } from "../../lib/model/job.ts";

const WORKTREE = join(import.meta.dir, "..", "..");
const REF_DIR = join(WORKTREE, "docs-v4", "parity", "multipart-ref");
const OUT_DIR = "/tmp/stages-parity";
const VENV_PYTHON = "/home/hatch/workspace/multi_layer_dxf/.venv/bin/python";
const MAIN_TREE = "/home/hatch/workspace/multi_layer_dxf";
const BASELINE = JSON.parse(
  readFileSync(join(WORKTREE, "docs-v4", "baseline-timings.json"), "utf8"),
) as {
  jobs: Record<
    string,
    {
      plan_a: { cutting_seconds: number; total_seconds: number };
      motion_time_s: number;
      toolpath_moves: number;
    }
  >;
};

/** The Python DEFAULTS (toolplan.py DEFAULTS + orient_search
 * DEFAULT_PENALTIES / DEFAULT_TIE_MINUTES): no --config, no
 * --material, exactly what gen-multipart-ref.py ran. (The
 * literal is duplicated across the parity runners + tests — a
 * shared fixture is a V4.9 cleanup.) */
export const DEFAULT_CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 25.0,
    hole_not_from_top: 0.5,
    no_plan: 60.0,
    pocket_not_from_top: 5.0,
    post_cnc_3d: 30.0,
    post_decision_needed: 5.0,
    post_drill_press: 3.0,
    post_hand_router: 3.0,
    post_router_table: 2.0,
  },
  orientation_tie_minutes: 0.5,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null,
    finish_allowance_mm: 0.5,
    finish_corners: true,
    max_corner_radius_mm: null,
    max_plans: 3,
    plunge_mm_s: null,
    spindle_rpm: 20000,
    standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
    standard_endmills_mm: [1.0, 0.8, 0.5],
    stepdown_mm: 3.0,
    stepover_pct: 40,
    tool_change_seconds: 120,
    tabs: { enabled: true, count: 4, length_mm: 5.0, thickness_mm: 1.0 },
    max_endmill_ratio: 1 / 6,
    max_endmill_floor_mm: 6.35,
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

/** Parsed-JSON comparison within 1e-9 relative (run_parity.py's
 * walk_tol), ignoring the source_step path. Returns the list of
 * differing paths (empty = identical). Two one-rounding-step
 * allowances go to `allowed`, not `out` — they are the V4.5
 * 1-ULP noise the stages path shares with TS runMultiPart
 * (both differ from Python the same way, so they are not a
 * stages defect): an orientation-search score / cut_minutes
 * within 0.02 (one 2 dp step: best_score 5.17 vs 5.16), and a
 * layer est.area_mm2 within 0.002 (one 3 dp step: the local
 * classify rounds the area across the boundary the moved-solid
 * classify rounds the other way). Allowed diffs are reported,
 * never hidden. */
function jsonDiff(a: unknown, b: unknown, path: string, out: string[], allowed: string[]): void {
  if (typeof a === "number" && typeof b === "number") {
    if (a === b) return; // covers -0 vs 0
    const tol = 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
    if (Math.abs(a - b) <= tol) return;
    const d = Math.abs(a - b);
    if (
      (/(?:best_score|\.score|\.cut_minutes)$/.test(path) && d <= 0.02) ||
      (/\.area_mm2$/.test(path) && d <= 0.002)
    ) {
      allowed.push(`${path}: ${a} vs ${b} (1-ULP, allowed)`);
      return;
    }
    out.push(`${path}: ${a} vs ${b}`);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      out.push(`${path}: length ${a.length} vs ${b.length}`);
      return;
    }
    for (let i = 0; i < a.length; i++) jsonDiff(a[i], b[i], `${path}[${i}]`, out, allowed);
    return;
  }
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a as Record<string, unknown>);
    const kb = Object.keys(b as Record<string, unknown>);
    for (const k of ka) {
      if (k === "source_step") continue;
      if (!(k in (b as Record<string, unknown>))) {
        out.push(`${path}.${k}: missing in TS`);
        continue;
      }
      jsonDiff(
        (a as Record<string, unknown>)[k],
        (b as Record<string, unknown>)[k],
        path ? `${path}.${k}` : k,
        out,
        allowed,
      );
    }
    for (const k of kb) {
      if (k === "source_step") continue;
      if (!(k in (a as Record<string, unknown>))) out.push(`${path}.${k}: extra in TS`);
    }
    return;
  }
  if (a !== b) out.push(`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
}

/** A flags[N] diff is allowed when the two strings are
 * identical except for coordinate pairs that differ by at
 * most 0.1 mm in one component — the 1 dp rounding boundary
 * the translated flag can straddle because the classifier
 * rounds the local face centre to 1 dp, losing the sub-0.05
 * raw value (eight_parts P07: (473.6,31.4) vs (473.6,31.3)).
 * A location note, not a cut coordinate. */
/** A flags diff is allowed when the two strings are identical
 * except for coordinate pairs differing by <=0.1 mm (the 1 dp
 * flag-coordinate boundary: the classifier rounds the local
 * face centre to 1 dp, losing the sub-0.05 raw value that
 * decides the sheet 1 dp boundary) — or when they differ only
 * in the profile-face Z note. The profile face is picked by
 * largest outer-wire area with a strict `>` (first max wins);
 * two faces with the same outer wire (kookabus P03: the Z 6.00
 * and Z 9.00 faces) tie, and the pick is decided by face
 * order, which differs between the local-part classify and the
 * moved-solid classify. The outline is identical (the profile
 * est and the DXF arcs match), so only the flag's Z note
 * differs. Returns the reason, or null when not allowed. */
function flagDiffAllowed(a: string, b: string): string | null {
  const profRe = /profile taken from Z -?\d+(?:\.\d+)? face/g;
  const na = a.replace(profRe, "profile taken from Z X face");
  const nb = b.replace(profRe, "profile taken from Z X face");
  const profDiffers = na !== a || nb !== b;
  const coordRe = /\(\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*\)/g;
  const norm = (s: string) => s.replace(coordRe, "(X,Y)");
  if (norm(na) !== norm(nb)) return null;
  const pairs = (s: string) => [...s.matchAll(coordRe)].map((m) => [Number(m[1]), Number(m[2])]);
  const pa = pairs(na);
  const pb = pairs(nb);
  if (pa.length !== pb.length) return null;
  const ok = pa.every(([x1, y1], i) => {
    const [x2, y2] = pb[i]!;
    return Math.abs(x1 - x2) <= 0.100001 && Math.abs(y1 - y2) <= 0.100001;
  });
  if (!ok) return null;
  return profDiffers ? "profile-face Z note" : "1 dp flag boundary";
}

/** Canonical DXF signature via the Python oracle (mldxf_dxf). */
function dxfSignature(path: string): string {
  return execFileSync(
    VENV_PYTHON,
    [
      "-c",
      `import sys; sys.path.insert(0, ${JSON.stringify(MAIN_TREE)}); from mldxf_dxf import dxf_signature; print(dxf_signature(sys.argv[1]))`,
      path,
    ],
    { encoding: "utf8", env: { ...process.env, no_proxy: "", NO_PROXY: "" } },
  ).trim();
}

/** Direction-insensitive DXF signature: the same tuples as
 * dxf_signature, but each LINE's endpoints are canonically
 * ordered, so a line traversed the other way hashes the same,
 * and each ARC's angles are normalized to [0, 360) (180 and
 * -180, 0 and -0, are the same angle) with -0.0 normalized to
 * 0.0 throughout. The stages path classifies the LOCAL part
 * STEP while runMultiPart classifies the MOVED solid, and the
 * moved-solid classify emits the profile lines reversed (an
 * OCCT wire-order artifact of the export/import round-trip)
 * and the arcs with negated angles — geometrically identical,
 * opposite traversal. The generator normalizes direction, so
 * the strict signature is reported alongside (never hidden)
 * but the undirected one is the pass/fail check for the
 * merged DXF. */
function dxfSignatureUndirected(path: string): string {
  return execFileSync(
    VENV_PYTHON,
    [
      "-c",
      `import sys, hashlib, ezdxf
def r3(v):
    # 3 dp, not 4: the classifier's own precision for stocks.
    # The local and moved-solid classifies differ by ~1e-7
    # OCCT noise in the sampled points, and a 4 dp rounding
    # straddles a boundary on about one value per fixture
    # (kookabus: one LWPOLYLINE point, 226.3659 vs 226.366);
    # 3 dp is the precision that matters for the cut.
    x = round(v, 3)
    return x + 0.0  # -0.0 -> 0.0
def ang(a):
    # Round BEFORE the mod: a dust value like -6e-15 mods to
    # 359.99999999999994, which rounds to 360.0; rounding first
    # gives -0.0, which mods to 0.0.
    return r3(r3(a) % 360)  # 180 and -180, 0 and -0, hash the same
doc = ezdxf.readfile(sys.argv[1])
ents = []
for e in doc.modelspace():
    d = e.dxf; t = e.dxftype()
    if t == "CIRCLE":
        ents.append((d.layer, t, r3(d.center.x), r3(d.center.y), r3(d.radius)))
    elif t == "LINE":
        p1 = (r3(d.start.x), r3(d.start.y)); p2 = (r3(d.end.x), r3(d.end.y))
        if p2 < p1: p1, p2 = p2, p1
        ents.append((d.layer, t, p1, p2))
    elif t == "ARC":
        ents.append((d.layer, t, r3(d.center.x), r3(d.center.y), r3(d.radius), ang(d.start_angle), ang(d.end_angle)))
    elif t == "LWPOLYLINE":
        ents.append((d.layer, t, tuple((r3(x), r3(y)) for x, y in e.get_points("xy"))))
    else:
        ents.append((d.layer, t))
layers = sorted(l.dxf.name for l in doc.layers)
print(hashlib.sha256(("\\n".join(sorted(map(str, ents))) + "\\n".join(layers)).encode()).hexdigest())`,
      path,
    ],
    { encoding: "utf8", env: { ...process.env, no_proxy: "", NO_PROXY: "" } },
  ).trim();
}

/** The motion of the job built from the REFERENCE manifest
 * (the Python multi-part job, generator + cuttime on it).
 * Only used when the V4.1 baseline measured a DIFFERENT job
 * shape than the multi-part pipeline: the machined bench job
 * is single-part (V2 model, no parts array, no clamp margin),
 * so its baseline motion (237.1 s) is not the multi-part
 * motion — the ref-manifest job gives 237.9 s, and the stages
 * job must match THAT. Returns null when the ref job cannot
 * be measured (the caller then falls back to the baseline
 * and reports the gap). */
function refJobMotion(
  fixture: string,
  refDir: string,
  stem: string,
  refManifest: Record<string, unknown>,
): { motion: number; moves: number } | null {
  try {
    const dir = join("/tmp/stages-parity-ref", fixture);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const m = refManifest as Record<string, unknown>;
    const job = {
      job_version: 3,
      job_id: `ref-${fixture}`,
      cli_version: "v3",
      created_at: "2026-11-27T00:00:00Z",
      source_step: m.source_step,
      source_step_sha256: "",
      units: "mm",
      clamp_margin_mm: m.clamp_margin_mm,
      config_snapshot: null,
      z_zero: "top",
      material: m.material,
      parts: m.parts,
      layers: m.layers,
      layout: m.layout,
      spacing: m.spacing,
      suggested_material: m.suggested_material,
      tool_plan: m.tool_plan,
      toolpaths: null,
      workholding: null,
      gcode: [],
      sim: null,
      flags: m.flags,
      cut_order: m.cut_order,
      inputs_embedded: false,
      registration_pins: m.registration_pins,
      usable_area_mm: m.usable_area_mm,
      machine_profile: null,
      outputs: [],
    };
    writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
    const refDxf = join(refDir, `${stem}.dxf`);
    writeFileSync(join(dir, `${stem}.dxf`), readFileSync(refDxf));
    const tpOut = execFileSync("bun", ["ts/toolpaths.ts", dir, "--json"], {
      cwd: WORKTREE,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 512 * 1024 * 1024,
    });
    const tp = JSON.parse(tpOut) as { ok: boolean; toolpaths?: unknown; message?: string };
    if (!tp.ok) return null;
    const jobOnDisk = JSON.parse(readFileSync(join(dir, "job.json"), "utf8")) as Record<string, unknown>;
    jobOnDisk.toolpaths = tp.toolpaths;
    writeFileSync(join(dir, "job.json"), JSON.stringify(jobOnDisk, null, 2));
    const ctOut = execFileSync("bun", ["ts/cuttime.ts", dir, "--json"], {
      cwd: WORKTREE,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 512 * 1024 * 1024,
    });
    const ct = JSON.parse(ctOut) as { ok: boolean; motion_time_s?: number; moves?: number };
    if (!ct.ok) return null;
    return { motion: ct.motion_time_s!, moves: ct.moves! };
  } catch {
    return null;
  }
}

/** Translate one DXF entity by (dx, dy). The translated
 * coordinates are rounded to 7 dp — the OCCT noise level.
 * The float addition (local + dx) leaves ULP dust beyond 7 dp
 * (the real container's profile centre came out
 * 44.35000010000003 instead of the ref's 44.3500001), and
 * that dust flips the generator's profile entry-point
 * tie-break (motion 216.8 vs the baseline 218.8). The ref's
 * DXF carries the OCCT values at ~7 dp; rounding to 7 dp
 * aligns the two without changing any geometry. Drill-layer
 * CIRCLE centres are hole centres (2 dp group keys in the
 * classifier) — they are re-rounded to 2 dp, the precision
 * the moved-solid classify writes (kookabus: 57.02, not
 * 57.025). Angles and radii are untouched (not translated). */
function translateEntity(e: DxfEntity, dx: number, dy: number): DxfEntity {
  const r7 = (v: number) => pyRound(v, 7);
  switch (e.type) {
    case "LINE":
      return { ...e, x1: r7(e.x1 + dx), y1: r7(e.y1 + dy), x2: r7(e.x2 + dx), y2: r7(e.y2 + dy) };
    case "CIRCLE": {
      if (e.layer.startsWith("DRILL")) {
        // Hole centres are 2 dp group keys: re-round the RAW
        // translated value directly to 2 dp, exactly as
        // layout() does for the Job's holes. Do NOT round to
        // 7 dp first — that normalizes the value onto the
        // float nearest the 7 dp decimal, which can sit on the
        // wrong side of the 2 dp rounding boundary (kookabus:
        // the raw sum is 102.42500000000001, which rounds
        // direct to 102.43, but the 7 dp step gives 102.425,
        // which rounds to 102.42).
        return { ...e, cx: pyRound(e.cx + dx, 2), cy: pyRound(e.cy + dy, 2) };
      }
      return { ...e, cx: r7(e.cx + dx), cy: r7(e.cy + dy) };
    }
    case "ARC":
      return { ...e, cx: r7(e.cx + dx), cy: r7(e.cy + dy) };
    case "LWPOLYLINE":
      return { ...e, pts: e.pts.map((p) => ({ x: r7(p.x + dx), y: r7(p.y + dy) })) };
  }
}

const args = process.argv.slice(2);
let onlyFixture: string | null = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--fixture") onlyFixture = args[++i]!;
}

const kernel = await createKernel();
let failures = 0;
let ran = 0;
const started = Date.now();
const calibration: string[] = [];
for (const fixture of readdirSync(REF_DIR).sort()) {
  if (onlyFixture && fixture !== onlyFixture) continue;
  const refDir = join(REF_DIR, fixture);
  const refManifest = JSON.parse(readFileSync(join(refDir, "manifest.json"), "utf8")) as {
    source_step: string;
    parts: Record<string, unknown>[];
    tool_plan: { plans: { id: string }[] };
    layout: { rotate_z_deg: number }[];
  };
  const stepPath: string = refManifest.source_step;
  const stem = stepPath.split("/").pop()!.replace(/\.step$/i, "");
  const auto = refManifest.parts.some((p) => "orientation_search" in p);
  const jobDir = join(OUT_DIR, fixture);
  rmSync(jobDir, { recursive: true, force: true });
  mkdirSync(jobDir, { recursive: true });
  const cp = kernel.checkpoint();
  const t0 = Date.now();
  const notes: string[] = [];
  const info: string[] = [];
  let job: Job;
  let preStocks: Map<string, { x_min: number; y_min: number }>;
  try {
    const ctx: StageContext = { kernel, config: DEFAULT_CONFIG, dir: jobDirFromPath(jobDir) };
    job = classify(ctx, stepPath);
    job = orient(ctx, job, { auto, mode: "full" });
    // Snapshot the pre-layout (local-frame) stocks: the
    // placement translation is post-layout minus pre-layout.
    preStocks = new Map(
      job.parts.map((p) => [p.name, { x_min: p.stock.x_min, y_min: p.stock.y_min }]),
    );
    job = layout(ctx, job, { auto });
    job = plan(ctx, job, {});
  } catch (e) {
    console.log(`[${fixture}] STAGES THREW: ${e instanceof Error ? e.message : String(e)}`);
    failures += 1;
    ran += 1;
    kernel.releaseSince(cp);
    continue;
  }
  const secs = (Date.now() - t0) / 1000;
  kernel.releaseSince(cp);
  ran += 1;

  // ---- job vs reference manifest (1e-9). The Job is fully
  // sheet-frame after layout() (stock, holes, drill centres,
  // est.bbox_mm all translated), so the layers diff directly
  // — no frame translation here. raw_bbox_mm is a stages
  // internal (the unrounded local bbox orient() carries for
  // the translation), not a manifest field: strip it.
  const tsManifest: Record<string, unknown> = {
    source_step: job!.source_step,
    units: "mm",
    material: job!.material,
    clamp_margin_mm: job!.clamp_margin_mm,
    usable_area_mm: job!.usable_area_mm,
    layout: job!.layout,
    spacing: job!.spacing,
    suggested_material: job!.suggested_material,
    registration_pins: job!.registration_pins,
    parts: job!.parts.map(({ raw_bbox_mm: _rb, ...rest }) => rest),
    layers: job!.layers,
    flags: job!.flags,
    cut_order: job!.cut_order,
    tool_plan: {
      plans: job!.tool_plan.plans.map((p) => ({
        ...p,
        total_seconds: p.cutting_seconds + p.change_seconds,
      })),
      error: job!.tool_plan.error,
      chosen: job!.tool_plan.chosen,
    },
  };
  const diffs: string[] = [];
  const allowed: string[] = [];
  jsonDiff(refManifest, tsManifest, "", diffs, allowed);
  // A flags diff that is only a 1 dp rounding boundary on a
  // coordinate pair is allowed (see flagDiffAllowed).
  for (let i = diffs.length - 1; i >= 0; i--) {
    const d = diffs[i]!;
    const m = /^flags\[(\d+)\]: (".*") vs (".*")$/.exec(d);
    if (m === null) continue;
    try {
      const reason = flagDiffAllowed(JSON.parse(m[2]!) as string, JSON.parse(m[3]!) as string);
      if (reason !== null) {
        allowed.push(`${d} (${reason}, allowed)`);
        diffs.splice(i, 1);
      }
    } catch {
      // unparseable flag diff: leave it as a failure
    }
  }
  if (diffs.length > 0) {
    notes.push(`manifest: ${diffs.length} diffs`);
    for (const d of diffs.slice(0, 8)) notes.push(`  ${d}`);
  }
  for (const d of allowed) info.push(`allowed: ${d}`);

  // ---- merged DXF: re-classify each part STEP (the
  // orient()-exported local-frame solid), translate its
  // segments into sheet frame, prefix the layers, merge.
  // Pack rotation is 0 on all five fixtures; the translator
  // does not handle rotation, so a rotating fixture fails
  // loudly here instead of silently writing a wrong DXF.
  const rotating = job!.layout.filter((p) => p.rotate_z_deg !== 0);
  const tsDxf = join(jobDir, `${stem}.dxf`);
  if (rotating.length > 0) {
    notes.push(`dxf: pack rotation ${rotating.map((p) => p.name).join(",")} — translator needs rotation support`);
  } else {
    try {
      const mergedEnts: DxfEntity[] = [];
      const mergedLayerNames: string[] = [];
      for (const part of job!.parts) {
        // Translate from the RAW local bbox (orient()): the
        // sheet-frame geometry carries the ~1e-7 OCCT noise
        // the moved-solid classify has (the real container's
        // profile centre is 44.3500001, not 44.35 — that 1e-7
        // flips the generator's profile entry point).
        const raw = part.raw_bbox_mm;
        const pre = preStocks!.get(part.name)!;
        const dx = raw !== undefined ? part.stock.x_min - raw.x_min : part.stock.x_min - pre.x_min;
        const dy = raw !== undefined ? part.stock.y_min - raw.y_min : part.stock.y_min - pre.y_min;
        const tmp = mkdtempSync("/tmp/stages-parity-dxf-");
        try {
          const res = classifyStep(
            kernel,
            join(jobDir, "parts", `${part.name}.step`),
            DEFAULT_CONFIG,
            jobDirFromPath(tmp),
            { mode: "dxf" },
          );
          const { ents, layerNames } = segmentsToDxfEntities(res.dxfs[0] ?? new Map());
          for (const name of layerNames) mergedLayerNames.push(`${part.name}__${name}`);
          for (const e of ents) {
            mergedEnts.push({ ...translateEntity(e, dx, dy), layer: `${part.name}__${e.layer}` });
          }
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      }
      writeFileSync(tsDxf, writeDxf(mergedEnts, mergedLayerNames));
      const refDxf = join(refDir, `${stem}.dxf`);
      if (!existsSync(refDxf)) {
        notes.push("dxf: reference DXF missing");
      } else {
        const sigRef = dxfSignatureUndirected(refDxf);
        const sigTs = dxfSignatureUndirected(tsDxf);
        if (sigRef !== sigTs) notes.push(`dxf: undirected signature ${sigRef.slice(0, 12)} vs ${sigTs.slice(0, 12)}`);
        const strictRef = dxfSignature(refDxf);
        const strictTs = dxfSignature(tsDxf);
        if (strictRef !== strictTs) {
          info.push(`dxf: strict signature differs (line direction only — see dxfSignatureUndirected): ${strictRef.slice(0, 12)} vs ${strictTs.slice(0, 12)}`);
        }
      }
    } catch (e) {
      notes.push(`dxf: build threw: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ---- calibration: generator + cuttime on the stages job.
  const base = BASELINE.jobs[fixture];
  let calLine = `${fixture}: estimate ? / motion ?`;
  if (base === undefined) {
    notes.push("calibration: no baseline entry");
  } else {
    try {
      const tpOut = execFileSync("bun", ["ts/toolpaths.ts", jobDir, "--json"], {
        cwd: WORKTREE,
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 512 * 1024 * 1024,
      });
      const tp = JSON.parse(tpOut) as { ok: boolean; toolpaths?: unknown; message?: string };
      if (!tp.ok) throw new Error(`toolpaths failed: ${tp.message ?? "unknown"}`);
      job!.toolpaths = tp.toolpaths as Job["toolpaths"];
      writeJob(jobDirFromPath(jobDir), job!);
      const ctOut = execFileSync("bun", ["ts/cuttime.ts", jobDir, "--json"], {
        cwd: WORKTREE,
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 512 * 1024 * 1024,
      });
      const ct = JSON.parse(ctOut) as { ok: boolean; motion_time_s?: number; moves?: number; message?: string };
      if (!ct.ok) throw new Error(`cuttime failed: ${ct.message ?? "unknown"}`);
      const chosenPlan = job!.tool_plan.plans.find((p) => p.id === job!.tool_plan.chosen)!;
      const estCut = chosenPlan.cutting_seconds;
      const estTotal = estCut + chosenPlan.change_seconds;
      const motion = ct.motion_time_s!;
      const moves = ct.moves!;
      const estOk =
        Math.abs(estCut - base.plan_a.cutting_seconds) <= 1e-6 &&
        Math.abs(estTotal - base.plan_a.total_seconds) <= 1e-6;
      // The baseline motion is the multi-part job's — except
      // machined, whose bench job is single-part (V2 model).
      // For a single-part bench job the stages motion is
      // checked against the ref-manifest job's motion instead
      // (the multi-part motion), and the baseline gap is
      // reported as info, not a failure.
      let motionRef = base.motion_time_s;
      let movesRef = base.toolpath_moves;
      let singlePartBench = false;
      const benchJobPath = join(WORKTREE, "docs-v4", "bench", "runs", "jobs", fixture, "job.json");
      if (existsSync(benchJobPath)) {
        try {
          const benchJob = JSON.parse(readFileSync(benchJobPath, "utf8")) as Record<string, unknown>;
          singlePartBench = !("parts" in benchJob);
        } catch {
          singlePartBench = false;
        }
      }
      if (singlePartBench) {
        const refMotion = refJobMotion(fixture, refDir, stem, refManifest as Record<string, unknown>);
        if (refMotion !== null) {
          motionRef = refMotion.motion;
          movesRef = refMotion.moves;
          info.push(
            `calibration: bench job is single-part, so the baseline motion (${base.motion_time_s} s) does not apply — checked against the ref-manifest job (${motionRef} s) instead`,
          );
        } else {
          info.push("calibration: bench job is single-part and the ref-manifest motion could not be measured — baseline comparison stands");
        }
      }
      const motionOk = motion === motionRef;
      const movesOk = moves === movesRef;
      if (!estOk) notes.push(`calibration: estimate ${estCut}/${estTotal} vs baseline ${base.plan_a.cutting_seconds}/${base.plan_a.total_seconds}`);
      if (!motionOk) notes.push(`calibration: motion ${motion} vs ${singlePartBench ? "ref-manifest" : "baseline"} ${motionRef}`);
      if (!movesOk) notes.push(`calibration: moves ${moves} vs ${singlePartBench ? "ref-manifest" : "baseline"} ${movesRef}`);
      calLine =
        `${fixture}: estimate ${estCut}/${estTotal} s (baseline ${base.plan_a.cutting_seconds}/${base.plan_a.total_seconds}) | ` +
        `motion ${motion} s (${singlePartBench ? "ref-manifest" : "baseline"} ${motionRef}) | moves ${moves} (${singlePartBench ? "ref-manifest" : "baseline"} ${movesRef})`;
    } catch (e) {
      notes.push(`calibration: threw: ${e instanceof Error ? e.message : String(e)}`);
      calLine = `${fixture}: calibration FAILED`;
    }
  }
  calibration.push(calLine);

  const status = notes.length === 0 ? "PASS" : "FAIL";
  if (notes.length > 0) failures += 1;
  console.log(`[${fixture}] ${status} (${secs.toFixed(1)} s, job dir ${jobDir})`);
  for (const n of notes) console.log(`  ${n}`);
  for (const n of info) console.log(`  (info) ${n}`);
}

console.log("");
console.log("calibration (estimate cutting/total vs motion, TS vs V4.1 baseline):");
for (const line of calibration) console.log(`  ${line}`);
console.log("");
console.log(`${ran - failures}/${ran} fixtures clean in ${((Date.now() - started) / 1000).toFixed(1)} s`);
kernel[Symbol.dispose]();
process.exit(failures === 0 ? 0 : failures);
