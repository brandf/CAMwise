// v428clampbalancewarn — rated-insufficient clamp balance
// must not pass silently (Round 9 residual).
//
// Verify-first census on base v4 f8284bb9 (TMPDIR=
// tmp-scratch, node_modules copied boundaryraster sibling,
// never bun install; bench home copied read-only from
// camwise-v4, stored bench jobs read-only):
//
// 1. The recorded rating never reaches the balance.
//    clamps.json / the UI record `hold_force_n`
//    (config-validate CLAMP_KEYS, server UI), but guides
//    read `hold_down_force_n` (lib ClampEntry) and
//    loadClamps maps nothing. Fresh 6inRing plan + bench
//    home with hold_force_n 5 and 200 both guide
//    UNPROVEN "hold-down force is unrated" (2 clamps,
//    required 48.37 N) — a recorded rating is silently
//    ignored, so rated-proven AND rated-insufficient are
//    both unreachable through real config. (The shipped
//    clamps.example.json even tells the user to record
//    `hold_down_force_n`, which the validator rejects as
//    an unknown key.) Direct computeGuides callers using
//    the lib key do reach the rated paths below.
// 2. Rated top-down, guides fixture (160x90, worst cut
//    2.58 N): unrated -> 2 clamps UNPROVEN req 30.47 N;
//    rated 5/10 (count 4) -> greedy exhausts the
//    inventory (4 placed) and still INSUFFICIENT
//    (req-max 44.64 N), emitted warn-only; rated 20 ->
//    4 placed PROVEN; 30 -> 3 PROVEN; 31 -> 2 PROVEN.
//    Count 2 rated 30 -> INSUFFICIENT emitted. Count 6
//    rated 10 -> 5 placed PROVEN (more clamps is a real
//    remedy). Fresh 6inRing: rated 5 -> 4 placed
//    INSUFFICIENT (flown-aware req-max 87.50 N), 25 ->
//    4 PROVEN, 200 -> 2 PROVEN.
// 3. Pin / edge-push as the T-track type: INSUFFICIENT
//    at every lateral rating (5/50/500, even unrated)
//    — neither provides hold-down, so the lift moment
//    is unresisted in the model; 4 placed, emitted
//    warn-only with a misleading "demands 0.00 N of
//    hold-down (unrated)" note.
// 4. Bench census: stored bench jobs are all unrated
//    top-down (container/eight_parts/kookabus/
//    real_container_auto UNPROVEN, machined single-
//    clamp INSUFFICIENT already refusing); bench home
//    clamp unrated count 4. A refusal on
//    insufficient-with->=2-placed breaks no bench job
//    and no five-job pin; unproven/proven placements
//    stay byte-identical. Zero placement keeps the
//    pinned place-by-hand recommendation (female job),
//    single clamp on a small sheet unchanged, single
//    clamp on a wide sheet already refuses by name.
//
// 5. Adjacent-suite census (M2): unrated top-down can
//    also verdict INSUFFICIENT by geometry alone —
//    collinear plug clamps (all on y=6 / y=84, zero tip
//    lever about the clamp line) in
//    inlay_plug_clamp_guide. Refusing those breaks a
//    reachable plug workflow and is outside the rated
//    scope; they keep the warn path (residual, named).
//
// Slice shape (M2): the recorded `hold_force_n` wins
// (legacy lib key still honoured), and a final balance
// verdict INSUFFICIENT with >= 2 clamps placed and a
// rating recorded refuses by name
// (guides_clamp_balance_insufficient) with the binding
// constraint decomposed (placed/available, rated vs
// required, worst cut, no-hold-down for pin/edge) and
// the remedy (stronger/more clamps, longer moment arm,
// top-down workholding, re-plan). Unrated placements
// (unproven or geometry-insufficient) warn unchanged.
// Never weaken keep-out, never invent a rating.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/app/clamp_balance_warn.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { computeGuides } from "../pipeline/guides.ts";
import { CamwiseError } from "../model/errors.ts";
import type { Job } from "../model/job.ts";
import type { ClampsFile, Machine } from "../model/config.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const BENCH_HOME = join(REPO, "docs-v4", "bench", "home");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");

type Obj = Record<string, any>;

let root = "";
function scratchRoot(): string {
  if (!root) {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "clampbalancewarn-"));
  }
  return root;
}
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const load = <T,>(n: string): T =>
  JSON.parse(readFileSync(join(FIXTURE, n), "utf-8")) as T;
const fixtureDxf = () => readFileSync(join(FIXTURE, "real_container.dxf"), "utf-8");

function guidesWith(over: Obj) {
  const clamps = load<ClampsFile>("clamps.json") as Obj;
  Object.assign(clamps.clamps[0], over);
  return computeGuides(
    load<Job>("job.json"), fixtureDxf(),
    load<Machine>("machine.json"), clamps as ClampsFile,
  );
}
function refusalWith(over: Obj): CamwiseError {
  let thrown: unknown = null;
  try {
    guidesWith(over);
  } catch (e) {
    thrown = e;
  }
  expect(thrown).toBeInstanceOf(CamwiseError);
  return thrown as CamwiseError;
}

describe("rated-insufficient balance refusal (guides fixture)", () => {
  test("recorded hold_force_n 10, count 4: named refusal, rated vs required decomposed", () => {
    const err = refusalWith({ hold_force_n: 10 });
    expect(String(err.errorName)).toBe("guides_clamp_balance_insufficient");
    expect(err.message).toContain("test-tt-clamp");
    expect(err.message).toContain("10");
    expect(err.message).toContain("44.64");
    expect(err.message).toMatch(/stronger|more clamp/i);
  });

  test("legacy hold_down_force_n 10, count 2: named refusal", () => {
    const err = refusalWith({ hold_down_force_n: 10, count: 2 });
    expect(String(err.errorName)).toBe("guides_clamp_balance_insufficient");
    expect(err.message).toContain("30.47");
  });

  test("pin / edge-push provide no hold-down: named refusal at any lateral rating", () => {
    for (const type of ["pin", "edge_push"]) {
      const err = refusalWith({ type, lateral_capacity_n: 500 });
      expect(String(err.errorName)).toBe("guides_clamp_balance_insufficient");
      expect(err.message).toMatch(/no hold-down/i);
    }
  });

  test("controls: unrated unproven and rated-proven placements unchanged", () => {
    const unrated = guidesWith({});
    expect(unrated.clamps.map((c) => [c.x_mm, c.y_mm])).toEqual([[125, 84], [70, 6]]);
    expect(unrated.balance.verdict).toBe("unproven");
    expect(unrated.balance.required_hold_down_max_n).toBe(30.47);

    const proven2 = guidesWith({ hold_force_n: 31 });
    expect(proven2.clamps.map((c) => [c.x_mm, c.y_mm])).toEqual([[125, 84], [70, 6]]);
    expect(proven2.balance.verdict).toBe("proven");

    const proven4 = guidesWith({ hold_force_n: 20 });
    expect(proven4.clamps).toHaveLength(4);
    expect(proven4.balance.verdict).toBe("proven");

    // More clamps is a real remedy: count 6 at rated 10 proves.
    const proven5 = guidesWith({ hold_force_n: 10, count: 6 });
    expect(proven5.clamps).toHaveLength(5);
    expect(proven5.balance.verdict).toBe("proven");

    // Residual, named: unrated pin/edge still warns
    // (insufficient, no rating recorded to refuse on).
    const unratedPin = guidesWith({ type: "pin" });
    expect(unratedPin.clamps.length).toBeGreaterThanOrEqual(2);
    expect(unratedPin.balance.verdict).toBe("insufficient");
  });

  test("hostile zero-placement flown refusal unchanged", () => {
    const job = load<Job>("job.json") as Obj;
    const blanket = (moves: Obj[]): Obj => ({
      operation: "pocket",
      layer: "P01_P01__POCKET_D6.50_START1.50",
      tool_id: "EM6.35",
      feed_mm_s: 30,
      plunge_mm_s: 10,
      spindle_rpm: 20000,
      moves,
    });
    job.toolpaths = {
      version: 1,
      plan: "A",
      clearance_z_mm: 14.5,
      operations: [
        blanket([
          { t: "rapid", x: 0, y: 6, z: 14.5 },
          { t: "feed", x: 0, y: 6, z: 5 },
          { t: "feed", x: 160, y: 6, z: 5 },
          { t: "rapid", x: 160, y: 6, z: 14.5 },
          { t: "rapid", x: 0, y: 84, z: 14.5 },
          { t: "feed", x: 0, y: 84, z: 5 },
          { t: "feed", x: 160, y: 84, z: 5 },
          { t: "rapid", x: 160, y: 84, z: 14.5 },
          { t: "rapid", x: 144, y: 0, z: 14.5 },
          { t: "feed", x: 144, y: 0, z: 5 },
          { t: "feed", x: 144, y: 90, z: 5 },
        ]),
      ],
      skipped: [],
      stats: { operations: 1, moves: 11, rapid: 5, feed: 6, arc: 0 },
    };
    let thrown: unknown = null;
    try {
      computeGuides(
        job as Job, fixtureDxf(),
        load<Machine>("machine.json"), load<ClampsFile>("clamps.json"),
      );
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CamwiseError);
    expect(String((thrown as CamwiseError).errorName))
      .toBe("guides_clamp_toolpath_collision");
  });
});

const benchPresent = existsSync(join(BENCH_HOME, "machine.json")) &&
  existsSync(join(BENCH_HOME, "clamps.json"));

describe("fresh 6inRing job (e2e, bench home copied in)", () => {
  test.skipIf(!benchPresent)(
    "weak recorded rating refuses; stronger remedy guides -> toolpaths -> G-code verified -> sim clamp/holder 0",
    () => {
      const dir = mkdtempSync(join(scratchRoot(), "fresh-"));
      for (const [name, rated] of [["weak", 5], ["strong", 200]] as const) {
        const home = join(dir, `${name}-home`);
        mkdirSync(home, { recursive: true });
        for (const f of ["machine.json", "clamps.json", "tools.json", "preferences.json"]) {
          if (existsSync(join(BENCH_HOME, f))) copyFileSync(join(BENCH_HOME, f), join(home, f));
        }
        const clamps = JSON.parse(readFileSync(join(home, "clamps.json"), "utf-8")) as Obj;
        clamps.clamps[0].hold_force_n = rated;
        writeFileSync(join(home, "clamps.json"), JSON.stringify(clamps, null, 2));
      }
      const child = join(dir, "child.ts");
      writeFileSync(child, `
import { readFileSync } from "node:fs";
import { join } from "node:path";
const REPO = process.argv[2], ROOT = process.argv[3];
const { cmdPlan, cmdGuides, cmdToolpaths, cmdGcode, cmdSim } =
  await import(join(REPO, "lib/app/commands.ts"));
const ctx = (home) => ({ json: true, configPath: null, home, signal: null });
const weak = join(ROOT, "weak-home"), strong = join(ROOT, "strong-home");
const jobDir = join(ROOT, "job");
await cmdPlan(ctx(weak), {
  step: join(REPO, "test/external/6inRing.step"), out: jobDir, mode: "full",
});
let refusal = null;
try { await cmdGuides(ctx(weak), { job_dir: jobDir }); }
catch (e) { refusal = { name: String(e.errorName ?? e.name), message: String(e.message) }; }
// Remedy the refusal names: a stronger clamp, rating recorded.
await cmdGuides(ctx(strong), { job_dir: jobDir });
await cmdToolpaths(ctx(strong), { job_dir: jobDir });
// Guides again flown-aware, then post + sim verify (records
// the toolpaths fingerprint) + G-code verify against it.
await cmdGuides(ctx(strong), { job_dir: jobDir });
await cmdGcode(ctx(strong), { job_dir: jobDir, post: "masso-mm" });
await cmdSim(ctx(strong), { job_dir: jobDir, verify: true });
await cmdGcode(ctx(strong), { job_dir: jobDir, post: "masso-mm", verify: true });
const job = JSON.parse(readFileSync(join(jobDir, "job.json"), "utf-8"));
console.log(JSON.stringify({
  refusal,
  clamps: job.workholding.clamps.map((c) => [c.x_mm, c.y_mm]),
  verdict: job.workholding.balance.verdict,
  required: job.workholding.balance.required_hold_down_max_n,
  rated: job.workholding.clamps.map((c) => c.force_check.hold_force_n),
  gcodeVerified: (job.gcode ?? []).map((g) => g.verified),
  clampCollision: job.clamp_collision?.collision_count ?? null,
  holderCollision: job.holder_collision?.collision_count ?? null,
}));
`);
      const res = spawnSync(process.execPath, [child, REPO, dir], {
        encoding: "utf-8", timeout: 600_000,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, TMPDIR: SCRATCH },
      });
      expect(res.status).toBe(0);
      const out = JSON.parse((res.stdout ?? "").trim().split("\n").pop() ?? "{}") as Obj;
      expect(out.refusal?.name).toBe("guides_clamp_balance_insufficient");
      expect(out.refusal?.message).toContain("5");
      expect(out.verdict).toBe("proven");
      expect(out.clamps.length).toBeGreaterThanOrEqual(2);
      expect(out.rated).toEqual(out.clamps.map(() => 200));
      expect(out.gcodeVerified).toContain(true);
      expect(out.clampCollision).toBe(0);
      expect(out.holderCollision).toBe(0);
    },
    900_000,
  );
});
