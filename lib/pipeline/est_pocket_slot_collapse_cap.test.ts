// v426slotcollapsecap (signednotchouter §4.3 residual): the
// pocket ring-count forms (slot branch from min_width/2,
// else branch from bbox-half) never read loop_rings
// collapse_mm, so a pinch-collapse outline prices rings at
// offsets past collapse where offsetLoop returns null and
// pocketRings stops. The island child ring set already caps
// at collapse (v426islandcollapse); the parent slot/else
// ring model does not.
//
// Census on base fbc6db86 (probe
// ~/workspace/tmp-scratch/v426slotcollapsecap/probe{2,3}.ts,
// flown = offsetLoop rings at toolR + k*stepover, the
// pocketRings call; est = estPocket depth 3, gap 5):
//   tri-notch parent 20x20 (P106.170, F8.794 plain
//     shrink=F record, collapse 3.225, area 392.5,
//     min_width 20 — slotR 0.370, so this headline form is
//     ELSE-branch, bbox-half bound): EM3.175 flown 2 rings
//     (92.210/81.042), est prices 7 (cutT min(mrr 38.924,
//     ringT 51.756)) total 48.525; collapse-capped 2 rings
//     30.496. EM6.35 flown 1, est 3 rings 8.789 -> 6.079.
//     EM1 flown 7, est 24 rings 771.534 -> 508.724.
//   slot-pinch 60x12 tri notch hw0.5 L9 (P159.379 F8.755
//     collapse 1.927 area 715.5 min_width 12, slotR 0.748 —
//     SLOT branch): EM3.175 flown 1 ring, est 4 rings
//     77.288 -> 30.167; EM1 flown 4, est 14 rings
//     1376.513 -> 484.696; EM6.35 flown 0 (collapse <
//     toolR), est 2 rings 13.363 -> 9.633 at the max(1,...)
//     floor (ring-0-past-collapse whole-est skip is the
//     filed residual, not this cap).
//   true slot 60x8 (collapse 4.026 > min_width/2 4): cap
//     is a no-op, byte-identical to collapse 9999.
//   five stored bench jobs: no pocket layer carries
//     loop_rings (pre-ringfit stored ests), so the cap is
//     absent-record byte-identical there; fresh classify
//     emits the records. Hand/stored records with a valid
//     collapse are the live exposure.
// Fix form: validated loop_rings (one per contour, perim
// sum matches merged, finite collapse in [0,9999], notch
// records finite) cap the ring count at the last loop's
// collapse — rings k with genWallOff + k*pitch <
// max collapse_mm, ceil-eps as the existing count forms —
// in BOTH slot and else arms (same ring model, two bounds;
// capping only slot leaves the headline else form priced
// past collapse). A ledge notch on any loop exempts the
// layer (the generator fills it; the filled outline rings
// past the raw collapse). Absent/hostile/mismatched records
// price as today. Multi-loop cap is by MAX collapse (the
// merged length bundle's last surviving loop); rings
// between a dead loop's collapse and the max still price
// that loop's merged share — filed residual.
// Post-fix pins are the capped ring-model replica
// (probe3 model(), validated exact against base estPocket
// at today's ring counts on every form above).
//
// Run: bun test lib/pipeline/est_pocket_slot_collapse_cap.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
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

// Tri-notch parent, plain shrink=F record (the signed
// parent of the source residual prices identically once
// signed_shrink reaches this consumer).
function triParent(collapse: unknown = 3.225, extra: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: 392.5,
      perimeter_mm: 106.17,
      min_width_mm: 20,
      depth_mm: 3,
      bbox_mm: [30, 30, 50, 50],
      loop_count: 1,
      shrink: 8.794,
      corner_angles_deg: [90, 90, 90, 90],
      notches: [],
      ...(collapse === null
        ? {}
        : {
            loop_rings: [
              {
                perim_mm: 106.17,
                shrink: 8.794,
                notches: [],
                collapse_mm: collapse as number,
                start_mm: [30, 30] as [number, number],
              },
            ],
          }),
      ...extra,
    },
  } as PlanInputLayer;
}

// Slot-admitted pinch form (slotR 0.748).
function slotPinch(collapse: unknown = 1.927, extra: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: 715.5,
      perimeter_mm: 159.379,
      min_width_mm: 12,
      depth_mm: 3,
      bbox_mm: [30, 30, 90, 42],
      loop_count: 1,
      shrink: 8.755,
      corner_angles_deg: [90, 90, 90, 90],
      notches: [],
      loop_rings: [
        {
          perim_mm: 159.379,
          shrink: 8.755,
          notches: [],
          collapse_mm: collapse as number,
          start_mm: [30, 30] as [number, number],
        },
      ],
      ...extra,
    },
  } as PlanInputLayer;
}

describe("estPocket slot/else ring count caps at loop_rings collapse_mm", () => {
  test("tri-notch parent EM3.175: 7 priced rings -> 2 flown", () => {
    const tool = makeEndmill(3.175, st);
    expect(estPocket(triParent(), tool, st, null, 0, 0)).toBeCloseTo(30.496, 3);
  });

  test("tri-notch parent EM6.35 / EM1 tool sweep", () => {
    expect(estPocket(triParent(), makeEndmill(6.35, st), st, null, 0, 0)).toBeCloseTo(6.079, 3);
    expect(estPocket(triParent(), makeEndmill(1, st), st, null, 0, 0)).toBeCloseTo(508.724, 3);
  });

  test("slot-pinch EM3.175 / EM1: slot branch caps", () => {
    expect(estPocket(slotPinch(), makeEndmill(3.175, st), st, null, 0, 0)).toBeCloseTo(30.167, 3);
    expect(estPocket(slotPinch(), makeEndmill(1, st), st, null, 0, 0)).toBeCloseTo(484.696, 3);
  });

  test("collapse below toolR floors at one ring (no-ring skip is separate)", () => {
    // EM6.35 toolR 3.175 > collapse 1.927: flown 0 rings,
    // cap floors at the branch's max(1, ...) — 2 priced
    // rings become 1; entries/tail/whole-est skip filed.
    expect(estPocket(slotPinch(), makeEndmill(6.35, st), st, null, 0, 0)).toBeCloseTo(9.633, 3);
  });

  test("allowance moves genWallOff past the second ring", () => {
    // allowance 0.5: genWallOff 2.0875, next ring 3.3575 >
    // collapse 3.225 — one ring, not two.
    const tool = makeEndmill(3.175, st);
    expect(estPocket(triParent(), tool, st, null, 0.5, 0)).toBeCloseTo(19.273, 3);
  });

  test("exact boundary: ring at d == collapse does not form", () => {
    const tool = makeEndmill(3.175, st);
    // collapse == toolR + pitch exactly: 1 ring.
    expect(estPocket(slotPinch(2.8575), tool, st, null, 0, 0)).toBeCloseTo(30.167, 3);
    // collapse just past it: 2 rings.
    expect(estPocket(slotPinch(2.858), tool, st, null, 0, 0)).toBeCloseTo(47.274, 3);
  });

  test("multi-loop slot caps by max collapse", () => {
    const layer = {
      layer: "POCKET_D3.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 1431,
        perimeter_mm: 318.758,
        min_width_mm: 12,
        depth_mm: 3,
        bbox_mm: [30, 30, 90, 90],
        loop_count: 2,
        shrink: 17.51,
        corner_angles_deg: [90, 90, 90, 90],
        notches: [],
        loop_rings: [30, 78].map((y) => ({
          perim_mm: 159.379,
          shrink: 8.755,
          notches: [],
          collapse_mm: 1.927,
          start_mm: [30, y] as [number, number],
        })),
      },
    } as PlanInputLayer;
    // Today 156.624 (4 merged rings); capped 1 ring removes
    // rings k=1..3 merged lengths x2 levels / feed 15.88
    // plus the inter-ring feed term (delta 93.610).
    expect(estPocket(layer, makeEndmill(3.175, st), st, null, 0, 0)).toBeCloseTo(63.014, 3);
  });

  test("true slot: collapse above min_width/2 is a no-op", () => {
    const slot = (collapse: number): PlanInputLayer =>
      ({
        layer: "POCKET_D3.00",
        operation: "pocket",
        part: "P01",
        start_depth: 0,
        cut_depth: 3,
        est: {
          area_mm2: 480,
          perimeter_mm: 136,
          min_width_mm: 8,
          depth_mm: 3,
          bbox_mm: [30, 30, 90, 38],
          loop_count: 1,
          shrink: 8,
          corner_angles_deg: [90, 90, 90, 90],
          notches: [],
          loop_rings: [
            { perim_mm: 136, shrink: 8, notches: [], collapse_mm: collapse, start_mm: [30, 30] },
          ],
        },
      }) as PlanInputLayer;
    for (const dia of [3.175, 6.35]) {
      const tool = makeEndmill(dia, st);
      expect(estPocket(slot(4.026), tool, st, null, 0, 0)).toBe(
        estPocket(slot(9999), tool, st, null, 0, 0),
      );
    }
  });

  test("absent loop_rings prices as today (stored pre-ringfit record)", () => {
    const tool = makeEndmill(3.175, st);
    expect(estPocket(triParent(null), tool, st, null, 0, 0)).toBeCloseTo(48.525, 3);
  });

  test("hostile collapse / records price as today, bounded finite", () => {
    const tool = makeEndmill(3.175, st);
    const today = estPocket(triParent(null), tool, st, null, 0, 0);
    for (const collapse of [Number.NaN, -1, 1e9, 9999, "3.225"]) {
      const v = estPocket(triParent(collapse), tool, st, null, 0, 0);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBe(today);
    }
    // Perim-mismatched / non-array / wrong-length records
    // are not this layer's geometry: no cap invented.
    for (const loop_rings of [
      [{ perim_mm: 50, shrink: 8.794, notches: [], collapse_mm: 3.225 }],
      "x",
      [],
      [
        { perim_mm: 53.085, shrink: 4.397, notches: [], collapse_mm: 3.225 },
        { perim_mm: 53.085, shrink: 4.397, notches: [], collapse_mm: 3.225 },
      ],
      [{ perim_mm: 106.17, shrink: 8.794, notches: [null], collapse_mm: 3.225 }],
      [{ perim_mm: 106.17, shrink: 8.794, notches: [] }],
      [null],
    ]) {
      const v = estPocket(triParent(3.225, { loop_rings }), tool, st, null, 0, 0);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBe(today);
    }
  });

  test("ledge-filled loop is exempt (filled outline rings past raw collapse)", () => {
    const tool = makeEndmill(3.175, st);
    const ledge = { width_mm: 1, mouth_mm: 1, orig_mm: 21, bbox_mm: [59.5, 33, 60.5, 42] };
    const layer = slotPinch(1.927, { notches: [ledge] }) as any;
    delete layer.est.bbox_mm; // filled branch needs bbox; slot arm prices it
    layer.est.loop_rings[0].notches = [ledge];
    expect(estPocket(layer, tool, st, null, 0, 0)).toBeCloseTo(77.288, 3);
  });

  test("cross-shift: stored record round-trip + repeat plan byte-identical", () => {
    const tool = makeEndmill(3.175, st);
    const stored = JSON.parse(JSON.stringify(triParent())) as PlanInputLayer;
    const a = estPocket(stored, tool, st, null, 0, 0);
    const b = estPocket(JSON.parse(JSON.stringify(stored)), tool, st, null, 0, 0);
    expect(b).toBe(a);
    expect(a).toBeCloseTo(30.496, 3);
    // Pre-fix stored record (no loop_rings) read post-fix:
    // unchanged from today's price.
    const preFix = JSON.parse(JSON.stringify(triParent(null))) as PlanInputLayer;
    expect(estPocket(preFix, tool, st, null, 0, 0)).toBeCloseTo(48.525, 3);
  });
});
