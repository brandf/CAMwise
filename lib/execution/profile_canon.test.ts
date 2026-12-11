// v426profilecanon: profile/through-cut contours and island
// contours must not start at the loop origin. Rotating the
// outline start vertex (same geometry, same estimator record)
// rotated the through-cut contour, the island contour entry and
// (via farthestPoint's first-in-traversal tie-break) the outer
// profile lead-in, so entry points, rapids and move sequences
// depended on where the CAD wire happened to start
// (wholeringcanon §4.2; census on 92adf0bd, EM6.35 depth6:
// through-cut chamfer flown spread 0.008 s / every hash distinct,
// pocket island rect spread 0.412 s, finish island 0.382 s,
// outer profile seconds invariant but 2-4 distinct hashes per
// shape, split vertex shifting the lead-in approach point).
// Contours are canonicalized in toolpaths.ts (split collinear/
// co-arc pairs merged wrap-safely, rotated to the
// lexicographically smallest segment start, full circle at its
// east point); the outer profile then rotates to its farthest
// point from that canonical traversal, so the lead-in anchor is
// a function of the geometry alone. Estimator untouched: its
// entry anchors now price one known phase instead of a spread.
//
// Run: bun test lib/execution/profile_canon.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope, buildPocket } from "./toolpaths.ts";
import type { Loop } from "../geometry/index.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426profilecanon-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

type Pt = [number, number];
const SHAPES: Record<string, Pt[]> = {
  rect: [[0, 0], [60, 0], [60, 40], [0, 40]],
  chamfer: [[0, 0], [40, 0], [60, 20], [60, 40], [20, 40], [0, 20]],
  hex: [[15, 0], [45, 0], [60, 20], [45, 40], [15, 40], [0, 20]],
  trap: [[10, 0], [50, 0], [60, 40], [0, 40]],
};
const rot = (pts: Pt[], k: number): Pt[] =>
  pts.map((_, i) => pts[(i + k) % pts.length]!);

function lw(layer: string, pts: Pt[]): string {
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
}
type Move = { t: string; x: number; y: number; z: number };
function flownSec(moves: Move[]): number {
  let sec = 0;
  let prev: Move | null = null;
  for (const m of moves) {
    if (prev) {
      const dxy = Math.hypot(m.x - prev.x, m.y - prev.y);
      const dz = Math.abs(m.z - prev.z);
      sec += m.t === "rapid" ? Math.hypot(dxy, dz) / 50
        : dxy < 1e-9 ? dz / 10 : Math.hypot(dxy, dz) / 30;
    }
    prev = m;
  }
  return sec;
}
function profile(layer: string, pts: Pt[], tabs: unknown = null, allowance = 0) {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lw(layer, pts)}  0\nENDSEC\n  0\nEOF\n`);
  const job = {
    job_version: 3, job_id: "profile-canon", config_snapshot: {}, z_top: 10,
    parts: [{ name: "P", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 100, y: 80, thickness: 10 },
    layers: [{ layer, operation: "profile", part: "P", start_depth: 0, cut_depth: 6,
      floor_z: 4, est: { depth_mm: 6, area_mm2: 2400, min_width_mm: 40, perimeter_mm: 200 } }],
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
      layers: [{ operation: "profile", kind: "rough", layer, tool_id: "EM6.35", allowance_mm: allowance, tabs }] }] },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  const env = toolpathsEnvelope(dir) as unknown as {
    ok: boolean; error?: string;
    toolpaths?: { operations: { moves: Move[]; tabs: unknown }[] };
  };
  expect(env.ok).toBe(true);
  const ops = env.toolpaths!.operations;
  return {
    sec: ops.reduce((a, o) => a + flownSec(o.moves), 0),
    moves: ops.map((o) => o.moves),
    tabs: ops.map((o) => o.tabs),
  };
}

function loopFromPts(pts: Pt[]): Loop {
  return {
    layer: "P", closed: true,
    segs: pts.map(([a, b], i) => {
      const [c, d] = pts[(i + 1) % pts.length]!;
      return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
    }),
  };
}
function pocketIsland(isl: Loop, finish = false, grain?: "x" | "y") {
  const outer: Pt[] = [[0, 0], [80, 0], [80, 60], [0, 60]];
  const entries = buildPocket(
    { layer: "P", operation: "pocket", part: "P", start_depth: 0, cut_depth: 6, floor_z: 4 } as never,
    { operation: "pocket", kind: finish ? "finish" : "rough", layer: "P", tool_id: "EM6.35", allowance_mm: 0, tabs: null } as never,
    { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 } as never,
    { name: "P", z_top: 10, top_z: 10 } as never,
    15,
    [loopFromPts(outer), isl],
    undefined,
    grain ?? null,
  );
  return {
    sec: entries.reduce((a, e) => a + flownSec(e.moves as Move[]), 0),
    moves: entries.map((e) => e.moves),
  };
}

describe("profile/island contours are outline-origin invariant (v426profilecanon)", () => {
  for (const layer of ["PROFILE", "THROUGH_CUT"]) {
    for (const [name, pts] of Object.entries(SHAPES)) {
      test(`${layer} ${name}: every rotation gives identical moves`, () => {
        const base = profile(layer, pts);
        expect(base.moves.flat().length).toBeGreaterThan(0);
        for (let k = 1; k < pts.length; k++) {
          const r = profile(layer, rot(pts, k));
          expect(r.moves).toEqual(base.moves);
          expect(r.sec).toBe(base.sec);
        }
      });
    }
  }

  test("split vertex on a long edge is identical (outer + through)", () => {
    const pts = SHAPES.chamfer!;
    for (const t of [0.3, 0.5, 0.77]) {
      const mid: Pt = [40 * t, 0];
      const split: Pt[] = [pts[0]!, mid, ...pts.slice(1)];
      // Origin at the split vertex too.
      const splitRot: Pt[] = [mid, ...pts.slice(1), pts[0]!];
      for (const layer of ["PROFILE", "THROUGH_CUT"]) {
        expect(profile(layer, split).moves).toEqual(profile(layer, pts).moves);
        expect(profile(layer, splitRot).moves).toEqual(profile(layer, pts).moves);
      }
    }
  });

  test("tabbed outer profile: rotations identical incl. tab positions", () => {
    const tabs = { count: 4, length_mm: 5, thickness_mm: 1 };
    for (const pts of Object.values(SHAPES)) {
      const base = profile("PROFILE", pts, tabs);
      for (let k = 1; k < pts.length; k++) {
        const r = profile("PROFILE", rot(pts, k), tabs);
        expect(r.moves).toEqual(base.moves);
        expect(r.tabs).toEqual(base.tabs);
      }
    }
  });

  test("allowance finish contour: rotations identical (outer + through)", () => {
    const pts = SHAPES.chamfer!;
    for (const layer of ["PROFILE", "THROUGH_CUT"]) {
      const base = profile(layer, pts, null, 0.5);
      for (let k = 1; k < pts.length; k++) {
        expect(profile(layer, rot(pts, k), null, 0.5).moves).toEqual(base.moves);
      }
    }
  });

  test("canonical flown stays inside the prior rotation range", () => {
    // Census ranges on 92adf0bd (see header): the canonical phase
    // is one of the rotations, never a new traversal length class.
    const through = profile("THROUGH_CUT", SHAPES.chamfer!);
    expect(through.sec).toBeGreaterThanOrEqual(16.971 - 0.001);
    expect(through.sec).toBeLessThanOrEqual(16.979 + 0.001);
    const outer = profile("PROFILE", SHAPES.rect!);
    expect(outer.sec).toBeCloseTo(23.901, 3);
    // Through-cut rect starts at the inset SW corner (lex smallest).
    const tc = profile("THROUGH_CUT", SHAPES.rect!);
    expect(tc.moves[0]![0]).toMatchObject({ x: 3.175, y: 3.175 });
  });

  for (const finish of [false, true]) {
    test(`pocket island contour (${finish ? "finish" : "rough"}): island rotations identical`, () => {
      const isl: Pt[] = [[35, 25], [43, 25], [47, 29], [47, 35], [37, 35], [33, 31]];
      const base = pocketIsland(loopFromPts(isl), finish);
      expect(base.moves.flat().length).toBeGreaterThan(0);
      for (let k = 1; k < isl.length; k++) {
        const r = pocketIsland(loopFromPts(rot(isl, k)), finish);
        expect(r.moves).toEqual(base.moves);
        expect(r.sec).toBe(base.sec);
      }
    });
  }

  test("pocket island circle: co-arc split origins identical", () => {
    const arcLoop = (splits: number[]): Loop => ({
      layer: "P", closed: true,
      segs: splits.map((a0, i) => ({
        kind: "arc" as const, c: { x: 40, y: 30 }, r: 8,
        a0, a1: splits[(i + 1) % splits.length]! > a0
          ? splits[(i + 1) % splits.length]!
          : splits[(i + 1) % splits.length]! + 2 * Math.PI,
        ccw: true,
      })),
    });
    const q = Math.PI / 2;
    const base = pocketIsland(arcLoop([0, q, 2 * q, 3 * q]));
    expect(pocketIsland(arcLoop([q, 2 * q, 3 * q, 4 * q])).moves).toEqual(base.moves);
    expect(pocketIsland(arcLoop([0.7, 0.7 + q, 0.7 + 2 * q, 0.7 + 3 * q])).moves).toEqual(base.moves);
  });

  test("conventional-direction island (grain) rotations identical", () => {
    const isl: Pt[] = [[35, 25], [45, 25], [45, 35], [35, 35]];
    const base = pocketIsland(loopFromPts(isl), false, "x");
    for (let k = 1; k < isl.length; k++) {
      expect(pocketIsland(loopFromPts(rot(isl, k)), false, "x").moves).toEqual(base.moves);
    }
  });

  test("hostile duplicate consecutive vertex: finite, cuts, rotation-invariant", () => {
    // The outward offsetter turns the duplicated corner into a
    // mitered join (no corner arc), so the outer/island contour
    // geometry itself differs from the clean rect — that is the
    // offsetter's hostile form, not origin dependence. What this
    // slice pins: finite, cuts, and identical under rotation.
    // The inward through-cut offset is byte-identical to clean.
    const dup: Pt[] = [[0, 0], [60, 0], [60, 0], [60, 40], [0, 40]];
    const f = profile("PROFILE", dup);
    expect(Number.isFinite(f.sec)).toBe(true);
    expect(f.moves.flat().length).toBeGreaterThan(0);
    for (let k = 1; k < dup.length; k++) {
      expect(profile("PROFILE", rot(dup, k)).moves).toEqual(f.moves);
    }
    expect(profile("THROUGH_CUT", dup).moves)
      .toEqual(profile("THROUGH_CUT", SHAPES.rect!).moves);
    const islDup: Pt[] = [[35, 25], [45, 25], [45, 25], [45, 35], [35, 35]];
    const base = pocketIsland(loopFromPts(islDup));
    expect(Number.isFinite(base.sec)).toBe(true);
    for (let k = 1; k < islDup.length; k++) {
      expect(pocketIsland(loopFromPts(rot(islDup, k))).moves).toEqual(base.moves);
    }
  });

  test("cross-shift: JSON round-trip of island loop, then rotation, identical", () => {
    const isl: Pt[] = [[35, 25], [43, 25], [47, 29], [47, 35], [37, 35], [33, 31]];
    const revived = JSON.parse(JSON.stringify(loopFromPts(rot(isl, 2)))) as Loop;
    expect(pocketIsland(revived).moves).toEqual(pocketIsland(loopFromPts(isl)).moves);
    // No state carried: a second call repeats exactly.
    expect(pocketIsland(loopFromPts(isl)).moves)
      .toEqual(pocketIsland(loopFromPts(isl)).moves);
  });
});
