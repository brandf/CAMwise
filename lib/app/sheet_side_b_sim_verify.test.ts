// v428sheetsidebsim (multi-sheet two-sided cross-flip
// check B separation, Round 6) — M1 measurement + failing
// legs; M2 per-sheet cross-flip verdict in side_b_sim.
//
// Verify-first on base v4 5d10f58c (probe, TMPDIR=
// tmp-scratch, node_modules copied from the boundaryraster
// sibling, never bun install): two 60x40x12 plates, same
// outline, same relative bottom-pocket XY (30x20), on
// material 130x85x12 plan as a 2-sheet two-sided job, both
// parts at layout (21.35,21.35) on their own sheet, flip
// datum ready per sheet, 4 G-code programs (2 sheets x
// side A/B) verified. Check A verdicts per (setup,sheet)
// frame (v428sheetsimsep) but the cross-flip check B in
// side_b_sim still simulates ONE merged interval grid +
// overlay + residual probes for all sheets superimposed
// at the same per-sheet XY:
//   - differing depths (P01 bottom pocket depth 2 ceiling
//     Z2, P02 depth 6 ceiling Z6), clean program: FALSE
//     side_b_gouge on P01 (sheet 2's deeper bottom cut
//     removes material above P01's ceiling in the merged
//     grid), 126/252 residual probes failed, verified
//     false on a clean job (check A gouge 0, sheet_sim
//     pass/pass).
//   - same depth 4, sheet-2 side-B pocket cut 1 mm too
//     shallow: side_b_sim verdict PASS, residual
//     gouge/leftover 0, failed_probes 0 — sheet 1's pocket
//     at the same XY covers sheet 2's leftover in the
//     merged grid; only check A's generic sim_mismatch
//     names anything, with no side-B leftover attribution.
//   - same depth, sheet-2 pocket shifted +2 mm: residual
//     probes 0 failed (sheet 1 covers the uncut strip);
//     check-B oopsie names P02 but no per-sheet side-B
//     verdict exists to clear sheet 1.
//   - malformed sheet assignment already refuses
//     sim_multi_sheet_unassigned in sim_verify (guard leg).
//
// Slice shape (M2): cross-flip sim + check B overlay +
// residual probes run per sheet inside side_b_sim when
// job.sheets declares >1 sheet — canonical sheets[].parts
// assignment (layout agreement, flip-registration layers
// by their sheet suffix), malformed assignment refuses by
// name, never superimposed; envelope side_b_sim carries
// per-sheet verdict/failures/residual and failure messages
// name their sheet + side B; validation parts merge in
// sheet order. Single-sheet / one-sided path unchanged
// (no sheets section, byte-identical surface).
//
// E2E LEG (mandatory, Brandon Dec 23): multi-sheet
// two-sided plan -> guides -> toolpaths -> G-code both
// setups both sheets verified -> sim ok gouge 0, per-sheet
// side-B verdicts pass; hostile sheet-2 shallow named
// side_b_leftover on sheet 2 with sheet 1 side-B pass;
// hostile sheet-2 shift fails sheet 2 side-B only;
// missing sheet-2 flip datum named side_b_misregistered
// on sheet 2; single-sheet two-sided control carries no
// sheets section.
//
// v428fullpassh1real: multi-sheet material enlarged
// 130x85 -> 150x85 — the 130 sheet admits one clear
// clamp only and guides refuse it by name under
// v428loopkeepout (see sheet_sim_verify census +
// hostile pin); layout/superposition unchanged.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/sheet_side_b_sim_verify.test.ts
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
let sameStep: string;
let diffStep: string;

beforeAll(async () => {
  kernel = await createKernel();
  mkdirSync(SCRATCH, { recursive: true });
  const root = mkdtempSync(join(SCRATCH, "sheetsideb-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  const raw = kernel.raw;
  const box = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) =>
    raw.makeBoxFromCorners({ x: x1, y: y1, z: z1 }, { x: x2, y: y2, z: z2 });
  const cutAll = (p: any, cs: any[]) => {
    for (const c of cs) p = raw.getSubShapes(raw.cut(p, c), "solid")[0];
    return p;
  };
  // Same outline, same relative bottom-pocket XY: the
  // superposition precondition. Same-depth pair masks a
  // shallow defect; differing-depth pair false-gouges clean.
  const plate = (ox: number, depth: number) =>
    cutAll(box(ox - 30, -20, 0, ox + 30, 20, 12), [
      box(ox - 15, -10, -1, ox + 15, 10, depth),
    ]);
  sameStep = join(root, "same.step");
  writeFileSync(sameStep, raw.exportStep(raw.makeCompound([plate(0, 4), plate(80, 4)])));
  diffStep = join(root, "diff.step");
  writeFileSync(diffStep, raw.exportStep(raw.makeCompound([plate(0, 2), plate(80, 6)])));
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

function ctx() {
  return { json: true, configPath: null, home, signal: null };
}

async function planGuidesToolpaths(
  step: string, name: string, material = "150x85x12",
): Promise<string> {
  const out = join(mkdtempSync(join(SCRATCH, `sheetsideb-${name}-`)), "job");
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

describe("v428sheetsidebsim multi-sheet cross-flip check B separation", () => {
  test("e2e multi-sheet two-sided differing depths: gcode both setups both sheets verified, sim clean, per-sheet side-B pass", async () => {
    const dir = await planGuidesToolpaths(diffStep, "diff");
    await cmdGcode(ctx(), { job_dir: dir });
    const planned = readJob(dir);
    expect(planned.sheets.map((s: Obj) => s.parts)).toEqual([["P01_P01"], ["P02_P02"]]);
    expect(planned.layout.map((l: Obj) => [l.x_mm, l.y_mm, l.sheet])).toEqual([
      [21.35, 21.35, 0],
      [21.35, 21.35, 1],
    ]);
    expect(planned.flip_registration.sheets.map((s: Obj) => [s.sheet, s.status]))
      .toEqual([[0, "ready"], [1, "ready"]]);
    expect(planned.gcode.map((g: Obj) => [g.sheet, g.side]).sort()).toEqual([
      [0, "A"], [0, "B"], [1, "A"], [1, "B"],
    ]);
    expect(planned.gcode.every((g: Obj) => g.verified === true)).toBe(true);

    const body = simVerifyEnvelope(dir) as Obj;
    console.log(
      `sheetsideb diff clean: ok ${body.ok} error ${body.error} verified ${body.verified} ` +
        `gouge ${body.global?.gouge_columns} side_b ${JSON.stringify(body.sim?.side_b_sim)} ` +
        `sheet_sim ${JSON.stringify(body.sheet_sim)}`,
    );
    expect(body.ok).toBe(true);
    expect(body.error).toBeNull();
    expect(body.verified).toBe(true);
    expect(body.global.gouge_columns).toBe(0);
    expect(body.counts.failed_probes).toBe(0);
    expect(body.sheet_sim.map((s: Obj) => [s.sheet, s.verdict])).toEqual([
      [0, "pass"], [1, "pass"],
    ]);
    expect(body.sim.side_b_sim.verdict).toBe("pass");
    expect(body.sim.side_b_sim.failures).toEqual([]);
    expect(body.sim.side_b_sim.residual.failed_probes).toBe(0);
    expect(body.sim.side_b_sim.sheets).toEqual([
      expect.objectContaining({ sheet: 0, verdict: "pass", failures: [] }),
      expect.objectContaining({ sheet: 1, verdict: "pass", failures: [] }),
    ]);
    for (const s of body.sim.side_b_sim.sheets) {
      expect(s.residual.failed_probes).toBe(0);
      expect(s.residual.gouge_mm3).toBeLessThanOrEqual(1);
      expect(s.residual.leftover_mm3).toBeLessThanOrEqual(1);
    }
    expect(body.validation.verdict).toBe("pass");
    expect(body.validation.parts.map((p: Obj) => [p.part, p.verdict])).toEqual([
      ["P01_P01", "pass"],
      ["P02_P02", "pass"],
    ]);
  }, 300_000);

  test("hostile sheet-2 side-B shallow/shift/missing datum named on sheet 2, sheet 1 side-B pass; malformed assignment refused", async () => {
    const dir = await planGuidesToolpaths(sameStep, "same");
    const planned = readJob(dir);
    const clean = simVerifyEnvelope(dir) as Obj;
    expect(clean.verified).toBe(true);
    expect(clean.sim.side_b_sim.sheets.map((s: Obj) => [s.sheet, s.verdict])).toEqual([
      [0, "pass"], [1, "pass"],
    ]);

    // Hostile: sheet-2 side-B pocket 1 mm too shallow
    // (flipped floor 8 -> 9, ceiling Z4 -> Z3). Sheet 1's
    // identical pocket at the same XY must not cover it.
    let job = structuredClone(planned);
    let raised = 0;
    for (const op of job.toolpaths.operations) {
      if (op.side !== "B" || !op.layer.startsWith("P02_") || op.operation !== "pocket") continue;
      op.z_bottom_mm += 1;
      for (const m of op.moves) if (m.z < 8.001 && m.z > 0) { m.z += 1; raised++; }
    }
    expect(raised).toBeGreaterThan(0);
    writeJob(dir, job);
    let hostile = simVerifyEnvelope(dir) as Obj;
    console.log(
      `sheetsideb hostile sheet2 shallow: ok ${hostile.ok} error ${hostile.error} ` +
        `side_b ${JSON.stringify(hostile.sim?.side_b_sim)}`,
    );
    expect(hostile.verified).not.toBe(true);
    expect(hostile.error).toBe("side_b_leftover");
    expect(hostile.sim.side_b_sim.verdict).toBe("fail");
    expect(hostile.sim.side_b_sim.failures[0].code).toBe("side_b_leftover");
    expect(hostile.sim.side_b_sim.failures[0].part).toBe("P02_P02");
    expect(hostile.sim.side_b_sim.failures[0].message).toContain("sheet 2");
    expect(hostile.sim.side_b_sim.sheets[0]).toEqual(
      expect.objectContaining({ sheet: 0, verdict: "pass", failures: [] }),
    );
    expect(hostile.sim.side_b_sim.sheets[1].verdict).toBe("fail");
    expect(hostile.sim.side_b_sim.sheets[1].residual.failed_probes).toBeGreaterThan(0);
    expect(hostile.sheet_sim[0].verdict).toBe("pass");
    expect(hostile.sheet_sim[1].verdict).toBe("fail");

    // Hostile: sheet-2 side-B pocket shifted +2 mm in the
    // flipped frame — leftover strip + oopsie on sheet 2
    // only, residual probes unmasked.
    job = structuredClone(planned);
    let shifted = 0;
    for (const op of job.toolpaths.operations) {
      if (op.side !== "B" || !op.layer.startsWith("P02_") || op.operation !== "pocket") continue;
      for (const m of op.moves) { m.x += 2; shifted++; }
    }
    expect(shifted).toBeGreaterThan(0);
    writeJob(dir, job);
    hostile = simVerifyEnvelope(dir) as Obj;
    console.log(
      `sheetsideb hostile sheet2 shift: ok ${hostile.ok} error ${hostile.error} ` +
        `side_b ${JSON.stringify(hostile.sim?.side_b_sim)}`,
    );
    expect(hostile.verified).not.toBe(true);
    expect(hostile.sim.side_b_sim.verdict).toBe("fail");
    expect(hostile.sim.side_b_sim.sheets[0]).toEqual(
      expect.objectContaining({ sheet: 0, verdict: "pass", failures: [] }),
    );
    expect(hostile.sim.side_b_sim.sheets[1].verdict).toBe("fail");
    expect(hostile.sim.side_b_sim.sheets[1].residual.failed_probes).toBeGreaterThan(0);
    expect(hostile.sim.side_b_sim.failures.every(
      (f: Obj) => f.message.includes("sheet 2"),
    )).toBe(true);

    // Hostile: sheet-2 flip datum gone — side-B work on
    // sheet 2 has no ready datum, named on sheet 2.
    job = structuredClone(planned);
    job.flip_registration.sheets = job.flip_registration.sheets.filter(
      (s: Obj) => s.sheet !== 1,
    );
    writeJob(dir, job);
    hostile = simVerifyEnvelope(dir) as Obj;
    console.log(
      `sheetsideb hostile sheet2 datum gone: ok ${hostile.ok} error ${hostile.error} ` +
        `side_b ${JSON.stringify(hostile.sim?.side_b_sim)} message ${hostile.message}`,
    );
    expect(hostile.verified).not.toBe(true);
    expect(hostile.error).toBe("side_b_misregistered");
    expect(hostile.sim.side_b_sim.failures[0].message).toContain("sheet 2");
    expect(hostile.sim.side_b_sim.sheets[0].verdict).toBe("pass");
    expect(hostile.sim.side_b_sim.sheets[1].verdict).toBe("fail");

    // Malformed assignment: P02 on no sheet refuses by
    // name — never superimposed, never dropped.
    job = structuredClone(planned);
    job.sheets[1].parts = [];
    writeJob(dir, job);
    hostile = simVerifyEnvelope(dir) as Obj;
    expect(hostile.ok).toBe(false);
    expect(hostile.error).toBe("sim_multi_sheet_unassigned");
  }, 300_000);

  test("single-sheet two-sided control: no sheets section, verify unchanged", async () => {
    const dir = await planGuidesToolpaths(diffStep, "one", "260x85x12");
    const planned = readJob(dir);
    expect(planned.sheets).toBeUndefined();
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.ok).toBe(true);
    expect(body.error).toBeNull();
    expect(body.verified).toBe(true);
    expect(body.sheet_sim).toBeUndefined();
    expect(body.sim.side_b_sim.verdict).toBe("pass");
    expect(body.sim.side_b_sim.sheets).toBeUndefined();
    expect(body.validation.verdict).toBe("pass");
  }, 300_000);
});
