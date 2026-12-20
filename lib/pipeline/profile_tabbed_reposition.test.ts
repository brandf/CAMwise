// estProfile multi-contour bottom reposition plunge priced
// gap+depth even when entryZ is tabHeight
// (tabbedbottom §4.4, v426tabbedreposition).
//
// Flown geometry (toolpaths.ts buildProfile bottom pass):
// each multi-contour loop is repositioned from clearance
// and plunged to entryZ — tabHeight when the first atom is
// in a lifted span, else zBot. First-atom-in-tab iff the
// radius-extended span covers s=0: spans centre at
// (i+0.5)*spacing, so the first extended span starts at
// spacing/2 - length/2 - toolR <= 0 iff spacing <=
// length + 2*toolR — exactly the full-coverage condition
// (0 span transitions, v426tabbedbottom). A loop with no
// placed tab has no spans and plunges to zBot. Generator
// probe (battery §0, two 4.675 mm square holes, EM3.175,
// tabs 2x3.74x1, depth 10, clearance z=15): reposition
// plunges land at z=1 (14 mm = gap+depth-tabThick) on both
// loops; the 10 mm-hole control (spacing > extended) and
// the fit-cap placed-0 form land at z=0 (15 mm). The
// estimator charges (gap+depth)/plunge per loop
// regardless, over by tabThick/plunge per first-atom-in-
// tab loop.
//
// Estimator form: the same even-split placed[] the tabbed
// verticals use (distributeTabs replicated); loops with
// n > 0 and perContour/n <= length + 2*toolR subtract
// tabThick/plunge from the reposition plunge. Guarded as
// the verticals are (useTabs, contourPerim > 0,
// length > 0.01 — at length <= 0.01 tabSpans drops every
// span, so entryZ is zBot and nothing subtracts). Single
// contour has no reposition term and must not move.
// Bench census (battery §0): the only multi-contour
// tabbed bench layer is kookabus P02 (spacing 16.370 >
// extended 6.588, all candidates), so the five-job delta
// is zero; the form is reachable on small through-cuts
// (the probe geometry prices through tabsForLayer).
//
// Each case decomposes estProfile term by term
// (profile_tabbed_bottom precedent); the reposition delta
// is the only term that moves. RED on base by exactly the
// named delta, controls pass on both trees.
//
// Run: bun test lib/pipeline/profile_tabbed_reposition.test.ts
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

function settings(tabs: ToolplanConfig["tabs"]) {
  const st = toolplanSettings({ ...CFG, tabs });
  st._part_z_top = {};
  return st;
}
const stOff = settings({ count: 4, enabled: false, length_mm: 5, thickness_mm: 1 });
const stTabs = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 1 });
const stThick3 = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 3 });
const stTinyLen = settings({ count: 4, enabled: true, length_mm: 0.01, thickness_mm: 1 });
// EM3.175: feed 15.88, plunge 5.29, stepdown 1.587.
const tool317 = makeEndmill(3.175, stOff);
// EM6.35: feed 30, plunge 10, stepdown 3.
const tool635 = makeEndmill(6.35, stOff);
// EM6.00: feed 30, plunge 10, stepdown 3, toolR exactly 3
// (boundary case needs exact float arithmetic).
const tool600 = makeEndmill(6, stOff);

function layer(
  name: string,
  perim: number,
  depth: number,
  contours = 1,
  shrink?: number,
): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      perimeter_mm: perim,
      depth_mm: depth,
      loop_count: contours,
      ...(shrink !== undefined ? { shrink } : {}),
    },
  };
}

type Tabs = { count: number; length: number; thick: number } | null;

/** distributeTabs (toolpaths.ts) on the even split. */
function distribute(perContour: number, contours: number, count: number, length: number): number[] {
  const perims = Array(contours).fill(perContour);
  const total = perims.reduce((a, b) => a + b, 0);
  const out = perims.map((p) => {
    if (total <= 0) return 0;
    const n = Math.round((count * p) / total);
    const maxFit = Math.floor(p / (length * 1.5));
    return Math.max(0, Math.min(n, maxFit));
  });
  let placed = out.reduce((a, b) => a + b, 0);
  const order = perims.map((p, i) => i).sort((a, b) => perims[b] - perims[a]);
  for (const i of order) {
    if (placed >= count) break;
    const maxFit = Math.floor(perims[i] / (length * 1.5));
    const add = Math.min(count - placed, maxFit - out[i]);
    if (add > 0) { out[i] += add; placed += add; }
  }
  for (const i of order) {
    if (placed <= count) break;
    const cut = Math.min(placed - count, out[i]);
    out[i] -= cut; placed -= cut;
  }
  return out;
}

/** estProfile decomposed: every term as on base, plus the
 * helical delta, the tabbed-bottom verticals, and the
 * reposition-plunge correction. `tabs` is what
 * tabsForLayer returns for the case; null when tabs are
 * off or thickness >= depth. gap = 5 (no part z-tops),
 * RAPID 50, APPROACH 10, no loop starts. Through-cut
 * contour uses the shrink field when plausible
 * (0 <= shrink <= 1000/contour), else Steiner. */
function terms(
  L: PlanInputLayer,
  t: ReturnType<typeof makeEndmill>,
  tabs: Tabs,
): { base: number; helical: number; tabbed: number; reposition: number } {
  const e = L.est;
  const perim = e.perimeter_mm ?? 0;
  const depth = e.depth_mm ?? L.cut_depth;
  const feed = Math.max(t.feed_mm_s, 0.1);
  const plunge = Math.max(t.plunge_mm_s, 0.1);
  const sd = Math.max(t.stepdown_mm, 0.1);
  const contours = Math.max(1, Math.trunc(e.loop_count ?? 1));
  const tabThick = tabs ? tabs.thick : 0;
  const D = depth - tabThick;
  const levels = Math.max(1, Math.ceil(D / sd));
  const toolR = t.dia_mm / 2;
  const shrink =
    e.shrink !== undefined && Number.isFinite(e.shrink) && e.shrink >= 0 && e.shrink <= 1000 * contours
      ? e.shrink
      : 2 * Math.PI * contours;
  const contourPerim = L.layer.includes("THROUGH_CUT")
    ? perim - shrink * toolR
    : perim + 2 * Math.PI * toolR * contours;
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
  let helical = 0;
  for (let li = 1; per > 0 && li < levels; li++) {
    const drop = Math.min((li + 1) * sd, D) - li * sd;
    helical += (contours * (Math.hypot(per, drop) - per)) / feed;
  }
  let tabbed = 0;
  let reposition = 0;
  if (tabs && contourPerim > 0 && tabs.length > 0.01) {
    const ns = distribute(per, contours, tabs.count, tabs.length);
    let transitions = 0;
    let firstTabLoops = 0;
    for (const n of ns) {
      if (n > 0 && per / n > tabs.length + 2 * toolR) transitions += 2 * n;
      else if (n > 0) firstTabLoops += 1;
    }
    if (contours === 1 && transitions > 0) transitions += 1;
    tabbed = (transitions * tabs.thick) / plunge;
    // Stacked v426tabbedretractrapid: same full loops also
    // shorten the retract rapid by tabThick/RAPID each.
    if (contours > 1 && firstTabLoops > 0) reposition = (-firstTabLoops * tabs.thick) / plunge - (firstTabLoops * tabs.thick) / 50;
  }
  return { base, helical, tabbed, reposition };
}

describe("estProfile: multi-contour reposition plunge stops at tabHeight on first-atom-in-tab loops", () => {
  test("two small through holes, full coverage: 2 loops x 1 mm / plunge 5.29, -0.378 s", () => {
    // The generator-probe geometry: perim 37.4 (2 square
    // holes), shrink 16, contour 12.0, per-loop 6.0.
    // tabsForLayer: count 2 (perim < 80), length 3.74.
    // Placed [1,1], spacing 6.0 <= extended 6.915, so both
    // loops plunge to tabHeight (flown 14 mm, not 15) and
    // no span vertical is flown.
    const L = layer("THROUGH_CUT", 37.4, 10, 2, 16);
    const { base, helical, tabbed, reposition } = terms(L, tool317, { count: 2, length: 3.74, thick: 1 });
    expect(tabbed).toBe(0);
    expect(reposition).toBeCloseTo(-2 / 5.29 - 0.04, 9);
    expect(estProfile(L, tool317, stTabs)).toBeCloseTo(base + helical + tabbed + reposition, 9);
  });

  test("boundary: spacing == extended length exactly — first atom in tab, -0.200 s", () => {
    // EM6.00 (toolR exactly 3), perim 70, shrink 16:
    // contour 22, per-loop 11; length 5, extended 11. The
    // first extended span starts at exactly s=0, so entryZ
    // is tabHeight and transitions are 0 (spacing is not
    // > extended).
    const L = layer("THROUGH_CUT", 70, 10, 2, 16);
    const { base, helical, tabbed, reposition } = terms(L, tool600, { count: 2, length: 5, thick: 1 });
    expect(tabbed).toBe(0);
    expect(reposition).toBeCloseTo(-0.24, 9);
    expect(estProfile(L, tool600, stTabs)).toBeCloseTo(base + helical + tabbed + reposition, 9);
  });

  test("thickness 3 scales the correction: -6 / 5.29 s", () => {
    const L = layer("THROUGH_CUT", 37.4, 10, 2, 16);
    const { base, helical, tabbed, reposition } = terms(L, tool317, { count: 2, length: 3.74, thick: 3 });
    expect(reposition).toBeCloseTo(-6 / 5.29 - 0.12, 9);
    expect(estProfile(L, tool317, stThick3)).toBeCloseTo(base + helical + tabbed + reposition, 9);
  });

  test("hostile mixed: 3 contours, placed [1,1,0] — placed-0 loop plunges full depth", () => {
    // Perim 60.9, shrink 24: contour 22.8, per-loop 7.6,
    // count 2, length 5, extended 8.175. distributeTabs
    // rounds shares to [1,1,1] then fixes down to [1,1,0];
    // the placed-0 loop has no spans, entryZ zBot, so only
    // 2 loops subtract.
    const L = layer("THROUGH_CUT", 60.9, 10, 3, 24);
    const { base, helical, tabbed, reposition } = terms(L, tool317, { count: 2, length: 5, thick: 1 });
    expect(tabbed).toBe(0);
    expect(reposition).toBeCloseTo(-2 / 5.29 - 0.04, 9);
    expect(estProfile(L, tool317, stTabs)).toBeCloseTo(base + helical + tabbed + reposition, 9);
  });

  test("control: spacing > extended — entryZ zBot, full plunge, delta 0", () => {
    // Perim 80, shrink 16: contour 54.6, per-loop 27.3,
    // count 3, length 5, placed [1,2] (shares round to
    // [2,2], fixed down to the requested total), spacings
    // 27.3 and 13.65 > extended 8.175: 6 span verticals,
    // no reposition correction.
    const L = layer("THROUGH_CUT", 80, 10, 2, 16);
    const { base, helical, tabbed, reposition } = terms(L, tool317, { count: 3, length: 5, thick: 1 });
    expect(tabbed).toBeCloseTo(6 / 5.29, 9);
    expect(reposition).toBe(0);
    expect(estProfile(L, tool317, stTabs)).toBeCloseTo(base + helical + tabbed, 9);
  });

  test("control: single contour full coverage — no reposition term, delta 0", () => {
    // Through-cut perim 40, EM6.35: contour 20.051, count 2,
    // length capped to 4, extended 10.35 >= spacing 10.025
    // (tabbedbottom control). The descent ends at
    // tabHeight at the start; there is no reposition plunge
    // to correct.
    const L = layer("THROUGH_CUT", 40, 10);
    const { base, helical, tabbed, reposition } = terms(L, tool635, { count: 2, length: 4, thick: 1 });
    expect(tabbed).toBe(0);
    expect(reposition).toBe(0);
    expect(estProfile(L, tool635, stTabs)).toBeCloseTo(base + helical, 9);
  });

  test("hostile: fit cap places no tab on any loop — entryZ zBot, delta 0", () => {
    // Perim 55, shrink 16, EM6.35: contour 4.2, per-loop
    // 2.1, length 5, fit cap floor(2.1/7.5) = 0, placed
    // [0,0]. Generator probe placed-0 form plunges the
    // full gap+depth.
    const L = layer("THROUGH_CUT", 55, 10, 2, 16);
    const { base, helical, tabbed, reposition } = terms(L, tool635, { count: 2, length: 5, thick: 1 });
    expect(tabbed).toBe(0);
    expect(reposition).toBe(0);
    expect(estProfile(L, tool635, stTabs)).toBeCloseTo(base + helical, 9);
  });

  test("hostile: tabs off, multi-contour — reposition full depth, delta 0 exact", () => {
    const L = layer("THROUGH_CUT", 37.4, 10, 2, 16);
    const { base, helical, tabbed, reposition } = terms(L, tool317, null);
    expect(tabbed).toBe(0);
    expect(reposition).toBe(0);
    expect(estProfile(L, tool317, stOff)).toBeCloseTo(base + helical, 9);
  });

  test("hostile: thickness >= depth — useTabs false, delta 0", () => {
    const L = layer("THROUGH_CUT", 37.4, 0.8, 2, 16);
    const { base, helical, reposition } = terms(L, tool317, null);
    expect(reposition).toBe(0);
    expect(estProfile(L, tool317, stTabs)).toBeCloseTo(base + helical, 9);
  });

  test("hostile: degenerate through-cut (contourPerim < 0) subtracts nothing", () => {
    // Perim 10, 2 contours, EM6.35, no shrink: contour
    // 10 - 39.898 < 0, the generator skips the loops; the
    // correction must not resurrect a tabHeight entry.
    const L = layer("THROUGH_CUT", 10, 10, 2);
    const { base, helical, reposition } = terms(L, tool635, { count: 2, length: 2, thick: 1 });
    expect(reposition).toBe(0);
    expect(estProfile(L, tool635, stTabs)).toBeCloseTo(base + helical, 9);
  });

  test("hostile: stored record without shrink — Steiner contour sees spacing > extended, delta 0", () => {
    // Same holes as the RED case but no shrink field: the
    // Steiner contour (17.451, per-loop 8.725) prices
    // spacing > extended 6.915, so the even-split form
    // cannot see the first-atom-in-tab entry (residual
    // §4) and the estimate is byte-identical to base.
    const L = layer("THROUGH_CUT", 37.4, 10, 2);
    const { base, helical, tabbed, reposition } = terms(L, tool317, { count: 2, length: 3.74, thick: 1 });
    expect(tabbed).toBeCloseTo(4 / 5.29, 9);
    expect(reposition).toBe(0);
    expect(estProfile(L, tool317, stTabs)).toBeCloseTo(base + helical + tabbed, 9);
  });

  test("hostile: bogus exploded shrink falls back to Steiner, delta 0", () => {
    const L = layer("THROUGH_CUT", 37.4, 10, 2, 1e7);
    const { base, helical, tabbed, reposition } = terms(L, tool317, { count: 2, length: 3.74, thick: 1 });
    expect(reposition).toBe(0);
    expect(estProfile(L, tool317, stTabs)).toBeCloseTo(base + helical + tabbed, 9);
  });

  test("hostile: tab length 0.01 — tabSpans drops every span, entryZ zBot, delta 0", () => {
    const L = layer("THROUGH_CUT", 37.4, 10, 2, 16);
    const { base, helical, tabbed, reposition } = terms(L, tool317, { count: 2, length: 0.01, thick: 1 });
    expect(tabbed).toBe(0);
    expect(reposition).toBe(0);
    expect(estProfile(L, tool317, stTinyLen)).toBeCloseTo(base + helical, 9);
  });
});
