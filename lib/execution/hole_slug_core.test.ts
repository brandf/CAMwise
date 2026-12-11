// Kookabus P02 hole-extra decomposition (p06residue §4
// residual 2, v426p02decomp): the minimal case.
//
// Windowweb surfaced +47.45 mm³ of P02 through-cut-loop
// interior extra; p06residue filed it as "corner wedges +
// tab floor dropped, same as P06 — inference, not
// measurement". Measured on a fresh home-config kookabus
// job (battery_v426p02decomp_2026-12-09.log §0): P02 hole
// residue 40.97 mm³ = full-height 37.72 (counted 28.44,
// tab-dropped 5.35, nearEdge-excused 3.93) + tab floor
// 3.25 (all dropped) + ramp/other 0.00. Counted 28.44 is
// the validator's whole P02 extra_kerf_void (28.441).
//
// Adjudication: NOT corner wedges — EM0.50 (r 0.25) wedge
// per sharp corner is (r²−πr²/4)×11.9 = 0.16 mm³, two
// orders below the 37.72 full-height residue. Loop 1
// (~4.0×4.8 mm) is wider than the tool: the contour-only
// pass clears a 0.5 mm band inside the walls and the slug
// core beyond disc reach stands full-height, held by the
// tabs — the eight_parts P01 window-slug mechanism
// (windowweb §4 item 1: generator hole-clearing or a
// separated-slug carve-out), not the P06 wedge mechanism.
// Since v426excuseasym the tab excuse is band-bounded, so
// slug stock above the tab band inside tabAt counts too:
// minimal-case counted extra 131.9 -> 137.413 (the
// above-band share of the tabAt slug columns).
//
// Qualification (Dec 10, 2026, v426censuscomponentrecords,
// censusrecords §4.1): the decomposition above is a
// census-era reading (Dec 9, pre-excuseasym counting).
// Counted 28.44 == whole P02 extra_kerf_void (28.441)
// held then; current whole-P02 extra is 33.346
// (+4.905 excuseasym band-bounded tab excuse,
// censusdiv fresh-measured, pinned in
// census_divergence.test.ts). The mechanism verdict
// (slug core, not wedges) and the minimal-case pins
// below are unchanged; only the whole-part counted
// figure moved. Do not cite 28.441 as current.
// This test pins that decomposition minimally: one
// 4.05×4.79 through-cut hole (loop 1's bbox), EM0.50,
// depth 11.9, tabs 2×5×1 (the real P02 plan shape), so a
// future hole-clearing pass or slug carve-out moves a
// named number instead of silently changing the verdict.
//
// Run: bun test lib/execution/hole_slug_core.test.ts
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

describe("P02 hole extra: slug core + tab floor, counted extra is slug interior", () => {
  test("4.05x4.79 hole, EM0.50, tabs 2x5x1: full-height slug counted, tab floor dropped, no ramp", () => {
    const dir = mkdtempSync(join(tmpdir(), "p02-hole-"));
    DIRS.push(dir);
    const outer: [number, number][] = [[-20, -20], [60, -20], [60, 28], [-20, 28], [-20, -20]];
    const hole: [number, number][] = [[18, 18], [22.05, 18], [22.05, 22.79], [18, 22.79], [18, 18]];
    writeFileSync(join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("PROFILE", outer)}${lwpolyline("THROUGH_CUT", hole)}  0\nENDSEC\n  0\nEOF\n`);
    const job: Record<string, unknown> = {
      job_version: 3, job_id: "p02-hole", config_snapshot: {}, z_top: 11.9,
      parts: [{ name: "P02", height_mm: 11.9, z_top: 11.9, top_z: 11.9 }],
      material: null, suggested_material: { x: 80, y: 48, thickness: 11.9 },
      layers: [
        { layer: "PROFILE", operation: "profile", part: "P02", start_depth: 0, cut_depth: 11.9,
          floor_z: 0, est: { depth_mm: 11.9, area_mm2: 3840, min_width_mm: 48, perimeter_mm: 256 } },
        { layer: "THROUGH_CUT", operation: "profile", part: "P02", start_depth: 0, cut_depth: 11.9,
          floor_z: 0, est: { depth_mm: 11.9, area_mm2: 19.4, min_width_mm: 4.05, perimeter_mm: 17.68 } },
      ],
      tool_plan: { chosen: "A", plans: [{ id: "A",
        tools: [{ id: "EM0.50", kind: "endmill", dia_mm: 0.5, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 0.2 }],
        layers: [
          { operation: "profile", kind: "rough", layer: "PROFILE", tool_id: "EM0.50", allowance_mm: 0,
            tabs: { count: 4, length_mm: 5.0, thickness_mm: 1.0 } },
          { operation: "profile", kind: "rough", layer: "THROUGH_CUT", tool_id: "EM0.50", allowance_mm: 0,
            tabs: { count: 2, length_mm: 5.0, thickness_mm: 1.0 } },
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
      loaded, new Map([["P02", 11.9]]),
      { nx: prep.pitch.nx, ny: prep.pitch.ny, pitchMm: prep.pitch.pitch_mm,
        x0: prep.stock.x_min, y0: prep.stock.y_min, topMm: prep.stock.top_mm },
      entries as never, new Map([["EM0.50", 0.25]]),
    );
    const v = validateStock(grid, overlay);
    const p02 = v.parts.find((p) => p.part === "P02")!;
    expect(p02.oopsie_volume_mm3).toBeCloseTo(0, 6);

    // Decomposition of the hole-interior residue by direct
    // grid index (never heightAt sampling).
    const { nx, ny, pitchMm, x0, y0 } = overlay;
    const tol = pitchMm + 0.05;
    const nearEdge = (col: number): boolean => {
      if (overlay.edgeAt[col]) return true;
      const i = col % nx, j = (col / nx) | 0;
      return (i > 0 && !!overlay.edgeAt[col - 1]) || (i + 1 < nx && !!overlay.edgeAt[col + 1]) ||
        (j > 0 && !!overlay.edgeAt[col - nx]) || (j + 1 < ny && !!overlay.edgeAt[col + nx]);
    };
    let slugVol = 0, slugCountedVol = 0, tabFloorVol = 0, otherVol = 0;
    for (let col = 0; col < nx * ny; col++) {
      if (overlay.holePartAt[col] !== 1) continue;
      let len = 0, lo = Infinity, hi = -Infinity;
      for (let s = 0; s < MAX_INTERVALS; s++) {
        const [a, b] = gridColumnInterval(grid, col, s);
        if (b > a) { len += b - a; lo = Math.min(lo, a); hi = Math.max(hi, b); }
      }
      if (len <= 0.001) continue;
      const vol = len * pitchMm * pitchMm;
      if (len >= 11.8) {
        slugVol += vol;
        // Counted: beyond nearEdge, and in a tab column only
        // the part above the 1.0 mm tab band (v426excuseasym).
        if (len >= tol && !nearEdge(col))
          slugCountedVol += overlay.tabAt[col] ? (len - 1.0) * pitchMm * pitchMm : vol;
      } else if (Math.abs(hi - 1.0) <= 0.05 && lo <= 0.05) {
        tabFloorVol += vol;
      } else {
        otherVol += vol;
      }
    }
    console.log(
      `p02 hole minimal: extra ${p02.extra_kerf_void_mm3} slug ${slugVol.toFixed(2)} ` +
      `slugCounted ${slugCountedVol.toFixed(2)} tabFloor ${tabFloorVol.toFixed(2)} ` +
      `other ${otherVol.toFixed(2)} pitch ${pitchMm} released ${p02.released}`,
    );
    // Pins measured on the base tree (see battery log §1);
    // counted extra re-pinned 131.9 -> 137.4 in
    // v426excuseasym (above-band slug in tabAt now counts).
    expect(slugVol).toBeCloseTo(138.6, 0);
    expect(slugCountedVol).toBeCloseTo(137.4, 0);
    expect(tabFloorVol).toBeCloseTo(5.1, 0);
    expect(otherVol).toBeCloseTo(0, 6);
    expect(p02.extra_kerf_void_mm3).toBeCloseTo(137.4, 0);
  }, 300_000);
});
