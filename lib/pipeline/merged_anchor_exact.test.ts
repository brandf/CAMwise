// V4.26 mergedanchorexact (facinganchor3dp /
// descriptorbbox3dp / profilepocketislandanchor3dp
// residual): mergeLayerEstimate folds area/bbox/min_width
// unrounded and concatenates the per-loop anchor surfaces
// (profile_anchors, loops, loop_rings, facing_outlines_mm,
// edge_ys_mm), but the scalar anchor fields have no merge
// case, so they keep the FIRST side's values: start_mm /
// outward_mm / offset_mm, facing_start/outward/offset_mm,
// entry_mm / exit_mm, islands, child_outers, winding_ccw.
//
// Census (Dec 18, 2026, base 76eeebb0; battery log §0):
// - Production producers: PROFILE_THRU and FACING are added
//   once per part (single wire, never merged); pocket ests
//   carry no scalar anchor at merge time (islands/start/
//   winding/child accumulate post-hoc in classify, start
//   and winding drop-if-differ); through-cut ests carry no
//   start_mm (loops[] concat). Stored five bench jobs carry
//   no anchors at all. So no fresh production layer prices
//   a merged scalar anchor today — the reachable shapes are
//   stored/hand/future-producer merged records, and the
//   consumers below price them wrong by the full contour
//   spacing, unbounded:
// - Merged PROFILE: entryExit prices entry AND exit from
//   the first contour's start/outward. Entry is right (the
//   first contour flies first); exit is the first contour's
//   start, not the last contour's — exit error = anchor
//   spacing (110/150/210/400 mm at second-contour offsets
//   10/50/110/300 in the census form, 2.2-8.0 s of sequence
//   travel at 50 mm/s). profile_anchors already carries
//   every contour's anchor (merge concatenates, layout
//   translates, cappedLeadInMm already gates on count +
//   first-anchor agreement) — the exit just never read it.
// - Merged entry_mm/exit_mm (vcarve fixture producer): both
//   keep the first side; entry is right, exit should fold
//   to the incoming (last) side's exit.
// - Direct merge of island-pocket ests: island_count sums
//   but islands/child_outers keep the first side (length
//   mismatch refuses estPocketIsland to the MRR) and
//   winding_ccw keeps the first side even when the sides
//   disagree (classify's post-hoc rule drops it). The fold
//   should mirror the post-hoc accumulation: concat
//   islands/child_outers, winding copy-if-absent /
//   drop-if-differ. Production pocket merges are untouched
//   (incoming ests carry none of the three keys).
// - Through-cut loops[] one-sided: a first wire without a
//   start record (loopStartMm null) merging an anchored
//   second wire copies the second wire's loops as if
//   complete; entryExit prices it as entry+exit (entry
//   error = wire spacing) while estProfile already
//   count-gates loops against loop_count. entryExit gets
//   the same explicit-count gate (absent loop_count = old
//   record, price stands).
// - Immaterial / already correct (pinned below): merged
//   facing with outlines prices entry/exit from the
//   concatenated outlines, anchor ignored (anchorless-first
//   included, facingcentroidanchor); merged facing without
//   outlines entry is the first contour's anchor and exit
//   the union-bbox chord; merged pocket entry/exit read
//   loop_rings[0]/[last]; facing_* first-side on a merged
//   profile feeds fixFacingLayers an appended facing whose
//   outlines price entry/exit exact; anchorless-first
//   profile/facing without outlines keep the centroid (a
//   copied second-side anchor would price a phantom entry
//   and arm cappedLeadInMm's single-contour cap on the
//   wrong contour — not copied, deliberate).
// Fix (M2): entryExit profile exit from the last
// profile_anchor when the multi-contour record is proven
// (count == loop_count >= 2, first anchor agrees with
// start/outward, last anchor plausible); through loops
// explicit-count gate; merge folds exit_mm to the last
// side, concatenates islands/child_outers, winding
// drop-if-differ. Single-contour and old records price
// exactly as before.
//
// Run: bun test lib/pipeline/merged_anchor_exact.test.ts
import { describe, test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  entryExit,
  fixFacingLayers,
  makeEndmill,
  toolplanSettings,
  type AssignedEntry,
  type PlanInputLayer,
} from "./toolplan.ts";
import { mergeLayerEstimate } from "./classify.ts";
import { layout } from "./stages.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const SETTINGS = toolplanSettings(CFG);
const U = -Math.SQRT1_2;
const V = Math.SQRT1_2;

function entry(op: string, est: Record<string, unknown>, dia = 6.35): AssignedEntry {
  return {
    layer: "L",
    operation: op as AssignedEntry["operation"],
    tool: makeEndmill(dia, SETTINGS),
    tool_id: `EM${dia}`,
    kind: "endmill",
    note: "",
    seconds: 100,
    allowance_mm: 0,
    overcut_mm_per_side: 0,
    depends_on_entry: null,
    _L: {
      layer: "L",
      operation: op as PlanInputLayer["operation"],
      start_depth: 0,
      cut_depth: 1,
      est: est as PlanInputLayer["est"],
    },
  };
}

const line = (x1: number, y1: number, x2: number, y2: number) => [0, x1, y1, x2, y2];
const rect = (x0: number, y0: number, x1: number, y1: number) => [
  line(x0, y0, x1, y0),
  line(x1, y0, x1, y1),
  line(x1, y1, x0, y1),
  line(x0, y1, x0, y0),
];

function profileSide(x: number): Record<string, unknown> {
  return {
    area_mm2: 6000,
    perimeter_mm: 320,
    bbox_mm: [x, 0, x + 100, 60],
    loop_count: 1,
    start_mm: [x, 60],
    outward_mm: [U, V],
    profile_anchors: [[x, 60, U, V]],
    outline_segs: [[["L", x, 0, x + 100, 0]]],
  };
}

describe("merged anchors: first-side scalar, per-loop surfaces (V4.26 mergedanchorexact)", () => {
  test("merged profile exit is the LAST contour's anchor, entry the first", () => {
    const e0 = profileSide(0);
    mergeLayerEstimate(e0 as never, profileSide(110) as never);
    e0.loop_count = 2; // addLayer bumps per profile wire
    const ee = entryExit(entry("profile", e0))!;
    // Entry: first contour lead-in start (exit1 + ramp*u).
    expect(ee.entry[0]).toBeCloseTo(0 + (3.175 + 12.7) * U, 9);
    expect(ee.entry[1]).toBeCloseTo(60 + (3.175 + 12.7) * V, 9);
    // Exit: last contour's contour start, not the first's.
    expect(ee.exit[0]).toBeCloseTo(110 + 3.175 * U, 9);
    expect(ee.exit[1]).toBeCloseTo(60 + 3.175 * V, 9);
  });

  test("three-way merge: exit folds to the third contour (cross-shift)", () => {
    const e0 = profileSide(0);
    mergeLayerEstimate(e0 as never, profileSide(110) as never);
    mergeLayerEstimate(e0 as never, profileSide(300) as never);
    e0.loop_count = 3;
    const ee = entryExit(entry("profile", e0))!;
    expect(ee.exit[0]).toBeCloseTo(300 + 3.175 * U, 9);
    expect(ee.entry[0]).toBeCloseTo((3.175 + 12.7) * U, 9);
  });

  test("layout-shifted merged profile: exit shifts with the anchors", () => {
    const e0 = profileSide(0);
    mergeLayerEstimate(e0 as never, profileSide(110) as never);
    e0.loop_count = 2;
    const config = {
      clamp_margin_mm: 15,
      material: null,
      cut_direction: null,
      web_min_mm: 5,
      pin_clearance_mm: 3,
      pin_diameter_mm: 6,
      toolplan: CFG,
    } as never;
    const job = {
      flags: [],
      parts: [
        {
          name: "P01",
          footprint_mm: [210, 60],
          z_top: 10,
          stock: { x_min: 0, y_min: 0, x_max: 210, y_max: 60, z_min: 0, z_max: 10 },
          holes: [],
        },
      ],
      layers: [
        {
          layer: "P01__PROFILE_THRU",
          part: "P01",
          operation: "profile",
          start_depth: 0,
          cut_depth: 10,
          segment_count: 8,
          est: e0,
        },
      ],
    } as never;
    const dir = jobDirFromPath(mkdtempSync(join(tmpdir(), "merged-anchor-")));
    const out = layout({ config, dir, kernel: null } as never, job, {});
    const est = out.layers[0]!.est as Record<string, unknown>;
    const dx = out.parts[0]!.stock.x_min;
    const dy = out.parts[0]!.stock.y_min;
    const ee = entryExit(entry("profile", est))!;
    expect(ee.exit[0]).toBeCloseTo(110 + dx + 3.175 * U, 9);
    expect(ee.exit[1]).toBeCloseTo(60 + dy + 3.175 * V, 9);
    expect(ee.entry[0]).toBeCloseTo(dx + (3.175 + 12.7) * U, 9);
  });

  test("pins: single / incomplete / hostile profile anchors keep first-side exit", () => {
    const single = entryExit(entry("profile", profileSide(0)))!;
    expect(single.exit[0]).toBeCloseTo(3.175 * U, 9);
    // Count mismatch: anchors do not prove the contour set.
    const mismatch = { ...profileSide(0), loop_count: 3, profile_anchors: [[0, 60, U, V], [110, 60, U, V]] };
    expect(entryExit(entry("profile", mismatch))!.exit[0]).toBeCloseTo(3.175 * U, 9);
    // First anchor disagrees with start/outward.
    const disagree = { ...profileSide(0), loop_count: 2, profile_anchors: [[5, 60, U, V], [110, 60, U, V]] };
    expect(entryExit(entry("profile", disagree))!.exit[0]).toBeCloseTo(3.175 * U, 9);
    // Hostile last anchor: NaN / huge / zero direction.
    for (const bad of [[NaN, 60, U, V], [1e9, 60, U, V], [110, 60, 0, 0], [110, 60, NaN, V], "x", null]) {
      const est = { ...profileSide(0), loop_count: 2, profile_anchors: [[0, 60, U, V], bad] };
      const ee = entryExit(entry("profile", est))!;
      expect(ee.exit[0]).toBeCloseTo(3.175 * U, 9);
      expect(Number.isFinite(ee.exit[1])).toBe(true);
    }
    // No loop_count (old record): anchors alone do not prove.
    const old = { ...profileSide(0), profile_anchors: [[0, 60, U, V], [110, 60, U, V]] };
    delete (old as Record<string, unknown>).loop_count;
    expect(entryExit(entry("profile", old))!.exit[0]).toBeCloseTo(3.175 * U, 9);
  });

  test("merge folds exit_mm to the last side, entry_mm stays first", () => {
    const e0: Record<string, unknown> = { bbox_mm: [0, 0, 100, 60], entry_mm: [0, 0], exit_mm: [100, 60] };
    mergeLayerEstimate(e0 as never, { bbox_mm: [110, 0, 160, 60], entry_mm: [110, 0], exit_mm: [160, 60] } as never);
    expect(e0.entry_mm).toEqual([0, 0]);
    expect(e0.exit_mm).toEqual([160, 60]);
    expect(entryExit(entry("vcarve", e0))).toEqual({ entry: [0, 0], exit: [160, 60] });
    // Hostile incoming exit deletes exit_mm
    // (v426windingtombstone supersedes keep-first: the
    // first pair priced as the merged exit).
    const h: Record<string, unknown> = { bbox_mm: [0, 0, 100, 60], entry_mm: [0, 0], exit_mm: [100, 60] };
    mergeLayerEstimate(h as never, { bbox_mm: [110, 0, 160, 60], entry_mm: [110, 0], exit_mm: [NaN, 60] } as never);
    expect(h.exit_mm).toBeUndefined();
    // Anchorless first side: the second side's pair is not
    // copied as if it were the merged entry.
    const a: Record<string, unknown> = { bbox_mm: [0, 0, 100, 60] };
    mergeLayerEstimate(a as never, { bbox_mm: [110, 0, 160, 60], entry_mm: [110, 0], exit_mm: [160, 60] } as never);
    expect(a.entry_mm).toBeUndefined();
    expect(a.exit_mm).toBeUndefined();
  });

  test("merge concatenates islands/child_outers, winding drop-if-differ", () => {
    const isl = (x: number) => ({
      perim_mm: 40,
      bbox_mm: [x, 20, x + 20, 40],
      start_mm: [x + 20, 30],
      outward_mm: [1, 0],
    });
    const child = (x: number) => ({
      bbox_mm: [x, 25, x + 10, 35],
      perimeter_mm: 40,
      shrink: 8,
      start_mm: [x, 25],
    });
    const e0: Record<string, unknown> = {
      area_mm2: 6000, perimeter_mm: 320, bbox_mm: [0, 0, 100, 60],
      island_count: 1, islands: [isl(40)], child_outers: [child(45)],
      start_mm: [0, 0], winding_ccw: true,
    };
    mergeLayerEstimate(e0 as never, {
      area_mm2: 3000, perimeter_mm: 220, bbox_mm: [110, 0, 160, 60],
      island_count: 1, islands: [isl(130)], child_outers: [child(135)],
      start_mm: [110, 0], winding_ccw: false,
    } as never);
    expect(e0.island_count).toBe(2);
    expect((e0.islands as unknown[]).length).toBe(2);
    expect((e0.child_outers as unknown[]).length).toBe(2);
    // Disagreement tombstones to null (v426windingtombstone;
    // deletion resurrected on the next agreeing side).
    expect(e0.winding_ccw).toBeNull();
    // Agreeing winding stands; absent-first copies.
    const agree: Record<string, unknown> = { bbox_mm: [0, 0, 100, 60], winding_ccw: true };
    mergeLayerEstimate(agree as never, { bbox_mm: [110, 0, 160, 60], winding_ccw: true } as never);
    expect(agree.winding_ccw).toBe(true);
    const absent: Record<string, unknown> = { bbox_mm: [0, 0, 100, 60] };
    mergeLayerEstimate(absent as never, {
      bbox_mm: [110, 0, 160, 60], winding_ccw: false, islands: [isl(130)], island_count: 1,
    } as never);
    expect(absent.winding_ccw).toBe(false);
    expect((absent.islands as unknown[]).length).toBe(1);
    // Hostile sides tombstone and never throw
    // (v426windingtombstone supersedes subset-standing).
    const hostile: Record<string, unknown> = {
      bbox_mm: [0, 0, 100, 60], island_count: 1, islands: [isl(40)], winding_ccw: true,
    };
    mergeLayerEstimate(hostile as never, {
      bbox_mm: [110, 0, 160, 60], islands: "x", child_outers: { a: 1 }, winding_ccw: "yes",
    } as never);
    expect(hostile.islands).toBeNull();
    expect(hostile.child_outers).toBeNull();
    expect(hostile.winding_ccw).toBeNull();
  });

  test("through loops incomplete against loop_count: no subset anchor price", () => {
    const e0: Record<string, unknown> = { area_mm2: 600, perimeter_mm: 120, bbox_mm: [0, 0, 40, 20] };
    mergeLayerEstimate(e0 as never, {
      area_mm2: 600, perimeter_mm: 120, bbox_mm: [110, 0, 150, 20],
      loops: [{ min_width_mm: 20, perimeter_mm: 120, start_mm: [110, 0], offset_mm: [-1, -1] }],
    } as never);
    e0.loop_count = 2; // addLayer bumps per wire
    const ee = entryExit(entry("profile", e0))!;
    // Union-bbox centroid, not the second wire as entry+exit.
    expect(ee).toEqual({ entry: [75, 10], exit: [75, 10] });
    // Complete loops price first/last exactly as before.
    const full: Record<string, unknown> = {
      bbox_mm: [0, 0, 150, 20], loop_count: 2,
      loops: [
        { min_width_mm: 20, perimeter_mm: 120, start_mm: [0, 0], offset_mm: [-1, -1] },
        { min_width_mm: 20, perimeter_mm: 120, start_mm: [110, 0], offset_mm: [-1, -1] },
      ],
    };
    const fee = entryExit(entry("profile", full))!;
    expect(fee.entry[0]).toBeCloseTo(3.175, 9);
    expect(fee.exit[0]).toBeCloseTo(113.175, 9);
    // Old record without loop_count: loops price as before.
    const old = { ...full };
    delete (old as Record<string, unknown>).loop_count;
    expect(entryExit(entry("profile", old))!.exit[0]).toBeCloseTo(113.175, 9);
  });

  test("pins: merged facing/pocket anchors already price the flown ends", () => {
    // Facing with outlines: anchor ignored, first contour
    // entry + last raster exit (anchorless-first included).
    for (const anchored of [true, false]) {
      const e0: Record<string, unknown> = {
        area_mm2: 6000, perimeter_mm: 320, bbox_mm: [0, 0, 100, 60],
        edge_ys_mm: [0, 60], facing_outlines_mm: [rect(0, 0, 100, 60)],
        ...(anchored ? { start_mm: [0, 0], outward_mm: [0, -1], offset_mm: [-1, -1] } : {}),
      };
      mergeLayerEstimate(e0 as never, {
        area_mm2: 3000, perimeter_mm: 220, bbox_mm: [110, 0, 160, 60],
        start_mm: [110, 0], outward_mm: [0, -1], offset_mm: [-1, -1],
        edge_ys_mm: [0, 60], facing_outlines_mm: [rect(110, 0, 160, 60)],
      } as never);
      const ee = entryExit(entry("facing", e0))!;
      expect(ee.entry[0]).toBeCloseTo(3.175, 3);
      expect(ee.exit[0]).toBeCloseTo(156.835, 3);
    }
    // Pocket: loop_rings[0] entry, loop_rings[last] exit.
    const ring = (x: number) => ({
      perim_mm: 320, shrink: 8, notches: [], collapse_mm: 30,
      start_mm: [x, 0], outward_mm: [0, -1], offset_mm: [-1, -1],
      bbox_mm: [x, 0, x + 100, 60],
    });
    const p0: Record<string, unknown> = {
      area_mm2: 6000, perimeter_mm: 320, bbox_mm: [0, 0, 100, 60], loop_rings: [ring(0)],
    };
    // Suite-debt chunk54: second side consistent with its
    // ring record (perim 320/area 6000); the 220/3000 form
    // refuted ring-sum validation and priced centroid.
    mergeLayerEstimate(p0 as never, {
      area_mm2: 6000, perimeter_mm: 320, bbox_mm: [110, 0, 160, 60], loop_rings: [ring(110)],
    } as never);
    p0.loop_count = 2;
    const pee = entryExit(entry("pocket", p0))!;
    expect(pee.entry[0]).toBeCloseTo(3.175, 9);
    // Last ring's innermost-ring start: start - (wallOff +
    // march)*v, march 25.4 at EM6.35 stepover on collapse 30.
    expect(pee.exit[0]).toBeCloseTo(138.575, 9);
    // fixFacingLayers from a merged profile: facing_* is
    // first-side, outlines price the appended facing exact.
    const layers = [
      {
        layer: "P__PROFILE_THRU", part: "P", operation: "profile",
        start_depth: 0, cut_depth: 10, segment_count: 8,
        est: {
          area_mm2: 9000, min_width_mm: 60, perimeter_mm: 540,
          bbox_mm: [0, 0, 160, 60], loop_count: 2, contour_sharp: 8,
          edge_ys_mm: [0, 60, 0, 60],
          facing_start_mm: [0, 0], facing_outward_mm: [0, -1],
          facing_offset_mm: [-1, -1],
          facing_outlines_mm: [rect(0, 0, 100, 60), rect(110, 0, 160, 60)],
        },
      },
    ] as never[];
    expect(fixFacingLayers(layers, [{ name: "P", z_top: 10 }], 12).added).toEqual(["P__FACING"]);
    const facing = (layers as { operation: string; est: Record<string, unknown> }[]).find(
      (l) => l.operation === "facing",
    )!;
    const fee = entryExit(entry("facing", facing.est))!;
    expect(fee.entry[0]).toBeCloseTo(3.175, 3);
    expect(fee.exit[0]).toBeCloseTo(156.835, 3);
  });
});
