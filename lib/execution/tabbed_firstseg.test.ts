// First-segment record measured on the generator contour
// (v426tabbedfirstseg): profileFirstSegRecord (geometry)
// mirrors buildProfile's contour construction — through:
// offsetLoopAll(loop, -d) as emitted; outer:
// offsetLoopAll(loop, +d) reversed + rotated to the
// farthest point — and the record's seg(d) must match the
// first bottom segment the generator actually flies
// diagonal on a placed-0 single contour.
//
// Measured forms (probe
// ~/workspace/tmp-scratch/v426tabbedfirstseg/linearity.ts):
// through rect W: [W, -2, dMax] (8x8 dMax 3.175 — the
// offset vanishes past it); through circle r:
// [2*pi*r, -2*pi, ...]; outer rect 100x80: [0, 0.873,
// 12] (join-arc remainder, NOT the design side); outer
// circle r40: [2*pi*40, +2*pi, 12]; through rounded rect
// 40x20 r5: constant 30 until the corner arcs vanish
// (d > r), so dMax caps at 4.763; outer rounded rect:
// farthest point jumps, dMax caps at 0.5.
//
// Run: bun test lib/execution/tabbed_firstseg.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { profileFirstSegRecord } from "../geometry/offset.ts";
import type { Loop, Seg } from "../geometry/loops.ts";

const rect = (w: number, h: number): Loop => ({
  layer: "",
  closed: true,
  segs: [
    { kind: "line", p1: { x: 0, y: 0 }, p2: { x: w, y: 0 } },
    { kind: "line", p1: { x: w, y: 0 }, p2: { x: w, y: h } },
    { kind: "line", p1: { x: w, y: h }, p2: { x: 0, y: h } },
    { kind: "line", p1: { x: 0, y: h }, p2: { x: 0, y: 0 } },
  ] as Seg[],
});
const circle = (r: number): Loop => ({
  layer: "",
  closed: true,
  segs: [{ kind: "arc", c: { x: 0, y: 0 }, r, a0: 0, a1: 0, ccw: true }] as Seg[],
});
function rrect(w: number, h: number, r: number): Loop {
  return {
    layer: "",
    closed: true,
    segs: [
      { kind: "line", p1: { x: r, y: 0 }, p2: { x: w - r, y: 0 } },
      { kind: "arc", c: { x: w - r, y: r }, r, a0: -Math.PI / 2, a1: 0, ccw: true },
      { kind: "line", p1: { x: w, y: r }, p2: { x: w, y: h - r } },
      { kind: "arc", c: { x: w - r, y: h - r }, r, a0: 0, a1: Math.PI / 2, ccw: true },
      { kind: "line", p1: { x: w - r, y: h }, p2: { x: r, y: h } },
      { kind: "arc", c: { x: r, y: h - r }, r, a0: Math.PI / 2, a1: Math.PI, ccw: true },
      { kind: "line", p1: { x: 0, y: h - r }, p2: { x: 0, y: r } },
      { kind: "arc", c: { x: r, y: r }, r, a0: Math.PI, a1: (3 * Math.PI) / 2, ccw: true },
    ] as Seg[],
  };
}

describe("profileFirstSegRecord forms", () => {
  test("through rect 8x8: [8, -2, 3.175], seg(3.175) = 1.650 flown", () => {
    expect(profileFirstSegRecord(rect(8, 8), false)).toEqual([8, -2, 3.175]);
  });
  test("through rect 100x8: [100, -2, 9.525] (count-0 large form)", () => {
    expect(profileFirstSegRecord(rect(100, 8), false)).toEqual([100, -2, 3.175]);
  });
  test("through circle r10: [62.832, -6.283, 9.525]", () => {
    expect(profileFirstSegRecord(circle(10), false)).toEqual([62.832, -6.283, 9.525]);
  });
  test("outer rect 100x80: [0, 0.873, 12] join-arc remainder", () => {
    expect(profileFirstSegRecord(rect(100, 80), true)).toEqual([0, 0.873, 12]);
  });
  test("outer circle r40: [251.327, 6.283, 12]", () => {
    expect(profileFirstSegRecord(circle(40), true)).toEqual([251.327, 6.283, 12]);
  });
  test("through rounded rect: regime break caps dMax at 4.763", () => {
    // Canonical first seg is the SW corner arc stub
    // (chunk52 canonical mirror): (pi/2)(5-d) while corner
    // arcs survive; regime break past d=5 caps dMax.
    expect(profileFirstSegRecord(rrect(40, 20, 5), false)).toEqual([7.854, -1.571, 4.763]);
  });
  test("outer rounded rect: canonical regime verifies to dMax 12", () => {
    const rec = profileFirstSegRecord(rrect(40, 20, 5), true);
    expect(rec).not.toBeNull();
    expect(rec![2]).toBe(12); // chunk52: canonical climb regime 6.109+1.222d, no jump
  });
  test("tiny loop vanishing at d=0.25: no record (bound stands)", () => {
    expect(profileFirstSegRecord(rect(0.4, 0.4), false)).toBeNull();
  });
});

// Generator flown pin: the record's seg at the tool's
// offset distance is the first diagonal bottom segment.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426tabbedfirstseg-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
function lw(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}
type Move = { t: string; x: number; y: number; z: number; i?: number; j?: number };
function build(entities: string, layers: unknown[], planLayers: unknown[]) {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${entities}  0\nENDSEC\n  0\nEOF\n`);
  const job = {
    job_version: 3, job_id: "tabbed-firstseg", config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 300, y: 300, thickness: 10 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
      layers: planLayers }] },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  const env = toolpathsEnvelope(dir) as unknown as { ok: boolean; error?: string; toolpaths?: { operations: any[] } };
  expect(env.ok).toBe(true);
  return env.toolpaths!.operations;
}
const L = (layer: string, perim: number) => ({
  layer, operation: "profile", part: "P01", start_depth: 0, cut_depth: 10,
  floor_z: 0, est: { depth_mm: 10, perimeter_mm: perim, min_width_mm: 8 },
});
const P = (layer: string, tabs: unknown) => ({
  operation: "profile", kind: "rough", layer, tool_id: "EM6.35", allowance_mm: 0, tabs,
});
const OUTER: [number, number][] = [[-60, -60], [160, -60], [160, 160], [-60, 160], [-60, -60]];

function flownFirstSeg(ops: any[], layer: string): number {
  const op = ops.filter((o) => o.layer === layer && o.tabs !== null).at(-1);
  expect(op.tabs.count).toBe(0);
  const i = op.moves.findIndex((m: Move, k: number) => k > 0 && m.z === 0 && op.moves[k - 1].z === 1);
  expect(i).toBeGreaterThan(0);
  const a = op.moves[i - 1] as Move, b = op.moves[i] as Move;
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  if (b.i !== undefined || b.j !== undefined) {
    const r = Math.hypot(b.i ?? 0, b.j ?? 0);
    if (r > 0 && chord > 0) return r * 2 * Math.asin(Math.min(1, chord / (2 * r)));
  }
  return chord;
}

describe("record seg(d) == generator flown first segment (placed-0)", () => {
  test("through 8x8 fit-cap: record [8,-2,3.175] seg 1.650 == flown", () => {
    const ops = build(
      lw("PROFILE", OUTER) + lw("THROUGH_CUT", [[0, 0], [8, 0], [8, 8], [0, 8], [0, 0]]),
      [L("PROFILE", 880), L("THROUGH_CUT", 32)],
      [P("PROFILE", { count: 4, length_mm: 5, thickness_mm: 1 }),
       P("THROUGH_CUT", { count: 2, length_mm: 5, thickness_mm: 1 })],
    );
    const rec = profileFirstSegRecord(rect(8, 8), false)!;
    expect(rec[0] + rec[1] * 3.175).toBeCloseTo(flownFirstSeg(ops, "THROUGH_CUT"), 3);
  });

  test("through 100x8 count-0: seg 93.650 == flown (extra ~0)", () => {
    const ops = build(
      lw("PROFILE", OUTER) + lw("THROUGH_CUT", [[0, 0], [100, 0], [100, 8], [0, 8], [0, 0]]),
      [L("PROFILE", 880), L("THROUGH_CUT", 216)],
      [P("PROFILE", { count: 4, length_mm: 5, thickness_mm: 1 }),
       P("THROUGH_CUT", { count: 0, length_mm: 5, thickness_mm: 1 })],
    );
    const rec = profileFirstSegRecord(rect(100, 8), false)!;
    expect(rec[0] + rec[1] * 3.175).toBeCloseTo(flownFirstSeg(ops, "THROUGH_CUT"), 3);
  });

  test("outer 100x80 count-0: seg 0.873*3.175 == flown join-arc remainder", () => {
    const ops = build(
      lw("PROFILE", [[0, 0], [100, 0], [100, 80], [0, 80], [0, 0]]),
      [L("PROFILE", 360)],
      [P("PROFILE", { count: 0, length_mm: 5, thickness_mm: 1 })],
    );
    const rec = profileFirstSegRecord(rect(100, 80), true)!;
    // Record rounding (b 3 dp) + move rounding (3 dp).
    expect(rec[0] + rec[1] * 3.175).toBeCloseTo(flownFirstSeg(ops, "PROFILE"), 2);
  });
});
