// Through-cut loop_rings collapse bands: decision pin
// (pinchbandrecord §4.3, v426throughcutcollapsebands).
//
// Pinchbandrecord emits collapse_bands_mm on pocket
// loop_rings + child_outers and contour_bands_mm on islands
// (READY cohort, not in this base), but not on the
// through-cut loop_rings record (classify THROUGH_CUT site).
// Census on base ce75833 (battery log §0, probes
// ~/workspace/tmp-scratch/v426throughcutcollapsebands/):
//
// - The only collapse_mm readers are pocket-gated
//   (pocketCuttingRings / estPocket ringfit + tail,
//   entryExit pocket march, islandFinishClip pocket-only,
//   child caps in estPocketIsland/estFinish pocket branch)
//   plus ONE pocket||through-cut reader: estFinish's
//   vanishing-loop proof. But estFinish dispatch is
//   pocket-only (finishVariant splits pockets; the
//   bull-nose pair is a pocket pair), and the generator's
//   profile finish pass exists only for stored/hand-written
//   allowance > 0 plans, which no estimator term prices
//   (toolpaths buildProfile). So no production plan prices
//   a through-cut collapse value, single or banded.
// - The through-cut consumers that DO price the record —
//   estProfile helical per-loop contours, tabbed bottom
//   (lobe outlines), entryExit profile starts, tabsForLayer,
//   planner tool pick (min_width/caps) — read
//   perim/shrink/loops starts, never collapse_mm. Measured:
//   estProfile is invariant to collapse_mm in
//   {0, 1.577, 9999, NaN, -5, 1e9} and to a hypothetical
//   collapse_bands_mm field, at EM3.175/6.35/9.525/12.7.
// - Bands describe offsetLoop ring form/null, but the
//   through-cut generator flies offsetLoopAll lobes: spike
//   60x40+tip half-width 1.5 (collapse 1.577, offsetLoop
//   null at 1.588, forms 243.756 at 3.175) flies a lobe at
//   every standard offset (188.2 at 1.588, 174.7 at 3.175).
//   A band could not price that lobe length; the linear /
//   Steiner contour model in estProfile is the (separately
//   censused) trim-regime approximation, band or no band.
// - Classify cost of emitting dead bands: the pinch scan
//   is <=256+128 offsetLoop probes + edge bisections per
//   wire (384 probes on the spike measured 1.5-2.4 s wall
//   under fleet load) for a field no consumer reads.
//   Stored five-job THROUGH_CUT layers (5 wires) carry no
//   loop_rings at all; fresh records carry collapse_mm
//   only, byte-identical under this decision.
//
// Decision: do NOT emit collapse bands on through-cut
// loop_rings, and do not add a band consumer to estProfile /
// entry / tabs. Revisit trigger: a profile finish variant
// (planner-emitted allowance > 0 profile entries priced by
// estFinish) or an estProfile collapse/vanish consumer —
// then emit at the classify THROUGH_CUT site and consume
// in that term, reusing the pinch band scan/consumer.
// Pocket/island/child bands are pinchbandrecord's; poly
// island bands, bracket-doubled loops, and the child ring
// cap single value remain its §4.2/§4.4/§4.6 residuals,
// untouched here.
//
// Run: bun test lib/pipeline/through_cut_collapse_bands.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term (+0.0158/contour EM6.35 depth8; probe L40 22.991058@ac4187ab^ -> 23.006840@HEAD, cap_ramp_3d 8/0). Fresh-measured pins; decomposition comments predate ramp term.
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  estFinish,
  entryExit,
  tabsForLayer,
  planTools,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { offsetLoop, offsetLoopAll, loopCollapseMm } from "../geometry/offset.ts";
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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = { P01: 8 };

// Spike 60x40 + tip (30,70), base half-width 1.5 at y=40:
// probe-measured perim/shrink/collapse on base ce75833.
const PERIM = 257.075;
const SHRINK = 44.195;
const COLLAPSE = 1.577;
const SPIKE_PTS = [
  { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 40 },
  { x: 31.5, y: 40 }, { x: 30, y: 70 }, { x: 28.5, y: 40 },
  { x: 0, y: 40 },
];
const spikeLoop = {
  layer: "",
  closed: true,
  segs: SPIKE_PTS.map((p, i) => ({
    kind: "line" as const,
    p1: p,
    p2: SPIKE_PTS[(i + 1) % SPIKE_PTS.length]!,
  })),
};
const contourLen = (segs: readonly unknown[]) =>
  (segs as { p1?: { x: number; y: number }; p2?: { x: number; y: number } }[]).reduce(
    (a, s) => a + (s.p1 && s.p2 ? Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) : 0),
    0,
  );

function tcLayer(collapse: number, extra: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "P01__THROUGH_CUT",
    part: "P01",
    operation: "profile",
    start_depth: 0,
    cut_depth: 8,
    est: {
      perimeter_mm: PERIM,
      min_width_mm: 40,
      depth_mm: 8,
      shrink: SHRINK,
      loop_count: 1,
      loops: [{ min_width_mm: 40, perimeter_mm: PERIM, start_mm: [0, 0], offset_mm: [1, 1] }],
      loop_rings: [{ perim_mm: PERIM, shrink: SHRINK, notches: [], collapse_mm: collapse, ...extra }],
    },
  } as PlanInputLayer;
}

describe("through-cut collapse bands: no production consumer (decision pin)", () => {
  test("generator premise: offsetLoop pinches, offsetLoopAll flies lobes", () => {
    expect(loopCollapseMm(spikeLoop as never, SPIKE_PTS)).toBeCloseTo(COLLAPSE, 2);
    // Null gap just above collapse. Cohort F stack re-pin:
    // on the composed tree (touch-scope offsetLoop) the
    // single offset is null at EM6.35's toolR too — no
    // forming band there; the lobe premise below is
    // unchanged (identical on cohort D tree, measured).
    expect(offsetLoop(spikeLoop as never, -1.588)).toBeNull();
    expect(offsetLoop(spikeLoop as never, -3.175)).toBeNull();
    // But buildProfile flies offsetLoopAll lobes either way.
    for (const d of [1.588, 3.175, 6.35]) {
      const lobes = offsetLoopAll(spikeLoop as never, -d);
      expect(lobes).toHaveLength(1);
      expect(contourLen(lobes[0]!)).toBeGreaterThan(100);
    }
    expect(contourLen(offsetLoopAll(spikeLoop as never, -3.175)[0]!)).toBeCloseTo(174.7, 0);
  });

  test("estProfile (helical/tabbed/entry pricing) never reads collapse_mm", () => {
    for (const dia of [3.175, 6.35, 9.525, 12.7]) {
      const tool = makeEndmill(dia, st);
      const base = estProfile(tcLayer(COLLAPSE), tool, st);
      for (const hostile of [0, 9999, NaN, -5, 1e9]) {
        expect(estProfile(tcLayer(hostile), tool, st)).toBe(base);
      }
      // A hypothetical bands field (fresh, stored, or hostile)
      // invents no price either.
      expect(
        estProfile(tcLayer(COLLAPSE, { collapse_bands_mm: [[3, 3.2]] }), tool, st),
      ).toBe(base);
      expect(
        estProfile(tcLayer(COLLAPSE, { collapse_bands_mm: [[NaN, -1], "x", [0, 1e9]] }), tool, st),
      ).toBe(base);
    }
    expect(estProfile(tcLayer(COLLAPSE), makeEndmill(6.35, st), st)).toBeCloseTo(19.655, 3);
    expect(estProfile(tcLayer(COLLAPSE), makeEndmill(9.525, st), st)).toBeCloseTo(9.397, 3);
  });

  test("entryExit + tabs read starts/perim, not collapse", () => {
    const tool = makeEndmill(6.35, st);
    const at = (collapse: number) =>
      entryExit({
        operation: "profile",
        tool,
        allowance_mm: 0,
        overcut_mm_per_side: 0,
        _L: tcLayer(collapse),
      } as never);
    expect(at(0)).toEqual(at(9999));
    expect(at(COLLAPSE)).toEqual({ entry: [-3.175, -3.175], exit: [-3.175, -3.175] });
    expect(tabsForLayer(tcLayer(0), st)).toEqual(tabsForLayer(tcLayer(9999), st));
  });

  test("estFinish vanishing is the sole through-cut collapse reader — dispatch-dead", () => {
    const tool = makeEndmill(6.35, st);
    // Direct call: chunk47 vanish corroboration — pinch
    // collapse 1.577 with min_width 40 (no lobe proof)
    // stands and prices as the 9999 form, not 0. This
    // branch prices no live plan (below); a profile
    // finish variant is the revisit trigger in the header.
    expect(estFinish(tcLayer(COLLAPSE), tool, st, [])).toBeCloseTo(8.752850, 5);
    expect(estFinish(tcLayer(9999), tool, st, [])).toBeCloseTo(8.752846, 5);
    // Planner dispatch: through-cut gets a single endmill
    // entry, allowance 0, no finish entry in any candidate.
    const { plans, error } = planTools([tcLayer(COLLAPSE)], st);
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    for (const p of plans) {
      expect(p.finish_pockets).toBe(0);
      for (const e of p.layers) {
        expect(e.kind).toBe("endmill");
        expect(e.allowance_mm).toBe(0);
      }
    }
  });

  test("cross-shift: collapse mutated/absent across runs, plan byte-identical", () => {
    const fresh = planTools([tcLayer(COLLAPSE)], st);
    // Stored/hand copy from a later shift: collapse rewritten
    // hostile, bands field added — same plan, no invented price.
    const stored = planTools(
      [tcLayer(NaN, { collapse_bands_mm: [[0, 9999]] })],
      st,
    );
    expect(JSON.stringify(stored.plans)).toBe(JSON.stringify(fresh.plans));
    // Bracket-doubled / never-null control (collapse 9999,
    // rect-like): same price as the pinched record.
    const doubled = planTools([tcLayer(9999)], st);
    expect(JSON.stringify(doubled.plans)).toBe(JSON.stringify(fresh.plans));
  });
});
