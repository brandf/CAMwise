// estProfile bottom-pass reposition retract rapid priced
// gap+depth per loop (tabbedreposition §4.1,
// v426tabbedretractrapid).
//
// Flown vertical-rapid ledger of the bottom entry
// (toolpaths.ts buildProfile, measured by generator probe,
// battery §0): descent inter-loop retracts leave the
// descent's bottomZ = tabHeight (useTabs), the first
// bottom-pass reposition retracts from that same
// tabHeight descent exit, later repositions retract from
// the previous loop's bottom-traversal end (tabHeight iff
// that loop is full-coverage — extended spans
// length + 2*toolR cover the loop, spacing <= extended,
// so every atom rides at tab height; else zBot), and the
// entry's final retract leaves the last loop's end on
// the same rule. The estimator prices that ledger as the
// bottom level's rapid term (contours x gap+depth-tabThick:
// descent inter-loop + final) plus the reposition term
// (contours x gap+depth). Net over-price: reposition
// origins at tabHeight (1 descent exit + full-coverage
// previous loops) minus the final retract's under-price
// when the last loop ends at zBot — exactly
// fullCoverageLoops x tabThick, at RAPID_MM_S. The
// non-full and placed-0 forms net exact (descent-exit
// over cancels final under; probe: control and placed-0
// both fly 58 mm against 58 priced, full-coverage flies
// 56 against 58 at tabThick 1, contours 2). A single
// contour has no reposition and its final retract is
// already priced gap+depth-tabThick, exact full or not
// (placed0 census). Correction: subtract
// fullCoverageLoops * tabThick / RAPID_MM_S from the
// multi-contour reposition rapid, full loops counted
// from the same even-split placed[] as the tabbed
// verticals (placed > 0 and spacing <= length + 2*toolR),
// same guards (useTabs, contourPerim > 0, length > 0.01).
// Stacked composition: v426tabbedreposition's plunge
// subtraction counts the same full-coverage loops, so the
// combined correction is fullLoops*tabThick*(1/RAPID +
// 1/plunge); expected values below carry both halves.
//
// Each case decomposes estProfile term by term
// (profile_tabbed_bottom precedent); the retract
// correction is the only term that moves. RED on base
// by exactly the named delta, controls pass on both
// trees. Bench census (battery §0): the only
// multi-contour tabbed layer in the five jobs is
// kookabus P02 THROUGH_CUT, full-coverage loops 0 in
// every candidate — production delta zero, no pin moves.
//
// Run: bun test lib/pipeline/profile_tabbed_retract_rapid.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  tabsForLayer,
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
const stTabs2 = settings({ count: 2, enabled: true, length_mm: 3.74, thickness_mm: 1 });
const stThick3 = settings({ count: 2, enabled: true, length_mm: 3.74, thickness_mm: 3 });
const stBoundary = settings({ count: 2, enabled: true, length_mm: 4, thickness_mm: 1 });
const stCount4 = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 1 });
const stCount0 = settings({ count: 0, enabled: true, length_mm: 5, thickness_mm: 1 });
const stLen001 = settings({ count: 2, enabled: true, length_mm: 0.01, thickness_mm: 1 });
// EM3.175: feed 15.88, plunge 5.29, stepdown 1.588.
const tool317 = makeEndmill(3.175, stOff);
// EM6.00: feed 30, plunge 10, stepdown 3 (exact floats).
const tool600 = makeEndmill(6.0, stOff);
// EM6.35: feed 30, plunge 10, stepdown 3.
const tool635 = makeEndmill(6.35, stOff);
// EM12.70: feed 30, plunge 10, stepdown 3 (capped).
const tool127 = makeEndmill(12.7, stOff);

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

/** distributeTabs (toolpaths.ts) on the even split, as
 * estProfile's bottom block replicates it. */
function distribute(perContour: number, contours: number, count: number, length: number): number[] {
  const maxFit = Math.floor(perContour / (length * 1.5));
  const placed = Array.from({ length: contours }, () =>
    Math.max(0, Math.min(Math.round(count / contours), maxFit)),
  );
  let placedTotal = placed.reduce((a, b) => a + b, 0);
  for (let i = 0; i < contours && placedTotal < count; i++) {
    const add = Math.min(count - placedTotal, maxFit - placed[i]!);
    if (add > 0) { placed[i]! += add; placedTotal += add; }
  }
  for (let i = 0; i < contours && placedTotal > count; i++) {
    const cut = Math.min(placedTotal - count, placed[i]!);
    placed[i]! -= cut; placedTotal -= cut;
  }
  return placed;
}

/** estProfile decomposed: every term as on base, plus the
 * helical delta, plus the tabbed-bottom verticals, plus
 * the reposition retract-rapid correction. `tabs` is what
 * tabsForLayer returns for the case when useTabs holds;
 * null when tabs are off or thickness >= depth. gap = 5
 * (no part z-tops), RAPID 50, APPROACH 10, no loop
 * starts. */
function terms(
  L: PlanInputLayer,
  t: ReturnType<typeof makeEndmill>,
  tabs: Tabs,
): { base: number; helical: number; tabbed: number; retract: number } {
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
    ? e.shrink !== undefined && Number.isFinite(e.shrink) && e.shrink >= 0 && e.shrink <= 1000 * contours
      ? perim - e.shrink * toolR
      : perim - 2 * Math.PI * toolR * contours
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
  let retract = 0;
  if (tabs && contourPerim > 0 && tabs.length > 0.01) {
    const ns = distribute(per, contours, tabs.count, tabs.length);
    let transitions = 0;
    let fullLoops = 0;
    for (const n of ns) {
      if (n > 0 && per / n > tabs.length + 2 * toolR) transitions += 2 * n;
      if (n > 0 && per / n <= tabs.length + 2 * toolR) fullLoops += 1;
    }
    if (contours === 1 && transitions > 0) transitions += 1;
    tabbed = (transitions * tabs.thick) / plunge;
    if (contours > 1) retract = -(fullLoops * tabs.thick) / 50 - (fullLoops * tabs.thick) / plunge;
  }
  return { base, helical, tabbed, retract };
}

function check(
  L: PlanInputLayer,
  t: ReturnType<typeof makeEndmill>,
  st: ReturnType<typeof settings>,
  tabs: Tabs,
  expectedRetract: number,
) {
  if (tabs) {
    expect(tabsForLayer(L, st)).toEqual({
      count: tabs.count,
      length_mm: tabs.length,
      thickness_mm: tabs.thick,
    });
  }
  const { base, helical, tabbed, retract } = terms(L, t, tabs);
  expect(retract).toBeCloseTo(expectedRetract, 9);
  expect(estProfile(L, t, st)).toBeCloseTo(base + helical + tabbed + retract, 9);
}

// Two small through holes, contour 6.0/loop: perim =
// 12 + 2*pi*toolR*2 (Steiner, no shrink record).
const smallHoles = () => layer("THROUGH_CUT", 12 + 4 * Math.PI * 1.5875, 10, 2);

describe("estProfile: tabbed reposition retract rapid prices the tabHeight exit", () => {
  test("two small through holes full coverage: -2*1/50 = -0.040 s", () => {
    // tabsForLayer caps length to perim/10 = 3.19, count 2;
    // placed [1,1], spacing 6.0 <= extended 3.19+3.175 =
    // 6.365, both loops full-coverage, 0 transitions.
    check(smallHoles(), tool317, stTabs2, { count: 2, length: 3.19, thick: 1 }, -0.04 - 2 / 5.29);
  });

  test("boundary spacing == extended exactly (EM6.00, shrink 8): -0.040 s", () => {
    // Contour 44 - 8*3 = 20, per 10, placed [1,1], spacing
    // 10 == extended 4+6 exactly — lifted intervals just
    // cover, ends at tabHeight.
    check(layer("THROUGH_CUT", 44, 10, 2, 8), tool600, stBoundary, { count: 2, length: 4, thick: 1 }, -0.24);
  });

  test("thickness 3 full coverage: -2*3/50 = -0.120 s", () => {
    check(smallHoles(), tool317, stThick3, { count: 2, length: 3.19, thick: 3 }, -0.12 - 6 / 5.29);
  });

  test("hostile mixed 3 contours placed [0,1,1]: only full placed loops, -0.040 s", () => {
    // Contour 6.0/loop, count 2 over 3 loops distributes
    // [0,1,1]; the placed-0 loop ends at zBot and prices
    // no correction, the two full loops do.
    const L = layer("THROUGH_CUT", 18 + 6 * Math.PI * 1.5875, 10, 3);
    check(L, tool317, stTabs2, { count: 2, length: 3.74, thick: 1 }, -0.04 - 2 / 5.29);
  });

  test("four full-coverage loops (EM12.70): -4*1/50 = -0.080 s", () => {
    // Contour 16/loop, placed [1,1,1,1], spacing 16 <=
    // extended 5+12.7 = 17.7.
    const L = layer("THROUGH_CUT", 64 + 8 * Math.PI * 6.35, 10, 4);
    check(L, tool127, stCount4, { count: 4, length: 5, thick: 1 }, -0.48);
  });

  test("control: spacing > extended — descent-exit over cancels final under, delta 0", () => {
    // Contour 160.102, per 80.051, placed [2,2], spacing
    // 40.026 > extended 11.35; 8 tabbed verticals stand.
    check(layer("THROUGH_CUT", 200, 10, 2), tool635, stCount4, { count: 4, length: 5, thick: 1 }, 0);
  });

  test("control: single-contour full coverage — no reposition, delta 0", () => {
    // Contour 20.051, placed [2], spacing 10.025 <=
    // extended 10.35; the only retract is the final one,
    // already priced gap+depth-tabThick in the level term.
    check(layer("THROUGH_CUT", 40, 10, 1), tool635, stCount4, { count: 2, length: 4, thick: 1 }, 0);
  });

  test("hostile: count 0 placed-0 loops — ends at zBot, net exact, delta 0", () => {
    check(smallHoles(), tool317, stCount0, { count: 0, length: 3.19, thick: 1 }, 0);
  });

  test("control: tabs off — bottom flat at zBot, delta 0 exact", () => {
    check(smallHoles(), tool317, stOff, null, 0);
  });

  test("hostile: thickness >= depth — useTabs false, delta 0", () => {
    const L = layer("THROUGH_CUT", 12 + 4 * Math.PI * 1.5875, 0.8, 2);
    check(L, tool317, stTabs2, null, 0);
  });

  test("hostile: degenerate through-cut (contourPerim < 0) prices no correction", () => {
    check(layer("THROUGH_CUT", 10, 10, 2), tool635, stTabs2, { count: 2, length: 2, thick: 1 }, 0);
  });

  test("hostile: stored record without shrink — Steiner contour places none, delta 0", () => {
    // Boundary geometry without the shrink field: contour
    // 44 - 2*pi*3*2 = 6.301, per 3.150, fit cap 0 — the
    // est cannot see the full-coverage exit.
    check(layer("THROUGH_CUT", 44, 10, 2), tool600, stBoundary, { count: 2, length: 4, thick: 1 }, 0);
  });

  test("hostile: bogus exploded shrink — Steiner fallback, delta 0", () => {
    check(layer("THROUGH_CUT", 44, 10, 2, 1e15), tool600, stBoundary, { count: 2, length: 4, thick: 1 }, 0);
  });

  test("hostile: tab length 0.01 — tabSpans drops every span, delta 0", () => {
    check(smallHoles(), tool317, stLen001, { count: 2, length: 0.01, thick: 1 }, 0);
  });
});
