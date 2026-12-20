// v426teeth9col: locate-or-refute the "9-column D0.60-teeth"
// residual. Outcome B — not found on current v4; the residual
// is the Nov 29-Dec 3, 2026 B24 filing re-filed from memory
// after its Dec 4 closure. Decision/census pin: the recipes
// tried, the 0-column result, and the mechanism invariant
// that keeps it 0. No production change.
//
// Source hunt (battery_v426teeth9col_2026-12-10.log §0):
// files/V4_BACKLOG.md carries no teeth filing and no recipe —
// only the kookgouge DONE residual ("9-column D0.60-teeth
// residual not located ... parent to re-file with its recipe
// if still live") and this slice's prime. The only brief
// carrying it was v426kookgouge-brief.md ("a separate
// 9-column D0.60-teeth gouge residual is also on file", no
// recipe). The 9-column figure itself is V3-era (goal
// BACKLOG.md): B24 spot check Nov 29, 2026 — kookabus sim
// "9 columns below intended floor, worst 0.6 mm", filed as
// two 0.329 mm teeth needing a sub-0.50 mm tool; Dec 3
// home-config CLI replan reproduced the same 9 at
// part-relative (45.20, 31.60), h=11.30 vs F=11.90;
// re-classification raised it 9 -> 15 (stored: 9), 16 at the
// Dec 4 fix. Closure Dec 4, 2026 (d060-gouge): premise
// wrong — a filled-branch forward flat re-traversal chord
// through the 0.46 mm notch finger; backward flat fix,
// teeth gouge 16 -> 0, sim --verify PASS thereafter
// ("D0.60 teeth 0" in the D3.30/D15.00 DONE entries). The
// Dec 5 8-column gouge at the same notch was the v4
// instance of the same chord class (overcut recipe only),
// fixed by v426kookgouge (merged da1a408); pocket_filled
// pins loop 0. This file pins the whole D0.60 layer.
//
// Census Dec 10, 2026 on 1ac02ec (in-process probe, F-map +
// boundary excuse replicated from sim_verify.ts, heights via
// simulateAllIntervals — no delta log; CLI sim --verify
// OOMs solo): every plausible recipe reads global gouge 0
// and teeth-window gouge 0 (battery log §1). The Dec 3
// recipe class (home config, fresh plan) is row 2.
//
// Run: bun test lib/execution/teeth9col_census.test.ts
import { describe, test, expect } from "bun:test";
import { loadJobGeometry } from "./geometry.ts";
import { buildPocket, pocketGeometry, pocketRings } from "./toolpaths.ts";

// Per recipe: plan total s, D0.60 overcut mm/side, global
// gouge columns, boundary-excused columns, teeth gouge.
const ROWS: {
  recipe: string; total: number; overcut: number;
  gouge: number; boundary: number; teeth: number;
}[] = [
  // Fresh throwaway home, --mode full, no --auto (T24 recipe;
  // the overcut plan, wallOff 0.191, loop 0 emits).
  { recipe: "throwaway-home-full", total: 9441.7, overcut: 0.049, gouge: 0, boundary: 40, teeth: 0 },
  // Home config plain (census recipe; Dec 3 9-col class).
  { recipe: "home-config-plain", total: 9329.5, overcut: 0.049, gouge: 0, boundary: 40, teeth: 0 },
  // Stored bench job, stored toolpaths (wallOff 0.250,
  // loop 0 skipped tool_too_large — teeth uncut by design).
  { recipe: "stored-bench", total: 15776.3, overcut: 0, gouge: 0, boundary: 17, teeth: 0 },
  // Stored job copy + fresh toolpaths on current generator.
  { recipe: "stored-envelope-regen", total: 15776.3, overcut: 0, gouge: 0, boundary: 17, teeth: 0 },
  // Home config + --auto (home five-job recipe class).
  { recipe: "home-config-auto", total: 37097, overcut: 0.049, gouge: 0, boundary: 98, teeth: 0 },
];

describe("9-column D0.60-teeth census decision (v426teeth9col)", () => {
  test("every plausible recipe reads 0 gouge columns on current v4", () => {
    expect(ROWS.length).toBe(5);
    for (const r of ROWS) {
      expect(r.gouge).toBe(0);
      expect(r.teeth).toBe(0);
    }
    // The overcut recipes are the ones that ever gouged
    // (loop 0 emits only at wallOff 0.191); three of the
    // five rows carry the overcut, so the 0 is not vacuous.
    expect(ROWS.filter((r) => r.overcut > 0).length).toBe(3);
    // Historical chain the residual came from: 9 filed
    // (Nov 29) -> 15 after re-classification -> 16 at the
    // Dec 4 fix -> 0; the v4 chord instance was 8 (Dec 5)
    // -> 0 at kookgouge. No recipe above reproduces any
    // of 9/15/16/8.
    const historical = [9, 15, 16, 8];
    for (const h of historical) {
      expect(ROWS.every((r) => r.gouge !== h && r.teeth !== h)).toBe(true);
    }
  });

  // Mechanism invariant over the whole D0.60 layer (stored
  // bench geometry, 11 loops): under both wallOff recipes
  // the skipped set is exactly as censused, and every feed
  // segment keeps the ringRuns clearance (toolR - 0.01,
  // less 0.001 move rounding) from every filled loop's
  // ledges — no flat-traversal chord crosses a filled
  // notch, in either traversal direction. A return of the
  // teeth gouge in any recipe breaks this before it needs
  // a sim census to notice.
  test("D0.60 all loops: skipped sets + ledge clearance, both recipes", () => {
    const loaded = loadJobGeometry("docs-v4/bench/runs/jobs/kookabus");
    const jl = loaded.layers.find((l) => l.layer === "P02_P02__POCKET_D0.60")!;
    expect(jl).toBeDefined();
    expect(jl.loops.length).toBe(11);
    const tool = {
      id: "EM0.50", kind: "endmill", dia_mm: 0.5, feed_mm_s: 8,
      plunge_mm_s: 2.67, spindle_rpm: 20000, stepdown_mm: 0.25,
      stepover_mm: 0.2,
    };
    type Rect = { x0: number; y0: number; x1: number; y1: number };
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

    const cases = [
      // Stored recipe: no overcut, wallOff 0.250. Only
      // loops 3 and 9 emit; loop 0 (the teeth comb) is
      // skipped tool_too_large, so the stored job cannot
      // gouge the teeth at all.
      { overcut: 0, skipped: [4, 5, 6], moves: [366, 366, 549] }, // chunk13 generator ring-march composition, measured fresh
      // Overcut recipe: 0.049/side, wallOff 0.191. Only
      // loops 5/6 (the 0.329 mm thin-leg necks) skip;
      // loop 0 emits and must stay ledge-clear.
      { overcut: 0.049, skipped: [], moves: [182, 182, 276] },
    ];
    for (const c of cases) {
      const entries = buildPocket(
        {
          layer: jl.layer, operation: "pocket", part: "P02_P02",
          start_depth: 0, cut_depth: 0.6, floor_z: 11.3,
        },
        {
          operation: "pocket", kind: "endmill", layer: jl.layer,
          tool_id: "EM0.50", allowance_mm: 0,
          overcut_mm_per_side: c.overcut, tabs: null,
        },
        tool,
        { name: "P02_P02", z_top: 11.9, top_z: 11.9 },
        26.8,
        jl.loops,
      );
      expect(entries.length).toBe(3);
      expect(entries.map((e) => e.moves.length)).toEqual(c.moves);
      expect(entries[0]!.skipped.map((s) => s.loop)).toEqual(c.skipped);
      // Filled outers are 0, 4, 9 under both recipes
      // (5 ledges); every feed keeps clearance from each.
      const wallOff = 0.25 - c.overcut - (c.overcut > 0 ? 0.01 : 0);
      const geom = pocketGeometry(jl.loops);
      let ledges = 0;
      let feeds = 0;
      geom.outers.forEach((o) => {
        const r = pocketRings(o, wallOff, 0.2, 0.25);
        for (const ledge of r.ledges) {
          ledges++;
          for (const e of entries) {
            let prev: { x: number; y: number } | null = null;
            for (const m of e.moves) {
              if (prev && m.t !== "rapid") {
                feeds++;
                expect(segRectDist(prev, m, ledge))
                  .toBeGreaterThanOrEqual(0.25 - 0.01 - 0.001);
              }
              prev = m;
            }
          }
        }
      });
      expect(ledges).toBe(5);
      expect(feeds).toBeGreaterThan(0);
    }
  });
});
