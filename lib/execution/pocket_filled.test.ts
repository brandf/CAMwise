// V4.24 slice 4: `filled` means a slot was actually filled.
// pocketRings used to report filled=true whenever the seg count
// changed — including a pure collinear merge, which changes no
// geometry. Eight-parts P08 (a 5-seg loop whose right side is
// split into two collinear segments) merged to 4 segs with no
// ledges, was treated as filled, and its single ring was
// traversed twice per level for no reason.
//
// Run: bun test lib/execution/pocket_filled.test.ts
import { describe, test, expect } from "bun:test";
import { pocketRings, pocketGeometry, buildPocket } from "./toolpaths.ts";
import type { Loop } from "../geometry/index.ts";

function loopFromPts(layer: string, pts: [number, number][]): Loop {
  const segs = pts.map(([a, b], i) => {
    const [c, d] = pts[(i + 1) % pts.length]!;
    return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
  });
  return { layer, segs, closed: true };
}

describe("pocketRings filled means a slot was filled (V4.24 slice 4)", () => {
  test("P08: collinear-split side merges but the pocket is not filled", () => {
    // Eight-parts P08_P08__POCKET_D4.00, local coords: 15x10
    // rectangle whose right side is split into two collinear
    // segments (31.35->36.35, 36.35->41.35 in the job).
    const five = loopFromPts("P", [[0, 0], [15, 0], [15, 5], [15, 10], [0, 10]]);
    const four = loopFromPts("P", [[0, 0], [15, 0], [15, 10], [0, 10]]);
    expect(five.segs.length).toBe(5);
    const o5 = pocketGeometry([five]).outers[0]!;
    const o4 = pocketGeometry([four]).outers[0]!;
    const r5 = pocketRings(o5, 3.175, 2.54, 3.175);
    const r4 = pocketRings(o4, 3.175, 2.54, 3.175);
    // No slot was filled: no ledges, not filled — the old
    // seg-count test reported filled=true here.
    expect(r5.ledges).toEqual([]);
    expect(r5.filled).toBe(false);
    expect(r4.filled).toBe(false);
    // The rings are identical either way: the merge changes no
    // geometry, so only the flag flips.
    expect(r5.rings.length).toBe(r4.rings.length);
    expect(r5.rings.length).toBe(1);
    expect(r5.rings[0]!.segs).toEqual(r4.rings[0]!.segs);
  });

  test("a genuine narrow slot still reports filled with its ledge", () => {
    // 20x10 rectangle with a 2 mm wide, 4 mm deep concave slot
    // in the top edge — narrower than the 6.35 mm tool, sides
    // longer than the end wall, so fillNarrowSlots fills it.
    const slotted = loopFromPts("P", [
      [0, 0], [20, 0], [20, 10], [10, 10], [10, 6], [8, 6], [8, 10], [0, 10],
    ]);
    const o = pocketGeometry([slotted]).outers[0]!;
    const r = pocketRings(o, 3.175, 2.54, 3.175);
    expect(r.ledges.length).toBe(1);
    expect(r.ledges[0]).toEqual({ x0: 8, y0: 6, x1: 10, y1: 10 });
    expect(r.filled).toBe(true);
  });
});

// v426kookgouge: the filled-loop flat traversal must not chord
// across the filled notch. A filled loop's ring is clipped to
// the runs whose tool disc clears every ledge (ringRuns +
// ringLedgeGap); each run ramps in from its start to its end,
// then flattens. Flattening FORWARD (contourMoves(run)) starts
// with a feed from the run's END back to its second vertex — a
// chord that re-crosses the ledge the clip just avoided. On
// kookabus P02_P02__POCKET_D0.60 loop 0 (EM0.50, overcut
// 0.049/side, wallOff 0.191) that chord cuts the 8 sim-verify
// gouge columns at (232.75-233.15, 56.15-56.25), h=11.30 vs
// F=11.90 (filed Dec 5, 2026, trimming-offsetter follow-up).
// The island-clipped run branch already flattens BACKWARD for
// exactly this reason (B17); the filled branch must too.
//
// The separate "9-column D0.60-teeth" residual carried in
// the kookgouge brief is CLOSED (v426teeth9col, outcome B):
// it was the Nov 29, 2026 B24 filing (9 columns, worst
// 0.6 mm; 15 after re-classification, 16 at the Dec 4
// d060-gouge fix, 16 -> 0), re-filed from memory with no
// recipe. Census Dec 10, 2026 across throwaway-home-full,
// home-config plain/auto, stored bench and stored-envelope
// regen: global gouge 0, teeth 0 on every recipe. Record +
// all-loops invariant: teeth9col_census.test.ts. Do not
// re-file without a recipe that reproduces > 0.
describe("filled-loop flat traversal stays clear of the ledge (v426kookgouge)", () => {
  type Rect = { x0: number; y0: number; x1: number; y1: number };
  // Segment-to-rect distance (0 when the segment touches/enters).
  const segRectDist = (
    a: { x: number; y: number }, b: { x: number; y: number }, r: Rect,
  ): number => {
    const inside = (p: { x: number; y: number }) =>
      p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
    if (inside(a) || inside(b)) return 0;
    const distToSeg = (
      p: { x: number; y: number },
      s: { x: number; y: number }, e: { x: number; y: number },
    ): number => {
      const dx = e.x - s.x, dy = e.y - s.y;
      const len2 = dx * dx + dy * dy;
      let t = len2 > 0 ? ((p.x - s.x) * dx + (p.y - s.y) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(p.x - (s.x + t * dx), p.y - (s.y + t * dy));
    };
    const corners = [
      { x: r.x0, y: r.y0 }, { x: r.x1, y: r.y0 },
      { x: r.x1, y: r.y1 }, { x: r.x0, y: r.y1 },
    ];
    // Crossing without an endpoint inside: a corner-to-segment
    // distance of 0 only if the segment passes through a corner,
    // so also test segment/edge intersection via orientation.
    const cross = (
      p: { x: number; y: number },
      q: { x: number; y: number }, s: { x: number; y: number },
    ) => (q.x - p.x) * (s.y - p.y) - (q.y - p.y) * (s.x - p.x);
    let md = Infinity;
    for (let i = 0; i < 4; i++) {
      const c = corners[i]!, d = corners[(i + 1) % 4]!;
      const d1 = cross(c, d, a), d2 = cross(c, d, b);
      const d3 = cross(a, b, c), d4 = cross(a, b, d);
      if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
      md = Math.min(md, distToSeg(a, c, d), distToSeg(b, c, d),
        distToSeg(c, a, b), distToSeg(d, a, b));
    }
    return md;
  };
  // Every feed segment's centre path must keep the ringRuns
  // clearance from the ledge: toolR - 0.01 (the clip's own rule).
  const expectLedgeClear = (
    entries: ReturnType<typeof buildPocket>, ledge: Rect, toolR: number,
  ) => {
    let feeds = 0;
    for (const e of entries) {
      let prev: { x: number; y: number } | null = null;
      for (const m of e.moves) {
        if (prev && m.t !== "rapid") {
          feeds++;
          // -0.001: moves are rounded to 3 decimals, which can move
          // a clip crossing that much closer to the ledge.
          expect(segRectDist(prev, m, ledge)).toBeGreaterThanOrEqual(toolR - 0.01 - 0.001);
        }
        prev = m;
      }
    }
    expect(feeds).toBeGreaterThan(0);
  };

  test("kookabus D0.60 loop 0 (overcut): no feed chords across the filled notch", () => {
    // The real loop, stored bench coords (docs-v4/bench kookabus
    // P02_P02__POCKET_D0.60 loop 0): a comb whose upper notch
    // (0.461 mm wide) is filled for the EM0.50; the lower notch
    // (0.558 mm) is not. Ledge = the filled notch's bbox.
    const loop = loopFromPts("P02_P02__POCKET_D0.60", [
      [233.64494966443, 56.879093959732],
      [231.94524328859097, 56.879093959732],
      [231.94524328859097, 54.436140939596996],
      [233.680939597315, 54.436140939596996],
      [233.680939597315, 54.910771812080995],
      [232.575067114094, 54.910771812080995],
      [232.575067114094, 55.469161073826],
      [233.581149328859, 55.469161073826],
      [233.581149328859, 55.943791946309],
      [232.575067114094, 55.943791946309],
      [232.575067114094, 56.404463087248],
      [233.64494966443, 56.404463087248],
    ]);
    const entries = buildPocket(
      { layer: "P02_P02__POCKET_D0.60", operation: "pocket", part: "P02_P02", start_depth: 0, cut_depth: 0.6, floor_z: 11.3 },
      { operation: "pocket", kind: "endmill", layer: "P02_P02__POCKET_D0.60", tool_id: "EM0.50", allowance_mm: 0, overcut_mm_per_side: 0.049, tabs: null },
      { id: "EM0.50", kind: "endmill", dia_mm: 0.5, feed_mm_s: 8, plunge_mm_s: 2.67, spindle_rpm: 20000, stepdown_mm: 0.25, stepover_mm: 0.2 },
      { name: "P02_P02", z_top: 11.9, top_z: 11.9 },
      26.8,
      [loop],
    );
    expect(entries.length).toBe(3);
    expect(entries[0]!.skipped).toEqual([]);
    expectLedgeClear(entries,
      { x0: 232.575067114094, y0: 55.943791946309, x1: 233.64494966443, y1: 56.404463087248 },
      0.25);
  });

  test("synthetic slotted pocket: no feed chords across the filled slot", () => {
    // The 20x10 / 2 mm slot above, cut with the EM6.35: the
    // ring clips to a run around the slot ledge {8,6,10,10}.
    const slotted = loopFromPts("P", [
      [0, 0], [20, 0], [20, 10], [10, 10], [10, 6], [8, 6], [8, 10], [0, 10],
    ]);
    const entries = buildPocket(
      { layer: "P", operation: "pocket", part: "P", start_depth: 0, cut_depth: 3, floor_z: 7 },
      { operation: "pocket", kind: "endmill", layer: "P", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
      { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 },
      { name: "P", z_top: 10, top_z: 10 },
      15,
      [slotted],
    );
    expect(entries.length).toBe(1);
    expectLedgeClear(entries, { x0: 8, y0: 6, x1: 10, y1: 10 }, 3.175);
  });
});

// v426kookgougefix: the backward flat (v426kookgouge) also
// removed a CLEARING pass. On kookabus P01 POCKET_D18.80
// (EM9.53) a 1.6 mm divider wall crosses the pocket with a
// 12 mm gap; the filled ledges are the wall halves
// y[91.53,93.13]. Each ring clips to a top arc and a bottom
// arc whose ends sit on the clip lines y=97.88 / y=86.77 —
// toolR-0.01 from the ledge. Flattening FORWARD fed a chord
// along the clip line, and that chord's disc is the only
// pass clearing the strip between the clip line and the
// divider (the arcs have no divider-side edge). Backward
// flattening left 4 divider strips full-height: counted
// extra_kerf_void +2535.04 mm3 (censusdiv chain 1491.099
// -> 4026.14 at kookgouge), unmeasured at that merge.
// The chord there never approaches the ledge closer than
// the clip's own clearance, so a ledge-safe chord (exact
// seg-to-ledge distance >= toolR-0.01, the ringRuns keep
// rule) must flatten forward again; a chord that would
// cross the ledge (D0.60 above) still flattens backward.
describe("filled-loop ledge-safe chord clears the divider strip (v426kookgougefix)", () => {
  test("divider-wall pocket: clip-line chord feeds, every feed ledge-clear", () => {
    // 100x60 pocket, 1.6 mm divider wall y[29.2,30.8] with a
    // 12 mm gap x[44,56] — the D18.80 shape at EM9.53 scale.
    // Ledges: {0,29.2,44,30.8} and {56,29.2,100,30.8}; clip
    // lines y = 30.8 + (4.7625-0.01) = 35.5525 and
    // y = 29.2 - 4.7525 = 24.4475.
    const divider = loopFromPts("P", [
      [0, 0], [100, 0], [100, 29.2], [56, 29.2], [56, 30.8],
      [100, 30.8], [100, 60], [0, 60], [0, 30.8], [44, 30.8],
      [44, 29.2], [0, 29.2],
    ]);
    const entries = buildPocket(
      { layer: "P", operation: "pocket", part: "P", start_depth: 0, cut_depth: 18.8, floor_z: 3 },
      { operation: "pocket", kind: "endmill", layer: "P", tool_id: "EM9.53", allowance_mm: 0, tabs: null },
      { id: "EM9.53", kind: "endmill", dia_mm: 9.525, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 3.81 },
      { name: "P", z_top: 21.8, top_z: 21.8 },
      26.8,
      [divider],
    );
    expect(entries.length).toBe(7);
    // The clearing chord: a long feed hugging a clip line
    // (both endpoints within 1 mm of y=35.5525 or y=24.4475,
    // spanning most of the pocket width). Backward flattening
    // emits no such feed — the arcs have no divider-side edge
    // to retrace, so the strip stays full-height.
    let chords = 0;
    for (const e of entries) {
      let prev: { x: number; y: number } | null = null;
      for (const m of e.moves) {
        if (prev && m.t !== "rapid") {
          const nearClip = (y: number) =>
            Math.abs(y - 35.5525) < 1 || Math.abs(y - 24.4475) < 1;
          if (Math.abs(m.x - prev.x) > 80 && nearClip(prev.y) && nearClip(m.y)) chords++;
        }
        prev = m;
      }
    }
    expect(chords).toBeGreaterThan(0);
    // And the restored chord is ledge-safe: every feed keeps
    // the clip clearance from both divider ledges.
    const toolR = 9.525 / 2;
    for (const ledge of [
      { x0: 0, y0: 29.2, x1: 44, y1: 30.8 },
      { x0: 56, y0: 29.2, x1: 100, y1: 30.8 },
    ]) {
      let feeds = 0;
      for (const e of entries) {
        let prev: { x: number; y: number } | null = null;
        for (const m of e.moves) {
          if (prev && m.t !== "rapid") {
            feeds++;
            // segRectDist is scoped to the kookgouge describe
            // above; recompute the clearance inline via the
            // same rule: distance from segment to rect.
            const dx = Math.max(ledge.x0 - Math.max(prev.x, m.x), Math.min(prev.x, m.x) - ledge.x1, 0);
            const dy = Math.max(ledge.y0 - Math.max(prev.y, m.y), Math.min(prev.y, m.y) - ledge.y1, 0);
            // Bbox gap is a lower bound on segment-to-rect
            // distance only when the segment does not cross
            // the rect; crossing feeds have bbox gap 0 on the
            // crossed axis and are caught by the exact check
            // in the kookgouge tests. Here every feed is
            // axis-aligned or a clip-line chord, so the bbox
            // gap on the separating axis is exact.
            expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(toolR - 0.01 - 0.001);
          }
          prev = m;
        }
      }
      expect(feeds).toBeGreaterThan(0);
    }
  });
});
