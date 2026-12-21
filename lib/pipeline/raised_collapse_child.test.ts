// Raised collapse on pinched loops: child ring cap / exit
// march over-charge (collapsepinchguard §4.4,
// v426raisedcollapsechild).
//
// Census (battery_v426raisedcollapsechild_2026-12-10.log §0,
// probes ~/workspace/tmp-scratch/v426raisedcollapsechild/):
// the pinch guard (READY, not on this base — loopCollapseMm
// here is still plain bisection) raises a pinched loop's
// collapse to the last forming band (spike w1.5: 1.578 ->
// 15.847, w5: 5.903 -> 18.928). The generator's ring
// sequence (pocketRings) breaks at the first null offset in
// wallOff + k*pitch, so a scalar cap at the raised collapse
// charges rings past that break: spike w1.5 child EM3.175
// flies 0 rings (wall 1.5875 is in a null band) yet the
// raised record prices incr 72.514 s; EM6.35 flies 2 rings
// (incr 10.343 at a sequence-true cap) vs 10.597 raised.
// Exit march likewise: w5 EM3.175 march 12.700 charged vs
// 3.810 flown. Bounded by the bbox half-width ring bound
// (child) and min(collapse, perim/shrink) (march), and
// always err-toward-charging.
//
// Band-aware record refuted by census: offsetLoop forming
// bands are narrower than any feasible scan step (0.1 mm
// scan: sequence replication 37/54 across spike widths x
// tools, mismatches BOTH signs — a dK in a missed narrow
// form band breaks the priced sequence early, the unsafe
// under-charge; 0.02 mm scan: 32/54, ~169 bands/record).
// First-null cap likewise under-charges (spike w1 EM1.6
// flies 10 rings jumping null bands; first null ~1.03
// would price 1). Decision: the raised scalar stands for
// child cap / march; the over-charge is the err-charging
// side of the pinch guard, pinned below. Rhombus/chevron
// (collapse 1.001, no ring at EM3.175+) price nothing.
//
// Hostile remainder (RED on base): exit march reads
// min(collapse_mm, perim/shrink) unguarded — a NaN collapse
// (stored/hand record) prices a NaN exit point, and
// collapse 9999 with shrink 0 marches ~9999 mm, inventing
// geometry. The generator flies at most 201 rings
// (pocketRings k <= 200), so the march is bounded by
// 200*pitch and a non-finite bound prices no march.
//
// Run: bun test lib/pipeline/raised_collapse_child.test.ts
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type AssignedEntry,
  type PlanInputLayer,
} from "./toolplan.ts";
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

// Spike w1.5 child (bbox 60x70, perim 257.075, shrink
// 44.195) inside an R60 island in an R80 outer.
type Child = {
  bbox_mm: [number, number, number, number];
  perimeter_mm: number;
  shrink: number;
  start_mm: [number, number];
  collapse_mm?: number;
};
const spikeChild = (collapse?: number): Child => ({
  bbox_mm: [20, 15, 80, 85],
  perimeter_mm: 257.075,
  shrink: 44.195,
  start_mm: [20, 15],
  ...(collapse !== undefined ? { collapse_mm: collapse } : {}),
});

function layer(children: Child[] = []): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: 20106,
      perimeter_mm: 502.655,
      min_width_mm: 30,
      depth_mm: 3,
      corner_angles_deg: [],
      bbox_mm: [-30, -30, 130, 130],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 376.991,
          bbox_mm: [-10, -10, 110, 110],
          start_mm: [110, 50],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [130, 50],
      winding_ccw: true,
      ...(children.length ? { child_outers: children } : {}),
    },
  };
}

const incr = (dia: number, collapse?: number) => {
  const t = makeEndmill(dia, st);
  return (
    estPocket(layer([spikeChild(collapse)]), t, st, null, 0, 0) -
    estPocket(layer([]), t, st, null, 0, 0)
  );
};

describe("raised collapse child cap: err-charging bound pinned", () => {
  test("EM3.175 wall in null band: raised record charges, bounded by bbox rings", () => {
    // Flown 0 rings; base collapse 1.578 <= wall 1.5875
    // prices 0 (the unsafe skip the pinch guard fixes);
    // raised 15.847 prices the ring set, never past the
    // absent/9999 bbox-bound price 74.078.
    expect(incr(3.175, 1.578)).toBeCloseTo(0, 3);
    expect(incr(3.175, 15.847)).toBeCloseTo(72.514, 3);
    expect(incr(3.175, 15.847)).toBeLessThanOrEqual(incr(3.175, 9999));
    expect(incr(3.175, undefined)).toBeCloseTo(74.078, 3);
  });

  test("EM6.35: raised cap over-charges past the flown sequence break, small", () => {
    // Flown rings d 3.175/5.715, break at 8.255: a
    // sequence-true cap (7) prices 10.343; raised 15.847
    // prices 10.597 — err-charging, never under flown.
    expect(incr(6.35, 7)).toBeCloseTo(10.343, 3);
    expect(incr(6.35, 15.847)).toBeCloseTo(10.597, 3);
    expect(incr(6.35, 15.847)).toBeGreaterThanOrEqual(incr(6.35, 7));
  });

  test("rhombus-class collapse 1.001: no ring priced at EM3.175", () => {
    expect(incr(3.175, 1.001)).toBeCloseTo(0, 3);
  });

  test("hostile child collapse: NaN/negative price as absent", () => {
    // Suite-debt chunk50: nestedconsumerguard doctrine
    // (implausible collapse prices the absent-field form,
    // annulus -5: 19.731 erased -> 31.476 absent) supersedes
    // this file's stacked-era "negative prices nothing" pin;
    // a stored -5 is a hostile record, not a vanished loop.
    expect(incr(6.35, Number.NaN)).toBeCloseTo(incr(6.35, undefined), 9);
    expect(incr(6.35, -5)).toBeCloseTo(incr(6.35, undefined), 9);
    expect(incr(6.35, 1e9)).toBeCloseTo(incr(6.35, 9999), 9);
  });
});

// Exit march entry: one pocket loop, start origin, v = +x,
// so exit.x = -(wallOff + march).
function marchEntry(
  collapse: number,
  perim: number,
  shrink: number,
  dia: number,
): AssignedEntry {
  return {
    layer: "L",
    operation: "pocket",
    tool: makeEndmill(dia, st),
    tool_id: `EM${dia}`,
    kind: "rough",
    note: "",
    seconds: 100,
    allowance_mm: 0,
    overcut_mm_per_side: 0,
    depends_on_entry: null,
    _L: {
      layer: "L",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 3,
      est: {
        perimeter_mm: perim,
        shrink,
        loop_count: 1,
        notches: [],
        island_count: 0,
        bbox_mm: [0, 0, 60, 70],
        loop_rings: [
          {
            perim_mm: perim,
            shrink,
            notches: [],
            collapse_mm: collapse,
            start_mm: [0, 0],
            outward_mm: [1, 0],
            offset_mm: [1, 0],
          },
        ],
      },
    },
  } as AssignedEntry;
}

describe("raised collapse exit march: bound pinned, hostile guarded", () => {
  test("spike w5 EM3.175: march charged to perim/shrink bound, err side", () => {
    // Flown march 3.810 (4 rings); raised collapse 18.928
    // with perim/shrink 15.100 charges march 12.700:
    // exit -(1.5875 + 12.700) = -14.2875.
    const ee = entryExit(marchEntry(18.928, 250.828, 16.611, 3.175));
    expect(ee?.exit[0]).toBeCloseTo(-14.2875, 6);
    expect(ee?.exit[1]).toBeCloseTo(0, 9);
  });

  test("spike w1.5 EM6.35: march lands on the flown innermost ring", () => {
    const ee = entryExit(marchEntry(15.847, 257.075, 44.195, 6.35));
    expect(ee?.exit[0]).toBeCloseTo(-5.715, 6);
  });

  test("rhombus collapse 1.001: no march", () => {
    const ee = entryExit(marchEntry(1.001, 257.075, 44.195, 3.175));
    expect(ee?.exit[0]).toBeCloseTo(-1.5875, 6);
  });

  test("hostile NaN collapse: finite exit, no march invented", () => {
    // Suite-debt chunk50: anchorrawfallback (validated
    // records only; bogus single-loop record anchors as
    // absent) supersedes the stacked-era perim/shrink-bound
    // march pin (-5.3975) — same NaN-collapse form pinned
    // centroid there. Finite, no march invented either way.
    const ee = entryExit(marchEntry(Number.NaN, 257.075, 44.195, 3.175));
    expect(ee).toEqual({ entry: [30, 35], exit: [30, 35] });
  });

  test("hostile collapse 9999 shrink 0: march bounded by 201 pitches", () => {
    const ee = entryExit(marchEntry(9999, 257.075, 0, 3.175));
    expect(Number.isFinite(ee?.exit[0])).toBe(true);
    // Batch4 fullpass repin (pocketkcap201): generator flies
    // 202 rings (k <= 201), estimator nRings cap 201 -> 202,
    // so the exit march bound is 201 pitches: exit
    // -(1.5875 + 201*1.27) = -256.8575 exactly.
    expect(ee?.exit[0]).toBeCloseTo(-(1.5875 + 201 * 1.27), 6);
  });

  test("hostile NaN perim/shrink: absent-form centroid, finite", () => {
    // Chunk50, as above: anchorrawfallback pins NaN
    // perim/shrink single-loop records centroid; the
    // collapse-bound march (-13.335) was the pre-composition
    // form.
    const ee = entryExit(marchEntry(15.847, Number.NaN, Number.NaN, 6.35));
    expect(ee).toEqual({ entry: [30, 35], exit: [30, 35] });
  });

  test("cross-shift: hostile record leaves no state for the next price", () => {
    const hostile = entryExit(marchEntry(Number.NaN, 257.075, 44.195, 3.175));
    const legit = entryExit(marchEntry(15.847, 257.075, 44.195, 6.35));
    const hostileAgain = entryExit(
      marchEntry(Number.NaN, 257.075, 44.195, 3.175),
    );
    expect(legit?.exit[0]).toBeCloseTo(-5.715, 6);
    expect(hostileAgain).toEqual(hostile);
  });
});
