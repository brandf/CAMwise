// v426storedcentroidanchor (filledapproach §4 residual):
// the STORED filled-pocket form (no loop_rings/start
// record, e.g. stored kookabus D18.80) keeps the bbox
// centroid anchor — entry error 65.086 mm, exit 20.064 mm
// against the identity-order flown points — because run
// order is unprovable from the stored record.
//
// Census Dec 17, 2026 on 13b44225 (probe
// ~/workspace/tmp-scratch/v426storedcentroidanchor/):
// - Stored record (kookabus D18.80, the only single-loop
//   filled layer in the five stored bench jobs; D0.60 is
//   11-loop and never reaches estPocketFilled): area /
//   bbox / corner_radius 0 / depth / loop_count 1 /
//   min_width / notches / perimeter / shrink 8. No start,
//   winding, loop_rings, islands, or trim record.
// - Exact anchor refuted: dense start sweep flown
//   (buildPocket, all outline edges incl. slot edges,
//   corners, CW; 188 starts on the D18.80 rect-divider
//   outline, one stored record for all of them) — 9
//   distinct entries spanning 123.974 mm, 17 distinct
//   exits spanning 44.525 mm. Identity-order endpoints
//   (155.763,97.878)/(74.198,74.198) fly for only 16/188
//   starts; pricing them stored-form has worst entry
//   error 123.974 mm / exit 44.525 mm, ~1.9x/1.6x the
//   centroid's worst (65.085 / 28.073). Never invent run
//   order the record does not carry.
// - Better entry anchor IS provable in a gated class:
//   the ledge-union bbox centre. D18.80: (94.025,92.325),
//   worst entry error 61.987 (= the minimax optimum over
//   the flown entry set; centroid 65.085), identity-case
//   61.987 vs centroid 65.085. Exit ledge-centre is
//   worse (worst 35.23 filleted sweep vs centroid
//   28.07); exit stays centroid (minimax-optimal or
//   near in 8/9 synthetic geometries).
// - Synthetic flown start sweeps (rect + side slot(s),
//   CW+CCW, EM9.525 unless noted): ledge-centre entry
//   worst-case <= centroid in all 13 geometries, equal
//   only when symmetric — S1 200x60 one slot 64.77 vs
//   95.40; S2 divider near bottom 95.40 vs 96.33; S4
//   right slot near top 39.77 vs 55.88; S5 divider near
//   top 28.45 vs 62.17; S6 shallow slot 19.78 vs 72.51
//   (EM6.35 18.19 vs 72.36, EM12.7 21.36 vs 72.69,
//   allowance 0.5 20.28 vs 74.47); S7 two slots diff y
//   44.17 vs 57.54; V2 vertical top slot 49.77 vs
//   70.46; M1 mixed left+top 46.44 vs 55.48; F1
//   D18.80-shape fillet r3 61.99 vs 65.09. Mean
//   distinct-entry error is worse in 3/13 (S1/S4/V2) —
//   the claim is worst-case, not mean.
// - Gate = descriptor-consistent rect-minus-slots
//   stored form only: single loop, no loop_rings /
//   islands / children, winding not CW, shrink ~8
//   (sharp rectilinear), corner_radius_mm <= tol, no
//   start_mm / tip_arcs / filled_tip_arcs / angles
//   record, plausible ledge set accounting for EVERY
//   notch (extra non-ledge notch refuses), every notch
//   axis-aligned touching exactly one bbox edge and
//   inside the bbox, notches disjoint, depth = inward
//   extent from the touched edge, thin (along-edge
//   extent) == width_mm == mouth_mm, orig =
//   2*depth+thin, area/perimeter matching the
//   rect-minus-slots reconstruction over the full notch
//   set within descriptor slack (D18.80: area diff
//   7.465 of 13039.9 recon, perim diff 1.717 of 707
//   recon). L-shape / arc-bulge / filleted outlines
//   also flew ledge-centre-better (L1 44.77 vs 74.30,
//   A1 24.78 vs 66.53) but their stored records cannot
//   prove the class — they keep the centroid (filed
//   boundary). (Gate corrected in the verifier-§5 fix
//   round: as first landed it filtered non-ledge
//   notches out instead of refusing, took depth =
//   max(nw,nh) regardless of touched edge, and left
//   corner_radius/start/tip_arcs/angles/mouth unchecked
//   — hostile cases below pin each refusal.)
//
// Run: bun test lib/pipeline/filled_stored_anchor.test.ts
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  makeEndmill,
  pricedTravelSeconds,
  toolplanSettings,
  type AssignedEntry,
  type PlanInputLayer,
} from "./toolplan.ts";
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
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(9.525, st); // EM9.53

function storedEntry(est: Record<string, unknown>): AssignedEntry {
  return {
    layer: "P01_P01__POCKET_D18.80",
    operation: "pocket",
    kind: "endmill",
    tool,
    tool_id: tool.id,
    seconds: 1981.3,
    allowance_mm: 0,
    overcut_mm_per_side: 0,
    depends_on_entry: null,
    _L: {
      layer: "P01_P01__POCKET_D18.80",
      part: "P01_P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 18.8,
      est: est as PlanInputLayer["est"],
    },
  } as AssignedEntry;
}

// The stored kookabus D18.80 record verbatim (bench
// job.json): no loop_rings/start/winding.
function d1880Stored(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area_mm2: 13032.435,
    bbox_mm: [27.525, 27.525, 160.525, 127.025],
    corner_radius_mm: 0,
    depth_mm: 18.8,
    loop_count: 1,
    min_width_mm: 99.5,
    notches: [
      { bbox_mm: [100.025, 91.525, 160.525, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
      { bbox_mm: [27.525, 91.525, 88.025, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
    ],
    perimeter_mm: 705.283,
    shrink: 8,
    ...extra,
  };
}

describe("stored filled pocket anchor: ledge-centre entry, centroid exit (v426storedcentroidanchor)", () => {
  test("stored D18.80: entry ledge-union centre, exit centroid", () => {
    const ee = entryExit(storedEntry(d1880Stored()));
    expect(ee).not.toBeNull();
    // Ledge union bbox x 27.525..160.525, y 91.525..93.125.
    expect(ee!.entry[0]).toBeCloseTo(94.025, 3);
    expect(ee!.entry[1]).toBeCloseTo(92.325, 3);
    expect(ee!.exit).toEqual([94.025, 77.275]);
  });

  test("synthetic descriptor-consistent stored forms price ledge centre", () => {
    // S6: 150x90, one shallow left slot.
    const s6 = entryExit(storedEntry({
      area_mm2: 13452, bbox_mm: [0, 0, 150, 90], depth_mm: 12,
      loop_count: 1, min_width_mm: 90,
      notches: [{ bbox_mm: [0, 44.2, 30, 45.8], mouth_mm: 1.6, orig_mm: 61.6, width_mm: 1.6 }],
      perimeter_mm: 540, shrink: 8,
    }));
    expect(s6!.entry).toEqual([15, 45]);
    expect(s6!.exit).toEqual([75, 45]);
    // S5: 60x140, divider pair near top.
    const s5 = entryExit(storedEntry({
      area_mm2: 8323.2, bbox_mm: [0, 0, 60, 140], depth_mm: 12,
      loop_count: 1, min_width_mm: 60,
      notches: [
        { bbox_mm: [0, 119.2, 24, 120.8], mouth_mm: 1.6, orig_mm: 49.6, width_mm: 1.6 },
        { bbox_mm: [36, 119.2, 60, 120.8], mouth_mm: 1.6, orig_mm: 49.6, width_mm: 1.6 },
      ],
      perimeter_mm: 496, shrink: 8,
    }));
    expect(s5!.entry).toEqual([30, 120]);
    expect(s5!.exit).toEqual([30, 70]);
    // V2: 90x150, single vertical top slot.
    const v2 = entryExit(storedEntry({
      area_mm2: 13356, bbox_mm: [0, 0, 90, 150], depth_mm: 12,
      loop_count: 1, min_width_mm: 90,
      notches: [{ bbox_mm: [44.2, 60, 45.8, 150], mouth_mm: 1.6, orig_mm: 181.6, width_mm: 1.6 }],
      perimeter_mm: 660, shrink: 8,
    }));
    expect(v2!.entry).toEqual([45, 105]);
    expect(v2!.exit).toEqual([45, 75]);
  });

  test("approach decomposition: jump prices from ledge centre, exit centroid", () => {
    const prev = {
      layer: "PREV", operation: "pocket", kind: "endmill",
      tool, tool_id: tool.id, seconds: 10, allowance_mm: 0,
      overcut_mm_per_side: 0, depends_on_entry: null,
      _L: {
        layer: "PREV", operation: "pocket", start_depth: 0, cut_depth: 3,
        // Centroid (94.025, 192.325): exactly 100 mm north
        // of the ledge-centre entry (94.025, 92.325).
        est: { bbox_mm: [84.025, 182.325, 104.025, 202.325] },
      },
    } as unknown as AssignedEntry;
    const next = {
      layer: "NEXT", operation: "pocket", kind: "endmill",
      tool, tool_id: tool.id, seconds: 10, allowance_mm: 0,
      overcut_mm_per_side: 0, depends_on_entry: null,
      _L: {
        layer: "NEXT", operation: "pocket", start_depth: 0, cut_depth: 3,
        // Centroid (194.025, 77.275): 100 mm east of the
        // centroid exit.
        est: { bbox_mm: [184.025, 67.275, 204.025, 87.275] },
      },
    } as unknown as AssignedEntry;
    const t = pricedTravelSeconds([prev, storedEntry(d1880Stored()), next]);
    expect(t.travelMm).toBeCloseTo(200, 3);
  });

  test("unprovable / hostile stored forms keep the centroid", () => {
    const centroid: [number, number] = [94.025, 77.275];
    const cases: Record<string, unknown>[] = [
      // Island-carrying: clip phase outside the proof.
      d1880Stored({ island_count: 1, islands: [{ bbox_mm: [60, 50, 70, 60] }] }),
      // Child-carrying.
      d1880Stored({ child_outers: [{ bbox_mm: [60, 50, 70, 60] }] }),
      // Multi-loop (D0.60 form): never estPocketFilled.
      d1880Stored({ loop_count: 11 }),
      // Clockwise winding record.
      d1880Stored({ winding_ccw: false }),
      // Filleted/arc shrink (rounded rect ~2pi): class unproven.
      d1880Stored({ shrink: 6.283 }),
      // Area inconsistent with rect-minus-slots (L-shape class).
      d1880Stored({ area_mm2: 9000 }),
      // Perimeter inconsistent with the reconstruction.
      d1880Stored({ perimeter_mm: 600 }),
      // Notch floating off the bbox edge (interior ledge).
      d1880Stored({
        notches: [
          { bbox_mm: [95.025, 91.525, 155.525, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
          { bbox_mm: [27.525, 91.525, 88.025, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
        ],
      }),
      // Notch orig inconsistent with 2*depth+width.
      d1880Stored({
        notches: [
          { bbox_mm: [100.025, 91.525, 160.525, 93.125], mouth_mm: 1.6, orig_mm: 60, width_mm: 1.6 },
          { bbox_mm: [27.525, 91.525, 88.025, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
        ],
      }),
      // Overlapping notches (divider pair colliding).
      d1880Stored({
        notches: [
          { bbox_mm: [27.525, 91.525, 120, 93.125], mouth_mm: 1.6, orig_mm: 186.55, width_mm: 1.6 },
          { bbox_mm: [80, 91.525, 160.525, 93.125], mouth_mm: 1.6, orig_mm: 162.65, width_mm: 1.6 },
        ],
      }),
      // Wide notch: not a ledge at this tool, not filled.
      d1880Stored({
        notches: [
          { bbox_mm: [100.025, 85, 160.525, 100], mouth_mm: 15, orig_mm: 136, width_mm: 15 },
        ],
      }),
      // No notches: unfilled stored pocket.
      d1880Stored({ notches: [] }),
    ];
    for (const est of cases) {
      const ee = entryExit(storedEntry(est));
      expect(ee).not.toBeNull();
      expect(ee!.entry).toEqual(centroid);
      expect(ee!.exit).toEqual(centroid);
    }
  });

  // Fix round (verifier §5 NOT READY): the gate was wider
  // than the proven class — an extra non-ledge notch was
  // filtered out and ignored, depth was max(nw,nh)
  // regardless of the touched edge, and corner_radius /
  // start_mm / tip_arcs / angles / mouth-vs-width were
  // unchecked. Every case below priced the ledge centre
  // pre-fix; all must keep the centroid.
  test("extra non-ledge notch refuses: every notch accounted as a ledge", () => {
    const centroid: [number, number] = [94.025, 77.275];
    const ledges = [
      { bbox_mm: [100.025, 91.525, 160.525, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
      { bbox_mm: [27.525, 91.525, 88.025, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
    ];
    for (const extra of [
      // Wide notch: not a ledge at this tool.
      { bbox_mm: [60, 30, 90, 45], mouth_mm: 15, orig_mm: 75, width_mm: 15 },
      // Null entry.
      null,
      // Bogus orig (past the perimeter): not a ledge.
      { bbox_mm: [60, 30, 90, 31.6], mouth_mm: 1.6, orig_mm: 9999, width_mm: 1.6 },
      // Ledge width/mouth, bogus bbox.
      { bbox_mm: [NaN, 30, 90, 31.6], mouth_mm: 1.6, orig_mm: 61.6, width_mm: 1.6 },
    ]) {
      const ee = entryExit(storedEntry(d1880Stored({ notches: [...ledges, extra] })));
      expect(ee).not.toBeNull();
      expect(ee!.entry).toEqual(centroid);
      expect(ee!.exit).toEqual(centroid);
    }
  });

  test("depth is the inward extent by touched edge, thin == width == mouth", () => {
    // Tall-thin along the left edge: inward extent 1.6,
    // along-edge extent 60 — no rect-minus-slot geometry
    // carries width/mouth 1.6 and orig 121.6 for it.
    // Perimeter crafted to the old max(nw,nh) recon
    // (480 + 2*60); pre-fix entry (0.8,45).
    const tallThin = (notch: Record<string, unknown>) => entryExit(storedEntry({
      area_mm2: 150 * 90 - 1.6 * 60, bbox_mm: [0, 0, 150, 90], depth_mm: 12,
      loop_count: 1, min_width_mm: 90, notches: [notch],
      perimeter_mm: 480 + 120, shrink: 8,
    }));
    for (const notch of [
      { bbox_mm: [0, 15, 1.6, 75], mouth_mm: 1.6, orig_mm: 121.6, width_mm: 1.6 },
      { bbox_mm: [148.4, 15, 150, 75], mouth_mm: 1.6, orig_mm: 121.6, width_mm: 1.6 },
      // Wide-thin along the top edge: inward extent 1.6,
      // along-edge extent 60, same crafted record.
      { bbox_mm: [15, 88.4, 75, 90], mouth_mm: 1.6, orig_mm: 121.6, width_mm: 1.6 },
      { bbox_mm: [15, 0, 75, 1.6], mouth_mm: 1.6, orig_mm: 121.6, width_mm: 1.6 },
    ]) {
      const ee = tallThin(notch);
      expect(ee).not.toBeNull();
      expect(ee!.entry).toEqual([75, 45]);
      expect(ee!.exit).toEqual([75, 45]);
    }
    // Mouth/width mismatch on an otherwise legit ledge.
    const centroid: [number, number] = [94.025, 77.275];
    for (const mouth of [9, 0.8]) {
      const ee = entryExit(storedEntry(d1880Stored({
        notches: [
          { bbox_mm: [100.025, 91.525, 160.525, 93.125], mouth_mm: mouth, orig_mm: 122.6, width_mm: 1.6 },
          { bbox_mm: [27.525, 91.525, 88.025, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
        ],
      })));
      expect(ee).not.toBeNull();
      expect(ee!.entry).toEqual(centroid);
      expect(ee!.exit).toEqual(centroid);
    }
  });

  test("unchecked descriptor fields refuse: corner radius / start / tip arcs / angles", () => {
    const centroid: [number, number] = [94.025, 77.275];
    for (const est of [
      // Filleted outline corners: not the sharp rect class.
      d1880Stored({ corner_radius_mm: 5 }),
      d1880Stored({ corner_radius_mm: NaN }),
      d1880Stored({ corner_radius_mm: -1 }),
      // A start record is not the stored form.
      d1880Stored({ start_mm: [27.525, 27.525] }),
      // Tangent-arc records contradict rect-minus-slots.
      d1880Stored({ tip_arcs: [[1.571, 3]] }),
      d1880Stored({ tip_arcs: [] }),
      d1880Stored({ filled_tip_arcs: [[1.571, 3]] }),
      d1880Stored({ angles: [45] }),
      d1880Stored({ corner_angles_deg: [90, 90, 90, 90] }),
    ]) {
      const ee = entryExit(storedEntry(est));
      expect(ee).not.toBeNull();
      expect(ee!.entry).toEqual(centroid);
      expect(ee!.exit).toEqual(centroid);
    }
    // Hostile geometry: finite fallback or null, never NaN.
    for (const est of [
      d1880Stored({ bbox_mm: [NaN, 0, 1, 1] }),
      d1880Stored({ bbox_mm: [0, 0, 1e9, 1e9] }),
      d1880Stored({ shrink: NaN }),
      d1880Stored({
        notches: [{ bbox_mm: [NaN, 0, 1, 1], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 }],
      }),
    ]) {
      const ee = entryExit(storedEntry(est));
      if (ee !== null) {
        expect(Number.isFinite(ee.entry[0])).toBe(true);
        expect(Number.isFinite(ee.entry[1])).toBe(true);
        expect(Math.abs(ee.entry[0])).toBeLessThan(1e6);
        expect(Math.abs(ee.exit[0])).toBeLessThan(1e6);
      }
    }
  });
});
