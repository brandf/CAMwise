// Piecewise first-segment record measured on the
// generator contour (v426firstsegpiecewise):
// profileFirstSegPwRecord (geometry) mirrors
// buildProfile's contour construction — through inward
// offset as emitted (climb) / reversed (flipped), outer
// outward offset reversed (climb) / as emitted
// (flipped), outer rotated to its farthest point — and
// the record's seg(d) must match the first bottom
// segment the generator actually flies diagonal on a
// placed-0 single contour, including past the
// single-window regime cap and at farthest-point jump
// radii.
//
// Measured forms (probe ~/workspace/tmp-scratch/
// v426firstsegpiecewise/census.ts + rec.ts on base
// 22204d8): outer rounded rect 40x20 r5 climb
// [[0,12,1.745,0.349]] + point knots 7.079@0.794,
// 9.988@3.175, 17.746@9.525 (farthest-point jump bands;
// rev is the plain regime line, no jumps at sampled
// radii); through rounded rect climb [[0,5,30,0],
// [5.043,9.525,40,-2]] (corner arcs vanish at d > r);
// through rounded rev [[0,4.985,7.854,-1.571],
// [4.993,9.525,20,-2]]; outer rect [[0,12,0,0.873]];
// through 8x8 [[0,3.175,8,-2]] (offset vanishes past);
// tiny loop null (bound stands).
//
// Run: bun test lib/execution/firstseg_piecewise.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { profileFirstSegPwRecord } from "../geometry/offset.ts";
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
/** seg(d) from a record: point piece first, else interval. */
function segAt(
  rec: [number, number, number, number][] | null,
  d: number,
): number | null {
  if (!rec) return null;
  for (const [lo, hi, a] of rec) {
    if (lo === hi && Math.abs(d - lo) <= 0.002) return a;
  }
  for (const [lo, hi, a, b] of rec) {
    if (lo !== hi && d >= lo && d <= hi) return a + b * d;
  }
  return null;
}

describe("profileFirstSegPwRecord forms", () => {
  // Suite-debt chunk52: canonicalContour mirror (merge +
  // min-start rotation) in the record paths — climb/rev
  // forms swap vs the stacked pins, flown pins below hold
  // both (climb 9.988 = 6.109+1.222*3.175 regime, rev
  // 2.854 point knot).
  test("outer rounded climb: plain regime piece", () => {
    expect(profileFirstSegPwRecord(rrect(40, 20, 5), true, false)).toEqual([
      [0, 12, 6.109, 1.222],
    ]);
  });
  test("outer rounded rev: regime piece + point knots at jump radii", () => {
    expect(profileFirstSegPwRecord(rrect(40, 20, 5), true, true)).toEqual([
      [0, 12, 6.109, 1.222],
      [0.794, 0.794, 2.022, 0],
      [3.175, 3.175, 2.854, 0],
      [9.525, 9.525, 5.07, 0],
    ]);
  });
  test("through rounded climb: two regimes, boundary bisected at r=5", () => {
    expect(profileFirstSegPwRecord(rrect(40, 20, 5), false, false)).toEqual([
      [0, 4.985, 7.854, -1.571],
      [4.993, 9.525, 40, -2],
    ]);
  });
  test("through rounded rev: two regimes", () => {
    expect(profileFirstSegPwRecord(rrect(40, 20, 5), false, true)).toEqual([
      [0, 5, 10, 0],
      [5.043, 9.525, 20, -2],
    ]);
  });
  test("outer rect / through 8x8: single piece = single-window form", () => {
    expect(profileFirstSegPwRecord(rect(100, 80), true, false)).toEqual([
      [0, 12, 0, 0.873],
    ]);
    expect(profileFirstSegPwRecord(rect(8, 8), false, false)).toEqual([
      [0, 3.175, 8, -2],
    ]);
  });
  test("tiny loop vanishing at d=0.25: no record (bound stands)", () => {
    expect(profileFirstSegPwRecord(rect(0.4, 0.4), false, false)).toBeNull();
  });
});

// Generator flown pin: the record's seg at the tool's
// offset distance is the first diagonal bottom segment.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426firstsegpiecewise-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
function lw(layer: string, pts: [number, number, number][]): string {
  const body = pts
    .map(([x, y, b]) => ` 10\n${x}\n 20\n${y}\n${b ? ` 42\n${b}\n` : ""}`)
    .join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}
const B = Math.tan(Math.PI / 8); // 90-degree arc bulge
const RR: [number, number, number][] = [
  [5, 0, 0], [35, 0, B], [40, 5, 0], [40, 15, B],
  [35, 20, 0], [5, 20, B], [0, 15, 0], [0, 5, B],
];
const OUTER: [number, number, number][] = [
  [-60, -60, 0], [160, -60, 0], [160, 160, 0], [-60, 160, 0],
];
function build(
  entities: string,
  layers: unknown[],
  planLayers: unknown[],
  grain?: string,
  dia = 6.35,
) {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${entities}  0\nENDSEC\n  0\nEOF\n`,
  );
  const job = {
    job_version: 3,
    job_id: "firstseg-piecewise",
    config_snapshot: {},
    ...(grain ? { grain_direction: grain } : {}),
    z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null,
    suggested_material: { x: 300, y: 300, thickness: 10 },
    layers,
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [{
          id: "EM", kind: "endmill", dia_mm: dia, feed_mm_s: 30,
          plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3,
          stepover_mm: 2.54,
        }],
        layers: planLayers,
      }],
    },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  const env = toolpathsEnvelope(dir) as unknown as {
    ok: boolean;
    toolpaths?: { operations: any[] };
  };
  expect(env.ok).toBe(true);
  return env.toolpaths!.operations;
}
const L = (layer: string, perim: number) => ({
  layer, operation: "profile", part: "P01", start_depth: 0,
  cut_depth: 10, est: { depth_mm: 10, perimeter_mm: perim, min_width_mm: 8 },
});
const P = (layer: string, tabs: unknown) => ({
  operation: "profile", kind: "rough", layer, tool_id: "EM",
  allowance_mm: 0, tabs,
});
function flownFirstSeg(ops: any[], layer: string): number {
  const op = ops.filter((o) => o.layer === layer && o.tabs !== null).at(-1);
  expect(op.tabs.count).toBe(0);
  const i = op.moves.findIndex(
    (m: any, k: number) => k > 0 && m.z === 0 && op.moves[k - 1].z === 1,
  );
  expect(i).toBeGreaterThan(0);
  const a = op.moves[i - 1], b = op.moves[i];
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  if (b.i !== undefined || b.j !== undefined) {
    const r = Math.hypot(b.i ?? 0, b.j ?? 0);
    if (r > 0 && chord > 0) {
      return r * 2 * Math.asin(Math.min(1, chord / (2 * r)));
    }
  }
  return chord;
}

describe("record seg(d) == generator flown first segment (placed-0)", () => {
  test("outer rounded climb EM6.35: regime 9.988 == flown", () => {
    const ops = build(
      lw("PROFILE", RR),
      [L("PROFILE", 111.416)],
      [P("PROFILE", { count: 0, length_mm: 5, thickness_mm: 1 })],
    );
    const rec = profileFirstSegPwRecord(rrect(40, 20, 5), true, false);
    expect(segAt(rec, 3.175)).toBeCloseTo(flownFirstSeg(ops, "PROFILE"), 2);
    expect(flownFirstSeg(ops, "PROFILE")).toBeCloseTo(9.988, 2);
  });
  test("outer rounded grain-x EM6.35: rev point knot 2.854 == flown", () => {
    const ops = build(
      lw("PROFILE", RR),
      [L("PROFILE", 111.416)],
      [P("PROFILE", { count: 0, length_mm: 5, thickness_mm: 1 })],
      "x",
    );
    const rec = profileFirstSegPwRecord(rrect(40, 20, 5), true, true);
    expect(segAt(rec, 3.175)).toBeCloseTo(flownFirstSeg(ops, "PROFILE"), 2);
  });
  test("through rounded EM12.7: regime-2 seg 27.300 == flown (past single-window cap)", () => {
    const ops = build(
      lw("PROFILE", OUTER) + lw("THROUGH_CUT", RR),
      [L("PROFILE", 880), L("THROUGH_CUT", 111.416)],
      [
        P("PROFILE", { count: 4, length_mm: 5, thickness_mm: 1 }),
        P("THROUGH_CUT", { count: 0, length_mm: 5, thickness_mm: 1 }),
      ],
      undefined,
      12.7,
    );
    const rec = profileFirstSegPwRecord(rrect(40, 20, 5), false, false);
    expect(segAt(rec, 6.35)).toBeCloseTo(flownFirstSeg(ops, "THROUGH_CUT"), 2);
  });
  test("through rounded grain-x EM6.35: rev seg 10 == flown", () => {
    const ops = build(
      lw("PROFILE", OUTER) + lw("THROUGH_CUT", RR),
      [L("PROFILE", 880), L("THROUGH_CUT", 111.416)],
      [
        P("PROFILE", { count: 4, length_mm: 5, thickness_mm: 1 }),
        P("THROUGH_CUT", { count: 0, length_mm: 5, thickness_mm: 1 }),
      ],
      "x",
    );
    const rec = profileFirstSegPwRecord(rrect(40, 20, 5), false, true);
    expect(segAt(rec, 3.175)).toBeCloseTo(flownFirstSeg(ops, "THROUGH_CUT"), 2);
  });
});
