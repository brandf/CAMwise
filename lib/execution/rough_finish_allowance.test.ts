// Rough tab-less + finish allowance interaction (tablesszbot
// §4.2, v426roughfinish).
//
// Question: the tab-less flat zBot bottom traversal runs on the
// rough contour regardless of finish allowance, and the profile
// finish pass (allowance > 0) already flat-traverses at zBot —
// is the rough traversal redundant waste, or does skipping it
// leave residue?
//
// Measured §0 (battery_v426roughfinish_2026-12-09.log, direct
// grid index, p06 minimal 40x8 slot, EM6.35, stepdown 3,
// depth 8, allowance 0.5 on THROUGH_CUT):
//   tab-less allow0:   extra 237.60, wedge 69.68, ramp 188.91
//   tab-less allow0.5: extra 53.04, wedge 69.68, ramp 0.00
//   tabbed   allow0:   extra 49.56, wedge 69.68, tabFloor 81.43
//   tabbed   allow0.5: extra 53.04, wedge 69.68, tabFloor 0.00
// In the narrow slot the finish flat traversal covers the rough
// ramp floor completely (opposite-wall finish discs overlap:
// slot width 8 < 2 * tool dia 12.7). That does NOT generalise:
// the finish contour sits allowance closer to the wall than the
// rough contour, so its disc reach into the hole interior stops
// allowance short of the rough disc's reach. A 40x40 hole,
// tab-less allow0.5, keeps ramp/other residue 52.37 mm3 in that
// uncovered strip (max height 1.94) — the rough flat traversal
// is what clears it. Decision: do not skip the rough flat
// traversal when allowance > 0; the narrow-slot duplication
// (one rough contour, 66.6 mm / 2.22 s at feed 30 in the minimal
// case) is accepted waste, cheaper than a per-loop coverage
// proof. See the decision record at the finish pass in
// toolpaths.ts.
//
// Reachability: the planner never emits a profile allowance
// (toolplan entry() hardcodes allowance_mm 0; finishVariant and
// the bull-nose pair split pockets only), so this interaction
// exists only in stored/hand-written plans the generator
// accepts. No estimator term prices a profile finish; estFinish
// prices the pocket finish variant. There is no estimator
// double-count: each priced traversal is flown once.
//
// Former residual, fixed in v426finishtabs: tabbed allow0.5
// tabFloor was 0 — the finish entry carried tabs:null and
// flat-traversed through the tab spans, cutting the tabs away
// (wide hole: tabFloor 119.04 -> 10.62). The finish now
// respects the spans (tabbed traversal + descent floor); the
// pin below moved to the preserved figure, measured fresh.
// Pins: lib/execution/finish_tabs.test.ts.
//
// Run: bun test lib/execution/rough_finish_allowance.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { prepareSim, simulateAll, simulateAllIntervals } from "./sim.ts";
import { loadJobGeometry } from "./geometry.ts";
import { buildStockOverlay, validateStock } from "./sim_validate.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426roughfinish");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

type Move = { t: string; x: number; y: number; z: number; i?: number; j?: number; cw?: boolean };
type Op = {
  layer: string; operation: string; tool_id: string;
  pass: { kind: string; stepdown_index: number | null };
  tabs: unknown; z_bottom_mm: number; moves: Move[];
};

function buildJob(slotW: number, tabs: boolean, allowance: number): { dir: string; job: Record<string, unknown>; ops: Op[] } {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  const outer: [number, number][] = [[-20, -20], [60, -20], [60, 60], [-20, 60], [-20, -20]];
  const slot: [number, number][] = [[0, 0], [40, 0], [40, slotW], [0, slotW], [0, 0]];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("PROFILE", outer)}${lwpolyline("THROUGH_CUT", slot)}  0\nENDSEC\n  0\nEOF\n`);
  const job: Record<string, unknown> = {
    job_version: 3, job_id: "rough-finish", config_snapshot: {}, z_top: 8.0,
    parts: [{ name: "P06", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 80, y: 80, thickness: 8 },
    layers: [
      { layer: "PROFILE", operation: "profile", part: "P06", start_depth: 0, cut_depth: 8.0,
        floor_z: 0, est: { depth_mm: 8.0, area_mm2: 6400, min_width_mm: 80, perimeter_mm: 320 } },
      { layer: "THROUGH_CUT", operation: "profile", part: "P06", start_depth: 0, cut_depth: 8.0,
        floor_z: 0, est: { depth_mm: 8.0, area_mm2: 40 * slotW, min_width_mm: slotW, perimeter_mm: 2 * (40 + slotW) } },
    ],
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [
        { operation: "profile", kind: "rough", layer: "PROFILE", tool_id: "EM6.35", allowance_mm: 0,
          tabs: tabs ? { count: 4, length_mm: 5.0, thickness_mm: 1.0 } : null },
        { operation: "profile", kind: "rough", layer: "THROUGH_CUT", tool_id: "EM6.35", allowance_mm: allowance,
          tabs: tabs ? { count: 3, length_mm: 5.0, thickness_mm: 1.0 } : null },
      ] }] },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  const env = toolpathsEnvelope(dir) as unknown as {
    ok: boolean; error?: string;
    toolpaths?: { operations: Op[] };
  };
  expect(env.ok).toBe(true);
  job["toolpaths"] = env.toolpaths;
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  return { dir, job, ops: env.toolpaths!.operations };
}

function residue(dir: string, job: Record<string, unknown>, ops: Op[], slotW: number) {
  const loaded = loadJobGeometry(dir);
  const prep = prepareSim(job, loaded.bounds);
  const { grid } = simulateAllIntervals(prep);
  simulateAll(prep);
  const entries = ops.map((o) => ({
    layer: o.layer, operation: o.operation, tool_id: o.tool_id,
    tabs: (o.tabs as never) ?? null, skipped: [],
    z_bottom_mm: o.z_bottom_mm, moves: o.moves as never,
  }));
  const overlay = buildStockOverlay(
    loaded, new Map([["P06", 8]]),
    { nx: prep.pitch.nx, ny: prep.pitch.ny, pitchMm: prep.pitch.pitch_mm,
      x0: prep.stock.x_min, y0: prep.stock.y_min, topMm: prep.stock.top_mm },
    entries as never, new Map([["EM6.35", 3.175]]),
  );
  const v = validateStock(grid, overlay);
  const p = v.parts.find((q) => q.part === "P06")!;
  // Decomposition by direct grid index inside the slot.
  const g = prep.grid;
  let wedgeVol = 0, tabFloorVol = 0, rampVol = 0;
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const x = g.x0 + (i + 0.5) * g.pitchMm, y = g.y0 + (j + 0.5) * g.pitchMm;
    if (x < 0 || x > 40 || y < 0 || y > slotW) continue;
    const len = g.heights[j * g.nx + i];
    if (len <= 0.01) continue;
    const vol = len * g.pitchMm * g.pitchMm;
    if (len > 7.9) wedgeVol += vol;
    else if (Math.abs(len - 1.0) <= 0.01) tabFloorVol += vol;
    else rampVol += vol;
  }
  return { p, wedgeVol, tabFloorVol, rampVol, pitch: g.pitchMm };
}

function flatZBotLen(op: Op): number {
  let len = 0;
  for (let k = 1; k < op.moves.length; k++) {
    const a = op.moves[k - 1]!, b = op.moves[k]!;
    if (b.t === "rapid" || Math.abs(a.z) > 1e-9 || Math.abs(b.z) > 1e-9) continue;
    if (b.t === "arc") {
      const cx = a.x + (b.i ?? 0), cy = a.y + (b.j ?? 0);
      const r = Math.hypot(a.x - cx, a.y - cy);
      let d = Math.atan2(b.y - cy, b.x - cx) - Math.atan2(a.y - cy, a.x - cx);
      if (b.cw) { while (d >= 0) d -= 2 * Math.PI; } else { while (d <= 0) d += 2 * Math.PI; }
      len += r * Math.abs(d);
    } else {
      len += Math.hypot(b.x - a.x, b.y - a.y);
    }
  }
  return len;
}

describe("rough + finish allowance: finish covers narrow slot, not in general", () => {
  test("40x8 slot tab-less allow0.5: wedge-only, ramp 0, finish flat 70.6", () => {
    const { dir, job, ops } = buildJob(8, false, 0.5);
    const finish = ops.find((o) => o.layer === "THROUGH_CUT" && o.pass.kind === "finish")!;
    expect(finish).toBeDefined();
    // Finish contour perim 2*((40-2*3.175)+(8-2*3.175)) = 70.6,
    // flown flat at zBot once (plus the helical descent).
    expect(flatZBotLen(finish)).toBeCloseTo(70.6, 1);
    const r = residue(dir, job, ops, 8);
    expect(r.p.oopsie_volume_mm3).toBeCloseTo(0, 6);
    expect(r.p.released).toBe(true);
    expect(r.p.extra_kerf_void_mm3).toBeCloseTo(53.0, 0);
    expect(r.wedgeVol).toBeCloseTo(69.7, 0);
    expect(r.tabFloorVol).toBeCloseTo(0, 6);
    // The finish flat traversal clears the rough ramp floor in
    // this narrow slot — the duplication the decision accepts.
    expect(r.rampVol).toBeCloseTo(0, 6);
    console.log(
      `roughfinish tab-less allow0.5: extra ${r.p.extra_kerf_void_mm3} wedge ${r.wedgeVol.toFixed(2)} ` +
      `tabFloor ${r.tabFloorVol.toFixed(2)} ramp ${r.rampVol.toFixed(2)} pitch ${r.pitch}`,
    );
  }, 300_000);

  test("40x8 slot tabbed allow0.5: finish respects tabs (tabFloor preserved)", () => {
    const { dir, job, ops } = buildJob(8, true, 0.5);
    const r = residue(dir, job, ops, 8);
    expect(r.p.oopsie_volume_mm3).toBeCloseTo(0, 6);
    expect(r.p.extra_kerf_void_mm3).toBeCloseTo(52.6, 0);
    expect(r.wedgeVol).toBeCloseTo(69.7, 0);
    // Tab floor 81.43 at allow0, preserved at 83.73 under
    // allowance since v426finishtabs (was 0 when the finish
    // flat-traversed through the spans; the excess over allow0
    // is the allowance band left at tab height in the spans).
    expect(r.tabFloorVol).toBeCloseTo(83.7, 0);
    expect(r.rampVol).toBeCloseTo(0, 6);
    console.log(
      `roughfinish tabbed allow0.5: extra ${r.p.extra_kerf_void_mm3} wedge ${r.wedgeVol.toFixed(2)} ` +
      `tabFloor ${r.tabFloorVol.toFixed(2)} ramp ${r.rampVol.toFixed(2)} pitch ${r.pitch}`,
    );
  }, 300_000);

  test("40x40 hole: finish disc reach stops allowance short of rough reach", () => {
    const { ops } = buildJob(40, false, 0.5);
    const rough = ops.filter((o) => o.layer === "THROUGH_CUT" && o.pass.kind === "rough");
    const finish = ops.find((o) => o.layer === "THROUGH_CUT" && o.pass.kind === "finish")!;
    // Bottom-wall side: centre-line min y is the wall offset.
    // Rough offset toolR+allowance, finish offset toolR; disc
    // reach into the interior is offset+toolR, so the finish
    // sweep leaves an allowance-wide strip of the rough sweep
    // (and its ramp floor) uncovered when the opposite wall's
    // finish disc cannot reach it (hole wider than 2*tool dia).
    const minY = (op: Op) => Math.min(...op.moves.filter((m) => m.t !== "rapid").map((m) => m.y));
    const roughMinY = Math.min(...rough.map(minY));
    const finishMinY = minY(finish);
    expect(roughMinY).toBeCloseTo(3.675, 3);
    expect(finishMinY).toBeCloseTo(3.175, 3);
    expect(roughMinY - finishMinY).toBeCloseTo(0.5, 3);
    console.log(
      `roughfinish wide hole: roughMinY ${roughMinY} finishMinY ${finishMinY} ` +
      `uncovered strip ${(roughMinY - finishMinY).toFixed(3)} mm`,
    );
  }, 300_000);
});
