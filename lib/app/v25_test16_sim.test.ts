// v428v25test16sim — verify-v25 test 16 adjudication.
//
// M1 measurement on base v4 11c5960a (container default job,
// plan -> toolpaths -> simVerifyEnvelope, solo): sim_mismatch,
// global 37,572 columns below intended floor, worst 1.5 mm,
// all in frame A (h=8.00 vs F=9.50), frame B gouge 0, layer
// probes 9203/0 failed, side_b_sim pass (186 probes, gouge 0).
// Decomposition: the columns are the ring outside P01's outer
// wall (r23) out to r~23.64+ — P01_POCKET_D1.50 is a 5.03 mm
// annulus (outer r23, island r17.97) cut with EM6.35 under a
// declared B24 overcut of 0.66 mm/side, so the intended floor
// F covers the annulus expanded 0.66 mm past each wall
// (r<=23.66). The wall ring flies at centre r20.495 (disc edge
// r23.67, the declared overcut), but the ISLAND contour flies
// at centre r21.145 = island r17.97 + full toolR 3.175 —
// buildPocket offsets island contours by toolR + allowance
// and ignores the declared overcut, so its disc reaches
// r24.32, a second 0.66 mm past the outer wall beyond the
// declared overcut. That is a real flown-geometry defect, not
// frame superposition (per-(setup,sheet) verdicts already
// separate A/B; frame B is clean): before two-sided deferral
// the same-frame profile kerf F (floor 0 around the outline)
// masked the excess ring; with the profile deferred to side
// B the A-frame global check exposes it. Fix: island contours
// in an overcut pocket offset by the same wallOff as the wall
// ring (toolR + allowance - overcut - 0.01), so the disc
// overcuts the island by the declared amount and no more
// past the opposite wall. Never weaken the floor check.
//
// E2E LEG: two-sided container plan -> toolpaths -> gcode ->
// sim ok/verified, gouge 0; hostile side-B shallow pocket
// fails side_b_leftover by name, hostile side-B shifted
// pocket gouges by name.
//
// Run: bun test lib/app/v25_test16_sim.test.ts
import { describe, test, expect, beforeAll } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { cmdGcode, cmdPlan, cmdSim, cmdToolpaths } from "./commands.ts";
import { buildPocket } from "../execution/toolpaths.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import type { Loop } from "../geometry/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
const STEP = join(REPO, "test", "real_container.step");

type Obj = Record<string, any>;

let home: string;
let jobDir: string;

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  const root = mkdtempSync(join(SCRATCH, "v25test16-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  jobDir = join(root, "job");
  const ctx = { json: true, configPath: null, home, signal: null };
  await cmdPlan(ctx, { step: STEP, out: jobDir });
  await cmdToolpaths(ctx, { job_dir: jobDir });
}, 300_000);

function ctx() {
  return { json: true, configPath: null, home, signal: null };
}

function readJob(dir: string): Obj {
  return JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
}

function writeJob(dir: string, job: Obj): void {
  const blob = JSON.stringify(job);
  writeFileSync(join(dir, "job.json"), blob);
  writeFileSync(join(dir, "manifest.json"), blob);
}

function rectLoop(x0: number, y0: number, x1: number, y1: number): Loop {
  const pts: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return {
    layer: "P",
    closed: true,
    segs: pts.map(([a, b], i) => {
      const [c, d] = pts[(i + 1) % pts.length]!;
      return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
    }),
  };
}

describe("v428v25test16sim overcut island contour + container sim", () => {
  test("unit: overcut annulus island contour keeps the declared overcut on both walls", () => {
    // 46x46 outer, 35.94x35.94 island: a 5.03 mm channel cut
    // with EM6.35, declared overcut 0.66 mm/side. Every centre
    // point must sit at least wallOff - eps from BOTH walls
    // (wallOff = 3.175 - 0.66 - 0.01 = 2.505), i.e. the disc
    // edge overcuts either wall by at most the declared
    // 0.66 mm (+ the 0.01 centreline nudge). On base the
    // island contour centres sit 3.175 from the island and
    // only 1.855 from the outer wall — disc 1.32 past it.
    const entries = buildPocket(
      { layer: "P", operation: "pocket", start_depth: 0, cut_depth: 1.5, floor_z: 8 } as never,
      {
        layer: "P", operation: "pocket", kind: "endmill", tool_id: "EM6.35",
        seconds: 0, allowance_mm: 0, overcut_mm_per_side: 0.66, tabs: null, note: "",
      } as never,
      {
        id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54,
      } as never,
      { name: "P", top_z: 9.5, z_top: 9.5 } as never,
      14.5,
      [rectLoop(0, 0, 46, 46), rectLoop(5.03, 5.03, 40.97, 40.97)],
    ) as Obj[];
    const centres: { x: number; y: number }[] = [];
    for (const e of entries) {
      let prev: Obj | null = null;
      for (const m of e.moves) {
        if (m.t !== "rapid" && m.z <= 8.001) {
          if (prev && m.t === "feed") {
            const n = Math.max(1, Math.ceil(Math.hypot(m.x - prev.x, m.y - prev.y) / 0.25));
            for (let i = 0; i <= n; i++)
              centres.push({ x: prev.x + ((m.x - prev.x) * i) / n, y: prev.y + ((m.y - prev.y) * i) / n });
          } else {
            centres.push({ x: m.x, y: m.y });
          }
        }
        prev = m;
      }
    }
    expect(centres.length).toBeGreaterThan(0);
    const wallOff = 3.175 - 0.66 - 0.01;
    for (const p of centres) {
      // Distance to the outer wall (inside the 46x46 square).
      const dOuter = Math.min(p.x, 46 - p.x, p.y, 46 - p.y);
      // Distance to the island rectangle.
      const dx = Math.max(5.03 - p.x, 0, p.x - 40.97);
      const dy = Math.max(5.03 - p.y, 0, p.y - 40.97);
      const dIsland = Math.hypot(dx, dy);
      expect(dOuter, `centre ${p.x},${p.y} too close to outer wall`).toBeGreaterThanOrEqual(wallOff - 0.02);
      expect(dIsland, `centre ${p.x},${p.y} too close to island wall`).toBeGreaterThanOrEqual(wallOff - 0.02);
    }
  }, 120_000);

  test("e2e two-sided container: gcode verified, sim ok/verified gouge 0", async () => {
    await cmdGcode(ctx(), { job_dir: jobDir, post: "masso-mm" });
    const body = simVerifyEnvelope(jobDir) as Obj;
    expect(body.global.gouge_columns).toBe(0);
    expect(body.ok).toBe(true);
    expect(body.error).toBeNull();
    expect(body.verified).toBe(true);
    expect(body.counts.failed_probes).toBe(0);
    expect(body.sim.side_b_sim.verdict).toBe("pass");
    expect(body.sim.side_b_sim.residual.gouge_mm3).toBe(0);
    expect(body.sim.side_b_sim.residual.leftover_mm3).toBe(0);
    await cmdSim(ctx(), { job_dir: jobDir, verify: true });
    await cmdGcode(ctx(), { job_dir: jobDir, post: "masso-mm" });
    const job = readJob(jobDir);
    expect(job.gcode.length).toBeGreaterThanOrEqual(2);
    expect(job.gcode.every((g: Obj) => g.verified === true)).toBe(true);
    expect(job.sim.toolpaths_sha256).toMatch(/^[0-9a-f]{64}$/);
  }, 600_000);

  test("hostile: side-B shallow pocket fails side_b_leftover by name", () => {
    const base = readJob(jobDir);
    const job = structuredClone(base);
    let raised = 0;
    for (const op of job.toolpaths.operations) {
      if (op.side !== "B" || op.layer !== "P02_P02__SIDE_B_POCKET_D5.00") continue;
      for (const m of op.moves) if (m.z < 9.5) { m.z += 1; raised++; }
    }
    expect(raised).toBeGreaterThan(0);
    writeJob(jobDir, job);
    try {
      const body = simVerifyEnvelope(jobDir) as Obj;
      expect(body.verified).not.toBe(true);
      expect(body.error).toBe("side_b_leftover");
    } finally {
      writeJob(jobDir, base);
    }
  }, 600_000);

  test("hostile: side-B shifted pocket gouges by name", () => {
    const base = readJob(jobDir);
    const job = structuredClone(base);
    let shifted = 0;
    for (const op of job.toolpaths.operations) {
      if (op.side !== "B" || op.layer !== "P02_P02__SIDE_B_POCKET_D5.00") continue;
      for (const m of op.moves) { m.x += 2; shifted++; }
    }
    expect(shifted).toBeGreaterThan(0);
    writeJob(jobDir, job);
    try {
      const body = simVerifyEnvelope(jobDir) as Obj;
      expect(body.ok).toBe(false);
      expect(body.verified).not.toBe(true);
      expect(body.global.gouge_columns).toBeGreaterThan(0);
      expect(body.error).toMatch(/sim_mismatch|stock_oopsie|side_b_/);
    } finally {
      writeJob(jobDir, base);
    }
  }, 600_000);
});
