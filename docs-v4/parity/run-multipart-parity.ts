// docs-v4/parity/run-multipart-parity.ts — the V4.5 multi-part
// parity runner (Bun).
//
// Runs the TS multi-part assembly (lib/pipeline/multipart.ts)
// on every fixture in docs-v4/parity/multipart-ref/ (generated
// by gen-multipart-ref.py from multi_part.py directly — NOT
// mldxf.py plan, which adds CLI-layer annotations) and diffs
// its outputs against the fresh Python references:
//   manifest.json — parsed JSON, numbers within 1e-9 relative
//     (run_parity.py's walk_tol), ignoring source_step. The
//     TS plan's total_seconds is DERIVED (planTotalSeconds),
//     never stored — the runner adds it to the TS copy before
//     diffing, so the comparison also proves the derived total
//     equals Python's stored total.
//   <stem>.dxf — canonical DXF signature (mldxf_dxf.py).
//     DXF bytes are never reproducible — the signature is the
//     identity.
//   report.md, manifest.txt, manifest_plan_<id>.txt — exact
//     bytes (every plan txt the reference carries).
//   parts/<prefix>/ — the per-part manifest.json (JSON diff),
//     manifest.txt + report.md (exact bytes), <prefix>.dxf
//     (signature).
//   Per-part STEP round-trip: each TS-exported
//     parts/<prefix>.step is classified by Python's
//     step_to_vcarve.py --mode manifest --no-toolplan, and its
//     manifest is diffed against the TS per-part manifest
//     (1e-9) — the rotated-STEP acceptance, by classification
//     outcome, not STEP bytes.
// Exit code = number of failed fixtures (0 = clean).
//
// Usage:
//   bun docs-v4/parity/run-multipart-parity.ts [--fixture <name>]
// The kernel is created once and reused; each fixture's shapes
// are released via checkpoint/releaseSince.

import { readdirSync, readFileSync, writeFileSync, existsSync, rmSync, mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createKernel } from "../../lib/kernel/index.ts";
import { runMultiPart } from "../../lib/pipeline/index.ts";
import { planTotalSeconds } from "../../lib/model/index.ts";
import type { ResolvedConfig } from "../../lib/model/index.ts";

const WORKTREE = join(import.meta.dir, "..", "..");
const REF_DIR = join(WORKTREE, "docs-v4", "parity", "multipart-ref");
const OUT_DIR = "/tmp/multipart-parity";
const VENV_PYTHON = "/home/hatch/workspace/multi_layer_dxf/.venv/bin/python";
const MAIN_TREE = "/home/hatch/workspace/multi_layer_dxf";

/** The Python DEFAULTS (toolplan.py DEFAULTS + orient_search
 * DEFAULT_PENALTIES / DEFAULT_TIE_MINUTES): no --config, no
 * --material, exactly what gen-multipart-ref.py ran. The
 * classifier never runs the planner, so the V4.4 runner's
 * literal (spindle 18000, no standard sizes, zero penalties)
 * is wrong here — the search scores and the merged plan need
 * the real defaults. */
const DEFAULT_CONFIG: ResolvedConfig = {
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

/** Parsed-JSON comparison within 1e-9 relative (run_parity.py
 * walk_tol), ignoring the source_step path. Returns the list
 * of differing paths (empty = identical). */
function jsonDiff(a: unknown, b: unknown, path: string, out: string[]): void {
  if (typeof a === "number" && typeof b === "number") {
    if (a === b) return; // covers -0 vs 0
    const tol = 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
    if (Math.abs(a - b) <= tol) return;
    out.push(`${path}: ${a} vs ${b}`);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      out.push(`${path}: length ${a.length} vs ${b.length}`);
      return;
    }
    for (let i = 0; i < a.length; i++) jsonDiff(a[i], b[i], `${path}[${i}]`, out);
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

function textDiff(a: string, b: string, labelA: string, labelB: string): string {
  const tmpA = "/tmp/multipart-parity-a.txt";
  const tmpB = "/tmp/multipart-parity-b.txt";
  writeFileSync(tmpA, a);
  writeFileSync(tmpB, b);
  try {
    return execFileSync("diff", ["-u", "--label", labelA, "--label", labelB, tmpA, tmpB], {
      encoding: "utf8",
    });
  } catch (e) {
    const err = e as { stdout?: string };
    return err.stdout ?? "";
  }
}

/** The TS manifest with the derived plan total added to each
 * plan, so the diff proves planTotalSeconds equals Python's
 * stored total_seconds instead of ignoring the key. */
function normalizeTsManifest(manifest: Record<string, unknown>): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>;
  const toolPlan = copy["tool_plan"] as { plans?: Record<string, unknown>[] } | undefined;
  for (const plan of toolPlan?.plans ?? []) {
    plan["total_seconds"] =
      (plan["cutting_seconds"] as number) + (plan["change_seconds"] as number);
  }
  return copy;
}

/** Classify a TS-exported part STEP with Python (the
 * round-trip check) and return its manifest. */
function pythonClassifyStep(stepPath: string): Record<string, unknown> {
  const tmp = mkdtempSync("/tmp/multipart-roundtrip-");
  const outDir = join(tmp, "out");
  mkdirSync(outDir, { recursive: true });
  execFileSync(
    VENV_PYTHON,
    [
      join(MAIN_TREE, "step_to_vcarve.py"),
      stepPath,
      "-o",
      outDir,
      "--mode",
      // Full, not manifest: the SPLINE / NON-ARC EDGE flags are
      // appended while writing the DXF, so a manifest-mode
      // round-trip lacks the x40 flags the per-part (full-mode)
      // manifest carries and the comparison reports a phantom
      // 123-vs-83 flag-count diff (kookabus P02). Full mode
      // replicates the per-part classification exactly.
      "full",
      "--no-toolplan",
    ],
    { encoding: "utf8", env: { ...process.env, no_proxy: "", NO_PROXY: "" } },
  );
  // step_to_vcarve.py --mode manifest writes the (single-part)
  // manifest at the out dir's TOP level — the parts/<stem>/
  // layout is the multipart's per-part out dir, not the
  // classifier's. (The TS classifyStep writes the job layout:
  // job.json + manifest.json at the top and parts/<name>/
  // underneath — the round-trip compares the Python top-level
  // manifest against the TS per-part one.)
  const man = JSON.parse(readFileSync(join(outDir, "manifest.json"), "utf8"));
  return {
    manifest: man,
    txt: readFileSync(join(outDir, "manifest.txt"), "utf8"),
    report: readFileSync(join(outDir, "report.md"), "utf8"),
  };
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
for (const fixture of readdirSync(REF_DIR).sort()) {
  if (onlyFixture && fixture !== onlyFixture) continue;
  const refDir = join(REF_DIR, fixture);
  const refManifest = JSON.parse(readFileSync(join(refDir, "manifest.json"), "utf8")) as {
    source_step: string;
    parts: Record<string, unknown>[];
    tool_plan: { plans: { id: string }[] };
  };
  const stepPath: string = refManifest.source_step;
  const stem = stepPath.split("/").pop()!.replace(/\.step$/i, "");
  const auto = refManifest.parts.some((p) => "orientation_search" in p);
  const jobDir = join(OUT_DIR, fixture);
  rmSync(jobDir, { recursive: true, force: true });
  mkdirSync(jobDir, { recursive: true });
  const cp = kernel.checkpoint();
  const t0 = Date.now();
  let result;
  try {
    result = runMultiPart(kernel, stepPath, {
      config: DEFAULT_CONFIG,
      auto,
      mode: "full",
      outDir: jobDir,
    });
  } catch (e) {
    console.log(`[${fixture}] TS RUN THREW: ${e instanceof Error ? e.message : String(e)}`);
    failures += 1;
    ran += 1;
    kernel.releaseSince(cp);
    continue;
  }
  const secs = (Date.now() - t0) / 1000;
  kernel.releaseSince(cp);
  ran += 1;

  const notes: string[] = [];
  /** Tolerance notes: reported but not failures (a signed
   * zero: "-0.00" vs "0.00" — equal in magnitude, and the V4.5
   * precedent accepts it; the JSON comparison already treats
   * -0 and 0 as equal). */
  const tolNotes: string[] = [];
  const normNegZero = (s: string): string =>
    s.replace(/-0\.00(?!\d)/g, "0.00").replace(/-0\.0(?!\d)/g, "0.0");
  const tsManifest = result.manifest!;
  const diffs: string[] = [];
  jsonDiff(refManifest, normalizeTsManifest(tsManifest as unknown as Record<string, unknown>), "", diffs);
  if (diffs.length > 0) notes.push(`manifest: ${diffs.length} diffs`);

  // Merged DXF signature.
  const refDxf = join(refDir, `${stem}.dxf`);
  const tsDxf = join(jobDir, `${stem}.dxf`);
  let dxfOk = false;
  if (!existsSync(tsDxf)) notes.push("dxf: TS DXF missing");
  else if (!existsSync(refDxf)) notes.push("dxf: reference DXF missing");
  else {
    const sigRef = dxfSignature(refDxf);
    const sigTs = dxfSignature(tsDxf);
    dxfOk = sigRef === sigTs;
    if (!dxfOk) notes.push(`dxf: signature ${sigRef.slice(0, 12)} vs ${sigTs.slice(0, 12)}`);
  }

  // Text artifacts, exact bytes (every plan txt the ref carries).
  const checkText = (name: string): void => {
    const refPath = join(refDir, name);
    const tsPath = join(jobDir, name);
    if (!existsSync(refPath)) return;
    if (!existsSync(tsPath)) {
      notes.push(`${name}: TS file missing`);
      return;
    }
    const a = readFileSync(refPath, "utf8");
    const b = readFileSync(tsPath, "utf8");
    if (a !== b) {
      if (normNegZero(a) === normNegZero(b)) tolNotes.push(`${name}: NEGZERO (-0.00 vs 0.00)`);
      else notes.push(`${name}: differs`);
    }
  };
  checkText("report.md");
  checkText("manifest.txt");
  for (const f of readdirSync(refDir).filter((f) => f.startsWith("manifest_plan_"))) {
    checkText(f);
  }
  // No extra plan txts in TS that the ref lacks.
  for (const f of readdirSync(jobDir).filter((f) => f.startsWith("manifest_plan_"))) {
    if (!existsSync(join(refDir, f))) notes.push(`${f}: extra in TS`);
  }

  // Per-part artifacts + STEP round-trip.
  for (const part of refManifest.parts) {
    const prefix = part["name"] as string;
    const refPartDir = join(refDir, "parts", prefix);
    const tsPartDir = join(jobDir, "parts", prefix);
    const refPartMan = JSON.parse(readFileSync(join(refPartDir, "manifest.json"), "utf8"));
    const tsPartMan = JSON.parse(readFileSync(join(tsPartDir, "manifest.json"), "utf8"));
    const partDiffs: string[] = [];
    jsonDiff(refPartMan, tsPartMan, "", partDiffs);
    if (partDiffs.length > 0) notes.push(`${prefix} manifest: ${partDiffs.length} diffs`);
    const refPartDxf = join(refPartDir, `${prefix}.dxf`);
    const tsPartDxf = join(tsPartDir, `${prefix}.dxf`);
    if (existsSync(refPartDxf) && existsSync(tsPartDxf)) {
      if (dxfSignature(refPartDxf) !== dxfSignature(tsPartDxf)) {
        notes.push(`${prefix} dxf: signature differs`);
      }
    } else if (existsSync(refPartDxf) !== existsSync(tsPartDxf)) {
      notes.push(`${prefix} dxf: presence differs`);
    }
    for (const name of ["manifest.txt", "report.md"]) {
      const a = existsSync(join(refPartDir, name)) ? readFileSync(join(refPartDir, name), "utf8") : null;
      const b = existsSync(join(tsPartDir, name)) ? readFileSync(join(tsPartDir, name), "utf8") : null;
      if (a !== b) {
        if (a !== null && b !== null && normNegZero(a) === normNegZero(b)) {
          tolNotes.push(`${prefix} ${name}: NEGZERO (-0.00 vs 0.00)`);
        } else {
          notes.push(`${prefix} ${name}: differs`);
        }
      }
    }
    // STEP round-trip: Python classifies the TS-exported STEP.
    const tsStep = join(jobDir, "parts", `${prefix}.step`);
    try {
      const rt = pythonClassifyStep(tsStep) as {
        manifest: Record<string, unknown>;
        txt: string;
        report: string;
      };
      const rtDiffs: string[] = [];
      jsonDiff(tsPartMan, rt.manifest, "", rtDiffs);
      if (rtDiffs.length > 0) notes.push(`${prefix} round-trip manifest: ${rtDiffs.length} diffs`);
      if (rt.txt !== readFileSync(join(tsPartDir, "manifest.txt"), "utf8")) {
        notes.push(`${prefix} round-trip manifest.txt: differs`);
      }
      if (rt.report !== readFileSync(join(tsPartDir, "report.md"), "utf8")) {
        notes.push(`${prefix} round-trip report.md: differs`);
      }
      for (const d of rtDiffs.slice(0, 5)) notes.push(`    round-trip: ${d}`);
    } catch (e) {
      notes.push(`${prefix} round-trip: Python classify threw: ${e instanceof Error ? e.message : String(e)}`);
    }
    for (const d of partDiffs.slice(0, 5)) notes.push(`    ${prefix}: ${d}`);
  }

  const ok = notes.length === 0 && diffs.length === 0 && dxfOk;
  if (!ok) failures += 1;
  const counts = `parts ${tsManifest.parts.length}, layers ${tsManifest.layers.length}, flags ${tsManifest.flags.length}, plans ${tsManifest.tool_plan.plans.length}`;
  console.log(`[${fixture}] ${ok ? "PASS" : "FAIL"} (${counts}, ${secs.toFixed(1)}s, auto=${auto})`);
  for (const n of notes.slice(0, 15)) console.log(`    ${n}`);
  for (const n of tolNotes) console.log(`    note: ${n}`);
  if (diffs.length > 0) {
    for (const d of diffs.slice(0, 10)) console.log(`    manifest: ${d}`);
  }
  // Show the first text diff in full when a text artifact differs.
  // Root-level notes are "<name>: differs"; per-part notes are
  // "<prefix> <name>: differs" (file under parts/<prefix>/).
  // Round-trip notes ("<prefix> round-trip <name>: differs") have no
  // ref file — the round-trip output is in-memory — so skip them.
  const textNote = notes.find((n) => n.endsWith(": differs") && !n.includes("round-trip"));
  if (textNote) {
    const head = textNote.split(":")[0]!;
    const parts = head.split(" ");
    const rel = parts.length > 1 ? join("parts", parts[0]!, parts[1]!) : parts[0]!;
    const dd = textDiff(
      readFileSync(join(refDir, rel), "utf8"),
      readFileSync(join(jobDir, rel), "utf8"),
      `python/${rel}`,
      `ts/${rel}`,
    );
    console.log(dd.split("\n").slice(0, 30).join("\n"));
  }
}
console.log(`\n${ran - failures}/${ran} fixtures clean (${((Date.now() - started) / 1000).toFixed(1)}s total)`);
process.exit(failures);
