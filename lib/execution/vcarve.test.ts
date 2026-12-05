// Unit tests for the V4.16 slices A+B V-carve core in
// lib/execution/toolpaths.ts: the depth-from-width rule, the grid
// medial-axis centerline, buildVCarve pass generation, and the
// flat-bottom clearing (boundary pass + ridge-bounded raster).
// Run: bun test lib/execution/vcarve.test.ts
import { describe, test, expect } from "bun:test";
import {
  vcarveDepthMm, vcarveMaxDepthMm, vcarveNeedsClearing,
  vcarveCenterline, vcarveFlatRidgeStepMm, buildVCarve,
} from "./toolpaths.ts";
import { distToLoop, loopPoints } from "../geometry/index.ts";
import type { Loop } from "../geometry/index.ts";

const rectLoop = (x0: number, y0: number, x1: number, y1: number): Loop => ({
  layer: "L",
  closed: true,
  segs: [
    { kind: "line", p1: { x: x0, y: y0 }, p2: { x: x1, y: y0 } },
    { kind: "line", p1: { x: x1, y: y0 }, p2: { x: x1, y: y1 } },
    { kind: "line", p1: { x: x1, y: y1 }, p2: { x: x0, y: y1 } },
    { kind: "line", p1: { x: x0, y: y1 }, p2: { x: x0, y: y0 } },
  ],
});

const triLoop: Loop = {
  layer: "L",
  closed: true,
  segs: [
    { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } },
    { kind: "line", p1: { x: 40, y: 0 }, p2: { x: 0, y: 30 } },
    { kind: "line", p1: { x: 0, y: 30 }, p2: { x: 0, y: 0 } },
  ],
};

const vbit = (angleDeg: number, diaMm: number) => ({
  id: "T1", kind: "v-bit", dia_mm: diaMm,
  feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000,
  stepdown_mm: 1, stepover_mm: 1, angle_deg: angleDeg,
});

describe("vcarve depth rule", () => {
  test("90° bit: depth equals half-width", () => {
    expect(vcarveDepthMm(5, 90)).toBeCloseTo(5, 9);
    expect(vcarveDepthMm(0, 90)).toBe(0);
    expect(vcarveDepthMm(10, 90)).toBeCloseTo(10, 9);
  });

  test("60° bit sinks deeper, 120° bit shallower, for the same width", () => {
    // h = (w/2)/tan(θ/2): 60° -> 5/tan30 = 8.6603; 120° -> 3/tan60 = 1.7321.
    expect(vcarveDepthMm(5, 60)).toBeCloseTo(8.660254, 5);
    expect(vcarveDepthMm(3, 120)).toBeCloseTo(1.732051, 5);
  });

  test("max depth is the full-diameter depth", () => {
    expect(vcarveMaxDepthMm(90, 12)).toBeCloseTo(6, 9);
    expect(vcarveMaxDepthMm(60, 12)).toBeCloseTo(10.392305, 5);
  });

  test("needs clearing exactly when half-width reaches the bit radius", () => {
    expect(vcarveNeedsClearing(6, 12)).toBe(true);
    expect(vcarveNeedsClearing(5.999, 12)).toBe(false);
    expect(vcarveNeedsClearing(10, 12)).toBe(true);
    expect(vcarveNeedsClearing(0, 12)).toBe(false);
  });

  test("invalid angles, widths, diameters throw", () => {
    expect(() => vcarveDepthMm(5, 0)).toThrow();
    expect(() => vcarveDepthMm(5, 180)).toThrow();
    expect(() => vcarveDepthMm(5, Number.NaN)).toThrow();
    expect(() => vcarveDepthMm(-1, 90)).toThrow();
    expect(() => vcarveMaxDepthMm(90, 0)).toThrow();
    expect(() => vcarveNeedsClearing(5, 0)).toThrow();
  });
});

describe("vcarve centerline", () => {
  test("rectangle spine: midline at half the short side, clearance = half-width", () => {
    const { chains } = vcarveCenterline(rectLoop(0, 0, 20, 60), 0.5);
    expect(chains.length).toBeGreaterThan(0);
    const all = chains.flat();
    // Spine points near x=10, mid-height, clearance 10.
    const spine = all.filter((p) => Math.abs(p.x - 10) <= 0.5 && p.y >= 20 && p.y <= 40);
    expect(spine.length).toBeGreaterThan(0);
    for (const p of spine) expect(p.clearance).toBeCloseTo(10, 0);
    // Nothing hugs the boundary: every ridge point clears it by a pitch.
    for (const p of all) expect(p.clearance).toBeGreaterThanOrEqual(0.5);
  });

  test("right triangle: bisectors meet at the incenter, clearance = inradius", () => {
    // Incenter (10,10), inradius A/s = 600/60 = 10.
    const { chains } = vcarveCenterline(triLoop, 0.5);
    expect(chains.length).toBeGreaterThan(0);
    const all = chains.flat();
    const near = all.filter((p) => Math.hypot(p.x - 10, p.y - 10) <= 1.0);
    expect(near.length).toBeGreaterThan(0);
    // The incenter itself is a ridge point at the inradius; points
    // up to 1 mm away along a bisector legitimately read down to
    // ~9.3, so pin the max, not every point.
    expect(Math.max(...near.map((p) => p.clearance))).toBeCloseTo(10, 0);
    for (const p of near) expect(p.clearance).toBeGreaterThanOrEqual(9.0);
  });
});

describe("buildVCarve", () => {
  const layer = { layer: "VCARVE", operation: "vcarve", part: "P1", start_depth: 0, cut_depth: 12 };
  const plan = { operation: "vcarve", kind: "finish", layer: "VCARVE", tool_id: "T1", allowance_mm: 0, tabs: null };
  const part = { name: "P1", z_top: 12, top_z: 12 };

  test("rectangle: one finish entry, tip Z follows the depth rule, nothing skipped", () => {
    const entries = buildVCarve(layer, plan, vbit(90, 25), part, 17, [rectLoop(0, 0, 20, 60)]);
    const cut = entries.filter((e) => e.moves.length > 0);
    expect(cut.length).toBeGreaterThan(0);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
    const e0 = cut[0];
    expect(e0.operation).toBe("vcarve");
    expect(e0.pass.kind).toBe("finish");
    expect(e0.moves[0]).toEqual({ t: "rapid", x: expect.any(Number), y: expect.any(Number), z: 17 });
    // Tip Z = surface 12 − depth; deepest = 12 − 10 = 2 (90° bit, clearance 10).
    const tipZs = e0.moves.filter((m) => m.t === "feed").map((m) => m.z);
    expect(Math.min(...tipZs)).toBeCloseTo(2, 0);
    for (const z of tipZs) { expect(z).toBeLessThanOrEqual(12); expect(z).toBeGreaterThanOrEqual(2); }
    expect(e0.z_top_mm).toBe(12);
    expect(e0.z_bottom_mm).toBeCloseTo(2, 0);
  });

  test("wide outline: flat-boundary pass + raster at max depth, nothing skipped", () => {
    // 40x60 rect, 90° 12 mm bit (R = 6, hMax = 6): the outline is
    // wider than the bit at full depth, so slice B clears the flat
    // instead of slice A's skip. The flat is z = 12 − 6 = 6.
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [rectLoop(0, 0, 40, 60)]);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
    const cut = entries.filter((e) => e.moves.length > 0);
    expect(cut.length).toBeGreaterThan(0);
    const boundary = cut.filter((e) => e.notes[0]?.includes("flat-boundary pass"));
    expect(boundary.length).toBe(1);
    expect(boundary[0].z_bottom_mm).toBeCloseTo(6, 0);
    const raster = cut.filter((e) => e.notes[0]?.includes("flat raster"));
    expect(raster.length).toBe(1);
    expect(raster[0].z_bottom_mm).toBeCloseTo(6, 0);
    expect(raster[0].notes[0]).toContain("step 0.1 mm");
    // No move ever goes below the flat: the tip never gouges it.
    for (const e of cut) {
      for (const m of e.moves) {
        if (m.t === "feed") { expect(m.z).toBeLessThanOrEqual(12); expect(m.z).toBeGreaterThanOrEqual(6); }
      }
    }
    // The raster tip stays inside the flat region (clearance >= R):
    // a feed at hMax outside it would cut below the slope.
    const loop = rectLoop(0, 0, 40, 60);
    const loopPts = loopPoints(loop);
    for (const m of raster[0].moves) {
      if (m.t !== "feed") continue;
      expect(distToLoop({ x: m.x, y: m.y }, loopPts)).toBeGreaterThanOrEqual(6 - 0.01);
    }
  });

  test("ridge step is 2 * 0.05 * tan(θ/2)", () => {
    expect(vcarveFlatRidgeStepMm(90)).toBeCloseTo(0.1, 9);
    expect(vcarveFlatRidgeStepMm(60)).toBeCloseTo(2 * 0.05 * Math.tan(Math.PI / 6), 9);
    expect(vcarveFlatRidgeStepMm(120)).toBeCloseTo(2 * 0.05 * Math.tan(Math.PI / 3), 9);
  });

  test("tapered outline: narrow ends get centerline passes, wide middle gets clearing", () => {
    // Right triangle (inradius 10) with a 90° 12 mm bit (R = 6):
    // the incenter region is wide (clearance 10), the corners narrow.
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [triLoop]);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
    const cut = entries.filter((e) => e.moves.length > 0);
    expect(cut.filter((e) => e.notes[0]?.includes("centerline points")).length).toBeGreaterThan(0);
    expect(cut.filter((e) => e.notes[0]?.includes("flat-boundary pass")).length).toBe(1);
    expect(cut.filter((e) => e.notes[0]?.includes("flat raster")).length).toBe(1);
    for (const e of cut) {
      for (const m of e.moves) {
        if (m.t === "feed") { expect(m.z).toBeLessThanOrEqual(12); expect(m.z).toBeGreaterThanOrEqual(6); }
      }
    }
  });

  test("non-V-bit tool fails with tool_not_vbit", () => {
    const flat = { ...vbit(90, 25), kind: "endmill" };
    delete (flat as Record<string, unknown>).angle_deg;
    let code = "";
    try {
      buildVCarve(layer, plan, flat as never, part, 17, [rectLoop(0, 0, 20, 60)]);
    } catch (e) {
      code = (e as { code?: string }).code ?? "";
    }
    expect(code).toBe("tool_not_vbit");
  });
});
