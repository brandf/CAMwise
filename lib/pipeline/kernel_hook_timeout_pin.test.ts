// pipeline/kernel_hook_timeout_pin.test.ts — createKernel
// beforeAll hook timeout census + decision record
// (v426hooktimeoutcensus; helicalhooktimeout §4.1 +
// multiparttimeout §4.2 residuals).
//
// Census on base 19d97c2 (2026-12-10): 19 createKernel
// beforeAll hooks in lib/**/*.test.ts. Five carry an explicit
// timeout (b8 60000, profile_helical_outer_factor 60_000,
// b13/b14/b15 180000 — b13's hook also classifySteps the
// SlingShot, ~80 s of its 84.30 s file run, so 180 s there is
// measured, not headroom). Fourteen sat on bun's 5 s default
// (no bunfig.toml in the tree): the 13 swept here plus
// profile_helical_unequal, owned by the DONE-awaiting
// v426helicalhooktimeout slice — excluded from the list below
// so this pin does not duplicate that slice; add it when that
// slice merges (its hook then carries 60_000 and a guarded
// dispose, same form). The one non-kernel beforeAll
// (serve_probe, sync env setup) is not in this class.
//
// Measured from the primitive (hookcost probe, base 19d97c2,
// fleet load): createKernel first call 3483/3515 ms solo-ish
// (loadavg ~1.5/6.5), second call up to 8884 ms; 4-way
// parallel first calls 7783-8005 ms — every one over the 5 s
// default. The nurbs hook additionally imports the sculpted
// dome and scans faces: +1300-1417 ms solo-ish, +1392-3002 ms
// parallel, hook total ~9.2-11.0 s parallel. Decision:
// explicit 60_000 on the 13 default hooks (~6-7x the worst
// loaded first call, the b8/outer-factor/helical pattern;
// the pin asserts >= 60_000 so raising any hook to the
// b13/b14/b15 180000 form needs no pin change). 60 s is
// headroom, not a bound — if loaded first calls approach it,
// re-measure and raise toward 180000.
//
// afterAll guards: all 19 kernel disposes were unguarded
// (kernel[Symbol.dispose]()), so a hook timeout left kernel
// unassigned and afterAll failed secondarily, masking the
// hook failure (helicalhooktimeout §0). The 18 files below
// guard with kernel?.[Symbol.dispose]().
//
// Heavy-leg census (classifyStep / searchOrientations /
// planJobLayers / replanJob / kernel import legs, measured
// --timeout 180000 on base): already explicit — b10/b4/
// tiebreak 60 s, classify 20 s, corner-angles 30 s, stages
// 120 s x7, b15 120 s, b8 120 s, b14 classify legs 180 s
// (machined leg 14.88 s), multipart_plan 30 s x5, replan_job
// 30 s loop (naive container leg untimed at 293-399 ms
// measured in machinedtimeout — cheap, stays), drill_cliff
// 30 s, stored_est_fallback 60 s. Untimed heavy legs found
// and swept to 60_000 (stages last leg to its siblings'
// 120_000; finding6/through_cut kookabus P02 classify legs
// raised 60000 -> 180_000 after timing out at 60 s twice
// under fleet load ~22-26 with no assert failure, the b14
// form): b12 classify legs 3.15-4.69 s, f13 classify legs
// 1.03-7.11 s (first leg over the 5 s default unloaded),
// kernel import/export legs 1.49/3.41 s, nurbs kernel legs
// 0.01-1.48 s, orient analyze/search/classify legs
// 0.51-8.54 s (container P01 search over the default
// unloaded), stages classify-only leg 3.20 s. Untimed legs
// left alone are cheap unit asserts (classify signing,
// corner geometry, b13 manifest asserts at <=0.30 ms, b14
// warning units) — no kernel/classify/plan primitive.
//
// Run: bun test lib/pipeline/kernel_hook_timeout_pin.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../", import.meta.url).pathname;

// Every createKernel beforeAll file, including
// profile_helical_unequal (helicalhooktimeout landed; its
// hook carries 60_000 and a guarded dispose, same form).
const HOOK_FILES = [
  "lib/geometry/nurbs.test.ts",
  "lib/kernel/kernel.test.ts",
  "lib/pipeline/b10_profile_outline.test.ts",
  "lib/pipeline/b12_ring_groove.test.ts",
  "lib/pipeline/b13_slingshot_roundover.test.ts",
  "lib/pipeline/b14_absurd_suggestion.test.ts",
  "lib/pipeline/b15_ambiguous_choice.test.ts",
  "lib/pipeline/b4_normalize_z.test.ts",
  "lib/pipeline/b8_partial_material.test.ts",
  "lib/pipeline/classify.test.ts",
  "lib/pipeline/corner-angles.test.ts",
  "lib/pipeline/f13_circles.test.ts",
  "lib/pipeline/finding6_startmm.test.ts",
  "lib/pipeline/orient.test.ts",
  "lib/pipeline/pocket_ring_width.test.ts",
  "lib/pipeline/profile_helical_outer_factor.test.ts",
  "lib/pipeline/profile_helical_unequal.test.ts",
  "lib/pipeline/profile_tiebreak.test.ts",
  "lib/pipeline/stages.test.ts",
  "lib/pipeline/through_cut_overcut.test.ts",
];

// Minimum 60 s-class timeout closings per swept heavy-leg
// file, hook closing included where it is 60_000 (so dropping
// one leg's timeout goes RED even with the hook present).
const HEAVY_LEG_CLOSES: Record<string, number> = {
  "lib/geometry/nurbs.test.ts": 5, // hook + 4 kernel legs
  "lib/kernel/kernel.test.ts": 3, // hook + 2 import legs
  "lib/pipeline/b12_ring_groove.test.ts": 4, // hook + 3 classify legs
  "lib/pipeline/f13_circles.test.ts": 4, // hook + 3 classify legs
  "lib/pipeline/orient.test.ts": 10, // hook + 4 existing + 5 swept sites
};

describe("createKernel hooks carry a measured timeout, not the 5 s default", () => {
  test("every censused hook closes with >= 60_000 and a guarded dispose", () => {
    for (const rel of HOOK_FILES) {
      const src = readFileSync(join(REPO, rel), "utf8");
      const hookSeg = src
        .slice(src.indexOf("beforeAll("), src.indexOf("afterAll("))
        .trimEnd();
      const m = hookSeg.match(/\},\s*([\d_]+)\);$/);
      const timeout = m ? Number(m[1]!.replaceAll("_", "")) : 0;
      // Boolean asserts with the file named in a companion
      // expect: a bare value assert would not say which file.
      expect([rel, timeout >= 60_000]).toEqual([rel, true]);
      const disposeSeg = src.slice(src.indexOf("afterAll("));
      // Tracked teardown form accepted (dispose16suites
      // composition; nurbs wired, chunk10 census).
      expect([rel, disposeSeg.includes("kernel?.[Symbol.dispose]()") ||
        disposeSeg.includes("teardown.dispose(kernel)")]).toEqual([
        rel,
        true,
      ]);
    }
  });

  test("swept heavy-leg files keep their 60 s closings; stages keeps 7x 120_000 + kookabus 300_000", () => {
    for (const [rel, min] of Object.entries(HEAVY_LEG_CLOSES)) {
      const src = readFileSync(join(REPO, rel), "utf8");
      const closes = (src.match(/\},\s*60_?000\);/g) ?? []).length;
      expect([rel, closes >= min]).toEqual([rel, true]);
    }
    const stages = readFileSync(
      join(REPO, "lib/pipeline/stages.test.ts"),
      "utf8",
    );
    const closes120 = (stages.match(/\},\s*120_000\);/g) ?? []).length;
    expect(closes120 >= 7).toBe(true);
    // Kookabus leg measured budget (v428stageskookabustimeout:
    // 85.7-90.7 s loaded-solo, 127.6 s composed; record in
    // stages_kookabus_timeout.test.ts).
    const closes300 = (stages.match(/\},\s*300_000\);/g) ?? []).length;
    expect(closes300 >= 1).toBe(true);
  });
});
