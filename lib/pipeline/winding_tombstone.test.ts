// V4.26 windingtombstone (mergedanchorexact residual):
// merge-fold tombstone semantics for winding_ccw / islands /
// child_outers / exit_mm. mergedanchorexact folded exit to
// the last side, concatenated islands/child_outers, and made
// winding copy-if-absent / drop-if-differ — but a dropped or
// hostile side left no tombstone, so a later merge (or the
// classify post-hoc accumulation) resurrected a subset
// record as if it described the whole merged layer.
//
// Census (Dec 19, 2026, base 1944b2cf; battery log §0).
// Admissible form: rect 80x60 outer, island circle R15,
// EM6.35 depth 3 — island model 84.864907, winding-absent
// MRR fallback 63.922436. Merge sides are zero-descriptor
// (area/perim 0, bbox inside the outer) so only the folded
// field moves the price:
// - Winding true/false/true resurrects true (drop-if-differ
//   deletes, next copy-if-absent re-copies): 84.864907 priced
//   as proven single winding; false/true/false resurrects
//   false the same way. Hostile incoming winding ("yes")
//   leaves true standing, same price. Classify post-hoc has
//   the identical seam (delete on differ, copy when absent).
//   Production merged island pockets are inert either way
//   (loop_count >= 2 refuses estPocketIsland; filled
//   rotation needs one loop_ring) — the reachable flip is
//   stored/hand merged records at the fold seam, the class
//   every merge hardening slice prices fail-closed.
// - Islands hostile incoming ("x", no island_count) leaves
//   the first side's list standing at count 1: subset priced
//   84.864907. E0-hostile + incoming array copies the
//   incoming subset the same way. Count/list mismatch
//   HEALS: A len1/count-absent alone refuses (63.062436),
//   merging B len1/count2 yields len2/count2 admitted at
//   100.908627 — two refused records merge into an admitted
//   subset. Incoming-absent with island_count+1 already
//   refuses by count mismatch (len1/count2, 63.062436).
// - Child_outers hostile incoming ({a:1}) is ignored: the
//   no-child island price 84.864907 stands though the
//   incoming child set is unknown (a proven child prices
//   86.910070). E0-hostile + incoming array copies subset.
// - Exit incoming-absent or hostile keeps the FIRST side's
//   pair: entryExit exit [100,60] though the last side's
//   exit is unknown — exit error = contour spacing,
//   unbounded (60 mm / 1.2 s at rapid 50 in the census form,
//   scaling with spacing). No post-hoc completion exists
//   for entry/exit (vcarve fixture producer only), unlike
//   islands/winding.
// Absent semantics are correct by construction and stand
// (pinned): islands/child_outers/winding are conditional-
// emission fields — absent incoming is the production form
// for a non-island / child-less pocket, completed post-hoc
// in classify (islands/winding/child accumulate AFTER
// addLayer merges the incoming est, which carries none of
// the three). Tombstoning absent would break production
// merged island pockets. Present-empty islands [] with
// count 0 is proven-none and concatenates exact. Exit
// absent-then-present refills to the last side exact, and
// anchorless-first stays absent across merges (entry never
// copies) — both already exact, pinned.
// Stored five bench jobs: 0 winding_ccw / islands /
// child_outers / entry_mm / exit_mm / island_count records.
// Sibling residual (filed §4, not this slice): start_mm
// post-hoc delete-on-differ resurrects the same way; the
// winding tombstone keeps the island branch refused
// regardless, and start_mm's other consumers are
// multi-loop-gated in production.
//
// Fix (M2): null tombstones — winding_ccw / islands /
// child_outers become `T | null`, null = proven
// disagreement / hostile / incomplete side, never
// resurrected by a later merge or post-hoc append;
// consumers already refuse null (island branch typeof /
// count gates, child whole-entry guard). Exit deletes on
// incoming-absent/hostile (refill on a later proven exit
// is the true last exit). Well-formed and absent-side
// records price exactly as before.
//
// Run: bun test lib/pipeline/winding_tombstone.test.ts
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { mergeLayerEstimate } from "./classify.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

const isl = (cx = 50, cy = 50, r = 15) => ({
  perim_mm: Math.round(2 * Math.PI * r * 1000) / 1000,
  bbox_mm: [cx - r, cy - r, cx + r, cy + r],
  start_mm: [cx + r, cy],
  outward_mm: [1, 0],
});

// Rect 80x60 outer centred (50,50), island R15 centred —
// the est_pocket_island_outer_rect admissible form.
const base = (): Record<string, unknown> => ({
  area_mm2: 4800 - Math.PI * 225,
  perimeter_mm: 280,
  min_width_mm: 60,
  depth_mm: 3,
  corner_angles_deg: [90, 90, 90, 90],
  bbox_mm: [10, 20, 90, 80],
  shrink: 8,
  loop_count: 1,
  notches: [],
  island_count: 1,
  islands: [isl()],
  start_mm: [10, 20],
  winding_ccw: true,
});

// Zero-descriptor merge side: only the folded field moves.
const zero = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  area_mm2: 0,
  perimeter_mm: 0,
  bbox_mm: [40, 40, 60, 60],
  ...extra,
});

const price = (est: Record<string, unknown>): number =>
  estPocket(
    {
      layer: "POCKET_D3.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 3,
      est,
    } as PlanInputLayer,
    tool,
    st,
    null,
    0,
    0,
  );

const ISLAND = 84.86490747624941;
const MRR_NO_WINDING = 63.92243639031885;
// Islands tombstoned at island_count 1: MRR with the
// island-count span guard, as the count-mismatch form.
const MRR_ISLAND_COUNT = 63.06243639031885;

describe("winding/islands/exit tombstone (V4.26 windingtombstone)", () => {
  test("winding disagreement tombstones: true/false/true never resurrects", () => {
    const e = base();
    mergeLayerEstimate(e as never, zero({ winding_ccw: false }) as never);
    expect(e.winding_ccw).toBeNull();
    expect(price(e)).toBeCloseTo(MRR_NO_WINDING, 6);
    mergeLayerEstimate(e as never, zero({ winding_ccw: true }) as never);
    expect(e.winding_ccw).toBeNull();
    expect(price(e)).toBeCloseTo(MRR_NO_WINDING, 6);
    // Cross-shift the other way.
    const f = base();
    f.winding_ccw = false;
    mergeLayerEstimate(f as never, zero({ winding_ccw: true }) as never);
    mergeLayerEstimate(f as never, zero({ winding_ccw: false }) as never);
    expect(f.winding_ccw).toBeNull();
    expect(price(f)).toBeCloseTo(MRR_NO_WINDING, 6);
  });

  test("winding hostile side tombstones, either side", () => {
    const e = base();
    mergeLayerEstimate(e as never, zero({ winding_ccw: "yes" }) as never);
    expect(e.winding_ccw).toBeNull();
    expect(price(e)).toBeCloseTo(MRR_NO_WINDING, 6);
    // A tombstoned incoming side poisons the union.
    const t = base();
    mergeLayerEstimate(t as never, zero({ winding_ccw: null }) as never);
    expect(t.winding_ccw).toBeNull();
    // Hostile e0 does not heal from a proven incoming.
    const h = base();
    h.winding_ccw = "yes";
    mergeLayerEstimate(h as never, zero({ winding_ccw: true }) as never);
    expect(h.winding_ccw).toBeNull();
  });

  test("islands hostile/incomplete side tombstones, never subset or healed", () => {
    const e = base();
    mergeLayerEstimate(e as never, zero({ islands: "x" }) as never);
    expect(e.islands).toBeNull();
    expect(price(e)).toBeCloseTo(MRR_ISLAND_COUNT, 6);
    // Tombstone survives a later proven side (cross-shift).
    mergeLayerEstimate(
      e as never,
      zero({ islands: [isl(30, 35, 5)], island_count: 1 }) as never,
    );
    expect(e.islands).toBeNull();
    // E0-hostile + incoming array: no subset copy.
    const h = base();
    h.islands = "x";
    delete h.island_count;
    mergeLayerEstimate(h as never, zero({ islands: [isl()], island_count: 1 }) as never);
    expect(h.islands).toBeNull();
    expect(price(h)).toBeCloseTo(MRR_ISLAND_COUNT, 6);
    // Count/list mismatch cannot heal by merging.
    const m = base();
    delete m.island_count;
    mergeLayerEstimate(
      m as never,
      zero({ islands: [isl(30, 35, 5)], island_count: 2 }) as never,
    );
    expect(m.islands).toBeNull();
    // Incoming count without records: incomplete side.
    const c = base();
    mergeLayerEstimate(c as never, zero({ island_count: 1 }) as never);
    expect(c.islands).toBeNull();
  });

  test("child_outers hostile side tombstones, either side", () => {
    const child = {
      bbox_mm: [45, 45, 55, 55],
      perimeter_mm: 40,
      shrink: 8,
      start_mm: [45, 45],
    };
    const e = base();
    mergeLayerEstimate(e as never, zero({ child_outers: { a: 1 } }) as never);
    expect(e.child_outers).toBeNull();
    expect(price(e)).toBeCloseTo(MRR_NO_WINDING, 6);
    mergeLayerEstimate(e as never, zero({ child_outers: [child] }) as never);
    expect(e.child_outers).toBeNull();
    const h = base();
    h.child_outers = "x";
    mergeLayerEstimate(h as never, zero({ child_outers: [child] }) as never);
    expect(h.child_outers).toBeNull();
    expect(price(h)).toBeCloseTo(MRR_NO_WINDING, 6);
  });

  test("exit incoming-absent/hostile deletes: no first-side subset exit", () => {
    const entry = (est: Record<string, unknown>) =>
      ({
        layer: "L",
        operation: "vcarve",
        tool,
        tool_id: "EM6.35",
        kind: "endmill",
        note: "",
        seconds: 100,
        allowance_mm: 0,
        overcut_mm_per_side: 0,
        depends_on_entry: null,
        _L: {
          layer: "L",
          operation: "vcarve",
          start_depth: 0,
          cut_depth: 1,
          est,
        },
      }) as never;
    const a: Record<string, unknown> = {
      bbox_mm: [0, 0, 100, 60],
      entry_mm: [0, 0],
      exit_mm: [100, 60],
    };
    mergeLayerEstimate(a as never, { bbox_mm: [110, 0, 160, 60] } as never);
    expect(a.entry_mm).toEqual([0, 0]);
    expect(a.exit_mm).toBeUndefined();
    // Union-bbox centroid fallback, not the first exit.
    expect(entryExit(entry(a))).toEqual({ entry: [80, 30], exit: [80, 30] });
    const h: Record<string, unknown> = {
      bbox_mm: [0, 0, 100, 60],
      entry_mm: [0, 0],
      exit_mm: [100, 60],
    };
    mergeLayerEstimate(
      h as never,
      { bbox_mm: [110, 0, 160, 60], exit_mm: [NaN, 60] } as never,
    );
    expect(h.exit_mm).toBeUndefined();
  });

  test("pins: absent/present-empty/agreeing sides price exactly as before", () => {
    // Absent incoming (production non-island pocket form):
    // winding/islands stand, child stays absent.
    const e = base();
    mergeLayerEstimate(e as never, zero() as never);
    expect(e.winding_ccw).toBe(true);
    expect((e.islands as unknown[]).length).toBe(1);
    expect(e.child_outers).toBeUndefined();
    expect(price(e)).toBeCloseTo(ISLAND, 6);
    // Present-empty islands + count 0: proven none.
    const p = base();
    mergeLayerEstimate(p as never, zero({ islands: [], island_count: 0 }) as never);
    expect((p.islands as unknown[]).length).toBe(1);
    expect(price(p)).toBeCloseTo(ISLAND, 6);
    // Agreeing winding stands; absent-first copies.
    const a = base();
    mergeLayerEstimate(a as never, zero({ winding_ccw: true }) as never);
    expect(a.winding_ccw).toBe(true);
    const c: Record<string, unknown> = { bbox_mm: [0, 0, 100, 60] };
    mergeLayerEstimate(
      c as never,
      { bbox_mm: [110, 0, 160, 60], winding_ccw: false, islands: [isl()], island_count: 1 } as never,
    );
    expect(c.winding_ccw).toBe(false);
    expect((c.islands as unknown[]).length).toBe(1);
    // Proven child concatenates and prices its rings.
    const child = {
      bbox_mm: [45, 45, 55, 55],
      perimeter_mm: 40,
      shrink: 8,
      start_mm: [45, 45],
    };
    const k = base();
    mergeLayerEstimate(k as never, zero({ child_outers: [child] }) as never);
    expect((k.child_outers as unknown[]).length).toBe(1);
    expect(price(k)).toBeCloseTo(86.91007042676192, 6);
  });

  test("pins: exit refill cross-shift and anchorless-first exact", () => {
    // Absent middle side, proven last side: exit is the
    // true last exit, entry the first.
    const e: Record<string, unknown> = {
      bbox_mm: [0, 0, 100, 60],
      entry_mm: [0, 0],
      exit_mm: [100, 60],
    };
    mergeLayerEstimate(e as never, { bbox_mm: [110, 0, 160, 60] } as never);
    mergeLayerEstimate(
      e as never,
      { bbox_mm: [300, 0, 360, 60], exit_mm: [360, 60] } as never,
    );
    expect(e.entry_mm).toEqual([0, 0]);
    expect(e.exit_mm).toEqual([360, 60]);
    // Anchorless first stays absent across proven sides.
    const a: Record<string, unknown> = { bbox_mm: [0, 0, 100, 60] };
    mergeLayerEstimate(
      a as never,
      { bbox_mm: [110, 0, 160, 60], entry_mm: [110, 0], exit_mm: [160, 60] } as never,
    );
    mergeLayerEstimate(
      a as never,
      { bbox_mm: [300, 0, 360, 60], entry_mm: [300, 0], exit_mm: [360, 60] } as never,
    );
    expect(a.entry_mm).toBeUndefined();
    expect(a.exit_mm).toBeUndefined();
  });
});
