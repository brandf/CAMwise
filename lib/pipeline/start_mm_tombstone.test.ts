// V4.26 startmmresurrect (windingtombstone §4 residual):
// layer-level est.start_mm resurrection. The classify
// post-hoc island accumulation copies the outer start when
// absent and deletes it when a second island pocket sharing
// the layer disagrees — so a third island pocket resurrects
// its own start as if it were the merged layer's proven
// common start (A/B/A and A/B/C both resurrect; A/B/C/A
// deletes again). The merge fold has the sibling seam for
// stored/hand island-pocket records: start_mm has no merge
// case, so a differing or hostile incoming start is ignored
// and the first side's start stands as the common start,
// and an absent-first island record never copies the proven
// incoming start the winding fold copies.
//
// Census (Dec 19, 2026, base 80a85dcb; battery log §0).
// Admissible form: rect 80x60 outer, island circle R15,
// EM6.35 depth 3 — island model 84.864907, start-absent
// MRR fallback 63.922436. Zero-descriptor merge sides so
// only the folded field moves the price:
// - Post-hoc A/B/A resurrects A: 84.864907 priced as a
//   proven common start; A/B/C resurrects C (BR corner):
//   84.642043. Honest absent-start fallback 63.922436
//   (+20.942 / +20.720 subset admission). A/A agreeing
//   84.864907 and A/B differing absent 63.922436 stand.
//   Production merged island pockets are inert either way
//   (loop_count >= 2 / angles concat / loop_rings >= 2
//   refuse the island branch and filled rotation; the
//   production-like merged form prices 91.492126 with
//   resurrect, absent, and null starts alike) — the
//   reachable flip is stored/hand merged records at the
//   fold/post-hoc seam, the class every merge hardening
//   slice prices fail-closed (windingtombstone precedent).
// - Merge fold island form: differing incoming start
//   ignored, first stands 84.864907; hostile incoming
//   ("x") ignored, same; hostile first stands hostile
//   (refused, 63.922436, but never tombstoned); absent-
//   first + proven incoming stays absent 63.922436
//   (winding copies in the identical position).
// - Profile/facing scalar: start_mm is the FIRST
//   contour's anchor (start+outward pair; facing_start_mm
//   on the profile est feeds the fix-up copy, finitePair-
//   guarded). Differing incoming is expected, first
//   stands exact (mergedanchorexact); absent-first stays
//   absent (copying would price the second contour as
//   the entry and arm the capped lead-in on it).
// - Consumers: island branch (plausible start + corner/
//   circle/bay proof, loop_count 1), filled rotation
//   (est.start_mm only when loop_rings absent: two-top
//   BR +3.352162 over absent, null/hostile = absent),
//   bay ring-feed factor (corner sqrt(2), null/absent 1),
//   entryExit profile/facing anchors (plausible-gated,
//   null = centroid), capped lead-in (start+outward;
//   null THROWS startMm[0] on base), stored-filled
//   ledge-centre gate (start === undefined only: null
//   loses the ledge centre, entry y 92.325 -> 77.275),
//   layout translation (null THROWS start_mm[0] on base;
//   hostile "x" corrupts to ["x15", null] at +15/+15).
//   Generator and validate read no est.start_mm.
// - Stored five bench jobs: 0 start_mm records.
// Decision: null tombstone for the pocket-island start
// (post-hoc differ/hostile/incomplete and the merge fold
// under pocket semantics — island fields on either side
// or no outward anchor pair; profile/facing first-anchor
// semantics stand), never resurrects cross-shift;
// consumers refuse null exactly as absent (layout stands
// null untranslated, capped lead-in full ramp, stored-
// filled gate admits null). Agreeing/absent-side and
// old well-formed records price exactly as before.
//
// Run: bun test lib/pipeline/start_mm_tombstone.test.ts
import { describe, test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  entryExit,
  estPocket,
  makeEndmill,
  planTools,
  ringFeedFactor,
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
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

const isl = (cx = 50, cy = 50, r = 15) => ({
  perim_mm: Math.round(2 * Math.PI * r * 1000) / 1000,
  bbox_mm: [cx - r, cy - r, cx + r, cy + r],
  start_mm: [cx + r, cy],
  outward_mm: [1, 0],
});

// Rect 80x60 outer centred (50,50), island R15 centred —
// the winding_tombstone admissible form.
const base = (): Record<string, unknown> => ({
  area_mm2: 4800 - Math.PI * 225,
  perimeter_mm: 280,
  min_width_mm: 60,
  depth_mm: 3,
  corner_angles_deg: [90, 90, 90, 90],
  bbox_mm: [10, 20, 90, 80],
  shrink: 8,
  loop_count: 1,
  notches: [],
  island_count: 1,
  islands: [isl()],
  start_mm: [10, 20],
  winding_ccw: true,
});

// Zero-descriptor merge side: only the folded field moves.
const zero = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  area_mm2: 0,
  perimeter_mm: 0,
  bbox_mm: [40, 40, 60, 60],
  ...extra,
});

const price = (est: Record<string, unknown>): number =>
  estPocket(
    {
      layer: "POCKET_D3.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 3,
      est,
    } as PlanInputLayer,
    tool,
    st,
    null,
    0,
    0,
  );

const entry = (op: string, est: Record<string, unknown>, dia = 6.35): AssignedEntry =>
  ({
    layer: "L",
    operation: op,
    tool: makeEndmill(dia, st),
    tool_id: `EM${dia}`,
    kind: "endmill",
    note: "",
    seconds: 100,
    allowance_mm: 0,
    overcut_mm_per_side: 0,
    depends_on_entry: null,
    _L: {
      layer: "L",
      operation: op,
      start_depth: 0,
      cut_depth: 1,
      est,
    },
  }) as AssignedEntry;

const ISLAND = 84.86490747624941;
const MRR_NO_START = 63.92243639031885;

describe("start_mm tombstone (V4.26 startmmresurrect)", () => {
  test("merge island differing start tombstones: A/B/A never resurrects", () => {
    const e = base();
    mergeLayerEstimate(
      e as never,
      zero({ start_mm: [90, 80], winding_ccw: true, islands: [], island_count: 0 }) as never,
    );
    expect(e.start_mm).toBeNull();
    expect(price(e)).toBeCloseTo(MRR_NO_START, 6);
    // Cross-shift: a later agreeing-with-first side does
    // not resurrect the common start.
    mergeLayerEstimate(
      e as never,
      zero({ start_mm: [10, 20], winding_ccw: true, islands: [], island_count: 0 }) as never,
    );
    expect(e.start_mm).toBeNull();
    expect(price(e)).toBeCloseTo(MRR_NO_START, 6);
    // A/B/C: the third side's start is not the common start.
    const f = base();
    mergeLayerEstimate(f as never, zero({ start_mm: [90, 80], winding_ccw: true }) as never);
    mergeLayerEstimate(f as never, zero({ start_mm: [90, 20], winding_ccw: true }) as never);
    expect(f.start_mm).toBeNull();
    expect(price(f)).toBeCloseTo(MRR_NO_START, 6);
  });

  test("merge island hostile/null start tombstones, either side", () => {
    for (const bad of ["x", 42, [NaN, 20], [1e9, 20], null]) {
      const e = base();
      mergeLayerEstimate(e as never, zero({ start_mm: bad, winding_ccw: true }) as never);
      expect(e.start_mm).toBeNull();
      expect(price(e)).toBeCloseTo(MRR_NO_START, 6);
    }
    // Hostile first side does not heal from a proven side.
    const h = base();
    h.start_mm = "x";
    mergeLayerEstimate(h as never, zero({ start_mm: [10, 20], winding_ccw: true }) as never);
    expect(h.start_mm).toBeNull();
    expect(price(h)).toBeCloseTo(MRR_NO_START, 6);
    // Tombstone survives JSON round-trip + a proven side.
    const t = base();
    t.start_mm = null;
    const round = JSON.parse(JSON.stringify(t)) as Record<string, unknown>;
    expect(round.start_mm).toBeNull();
    mergeLayerEstimate(round as never, zero({ start_mm: [10, 20], winding_ccw: true }) as never);
    expect(round.start_mm).toBeNull();
    expect(price(round)).toBeCloseTo(MRR_NO_START, 6);
  });

  test("merge island absent-first copies the proven start (winding mirror)", () => {
    const e = base();
    delete e.start_mm;
    mergeLayerEstimate(
      e as never,
      zero({ start_mm: [10, 20], winding_ccw: true, islands: [], island_count: 0 }) as never,
    );
    expect(e.start_mm).toEqual([10, 20]);
    expect(price(e)).toBeCloseTo(ISLAND, 6);
  });

  test("layout stands null/hostile start untranslated, shifts proven exact", () => {
    const config = {
      clamp_margin_mm: 15,
      material: null,
      cut_direction: null,
      web_min_mm: 5,
      pin_clearance_mm: 3,
      pin_diameter_mm: 6,
      toolplan: CFG,
    } as never;
    const run = (start: unknown) => {
      const est: Record<string, unknown> = {
        area_mm2: 9600,
        perimeter_mm: 400,
        min_width_mm: 80,
        depth_mm: 5,
        bbox_mm: [0, 0, 120, 80],
        shrink: 8,
        loop_count: 1,
        notches: [],
      };
      if (start !== undefined) est.start_mm = start;
      const job = {
        flags: [],
        parts: [
          {
            name: "P01",
            footprint_mm: [120, 80],
            z_top: 10,
            stock: { x_min: 0, y_min: 0, x_max: 120, y_max: 80, z_min: 0, z_max: 10 },
            holes: [],
          },
        ],
        layers: [
          {
            layer: "P01__POCKET",
            part: "P01",
            operation: "pocket",
            start_depth: 0,
            cut_depth: 5,
            segment_count: 4,
            est,
          },
        ],
      } as never;
      const dir = jobDirFromPath(mkdtempSync(join(tmpdir(), "startmm-")));
      const out = layout({ config, dir, kernel: null } as never, job, {});
      return out.layers[0]!.est as Record<string, unknown>;
    };
    // Proven start shifts by the placement (+15/+15 margin).
    expect(run([0, 0]).start_mm).toEqual([15, 15]);
    expect(run(undefined).start_mm).toBeUndefined();
    // Tombstone stands null, never throws or resurrects.
    expect(run(null).start_mm).toBeNull();
    // Hostile stands verbatim (consumers refuse it as
    // today), never corrupted into a shifted pseudo-pair.
    expect(run("x").start_mm).toBe("x");
    expect(run([NaN, 0]).start_mm).toEqual([NaN, 0]);
  });

  test("capped lead-in refuses null start: full ramp, never throws", () => {
    const st2 = toolplanSettings({
      feed_mm_s: 30,
      plunge_mm_s: 10,
      standard_endmills_in: [0.25],
      standard_endmills_mm: [],
      tabs: { enabled: false, count: 4, length_mm: 5, thickness_mm: 3 },
    } as never);
    const rect = (x0: number, y0: number, x1: number, y1: number) => [
      [
        ["L", x0, y0, x1, y0],
        ["L", x1, y0, x1, y1],
        ["L", x1, y1, x0, y1],
        ["L", x0, y1, x0, y0],
      ],
    ];
    const prof = (part: string, bbox: number[], start: unknown, outline: unknown) => {
      const est: Record<string, unknown> = {
        perimeter_mm: 180,
        depth_mm: 10,
        loop_count: 1,
        bbox_mm: bbox,
        outward_mm: [1, 0],
        outline_segs: outline,
      };
      if (start !== undefined) est.start_mm = start;
      return {
        layer: `${part}__PROFILE_THRU`,
        operation: "profile",
        part,
        start_depth: 0,
        cut_depth: 10,
        est,
      };
    };
    const seconds = (start: unknown) => {
      const layers = [
        prof("P01_P01", [0, 0, 50, 40], start, rect(0, 0, 50, 40)),
        prof("P02_P02", [60, 0, 100, 40], [100, 20], rect(60, 0, 100, 40)),
      ] as never[];
      const r = planTools(
        layers,
        st2,
        { P01_P01: 40, P02_P02: 40 },
        { P01_P01: 10, P02_P02: 10 },
        { P01_P01: 6.35, P02_P02: 6.35 },
        { placed: true },
      );
      expect(r.error).toBeNull();
      return r.plans[0]!.layers.find((l) => l.layer === "P01_P01__PROFILE_THRU")!.seconds;
    };
    // Neighbour at x=60 caps the proven anchor (39.0);
    // absent/null/hostile price the full ramp (39.3).
    expect(seconds([50, 20])).toBe(39.0);
    expect(seconds(undefined)).toBe(39.3);
    expect(seconds(null)).toBe(39.3);
    expect(seconds("x")).toBe(39.3);
  });

  test("stored-filled gate admits null start as absent (ledge centre)", () => {
    const d1880 = (extra: Record<string, unknown> = {}) => ({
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
    });
    for (const extra of [{}, { start_mm: null }]) {
      const ee = entryExit(entry("pocket", d1880(extra), 9.525))!;
      expect(ee.entry).toEqual([94.025, 92.325]);
      expect(ee.exit).toEqual([94.025, 77.275]);
    }
    // A proven/hostile start record is not the stored form:
    // centroid stands, as today.
    for (const extra of [{ start_mm: [27.525, 27.525] }, { start_mm: "x" }]) {
      const ee = entryExit(entry("pocket", d1880(extra), 9.525))!;
      expect(ee.entry).toEqual([94.025, 77.275]);
    }
  });

  test("pins: agreeing/absent-side island merge prices exactly as before", () => {
    // Agreeing start stands.
    const a = base();
    mergeLayerEstimate(
      a as never,
      zero({ start_mm: [10, 20], winding_ccw: true, islands: [], island_count: 0 }) as never,
    );
    expect(a.start_mm).toEqual([10, 20]);
    expect(price(a)).toBeCloseTo(ISLAND, 6);
    // Absent incoming (production non-island pocket form):
    // the proven start stands, post-hoc completes the rest.
    const e = base();
    mergeLayerEstimate(e as never, zero() as never);
    expect(e.start_mm).toEqual([10, 20]);
    expect(price(e)).toBeCloseTo(ISLAND, 6);
    // Absent both sides stays absent.
    const n = base();
    delete n.start_mm;
    mergeLayerEstimate(n as never, zero({ winding_ccw: true }) as never);
    expect(n.start_mm).toBeUndefined();
    expect(price(n)).toBeCloseTo(MRR_NO_START, 6);
    // Null/absent/hostile single records refuse identically.
    for (const s of [null, "x", [NaN, 20], [1e9, 20], [50, 50]]) {
      const h = base();
      h.start_mm = s;
      expect(price(h)).toBeCloseTo(MRR_NO_START, 6);
    }
  });

  test("pins: profile/facing first-anchor scalar stands, absent-first absent", () => {
    for (const op of ["profile", "facing"]) {
      const e: Record<string, unknown> = {
        area_mm2: 6000,
        perimeter_mm: 320,
        bbox_mm: [0, 0, 100, 60],
        start_mm: [0, 0],
        outward_mm: [0, -1],
        offset_mm: [-1, -1],
      };
      mergeLayerEstimate(
        e as never,
        {
          area_mm2: 3000,
          perimeter_mm: 220,
          bbox_mm: [110, 0, 160, 60],
          start_mm: [110, 0],
          outward_mm: [0, -1],
          offset_mm: [-1, -1],
        } as never,
      );
      // First contour's anchor: differing incoming is the
      // second contour, expected, never a tombstone.
      expect(e.start_mm).toEqual([0, 0]);
      expect(entryExit(entry(op, e))).not.toBeNull();
      // Absent-first: the second contour's anchor is not
      // copied as the entry; centroid stands.
      const a: Record<string, unknown> = {
        area_mm2: 6000,
        perimeter_mm: 320,
        bbox_mm: [0, 0, 100, 60],
      };
      mergeLayerEstimate(
        a as never,
        {
          area_mm2: 3000,
          perimeter_mm: 220,
          bbox_mm: [110, 0, 160, 60],
          start_mm: [110, 0],
          outward_mm: [0, -1],
        } as never,
      );
      expect(a.start_mm).toBeUndefined();
      expect(entryExit(entry(op, a))).toEqual({ entry: [80, 30], exit: [80, 30] });
      // Null start refuses to the centroid, as absent.
      const t: Record<string, unknown> = {
        area_mm2: 6000,
        perimeter_mm: 320,
        bbox_mm: [0, 0, 100, 60],
        start_mm: null,
        outward_mm: [0, -1],
      };
      expect(entryExit(entry(op, t))).toEqual({ entry: [50, 30], exit: [50, 30] });
    }
  });

  test("pins: filled rotation + bay factor read start, null = absent", () => {
    // Two-top filled form, est.start_mm fallback (no
    // loop_rings): BR corner rotates +3.352162 over absent.
    const filled = (start: unknown) => {
      const ledges: [number, number, number, number][] = [
        [74, 36, 76, 40],
        [224, 36, 226, 40],
      ];
      const notches = ledges.map(([x0, y0, x1, y1]) => {
        const w = Math.min(x1 - x0, y1 - y0);
        return {
          width_mm: w,
          mouth_mm: w,
          orig_mm: 2 * Math.max(x1 - x0, y1 - y0) + w,
          bbox_mm: [x0, y0, x1, y1],
        };
      });
      const est: Record<string, unknown> = {
        area_mm2: 11984,
        perimeter_mm: 696,
        min_width_mm: 40,
        depth_mm: 6,
        bbox_mm: [0, 0, 300, 40],
        shrink: 8,
        loop_count: 1,
        notches,
      };
      if (start !== undefined) est.start_mm = start;
      return estPocket(
        { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est } as PlanInputLayer,
        tool,
        st,
      );
    };
    expect(filled([300, 0]) - filled(undefined)).toBeCloseTo(3.3521620360671704, 6);
    expect(filled(null)).toBe(filled(undefined));
    expect(filled("x")).toBe(filled(undefined));
    // Bay rect-corner start: sqrt(2) ring-feed factor;
    // absent/null/mouth starts keep 1.
    const bay = (start: unknown) => {
      const est: Record<string, unknown> = {
        area_mm2: 6039.27,
        perimeter_mm: 315.708,
        bbox_mm: [0, 0, 80, 80],
        shrink: 7.176,
        corner_angles_deg: [90, 90, 90, 90, 90],
        notches: [],
        loop_count: 1,
      };
      if (start !== undefined) est.start_mm = start;
      return ringFeedFactor({
        layer: "X",
        part: "P",
        operation: "pocket",
        start_depth: 0,
        cut_depth: 3,
        est,
      } as PlanInputLayer);
    };
    expect(bay([0, 0])).toBeCloseTo(Math.SQRT2, 12);
    expect(bay(undefined)).toBe(1);
    expect(bay(null)).toBe(1);
    expect(bay([35, 75])).toBe(1);
  });

  test("pins: production-like merged island form is start-inert", () => {
    // Three island pockets sharing a layer: descriptors
    // summed, angles concatenated, loop_rings per pocket,
    // winding agreeing. Resurrect/absent/null start price
    // identically — production materiality is nil, the
    // tombstone is for the stored/hand seam.
    const merged = (start: unknown) => {
      const e = base();
      e.area_mm2 = (e.area_mm2 as number) * 3;
      e.perimeter_mm = 840;
      e.shrink = 24;
      e.corner_angles_deg = Array(12).fill(90);
      e.loop_count = 3;
      e.island_count = 3;
      e.islands = [isl(), isl(), isl()];
      e.loop_rings = [0, 1, 2].map(() => ({
        perim_mm: 280,
        shrink: 8,
        notches: [],
        collapse_mm: 30,
        start_mm: [10, 20],
      }));
      if (start === undefined) delete e.start_mm;
      else e.start_mm = start;
      return price(e);
    };
    expect(merged([10, 20])).toBeCloseTo(91.492126, 6);
    expect(merged(undefined)).toBe(merged([10, 20]));
    expect(merged(null)).toBe(merged([10, 20]));
  });
});
