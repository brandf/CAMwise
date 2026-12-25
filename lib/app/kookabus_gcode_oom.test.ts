// v428kookabusgcodeoom — fresh kookabus G-code OOM /
// 180 MB job.json (Round 8).
//
// Verify-first on base v4 e765093c (TMPDIR=tmp-scratch,
// node_modules copied boundaryraster sibling, never bun
// install; solo-ish lane, VM 8 GB, ~2.3 GB available at
// start): fresh kookabus plan (full) 128 s / peak RSS
// 834 MB, guides 4 s / 82 MB, toolpaths 52 s / 1759 MB
// — 452 ops, 1,506,900 moves, job.json 188,034,647 B
// (manifest.json byte-identical copy beside it) — then
// cmdGcode OOM-KILLED (rc 137) at 61 s after writing
// both posted files (side A 788 KB, side B 50 MB): it
// dies in the side-B parse / round-trip verify, never
// records a verified entry. The agent cannot emit /
// verify kookabus G-code end-to-end.
//
// Root-cause decomposition (separate processes, RSS
// sampled 50-100 ms, same fresh job):
// - Move-count blowup is one layer: P02 SIDE_B_POCKET
//   D9.90 (EM1.00, stepover 0.4 mm, area 13,151 mm2,
//   20 levels x 66,514 moves = 1,330,280 = 88% of all
//   moves; median segment 0.99 mm, 57k/66k collinear
//   per level). Next: P03 D6.00 EM1.59 91,191, P02
//   THROUGH_CUT EM0.50 46,480; everything else <19k.
//   The EM1.00-for-a-139x105-cavity sizing (inscribed
//   width 1.12 mm neck) is the named rest-machining
//   follow-up, not this slice: moves/outputs stay
//   byte-identical here.
// - Serialization memory: job.json parse alone 492 MB
//   RSS; validateJobEnvelope 950 MB (parse + flatten
//   for the motion check); canonicalJsonBytes 1093 MB
//   (job + sortDeep copy + 188 MB string);
//   toolpathsIdentityBytes 1057 MB (169 MB string);
//   cuttimeEnvelope with the caller's job retained
//   1344 MB (re-reads + re-parses job.json + flatten).
// - G-code path: postJob side B 1244 MB (job + 1.48M
//   line strings + 52 MB text); parseGcode side B
//   583 MB alone; prepareSim + grid + sim sweep A
//   1262 MB; roundTripVerify side B ALONE 3040 MB
//   peak (verified true, mismatched 0, 7.68M columns
//   @0.1 mm) — five copies of 1.48M moves coexist:
//   job operations, parsed moves, flat A, synthetic
//   ops, flat B, plus two dexel grids. cmdGcode adds
//   the retained manifest job (~490 MB), the retained
//   raw job.json string (188 MB) and posted text on
//   top, and after the envelope would re-load the job,
//   re-parse it for cuttime, canonicalise + validate
//   it for publish, and load it again for the payload.
//   Guides-first toolpaths hang is already fixed by
//   v428kookabuschecka (guide layer never assembled);
//   guides here is 4 s.
//
// Leg: the real fresh kookabus pipeline, one child
// process per stage (RSS isolation; a child OOM cannot
// take the suite down), peak RSS sampled in-child.
// Plan/guides/toolpaths peaks are controls (<2048 MB
// on base solo; under sibling load the base toolpaths
// child was itself OOM-killed in the M1 leg run —
// 183 s, both tests RED — so toolpaths peak must come
// down too, not only gcode); the gcode stage must
// complete with
// both entries verified, round-trip mismatched 0, and
// peak RSS < 2048 MB — RED on base (child OOM-killed,
// no verified entry), the bar the M2 streaming /
// bounded-memory fix must meet. Move/op counts and
// posted move counts pin byte-identical output shape.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/app/kookabus_gcode_oom.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
const RSS_BAR_MB = 2048;

type Obj = Record<string, any>;

let root = "";
const stages: Record<string, Obj> = {};
const stageRc: Record<string, number | null> = {};

const CHILD = `
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
const REPO = process.argv[2];
const ROOT = process.argv[3];
const stage = process.argv[4];
let peak = 0;
const iv = setInterval(() => {
  peak = Math.max(peak, process.memoryUsage().rss);
}, 25);
const t0 = Date.now();
function report(extra = {}) {
  clearInterval(iv);
  peak = Math.max(peak, process.memoryUsage().rss);
  const jobDir = join(ROOT, "job");
  const files = {};
  for (const f of ["job.json", "manifest.json"]) {
    const p = join(jobDir, f);
    if (existsSync(p)) files[f] = statSync(p).size;
  }
  console.log(JSON.stringify({
    stage, secs: (Date.now() - t0) / 1000,
    peakRSS_MB: Math.round(peak / 1048576), files, ...extra,
  }));
}
const { cmdPlan, cmdGuides, cmdToolpaths, cmdGcode } =
  await import(join(REPO, "lib/app/commands.ts"));
mkdirSync(join(ROOT, "home"), { recursive: true });
for (const f of ["machine.json", "clamps.json"]) {
  const dst = join(ROOT, "home", f);
  if (!existsSync(dst)) {
    copyFileSync(
      join(REPO, "lib/pipeline/testdata/guides-fixture", f), dst);
  }
}
const ctx = { json: true, configPath: null,
  home: join(ROOT, "home"), signal: null };
const jobDir = join(ROOT, "job");
try {
  if (stage === "plan") {
    await cmdPlan(ctx, {
      step: join(REPO, "test/external/kookabus-03-enclosure.step"),
      out: jobDir, mode: "full",
    });
    report();
  } else if (stage === "guides") {
    await cmdGuides(ctx, { job_dir: jobDir });
    report();
  } else if (stage === "toolpaths") {
    const r = await cmdToolpaths(ctx, { job_dir: jobDir });
    report({ stats: r.payload.job.toolpaths.stats });
  } else if (stage === "gcode") {
    const r = await cmdGcode(ctx, { job_dir: jobDir });
    report({
      gcodes: r.payload.gcodes.map((e) => ({
        file: e.file, side: e.side ?? null,
        verified: e.verified, sha256: e.sha256,
        bytes: statSync(join(jobDir, e.file)).size,
      })),
      roundtrip: r.payload.roundtrip,
      posted: r.payload.posted,
    });
  }
} catch (e) {
  report({ error: e?.errorName ?? e?.code ?? String(e),
    message: String(e?.message ?? e).slice(0, 500) });
  process.exit(1);
}
`;

function runStage(stage: string): void {
  const childPath = join(root, "child.ts");
  const res = spawnSync(
    process.execPath,
    [childPath, REPO, root, stage],
    {
      encoding: "utf-8",
      timeout: 600_000,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, TMPDIR: SCRATCH },
    },
  );
  stageRc[stage] = res.status;
  const lines = (res.stdout ?? "").trim().split("\n").filter(Boolean);
  const last = lines[lines.length - 1];
  try {
    stages[stage] = JSON.parse(last ?? "{}") as Obj;
  } catch {
    stages[stage] = {
      error: "no_json_report",
      stdout_tail: (res.stdout ?? "").slice(-500),
      stderr_tail: (res.stderr ?? "").slice(-500),
      signal: res.signal,
    };
  }
  stages[stage].signal = res.signal;
  stages[stage].stderr_tail = (res.stderr ?? "").slice(-300);
}

beforeAll(() => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "kookagcodeoom-"));
  writeFileSync(join(root, "child.ts"), CHILD);
  for (const stage of ["plan", "guides", "toolpaths", "gcode"]) {
    runStage(stage);
    // A dead stage makes later stages meaningless (and a
    // gcode OOM on base must not cascade into retries).
    if (stageRc[stage] !== 0) break;
  }
}, 900_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("v428kookabusgcodeoom fresh kookabus gcode memory", () => {
  test("plan/guides/toolpaths controls: 452 ops, 1,506,900 moves, peaks under bar", () => {
    expect(stageRc.plan).toBe(0);
    expect(stageRc.guides).toBe(0);
    expect(stageRc.toolpaths).toBe(0);
    expect(stages.toolpaths.stats).toEqual({
      arc: 2101, feed: 1484471, moves: 1506900,
      operations: 452, rapid: 20328,
    });
    expect(stages.toolpaths.files["job.json"]).toBeGreaterThan(150_000_000);
    expect(stages.plan.peakRSS_MB).toBeLessThan(RSS_BAR_MB);
    expect(stages.guides.peakRSS_MB).toBeLessThan(RSS_BAR_MB);
    expect(stages.toolpaths.peakRSS_MB).toBeLessThan(RSS_BAR_MB);
  });

  test("gcode completes verified within the RSS bar (RED on base: OOM-killed)", () => {
    // Boolean-first asserts: a stage dump is huge.
    expect(stageRc.gcode === 0).toBe(true);
    expect(stages.gcode.error).toBeUndefined();
    const gcodes = stages.gcode.gcodes as Obj[];
    expect(gcodes.length).toBe(2);
    expect(gcodes.map((g) => g.side)).toEqual(["A", "B"]);
    expect(gcodes.every((g) => g.verified === true)).toBe(true);
    expect(stages.gcode.roundtrip.mismatched).toBe(0);
    expect(stages.gcode.roundtrip.verified).toBe(true);
    expect(stages.gcode.posted.moves.total).toBeGreaterThan(1_500_000);
    expect(stages.gcode.peakRSS_MB).toBeLessThan(RSS_BAR_MB);
  });
});
