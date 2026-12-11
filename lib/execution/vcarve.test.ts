// Unit tests for the V4.16 slices A+B V-carve core in
// lib/execution/toolpaths.ts: the depth-from-width rule, the grid
// medial-axis centerline, buildVCarve pass generation, and the
// flat-bottom clearing (boundary pass + ridge-bounded raster).
// Run: bun test lib/execution/vcarve.test.ts
import { describe, test, expect } from "bun:test";
import {
  vcarveDepthMm, vcarveMaxDepthMm, vcarveFloorMm, vcarveNeedsClearing,
  vcarveCenterline, vcarveFlatRidgeStepMm, buildVCarve,
} from "./toolpaths.ts";
import { fillVCarve } from "./sim_verify.ts";
import { distToLoop, loopPoints } from "../geometry/index.ts";
import { vcarveFlatStats } from "../geometry/offset.ts";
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

  test("wide outline: flat-boundary pass + contours at max depth, nothing skipped", () => {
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
    // No flat tool: the whole flat clears contour-parallel (F4 §4).
    const raster = cut.filter((e) => e.notes[0]?.includes("flat contours"));
    expect(raster.length).toBe(1);
    expect(raster[0].z_bottom_mm).toBeCloseTo(6, 0);
    expect(raster[0].notes[0]).toContain("step 0.1 mm");
    expect(raster[0].notes[0]).toContain("139 passes");
    // No move ever goes below the flat: the tip never gouges it.
    for (const e of cut) {
      for (const m of e.moves) {
        if (m.t === "feed") { expect(m.z).toBeLessThanOrEqual(12); expect(m.z).toBeGreaterThanOrEqual(6); }
      }
    }
    // The contour tip stays inside the flat region (clearance >= R):
    // a feed at hMax outside it would cut below the slope.
    const loop = rectLoop(0, 0, 40, 60);
    const loopPts = loopPoints(loop);
    for (const m of raster[0].moves) {
      if (m.t !== "feed") continue;
      expect(distToLoop({ x: m.x, y: m.y }, loopPts)).toBeGreaterThanOrEqual(6 - 0.01);
    }
  }, 60_000);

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
    expect(cut.filter((e) => e.notes[0]?.includes("flat contours")).length).toBe(1);
    for (const e of cut) {
      for (const m of e.moves) {
        if (m.t === "feed") { expect(m.z).toBeLessThanOrEqual(12); expect(m.z).toBeGreaterThanOrEqual(6); }
      }
    }
  }, 60_000);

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

// ---------------------------------------------------------------- V4.25 F1
// Flat-endmill clearing as a planner optimisation: a wide outline's
// flat region is cleared by a flat endmill (inset by its radius from
// the flat region's boundary) for the interior, plus a V-bit STRIP
// raster over the band the endmill cannot reach (clearance R..R+r_em)
// on the ridge step — keeping a V-bit boundary pass as the finish.
// The strip raster is not optional: a V-bit tip tracing the flat
// boundary leaves the strip at 6+rho (cone geometry, proven by the
// M2 e2e failure: 256 failed probes, worst 3.894 mm), and no
// endmill size can reach it, so the strip needs dense V-bit paths.
// M1 RED (corrected design): the strip raster does not exist yet,
// so the strip assertions fail on the current tree.
describe("buildVCarve flat-endmill clearing (V4.25 F1)", () => {
  const layer = { layer: "VCARVE", operation: "vcarve", part: "P1", start_depth: 0, cut_depth: 12 };
  const plan = { operation: "vcarve", kind: "finish", layer: "VCARVE", tool_id: "T1", allowance_mm: 0, tabs: null };
  const part = { name: "P1", z_top: 12, top_z: 12 };
  // Largest standard endmill that fits a 12 mm V-bit (r 4.7625 <= R 6);
  // the strip it leaves (clearance 6..10.7625) is cut by the V-bit
  // strip raster on the ridge step.
  const flatTool = {
    id: "EM9.53", kind: "endmill", dia_mm: 9.525,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 3, stepover_mm: 3.81,
  };
  const withFlat = { flatTool } as never;

  test("wide outline: flat endmill clears the flat, no V-bit raster, boundary pass stays V-bit", () => {
    // 40x60 rect, 90° 12 mm bit (R = 6, hMax = 6): the flat is z = 6.
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [rectLoop(0, 0, 40, 60)], withFlat);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
    const loop = rectLoop(0, 0, 40, 60);
    const loopPts = loopPoints(loop);
    // The full-flat V-bit raster is gone.
    expect(entries.filter((e) => e.notes[0]?.includes("flat raster")).length).toBe(0);
    // A V-bit strip raster remains over the band the endmill cannot
    // reach (clearance R..R+r_em), on the ridge step.
    const strip = entries.filter((e) => e.notes[0]?.includes("flat strip contours"));
    expect(strip.length).toBe(1);
    expect(strip[0].tool_id).toBe("T1");
    expect(strip[0].z_bottom_mm).toBeCloseTo(6, 0);
    expect(strip[0].notes[0]).toContain("step 0.1 mm");
    expect(strip[0].moves.length).toBeGreaterThan(0);
    // Every strip feed targets a point in the band: the raster's
    // runs are the band, and its connects land on run starts — so
    // no strip feed ever targets the slope (clearance < R) or the
    // endmill's interior. (The connects cross the interior at the
    // flat depth, which is safe; they land in the band.)
    for (const m of strip[0].moves) {
      if (m.t !== "feed") continue;
      const c = distToLoop({ x: m.x, y: m.y }, loopPts);
      expect(c).toBeGreaterThanOrEqual(6 - 0.05);
      expect(c).toBeLessThanOrEqual(6 + 4.7625 + 0.05);
    }
    // One flat-endmill clearing entry at the flat depth.
    const clearing = entries.filter((e) => e.tool_id === "EM9.53");
    expect(clearing.length).toBe(1);
    expect(clearing[0].z_bottom_mm).toBeCloseTo(6, 0);
    expect(clearing[0].notes[0]).toContain("stepover 3.81 mm");
    expect(clearing[0].moves.length).toBeGreaterThan(0);
    // The endmill centre stays inset by its radius from the flat
    // boundary: clearance >= R + r_em (6 + 4.7625), never below the flat.
    for (const m of clearing[0].moves) {
      if (m.t !== "feed") continue;
      expect(m.z).toBeCloseTo(6, 9);
      expect(distToLoop({ x: m.x, y: m.y }, loopPts)).toBeGreaterThanOrEqual(6 + 4.7625 - 0.05);
    }
    // The V-bit boundary pass stays as the finish.
    const boundary = entries.filter((e) => e.notes[0]?.includes("flat-boundary pass"));
    expect(boundary.length).toBe(1);
    expect(boundary[0].tool_id).toBe("T1");
    expect(boundary[0].z_bottom_mm).toBeCloseTo(6, 0);
    // The narrow-end centerline passes are untouched (4 runs, as before).
    const centerline = entries.filter((e) => e.notes[0]?.includes("centerline points"));
    expect(centerline.length).toBe(4);
    for (const e of centerline) {
      for (const m of e.moves) {
        if (m.t === "feed") { expect(m.z).toBeLessThanOrEqual(12); expect(m.z).toBeGreaterThanOrEqual(6); }
      }
    }
  }, 60_000);

  test("tapered outline: endmill raster + V-bit boundary pass on the collapsed offset, centerline untouched", () => {
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [taperLoop], withFlat);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
    expect(entries.filter((e) => e.notes[0]?.includes("flat raster")).length).toBe(0);
    const clearing = entries.filter((e) => e.tool_id === "EM9.53");
    expect(clearing.length).toBe(1);
    expect(clearing[0].z_bottom_mm).toBeCloseTo(6, 0);
    expect(clearing[0].moves.length).toBeGreaterThan(0);
    // The strip raster covers the band the endmill cannot reach —
    // on the taper the flat is mostly band, so the strip is the
    // bulk of the clearing and the endmill raster is a single line.
    const strip = entries.filter((e) => e.notes[0]?.includes("flat strip contours"));
    expect(strip.length).toBe(1);
    expect(strip[0].tool_id).toBe("T1");
    expect(strip[0].z_bottom_mm).toBeCloseTo(6, 0);
    expect(strip[0].moves.length).toBeGreaterThan(0);
    const loopPts = loopPoints(taperLoop);
    for (const m of strip[0].moves) {
      if (m.t !== "feed") continue;
      const c = distToLoop({ x: m.x, y: m.y }, loopPts);
      expect(c).toBeGreaterThanOrEqual(6 - 0.05);
      expect(c).toBeLessThanOrEqual(6 + 4.7625 + 0.05);
    }
    // The boundary pass now exists on the taper: the flat region's
    // boundary is the wide-end lens (offsetLoopAll).
    const boundary = entries.filter((e) => e.notes[0]?.includes("flat-boundary pass"));
    expect(boundary.length).toBe(1);
    expect(boundary[0].tool_id).toBe("T1");
    expect(boundary[0].z_bottom_mm).toBeCloseTo(6, 0);
    // The narrow end still gets its centerline passes.
    expect(entries.filter((e) => e.notes[0]?.includes("centerline points")).length).toBeGreaterThan(0);
    // No move ever goes below the flat.
    for (const e of entries) {
      for (const m of e.moves) {
        if (m.t === "feed") { expect(m.z).toBeLessThanOrEqual(12); expect(m.z).toBeGreaterThanOrEqual(6); }
      }
    }
  }, 60_000);

  test("narrow outline: no flat clearing at all, centerline only", () => {
    // 10x25 rect, half-width 5 < R 6: no wide region, so no flat
    // clearing of either kind — the flat tool changes nothing.
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [rectLoop(105, 70, 115, 95)], withFlat);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
    expect(entries.filter((e) => e.tool_id === "EM9.53").length).toBe(0);
    expect(entries.filter((e) => e.notes[0]?.includes("flat-boundary pass")).length).toBe(0);
    expect(entries.filter((e) => e.notes[0]?.includes("flat raster")).length).toBe(0);
    expect(entries.filter((e) => e.notes[0]?.includes("flat strip contours")).length).toBe(0);
    expect(entries.filter((e) => e.notes[0]?.includes("centerline points")).length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------- V4.25 F4
// Raster cost on large flats (filed: 481 lines for a 40x60 rect at
// 90°). F1 did not collapse it: measured first-hand on the base tree
// (battery_v424f4raster §0), the EM9.525 strip raster on the 40x60
// rect is still 481 lines / 2694 moves / 962 rapids / 18768.6 mm feed
// — identical feed to the pre-F1 full raster, because the side bands
// put runs on every ridge line and the at-depth connects feed across
// the interior. The fix: contour-parallel strip passes — tip paths
// parallel to the boundary at clearance R+step .. R+r_em, one ridge
// step apart in the clearance direction (same 0.05 mm ridge bound),
// 48 passes / 6355.5 mm feed on the rect. M1 RED: the strip entry is
// still the raster on the base tree.
describe("buildVCarve strip contours (V4.25 F4)", () => {
  const layer = { layer: "VCARVE", operation: "vcarve", part: "P1", start_depth: 0, cut_depth: 12 };
  const plan = { operation: "vcarve", kind: "finish", layer: "VCARVE", tool_id: "T1", allowance_mm: 0, tabs: null };
  const part = { name: "P1", z_top: 12, top_z: 12 };
  const flatTool = {
    id: "EM9.53", kind: "endmill", dia_mm: 9.525,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 3, stepover_mm: 3.81,
  };
  const withFlat = { flatTool } as never;
  const feedMm = (moves: { t: string; x: number; y: number; z: number }[]) => {
    let feed = 0;
    for (let i = 1; i < moves.length; i++) {
      if (moves[i]!.t === "feed") {
        feed += Math.hypot(moves[i]!.x - moves[i - 1]!.x, moves[i]!.y - moves[i - 1]!.y, moves[i]!.z - moves[i - 1]!.z);
      }
    }
    return feed;
  };

  test("40x60 rect: 48 contour passes, feed collapses, band respected", () => {
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [rectLoop(0, 0, 40, 60)], withFlat);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
    const strip = entries.filter((e) => e.notes[0]?.includes("flat strip contours"));
    expect(strip.length).toBe(1);
    expect(strip[0]!.tool_id).toBe("T1");
    expect(strip[0]!.notes[0]).toContain("48 passes");
    // Contour-measured (battery_v426passlink §0): feed 6355.500 mm of
    // contour + 6.594 mm of pass links + 1 plunge of 11 mm; the
    // raster it replaces fed 18768.6 mm. Linked at depth: rapid in
    // and out only, one plunge-down for 48 passes.
    expect(feedMm(strip[0]!.moves)).toBeCloseTo(6373.094, 1);
    expect(strip[0]!.moves.filter((m) => m.t === "rapid").length).toBe(2);
    const plungeDowns = strip[0]!.moves.filter((m, i, ms) =>
      m.t === "feed" && i > 0 && ms[i - 1]!.z > m.z).length;
    expect(plungeDowns).toBe(1);
    // 192 contour feeds + 47 link feeds + 1 plunge + 2 rapids.
    expect(strip[0]!.moves.length).toBe(242);
    const loopPts = loopPoints(rectLoop(0, 0, 40, 60));
    for (const m of strip[0]!.moves) {
      if (m.t !== "feed" || m.z !== 6) continue;
      const c = distToLoop({ x: m.x, y: m.y }, loopPts);
      expect(c).toBeGreaterThanOrEqual(6 - 0.05);
      expect(c).toBeLessThanOrEqual(6 + 4.7625 + 0.05);
    }
    // Boundary pass + endmill clearing unchanged.
    expect(entries.filter((e) => e.notes[0]?.includes("flat-boundary pass")).length).toBe(1);
    expect(entries.filter((e) => e.tool_id === "EM9.53").length).toBe(1);
  }, 60_000);

  // V4.26 F4 §4: a split-edge outline (each rect edge in 10
  // collinear segs, same geometry) must not multiply the strip
  // entry's moves — coalesced contours fly the unsplit outline's
  // moves (242 linked: 192 contour feeds + 47 links + plunge +
  // 2 rapids; 336 unlinked), not the base tree's 1564.
  test("split-edge 40x60 rect: strip moves coalesce to the unsplit rect's", () => {
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i < 10; i++) pts.push({ x: i * 4, y: 0 });
    for (let i = 0; i < 10; i++) pts.push({ x: 40, y: i * 6 });
    for (let i = 0; i < 10; i++) pts.push({ x: 40 - i * 4, y: 60 });
    for (let i = 0; i < 10; i++) pts.push({ x: 0, y: 60 - i * 6 });
    const split: Loop = {
      layer: "L", closed: true,
      segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
    };
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [split], withFlat);
    const strip = entries.filter((e) => e.notes[0]?.includes("flat strip contours"));
    expect(strip.length).toBe(1);
    expect(strip[0]!.notes[0]).toContain("48 passes");
    expect(strip[0]!.moves.length).toBe(242);
    expect(feedMm(strip[0]!.moves)).toBeLessThan(7000);
  }, 60_000);

  // V4.26 pass-linking hostile case: the dumbbell fallback family's
  // lobe-to-lobe jump crosses the 8 mm neck at clearance 4 < R=6 —
  // the link guard must reject it (feeding at depth there gouges
  // the slope), so the entry enters twice: 2 plunge-downs, 4 rapids
  // (in/out per entry), while the other 276 links fly at depth.
  test("dumbbell fallback: neck jump not linked, two entries", () => {
    const pts = [
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 16 }, { x: 80, y: 16 },
      { x: 80, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 40 }, { x: 80, y: 40 },
      { x: 80, y: 24 }, { x: 40, y: 24 }, { x: 40, y: 40 }, { x: 0, y: 40 },
    ];
    const loop: Loop = {
      layer: "L", closed: true,
      segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
    };
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [loop]);
    const contours = entries.filter((e) => e.notes[0]?.includes("flat contours"));
    expect(contours.length).toBe(1);
    expect(contours[0]!.notes[0]).toContain("278 passes");
    const moves = contours[0]!.moves;
    expect(moves.filter((m) => m.t === "rapid").length).toBe(4);
    const plungeDowns = moves.filter((m, i, ms) =>
      m.t === "feed" && i > 0 && ms[i - 1]!.z > m.z).length;
    expect(plungeDowns).toBe(2);
  }, 60_000);

  test("120x120 rect: pass count is band/step, not flat height/step", () => {
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [rectLoop(0, 0, 120, 120)], withFlat);
    const strip = entries.filter((e) => e.notes[0]?.includes("flat strip contours"));
    expect(strip.length).toBe(1);
    expect(strip[0]!.notes[0]).toContain("48 passes");
    expect(feedMm(strip[0]!.moves)).toBeLessThan(21000);
  }, 60_000);
});

// ---------------------------------------------------------------- slice C
// V4.16-C: the floor rule, check A's fillVCarve, the shallow-corner
// ridge branch (F5), and the flat raster on a collapsed whole-loop
// offset (the taper defect the fixture exposed).

/** The fixture's tapered outline: wide end 30 mm with a convex arc
 * bulging left through (32,60), narrowing to 8 mm at x = 100.
 * The arc meets each tapered side at a shallow angle — the two
 * feet of a branch point there are ~43° apart, under the old 60°
 * ridge-test angle, so the old centerline missed the branches. */
const taperLoop: Loop = {
  layer: "L",
  closed: true,
  segs: [
    { kind: "line", p1: { x: 40, y: 45 }, p2: { x: 100, y: 56 } },
    { kind: "line", p1: { x: 100, y: 56 }, p2: { x: 100, y: 64 } },
    { kind: "line", p1: { x: 100, y: 64 }, p2: { x: 40, y: 75 } },
    {
      kind: "arc", c: { x: 50.063, y: 60 }, r: 18.063,
      a0: Math.atan2(15, -10.063),
      a1: Math.atan2(-15, -10.063) + 2 * Math.PI,
      ccw: true,
    },
  ],
};

describe("vcarve floor rule (slice C)", () => {
  test("floor is the capped depth below the stock top", () => {
    // 90° bit, dia 12 (hMax 6), stock top 12.
    expect(vcarveFloorMm(3, 90, 12, 12)).toBeCloseTo(9, 9);
    expect(vcarveFloorMm(10, 90, 12, 12)).toBeCloseTo(6, 9);
    expect(vcarveFloorMm(0, 90, 12, 12)).toBe(12);
    // 60° bit, dia 12 (hMax 10.3923): clearance 5 -> depth 8.6603.
    expect(vcarveFloorMm(5, 60, 12, 12)).toBeCloseTo(12 - 8.660254, 5);
    // Clearance past the cap: the floor is the flat, not the cone.
    expect(vcarveFloorMm(10, 60, 12, 12)).toBeCloseTo(12 - 10.392305, 5);
  });
});

describe("fillVCarve (check A, slice C)", () => {
  const mkGrid = () => ({
    nx: 40, ny: 40, pitchMm: 0.5, x0: 0, y0: 0, topMm: 12,
    heights: new Float32Array(1600).fill(12),
  });
  const col = (i: number, j: number) => j * 40 + i;

  test("groove floor follows clearance, capped at hMax, nothing outside", () => {
    // 10x10 rect, 90° 12 mm bit. Column centres are at (i+0.5)*0.5,
    // so (20,20) is (10.25,10.25), clearance 4.75 -> floor 7.25.
    const grid = mkGrid();
    const F = new Float32Array(1600).fill(12);
    const loop = rectLoop(5, 5, 15, 15);
    fillVCarve(grid, F, loop, loopPoints(loop), 90, 12, 12);
    expect(F[col(20, 20)]).toBeCloseTo(7.25, 6); // (10.25,10.25), clearance 4.75
    expect(F[col(10, 20)]).toBeCloseTo(11.75, 6); // (5.25,10.25), clearance 0.25
    expect(F[col(4, 4)]).toBe(12); // (2,2), outside the loop
    expect(F[col(39, 39)]).toBe(12); // (19.75,19.75), outside the loop
  });

  test("wide loop: the floor is the flat at hMax", () => {
    const grid = mkGrid();
    const F = new Float32Array(1600).fill(12);
    const loop = rectLoop(0, 0, 20, 20);
    fillVCarve(grid, F, loop, loopPoints(loop), 90, 12, 12);
    expect(F[col(20, 20)]).toBeCloseTo(6, 6); // (10,10), clearance 10, capped
  });
});

describe("centerline shallow-corner branch (slice C, F5)", () => {
  test("default pitch is 0.125 mm", () => {
    // 0.25 mm left a 0.113 mm check-B extra on the lower arc
    // branch (grid chain ~0.10 mm off the true axis); 0.125 mm
    // halves it to ~0.06 mm.
    expect(vcarveCenterline(taperLoop).pitchMm).toBe(0.125);
  }, 60_000);

  test("arc branches reach the wide-end endpoints", () => {
    const { chains } = vcarveCenterline(taperLoop, 0.25);
    const all = chains.flat();
    // Before the slice-C ridge fix the branches ended at clearance
    // ~8.4, ~8 mm from the endpoints, so both filters were empty.
    const nearTop = all.filter((p) => Math.hypot(p.x - 40, p.y - 75) <= 1.0);
    expect(nearTop.length).toBeGreaterThan(0);
    const nearBottom = all.filter((p) => Math.hypot(p.x - 40, p.y - 45) <= 1.0);
    expect(nearBottom.length).toBeGreaterThan(0);
    // And the main spine still reaches the narrow end.
    const nearNarrow = all.filter((p) => p.x >= 99 && p.y >= 56 && p.y <= 64);
    expect(nearNarrow.length).toBeGreaterThan(0);
  });
});

describe("buildVCarve collapsed-offset flat (slice C)", () => {
  const layer = { layer: "VCARVE", operation: "vcarve", part: "P1", start_depth: 0, cut_depth: 12 };
  const plan = { operation: "vcarve", kind: "finish", layer: "VCARVE", tool_id: "T1", allowance_mm: 0, tabs: null };
  const part = { name: "P1", z_top: 12, top_z: 12 };

  test("tapered outline: boundary lobe + contours, nothing skipped", () => {
    // The taper narrows to 8 mm, so the whole-loop inward offset
    // by R = 6 mm pinches off — before slice C the raster was
    // gated on that offset and the wide end was entirely uncut
    // (0 raster moves + a vcarve_needs_clearing skip). The F4 §4
    // contour family takes the offset's wide-end lobe as its
    // boundary and marches inward from it.
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [taperLoop]);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
    const raster = entries.filter((e) => e.notes[0]?.includes("flat contours"));
    expect(raster.length).toBe(1);
    expect(raster[0].moves.length).toBeGreaterThan(0);
    expect(raster[0].z_bottom_mm).toBeCloseTo(6, 0);
    expect(raster[0].notes[0]).toContain("77 passes");
    expect(entries.filter((e) => e.notes[0]?.includes("flat-boundary pass")).length).toBe(1);
    // The narrow end still gets its centerline passes.
    expect(entries.filter((e) => e.notes[0]?.includes("centerline points")).length).toBeGreaterThan(0);
    // No move ever goes below the flat.
    for (const e of entries) {
      for (const m of e.moves) {
        if (m.t === "feed") { expect(m.z).toBeLessThanOrEqual(12); expect(m.z).toBeGreaterThanOrEqual(6); }
      }
    }
  }, 60_000);

  test("chain ends extend to the narrow-end corner (slice C)", () => {
    // Before the extension the spine ended at (99.5,56.5), ~0.5 mm
    // short of the (100,56) corner, and check B saw a 0.155 mm
    // extra cluster at (99.76,56.17). The extension walks the chain
    // end to ~0.05 mm from the wall. The pin is the distance to the
    // corner itself, not just max x: the direction-only extension
    // walked due east along y = 56.5 past the corner and still
    // reached x >= 99.8 while leaving the wedge uncut.
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [taperLoop]);
    const feeds = entries.flatMap((e) => e.moves).filter((m) => m.t === "feed");
    const nearCorner = feeds.map((m) => Math.hypot(m.x - 100, m.y - 56));
    expect(Math.min(...nearCorner)).toBeLessThanOrEqual(0.3);
    expect(Math.max(...feeds.map((m) => m.x))).toBeGreaterThanOrEqual(99.8);
    // The extension never cuts below the floor it reaches for: no
    // feed anywhere goes below the flat, and the deepest cut is
    // still the spine's, not an extension point's.
    for (const e of entries) {
      for (const m of e.moves) {
        if (m.t === "feed") { expect(m.z).toBeLessThanOrEqual(12); expect(m.z).toBeGreaterThanOrEqual(6); }
      }
    }
  }, 60_000);
});

// ---------------------------------------------------------------- F4 §4
// No-flat-tool fallback contouring (battery_v424f4raster §4 residual):
// without a flat endmill (no standard endmill fits the bit, or a stale
// plan names none) the whole flat still rasters — 40x60 rect 481 lines /
// 1924 moves / 962 rapids / 18768.620 mm feed incl. plunges, 120x120
// 1081 lines / 128660.620 mm (probe §0, base tree). The fallback clears
// contour-parallel instead: boundary lobes at clearance R plus tip
// paths at R+step, R+2step, ... until the lobes vanish (40x60: 139
// passes / 13344.000 mm contour feed), mirroring the F4 strip
// construction. Hostile shapes measured in §0: a circle's direct
// insets vanish past 21 mm (chord-bias validity rejection) and a
// dumbbell's at the exact neck pinch (d = 8), and mitered concave
// corners leave a 1.68 mm ridge pocket on a staircase — the family
// construction must cover all three (split-path lobes at concave
// vertices, skip isolated empty insets, exact-validated single-offset
// rescue, supplement raster where the family leaves a hole).
// M1 RED: the fallback entry is still the raster on the base tree.
describe("buildVCarve fallback contours (F4 §4)", () => {
  const layer = { layer: "VCARVE", operation: "vcarve", part: "P1", start_depth: 0, cut_depth: 12 };
  const plan = { operation: "vcarve", kind: "finish", layer: "VCARVE", tool_id: "T1", allowance_mm: 0, tabs: null };
  const part = { name: "P1", z_top: 12, top_z: 12 };
  const feedMm = (moves: { t: string; x: number; y: number; z: number }[]) => {
    let feed = 0;
    for (let i = 1; i < moves.length; i++) {
      if (moves[i]!.t === "feed") {
        feed += Math.hypot(moves[i]!.x - moves[i - 1]!.x, moves[i]!.y - moves[i - 1]!.y, moves[i]!.z - moves[i - 1]!.z);
      }
    }
    return feed;
  };

  test("40x60 rect, no flat tool: 139 contour passes, no raster", () => {
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [rectLoop(0, 0, 40, 60)]);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
    expect(entries.filter((e) => e.notes[0]?.includes("flat raster")).length).toBe(0);
    const contours = entries.filter((e) => e.notes[0]?.includes("flat contours"));
    expect(contours.length).toBe(1);
    expect(contours[0]!.notes[0]).toContain("139 passes");
    // Linked (V4.26): contour+link feed 13363.516 + 1 plunge of
    // 11 mm, rapid in/out only; the raster it replaces fed
    // 18768.620 with 962 rapids, unlinked contours 278 rapids.
    expect(feedMm(contours[0]!.moves)).toBeCloseTo(13363.516 + 11, 0);
    expect(contours[0]!.moves.filter((m) => m.t === "rapid").length).toBe(2);
    expect(entries.filter((e) => e.notes[0]?.includes("flat-boundary pass")).length).toBe(1);
    // Every contour feed target stays in the flat region.
    const loopPts = loopPoints(rectLoop(0, 0, 40, 60));
    for (const m of contours[0]!.moves) {
      if (m.t !== "feed" || m.z !== 6) continue;
      expect(distToLoop({ x: m.x, y: m.y }, loopPts)).toBeGreaterThanOrEqual(6 - 0.05);
    }
  }, 60_000);

  test("taper, no flat tool: boundary lobe + 77 contour passes, no raster", () => {
    // The taper's whole-loop offset collapses, so the raster path had
    // no boundary pass; the contour family takes the offset's lobe
    // (the F1 construction) and marches it inward.
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [taperLoop]);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
    expect(entries.filter((e) => e.notes[0]?.includes("flat raster")).length).toBe(0);
    expect(entries.filter((e) => e.notes[0]?.includes("flat-boundary pass")).length).toBe(1);
    const contours = entries.filter((e) => e.notes[0]?.includes("flat contours"));
    expect(contours.length).toBe(1);
    expect(contours[0]!.notes[0]).toContain("77 passes");
    // Linked (V4.26): contour+link feed 4419.327 + 1 plunge.
    expect(feedMm(contours[0]!.moves)).toBeCloseTo(4419.327 + 11, 0);
    expect(contours[0]!.moves.filter((m) => m.t === "rapid").length).toBe(2);
  }, 60_000);
});

// F4 §4 supplement, non-empty end-to-end (battery_v426supplemente2e
// §0): an E outline whose two arms are exactly one bit diameter
// wide (12 mm, dia 12) leaves each arm's spine — flat at clearance
// exactly R — farther than one ridge step from every boundary /
// contour pass, so buildVCarve emits the supplement raster entry
// after the contours. Measured first-hand on the base tree:
// supplement 2 lines / feed 35.770 mm horizontal / 2 plunges /
// 32.000 mm across (the connect between arm spines leaves the
// loop, so the second line re-enters from clearance); contours
// 64 passes linked at depth (v426passlink) / feed 4971.988 mm /
// 1 plunge / 0 mm rapids (pre-linking 4935.415 mm / 64 plunges /
// 36.572 mm rapids). The estimator stats price the same
// traversal: feed 5007.758 vs flown 5007.758, across 64.106 vs
// flown 64.106 (contours->supplement jump 32.106 + supplement
// across), plunges 3 == 3 — the gaps are the moves' r3 rounding.
describe("buildVCarve fallback supplement (F4 §4, non-empty)", () => {
  const layer = { layer: "VCARVE", operation: "vcarve", part: "P1", start_depth: 0, cut_depth: 12 };
  const plan = { operation: "vcarve", kind: "finish", layer: "VCARVE", tool_id: "T1", allowance_mm: 0, tabs: null };
  const part = { name: "P1", z_top: 12, top_z: 12 };
  const eshape: Loop = {
    layer: "L", closed: true,
    segs: ([
      [0, 0], [24, 0], [24, 4], [48, 4], [48, 16], [24, 16],
      [24, 36], [48, 36], [48, 48], [24, 48], [24, 52], [0, 52],
    ] as [number, number][]).map(([x, y], i, pts) => {
      const [x2, y2] = pts[(i + 1) % pts.length]!;
      return { kind: "line" as const, p1: { x, y }, p2: { x: x2, y: y2 } };
    }),
  };
  type Move = { t: string; x: number; y: number; z: number };
  const horiz = (moves: Move[]) => {
    let feed = 0, plunges = 0, rapid = 0;
    for (let i = 1; i < moves.length; i++) {
      const a = moves[i - 1]!, b = moves[i]!;
      const dh = Math.hypot(b.x - a.x, b.y - a.y);
      if (b.t === "feed") {
        feed += dh;
        if (b.z < a.z - 1e-9 && dh < 1e-9) plunges++;
      } else rapid += dh;
    }
    return { feed, plunges, rapid };
  };

  test("E-shape exact-width arms: supplement entry flown, stats == flown", () => {
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [eshape]);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
    const boundary = entries.filter((e) => e.notes[0]?.includes("flat-boundary pass"));
    const contours = entries.filter((e) => e.notes[0]?.includes("flat contours"));
    const supplement = entries.filter((e) => e.notes[0]?.includes("flat supplement raster"));
    expect(boundary.length).toBe(1);
    expect(contours.length).toBe(1);
    expect(contours[0]!.notes[0]).toContain("65 passes");
    // The manifest entry: one supplement raster, after the contours.
    expect(supplement.length).toBe(1);
    expect(supplement[0]!.notes[0]).toContain("2 lines");
    expect(entries.indexOf(supplement[0]!)).toBeGreaterThan(entries.indexOf(contours[0]!));
    const cs = horiz(contours[0]!.moves);
    const ss = horiz(supplement[0]!.moves);
    expect(ss.feed).toBeCloseTo(35.770, 2);
    expect(ss.plunges).toBe(2);
    expect(ss.rapid).toBeCloseTo(32.0, 2);
    expect(supplement[0]!.moves.length).toBe(8);
    // Supplement feeds run at the flat depth along the arm spines.
    for (const m of supplement[0]!.moves) {
      if (m.t === "feed" && m.z === 6) {
        expect([10, 42]).toContain(m.y);
      }
    }
    // Stats == flown (r3 move rounding only).
    const stats = vcarveFlatStats(eshape, 6, 0.1);
    const jump = Math.hypot(
      supplement[0]!.moves[0]!.x - contours[0]!.moves[contours[0]!.moves.length - 1]!.x,
      supplement[0]!.moves[0]!.y - contours[0]!.moves[contours[0]!.moves.length - 1]!.y,
    );
    expect(jump).toBeCloseTo(32.106, 2);
    expect(Math.abs(cs.feed + ss.feed - stats.feedMm)).toBeLessThan(0.01);
    expect(cs.plunges + ss.plunges).toBe(stats.plunges);
    expect(Math.abs(cs.rapid + jump + ss.rapid - stats.acrossMm)).toBeLessThan(0.01);
    expect(stats.lines).toBe(67);
  }, 60_000);
});

// v426vcarverasterstep: the flat-endmill raster runs on
// flatTool.stepover_mm. A validated stepover_pct near 0 rounds
// (makeEndmill, 3dp) to a tiny or zero stepover_mm, and a stored
// plan tool can carry any value: the generator walked h/step
// lines unbounded (0 = infinite loop; negative/NaN/Infinity
// invented 2 boundary lines), while the stats raster mirror is
// capped at 2000 lines (v426vcarvetinystep). The generator must
// cap identically so flown == priced.
describe("buildVCarve flat raster stepover cap (v426vcarverasterstep)", () => {
  const layer = { layer: "VCARVE", operation: "vcarve", part: "P1", start_depth: 0, cut_depth: 12 };
  const plan = { operation: "vcarve", kind: "finish", layer: "VCARVE", tool_id: "T1", allowance_mm: 0, tabs: null };
  const part = { name: "P1", z_top: 12, top_z: 12 };
  const flatAt = (stepover_mm: number) => ({
    flatTool: {
      id: "EM9.53", kind: "endmill", dia_mm: 9.525,
      feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
      stepdown_mm: 3, stepover_mm,
    },
  }) as never;
  const clearingLines = (stepover: number): number => {
    const entries = buildVCarve(layer, plan, vbit(90, 12), part, 17, [rectLoop(0, 0, 60, 40)], flatAt(stepover));
    const clearing = entries.filter((e) => e.tool_id === "EM9.53");
    if (!clearing.length) return 0;
    return Number(/, (\d+) lines/.exec(clearing[0]!.notes[0]!)![1]);
  };

  test("tiny positive stepover is capped at 2000 lines", () => {
    // Base: stepover 0.005 walks 40/0.005 grid lines, ~3696 with
    // runs. Capped effective step = height/2000 = 0.02.
    const lines = clearingLines(0.005);
    expect(lines).toBeGreaterThan(0);
    expect(lines).toBeLessThanOrEqual(2005);
  }, 120_000);

  test("zero and near-zero stepover return bounded, never hang", () => {
    // Base: stepover 0 is ceil(h/0) = Infinity iterations (probe
    // timeout); 1e-9 likewise. Zero invents no raster; a tiny
    // positive stepover caps like 0.005 above.
    expect(clearingLines(0)).toBe(0);
    const lines = clearingLines(1e-9);
    expect(lines).toBeGreaterThan(0);
    expect(lines).toBeLessThanOrEqual(2005);
  }, 120_000);

  test("degenerate stepover invents no raster lines", () => {
    // Base: -1 / NaN / Infinity each invented 2 boundary lines.
    for (const s of [-1, NaN, Infinity]) expect(clearingLines(s)).toBe(0);
  }, 120_000);

  test("legit stepover unchanged, stats mirror, repeat byte-identical (cross-shift)", () => {
    const run = () => buildVCarve(layer, plan, vbit(90, 12), part, 17, [rectLoop(0, 0, 60, 40)], flatAt(3.81));
    const a = run();
    const clearing = a.filter((e) => e.tool_id === "EM9.53");
    expect(clearing.length).toBe(1);
    expect(clearing[0]!.notes[0]).toContain("stepover 3.81 mm, 7 lines");
    const stats = vcarveFlatStats(rectLoop(0, 0, 60, 40), 6, 3.81, { rasterInsetMm: 6 + 4.7625, boundaryLobes: true });
    expect(stats.lines).toBe(7);
    // Cross-shift: a repeat plan (state carried across runs)
    // emits byte-identical entries.
    expect(JSON.stringify(run())).toBe(JSON.stringify(a));
  }, 120_000);
});
