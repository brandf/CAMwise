// v428stockprobe PRa — stock-zero probe cycle post (M1 repro).
//
// Verify-first census on base v4 4855af99: no probe cycle exists.
// grep G38/G31/G10 over lib/ (non-test) hits exactly one line —
// gcode_parse.ts documenting probing (G38.x) as NOT covered /
// refused. The Masso post (posts/masso.ts) emits G54 + M5/M30 and
// a header telling the operator to zero X/Y at the sheet corner
// and Z on the stock top by hand; setup_sheet zeroing says the
// same in words. stock_probe appears nowhere in lib/ or the
// example configs. A mis-zero scraps the cut; nothing generated
// helps the operator zero repeatably.
//
// Masso syntax sourcing (no fabricated semantics): MASSO docs
// (docs.masso.com.au measure-touch-probe) give G38.2 Z-175 F100 —
// "Z is the maximum downward travel and F the probing feed rate.
// The axis descends until contact, then stops"; masso.com.au
// tool-height calibration gives G38.2 Z-50 F150 then M0 (feed
// hold) then G0 G53 Z0 then M30. G10 "set work offset values" is
// in the supported-code list, but the L20.1 write-the-Working-DRO
// form is reported buggy on MASSO v5.13 (forums.masso.com.au
// "Set Work Offset Values broken for extended WCS") — so the
// offset-update method is an explicit config choice
// (g10_l20_1 labelled UNPROVEN in the program, or operator_dro
// M0 prompts), never a silent default, and no live-machine claim
// is made anywhere.
//
// M2 contract pinned here:
// - Opt-in config stock_probe: false | {kind, axes, corner,
//   z_zero, work_offset:"G54", offset_update, feed_mm_min,
//   approach_mm, search_mm, retract_mm, safe_z_mm,
//   touch_inset_mm + edge_touch_below_top_mm + stylus_radius_mm
//   (x/y axes), plate_thickness_mm + z_touch_mm (z axis)}.
//   Config file wins home preferences, explicit false = off;
//   absent/false = byte-identical G-code/setup packet/job, no
//   record/flag. No silent defaults for probe dimensions:
//   missing/hostile values refuse by name (stock_probe_*).
// - Separate probe program beside each cutting .nc
//   (gcode/<job>-probe-<post>.nc, per sheet on multi-sheet):
//   M5 spindle-off interlock first, no M3 anywhere, safe
//   retract/approach, G38.2 touches at the configured feed,
//   M0 confirm gate after every touch (missed probe = abort,
//   do not cycle-start), work-offset update only after that
//   gate (per axis, at the trip position, compensated:
//   stylus radius on x/y, plate thickness on z), final safe
//   retract + operator prompt + M30. Recovery (record old G54
//   first; restore or re-run whole cycle) in program + packet.
// - Refused by name before posting: z_zero frame mismatch,
//   touch point outside stock, clamp collision (where clamp
//   geometry is known), stock unplanned, stock-top mismatch,
//   non-Masso post, two-sided job. Probe-off outputs unchanged.
// - Setup packet stock_probe section names probe points,
//   expected stock corner/top, compensation, recovery, and
//   matches the posted program; absent when probe is off.
// - Parser/verifier: parseGcode gains a probeProgram mode
//   (G38.2/G10 L20.1 records); the cutting parser still refuses
//   G38/G10. verifyStockProbeProgram cross-checks touch
//   coordinates/compensation/offset math against stock +
//   z_zero top AND bottom frames.
//
// E2E LEG (Brandon Dec 23): bench eight_parts STEP planned
// (600x140x30 material; 330x280 unconstrained
// hits the pre-existing pack-90 cross-check bug the grain slice named) + toolpathed + posted with probe
// configured -> probe program parses/verifies, packet matches,
// cutting .nc byte-identical to the probe-off run; hostile
// config refused by name at plan; --verify re-checks the probe
// file (tamper = named mismatch).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/stock_probe.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  resolveConfig, validatePreferences,
} from "../model/config-validate.ts";
import {
  buildStockProbeProgram, verifyStockProbeProgram,
  StockProbeError, type StockProbeInput,
} from "../execution/stock_probe.ts";
import { parseGcode } from "../execution/gcode_parse.ts";
import { cmdPlan, cmdToolpaths, cmdGcode, type CmdCtx } from "./commands.ts";
import { gcodeEnvelope } from "../execution/gcode.ts";
import { buildSetupSheet, validateSetupSheet } from "./setup_sheet.ts";
import type { Job } from "../model/job.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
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

function probeInput(overrides: Partial<StockProbeInput> = {}): StockProbeInput {
  return {
    jobId: "eight_parts",
    sheetIndex: null,
    postId: "masso-mm",
    config: structuredClone(PROBE_CFG),
    stock: { x_mm: 330, y_mm: 280, thickness_mm: 30, source: "material" },
    stockTopMm: 30,
    zZero: "top",
    clamps: [],
    ...overrides,
  } as StockProbeInput;
}

describe("stock_probe config (opt-in, no silent defaults)", () => {
  test("valid object validates; false validates; absent resolves to no key", () => {
    const ok = validatePreferences({ stock_probe: PROBE_CFG }, "test") as Obj;
    expect(ok.stock_probe).toEqual(PROBE_CFG);
    expect((validatePreferences({ stock_probe: false }, "test") as Obj).stock_probe).toBe(false);
    const resolved = resolveConfig({ configFile: { stock_probe: PROBE_CFG } as never });
    expect((resolved as Obj).stock_probe).toEqual(PROBE_CFG);
    expect("stock_probe" in resolveConfig({})).toBe(false);
    expect("stock_probe" in resolveConfig({
      configFile: { stock_probe: false } as never,
      preferences: { stock_probe: PROBE_CFG } as never,
    })).toBe(false);
    // Home preferences supply the shop's probe; file wins.
    const fromPrefs = resolveConfig({
      preferences: { stock_probe: PROBE_CFG } as never,
    });
    expect((fromPrefs as Obj).stock_probe).toEqual(PROBE_CFG);
  });

  test("hostile / unconfigured values refuse by name", () => {
    const bad: [Obj, RegExp][] = [
      [{ ...PROBE_CFG, plate_thickness_mm: undefined }, /stock_probe_plate_thickness/],
      [{ ...PROBE_CFG, stylus_radius_mm: -1 }, /stock_probe_stylus_radius/],
      [{ ...PROBE_CFG, feed_mm_min: 0 }, /stock_probe_feed/],
      [{ ...PROBE_CFG, axes: ["x", "x"] }, /stock_probe_axes/],
      [{ ...PROBE_CFG, axes: [] }, /stock_probe_axes/],
      [{ ...PROBE_CFG, corner: "middle" }, /stock_probe_corner/],
      [{ ...PROBE_CFG, work_offset: "G55" }, /stock_probe_work_offset/],
      [{ ...PROBE_CFG, offset_update: "magic" }, /stock_probe_offset_update/],
      [{ ...PROBE_CFG, kind: "touch_plate" }, /stock_probe_plate_xy/],
      [{ ...PROBE_CFG, z_touch_mm: undefined }, /stock_probe_z_touch/],
      [{ ...PROBE_CFG, surprise: 1 }, /stock_probe/],
      [{ ...PROBE_CFG, search_mm: "2" }, /stock_probe_search/],
    ];
    for (const [cfg, re] of bad) {
      expect(() => validatePreferences({ stock_probe: cfg }, "test")).toThrow(re);
    }
    expect(() => validatePreferences({ stock_probe: true }, "test")).toThrow(/stock_probe/);
  });

  test("z-only touch plate needs no stylus radius; xy-only needs no plate", () => {
    const plate = {
      ...PROBE_CFG, kind: "touch_plate", axes: ["z"],
    } as Obj;
    delete plate.stylus_radius_mm;
    delete plate.touch_inset_mm;
    delete plate.edge_touch_below_top_mm;
    expect(() => validatePreferences({ stock_probe: plate }, "test")).not.toThrow();
    const xy = { ...PROBE_CFG, axes: ["x", "y"] } as Obj;
    delete xy.plate_thickness_mm;
    delete xy.z_touch_mm;
    expect(() => validatePreferences({ stock_probe: xy }, "test")).not.toThrow();
  });
});

describe("probe geometry + offset math (top and bottom frames)", () => {
  test("lower_left top frame: touches, compensation, DRO values", () => {
    const plan = buildStockProbeProgram(probeInput());
    const [x, y, z] = plan.touches;
    // X edge x=0, touch at y=inset 40, centre approach -(r+approach),
    // target edge+(search-r), trip centre -r, DRO -r; edge Z machine
    // displayZ(30-5, top) = -5.
    expect(x).toMatchObject({
      axis: "x", surface_mm: 0, dro_value_mm: -1, compensation_mm: 1,
      approach_centre_mm: [-6, 40], target_centre_mm: [1, 40],
      trip_centre_mm: [-1, 40], z_machine_mm: -5,
    });
    expect(y).toMatchObject({
      axis: "y", surface_mm: 0, dro_value_mm: -1,
      approach_centre_mm: [40, -6], target_centre_mm: [40, 1],
      trip_centre_mm: [40, -1], z_machine_mm: -5,
    });
    // Z top jobZ 30 + plate 2: approach machine 7, target 0,
    // trip/DRO = plate thickness in top frame.
    expect(z).toMatchObject({
      axis: "z", surface_mm: 30, dro_value_mm: 2, compensation_mm: 2,
      approach_centre_mm: [50, 50], trip_centre_mm: [50, 50],
      approach_z_machine_mm: 7, target_z_machine_mm: 0, z_machine_mm: 2,
    });
    expect(plan.safe_z_machine_mm).toBe(10);
  });

  test("bottom frame: XY identical, Z shifted by stock top", () => {
    const cfg = { ...PROBE_CFG, z_zero: "bottom" };
    const plan = buildStockProbeProgram(probeInput({
      config: cfg, zZero: "bottom",
    } as Partial<StockProbeInput>));
    const [x, , z] = plan.touches;
    expect(x!.z_machine_mm).toBe(25);
    expect(x!.dro_value_mm).toBe(-1);
    expect(z).toMatchObject({
      dro_value_mm: 32, approach_z_machine_mm: 37,
      target_z_machine_mm: 30, z_machine_mm: 32,
    });
    expect(plan.safe_z_machine_mm).toBe(40);
  });

  test("upper_right corner: edges at stock extents, signs flip", () => {
    const cfg = { ...PROBE_CFG, corner: "upper_right" };
    const plan = buildStockProbeProgram(probeInput({
      config: cfg,
    } as Partial<StockProbeInput>));
    const [x, y] = plan.touches;
    expect(x).toMatchObject({
      surface_mm: 330, dro_value_mm: 331,
      approach_centre_mm: [336, 240], target_centre_mm: [329, 240],
      trip_centre_mm: [331, 240],
    });
    expect(y).toMatchObject({
      surface_mm: 280, dro_value_mm: 281,
      approach_centre_mm: [290, 286], target_centre_mm: [290, 279],
      trip_centre_mm: [290, 281],
    });
  });
});

describe("probe program structure + verifier", () => {
  test("spindle-off interlock, M0 gate before every offset update, unproven label", () => {
    const plan = buildStockProbeProgram(probeInput());
    const text = plan.text;
    expect(text).toContain("UNPROVEN");
    expect(text).not.toMatch(/^M3(\s|$)/m);
    const lines = text.split("\n");
    const firstProbe = lines.findIndex((l) => l.startsWith("G38.2"));
    expect(lines.findIndex((l) => l === "M5")).toBeLessThan(firstProbe);
    expect(lines.filter((l) => l.startsWith("G38.2"))).toHaveLength(3);
    expect(text).toContain("G38.2 X1.000 F100.0");
    expect(text).toContain("G38.2 Y1.000 F100.0");
    expect(text).toContain("G38.2 Z0.000 F100.0");
    // Every G10 is immediately gated by an M0 confirm prompt.
    lines.forEach((l, i) => {
      if (l.startsWith("G10")) {
        expect(lines.slice(0, i).some((p) => p === "M0")).toBe(true);
        expect(lines[i - 1]).toMatch(/M0|confirm/i);
      }
    });
    expect(text).toContain("G10 L20.1 P1 X-1.000");
    expect(text).toContain("G10 L20.1 P1 Y-1.000");
    expect(text).toContain("G10 L20.1 P1 Z2.000");
    expect(text.trimEnd().endsWith("M30")).toBe(true);
    expect(text).toMatch(/record.*old G54|restore/i);
    // Parses through the extended verifier; cutting parser refuses.
    const parsed = parseGcode(text, {
      stockTopMm: 30, zZero: "top", probeProgram: true,
    } as never) as Obj;
    expect(parsed.probe_touches).toHaveLength(3);
    expect(parsed.offset_updates).toHaveLength(3);
    expect(() => parseGcode(text, { stockTopMm: 30, zZero: "top" })).toThrow(/G38|outside|no tool loaded/);
    expect(verifyStockProbeProgram(text, plan)).toEqual({ ok: true, problems: [] });
    // Tampered compensation is caught by name.
    const tampered = text.replace("G10 L20.1 P1 Z2.000", "G10 L20.1 P1 Z0.000");
    const verdict = verifyStockProbeProgram(tampered, plan);
    expect(verdict.ok).toBe(false);
    expect(verdict.problems.join(" ")).toMatch(/z.*offset|dro/i);
  });

  test("operator_dro mode: no G10, M0 prompts carry compensated DRO values", () => {
    const cfg = { ...PROBE_CFG, offset_update: "operator_dro" };
    const plan = buildStockProbeProgram(probeInput({
      config: cfg,
    } as Partial<StockProbeInput>));
    expect(plan.text).not.toMatch(/^G10/m);
    expect(plan.text).toMatch(/set.*DRO X.*-1/i);
    expect(plan.text).toMatch(/set.*DRO Z.*2/i);
    expect(verifyStockProbeProgram(plan.text, plan).ok).toBe(true);
  });

  test("masso-inch converts lengths and feed", () => {
    const plan = buildStockProbeProgram(probeInput({
      postId: "masso-inch",
    } as Partial<StockProbeInput>));
    expect(plan.text).toContain("G20");
    expect(plan.text).toContain("G38.2 X0.0394");
    expect(verifyStockProbeProgram(plan.text, plan).ok).toBe(true);
  });
});

describe("probe refusals by name (before posting)", () => {
  const refuses = (input: Partial<StockProbeInput>, code: string) => {
    try {
      buildStockProbeProgram(probeInput(input));
    } catch (e) {
      expect(e).toBeInstanceOf(StockProbeError);
      expect((e as StockProbeError).code).toBe(code);
      return;
    }
    throw new Error(`expected refusal ${code}`);
  };

  test("frame mismatch, outside stock, clamp collision, unplanned stock", () => {
    refuses({ zZero: "bottom" } as Partial<StockProbeInput>,
      "stock_probe_z_zero_mismatch");
    refuses({ config: { ...PROBE_CFG, touch_inset_mm: 999 } } as never,
      "stock_probe_touch_outside_stock");
    refuses({ config: { ...PROBE_CFG, touch_inset_mm: 0.5 } } as never,
      "stock_probe_touch_outside_stock");
    refuses({ config: { ...PROBE_CFG, z_touch_mm: [400, 50] } } as never,
      "stock_probe_touch_outside_stock");
    refuses({ config: { ...PROBE_CFG, edge_touch_below_top_mm: 30 } } as never,
      "stock_probe_edge_touch_below_bed");
    refuses({ stock: null } as never, "stock_probe_stock_unplanned");
    refuses({ stockTopMm: 12 } as never, "stock_probe_stock_top_mismatch");
    refuses({ postId: "grbl" } as never, "stock_probe_post_unsupported");
    refuses({
      clamps: [{
        clamp_id: "c1", x_mm: 50, y_mm: 50, footprint_mm: [20, 12],
      }],
    } as never, "stock_probe_clamp_collision");
    // Clamp on the X approach path (y=40 band, x near edge).
    refuses({
      clamps: [{
        clamp_id: "c2", x_mm: 0, y_mm: 40, footprint_mm: [20, 12],
      }],
    } as never, "stock_probe_clamp_collision");
    // Unknown clamp geometry is a named warning, not a refusal.
    const plan = buildStockProbeProgram(probeInput({ clamps: null } as never));
    expect(plan.warnings.join(" ")).toMatch(/clamp/i);
  });
});

describe("setup packet probe section", () => {
  test("packet names touches/compensation/recovery; absent probe-off", () => {
    const job = {
      job_id: "eight_parts", z_zero: "top",
      material: { x: 330, y: 280, thickness: 30 },
      suggested_material: null, parts: [], layout: [], layers: [],
      tool_plan: null, toolpaths: null, workholding: null,
      gcode: [], flags: [], validation: null,
      stock_probe: PROBE_CFG,
      stock_probe_programs: [{
        file: "gcode/eight_parts-probe-masso-mm.nc", post_id: "masso-mm",
        sha256: "ab".repeat(32), verified: true,
      }],
    } as unknown as Job;
    const packet = buildSetupSheet(job) as Obj;
    expect(validateSetupSheet(packet)).toEqual([]);
    expect(packet.stock_probe.status).toBe("posted");
    expect(packet.stock_probe.touches).toHaveLength(3);
    expect(packet.stock_probe.touches[2].dro_value_mm).toBe(2);
    expect(packet.stock_probe.recovery).toMatch(/restore|re-run/i);
    const off = buildSetupSheet({ ...job, stock_probe: undefined } as Job) as Obj;
    expect("stock_probe" in off).toBe(false);
  });
});

// ---------------------------------------------------------------- e2e
let root = "";
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("stock probe e2e (eight_parts plan -> toolpaths -> gcode)", () => {
  test(
    "probe program + packet match, cutting .nc byte-identical probe-off, hostile refused, verify catches tamper",
    async () => {
      mkdirSync(SCRATCH, { recursive: true });
      root = mkdtempSync(join(SCRATCH, "stockprobe-"));
      const step = join(REPO, "test", "eight_parts.step");
      expect(existsSync(step)).toBe(true);
      const run = async (name: string, cfg: Obj) => {
        const cfgPath = join(root, `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify(cfg));
        const home = join(root, "home");
        mkdirSync(home, { recursive: true });
        // Same basename both legs: job_id (in the G-code
        // header) must match for the byte-identical check.
        const out = join(root, name, "job");
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step, out, mode: "full", auto: true });
        await cmdToolpaths(ctx, { job_dir: out });
        const posted = await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
        const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
        return { out, job, posted, ctx };
      };
      const base = { material: "600x140x30" };
      const on = await run("e2e-on", { ...base, stock_probe: PROBE_CFG });
      const off = await run("e2e-off", { ...base, stock_probe: false });

      // Job/snapshot record + flag/report only when opted in.
      expect(on.job.stock_probe).toEqual(PROBE_CFG);
      expect(on.job.config_snapshot.stock_probe).toEqual(PROBE_CFG);
      expect(on.job.flags.some((f: string) => f.startsWith("STOCK PROBE"))).toBe(true);
      expect(readFileSync(join(on.out, "report.md"), "utf-8")).toMatch(/stock probe/i);
      expect(off.job.stock_probe).toBeUndefined();
      expect(off.job.flags.some((f: string) => f.startsWith("STOCK PROBE"))).toBe(false);

      // Separate probe program beside the cutting file.
      const probeFile = join(on.out, "gcode", `${on.job.job_id}-probe-masso-mm.nc`);
      expect(existsSync(probeFile)).toBe(true);
      expect(existsSync(join(off.out, "gcode", `${off.job.job_id}-probe-masso-mm.nc`))).toBe(false);
      const probeText = readFileSync(probeFile, "utf-8");
      const plan = buildStockProbeProgram(probeInput({
        clamps: null,
        stock: { x_mm: 600, y_mm: 140, thickness_mm: 30, source: "material" },
      } as never));
      expect(verifyStockProbeProgram(probeText, plan).ok).toBe(true);
      expect(on.job.stock_probe_programs).toHaveLength(1);
      expect(on.job.stock_probe_programs[0].file)
        .toBe(`gcode/${on.job.job_id}-probe-masso-mm.nc`);
      expect(on.job.stock_probe_programs[0].verified).toBe(true);

      // Cutting program + layout + toolpaths byte-identical off.
      const cutOn = readFileSync(join(on.out, "gcode", `${on.job.job_id}-masso-mm.nc`), "utf-8");
      const cutOff = readFileSync(join(off.out, "gcode", `${off.job.job_id}-masso-mm.nc`), "utf-8");
      expect(cutOn).toBe(cutOff);
      expect(JSON.stringify(on.job.layout)).toBe(JSON.stringify(off.job.layout));
      expect(JSON.stringify(on.job.toolpaths)).toBe(JSON.stringify(off.job.toolpaths));

      // Setup packet matches the program; probe-off packet has no key.
      const packet = JSON.parse(readFileSync(
        join(on.out, "gcode", `${on.job.job_id}-masso-mm.setup.json`), "utf-8")) as Obj;
      expect(packet.stock_probe.status).toBe("posted");
      expect(packet.stock_probe.program.file)
        .toBe(`gcode/${on.job.job_id}-probe-masso-mm.nc`);
      expect(packet.stock_probe.touches.map((t: Obj) => t.dro_value_mm))
        .toEqual([-1, -1, 2]);
      const packetOff = JSON.parse(readFileSync(
        join(off.out, "gcode", `${off.job.job_id}-masso-mm.setup.json`), "utf-8")) as Obj;
      expect("stock_probe" in packetOff).toBe(false);

      // --verify re-checks the probe file; tamper refuses by name.
      // Envelope-level verify (round-trip + probe): cmdGcode
      // --verify additionally needs the B17 sim gate, and sim
      // on this 30 mm stock fails holder_collision with the
      // default-unproven holder (pre-existing, not probe).
      const verifyBody = gcodeEnvelope(on.out, "masso-mm", true) as Obj;
      expect(verifyBody.ok).toBe(true);
      expect(verifyBody.stock_probe_programs[0].verified).toBe(true);
      writeFileSync(probeFile, probeText.replace("Z2.000", "Z9.000"));
      await expect(
        cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true }),
      ).rejects.toThrow(/stock_probe/);

      // Hostile config refused by name at plan time.
      const hostileCfg = join(root, "hostile-config.json");
      writeFileSync(hostileCfg, JSON.stringify({
        ...base,
        stock_probe: { ...PROBE_CFG, plate_thickness_mm: -2 },
      }));
      await expect(cmdPlan(
        { json: true, configPath: hostileCfg, home: join(root, "home"), signal: null },
        { step, out: join(root, "e2e-hostile"), mode: "full", auto: true },
      )).rejects.toThrow(/stock_probe_plate_thickness/);
    },
    600_000,
  );
});
