// Stored THROUGH_CUT shrink census + decision pin
// (v426storedshrinkcensus, storedestfallback §4.1 residual).
//
// The stored bench jobs' THROUGH_CUT ests predate the classifier
// shrink field, so estProfile (through-cut rough contour) and
// estFinish (inward finish contour) price them on the Steiner
// per-loop fallback (perim - 2*pi*loops*d) instead of
// perim - shrink*d. The contour-side sibling census
// (stored_est_fallback.test.ts) measured the stored flown
// contours and found the outward fallback exact on 15 of 16
// layers; the shrink side has no stored truth to measure —
// the stored through-cut toolpaths fly centred (first-op XY
// length == stored perimeter on four layers; kookabus P02
// flies 57.849 mm, the true wire sum, against a stored est
// perimeter of 83.294 with phantom closing chords) — so this
// census prices the error against fresh-classify shrink.
//
// Fresh shrink (classifyStep check mode on the bench STEPs,
// read-only, base 19d97c2; probe in the battery log):
//   machined THROUGH_CUT        perim 68     loops 1 shrink 8
//   eight P04 THROUGH_CUT       perim 96     loops 1 shrink 8
//   eight P06 THROUGH_CUT       perim 94.248 loops 1 shrink 6.283
//   kookabus P02 THROUGH_CUT    perim 57.84  loops 4 shrink 26.97
//   kookabus P03 THROUGH_CUT    perim 98     loops 1 shrink 8
// Three sharp rectangles (shrink 8 vs Steiner 2*pi: factor
// delta 1.717, contour over-priced 1.717*d per traversal), one
// circle (6.283, Steiner exact), and kookabus P02's four wires
// (6.54 + 6.283 + 6.54 + 7.607 = 26.97 vs Steiner 25.133,
// delta 1.837 — the hairpin wires no longer explode at
// emission, degenerateshrinkemit caps per loop; a stored or
// hand-written exploded shrink still prices Steiner through
// the guard, pinned below). Container and real_container_auto
// carry no THROUGH_CUT layer at all.
//
// Backfill simulation: injecting only the fresh shrink into a
// copy of each stored job and re-planning moves every plan —
// machined -1.3/-1.1/-1.4/-1.0 s, eight_parts -0.7 s on all
// four plans, kookabus -4.5/-4.5/-4.5/-4.4 s (Plan A
// 210.3 -> 209.0, 680.7 -> 680.0, 5363.0 -> 5358.5), each
// delta a single THROUGH_CUT assignment, tool and travel
// unmoved. That is an order of magnitude past the contour
// side's <= 0.2 s, so the contour census's "not worth a
// fixture regen alone" does not carry over: the shrink error
// alone is 0.62% of machined Plan A. The fixtures are still
// read-only parity pins and regeneration is parent-owned, so
// the fallback stands until then — but a regen now has a
// measured payoff, and it backfills shrink, loop_rings, loops
// and the P02 perimeter together. This simulation is NOT the
// regen re-pin: fresh loop_rings for P02 sum to the fresh
// perimeter 57.84, inconsistent with the stored 83.294, so
// the helical legs keep their even split here, and the P02
// contour stays over-priced by the 25.454 mm phantom
// perimeter per traversal on top of the shrink delta. Re-pin
// measured on the regenerated fixtures, never from this file.
//
// Run: bun test lib/pipeline/stored_shrink_census.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import {
  estFinish,
  estProfile,
  makeEndmill,
  replanJob,
  toolplanSettings,
} from "./toolplan.ts";

const BENCH = join(import.meta.dir, "..", "..", "docs-v4", "bench", "runs", "jobs");
const JOBS = ["container", "real_container_auto", "machined", "eight_parts", "kookabus"] as const;

// Census rows: stored est vs fresh-classify shrink (measured).
const ROWS: {
  job: string;
  layer: string;
  perim: number;
  loops: number;
  freshShrink: number;
  /** Stored first-op flown XY length (centred contours). */
  flownXy: number;
  /** Direct-estimator census tool (stored tool for machined /
   * eight_parts, EM0.50 for kookabus). */
  toolDia: number;
  estProfileBase: number;
  estProfileBackfilled: number;
  estFinishBase: number;
  estFinishBackfilled: number;
}[] = [
  {
    job: "machined", layer: "THROUGH_CUT", perim: 68, loops: 1,
    freshShrink: 8, flownXy: 68, toolDia: 6.35,
    estProfileBase: 17.946, estProfileBackfilled: 16.857,
    estFinishBase: 4.35, estFinishBackfilled: 3.995,
  },
  {
    job: "eight_parts", layer: "P04_P04__THROUGH_CUT", perim: 96, loops: 1,
    freshShrink: 8, flownXy: 96, toolDia: 6.35,
    estProfileBase: 14.428, estProfileBackfilled: 13.701,
    estFinishBase: 6.044, estFinishBackfilled: 5.682,
  },
  {
    job: "eight_parts", layer: "P06_P06__THROUGH_CUT", perim: 94.248, loops: 1,
    freshShrink: 6.283, flownXy: 94.248, toolDia: 6.35,
    estProfileBase: 14.236, estProfileBackfilled: 14.236,
    estFinishBase: 5.976, estFinishBackfilled: 5.976,
  },
  {
    job: "kookabus", layer: "P02_P02__THROUGH_CUT", perim: 83.294, loops: 4,
    freshShrink: 26.97, flownXy: 57.849, toolDia: 0.5,
    estProfileBase: 1218.690, estProfileBackfilled: 1216.107,
    estFinishBase: 30.586, estFinishBackfilled: 30.48,
  },
  {
    job: "kookabus", layer: "P03_P03__THROUGH_CUT", perim: 98, loops: 1,
    freshShrink: 8, flownXy: 98, toolDia: 0.5,
    estProfileBase: 518.817, estProfileBackfilled: 517.046,
    estFinishBase: 26.512, estFinishBackfilled: 26.405,
  },
];

// Plan cutting seconds: stored layers as-is vs shrink-only
// backfill, every plan (measured; container /
// real_container_auto have no THROUGH_CUT layer and are
// unmoved by construction).
const PLANS: Record<string, { base: number[]; backfilled: number[] }> = {
  // v428adaptivedefault re-pin (adaptive default ON, measured
  // fresh): every plan's pocket layers reprice morph-where-
  // eligible; eight_parts plan C variant itself changes
  // ([EM3.17,EM4.76] 905.7/120 -> [EM9.53,EM6.35,EM3.17]
  // 675.7/360 — variant generation reshuffled by pocket
  // pricing; chosen plan A tools unchanged). Shrink-backfill
  // deltas unchanged per plan. v428fullpasspinsweep
  // re-pin: v428chipthinning morph feed-up (missed by its
  // sweep) moves every plan down, shrink deltas and tools
  // unmoved (measured fresh, base + backfilled).
  machined: { base: [214.5, 237.5, 202.2, 282.1], backfilled: [213.2, 236.4, 200.8, 281] },
  eight_parts: { base: [685.9, 631.3, 674.6, 678.3], backfilled: [685.2, 630.6, 673.9, 677.6] },
  kookabus: { base: [5383.6, 5313.1, 5324.7, 6666.5], backfilled: [5379.1, 5308.6, 5320.2, 6662] },
};

function benchJob(name: string): any {
  return JSON.parse(readFileSync(join(BENCH, name, "job.json"), "utf8"));
}

/** XY length of one stored op's feed/arc moves (rapids excluded). */
function xyLen(op: any): number {
  let total = 0;
  let prev: any = null;
  for (const m of op.moves) {
    if (m.t === "rapid") {
      prev = m;
      continue;
    }
    if (prev === null) {
      prev = m;
      continue;
    }
    if (m.t === "feed") {
      total += Math.hypot(m.x - prev.x, m.y - prev.y);
    } else if (m.t === "arc") {
      const cx = prev.x + m.i;
      const cy = prev.y + m.j;
      const r = Math.hypot(prev.x - cx, prev.y - cy);
      const a0 = Math.atan2(prev.y - cy, prev.x - cx);
      const a1 = Math.atan2(m.y - cy, m.x - cx);
      let sweep = m.cw ? (a0 - a1) % (2 * Math.PI) : (a1 - a0) % (2 * Math.PI);
      if (sweep < 0) sweep += 2 * Math.PI;
      if (sweep === 0) sweep = 2 * Math.PI;
      total += r * sweep;
    }
    prev = m;
  }
  return total;
}

describe("stored THROUGH_CUT ests: shrink fallback census (v426storedshrinkcensus)", () => {
  test("5 THROUGH_CUT layers, no shrink fields, centred flown contours", () => {
    let total = 0;
    for (const name of JOBS) {
      const job = benchJob(name);
      const tc = job.layers.filter((l: any) => l.layer.includes("THROUGH_CUT"));
      expect(tc.length).toBe(ROWS.filter((r) => r.job === name).length);
      total += tc.length;
      for (const l of tc) {
        // The premise: stored ests carry only the four legacy
        // fields — no shrink, loop_rings or loops — so both
        // inward consumers price Steiner per loop.
        expect(Object.keys(l.est).sort()).toEqual([
          "depth_mm", "loop_count", "min_width_mm", "perimeter_mm",
        ]);
      }
    }
    expect(total).toBe(5);
    for (const r of ROWS) {
      const job = benchJob(r.job);
      const l = job.layers.find((x: any) => x.layer === r.layer);
      expect(l.est.perimeter_mm).toBe(r.perim);
      expect(l.est.loop_count).toBe(r.loops);
      // Stored flown contour is centred: first-op XY == the
      // perimeter (P02: the true wire sum 57.849, not the
      // phantom-chord stored perimeter 83.294) — no stored
      // truth for the shrink side.
      const op = job.toolpaths.operations.find((o: any) => o.layer === r.layer);
      expect(xyLen(op)).toBeCloseTo(r.flownXy, 3);
      // Factor delta vs Steiner: three rectangles at 1.717,
      // the circle exact, P02's four wires at 1.837.
      const delta = r.freshShrink - 2 * Math.PI * r.loops;
      expect(delta).toBeCloseTo(
        r.layer.includes("P06") ? 0 : r.layer.includes("P02") ? 1.837 : 1.717,
        3,
      );
    }
  });

  test("estProfile/estFinish: Steiner base vs fresh-shrink backfill, hostile shrink stays Steiner", () => {
    for (const r of ROWS) {
      const job = benchJob(r.job);
      const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
      const st = toolplanSettings(cfg);
      (st as any)._part_z_top = {};
      const tool = makeEndmill(r.toolDia, st);
      const layer = job.layers.find((x: any) => x.layer === r.layer);
      const backfilled = structuredClone(layer);
      backfilled.est.shrink = r.freshShrink;
      expect(estProfile(layer, tool, st)).toBeCloseTo(r.estProfileBase, 3);
      expect(estProfile(backfilled, tool, st)).toBeCloseTo(r.estProfileBackfilled, 3);
      expect(estFinish(layer, tool, st)).toBeCloseTo(r.estFinishBase, 3);
      expect(estFinish(backfilled, tool, st)).toBeCloseTo(r.estFinishBackfilled, 3);
      // Hostile: an exploded hairpin shrink (the pre-cap
      // emission class), NaN, negative or huge values price
      // exactly the absent-shrink Steiner fallback in both
      // consumers — never an exploded or free contour.
      for (const bad of [7.06e15, Number.NaN, -5, 1e9]) {
        const hostile = structuredClone(layer);
        hostile.est.shrink = bad;
        expect(estProfile(hostile, tool, st)).toBe(estProfile(layer, tool, st));
        expect(estFinish(hostile, tool, st)).toBe(estFinish(layer, tool, st));
      }
    }
  });

  for (const name of Object.keys(PLANS)) {
    // 120 s: two replanJob calls per leg (machined pair
    // measured 36.8 s under fleet load; replan_job.test.ts
    // carries the same timeout rationale).
    test(`${name}: shrink backfill moves every plan (decision pin)`, () => {
      const job = benchJob(name);
      const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
      const backfilled = structuredClone(job);
      for (const r of ROWS.filter((x) => x.job === name)) {
        backfilled.layers.find((x: any) => x.layer === r.layer).est.shrink = r.freshShrink;
      }
      const base = replanJob(job, cfg);
      const bf = replanJob(backfilled, cfg);
      expect(base.error).toBeNull();
      expect(bf.error).toBeNull();
      expect(base.plans.map((p) => p.cutting_seconds)).toEqual(PLANS[name]!.base);
      expect(bf.plans.map((p) => p.cutting_seconds)).toEqual(PLANS[name]!.backfilled);
      // The decision bound: unlike the contour side's <= 0.2 s,
      // the shrink fallback over-prices every plan of every
      // affected job by at least 0.7 s rounded.
      for (let i = 0; i < base.plans.length; i++) {
        expect(base.plans[i]!.cutting_seconds - bf.plans[i]!.cutting_seconds)
          .toBeGreaterThanOrEqual(0.7 - 1e-9);
      }
    }, 120_000);
  }
});
