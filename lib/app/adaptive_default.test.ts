// v428adaptivedefault (ADb adaptive clearing default
// adjudication) — M1 bench comparison measurement + repro.
//
// ADa (v428adaptiveclear) landed adaptive morph clearing
// behind toolplan.adaptive_clearing, default OFF. This slice
// adjudicates the default on bench evidence: flag on
// (engagement = tool stepover, the default candidate — a
// global mm engagement cannot be the default, it would
// refuse adaptive_engagement_invalid on small tools) vs off
// across every reachable pocket bench job.
//
// Measured on base 94a38883 (probe, TMPDIR=tmp-scratch, bench
// fixtures copied read-only from the v4 tree, node_modules
// copied, never bun install):
//
// Replan (stored job + snapshot cfg, plan A cutting/change s):
//   container           off 240.6/120  on 247.9/120  +7.3 (+3.03%)
//   real_container_auto off 167.2/240  on 172.5/240  +5.3 (+3.17%)
//   machined            off 210.4/120  on 215.7/120  +5.3 (+2.52%)
//   eight_parts         off 680.9/120  on 687.3/120  +6.4 (+0.94%)
//   kookabus            off 5368.9/360 on 5387.8/360 +18.9 (+0.35%)
//   Tool sets identical on/off on all five; every pocket
//   layer stamped clearing:"adaptive" when on (2/4/3/3/9).
//   Pocket-layer seconds rise ~10% only where the estimator's
//   adaptive branch prices the morph; elsewhere the
//   conventional price stands (generator fallback by name).
//
// Flown (plan -> toolpaths -> guides -> gcode -> sim verify;
// container from STEP, others stored-job + replanned plan +
// DXF copied read-only; motion_time_s from flown moves):
//   container           motion 269.1 -> 274.7 (+2.1%);
//     pocket level-0 engagement max 145 -> 85 deg, mean
//     65.4 -> 60.1 deg, path 443.6 -> 508.7 mm; morph flown,
//     no fallback; sim failed_probes 0/4377, gouge 0 both
//     sides (side_b_leftover named both sides, pre-existing).
//   real_container_auto motion 176.7 -> 186.6 (+5.6%);
//     morph notes 3, fallback notes 2 (tool wider than the
//     pocket, overcut 0.66 mm/side, by name); sim 0/6806,
//     gouge 0 both sides (stock_extra_above both sides).
//   machined            motion 211.9 -> 218.1 (+2.9%);
//     morph 2, fallback 1 (step overcut into a deeper
//     region, by name); sim 0/3188, gouge 0 both sides
//     (stock_oopsie both sides).
//   eight_parts         motion 701.1 -> 708.0 (+1.0%);
//     morph 1, fallback 2 (narrow single-ring, ring topology
//     change, by name); sim 0/3304, gouge 0 both sides
//     (holder_collision both sides).
//   kookabus            motion 4619.8 -> 4619.8 (identical;
//     toolpaths leg only, sim not run — flown moves are the
//     conventional fallback everywhere); morph 0, fallback
//     21 notes (filled narrow slots / narrow single-ring /
//     tool wider than pocket / step overcut, all by name).
//     Its +18.9 s plan price is one layer (POCKET_D11.30)
//     priced adaptive, flown conventional — conservative,
//     named residual from ADa.
//   real_container_auto from STEP refuses job_invalid
//   (side-B z_top model disagreement) flag OFF on base —
//   pre-existing, unrelated to adaptive; stored-job route
//   used for its flown leg instead.
//
// Adjudication criteria (brief): flip default ON only if
// engagement wins without gouge and time cost is bounded /
// named. Max engagement wins large (145 -> 85 deg container
// at stepover pitch; ADa square 130 -> 105), mean wins
// small, no gouge/failed-probe regression anywhere flown,
// plan time cost +0.35..+3.17%, flown motion +2.1..+5.6%,
// fallbacks named never silent, tool sets unchanged.
// Decision: default ON (engagement = stepover), explicit
// adaptive_clearing:false keeps conventional byte-identical.
//
// M1 pins the measurement + the default (RED on base: absent
// key still plans conventional). M2 flips the default in
// toolplanSettings, re-measures every moved pin exact, and
// proves adaptive + validation-4 + stages + gcode gate.
//
// Run: bun test lib/app/adaptive_default.test.ts
import { describe, test, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { replanJob, toolplanSettings } from "../pipeline/toolplan.ts";

const REPO = join(import.meta.dir, "..", "..");
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");
const HAVE_BENCH = existsSync(join(BENCH, "container", "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench fixture absent — copy it in read-only)";

type Obj = Record<string, any>;

// [off cutting, on cutting, change, pocket layers stamped]
// On pins re-measured v428chipthinning (ADc chip-thinning
// feed-up priced in the estimator): container 247.9->246.2,
// real 172.5->171.3, machined 215.7->214.5, eight
// 687.3->685.9, kookabus 5387.8->5383.6; cap
// adaptive_feed_up_max:1 restores every ADb pin exact
// (lib/app/chip_thinning.test.ts), off pins unchanged.
const PINS: Record<string, [number, number, number, number]> = {
  container: [240.6, 246.2, 120, 2],
  real_container_auto: [167.2, 171.3, 240, 4],
  machined: [210.4, 214.5, 120, 3],
  eight_parts: [680.9, 685.9, 120, 3],
  kookabus: [5368.9, 5383.6, 360, 9],
};

function loadJob(name: string): Obj {
  return JSON.parse(readFileSync(join(BENCH, name, "job.json"), "utf-8")) as Obj;
}

describe(`adaptive default bench comparison (replan)${SKIP}`, () => {
  for (const [name, [offCut, onCut, change, stamped]] of Object.entries(PINS)) {
    test.skipIf(!existsSync(join(BENCH, name, "job.json")))(
      `${name}: off ${offCut}/${change}, on ${onCut}/${change}, tools unchanged, ${stamped} pocket layers stamped`,
      () => {
        const job = loadJob(name);
        const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
        expect("adaptive_clearing" in cfg).toBe(false);
        const off = replanJob(job as never, {
          ...cfg, adaptive_clearing: false,
        } as never) as Obj;
        const on = replanJob(job as never, {
          ...cfg, adaptive_clearing: true,
        } as never) as Obj;
        expect(off.error).toBeNull();
        expect(on.error).toBeNull();
        expect([off.plans[0].cutting_seconds, off.plans[0].change_seconds])
          .toEqual([offCut, change]);
        expect([on.plans[0].cutting_seconds, on.plans[0].change_seconds])
          .toEqual([onCut, change]);
        expect(on.plans[0].tools.map((t: Obj) => t.id))
          .toEqual(off.plans[0].tools.map((t: Obj) => t.id));
        const pocket = on.plans[0].layers.filter(
          (l: Obj) => l.operation === "pocket",
        );
        expect(pocket.length).toBe(stamped);
        for (const l of pocket) expect(l.clearing).toBe("adaptive");
        for (const p of off.plans)
          for (const l of p.layers) expect("clearing" in l).toBe(false);
        // Time cost bounded and named: under +3.2% plan cutting
        // on every reachable pocket bench job.
        expect(onCut / offCut - 1).toBeLessThan(0.032);
      },
      120_000,
    );
  }
});

describe("adaptive default resolution", () => {
  test("absent key defaults ON; explicit false is conventional", () => {
    const dflt = toolplanSettings({} as never) as Obj;
    expect(dflt.adaptive_clearing).toBe(true);
    const off = toolplanSettings({ adaptive_clearing: false } as never) as Obj;
    expect(off.adaptive_clearing).toBeFalsy();
    const on = toolplanSettings({ adaptive_clearing: true } as never) as Obj;
    expect(on.adaptive_clearing).toBe(true);
    // Engagement parameter rides the default too (no need to
    // also set adaptive_clearing:true to bound engagement).
    const eng = toolplanSettings({
      adaptive_engagement_mm: 1.5,
    } as never) as Obj;
    expect(eng.adaptive_clearing).toBe(true);
    expect(eng.adaptive_engagement_mm).toBe(1.5);
    const engOff = toolplanSettings({
      adaptive_clearing: false, adaptive_engagement_mm: 1.5,
    } as never) as Obj;
    expect(engOff.adaptive_clearing).toBeFalsy();
  });

  test.skipIf(!HAVE_BENCH)(
    "snapshot cfg (no adaptive key) replans container at the ON pin, stamped",
    () => {
      const job = loadJob("container");
      const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
      const r = replanJob(job as never, cfg as never) as Obj;
      expect(r.error).toBeNull();
      expect([r.plans[0].cutting_seconds, r.plans[0].change_seconds])
        .toEqual([246.2, 120]); // ADc feed-up pin (ADb 247.9)
      const pocket = r.plans[0].layers.filter(
        (l: Obj) => l.operation === "pocket",
      );
      expect(pocket.length).toBe(2);
      for (const l of pocket) expect(l.clearing).toBe("adaptive");
    },
    120_000,
  );

  test.skipIf(!HAVE_BENCH)(
    "explicit false replans container byte-identical to the ADa flag-off plan",
    () => {
      const job = loadJob("container");
      const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
      const off = replanJob(job as never, {
        ...cfg, adaptive_clearing: false,
      } as never) as Obj;
      expect([off.plans[0].cutting_seconds, off.plans[0].change_seconds])
        .toEqual([240.6, 120]);
      for (const p of off.plans)
        for (const l of p.layers) {
          expect("clearing" in l).toBe(false);
          expect(l.note ?? "").not.toContain("adaptive");
        }
    },
    120_000,
  );
});
