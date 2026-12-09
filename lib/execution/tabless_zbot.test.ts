// Tab-less profile zBot traverse (p06residue §4 residual 1,
// v426tablesszbot).
//
// A tab-less profile layer is reachable today: config
// toolplan.tabs.enabled=false makes tabsForLayer return null,
// so plan.tabs is null and the generator's useTabs is false.
// The flat zBot bottom traversal ran only with tabs; tab-less,
// the last level was the helical descent prevZ->zBot with no
// flat re-traversal, leaving a ramp floor along the whole
// contour (single-level through-cuts kept their entry ramp).
//
// Minimal case = the p06 slot job with tabs:null. Measured on
// base 193069b (battery_v426tablesszbot_2026-12-09.log §0,
// direct grid index): slot residue 262.27 mm³ = corner wedges
// 69.68 (the analytic disc-swept floor, unreachable) + ramp
// floor ~192.6; validator extra 237.60 vs the tabbed 49.56.
// With the flat traversal the tab-less residue collapses to
// the wedge-only floor (69.68, ramp/other 0); counted extra
// 53.04 — slightly above the tabbed 49.56 because the
// validator's nearEdge/tab excuse covers fewer wedge columns
// when no tab spans exist. Wedge volume itself is identical.
//
// Run: bun test lib/execution/tabless_zbot.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { prepareSim, simulateAll, simulateAllIntervals } from "./sim.ts";
import { loadJobGeometry } from "./geometry.ts";
import { buildStockOverlay, validateStock } from "./sim_validate.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426tablesszbot");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

describe("tab-less profile: bottom level traverses flat at zBot, no ramp floor", () => {
  test("40x8 slot, EM6.35, tabs null: extra 53.0 wedge-only, ramp 0", () => {
    const dir = mkdtempSync(join(SCRATCH, "job-"));
    DIRS.push(dir);
    const outer: [number, number][] = [[-20, -20], [60, -20], [60, 28], [-20, 28], [-20, -20]];
    const slot: [number, number][] = [[0, 0], [40, 0], [40, 8], [0, 8], [0, 0]];
    writeFileSync(join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("PROFILE", outer)}${lwpolyline("THROUGH_CUT", slot)}  0\nENDSEC\n  0\nEOF\n`);
    const job: Record<string, unknown> = {
      job_version: 3, job_id: "tabless-slot", config_snapshot: {}, z_top: 8.0,
      parts: [{ name: "P06", height_mm: 8, z_top: 8, top_z: 8 }],
      material: null, suggested_material: { x: 80, y: 48, thickness: 8 },
      layers: [
        { layer: "PROFILE", operation: "profile", part: "P06", start_depth: 0, cut_depth: 8.0,
          floor_z: 0, est: { depth_mm: 8.0, area_mm2: 3840, min_width_mm: 48, perimeter_mm: 256 } },
        { layer: "THROUGH_CUT", operation: "profile", part: "P06", start_depth: 0, cut_depth: 8.0,
          floor_z: 0, est: { depth_mm: 8.0, area_mm2: 320, min_width_mm: 8, perimeter_mm: 96 } },
      ],
      tool_plan: { chosen: "A", plans: [{ id: "A",
        tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
        layers: [
          { operation: "profile", kind: "rough", layer: "PROFILE", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
          { operation: "profile", kind: "rough", layer: "THROUGH_CUT", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
        ] }] },
      cut_order: ["drill", "pocket", "profile"],
    };
    writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
    const env = toolpathsEnvelope(dir) as unknown as {
      ok: boolean; error?: string;
      toolpaths?: { operations: Record<string, unknown>[] };
    };
    expect(env.ok).toBe(true);
    job["toolpaths"] = env.toolpaths;
    writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));

    const loaded = loadJobGeometry(dir);
    const prep = prepareSim(job, loaded.bounds);
    const { grid } = simulateAllIntervals(prep);
    simulateAll(prep);
    const entries = env.toolpaths!.operations.map((o) => ({
      layer: o["layer"] as string,
      operation: o["operation"] as string,
      tool_id: o["tool_id"] as string,
      tabs: (o["tabs"] as never) ?? null,
      skipped: [],
      z_bottom_mm: o["z_bottom_mm"] as number,
      moves: o["moves"] as never,
    }));
    const overlay = buildStockOverlay(
      loaded, new Map([["P06", 8]]),
      { nx: prep.pitch.nx, ny: prep.pitch.ny, pitchMm: prep.pitch.pitch_mm,
        x0: prep.stock.x_min, y0: prep.stock.y_min, topMm: prep.stock.top_mm },
      entries as never, new Map([["EM6.35", 3.175]]),
    );
    const v = validateStock(grid, overlay);
    const p = v.parts.find((q) => q.part === "P06")!;
    expect(p.oopsie_volume_mm3).toBeCloseTo(0, 6);
    expect(p.released).toBe(true);
    // Wedge-only counted extra (53.04 measured; tabbed 49.56 —
    // see header: excuse coverage differs, wedge identical).
    expect(p.extra_kerf_void_mm3).toBeCloseTo(53.0, 0);

    // Decomposition by direct grid index inside the slot.
    const g = prep.grid;
    let wedgeVol = 0, rampVol = 0;
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
      const x = g.x0 + (i + 0.5) * g.pitchMm, y = g.y0 + (j + 0.5) * g.pitchMm;
      if (x < 0 || x > 40 || y < 0 || y > 8) continue;
      const len = g.heights[j * g.nx + i];
      if (len <= 0.01) continue;
      const vol = len * g.pitchMm * g.pitchMm;
      if (len > 7.9) wedgeVol += vol;
      else rampVol += vol;
    }
    expect(wedgeVol).toBeCloseTo(69.7, 0);
    // No ramp floor anywhere in the slot.
    expect(rampVol).toBeCloseTo(0, 6);
    console.log(
      `tabless slot minimal: extra ${p.extra_kerf_void_mm3} wedge ${wedgeVol.toFixed(2)} ` +
      `ramp ${rampVol.toFixed(2)} pitch ${g.pitchMm}`,
    );
  }, 300_000);
});
