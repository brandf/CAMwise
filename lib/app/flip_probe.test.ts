// v428flipprobe PRb — flip re-register probe (M1 repro).
//
// Verify-first census on base v4 af75dfc7: PRa stock_probe
// (lib/execution/stock_probe.ts) posts a G38.2 stock-zero cycle
// but REFUSES two-sided jobs by name
// (stock_probe_two_sided_unsupported) — side B zeroes on the
// flip-registration datum, not the sheet corner. F2
// flip_registration (lib/pipeline/flip_registration.ts) computes
// that datum: mirror-symmetric dowel-hole pair + fence edge
// (bottom y=0 for a vertical flip, left x=0 horizontal) +
// mirrored frame (x' = W - x / y' = H - y), holes swap onto the
// same pins after the flip. But nothing verifies the flipped
// sheet actually seated on those datums before side B cuts —
// the operator trusts the dowels/fence blind and a mis-seated
// flip scraps side B. flip_probe appears nowhere in lib/.
//
// Datum choice (justified from F2 records): the dowel holes
// themselves are occupied by the pins after the flip (pin
// height/flushness is not recorded anywhere), so probing a hole
// or pin would invent hardware facts. The stock edges in the
// mirrored frame ARE exact from the flip record (sheet_mm +
// fence line): the fence edge is the same physical edge before
// and after (y=0 / x=0), the perpendicular edge at 0 in the
// side-B frame is the former opposite edge. Three touches —
// fence edge at two insets (seating + rotation: both readings
// in tolerance bounds skew) and the perpendicular edge once
// (lateral position) — verify registration in the mirrored
// frame without inventing pin geometry. Expected DRO at trip =
// edge - stylus radius (compensation explicit, PRa pattern).
//
// M2 contract pinned here:
// - Opt-in config flip_probe: false | {tolerance_mm}. Config
//   file wins home preferences, explicit false = off;
//   absent/false = byte-identical cutting outputs/packet/job,
//   no record/flag/program. Examples carry false. Hostile
//   tolerance (missing/<=0/non-number/huge/extra keys/true)
//   refuses flip_probe_* by name at plan; tolerance >= the
//   probe approach/search travel refuses by name before
//   posting (an out-of-tolerance sheet must still be
//   approachable and the missed/out-of-tol trip must land
//   inside the search bound).
// - Probe hardware is PRa's stock_probe config (never
//   invented, never duplicated): flip_probe with no
//   stock_probe refuses flip_probe_probe_unconfigured; a
//   touch plate / z-only probe refuses
//   flip_probe_probe_axes_unsupported. With flip_probe on, a
//   two-sided job posts the stock-zero cycle for side A and
//   the re-register cycle for side B (PRa's two-sided refusal
//   stands when flip_probe is off).
// - Separate side-B program beside the side-B .nc
//   (gcode/<job>-side-b-flip-probe-<post>.nc): M5 spindle-off
//   interlock first, no M3, G38.2 touches at configured feed,
//   expected reading +/- tolerance named per touch in program
//   + packet, M0 confirm gate after every touch, offset update
//   ONLY after an in-tolerance gate (fence touch 1 is
//   verify-only so rotation is checked before any update;
//   fence touch 2 updates the fence axis, side touch the
//   other), out-of-tolerance = flip_probe_out_of_tolerance
//   abort (feed hold/ESC, do not cycle start, re-seat/re-run),
//   missed = flip_probe_missed_touch abort, recovery named.
// - Refused by name before any file is written: one-sided job
//   (flip_probe_one_sided), missing registration record
//   (flip_probe_registration_missing), refused registration
//   (flip_probe_registration_refused), unconfigured/plate
//   probe, hostile tolerance, z-zero mismatch, stock-top
//   mismatch, touch outside stock, clamp/dowel collision
//   where geometry is known, non-Masso post.
// - Setup packet flip_probe section matches the program
//   (touches, expected readings + tolerance, fence/frame,
//   holes, recovery); absent probe-off. Parser/verifier
//   cross-checks targets/feed/expected/gating/spindle-off;
//   --verify re-checks existence/sha/math by name.
//
// E2E LEG: synthetic two-sided job (bottom-pocket plate, F2
// fixture shape) planned + guides + toolpathed + posted
// probe-on vs probe-off: side-A/side-B cutting .nc
// byte-identical, flip program verifies, expected readings
// cross-checked against the flip frame (fence line, holes
// swap under the mirror), packet matches, tamper refuses by
// name, hostile/unconfigured refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/flip_probe.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "../pipeline/kernel_teardown.ts";
import {
  resolveConfig, validatePreferences,
} from "../model/config-validate.ts";
import {
  buildFlipProbeProgram, verifyFlipProbeProgram,
  FlipProbeError, type FlipProbeInput,
} from "../execution/flip_probe.ts";
import { parseGcode } from "../execution/gcode_parse.ts";
import { cmdPlan, cmdGuides, cmdToolpaths, cmdGcode, type CmdCtx } from "./commands.ts";
import { gcodeEnvelope } from "../execution/gcode.ts";
import { buildSetupSheet, validateSetupSheet } from "./setup_sheet.ts";
import type { Job } from "../model/job.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

export const PROBE_CFG: Obj = {
  kind: "stylus",
  axes: ["x", "y", "z"],
  corner: "lower_left",
  z_zero: "top",
  work_offset: "G54",
  offset_update: "g10_l20_1",
  feed_mm_min: 100,
  approach_mm: 5,
  search_mm: 2,
  retract_mm: 5,
  safe_z_mm: 10,
  touch_inset_mm: 40,
  edge_touch_below_top_mm: 5,
  stylus_radius_mm: 1,
  plate_thickness_mm: 2,
  z_touch_mm: [50, 50],
};
const FLIP_CFG = { tolerance_mm: 0.2 };

function flipSheet(overrides: Obj = {}): Obj {
  return {
    sheet: 0,
    status: "ready",
    reason: null,
    sheet_mm: [220, 120],
    thickness_mm: 12,
    frame: { axis: "vertical", centreline_mm: 110, formula: "x' = 220 - x, y' = y" },
    fence_datum: {
      edge: "bottom", line: "y = 0",
      instruction: "mark the bottom edge before side A and keep it against the fence (y = 0) through the flip — it stays the bottom edge",
    },
    registration_holes: [
      { x_mm: 7.5, y_mm: 17.5, diameter_mm: 6, depth_mm: 12, through: true },
      { x_mm: 212.5, y_mm: 17.5, diameter_mm: 6, depth_mm: 12, through: true },
    ],
    hole_separation_mm: 205,
    relocated: false,
    relocation_reason: null,
    clamp_collision_checked: true,
    bottom_features: [],
    flip_instruction: "flip left-over-right, bottom edge against the fence",
    ...overrides,
  };
}

function flipInput(overrides: Partial<FlipProbeInput> = {}): FlipProbeInput {
  return {
    jobId: "job",
    sheetIndex: null,
    postId: "masso-mm",
    config: structuredClone(FLIP_CFG),
    probe: structuredClone(PROBE_CFG),
    flip: flipSheet(),
    stockTopMm: 12,
    zZero: "top",
    clamps: [],
    twoSided: true,
    ...overrides,
  } as FlipProbeInput;
}

describe("flip_probe config (opt-in, hostile tolerance by name)", () => {
  test("valid object validates; false validates; absent resolves to no key", () => {
    const ok = validatePreferences({ flip_probe: FLIP_CFG }, "test") as Obj;
    expect(ok.flip_probe).toEqual(FLIP_CFG);
    expect((validatePreferences({ flip_probe: false }, "test") as Obj).flip_probe).toBe(false);
    const resolved = resolveConfig({ configFile: { flip_probe: FLIP_CFG } as never });
    expect((resolved as Obj).flip_probe).toEqual(FLIP_CFG);
    expect("flip_probe" in resolveConfig({})).toBe(false);
    expect("flip_probe" in resolveConfig({
      configFile: { flip_probe: false } as never,
      preferences: { flip_probe: FLIP_CFG } as never,
    })).toBe(false);
    const fromPrefs = resolveConfig({ preferences: { flip_probe: FLIP_CFG } as never });
    expect((fromPrefs as Obj).flip_probe).toEqual(FLIP_CFG);
    // Examples carry the opt-in off.
    for (const f of ["config.example.json", "preferences.example.json"]) {
      const example = JSON.parse(readFileSync(join(REPO, f), "utf-8")) as Obj;
      expect(example.flip_probe).toBe(false);
    }
  });

  test("hostile tolerance refuses by name", () => {
    for (const cfg of [
      { tolerance_mm: 0 }, { tolerance_mm: -0.2 }, { tolerance_mm: "0.2" },
      { tolerance_mm: 999 }, {}, { tolerance_mm: 0.2, surprise: 1 },
    ]) {
      expect(() => validatePreferences({ flip_probe: cfg }, "test"))
        .toThrow(/flip_probe/);
    }
    expect(() => validatePreferences({ flip_probe: true }, "test"))
      .toThrow(/flip_probe/);
  });
});

describe("flip probe geometry (mirrored frame, expected readings)", () => {
  test("vertical flip: fence touches x2 + side touch, expected = edge - radius", () => {
    const plan = buildFlipProbeProgram(flipInput());
    expect(plan.tolerance_mm).toBe(0.2);
    expect(plan.fence).toMatchObject({ edge: "bottom", line: "y = 0" });
    expect(plan.frame.axis).toBe("vertical");
    const [a, b, side] = plan.touches;
    // Fence edge y=0 at x=inset / W-inset; trip centre y=-r,
    // expected DRO -1 +/- 0.2; first verify-only, second updates Y.
    expect(a).toMatchObject({
      datum: "fence_a", axis: "y", surface_mm: 0,
      expected_dro_mm: -1, tolerance_mm: 0.2,
      acceptable_dro_mm: [-1.2, -0.8],
      approach_centre_mm: [40, -6], target_centre_mm: [40, 1],
      trip_centre_mm: [40, -1], offset_update: false,
    });
    expect(b).toMatchObject({
      datum: "fence_b", axis: "y", surface_mm: 0,
      expected_dro_mm: -1, approach_centre_mm: [180, -6],
      trip_centre_mm: [180, -1], offset_update: true,
    });
    // Perpendicular edge x=0 in side-B frame (former right edge).
    expect(side).toMatchObject({
      datum: "side", axis: "x", surface_mm: 0,
      expected_dro_mm: -1, approach_centre_mm: [-6, 40],
      target_centre_mm: [1, 40], trip_centre_mm: [-1, 40],
      offset_update: true,
    });
    // Edge-touch height: 5 below the 12 top, top frame = -5.
    for (const t of plan.touches) expect(t.z_machine_mm).toBe(-5);
    expect(plan.safe_z_machine_mm).toBe(10);
  });

  test("horizontal flip transposes: fence left x=0 x2 + bottom side touch", () => {
    const sheet = flipSheet({
      frame: { axis: "horizontal", centreline_mm: 60, formula: "x' = x, y' = 120 - y" },
      fence_datum: {
        edge: "left", line: "x = 0",
        instruction: "mark the left edge before side A and keep it against the fence (x = 0) through the flip — it stays the left edge",
      },
      registration_holes: [
        { x_mm: 17.5, y_mm: 7.5, diameter_mm: 6, depth_mm: 12, through: true },
        { x_mm: 17.5, y_mm: 112.5, diameter_mm: 6, depth_mm: 12, through: true },
      ],
    });
    const plan = buildFlipProbeProgram(flipInput({ flip: sheet } as never));
    const [a, b, side] = plan.touches;
    expect(a).toMatchObject({
      datum: "fence_a", axis: "x", trip_centre_mm: [-1, 40], offset_update: false,
    });
    expect(b).toMatchObject({
      datum: "fence_b", axis: "x", trip_centre_mm: [-1, 80], offset_update: true,
    });
    expect(side).toMatchObject({
      datum: "side", axis: "y", trip_centre_mm: [40, -1], offset_update: true,
    });
  });
});

describe("flip probe program structure + verifier", () => {
  test("spindle-off, M0 in-tolerance gate before updates, abort names", () => {
    const plan = buildFlipProbeProgram(flipInput());
    const text = plan.text;
    expect(text).toContain("UNPROVEN");
    expect(text).toContain("flip_probe_out_of_tolerance");
    expect(text).toContain("flip_probe_missed_touch");
    expect(text).toMatch(/re-seat/i);
    expect(text).not.toMatch(/^M3(\s|$)/m);
    const lines = text.split("\n");
    const firstProbe = lines.findIndex((l) => l.startsWith("G38.2"));
    expect(lines.findIndex((l) => l === "M5")).toBeLessThan(firstProbe);
    expect(lines.filter((l) => l.startsWith("G38.2"))).toHaveLength(3);
    // Exactly the two update touches write offsets, each gated
    // by an M0 after its touch; expected reading + tolerance named.
    expect(lines.filter((l) => l.startsWith("G10"))).toEqual([
      "G10 L20.1 P1 Y-1.000",
      "G10 L20.1 P1 X-1.000",
    ]);
    expect(text).toMatch(/expected DRO Y -1.*0\.2|tolerance 0\.2/);
    expect(text.trimEnd().endsWith("M30")).toBe(true);
    const parsed = parseGcode(text, {
      stockTopMm: 12, zZero: "top", probeProgram: true,
    } as never) as Obj;
    expect(parsed.probe_touches).toHaveLength(3);
    expect(parsed.offset_updates).toHaveLength(2);
    expect(() => parseGcode(text, { stockTopMm: 12, zZero: "top" }))
      .toThrow(/G38|outside|no tool loaded/);
    expect(verifyFlipProbeProgram(text, plan)).toEqual({ ok: true, problems: [] });
    const tampered = text.replace("G10 L20.1 P1 Y-1.000", "G10 L20.1 P1 Y0.500");
    const verdict = verifyFlipProbeProgram(tampered, plan);
    expect(verdict.ok).toBe(false);
    expect(verdict.problems.join(" ")).toMatch(/y.*offset|dro|expected/i);
  });

  test("operator_dro mode: no G10, prompts carry expected values", () => {
    const probe = { ...PROBE_CFG, offset_update: "operator_dro" };
    const plan = buildFlipProbeProgram(flipInput({ probe } as never));
    expect(plan.text).not.toMatch(/^G10/m);
    expect(plan.text).toMatch(/set DRO Y/i);
    expect(verifyFlipProbeProgram(plan.text, plan).ok).toBe(true);
  });
});

describe("flip probe refusals by name (before posting)", () => {
  const refuses = (input: Partial<FlipProbeInput>, code: string) => {
    try {
      buildFlipProbeProgram(flipInput(input));
    } catch (e) {
      expect(e).toBeInstanceOf(FlipProbeError);
      expect((e as FlipProbeError).code).toBe(code);
      return;
    }
    throw new Error(`expected refusal ${code}`);
  };

  test("unconfigured/plate probe, one-sided, missing/refused registration", () => {
    refuses({ probe: null } as never, "flip_probe_probe_unconfigured");
    refuses({
      probe: { ...PROBE_CFG, kind: "touch_plate", axes: ["z"] },
    } as never, "flip_probe_probe_axes_unsupported");
    refuses({
      probe: { ...PROBE_CFG, axes: ["z"] },
    } as never, "flip_probe_probe_axes_unsupported");
    refuses({ twoSided: false } as never, "flip_probe_one_sided");
    refuses({ flip: null } as never, "flip_probe_registration_missing");
    refuses({
      flip: flipSheet({ status: "refused", registration_holes: [], reason: "no pair" }),
    } as never, "flip_probe_registration_refused");
  });

  test("hostile tolerance vs approach/search, frame, stock, collisions", () => {
    refuses({ config: { tolerance_mm: 6 } } as never,
      "flip_probe_tolerance_exceeds_approach");
    refuses({ config: { tolerance_mm: 3 } } as never,
      "flip_probe_tolerance_exceeds_search");
    refuses({ zZero: "bottom" } as never, "flip_probe_z_zero_mismatch");
    refuses({ stockTopMm: 30 } as never, "flip_probe_stock_top_mismatch");
    refuses({ postId: "grbl" } as never, "flip_probe_post_unsupported");
    refuses({
      probe: { ...PROBE_CFG, touch_inset_mm: 115 },
    } as never, "flip_probe_touch_outside_stock");
    refuses({
      probe: { ...PROBE_CFG, edge_touch_below_top_mm: 12 },
    } as never, "flip_probe_edge_touch_below_bed");
    // Mirrored clamp on the fence_a approach path (x=40 band).
    refuses({
      clamps: [{ clamp_id: "c1", x_mm: 40, y_mm: 0, footprint_mm: [20, 12] }],
    } as never, "flip_probe_clamp_collision");
    // Unknown clamp geometry is a named warning, not a refusal.
    const plan = buildFlipProbeProgram(flipInput({ clamps: null } as never));
    expect(plan.warnings.join(" ")).toMatch(/clamp/i);
  });
});

describe("setup packet flip probe section", () => {
  test("packet matches program facts; absent probe-off", () => {
    const job = {
      job_id: "job", z_zero: "top",
      material: { x: 220, y: 120, thickness: 12 },
      suggested_material: null, parts: [], layout: [], layers: [],
      tool_plan: null,
      toolpaths: { version: 1, operations: [{ side: "B" }] },
      workholding: null, gcode: [{ side: "B" }], flags: [], validation: null,
      stock_probe: PROBE_CFG,
      flip_probe: FLIP_CFG,
      flip_registration: { status: "ready", sheets: [flipSheet()] },
      flip_probe_programs: [{
        side: "B", file: "gcode/job-side-b-flip-probe-masso-mm.nc",
        post_id: "masso-mm", sha256: "ab".repeat(32), verified: true,
      }],
    } as unknown as Job;
    const packet = buildSetupSheet(job) as Obj;
    expect(validateSetupSheet(packet)).toEqual([]);
    expect(packet.flip_probe.status).toBe("posted");
    expect(packet.flip_probe.tolerance_mm).toBe(0.2);
    expect(packet.flip_probe.touches.map((t: Obj) => t.expected_dro_mm))
      .toEqual([-1, -1, -1]);
    expect(packet.flip_probe.recovery).toMatch(/re-seat|re-run/i);
    const off = buildSetupSheet({ ...job, flip_probe: undefined } as Job) as Obj;
    expect("flip_probe" in off).toBe(false);
  });
});

// ---------------------------------------------------------------- e2e
let kernel: Kernel;
const teardown = createKernelTeardown();
let home: string;
let twoSidedStep: string;
let root: string;

beforeAll(async () => {
  kernel = await createKernel();
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "flipprobe-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  const raw = kernel.raw;
  const box = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) =>
    raw.makeBoxFromCorners({ x: x1, y: y1, z: z1 }, { x: x2, y: y2, z: z2 });
  const bottomPlate = raw.getSubShapes(
    raw.cut(box(-40, -30, 0, 40, 30, 12), box(-20, -15, -1, 10, 15, 4)),
    "solid",
  )[0]!;
  const second = box(60, -20, 0, 110, 20, 12);
  twoSidedStep = join(root, "two_sided.step");
  writeFileSync(twoSidedStep, raw.exportStep(raw.makeCompound([bottomPlate, second])));
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

async function runJob(name: string, cfg: Obj): Promise<{ out: string; job: Obj; ctx: CmdCtx }> {
  const cfgPath = join(root, `${name}-config.json`);
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const out = join(root, name, "job");
  const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
  await teardown.track(cmdPlan(ctx, { step: twoSidedStep, out, material: "220x120x12" }));
  await cmdGuides(ctx, { job_dir: out });
  await cmdToolpaths(ctx, { job_dir: out });
  await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
  const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
  return { out, job, ctx };
}

describe("flip probe e2e (two-sided plan -> guides -> toolpaths -> gcode)", () => {
  test(
    "side-B re-register program + packet, cutting byte-identical off, tamper/hostile refuse",
    async () => {
      const on = await runJob("e2e-on", { stock_probe: PROBE_CFG, flip_probe: FLIP_CFG });
      const off = await runJob("e2e-off", { stock_probe: false, flip_probe: false });

      // Job/snapshot record + flag only when opted in.
      expect(on.job.flip_probe).toEqual(FLIP_CFG);
      expect(on.job.config_snapshot.flip_probe).toEqual(FLIP_CFG);
      expect(on.job.flags.some((f: string) => f.startsWith("FLIP PROBE"))).toBe(true);
      expect(off.job.flip_probe).toBeUndefined();
      expect(off.job.flags.some((f: string) => f.startsWith("FLIP PROBE"))).toBe(false);
      expect(on.job.flip_registration.status).toBe("ready");

      // Side-A stock probe + side-B flip probe programs.
      const flipFile = join(on.out, "gcode", "job-side-b-flip-probe-masso-mm.nc");
      expect(existsSync(flipFile)).toBe(true);
      expect(existsSync(join(on.out, "gcode", "job-probe-masso-mm.nc"))).toBe(true);
      expect(existsSync(join(off.out, "gcode", "job-side-b-flip-probe-masso-mm.nc"))).toBe(false);
      expect(on.job.flip_probe_programs).toHaveLength(1);
      expect(on.job.flip_probe_programs[0]).toMatchObject({
        side: "B", file: "gcode/job-side-b-flip-probe-masso-mm.nc", verified: true,
      });
      expect(on.job.stock_probe_programs).toHaveLength(1);

      // Expected readings cross-checked against the flip frame:
      // fence line y=0, holes swap under x' = W - x.
      const sheet = on.job.flip_registration.sheets[0];
      const [h1, h2] = sheet.registration_holes;
      expect(sheet.sheet_mm[0] - h1.x_mm).toBeCloseTo(h2.x_mm, 3);
      expect(h1.y_mm).toBe(h2.y_mm);
      const plan = buildFlipProbeProgram(flipInput({
        flip: sheet, clamps: null,
      } as never));
      const flipText = readFileSync(flipFile, "utf-8");
      expect(verifyFlipProbeProgram(flipText, plan).ok).toBe(true);
      for (const t of plan.touches) {
        expect(t.expected_dro_mm).toBe(-1);
        expect(t.acceptable_dro_mm).toEqual([-1.2, -0.8]);
      }

      // Cutting programs byte-identical probe-off.
      for (const side of ["a", "b"]) {
        const cutOn = readFileSync(join(on.out, "gcode", `job-side-${side}-masso-mm.nc`), "utf-8");
        const cutOff = readFileSync(join(off.out, "gcode", `job-side-${side}-masso-mm.nc`), "utf-8");
        expect(cutOn).toBe(cutOff);
      }
      expect(JSON.stringify(on.job.layout)).toBe(JSON.stringify(off.job.layout));
      expect(JSON.stringify(on.job.toolpaths)).toBe(JSON.stringify(off.job.toolpaths));

      // Setup packet matches the program; off packet has no key.
      const packet = JSON.parse(readFileSync(
        join(on.out, "gcode", "job-side-b-masso-mm.setup.json"), "utf-8")) as Obj;
      expect(packet.flip_probe.status).toBe("posted");
      expect(packet.flip_probe.program.file)
        .toBe("gcode/job-side-b-flip-probe-masso-mm.nc");
      expect(packet.flip_probe.touches.map((t: Obj) => t.expected_dro_mm))
        .toEqual([-1, -1, -1]);
      const packetOff = JSON.parse(readFileSync(
        join(off.out, "gcode", "job-side-b-masso-mm.setup.json"), "utf-8")) as Obj;
      expect("flip_probe" in packetOff).toBe(false);

      // --verify re-checks the flip file; tamper refuses by name.
      const verifyBody = gcodeEnvelope(on.out, "masso-mm", true) as Obj;
      expect(verifyBody.ok).toBe(true);
      expect(verifyBody.flip_probe_programs[0].verified).toBe(true);
      writeFileSync(flipFile, flipText.replace("Y-1.000", "Y9.000"));
      const tampered = gcodeEnvelope(on.out, "masso-mm", true) as Obj;
      expect(tampered.ok).toBe(false);
      expect(tampered.error).toMatch(/flip_probe/);

      // Hostile tolerance refused by name at plan time.
      const hostileCfg = join(root, "hostile-config.json");
      writeFileSync(hostileCfg, JSON.stringify({
        stock_probe: PROBE_CFG, flip_probe: { tolerance_mm: 999 },
      }));
      await expect(cmdPlan(
        { json: true, configPath: hostileCfg, home, signal: null },
        { step: twoSidedStep, out: join(root, "e2e-hostile", "job"), material: "220x120x12" },
      )).rejects.toThrow(/flip_probe_tolerance/);

      // Flip probe without a configured stock probe refuses
      // before posting (no cutting file written by that post).
      const unconfCfg = join(root, "unconf-config.json");
      writeFileSync(unconfCfg, JSON.stringify({ flip_probe: FLIP_CFG }));
      const unconfOut = join(root, "e2e-unconf", "job");
      const unconfCtx: CmdCtx = { json: true, configPath: unconfCfg, home, signal: null };
      await teardown.track(cmdPlan(unconfCtx, {
        step: twoSidedStep, out: unconfOut, material: "220x120x12",
      }));
      await cmdGuides(unconfCtx, { job_dir: unconfOut });
      await cmdToolpaths(unconfCtx, { job_dir: unconfOut });
      await expect(cmdGcode(unconfCtx, { job_dir: unconfOut, post: "masso-mm" }))
        .rejects.toThrow(/flip_probe_probe_unconfigured/);
      expect(existsSync(join(unconfOut, "gcode", "job-side-b-masso-mm.nc"))).toBe(false);
    },
    600_000,
  );
});
