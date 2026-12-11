// Profile/filleted shared-step emission
// (v426profilesteprecord, sharedsteprecord §4.2).
//
// Census §0 (battery_v426profilesteprecord_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426profilesteprecord/
// probe.ts; host rect [20,20,80,80], island [55,40,75,60]
// right gap 5, EM6.35 finish, stale min_width 60):
//   - profile-slot triangle sibling base on the wall:
//     generator flies 34, planner admits no dia > 5.01
//     finish without a record (and on this base a hand
//     record is also refused — the planner reader is
//     v426sharedsteprecord, unmerged; emission here +
//     reader there compose at stack);
//   - outer profile containing the host sharing the wall:
//     flies 0 — not a step edge, never emitted;
//   - filleted deeper sibling: expanded wall outline
//     [80,20,140,80] flies 34, floor outline
//     [82,22,138,78] flies 0 — emission must measure the
//     expanded outline, never the floor poly;
//   - arc proving face: tangent face emitted, clip null,
//     partial sibling flies 0 — unprovable in this record
//     shape, stays refused (decision pin below).
// Stored five-job census (read-only): 0 island records in
// any stored job — production delta zero; THROUGH_CUT
// profile layers exist (machined/eight_parts/kookabus)
// but carry no island host. Form is classifier-emitted /
// stored-hand, as wall_gap_mm.
//
// Run: bun test lib/pipeline/shared_step_profile.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import {
  islandWallGapMm,
  islandWallGapFaceMm,
  islandWallGapClipMm,
} from "./classify.ts";
import {
  islandStepPairsMm,
  profileFilletedStepRegions,
  type SharedStepRegion,
} from "./shared_step_regions.ts";
import type { ClassSeg, Pt } from "../geometry/index.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 10,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.375, 0.25, 0.1875],
  standard_endmills_mm: [],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);

type Bbox = [number, number, number, number];
// Proving face as classify emits it (outer loop order),
// island centre, other_gap for the census host.
const FACE: Bbox = [80, 80, 80, 20];
const CENTRE: Pt = { x: 65, y: 50 };
const OTHER = 20;
const pts = (list: [number, number][]): Pt[] =>
  list.map(([x, y]) => ({ x, y }));
const region = (
  poly: [number, number][],
  innerPolys: [number, number][][] = [],
): SharedStepRegion => ({ poly: pts(poly), innerPolys: innerPolys.map(pts) });
const TRI = region([[80, 20], [80, 80], [140, 50]]);

describe("emission: profile/filleted regions prove shared-step pairs", () => {
  test("profile-slot triangle: a pair proves extent >= 1.34 with span margin", () => {
    const pairs = islandStepPairsMm(FACE, OTHER, CENTRE, [TRI]);
    expect(pairs).not.toBeNull();
    // Attaining interval y 40..60; margin toolR + dx = 5.76
    // at gap 5 / EM6.35 (sharedsteprecord proof shape).
    expect(pairs!.some(([, y1, , y2, extent, other]) =>
      extent >= 1.34 && other >= 6.34 &&
      Math.min(y1, y2) <= 40 - 5.76 && Math.max(y1, y2) >= 60 + 5.76,
    )).toBe(true);
    // Every pair lies on the face line x=80, inside its span.
    for (const [x1, y1, x2, y2] of pairs!) {
      expect(Math.abs(x1 - 80)).toBeLessThan(0.01);
      expect(Math.abs(x2 - 80)).toBeLessThan(0.01);
      expect(Math.min(y1, y2)).toBeGreaterThanOrEqual(20 - 0.01);
      expect(Math.max(y1, y2)).toBeLessThanOrEqual(80 + 0.01);
    }
  });

  test("filleted expanded outline: full-face pair, extent capped, not invented", () => {
    const pairs = islandStepPairsMm(FACE, OTHER, CENTRE, [
      region([[80, 20], [140, 20], [140, 80], [80, 80]]),
    ]);
    expect(pairs).not.toBeNull();
    // Widest pair: inset 0.5 (extent at the exact face ends
    // rides the sibling's side edge, boundary-ambiguous, so
    // the full-span pair is dominated — conservative).
    const full = pairs!.find(([, y1, , y2]) =>
      Math.min(y1, y2) <= 20.51 && Math.max(y1, y2) >= 79.49);
    expect(full).toBeDefined();
    // Extent capped at 20 less 0.1 slack, never the 60 mm
    // bbox depth and never past the expanded outline.
    expect(full![4]).toBeCloseTo(19.9, 3);
    expect(full![5]).toBe(OTHER);
  });

  test("filleted floor outline emits nothing (edge not on the face)", () => {
    expect(islandStepPairsMm(FACE, OTHER, CENTRE, [
      region([[82, 22], [138, 22], [138, 78], [82, 78]]),
    ])).toBeNull();
  });

  test("outer profile containing the host emits nothing", () => {
    // Silhouette interior is the part: outward extent
    // exits the region at once (generator flies 0).
    expect(islandStepPairsMm(FACE, OTHER, CENTRE, [
      region([[20, 20], [80, 20], [80, 80], [20, 80]]),
    ])).toBeNull();
    expect(islandStepPairsMm(FACE, OTHER, CENTRE, [
      region([[0, 0], [200, 0], [200, 200], [0, 200]]),
    ])).toBeNull();
  });

  test("pentagon slot point-touch null; shallow triangle under need", () => {
    expect(islandStepPairsMm(FACE, OTHER, CENTRE, [
      region([[80, 50], [110, 20], [140, 20], [140, 80], [110, 80]]),
    ])).toBeNull();
    const shallow = islandStepPairsMm(FACE, OTHER, CENTRE, [
      region([[80, 20], [80, 80], [81, 50]]),
    ]);
    expect(shallow === null || shallow.every((p) => p[4] < 1.34)).toBe(true);
  });

  test("sibling island caps extent (x82 proves, x81 under need)", () => {
    const withIsland = (ix: number) => [
      region(
        [[80, 20], [140, 20], [140, 80], [80, 80]],
        [[[ix, 40], [ix + 10, 40], [ix + 10, 60], [ix, 60]]],
      ),
    ];
    const far = islandStepPairsMm(FACE, OTHER, CENTRE, withIsland(82));
    expect(far).not.toBeNull();
    expect(far!.some((p) => p[4] >= 1.34)).toBe(true);
    const near = islandStepPairsMm(FACE, OTHER, CENTRE, withIsland(81));
    expect(near === null || near.every((p) => p[4] < 1.34)).toBe(true);
  });

  test("absent / far / bogus regions and hostile inputs emit nothing", () => {
    expect(islandStepPairsMm(FACE, OTHER, CENTRE, [])).toBeNull();
    expect(islandStepPairsMm(FACE, OTHER, CENTRE, [
      region([[-40, 20], [20, 20], [20, 80], [-40, 80]]),
    ])).toBeNull();
    // Degenerate / non-finite region polys.
    expect(islandStepPairsMm(FACE, OTHER, CENTRE, [
      { poly: pts([[80, 20], [80, 80]]), innerPolys: [] },
    ])).toBeNull();
    expect(islandStepPairsMm(FACE, OTHER, CENTRE, [
      { poly: [{ x: 80, y: 20 }, { x: Number.NaN, y: 80 }, { x: 140, y: 50 }], innerPolys: [] },
    ])).toBeNull();
    // Hostile face / other-gap / centre never invent pairs.
    expect(islandStepPairsMm([80, 20, 80, 20], OTHER, CENTRE, [TRI])).toBeNull();
    expect(islandStepPairsMm(FACE, Number.NaN, CENTRE, [TRI])).toBeNull();
    expect(islandStepPairsMm(FACE, -5, CENTRE, [TRI])).toBeNull();
    expect(islandStepPairsMm(FACE, OTHER, { x: Number.NaN, y: 50 }, [TRI])).toBeNull();
  });

  test("region builder: through-cuts + expanded filleted only", () => {
    const regions = profileFilletedStepRegions({
      throughCutPolys: [pts([[80, 20], [80, 80], [140, 50]]), pts([[0, 0], [1, 1]])],
      filletedDeeper: [
        { expandedPoly: pts([[80, 20], [140, 20], [140, 80], [80, 80]]), innerPolys: [] },
        { expandedPoly: null, innerPolys: [] },
      ],
    });
    expect(regions.length).toBe(2);
    const pairs = islandStepPairsMm(FACE, OTHER, CENTRE, regions);
    expect(pairs).not.toBeNull();
    expect(pairs!.some((p) => p[4] >= 1.34)).toBe(true);
  });
});

// Planner on this base: no record, no rescue — the
// admission reader is sharedsteprecord's; this pin stands
// after the stack union (record absent refuses there too).
function hostLayer(): PlanInputLayer {
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: 3600, min_width_mm: 60,
      perimeter_mm: 240, corner_radius_mm: 0,
      floor_fillet_radius_mm: 2, shrink: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80],
      loop_rings: [{
        perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [],
        bbox_mm: [20, 20, 80, 80] as Bbox,
      }],
      island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: [55, 40, 75, 60] as Bbox,
        start_mm: [75, 50], outward_mm: [1, 0], wall_gap_mm: 5,
        wall_gap_face_mm: FACE, wall_gap_clip_mm: [20, 40, 1, 1],
        loop_index: 0,
      }],
    },
  };
}
function siblingLayer(bbox: Bbox, op: string, area?: number): PlanInputLayer {
  const w = bbox[2] - bbox[0];
  const h = bbox[3] - bbox[1];
  return {
    layer: op === "profile" ? "THROUGH_CUT" : "POCKET_D8.00",
    operation: op as PlanInputLayer["operation"], part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0,
    est: {
      bbox_mm: bbox, loop_count: 1, depth_mm: 8,
      area_mm2: area ?? w * h, perimeter_mm: 2 * (w + h),
      min_width_mm: Math.min(w, h), corner_radius_mm: 0, shrink: 8,
      loop_rings: [{ perim_mm: 2 * (w + h), shrink: 8, collapse_mm: 30, notches: [] }],
    },
  };
}

describe("planner: profile sibling without a record refuses", () => {
  test("triangle slot + no shared_step_mm admits no dia > 5.01", () => {
    const { plans, error } = planTools(
      [hostLayer(), siblingLayer([80, 20, 140, 80], "profile", 1800)],
      st, 200, { P01: 8 },
    );
    expect(error).toBeNull();
    const dias = plans.flatMap((p) => p.layers
      .filter((l) => l.kind === "finish" && l.layer === "POCKET_D4.00")
      .map((l) => p.tools.find((t) => t.id === l.tool_id)!.dia_mm));
    expect(dias.length).toBeGreaterThan(0);
    expect(dias.every((d) => d <= 5.01)).toBe(true);
  });
});

// Arc/tangent proving face decision pin: tangent face,
// clip null — emission gated on the clip record at the
// classify call site, arc form stays refused.
describe("arc proving face: tangent face, clip-less, unprovable", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const outer: ClassSeg[] = [
    line(20, 20, 80, 20),
    { kind: "arc", c: { x: 80, y: 50 }, r: 30, a0: -90, a1: 90 },
    line(80, 80, 20, 80),
    line(20, 80, 20, 20),
  ];
  const island: ClassSeg[] = [
    line(100, 40, 105, 40), line(105, 40, 105, 60),
    line(105, 60, 100, 60), line(100, 60, 100, 40),
  ];
  test("gap attains on the arc; face is tangent; clip is null", () => {
    expect(islandWallGapMm(outer, island)).toBeCloseTo(3.074, 2);
    const face = islandWallGapFaceMm(outer, island);
    expect(face).not.toBeNull();
    // Tangent segment endpoints sit off the arc wall
    // (distance from arc centre != r): a pair segment on
    // this line would not lie on the shared boundary.
    for (const [x, y] of [[face![0], face![1]], [face![2], face![3]]] as const) {
      expect(Math.abs(Math.hypot(x - 80, y - 50) - 30)).toBeGreaterThan(0.001);
    }
    expect(islandWallGapClipMm(outer, island)).toBeNull();
  });
});

// Generator-level pins (§0 first-hand): admitted forms
// fly, refused forms clip — EM6.35 finish, gap 5.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426profilesteprecord");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
type PtT = [number, number];
const poly = (layer: string, list: PtT[]) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${list.length + 1}\n 70\n1\n` +
  [...list, list[0]!].map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
const rect = (l: string, x0: number, y0: number, x1: number, y1: number) =>
  poly(l, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
function fly(name: string, ents: string, layers: PlanInputLayer[]) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 8,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 260, y: 200, thickness: 8 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D4.00",
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[] }[] };
  };
  expect(env.ok).toBe(true);
  return env.toolpaths!.operations[0]!.moves.length;
}
const hostEnts = rect("POCKET_D4.00", 20, 20, 80, 80) +
  rect("POCKET_D4.00", 55, 40, 75, 60);

describe("generator: profile/filleted forms fly / clip as recorded", () => {
  test("profile-slot triangle flies 34; outer profile flies 0", () => {
    expect(fly("profslot",
      hostEnts + poly("THROUGH_CUT", [[80, 20], [80, 80], [140, 50]]),
      [hostLayer(), siblingLayer([80, 20, 140, 80], "profile", 1800)])).toBe(34);
    expect(fly("profouter",
      hostEnts + rect("THROUGH_CUT", 20, 20, 80, 80),
      [hostLayer(), siblingLayer([20, 20, 80, 80], "profile")])).toBe(0);
  });
  test("filleted expanded outline flies 34; floor outline flies 0", () => {
    expect(fly("fillexp",
      hostEnts + rect("POCKET_D8.00", 80, 20, 140, 80),
      [hostLayer(), siblingLayer([80, 20, 140, 80], "pocket")])).toBe(34);
    expect(fly("fillfloor",
      hostEnts + rect("POCKET_D8.00", 82, 22, 138, 78),
      [hostLayer(), siblingLayer([82, 22, 138, 78], "pocket")])).toBe(0);
  });
});
