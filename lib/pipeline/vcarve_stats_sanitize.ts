// pipeline/vcarve_stats_sanitize.ts — producer-side vcarve
// stat sanitize/fold (v426descriptorproducerstats).
//
// The centerline/flat stats are layer-builder measurements
// summed over a layer's loops (lib/model/job.ts); the
// classifier does not emit vcarve layers yet, so hostile
// values arrive on stored/hand-written records. The consumer
// guard (v426descriptorvcarvestats) prices implausible stats
// at the absent-field fallback in estVCarve; this module is
// the producer half descriptorsanitize left open (its scope
// is perimeter/area/bbox): the classify merge fold and the
// layout stage must not propagate hostile stats, and the
// merge fold must not silently drop legit incoming stats
// (base census: merged feed stayed 95.431, not 135.431,
// while hostile e0 stats survived verbatim).
//
// Caps mirror the consumer guard exactly: a summed length
// (feed/across/entry) is plausible at 0..1e6 mm (the
// perimeter cap); a count (runs/plunges) is an integer
// 1..10000; a summed first/last depth is 0..1000 per run
// (the depth cap, scaled by the run count it sums over);
// the flat endmill diameter is 0<dia<=10000 (the min-width
// cap). Zero feed with a positive count stays plausible —
// the single-point dot is legit measured geometry.
// Plausible-but-wrong values at the caps stand: bounded,
// the same tradeoff as the consumer guard.
//
// Semantics: a group (feed+count, plus subordinate
// depth/across terms) that is implausible drops whole to
// the absent-field fallback; an implausible subordinate
// term drops alone (absent prices 0, as at the consumer).
// On merge, legit groups on both sides sum (the stats are
// per-loop sums, like perimeter/area); a group present on
// only one side is an incomplete union — pricing the
// partial sum as measured would under-price, so it drops
// to the fallback (the outline_segs precedent), as does a
// group poisoned on either side or summed past a cap.
// vcarve_entry_mm folds the same way. flat_endmill_dia_mm
// is a rate selector, not a sum: a one-sided legit value
// is adopted, equal values stand, a conflict or hostile
// value drops to the V-bit rates. vbit_angle_deg /
// vbit_dia_mm are design fields and are never touched.
// Legit records are byte-identical; absent stays absent.

import { pyRound } from "../geometry/index.ts";
import type { LayerEstimate } from "../model/index.ts";

type StatKey = keyof LayerEstimate;

interface StatGroup {
  feed: StatKey;
  count: StatKey;
  /** Subordinate summed terms: cap is 1e6, or 1000 per run
   * when perRun (the centerline first/last depths). */
  subs: { key: StatKey; perRun?: boolean }[];
}

const GROUPS: StatGroup[] = [
  {
    feed: "centerline_feed_mm",
    count: "centerline_runs",
    subs: [
      { key: "centerline_first_depth_mm", perRun: true },
      { key: "centerline_last_depth_mm", perRun: true },
      { key: "centerline_across_mm" },
    ],
  },
  {
    feed: "flat_feed_mm",
    count: "flat_plunges",
    subs: [{ key: "flat_across_mm" }],
  },
  { feed: "flat_boundary_feed_mm", count: "flat_boundary_plunges", subs: [] },
  {
    feed: "flat_strip_feed_mm",
    count: "flat_strip_plunges",
    subs: [{ key: "flat_strip_across_mm" }],
  },
];

function plausibleLength(v: unknown, cap = 1e6): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= cap;
}

function plausibleCount(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 10000;
}

function plausibleDia(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 10000;
}

function present(est: LayerEstimate, key: StatKey): boolean {
  return est[key] !== undefined;
}

function groupPresent(est: LayerEstimate, g: StatGroup): boolean {
  return (
    present(est, g.feed) ||
    present(est, g.count) ||
    g.subs.some((s) => present(est, s.key))
  );
}

function groupValid(est: LayerEstimate, g: StatGroup): boolean {
  return plausibleLength(est[g.feed]) && plausibleCount(est[g.count]);
}

function dropGroup(est: LayerEstimate, g: StatGroup): void {
  delete est[g.feed];
  delete est[g.count];
  for (const s of g.subs) delete est[s.key];
}

function subCap(g: StatGroup, sub: { perRun?: boolean }, runs: number): number {
  return sub.perRun ? 1000 * runs : 1e6;
}

/** Sanitize one est in place (the layout seam): implausible
 * groups/entry/dia drop to the absent fallback, implausible
 * subordinate terms drop alone, legit values untouched. */
export function sanitizeVCarveStatsInPlace(est: LayerEstimate): void {
  for (const g of GROUPS) {
    if (!groupPresent(est, g)) continue;
    if (!groupValid(est, g)) {
      dropGroup(est, g);
      continue;
    }
    const runs = est[g.count] as number;
    for (const s of g.subs) {
      if (present(est, s.key) && !plausibleLength(est[s.key], subCap(g, s, runs))) {
        delete est[s.key];
      }
    }
  }
  if (present(est, "vcarve_entry_mm") && !plausibleLength(est.vcarve_entry_mm)) {
    delete est.vcarve_entry_mm;
  }
  if (
    present(est, "flat_endmill_dia_mm") &&
    !plausibleDia(est.flat_endmill_dia_mm)
  ) {
    delete est.flat_endmill_dia_mm;
  }
}

/** Fold incoming's vcarve stats into e0 (the classify merge
 * seam). Mutates e0 only; incoming is never written. Runs
 * outside mergeLayerEstimate's per-key loop, which has no
 * stat cases: without this fold legit incoming stats drop
 * silently and hostile e0 stats stand. */
export function mergeVCarveStats(e0: LayerEstimate, incoming: LayerEstimate): void {
  for (const g of GROUPS) {
    const e0Has = groupPresent(e0, g);
    const inHas = groupPresent(incoming, g);
    if (!e0Has && !inHas) continue;
    if (!e0Has || !inHas || !groupValid(e0, g) || !groupValid(incoming, g)) {
      // One-sided (incomplete union) or poisoned on a side:
      // the merged group is unknown — absent fallback.
      dropGroup(e0, g);
      continue;
    }
    const feed = (e0[g.feed] as number) + (incoming[g.feed] as number);
    const e0Count = e0[g.count] as number;
    const inCount = incoming[g.count] as number;
    const count = e0Count + inCount;
    if (!plausibleLength(feed) || !plausibleCount(count)) {
      dropGroup(e0, g);
      continue;
    }
    (e0 as Record<string, number>)[g.feed] = pyRound(feed, 3);
    (e0 as Record<string, number>)[g.count] = count;
    for (const s of g.subs) {
      const a = e0[s.key];
      const b = incoming[s.key];
      if (a === undefined && b === undefined) continue;
      // A present-but-implausible subordinate poisons only
      // itself (judged against its own side's run count);
      // an absent side contributes the consumer's 0.
      const cap = subCap(g, s, count);
      if (
        (a !== undefined && !plausibleLength(a, subCap(g, s, e0Count))) ||
        (b !== undefined && !plausibleLength(b, subCap(g, s, inCount)))
      ) {
        delete e0[s.key];
        continue;
      }
      const sum = ((a as number | undefined) ?? 0) + ((b as number | undefined) ?? 0);
      if (!plausibleLength(sum, cap)) {
        delete e0[s.key];
        continue;
      }
      (e0 as Record<string, number>)[s.key] = pyRound(sum, 3);
    }
  }
  // Entry rapids: a summed length, folded like a group.
  const e0Entry = present(e0, "vcarve_entry_mm");
  const inEntry = present(incoming, "vcarve_entry_mm");
  if (e0Entry || inEntry) {
    const sum =
      e0Entry && inEntry
        ? (e0.vcarve_entry_mm as number) + (incoming.vcarve_entry_mm as number)
        : NaN;
    if (
      e0Entry &&
      inEntry &&
      plausibleLength(e0.vcarve_entry_mm) &&
      plausibleLength(incoming.vcarve_entry_mm) &&
      plausibleLength(sum)
    ) {
      e0.vcarve_entry_mm = pyRound(sum, 3);
    } else {
      delete e0.vcarve_entry_mm;
    }
  }
  // Flat endmill diameter: a selector, not a sum.
  const e0Dia = present(e0, "flat_endmill_dia_mm");
  const inDia = present(incoming, "flat_endmill_dia_mm");
  if (e0Dia || inDia) {
    const a = e0.flat_endmill_dia_mm;
    const b = incoming.flat_endmill_dia_mm;
    if (
      (e0Dia && !plausibleDia(a)) ||
      (inDia && !plausibleDia(b)) ||
      (e0Dia && inDia && a !== b)
    ) {
      delete e0.flat_endmill_dia_mm;
    } else if (!e0Dia && inDia) {
      e0.flat_endmill_dia_mm = b;
    }
  }
}
