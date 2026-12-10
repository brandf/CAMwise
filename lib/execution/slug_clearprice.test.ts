// Hole-clearing priced with the estimator's own terms
// (slugcensus §4.2, windowweb §4.1 decision prep,
// v426clearprice). Replaces the census battery §3 hand
// estimate (feed mm at assumed 0.5-dia stepover/stepdown
// caps) with estProfile/estPocket terms read first-hand
// from lib/pipeline/toolplan.ts:
//
// - Tool terms come from makeEndmill over TOOLPLAN_DEFAULTS:
//   feed min(30, max(8, 5*dia)), plunge feed/3, stepdown
//   min(3.0, 0.5*dia), stepover 0.40*dia (not the hand
//   estimate's 0.5*dia). EM6.35: 30 / 10 / 3.0 / 2.54.
//   EM0.50: 8 / 2.67 / 0.25 / 0.20. EM1.00: 8 / 2.67 /
//   0.5 / 0.4.
// - Levels n = passes(H, stepdown) = ceil(H/stepdown - 1e-9),
//   full slug height H (tab floor is a separate census
//   class; a tab-aware bottom pass clears the core).
// - Cut term is estPocket's: min(MRR, ring sum), where
//   MRR = n*area/(feed*stepover) and the ring sum prices
//   concentric rings at toolR + k*stepover inside the
//   slug bbox outline (Steiner shrink 2*pi). Rings form
//   only when slug width >= dia: a sub-tool slug has no
//   ring (estPocket's no-ring guard returns 0 for it —
//   verified in the battery §0 probe), so its centre
//   pass is priced by the MRR term alone.
// - Headline seconds are the INTEGRATED incremental cost:
//   clearing rings added at the through-cut contour's own
//   levels, whose entry plunge / retract / approach terms
//   estProfile already charges — charging them again per
//   slug would double-count. The STANDALONE bound adds
//   estPocket's entry terms back (one entry per level per
//   slug-bearing loop group: plunge sum (gap+li*stepdown)
//   /plunge, retract+nominal-approach rapids at 50 mm/s,
//   bottom ring-0 tail), with gap = max part z-top + 5 -
//   part z-top (clearanceGapMm with the census jobs' true
//   part tops). A clearing pass implemented as a separate
//   pocket layer costs the standalone bound; integrated
//   into the profile generator it costs the headline.
//
// Slugs are the census counted components (counted > 0;
// battery v426slugcensus §0 probe logs): area =
// cols*pitch^2, bbox and H as measured. Zero-counted
// residue (1-column noise, tab-dropped/nearEdge pieces)
// is not priced. Dia is the job's through-cut tool.
//
// Headline (integrated): clear-all 686.64 s across the
// corpus, hybrid (clear when dia >= slug width or
// dia >= 3 mm) 16.51 s, carve-out-all 0 s. The hybrid
// clears every EM6.35 slug plus one 0.1 mm-wide kookabus
// P02 sliver (3.30 s of the 16.51; the rule applied per
// component, not per loop — see battery §4) and captures
// 2443.27 of 2789.07 counted mm3 (87.6%). Clear-all adds
// kookabus 673.43 s (7.1% of its 9543.2 s plan) for the
// remaining 12.4%; even clearing kookabus with the
// EM1.00 already in its plan costs 118.63 s integrated.
// Standalone bound: clear-all 1443.67 s, hybrid groups
// (machined + eight_parts) 36.86 s. The decision is
// Brandon's (windowweb §4.1); this record only prices it.
//
// Record qualification (v426censusrecords, censusdiv §4.2, Dec 10, 2026):
// the figures above are the census-rule record, verbatim.
// The capture denominator 2789.07 is the hole-slug subset, never validator
// counted: census-era validator extra_kerf_void (mixed census
// pitches) was 4750.24 and current is 6853.23 — pocket/kerf
// residue (machined wedges 389.07, kookabus P01 3551.696
// current) is outside this price, not captured by it. The
// 2443.27 / 87.6% capture is per-component census rule;
// current hole-slug counted is 2829.05 and the per-loop
// hybrid captures 2467.90 = 87.2% (~0.3 points moved, under
// the 5-point re-price trigger; slug areas unchanged, so
// the seconds above stand, censusdiv §0). Pins below stay
// census-rule.
//
// Run: bun test lib/execution/slug_clearprice.test.ts
import { describe, test, expect } from "bun:test";
import {
  makeEndmill,
  TOOLPLAN_DEFAULTS,
  RAPID_MM_S,
} from "../pipeline/toolplan.ts";

interface Slug {
  job: string;
  part: string;
  area: number; // mm2, cols * pitch^2
  w: number; // bbox narrow side, mm
  l: number; // bbox long side, mm
  H: number; // slug height, mm
  dia: number; // through-cut tool, mm
  gap: number; // clearance gap, mm
  counted: number; // census counted volume, mm3
}

const machinedSlug = (): Slug => ({
  job: "machined", part: "__single__", area: 871 * 0.0025,
  w: 2.8, l: 2.8, H: 14, dia: 6.35, gap: 5, counted: 23.21,
});

const SLUGS: Slug[] = [
  machinedSlug(), machinedSlug(), machinedSlug(), machinedSlug(),
  { job: "eight_parts", part: "P01", area: 23381 * 0.01, w: 17.3, l: 17.3, H: 10, dia: 6.35, gap: 10, counted: 2312.40 },
  { job: "eight_parts", part: "P06", area: 250 * 0.01, w: 3.2, l: 3.2, H: 8, dia: 6.35, gap: 12, counted: 8.40 },
  { job: "eight_parts", part: "P06", area: 250 * 0.01, w: 3.2, l: 3.2, H: 8, dia: 6.35, gap: 12, counted: 11.36 },
  { job: "eight_parts", part: "P06", area: 218 * 0.01, w: 2.4, l: 3.1, H: 8, dia: 6.35, gap: 12, counted: 7.12 },
  { job: "eight_parts", part: "P06", area: 218 * 0.01, w: 2.4, l: 3.1, H: 8, dia: 6.35, gap: 12, counted: 9.84 },
  { job: "kookabus", part: "P02", area: 11 * 0.01, w: 0.1, l: 1.1, H: 11.9, dia: 0.5, gap: 14.9, counted: 1.31 },
  { job: "kookabus", part: "P02", area: 123 * 0.01, w: 1.0, l: 3.9, H: 11.9, dia: 0.5, gap: 14.9, counted: 14.64 },
  { job: "kookabus", part: "P02", area: 150 * 0.01, w: 1.1, l: 3.9, H: 11.9, dia: 0.5, gap: 14.9, counted: 12.49 },
  { job: "kookabus", part: "P03", area: 3655 * 0.01, w: 1.7, l: 21.5, H: 9, dia: 0.5, gap: 17.8, counted: 318.69 },
];

function price(s: Slug, dia = s.dia) {
  const t = makeEndmill(dia, TOOLPLAN_DEFAULTS);
  const n = Math.max(1, Math.ceil(s.H / Math.max(t.stepdown_mm, 0.1)));
  const mrr = (n * s.area) / (t.feed_mm_s * t.stepover_mm);
  let ring = Infinity;
  if (s.w >= dia) {
    const rings = Math.max(
      1,
      Math.ceil((s.w / 2 - dia / 2) / t.stepover_mm - 1e-9),
    );
    let ringLen = 0;
    for (let k = 0; k < rings; k++) {
      ringLen += Math.max(
        0,
        2 * (s.w + s.l) - 2 * Math.PI * (dia / 2 + k * t.stepover_mm),
      );
    }
    ring = (ringLen * n) / t.feed_mm_s;
  }
  const cut = Math.min(mrr, ring);
  let plunge = 0;
  let rapid = 0;
  for (let li = 0; li < n; li++) {
    plunge += (s.gap + li * t.stepdown_mm) / t.plunge_mm_s;
    rapid +=
      (s.gap + Math.min((li + 1) * t.stepdown_mm, s.H)) / RAPID_MM_S +
      10 / RAPID_MM_S;
  }
  const tail =
    Math.max(0, 2 * (s.w + s.l) - 2 * Math.PI * (dia / 2)) / t.feed_mm_s;
  return { n, mrr, ring, cut, plunge, rapid, tail };
}

const hybridClears = (s: Slug) => s.dia >= s.w || s.dia >= 3;

describe("hole-clearing estimator pricing (slugcensus §4.2)", () => {
  test("estimator tool terms (makeEndmill over defaults)", () => {
    const em635 = makeEndmill(6.35, TOOLPLAN_DEFAULTS);
    expect([em635.feed_mm_s, em635.plunge_mm_s, em635.stepdown_mm, em635.stepover_mm])
      .toEqual([30, 10, 3, 2.54]);
    const em050 = makeEndmill(0.5, TOOLPLAN_DEFAULTS);
    expect([em050.feed_mm_s, em050.plunge_mm_s, em050.stepdown_mm, em050.stepover_mm])
      .toEqual([8, 2.67, 0.25, 0.2]);
    const em100 = makeEndmill(1.0, TOOLPLAN_DEFAULTS);
    expect([em100.feed_mm_s, em100.plunge_mm_s, em100.stepdown_mm, em100.stepover_mm])
      .toEqual([8, 2.67, 0.5, 0.4]);
  });

  test("per-slug integrated clearing seconds", () => {
    const cuts = SLUGS.map((s) => price(s).cut);
    // machined x4 (sub-tool centre pass, MRR term)
    for (let i = 0; i < 4; i++) expect(cuts[i]).toBeCloseTo(0.1429, 3);
    // eight P01 window (MRR beats ring sum 13.32)
    expect(price(SLUGS[4]!).ring).toBeCloseTo(13.3166, 3);
    expect(cuts[4]).toBeCloseTo(12.2735, 3);
    // eight P06 x4 (sub-tool)
    expect(cuts[5]).toBeCloseTo(0.0984, 3);
    expect(cuts[6]).toBeCloseTo(0.0984, 3);
    expect(cuts[7]).toBeCloseTo(0.0858, 3);
    expect(cuts[8]).toBeCloseTo(0.0858, 3);
    // kookabus P02 sliver + two slugs (MRR beats ring sum)
    expect(cuts[9]).toBeCloseTo(3.3, 3);
    expect(cuts[10]).toBeCloseTo(36.9, 3);
    expect(cuts[11]).toBeCloseTo(45.0, 3);
    // kookabus P03: ring sum 588.23 beats MRR 822.38
    expect(price(SLUGS[12]!).mrr).toBeCloseTo(822.375, 3);
    expect(cuts[12]).toBeCloseTo(588.2296, 3);
  });

  test("per-job and policy totals, integrated", () => {
    const perJob = (pred: (s: Slug) => boolean) => {
      const out: Record<string, number> = {};
      for (const s of SLUGS) {
        if (pred(s)) out[s.job] = (out[s.job] ?? 0) + price(s).cut;
      }
      return out;
    };
    const clearAll = perJob(() => true);
    expect(clearAll.machined).toBeCloseTo(0.5715, 3);
    expect(clearAll.eight_parts).toBeCloseTo(12.642, 3);
    expect(clearAll.kookabus).toBeCloseTo(673.4296, 3);
    const total = Object.values(clearAll).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(686.6432, 3);

    const hybrid = perJob(hybridClears);
    expect(hybrid.machined).toBeCloseTo(0.5715, 3);
    expect(hybrid.eight_parts).toBeCloseTo(12.642, 3);
    // Only the 0.1 mm-wide P02 sliver clears on kookabus.
    expect(hybrid.kookabus).toBeCloseTo(3.3, 3);
    const hybridTotal = Object.values(hybrid).reduce((a, b) => a + b, 0);
    expect(hybridTotal).toBeCloseTo(16.5135, 3);

    // Carve-out-all costs no machine time by construction.
    const carveAll = 0;
    expect(carveAll).toBe(0);

    // Hybrid captures 87.6% of counted slug volume.
    const countedHybrid = SLUGS.filter(hybridClears)
      .reduce((a, s) => a + s.counted, 0);
    expect(countedHybrid).toBeCloseTo(2443.27, 2);
    expect(countedHybrid / 2789.07).toBeGreaterThan(0.87);
    expect(countedHybrid / 2789.07).toBeLessThan(0.88);
  });

  test("standalone bound (entry terms per loop group)", () => {
    const groups = new Map<string, Slug[]>();
    for (const s of SLUGS) {
      const k = `${s.job}/${s.part}`;
      groups.set(k, [...(groups.get(k) ?? []), s]);
    }
    const groupTotal = (k: string) => {
      const gs = groups.get(k)!;
      const p0 = price(gs[0]!);
      const cutTail = gs.reduce((a, s) => {
        const p = price(s);
        return a + p.cut + p.tail;
      }, 0);
      return cutTail + p0.plunge + p0.rapid;
    };
    expect(groupTotal("machined/__single__")).toBeCloseTo(8.4515, 3);
    expect(groupTotal("eight_parts/P01")).toBeCloseTo(21.8752, 3);
    expect(groupTotal("eight_parts/P06")).toBeCloseTo(6.5285, 3);
    expect(groupTotal("kookabus/P02")).toBeCloseTo(490.6511, 3);
    expect(groupTotal("kookabus/P03")).toBeCloseTo(916.1681, 3);
    const all = [...groups.keys()].reduce((a, k) => a + groupTotal(k), 0);
    expect(all).toBeCloseTo(1443.6744, 3);
    // Hybrid standalone (machined + eight groups; the P02
    // sliver does not stand alone as a pocket entry).
    const hybridGroups =
      groupTotal("machined/__single__") +
      groupTotal("eight_parts/P01") +
      groupTotal("eight_parts/P06");
    expect(hybridGroups).toBeCloseTo(36.8552, 3);
  });

  test("kookabus cleared with in-plan EM1.00 (sensitivity)", () => {
    const total = SLUGS.filter((s) => s.job === "kookabus")
      .reduce((a, s) => a + price(s, 1.0).cut, 0);
    expect(total).toBeCloseTo(118.6314, 3);
  });
});
