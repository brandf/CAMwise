
// execution/sim_validate_eight_pin.test.ts — v428simvalidateeight:
// decomposition of the eight_parts fresh-plan sim_validate pin drift
// left as a named residual by v428sheetsimsep / v428fullpasspinsweep
// (P01 extra 2344.4 -> 2343.788, P06 kerf/void 52.6 -> 52.0).
//
// Measured on base v4 10d1ac9e (home config pinned inline, CPU
// oracle, prepass pitch 0.05 — same path as sim_validate.test.ts):
// the single-variable control true_shape_nesting:false (shelf)
// restores every pin EXACT (P01 2344.417, P06 52.605, P03/P08
// 26.52, P02 26.325, P04 24.863/attach 44.8), with adaptive
// clearing + chip-thinning + side-B defaults all still ON — so
// none of those slices moved these pins. The default nested
// layout (v428nestdefault adjudication, flag: yield 44.5% vs
// shelf 40.0%, required 509.0x72.7 vs 566.6x72.7) lands parts at
// x/y offsets off the shelf grid (P01 x 26.35 -> 191.77, P06
// 394.85 -> 269.48, P03 181.75 -> 104.06, P08 -> (269.48,64.06)),
// and the counted slug/wedge columns rasterize slightly
// differently at pitch 0.05: P01 slug extra -0.629, P06 slot
// wedge -0.605, P03 pocket wedge -0.20, P08 -0.15. Internal
// control: P02 lands on its shelf coordinates (26.35,26.35) in
// both layouts and its wedge is byte-identical (26.325); P04
// (rotated 90 nested) 24.863/44.8 exact; oopsies 0 everywhere,
// P05/P07 pass, verdicts/errors unchanged. Intended layout
// change, not a validator/generator regression; the slug-class
// residual (P01 stock_extra, P04 not-released, corner wedges)
// stays named red — no assertion weakened, Brandon's windowweb
// slug decision untouched.

import { describe, test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareSim } from "./sim.ts";
import { runPrepass } from "./sim_prepass.ts";
import { createSliceManager, createCpuSliceEngine, stepSlice } from "./sim_slices.ts";
import { loadJobGeometry } from "./geometry.ts";
import { validateStockJob } from "./sim_validate.ts";

const HOME_PREFS = {
  clamp_margin_mm: 20, inventory_mode: "advisory", material: null,
  min_tool_mm: 3.0, only: null,
  orientation_penalties: {
    flip: 25.0, hole_not_from_top: 0.5, no_plan: 60.0,
    pocket_not_from_top: 5.0, post_cnc_3d: 30.0,
    post_decision_needed: 5.0, post_drill_press: 3.0,
    post_hand_router: 3.0, post_router_table: 2.0,
  },
  orientation_tie_minutes: 0.5, pin_clearance_mm: 3,
  pin_diameter_mm: 6, tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
    max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
    spindle_rpm: 20000,
    standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
    standard_endmills_mm: [1.0, 0.8, 0.5],
    stepdown_mm: 3.0, stepover_pct: 40,
    tabs: { count: 4, enabled: true, length_mm: 5.0, thickness_mm: 1.0 },
    tool_change_seconds: 120,
  },
  two_sided: false, units: "mm",
  vcarve: {
    gadget_mode: "full", material_thickness_from_step: true,
    post_processor: "CHANGE_ME — e.g. GRBL (mm) / Mach3 / ShopBot",
    z_zero: "top",
  },
  web_min_mm: 5,
};
const HOME_MACHINE = {
  bed: { depth_mm: 1222.4, width_mm: 1222.4 }, controller: "masso",
  default_material: null, id: "onefinity-elite-foreman",
  name: "Onefinity Elite (Masso) Foreman",
  t_track: {
    placeholder: false, slot_width_mm: 8.0,
    slots: [
      { at_y_mm: 6.0, axis: "x", from_x_mm: 0.0, placeholder: false, to_x_mm: 1222.4 },
      { at_y_mm: 84.0, axis: "x", from_x_mm: 0.0, placeholder: false, to_x_mm: 1222.4 },
      { at_x_mm: 144.0, axis: "y", from_y_mm: 0.0, placeholder: false, to_y_mm: 1222.4 },
    ],
  },
  version: 1,
};
const HOME_TOOLS = {
  tools: [
    { dia_mm: 6.35, feeds: { feed_mm_s: 30.0, plunge_mm_s: 10.0, spindle_rpm: 20000 }, id: "EM6.35", kind: "endmill", native_label: "1/4in", notes: "1/4 in endmill." },
    { dia_mm: 3.175, id: "EM3.17", kind: "endmill", native_label: "1/8in", notes: "1/8 in endmill." },
    { dia_mm: 9.525, id: "EM9.53", kind: "endmill", native_label: "3/8in", notes: "3/8 in endmill." },
    { dia_mm: 0.5, id: "EM0.50", kind: "endmill", native_label: "0.50 mm", notes: "0.50 mm metric fine endmill." },
    { dia_mm: 2.25, id: "D2.25", kind: "drill", native_label: "2.25 mm", notes: "2.25 mm drill — the real container's magnet holes." },
  ],
  version: 1,
};
const HOME_CLAMPS = {
  clamps: [
    { count: 4, footprint_mm: [20, 12], id: "test-tt-clamp", keep_out_mm: 5, method: "t_track_clamp", notes: "SCRATCH TEST FIXTURE ONLY — not a real clamp measurement.", t_track: true, type: "top_down" },
  ],
  version: 1,
};

function freshEight(nesting: boolean | undefined) {
  const prefs = JSON.parse(JSON.stringify(HOME_PREFS)) as Record<string, unknown>;
  if (nesting !== undefined) prefs["true_shape_nesting"] = nesting;
  const home = mkdtempSync(join(tmpdir(), "v428simvalidateeight-home-"));
  const work = mkdtempSync(join(tmpdir(), "v428simvalidateeight-work-"));
  writeFileSync(join(home, "preferences.json"), JSON.stringify(prefs));
  writeFileSync(join(home, "machine.json"), JSON.stringify(HOME_MACHINE));
  writeFileSync(join(home, "tools.json"), JSON.stringify(HOME_TOOLS));
  writeFileSync(join(home, "clamps.json"), JSON.stringify(HOME_CLAMPS));
  const env = { ...process.env, MLDXF_HOME: home };
  const repo = join(import.meta.dir, "..", "..");
  const jobDir = join(work, "eight_parts_fresh");
  const runBun = (args: string[]) => {
    const res = Bun.spawnSync(["bun", "camwise.ts", ...args], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
    return { code: res.exitCode ?? 1, out: res.stdout.toString(), err: res.stderr.toString() };
  };
  expect(runBun(["plan", "test/eight_parts.step", "-o", jobDir, "--auto", "--config", join(home, "preferences.json")]).code).toBe(0);
  expect(runBun(["toolpaths", jobDir]).code).toBe(0);
  const job = JSON.parse(readFileSync(join(jobDir, "job.json"), "utf8")) as Record<string, unknown>;
  const loaded = loadJobGeometry(jobDir);
  const prep = prepareSim(loaded.job as never, loaded.bounds);
  const man = createSliceManager(prep, runPrepass(prep), createCpuSliceEngine(), { retainDeltaLog: false });
  while (stepSlice(man) !== null) {}
  const v = validateStockJob(jobDir, prep, man.grid, loaded)!;
  return { jobDir, job, runBun, v, byPart: new Map(v.parts.map((p) => [p.part, p])) };
}

describe("eight_parts sim_validate pin decomposition (v428simvalidateeight)", () => {
  test("e2e default nested: gcode verified, sim verdict decomposed; shelf control restores pins exact", () => {
    const nested = freshEight(undefined);
    // G-code verified leg: post round-trips with 0 mismatched columns.
    const g = nested.runBun(["gcode", nested.jobDir, "--post", "masso-mm"]);
    expect(g.code).toBe(0);
    expect(g.out).toContain("verified");
    expect(g.out).toContain("0 mismatched");
    const layout = nested.job["layout"] as { name: string; x_mm: number; y_mm: number }[];
    const at = (n: string) => layout.find((l) => l.name === n)!;
    expect(at("P01_P01").x_mm).toBeCloseTo(191.77, 2);
    expect(at("P06_P06").x_mm).toBeCloseTo(269.48, 2);
    expect(at("P02_P02").x_mm).toBeCloseTo(26.35, 2);
    expect((nested.job["flags"] as string[]).some((f) => f.includes("TRUE-SHAPE NESTING"))).toBe(true);
    // Decomposed nested numbers; slug/wedge residual stays red.
    expect(nested.v.verdict).toBe("fail");
    expect(nested.byPart.get("P01_P01")!.error).toBe("stock_extra");
    expect(nested.byPart.get("P01_P01")!.extra_volume_mm3).toBeCloseTo(2343.788, 2);
    expect(nested.byPart.get("P01_P01")!.released).toBe(true);
    expect(nested.byPart.get("P06_P06")!.error).toBe("stock_extra");
    expect(nested.byPart.get("P06_P06")!.extra_kerf_void_mm3).toBeCloseTo(52.0, 2);
    expect(nested.byPart.get("P03_P03")!.extra_kerf_void_mm3).toBeCloseTo(26.32, 2);
    expect(nested.byPart.get("P08_P08")!.extra_kerf_void_mm3).toBeCloseTo(26.37, 2);
    expect(nested.byPart.get("P02_P02")!.extra_kerf_void_mm3).toBeCloseTo(26.325, 2);
    expect(nested.byPart.get("P04_P04")!.error).toBe("stock_not_released");
    expect(nested.byPart.get("P04_P04")!.attachment_area_mm2).toBeCloseTo(44.8, 1);
    expect(nested.byPart.get("P05_P05")!.verdict).toBe("pass");
    expect(nested.byPart.get("P07_P07")!.verdict).toBe("pass");
    for (const p of nested.v.parts) expect(p.oopsie_volume_mm3).toBeCloseTo(0, 6);

    const shelf = freshEight(false);
    expect((shelf.job["flags"] as string[]).some((f) => f.includes("TRUE-SHAPE NESTING"))).toBe(false);
    // Shelf restores the pre-nestdefault pins exact — the control
    // that names nestdefault (not adaptive/chip/side-B, all still
    // default-on here) as the sole cause of the drift.
    expect(shelf.byPart.get("P01_P01")!.extra_volume_mm3).toBeCloseTo(2344.417, 2);
    expect(shelf.byPart.get("P06_P06")!.extra_kerf_void_mm3).toBeCloseTo(52.605, 2);
    expect(shelf.byPart.get("P03_P03")!.extra_kerf_void_mm3).toBeCloseTo(26.52, 2);
    expect(shelf.byPart.get("P08_P08")!.extra_kerf_void_mm3).toBeCloseTo(26.52, 2);
    expect(shelf.byPart.get("P02_P02")!.extra_kerf_void_mm3).toBeCloseTo(26.325, 2);
    console.log("eight nested vs shelf: " + nested.v.parts.map((p) => `${p.part} extra ${p.extra_volume_mm3.toFixed(3)}/${shelf.byPart.get(p.part)!.extra_volume_mm3.toFixed(3)}`).join(", "));
  }, 900_000);

  test("pin consistency: sim_validate.test.ts pins the decomposed nested values", () => {
    const src = readFileSync(join(import.meta.dir, "sim_validate.test.ts"), "utf8");
    expect(src).toContain("extra_volume_mm3).toBeCloseTo(2343.8, 0)");
    expect(src).toContain("extra_kerf_void_mm3).toBeCloseTo(52.0, 0)");
  });
});
