// Smallest-standard rough tool + clipping island gap:
// silence is the decision (finishvariantnote §4.1,
// v426smallestroughnote).
//
// The finishVariant refusal note (v426finishvariantnote,
// sibling branch) names the NEXT-STANDARD finish dia the
// island gap whole-clips. At the smallest standard rough
// tool (EM0.50 in the default set) no smaller standard
// finish exists to name, and the entry stays silent. This
// slice censused whether a "clips any finish" form should
// be named there instead. Decision: NO — silence is
// correct, pinned here so a future wording pass does not
// invent the claim:
//
// 1. "Clips any finish" is false in general. The clip rule
//    is dia > gap + 0.01, so it is literally true only for
//    gap <= 0.01. At gap 0.3 a hypothetical smaller finish
//    flies — proven below by adding EM0.25 to the standard
//    set: the finish variant appears, corners to R0.12.
//    Naming a clip at EM0.50 would need a hypothetical dia
//    the config does not contain.
// 2. "Smallest" is config-relative, not a property of
//    EM0.50: emSizes comes from standard_endmills_in/mm.
//    Adding a smaller standard tool moves the boundary and
//    the ordinary refusal/finish machinery takes over
//    (gap 0 + EM0.25 in set: EM0.25 is the clipped finish
//    the sibling note names; EM0.50 is no longer smallest).
// 3. Nothing is actionable: corners are already at the
//    minimum standard radius (R0.25), no refused tool
//    exists, and the note cannot change ranking. Silence
//    matches the other no-refusal gates (corner fits,
//    width gate, finish_corners off): the note names
//    refusals of existing tools, not absence of tools.
//
// Census on base fbc6db86 (probe
// ~/workspace/tmp-scratch/v426smallestroughnote/probe.ts,
// stale min_width 14, corner R0): recorded gap 0 / 0.3 and
// absent-wall_gap bbox gap 0.3 — 8 single plans, EM0.50
// plan H 75392.0 s, note bare "largest endmill that
// fits"; gap 4.5 / no island — EM0.50 flies as the finish
// tool (corners R0.25), no clipped single form; hostile
// wall_gap NaN / -5 fall back to the bbox proof (gap 14,
// finish variants fly, all seconds finite), 1e9 clamps to
// the bbox side gap; stored five-job census: 0 islands,
// 0 wall_gap_mm — no production plan carries the form.
// These pins hold on base AND after the sibling note
// merges (its smaller.length === 0 arm returns "").
//
// Run: bun test lib/pipeline/smallest_rough_note.test.ts
import { describe, test, expect } from "bun:test";
import {
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 10,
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

function layer(opts: {
  wallGap?: number;
  islandBbox?: [number, number, number, number];
  corner?: number;
  noIsland?: boolean;
} = {}): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    floor_z: 2,
    est: {
      perimeter_mm: 280,
      area_mm2: 3756,
      depth_mm: 8,
      min_width_mm: 14,
      corner_radius_mm: opts.corner ?? 0,
      floor_fillet_radius_mm: null,
      bbox_mm: [0, 0, 70, 70] as [number, number, number, number],
      loop_count: 1,
      island_count: opts.noIsland ? 0 : 1,
      islands: opts.noIsland ? [] : [{
        perim_mm: 120,
        bbox_mm: opts.islandBbox ?? [14, 18, 54, 38] as [number, number, number, number],
        start_mm: [54, 28] as [number, number],
        outward_mm: [1, 0] as [number, number],
        ...(opts.wallGap !== undefined ? { wall_gap_mm: opts.wallGap } : {}),
      }],
    },
  };
}

function plans(layers: PlanInputLayer[], cfg: ToolplanConfig = CFG) {
  const { plans, error } = planTools(layers, toolplanSettings(cfg), 70, { P01: 10 });
  expect(error).toBeNull();
  expect(plans.length).toBeGreaterThan(0);
  return plans;
}
// Single-pass EM0.50 entries (the smallest-standard rough form).
function smallestSingles(layers: PlanInputLayer[], cfg: ToolplanConfig = CFG) {
  return plans(layers, cfg).flatMap((p) =>
    p.layers
      .filter((l) => l.tool_id === "EM0.50" && l.kind === "endmill")
      .map((l) => ({ plan: p.id, variant: p.variant, seconds: l.seconds, note: l.note })));
}

describe("planner: smallest-standard rough + clipping gap stays silent (decision pin)", () => {
  test("recorded gap 0: EM0.50 single is bare — no invented 'clips any finish'", () => {
    const s = smallestSingles([layer({ wallGap: 0 })]);
    expect(s.length).toBe(1);
    // v428adaptivedefault: adaptive default ON suffix; still no clip claim.
    expect(s[0]!.note).toBe("largest endmill that fits; adaptive clearing (engagement stepover)");
    expect(s[0]!.seconds).toBeCloseTo(75392.0, 0);
  });

  test("recorded gap 0.3: still silent — a smaller finish would fly, so no clip claim is true", () => {
    const s = smallestSingles([layer({ wallGap: 0.3 })]);
    expect(s.length).toBe(1);
    expect(s[0]!.note).toBe("largest endmill that fits; adaptive clearing (engagement stepover)");
  });

  test("absent wall_gap, bbox gap 0.3: silent, never a mislabelled source", () => {
    const s = smallestSingles([layer({ islandBbox: [0.3, 18, 54, 38] })]);
    expect(s.length).toBe(1);
    expect(s[0]!.note).toBe("largest endmill that fits; adaptive clearing (engagement stepover)");
  });

  test("gap 4.5 / no island: EM0.50 flies as finish (corners R0.25), no clipped form exists", () => {
    for (const l of [layer({ wallGap: 4.5 }), layer({ noIsland: true })]) {
      const fin = plans([l]).flatMap((p) => p.layers)
        .filter((e) => e.tool_id === "EM0.50" && e.kind === "finish");
      expect(fin.length).toBeGreaterThan(0);
      expect(fin[0]!.note).toContain("corners to R0.25 mm");
    }
  });

  test("smallest is config-relative: EM0.25 in the standard set flies at gap 0.3", () => {
    const cfg = { ...CFG, standard_endmills_mm: [1, 0.8, 0.5, 0.25] };
    const fin = plans([layer({ wallGap: 0.3 })], cfg).flatMap((p) => p.layers)
      .filter((e) => e.tool_id === "EM0.25" && e.kind === "finish");
    expect(fin.length).toBeGreaterThan(0);
    expect(fin[0]!.note).toContain("corners to R0.12 mm");
  });

  test("smallest is config-relative: EM0.25 in set at gap 0 — EM0.50 single, EM0.25 clipped, no finish", () => {
    const cfg = { ...CFG, standard_endmills_mm: [1, 0.8, 0.5, 0.25] };
    const all = plans([layer({ wallGap: 0 })], cfg);
    expect(all.every((p) => p.variant === "single")).toBe(true);
    expect(smallestSingles([layer({ wallGap: 0 })], cfg).length).toBe(1);
  });

  test("hostile wall_gap NaN / negative / huge: bounded finite, no invented clip note at EM0.50", () => {
    for (const g of [NaN, -5, 1e9]) {
      const all = plans([layer({ wallGap: g })]);
      for (const p of all) {
        expect(Number.isFinite(p.cutting_seconds)).toBe(true);
        for (const e of p.layers) {
          expect(Number.isFinite(e.seconds)).toBe(true);
          if (e.tool_id === "EM0.50") {
            expect(e.note).not.toContain("clips any");
            expect(e.note).not.toContain("NaN");
          }
        }
      }
    }
  });

  test("cross-shift: stored-record round-trip + repeat plan byte-identical", () => {
    const stored = JSON.parse(JSON.stringify(layer({ wallGap: 0 }))) as PlanInputLayer;
    const a = JSON.stringify(plans([stored]));
    const b = JSON.stringify(plans([layer({ wallGap: 0 })]));
    const c = JSON.stringify(plans([stored]));
    expect(a).toBe(b);
    expect(a).toBe(c);
  });
});
