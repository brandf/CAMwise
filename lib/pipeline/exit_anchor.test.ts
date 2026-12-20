// V4.26 exitanchor (E3 residuals §8a+b): the E3 exit anchor
// prices where the motion ENDS, not where the loop starts.
//
// Measured first-hand Dec 9, 2026 on fresh home-config plans
// (base df830ab; probe: entryExit model vs the generator's
// first rapid / last feed per Plan A entry, toolpathsEnvelope
// on the fresh job dirs):
// - Pocket exit = ring-0 START today; the motion ends at the
//   INNERMOST ring's start (closed rings end where they
//   start, and ring starts march inward along the start
//   vertex's bisector ray by (nRings-1)*stepover). Container
//   D6.00/D5.00 (circle R30, EM12.70): exit error 20.320 mm
//   both. Real-container pockets: 18.150 / 10.160 / 12.700 /
//   10.160 mm. Machined D5.00: 19.386 mm. Eight-parts P02
//   D5.00: 23.903 mm. The Dec 6 filed bound (3.30 mm, D33)
//   was the small-tool case; the march scales with tool and
//   pocket size.
// - Pocket/facing/through-cut ENTRY = start - d*u_next (the
//   outgoing edge's outward normal); the generator's contour
//   starts at the MITER point start - d*v, v = fac*bisector
//   (fac = 1/sin(theta/2) at the start vertex; v =
//   2*(u_prev+u_next)/|u_prev+u_next|^2). Machined pockets
//   (corner start, EM12.70): entry error 6.350 mm = toolR.
//   Eight-parts pockets: 3.175 mm = toolR. Machined
//   through-cut: 4.490 mm = sqrt(2)*toolR. Tangent/circle
//   starts: v == u, entry already exact (container/real
//   pockets 0.000). The facing bisector is the same v (the
//   round-join contour still STARTS at the miter point —
//   synth rect offsetLoop(join:"round") start (4.7625,
//   4.7625) at toolR 4.7625, model (0, 4.7625)).
// - Fix-up facing layers carry NO anchor (centroid fallback):
//   eight-parts 7 facings entry error 13.7-38.6 mm, container
//   P02 facing 43.650 mm. The classifier knows the loop start;
//   it must ride the profile est so fixFacingLayers can copy
//   it (the B16 edge_ys/contour pattern).
// - Kookabus (home + T24 throwaway): facing entry 1.937 /
//   2.350 mm (bisector), pocket exit D33.00 3.304 mm (the
//   filed bound), D61.40 1.564 mm, pocket entry ~0.74-0.79
//   mm (corner v at EM1.59), through-cut 0.201/0.275 mm.
//   T24 P03 fix-up facing centroid entry error 52.804 mm;
//   T24 D18.80 filled pocket entry error 141.619 mm (first
//   clipped run, not derivable from the est — filed, the
//   march guard excludes filled loops).
// - Profile exit: the contour is CLOSED — motion ends where
//   it starts (container/real/eight profiles exit error
//   0.000-0.072 mm when the farthest tie-break agrees). The
//   large profile errors are the filed tie-break (f), not
//   start-vs-end: machined exit error 75.241 mm (F picked SW,
//   generator NW), eight P04 44.025 mm, kookabus home
//   P01 147.854 / P02 109.516 mm, T24 P03 107.125 mm
//   (travel model -348.38 mm home / +337.07 mm T24). Pinned as a bound +
//   filed decision below; no profile change this slice.
// - Facing exit (raster last-line end): real P02 error
//   19.196 mm — the bbox-corner xEnd vs the true snapped run
//   end on a curved outline (filed (c)). Pinned bound, filed.
//
// M2 contract (RED on base): the classifier emits the offset
// direction vector `offset_mm` (= v above) on pocket
// loop_rings, facing est, and through-cut loops, plus
// `facing_start_mm`/`facing_offset_mm` on the profile est;
// entryExit prices entry = start - d*v and pocket exit =
// start - (wallOff + march)*v with march from the ring count
// the collapse/perim-shrink bound proves. Fields are carried
// via casts here because the types do not exist yet on base —
// on base they are ignored and the old anchors price the old
// values, so each test fails by assertion.
//
// Run: bun test lib/pipeline/exit_anchor.test.ts (pure).
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  fixFacingLayers,
  makeEndmill,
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
const SETTINGS = toolplanSettings(CFG);

function entry(
  operation: AssignedEntry["operation"],
  kind: AssignedEntry["kind"],
  diaMm: number,
  est: Record<string, unknown>,
  allowanceMm = 0,
  overcutMmPerSide = 0,
): AssignedEntry {
  return {
    layer: "L",
    operation,
    tool: makeEndmill(diaMm, SETTINGS),
    tool_id: `EM${diaMm}`,
    kind,
    note: "",
    seconds: 100,
    allowance_mm: allowanceMm,
    overcut_mm_per_side: overcutMmPerSide,
    depends_on_entry: null,
    _L: {
      layer: "L",
      operation,
      start_depth: 0,
      cut_depth: 1,
      est: est as PlanInputLayer["est"],
    },
  };
}

describe("E3 exit anchor = motion end (V4.26 exitanchor)", () => {
  test("pocket rect corner start: entry miter, exit innermost ring (machined D5.00 shape)", () => {
    // Machined POCKET_D5.00 measured: start (-45, 18), u_next
    // (-1, 0), v (-1, 1), EM12.70 (toolR 6.35, stepover
    // 5.08), collapse 18.501. Rings at d = 6.35, 11.43,
    // 16.51 (< 18.501); next 21.59 collapses. True entry
    // (-38.65, 11.65) = start - 6.35*v; true exit (-28.49,
    // 1.49) = start - 16.51*v. Base model: entry/exit both
    // (-38.65, 18) — entry error 6.35, exit error 19.386.
    const e = entry("pocket", "endmill", 12.7, {
      bbox_mm: [-45, -20, 15, 20],
      loop_rings: [
        {
          perim_mm: 180,
          shrink: 8,
          notches: [],
          collapse_mm: 18.501,
          start_mm: [-45, 18],
          outward_mm: [-1, 0],
          offset_mm: [-1, 1],
        },
      ],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(-38.65, 3);
    expect(ee.entry[1]).toBeCloseTo(11.65, 3);
    expect(ee.exit[0]).toBeCloseTo(-28.49, 3);
    expect(ee.exit[1]).toBeCloseTo(1.49, 3);
  });

  test("pocket circle: exit marches to innermost ring start (container D6.00 shape)", () => {
    // Container POCKET_D6.00 measured: circle R30 centre
    // (82.7, 82.7), start east (112.7, 82.7), v = u = (1, 0),
    // EM12.70 stepover 5.08, collapse 9999 (a circle's offset
    // never goes null — the perim/shrink bound 188.496/6.283
    // = 30.0 caps it). Rings d = 6.35..26.67 (5 rings);
    // true exit (86.03, 82.7). Base exit = entry (106.35,
    // 82.7), error 20.320.
    const e = entry("pocket", "endmill", 12.7, {
      bbox_mm: [52.7, 52.7, 112.7, 112.7],
      loop_rings: [
        {
          perim_mm: 188.496,
          shrink: 6.283,
          notches: [],
          collapse_mm: 9999,
          start_mm: [112.7, 82.7],
          outward_mm: [1, 0],
          offset_mm: [1, 0],
        },
      ],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(106.35, 3);
    expect(ee.exit[0]).toBeCloseTo(86.03, 3);
    expect(ee.exit[1]).toBeCloseTo(82.7, 3);
  });

  test("pocket with islands: no march (last item is an island contour / run)", () => {
    // Real-container D1.50 (island_count 1): true exit is the
    // island contour's start, not the innermost ring — the
    // march must not fire. Exit stays the ring-0 anchor.
    const e = entry("pocket", "endmill", 6.35, {
      bbox_mm: [26.35, 26.35, 72.35, 72.35],
      island_count: 1,
      loop_rings: [
        {
          perim_mm: 144.513,
          shrink: 6.283,
          notches: [],
          collapse_mm: 9999,
          start_mm: [72.35, 49.35],
          outward_mm: [1, 0],
          offset_mm: [1, 0],
        },
      ],
    });
    const ee = entryExit(e)!;
    expect(ee.exit[0]).toBeCloseTo(72.35 - 3.175, 3);
    expect(ee.exit[1]).toBeCloseTo(49.35, 3);
  });

  test("facing rect corner start: entry is the miter point (bisector x fac)", () => {
    // Synth rect (0,0)-(40,20) CCW, toolR 4.7625: generator
    // contour start (4.7625, 4.7625) = start - toolR*v,
    // v = (-1, -1). Base model (0, 4.7625), error 4.7625.
    const e = entry("facing", "endmill", 9.525, {
      bbox_mm: [0, 0, 40, 20],
      perimeter_mm: 120,
      start_mm: [0, 0],
      outward_mm: [0, -1],
      offset_mm: [-1, -1],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(4.7625, 3);
    expect(ee.entry[1]).toBeCloseTo(4.7625, 3);
  });

  test("through-cut corner start: entry/exit offset by wallOff*v (machined shape)", () => {
    // Machined THROUGH_CUT measured: start (-48, 18), EM6.35,
    // true entry/exit (-44.825, 21.175) = start - 3.175*v,
    // v = (-1, -1). Base prices the raw start, error 4.490.
    const e = entry("profile", "endmill", 6.35, {
      loops: [
        {
          min_width_mm: 8,
          perimeter_mm: 68,
          start_mm: [-48, 18],
          offset_mm: [-1, -1],
        },
      ],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(-44.825, 3);
    expect(ee.entry[1]).toBeCloseTo(21.175, 3);
    expect(ee.exit[0]).toBeCloseTo(-44.825, 3);
    expect(ee.exit[1]).toBeCloseTo(21.175, 3);
  });

  test("bogus stored offset_mm prices as absent at every entryExit reader, never throws", () => {
    // v426tabbedcoincidentstart fix round: the through-cut
    // loops reader checked !== undefined only, so
    // offset_mm: null threw and string/wrong-length priced a
    // NaN anchor; the pocket/facing readers (?? outward)
    // were null-safe but NaN on string/wrong-length. Every
    // bogus form now takes the absent-field fallback.
    for (const off of [null, "ab", [1], [1, 0, 9], [Infinity, 0]]) {
      const tc = entry("profile", "endmill", 6.35, {
        loops: [{ min_width_mm: 8, perimeter_mm: 68, start_mm: [-48, 18], offset_mm: off }],
      });
      // anchorrawfallback: rejected/malformed loop records
      // anchor as absent (null), never the raw start.
      expect(entryExit(tc)).toBeNull();
      const pocket = entry("pocket", "endmill", 12.7, {
        bbox_mm: [-45, -20, 15, 20],
        loop_rings: [
          {
            perim_mm: 180,
            shrink: 8,
            notches: [],
            collapse_mm: 18.501,
            start_mm: [-45, 18],
            outward_mm: [-1, 0],
            offset_mm: off,
          },
        ],
      });
      const pe = entryExit(pocket)!;
      expect(pe.entry[0]).toBeCloseTo(-38.65, 3);
      expect(pe.entry[1]).toBeCloseTo(18, 3);
      expect(pe.exit[0]).toBeCloseTo(-28.49, 3);
      expect(pe.exit[1]).toBeCloseTo(18, 3);
      const facing = entry("facing", "endmill", 9.525, {
        bbox_mm: [0, 0, 40, 20],
        perimeter_mm: 120,
        start_mm: [0, 0],
        outward_mm: [0, -1],
        offset_mm: off,
      });
      const fe = entryExit(facing)!;
      // null reads absent; bogus non-null centroid fallback.
      if (off === null) {
        expect(fe.entry[0]).toBeCloseTo(0, 3);
        expect(fe.entry[1]).toBeCloseTo(4.7625, 3);
      } else {
        expect(fe.entry[0]).toBeCloseTo(20, 3);
        expect(fe.entry[1]).toBeCloseTo(10, 3);
      }
    }
  });

  test("fix-up facing inherits the profile's facing anchor (no centroid)", () => {
    // Eight-parts/container facings are appended by
    // fixFacingLayers and price from the centroid today
    // (entry error 13.7-43.7 mm measured). The profile est
    // carries facing_start_mm/facing_offset_mm; the appended
    // facing must carry them as start_mm/offset_mm.
    const layers = [
      {
        layer: "P01_P01__PROFILE_THRU",
        part: "P01_P01",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        segment_count: 4,
        est: {
          area_mm2: 800,
          min_width_mm: 20,
          perimeter_mm: 120,
          bbox_mm: [0, 0, 40, 20],
          contour_sharp: 8,
          facing_start_mm: [0, 0],
          facing_offset_mm: [-1, -1],
          facing_outward_mm: [0, -1],
        },
      },
    ] as never[];
    const fix = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 10 }], 12);
    expect(fix.added).toEqual(["P01_P01__FACING"]);
    const facing = (layers as { layer: string; est: Record<string, unknown> }[]).find(
      (l) => l.layer === "P01_P01__FACING",
    )!;
    expect(facing.est.start_mm).toEqual([0, 0]);
    expect(facing.est.offset_mm).toEqual([-1, -1]);
    const e = entry("facing", "endmill", 9.525, facing.est);
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(4.7625, 3);
    expect(ee.entry[1]).toBeCloseTo(4.7625, 3);
  });

  test("profile exit pin (bound, filed): exit = F + toolR*u, contour closed", () => {
    // No profile change this slice: when the farthest
    // tie-break agrees the exit error is 0.000-0.072 mm
    // (measured); when it disagrees (machined 75.241 mm,
    // eight P04 44.025 mm) the anchor is on the wrong corner
    // — follow-up (f), filed with this measurement. This pin
    // holds the current contract so a future tie-break fix
    // moves it deliberately.
    const e = entry("profile", "endmill", 6.35, {
      bbox_mm: [20, 20, 120, 100],
      start_mm: [20, 100],
      outward_mm: [-0.781, 0.625],
    });
    const ee = entryExit(e)!;
    expect(ee.exit[0]).toBeCloseTo(20 + 3.175 * -0.781, 3);
    expect(ee.exit[1]).toBeCloseTo(100 + 3.175 * 0.625, 3);
  });
});

describe("classifier offset direction v (V4.26 exitanchor)", () => {
  test("loopOffsetDirMm: corner, concave, circle, tangent", async () => {
    const classify = (await import("./classify.ts")) as Record<string, unknown>;
    const fn = classify.loopOffsetDirMm as
      | ((segs: unknown[], poly: { x: number; y: number }[]) => [number, number] | null)
      | undefined;
    expect(typeof fn).toBe("function");
    const line = (x1: number, y1: number, x2: number, y2: number) => ({
      kind: "line",
      p1: { x: x1, y: y1 },
      p2: { x: x2, y: y2 },
    });
    // CCW rect start (0,0): u_prev (-1,0), u_next (0,-1), v (-1,-1).
    const rect = [line(0, 0, 40, 0), line(40, 0, 40, 20), line(40, 20, 0, 20), line(0, 20, 0, 0)];
    const rectPoly = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 20 },
      { x: 0, y: 20 },
    ];
    expect(fn!(rect, rectPoly)).toEqual([-1, -1]);
    // Concave notch start (20,20) CCW L: v (1,-1) (synth
    // offsetLoop start (18,22) at d=2, exact).
    const ell = [
      line(20, 20, 40, 20),
      line(40, 20, 40, 40),
      line(40, 40, 0, 40),
      line(0, 40, 0, 0),
      line(0, 0, 20, 0),
      line(20, 0, 20, 20),
    ];
    const ellPoly = ell.map((s) => s.p1);
    expect(fn!(ell, ellPoly)).toEqual([1, -1]);
    // Lone circle: v = radial (1,0) at the east start.
    const circle = [{ kind: "circle", c: { x: 49.35, y: 49.35 }, r: 23 }];
    const circPoly = Array.from({ length: 12 }, (_, i) => {
      const a = (i * 30 * Math.PI) / 180;
      return { x: 49.35 + 23 * Math.cos(a), y: 49.35 + 23 * Math.sin(a) };
    });
    expect(fn!(circle, circPoly)).toEqual([1, 0]);
  });
});
