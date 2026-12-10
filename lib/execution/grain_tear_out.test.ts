// Tear-out risk flag on high-risk exit edges (V4.21e).
//
// With grain recorded, a profile/through-cut loop whose long
// (critical) edges run cross-grain is flagged: the tooth splits
// the top ply along the fibre on exit through a cross-grain edge,
// and the split runs from that edge into the part along the grain.
// A loop whose long edges run with the grain is silent, and so is
// a square loop (no long axis) and every loop when no grain is
// recorded. The flag is a WARNING, never a refusal: it is recorded
// per loop on each entry that emits moves for it (tear_out_risks,
// present only when grain is recorded and at least one loop flags),
// surfaced in `camwise toolpaths` output and in validate_job as an
// always-passing informational check — and the job still cuts.
//
// The rule is loop-level, consistent with (b)'s model ("the long
// edges run cross-grain, the tear-out risk"): an edge-level rule
// driven by the contour's last traversed segment was probed and
// rejected — the emitted contour's last segment is a split corner
// arc whose end tangent is the diagonal at the farthest point, and
// the last straight edge is the short edge under one cut direction
// and the long edge under the other, so it flags the grain-aligned
// loop and spares the cross-grain one, the opposite of the V4.21
// acceptance. Pockets are excluded: a pocket never separates a part
// from the sheet, so there is no breakthrough edge to split on.
//
// Run: bun test lib/execution/grain_tear_out.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { validateJob } from "./validate_job.ts";

const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts
    .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`)
    .join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

type Grain = "x" | "y" | null;

function makeJob(opts: {
  kind: "profile" | "through";
  w: number;
  h: number;
  grain?: Grain;
  layerCutDirection?: "climb" | "conventional";
  allowance?: number;
}): string {
  const { kind, w, h } = opts;
  const dir = mkdtempSync(join(tmpdir(), "grain-tearout-"));
  SYNTH_DIRS.push(dir);
  const layer = kind === "profile" ? "PROFILE" : "THROUGH_CUT";
  // Closed by the 70/1 flag alone; no repeated first point.
  const rect: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h]];
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline(layer, rect)}  0\nENDSEC\n  0\nEOF\n`,
  );
  const planLayer: Record<string, unknown> = {
    operation: "profile", kind: "rough", layer, tool_id: "EM6.35",
    allowance_mm: opts.allowance ?? 0, tabs: null,
  };
  if (opts.layerCutDirection !== undefined) planLayer["cut_direction"] = opts.layerCutDirection;
  const job: Record<string, unknown> = {
    job_version: 3,
    job_id: `grain-tearout-${kind}-${w}x${h}`,
    config_snapshot: {},
    z_top: 5.0,
    parts: null,
    material: null,
    suggested_material: { x: 100, y: 100, thickness: 5 },
    layers: [
      { layer, operation: "profile", start_depth: 0, cut_depth: 5.0,
        floor_z: 0, est: { depth_mm: 5.0, area_mm2: w * h, min_width_mm: Math.min(w, h), perimeter_mm: 2 * (w + h) } },
    ],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 0.5, stepover_mm: 2.54 }],
        layers: [planLayer],
      }],
    },
    cut_order: ["drill", "pocket", "profile"],
  };
  if (opts.grain !== undefined && opts.grain !== null) job["grain_direction"] = opts.grain;
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  return dir;
}

type TearOutRisk = {
  loop: number;
  direction: string;
  long_axis: string;
  grain: string;
  long_edge_angle_deg: number;
  grain_angle_deg: number;
  cross_angle_deg: number;
  long_edge_length_mm: number;
  risk: number;
};
type OpOut = {
  operation: string; layer: string;
  pass: { kind: string; stepdown_index: number | null };
  z_mm: number | null; z_bottom_mm: number;
  moves: { t: string; x: number; y: number; z: number; cw?: boolean }[];
  tear_out_risks?: TearOutRisk[];
  skipped: unknown[];
};
type EnvelopeOut = {
  ok: boolean; error?: string; message?: string;
  toolpaths?: { operations: OpOut[]; skipped: unknown[] };
};
type CheckOut = { name: string; ok: boolean; detail?: string };

function envelope(dir: string): OpOut[] {
  const out = toolpathsEnvelope(dir) as unknown as EnvelopeOut;
  expect(out.ok).toBe(true);
  return out.toolpaths!.operations;
}

// Decision pin (v426grainmoves): the bottom rough level ends with
// one full contour traversal flat at z_bottom (v426tablesszbot —
// tab-less bottom pass; without it the level is only the helical
// descent and leaves a ramp floor). The exact-moves pins in this
// file predate that traversal and are stale by exactly its move
// count; this structural pin locks the adjudication so the re-pin
// is measured against intended geometry, not blind.
function expectFlatBottomTraversal(op: OpOut, flatMoves: number): void {
  const flat = op.moves.slice(-(flatMoves + 1), -1);
  expect(flat.length).toBe(flatMoves);
  for (const m of flat) expect(m.z).toBe(op.z_bottom_mm);
  const descentEnd = op.moves[op.moves.length - flatMoves - 2]!;
  expect(flat.at(-1)!.x).toBe(descentEnd.x);
  expect(flat.at(-1)!.y).toBe(descentEnd.y);
}

function jobChecks(job: Record<string, unknown>): CheckOut[] {
  const { checks } = validateJob(job) as unknown as { checks: CheckOut[] };
  return checks;
}

describe("tear-out risk flag on high-risk exit edges (V4.21e)", () => {
  test("grain x, 40x100 profile: cross-grain loop flags, with the numbers", () => {
    const ops = envelope(makeJob({ kind: "profile", w: 40, h: 100, grain: "x", allowance: 0.5 }));
    const rough = ops.filter((o) => o.operation === "profile" && o.pass.kind === "rough");
    expect(rough.length).toBe(10);
    // Bottom level: helical descent + 9-move flat traversal
    // (4 feeds + 5 arcs, corner arc split at the start point).
    expectFlatBottomTraversal(rough.at(-1)!, 9);
    // Exact moves per op (10 rough + finish): the closed-flag-only
    // fixture (no repeated first point) must emit identically.
    expect(ops.map((o) => o.moves.length)).toEqual(
      [13, 12, 12, 12, 12, 12, 12, 12, 12, 12, 19],
    );
    const expected: TearOutRisk[] = [{
      loop: 0, direction: "climb", long_axis: "y", grain: "x",
      long_edge_angle_deg: 90, grain_angle_deg: 0, cross_angle_deg: 90,
      long_edge_length_mm: 100, risk: 1,
    }];
    for (const o of rough) expect(o.tear_out_risks).toEqual(expected);
    // The finish pass is the same loop's wall cut: same flag.
    const finish = ops.find((o) => o.pass.kind === "finish");
    expect(finish).toBeDefined();
    expect(finish!.tear_out_risks).toEqual(expected);
  });

  test("grain x, 100x40 profile: grain-aligned loop stays silent", () => {
    const ops = envelope(makeJob({ kind: "profile", w: 100, h: 40, grain: "x", allowance: 0.5 }));
    for (const o of ops) expect("tear_out_risks" in o).toBe(false);
  });

  test("grain y, 100x40 profile: the orientation flip changes the verdict", () => {
    const ops = envelope(makeJob({ kind: "profile", w: 100, h: 40, grain: "y", allowance: 0.5 }));
    const rough0 = ops.find((o) => o.pass.kind === "rough" && o.pass.stepdown_index === 0)!;
    expect(rough0.tear_out_risks).toEqual([{
      loop: 0, direction: "climb", long_axis: "x", grain: "y",
      long_edge_angle_deg: 0, grain_angle_deg: 90, cross_angle_deg: 90,
      long_edge_length_mm: 100, risk: 1,
    }]);
  });

  test("grain x, 50x50 profile: square loop stays silent", () => {
    const ops = envelope(makeJob({ kind: "profile", w: 50, h: 50, grain: "x" }));
    for (const o of ops) expect("tear_out_risks" in o).toBe(false);
  });

  test("grain x, 40x100 through-cut: the hole flags too", () => {
    const ops = envelope(makeJob({ kind: "through", w: 40, h: 100, grain: "x" }));
    // Bottom level: helical descent + 4-feed flat traversal.
    expectFlatBottomTraversal(ops.at(-1)!, 4);
    expect(ops.map((o) => o.moves.length)).toEqual(
      [7, 7, 7, 7, 7, 7, 7, 7, 7, 7],
    );
    const rough0 = ops.find((o) => o.pass.kind === "rough" && o.pass.stepdown_index === 0)!;
    expect(rough0.tear_out_risks).toEqual([{
      loop: 0, direction: "climb", long_axis: "y", grain: "x",
      long_edge_angle_deg: 90, grain_angle_deg: 0, cross_angle_deg: 90,
      long_edge_length_mm: 100, risk: 1,
    }]);
  });

  test("layer cut_direction conventional + grain x, 40x100: flags with direction conventional", () => {
    const ops = envelope(makeJob({ kind: "profile", w: 40, h: 100, grain: "x", layerCutDirection: "conventional" }));
    const rough0 = ops.find((o) => o.pass.kind === "rough" && o.pass.stepdown_index === 0)!;
    expect(rough0.tear_out_risks).toEqual([{
      loop: 0, direction: "conventional", long_axis: "y", grain: "x",
      long_edge_angle_deg: 90, grain_angle_deg: 0, cross_angle_deg: 90,
      long_edge_length_mm: 100, risk: 1,
    }]);
  });

  test("no grain, 40x100 profile: no key anywhere", () => {
    const ops = envelope(makeJob({ kind: "profile", w: 40, h: 100, allowance: 0.5 }));
    for (const o of ops) expect("tear_out_risks" in o).toBe(false);
  });

  test("validator accepts the flagged grain job: warning, never a refusal", () => {
    const dir = makeJob({ kind: "profile", w: 40, h: 100, grain: "x", allowance: 0.5 });
    const out = toolpathsEnvelope(dir) as unknown as EnvelopeOut;
    expect(out.ok).toBe(true);
    const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf8")) as Record<string, unknown>;
    job["toolpaths"] = out.toolpaths;
    const checks = jobChecks(job);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    const flag = checks.find((c) => c.name === "toolpaths.tear_out_risk");
    expect(flag).toBeDefined();
    expect(flag!.ok).toBe(true);
    expect(flag!.detail).toContain("loop 0");
    expect(flag!.detail).toContain("cross-grain");
  });
});
