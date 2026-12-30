// v428fullpassh3env — Dec 27 full-pass H3
// environmental/memory census + discipline leg.
//
// Verify-first solo census on base v4 aec0753c
// (TMPDIR=tmp-scratch, node_modules copied
// camwise-v428fullpassh1real sibling, never bun
// install; bench five jobs copied read-only from
// camwise-v4; suites run one process at a time,
// sequentially, peak RSS from RUSAGE_CHILDREN;
// sibling slice load present throughout, load
// 3.3-5.8 — "solo" here means one heavy suite at
// a time on this lane, not a quiet VM):
// - vcarve_feed_flown 7/7, 2.6 s, peak 70 MB:
//   the full-pass 5 s test timeout at 5.3 s was
//   contention; but its tests carry NO explicit
//   timeout, so bun's 5 s default is the bar any
//   contention spike trips. Timeout discipline
//   missing (RED leg below).
// - kookabus_gcode_oom 4 pass / 2 fail, 117 s:
//   guides stage rc=1 solo, deterministically —
//   NOT environmental. Fresh plan at the default
//   clamp_margin_mm 15 places one clamp (465,6)
//   on the 480x160 sheet and v428loopkeepout
//   refuses guides_clamp_balance_insufficient
//   (best near miss (175,6) 13.42 mm vs the
//   14.53 mm profile keep-out, 1.10 mm short;
//   remedy named in the refusal: re-plan with
//   clamp_margin_mm >= 17.00). Reproduced
//   first-hand stage-by-stage: plan 198 s /
//   845 MB rc=0, guides 4.9 s / 39 MB rc=1 with
//   that refusal. The gcode_oom fixture predates
//   loopkeepout and never adopted the remedy
//   (bench preferences clamp_margin_mm 20, the
//   value clamp_loop_keepout's margin-20 leg
//   already proves places >= 2 clamps). Toolpaths
//   and gcode stages never ran. Fix: plan the
//   fixture at clamp_margin_mm 20 via configPath,
//   refusal itself stays pinned by
//   clamp_loop_keepout; no assertion weakened,
//   no pin re-based (ops/moves/RSS bar stand or
//   the movement is decomposed).
// - astragal_edge 13/13, 276 s, peak RSS
//   3436 MB. bead_miter_corner 11/11, 197 s,
//   peak 4427 MB. thumbnail_edge 13/13, 324 s.
//   bottom_edge_side_b 13/13, 929 s under load,
//   peak 2406 MB. bead_edge OOM-KILLED solo
//   (rc=-9, 192 s, peak 3869 MB) in its second
//   e2e sim (bottom sheet), after top-sheet e2e
//   passed — the full-pass -9 reproduces with
//   only this suite on the lane. These suites
//   run plan+toolpaths+sim+gcode e2e legs back
//   to back in ONE bun process; peak RSS grows
//   leg over leg (transient sim/classify
//   allocations retained by a lazy heap), so a
//   suite whose single leg fits still dies by
//   accumulation under any sibling pressure.
//   Fix: force a full GC between tests in the
//   named heavy suites (afterEach Bun.gc(true))
//   so each e2e leg starts from a collected
//   heap; assertions and timeouts unchanged.
//   Remaining named suites (bottom_partial_*,
//   tslot_groove, inlay_*, kookabus_sideb_gouge,
//   kookabus regen sim) get the same discipline
//   and are proven green solo chunked in M2;
//   their full-pass reds were the same -9/124
//   accumulation shape.
//
// This leg pins the discipline so it cannot
// silently regress: every named heavy suite
// registers the GC afterEach, vcarve_feed_flown
// tests carry an explicit timeout, and the
// kookabus_gcode_oom fixture plans at the
// refusal's own remedy margin. RED on base.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/app/fullpass_h3_env.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf-8");

export const HEAVY_SUITES = [
  "lib/pipeline/astragal_edge.test.ts",
  "lib/pipeline/bead_edge.test.ts",
  "lib/pipeline/bead_miter_corner.test.ts",
  "lib/pipeline/thumbnail_edge.test.ts",
  "lib/pipeline/bottom_edge_side_b.test.ts",
  "lib/pipeline/bottom_partial_chamfer.test.ts",
  "lib/pipeline/bottom_partial_internal_roundover.test.ts",
  "lib/pipeline/tslot_groove.test.ts",
  "lib/app/inlay_multisheet.test.ts",
  "lib/app/inlay_plugnest.test.ts",
  "lib/app/kookabus_sideb_gouge.test.ts",
  // v428heavysuitemem (full-pass I2, Dec 28 RED): the
  // Dec 28 twice-red OOM/timeout suites H3 did not
  // cover. Solo census on base v4 ce21364b
  // (TMPDIR=tmp-scratch, node_modules copied sibling
  // activitylog, never bun install; bench five jobs
  // copied read-only from camwise-v4; one suite per
  // process sequentially, peak RSS RUSAGE_CHILDREN;
  // sibling slice load present, load 0.6-5.7):
  // - fingerjoint_corner OOM-KILLED solo rc=-9,
  //   225 s, peak 5395 MB, avail 5628 MB at start;
  //   detection 8/8 + top e2e x2 passed, died in
  //   bottom-sheet e2e (3rd e2e leg).
  // - tonguegroove_corner OOM-KILLED solo rc=-9,
  //   208 s, peak 5198 MB; same shape, died in
  //   bottom-sheet e2e after detection + top e2e x2.
  // - biscuit_slot 14/14 green solo but peak
  //   4160 MB in 172 s; pocket_floor_tslot 10/10,
  //   638 s, peak 3168 MB; rabbet_corner 13/13,
  //   370 s, peak 3551 MB. None of the five carries
  //   the H3 GC afterEach: peak grows leg over leg
  //   in one bun process (H3 accumulation shape),
  //   so any sibling pressure OOMs them, exactly
  //   the Dec 28 -9x2 / 124x2 full-pass reds.
  // - H3-covered named suites green solo:
  //   bottom_partial_chamfer 19/19, 744 s, peak
  //   2775 MB; bottom_partial_internal_roundover
  //   15/15, 919 s, peak 2339 MB; inlay_multisheet
  //   first e2e pass, flip e2e in flight at the
  //   1800 s census wrapper cap, peak 2068 MB
  //   (per-test bar 1800 s; chunked proof in M2).
  // Fix (M2): same GC discipline in the five
  // uncovered suites; assertions/timeouts/pins
  // unchanged. This leg is RED on base until then.
  "lib/pipeline/pocket_floor_tslot.test.ts",
  "lib/pipeline/biscuit_slot.test.ts",
  "lib/pipeline/fingerjoint_corner.test.ts",
  "lib/pipeline/tonguegroove_corner.test.ts",
  "lib/pipeline/rabbet_corner.test.ts",
  // v430heavysuitej1 (full-pass J1, Dec 29 RED narrow
  // timeout-only 770/773: inlay_multisheet 1 pass,
  // kerf_bend 8 pass, waterline 11 pass, each rc=124
  // twice, zero assertion failures). Solo census on
  // base v4 a69a169c (TMPDIR=tmp-scratch, one suite
  // per process sequentially, peak RSS sampled 2 s,
  // sibling load present, load 0.5-4.8, avail mem
  // 0.4-1.7 GB — "solo" = one heavy suite on lane):
  // - waterline: detection 8/8 in 9.7 s; top e2e
  //   386 s (3 sims: cmdSim verify + cmdGcode verify
  //   + simVerifyEnvelope), bottom e2e 419 s, hostile
  //   no-flip 2.8 s — 11 pass at 818 s, then hostile
  //   record test (11 envelope sims, ~130 s each)
  //   still in flight at kill 1085 s, peak 1592 MB.
  //   No H3 GC afterEach. File total is genuinely
  //   >2000 s of real sim work; no single test is
  //   wrong — the file must chunk.
  // - kerf_bend: 8 pass at 841 s, e2e never reached,
  //   peak ~777 MB. Flown classify 0.5 s but refused/
  //   default classify ~40 s each: default-off 44.8 s,
  //   crib test (7 classify) 219.5 s, hostile classify
  //   (13 cases) 516.7 s, controls 43.3 s. No GC
  //   afterEach. Detection alone nearly fills the
  //   900 s file budget before any e2e sim leg.
  // - inlay_multisheet: multi-sheet e2e alone 935.6 s
  //   (plan 15 s, female guides/toolpaths/gcode-verify
  //   to 289 s, female envelope sim 421 s, plug leg
  //   226 s, off plan), peak 1571 MB; flip e2e in
  //   flight at 1000 s cap. GC afterEach present —
  //   chunking is the missing discipline, not GC.
  // Fix (M2): chunk each suite into per-leg files
  // (shared fixture module in lib/app, assertions and
  // pins unchanged, every leg preserved exactly once)
  // + H3 GC afterEach in every chunk, so each file
  // completes solo inside the 900 s per-file budget
  // under moderate load. This leg is RED on base:
  // chunk files do not exist and kerf/waterline lack
  // the GC marker.
  "lib/pipeline/waterline.test.ts",
  "lib/pipeline/waterline_e2e_top.test.ts",
  "lib/pipeline/waterline_e2e_bottom.test.ts",
  "lib/pipeline/waterline_hostile_a.test.ts",
  "lib/pipeline/waterline_hostile_b.test.ts",
  "lib/pipeline/waterline_hostile_c.test.ts",
  "lib/pipeline/waterline_hostile_d.test.ts",
  "lib/pipeline/kerf_bend.test.ts",
  "lib/pipeline/kerf_bend_crib.test.ts",
  "lib/pipeline/kerf_bend_hostile_classify_a.test.ts",
  "lib/pipeline/kerf_bend_hostile_classify_b.test.ts",
  "lib/pipeline/kerf_bend_hostile_classify_c.test.ts",
  "lib/pipeline/kerf_bend_controls.test.ts",
  "lib/pipeline/kerf_bend_e2e_top.test.ts",
  "lib/pipeline/kerf_bend_e2e_bottom.test.ts",
  "lib/pipeline/kerf_bend_hostile_a.test.ts",
  "lib/pipeline/kerf_bend_hostile_b.test.ts",
  "lib/pipeline/kerf_bend_hostile_c.test.ts",
  "lib/pipeline/kerf_bend_hostile_d.test.ts",
  "lib/app/inlay_multisheet_female_gcode.test.ts",
  "lib/app/inlay_multisheet_female_sim.test.ts",
  "lib/app/inlay_multisheet_plug.test.ts",
  "lib/app/inlay_multisheet_flip.test.ts",
  "lib/app/inlay_multisheet_flip_sim.test.ts",
  "lib/app/inlay_multisheet_seam.test.ts",
];

describe("v428fullpassh3env heavy-suite discipline", () => {
  test("named heavy suites force GC between e2e legs", () => {
    // A named chunk file that does not exist yet counts
    // as missing (v430heavysuitej1 M1 RED leg), never a
    // read throw masking which suites lack discipline.
    const missing = HEAVY_SUITES.filter((f) => {
      try {
        return !read(f).includes("fullpass_h3_env_gc");
      } catch {
        return true;
      }
    });
    expect(missing).toEqual([]);
  });

  test("vcarve_feed_flown tests carry explicit timeouts", () => {
    const src = read("lib/geometry/vcarve_feed_flown.test.ts");
    const tests = src.match(/^\s*test\(/gm) ?? [];
    const timeouts = src.match(/,\s*60_000\)/g) ?? [];
    expect(tests.length).toBeGreaterThan(0);
    expect(timeouts.length).toBe(tests.length);
  });

  test("kookabus_gcode_oom fixture plans at remedy margin 20", () => {
    const src = read("lib/app/kookabus_gcode_oom.test.ts");
    expect(src.includes("clamp_margin_mm: 20")).toBe(true);
  });
});
