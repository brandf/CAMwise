// v428flipreg (F2b flip registration) — M1 repro + failing e2e.
//
// Verify-first on base 6b03b696 (probe, tmp-scratch): a
// two-part job whose P01 plate (80x60x12) carries an asymmetric
// bottom pocket (local footprint (-20,-15)..(10,15), depth 4)
// plans/guides/toolpaths/gcode cleanly, and F2a's census names
// the second-side work — but there is NO flip registration:
// registration_pins is null (the BRA-13 pin reservation only
// fires under config two_sided, and even then it is a bare
// reservation, not a datum), no dowel-hole pair, no fence
// datum, no mirrored side-B frame, no flip instruction in the
// guides report / DXF / setup packet beside the G-code. Worse,
// the census footprint stays in the part's LOCAL frame after
// layout() ((-20,-15)..(10,15)) while the part stock and the
// flag text move to sheet frame ((41.35,36.35)..(71.35,66.35))
// — a frame transform built on the census as stored would
// mirror the wrong coordinates.
//
// E2E LEG (mandatory, Brandon Dec 23): synthetic two-sided job
// through the real handlers classify/plan -> guides ->
// toolpaths -> gcode; registration holes + fence datum + flip
// instruction present in job.json, report.md, the DXF guide
// layer, and the setup packet beside the .nc; the frame
// transform maps the bottom pocket centre to mirrored
// coordinates EXACTLY; holes clear every part (kerf-expanded)
// and every placed clamp (the preferred bottom-row pair
// collides with the clamp guides place at (210, 6), so the
// pair must relocate with the reason named, never silently
// overlap). Hostile: layout rects covering the sheet leave no
// clear symmetric pair — named refusal, no holes, do-not-flip
// instruction. Control: a one-sided two-part job emits no flip
// plan anywhere (byte-identical surface: no key, no section,
// no DXF layer, registration_pins null).
//
// Run: bun test lib/app/flip_registration.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "../pipeline/kernel_teardown.ts";
import { cmdGcode, cmdGuides, cmdPlan, cmdToolpaths } from "./commands.ts";
import { buildSetupSheet } from "./setup_sheet.ts";
import type { Job } from "../model/job.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");

type Obj = Record<string, any>;

let kernel: Kernel;
const teardown = createKernelTeardown();
let home: string;
let twoSidedStep: string;
let oneSidedStep: string;

beforeAll(async () => {
  kernel = await createKernel();
  mkdirSync(SCRATCH, { recursive: true });
  const root = mkdtempSync(join(SCRATCH, "flipreg-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  const raw = kernel.raw;
  const box = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) =>
    raw.makeBoxFromCorners({ x: x1, y: y1, z: z1 }, { x: x2, y: y2, z: z2 });
  // P01: 80x60x12 plate, asymmetric bottom pocket
  // (-20,-15)..(10,15) depth 4 (centre (-5,0) local).
  const bottomPlate = raw.getSubShapes(
    raw.cut(box(-40, -30, 0, 40, 30, 12), box(-20, -15, -1, 10, 15, 4)),
    "solid",
  )[0]!;
  const plainPlate = box(-40, -30, 0, 40, 30, 12);
  const second = box(60, -20, 0, 110, 20, 12);
  twoSidedStep = join(root, "two_sided.step");
  writeFileSync(twoSidedStep, raw.exportStep(raw.makeCompound([bottomPlate, second])));
  oneSidedStep = join(root, "one_sided.step");
  writeFileSync(oneSidedStep, raw.exportStep(raw.makeCompound([plainPlate, second])));
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

function ctx() {
  return { json: true, configPath: null, home, signal: null };
}

async function runJob(step: string, name: string): Promise<string> {
  const out = join(mkdtempSync(join(SCRATCH, `flipreg-${name}-`)), "job");
  await teardown.track(cmdPlan(ctx(), { step, out, material: "220x120x12" }));
  await cmdGuides(ctx(), { job_dir: out });
  await cmdToolpaths(ctx(), { job_dir: out });
  await cmdGcode(ctx(), { job_dir: out, post: "masso-mm" });
  return out;
}

function readJob(dir: string): Obj {
  return JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
}

describe("v428flipreg flip registration (F2b)", () => {
  test("e2e two-sided: holes+fence+flip instruction, frame transform exact", async () => {
    const dir = await runJob(twoSidedStep, "two");
    const job = readJob(dir);

    // Census in sheet frame after layout (stock/flags already are).
    const p01 = job.parts.find((p: Obj) => p.name === "P01_P01");
    expect(p01.bottom_features).toEqual([
      {
        type: "pocket",
        side: "bottom",
        footprint_mm: [41.35, 36.35, 71.35, 66.35],
        depth_mm: 4,
        floor_z_mm: 4,
        area_mm2: 900,
      },
    ]);
    // Layout pin re-pinned decomposed (v428basepinadjudicate):
    // shelf layout was [21.35, 119.05] (gap pairGap 17.70);
    // nesting default NEc + motion adjudication NEd choose
    // true_shape here (area -6.23%, Plan A -1.72%, combined
    // 0.922), P02 rotates 90 deg (40x50) and polygon
    // separation carries the NEb sampled-arc guard
    // NEST_GUARD_MM 0.01: gap 17.71, x = 21.35+80+17.71.
    expect(job.nesting?.chosen).toBe("true_shape");
    expect(job.layout[1].rotate_z_deg).toBe(90);
    expect(job.layout.map((l: Obj) => [l.x_mm, l.y_mm])).toEqual([
      [21.35, 21.35],
      [119.06, 21.35],
    ]);

    // The registration plan rides the job.
    const flip = job.flip_registration;
    expect(flip).toBeDefined();
    expect(flip.status).toBe("ready");
    expect(flip.sheets).toHaveLength(1);
    const sheet = flip.sheets[0];
    expect(sheet.sheet_mm).toEqual([220, 120]);
    expect(sheet.fence_datum.edge).toBe("bottom");
    expect(sheet.fence_datum.line).toContain("y = 0");
    expect(sheet.frame.formula).toContain("220");
    const holes = sheet.registration_holes;
    expect(holes).toHaveLength(2);
    for (const h of holes) expect(h.diameter_mm).toBe(6);
    // Mirror-symmetric pair about the flip centreline: after the
    // flip the holes swap onto the same dowel pins.
    const [h1, h2] = holes;
    if (sheet.frame.axis === "vertical") {
      expect(h1.x_mm + h2.x_mm).toBe(220);
      expect(h1.y_mm).toBe(h2.y_mm);
    } else {
      expect(h1.y_mm + h2.y_mm).toBe(120);
      expect(h1.x_mm).toBe(h2.x_mm);
    }
    expect(sheet.hole_separation_mm).toBeGreaterThan(0.35 * Math.hypot(220, 120));
    // The preferred bottom-row pair collides with the clamp at
    // (210, 6): relocated, with the collider named.
    expect(sheet.relocated).toBe(true);
    expect(sheet.relocation_reason).toContain("clamp");
    expect(sheet.clamp_collision_checked).toBe(true);
    // Holes clear every part rect (kerf + pin radius + clearance)
    // and every placed clamp footprint (pin radius + 2).
    for (const h of holes) {
      for (const l of job.layout) {
        const exp = (l.profile_tool_dia_mm ?? 0) + 3 + 3;
        const inside =
          l.x_mm - exp < h.x_mm && h.x_mm < l.x_mm + l.w_mm + exp &&
          l.y_mm - exp < h.y_mm && h.y_mm < l.y_mm + l.d_mm + exp;
        expect(inside).toBe(false);
      }
      for (const c of job.workholding.clamps) {
        const [w, d] = c.footprint_mm;
        const inside =
          c.x_mm - w / 2 - 5 < h.x_mm && h.x_mm < c.x_mm + w / 2 + 5 &&
          c.y_mm - d / 2 - 5 < h.y_mm && h.y_mm < c.y_mm + d / 2 + 5;
        expect(inside).toBe(false);
      }
    }
    // registration_pins is the same pair (the layout datum).
    expect(job.registration_pins.map((p: Obj) => [p.x, p.y, p.diameter_mm])).toEqual(
      holes.map((h: Obj) => [h.x_mm, h.y_mm, h.diameter_mm]),
    );

    // Frame transform exact: pocket centre (56.35, 51.35) mirrors.
    expect(sheet.bottom_features).toHaveLength(1);
    const feat = sheet.bottom_features[0];
    expect(feat.part).toBe("P01_P01");
    expect(feat.side_a_centre_mm).toEqual([56.35, 51.35]);
    expect(feat.side_a_footprint_mm).toEqual([41.35, 36.35, 71.35, 66.35]);
    if (sheet.frame.axis === "vertical") {
      expect(feat.side_b_centre_mm).toEqual([220 - 56.35, 51.35]);
      expect(feat.side_b_footprint_mm).toEqual([220 - 71.35, 36.35, 220 - 41.35, 66.35]);
    } else {
      expect(feat.side_b_centre_mm).toEqual([56.35, 120 - 51.35]);
      expect(feat.side_b_footprint_mm).toEqual([41.35, 120 - 66.35, 71.35, 120 - 36.35]);
    }
    expect(sheet.flip_instruction).toContain("flip");
    expect(sheet.flip_instruction).toContain("fence");
    expect(sheet.flip_instruction).toContain(String(h1.x_mm));

    // Guides report + DXF guide layer carry holes + instruction.
    const report = readFileSync(join(dir, "report.md"), "utf-8");
    expect(report).toContain("Flip registration");
    expect(report).toContain(sheet.flip_instruction);
    // The plan-time pins line is refreshed to the final pair —
    // the report never names the stale layout-time datum.
    expect(report).toContain("Registration pins (two-sided flip, mirror about the flip axis): (7.5, 17.5) D6, (212.5, 17.5) D6");
    expect(report).not.toContain("(7.5, 7.5) D6");
    const dxf = readFileSync(join(dir, "two_sided.dxf"), "utf-8");
    expect(dxf).toContain("GUIDE_FLIP_REG");
    expect(dxf).toContain("CIRCLE");

    // Setup packet beside the G-code carries the same plan.
    // F2c (v428sidebtoolpaths): a two-sided job posts one
    // G-code file + packet per setup.
    const packet = JSON.parse(
      readFileSync(join(dir, "gcode", "job-side-a-masso-mm.setup.json"), "utf-8"),
    ) as Obj;
    expect(packet.flip_registration).toEqual(flip);
    const md = readFileSync(join(dir, "gcode", "job-side-a-masso-mm.setup.md"), "utf-8");
    expect(md).toContain("Flip registration");
    expect(md).toContain(sheet.flip_instruction);
    expect(existsSync(join(dir, "gcode", "job-side-a-masso-mm.nc"))).toBe(true);
    expect(existsSync(join(dir, "gcode", "job-side-b-masso-mm.nc"))).toBe(true);
  }, 120_000);

  test("hostile: no clear symmetric pair -> named refusal, no holes", async () => {
    const out = join(mkdtempSync(join(SCRATCH, "flipreg-hostile-")), "job");
    await teardown.track(cmdPlan(ctx(), { step: twoSidedStep, out, material: "220x120x12" }));
    // Cover the sheet with the layout rects: every candidate
    // hole pair collides with a part.
    const job = readJob(out);
    job.layout = job.layout.map((l: Obj) => ({ ...l, x_mm: 10, y_mm: 10, w_mm: 200, d_mm: 100 }));
    const blob = JSON.stringify(job);
    writeFileSync(join(out, "job.json"), blob);
    writeFileSync(join(out, "manifest.json"), blob);
    await cmdGuides(ctx(), { job_dir: out });
    const after = readJob(out);
    const flip = after.flip_registration;
    expect(flip).toBeDefined();
    expect(flip.status).toBe("refused");
    const sheet = flip.sheets[0];
    expect(sheet.registration_holes).toEqual([]);
    expect(sheet.reason).toContain("collid");
    expect(sheet.flip_instruction).toContain("DO NOT FLIP");
    expect(after.flags.join("\n")).toContain("FLIP REGISTRATION REFUSED");
    const report = readFileSync(join(out, "report.md"), "utf-8");
    expect(report).toContain("Flip registration");
    expect(report).toContain("DO NOT FLIP");
    // The setup packet derives the same refusal from job state.
    const packet = buildSetupSheet(after as unknown as Job) as unknown as Obj;
    expect(packet.flip_registration.status).toBe("refused");
  }, 120_000);

  test("one-sided control: no flip plan anywhere", async () => {
    const dir = await runJob(oneSidedStep, "one");
    const job = readJob(dir);
    expect("flip_registration" in job).toBe(false);
    expect(job.registration_pins).toBeNull();
    expect(job.parts.every((p: Obj) => !("bottom_features" in p))).toBe(true);
    const report = readFileSync(join(dir, "report.md"), "utf-8");
    expect(report).not.toContain("Flip registration");
    const dxf = readFileSync(join(dir, "one_sided.dxf"), "utf-8");
    expect(dxf).not.toContain("GUIDE_FLIP_REG");
    const packet = JSON.parse(
      readFileSync(join(dir, "gcode", "job-masso-mm.setup.json"), "utf-8"),
    ) as Obj;
    expect("flip_registration" in packet).toBe(false);
    const md = readFileSync(join(dir, "gcode", "job-masso-mm.setup.md"), "utf-8");
    expect(md).not.toContain("Flip registration");
  }, 120_000);
});
