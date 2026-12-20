// estProfile later-level helical contour priced horizontal
// (capramp3d §4.2, v426helical3d).
//
// Flown geometry (toolpaths.ts buildProfile): level 0 outer
// contours run flat at bottomZ after the lead-in ramp and
// through-cuts ramp along the slot, but every later level is
// a helical descent along the contour itself —
// contourMoves(segs, prevZ, bottomZ), z linear in arc length
// (contourMoves) — so its true feed length per contour is
// hypot(perim_i, drop_i), drop_i = prevZ - bottomZ. Levels
// run to roughBot (zBot + tabThick tabbed, else zBot), so
// with D = depth - tabThick the drops are stepdown for every
// later level except a partial last level,
// drop_i = min((i+1)*stepdown, D) - i*stepdown. estProfile
// priced every level's contour at its XY length
// (contourPerim * levels / feed): bench under-price measured
// fresh on base 98bb04d (battery §0, stored layers + chosen
// tools) container 0.0019, real 0.0026, machined 0.0120,
// eight 0.0300, kookabus 0.1274 s/job — kookabus P02's four
// short contours over 13 later levels are 0.1206 of it. (The
// capramp3d census read 0.0134/0.1315 for machined/kookabus:
// it dropped over depth, not depth - tabThick.)
//
// Exact form (brief): per level > 0,
// contours * hypot(contourPerim/contours, drop_i) replacing
// the XY term — the merged contour split evenly across loops
// (estFinish precedent; unequal loops under-price by Jensen,
// hypot convex in perim: loops 10+190 at drop 3 fly 200.464
// mm, the even split prices 200.090). Implemented as the
// delta over the XY term, guarded on contourPerim > 0, so
// a degenerate contourPerim <= 0 (a through-cut
// narrower than the tool, which the generator skips) prices
// no helical length instead of resurrecting drop/feed per
// level through hypot(negative, drop). For contourPerim > 0
// the two forms are algebraically identical.
//
// Each case decomposes estProfile term by term; the helical
// delta is the only term that moves. RED on base by exactly
// the named delta, controls pass on both trees.
//
// Run: bun test lib/pipeline/profile_helical_3d.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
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
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

const stOff = toolplanSettings(CFG);
stOff._part_z_top = {};
const stTabs = toolplanSettings({
  ...CFG,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
});
stTabs._part_z_top = {};
// EM6.35: feed 30, plunge 10, stepdown 3 (makeEndmill).
const tool = makeEndmill(6.35, stOff);
// EM1.59 (kookabus P02's tool): feed 8, plunge 8/3,
// stepdown 0.794 (makeEndmill rounds).
const tool159 = makeEndmill(1.5875, stOff);

function layer(
  name: string,
  perim: number,
  depth: number,
  contours = 1,
): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { perimeter_mm: perim, depth_mm: depth, loop_count: contours },
  };
}

/** estProfile decomposed: every term as on base, plus the
 * later-level helical delta. gap = 5 (no part z-tops),
 * RAPID 50, APPROACH 10, no loop starts. */
function terms(
  L: PlanInputLayer,
  t: ReturnType<typeof makeEndmill>,
  tabThick: number,
): { base: number; helical: number } {
  const e = L.est;
  const perim = e.perimeter_mm ?? 0;
  const depth = e.depth_mm ?? L.cut_depth;
  const feed = Math.max(t.feed_mm_s, 0.1);
  const plunge = Math.max(t.plunge_mm_s, 0.1);
  const sd = Math.max(t.stepdown_mm, 0.1);
  const contours = Math.max(1, Math.trunc(e.loop_count ?? 1));
  const D = depth - tabThick;
  const levels = Math.max(1, Math.ceil(D / sd - 1e-9)); // passes() ceilEps (v426passeseps)
  const toolR = t.dia_mm / 2;
  const contourPerim = L.layer.includes("THROUGH_CUT")
    ? perim - 2 * Math.PI * toolR * contours
    : perim + 2 * Math.PI * toolR;
  let base = (contourPerim * levels) / feed;
  let plungeS = (5 - 0.5) / plunge;
  for (let li = 1; li < levels; li++) plungeS += (5 + li * sd) / plunge;
  base += contours * plungeS;
  for (let li = 0; li < levels; li++) {
    base += (contours * (5 + Math.min((li + 1) * sd, D))) / 50;
    base += (contours * 10) / 50;
  }
  // capramp3d ac4187ab: entry ramp at true 3D length,
  // dz = min(stepdown, depth - tabThick) + 0.5. Outer prices
  // hypot(rampLen, dz); through-cut prices the excess over
  // the slot segment already in the contour term.
  {
    const rampLen = Math.max(2 * t.dia_mm, 10);
    const rampDz = Math.min(sd, depth - tabThick) + 0.5;
    if (!L.layer.includes("THROUGH_CUT")) {
      base += (contours * Math.hypot(rampLen, rampDz)) / feed;
    } else {
      const seg = Math.min(rampLen, Math.max(0, contourPerim / contours) / 2);
      base += (contours * (Math.hypot(seg, rampDz) - seg)) / feed;
    }
  }
  base += contourPerim / feed;
  if (contours > 1) {
    base +=
      contours * ((5 + depth) / 50 + (5 + depth) / plunge) +
      (contours * 10) / 50;
  }
  const per = contourPerim / contours;
  // Bottom tabbed verticals (v426tabbedbottom): count
  // scaled by perimeter (tabsForLayer), length 5, even
  // split; 2 per placed tab + single-contour start drop.
  if (tabThick > 0 && contourPerim > 0) {
    const count = perim < 80 ? 2 : perim < 150 ? 3 : 4;
    const maxFit = Math.floor(per / 7.5);
    const placed = Array.from({ length: contours }, () =>
      Math.max(0, Math.min(Math.round(count / contours), maxFit)));
    let tot = placed.reduce((a, b) => a + b, 0);
    for (let i = 0; i < contours && tot < count; i++) {
      const add = Math.min(count - tot, maxFit - placed[i]!);
      if (add > 0) { placed[i]! += add; tot += add; }
    }
    for (let i = 0; i < contours && tot > count; i++) {
      const cut = Math.min(tot - count, placed[i]!);
      placed[i]! -= cut; tot -= cut;
    }
    let transitions = 0;
    for (const n of placed) {
      if (n > 0 && per / n > 5 + 2 * toolR) transitions += 2 * n;
    }
    if (contours === 1 && transitions > 0) transitions += 1;
    base += (transitions * tabThick) / plunge;
  }
  let helical = 0;
  for (let li = 1; per > 0 && li < levels; li++) {
    const drop = Math.min((li + 1) * sd, D) - li * sd;
    helical += (contours * (Math.hypot(per, drop) - per)) / feed;
  }
  return { base, helical };
}

describe("estProfile: later levels price the helical 3D length", () => {
  test("outer, depth 10 no tabs: drops 3/3/1, helical +0.002731 s", () => {
    // Contour 96 + 2*pi*3.175 = 115.949; levels 4, the last
    // level drops only 1 (partial) — a full-stepdown drop on
    // every later level would over-price.
    const L = layer("PROFILE_THRU", 96, 10);
    const { base, helical } = terms(L, tool, 0);
    expect(helical).toBeCloseTo(0.002731, 6);
    expect(estProfile(L, tool, stOff)).toBeCloseTo(base + helical, 9);
  });

  test("outer, depth 10 tab 1: levels stop at tab height, drops 3/3, +0.002587 s", () => {
    // D = 9, levels 3: the rough levels never descend below
    // roughBot, so there is no fourth level and no drop into
    // the tab band (the bottom tabbed traversal's verticals
    // are priced separately, profile_tabbed_bottom.test.ts,
    // and included in terms()).
    const L = layer("PROFILE_THRU", 96, 10);
    const { base, helical } = terms(L, tool, 1);
    expect(helical).toBeCloseTo(0.002587, 6);
    expect(estProfile(L, tool, stTabs)).toBeCloseTo(base + helical, 9);
  });

  test("through-cut, depth 10 no tabs: contour 76.051, helical +0.004162 s", () => {
    const L = layer("THROUGH_CUT", 96, 10);
    const { base, helical } = terms(L, tool, 0);
    expect(helical).toBeCloseTo(0.004162, 6);
    expect(estProfile(L, tool, stOff)).toBeCloseTo(base + helical, 9);
  });

  test("kookabus scale: 4 contours, EM1.59, depth 11.9 tab 1, helical +0.120566 s", () => {
    // contourPerim 65.481 split over 4 contours (16.370 each),
    // 14 levels at stepdown 0.794 (makeEndmill rounds), drops 0.79375 x12 +
    // 0.58125 partial last. Short contours over many levels
    // are where the horizontal price loses the most.
    const L = layer("THROUGH_CUT", 85.43, 11.9, 4);
    const { base, helical } = terms(L, tool159, 1);
    expect(helical).toBeCloseTo(0.120566, 6);
    expect(estProfile(L, tool159, stTabs)).toBeCloseTo(base + helical, 9);
  });

  test("control: single level (depth 2.5) has no later level, delta 0", () => {
    const L = layer("PROFILE_THRU", 96, 2.5);
    const { base, helical } = terms(L, tool, 0);
    expect(helical).toBe(0);
    expect(estProfile(L, tool, stOff)).toBeCloseTo(base, 9);
  });

  test("control: degenerate through-cut (contourPerim < 0) prices no helical length", () => {
    // Perim 10 with EM6.35: contourPerim = 10 - 19.949 < 0,
    // the generator skips the loop (tool_too_large). The
    // helical term must not resurrect drop/feed per level.
    // Suite-debt: the negative-contour phantom base no longer
    // stands — a proven non-flying wire prices 0 whole.
    const L = layer("THROUGH_CUT", 10, 10);
    const { helical } = terms(L, tool, 0);
    expect(helical).toBe(0);
    expect(estProfile(L, tool, stOff)).toBe(0);
  });

  test("hostile: depth a hair over 3 stepdowns — phantom level drops ~0", () => {
    // passes() shares zLevels' -1e-9 epsilon (v426passeseps;
    // before it, depth 9.0000000001 at stepdown 3 priced a
    // phantom 4th level's XY contour): estimator and
    // generator both fly 3 levels, so the helical delta is
    // the two real drops only — the form must not invent a
    // third full-stepdown drop.
    const L = layer("PROFILE_THRU", 96, 9.0000000001);
    const { base, helical } = terms(L, tool, 0);
    expect(helical).toBeCloseTo(0.002587, 6);
    expect(estProfile(L, tool, stOff)).toBeCloseTo(base + helical, 9);
  });
});
