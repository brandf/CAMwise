// v428holdercollision (COb holder/shank collision in sim verify)
// — M1 repro + failing e2e.
//
// Verify-first on base ed3d720d (probe, tmp-scratch, bench
// fixtures copied read-only excl sim from the v4 tree): sim
// verify checks the TOOL cylinder vs clamp boxes (COa,
// v428clampcollision) but nothing checks the holder/shank —
// the larger-diameter body above the flute. No holder dims
// exist anywhere: the tool crib schema has no holder field
// (an entry carrying one is refused as an unknown key),
// toolplan has no holder config, plan tools carry no holder,
// and simVerifyEnvelope has no holder_collision section.
// Measured on the guided bench job real_container_auto
// (clamps (125,84)+(70,6), stock top 9.5): the tool cylinder
// clears by 2.503 mm, but a holder of dia 25.4 mm with only
// 6 mm of exposed length (tip to holder face) relocated-clamp
// geometry at (10,16) overlaps the holder cylinder by
// 5.83 mm while the tool still clears by 2.69 mm — a holder
// strike sim verify currently passes by silence. Full
// pipeline probe (container STEP plan -> guides ->
// toolpaths -> gcode -> sim): plan tools carry no holder;
// sim fails only the pre-existing clamp_collision (guides
// before toolpaths cannot clear the flown path) + side-B
// leftover, nothing about the holder.
//
// The slice: holder dia/length per tool — crib schema
// (entry.holder), config override (toolplan.holder global,
// tool_overrides[<id>].holder per tool), sane labelled
// defaults (dia max(19.05, tool dia), length 25.4 mm,
// source "default-unproven", never a measured holder) —
// stamped on every plan tool and surfaced in the setup
// packet. length_mm is the exposed length from tip to
// holder face (stickout): the holder cylinder is radius
// dia/2, bottom face at tip_z + length_mm, extending up.
// Sim verify checks it on every move against the clamp
// boxes and the stock top/footprint; a collision fails by
// name holder_collision (tool, clamp id/index/centre or
// stock_top, move index, layer, clearance), verified
// requires no holder collision, cmdSim strips the
// fingerprint and throws holder_collision. A stored job
// whose plan tools carry no holder (pre-slice) or with no
// clamps and no stock check gets NO holder section —
// byte-identical envelope.
//
// E2E LEG (Brandon Dec 23): bench container STEP
// plan (config holder override) -> toolpaths -> guides
// (clears the flown path) -> gcode -> sim --verify: holder
// section pass with min clearance reported, packet shows
// the holder + source. Hostile on the guided bench job:
// short/wide holder stamped + clamp relocated to (10,16)
// into the holder cylinder (tool still clears) ->
// holder_collision by name, verified:false, cmdSim throws
// holder_collision, no fingerprint; restored clamp +
// default holder passes with min clearance reported.
// Five-job replan pins exact (holder stamps change no
// estimate).
//
// Run: bun test lib/app/holder_collision.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths } from "./commands.ts";
import type { CmdCtx } from "./commands.ts";
import { CamwiseError } from "../model/errors.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { checkHolderCollisions } from "../execution/clamp_check.ts";
import { flattenToolpaths } from "../execution/moves.ts";
import type { ToolpathsIn } from "../execution/moves.ts";
import { canonicalJsonBytes } from "./assemble.ts";
import { validateToolCrib } from "../model/tool_crib.ts";
import { makeEndmill, replanJob, toolplanSettings } from "../pipeline/toolplan.ts";
import { buildSetupSheet, renderSetupSheetMarkdown } from "./setup_sheet.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");
const BENCH_HOME = join(REPO, "docs-v4", "bench", "home");
const FIXTURE = join(BENCH, "real_container_auto");
const HAVE_BENCH = existsSync(join(FIXTURE, "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench fixture absent — copy it in read-only)";

type Obj = Record<string, any>;

let root = "";
function scratchRoot(): string {
  if (!root) {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "holdercollision-"));
  }
  return root;
}
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const BOX = { id: "c1", xMm: 50, yMm: 50, wMm: 20, dMm: 12, z0Mm: 0, z1Mm: 9.5, sheet: null };
// Feed along y=38 at z=5: axis-to-rect distance 44-38=6... rect
// y 44..56, so axis distance 6 mm; tool EM6.35 clears by
// 6-3.175=2.825, holder dia 25.4 (R 12.7) overlaps by 6.7 when
// its bottom (5+length) is below the box top 9.5.
const MOVES: ToolpathsIn = {
  version: 1, plan: "A", clearance_z_mm: 14.5,
  operations: [{
    operation: "profile", layer: "L_PROFILE", tool_id: "EM6.35",
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
    pass: { kind: "rough", stepdown_index: null },
    moves: [
      { t: "rapid", x: 20, y: 38, z: 14.5 },
      { t: "feed", x: 20, y: 38, z: 5 },
      { t: "feed", x: 80, y: 38, z: 5 },
      { t: "rapid", x: 80, y: 38, z: 14.5 },
    ],
  }],
  skipped: [],
  stats: { operations: 1, moves: 4, rapid: 2, feed: 2, arc: 0 },
};

describe("holder cylinder geometry (unit)", () => {
  test("short/wide holder overlaps a clamp the tool clears, by name fields", () => {
    const s = checkHolderCollisions(
      flattenToolpaths(MOVES), [BOX],
      () => ({ dia_mm: 25.4, length_mm: 4 }),
    );
    expect(s.verdict).toBe("fail");
    expect(s.collisionCount).toBeGreaterThan(0);
    expect(s.minClearanceMm).toBeCloseTo(-6.7, 6);
    const first = s.collisions[0]!;
    expect(first.target).toBe("clamp");
    expect(first.clampId).toBe("c1");
    expect(first.toolId).toBe("EM6.35");
    expect(first.layer).toBe("L_PROFILE");
    expect(typeof first.moveIndex).toBe("number");
    expect(first.holderDiaMm).toBe(25.4);
    expect(first.holderLengthMm).toBe(4);
    expect(first.clearanceMm).toBeLessThan(0);
  });

  test("long stickout passes over the clamp with vertical clearance reported", () => {
    // Holder bottom at tip+25.4; lowest tip z=5, box top 9.5:
    // vertical gap 20.9 even though XY overlaps the rect.
    const s = checkHolderCollisions(
      flattenToolpaths(MOVES), [BOX],
      () => ({ dia_mm: 25.4, length_mm: 25.4 }),
    );
    expect(s.verdict).toBe("pass");
    expect(s.collisionCount).toBe(0);
    expect(s.minClearanceMm).toBeCloseTo(20.9, 6);
  });

  test("stock top: holder bottom below stock top over the footprint collides", () => {
    const s = checkHolderCollisions(
      flattenToolpaths(MOVES), [],
      () => ({ dia_mm: 25.4, length_mm: 4 }),
      { stock: { x0Mm: 0, y0Mm: 0, x1Mm: 160, y1Mm: 90, topMm: 9.5 } },
    );
    expect(s.verdict).toBe("fail");
    expect(s.stockCollisionCount).toBeGreaterThan(0);
    expect(s.collisions[0]!.target).toBe("stock_top");
    expect(s.collisions[0]!.clampId).toBeNull();
  });

  test("no holder data for a tool: named in toolsWithoutHolder, no invented dims", () => {
    const s = checkHolderCollisions(flattenToolpaths(MOVES), [BOX], () => null);
    expect(s.verdict).toBe("pass");
    expect(s.toolsChecked).toBe(0);
    expect(s.toolsWithoutHolder).toEqual(["EM6.35"]);
    expect(s.minClearanceMm).toBeNull();
  });
});

describe("holder dims: crib schema, config override, labelled defaults", () => {
  const settings = (cfg: Obj, crib?: unknown) =>
    toolplanSettings(cfg as never, null, null, crib as never);

  test("default holder stamped on plan tools, labelled default-unproven", () => {
    const em = makeEndmill(6.35, settings({}));
    expect(em.holder).toEqual({
      dia_mm: 19.05, length_mm: 25.4,
      sources: { dia_mm: "default-unproven", length_mm: "default-unproven" },
    });
    // A cutter wider than the default holder widens it.
    expect(makeEndmill(25.4, settings({})).holder!.dia_mm).toBe(25.4);
  });

  test("precedence: per-tool override > global config > crib > default", () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [{
        id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in",
        holder: { dia_mm: 22, length_mm: 20 },
      }],
    });
    expect(makeEndmill(6.35, settings({}, crib)).holder).toEqual({
      dia_mm: 22, length_mm: 20,
      sources: { dia_mm: "crib", length_mm: "crib" },
    });
    const globalCfg = { holder: { dia_mm: 30, length_mm: 32 } };
    expect(makeEndmill(6.35, settings(globalCfg, crib)).holder).toEqual({
      dia_mm: 30, length_mm: 32,
      sources: { dia_mm: "config", length_mm: "config" },
    });
    const overrideCfg = {
      holder: { dia_mm: 30, length_mm: 32 },
      tool_overrides: { "EM6.35": { holder: { dia_mm: 25.4, length_mm: 6 } } },
    };
    expect(makeEndmill(6.35, settings(overrideCfg, crib)).holder).toEqual({
      dia_mm: 25.4, length_mm: 6,
      sources: { dia_mm: "config-override", length_mm: "config-override" },
    });
    // Partial override merges per field over the global config.
    const partial = {
      holder: { dia_mm: 30, length_mm: 32 },
      tool_overrides: { "EM6.35": { holder: { length_mm: 10 } } },
    };
    expect(makeEndmill(6.35, settings(partial, crib)).holder).toEqual({
      dia_mm: 30, length_mm: 10,
      sources: { dia_mm: "config", length_mm: "config-override" },
    });
  });

  test("malformed holder dims refuse by name, never invented", () => {
    expect(() => validateToolCrib({
      version: 1,
      tools: [{
        id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in",
        holder: { dia_mm: -1, length_mm: 20 },
      }],
    })).toThrow(/holder/);
    expect(() => settings({ holder: { dia_mm: 25.4, length_mm: 0 } }))
      .toThrow(/holder/);
    expect(() => settings({
      tool_overrides: { "EM6.35": { holder: { dia_mm: "wide" } } },
    })).toThrow(/holder/);
  });
});

// ------------------------------------------------------------ bench e2e

function freshCopy(mutate?: (job: Obj) => void): string {
  const dir = mkdtempSync(join(scratchRoot(), "job-"));
  cpSync(FIXTURE, dir, {
    recursive: true,
    filter: (src) => !src.endsWith(join("real_container_auto", "sim")) &&
      !src.includes(`${join("real_container_auto", "sim")}/`),
  });
  if (mutate) {
    const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
    mutate(job);
    const blob = canonicalJsonBytes(job);
    writeFileSync(join(dir, "job.json"), blob, "utf-8");
    writeFileSync(join(dir, "manifest.json"), blob, "utf-8");
  }
  return dir;
}

/** Stamp holder dims on the chosen plan's tools, as a fresh
 * plan under this slice would. */
function stampHolder(job: Obj, dia: number, length: number, source: string): void {
  const plan = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
  for (const t of plan.tools) {
    t.holder = {
      dia_mm: dia, length_mm: length,
      sources: { dia_mm: source, length_mm: source },
    };
  }
}

describe(`holder collision in sim verify (guided bench job)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)("default holder passes with min clearance reported, pins exact", () => {
    const dir = freshCopy((job) => stampHolder(job, 19.05, 25.4, "default-unproven"));
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.ok).toBe(true);
    const hc = body.holder_collision as Obj;
    expect(hc.verdict).toBe("pass");
    expect(hc.collision_count).toBe(0);
    expect(hc.clamps_checked).toBe(2);
    // Holder bottom min 25.4 (tip z=0) over stock/clamp top 9.5.
    expect(hc.min_clearance_mm).toBeCloseTo(15.9, 3);
    expect(body.clamp_collision.verdict).toBe("pass");
    expect(body.counts).toEqual({ probes: 6617, failed_probes: 0 });
    expect(body.global.gouge_columns).toBe(0);
    expect(body.global.boundary_columns).toBe(14);
  }, 300_000);

  test.skipIf(!HAVE_BENCH)("clamp relocated into holder cylinder fails holder_collision; tool still clears", () => {
    const dir = freshCopy((job) => {
      stampHolder(job, 25.4, 6, "config-override");
      // Measured (probe): tool min clearance +2.69 at (10,16),
      // holder overlap -5.83 — holder-only collision.
      job.workholding.clamps[0].x_mm = 10;
      job.workholding.clamps[0].y_mm = 16;
    });
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.ok).toBe(true);
    expect(body.verified).toBe(false);
    expect(body.error).toBe("holder_collision");
    expect(body.clamp_collision.verdict).toBe("pass");
    const hc = body.holder_collision as Obj;
    expect(hc.verdict).toBe("fail");
    expect(hc.min_clearance_mm).toBeLessThan(0);
    const clampHit = (hc.collisions as Obj[]).find((c) => c.target === "clamp");
    expect(clampHit).toBeDefined();
    expect(clampHit!.clamp_id).toBe("test-tt-clamp");
    expect(clampHit!.clamp_x_mm).toBe(10);
    expect(clampHit!.clamp_y_mm).toBe(16);
    expect(clampHit!.tool_id).toBe("EM6.35");
    expect(typeof clampHit!.move_index).toBe("number");
    expect(typeof clampHit!.layer).toBe("string");
    expect(clampHit!.clearance_mm).toBeLessThan(0);
    expect(body.message).toContain("holder_collision");
    expect(body.counts).toEqual({ probes: 6617, failed_probes: 0 });
  }, 300_000);

  test.skipIf(!HAVE_BENCH)("cmdSim throws holder_collision and stamps no fingerprint", async () => {
    const dir = freshCopy((job) => {
      stampHolder(job, 25.4, 6, "config-override");
      job.workholding.clamps[0].x_mm = 10;
      job.workholding.clamps[0].y_mm = 16;
    });
    const ctx: CmdCtx = {
      json: true, configPath: null,
      home: join(scratchRoot(), "home"), signal: null,
    };
    let thrown: unknown = null;
    try {
      await cmdSim(ctx, { job_dir: dir, verify: true });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CamwiseError);
    expect(String((thrown as CamwiseError).errorName)).toBe("holder_collision");
    const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
    expect(job.holder_collision.verdict).toBe("fail");
    expect(job.sim.toolpaths_sha256).toBeUndefined();
  }, 300_000);

  test.skipIf(!HAVE_BENCH)("no holder data on plan tools: no holder keys (byte-identical surface)", () => {
    const dir = freshCopy();
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.ok).toBe(true);
    expect("holder_collision" in body).toBe(false);
    expect(body.clamp_collision.verdict).toBe("pass");
    expect(body.counts).toEqual({ probes: 6617, failed_probes: 0 });
  }, 300_000);
});

describe(`holder e2e pipeline (bench container)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH || !existsSync(join(BENCH_HOME, "machine.json")))(
    "plan (config holder) -> toolpaths -> guides -> gcode -> sim verify: holder pass, clearance + packet",
    async () => {
      const home = join(scratchRoot(), "pipe-home");
      mkdirSync(home, { recursive: true });
      for (const f of ["machine.json", "clamps.json", "tools.json", "preferences.json"]) {
        cpSync(join(BENCH_HOME, f), join(home, f));
      }
      const cfgPath = join(scratchRoot(), "holder-config.json");
      writeFileSync(cfgPath, JSON.stringify({
        toolplan: { holder: { dia_mm: 25.4, length_mm: 30 } },
      }));
      const step = join(scratchRoot(), "container.step");
      cpSync(join(BENCH, "container", "inputs", "input.step"), step);
      const out = join(scratchRoot(), "pipe-job");
      const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
      await cmdPlan(ctx, { step, out, mode: "full" });
      let job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
      const plan = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
      for (const t of plan.tools) {
        expect(t.holder, t.id).toEqual({
          dia_mm: 25.4, length_mm: 30,
          sources: { dia_mm: "config", length_mm: "config" },
        });
      }
      const packet = buildSetupSheet(job as never);
      for (const t of packet.tools_in_order) {
        expect(t.holder?.dia_mm, t.tool_id).toBe(25.4);
        expect(t.holder?.sources.dia_mm).toBe("config");
      }
      expect(renderSetupSheetMarkdown(packet)).toContain("holder");
      await cmdToolpaths(ctx, { job_dir: out });
      await cmdGuides(ctx, { job_dir: out });
      await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
      // Sim verify: holder + clamp sections must pass with
      // clearance reported. (Check B side-B leftover on this
      // job is pre-existing and may still fail cmdSim by its
      // own name — never holder/clamp.)
      let thrown: unknown = null;
      try {
        await cmdSim(ctx, { job_dir: out, verify: true });
      } catch (e) {
        thrown = e;
      }
      if (thrown !== null) {
        expect(String((thrown as CamwiseError).errorName))
          .not.toMatch(/holder_collision|clamp_collision/);
      }
      job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
      expect(job.clamp_collision.verdict).toBe("pass");
      expect(job.holder_collision.verdict).toBe("pass");
      expect(job.holder_collision.collision_count).toBe(0);
      expect(job.holder_collision.min_clearance_mm).toBeGreaterThan(0);
    },
    600_000,
  );
});

describe(`five-job replan pins exact (holder stamps move no estimate)${SKIP}`, () => {
  const PINS: Record<string, [number, number]> = {
    container: [246.2, 120], // v428chipthinning ADc feed-up pins (ADb 247.9/172.5/215.7/687.3/5387.8, cap1 exact)
    real_container_auto: [171.3, 240],
    machined: [214.5, 120],
    eight_parts: [685.9, 120],
    kookabus: [5383.6, 360],
  };
  for (const [name, pin] of Object.entries(PINS)) {
    test.skipIf(!existsSync(join(BENCH, name, "job.json")))(
      `${name}: replan ${pin[0]}/${pin[1]}, every tool holder-stamped`,
      () => {
        const job = JSON.parse(
          readFileSync(join(BENCH, name, "job.json"), "utf-8"),
        ) as Obj;
        const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
        const r = replanJob(job as never, cfg as never) as Obj;
        expect(r.error).toBeNull();
        expect([r.plans[0].cutting_seconds, r.plans[0].change_seconds]).toEqual(pin);
        for (const t of r.plans[0].tools) {
          expect(t.holder?.dia_mm, t.id).toBeGreaterThan(0);
          expect(t.holder?.length_mm, t.id).toBeGreaterThan(0);
        }
      },
      60_000,
    );
  }
});
