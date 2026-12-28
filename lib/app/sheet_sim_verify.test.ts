// v428sheetsimsep (per-sheet sim check A separation,
// Round 5) — M1 measurement + failing legs.
//
// Verify-first on base v4 d12d202f (probe, TMPDIR=
// tmp-scratch, node_modules copied from the boundaryraster
// sibling, never bun install): two 60x40x12 plates with the
// same outline and a D10 blind drill at the same relative
// XY — P01 depth 2 (floor 10), P02 depth 6 (floor 6) — on
// material 130x85x12 plan as a 2-sheet job, both parts at
// layout (21.35,21.35) on their own sheet, per-sheet G-code
// verified. Sim check A superimposes the sheets in one
// grid/F (the per-setup separation from
// v428basepinadjudicate separates side A/B frames, not
// sheets): removing P01's drill ops entirely still verifies
// ok:true verified:true gouge 0 failed 0 validation pass —
// P02's deeper drill at the same XY covers P01's shallow
// expectation in the merged heights, F, and check-B overlay.
// A sheet-1 drill cut 1 mm too shallow is masked the same
// way. Pocket variant (40x30 pocket depth 2 vs 6): check B
// masks P01's pocket-corner extra (33.06 mm3 on one sheet
// at 80x60 scale, pass/0 merged across sheets). A sheet-2
// drill shift does gouge globally (11,638 columns worst
// 6 mm) but nothing attributes it to sheet 2 or clears
// sheet 1. Malformed sheet assignment (P02 on no sheet)
// verifies clean — the sim never reads job.sheets.
//
// Slice shape (M2): heights/F/verdict per (setup, sheet)
// frame in sim_verify — merged seek log unchanged
// (playback record), single-sheet envelope byte-identical
// (no sheet_sim section), multi-sheet envelope carries
// sheet_sim per-sheet verdicts, check B runs per sheet
// (one-sided; cross-flip side-B validation across sheets
// is a named residual), malformed assignment refuses
// sim_multi_sheet_unassigned by name (the gcode
// gcode_multi_sheet_unassigned rule, mirrored).
//
// E2E LEG (mandatory, Brandon Dec 23): multi-sheet job
// plan -> guides -> toolpaths -> per-sheet G-code verified
// -> sim verify clean with per-sheet verdicts correct;
// hostile sheet-1 too-shallow named on sheet 1 with sheet 2
// clean; hostile sheet-2 shift gouges sheet 2 by name with
// sheet 1 clean; pocket check-B extra unmasked per sheet;
// single-sheet control carries no sheet_sim.
//
// v428fullpassh1real census (Dec 27 full pass, base
// v4 5d056f2a): both multi-sheet legs here and in
// sheet_side_b_sim_verify now refuse in guides with
// guides_clamp_balance_insufficient — single-clamp
// branch, NOT the rated-insufficient branch (fixture
// clamp is unrated top_down). Decomposition: the
// 130x85 fixture sheet admits exactly one clamp
// clearing every keep-out, test-tt-clamp at (100,6);
// best near-miss (95,6) sits 10.04 mm from the profile
// outline vs 11.35 mm required (5 keep-out + 6.35
// profile tool dia), 1.31 mm short, and the 30 mm
// clamp separation blocks the remaining east-strip
// candidates. That is the intended v428loopkeepout
// (6380eddb) refusal, landed after this suite: the
// fixture was under-clamped single-contact and guides
// used to emit it warn-only. Fix is the fixture, per
// the refusal's own remedy (larger material), never
// weakening the keep-out/refusal: M2 enlarges the
// multi-sheet material to 150x85 (layout 21.35 and the
// superposition precondition unchanged, second part
// still does not fit one sheet) and pins the original
// 130x85 refusal by name below.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/sheet_sim_verify.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "../pipeline/kernel_teardown.ts";
import { cmdGcode, cmdGuides, cmdPlan, cmdToolpaths } from "./commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");

type Obj = Record<string, any>;

let kernel: Kernel;
const teardown = createKernelTeardown();
let home: string;
let drillStep: string;
let pocketStep: string;

beforeAll(async () => {
  kernel = await createKernel();
  mkdirSync(SCRATCH, { recursive: true });
  const root = mkdtempSync(join(SCRATCH, "sheetsim-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  const raw = kernel.raw;
  const box = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) =>
    raw.makeBoxFromCorners({ x: x1, y: y1, z: z1 }, { x: x2, y: y2, z: z2 });
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (p: any, cs: any[]) => {
    for (const c of cs) p = raw.getSubShapes(raw.cut(p, c), "solid")[0];
    return p;
  };
  // Same outline, same relative feature XY, different depth:
  // the superposition precondition. P01 floor 10, P02 floor 6.
  const drill1 = cutAll(box(-30, -20, 0, 30, 20, 12), [cyl(0, 0, 10, 5, 3)]);
  const drill2 = cutAll(box(50, -20, 0, 110, 20, 12), [cyl(80, 0, 6, 5, 7)]);
  drillStep = join(root, "drills.step");
  writeFileSync(drillStep, raw.exportStep(raw.makeCompound([drill1, drill2])));
  const pocket1 = cutAll(box(-30, -20, 0, 30, 20, 12), [box(-20, -15, 10, 20, 15, 13)]);
  const pocket2 = cutAll(box(50, -20, 0, 110, 20, 12), [box(60, -15, 6, 100, 15, 13)]);
  pocketStep = join(root, "pockets.step");
  writeFileSync(pocketStep, raw.exportStep(raw.makeCompound([pocket1, pocket2])));
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

function ctx() {
  return { json: true, configPath: null, home, signal: null };
}

async function planGuidesToolpaths(
  step: string, name: string, material: string,
): Promise<string> {
  const out = join(mkdtempSync(join(SCRATCH, `sheetsim-${name}-`)), "job");
  await teardown.track(cmdPlan(ctx(), { step, out, material }));
  await cmdGuides(ctx(), { job_dir: out });
  await cmdToolpaths(ctx(), { job_dir: out });
  return out;
}

function readJob(dir: string): Obj {
  return JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
}

function writeJob(dir: string, job: Obj): void {
  const blob = JSON.stringify(job);
  writeFileSync(join(dir, "job.json"), blob);
  writeFileSync(join(dir, "manifest.json"), blob);
}

describe("v428sheetsimsep per-sheet sim separation", () => {
  test("e2e multi-sheet: per-sheet gcode verified, sim clean, per-sheet verdicts correct; hostile sheet-1 shallow and sheet-2 shift named per sheet", async () => {
    const dir = await planGuidesToolpaths(drillStep, "drill", "130x85x12");
    await cmdGcode(ctx(), { job_dir: dir });
    const planned = readJob(dir);
    // Superposition precondition: one part per sheet, both
    // at the same per-sheet layout XY.
    expect(planned.sheets.map((s: Obj) => s.parts)).toEqual([["P01_P01"], ["P02_P02"]]);
    expect(planned.layout.map((l: Obj) => [l.x_mm, l.y_mm, l.sheet])).toEqual([
      [21.35, 21.35, 0],
      [21.35, 21.35, 1],
    ]);
    expect(planned.gcode.map((g: Obj) => g.sheet).sort()).toEqual([0, 1]);
    expect(planned.gcode.every((g: Obj) => g.verified === true)).toBe(true);

    const body = simVerifyEnvelope(dir) as Obj;
    console.log(
      `sheetsim e2e clean: ok ${body.ok} verified ${body.verified} ` +
        `gouge ${body.global?.gouge_columns} failed ${body.counts?.failed_probes} ` +
        `sheet_sim ${JSON.stringify(body.sheet_sim)}`,
    );
    expect(body.ok).toBe(true);
    expect(body.error).toBeNull();
    expect(body.verified).toBe(true);
    expect(body.global.gouge_columns).toBe(0);
    expect(body.counts.failed_probes).toBe(0);
    expect(body.sheet_sim).toEqual([
      expect.objectContaining({
        sheet: 0, verdict: "pass", gouge_columns: 0, failed_probes: 0,
      }),
      expect.objectContaining({
        sheet: 1, verdict: "pass", gouge_columns: 0, failed_probes: 0,
      }),
    ]);
    expect(body.validation.verdict).toBe("pass");
    expect(body.validation.parts.map((p: Obj) => [p.part, p.verdict])).toEqual([
      ["P01_P01", "pass"],
      ["P02_P02", "pass"],
    ]);

    // Hostile: sheet-1 drill cut 1 mm too shallow (floor
    // 11 vs intended 10). Sheet 2's deeper drill at the
    // same XY must not mask it.
    let job = structuredClone(planned);
    let raised = 0;
    for (const op of job.toolpaths.operations) {
      if (!op.layer.startsWith("P01_") || op.operation !== "bore") continue;
      for (const m of op.moves) if (m.t !== "rapid") { m.z += 1; raised++; }
    }
    expect(raised).toBeGreaterThan(0);
    writeJob(dir, job);
    let hostile = simVerifyEnvelope(dir) as Obj;
    console.log(
      `sheetsim hostile sheet1 shallow: ok ${hostile.ok} error ${hostile.error} ` +
        `sheet_sim ${JSON.stringify(hostile.sheet_sim)}`,
    );
    expect(hostile.ok).toBe(false);
    expect(hostile.error).toBe("sim_mismatch");
    const p01Drill = hostile.layers.find(
      (l: Obj) => l.layer === "P01_P01__DRILL_D10.00_D2.00",
    );
    expect(p01Drill.failed).toBeGreaterThan(0);
    expect(hostile.sheet_sim[0]).toEqual(expect.objectContaining({
      sheet: 0, verdict: "fail",
    }));
    expect(hostile.sheet_sim[0].failed_probes).toBeGreaterThan(0);
    expect(hostile.sheet_sim[1]).toEqual(expect.objectContaining({
      sheet: 1, verdict: "pass", gouge_columns: 0, failed_probes: 0,
    }));

    // Hostile: sheet-2 drill shifted +3 mm in x — a real
    // same-sheet gouge, named on sheet 2, sheet 1 clean.
    job = structuredClone(planned);
    let shifted = 0;
    for (const op of job.toolpaths.operations) {
      if (!op.layer.startsWith("P02_") || op.operation !== "bore") continue;
      for (const m of op.moves) { m.x += 3; shifted++; }
    }
    expect(shifted).toBeGreaterThan(0);
    writeJob(dir, job);
    hostile = simVerifyEnvelope(dir) as Obj;
    console.log(
      `sheetsim hostile sheet2 shift: ok ${hostile.ok} error ${hostile.error} ` +
        `gouge ${hostile.global?.gouge_columns} sheet_sim ${JSON.stringify(hostile.sheet_sim)}`,
    );
    expect(hostile.ok).toBe(false);
    expect(hostile.error).toBe("sim_mismatch");
    expect(hostile.global.gouge_columns).toBeGreaterThan(0);
    expect(hostile.sheet_sim[1]).toEqual(expect.objectContaining({
      sheet: 1, verdict: "fail",
    }));
    expect(hostile.sheet_sim[1].gouge_columns).toBeGreaterThan(0);
    expect(hostile.sheet_sim[1].worst_gouge_mm).toBeGreaterThan(0);
    expect(hostile.sheet_sim[0]).toEqual(expect.objectContaining({
      sheet: 0, verdict: "pass", gouge_columns: 0, failed_probes: 0,
    }));

    // Hostile malformed assignment: P02 on no sheet refuses
    // by name — never superimposed, never dropped.
    job = structuredClone(planned);
    job.sheets[1].parts = [];
    writeJob(dir, job);
    hostile = simVerifyEnvelope(dir) as Obj;
    expect(hostile.ok).toBe(false);
    expect(hostile.error).toBe("sim_multi_sheet_unassigned");
  }, 300_000);

  test("pocket check B: sheet-1 corner extra unmasked per sheet", async () => {
    const dir = await planGuidesToolpaths(pocketStep, "pocket", "130x85x12");
    const planned = readJob(dir);
    expect(planned.sheets.map((s: Obj) => s.parts)).toEqual([["P01_P01"], ["P02_P02"]]);
    const body = simVerifyEnvelope(dir) as Obj;
    console.log(
      `sheetsim pocket: ok ${body.ok} gouge ${body.global?.gouge_columns} ` +
        `val ${body.validation?.verdict} ` +
        `${JSON.stringify(body.validation?.parts?.map((p: Obj) => [p.part, p.verdict, p.extra_volume_mm3]))} ` +
        `sheet_sim ${JSON.stringify(body.sheet_sim)}`,
    );
    // Check A per sheet is clean (both pockets cut as
    // layered); check B per sheet reports each sheet's own
    // pocket-corner extra — sheet 2's deeper pocket must
    // not clear sheet 1's.
    expect(body.ok).toBe(true);
    expect(body.sheet_sim.map((s: Obj) => s.verdict)).toEqual(["pass", "pass"]);
    const p01 = body.validation.parts.find((p: Obj) => p.part === "P01_P01");
    expect(p01.extra_volume_mm3).toBeGreaterThan(0);
    expect(p01.verdict).toBe("fail");
  }, 300_000);

  test("hostile under-clamped sheet: original 130x85 refuses guides_clamp_balance_insufficient by name", async () => {
    const out = join(mkdtempSync(join(SCRATCH, "sheetsim-hostile-")), "job");
    await teardown.track(cmdPlan(ctx(), { step: drillStep, out, material: "130x85x12" }));
    let err = "";
    try {
      await cmdGuides(ctx(), { job_dir: out });
    } catch (e) {
      err = `${(e as Obj).errorName ?? ""} ${(e as Error).message}`;
    }
    expect(err).toContain("guides_clamp_balance_insufficient");
    expect(err).toContain("only one clamp position");
  }, 300_000);

  test("single-sheet control: no sheet_sim section, verify unchanged", async () => {
    const dir = await planGuidesToolpaths(drillStep, "one", "260x85x12");
    const planned = readJob(dir);
    expect(planned.sheets).toBeUndefined();
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.ok).toBe(true);
    expect(body.error).toBeNull();
    expect(body.sheet_sim).toBeUndefined();
    expect(body.validation.verdict).toBe("pass");
  }, 300_000);
});
