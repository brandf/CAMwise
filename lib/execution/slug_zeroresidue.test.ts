// Zero-counted residue priced with the estimator's own
// terms (clearprice §4 residual 4, windowweb §4.1
// decision prep, v426zeroresidue). Decision-prep only;
// clearing is NOT implemented and the clear/carve-out
// decision remains Brandon's.
//
// Basis: census-rule zero-counted classes on the census
// jobs (fresh home-config, slug_census.test.ts), re-run
// through the census classification on the stored census
// job dirs at e759ba2 — every class total reproduces the
// census to the digit. "Zero-counted" is the census rule
// (len>=tol, not tabAt, not nearEdge); the current
// validator already counts the above-band share of
// tab-dropped stock (v426excuseasym), so validator extra
// has moved since (eight P01 2336.40, P06 41.69, kook
// P02 33.35, P03 327.81) — the classes below are the
// census-rule record, unchanged.
//
// Grid pitch (counted/zero figures are pitch-dependent:
// nearEdge excuses a 2-column ring, 1-col noise is one
// stock-grid column): machined/container/real_container
// stock pitch 0.05 mm, eight_parts/kookabus 0.1 mm. The
// nearEdge ring is therefore 0.1 mm wide on machined,
// 0.2 mm on eight/kookabus. (Prepass/slice grid is
// 0.05 mm; these are stock-grid figures.)
//
// Per part, zero-counted volume mm3 (tabDropped /
// nearEdge / tabFloor / other-zero share; 1-col noise is
// a component view INSIDE tabDropped+nearEdge, not
// additive):
// - machined __single__ (pitch 0.05, H14, EM6.35):
//   0 / 29.12 / 44.67 / 0; no zero components, no 1-col.
// - eight P01 (pitch 0.1, H10, EM6.35): 26.70 / 1.90 /
//   120.93 / 1.00 of other 1.59 (0.59 counted-class but
//   outside slug components); 29 one-col components,
//   2.90 mm3 (1.00 tab + 1.90 nearEdge).
// - eight P06 (pitch 0.1, H8, EM6.35): 9.36 / 28.80 /
//   81.55 / 0; no zero components.
// - kookabus P02 (pitch 0.1, H11.9, EM0.50): 5.36 /
//   3.93 / 3.25 / 0; two zero components (16/17 cols,
//   1.90/2.02 mm3, all nearEdge), no 1-col.
// - kookabus P03 (pitch 0.1, H9, EM0.50): 10.26 / 0 /
//   5.65 / 0; no zero components.
// - container / real_container (pitch 0.05): all zero.
// Corpus zero-counted: tabDropped 51.68 + nearEdge
// 63.75 + tabFloor 256.05 + other-zero 1.00 = 372.47
// mm3. tabFloor columns are exactly 1.0 mm tall, all in
// tabAt (tab strips along the contour).
//
// Pricing, exactly clearprice's terms (makeEndmill +
// estPocket cut term min(MRR, ring sum), integrated
// headline + standalone bound). Key accounting: zero-
// counted full-height columns INSIDE counted components
// (108.60 of the 115.42 tabDropped+nearEdge mm3) are
// already inside clearprice's slug area (area =
// full-component cols*pitch^2), so their incremental
// integrated price is 0 — pricing them again would
// double-count. Genuinely unpriced residue is:
// - zero-counted components: eight P01 29x1-col
//   0.0152 s + kook P02 16-col 4.80 + 17-col 2.58
//   (ring term beats MRR 5.10) = 7.39 s integrated.
// - tabFloor bottom pass: MRR term over tabFloor area
//   at depth 1.0 (n = ceil(1/stepdown): 1 level EM6.35,
//   4 levels EM0.50) = 25.49 s integrated (machined
//   0.59, eight P01 1.59 + P06 1.07, kook P02 8.13 +
//   P03 14.13). No ring term: tabFloor is contour
//   strips with no pocket outline; MRR is the
//   estimator's area term. Slug-only clearing would not
//   traverse tabFloor outside the slug footprint — this
//   prices removing it too.
// - eight P01 other area 0.63 mm2 at mean depth 2.52:
//   0.0083 s.
// Incremental integrated total 32.89 s. Policy totals
// with residue removal: clear-all 686.64 -> 719.54 s;
// hybrid 16.51 -> 27.16 s per-component (the kook P02
// zero components are 0.4/0.5 mm wide, so dia >= width
// clears them: +7.38 s) or 19.78 s per-loop (clearprice
// residual 1: apply the rule per hole loop, kook stays
// carve-out); carve-out-all 0 s, 372.47 mm3 zero-
// counted residue left standing with the counted slug.
// Standalone bound: clear-all standalone 1443.67 ->
// 1476.65 s (group entries already paid; +cut +0.08
// ring-0 tails); hybrid groups 36.86 -> 40.12 s.
// Residue-alone standalone (own entry per part group)
// 476.18 s, dominated by kook P02 re-entering 48 levels
// from a 14.9 mm gap — a separate residue pocket layer
// is never the cheap implementation. Kookabus residue
// with in-plan EM1.00: 8.04 s integrated (zero comps
// 2.48 + tabFloor 5.56).
//
// Record qualification (v426censusrecords, censusdiv §4.2, Dec 10, 2026):
// the classes above (zero-counted 372.47 mm3 and counted
// 2789.07) are the census-rule record, verbatim; counted
// 2789.07 is the hole-slug subset, never validator
// counted. Census-era validator extra_kerf_void (mixed
// census pitches) was 4750.24 and current is 6853.23;
// current hole-slug counted is 2829.05 (excuseasym
// above-band share inside the same components). The
// zero-counted classes and their prices stand as the
// census-rule record; a §4.1 implementation re-baselines
// counted/zero at named pitch (census_divergence.test.ts
// pins the current counted table).
//
// Run: bun test lib/execution/slug_zeroresidue.test.ts
import { describe, test, expect } from "bun:test";
import {
  makeEndmill,
  TOOLPLAN_DEFAULTS,
  RAPID_MM_S,
} from "../pipeline/toolplan.ts";

// Per-part census-rule classes, mm3. pitch = stock grid.
const PARTS = [
  { job: "machined", part: "__single__", pitch: 0.05, H: 14, dia: 6.35, gap: 5,
    counted: 92.82, tabDropped: 0, nearEdge: 29.12, tabFloor: 44.6675, other: 0, otherCounted: 0 },
  { job: "eight_parts", part: "P01", pitch: 0.1, H: 10, dia: 6.35, gap: 10,
    counted: 2312.40, tabDropped: 26.70, nearEdge: 1.90, tabFloor: 120.9303, other: 1.5858, otherCounted: 0.5881 },
  { job: "eight_parts", part: "P06", pitch: 0.1, H: 8, dia: 6.35, gap: 12,
    counted: 36.72, tabDropped: 9.36, nearEdge: 28.80, tabFloor: 81.55, other: 0, otherCounted: 0 },
  { job: "kookabus", part: "P02", pitch: 0.1, H: 11.9, dia: 0.5, gap: 14.9,
    counted: 28.441, tabDropped: 5.355, nearEdge: 3.927, tabFloor: 3.25, other: 0, otherCounted: 0 },
  { job: "kookabus", part: "P03", pitch: 0.1, H: 9, dia: 0.5, gap: 17.8,
    counted: 318.69, tabDropped: 10.26, nearEdge: 0, tabFloor: 5.65, other: 0, otherCounted: 0 },
  { job: "container", part: "-", pitch: 0.05, H: 0, dia: 0, gap: 0,
    counted: 0, tabDropped: 0, nearEdge: 0, tabFloor: 0, other: 0, otherCounted: 0 },
  { job: "real_container_auto", part: "-", pitch: 0.05, H: 0, dia: 0, gap: 0,
    counted: 0, tabDropped: 0, nearEdge: 0, tabFloor: 0, other: 0, otherCounted: 0 },
] as const;

// Zero-counted full-height components (counted == 0),
// the only full-height residue outside clearprice's
// slug areas. 1-col noise is the eight P01 row.
const ZERO_COMPS = [
  { job: "eight_parts", part: "P01", count: 29, cols: 1, pitch: 0.1, w: 0.1, l: 0.1, H: 10, dia: 6.35, gap: 10, vol: 0.1 },
  { job: "kookabus", part: "P02", count: 1, cols: 16, pitch: 0.1, w: 0.4, l: 0.5, H: 11.9, dia: 0.5, gap: 14.9, vol: 1.904 },
  { job: "kookabus", part: "P02", count: 1, cols: 17, pitch: 0.1, w: 0.5, l: 0.5, H: 11.9, dia: 0.5, gap: 14.9, vol: 2.023 },
] as const;

// clearprice price(): estPocket cut term + entry terms.
function price(area: number, w: number, l: number, H: number, dia: number, gap: number) {
  const t = makeEndmill(dia, TOOLPLAN_DEFAULTS);
  const n = Math.max(1, Math.ceil(H / Math.max(t.stepdown_mm, 0.1)));
  const mrr = (n * area) / (t.feed_mm_s * t.stepover_mm);
  let ring = Infinity;
  if (w >= dia) {
    const rings = Math.max(1, Math.ceil((w / 2 - dia / 2) / t.stepover_mm - 1e-9));
    let ringLen = 0;
    for (let k = 0; k < rings; k++) {
      ringLen += Math.max(0, 2 * (w + l) - 2 * Math.PI * (dia / 2 + k * t.stepover_mm));
    }
    ring = (ringLen * n) / t.feed_mm_s;
  }
  const cut = Math.min(mrr, ring);
  let plunge = 0;
  let rapid = 0;
  for (let li = 0; li < n; li++) {
    plunge += (gap + li * t.stepdown_mm) / t.plunge_mm_s;
    rapid += (gap + Math.min((li + 1) * t.stepdown_mm, H)) / RAPID_MM_S + 10 / RAPID_MM_S;
  }
  const tail = Math.max(0, 2 * (w + l) - 2 * Math.PI * (dia / 2)) / t.feed_mm_s;
  return { n, mrr, ring, cut, plunge, rapid, tail };
}

// tabFloor bottom pass: MRR term, area = vol / 1.0 mm.
function tabFloorCut(p: (typeof PARTS)[number], dia: number = p.dia) {
  if (!p.tabFloor) return 0;
  const t = makeEndmill(dia, TOOLPLAN_DEFAULTS);
  const n = Math.max(1, Math.ceil(1.0 / Math.max(t.stepdown_mm, 0.1)));
  return (n * p.tabFloor) / (t.feed_mm_s * t.stepover_mm);
}

const zeroCompCut = (diaOverride?: number) =>
  ZERO_COMPS.reduce((a, c) => {
    const p = price(c.cols * c.pitch * c.pitch, c.w, c.l, c.H, diaOverride ?? c.dia, c.gap);
    return a + c.count * p.cut;
  }, 0);

describe("zero-counted residue pricing (clearprice §4.4)", () => {
  test("corpus zero-counted classes (census rule, stock pitch named)", () => {
    const sum = (k: "tabDropped" | "nearEdge" | "tabFloor" | "counted") =>
      PARTS.reduce((a, p) => a + p[k], 0);
    expect(sum("tabDropped")).toBeCloseTo(51.675, 3);
    expect(sum("nearEdge")).toBeCloseTo(63.747, 3);
    expect(sum("tabFloor")).toBeCloseTo(256.0478, 3);
    expect(sum("counted")).toBeCloseTo(2789.071, 2);
    const otherZero = PARTS.reduce((a, p) => a + (p.other - p.otherCounted), 0);
    expect(otherZero).toBeCloseTo(0.9977, 3);
    expect(sum("tabDropped") + sum("nearEdge") + sum("tabFloor") + otherZero)
      .toBeCloseTo(372.4675, 3);
    // 1-col noise is inside tabDropped+nearEdge, not additive:
    // zero components total 6.827 of the 115.422 full-height
    // zero-counted; the other 108.595 sits inside counted
    // components, already in clearprice's slug areas.
    const zeroCompVol = ZERO_COMPS.reduce((a, c) => a + c.count * c.vol, 0);
    expect(zeroCompVol).toBeCloseTo(6.827, 3);
    expect(sum("tabDropped") + sum("nearEdge") - zeroCompVol).toBeCloseTo(108.595, 3);
  });

  test("zero-counted components, integrated", () => {
    const oneCol = price(0.01, 0.1, 0.1, 10, 6.35, 10);
    expect(29 * oneCol.cut).toBeCloseTo(0.0152, 3);
    expect(price(0.16, 0.4, 0.5, 11.9, 0.5, 14.9).cut).toBeCloseTo(4.8, 3);
    const c17 = price(0.17, 0.5, 0.5, 11.9, 0.5, 14.9);
    expect(c17.mrr).toBeCloseTo(5.1, 3);
    expect(c17.cut).toBeCloseTo(2.5752, 3); // ring term wins
    expect(zeroCompCut()).toBeCloseTo(7.3904, 3);
  });

  test("tabFloor bottom pass + other, integrated", () => {
    const byPart = PARTS.map((p) => tabFloorCut(p));
    expect(byPart[0]).toBeCloseTo(0.5862, 3); // machined, 1 level
    expect(byPart[1]).toBeCloseTo(1.587, 3); // eight P01
    expect(byPart[2]).toBeCloseTo(1.0702, 3); // eight P06
    expect(byPart[3]).toBeCloseTo(8.125, 3); // kook P02, 4 levels EM0.50
    expect(byPart[4]).toBeCloseTo(14.125, 3); // kook P03
    expect(byPart.reduce((a, b) => a + b, 0)).toBeCloseTo(25.4934, 3);
    // eight P01 other: 0.63 mm2, mean depth 2.52, 1 level.
    expect(price(0.63, 0, 0, 1.5858 / 0.63, 6.35, 10).cut).toBeCloseTo(0.0083, 3);
  });

  test("policy totals with residue removal, integrated", () => {
    const incremental = zeroCompCut()
      + PARTS.reduce((a, p) => a + tabFloorCut(p), 0)
      + price(0.63, 0, 0, 1.5858 / 0.63, 6.35, 10).cut;
    expect(incremental).toBeCloseTo(32.8921, 3);
    // clearprice integrated totals + incremental residue.
    expect(686.6432 + incremental).toBeCloseTo(719.5353, 3); // clear-all
    const hybridResidue = tabFloorCut(PARTS[0]) + tabFloorCut(PARTS[1])
      + tabFloorCut(PARTS[2]) + zeroCompCut()
      + price(0.63, 0, 0, 1.5858 / 0.63, 6.35, 10).cut;
    expect(16.5135 + hybridResidue).toBeCloseTo(27.1556, 3); // per-component
    const kookZero = price(0.16, 0.4, 0.5, 11.9, 0.5, 14.9).cut
      + price(0.17, 0.5, 0.5, 11.9, 0.5, 14.9).cut;
    expect(16.5135 + hybridResidue - kookZero).toBeCloseTo(19.7804, 3); // per-loop
  });

  test("standalone bounds", () => {
    const tails = ZERO_COMPS.reduce((a, c) =>
      a + c.count * price(c.cols * c.pitch * c.pitch, c.w, c.l, c.H, c.dia, c.gap).tail, 0);
    expect(tails).toBeCloseTo(0.0823, 3);
    const incremental = zeroCompCut()
      + PARTS.reduce((a, p) => a + tabFloorCut(p), 0)
      + price(0.63, 0, 0, 1.5858 / 0.63, 6.35, 10).cut;
    // Entries already paid in clear-all/hybrid standalone.
    expect(1443.6744 + incremental + tails).toBeCloseTo(1476.6488, 3);
    expect(36.8552 + tabFloorCut(PARTS[0]) + tabFloorCut(PARTS[1])
      + tabFloorCut(PARTS[2]) + 29 * price(0.01, 0.1, 0.1, 10, 6.35, 10).cut
      + price(0.63, 0, 0, 1.5858 / 0.63, 6.35, 10).cut).toBeCloseTo(40.1221, 3);
    // Residue-alone: own entry per part group (full-H entry
    // where zero components exist, depth-1 where tabFloor only).
    const entry = (H: number, dia: number, gap: number) => {
      const p = price(0, 0, 0, H, dia, gap);
      return p.plunge + p.rapid;
    };
    const alone =
      tabFloorCut(PARTS[0]) + entry(1, 6.35, 5)
      + 29 * price(0.01, 0.1, 0.1, 10, 6.35, 10).cut + tabFloorCut(PARTS[1])
      + price(0.63, 0, 0, 1.5858 / 0.63, 6.35, 10).cut + entry(10, 6.35, 10)
      + tabFloorCut(PARTS[2]) + entry(1, 6.35, 12)
      + price(0.16, 0.4, 0.5, 11.9, 0.5, 14.9).cut
      + price(0.17, 0.5, 0.5, 11.9, 0.5, 14.9).cut + tabFloorCut(PARTS[3])
      + tails + entry(11.9, 0.5, 14.9)
      + tabFloorCut(PARTS[4]) + entry(1, 0.5, 17.8);
    expect(alone).toBeCloseTo(476.182, 3);
  });

  test("kookabus residue with in-plan EM1.00 (sensitivity)", () => {
    const zero = price(0.16, 0.4, 0.5, 11.9, 1.0, 14.9).cut
      + price(0.17, 0.5, 0.5, 11.9, 1.0, 14.9).cut;
    expect(zero).toBeCloseTo(2.475, 3);
    expect(tabFloorCut(PARTS[3], 1.0) + tabFloorCut(PARTS[4], 1.0))
      .toBeCloseTo(5.5625, 3);
    expect(zero + tabFloorCut(PARTS[3], 1.0) + tabFloorCut(PARTS[4], 1.0))
      .toBeCloseTo(8.0375, 3);
  });
});
