// Finish pass respects tabs (roughfinish §4.1, v426finishtabs).
//
// The profile finish pass (allowance > 0) used to carry
// tabs:null and flat-traverse at zBot through the tab spans,
// cutting the tabs away: measured §0 on base b91b5d5 (probe
// ~/workspace/tmp-scratch/v426finishtabs/probe.ts, p06 minimal
// slot, EM6.35 stepdown 3 depth 8, tabs 3x5x1 on THROUGH_CUT,
// direct grid index pitch 0.05):
//   40x8  tabbed allow0:   tabFloor 81.43, extra 52.60
//   40x8  tabbed allow0.5: tabFloor 0.00,  extra 53.04
//   40x40 tabbed allow0:   tabFloor 119.04
//   40x40 tabbed allow0.5: tabFloor 10.62 (remainder outside
//                          the finish sweep)
// Reachability: the planner never emits a profile allowance
// (toolplan entry() hardcodes allowance_mm 0; finishVariant and
// the bull-nose pair split pockets only), so this is reachable
// only from stored/hand-written plans the generator accepts.
// No estimator term prices a profile finish (estFinish prices
// the pocket finish variant), so the fix moves no estimate.
//
// Fix (v426finishtabs): the finish pairs each contour with its
// rough contour, maps the rough tab spans by arc fraction,
// floors its helical descent at the tab height, and bottom-
// traverses tabbed (riding tab height over the radius-extended
// spans), declaring the tabs with finish-contour positions.
// Measured post-fix, same probe: narrow tabFloor 83.73 (the
// allowance band inside the spans also stands at tab height),
// extra 52.60 — exactly the allow0 extra; wide tabFloor
// 126.70, extra 5584.94. Finish feed length grows by the
// lift/drop verticals (narrow 146.65 -> 153.55 mm); no
// estimator term prices a profile finish, so no estimate
// moves. The roughfinish residual pin moved to these figures.
//
// Run: bun test lib/execution/finish_tabs.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { prepareSim, simulateAll, simulateAllIntervals } from "./sim.ts";
import { loadJobGeometry } from "./geometry.ts";
import { buildStockOverlay, validateStock } from "./sim_validate.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426finishtabs");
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
  tabs: { count: number; length_mm: number; thickness_mm: number; positions: { loop: number; s_mm: number }[] } | null;
  z_bottom_mm: number; moves: Move[]; notes: string[];
};

function buildJob(slotW: number, allowance: number, profileAllowance = 0): { dir: string; job: Record<string, unknown>; ops: Op[] } {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  const outer: [number, number][] = [[-20, -20], [60, -20], [60, 60], [-20, 60], [-20, -20]];
  const slot: [number, number][] = [[0, 0], [40, 0], [40, slotW], [0, slotW], [0, 0]];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("PROFILE", outer)}${lwpolyline("THROUGH_CUT", slot)}  0\nENDSEC\n  0\nEOF\n`);
  const job: Record<string, unknown> = {
    job_version: 3, job_id: "finish-tabs", config_snapshot: {}, z_top: 8.0,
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
        { operation: "profile", kind: "rough", layer: "PROFILE", tool_id: "EM6.35", allowance_mm: profileAllowance,
          tabs: { count: 4, length_mm: 5.0, thickness_mm: 1.0 } },
        { operation: "profile", kind: "rough", layer: "THROUGH_CUT", tool_id: "EM6.35", allowance_mm: allowance,
          tabs: { count: 3, length_mm: 5.0, thickness_mm: 1.0 } },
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

describe("finish pass respects tabs (allowance + tabs)", () => {
  test("40x8 slot tabbed allow0.5: tabFloor 83.7 preserved, extra 52.6", () => {
    const { dir, job, ops } = buildJob(8, 0.5);
    const finish = ops.find((o) => o.layer === "THROUGH_CUT" && o.pass.kind === "finish")!;
    expect(finish).toBeDefined();
    expect(finish.tabs?.count).toBe(3);
    const r = residue(dir, job, ops, 8);
    expect(r.p.oopsie_volume_mm3).toBeCloseTo(0, 6);
    expect(r.wedgeVol).toBeCloseTo(69.7, 0);
    expect(r.rampVol).toBeCloseTo(0, 6);
    // Was 0.00 on base (finish flat-traversed through the spans);
    // preserved is 83.73, above the 81.43 allow0 figure by the
    // allowance band left at tab height inside the spans.
    expect(r.tabFloorVol).toBeCloseTo(83.7, 0);
    expect(r.p.extra_kerf_void_mm3).toBeCloseTo(52.6, 0);
    console.log(
      `finishtabs narrow allow0.5: extra ${r.p.extra_kerf_void_mm3} wedge ${r.wedgeVol.toFixed(2)} ` +
      `tabFloor ${r.tabFloorVol.toFixed(2)} ramp ${r.rampVol.toFixed(2)} pitch ${r.pitch}`,
    );
  }, 300_000);

  test("40x40 hole tabbed allow0.5: tabFloor 126.7 preserved", () => {
    const { dir, job, ops } = buildJob(40, 0.5);
    const finish = ops.find((o) => o.layer === "THROUGH_CUT" && o.pass.kind === "finish")!;
    expect(finish).toBeDefined();
    expect(finish.tabs?.count).toBe(3);
    const r = residue(dir, job, ops, 40);
    expect(r.p.oopsie_volume_mm3).toBeCloseTo(0, 6);
    expect(r.rampVol).toBeCloseTo(0, 6);
    // Was 10.62 on base (only tab material outside the finish
    // sweep survived); preserved is 126.70, above the 119.04
    // allow0 figure by the allowance band inside the spans.
    expect(r.tabFloorVol).toBeCloseTo(126.7, 0);
    expect(r.p.extra_kerf_void_mm3).toBeCloseTo(5584.9, 0);
    console.log(
      `finishtabs wide allow0.5: extra ${r.p.extra_kerf_void_mm3} wedge ${r.wedgeVol.toFixed(2)} ` +
      `tabFloor ${r.tabFloorVol.toFixed(2)} ramp ${r.rampVol.toFixed(2)} pitch ${r.pitch}`,
    );
  }, 300_000);

  test("outer profile tabbed allow0.5: finish declares tabs, rides tab height", () => {
    // No sim: the outer finish contour is the rough contour
    // (allowance ignored there), rotated to the rough start, so
    // the spans map exactly. Structural pin: tabs declared,
    // lifted runs at tab height z=1, still cuts to zBot outside
    // the spans.
    const { ops } = buildJob(8, 0, 0.5);
    const finish = ops.find((o) => o.layer === "PROFILE" && o.pass.kind === "finish")!;
    expect(finish).toBeDefined();
    expect(finish.tabs?.count).toBe(4);
    expect(finish.tabs?.positions.every((p) => p.loop === 0)).toBe(true);
    let liftedLen = 0;
    for (let k = 1; k < finish.moves.length; k++) {
      const a = finish.moves[k - 1]!, b = finish.moves[k]!;
      if (b.t === "rapid" || Math.abs(a.z - 1) > 1e-9 || Math.abs(b.z - 1) > 1e-9) continue;
      liftedLen += Math.hypot(b.x - a.x, b.y - a.y);
    }
    // 4 spans of 5 mm extended by toolR per end: 4 x 11.35.
    expect(liftedLen).toBeCloseTo(45.4, 0);
    expect(Math.min(...finish.moves.map((m) => m.z))).toBe(0);
    console.log(`finishtabs outer allow0.5: tabs ${finish.tabs?.count} liftedLen ${liftedLen.toFixed(2)}`);
  }, 300_000);
});
