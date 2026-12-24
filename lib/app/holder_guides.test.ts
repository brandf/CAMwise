// v428holderguides (COc holder-aware guides placement) —
// M1 census + failing e2e.
//
// Verify-first census on base 59a3b32a (probe, tmp-scratch,
// bench fixtures copied read-only excl sim from the v4 tree):
// guides placement clears the flown TOOL cylinder
// (v428clampplacement) but not the larger HOLDER cylinder
// (v428holdercollision) — sim verify names holder_collision
// yet placement still puts clamps there. Stored bench plan
// tools carry no holder (pre-slice); stamping the dims a
// fresh plan resolves (crib/config/default-unproven
// precedence, holdercollision) and re-running guides:
//   container (clamp-box top 12): tool-clear placement
//     (235,6)+(30,6), tool min clearance +5.136; default
//     holder 19.05/25.4 clears (+13.543, placement must stay
//     byte-identical); recorded holder 25.4 dia / 12 stickout
//     overlaps the (235,6) clamp by -1.211 mm (move 287,
//     EM12.70 profile) while the tool still clears.
//   eight_parts (clamp-box top 30): tool-clear placement
//     (395,6)+(10,84)+(144,100)+(280,84), tool min +5.705;
//     even the labelled DEFAULT holder 19.05/25.4 overlaps
//     the (395,6) clamp by -0.645 mm (move 888, EM6.35
//     profile) — a fresh plan's default stamp is enough to
//     make guides bless a holder strike.
//   machined/kookabus/real_container_auto default holder
//     clears the tool-clear placement (+11.630/+3.608/
//     +15.900) — those placements must not move.
// Stock-top note: a holder whose stickout is shorter than
// the stock thickness also strikes the stock top in sim
// verify (holdercollision's conservative plane) — clamp
// placement cannot fix that; it stays named holder_collision
// in sim with the longer-stickout remedy. This slice proves
// the CLAMP side: min_clamp_clearance_mm >= 0 after guides.
//
// The slice: guides placement rejects a candidate whose
// footprint overlaps the holder cylinder (radius holder
// dia/2, bottom face tip+length at/below the clamp-box top,
// arc sagitta subtracted, graze rejected — the verify model,
// stricter by the graze like the tool check) as well as the
// tool cylinder, using the holder dims stamped on the chosen
// plan's tools. No holder data on a tool = no holder check
// for it (never invented); placement byte-identical where
// the holder already clears (no note). Every candidate
// colliding refuses by name (guides_clamp_holder_collision
// when the holder is the binding constraint). Malformed
// stamped holder dims refuse job_invalid — never place
// unchecked.
//
// E2E LEG: bench container (holder 25.4/12 stamped) guides
// end-to-end (cmdGuides, bench home) relocates the clamp,
// tool+holder clamp clearances positive, sim verify holder
// clamp count 0 with min_clamp_clearance_mm >= 0 reported;
// eight_parts default holder relocates likewise. Hostile:
// forced clamp back into the holder cylinder still named
// holder_collision in sim; holder-blanket synthetic refuses
// guides_clamp_holder_collision. No-holder-data /
// holder-already-clears placement byte-identical.
//
// Run: bun test lib/app/holder_guides.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { cmdGuides } from "./commands.ts";
import type { CmdCtx } from "./commands.ts";
import { CamwiseError } from "../model/errors.ts";
import type { Job } from "../model/job.ts";
import type { ClampsFile, Machine } from "../model/config.ts";
import { computeGuides, flownSegments, FlownIndex } from "../pipeline/guides.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import {
  checkClampCollisions, checkHolderCollisions,
} from "../execution/clamp_check.ts";
import { flattenToolpaths, clampBoxes } from "../execution/moves.ts";
import type { ToolpathsIn } from "../execution/moves.ts";
import { canonicalJsonBytes } from "./assemble.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");
const BENCH_HOME = join(REPO, "docs-v4", "bench", "home");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");

type Obj = Record<string, any>;

let root = "";
function scratchRoot(): string {
  if (!root) {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "holderguides-"));
  }
  return root;
}
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const benchPresent = (name: string) =>
  existsSync(join(BENCH, name, "job.json")) &&
  existsSync(join(BENCH_HOME, "machine.json")) &&
  existsSync(join(BENCH_HOME, "clamps.json"));
const SKIP = benchPresent("container") ? "" : " (bench fixture absent — copy it in read-only)";

function benchMachineClamps(): { machine: Machine; clamps: ClampsFile } {
  return {
    machine: JSON.parse(readFileSync(join(BENCH_HOME, "machine.json"), "utf-8")) as Machine,
    clamps: JSON.parse(readFileSync(join(BENCH_HOME, "clamps.json"), "utf-8")) as ClampsFile,
  };
}

function loadBenchJob(name: string): { job: Obj; dxf: string } {
  const dir = join(BENCH, name);
  const dxfName = readdirSync(dir).find((f) => f.endsWith(".dxf"))!;
  return {
    job: JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj,
    dxf: readFileSync(join(dir, dxfName), "utf-8"),
  };
}

/** Stamp holder dims on the chosen plan's tools, as a fresh
 * plan under holdercollision would (precedence resolved at
 * plan time; guides read the stamp). */
function stampHolder(job: Obj, dia: number, length: number, source: string): void {
  const plan = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen)
    ?? job.tool_plan.plans[0];
  for (const t of plan.tools) {
    t.holder = {
      dia_mm: dia, length_mm: length,
      sources: { dia_mm: source, length_mm: source },
    };
  }
}

function holderClampCheck(job: Obj, dia: number, length: number) {
  return checkHolderCollisions(
    flattenToolpaths(job.toolpaths as ToolpathsIn),
    clampBoxes(job),
    () => ({ dia_mm: dia, length_mm: length }),
  );
}

function toolCheck(job: Obj) {
  return checkClampCollisions(
    flattenToolpaths(job.toolpaths as ToolpathsIn),
    clampBoxes(job),
  );
}

describe(`guides placement clears the holder cylinder (bench)${SKIP}`, () => {
  test.skipIf(!benchPresent("container"))(
    "container 25.4/12: guides relocate; sim holder clamp-clean, min clamp clearance >= 0",
    async () => {
      // Before: tool-clear placement, holder overlaps -1.211.
      const { job: before } = loadBenchJob("container");
      stampHolder(before, 25.4, 12, "config");
      // Census placement: the tool-clear placement guides
      // blessed before this slice (M1 measured holder -1.211).
      const jobBefore = {
        ...before,
        workholding: { clamps: [[235, 6], [30, 6]].map(([x, y]) => ({
          clamp_id: "test-tt-clamp", x_mm: x, y_mm: y,
          footprint_mm: [20, 12],
        })) },
      };
      expect(toolCheck(jobBefore).verdict).toBe("pass");
      expect(holderClampCheck(jobBefore, 25.4, 12).minClampClearanceMm!)
        .toBeCloseTo(-1.211, 2);

      // End-to-end: scratch copy, cmdGuides with bench home.
      const dir = mkdtempSync(join(scratchRoot(), "container-"));
      cpSync(join(BENCH, "container"), dir, {
        recursive: true,
        filter: (src) => !src.endsWith(join("container", "sim")) &&
          !src.includes(`${join("container", "sim")}/`),
      });
      const stamped = JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
      stampHolder(stamped, 25.4, 12, "config");
      const blob = canonicalJsonBytes(stamped);
      writeFileSync(join(dir, "job.json"), blob, "utf-8");
      writeFileSync(join(dir, "manifest.json"), blob, "utf-8");
      const home = join(scratchRoot(), "home");
      if (!existsSync(join(home, "machine.json"))) {
        mkdirSync(home, { recursive: true });
        for (const f of ["machine.json", "clamps.json", "tools.json", "preferences.json"]) {
          if (existsSync(join(BENCH_HOME, f))) cpSync(join(BENCH_HOME, f), join(home, f));
        }
      }
      const ctx: CmdCtx = { json: true, configPath: null, home, signal: null };
      await cmdGuides(ctx, { job_dir: dir });
      const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
      const positions = (job.workholding.clamps as Obj[]).map((c) => [c.x_mm, c.y_mm]);
      // Relocated off the holder-colliding tool-clear placement.
      expect(positions).not.toEqual([[235, 6], [30, 6]]);
      expect(positions).toEqual([[240, 6], [30, 6]]);
      expect(
        (job.workholding.notes as string[]).some((n) =>
          n.startsWith("Clamp placement avoids the holder cylinder:")),
      ).toBe(true);
      const note = (job.workholding.notes as string[]).find((n) =>
        n.startsWith("Clamp placement avoids the holder cylinder:"))!;
      expect(note).toContain("25.4");
      expect(note).toContain("config");
      // Tool and holder clamp clearances both positive.
      expect(toolCheck(job).verdict).toBe("pass");
      const hc = holderClampCheck(job, 25.4, 12);
      expect(hc.verdict).toBe("pass");
      expect(hc.clampCollisionCount).toBe(0);
      expect(hc.minClampClearanceMm!).toBeGreaterThan(0);
      expect(hc.minClampClearanceMm!).toBeCloseTo(0.203, 2);
      expect(toolCheck(job).minClearanceMm!).toBeCloseTo(6.551, 2);

      // Sim verify: holder section clamp-clean with the min
      // clamp clearance reported (stock-top strike from the
      // 12 mm stickout on 12 mm stock stays named separately).
      const body = simVerifyEnvelope(dir) as Obj;
      const section = body.holder_collision as Obj;
      expect(section).toBeDefined();
      expect(section.clamp_collision_count).toBe(0);
      expect(section.min_clamp_clearance_mm).toBeGreaterThanOrEqual(0);
      expect(section.min_clamp_clearance_mm).toBeCloseTo(hc.minClampClearanceMm!, 2);
      expect(body.clamp_collision.verdict).toBe("pass");

      // Hostile: force the clamp back into the holder
      // cylinder — sim still names holder_collision with the
      // clamp hit (guides placement is not a verify bypass).
      const forced = JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
      forced.workholding.clamps[0].x_mm = 235;
      forced.workholding.clamps[0].y_mm = 6;
      const forcedBlob = canonicalJsonBytes(forced);
      writeFileSync(join(dir, "job.json"), forcedBlob, "utf-8");
      writeFileSync(join(dir, "manifest.json"), forcedBlob, "utf-8");
      const forcedBody = simVerifyEnvelope(dir) as Obj;
      expect(forcedBody.verified).toBe(false);
      expect(forcedBody.error).toBe("holder_collision");
      const hit = (forcedBody.holder_collision.collisions as Obj[])
        .find((c) => c.target === "clamp");
      expect(hit).toBeDefined();
      expect(hit!.clamp_x_mm).toBe(235);
      expect(hit!.clamp_y_mm).toBe(6);
      expect(hit!.clearance_mm).toBeLessThan(0);
    },
    900_000,
  );

  test.skipIf(!benchPresent("eight_parts"))(
    "eight_parts default holder 19.05/25.4: guides relocate off the default-stamp strike",
    () => {
      const { job, dxf } = loadBenchJob("eight_parts");
      stampHolder(job, 19.05, 25.4, "default-unproven");
      const { machine, clamps } = benchMachineClamps();
      // Census: the tool-clear placement's holder clearance.
      const census = holderClampCheck(
        { ...job, workholding: { clamps: [[395, 6], [10, 84], [144, 100], [280, 84]]
          .map(([x, y], i) => ({
            clamp_id: "test-tt-clamp", x_mm: x, y_mm: y,
            footprint_mm: i === 2 ? [12, 20] : [20, 12],
          })) } },
        19.05, 25.4,
      );
      expect(census.minClampClearanceMm!).toBeCloseTo(-0.645, 2);
      const wh = computeGuides(job as Job, dxf, machine, clamps);
      const positions = wh.clamps.map((c) => [c.x_mm, c.y_mm]);
      expect(positions).not.toEqual([[395, 6], [10, 84], [144, 100], [280, 84]]);
      expect(positions).toEqual([[25, 84], [144, 100], [473.55, 84], [310, 84]]);
      const note = wh.notes.find((n) =>
        n.startsWith("Clamp placement avoids the holder cylinder:"));
      expect(note).toBeDefined();
      expect(note!).toContain("default-unproven");
      const guided = { ...job, workholding: wh };
      expect(toolCheck(guided).verdict).toBe("pass");
      const hc = holderClampCheck(guided, 19.05, 25.4);
      expect(hc.clampCollisionCount).toBe(0);
      expect(hc.minClampClearanceMm!).toBeGreaterThan(0);
      expect(hc.minClampClearanceMm!).toBeCloseTo(0.995, 2);
      expect(toolCheck(guided).minClearanceMm!).toBeCloseTo(7.345, 2);
    },
    300_000,
  );

  test.skipIf(!benchPresent("container"))(
    "no holder data / holder already clears: placement byte-identical, no holder note",
    () => {
      const { machine, clamps } = benchMachineClamps();
      // Container: no holder vs default holder (clears +13.543).
      const a = loadBenchJob("container");
      const whNoHolder = computeGuides(a.job as Job, a.dxf, machine, clamps);
      const b = loadBenchJob("container");
      stampHolder(b.job, 19.05, 25.4, "default-unproven");
      const whDefault = computeGuides(b.job as Job, b.dxf, machine, clamps);
      expect(whDefault).toEqual(whNoHolder);
      expect(whNoHolder.clamps.map((c) => [c.x_mm, c.y_mm]))
        .toEqual([[235, 6], [30, 6]]);
      // Eight_parts: no holder keeps the clampplacement pins.
      if (benchPresent("eight_parts")) {
        const e = loadBenchJob("eight_parts");
        const wh = computeGuides(e.job as Job, e.dxf, machine, clamps);
        expect(wh.clamps.map((c) => [c.x_mm, c.y_mm]))
          .toEqual([[395, 6], [10, 84], [144, 100], [280, 84]]);
        expect(wh.notes.some((n) => n.includes("holder cylinder"))).toBe(false);
      }
    },
    300_000,
  );
});

describe("guides holder hostile + controls (synthetic, guides fixture)", () => {
  const load = <T,>(n: string): T =>
    JSON.parse(readFileSync(join(FIXTURE, n), "utf-8")) as T;
  const dxf = () => readFileSync(join(FIXTURE, "real_container.dxf"), "utf-8");

  test("every candidate holder-collides (tool clears): named refusal, no silent clamp", () => {
    const job = load<Job>("job.json");
    // Holder dia 60 / stickout 4 stamped on the chosen plan.
    // Flown feeds at z=5 run 8 mm from every slot candidate's
    // footprint rect: the EM6.35 tool cylinder clears by
    // ~4.8 mm, the holder cylinder (radius 30, bottom face
    // 5+4=9 <= clamp-box top 9.5) overlaps every candidate.
    stampHolder(job as Obj, 60, 4, "config");
    const blanket = (moves: Obj[]): Obj => ({
      operation: "pocket",
      layer: "P01_P01__POCKET_D6.50_START1.50",
      tool_id: "EM6.35",
      feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
      moves,
    });
    (job as Obj).toolpaths = {
      version: 1, plan: "A", clearance_z_mm: 14.5,
      operations: [
        blanket([
          { t: "rapid", x: 0, y: 20, z: 14.5 },
          { t: "feed", x: 0, y: 20, z: 5 },
          { t: "feed", x: 160, y: 20, z: 5 },
          { t: "rapid", x: 160, y: 20, z: 14.5 },
          { t: "rapid", x: 0, y: 70, z: 14.5 },
          { t: "feed", x: 0, y: 70, z: 5 },
          { t: "feed", x: 160, y: 70, z: 5 },
          { t: "rapid", x: 160, y: 70, z: 14.5 },
          { t: "rapid", x: 130, y: 0, z: 14.5 },
          { t: "feed", x: 130, y: 0, z: 5 },
          { t: "feed", x: 130, y: 90, z: 5 },
        ]),
      ],
      skipped: [],
      stats: { operations: 1, moves: 11, rapid: 5, feed: 6, arc: 0 },
    };
    let thrown: unknown = null;
    try {
      computeGuides(job, dxf(), load<Machine>("machine.json"), load<ClampsFile>("clamps.json"));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CamwiseError);
    const err = thrown as CamwiseError;
    expect(String(err.errorName)).toBe("guides_clamp_holder_collision");
    expect(err.message).toContain("holder");
    expect(err.message).toContain("60");
    expect(err.message).toMatch(/move \d+/);
  });

  test("malformed stamped holder dims refuse job_invalid, never place unchecked", () => {
    const job = load<Job>("job.json");
    stampHolder(job as Obj, -25.4, 12, "config");
    let thrown: unknown = null;
    try {
      computeGuides(job, dxf(), load<Machine>("machine.json"), load<ClampsFile>("clamps.json"));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CamwiseError);
    expect(String((thrown as CamwiseError).errorName)).toBe("job_invalid");
    expect((thrown as CamwiseError).message).toContain("holder");
  });
});

describe("holder flown-segment geometry (unit, mirrors clamp_check)", () => {
  const load = <T,>(n: string): T =>
    JSON.parse(readFileSync(join(FIXTURE, n), "utf-8")) as T;

  test("holder segments clip at clamp-box top minus stickout, radius holder/2", () => {
    const job = load<Job>("job.json");
    // Clamp-box top 9.5, stickout 4: holder reaches the box
    // top when tip z <= 5.5. Feed at z=5 flies a holder
    // segment; feed at z=8 (holder bottom 12 > 9.5) does not,
    // though both fly tool segments (tip <= 9.5).
    stampHolder(job as Obj, 25.4, 4, "crib");
    (job as Obj).toolpaths = {
      version: 1, plan: "A", clearance_z_mm: 14.5,
      operations: [{
        operation: "profile", layer: "P01_P01__PROFILE_THRU", tool_id: "EM6.35",
        feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
        moves: [
          { t: "rapid", x: 0, y: 20, z: 14.5 },
          { t: "feed", x: 0, y: 20, z: 5 },
          { t: "feed", x: 160, y: 20, z: 5 },
          { t: "rapid", x: 160, y: 20, z: 14.5 },
          { t: "rapid", x: 0, y: 70, z: 14.5 },
          { t: "feed", x: 0, y: 70, z: 8 },
          { t: "feed", x: 160, y: 70, z: 8 },
        ],
      }],
      skipped: [], stats: { operations: 1, moves: 7, rapid: 3, feed: 4, arc: 0 },
    };
    const segs = flownSegments(job)!;
    const holderSegs = segs.filter((s) => s.kind === "holder");
    const toolSegs = segs.filter((s) => s.kind !== "holder");
    expect(toolSegs.length).toBeGreaterThan(0);
    expect(holderSegs.length).toBeGreaterThan(0);
    for (const s of holderSegs) {
      expect(s.holderDiaMm).toBe(25.4);
      expect(s.holderLengthMm).toBe(4);
      expect(s.radiusMm).toBeCloseTo(12.7, 9);
      // No holder segment on the z=8 feed (y=70).
      expect(Math.min(s.ay, s.by)).toBeLessThan(70);
    }
    // A rect the tool clears but the holder overlaps is
    // rejected, with the holder collider named.
    const rect: [number, number, number, number] = [115, 0, 135, 12];
    const verdict = new FlownIndex(segs).clearance(rect);
    expect(verdict.clear).toBe(false);
    expect(verdict.holderClear).toBe(false);
    expect(verdict.toolClear).toBe(true);
    expect(verdict.holderCollider?.kind).toBe("holder");
    expect(verdict.holderMinClearanceMm!).toBeCloseTo(8 - 12.7, 9);
  });

  test("no holder data: flown segments are tool-only (unchanged)", () => {
    const job = load<Job>("job.json");
    const segs = flownSegments(job)!;
    expect(segs.length).toBeGreaterThan(0);
    expect(segs.every((s) => s.kind !== "holder")).toBe(true);
  });
});
