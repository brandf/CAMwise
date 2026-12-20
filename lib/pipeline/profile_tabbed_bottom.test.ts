// estProfile bottom tabbed traversal priced flat XY
// (helical3d §4.2, v426tabbedbottom).
//
// Flown geometry (toolpaths.ts buildProfile +
// tabbedContourMoves): the bottom pass traverses each
// contour flat at zBot outside the tab spans and flat at
// zBot + thickness inside the radius-extended spans, with
// a VERTICAL feed move at every span boundary. Z-only feed
// moves fly at plunge_mm_s (moves.ts, posts/common.ts), so
// the true extra over the XY contour term is vertical
// length at plunge rate — not a ramp hypot over the span
// at feed rate (the estProfile comment's B23 ramp claim;
// no ramp is generated). Transition count per contour:
// tabs distributed by distributeTabs (perimeter share, fit
// cap floor(perim/(1.5*length))); equal-spaced extended
// spans (length + 2*toolR) either cover the whole loop
// (spacing <= extended length: atoms all at tab height, 0
// transitions) or give 2 transitions per placed tab. A
// single contour also drops from the descent's tabHeight
// end to zBot at the start — first-atom-in-tab iff
// spacing <= extended length, the full-coverage case — so
// 2n+1 whenever transitions occur. Multi-contour loops
// are repositioned and plunged to the first atom's z, so
// 2n with no start drop. The tab-less bottom is flat at
// zBot, exact, and must not move.
//
// Estimator form: the merged contour split evenly across
// loops (helical precedent), distributeTabs replicated on
// the even split, guarded on contourPerim > 0 (a
// degenerate through-cut the generator skips prices no
// tab verticals) and on useTabs (thickness < depth).
// Bench under-price on base f9d3b6e (battery §0): container
// 1.800, real 1.400, machined 1.400, eight 8.000, kookabus
// 7.569 s/job.
//
// Each case decomposes estProfile term by term (base +
// helical delta, profile_helical_3d precedent); the tabbed
// delta is the only term that moves. RED on base by
// exactly the named delta, controls pass on both trees.
//
// Placed-0 / full-coverage (v426tabbedplaced0): a single
// contour placing no tab (fit cap, count 0, or length
// <= 0.01 filtering every span) flies its first bottom
// segment diagonal hypot(seg, thick) at feed from the
// descent's tabHeight end; seg is invisible to the est,
// so the bound thick/feed is priced. Multi-contour
// placed-0 loops reposition/plunge to zBot and fly flat
// exact. Full-coverage spans ride flat at tabHeight and
// never reach zBot, but the XY length flown is the priced
// contourPerim — exact, no term (the multi-contour
// reposition plunge to tabHeight is v426tabbedreposition).
// Bench census: no single placed-0 and no full-coverage
// loop in any plan of the five jobs; kookabus carries one
// multi placed-0 loop per plan (exact).
//
// Run: bun test lib/pipeline/profile_tabbed_bottom.test.ts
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
const stCount0 = settings({ count: 0, enabled: true, length_mm: 5, thickness_mm: 1 });
const stCount1 = settings({ count: 1, enabled: true, length_mm: 5, thickness_mm: 1 });
const stLen0 = settings({ count: 4, enabled: true, length_mm: 0, thickness_mm: 1 });
// EM6.35: feed 30, plunge 10, stepdown 3 (makeEndmill).
const tool = makeEndmill(6.35, stOff);
// EM12.70: feed 30, plunge 10, stepdown 3 (capped).
const tool127 = makeEndmill(12.7, stOff);
// EM1.59 (kookabus P02's tool): feed 8, plunge 2.67,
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
 * helical delta, plus the tabbed-bottom verticals. `tabs`
 * is what tabsForLayer returns for the case (count scaled
 * by perimeter, length capped, no part z-top cap); null
 * when tabs are off or thickness >= depth. gap = 5 (no
 * part z-tops), RAPID 50, APPROACH 10, no loop starts. */
function terms(
  L: PlanInputLayer,
  t: ReturnType<typeof makeEndmill>,
  tabs: Tabs,
): { base: number; helical: number; tabbed: number } {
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
  const contourPerim = L.layer.includes("THROUGH_CUT")
    ? perim - 2 * Math.PI * toolR * contours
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
  if (tabs && contourPerim > 0 && tabs.thick > 0) {
    if (tabs.length > 0.01) {
      const ns = distribute(per, contours, tabs.count, tabs.length);
      let transitions = 0;
      for (const n of ns) {
        if (n > 0 && per / n > tabs.length + 2 * toolR) transitions += 2 * n;
      }
      if (contours === 1 && transitions > 0) transitions += 1;
      tabbed = (transitions * tabs.thick) / plunge;
      // Placed-0 single contour (v426tabbedplaced0): spans
      // empty, descent ends at tabHeight at the start, and
      // contourMoves(zBot, zBot) flies the first segment
      // diagonal hypot(seg, thick) at feed. seg is invisible
      // to the est, so the bound thick/feed is priced
      // (hypot(seg,thick)-seg < thick for every seg > 0).
      // Multi-contour placed-0 loops are repositioned and
      // plunged to zBot, flat exact, no bound.
      if (contours === 1 && ns[0] === 0) tabbed += tabs.thick / feed;
    } else if (contours === 1) {
      // Length <= 0.01: tabSpans filters every span out
      // (width > 0.01 required), same empty-span diagonal.
      tabbed = tabs.thick / feed;
    }
  }
  return { base, helical, tabbed };
}

describe("estProfile: bottom tabbed traversal prices the lift/drop verticals", () => {
  test("outer, perim 96 depth 10 tab 1: 3 tabs, 2n+1 = 7 verticals, +0.700 s", () => {
    // tabsForLayer scales count by perimeter: 96 < 150, so
    // 3 tabs (not the configured 4), length 5. Contour
    // 115.949, spacing 38.65 > extended 11.35, so 6 span
    // transitions + the single-contour start drop.
    const L = layer("PROFILE_THRU", 96, 10);
    const { base, helical, tabbed } = terms(L, tool, { count: 3, length: 5, thick: 1 });
    expect(tabbed).toBeCloseTo(0.7, 9);
    expect(estProfile(L, tool, stTabs)).toBeCloseTo(base + helical + tabbed, 9);
  });

  test("outer, perim 200 depth 10 tab 3: 4 tabs, 9 verticals x 3 mm, +2.700 s", () => {
    // Thickness scales the verticals at plunge rate; a span
    // hypot at feed would price 4*(hypot(5,3)-5)/30 =
    // 0.111 s for a ramp that is never flown.
    const L = layer("PROFILE_THRU", 200, 10);
    const { base, helical, tabbed } = terms(L, tool, { count: 4, length: 5, thick: 3 });
    expect(tabbed).toBeCloseTo(2.7, 9);
    expect(estProfile(L, tool, stThick3)).toBeCloseTo(base + helical + tabbed, 9);
  });

  test("kookabus scale: 4 contours, EM1.59, depth 11.9 tab 1, +2.247 s", () => {
    // Count 3 over 4 contours of 16.370: distributeTabs
    // places [0,1,1,1] (round shares 1 each, fix down to
    // the requested total), spacing 16.37 > extended 6.59,
    // 6 transitions, no start drop (multi-contour
    // reposition plunges to the first atom's z).
    const L = layer("THROUGH_CUT", 85.43, 11.9, 4);
    const { base, helical, tabbed } = terms(L, tool159, { count: 3, length: 5, thick: 1 });
    expect(tabbed).toBeCloseTo(6 / 2.67, 9);
    expect(estProfile(L, tool159, stTabs)).toBeCloseTo(base + helical + tabbed, 9);
  });

  test("multi-contour outer: 2 contours, 4 tabs, 8 verticals, no start drop, +0.800 s", () => {
    const L = layer("PROFILE_THRU", 300, 10, 2);
    const { base, helical, tabbed } = terms(L, tool, { count: 4, length: 5, thick: 1 });
    expect(tabbed).toBeCloseTo(0.8, 9);
    expect(estProfile(L, tool, stTabs)).toBeCloseTo(base + helical + tabbed, 9);
  });

  test("control: tabs off — bottom flat at zBot, delta 0 exact", () => {
    const L = layer("PROFILE_THRU", 96, 10);
    const { base, helical, tabbed } = terms(L, tool, null);
    expect(tabbed).toBe(0);
    expect(estProfile(L, tool, stOff)).toBeCloseTo(base + helical, 9);
  });

  test("control: full-coverage spans — lifted intervals cover the loop, delta 0", () => {
    // Through-cut perim 40, EM6.35: contour 20.051, count 2,
    // length capped to 4, extended 10.35 >= spacing 10.025,
    // so every atom rides at tab height and no vertical is
    // flown (the traversal never reaches zBot).
    const L = layer("THROUGH_CUT", 40, 10);
    const { base, helical, tabbed } = terms(L, tool, { count: 2, length: 4, thick: 1 });
    expect(tabbed).toBe(0);
    expect(estProfile(L, tool, stTabs)).toBeCloseTo(base + helical, 9);
  });

  test("placed-0 fit cap, single contour: diagonal bound thick/feed priced", () => {
    // Through-cut perim 45, EM12.70: contour 5.102, count 2
    // length 5, fit cap floor(5.102/7.5) = 0, so
    // distributeTabs places none, spans are empty, and the
    // bottom traversal's first segment flies diagonal from
    // tabHeight to zBot (generator pin:
    // lib/execution/tabbed_placed0.test.ts, 8x8 slot first
    // seg 1.650, extra hypot(1.65,1)-1.65 = 0.279 mm =
    // 0.0093 s at feed 30). seg is invisible to the est;
    // the bound 1/30 = 0.0333 s is priced.
    const L = layer("THROUGH_CUT", 45, 10);
    const { base, helical, tabbed } = terms(L, tool127, { count: 2, length: 5, thick: 1 });
    expect(tabbed).toBeCloseTo(1 / 30, 9);
    expect(estProfile(L, tool127, stTabs)).toBeCloseTo(base + helical + tabbed, 9);
  });

  test("placed-0 count 0, single contour: diagonal bound priced", () => {
    // Config count 0 with tabs enabled: useTabs still holds
    // (rough levels stop at tabHeight), spans empty, same
    // first-segment diagonal on a full-size contour.
    const L = layer("PROFILE_THRU", 96, 10);
    const { base, helical, tabbed } = terms(L, tool, { count: 0, length: 5, thick: 1 });
    expect(tabbed).toBeCloseTo(1 / 30, 9);
    expect(estProfile(L, tool, stCount0)).toBeCloseTo(base + helical + tabbed, 9);
  });

  test("placed-0 thickness 3: bound scales with thickness", () => {
    const L = layer("THROUGH_CUT", 45, 10);
    const { base, helical, tabbed } = terms(L, tool127, { count: 2, length: 5, thick: 3 });
    expect(tabbed).toBeCloseTo(3 / 30, 9);
    expect(estProfile(L, tool127, stThick3)).toBeCloseTo(base + helical + tabbed, 9);
  });

  test("hostile: length 0, single contour — spans filtered, bound priced", () => {
    // tabSpans keeps only spans wider than 0.01, so a zero
    // (or negative) configured length flies the empty-span
    // diagonal even though distributeTabs would place tabs.
    const L = layer("PROFILE_THRU", 96, 10);
    const { base, helical, tabbed } = terms(L, tool, { count: 4, length: 0, thick: 1 });
    expect(tabbed).toBeCloseTo(1 / 30, 9);
    expect(estProfile(L, tool, stLen0)).toBeCloseTo(base + helical + tabbed, 9);
  });

  test("control: multi-contour placed-0 loops — repositioned to zBot, no bound", () => {
    // 2 contours, per-contour 2.551, fit cap 0 on both:
    // each loop is repositioned and plunged to entryZ =
    // zBot (firstTab false), then flat — exact, bound 0.
    // (Bench form: kookabus P02 ns[0,1,1,1].)
    const L = layer("THROUGH_CUT", 45, 10, 2);
    const { base, helical, tabbed } = terms(L, tool127, { count: 1, length: 4.5, thick: 1 });
    expect(tabbed).toBe(0);
    expect(estProfile(L, tool127, stCount1)).toBeCloseTo(base + helical, 9);
  });

  test("hostile: thickness >= depth — useTabs false, bottom flat, delta 0", () => {
    const L = layer("PROFILE_THRU", 96, 0.8);
    const { base, helical, tabbed } = terms(L, tool, null);
    expect(tabbed).toBe(0);
    expect(estProfile(L, tool, stTabs)).toBeCloseTo(base + helical, 9);
  });

  test("hostile: degenerate through-cut (contourPerim < 0) prices no verticals", () => {
    // Perim 10 with EM6.35: contourPerim = 10 - 19.949 < 0,
    // the generator skips the loop (tool_too_large); the
    // tab term must not resurrect verticals for it.
    const L = layer("THROUGH_CUT", 10, 10);
    const { tabbed } = terms(L, tool, { count: 2, length: 2, thick: 1 });
    expect(tabbed).toBe(0);
    // Suite-debt: proven non-flying wire prices 0 whole.
    expect(estProfile(L, tool, stTabs)).toBe(0);
  });
});
