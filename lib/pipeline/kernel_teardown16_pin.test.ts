// pipeline/kernel_teardown16_pin.test.ts — dispose-after-
// leg-timeout masking, the other 16 createKernel suites
// (v426dispose16suites, residual of v426disposelegtimeout
// §4.1; bounds §4.2 concurrent use, §4.3 hooktimeoutcensus
// composition).
//
// Census at base 19d97c2 (2026-12-10, first-hand grep): 19
// test files under lib/ create a kernel in beforeAll and
// bare-dispose it in afterAll (kernel[Symbol.dispose]()).
// v426disposelegtimeout wired three of them (finding6,
// through_cut_overcut, stages) through kernel_teardown.ts —
// heavy legs register via track(), afterAll calls
// teardown.dispose(kernel), which disposes synchronously
// when no leg is in flight, no-ops on an unassigned kernel
// (hook-timeout guard preserved), and defers the raw dispose
// until every tracked leg settles when a timed-out leg is
// still running, so the timeout reports as itself instead of
// an unhandled OcctError between tests. That helper is not in
// this tree yet (sibling branch, stacked at merge); this
// slice adopts it per file for the remaining 16, carrying an
// identical copy of the helper so the branch is
// self-contained — identical blob, clean stack composition.
//
// Per-file heavy-leg inventory (await sites beyond kernel
// creation, base census): nurbs + kernel.test are sync-only
// (no async leg can be abandoned in flight; teardown.dispose
// still gives the unassigned guard, no track sites). b13's
// heavy leg runs inside beforeAll (tracked there: a hook
// timeout after kernel assignment is the same masking
// class). The rest track at the shared helper entry point
// where one exists (b10/b15/b4 classify, b12 classifyRing,
// classify classifyFixture, corner-angles layerEst, f13
// classifyCircles, tiebreak classifyPart — one site covers
// every leg through it), at the stages-body helper plus
// direct legs in b8, at each direct leg in b14 (3) and
// orient (9: analyzeOrientation, 3 searchOrientations
// sites, 5 classifyStep; the search oracle's inner
// classifyStep rides the tracked search leg), and at the
// single classifyStep in profile_helical_outer_factor /
// profile_helical_unequal. 27 track sites total.
//
// Composition: hooktimeoutcensus edits 15 of these 16 files
// (guarded dispose + hook/leg timeout raises;
// profile_helical_unequal is helicalhooktimeout's) — at
// stack time keep teardown.dispose(kernel), take the raises,
// and its census pin's dispose assertion accepts the tracked
// form. Concurrent-leg interleaving on one kernel is
// unchanged (disposelegtimeout §4.2): deferred dispose
// removes the deletion, not the interleaving. No timeouts
// changed here, no assertion values touched, test-infra
// only — five-job re-plan not owed.
//
// v427stalepinbatch re-pin (v4 1df2a315): census gains
// lib/pipeline/bullnose_island_base.test.ts (bullnose
// 1df2a315; tracked teardown, 1 track site at the shared
// classify helper covering its 4 tests).
//
// v427kernelcensus re-pin (Dec 23 full-pass RED fix D):
// census gains lib/pipeline/bullnose_post_redundant.test.ts
// (v427bullnosepostredundant eb68f0fc; already tracked
// teardown, 1 track site at the shared classifyBullnose
// helper covering its 3 tests — classified here, not
// SIBLING_THREE, so the dispose/track assertions cover it).
//
// v428kernelcensus2 adjudication measurement (base de096a58,
// Dec 24, 2026): census RED, +13 unclassified, not +12 —
// the residual was named at v428basepinadjudicate (2bce2aee)
// and v428plugnest (de096a58, this base) added the 13th
// (inlay_plugnest) after it. 48 kernel-creating suites
// found, 35 classified (32 tracked + sibling 3), 0 missing.
// The 13 split into two classes, neither a bare afterAll
// dispose of a shared kernel:
// (a) Already tracked teardown, merely unclassified (6):
// flip_probe (2 track sites, direct cmdPlan legs),
// side_b_nonrect / side_b_sim_verify / side_b_toolpaths
// (1 each at the shared plan helper's cmdPlan; suite kernel
// itself only builds STEP fixtures in beforeAll, the
// flip_registration form already classified),
// vcarve_detect / vcarve_inlay (1 each at the shared
// classify helper's classifyStep(kernel, ...), the heavy
// leg that actually uses the suite kernel). All 6:
// teardown.dispose(kernel) in afterAll, no bare/guarded
// dispose. Adjudication: classify into the tracked bucket
// at their measured track-site minima.
// (b) Local-finally kernel (8): inlay_multipart,
// inlay_multisheet (VCf, classified at round-28 landing
// stack composition — same sync try/finally form),
// inlay_plugnest, finish_boundary_raster,
// finish_constant_scallop, nesting_default,
// nesting_motion, true_shape_nesting. Each creates a
// local `const kernel` inside beforeAll (120_000/180_000
// hook), uses it only synchronously (import/translate/
// compound/export STEP fixture building — no await between
// createKernel and dispose, verified per file below), and
// disposes it in the same try/finally. No leg ever holds
// this kernel and afterAll never disposes it, so the
// leg-timeout masking class cannot occur: a timeout cannot
// abandon a synchronous block mid-flight, and the finally
// runs before the hook yields. Forcing these through
// tracked teardown would misclassify them (track would
// guard nothing); adjudication: a third LOCAL_FINALLY
// bucket whose leg pins the safe form (local const, single
// dispose in finally, no await in between, no module-scope
// kernel) so a future await/shared-kernel edit goes RED
// and must reclassify. M1 encoded that evidence leg with
// the census still RED (+13); M2 wires both classes into
// the census expected set (38 tracked + sibling 3 + 8
// local-finally = 49).
//
// v428kernelcensus3 measurement (base ce21364b, Dec 28
// full-pass I1): census RED 3 pass/1 fail, +25
// unclassified, not the brief's +7 — the 7 named at the
// Dec 28 full pass (biscuit_slot, bridle_corner,
// dado_groove, mortise_edge, rabbet_corner, rabbet_edge,
// tenon_edge) plus 18 kernel suites landed since that
// pass (cam_lock, common_line, flowline, fold_vgroove,
// helical_bore, hinge_cup, kerf_bend, lead_in_out,
// orring_groove, peck_drill, pencil_trace, pocket_screw,
// ramp_entry, shelf_pin, spiral_finish, trochoidal_slot,
// vent_slot, waterline). 144 kernel-creating suites
// found, 119 classified (108 tracked + sibling 3 + 8
// local-finally), 0 missing. Per-suite teardown
// discipline verified first-hand (no blanket-add): 24 of
// the 25 already carry tracked teardown from birth —
// kernel_teardown import, teardown.dispose(kernel) in
// afterAll, no bare/guarded dispose, exactly 1
// teardown.track site at the shared classify helper's
// classifyStep(kernel, ...) heavy leg. The exception is
// common_line: teardown.dispose(kernel) in afterAll but
// 0 track sites — its suite kernel only builds STEP
// fixtures synchronously in beforeAll and the heavy leg
// is the shared runJob helper's cmdPlan (the side_b_*
// form, which tracks that leg). That discipline is
// genuinely missing, not a classification choice: M2
// wires teardown.track around runJob's cmdPlan, then
// classifies all 25 into TRACKED at min 1 (133 tracked +
// sibling 3 + 8 local-finally = 144). No suite is
// SIBLING_THREE or LOCAL_FINALLY form. Census leg stays
// RED +25 in M1 as the failing leg for M2.
//
//
// v431stalepinsweep census adjudication (Dec 30 full-pass
// K1, base 1b286d3a): census RED +23 unclassified, all from
// v430heavysuitej1 chunking waterline/kerf_bend/
// inlay_multisheet per leg (originals stay classified).
// Per-file teardown verified first-hand, no blanket-add:
// the 11 kerf_bend_* + 6 waterline_* chunks carry tracked
// teardown from birth (kernel_teardown import,
// teardown.dispose(kernel) in afterAll, exactly 1
// teardown.track site at the shared classify helper, no
// bare/guarded dispose) — classified TRACKED at min 1.
// The 6 inlay_multisheet_* chunks keep the parent suite's
// local-finally form (local const kernel, sync try/finally,
// single dispose, no await in between) — classified
// LOCAL_FINALLY. All 23 chunks carry the J1 H3 GC
// afterEach (Bun.gc(true)); the leg below pins that too.
//
// Run: bun test lib/pipeline/kernel_teardown16_pin.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../", import.meta.url).pathname;

// Tracked-teardown suites (the original 16 this slice wired,
// grown by later census adjudications incl. v428kernelcensus2
// class (a) below), with the minimum tracked-leg sites each
// must carry (0 = sync-only, dispose-only adoption, named in
// the header).
const TRACKED: Record<string, number> = {
  "lib/geometry/nurbs.test.ts": 0,
  "lib/kernel/kernel.test.ts": 0,
  "lib/pipeline/b10_profile_outline.test.ts": 1,
  "lib/pipeline/b12_ring_groove.test.ts": 1,
  "lib/pipeline/b13_slingshot_roundover.test.ts": 1,
  "lib/pipeline/b14_absurd_suggestion.test.ts": 3,
  "lib/pipeline/b15_ambiguous_choice.test.ts": 1,
  "lib/pipeline/b4_normalize_z.test.ts": 2,
  "lib/pipeline/b8_partial_material.test.ts": 3,
  "lib/pipeline/classify.test.ts": 1,
  "lib/pipeline/corner-angles.test.ts": 1,
  "lib/pipeline/f13_circles.test.ts": 1,
  "lib/pipeline/orient.test.ts": 9,
  "lib/pipeline/profile_helical_outer_factor.test.ts": 1,
  "lib/pipeline/profile_helical_unequal.test.ts": 1,
  "lib/pipeline/profile_tiebreak.test.ts": 1,
  // Cohort D stack: throughcutringbbox suite wired at merge.
  "lib/pipeline/through_cut_ring_bbox.test.ts": 1,
  // Post-B: offsetfailedwire suite wired at cohort D stack.
  "lib/pipeline/profile_offset_failed_wire.test.ts": 1,
  // Post-C: ringbboxemit suite wired at cohort D stack.
  "lib/pipeline/ring_bbox_emit.test.ts": 1,
  // Suite-debt chunk10: post-census kernel suites. Four
  // already tracked; loop_shrink/pocket_ring_width/
  // through_cut_layer_bbox/kernel_alloc_lean wired here
  // (guarded/bare dispose -> tracked teardown).
  "lib/pipeline/finish_sculpted_precision.test.ts": 1,
  "lib/pipeline/kernel_alloc_lean.test.ts": 2,
  "lib/pipeline/layer_z_precision.test.ts": 1,
  "lib/pipeline/loop_shrink_record.test.ts": 1,
  "lib/pipeline/pocket_bbox_shrink_precision.test.ts": 1,
  "lib/pipeline/pocket_descriptor_precision.test.ts": 1,
  "lib/pipeline/pocket_ring_width.test.ts": 1,
  "lib/pipeline/through_cut_layer_bbox.test.ts": 1,
  // Bullnose island-base suite (1df2a315): 1 track site at
  // the shared classify helper covers all 4 tests.
  "lib/pipeline/bullnose_island_base.test.ts": 1,
  // Bullnose post-redundant suite (eb68f0fc): 1 track site
  // at the shared classifyBullnose helper covers all 3 tests.
  "lib/pipeline/bullnose_post_redundant.test.ts": 1,
  // V5.2 brepjs e2e suite (v428brepverify): tracked teardown
  // from birth; track sites at runProgram + the stage chain.
  "lib/design/run_program_e2e.test.ts": 1,
  // Bottom-census suite (v428bottomcensus, in base f5bf67f0
  // unclassified — census red on base): already tracked
  // teardown, 1 track site at the shared classify helper.
  "lib/pipeline/bottom_census.test.ts": 1,
  // Flip-registration e2e suite (v428flipreg): tracked teardown
  // from birth; track sites at the cmdPlan legs.
  "lib/app/flip_registration.test.ts": 1,
  // v428kernelcensus2 class (a): already tracked teardown from
  // birth, merely unclassified until this adjudication (header
  // measurement). flip_probe tracks both direct cmdPlan legs;
  // side_b_* track at the shared plan helper's cmdPlan (suite
  // kernel only builds STEP fixtures in beforeAll, the
  // flip_registration form); vcarve_* track at the shared
  // classify helper's classifyStep(kernel, ...) heavy leg.
  "lib/app/flip_probe.test.ts": 2,
  "lib/app/side_b_nonrect.test.ts": 1,
  "lib/app/side_b_sim_verify.test.ts": 1,
  "lib/app/side_b_toolpaths.test.ts": 1,
  "lib/pipeline/vcarve_detect.test.ts": 1,
  "lib/pipeline/vcarve_inlay.test.ts": 1,
  // v428fullpassh2pins census adjudication (Dec 27 full
  // pass +58, +70 on base 5d056f2a with 12 post-full-pass
  // suites): 69 already tracked teardown from birth,
  // merely unclassified (classify_prepass 5 track sites,
  // roundover_fly 2, the rest 1 at their shared classify/
  // plan helper); legacy_nesting alone carried the bare
  // guarded dispose and is wired to tracked teardown by
  // this slice (legacy helper + 2 direct runMultiPart
  // legs tracked, min 3).
  "lib/app/em1_cavity_rest.test.ts": 1,
  "lib/app/kookabus_checka.test.ts": 1,
  "lib/app/kookabus_sideb_gouge.test.ts": 1,
  "lib/app/sheet_side_b_sim_verify.test.ts": 1,
  "lib/app/sheet_sim_verify.test.ts": 1,
  "lib/pipeline/arc_engraving.test.ts": 1,
  "lib/pipeline/astragal_edge.test.ts": 1,
  "lib/pipeline/astragal_miter_corner.test.ts": 1,
  "lib/pipeline/bead_edge.test.ts": 1,
  "lib/pipeline/bead_miter_corner.test.ts": 1,
  "lib/pipeline/bottom_countersink.test.ts": 1,
  "lib/pipeline/bottom_edge_side_b.test.ts": 1,
  "lib/pipeline/bottom_engraving.test.ts": 1,
  "lib/pipeline/bottom_internal_roundover.test.ts": 1,
  "lib/pipeline/bottom_partial_chamfer.test.ts": 1,
  "lib/pipeline/bottom_partial_internal_roundover.test.ts": 1,
  "lib/pipeline/bottom_pocket_counterbore_thread_milling.test.ts": 1,
  "lib/pipeline/bottom_pocket_rim_partial_arc.test.ts": 1,
  "lib/pipeline/bottom_pocket_thread_milling.test.ts": 1,
  "lib/pipeline/bottom_thread_milling.test.ts": 1,
  "lib/pipeline/bridle_edge.test.ts": 1,
  "lib/pipeline/cavetto_edge.test.ts": 1,
  "lib/pipeline/cavetto_miter_corner.test.ts": 1,
  "lib/pipeline/chamfer_detect.test.ts": 1,
  "lib/pipeline/chamfer_side_b.test.ts": 1,
  "lib/pipeline/circular_chamfer.test.ts": 1,
  "lib/pipeline/classify_prepass.test.ts": 5,
  "lib/pipeline/counterbore_thread_milling.test.ts": 1,
  "lib/pipeline/countersink_fly.test.ts": 1,
  "lib/pipeline/cove_edge.test.ts": 1,
  "lib/pipeline/cove_miter_corner.test.ts": 1,
  "lib/pipeline/dogbone_relief.test.ts": 1,
  "lib/pipeline/dovetail_groove.test.ts": 1,
  "lib/pipeline/engraving.test.ts": 1,
  "lib/pipeline/fingerjoint_corner.test.ts": 1,
  "lib/pipeline/fingerjoint_edge.test.ts": 1,
  "lib/pipeline/fluting_groove.test.ts": 1,
  "lib/pipeline/grain_orient.test.ts": 1,
  "lib/pipeline/halflap_corner.test.ts": 1,
  "lib/pipeline/halflap_edge.test.ts": 1,
  "lib/pipeline/island_base_fillet.test.ts": 1,
  "lib/pipeline/keyhole_slot.test.ts": 1,
  "lib/pipeline/legacy_nesting.test.ts": 3,
  "lib/pipeline/ogee_edge.test.ts": 1,
  "lib/pipeline/ogee_miter_corner.test.ts": 1,
  "lib/pipeline/orient_pin_drift.test.ts": 1,
  "lib/pipeline/ovolo_edge.test.ts": 1,
  "lib/pipeline/ovolo_miter_corner.test.ts": 1,
  "lib/pipeline/partial_arc_chamfer.test.ts": 1,
  "lib/pipeline/partial_face_wire_anchor.test.ts": 1,
  "lib/pipeline/partial_floor_island.test.ts": 1,
  "lib/pipeline/partial_internal_roundover.test.ts": 1,
  "lib/pipeline/pocket_floor_dovetail.test.ts": 1,
  "lib/pipeline/pocket_floor_fillet.test.ts": 1,
  "lib/pipeline/pocket_floor_fluting.test.ts": 1,
  "lib/pipeline/pocket_floor_keyhole.test.ts": 1,
  "lib/pipeline/pocket_floor_thread_milling.test.ts": 1,
  "lib/pipeline/pocket_floor_tslot.test.ts": 1,
  "lib/pipeline/pocket_hole_roundover.test.ts": 1,
  "lib/pipeline/pocket_rim_partial_arc.test.ts": 1,
  "lib/pipeline/radius_bit_route.test.ts": 1,
  "lib/pipeline/roundover_fly.test.ts": 2,
  "lib/pipeline/scotia_edge.test.ts": 1,
  "lib/pipeline/scotia_miter_corner.test.ts": 1,
  "lib/pipeline/thread_milling.test.ts": 1,
  "lib/pipeline/thumbnail_edge.test.ts": 1,
  "lib/pipeline/thumbnail_miter_corner.test.ts": 1,
  "lib/pipeline/tonguegroove_corner.test.ts": 1,
  "lib/pipeline/tonguegroove_edge.test.ts": 1,
  "lib/pipeline/tslot_groove.test.ts": 1,
  // v428kernelcensus3 (Dec 28 full-pass I1, base
  // ce21364b): the brief's 7 (biscuit_slot, bridle_corner,
  // dado_groove, mortise_edge, rabbet_corner, rabbet_edge,
  // tenon_edge) + 18 landed since that pass, all verified
  // tracked teardown per the header measurement — 24 from
  // birth at the shared classify helper's
  // classifyStep(kernel, ...), common_line wired by this
  // slice at its shared runJob helper's cmdPlan.
  "lib/pipeline/biscuit_slot.test.ts": 1,
  "lib/pipeline/bridle_corner.test.ts": 1,
  "lib/pipeline/cam_lock.test.ts": 1,
  "lib/pipeline/common_line.test.ts": 1,
  "lib/pipeline/dado_groove.test.ts": 1,
  "lib/pipeline/flowline.test.ts": 1,
  "lib/pipeline/fold_vgroove.test.ts": 1,
  "lib/pipeline/helical_bore.test.ts": 1,
  "lib/pipeline/hinge_cup.test.ts": 1,
  "lib/pipeline/kerf_bend.test.ts": 1,
  "lib/pipeline/lead_in_out.test.ts": 1,
  "lib/pipeline/onion_skin.test.ts": 1,
  "lib/pipeline/spot_drill.test.ts": 1,
  "lib/pipeline/mortise_edge.test.ts": 1,
  "lib/pipeline/orring_groove.test.ts": 1,
  "lib/pipeline/peck_drill.test.ts": 1,
  "lib/pipeline/pencil_trace.test.ts": 1,
  "lib/pipeline/pocket_screw.test.ts": 1,
  "lib/pipeline/rabbet_corner.test.ts": 1,
  "lib/pipeline/rabbet_edge.test.ts": 1,
  "lib/pipeline/ramp_entry.test.ts": 1,
  "lib/pipeline/shelf_pin.test.ts": 1,
  "lib/pipeline/spiral_finish.test.ts": 1,
  "lib/pipeline/flatland_finish.test.ts": 1,
  "lib/pipeline/tenon_edge.test.ts": 1,
  "lib/pipeline/trochoidal_slot.test.ts": 1,
  "lib/pipeline/vent_slot.test.ts": 1,
  "lib/pipeline/waterline.test.ts": 1,
  // v428reamerfinish: reamer_finish tracked teardown
  // from birth at the shared classify helper's
  // classifyStep(kernel, ...). (spot_drill classified
  // above by v428onionskin composition.)
  "lib/pipeline/reamer_finish.test.ts": 1,
  // v428rigidtapping: rigid_tapping tracked teardown
  // from birth at the shared classify helper's
  // classifyStep(kernel, ...).
  "lib/pipeline/rigid_tapping.test.ts": 1,
  // v428plungeroughing: plunge_roughing tracked
  // teardown from birth at the shared classify
  // helper's classifyStep(kernel, ...).
  "lib/pipeline/plunge_roughing.test.ts": 1,
  // v431stalepinsweep (J1 chunks, header measurement):
  // kerf_bend_* + waterline_* tracked teardown from birth,
  // 1 track site each at the shared classify helper.
  "lib/pipeline/kerf_bend_controls.test.ts": 1,
  "lib/pipeline/kerf_bend_crib.test.ts": 1,
  "lib/pipeline/kerf_bend_e2e_bottom.test.ts": 1,
  "lib/pipeline/kerf_bend_e2e_top.test.ts": 1,
  "lib/pipeline/kerf_bend_hostile_a.test.ts": 1,
  "lib/pipeline/kerf_bend_hostile_b.test.ts": 1,
  "lib/pipeline/kerf_bend_hostile_c.test.ts": 1,
  "lib/pipeline/kerf_bend_hostile_classify_a.test.ts": 1,
  "lib/pipeline/kerf_bend_hostile_classify_b.test.ts": 1,
  "lib/pipeline/kerf_bend_hostile_classify_c.test.ts": 1,
  "lib/pipeline/kerf_bend_hostile_d.test.ts": 1,
  "lib/pipeline/waterline_e2e_bottom.test.ts": 1,
  "lib/pipeline/waterline_e2e_top.test.ts": 1,
  "lib/pipeline/waterline_hostile_a.test.ts": 1,
  "lib/pipeline/waterline_hostile_b.test.ts": 1,
  "lib/pipeline/waterline_hostile_c.test.ts": 1,
  "lib/pipeline/waterline_hostile_d.test.ts": 1,
};

// Local-finally kernels (v428kernelcensus2 class (b) in the
// header): local const kernel in beforeAll, synchronous use
// only, disposed in the same try/finally; no leg holds it,
// afterAll never disposes it. Not tracked teardown — the
// leg below pins the safe form instead.
const LOCAL_FINALLY = [
  "lib/app/inlay_multipart.test.ts",
  "lib/app/inlay_multisheet.test.ts",
  // v431stalepinsweep: J1 inlay_multisheet chunks keep the
  // parent suite's local-finally form (header measurement).
  "lib/app/inlay_multisheet_female_gcode.test.ts",
  "lib/app/inlay_multisheet_female_sim.test.ts",
  "lib/app/inlay_multisheet_flip.test.ts",
  "lib/app/inlay_multisheet_flip_sim.test.ts",
  "lib/app/inlay_multisheet_plug.test.ts",
  "lib/app/inlay_multisheet_seam.test.ts",
  "lib/app/inlay_plugnest.test.ts",
  "lib/pipeline/finish_boundary_raster.test.ts",
  "lib/pipeline/finish_constant_scallop.test.ts",
  "lib/pipeline/nesting_default.test.ts",
  "lib/pipeline/nesting_motion.test.ts",
  "lib/pipeline/true_shape_nesting.test.ts",
];

// Wired by v426disposelegtimeout (its own pin covers them).
const SIBLING_THREE = [
  "lib/pipeline/finding6_startmm.test.ts",
  "lib/pipeline/stages.test.ts",
  "lib/pipeline/through_cut_overcut.test.ts",
];

describe("dispose-after-leg-timeout: kernel suites classified tracked / sibling / local-finally", () => {
  test("census is complete: every kernel-creating suite is tracked, sibling 3, or local-finally", () => {
    const found = (readdirSync(join(REPO, "lib"), { recursive: true }) as string[])
      .filter((p) => p.endsWith(".test.ts") && !p.includes("kernel_teardown"))
      .map((p) => `lib/${p.split("\\").join("/")}`)
      .filter((rel) =>
        readFileSync(join(REPO, rel), "utf8").includes("await createKernel()"),
      )
      .sort();
    const expected = [
      ...Object.keys(TRACKED),
      ...SIBLING_THREE,
      ...LOCAL_FINALLY,
    ].sort();
    expect(found).toEqual(expected);
  });

  test("all tracked suites dispose via kernel_teardown, never bare or merely guarded", () => {
    for (const rel of Object.keys(TRACKED)) {
      const src = readFileSync(join(REPO, rel), "utf8");
      // Boolean asserts: a string assert dumps the whole
      // source file into the failure log.
      expect(src.includes("kernel_teardown")).toBe(true);
      expect(src.includes("teardown.dispose(kernel)")).toBe(true);
      expect(src.includes("kernel[Symbol.dispose]()")).toBe(false);
      expect(src.includes("kernel?.[Symbol.dispose]()")).toBe(false);
    }
  });

  test("heavy legs in tracked suites are tracked (sync-only suites named at 0)", () => {
    for (const [rel, min] of Object.entries(TRACKED)) {
      const src = readFileSync(join(REPO, rel), "utf8");
      const sites = src.split("teardown.track(").length - 1;
      expect(sites >= min).toBe(true);
    }
  });

  test("local-finally suites keep the sync try/finally form (no leg can hold the kernel)", () => {
    for (const rel of LOCAL_FINALLY) {
      const src = readFileSync(join(REPO, rel), "utf8");
      const create = "const kernel = await createKernel();";
      // Exactly one kernel, local to the hook — never a
      // module-scope shared kernel an afterAll could delete
      // under an abandoned leg.
      expect(src.split(create).length - 1).toBe(1);
      expect(src.includes("let kernel")).toBe(false);
      expect(src.includes("teardown.dispose(kernel)")).toBe(false);
      // Single dispose, in the finally of the try that
      // immediately follows creation.
      expect(src.split("kernel[Symbol.dispose]()").length - 1).toBe(1);
      const seg = src.slice(
        src.indexOf(create) + create.length,
        src.indexOf("kernel[Symbol.dispose]()"),
      );
      expect(seg.includes("try {")).toBe(true);
      expect(seg.includes("} finally {")).toBe(true);
      // Synchronous use only between create and dispose: a
      // leg/hook timeout cannot abandon a sync block, so the
      // finally always runs before any yield. An await here
      // reopens the masking class and must reclassify into
      // tracked teardown.
      expect(seg.includes("await")).toBe(false);
    }
  });

  test("J1 chunk suites keep the H3 GC afterEach", () => {
    // v431stalepinsweep: the 23 v430heavysuitej1 chunks
    // (6 inlay_multisheet_* local-finally above, 11
    // kerf_bend_* + 6 waterline_* tracked above) each carry
    // the H3 GC afterEach that keeps chunk peak memory
    // bounded; dropping it reopens the heavy-suite OOM
    // shape J1 chunked against.
    const chunks = [
      ...LOCAL_FINALLY.filter((r) =>
        r.includes("inlay_multisheet_")),
      ...Object.keys(TRACKED).filter((r) =>
        r.includes("kerf_bend_") || r.includes("waterline_")),
    ];
    expect(chunks.length).toBe(23);
    for (const rel of chunks) {
      const src = readFileSync(join(REPO, rel), "utf8");
      expect(
        src.includes("afterEach(() => { Bun.gc(true); });"),
      ).toBe(true);
    }
  });
});
