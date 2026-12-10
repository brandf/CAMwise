// nearEdge excuse ring: mm- vs column-denominated
// (wedgepin residual 2, v426nearedgemm). Measurement +
// recommendation only — the ring and every pin stand; the
// decision is Brandon/Quality's (record on the kerfAt doc
// in sim_validate.ts).
//
// Method (battery_v426nearedgemm_2026-12-10.log §0): fresh
// home-config jobs for the five corpus parts (census
// invocations), simulateAllIntervals with pitch forced to
// 0.05 and 0.1, buildStockOverlay with validateStockJob's
// inputs, then a probe-side replication of validateStock's
// classification + accumulation parameterized by ring k
// (excuse = Manhattan distance to edgeAt <= k; current
// k=1 at both pitches). Replication cross-checked exact
// against validateStock at k=1 on every job/pitch where
// validateStock ran (max diff 0.0000), and against the
// edgeAt-dilation transform on the slot minimal
// (W0.2@0.05 tabbed 39.405 both ways). Candidate width W
// is total ring extent from the boundary (records'
// convention: current = 2*pitch), k = round(W/pitch) - 1:
// W0.1 = k1@0.05/k0@0.1 (prepass-equivalent), W0.2 =
// k3@0.05/k1@0.1 (stock-equivalent), W0.15 = k2@0.05/
// k1@0.1 (minimax midpoint; no exact 0.15 ring exists on
// the 0.1 grid — it rounds to an effective 0.2).
//
// Findings (counted = extra_kerf_void_mm3, table below):
// - Pitch-invariance: corpus counted pitch delta
//   |@0.05 - @0.1| is 535.04 current (7316.97 vs 6781.94),
//   49.06 at W0.1 (7316.97 vs 7267.92), 47.97 at W0.2
//   (6829.91 vs 6781.94), 280.59 at W0.15. An mm ring
//   cuts the pitch delta ~11x but does not eliminate it:
//   residual is sim/overlay rasterization (eight P01 slug
//   2344.417 vs 2336.397 at every ring width — ring-
//   independent) plus whole-column ring quantization.
//   tol = pitch + 0.05 contributes ~nothing: tol fixed at
//   0.1 changed no counted value at pitch 0.1 on any job
//   (one noring bound moved 0.001).
// - Oopsie/above surfaces: 0 under every candidate on
//   every job/part at both pitches (sole exception
//   pre-existing: kookabus P02 oopsie 0.03 current@0.05,
//   excused at W0.15/W0.2). Narrowing the ring at coarse
//   pitch (W0.1 k=0) un-zeroes nothing — edgeAt itself
//   still excuses the grazing columns. The ring is
//   load-bearing only against removal: noring oopsie
//   totals 29.91 container@0.05, 837.45 eight@0.1,
//   687.49 kookabus@0.05 would false-fail clean parts.
// - Pin movement: W0.1 leaves every prepass-pitch (0.05)
//   production pin unchanged by construction and moves
//   stock-pitch counted up toward it (eight wedge
//   21.2 -> 28.08 vs pin 26.52; P06 41.69 -> 55.3 vs
//   52.605; kookabus P01 3551.70 -> 3921.37 vs 3959.11
//   @0.05). W0.2 leaves stock pins unchanged and moves
//   every prepass pin down (eight wedge 26.52 -> 19.88,
//   P06 52.605 -> 39.405, machined 481.89 -> 408.99).
//   W0.15 moves both paths' pins. Container and
//   real_container_auto counted 0 under every candidate
//   at both pitches; verdicts unchanged everywhere
//   (oopsie/above stay 0, counted stays >0 where it was).
// - Surfaces that moved since the census record, named
//   not adjudicated here: fresh machined extra reads
//   481.89@0.05 (census counted slug 92.82; the census
//   job itself re-reads 481.89 under current code —
//   validator/overlay moved, job/generator did not) and
//   kookabus P01 3551.70@0.1 (kerfextra-era 1491.099).
//   Census corpus counted 2789.07 is the census-rule
//   slug subset at mixed ring widths, not current
//   validator counted.
//
// Run: bun test lib/execution/near_edge_mm.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { prepareSim, simulateAllIntervals } from "./sim.ts";
import { loadJobGeometry } from "./geometry.ts";
import { buildStockOverlay, validateStock } from "./sim_validate.ts";

// Counted extra_kerf_void_mm3 per part: [current@0.05,
// current@0.1, W0.1@0.1, W0.15@0.05, W0.2@0.05]. W0.1@0.05
// == current@0.05 and W0.15/W0.2@0.1 == current@0.1 by
// construction (same k). Fresh home-config jobs, base
// 98bb04d. Container/real_container_auto: all zero.
const COUNTED: Record<string, [number, number, number, number, number]> = {
  "machined __single__": [481.89, 410.6, 483.47, 444.117, 408.992],
  "eight P01": [2344.417, 2336.397, 2336.397, 2344.417, 2344.417],
  "eight P02": [26.325, 19.55, 28.2, 21.95, 18.125],
  "eight P03": [26.52, 21.2, 28.08, 23.04, 19.88],
  "eight P04": [24.863, 18.45, 24.6, 21.6, 18.637],
  "eight P06": [52.605, 41.69, 55.3, 45.685, 39.405],
  "eight P08": [26.52, 21.2, 28.08, 23.04, 19.88],
  "kookabus P01": [3959.106, 3551.696, 3921.372, 3765.123, 3587.134],
  "kookabus P02": [35.771, 33.346, 34.564, 34.704, 34.585],
  "kookabus P03": [338.957, 327.81, 327.852, 338.852, 338.852],
};
// eight P05/P07, container P01/P02, real P01/P02: 0 in
// every column above (measured, both pitches).

describe("nearEdge mm-ring characterization (wedgepin residual 2)", () => {
  test("corpus counted pitch delta by candidate width", () => {
    const sum = (i: number) => Object.values(COUNTED).reduce((a, r) => a + r[i]!, 0);
    const cur05 = sum(0), cur10 = sum(1);
    expect(cur05).toBeCloseTo(7316.974, 2);
    expect(cur10).toBeCloseTo(6781.939, 2);
    expect(cur05 - cur10).toBeCloseTo(535.035, 2); // current
    // W0.1: @0.05 == cur05, @0.1 = sum(2).
    expect(sum(2)).toBeCloseTo(7267.915, 2);
    expect(cur05 - sum(2)).toBeCloseTo(49.059, 2);
    // W0.15: @0.05 = sum(3), @0.1 == cur10 (rounds to 0.2).
    expect(sum(3)).toBeCloseTo(7062.528, 2);
    expect(sum(3) - cur10).toBeCloseTo(280.589, 2);
    // W0.2: @0.05 = sum(4), @0.1 == cur10.
    expect(sum(4)).toBeCloseTo(6829.907, 2);
    expect(sum(4) - cur10).toBeCloseTo(47.968, 2);
  });

  test("residual is rasterization, not ring: eight P01 slug ring-independent", () => {
    const p01 = COUNTED["eight P01"]!;
    // Same counted at every ring width within a pitch; the
    // 8.02 pitch delta survives any mm ring.
    expect(p01[0]).toBe(p01[3]);
    expect(p01[0]).toBe(p01[4]);
    expect(p01[1]).toBe(p01[2]);
    expect(p01[0] - p01[1]).toBeCloseTo(8.02, 2);
  });

  test("slot minimal live: W0.2 ring at pitch 0.05 via edgeAt dilation", () => {
    // The 40x8 slot (tab_excuse_asym minimal case): current
    // counted 52.605; dilating overlay.edgeAt by 2 columns
    // makes validateStock's nearEdge excuse dilate(edgeAt,3)
    // == W0.2@0.05, counted 39.405, oopsie still 0. Probe-
    // side transform only; production ring unchanged.
    const scratch = join(process.env.HOME!, "workspace/tmp-scratch/v426nearedgemm-test");
    mkdirSync(scratch, { recursive: true });
    const dir = mkdtempSync(join(scratch, "slot-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const lwpolyline = (layer: string, pts: [number, number][]): string =>
      `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
      pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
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
      ok: boolean; toolpaths?: { operations: Record<string, unknown>[] };
    };
    expect(env.ok).toBe(true);
    job["toolpaths"] = env.toolpaths;
    writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
    const loaded = loadJobGeometry(dir);
    const prep = prepareSim(job, loaded.bounds);
    expect(prep.pitch.pitch_mm).toBeCloseTo(0.05, 9);
    const { grid } = simulateAllIntervals(prep);
    const entries = env.toolpaths!.operations.map((o) => ({
      layer: o["layer"] as string, operation: o["operation"] as string,
      tool_id: o["tool_id"] as string, tabs: (o["tabs"] as never) ?? null,
      skipped: [], z_bottom_mm: o["z_bottom_mm"] as number, moves: o["moves"] as never,
    }));
    const overlay = buildStockOverlay(
      loaded, new Map([["P06", 8]]), grid, entries as never,
      new Map([["EM6.35", 3.175]]),
    );
    const cur = validateStock(grid, overlay).parts[0]!;
    expect(cur.extra_kerf_void_mm3).toBeCloseTo(52.605, 1);
    expect(cur.oopsie_volume_mm3).toBeCloseTo(0, 6);
    // Dilate edgeAt by 2 (Manhattan): nearEdge becomes the
    // W0.2 ring at this pitch.
    const { nx, ny } = overlay;
    let edgeAt = overlay.edgeAt;
    for (let s = 0; s < 2; s++) {
      const out = new Uint8Array(edgeAt);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const c = j * nx + i;
        if (edgeAt[c]) continue;
        if ((i > 0 && edgeAt[c - 1]) || (i + 1 < nx && edgeAt[c + 1]) ||
            (j > 0 && edgeAt[c - nx]) || (j + 1 < ny && edgeAt[c + nx])) out[c] = 1;
      }
      edgeAt = out;
    }
    const w02 = validateStock(grid, { ...overlay, edgeAt }).parts[0]!;
    expect(w02.extra_kerf_void_mm3).toBeCloseTo(39.405, 1);
    expect(w02.oopsie_volume_mm3).toBeCloseTo(0, 6);
    console.log(`nearEdge mm slot: current ${cur.extra_kerf_void_mm3} W0.2@0.05 ${w02.extra_kerf_void_mm3}`);
  }, 300_000);
});
