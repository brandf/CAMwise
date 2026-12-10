// Per-loop cut direction chosen to favor the critical edges (V4.21c).
//
// With grain recorded, a loop whose critical (long) edges run with the
// grain is cut in the favored direction — conventional: on an outer
// profile climb pulls the cutter into the finished edge while
// conventional pushes it away, and on a grain-aligned edge the pull-in
// lets the tooth split the top ply along the fibre. A loop with no
// critical-edge alignment, and every loop when no grain is recorded,
// keeps the layer default (climb). The choice is recorded per loop on
// each entry that emits moves for it (cut_directions, present only
// when grain is recorded).
//
// The direction is asserted twice: on the recorded field, and
// geometrically — the shoelace signed area of the planar contour
// traversal (positive = CCW). Profiles climb CW (negative) and flip to
// CCW; pocket rings climb CCW (positive) and flip to CW. The sign
// differs by loop kind; the recorded direction does not.
//
// Run: bun test lib/execution/grain_cut_direction.test.ts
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
  kind: "profile" | "pocket";
  w: number;
  h: number;
  grain?: Grain;
  layerCutDirection?: "climb" | "conventional";
  allowance?: number;
}): string {
  const { kind, w, h } = opts;
  const dir = mkdtempSync(join(tmpdir(), "grain-cutdir-"));
  SYNTH_DIRS.push(dir);
  const layer = kind === "profile" ? "PROFILE" : "POCKET_D5.00";
  // Closed by the 70/1 flag alone; no repeated first point.
  const rect: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h]];
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline(layer, rect)}  0\nENDSEC\n  0\nEOF\n`,
  );
  const planLayer: Record<string, unknown> = {
    operation: kind, kind: "rough", layer, tool_id: "EM6.35",
    allowance_mm: opts.allowance ?? 0, tabs: null,
  };
  if (opts.layerCutDirection !== undefined) planLayer["cut_direction"] = opts.layerCutDirection;
  const job: Record<string, unknown> = {
    job_version: 3,
    job_id: `grain-cutdir-${kind}-${w}x${h}`,
    config_snapshot: {},
    z_top: 5.0,
    parts: null,
    material: null,
    suggested_material: { x: 100, y: 100, thickness: 5 },
    layers: [
      { layer, operation: kind, start_depth: 0, cut_depth: 5.0,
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

type CutDirRecord = { loop: number; direction: string; grain_aligned: boolean; long_axis: string | null };
type OpOut = {
  operation: string; layer: string;
  pass: { kind: string; stepdown_index: number | null };
  z_mm: number | null; z_bottom_mm: number;
  moves: { t: string; x: number; y: number; z: number; cw?: boolean }[];
  cut_directions?: CutDirRecord[];
  skipped: unknown[];
};
type EnvelopeOut = {
  ok: boolean; error?: string; message?: string;
  toolpaths?: { operations: OpOut[]; skipped: unknown[] };
};

/** Shoelace signed area of the feed+arc moves at the planar Z:
 * positive = CCW, negative = CW. The planar traversal is the closed
 * contour (its last point is its start), so the sign is the sense. */
function contourSense(op: OpOut, z: number): number {
  const at = op.moves.filter((m) => (m.t === "feed" || m.t === "arc") && m.z === z);
  const pts = at.map((m) => ({ x: m.x, y: m.y }));
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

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

function failedChecks(job: Record<string, unknown>): string[] {
  const { checks } = validateJob(job) as unknown as {
    checks: { name: string; ok: boolean; detail: string }[];
  };
  return checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
}

describe("per-loop cut direction favors the critical edges (V4.21c)", () => {
  test("grain x, 100x40 profile: loop flips to conventional", () => {
    const ops = envelope(makeJob({ kind: "profile", w: 100, h: 40, grain: "x", allowance: 0.5 }));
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
    const expected: CutDirRecord[] = [{ loop: 0, direction: "conventional", grain_aligned: true, long_axis: "x" }];
    for (const o of rough) expect(o.cut_directions).toEqual(expected);
    // Geometric anchor: the level-0 contour traverses CCW (was CW).
    expect(contourSense(rough[0]!, rough[0]!.z_mm!)).toBeGreaterThan(4000);
    // The finish pass is the same loop's wall cut: same direction.
    const finish = ops.find((o) => o.pass.kind === "finish");
    expect(finish).toBeDefined();
    expect(finish!.cut_directions).toEqual(expected);
    expect(contourSense(finish!, finish!.z_bottom_mm)).toBeGreaterThan(4000);
  });

  test("no grain, same part: no record, loop keeps climb", () => {
    const ops = envelope(makeJob({ kind: "profile", w: 100, h: 40, allowance: 0.5 }));
    for (const o of ops) expect("cut_directions" in o).toBe(false);
    const rough0 = ops.find((o) => o.pass.kind === "rough" && o.pass.stepdown_index === 0)!;
    expect(contourSense(rough0, rough0.z_mm!)).toBeLessThan(-4000);
  });

  test("grain x, 40x100 profile: cross-grain loop keeps climb", () => {
    const ops = envelope(makeJob({ kind: "profile", w: 40, h: 100, grain: "x", allowance: 0.5 }));
    const rough0 = ops.find((o) => o.pass.kind === "rough" && o.pass.stepdown_index === 0)!;
    expect(rough0.cut_directions).toEqual([
      { loop: 0, direction: "climb", grain_aligned: false, long_axis: "y" },
    ]);
    expect(contourSense(rough0, rough0.z_mm!)).toBeLessThan(-4000);
  });

  test("grain x, 50x50 profile: square loop keeps climb", () => {
    const ops = envelope(makeJob({ kind: "profile", w: 50, h: 50, grain: "x" }));
    const rough0 = ops.find((o) => o.pass.kind === "rough" && o.pass.stepdown_index === 0)!;
    expect(rough0.cut_directions).toEqual([
      { loop: 0, direction: "climb", grain_aligned: false, long_axis: null },
    ]);
    // 50x50 + tool radius: contour area ~(56.35^2 - corner arcs) ~3157.
    expect(contourSense(rough0, rough0.z_mm!)).toBeLessThan(-3000);
  });

  test("grain x, 10x8 pocket: outer loop flips to conventional", () => {
    const ops = envelope(makeJob({ kind: "pocket", w: 10, h: 8, grain: "x" }));
    const rough = ops.filter((o) => o.operation === "pocket" && o.pass.kind === "rough");
    expect(rough.length).toBe(10);
    expect(ops.map((o) => o.moves.length)).toEqual(
      [7, 7, 7, 7, 7, 7, 7, 7, 7, 11],
    );
    const expected: CutDirRecord[] = [{ loop: 0, direction: "conventional", grain_aligned: true, long_axis: "x" }];
    for (const o of rough) expect(o.cut_directions).toEqual(expected);
    // Geometric anchor: pocket rings climb CCW, so the flip reads CW
    // (negative) on the bottom level's planar ring traversal.
    const bottom = rough.reduce((a, b) => (b.pass.stepdown_index! > a.pass.stepdown_index! ? b : a));
    expect(contourSense(bottom, bottom.z_mm!)).toBeLessThan(-1);
  });

  test("layer cut_direction conventional, no grain: every loop conventional", () => {
    const ops = envelope(makeJob({ kind: "profile", w: 100, h: 40, layerCutDirection: "conventional", allowance: 0.5 }));
    for (const o of ops) expect("cut_directions" in o).toBe(false);
    const rough0 = ops.find((o) => o.pass.kind === "rough" && o.pass.stepdown_index === 0)!;
    expect(contourSense(rough0, rough0.z_mm!)).toBeGreaterThan(4000);
  });

  test("layer cut_direction conventional + grain x: aligned and cross-grain both conventional", () => {
    const aligned = envelope(makeJob({ kind: "profile", w: 100, h: 40, grain: "x", layerCutDirection: "conventional" }));
    const a0 = aligned.find((o) => o.pass.kind === "rough" && o.pass.stepdown_index === 0)!;
    expect(a0.cut_directions).toEqual([
      { loop: 0, direction: "conventional", grain_aligned: true, long_axis: "x" },
    ]);
    expect(contourSense(a0, a0.z_mm!)).toBeGreaterThan(4000);
    const cross = envelope(makeJob({ kind: "profile", w: 40, h: 100, grain: "x", layerCutDirection: "conventional" }));
    const c0 = cross.find((o) => o.pass.kind === "rough" && o.pass.stepdown_index === 0)!;
    expect(c0.cut_directions).toEqual([
      { loop: 0, direction: "conventional", grain_aligned: false, long_axis: "y" },
    ]);
    expect(contourSense(c0, c0.z_mm!)).toBeGreaterThan(4000);
  });

  test("validator accepts the grain job with its toolpaths", () => {
    const dir = makeJob({ kind: "profile", w: 100, h: 40, grain: "x", allowance: 0.5 });
    const out = toolpathsEnvelope(dir) as unknown as EnvelopeOut;
    expect(out.ok).toBe(true);
    const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf8")) as Record<string, unknown>;
    job["toolpaths"] = out.toolpaths;
    expect(failedChecks(job)).toEqual([]);
  });
});
