// Offset side-guard chord-polygon empty cell
// (v426sideguardchordempty): battery_v426rrectcorneroffset-
// empty §4.1 — after guardDist rescues the min-dist chord
// deficit, the side guard still reads the 5deg chord
// polygon, so a rounded-rect offset with d below the chord
// sagitta r(1-cos2.5deg) reads empty (r200 d0.1, sagitta
// 0.190; r80 d0.05; r120 d0.05/0.10; r500 d0.15..0.45;
// r1000 d0.15..0.90) while the raw offset is the exact
// 8-seg rounded rect and every sample's exact distance to
// the boundary is |d|: samples in the chord/arc lens are
// truly inside but chord-polygon outside. Census on base
// 5bb10b1c (battery log §0): base empties also include the
// min-dist-masked cells; guardDist-only residual empties
// are exactly the side-guard cells above (trace "side
// guard at (289.073,6.217)"), d>=0.5 forms at r200.
// Run: bun test lib/geometry/side_guard_chord_empty.test.ts
import { describe, expect, test } from "bun:test";
import { offsetLoop, offsetLoopAll } from "./offset.ts";
import type { Loop, Seg } from "./loops.ts";

const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const arc = (cx: number, cy: number, r: number, a0: number, a1: number, ccw = true): Seg =>
  ({ kind: "arc", c: { x: cx, y: cy }, r, a0, a1, ccw });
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
// GuardDist-only residual (pure side-guard) empty cells.
const SIDE_CELLS: [number, number][] = [
  [80, 0.05], [120, 0.05], [120, 0.1], [200, 0.1],
  [500, 0.15], [500, 0.2], [500, 0.4], [500, 0.45],
  [1000, 0.15], [1000, 0.4], [1000, 0.65], [1000, 0.9],
];

describe("offset side guard exact-side recheck", () => {
  test("headline r200 d0.1 forms single + trimming (d>=0.5 already did)", () => {
    const loop = rrect(440, 440, 200);
    expect(offsetLoop(loop, -0.1)).not.toBeNull();
    expect(offsetLoopAll(loop, -0.1).length).toBe(1);
    expect(offsetLoop(loop, -0.5)).not.toBeNull();
  });

  test("side-guard cells r80..1000 form; full small-d sweep forms", () => {
    for (const [r, d] of SIDE_CELLS) {
      const loop = rrect(2 * r + 40, 2 * r + 40, r);
      expect(offsetLoop(loop, -d)).not.toBeNull();
      expect(offsetLoopAll(loop, -d).length).toBe(1);
    }
    for (const r of [53, 80, 120, 200, 500, 1000]) {
      const loop = rrect(2 * r + 40, 2 * r + 40, r);
      for (let i = 1; i <= 40; i++) {
        expect(offsetLoop(loop, -i * 0.05)).not.toBeNull();
      }
    }
  });

  test("cross-shift headline cells form", () => {
    for (const [ox, oy] of [[100, 50], [-37, 11]] as const) {
      const loop = rrect(440, 440, 200, ox, oy);
      expect(offsetLoop(loop, -0.1)).not.toBeNull();
      expect(offsetLoopAll(loop, -0.1).length).toBe(1);
    }
  });

  test("controls + hostile unchanged: r40, outward, socket, dumbbell, thin", () => {
    for (let i = 1; i <= 40; i++) {
      expect(offsetLoop(rrect(120, 120, 40), -i * 0.05)).not.toBeNull();
    }
    for (const d of [0.05, 0.1, 0.2, 0.5]) {
      expect(offsetLoop(rrect(440, 440, 200), d)).not.toBeNull();
    }
    // Concave socket r80 forms both directions.
    const socket: Loop = {
      layer: "P", closed: true,
      segs: [line(0, 0, 400, 0), line(400, 0, 400, 200), line(400, 200, 280, 200),
        arc(200, 200, 80, 0, 180 * D, false), line(120, 200, 0, 200), line(0, 200, 0, 0)],
    };
    for (const d of [0.05, 0.1, 0.5, 3.175]) {
      expect(offsetLoop(socket, -d)).not.toBeNull();
      expect(offsetLoop(socket, d)).not.toBeNull();
    }
    // Hostile: neck narrower than the offset still splits
    // (single rejects), strip still vanishes past half-width
    // — the exact-side recheck keeps the guard's teeth.
    const dumb: Loop = {
      layer: "P", closed: true,
      segs: [line(0, 0, 40, 0), line(40, 0, 40, 18), line(40, 18, 60, 18),
        line(60, 18, 60, 0), line(60, 0, 100, 0), line(100, 0, 100, 40),
        line(100, 40, 60, 40), line(60, 40, 60, 22), line(60, 22, 40, 22),
        line(40, 22, 40, 40), line(40, 40, 0, 40), line(0, 40, 0, 0)],
    };
    expect(offsetLoop(dumb, -0.1)).not.toBeNull();
    expect(offsetLoop(dumb, -2.1)).toBeNull();
    expect(offsetLoopAll(dumb, -2.1).length).toBe(2);
    expect(offsetLoop(dumb, -3.175)).toBeNull();
    expect(offsetLoopAll(dumb, -3.175).length).toBe(2);
    const thin: Loop = {
      layer: "P", closed: true,
      segs: [line(0, 0, 200, 0), line(200, 0, 200, 5), line(200, 5, 0, 5), line(0, 5, 0, 0)],
    };
    expect(offsetLoop(thin, -2.4)).not.toBeNull();
    expect(offsetLoop(thin, -2.5)).toBeNull();
    expect(offsetLoopAll(thin, -3).length).toBe(0);
  });
});
