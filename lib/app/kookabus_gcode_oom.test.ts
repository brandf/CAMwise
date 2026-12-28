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
// v428fullpassh3env: the fixture now plans at
// clamp_margin_mm 20 (bench preferences value). At the
// default margin 15 the fresh plan places one clamp
// (465,6) and v428loopkeepout refuses guides
// guides_clamp_balance_insufficient (near miss 13.42 mm
// vs 14.53 mm keep-out; refusal remedy margin >= 17) —
// reproduced solo Dec 28: plan rc=0, guides rc=1, so
// toolpaths/gcode never ran. The refusal and the
// margin-20 placement stay pinned by clamp_loop_keepout;
// RSS bar and verified/round-trip assertions unchanged.
// Stats pin decomposed (not a five-job pin): the
// 452 ops / 1,506,900 moves / 188 MB job premise was
// retired by v428em1cavityrest bulk+rest split of the
// P02 cavity (EM1 whole-pocket 66,514 moves/level ->
// bulk 18,714x10 + rest 1,665x20; stock_oopsie header
// already records 462 ops / 334,366 moves). Measured
// first-hand Dec 28 at BOTH margins 15 and 20:
// 462 ops, 334,366 moves (rapid 9,076 feed 324,149
// arc 1,141), job.json 42,508,811 B at margin 15,
// toolpaths peak 371 MB. Exact-stats equality kept
// at the decomposed values; size/posted floors set
// below the measured job, RSS bar unchanged.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/app/kookabus_gcode_oom.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  statSync, writeFileSync,
} from "node:fs";
import {
  canonicalJsonBytes, writeCanonicalJsonFile,
} from "./assemble.ts";
import {
  flattenToolpaths, iterateFlatMoves, parseGcode,
  parseGcodeLines, iterateParsedMoves, postJob,
  postJobStreaming, roundTripVerify, roundTripVerifyMoves,
  summarizeMotion, summarizeToolpathsMotion, getPost,
  streamCanonicalJson, toolpathsSha256, cuttimeForJob,
} from "../execution/index.ts";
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
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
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
  // Sync stages starve the sampler; ru_maxrss is the true
  // peak (KB on Linux).
  peak = Math.max(peak, process.memoryUsage().rss,
    (process.resourceUsage?.().maxrss ?? 0) * 1024);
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
writeFileSync(join(ROOT, "config20.json"),
  JSON.stringify({ clamp_margin_mm: 20 }));
const ctx = { json: true,
  configPath: join(ROOT, "config20.json"),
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

describe("v428kookabusgcodeoom fresh kookabus gcode memory", () => {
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

  test("plan/guides/toolpaths controls: 462 ops, 334,366 moves, peaks under bar", () => {
    expect(stageRc.plan).toBe(0);
    expect(stageRc.guides).toBe(0);
    expect(stageRc.toolpaths).toBe(0);
    expect(stages.toolpaths.stats).toEqual({
      arc: 1141, feed: 324149, moves: 334366,
      operations: 462, rapid: 9076,
    });
    expect(stages.toolpaths.files["job.json"]).toBeGreaterThan(40_000_000);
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
    expect(stages.gcode.posted.moves.total).toBeGreaterThan(300_000);
    expect(stages.gcode.peakRSS_MB).toBeLessThan(RSS_BAR_MB);
  });
});

// M2 streaming equivalence legs: every streamed path must
// produce byte-/number-identical output to the collected
// path it replaces, and hostile inputs keep their named
// refusals. (The e2e leg above is the memory proof.)
describe("v428kookabusgcodeoom streaming equivalence", () => {
  const tp: Obj = {
    version: 1, plan: "A", clearance_z_mm: 15,
    operations: [
      { operation: "pocket", layer: "POCKET", tool_id: "EM6.35",
        feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
        pass: { kind: "rough", stepdown_index: 0 },
        moves: [
          { t: "rapid", x: 10, y: 10, z: 15 },
          { t: "feed", x: 10, y: 10, z: 5 },
          { t: "feed", x: 40, y: 10, z: 5 },
          { t: "arc", x: 40, y: 40, z: 5, i: 0, j: 15, cw: false },
          { t: "feed", x: 10, y: 40, z: 5, feed_mm_s: 45 },
          { t: "rapid", x: 10, y: 40, z: 15 },
        ] },
      { operation: "profile", layer: "PROFILE", tool_id: "EM3.17",
        feed_mm_s: 20, plunge_mm_s: 8, spindle_rpm: 18000,
        pass: { kind: "rough", stepdown_index: 0 },
        moves: [
          { t: "rapid", x: 0, y: 0, z: 15 },
          { t: "feed", x: 0, y: 0, z: 0 },
          { t: "feed", x: 50, y: 0, z: 0 },
          { t: "feed", x: 50, y: 50, z: 0 },
          { t: "rapid", x: 50, y: 50, z: 15 },
        ] },
      { operation: "facing", layer: "FACING", tool_id: "EM6.35",
        feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
        pass: { kind: "rough", stepdown_index: 0 }, moves: [] },
    ],
    skipped: [],
    stats: { operations: 3, moves: 11, rapid: 4, feed: 6, arc: 1 },
  };
  const job: Obj = {
    job_id: "stream-equiv", job_version: 3, z_top: 10,
    material: { x: 60, y: 60, thickness: 10 },
    suggested_material: { x: 60, y: 60, thickness: 10 },
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    layers: [],
    tool_plan: { chosen: "A", plans: [{ id: "A", tools: [
      { id: "EM6.35", name: "End Mill 6.35 mm", tool_number: 1,
        dia_mm: 6.35, kind: "endmill" },
      { id: "EM3.17", name: "End Mill 3.17 mm", tool_number: 2,
        dia_mm: 3.17, kind: "endmill" },
    ] }] },
    toolpaths: tp,
  };

  test("canonical streaming == sortDeep oracle, hostile shapes", () => {
    const sortDeep = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(sortDeep);
      if (typeof v === "object" && v !== null) {
        const out: Obj = {};
        for (const k of Object.keys(v as Obj).sort()) {
          const val = (v as Obj)[k];
          if (val === undefined) continue;
          out[k] = sortDeep(val);
        }
        return out;
      }
      return v;
    };
    const oracle = (v: unknown) =>
      `${JSON.stringify(sortDeep(v), null, 2)}\n`;
    const shapes: unknown[] = [
      job,
      { b: 1, a: [1, undefined, NaN, Infinity, -0, 1e21], "10": "x", "2": "y" },
      JSON.parse('{"__proto__": {"polluted": false}, "a": 1}'),
      { nested: { z: [{ y: 2 }, {}], a: null }, empty: {}, arr: [] },
      { toJSON: () => ({ unsorted: 1, a: 2 }) },
      "plain", 42, null, [3, [2, [1]]],
    ];
    for (const shape of shapes) {
      expect(canonicalJsonBytes(shape)).toBe(oracle(shape));
      const chunks: string[] = [];
      streamCanonicalJson((c) => chunks.push(c), shape);
      expect(chunks.join("")).toBe(oracle(shape));
    }
    // Fingerprint unchanged by the sink generalisation.
    expect(toolpathsSha256(tp)).toMatch(/^[0-9a-f]{64}$/);
    // File writer byte-identical.
    mkdirSync(SCRATCH, { recursive: true });
    const dir = mkdtempSync(join(SCRATCH, "kookagcodeoom-canon-"));
    try {
      const path = join(dir, "job.json");
      writeCanonicalJsonFile(path, job);
      expect(readFileSync(path, "utf-8")).toBe(canonicalJsonBytes(job));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("flat-move stream + motion summary == collected flatten", () => {
    const flat = flattenToolpaths(tp as never);
    const streamed = [...iterateFlatMoves(tp as never)];
    expect(streamed.map((e) => e.move)).toEqual(flat.moves);
    expect(streamed.map((e) => e.op.toolId)).toEqual(
      flat.moves.map((m) => flat.operations[m.opIndex]!.toolId));
    expect(summarizeToolpathsMotion(tp as never)).toEqual(
      summarizeMotion(flat));
    const cut = cuttimeForJob(job, true, "equiv");
    expect(cut.ok).toBe(true);
    expect(cut.moves).toBe(11);
    expect(cut.operations).toBe(3);
    expect(cut.motion_time_s).toBe(
      Math.round(summarizeMotion(flat).totalSeconds * 10) / 10);
  });

  test("post streaming == post text; parse streaming == parse", () => {
    const post = getPost("masso-mm");
    const jobIn = {
      job_id: "stream-equiv",
      toolpaths: tp,
      planTools: [
        { id: "EM6.35", name: "End Mill 6.35 mm", toolNumber: 1,
          diaMm: 6.35, kind: "endmill" },
        { id: "EM3.17", name: "End Mill 3.17 mm", toolNumber: 2,
          diaMm: 3.17, kind: "endmill" },
      ],
      stockTopMm: 10, zZero: "top",
    } as never;
    const collected = postJob(jobIn, post);
    const lines: string[] = [];
    const streamed = postJobStreaming(jobIn, post, (l) => lines.push(l));
    expect(lines.join("\n") + "\n").toBe(collected.text);
    expect(streamed.lines).toBe(collected.lines);
    expect(streamed.moves).toEqual(collected.moves);
    expect(streamed.tools).toEqual(collected.tools);

    const toolByNumber = new Map([[1, "EM6.35"], [2, "EM3.17"]]);
    const opts = { stockTopMm: 10, toolByNumber };
    const parsed = parseGcode(collected.text, opts);
    expect(parseGcodeLines(collected.text.split("\n"), opts)).toEqual(parsed);
    const gen = iterateParsedMoves(collected.text.split("\n"), opts);
    const moves = [];
    let step = gen.next();
    while (!step.done) { moves.push(step.value); step = gen.next(); }
    expect(moves).toEqual(parsed.moves);
    expect(step.value.tools).toEqual(parsed.tools);
    // Hostile: unsupported word still refuses by name, streamed.
    expect(() => parseGcodeLines(
      ["G21", "G90", "(Tool change: EM6.35)", "T1 M6", "G73 X1 Y1 Z1"],
      opts,
    )).toThrow(/gcode_parse_unsupported|outside the parser/);
    expect(() => parseGcodeLines(["G21", "(no motion)"], opts))
      .toThrow(/no motion/);
  });

  test("round-trip stream == collected; hostile shift unverified", () => {
    const post = getPost("masso-mm");
    const collected = postJob({
      job_id: "stream-equiv", toolpaths: tp,
      planTools: [
        { id: "EM6.35", name: "End Mill 6.35 mm", toolNumber: 1,
          diaMm: 6.35, kind: "endmill" },
        { id: "EM3.17", name: "End Mill 3.17 mm", toolNumber: 2,
          diaMm: 3.17, kind: "endmill" },
      ],
      stockTopMm: 10, zZero: "top",
    } as never, post);
    const toolByNumber = new Map([[1, "EM6.35"], [2, "EM3.17"]]);
    const opts = { stockTopMm: 10, toolByNumber };
    const parsed = parseGcode(collected.text, opts);
    const viaCollected = roundTripVerify(job, parsed);
    const viaStream = roundTripVerifyMoves(
      job, iterateParsedMoves(collected.text.split("\n"), opts));
    expect(viaStream).toEqual(viaCollected);
    expect(viaStream.verified).toBe(true);
    expect(viaStream.mismatched).toBe(0);
    // Hostile: every parsed X shifted +1 mm must not verify.
    const shifted = parsed.moves.map((m) => ({ ...m, x: m.x + 1 }));
    const hostile = roundTripVerifyMoves(job, shifted);
    expect(hostile.verified).toBe(false);
    expect(hostile.maxCluster).toBeGreaterThan(3);
  });
});
