// P06 slot-interior residue triage (windowweb §4 item 2,
// v424p06residue): the minimal case.
//
// The eight_parts fresh kerf/voids pin (P06 extra 49.6 mm³) was
// filed as an open sim/generator triage: full-height stock in
// two bands at the 40x8 slot's ends, either the sim's sweep of
// ramped passes leaving stock the tool would remove, or the
// generator's stepdown leaving it. This test is the minimal
// case that adjudicates it: one 40x8 through-cut slot in an
// outer profile, EM6.35, stepdown 3, depth 8, tabs 3x5x1 (the
// real P06 plan shape).
//
// Measured decomposition (battery_v424p06residue_2026-12-08.log
// §0; analytic disc-swept ground truth == sim floor):
//   - tab floor at 1.0 mm: ~81.5 mm³ — columns covered only by
//     lifted tab-span centres. Tab material by design; the
//     validator's isTab rule drops it from extra.
//   - corner wedges at full 8.0 mm: ~69.7 mm³ — the four sharp
//     90° corners a round disc (r 3.175) tangent to both walls
//     cannot reach (geometric 4 x (r² - πr²/4) x 8 = 69.2).
//   - nothing else: no ramp/stepdown floor (the tabbed
//     traversal sweeps flat at zBot outside tab coverage).
// The validator counts 52.605 mm³: the wedge interior beyond
// the 2-column nearEdge excuse, plus the wedge above the tab
// band inside tabAt (3.480 mm³ of full-height wedge there;
// only its bottom 1 mm is tab material — v426excuseasym
// band-bounded the tab excuse, was 49.56 under the blanket
// isTab drop), tab floor dropped. Neither
// side is defective; the residue is unreachable material
// (closure = smaller-tool corner cleanup or a design fillet,
// not a sim/generator fix). This test pins that decomposition
// so a future change to any of the three mechanisms (tab lift,
// corner reach, validator excuse) moves a named number.
//
// Run: bun test lib/execution/slot_corner_wedge.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { prepareSim, simulateAll, simulateAllIntervals, heightAt } from "./sim.ts";
import { loadJobGeometry } from "./geometry.ts";
import { buildStockOverlay, validateStock } from "./sim_validate.ts";

const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

describe("P06 slot residue: tab floor + corner wedges, counted extra is wedge interior", () => {
  test("40x8 slot, EM6.35, tabs 3x5x1: extra 52.6, tab floor dropped, no ramp floor", () => {
    const dir = mkdtempSync(join(tmpdir(), "p06-slot-"));
    DIRS.push(dir);
    const outer: [number, number][] = [[-20, -20], [60, -20], [60, 28], [-20, 28], [-20, -20]];
    const slot: [number, number][] = [[0, 0], [40, 0], [40, 8], [0, 8], [0, 0]];
    writeFileSync(join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("PROFILE", outer)}${lwpolyline("THROUGH_CUT", slot)}  0\nENDSEC\n  0\nEOF\n`);
    const job: Record<string, unknown> = {
      job_version: 3, job_id: "p06-slot", config_snapshot: {}, z_top: 8.0,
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
          { operation: "profile", kind: "rough", layer: "PROFILE", tool_id: "EM6.35", allowance_mm: 0,
            tabs: { count: 4, length_mm: 5.0, thickness_mm: 1.0 } },
          { operation: "profile", kind: "rough", layer: "THROUGH_CUT", tool_id: "EM6.35", allowance_mm: 0,
            tabs: { count: 3, length_mm: 5.0, thickness_mm: 1.0 } },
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
    const p06 = v.parts.find((p) => p.part === "P06")!;
    // The pin, reproduced on the minimal case to the digit
    // (52.605 since v426excuseasym band-bounded the tab
    // excuse; 49.56 under the blanket isTab drop).
    expect(p06.oopsie_volume_mm3).toBeCloseTo(0, 6);
    expect(p06.released).toBe(true);
    expect(p06.extra_kerf_void_mm3).toBeCloseTo(52.6, 0);

    // Decomposition of the slot-interior residue by sim floor
    // height and tab-zone membership.
    const { nx, ny, pitchMm, x0, y0 } = overlay;
    let tabFloorVol = 0, wedgeVol = 0, otherVol = 0, tabFloorOutsideZone = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) * pitchMm, y = y0 + (j + 0.5) * pitchMm;
      if (x < 0 || x > 40 || y < 0 || y > 8) continue;
      const len = heightAt(prep.grid, x, y);
      if (len <= 0.01) continue;
      const col = j * nx + i;
      const vol = len * pitchMm * pitchMm;
      if (Math.abs(len - 1.0) <= 0.01) {
        tabFloorVol += vol;
        if (!overlay.tabAt[col]) tabFloorOutsideZone += vol;
      } else if (len > 7.9) {
        wedgeVol += vol;
      } else {
        otherVol += vol;
      }
    }
    // Tab floor: ~81.5 mm³, every column inside a tab zone
    // (so the validator drops all of it from extra).
    expect(tabFloorVol).toBeCloseTo(81.5, 0);
    expect(tabFloorOutsideZone).toBeCloseTo(0, 6);
    // Corner wedges: ~69.7 mm³ full-height (geometric 69.2).
    expect(wedgeVol).toBeCloseTo(69.7, 0);
    // No ramp/stepdown floor anywhere in the slot.
    expect(otherVol).toBeCloseTo(0, 6);
    console.log(
      `p06 slot minimal: extra ${p06.extra_kerf_void_mm3} tabFloor ${tabFloorVol.toFixed(2)} ` +
      `wedge ${wedgeVol.toFixed(2)} other ${otherVol.toFixed(2)} pitch ${pitchMm}`,
    );
  }, 300_000);
});
