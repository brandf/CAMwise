// v426kookgougeislandchord: island-clipped runs (unfilled
// branch) flatten BACKWARD unconditionally — the B17 rule,
// because the forward flat's first feed is a chord from the
// run's end back to its second vertex and that chord usually
// re-crosses the island the clip just avoided. The filled
// branch learned the refinement in v426kookgougefix: a
// ledge-safe chord is a CLEARING pass (the divider strip),
// so it flattens forward. Does the island branch have an
// analogous strip? Census Dec 10, 2026 (31 synthetic
// families from generator primitives, chord safety measured
// exact seg-to-loop, unique clearing measured on a 0.25 mm
// grid against every flown feed's disc): island-safe chords
// are common (divider-island bar k>=1: 82.9 mm chords on the
// clip line), but their unique clearing is 0.00 mm2 in every
// family where the island CONTOUR flies — the contour
// (offset toolR + allowance, ramp + flat per level) already
// clears the island-adjacent strip the filled ledge has no
// pass for, and the rings cover the rest. Forwarding those
// chords would add pure waste feed (divider bar: ~700 mm of
// chord per level) and diverge from the estimator's island
// model (run = ramp + backward flat, 2x, no chord term).
//
// The one proven exception is the hostile case below: an
// island whose contour VANISHES (offsetLoop returns null —
// a slit/bay narrower than twice the offset self-intersects
// the outward offset; recorded island_too_small). Then the
// island is ledge-like: no contour pass clears its strip,
// and the k=5 runs' island-safe chords (12.38 mm, exact gap
// 4.753 = toolR - 0.01) clear 8.38 + 8.25 mm2 of floor
// nothing else reaches (0.25 mm grid). Those runs must
// flatten forward; every other island-clipped run keeps
// the backward flat.
//
// Run: bun test lib/execution/pocket_island_chord.test.ts
import { describe, test, expect } from "bun:test";
import { buildPocket } from "./toolpaths.ts";
import type { Loop } from "../geometry/index.ts";

function loopFromPts(pts: [number, number][]): Loop {
  const segs = pts.map(([a, b], i) => {
    const [c, d] = pts[(i + 1) % pts.length]!;
    return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
  });
  return { layer: "P", segs, closed: true };
}
const rect = (x0: number, y0: number, x1: number, y1: number): Loop =>
  loopFromPts([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);

const EM953 = {
  id: "EM9.53", kind: "endmill" as const, dia_mm: 9.525,
  feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
  stepdown_mm: 3, stepover_mm: 3.81,
};
const TOOL_R = 9.525 / 2;

function pocket(loops: Loop[], allowance = 0) {
  return buildPocket(
    { layer: "P", operation: "pocket", part: "P", start_depth: 0, cut_depth: 3, floor_z: 7 },
    { operation: "pocket", kind: "endmill", layer: "P", tool_id: "EM9.53", allowance_mm: allowance, tabs: null },
    EM953,
    { name: "P", z_top: 10, top_z: 10 },
    15,
    loops,
  );
}

type Pt = { x: number; y: number };
function feedSegs(entries: ReturnType<typeof buildPocket>): [Pt, Pt][] {
  const segs: [Pt, Pt][] = [];
  for (const e of entries) {
    let prev: Pt | null = null;
    for (const m of e.moves) {
      if (prev && m.t === "arc") {
        // Sample the arc (centre = prev + i,j) so a rounded
        // contour corner is not chorded across the island.
        const c = { x: prev.x + (m.i ?? 0), y: prev.y + (m.j ?? 0) };
        const r = Math.hypot(prev.x - c.x, prev.y - c.y);
        const a0 = Math.atan2(prev.y - c.y, prev.x - c.x);
        let sweep = Math.atan2(m.y - c.y, m.x - c.x) - a0;
        if (m.cw) { while (sweep >= 0) sweep -= 2 * Math.PI; }
        else { while (sweep <= 0) sweep += 2 * Math.PI; }
        const n = Math.max(1, Math.ceil(Math.abs(sweep) / (2 * Math.PI / 180)));
        let q = prev;
        for (let i = 1; i <= n; i++) {
          const a = a0 + (sweep * i) / n;
          const pt = i === n ? { x: m.x, y: m.y }
            : { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) };
          segs.push([q, pt]);
          q = pt;
        }
      } else if (prev && m.t !== "rapid") {
        segs.push([prev, { x: m.x, y: m.y }]);
      }
      prev = { x: m.x, y: m.y };
    }
  }
  return segs;
}
// Exact segment-to-segment distance (0 when they touch/cross).
function segSegDist(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const distPtSeg = (p: Pt, s: Pt, e: Pt): number => {
    const dx = e.x - s.x, dy = e.y - s.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((p.x - s.x) * dx + (p.y - s.y) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p.x - (s.x + t * dx), p.y - (s.y + t * dy));
  };
  const cross = (p: Pt, q: Pt, r: Pt) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(c, d, a), d2 = cross(c, d, b);
  const d3 = cross(a, b, c), d4 = cross(a, b, d);
  if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
  return Math.min(
    distPtSeg(a, c, d), distPtSeg(b, c, d),
    distPtSeg(c, a, b), distPtSeg(d, a, b),
  );
}
// Every feed's centre path keeps the clip clearance from the
// island polygon: toolR - 0.01 (islandKeep's rule at
// allowance 0), less 0.001 for move rounding.
function expectIslandClear(entries: ReturnType<typeof buildPocket>, island: Loop) {
  const segs = feedSegs(entries);
  expect(segs.length).toBeGreaterThan(0);
  for (const [a, b] of segs) {
    let md = Infinity;
    for (const s of island.segs) {
      if (s.kind !== "line") continue;
      md = Math.min(md, segSegDist(a, b, s.p1, s.p2));
    }
    expect(md).toBeGreaterThanOrEqual(TOOL_R - 0.01 - 0.001);
  }
}

describe("island-clipped chord when the island contour vanished (v426kookgougeislandchord)", () => {
  // 100x60 pocket, island [30,22]-[70,38] with a 4 mm slit
  // bay x[45,70] y[28,32] cut into its right side. The
  // outward contour offset (4.7625) self-intersects in the
  // slit and vanishes (island_too_small); rings k=4/k=5 clip
  // into left/right runs. The k=5 chords run vertically at
  // x~25 / x~75 — exactly where the missing contour's side
  // edges would have flown — at exact island gap
  // toolR - 0.01. The k=4 chords (gap 4.378) are NOT safe
  // and must stay backward.
  const slitIsland = loopFromPts([
    [30, 22], [70, 22], [70, 28], [45, 28],
    [45, 32], [70, 32], [70, 38], [30, 38],
  ]);

  test("vanished contour: island-safe chord feeds fly, every feed island-clear", () => {
    const entries = pocket([rect(0, 0, 100, 60), slitIsland]);
    expect(entries.length).toBe(1);
    expect(entries[0]!.skipped).toEqual([{
      loop: 0, reason: "island_too_small",
      detail: "island contour at offset 4.763 mm vanished",
    }]);
    // The clearing chords: near-vertical feeds spanning the
    // island's height beside its left/right edges. Backward
    // flattening emits no such feed — the runs have no
    // island-side edge to retrace, so the strip beside the
    // island stays standing.
    const chords = feedSegs(entries).filter(([a, b]) =>
      Math.abs(b.y - a.y) > 11 &&
      Math.abs(b.x - a.x) < 1 &&
      ((a.x > 23 && a.x < 27) || (a.x > 73 && a.x < 77)));
    expect(chords.length).toBeGreaterThanOrEqual(2);
    expectIslandClear(entries, slitIsland);
  });

  test("vanished contour with allowance: chord keeps the allowance clearance", () => {
    // Allowance 0.5: wallOff 5.2625, contour offset 5.263
    // still vanishes, k=5 chords at x~24.5 / x~75.5 with
    // exact island gap wallOff - 0.01. Forward is owed here
    // too, and no feed may eat the allowance.
    const entries = pocket([rect(0, 0, 100, 60), slitIsland], 0.5);
    expect(entries[0]!.skipped[0]!.reason).toBe("island_too_small");
    const chords = feedSegs(entries).filter(([a, b]) =>
      Math.abs(b.y - a.y) > 10 &&
      Math.abs(b.x - a.x) < 1 &&
      ((a.x > 23 && a.x < 26) || (a.x > 74 && a.x < 77)));
    expect(chords.length).toBeGreaterThanOrEqual(2);
    const segs = feedSegs(entries);
    for (const [a, b] of segs) {
      let md = Infinity;
      for (const s of slitIsland.segs) {
        if (s.kind !== "line") continue;
        md = Math.min(md, segSegDist(a, b, s.p1, s.p2));
      }
      expect(md).toBeGreaterThanOrEqual(TOOL_R + 0.5 - 0.01 - 0.001);
    }
  });

  test("contour present (divider island bar): no clip-line chord, backward stands", () => {
    // The filled divider's island twin: bar [6,29.2]-[94,30.8]
    // across a 100x60 pocket. Its contour flies (top edge
    // y=35.5625 clears the strip), so the island-safe k>=1
    // clip-line chords (82.9 mm at y~35.55) clear nothing
    // new — forwarding them is waste feed the estimator does
    // not price. No long clip-line feed may appear.
    const bar = rect(6, 29.2, 94, 30.8);
    const entries = pocket([rect(0, 0, 100, 60), bar]);
    expect(entries[0]!.skipped).toEqual([]);
    const nearClip = (y: number) =>
      Math.abs(y - 35.5525) < 1 || Math.abs(y - 24.4475) < 1;
    // |dy| > 0.1 excludes the island contour's own top/bottom
    // edges (exactly horizontal at y=35.5625 / 24.4375); the
    // k>=1 run chords are diagonal (k=1: dy 0.93).
    const chords = feedSegs(entries).filter(([a, b]) =>
      Math.abs(b.x - a.x) > 80 && Math.abs(b.y - a.y) > 0.1 &&
      nearClip(a.y) && nearClip(b.y));
    expect(chords).toEqual([]);
    expectIslandClear(entries, bar);
  });

  test("unsafe chord (central island): no feed crosses the island clearance", () => {
    // Central island [40,25]-[60,35]: the k=5 chords' exact
    // island gap is 4.663 < toolR - 0.01 — forwarding every
    // run (the naive filled-rule port) gouges the island.
    // Backward stands and every feed stays clear.
    const island = rect(40, 25, 60, 35);
    const entries = pocket([rect(0, 0, 100, 60), island]);
    expect(entries[0]!.skipped).toEqual([]);
    expectIslandClear(entries, island);
  });
});
