// Validator counted-extra excuse asymmetry, tabbed vs
// tab-less (tablesszbot §4.1, v426excuseasym): the minimal
// case is the p06 40x8 slot (slot_corner_wedge.test.ts).
//
// Measured decomposition (battery_v426excuseasym_2026-12-09.log
// §0, direct grid index, pitch 0.05): the corner-wedge volume
// is identical tabbed and tab-less (69.680 mm³, 3484 columns),
// and the two-column nearEdge excuse covers the same wedge
// columns either way (16.640 mm³). Tab-less counted wedge
// extra is therefore 53.040. Tabbed, the validator counted
// only 49.560: a further 3.480 mm³ of FULL-HEIGHT (8 mm)
// wedge sits inside the tabAt mask (full-run/dilated columns,
// zoneId 0 — none of it in a nominal tab zone) and the blanket
// isTab drop in validateStock discarded it whole. Only the
// bottom 1.0 mm of those columns is tab material; the 7 mm
// above the tab band is wedge extra exactly as it is
// tab-less. The asymmetry is an accounting artifact, not tab
// spans genuinely excusing stock: the tab excuse must be
// bounded to the tab band [zBot, zBot+thickness], so counted
// tabbed extra = 53.040 − 3.480/8 (the legitimate tab slice
// inside the wedge columns) = 52.605, while the 81.435 mm³
// tab floor at 1.0 mm stays dropped.
//
// Run: bun test lib/execution/tab_excuse_asym.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { prepareSim, simulateAllIntervals } from "./sim.ts";
import { gridColumnInterval, MAX_INTERVALS } from "./sim_grid.ts";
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

describe("tab excuse is band-bounded: full-height wedge in tabAt counts above the tab band", () => {
  test("40x8 slot, EM6.35, tabs 3x5x1: extra 52.6 (wedge above band), tab floor dropped", () => {
    const dir = mkdtempSync(join(tmpdir(), "tab-excuse-"));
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

    // Slot-interior decomposition by direct grid index.
    const { nx, ny, pitchMm, x0, y0 } = overlay;
    const nearEdge = (col: number): boolean => {
      if (overlay.edgeAt[col]) return true;
      const i = col % nx, j = (col / nx) | 0;
      return (i > 0 && !!overlay.edgeAt[col - 1]) || (i + 1 < nx && !!overlay.edgeAt[col + 1]) ||
        (j > 0 && !!overlay.edgeAt[col - nx]) || (j + 1 < ny && !!overlay.edgeAt[col + nx]);
    };
    let wedgeVol = 0, wedgeTabOnlyVol = 0, tabFloorVol = 0, otherVol = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) * pitchMm, y = y0 + (j + 0.5) * pitchMm;
      if (x < 0 || x > 40 || y < 0 || y > 8) continue;
      const col = j * nx + i;
      let len = 0;
      for (let s = 0; s < MAX_INTERVALS; s++) {
        const [lo, hi] = gridColumnInterval(grid, col, s);
        if (hi > lo) len += hi - lo;
      }
      if (len <= 0.01) continue;
      const vol = len * pitchMm * pitchMm;
      if (Math.abs(len - 1.0) <= 0.01) tabFloorVol += vol;
      else if (len > 7.9) {
        wedgeVol += vol;
        if (overlay.tabAt[col] && !nearEdge(col)) wedgeTabOnlyVol += vol;
      } else otherVol += vol;
    }
    console.log(
      `tab excuse asym: extra ${p06.extra_kerf_void_mm3} wedge ${wedgeVol.toFixed(3)} ` +
      `wedgeTabOnly ${wedgeTabOnlyVol.toFixed(3)} tabFloor ${tabFloorVol.toFixed(3)} ` +
      `other ${otherVol.toFixed(3)} pitch ${pitchMm}`,
    );
    expect(wedgeVol).toBeCloseTo(69.68, 1);
    // The asymmetry itself: 3.480 mm³ of full-height wedge
    // inside tabAt beyond the nearEdge excuse.
    expect(wedgeTabOnlyVol).toBeCloseTo(3.48, 1);
    expect(tabFloorVol).toBeCloseTo(81.44, 1);
    expect(otherVol).toBeCloseTo(0, 6);
    expect(p06.oopsie_volume_mm3).toBeCloseTo(0, 6);
    // Band-bounded excuse: tab-less counted wedge 53.040
    // minus the 1 mm tab slice of the tabAt wedge columns
    // (3.480/8 = 0.435). The blanket isTab drop counted
    // 49.560; no tab excuse at all would count the tab floor.
    expect(p06.extra_kerf_void_mm3).toBeCloseTo(52.605, 1);
  }, 300_000);
});
