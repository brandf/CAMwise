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
];

describe("v428fullpassh3env heavy-suite discipline", () => {
  test("named heavy suites force GC between e2e legs", () => {
    const missing = HEAVY_SUITES.filter(
      (f) => !read(f).includes("fullpass_h3_env_gc"),
    );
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
