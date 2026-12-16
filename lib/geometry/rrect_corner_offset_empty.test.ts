// Rounded-rect corner offset-empty (v426rrectcorneroffsetempty):
// a plain 200x200 pocket with corner r>=53 flew no ring at
// EM6.35 (tool_too_large, feed 0) while r40/52 flew 39 rings.
// Census on base 5bb10b1c (battery log section 0): the raw
// offset is the exact 8-seg rounded rect and every sample's
// exact distance to the boundary is |d|, but the offset
// guards measure distance to the 5deg chord polyline
// (loopPoints/distToLoop) -- chord sagitta r(1-cos2.5deg)
// passes the 0.05 min-dist tolerance at r>~52.5, and the
// sample/chord lattice alignment decides which standard tool
// radii read empty (r53/60: d0.8/1.5875/3.175/9.525; r80:
// 0.8/3.175; r120: 0.8/2.38125/3.175/6.35). Deeper ring-march
// offsets form guarded but offsetLoopAll-empty (midpoint and
// split piece-validity guards, tol 0.02, same chord deficit).
// Run: bun test lib/geometry/rrect_corner_offset_empty.test.ts
import { describe, expect, test } from "bun:test";
import { offsetLoop, offsetLoopAll } from "./offset.ts";
import type { Loop, Seg } from "./loops.ts";
import { buildPocket, pocketGeometry, pocketRings } from "../execution/toolpaths.ts";

const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const arc = (cx: number, cy: number, r: number, a0: number, a1: number): Seg =>
  ({ kind: "arc", c: { x: cx, y: cy }, r, a0, a1, ccw: true });
const D = Math.PI / 180;
function rrect(w: number, h: number, r: number, ox = 0, oy = 0): Loop {
  return {
    layer: "P", closed: true,
    segs: [
      line(ox + r, oy, ox + w - r, oy), arc(ox + w - r, oy + r, r, -90 * D, 0),
      line(ox + w, oy + r, ox + w, oy + h - r), arc(ox + w - r, oy + h - r, r, 0, 90 * D),
      line(ox + w - r, oy + h, ox + r, oy + h), arc(ox + r, oy + h - r, r, 90 * D, 180 * D),
      line(ox, oy + h - r, ox, oy + r), arc(ox + r, oy + r, r, 180 * D, 270 * D),
    ],
  };
}
const STD = [0.8, 1.5875, 2.38125, 3.175, 4.7625, 6.35, 9.525, 12.7];

function flown(loop: Loop, dia = 6.35) {
  const entries = buildPocket(
    { layer: "P", operation: "pocket", part: "P", start_depth: 0, cut_depth: 3, floor_z: 7 } as never,
    { operation: "pocket", kind: "endmill", layer: "P", tool_id: "EM", allowance_mm: 0, overcut_mm_per_side: 0, tabs: null } as never,
    { id: "EM", kind: "endmill", dia_mm: dia, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 } as never,
    { name: "P", z_top: 10, top_z: 10 } as never, 15, [loop] as never);
  let feed = 0;
  const skipped: string[] = [];
  for (const e of entries as { moves: { x: number; y: number; t: string }[]; skipped: { reason: string }[] }[]) {
    for (const s of e.skipped) skipped.push(s.reason);
    let prev: { x: number; y: number } | null = null;
    for (const m of e.moves) {
      if (prev && m.t !== "rapid") feed += Math.hypot(m.x - prev.x, m.y - prev.y);
      prev = m;
    }
  }
  return { feed, skipped };
}

describe("rounded-rect large corner offset forms at standard radii", () => {
  test("headline 200x200 r60/r80 EM6.35: rings fly, no tool_too_large", () => {
    for (const [r, feed] of [[60, 14349.8], [80, 13038.5]] as const) {
      const loop = rrect(200, 200, r);
      const outer = pocketGeometry([loop]).outers[0]!;
      const pr = pocketRings(outer, 3.175, 2.54, 3.175);
      expect(pr.rings.length).toBe(39);
      const f = flown(loop);
      expect(f.skipped).toEqual([]);
      expect(f.feed).toBeCloseTo(feed, 0);
    }
  });

  test("standard radii form inward, r53..200; ring march ks form", () => {
    for (const r of [53, 60, 80, 120, 200]) {
      const loop = rrect(2 * r + 40, 2 * r + 40, r);
      for (const d of STD) {
        expect(offsetLoop(loop, -d)).not.toBeNull();
        expect(offsetLoopAll(loop, -d).length).toBe(1);
      }
    }
    // The march pocketRings flies: every k up to the collapse
    // neighbourhood forms single + trimming (base: k0 empty,
    // k8.. guarded-only at r80).
    const loop = rrect(200, 200, 80);
    for (let k = 0; k <= 30; k++) {
      const d = 3.175 + 2.54 * k;
      expect(offsetLoop(loop, -d)).not.toBeNull();
      expect(offsetLoopAll(loop, -d).length).toBe(1);
    }
  });

  test("cross-shift and stadium large arcs form", () => {
    for (const loop of [rrect(200, 200, 80, 100, 50), rrect(200, 200, 60, -37, 11)]) {
      for (const d of STD) expect(offsetLoopAll(loop, -d).length).toBe(1);
      expect(flown(loop).skipped).toEqual([]);
    }
    const stadium: Loop = {
      layer: "P", closed: true,
      segs: [line(80, 0, 160, 0), arc(160, 80, 80, -90 * D, 90 * D),
        line(160, 160, 80, 160), arc(80, 80, 80, 90 * D, 270 * D)],
    };
    for (const d of STD) expect(offsetLoopAll(stadium, -d).length).toBe(1);
  });

  test("controls unchanged: r40 rings, outward, circle, hostile rejects", () => {
    const outer = pocketGeometry([rrect(200, 200, 40)]).outers[0]!;
    expect(pocketRings(outer, 3.175, 2.54, 3.175).rings.length).toBe(39);
    for (const d of STD) {
      expect(offsetLoopAll(rrect(200, 200, 80), d).length).toBe(1);
      const circle: Loop = { layer: "P", closed: true, segs: [arc(0, 0, 80, 0, 360 * D)] };
      expect(offsetLoopAll(circle, -d).length).toBe(1);
    }
    // Hostile: a neck narrower than the tool still splits into
    // two lobes (single rejects), a 5 mm strip still vanishes
    // past its half-width -- the guard keeps its teeth.
    const dumb: Loop = {
      layer: "P", closed: true,
      segs: [line(0, 0, 40, 0), line(40, 0, 40, 18), line(40, 18, 60, 18),
        line(60, 18, 60, 0), line(60, 0, 100, 0), line(100, 0, 100, 40),
        line(100, 40, 60, 40), line(60, 40, 60, 22), line(60, 22, 40, 22),
        line(40, 22, 40, 40), line(40, 40, 0, 40), line(0, 40, 0, 0)],
    };
    expect(offsetLoop(dumb, -3.175)).toBeNull();
    expect(offsetLoopAll(dumb, -3.175).length).toBe(2);
    const thin: Loop = {
      layer: "P", closed: true,
      segs: [line(0, 0, 200, 0), line(200, 0, 200, 5), line(200, 5, 0, 5), line(0, 5, 0, 0)],
    };
    expect(offsetLoopAll(thin, -2.4).length).toBe(1);
    expect(offsetLoopAll(thin, -3.175).length).toBe(0);
  });
});
