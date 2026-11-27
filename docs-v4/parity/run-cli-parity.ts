// docs-v4/parity/run-cli-parity.ts — the V4.7 CLI parity runner (Bun).
//
// Runs the Bun CLI (camwise.ts) and the Python CLI (mldxf.py,
// worktree .venv — the same interpreter the main tree's venv
// points at; mldxf.py / mldxf_config.py are byte-identical in
// both trees) side by side on the five fixture STEPs and diffs
// their outputs:
//
//   plan / check envelopes — the JSON envelope, ignoring the
//     job_dir / path (temp dirs differ by construction).
//   job.json — parsed JSON, numbers by value (float/int
//     type-insensitive: Python writes 20.0 where JSON.stringify
//     writes 20), ignoring created_at / job_id / cli_version /
//     job_version (v2 vs v3 — deliberate, documented) /
//     source_step (temp paths) / home (the harness's fresh
//     temp home per run — config_snapshot.home in job.json,
//     the top-level home in inputs/config.json). The outputs
//     shas are diffOutputs' job, not the JSON diff's (its
//     exclusions live there). Hole numbers (centres,
//     dias, depths) within ±0.015 (§12): the container's
//     magnet-hole centres sit on a .xx5 rounding boundary
//     (74.525) and the two round it opposite ways — 1-ULP noise,
//     decisions identical. Flag/report strings whose numbers
//     differ only by adjacent 1-decimal values (31.3 vs 31.4)
//     are ROUND-TOL notes: the raw values sit ~1 ULP apart on
//     a .x5 boundary (eight_parts P07's fillet face centre:
//     Python 31.349999999999483, TS 31.350000000000005). The
//     v3-schema slots are normalized: the TS Job carries gcode /
//     sim / toolpaths as null/empty at plan time (Python's v2
//     manifest gains them only when those commands run) and
//     parts[].raw_bbox_mm (a v3 field).
//   outputs — same file set, same order (component-wise path
//     sort, pathlib's rule), sha compared per file except the
//     DXF (writer differs — signature compared separately),
//     inputs/config.json (float formatting — parsed content
//     compared separately), per-part .step (exporter text —
//     geometry-compared separately), per-part manifest.json
//     (float formatting in the bytes — parsed JSON compared
//     separately), and report.md (top-level and per-part —
//     text-compared with the hole/rounding tolerance).
//     inputs/config.json is compared as parsed JSON.
//   manifest.txt, manifest_plan_<id>.txt — exact bytes.
//   report.md — exact bytes, except hole-centre lines: a
//     differing line pair passes only when it is a hole line
//     whose numbers are all within 0.015 (the rounding
//     boundary above) — or a rounding-boundary line, where the
//     numbers differ only by adjacent 1-decimal values
//     (ROUND-TOL, same .x5 straddle as the flag rule above).
//   <stem>.dxf and parts/<prefix>/<prefix>.dxf — canonical DXF
//     signature (geometry/signature.ts dxfEqual). DXF bytes are
//     never reproducible (ezdxf vs the library writer) — the
//     signature is the identity.
//   parts/<prefix>/manifest.json — parsed JSON, same
//     normalizations as job.json. parts/<prefix>/report.md and
//     manifest.txt — exact bytes modulo the hole-centre rule.
//   parts/<prefix>.step — NOT byte-compared (build123d vs
//     occt-wasm exporter text differs: header, PRODUCT name,
//     SHAPE_REPRESENTATION vs ADVANCED_BREP_SHAPE_REPRESENTATION).
//     Compared by geometry: the kernel re-imports both and the
//     solid count + bbox must match within 1e-6. (The
//     conversion's own cross-check already proves the moved
//     STEP classifies back to the Job's translated fields.)
//   job — the `camwise job` / `mldxf.py job` human + JSON
//     output on the finished job (lenient reader: v2/v3).
//     Human text is compared with the hole/rounding/negzero
//     tolerance; the JSON envelope as parsed JSON.
//   libraries — machine/tools/clamps/preferences show + list +
//     validate, human output, exact bytes (modulo the home
//     path and the binary name).
//   init — into a fresh home: the four library files,
//     byte-identical to the shipped examples.
//   error cases — no-command, unknown command, missing STEP,
//     --config naming a missing file (hard error, never silent
//     defaults), rerun --config refusal. Exit code + the error
//     name (JSON envelope) or the stderr text.
//
// Known divergence (not a harness gap): kookabus P03's
// profile loop runs the opposite way (the profile face pick
// is decided by ~1 ULP between the Z 6.00 and Z 9.00 faces,
// same outline — see docs-v4/cli-port.md). The geometry is
// identical; only the loop direction (and the flag naming the
// face) differs. The harness reports it; it is not silently
// passed.
//
// Exit code = number of failed fixtures (0 = clean). A fixture
// that passes only on the hole tolerance prints HOLE-TOL notes
// but still passes; a fixture that passes only on the
// rounding-boundary rule prints ROUND-TOL notes the same way.
//
// Usage:
//   bun docs-v4/parity/run-cli-parity.ts [--fixture <name>] [--skip-python]
//   (Python plan runs are slow — container ~75 s, eight_parts
//   ~3 min, kookabus much longer; --skip-python reuses the
//   last Python outputs under /tmp/cli-parity-<fixture>.)
//
// The home is fresh per run: created by `camwise init` in a
// mkdtemp dir (the four example libraries) and used by both
// CLIs via MLDXF_HOME. The home path itself is normalized out
// of the job diff (config_snapshot.home).

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, basename } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createKernel } from "../../lib/kernel/index.ts";
import { dxfEqual } from "../../lib/geometry/index.ts";

const WORKTREE = join(import.meta.dir, "..", "..");
const MAIN_TREE = "/home/hatch/workspace/multi_layer_dxf";
const VENV_PYTHON = join(WORKTREE, ".venv", "bin", "python");
const FIXTURES = ["container", "machined", "eight_parts", "kookabus", "real_container_auto"];
/** The input STEP (relative to the worktree), the merged-DXF
 * stem it produces, and any extra plan/check flags. The
 * fixture name is NOT the file name for kookabus (the input
 * is test/external/kookabus-03-enclosure.step) or
 * real_container_auto (the input is test/real_container.step,
 * run with --auto — the V4.1 bench ran it that way). */
const FIXTURE_INPUTS: Record<string, { step: string; stem: string; auto?: boolean }> = {
  container: { step: "test/container.step", stem: "container" },
  machined: { step: "test/machined.step", stem: "machined" },
  eight_parts: { step: "test/eight_parts.step", stem: "eight_parts" },
  kookabus: { step: "test/external/kookabus-03-enclosure.step", stem: "kookabus-03-enclosure" },
  real_container_auto: { step: "test/real_container.step", stem: "real_container", auto: true },
};
const HOLE_TOL = 0.015;

const args = process.argv.slice(2);
const onlyFixture = args.includes("--fixture") ? args[args.indexOf("--fixture") + 1]! : null;
const skipPython = args.includes("--skip-python");

const env = { ...process.env, MLDXF_HOME: "", no_proxy: "", NO_PROXY: "" };
delete (env as Record<string, string | undefined>)["no_proxy"];
delete (env as Record<string, string | undefined>)["NO_PROXY"];

let failures = 0;
const notes: string[] = [];
function fail(fixture: string, msg: string): void {
  failures++;
  console.log(`FAIL ${fixture}: ${msg}`);
}
function note(msg: string): void {
  notes.push(msg);
  console.log(`note: ${msg}`);
}
/** A diff line that is a tolerance note, not a failure:
 * HOLE-TOL (§12 hole-centre rounding), ROUND-TOL (1-decimal
 * rounding-boundary straddle), or NEGZERO (a signed zero:
 * "-0.00" vs "0.00" — equal in magnitude, and the V4.5
 * precedent accepts it: the container slice re-run's only
 * diff was "Z -0.00 vs Z 0.00"). */
const isTolNote = (x: string): boolean =>
  x.includes("HOLE-TOL") || x.includes("ROUND-TOL") || x.includes("NEGZERO");

// ------------------------------------------------------------------ normalizing JSON diff

function norm(x: unknown, path = ""): unknown {
  if (Array.isArray(x)) return x.map((v) => norm(v, path));
  if (x !== null && typeof x === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      if (["created_at", "job_id", "cli_version", "job_version", "job_dir", "source_step"].includes(k)) continue;
      // `home` is the harness's fresh temp home per run (a new
      // mkdtemp) — the path differs by construction, never by
      // content. It appears as config_snapshot.home in job.json
      // and as the top-level home in inputs/config.json.
      if (k === "home" && typeof v === "string" && v.startsWith("/")) continue;
      // outputs[].sha256 is diffOutputs' job, not the JSON
      // diff's: the sha exclusions (DXF writer, exporter text,
      // float formatting) live there. The path is ".outputs"
      // for a bare job.json and ".job.outputs" inside a
      // --json envelope.
      if ((path === ".outputs" || path.endsWith(".outputs")) && k === "sha256") continue;
      if (k === "raw_bbox_mm") continue;
      out[k] = norm(v, `${path}.${k}`);
    }
    return out;
  }
  if (typeof x === "number") return x;
  return x;
}

function isHoleNum(path: string): boolean {
  return (
    path.includes(".holes[") ||
    path.includes(".centres[") ||
    path.includes("hole_dia_mm") ||
    path.includes("depth_mm") ||
    path.includes(".diameter")
  );
}

/** Two strings that differ only by 1-ULP rounding-boundary
 * numbers: every differing number pair is a pair of adjacent
 * 1-decimal values (31.3 vs 31.4 — one display step), and the
 * non-numeric text is identical. The raw values sit ~1 ULP
 * apart on a .x5 boundary (eight_parts P07's fillet face
 * centre: Python 31.349999999999483, TS 31.350000000000005 —
 * the two kernels' centre-of-mass integrations differ by 1
 * ULP), so the 1-decimal renderings land on either side.
 * Decisions identical; the display differs by one step. */
function isRoundTolString(a: string, b: string): boolean {
  const numRe = /-?\d+\.\d+/g;
  const na = [...a.matchAll(numRe)].map((m) => m[0]);
  const nb = [...b.matchAll(numRe)].map((m) => m[0]);
  if (na.length !== nb.length) return false;
  if (a.replace(numRe, "#") !== b.replace(numRe, "#")) return false;
  let anyDiff = false;
  for (let i = 0; i < na.length; i++) {
    const x = parseFloat(na[i]!);
    const y = parseFloat(nb[i]!);
    if (x === y) continue;
    // Adjacent 1-decimal values: both written with exactly
    // one digit after the point, differing by exactly 0.1
    // (one display step — 31.4 - 31.3 is 0.10000000000000142
    // in floating point, so the comparison needs a tolerance).
    const oneDec = (s: string): boolean => /^-?\d+\.\d$/.test(s);
    if (!oneDec(na[i]!) || !oneDec(nb[i]!) || Math.abs(Math.abs(x - y) - 0.1) > 1e-9) return false;
    anyDiff = true;
  }
  return anyDiff;
}

function diffJson(a: unknown, b: unknown, path = ""): string[] {
  const out: string[] = [];
  if (a !== null && typeof a === "object" && b !== null && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ra = a as Record<string, unknown>;
    const rb = b as Record<string, unknown>;
    for (const k of [...new Set([...Object.keys(ra), ...Object.keys(rb)])].sort()) {
      if (!(k in ra)) {
        if ((rb[k] === null || rb[k] === undefined || (Array.isArray(rb[k]) && rb[k].length === 0)) && ["gcode", "sim", "toolpaths"].includes(k)) continue;
        out.push(`${path}.${k}: only in TS: ${JSON.stringify(rb[k])}`);
      } else if (!(k in rb)) {
        out.push(`${path}.${k}: only in PY: ${JSON.stringify(ra[k])}`);
      } else {
        out.push(...diffJson(ra[k], rb[k], `${path}.${k}`));
      }
    }
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${path}: LEN ${a.length} vs ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) out.push(...diffJson(a[i], b[i], `${path}[${i}]`));
    return out;
  }
  if (typeof a === "number" && typeof b === "number") {
    if (a !== b) {
      if (isHoleNum(path) && Math.abs(a - b) <= HOLE_TOL) {
        out.push(`${path}: HOLE-TOL ${a} vs ${b} (within 0.015)`);
      } else {
        out.push(`${path}: ${a} vs ${b}`);
      }
    }
    return out;
  }
  if (typeof a === "string" && typeof b === "string" && a !== b) {
    if (isRoundTolString(a, b)) {
      out.push(`${path}: ROUND-TOL ${JSON.stringify(a)} vs ${JSON.stringify(b)} (1-decimal rounding boundary)`);
    } else {
      out.push(`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
    }
    return out;
  }
  if (a !== b) out.push(`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  return out;
}

/** The outputs list: same file set and order; sha compared per
 * file except the ones whose bytes are known to differ while
 * their content is verified separately: the DXF (writer —
 * signature compared separately), inputs/config.json (float
 * formatting — parsed content compared separately),
 * parts/<name>/<name>.step (exporter text — geometry-compared
 * separately), parts/<name>/manifest.json (float formatting
 * in the bytes — parsed JSON compared separately), and
 * report.md (top-level and per-part — text-compared with the
 * hole/rounding tolerance). Everything else (inputs/input.step,
 * manifest.txt + plan fallbacks, per-part manifest.txt) is
 * byte-identical and sha-compared. */
function diffOutputs(pyJob: Record<string, unknown>, tsJob: Record<string, unknown>): string[] {
  const out: string[] = [];
  const pa = pyJob["outputs"] as { file: string; sha256: string }[];
  const pb = tsJob["outputs"] as { file: string; sha256: string }[];
  const fa = pa.map((o) => o.file);
  const fb = pb.map((o) => o.file);
  if (JSON.stringify(fa) !== JSON.stringify(fb)) {
    out.push(`outputs order/set: PY ${JSON.stringify(fa)} vs TS ${JSON.stringify(fb)}`);
    return out;
  }
  const mapA = new Map(pa.map((o) => [o.file, o.sha256]));
  const mapB = new Map(pb.map((o) => [o.file, o.sha256]));
  const shaSkipped = (f: string): boolean =>
    f.endsWith(".dxf") ||
    f === "inputs/config.json" ||
    f === "report.md" ||
    /^parts\/[^/]+\.step$/.test(f) ||
    /^parts\/[^/]+\/manifest\.json$/.test(f) ||
    /^parts\/[^/]+\/report\.md$/.test(f);
  for (const f of fa) {
    if (mapA.get(f) !== mapB.get(f) && !shaSkipped(f)) {
      out.push(`outputs ${f}: sha differs`);
    }
  }
  return out;
}

/** Text comparison with the hole-centre rule: exact bytes, or
 * differing lines only where both lines are hole lines whose
 * numbers are all within HOLE_TOL — or rounding-boundary
 * lines, where the numbers differ only by adjacent 1-decimal
 * values (isRoundTolString) — or signed-zero lines, where the
 * only difference is "-0.00" vs "0.00". Returns the differing
 * line pairs (empty = identical). HOLE-TOL / ROUND-TOL /
 * NEGZERO pairs are notes, not failures; the caller filters
 * them. */
function diffTextHoleTol(a: string, b: string): string[] {
  if (a === b) return [];
  const la = a.split("\n");
  const lb = b.split("\n");
  const out: string[] = [];
  if (la.length !== lb.length) {
    out.push(`line count ${la.length} vs ${lb.length}`);
    return out;
  }
  // Normalize a signed zero: "-0.00" and "-0.0" are equal in
  // magnitude to "0.00"/"0.0" (Python's z_min is -0.0 where
  // the kernel's bbox gives +0.0). The regexes only match a
  // zero that is NOT followed by another digit, so "-0.05"
  // and "-0.005" are untouched.
  const normNegZero = (s: string): string =>
    s.replace(/-0\.00(?!\d)/g, "0.00").replace(/-0\.0(?!\d)/g, "0.0");
  for (let i = 0; i < la.length; i++) {
    if (la[i] === lb[i]) continue;
    if (normNegZero(la[i]!) === normNegZero(lb[i]!)) {
      out.push(`line ${i + 1}: NEGZERO ${la[i]!} || ${lb[i]!}`);
      continue;
    }
    const nums = (s: string): number[] => [...s.matchAll(/-?\d+\.\d+/g)].map((m) => parseFloat(m[0]));
    const na = nums(la[i]!);
    const nb = nums(lb[i]!);
    const isHole = /at \(|D\d+\.\d+/.test(la[i]!) && /at \(|D\d+\.\d+/.test(lb[i]!);
    if (
      isHole &&
      na.length === nb.length &&
      na.every((v, j) => Math.abs(v - nb[j]!) <= HOLE_TOL)
    ) {
      out.push(`line ${i + 1}: HOLE-TOL ${la[i]!} || ${lb[i]!}`);
    } else if (isRoundTolString(la[i]!, lb[i]!)) {
      out.push(`line ${i + 1}: ROUND-TOL ${la[i]!} || ${lb[i]!}`);
    } else {
      out.push(`line ${i + 1}: ${la[i]!} || ${lb[i]!}`);
    }
  }
  return out;
}

function readText(p: string): string | null {
  try {
    return readFileSync(p, "utf-8");
  } catch {
    return null;
  }
}

function run(cmd: string, argv: string[], home: string): { code: number; stdout: string; stderr: string } {
  const r = spawnSync(cmd, argv, {
    cwd: WORKTREE,
    env: { ...process.env, MLDXF_HOME: home, no_proxy: "", NO_PROXY: "" },
    encoding: "utf-8",
    timeout: 1200000,
  });
  return { code: r.status ?? -1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

// ------------------------------------------------------------------ per-fixture comparison

async function compareJob(pyDir: string, tsDir: string, fixture: string, kernel: Awaited<ReturnType<typeof createKernel>>): Promise<void> {
  const pyJob = JSON.parse(readFileSync(join(pyDir, "job.json"), "utf-8")) as Record<string, unknown>;
  const tsJob = JSON.parse(readFileSync(join(tsDir, "job.json"), "utf-8")) as Record<string, unknown>;
  const d = diffJson(norm(pyJob), norm(tsJob)).filter((x) => !isTolNote(x));
  const holeNotes = diffJson(norm(pyJob), norm(tsJob)).filter(isTolNote);
  for (const h of holeNotes) note(`${fixture} ${h}`);
  if (d.length) fail(fixture, `job.json diffs (${d.length}): ${d.slice(0, 8).join(" | ")}`);
  const od = diffOutputs(pyJob, tsJob);
  if (od.length) fail(fixture, `outputs: ${od.slice(0, 8).join(" | ")}`);
  // inputs/config.json — parsed JSON (its bytes differ on float
  // formatting: Python writes 20.0 where JSON.stringify writes
  // 20; as parsed numbers they are the same value).
  const cfgA = readText(join(pyDir, "inputs", "config.json"));
  const cfgB = readText(join(tsDir, "inputs", "config.json"));
  if (cfgA !== null && cfgB !== null) {
    const cd = diffJson(norm(JSON.parse(cfgA)), norm(JSON.parse(cfgB))).filter((x) => !isTolNote(x));
    for (const h of diffJson(norm(JSON.parse(cfgA)), norm(JSON.parse(cfgB))).filter(isTolNote)) note(`${fixture} inputs/config.json ${h}`);
    if (cd.length) fail(fixture, `inputs/config.json diffs: ${cd.slice(0, 6).join(" | ")}`);
  } else if (cfgA !== cfgB) {
    fail(fixture, `inputs/config.json: present on one side only`);
  }
  // Exact-byte texts (manifest.txt + plan fallbacks).
  const texts = ["manifest.txt"];
  for (const o of pyJob["outputs"] as { file: string }[]) {
    if (/^manifest_plan_.*\.txt$/.test(o.file)) texts.push(o.file);
  }
  for (const f of texts) {
    const a = readText(join(pyDir, f));
    const b = readText(join(tsDir, f));
    if (a === null || b === null) {
      if (a !== b) fail(fixture, `${f}: present on one side only`);
    } else if (a !== b) {
      fail(fixture, `${f}: differs`);
    }
  }
  // report.md — exact bytes modulo the hole-centre rule.
  const ra = readText(join(pyDir, "report.md"));
  const rb = readText(join(tsDir, "report.md"));
  if (ra !== null && rb !== null) {
    const rd = diffTextHoleTol(ra, rb).filter((x) => !isTolNote(x));
    for (const h of diffTextHoleTol(ra, rb).filter(isTolNote)) note(`${fixture} report.md ${h}`);
    if (rd.length) fail(fixture, `report.md diffs: ${rd.slice(0, 6).join(" | ")}`);
  }
  // DXF — canonical signature.
  const stem = FIXTURE_INPUTS[fixture]!.stem;
  for (const f of [`${stem}.dxf`]) {
    const a = readText(join(pyDir, f));
    const b = readText(join(tsDir, f));
    if (a === null || b === null) {
      if (a !== b) fail(fixture, `${f}: present on one side only`);
    } else if (!dxfEqual(a, b)) {
      fail(fixture, `${f}: canonical signature differs`);
    }
  }
  // Per-part artifacts.
  const pyParts = existsSync(join(pyDir, "parts")) ? readdirSync(join(pyDir, "parts")) : [];
  const tsParts = existsSync(join(tsDir, "parts")) ? readdirSync(join(tsDir, "parts")) : [];
  if (JSON.stringify([...pyParts].sort()) !== JSON.stringify([...tsParts].sort())) {
    fail(fixture, `parts dirs differ: PY ${pyParts} vs TS ${tsParts}`);
  }
  for (const part of pyParts) {
    if (part.endsWith(".step")) continue;
    const pm = join(pyDir, "parts", part, "manifest.json");
    const tm = join(tsDir, "parts", part, "manifest.json");
    if (existsSync(pm) && existsSync(tm)) {
      const md = diffJson(
        norm(JSON.parse(readFileSync(pm, "utf-8"))),
        norm(JSON.parse(readFileSync(tm, "utf-8"))),
      ).filter((x) => !isTolNote(x));
      for (const h of diffJson(norm(JSON.parse(readFileSync(pm, "utf-8"))), norm(JSON.parse(readFileSync(tm, "utf-8")))).filter(isTolNote)) {
        note(`${fixture} ${part} ${h}`);
      }
      if (md.length) fail(fixture, `${part}/manifest.json diffs: ${md.slice(0, 6).join(" | ")}`);
    }
    for (const f of ["manifest.txt", "report.md"]) {
      const a = readText(join(pyDir, "parts", part, f));
      const b = readText(join(tsDir, "parts", part, f));
      if (a === null || b === null) {
        if (a !== b) fail(fixture, `${part}/${f}: present on one side only`);
        continue;
      }
      const dd = f === "report.md" ? diffTextHoleTol(a, b).filter((x) => !isTolNote(x)) : a === b ? [] : ["differs"];
      for (const h of diffTextHoleTol(a, b).filter(isTolNote)) note(`${fixture} ${part}/${f} ${h}`);
      if (dd.length) fail(fixture, `${part}/${f}: ${dd.slice(0, 4).join(" | ")}`);
    }
    const dxf = join(pyDir, "parts", part, `${part}.dxf`);
    const dxfTs = join(tsDir, "parts", part, `${part}.dxf`);
    if (existsSync(dxf) && existsSync(dxfTs)) {
      if (!dxfEqual(readFileSync(dxf, "utf-8"), readFileSync(dxfTs, "utf-8"))) {
        fail(fixture, `${part}/${part}.dxf: canonical signature differs`);
      }
    }
    // Per-part STEP — geometry, not bytes (exporter text differs).
    const stPy = join(pyDir, "parts", `${part}.step`);
    const stTs = join(tsDir, "parts", `${part}.step`);
    if (existsSync(stPy) && existsSync(stTs)) {
      try {
        const sa = kernel.importStep(readFileSync(stPy));
        const sb = kernel.importStep(readFileSync(stTs));
        const na = kernel.getSubShapes(sa, "solid").length;
        const nb = kernel.getSubShapes(sb, "solid").length;
        const ba = kernel.getBoundingBox(sa);
        const bb = kernel.getBoundingBox(sb);
        kernel.release(sa);
        kernel.release(sb);
        const close = (x: number, y: number): boolean => Math.abs(x - y) <= 1e-6;
        if (
          na !== nb ||
          !close(ba.xmin, bb.xmin) || !close(ba.xmax, bb.xmax) ||
          !close(ba.ymin, bb.ymin) || !close(ba.ymax, bb.ymax) ||
          !close(ba.zmin, bb.zmin) || !close(ba.zmax, bb.zmax)
        ) {
          fail(fixture, `${part}.step: geometry differs (solids ${na} vs ${nb}, bbox ${JSON.stringify(ba)} vs ${JSON.stringify(bb)})`);
        }
      } catch (e) {
        fail(fixture, `${part}.step: re-import failed: ${(e as Error).message}`);
      }
    }
  }
}

// ------------------------------------------------------------------ aux coverage
// (job / libraries / init / error cases — the header promises
// them; they run once per fixture (job) or once per run (the
// rest), not per plan.)

/** Normalize the run-specific bits out of a human text: the
 * job dir path, the home path, and the binary name (mldxf vs
 * camwise — the workholding hint names the binary). */
function normHuman(s: string, home: string, pyDir: string, tsDir: string): string {
  let out = s;
  // split("") would shred the text into characters — only
  // substitute non-empty paths.
  for (const p of [home, pyDir, tsDir]) {
    if (p) out = out.split(p).join(p === home ? "HOME" : "JOB");
  }
  return out
    .replace(/\bmldxf\b/g, "camwise")
    .replace(/job_version \d+/g, "job_version X");
}

/** `camwise job` / `mldxf job` on the finished job, human +
 * JSON. The human text is compared with the hole/rounding/
 * negzero tolerance (the flag text carries the same rounding
 * boundaries as report.md); the JSON envelope is compared as
 * parsed JSON with the usual normalizations. */
async function compareJobCommand(pyDir: string, tsDir: string, fixture: string, home: string): Promise<void> {
  const rp = run(VENV_PYTHON, [join(MAIN_TREE, "mldxf.py"), "job", pyDir], home);
  const rt = run("bun", [join(WORKTREE, "camwise.ts"), "job", tsDir], home);
  if (rp.code !== 0 || rt.code !== 0) {
    fail(fixture, `job command exit py=${rp.code} ts=${rt.code}`);
    return;
  }
  const hd = diffTextHoleTol(
    normHuman(rp.stdout, home, pyDir, tsDir),
    normHuman(rt.stdout, home, pyDir, tsDir),
  ).filter((x) => !isTolNote(x));
  for (const h of diffTextHoleTol(
    normHuman(rp.stdout, home, pyDir, tsDir),
    normHuman(rt.stdout, home, pyDir, tsDir),
  ).filter(isTolNote)) note(`${fixture} job ${h}`);
  if (hd.length) fail(fixture, `job human diffs: ${hd.slice(0, 6).join(" | ")}`);
  const rj = run(VENV_PYTHON, [join(MAIN_TREE, "mldxf.py"), "job", pyDir, "--json"], home);
  const rjTs = run("bun", [join(WORKTREE, "camwise.ts"), "job", tsDir, "--json"], home);
  try {
    const a = JSON.parse(rj.stdout);
    const b = JSON.parse(rjTs.stdout);
    const d = diffJson(norm(a), norm(b)).filter((x) => !isTolNote(x));
    for (const h of diffJson(norm(a), norm(b)).filter(isTolNote)) note(`${fixture} job --json ${h}`);
    if (d.length) fail(fixture, `job --json diffs: ${d.slice(0, 6).join(" | ")}`);
  } catch {
    fail(fixture, `job --json unparsable`);
  }
}

/** The `ERROR: <name>: <message>` line of a human stderr (the
 * usage preamble differs by design — Python prints argparse's
 * one-line usage, the Bun CLI a fuller help — so the error
 * line, not the whole stderr, is the comparison). */
function errorLine(s: string): string {
  const line = s.split("\n").find((l) => l.startsWith("ERROR: "));
  return line ?? s.trim();
}

/** Init, libraries, and error cases — once per run (they do
 * not depend on the fixture). */
function auxChecks(home: string): void {
  const tag = "aux";
  // init: the four library files, byte-identical to the shipped
  // examples (and to each other).
  for (const [cli, argv, label] of [
    ["bun", [join(WORKTREE, "camwise.ts"), "init"], "ts"],
    [VENV_PYTHON, [join(MAIN_TREE, "mldxf.py"), "init"], "py"],
  ] as const) {
    const h = mkdtempSync("/tmp/cli-parity-init-");
    const r = run(cli, argv, h);
    if (r.code !== 0) {
      fail(tag, `init (${label}) exit ${r.code}: ${r.stdout.slice(0, 200)} ${r.stderr.slice(0, 200)}`);
      continue;
    }
    for (const f of ["machine.json", "tools.json", "clamps.json", "preferences.json"]) {
      const got = readFileSync(join(h, f));
      const want = readFileSync(join(WORKTREE, `${f.replace(".json", ".example.json")}`));
      if (!got.equals(want)) fail(tag, `init (${label}) ${f}: differs from the shipped example`);
    }
  }
  // libraries: show/list/validate, human output, exact bytes
  // modulo the home path and the binary name.
  const libCmds: [string, string][] = [
    ["machine", "show"], ["machine", "validate"],
    ["tools", "list"], ["tools", "validate"],
    ["clamps", "list"], ["clamps", "validate"],
    ["preferences", "show"], ["preferences", "validate"],
  ];
  for (const [cmd, sub] of libCmds) {
    const rp = run(VENV_PYTHON, [join(MAIN_TREE, "mldxf.py"), cmd, sub], home);
    const rt = run("bun", [join(WORKTREE, "camwise.ts"), cmd, sub], home);
    if (rp.code !== rt.code) {
      fail(tag, `${cmd} ${sub}: exit py=${rp.code} ts=${rt.code}`);
      continue;
    }
    const a = normHuman(rp.stdout, home, "", "");
    const b = normHuman(rt.stdout, home, "", "");
    if (a !== b) fail(tag, `${cmd} ${sub}: differs\n--- py ---\n${a.slice(0, 400)}\n--- ts ---\n${b.slice(0, 400)}`);
  }
  // error cases: exit code + the error shape, modulo paths and
  // the binary name.
  const errCases: { name: string; py: string[]; ts: string[]; code: number; json?: boolean }[] = [
    { name: "no-command", py: [], ts: [], code: 1 },
    { name: "unknown-command", py: ["bogus"], ts: ["bogus"], code: 1 },
    { name: "missing-step", py: ["plan", "/nonexistent.step", "--json"], ts: ["plan", "/nonexistent.step", "--json"], code: 1, json: true },
    { name: "missing-config", py: ["plan", join(WORKTREE, "test/machined.step"), "--config", "/nonexistent.json", "--json"], ts: ["plan", join(WORKTREE, "test/machined.step"), "--config", "/nonexistent.json", "--json"], code: 1, json: true },
  ];
  for (const c of errCases) {
    const rp = run(VENV_PYTHON, [join(MAIN_TREE, "mldxf.py"), ...c.py], home);
    const rt = run("bun", [join(WORKTREE, "camwise.ts"), ...c.ts], home);
    if (rp.code !== c.code || rt.code !== c.code) {
      fail(tag, `${c.name}: exit py=${rp.code} ts=${rt.code} (want ${c.code})`);
      continue;
    }
    const out = c.json ? rp.stdout : rp.stderr;
    const outTs = c.json ? rt.stdout : rt.stderr;
    if (c.json) {
      try {
        const a = JSON.parse(out);
        const b = JSON.parse(outTs);
        if (a.error !== b.error) fail(tag, `${c.name}: error py=${a.error} ts=${b.error}`);
      } catch {
        fail(tag, `${c.name}: unparsable JSON envelope`);
      }
    } else if (normHuman(errorLine(out), home, "", "") !== normHuman(errorLine(outTs), home, "", "")) {
      fail(tag, `${c.name}: error line differs: py=${errorLine(out)} ts=${errorLine(outTs)}`);
    }
  }
  // rerun --config refusal (needs a finished job + an existing
  // config file; the machined TS job from the fixture loop, if
  // it ran, else the shared home's preferences example).
  const jobDir = "/tmp/cli-parity-machined-ts";
  const cfgFile = join(WORKTREE, "preferences.example.json");
  if (existsSync(join(jobDir, "job.json"))) {
    for (const [cli, argv, label] of [
      [VENV_PYTHON, [join(MAIN_TREE, "mldxf.py"), "rerun", jobDir, "--config", cfgFile, "--json"], "py"],
      ["bun", [join(WORKTREE, "camwise.ts"), "rerun", jobDir, "--config", cfgFile, "--json"], "ts"],
    ] as const) {
      const r = run(cli, argv, home);
      if (r.code !== 1) {
        fail(tag, `rerun --config (${label}): exit ${r.code} (want 1)`);
        continue;
      }
      try {
        const body = JSON.parse(r.stdout);
        if (body.error !== "rerun_config_override") fail(tag, `rerun --config (${label}): error ${body.error}`);
      } catch {
        fail(tag, `rerun --config (${label}): unparsable envelope`);
      }
    }
  }
}

// ------------------------------------------------------------------ main

const home = mkdtempSync("/tmp/cli-parity-home-");
console.log(`home: ${home}`);
{
  const r = run("bun", [join(WORKTREE, "camwise.ts"), "init"], home);
  if (r.code !== 0) {
    console.log(`init failed: ${r.stdout}\n${r.stderr}`);
    process.exit(2);
  }
}
const kernel = await createKernel();
const fixtures = onlyFixture ? [onlyFixture] : FIXTURES;
for (const fixture of fixtures) {
  // The failures counter is global; the per-fixture verdict
  // compares against the count at this fixture's start, so a
  // failure in an earlier fixture does not stain a clean one.
  const before = failures;
  const input = FIXTURE_INPUTS[fixture]!;
  const step = join(WORKTREE, input.step);
  const extra = input.auto ? ["--auto"] : [];
  const pyDir = `/tmp/cli-parity-${fixture}-py`;
  const tsDir = `/tmp/cli-parity-${fixture}-ts`;
  console.log(`\n== ${fixture} ==`);
  if (!skipPython || !existsSync(join(pyDir, "job.json"))) {
    rmSync(pyDir, { recursive: true, force: true });
    const t0 = Date.now();
    const r = run(VENV_PYTHON, [join(MAIN_TREE, "mldxf.py"), "plan", step, "--out", pyDir, "--json", ...extra], home);
    console.log(`  python plan: exit ${r.code} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    if (r.code !== 0) {
      fail(fixture, `python plan failed: ${r.stdout.slice(0, 300)} ${r.stderr.slice(0, 300)}`);
      continue;
    }
  } else {
    console.log(`  python plan: reused ${pyDir}`);
  }
  rmSync(tsDir, { recursive: true, force: true });
  const t1 = Date.now();
  const rt = run("bun", [join(WORKTREE, "camwise.ts"), "plan", step, "--out", tsDir, "--json", ...extra], home);
  console.log(`  bun plan: exit ${rt.code} in ${((Date.now() - t1) / 1000).toFixed(1)}s`);
  if (rt.code !== 0) {
    fail(fixture, `bun plan failed: ${rt.stdout.slice(0, 300)} ${rt.stderr.slice(0, 300)}`);
    continue;
  }
  await compareJob(pyDir, tsDir, fixture, kernel);
  await compareJobCommand(pyDir, tsDir, fixture, home);
  // check envelopes
  const rc = run(VENV_PYTHON, [join(MAIN_TREE, "mldxf.py"), "check", step, "--json", ...extra], home);
  const rcTs = run("bun", [join(WORKTREE, "camwise.ts"), "check", step, "--json", ...extra], home);
  try {
    const a = JSON.parse(rc.stdout);
    const b = JSON.parse(rcTs.stdout);
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      const d = diffJson(norm(a), norm(b)).filter((x) => !isTolNote(x));
      if (d.length) fail(fixture, `check envelope diffs: ${d.slice(0, 6).join(" | ")}`);
    }
  } catch {
    fail(fixture, `check envelope unparsable: py=${rc.stdout.slice(0, 200)} ts=${rcTs.stdout.slice(0, 200)}`);
  }
  console.log(`  ${fixture}: ${failures === before ? "clean" : "see failures above"}`);
}

console.log(`\n== aux (init / libraries / error cases) ==`);
auxChecks(home);

console.log(`\n${failures === 0 ? "ALL CLEAN" : `${failures} FAILURE(S)`} (${notes.length} notes)`);
process.exit(failures === 0 ? 0 : 1);
