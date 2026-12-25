// V4.6 stage-wiring test: the stages (classify → orient →
// layout → plan) drive the ported modules directly, and agree
// with runMultiPart on every fixture — same orientations,
// same layouts, same plans.
//
// Layout/orientation-choice reference values are Python's own
// outputs in docs-v4/parity/multipart-ref/ (multi_part.py,
// mode full, no config/material); prices and orient scores
// are measured TS values (the estimator moved since the
// B24-era refs — see the adjudication below). The full
// five-fixture diff + the
// calibration re-derivation live in
// docs-v4/parity/run-stages-parity.ts; this test carries the
// acceptance numbers inside `bun test`: the container (the
// auto fixture whose search rotates a part), the real
// container (the V4.6 acceptance: layout (21.35,21.35) /
// (85.05,21.35), suggested 160×90×10, Plan A 840.3 s), and
// eight_parts (the non-auto fixture: orient() is a no-op for
// the search, but still applies the entry transforms,
// bottom-align, and re-classification).
//
// Run: bun test lib/pipeline/stages.test.ts (minutes under
// sibling load; the searches run 6 oracle classifications per
// part, and orient() re-classifies every part once. The
// kookabus leg alone measures 85.7-90.7 s loaded-solo,
// classify+orient 88-90% of it — v428stageskookabustimeout
// decomposition + 300_000 budget record in
// stages_kookabus_timeout.test.ts).
//
// PIN-REFRESH ADJUDICATION (v426stagespins M1, 2026-12-08):
// four tests fail on the base tree (4 pass / 4 fail) on stale
// Python-reference pins — the pins are stale, the pipeline is
// correct. Measured first-hand on ab91e70 (probe replicating
// this file's CONFIG + stage calls, no assertions, so masked
// values surface): container orient P01 +Z 7.42 vs ref 7.49
// (P02 -Z 1.49 vs ref 1.47, masked), cutting 303.7 vs pin
// 271.2; eight_parts cutting 3964.1 vs pin 2159.1; machined
// cutting 436.4 vs pin 396.4; kookabus cutting 8455.1 vs pin
// 7782.4 (plus a masked layer-order swap: P03_THROUGH_CUT now
// rides EM0.50, not the ref's EM1.00, so it sorts after
// P02_THROUGH_CUT by manifest index). The refs are B24/B16-era
// captures (ref cutting == layer sum, no travel term); the
// estimator landings since — V4.24 slice 5 MRR, E1 facing
// estimator (the dominant term: eight_parts' 7 facing layers
// are +1766.8 of its +1805.0), facing contour-shrink/edgeYs,
// E3 travel, pocket slices 8/10/D33, P02 over-price, corpus-b7
// facing-stock — re-pinned the totals they moved elsewhere
// (home series, T19/T24, validation-4, orient.test, and the
// real-container test below) but never these fixtures. The
// measured totals are the accepted numbers: container 603.7
// == validation-4 pin, kookabus 9655.1 == T24 pin, eight_parts
// 4564.1 == the nocfg series. Winners, layouts, suggested
// sheets, tool sets and layer sets still agree with the refs;
// only prices moved. M2 re-pins the measured values.
// v426p02facing: kookabus cutting 8455.1 -> 8461.9, total
// 9655.1 -> 9661.9 (+6.8 vanished-arc facing swing growth,
// cutting only; still == the T24 pin).
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { readFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import type { Job } from "../model/job.ts";
import { runMultiPart, type PartsConfig } from "./multipart.ts";
import { classify, layout, orient, plan, type PipelineOptions, type StageContext } from "./stages.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";

const REPO = new URL("../../", import.meta.url).pathname;
// Per-process scratch (v428stageskookabustimeout): the old
// fixed join(tmpdir(), "stages-test") was shared by every
// slice running under the mandated TMPDIR=tmp-scratch, and
// beforeAll rmSync'd it recursively — a sibling stages run
// deleted this run's job dirs mid-leg (reproduced: ENOENT
// kookabus-stages/parts/P02_P02.step at 117.8 s, no assert
// failure). mkdtemp in beforeAll isolates each process.
let TMP = "";

// The multipart parity runner's config (Python DEFAULTS:
// spindle 20000, standard endmill sizes, real penalties,
// tie 0.5 min). The references were generated with
// multi_part.py and no config/material. (The literal is
// duplicated across the parity runners + tests — a shared
// fixture is a V4.9 cleanup.)
const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 25.0,
    hole_not_from_top: 0.5,
    no_plan: 60.0,
    pocket_not_from_top: 5.0,
    post_cnc_3d: 30.0,
    post_decision_needed: 5.0,
    post_drill_press: 3.0,
    post_hand_router: 3.0,
    post_router_table: 2.0,
  },
  orientation_tie_minutes: 0.5,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null,
    finish_allowance_mm: 0.5,
    finish_corners: true,
    max_corner_radius_mm: null,
    max_plans: 3,
    plunge_mm_s: null,
    spindle_rpm: 20000,
    standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
    standard_endmills_mm: [1.0, 0.8, 0.5],
    stepdown_mm: 3.0,
    stepover_pct: 40,
    tool_change_seconds: 300,
    tabs: { enabled: true, count: 4, length_mm: 5.0, thickness_mm: 3.0 },
    max_endmill_ratio: 1 / 6,
    max_endmill_floor_mm: 6.35,
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

let kernel: Kernel;
// Leg-timeout-safe teardown (v426disposelegtimeout): a
// timed-out stages leg keeps a live kernel until it settles;
// normal teardown still disposes synchronously.
const teardown = createKernelTeardown();

// Explicit 60_000 hook timeout (v426hooktimeoutcensus):
// createKernel first call 7.8-8.0 s under parallel load vs
// bun's 5 s default; record in kernel_hook_timeout_pin.test.ts.
beforeAll(async () => {
  kernel = await createKernel();
  TMP = mkdtempSync(join(tmpdir(), "stages-test-"));
}, 60_000);

afterAll(() => {
 teardown.dispose(kernel);
 // Remove this process's scratch only when no tracked leg
 // is still in flight — a timed-out leg keeps its job dirs
 // until it settles (same rule as the kernel dispose).
 if (teardown.inFlight === 0 && TMP !== "") {
   rmSync(TMP, { recursive: true, force: true });
 }
});

/** |a - b| <= tol, with a readable failure. */
function expectClose(actual: number, expected: number, tol = 1e-9): void {
  expect(
    Math.abs(actual - expected) <= tol,
    `expected ${actual} to be within ${tol} of ${expected}`,
  ).toBe(true);
}

/** The Python reference manifest for a fixture. */
function refManifest(fixture: string): any {
  return JSON.parse(
    readFileSync(join(REPO, "docs-v4/parity/multipart-ref", fixture, "manifest.json"), "utf-8"),
  );
}

/** Run the four stages on a fixture STEP in a fresh job dir. */
async function runStages(fixture: string, step: string, opts: PipelineOptions): Promise<Job> {
  return teardown.track(
    (async (): Promise<Job> => {
      const dir = jobDirFromPath(join(TMP, `${fixture}-stages`));
      const ctx: StageContext = { kernel, config: CONFIG, dir };
      let job = await classify(ctx, join(REPO, step));
      job = await orient(ctx, job, opts);
      job = layout(ctx, job, opts);
      job = plan(ctx, job, opts);
      return job;
    })(),
  );
}

/** The chosen plan of a job (Plan A by default). */
function chosenPlan(job: Job): any {
  const chosen = job.tool_plan.plans.find((p) => p.id === job.tool_plan.chosen);
  expect(chosen).toBeDefined();
  return chosen;
}

describe("stages: container (auto)", () => {
  test("orient + layout agree with the Python reference, plan prices measured", async () => {
    const job = await runStages("container", "test/container.step", { auto: true });
    const ref = refManifest("container");

    // The search: P01 stays +Z, P02 flips to -Z, ranked order
    // and pruned as Python scored. The scores are measured TS
    // values (v426stagespins re-pin): the estimator landings
    // since the B24-era ref moved cut_minutes — P01 +Z
    // 7.49 -> 7.42, P02 -Z 1.47 -> 1.49 (== orient.test pin),
    // P02 +Z 30.81 -> 30.80; the rest are unchanged.
    // v426stack15 combined re-pin: P01 +Z 7.42 -> 7.44,
    // P01 second 33.35 -> 33.36 (helical/ramp 3D pricing).
    // v426tabbedbottom re-pin (measured fresh, probe
    // replicating CONFIG + stage calls): tabbed-bottom
    // verticals P01 7.44 -> 7.49 / 33.36 -> 33.45, P02
    // 1.49 -> 1.54 / 30.8 -> 30.85.
    // v428adaptivedefault re-pin (adaptive default ON):
    // pocket morph pricing in the scorer, P01 7.49 -> 7.57,
    // P02 1.54 -> 1.6; ranked losers unmoved.
    const measuredScores = [
      [7.55, 33.45, 110, 110, 110, 110], // ADc feed-up P01 7.57 -> 7.55
      [1.59, 30.85, 70, 70, 70, 70], // ADc feed-up P02 1.6 -> 1.59
    ];
    for (let i = 0; i < job.parts.length; i++) {
      const got = job.parts[i]!.orientation_search!;
      const want = ref.parts[i].orientation_search;
      expect(got).toBeDefined();
      expect(got.best).toBe(want.best);
      expectClose(got.best_score, measuredScores[i]![0]!, 1e-9);
      expect(got.ranked.map((r: any) => r.orientation)).toEqual(
        want.ranked.map((r: any) => r.orientation),
      );
      for (let j = 0; j < got.ranked.length; j++) {
        expectClose(got.ranked[j]!.score, measuredScores[i]![j]!, 1e-9);
      }
      expect(got.pruned.map((p: any) => p.orientation)).toEqual(
        want.pruned.map((p: any) => p.orientation),
      );
    }
    expect(job.parts[0]!.orientation_search!.best).toBe("+Z");
    expect(job.parts[1]!.orientation_search!.best).toBe("-Z");

    // The layout: same placements and suggested sheet.
    expect(job.layout.map((p) => [p.name, p.x_mm, p.y_mm])).toEqual(
      ref.layout.map((p: any) => [p.name, p.x_mm, p.y_mm]),
    );
    expect(job.layout[0]!.x_mm).toBe(27.7);
    expect(job.layout[0]!.y_mm).toBe(27.7);
    expect(job.layout[1]!.x_mm).toBe(158.1);
    expect(job.layout[1]!.y_mm).toBe(27.7);
    expect(job.suggested_material).toEqual({ x: 290, y: 160, thickness: 12 });
    expect(job.spacing!.profile_tools_from).toBe("plan A");
    expect(job.spacing!.check).toMatch(/^verified against plan A \(profile tools /);

    // The plan: Plan A, 304.5 s cutting + 300 s changes =
    // 604.5 s (v426stack15 combined re-pin 303.7 -> 304.5,
    // helical/ramp 3D pricing measured on the stacked tree;
    // == validation-4 pin; v426stagespins re-pin from
    // the B24 ref's 271.2 — E1 facing 43.0 -> 70.7, pockets
    // -5.2 net, E3 travel +10.1; B24: the step pocket
    // overcuts with the tool already in the set instead of
    // adding a smaller one, and a change costs its effective
    // 300 s).
    const a = chosenPlan(job);
    expect(a.id).toBe("A");
    // v426exitanchor re-pin: container cutting 303.7 -> 305.6
    // (travel only); v426stack15 combined measured 306.3.
    // v426facingexitchord: 306.3 -> 305.5 (facing exit =
    // flown last run end); v426outlinethread: -0.1 (P01
    // lead-in cap priced placed); v426tabbedbottom: +5.4
    // (2 profile layers x 9 verticals x 3 mm / plunge 10).
    // Stacked combined 310.8 (measured fresh CLI plan).
    // v426facingrasterexactlen re-pin: cutting 310.8 -> 309.4,
    // total 610.8 -> 609.4 (exact flown raster length
    // 1183.755 vs model 1225.700, -41.945 mm / feed 30 =
    // -1.398 s, P02 FACING only; measured fresh CLI plan).
    // v428adaptivedefault: 309.4 -> 316.9 (+7.5 pocket morph pricing).
    expectClose(a.cutting_seconds, 315.2, 1e-6); // ADc feed-up 316.9 -> 315.2
    expectClose(a.change_seconds, 300, 1e-9);
    expectClose(a.cutting_seconds + a.change_seconds, 615.2, 1e-6);
    expect(job.tool_plan.error).toBeNull();
    // The layers are sorted into the chosen plan's order,
    // the same order Python's merged manifest carries — the
    // FACING layers are filtered out of the comparison on both
    // sides (the facing sits after P01's drill and before P02's
    // pocket, ordered before its own part's layers by the
    // implicit dep).
    expect(job.layers.filter((l) => l.operation !== "facing").map((l) => l.layer)).toEqual(
      ref.tool_plan.plans[0].layers.filter((l: any) => l.operation !== "facing").map((l: any) => l.layer),
    );
  }, 120_000);
});

describe("stages: real container (auto) — the V4.6 acceptance", () => {
  test("layout (21.35,21.35)/(85.06,21.35), suggested 160×90×10, Plan A 812.5 s", async () => {
    const job = await runStages("real_container_auto", "test/real_container.step", { auto: true });
    // Orient scores, measured (v426stagespins: pinned here for
    // the first time; == validation-4 T12 pins, ref was
    // P01 +Z 13.34/-Z 41.57, P02 -Z 13.24/+Z 41.51).
    expect(job.parts[0]!.orientation_search!.best).toBe("+Z");
    // v428adaptivedefault: 14.07 -> 14.1 / 13.82 -> 13.88 (pocket morph pricing in scorer).
    expectClose(job.parts[0]!.orientation_search!.best_score, 14.09, 1e-9); // ADc feed-up 14.1 -> 14.09
    expect(job.parts[1]!.orientation_search!.best).toBe("-Z");
    // v426facingrasterexactlen: P02 best 13.83 -> 13.82
    // (exact raster -11.481 mm/layer in the scorer).
    expectClose(job.parts[1]!.orientation_search!.best_score, 13.87, 1e-9); // ADc feed-up 13.88 -> 13.87
    // v428nestmotion: nested layout wins combined area x
    // Plan A motion (area +0.01% forgone named, Plan A
    // 814.7 -> 812.5 -2.2s/-0.27%, combined 0.9974); P02
    // rot180 at the sampled-arc separation x 85.06.
    expect(job.layout.map((p) => [p.name, p.x_mm, p.y_mm])).toEqual([
      ["P01_P01", 21.35, 21.35],
      ["P02_P02", 85.06, 21.35],
    ]);
    expect(job.suggested_material).toEqual({ x: 160, y: 90, thickness: 10 });
    const a = chosenPlan(job);
    expect(a.id).toBe("A");
    // B24: the step pocket overcuts 0.66 mm/side with the 1/4 in
    // tool instead of adding the 1/8 in tool, so Plan A is
    // EM6.35 + D2.25, 2 changes at the effective 300 s — total
    // 840.3 s (240.3 cutting + 600 changes; 221.8 + 20.5 E1 facing
    // pre-M3, V4.24 E1 — cutting measured 240.3 on the rebased branch; 208.7 + 7.3 E3 travel,
    // V4.24 slice 7 — cutting measured 216.0 on the merged tree);
    // the Python B24 reference carried 165.9 s cutting.
    // (V4.24 slice 5 re-based the cutting
    // 165.9 -> 208.7: whole-level MRR + the ring-cap move the
    // facing and pocket prices toward motion; the change cost
    // and the tool set are untouched. Corpus-b7 M3 re-pin:
    // cutting 242.3 -> 240.3, total 842.3 -> 840.3.)
    // v426exitanchor re-pin (travel only, pocket exit innermost-ring march + miter entries; measured fresh harness plans): real cutting 240.3 -> 240.4, total 840.3 -> 840.4.
    // v426tabbedbottom re-pin: cutting 240.4 -> 244.6 (+4.2
    // = 2 profile layers x 7 verticals x 3 mm / plunge 10;
    // scores 14.04 -> 14.07 / 13.79 -> 13.83, measured fresh).
    // v426facingphantomzero re-pin: cutting 244.6 -> 209.7,
    // total 844.6 -> 809.3 (-33.4 P01 zero-depth facing
    // phantom seconds, -1.5 priced travel; measured fresh,
    // this test's own invocation).
    // Cohort-A stack re-pin measured: cutting 209.7 -> 209.3.
    // v428adaptivedefault: cutting 209.3 -> 214.7 (+5.4 pocket morph pricing).
    // v428nestmotion: cutting 214.7 -> 212.5 (-2.2 nested
    // layout motion win above).
    expectClose(a.cutting_seconds, 211.0, 1e-6); // ADc feed-up 212.5 -> 211.3; island contour at wallOff -> 211.0 (v428estimatorisland)
    expectClose(a.change_seconds, 600, 1e-9);
    expectClose(a.cutting_seconds + a.change_seconds, 811.0, 1e-6); // 211.0 + 600
    // 812.5 s = 13.5 min, which displays as 13.5 min.
    expect(Math.round(((a.cutting_seconds + a.change_seconds) / 60) * 10) / 10).toBe(13.5);
  }, 120_000);
});

describe("stages: eight_parts (no auto)", () => {
  test("orient() runs no search, layout agrees with the reference, plan prices measured", async () => {
    const job = await runStages("eight_parts", "test/eight_parts.step", {});
    const ref = refManifest("eight_parts");
    // No search ran: no orientation_search keys anywhere.
    for (const p of job.parts) {
      expect(p.orientation_search).toBeUndefined();
      expect(p.flip_x).toBe(false);
      expect(p.flip_y).toBe(false);
    }
    // v428nestdefault re-pin: the default nesting
    // adjudication chooses the nested layout over the
    // reference manifest's shelf row (yield 43.57 vs
    // 40.43%, req 508.96x72.7 vs 548.6x72.7, suggested
    // 540x110 vs the ref's 580x110; P01/P07 rotate 90,
    // P02 180 — pack-90 geometry). Explicit
    // true_shape_nesting:false reproduces the ref layout.
    expect(job.layout.map((p) => [p.name, p.x_mm, p.y_mm, p.rotate_z_deg])).toEqual([
      ["P01_P01", 419.9, 21.35, 90],
      ["P02_P02", 477.61, 21.696, 180],
      ["P03_P03", 99.06, 21.35, 0],
      ["P04_P04", 264.48, 21.35, 0],
      ["P05_P05", 362.19, 21.35, 0],
      ["P06_P06", 186.77, 21.35, 0],
      ["P07_P07", 264.48, 59.06, 90],
      ["P08_P08", 21.35, 21.35, 0],
    ]);
    expect(job.suggested_material).toEqual({ x: 540, y: 110, thickness: 30 });
    expect(ref.suggested_material).toEqual({ x: 580, y: 110, thickness: 30 });
    const nesting = (job as any).nesting;
    expect(nesting.chosen).toBe("true_shape");
    expect(nesting.defaulted).toBe(true);
    expect(nesting.shelf.yield_pct).toBe(40.43);
    expect(nesting.nested.yield_pct).toBe(43.57);
    const a = chosenPlan(job);
    expect(a.id).toBe("A");
    // Cutting is the measured TS value (v426stagespins re-pin
    // from the B24 ref's 2159.1 s): the 7 facing layers carry
    // +1766.8 s of the +1805.0 (E1 facing estimator), E3
    // travel +63.2, POCKET_D22.50 -20.7. 3964.1 s cutting +
    // 600 s changes (2 changes at the effective 300 s) =
    // 4564.1 s. v426estprofileshrink re-pin: cutting
    // 3964.1 -> 3963.6, total 4564.1 -> 4563.6 (-0.5,
    // P04_P04__THROUGH_CUT only: fresh shrink 8 sharp rect,
    // EM6.35 feed 30, depth 8 tabs 3 stepdown 3 = 2 levels +
    // bottom = 3 contour charges, delta
    // -(8-2*pi)*3.175*3/30 = -0.545 s; P06 shrink 6.283
    // rounded, unmoved). v426outersteiner stacked: exact
    // outward factor P01 L F 5.850 vs Steiner 2*pi, -0.138 s
    // analytic. v426stack15 combined measured: cutting
    // 3964.4, total 4564.4 (+1.0 over the estprofile+outer
    // analytic: helical later-level + horizontal ramp 3D
    // pricing on fresh-plan layers).
    // v426outlinethread re-pin: 3962.3 -> 3962.2 (lead-in
    // caps priced placed). v426tabbedbottom re-pin: +24.0
    // (80 verticals x 3 mm / plunge 10). v426facingexitchord
    // +0.9 (facing exit = flown last run end, travel).
    // Stacked combined: 3987.1 (measured fresh, own test).
    // v426facingrasterexactlen re-pin: cutting 3987.1 ->
    // 3987.3, total 4587.1 -> 4587.3 (exact flown raster
    // length on the no-auto merged-stock facings, +0.2 s
    // rounded; measured fresh, probe replicating this
    // file's CONFIG + stage calls).
    // Suite-debt re-pin: +0.2 exact (one APPROACH rapid);
    // total 4587.5 == fresh five-job regen naive total
    // (full-pass-final bc961f5d).
    // v428adaptivedefault: cutting 3987.5 -> 3994.0 (+6.5 pocket morph pricing).
    // v428nestdefault: cutting 3994.0 -> 4070.4 (+76.4:
    // P01 facing 519.7 -> 586.2 rotated-90 raster rows,
    // rest travel; sheet area -6.9% in exchange, named in
    // the nesting record/flag).
    expectClose(a.cutting_seconds, 4069, 1e-6); // ADc feed-up 4070.4 -> 4069.0
    expectClose(a.change_seconds, 600, 1e-9);
    expectClose(a.cutting_seconds + a.change_seconds, 4669, 1e-6);
    // The cause of the V4.6 depends_on fix, named: the P08
    // drill's depends_on carries the part prefix, so the
    // planner sees its pocket in the plan's layer set.
    const drill = job.layers.find((l) => l.layer === "P08_P08__DRILL_D8.00_D6.00_START5.00")!;
    expect(drill.depends_on).toBe("P08_P08__POCKET_D5.00");
  }, 120_000);
});

describe("stages: label entries rename the parts", () => {
  test("parts.json labels rename P01/P02 and the search still runs", async () => {
    const partsCfg: PartsConfig = { parts: [{ label: "Base" }, { label: "Top" }] };
    const job = await runStages("container-labels", "test/container.step", {
      auto: true,
      partsCfg,
    });
    expect(job.parts.map((p) => p.name)).toEqual(["P01_Base", "P02_Top"]);
    expect(job.parts.map((p) => p.label)).toEqual(["Base", "Top"]);
    // Label-only entries are not explicit: the search ran.
    expect(job.parts[0]!.orientation_search!.best).toBe("+Z");
    expect(job.parts[1]!.orientation_search!.best).toBe("-Z");
    // And the renamed job agrees with runMultiPart on the
    // same entries: same placements, same Plan A.
    const refDir = join(TMP, "container-labels-ref");
    const ref = (await teardown.track(runMultiPart(kernel, join(REPO, "test/container.step"), {
      config: CONFIG,
      partsCfg,
      auto: true,
      outDir: refDir,
    }))).manifest!;
    expect(job.layout.map((p) => [p.name, p.x_mm, p.y_mm])).toEqual(
      ref.layout!.map((p) => [p.name, p.x_mm, p.y_mm]),
    );
    const a = chosenPlan(job);
    expectClose(a.cutting_seconds, ref.tool_plan.plans[0]!.cutting_seconds, 1e-6);
    expectClose(a.change_seconds, ref.tool_plan.plans[0]!.change_seconds, 1e-9);
    // The per-part artifacts live under the new names (the
    // per-part DXF carries the part's own unprefixed layers;
    // the P01_Base__ prefix appears only in the merged DXF,
    // which is V4.7's).
    const dxf = readFileSync(
      join(TMP, "container-labels-stages", "parts", "P01_Base", "P01_Base.dxf"),
      "utf-8",
    );
    expect(dxf).toContain("PROFILE_THRU");
    expect(job.outputs.map((o) => o.file)).toContain("parts/P01_Base.step");
    expect(job.outputs.map((o) => o.file)).not.toContain("parts/P01_P01.step");
  }, 120_000);
});

describe("stages: machined (raw height → suggested thickness)", () => {
  test("the 14.0000001 mm solid suggests 15 mm stock, not 14", async () => {
    const job = await runStages("machined", "test/machined.step", {});
    const ref = refManifest("machined");
    // The classifier rounds the stock to 3 dp (thickness
    // 14.0), but orient() keeps the raw solid bbox
    // (raw_bbox_mm.z_max 14.0000001) and layout() uses the
    // raw height for suggestMaterial — ceil(14.0000001, 1)
    // is 15, so the suggested sheet is 15 mm thick. Without
    // the raw bbox the suggestion would be 14 mm.
    expect(job.parts[0]!.raw_bbox_mm).toBeDefined();
    expect(job.parts[0]!.raw_bbox_mm!.z_max).toBeGreaterThan(14);
    expect(job.parts[0]!.raw_bbox_mm!.z_max).toBeLessThan(14.001);
    expect(job.suggested_material).toEqual({ x: 170, y: 130, thickness: 15 });
    expect(job.suggested_material).toEqual(ref.suggested_material);
    expect(job.layout.map((p) => [p.name, p.x_mm, p.y_mm])).toEqual([["P01_P01", 24.525, 24.525]]);
    const a = chosenPlan(job);
    expect(a.id).toBe("A");
    // B24: the 3-endmill set lets the profile take the 3/8 in
    // tool (9.525 mm kerf), so the layout origin moves from
    // 21.35 to 24.525 — and Plan A is EM12.70 + EM3.17, 1 change
    // at the effective 300 s. Cutting is the measured TS value
    // (v426stagespins re-pin from the B24 ref's 396.4 s: E1
    // facing 33.2 -> 77.8, pockets/through-cut -12.9, E3
    // travel +8.4): 436.4 s cutting + 300 s = 736.4 s.
    // v426estprofileshrink re-pin: cutting 436.4 -> 435.0,
    // total 736.4 -> 735.0 (-1.4, P01_P01__THROUGH_CUT only:
    // fresh shrink 8 sharp, EM3.17 feed 15.88, depth 14
    // tabs 3 stepdown 1.587 = 7 levels + bottom = 8 contour
    // charges, delta -(8-2*pi)*1.5875*8/15.88 = -1.373 s).
    // Measured fresh with this test's own CONFIG + stage
    // calls (probe, scratch dir). v426stack15 combined
    // measured: cutting 435.6, total 735.6 (+0.6 helical/ramp
    // 3D pricing over the estprofileshrink figure).
    // v426tabbedbottom re-pin: cutting 435.4 -> 443.4
    // (tabbed-bottom verticals; measured fresh).
    // v426facingexitchord: -0.1 (facing exit travel).
    // Stacked combined 443.3 (measured fresh, own test).
    // v426facingphantomzero re-pin: cutting 443.3 -> 365.2,
    // total 743.3 -> 665.2 (-77.8 zero-depth facing phantom
    // seconds, -0.3 priced travel; measured fresh, this
    // test's own invocation).
    // v428sidebtoolpaths (F2c) re-pin: machined carries a
    // bottom blind drill D5 depth 4 — the side-B program
    // adds registration bore 18.0 + side-B drill 2.2 =
    // +20.2 cutting (365.2 -> 385.4); registration slots
    // beside the EM3.17 work, so changes stay 300.
    // v428adaptivedefault: cutting 385.4 -> 388.4 (+3.0 pocket morph pricing).
    expectClose(a.cutting_seconds, 386.2, 1e-6); // ADc feed-up 388.4 -> 387.7; v428fullpassadjudicate flip thickness 15 -> 14 (B7, suggested ceil never sets board) registration bore -1.5
    expectClose(a.cutting_seconds + a.change_seconds, 686.2, 1e-6); // v428fullpassadjudicate -1.5 flip thickness
  }, 120_000);
});

describe("stages: eight_parts flags (prefix + sheet-frame coordinates)", () => {
  test("classify flags are prefixed and their coordinates translated", async () => {
    const job = await runStages("eight_parts-flags", "test/eight_parts.step", {});
    const ref = refManifest("eight_parts");
    // Every classify flag carries its part's [prefix]
    // (orient() adds it, mirroring runMultiPart's
    // combinedFlags); the TOOL PLAN / REGISTRATION PINS
    // flags added later stay unprefixed, as do the
    // job-level THICKNESS OPTIONS flag (F3 7bfe7004,
    // v427stalepinbatch re-pin: eight_parts spans multiple
    // thicknesses with no material given) and the
    // TRUE-SHAPE NESTING flag (v428nestdefault: the default
    // adjudication chose the nested layout). Exactly one
    // of each, and the loop completes so the coordinate
    // assertions below actually run.
    expect(
      job.flags.filter((f) => f.startsWith("THICKNESS OPTIONS:")).length,
    ).toBe(1);
    expect(
      job.flags.filter((f) => f.startsWith("TRUE-SHAPE NESTING:")).length,
    ).toBe(1);
    // v428holder410regen: the job-level required-stickout
    // flag (30 mm stock, deepest tip z=0, default-unproven
    // stickout raised to 32) is unprefixed like the
    // nesting/thickness flags; exactly one, naming both tools.
    const stickout = job.flags.filter(
      (f) => f.startsWith("HOLDER STICKOUT REQUIRED:"),
    );
    expect(stickout.length).toBe(1);
    expect(stickout[0]).toContain("EM6.35 >= 32.00 mm");
    expect(stickout[0]).toContain("EM3.17 >= 32.00 mm");
    for (const f of job.flags) {
      if (f.startsWith("THICKNESS OPTIONS:")) continue;
      if (f.startsWith("TRUE-SHAPE NESTING:")) continue;
      if (f.startsWith("HOLDER STICKOUT REQUIRED:")) continue;
      // v428fullpassadjudicate: job-level side-B disposition
      // (every censused feature already cut / through /
      // not flown, no program required) is unprefixed like
      // the nesting/thickness job-level flags above.
      if (f.startsWith("SIDE-B NOT FLOWN:")) continue;
      expect(f).toMatch(/^\[P\d\d_[A-Za-z0-9_]+\] /);
    }
    // The 2 dp coordinate pairs translate exactly into the
    // nested sheet frame (the classifier rounds the local
    // face centre to 2 dp, so the sheet value is exact;
    // v428nestdefault re-pin from the shelf coordinates
    // (352.15,41.35)/(527.25,51.35) in the reference).
    expect(job.flags[1]).toContain("(382.19,41.35)");
    expect(job.flags[5]).toContain("(51.35,51.35)");
    // flags[4]: P07 rotated 90 in the nested layout; its
    // post-process face centre lands at (274.5,65.1).
    expect(job.flags[4]).toContain("(274.5,65.1)");
    expect(ref.flags[1]).toContain("(352.15,41.35)");
  }, 120_000);
});

describe("stages: kookabus (hole / centre / notch translation)", () => {
  test("holes and drill centres re-round to 2 dp, notches translate, Plan A 33488.7 s (side-B outline, undercut census, cavity bulk+rest split)", async () => {
    const job = await runStages("kookabus", "test/external/kookabus-03-enclosure.step", {});
    const ref = refManifest("kookabus");
    expect(job.suggested_material).toEqual({ x: 480, y: 160, thickness: 22 });
    // Holes: the classifier's group keys are 2 dp, so the
    // sheet-frame centres re-round to 2 dp after translation
    // (50.02, not 50.025; 103.28, not 103.275).
    const p01 = job.parts.find((p) => p.name === "P01_P01")!;
    expect(p01.holes.map((h) => [h.cx, h.cy]).slice(0, 3)).toEqual([
      [50.02, 51.27],
      [50.02, 103.28],
      [57.02, 31.02],
    ]);
    const p03 = job.parts.find((p) => p.name === "P03_P03")!;
    expect(p03.holes.map((h) => [h.cx, h.cy]).slice(0, 3)).toEqual([
      [356.62, 30.52],
      [356.62, 82.53],
      [363.62, 67.28],
    ]);
    // Drill-layer centres re-round the same way.
    const drill = job.layers.find((l) => l.layer === "P01_P01__DRILL_D2.90_D0.80_START18.80")!;
    expect(drill.centres!.map((c) => [c[0], c[1]]).slice(0, 2)).toEqual([
      [57.02, 31.02],
      [57.02, 88.03],
    ]);
    // Notch bboxes translate into sheet frame (3 dp) — the
    // pocket estimator's filled branch reads them against
    // the sheet-frame pocket bbox, so an untranslated notch
    // corrupts the plan (POCKET_D18.80 was 2008.7 s, not
    // 1976.8 s, before the fix).
    const pocket = job.layers.find((l) => l.layer === "P01_P01__POCKET_D18.80")!;
    expect(pocket.est!.notches![0]!.bbox_mm).toEqual([100.025, 91.525, 160.525, 93.125]);
    expect(pocket.est!.bbox_mm).toEqual([27.525, 27.525, 160.525, 127.025]);
    const a = chosenPlan(job);
    expect(a.id).toBe("A");
    // Cutting is the measured TS value (v426stagespins re-pin
    // from the B24 ref's 7782.4 s: E1 facing +552.1,
    // P03_THROUGH_CUT tool EM1.00 -> EM0.50 +239.5, D0.60
    // pocket -123.1, E3 travel +62.0). B24: the D0.60 pocket
    // overcuts 0.049 mm/side with the 0.50 mm tool, and the
    // 3-endmill set + the effective 300 s change cost re-rank
    // the plan — 8455.1 s cutting + 1200 s changes (4 changes)
    // = 9655.1 s total (== the T24 pin). v426p02facing
    // re-pin: cutting 8455.1 -> 8461.9, total 9655.1 ->
    // 9661.9 (+6.8 vanished-arc facing swing growth, cutting
    // only: P01 +0.6, P02 +2.7, P03 +3.4 facing seconds,
    // per-layer rounding; still == the T24 pin). Measured
    // fresh with this test's own CONFIG + stage calls
    // (probe, scratch dir): cutting 8461.9, changes 1200,
    // facing P01 153.2 / P02 707.2 / P03 444.8.
    // v426kookgouge re-pin: cutting 8461.9 -> 8242.1, total
    // 9661.9 -> 9442.1 (-219.8, P01_P01__POCKET_D18.80
    // 1976.8 -> 1757.0 only; filled open runs flatten backward,
    // estimator drops the chord term). Measured fresh on the
    // rebased tree (base b91b5d5), plan --mode full no --auto,
    // throwaway home; still == the T24 pin.
    // v426estprofileshrink re-pin: cutting 8242.1 -> 8241.1,
    // total 9442.1 -> 9441.1 (-1.0, P03_P03__THROUGH_CUT
    // only: fresh shrink 8 sharp, EM0.50 overcut 0.05 so
    // wallOff 0.19, feed 8, depth 9 tabs 3 stepdown 0.25 =
    // 24 levels + bottom = 25 contour charges, delta
    // -(8-2*pi)*0.19*25/8 = -1.019 s; P02 shrink ~7.06e15
    // degenerate, Steiner fallback, unmoved).
    // v426exitanchor re-pin: cutting 8241.1 -> 8240.2, total
    // 9441.1 -> 9440.2 (-0.9 travel). v426stack15 combined:
    // +1.5 helical/ramp 3D pricing => cutting 8241.7, total
    // 9441.7 (== T24 pin; measured on stacked tree).
    // v426tabbedbottom re-pin: cutting 8241.7 -> 8262.2
    // (+20.5 tabbed-bottom verticals; measured fresh).
    // v426kookgougefix re-pin: +219.8 ledge-safe divider
    // chord restored. Stacked combined cutting 8482.0,
    // total 9682.0 (fresh re-measure at stack tip).
    // v426facingphantomzero re-pin: cutting 8482.0 -> 8327.0,
    // total 9682.0 -> 9527.0 (-153.2 P01 zero-depth facing
    // phantom seconds, -1.8 priced travel; measured fresh CLI
    // plan --mode full, == validation-4 T24 pin).
    // Cohort-A stack re-pin measured: cutting 8325.5 -> 8327.1.
    // Suite-debt re-pin: +19.6 (filled-entry d1880clip
    // composition on the D18.80 pocket); total 9546.7 ==
    // fresh five-job regen naive total (full-pass-final
    // bc961f5d).
    // v428sidebtoolpaths (F2c) re-pin: a FRESH classify
    // censuses the enclosure's bottom work (P01/P02/P03
    // underside slots + recesses + blind drills) and the
    // plan now flies it on side B — cutting 8346.7 ->
    // 11084.8 (+2738.1 = registration bore 17.1 + side-B
    // pockets/drills 2721.0 at mechanistic estimates),
    // changes 1200 -> 2400 (+4: registration EM4.76 and
    // the side-B tool groups). Non-rectangular bottom
    // pockets (P01 6x, P02 recess, P03 recess) are named
    // SIDE-B POCKET NOT FLOWN, never bbox-cut. The stored
    // bench job predates the census, so the validation-4
    // T24 replan pin stays 9546.7 — fresh-plan and stored-
    // replan totals diverge until the bench regen.
    // v428adaptivedefault: cutting 11084.8 -> 11124.3
    // (+39.5 pocket morph pricing incl side-B pockets).
    // v428sidebnonrect (F2e) re-pin: the non-rectangular
    // bottom pockets F2c named NOT FLOWN now fly on their
    // census outlines — cutting 11124.3 -> 16700.6
    // (+5576.3 = P01 6x hex-frame D2.20 274.2 + P03 4x
    // D8.60 716.8 + P03 recess D6.00 144.5 + P02 frame
    // ring D7.40 3717.4 at EM1.00 (inscribed width
    // 1.195 mm) + P02 recess D9.90 723.4 at EM9.53),
    // changes 2400 -> 2700 (+1 EM1.00 side-B group),
    // total 13524.3 -> 19400.6. No SIDE-B POCKET NOT
    // FLOWN flags remain on the fresh plan.
    // v428kookabussidebgouge re-pin: undercut ceilings
    // D15/D17.5/D21.2 no longer census as bottom pockets
    // (not flown), and cavity tools now respect island
    // clearance — P02 recess D9.90 EM9.53 -> EM1.00
    // (clearance 1.12 mm), P03 recess D6.00 -> EM1.59.
    // Cutting 16691.7 -> 108507.2 (+91815.5, dominated by
    // the EM1.00 cavity clearing estimate 87109.5 s; the
    // single-tool cavity price is the honest cost until
    // rest-machining splits rough/finish tools); changes
    // 2700 -> 2400 (EM9.53 side-B group gone).
    // v428em1cavityrest re-pin: island cavities split
    // bulk+rest — P02 D9.90 EM3.17 bulk 12322 + EM1.00
    // rest 2501.2 (was EM1.00 whole 87109.5, -72286.3),
    // P03 D6.00 EM9.53 bulk 139 + EM1.59 rest 813.4 (was
    // 6336.5, -5384.1), P02 D10.12 EM1.59 -> EM3.17
    // (bulk tool now in plan) 158.8 -> 110.7 (-48.1);
    // cutting 108507.2 -> 30788.7 (-77718.5 exact),
    // changes 8 -> 9 (+300), total 110907.2 -> 33488.7.
    expectClose(a.cutting_seconds, 30788.7, 1e-6);
    expectClose(a.cutting_seconds + a.change_seconds, 33488.7, 1e-6);
    // Layer order is the measured order: the ref's order with
    // the two THROUGH_CUTs swapped — both now ride EM0.50, so
    // manifest index puts P02 before P03 (the ref's P03 rode
    // EM1.00 and grouped ahead). FACING layers filtered out,
    // as in the container test.
    const expectedLayers = ref.tool_plan.plans[0].layers
      .filter((l: any) => l.operation !== "facing")
      .map((l: any) => l.layer) as string[];
    const i2 = expectedLayers.indexOf("P02_P02__THROUGH_CUT");
    const i3 = expectedLayers.indexOf("P03_P03__THROUGH_CUT");
    [expectedLayers[i2], expectedLayers[i3]] = [expectedLayers[i3]!, expectedLayers[i2]!];
    // F2c synthetic layers (registration + side-B) are
    // filtered out of the ref-order comparison; the side-A
    // order is unchanged.
    expect(
      job.tool_plan.plans[0]!.layers
        .filter(
          (l: any) =>
            l.operation !== "facing" &&
            !l.layer.includes("SIDE_B") &&
            !l.layer.startsWith("FLIP_REGISTRATION"),
        )
        .map((l: any) => l.layer),
    ).toEqual(expectedLayers);
    expect(
      job.tool_plan.plans[0]!.layers.some((l: any) => l.layer.includes("SIDE_B")),
    ).toBe(true);
    // 300_000 (v428stageskookabustimeout): measured leg
    // 85.7-90.7 s loaded-solo, 127.6 s composed — the old
    // 120_000 had no composed headroom and timed out under
    // sibling load with no assert failure. Decomposition
    // (classify+orient 88-90%, layout+plan 8-10 s) and
    // decision record in stages_kookabus_timeout.test.ts.
  }, 300_000);
});

describe("stages: classifyStep is untouched by the wiring", () => {
  test("classify() still returns the as-is job (orient does the searching)", async () => {
    const dir = jobDirFromPath(join(TMP, "container-classify-only"));
    const ctx: StageContext = { kernel, config: CONFIG, dir };
    const job = await teardown.track(classify(ctx, join(REPO, "test/container.step")));
    expect(job.parts.map((p) => p.name)).toEqual(["P01_P01", "P02_P02"]);
    expect(job.parts[0]!.orientation_search).toBeUndefined();
    expect(job.tool_plan.plans).toEqual([]);
    expect(job.layout).toEqual([]);
    expect(job.spacing).toBeNull();
    expect(job.suggested_material).toBeNull();
  }, 120_000);
});
