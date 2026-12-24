// Stored-est contour fallback census + decision pin
// (v426storedestfallback, outersteiner §4.4 residual).
//
// The stored bench jobs' PROFILE_THRU ests predate the classifier
// contour fields, so outerContourPerim prices them on the Steiner
// per-loop fallback (perim + 2*pi*d) instead of the exact factor
// form. This file measures that fallback error on the stored jobs
// themselves and pins the decision: the fallback stands, no
// fixture backfill is owed for the contour fields alone.
//
// Measurement (first-hand on base a0f3ee6, probe in the battery
// log): the stored toolpaths fly the true outward contour, so a
// mid-level rough op's XY length is the flown contour at the
// stored profile tool radius d, and F = (flown - perim) / d is
// the exact factor the fields would carry (outersteiner: flown
// = perim + F*d, F capped at 2*pi*loops). Census: 16 PROFILE_THRU
// layers across the five bench jobs, none carrying any contour_*
// field, every loop_count 1. 15 of 16 read F = 2*pi within
// 0.0006 (the stored moves/perimeters are rounded to 3 dp) —
// circles and round-join outlines where Steiner IS exact. The
// sole deviant is eight_parts P01 (L outline): F = 5.854, so the
// fallback over-prices its contour by (2*pi - F)*d = 1.363 mm per
// traversal at d = 3.175.
//
// Backfill simulation: injecting the measured factor as a
// synthetic field pair (contour_sharp = F, contour_round = 0 —
// outerContourPerim then prices min(F, 2*pi), the exact form;
// this is a pricing probe, not a claim about what classify would
// emit field-by-field) and re-planning each stored job moves
// eight_parts by -0.2 s rounded on every plan (Plan A
// 672.7 -> 672.5, ~0.14 s unrounded over its three EM6.35
// charges) and the other four jobs by 0.0 s on every plan.
// Decision: a <=0.2 s / <=0.03% Plan A error on one of five jobs
// does not justify re-classifying the read-only bench fixtures
// (parent-owned; a re-export/re-plan rewrites byte-level parity
// pins). If the fixtures are ever regenerated for another reason,
// the contour fields arrive with them and the eight_parts replan
// pins move by the amounts pinned below — re-pin then, measured.
//
// Run: bun test lib/pipeline/stored_est_fallback.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { replanJob } from "./toolplan.ts";

const BENCH = join(import.meta.dir, "..", "..", "docs-v4", "bench", "runs", "jobs");
const JOBS = ["container", "real_container_auto", "machined", "eight_parts", "kookabus"] as const;
// PROFILE_THRU layer count per stored job (census, measured).
const PROFILE_COUNT: Record<string, number> = {
  container: 2,
  real_container_auto: 2,
  machined: 1,
  eight_parts: 8,
  kookabus: 3,
};
// Plan A cutting seconds: stored layers as-is (the replan_job
// pins) vs with the measured contour factor backfilled.
const PLAN_A: Record<string, { base: number; backfilled: number }> = {
  // Stacked re-pin (v426stack57), measured fresh.
  // v428adaptivedefault re-pin: adaptive default ON moves base
  // (and backfilled by the same pocket delta; contour delta
  // unchanged: eight -0.2, others 0.0).
  container: { base: 246.2, backfilled: 246.2 }, // ADc feed-up (ADb 247.9)
  real_container_auto: { base: 171.3, backfilled: 171.3 }, // ADc (172.5)
  machined: { base: 214.5, backfilled: 214.5 }, // ADc (215.7)
  eight_parts: { base: 685.9, backfilled: 685.7 }, // ADc (687.3/687.2)
  kookabus: { base: 5383.6, backfilled: 5383.6 }, // ADc (5387.8)
};

function benchJob(name: string): any {
  return JSON.parse(readFileSync(join(BENCH, name, "job.json"), "utf8"));
}

/** XY length of one stored op's feed/arc moves (rapids excluded;
 * arcs priced by radius x sweep about the i/j centre). */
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

/** The flown outward contour length of a stored PROFILE_THRU
 * layer: a mid-level rough op (not the lead-in ramp op, not the
 * tabbed bottom op). A two-op layer (eight_parts P02: ramp op +
 * bottom op) prices its contour from the ramp op's arcs alone —
 * the ramp feed is lead-in, not contour. */
function flownContour(job: any, layer: string): { flown: number; toolDia: number } {
  const ops = job.toolpaths.operations.filter((o: any) => o.layer === layer);
  expect(ops.length).toBeGreaterThanOrEqual(2);
  const part = Array.isArray(job.parts)
    ? job.parts.find((p: any) => p.name === job.layers.find((l: any) => l.layer === layer)?.part)
    : undefined;
  const toolDia: number =
    part?.profile_tool_dia_mm ?? parseFloat(String(ops[0].tool_id).replace("EM", ""));
  if (ops.length > 2) return { flown: xyLen(ops[1]), toolDia };
  let flown = 0;
  let prev: any = null;
  for (const m of ops[0].moves) {
    if (m.t === "arc" && prev !== null) {
      const cx = prev.x + m.i;
      const cy = prev.y + m.j;
      const r = Math.hypot(prev.x - cx, prev.y - cy);
      const a0 = Math.atan2(prev.y - cy, prev.x - cx);
      const a1 = Math.atan2(m.y - cy, m.x - cx);
      let sweep = m.cw ? (a0 - a1) % (2 * Math.PI) : (a1 - a0) % (2 * Math.PI);
      if (sweep < 0) sweep += 2 * Math.PI;
      if (sweep === 0) sweep = 2 * Math.PI;
      flown += r * sweep;
    }
    prev = m;
  }
  return { flown, toolDia };
}

/** Census rows for one stored job: every PROFILE_THRU layer with
 * its measured exact factor F. */
function census(name: string): { job: any; rows: { layer: string; f: number }[] } {
  const job = benchJob(name);
  const rows: { layer: string; f: number }[] = [];
  for (const l of job.layers) {
    if (l.operation !== "profile" || l.layer.includes("THROUGH")) continue;
    // The premise: stored profile ests carry no contour fields
    // and a single loop, so the fallback is Steiner per loop.
    expect(Object.keys(l.est).filter((k) => k.startsWith("contour"))).toEqual([]);
    expect(l.est.loop_count).toBe(1);
    const { flown, toolDia } = flownContour(job, l.layer);
    rows.push({ layer: l.layer, f: (flown - l.est.perimeter_mm) / (toolDia / 2) });
  }
  return { job, rows };
}

describe("stored bench profile ests: contour fallback census (v426storedestfallback)", () => {
  test("16 PROFILE_THRU layers, no contour fields, 15 exact + eight P01 deviant", () => {
    let total = 0;
    let deviants: string[] = [];
    for (const name of JOBS) {
      const { rows } = census(name);
      expect(rows.length).toBe(PROFILE_COUNT[name]);
      total += rows.length;
      for (const r of rows) {
        if (Math.abs(2 * Math.PI - r.f) > 0.001) deviants.push(`${name}:${r.layer}`);
      }
    }
    expect(total).toBe(16);
    // Steiner is exact on 15 of 16; the L-outline is the only
    // layer the fallback over-prices.
    expect(deviants).toEqual(["eight_parts:P01_P01__PROFILE_THRU"]);
    const p01 = census("eight_parts").rows.find((r) => r.layer === "P01_P01__PROFILE_THRU")!;
    expect(p01.f).toBeCloseTo(5.854, 3);
    // Over-price per traversal at the stored tool radius.
    expect((2 * Math.PI - p01.f) * 3.175).toBeCloseTo(1.363, 3);
  });

  for (const name of JOBS) {
    // 60 s: two replanJob calls per leg (base + backfilled;
    // machined measured 28.1 s for the pair under fleet load);
    // replan_job.test.ts carries the same timeout rationale.
    test(`${name}: contour backfill moves Plan A ${PLAN_A[name]!.base} -> ${PLAN_A[name]!.backfilled}`, () => {
      const { job, rows } = census(name);
      const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
      const backfilled = structuredClone(job);
      for (const r of rows) {
        const l = backfilled.layers.find((x: any) => x.layer === r.layer);
        l.est.contour_sharp = r.f;
        l.est.contour_round = 0;
      }
      const base = replanJob(job, cfg);
      const bf = replanJob(backfilled, cfg);
      expect(base.error).toBeNull();
      expect(bf.error).toBeNull();
      expect(base.plans[0]!.cutting_seconds).toBe(PLAN_A[name]!.base);
      expect(bf.plans[0]!.cutting_seconds).toBe(PLAN_A[name]!.backfilled);
      // Every plan, not just A: eight_parts -0.1 s rounded across (v426capramp3d re-pin: was -0.2)
      // A-D, the other four jobs unmoved on every plan. The
      // fallback error is bounded at 0.2 s — the decision pin.
      expect(bf.plans.length).toBe(base.plans.length);
      for (let i = 0; i < base.plans.length; i++) {
        const delta = bf.plans[i]!.cutting_seconds - base.plans[i]!.cutting_seconds;
        if (name === "eight_parts") {
          expect(delta).toBeLessThanOrEqual(-0.099);
          expect(delta).toBeGreaterThanOrEqual(-0.201);
        } else {
          expect(delta).toBeCloseTo(0, 9);
        }
        expect(Math.abs(delta)).toBeLessThanOrEqual(0.201);
      }
    }, 60_000);
  }
});
