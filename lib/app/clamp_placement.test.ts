// v428clampplacement (guides clamp placement clears flown
// toolpaths, COa follow-up) — M1 repro + failing e2e.
//
// Verify-first on base 3a8951f9 (probe, tmp-scratch): guides
// regenerated on the stored bench jobs reproduce the stored
// placements exactly — container (235,6)+(70,84), eight_parts
// (130,6)+(475,84)+(144,100)+(310,84) — and the v428clampcollision
// cylinder check fails both (container min clearance -6.355 mm,
// 17 colliding move/clamp overlaps, clamp over the P01 pocket
// interior; eight_parts -3.024 mm, 2 overlaps, clamp over the
// P03 profile lead-in plunge). Guides clear clamp rects against
// cut LOOPS, not the flown toolpath, so sim verify on those
// stored jobs now correctly fails clamp_collision — a real
// crash the setup sheet would bless. machined / kookabus /
// real_container_auto regenerated placements clear (8.650 /
// 4.995 / 2.503 mm) and must stay unchanged.
//
// E2E LEG (mandatory, Brandon Dec 23): scratch-copy bench
// container + eight_parts (fixtures read-only, sim/ excluded),
// run guides end-to-end (cmdGuides with the bench home), then
// sim verify passes the clamp section with a positive min
// clearance, and the setup packet carries the new clamp
// positions. Hostile: a synthetic job whose flown toolpath
// blankets every slot candidate refuses by name
// (guides_clamp_toolpath_collision), no silent colliding clamp.
// No-toolpaths control: placement byte-identical to the stored
// oracle (guides before toolpaths generation are unchanged;
// the flown check applies when toolpaths exist to check).
//
// Run: bun test lib/app/clamp_placement.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { cmdGuides } from "./commands.ts";
import type { CmdCtx } from "./commands.ts";
import { CamwiseError } from "../model/errors.ts";
import type { Job } from "../model/job.ts";
import type { ClampsFile, Machine } from "../model/config.ts";
import { computeGuides, flownSegments, FlownIndex } from "../pipeline/guides.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { checkClampCollisions } from "../execution/clamp_check.ts";
import { flattenToolpaths, clampBoxes } from "../execution/moves.ts";
import type { ToolpathsIn } from "../execution/moves.ts";
import { emitSetupSheets } from "./setup_sheet.ts";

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
    root = mkdtempSync(join(SCRATCH, "clampplacement-"));
  }
  return root;
}

function freshCopy(name: string): string {
  const dir = mkdtempSync(join(scratchRoot(), `${name}-`));
  cpSync(join(BENCH, name), dir, {
    recursive: true,
    filter: (src) => !src.endsWith(join(name, "sim")) &&
      !src.includes(`${join(name, "sim")}/`),
  });
  return dir;
}

function benchHome(): string {
  const home = join(scratchRoot(), "home");
  if (!existsSync(join(home, "machine.json"))) {
    mkdirSync(home, { recursive: true });
    for (const f of ["machine.json", "clamps.json", "tools.json", "preferences.json"]) {
      if (existsSync(join(BENCH_HOME, f))) cpSync(join(BENCH_HOME, f), join(home, f));
    }
  }
  return home;
}

function loadJob(dir: string): Obj {
  return JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
}

function clampPositions(job: Obj): [number, number][] {
  return (job.workholding.clamps as Obj[]).map(
    (c) => [c.x_mm as number, c.y_mm as number] as [number, number],
  );
}

function cylinderCheck(job: Obj) {
  return checkClampCollisions(
    flattenToolpaths(job.toolpaths as ToolpathsIn),
    clampBoxes(job),
  );
}

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const benchPresent = (name: string) =>
  existsSync(join(BENCH, name, "job.json")) &&
  existsSync(join(BENCH_HOME, "machine.json")) &&
  existsSync(join(BENCH_HOME, "clamps.json"));

describe("guides placement clears flown toolpaths (bench container + eight_parts)", () => {
  // Stored-guide true positives (v428clampcollision pins) and
  // the regenerated placement that must replace them. New
  // clearances are pinned from measurement in M2; M1 asserts
  // the contract (pass, positive clearance, positions moved).
  const cases: {
    name: string; storedMin: number; storedCollisions: number;
    positions: [number, number][]; minClearance: number; notePrefix: string;
  }[] = [
    {
      // v428clampbenchhome: the pocket-interior candidate
      // is now rejected by the filled cut-area keep-out
      // before the flown check, so the relocation note
      // names the cut area; placement + clearance exact.
      name: "container", storedMin: -6.355, storedCollisions: 17,
      positions: [[235, 6], [30, 6]], minClearance: 5.136,
      notePrefix: "Clamp placement avoids the filled cut areas:",
    },
    {
      name: "eight_parts", storedMin: -3.024, storedCollisions: 2,
      positions: [[395, 6], [10, 84], [144, 100], [280, 84]], minClearance: 5.705,
      notePrefix: "Clamp placement avoids the flown toolpaths:",
    },
  ];
  for (const { name, storedMin, storedCollisions, positions: expected, minClearance, notePrefix } of cases) {
    test(`${name}: guides relocate the colliding clamp; sim verify clamp section passes`, async () => {
      if (!benchPresent(name)) {
        console.log(`bench ${name} job/home not present — skipping the clamp-placement e2e`);
        return;
      }
      const dir = freshCopy(name);
      const stored = loadJob(dir);
      const storedCheck = cylinderCheck(stored);
      expect(storedCheck.verdict).toBe("fail");
      expect(storedCheck.collisionCount).toBe(storedCollisions);
      expect(storedCheck.minClearanceMm!).toBeCloseTo(storedMin, 2);
      const storedPositions = clampPositions(stored);

      const ctx: CmdCtx = { json: true, configPath: null, home: benchHome(), signal: null };
      await cmdGuides(ctx, { job_dir: dir });
      const job = loadJob(dir);
      const positions = clampPositions(job);
      // The colliding placement is gone — guides moved at
      // least one clamp rather than re-blessing the stored one.
      expect(positions).not.toEqual(storedPositions);
      // Measured regenerated placement + clearance (M2).
      expect(positions).toEqual(expected);
      expect(
        (job.workholding.notes as string[]).some((n) =>
          n.startsWith(notePrefix)),
      ).toBe(true);
      const check = cylinderCheck(job);
      expect(check.verdict).toBe("pass");
      expect(check.collisionCount).toBe(0);
      expect(check.minClearanceMm!).toBeCloseTo(minClearance, 2);

      // Sim verify end-to-end: the clamp section passes with
      // the same positive clearance.
      const body = simVerifyEnvelope(dir) as Obj;
      const cc = body.clamp_collision as Obj;
      expect(cc.verdict).toBe("pass");
      expect(cc.collision_count).toBe(0);
      expect(cc.min_clearance_mm).toBeCloseTo(minClearance, 2);
      expect(body.error).not.toBe("clamp_collision");

      // Setup packet carries the new clamp positions.
      const emitted = emitSetupSheets(dir, ["gcode/setup-check.nc"]);
      const packet = JSON.parse(
        readFileSync(join(dir, emitted[0]!.file), "utf-8"),
      ) as Obj;
      const packetPositions = (packet.sheets as Obj[]).flatMap(
        (s) => (s.clamps as Obj[]).map((c) => [c.x_mm, c.y_mm]),
      );
      expect(packetPositions).toEqual(positions);
      const md = readFileSync(join(dir, emitted[0]!.markdown_file), "utf-8");
      for (const [x, y] of positions) {
        expect(md).toContain(`(${x}, ${y})`);
      }
    }, 900_000);
  }

  test("kookabus/real_container_auto regenerated placements unchanged and clear; machined single clamp refuses (v428loopkeepout)", () => {
    const machine = JSON.parse(
      readFileSync(join(BENCH_HOME, "machine.json"), "utf-8"),
    ) as Machine;
    const clamps = JSON.parse(
      readFileSync(join(BENCH_HOME, "clamps.json"), "utf-8"),
    ) as ClampsFile;
    // v428loopkeepout decomposition: machined's stored
    // placement is a single clamp (85,6) on a 120x80
    // sheet that calls for >= 2 — regenerated guides now
    // refuse it by name (guides_clamp_balance_
    // insufficient) instead of re-emitting the
    // under-clamped plan. kookabus / real_container_auto
    // placements are unchanged and clear, as before.
    if (benchPresent("machined")) {
      const dir = join(BENCH, "machined");
      const job = loadJob(dir);
      const dxfName = readdirSync(dir).find((f) => f.endsWith(".dxf"))!;
      let thrown: unknown = null;
      try {
        computeGuides(job as Job, readFileSync(join(dir, dxfName), "utf-8"), machine, clamps);
      } catch (e) { thrown = e; }
      expect(thrown).toBeInstanceOf(CamwiseError);
      expect(String((thrown as CamwiseError).errorName))
        .toBe("guides_clamp_balance_insufficient");
    }
    const cases: [string, number][] = [
      ["kookabus", 4.995],
      ["real_container_auto", 2.503],
    ];
    for (const [name, minClear] of cases) {
      if (!benchPresent(name)) {
        console.log(`bench ${name} job/home not present — skipping its unchanged-placement pin`);
        continue;
      }
      const dir = join(BENCH, name);
      const job = loadJob(dir);
      const dxfName = readdirSync(dir).find((f) => f.endsWith(".dxf"))!;
      const wh = computeGuides(
        job as Job,
        readFileSync(join(dir, dxfName), "utf-8"),
        machine,
        clamps,
      );
      expect(wh.clamps.map((c) => [c.x_mm, c.y_mm])).toEqual(clampPositions(job));
      const check = cylinderCheck({ ...job, workholding: wh });
      expect(check.verdict).toBe("pass");
      expect(check.minClearanceMm!).toBeCloseTo(minClear, 2);
    }
  }, 300_000);
});

describe("guides placement hostile + controls (synthetic, guides fixture)", () => {
  const load = <T,>(n: string): T =>
    JSON.parse(readFileSync(join(FIXTURE, n), "utf-8")) as T;
  const dxf = () => readFileSync(join(FIXTURE, "real_container.dxf"), "utf-8");

  test("every candidate collides with the flown toolpath: named refusal, no silent clamp", () => {
    const job = load<Job>("job.json");
    // Flown feeds at cutting height blanket all three slot
    // bands (y=6, y=84, x=144) across the whole sheet, so
    // every slot candidate's footprint overlaps a tool
    // cylinder. The stored placement (125,84)+(70,6) clears
    // the cut loops — only the flown path forbids it.
    const blanket = (moves: Obj[]): Obj => ({
      operation: "pocket",
      layer: "P01_P01__POCKET_D6.50_START1.50",
      tool_id: "EM6.35",
      feed_mm_s: 30,
      plunge_mm_s: 10,
      spindle_rpm: 20000,
      moves,
    });
    (job as Obj).toolpaths = {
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
      computeGuides(job, dxf(), load<Machine>("machine.json"), load<ClampsFile>("clamps.json"));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CamwiseError);
    const err = thrown as CamwiseError;
    expect(String(err.errorName)).toBe("guides_clamp_toolpath_collision");
    expect(err.message).toContain("test-tt-clamp");
    expect(err.message).toMatch(/move \d+/);
  });

  test("no toolpaths: placement byte-identical to the stored oracle", () => {
    const job = load<Job>("job.json");
    (job as Obj).toolpaths = null;
    const oracle = structuredClone(job.workholding!);
    oracle.force_model.formula = oracle.force_model.formula.replace(
      "MRR = feed x stepdown x radial engagement (tool diameter for a profile slot, stepover for a pocket)",
      "MRR = feed x effective stepdown x radial engagement (tool diameter for a profile slot, " +
        "stepover for a pocket; effective stepdown is max(stepdown, corner radius) for a bull-nose " +
        "pocket/profile, otherwise the recorded stepdown)",
    );
    oracle.force_model.note = oracle.force_model.note.replace(
      "feed / stepdown / stepover per operation",
      "feed / effective stepdown / stepover per operation (effective stepdown is " +
        "max(stepdown, corner radius) for a bull-nose pocket/profile, otherwise the recorded stepdown)",
    );
    const wh = computeGuides(
      job, dxf(), load<Machine>("machine.json"), load<ClampsFile>("clamps.json"),
    );
    expect(wh).toEqual(oracle);
  });
});

describe("flown-cylinder geometry (unit, mirrors clamp_check)", () => {
  const seg = (ay: number, by: number) => ({
    ax: 0, ay, bx: 160, by, radiusMm: 6.35 / 2, moveIndex: 0,
    type: "feed" as const, operation: "profile", layer: "L",
    toolId: "EM6.35", toolDiaMm: 6.35,
  });
  const rect: [number, number, number, number] = [115, 78, 135, 90];

  test("an exact graze is rejected for placement; just-clear passes", () => {
    // Feed axis exactly one tool radius from the rect edge:
    // clearance 0 — verify passes a graze, guides must not
    // place one.
    const graze = new FlownIndex([seg(90 + 6.35 / 2, 90 + 6.35 / 2)]).clearance(rect);
    expect(graze.minClearanceMm).toBeCloseTo(0, 9);
    expect(graze.clear).toBe(false);
    const clear = new FlownIndex([seg(90 + 6.35 / 2 + 0.5, 90 + 6.35 / 2 + 0.5)]).clearance(rect);
    expect(clear.minClearanceMm).toBeCloseTo(0.5, 9);
    expect(clear.clear).toBe(true);
    const inside = new FlownIndex([seg(84, 84)]).clearance(rect);
    expect(inside.minClearanceMm).toBeCloseTo(-6.35 / 2, 9);
    expect(inside.clear).toBe(false);
  });

  test("a rapid above the clamp-box top flies no segment; malformed toolpaths refuse by name", () => {
    const load = <T,>(n: string): T =>
      JSON.parse(readFileSync(join(FIXTURE, n), "utf-8")) as T;
    const job = load<Job>("job.json");
    (job as Obj).toolpaths = {
      version: 1, plan: "A", clearance_z_mm: 14.5,
      operations: [{
        operation: "profile", layer: "P01_P01__PROFILE_THRU", tool_id: "EM6.35",
        feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
        moves: [
          { t: "rapid", x: 0, y: 84, z: 14.5 },
          { t: "rapid", x: 160, y: 84, z: 14.5 },
        ],
      }],
      skipped: [], stats: { operations: 1, moves: 2, rapid: 2, feed: 0, arc: 0 },
    };
    expect(flownSegments(job)).toEqual([]);
    (job as Obj).toolpaths = { version: 1, clearance_z_mm: 14.5, operations: "nope" };
    let thrown: unknown = null;
    try {
      computeGuides(job, readFileSync(join(FIXTURE, "real_container.dxf"), "utf-8"),
        load<Machine>("machine.json"), load<ClampsFile>("clamps.json"));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CamwiseError);
    expect(String((thrown as CamwiseError).errorName)).toBe("job_invalid");
  });
});
