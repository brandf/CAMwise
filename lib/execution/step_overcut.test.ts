// F13 step-boundary overcut (V4.26 gadget circles follow-up — the
// V4 half of the V3 F13 work, Dec 2, 2026): a pocket edge shared
// with a deeper removal region is overcut by up to the tool radius
// so the tool's cutting edge sweeps the step corner clean instead
// of leaving the round tool's fillet (Brandon, live use Dec 1,
// 2026). An edge adjacent to solid part material gets NO overcut.
// The annular case is the island rule: the shared boundary (the
// blue circle) is the deeper annular pocket's ISLAND loop, so the
// deeper region is outer-minus-islands and the march stops at the
// annulus's far wall (the orange circle), never past it.
//
// On base da40081 the lib has no F13 at all: no stepOvercutOffsets,
// pocketRings takes no deeper regions, offsetLoop has no
// per-segment form and returns null on a two-semicircle circle
// (the sweep-fix matches arcs by centre+radius). These tests pin
// the ported behaviour; the any-casts keep tsc green while the
// behaviour is absent (the F1 M1 pattern).
import { describe, test, expect } from "bun:test";
import * as tp from "./toolpaths.ts";
import { offsetLoop, loopPoints } from "../geometry/index.ts";
import type { Loop, Pt, Seg } from "../geometry/index.ts";

type StepDeeperRegion = { name: string; pts: Pt[]; islands?: Pt[][] };
type StepOvercut = { segs: Seg[]; overcutDepth: number[]; into: string[] };
const stepOvercutOffsets = (tp as unknown as {
  stepOvercutOffsets?: (loop: Loop, deeper: StepDeeperRegion[], toolR: number) => StepOvercut;
}).stepOvercutOffsets;
const buildPocket = (tp as unknown as {
  buildPocket?: (...args: unknown[]) => { moves: { t: string; x: number; y: number; z: number }[]; notes: string[] }[];
}).buildPocket;

const TOOL_R = 3.175; // EM6.35

function rectLoop(x0: number, y0: number, x1: number, y1: number, layer = "L"): Loop {
  return {
    layer,
    closed: true,
    segs: [
      { kind: "line", p1: { x: x0, y: y0 }, p2: { x: x1, y: y0 } },
      { kind: "line", p1: { x: x1, y: y0 }, p2: { x: x1, y: y1 } },
      { kind: "line", p1: { x: x1, y: y1 }, p2: { x: x0, y: y1 } },
      { kind: "line", p1: { x: x0, y: y1 }, p2: { x: x0, y: y0 } },
    ],
  };
}

function rectRegion(name: string, x0: number, y0: number, x1: number, y1: number): StepDeeperRegion {
  return { name, pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] };
}

function depthOn(segs: Seg[], overcutDepth: number[], y: number, x0: number, x1: number): number | null {
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!;
    if (s.kind !== "line") continue;
    if (Math.abs(s.p1.y - y) > 1e-9 || Math.abs(s.p2.y - y) > 1e-9) continue;
    const lo = Math.min(s.p1.x, s.p2.x), hi = Math.max(s.p1.x, s.p2.x);
    if (Math.abs(lo - x0) < 0.05 && Math.abs(hi - x1) < 0.05) return overcutDepth[i]!;
  }
  return null;
}

function circlePts(cx: number, cy: number, r: number, n = 120): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

function circleLoop(cx: number, cy: number, r: number, layer = "L"): Loop {
  return { layer, closed: true, segs: [{ kind: "arc", c: { x: cx, y: cy }, r, a0: 0, a1: 2 * Math.PI, ccw: true }] };
}

function annularRegion(name: string, cx: number, cy: number, rIn: number, rOut: number): StepDeeperRegion {
  return { name, pts: circlePts(cx, cy, rOut), islands: [circlePts(cx, cy, rIn)] };
}

describe("F13 stepOvercutOffsets", () => {
  test("shared edge with full extent overcuts to the edge (depth 0)", () => {
    expect(stepOvercutOffsets).toBeDefined();
    const oc = stepOvercutOffsets!(rectLoop(0, 0, 20, 10), [rectRegion("deep", 0, -10, 20, 0)], TOOL_R);
    expect(oc.into).toEqual(["deep"]);
    expect(depthOn(oc.segs, oc.overcutDepth, 0, TOOL_R, 20 - TOOL_R)).toBeCloseTo(0, 2);
    expect(depthOn(oc.segs, oc.overcutDepth, 0, 0, TOOL_R)).toBe(Infinity);
    expect(depthOn(oc.segs, oc.overcutDepth, 0, 20 - TOOL_R, 20)).toBe(Infinity);
  });

  test("no deeper region means no overcut anywhere", () => {
    const oc = stepOvercutOffsets!(rectLoop(0, 0, 20, 10), [], TOOL_R);
    expect(oc.overcutDepth.every((d) => d === Infinity)).toBe(true);
    expect(oc.into).toEqual([]);
  });

  test("overcut is capped by the deeper region's extent", () => {
    const oc = stepOvercutOffsets!(rectLoop(0, 0, 20, 10), [rectRegion("deep", 0, -1, 20, 0)], TOOL_R);
    expect(depthOn(oc.segs, oc.overcutDepth, 0, TOOL_R, 20 - TOOL_R)).toBeCloseTo(TOOL_R - 1, 2);
    expect(oc.into).toEqual(["deep"]);
  });

  test("a shared interval shorter than two radii cannot overcut", () => {
    const oc = stepOvercutOffsets!(rectLoop(0, 0, 20, 10), [rectRegion("deep", 5, -10, 8, 0)], TOOL_R);
    expect(oc.overcutDepth.every((d) => d === Infinity)).toBe(true);
    expect(oc.into).toEqual([]);
  });

  test("partial sharing splits the edge at the shared interval", () => {
    const oc = stepOvercutOffsets!(rectLoop(0, 0, 20, 10), [rectRegion("deep", 5, -10, 15, 0)], TOOL_R);
    expect(depthOn(oc.segs, oc.overcutDepth, 0, 5 + TOOL_R, 15 - TOOL_R)).toBeCloseTo(0, 2);
    expect(depthOn(oc.segs, oc.overcutDepth, 0, 0, 5)).toBe(Infinity);
    expect(depthOn(oc.segs, oc.overcutDepth, 0, 15, 20)).toBe(Infinity);
  });

  test("an arc overcuts only when fully shared (crescent deeper region)", () => {
    const dLoop: Loop = {
      layer: "L", closed: true,
      segs: [
        { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
        { kind: "arc", c: { x: 10, y: 0 }, r: 10, a0: 0, a1: Math.PI, ccw: true },
      ],
    };
    const crescent: Pt[] = [];
    for (let i = 0; i <= 60; i++) {
      const a = (Math.PI * i) / 60;
      crescent.push({ x: 10 + 10 * Math.cos(a), y: 10 * Math.sin(a) });
    }
    for (let i = 60; i >= 0; i--) {
      const a = (Math.PI * i) / 60;
      crescent.push({ x: 10 + 15 * Math.cos(a), y: 15 * Math.sin(a) });
    }
    const oc = stepOvercutOffsets!(dLoop, [{ name: "deep", pts: crescent }], TOOL_R);
    const arcIdx = oc.segs.findIndex((s) => s.kind === "arc");
    expect(arcIdx).toBeGreaterThanOrEqual(0);
    expect(oc.overcutDepth[arcIdx]).toBeCloseTo(0, 2);
    expect(oc.into).toEqual(["deep"]);
  });

  test("an arc that is not shared does not overcut", () => {
    const dLoop: Loop = {
      layer: "L", closed: true,
      segs: [
        { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
        { kind: "arc", c: { x: 10, y: 0 }, r: 10, a0: 0, a1: Math.PI, ccw: true },
      ],
    };
    const oc = stepOvercutOffsets!(dLoop, [rectRegion("deep", 0, -10, 20, 0)], TOOL_R);
    const arcIdx = oc.segs.findIndex((s) => s.kind === "arc");
    expect(arcIdx).toBeGreaterThanOrEqual(0);
    expect(oc.overcutDepth[arcIdx]).toBe(Infinity);
  });
});

describe("F13 annular step overcut (the island rule)", () => {
  test("a circular pocket overcuts into a surrounding wide annulus (depth 0)", () => {
    // Blue r=15, orange r=25 (test/f13_step_circles.step pair A):
    // annulus 10 mm wide, tool radius 3.175 — the full overcut.
    const oc = stepOvercutOffsets!(circleLoop(0, 0, 15), [annularRegion("deep", 0, 0, 15, 25)], TOOL_R);
    expect(oc.into).toEqual(["deep"]);
    expect(oc.segs.length).toBe(1);
    expect(oc.segs[0]!.kind).toBe("arc");
    expect(oc.overcutDepth[0]).toBeCloseTo(0, 2);
  });

  test("a narrow annulus caps the overcut at its far wall", () => {
    // Blue r=12, orange r=14: annulus 2 mm wide — the cutting edge
    // may reach exactly the orange circle and no further.
    const oc = stepOvercutOffsets!(circleLoop(0, 0, 12), [annularRegion("deep", 0, 0, 12, 14)], TOOL_R);
    expect(oc.into).toEqual(["deep"]);
    expect(oc.overcutDepth[0]).toBeCloseTo(TOOL_R - 2, 2);
  });

  test("without the island loop the overcut cannot fire (the base-tree gap)", () => {
    const oc = stepOvercutOffsets!(circleLoop(0, 0, 15), [{ name: "deep", pts: circlePts(0, 0, 25) }], TOOL_R);
    expect(oc.overcutDepth.every((d) => d === Infinity)).toBe(true);
    expect(oc.into).toEqual([]);
  });

  test("pocketRings: the narrow-annulus k=0 ring sits at the capped radius", () => {
    const geom = { loop: circleLoop(0, 0, 12), pts: circlePts(0, 0, 12), islands: [] };
    const rings = (tp.pocketRings as (...a: unknown[]) => {
      rings: { k: number; segs: Seg[] | null; overcut?: boolean }[];
      stepOvercut?: { into: string[]; maxMm: number };
    })(geom, TOOL_R, 2.54, TOOL_R, TOOL_R, [annularRegion("deep", 0, 0, 12, 14)]);
    expect(rings.rings[0]!.overcut).toBe(true);
    expect(rings.stepOvercut?.into).toEqual(["deep"]);
    const pts = loopPoints({ segs: rings.rings[0]!.segs! } as Loop);
    const radii = pts.map((p) => Math.hypot(p.x, p.y));
    expect(Math.max(...radii)).toBeCloseTo(10.825, 2);
    expect(Math.min(...radii)).toBeCloseTo(10.825, 2);
  });
});

describe("F13 buildPocket rings", () => {
  const EM635 = { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000, stepdown_mm: 3, stepover_mm: 2.54 };
  const PART = { name: "Part", z_top: 10, top_z: 10 };
  const layer = { layer: "P-shallow", operation: "pocket", part: "Part", start_depth: 0, cut_depth: 5, floor_z: 5 };
  const plan = { operation: "pocket", kind: "rough", layer: "P-shallow", tool_id: "EM6.35", allowance_mm: 0, overcut_mm_per_side: 0, tabs: null };
  // Height 16 (was 10, v426kerfextra): at height 10 with EM6.35
  // the k=1 ring collapses, so the overcut k=0 ring was the sole
  // clearing ring and left a 0.475-wide interior strip — the
  // uniform ring now wins there (step_overcut_narrow_slot.test.ts).
  // Height 16 keeps a surviving inner ring, the F13 case proper.
  const shallowLoop = () => rectLoop(10, 15, 30, 31, "P-shallow");
  const deepRegion = () => rectRegion("P-deep", 10, 5, 30, 15);

  test("k=0 ring runs on the shared edge when a deeper region is adjacent", () => {
    expect(buildPocket).toBeDefined();
    const report: { layer: string; pass: string; into: string[]; maxMm: number }[] = [];
    const entries = buildPocket!(layer, plan, EM635, PART, 15, [shallowLoop()], undefined, null, [deepRegion()], report);
    const bottomFeeds = entries.flatMap((e) => e.moves).filter((m) => m.t === "feed" && Math.abs(m.z - 5) < 1e-9);
    expect(bottomFeeds.some((m) => Math.abs(m.y - 15) < 0.01)).toBe(true);
    expect(entries[0]!.notes.some((n) => n.includes("step overcut"))).toBe(true);
    expect(report).toEqual([{ layer: "P-shallow", pass: "rough", into: ["P-deep"], maxMm: TOOL_R }]);
  });

  test("no deeper region: the k=0 ring stays a tool radius off every wall, no note", () => {
    const report: { layer: string; pass: string; into: string[]; maxMm: number }[] = [];
    const entries = buildPocket!(layer, plan, EM635, PART, 15, [shallowLoop()], undefined, null, [], report);
    const bottomFeeds = entries.flatMap((e) => e.moves).filter((m) => m.t === "feed" && Math.abs(m.z - 5) < 1e-9);
    expect(bottomFeeds.every((m) => m.y >= 15 + TOOL_R - 0.01)).toBe(true);
    expect(entries.flatMap((e) => e.notes).some((n) => n.includes("step overcut"))).toBe(false);
    expect(report).toEqual([]);
  });

  test("pocketRings marks the overcut k=0 ring", () => {
    const geom = { loop: shallowLoop(), pts: loopPoints(shallowLoop()), islands: [] };
    const ringsFn = tp.pocketRings as (...a: unknown[]) => {
      rings: { overcut?: boolean }[];
      stepOvercut?: { into: string[]; maxMm: number };
    };
    const withDeep = ringsFn(geom, TOOL_R, 2.54, TOOL_R, TOOL_R, [deepRegion()]);
    expect(withDeep.rings[0]!.overcut).toBe(true);
    expect(withDeep.stepOvercut?.into).toEqual(["P-deep"]);
    expect(withDeep.stepOvercut?.maxMm).toBeCloseTo(TOOL_R, 9);
    const without = ringsFn(geom, TOOL_R, 2.54, TOOL_R, TOOL_R, []);
    expect(without.rings[0]!.overcut).toBeFalsy();
    expect(without.stepOvercut).toBeUndefined();
  });
});

describe("F13 offsetLoop prerequisites", () => {
  test("a circle stored as two semicircular arcs offsets inward (sweep-fix by source index)", () => {
    // The annulus outer loop as the DXF stores it: two semicircles,
    // same centre+radius. Matching arcs by centre+radius flips the
    // second arc's sweep and collapses the loop to zero area —
    // offsetLoop returned null and the annulus pocket was skipped
    // as tool_too_large on base.
    const loop: Loop = {
      layer: "L", closed: true,
      segs: [
        { kind: "arc", c: { x: 0, y: 0 }, r: 25, a0: 0, a1: Math.PI, ccw: true },
        { kind: "arc", c: { x: 0, y: 0 }, r: 25, a0: Math.PI, a1: 2 * Math.PI, ccw: true },
      ],
    };
    const off = offsetLoop(loop, -4.7625);
    expect(off).not.toBeNull();
    const pts = loopPoints({ segs: off! } as Loop);
    const radii = pts.map((p) => Math.hypot(p.x, p.y));
    expect(Math.max(...radii)).toBeCloseTo(20.2375, 2);
    expect(Math.min(...radii)).toBeCloseTo(20.2375, 2);
  });

  test("per-segment offset array: one edge at 0, the rest at wallOff", () => {
    const loop = rectLoop(0, 0, 20, 10);
    const off = (offsetLoop as (...a: unknown[]) => Seg[] | null)(
      loop, [0, -TOOL_R, -TOOL_R, -TOOL_R],
    );
    expect(off).not.toBeNull();
    const pts = loopPoints({ segs: off! } as Loop);
    // The y=0 edge rides the boundary; the ring still closes.
    expect(Math.min(...pts.map((p) => p.y))).toBeCloseTo(0, 2);
    expect(Math.max(...pts.map((p) => p.y))).toBeCloseTo(10 - TOOL_R, 2);
  });
});
