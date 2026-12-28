// v428fullpassh2pins: Dec 27 full-pass (2dbe635c) H2
// stale-pin sweep, verify-first on v4 5d056f2a (only
// default-off opt-in edge slices landed since the full
// pass, so every pin below reproduced at its full-pass
// received value solo on this base). Census + adjudication
// per pin — the landed slice that moved it, measured:
//
// (1) Harness v24 811.3 -> 811.0, v28 847.3 -> 847.0
//     (cascade: fixture assert aborted v28 leg 0, 17
//     downstream 404s): v428estimatorisland (c19455f7)
//     island contour priced at wallOff, its own record
//     decomposes container Plan A 811.3 -> 811.0 (annulus
//     contour -0.281); it re-pinned stages/validation-4
//     and missed the v24/v28 harness pins. Same -0.3.
// (2) est_pocket family 7 files + clip_ring_closing_arc
//     210.106 -> 210.006 + rough_allowance_by_loop island
//     contour xmax 79.765 -> 75.245: v428em1cavityrest
//     (29905b48) island contours clipped to disc-safe
//     runs (centre >= toolR-0.01 from wall/islands).
//     Bisect measured: all 9 files green in the
//     v428kookabuschecka tree (e765093c, em1's parent
//     cohort), red with identical received values in the
//     v428em1cavityrest tree. Old pins documented the
//     unclipped contour crossing the wall (rough xmax
//     79.765 = island 75 + roughR 4.765, disc to 84.53
//     past the 80 wall; disc-safe xmax = 80 - 4.755 =
//     75.245 exact). Flown moves/time up = clip-run
//     segmentation + rapids; est pins unmoved (estimator
//     does not price clip runs — divergence documented
//     per file, not hidden). Channel exact-tangency
//     contour is disc-safe only at the threshold, so it
//     clips into runs: flown 19.61 -> 39.548, est 19.811
//     stands.
// (3) sim_validate eight_parts extra pins (stored P01
//     31336.97 -> 31300.505, fresh P04 kerf/void 24.9 ->
//     13.26): improvement direction, matching the regen
//     numbers in the same log (nested/shelf P04 13.260
//     both); mover decomposition in M2 record.
// (4) adaptive_clearing container motion off 329.3 ->
//     328.6: generator motion down, mover in M2 record.
// (5) rest_switch_cost rest-off oopsie pinned >300, now
//     0: stale premise — the EM9.53-profile into-part
//     oopsie the pin documented is gone; mover in M2.
// (6) kernel_teardown16_pin census +58 at full pass,
//     +70 on this base (12 post-full-pass suites):
//     69 already tracked teardown from birth (classify_
//     prepass 5 track sites, roundover_fly 2, rest 1),
//     merely unclassified; legacy_nesting alone carries
//     the bare guarded dispose — wired to tracked
//     teardown in M2 (legacy helper + 2 direct
//     runMultiPart legs tracked), then classified.
// (7) v25 test16 sim bytes 46599340 -> 46525692:
//     mover decomposition in M2 record.
//
// No assertion weakened anywhere: every re-pin keeps its
// exact/tolerance form at the adjudicated value, each
// touched file carries a v428fullpassh2pins comment
// naming its mover. Unexplained moves stop the slice —
// none left unexplained at M2 (see M2 record).
//
// Run: bun test lib/pipeline/fullpass_h2_pins.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..", "..");
const read = (p: string) => readFileSync(join(REPO, p), "utf8");

// [file, pins that must be present after the sweep]
const PINS: [string, string[]][] = [
  ["scripts/verify-v24.test.ts", ["811.0"]],
  ["scripts/verify-v28.test.ts", ["toBe(847)"]],
  ["scripts/verify-v25.test.ts", ["46525692"]],
  ["lib/pipeline/est_pocket_channel_sliver.test.ts", ["39.548", "53.461"]],
  ["lib/pipeline/est_pocket_island_child_outline_contain.test.ts", ["792"]],
  ["lib/pipeline/est_pocket_island_child_ring_classify.test.ts", ["946", "982"]],
  ["lib/pipeline/est_pocket_island_child_wall_band.test.ts", ["949"]],
  ["lib/pipeline/est_pocket_island_disc_assign.test.ts", ["[2364, 1877]"]],
  ["lib/pipeline/est_pocket_island_nonrect_child_bbox.test.ts", ["[33, 746]"]],
  ["lib/pipeline/est_pocket_island_nonsquare_rect_child.test.ts", ["[33, 1374]"]],
  ["lib/execution/clip_ring_closing_arc.test.ts", ["210.006"]],
  ["lib/execution/rough_allowance_by_loop.test.ts", ["75.245"]],
  ["lib/execution/sim_validate.test.ts", ["31300.5", "13.26"]],
  ["lib/app/adaptive_clearing.test.ts", ["328.6"]],
  ["lib/app/rest_switch_cost.test.ts", [".toBe(0)"]],
  ["lib/pipeline/kernel_teardown16_pin.test.ts", ["legacy_nesting"]],
  ["lib/pipeline/legacy_nesting.test.ts", ["kernel_teardown"]],
];

describe("full-pass H2 stale-pin sweep (v428fullpassh2pins)", () => {
  test("decomposition arithmetic: estimatorisland -0.3, disc-safe xmax exact", () => {
    // v428estimatorisland container Plan A decomposition.
    expect(Math.round((811.3 - 0.3) * 10) / 10).toBe(811.0);
    expect(Math.round((847.3 - 0.3) * 10) / 10).toBe(847.0);
    // v428em1cavityrest disc-safe keep: centre >= toolR-0.01
    // from the wall; rough island contour xmax against the
    // x=80 wall with roughR 4.765.
    expect(80 - (4.765 - 0.01)).toBeCloseTo(75.245, 9);
    // Old pin was the unclipped contour: island xmax 75 +
    // roughR, disc reaching past the wall.
    expect(75 + 4.765).toBeCloseTo(79.765, 9);
    expect(79.765 + 4.765).toBeGreaterThan(80);
  });

  test("pin consistency: every H2 pin re-pinned with mover named", () => {
    for (const [file, pins] of PINS) {
      const src = read(file);
      // Boolean asserts: a string assert dumps the whole
      // source file into the failure log.
      expect(src.includes("v428fullpassh2pins"), file).toBe(true);
      for (const pin of pins)
        expect(src.includes(pin), `${file} ${pin}`).toBe(true);
    }
  });
});
