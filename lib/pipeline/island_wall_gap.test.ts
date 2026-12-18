// L-notch true island-wall gap (finishclipprice §4.1,
// v426notchgap).
//
// The classifier folded the island BBOX side gap into
// min_width. At a reentrant wall the bbox gap overstates the
// true island-to-wall gap, so the planner admits a finish
// tool whose outermost ring the generator clips by the island
// (finish_clipped_by_island: ring-island gap < toolR - 0.01,
// i.e. true gap < dia - 0.01) — the whole loop's finish is
// skipped, wall and island contours alike, but the live plan
// prices it.
//
// Measured §0 (battery_v426notchgap_2026-12-09.log, probe
// ~/workspace/tmp-scratch/v426notchgap/probe.ts): L outer
// (0,0)(70,0)(70,70)(44,70)(44,44)(0,44), island rect
// (14,18)-(54,38). Bbox island gap 14 (left side), true gap 6
// (island top y38 to the notch face y44), pocketNarrowestGap
// 26, so min_width folds to 14. Live planTools on base:
// finishVariant rough EM9.53 -> finish EM6.35 priced 28.600 s;
// bull-nose fillet R2 pair BR9.53R2.00 / BR6.35R2.00 priced
// 28.600 s in every plan. Generator (toolpathsEnvelope, the
// finish-variant plan as stored): finish entry moves 0,
// skipped finish_clipped_by_island — the 28.600 s is phantom.
// EM4.76 (dia < gap) flies.
//
// The fix: the classifier emits the true gap as
// islands[].wall_gap_mm and folds it into min_width, and the
// planner refuses a finish (finishVariant / bull-nose pair)
// whose diameter the true gap clips, mirroring the generator
// rule dia > wall_gap + 0.01. These pins carry wall_gap_mm
// with the stale min_width 14 (a stored layer), so the
// planner guard itself is what is pinned, not the fold.
//
// Run: bun test lib/pipeline/island_wall_gap.test.ts
import { describe, test, expect } from "bun:test";
import {
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { islandWallGapMm, islandWallGapFaceMm, islandWallGapClipMm, islandWallGapArcClipMm, islandWallGapArcMm } from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";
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
const st = toolplanSettings(CFG);

// The §0 L-notch layer as the classifier emits it today
// (min_width 14 from the bbox gap), plus wall_gap_mm when
// given. Perimeter 280, area 3756, island perim 120.
function notchLayer(opts: {
  fillet?: number | null;
  wallGap?: number;
  minWidth?: number;
  islandBbox?: [number, number, number, number];
  noLayerBbox?: boolean;
  childOuters?: { bbox_mm: [number, number, number, number]; perimeter_mm: number; shrink: number; start_mm: [number, number] }[];
}): PlanInputLayer {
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
      min_width_mm: opts.minWidth ?? 14,
      corner_radius_mm: 0,
      floor_fillet_radius_mm: opts.fillet ?? null,
      ...(opts.noLayerBbox ? {} : { bbox_mm: [0, 0, 70, 70] as [number, number, number, number] }),
      ...(opts.childOuters ? { child_outers: opts.childOuters } : {}),
      loop_count: 1,
      island_count: 1,
      islands: [
        {
          perim_mm: 120,
          bbox_mm: opts.islandBbox ?? [14, 18, 54, 38],
          start_mm: [54, 28],
          outward_mm: [1, 0],
          ...(opts.wallGap !== undefined ? { wall_gap_mm: opts.wallGap } : {}),
        },
      ],
    },
  };
}

function finishEntries(L: PlanInputLayer) {
  const { plans, error } = planTools([L], st, 70, { P01: 10 });
  expect(error).toBeNull();
  expect(plans.length).toBeGreaterThan(0);
  return plans.flatMap((p) =>
    p.layers
      .filter((l) => l.kind === "finish")
      .map((l) => ({
        plan: p.id,
        tool_id: l.tool_id,
        dia: p.tools.find((t) => t.id === l.tool_id)!.dia_mm,
        seconds: l.seconds,
        note: l.note,
      })),
  );
}

describe("planner: won't-fly island finish is not selected (L-notch)", () => {
  test("finishVariant: no finish dia the true gap clips; a flying finish remains", () => {
    const fin = finishEntries(notchLayer({ wallGap: 6 }));
    // Base: EM6.35 finish priced 28.600 s, generator flies 0.
    expect(fin.filter((f) => f.dia > 6.01)).toEqual([]);
    // Not a blanket ban: EM4.76 fits the 6 mm channel and flies.
    expect(fin.some((f) => f.tool_id === "EM4.76")).toBe(true);
  });

  test("bull-nose fillet pair: no BR dia the true gap clips; a flying pair remains", () => {
    const fin = finishEntries(notchLayer({ fillet: 2, wallGap: 6 }));
    // Base: BR9.53R2.00 / BR6.35R2.00 priced 28.600 s, flies 0.
    expect(fin.filter((f) => f.dia > 6.01)).toEqual([]);
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
  });

  test("bull-nose blocked by the gap: single pass names the uncut fillet", () => {
    // wall_gap 4.5 also clips BR4.76, and R2 fits no smaller
    // bull-nose, so every plan is a single pass and the note
    // must name the island gap (at wall_gap 6 the planner
    // returns only the flying BR4.76 pair).
    const { plans, error } = planTools(
      [notchLayer({ fillet: 2, wallGap: 4.5 })],
      st,
      70,
      { P01: 10 },
    );
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    // No bull-nose finish, and no finish at all above the gap
    // (a flat finishVariant finish at EM3.17 flies and stands).
    for (const p of plans) {
      for (const l of p.layers.filter((x) => x.kind === "finish")) {
        expect(l.tool_id.startsWith("BR")).toBe(false);
        expect(p.tools.find((t) => t.id === l.tool_id)!.dia_mm).toBeLessThanOrEqual(4.51);
      }
    }
    // The single-pass plans name the uncut fillet and the gap.
    const singles = plans.filter((p) => p.layers.length === 1);
    expect(singles.length).toBeGreaterThan(0);
    for (const p of singles) {
      expect(p.layers[0]!.note).toContain("NOT cut");
      expect(p.layers[0]!.note).toContain("island wall gap 4.50");
    }
  });

  test("boundary: wall_gap 6.34 admits EM6.35 (generator flies gap >= dia - 0.01)", () => {
    const fin = finishEntries(notchLayer({ wallGap: 6.34 }));
    expect(fin.some((f) => f.tool_id === "EM6.35")).toBe(true);
  });

  test("boundary: wall_gap 6.30 refuses EM6.35 (generator clips)", () => {
    const fin = finishEntries(notchLayer({ wallGap: 6.3 }));
    expect(fin.filter((f) => f.dia > 6.31)).toEqual([]);
  });

  test("island touching the wall (wall_gap 0): no finish selected at any dia", () => {
    const fin = finishEntries(notchLayer({ wallGap: 0 }));
    expect(fin).toEqual([]);
  });

  test("absent wall_gap_mm: selects as today, never invented", () => {
    const fin = finishEntries(notchLayer({}));
    expect(fin.some((f) => f.tool_id === "EM6.35" && Math.abs(f.seconds - 28.6) < 0.01)).toBe(true);
  });
});

// Bogus hand-written wall_gap_mm (wallgapphantom §4.4,
// v426boguswallgap). The true gap never exceeds the island's
// bbox side gap (the ray from the island's extreme point to
// its bbox side exits the pocket within that gap — the
// classifier's own fold comment), so a wall_gap_mm above the
// bbox gap is geometrically impossible: the record is
// inconsistent and earns no trust beyond the bbox bound.
// Measured §0 (battery_v426boguswallgap_2026-12-10.log, probe
// ~/workspace/tmp-scratch/v426boguswallgap/probe.ts): island
// bbox [5,18,54,38] (bbox gap 5) carrying wall_gap 20, stale
// min_width 14 — base planner selects an EM6.35 finish (priced
// 0 by the estimator's bbox proof; the generator clips it
// whole), exactly the phantom the guard exists to refuse. An
// island record outside the layer bbox, or with a degenerate
// bbox, carrying wall_gap 0 blocks every finish on base —
// hand-written nonsense the estimator already refuses.
// The understated direction is NOT refutable from stored
// fields: wall_gap 0 against a bbox gap of 14 is geometrically
// possible (a reentrant face touching the island), so it is
// trusted exactly as a classifier value — that trust model is
// pinned, not fixed. Classifier values are rounded down 3 dp
// and never overstate the channel.
describe("planner: bogus wall_gap_mm is validated against the bbox", () => {
  test("overstated wall_gap 20 vs bbox gap 5: EM6.35 refused, EM4.76 remains", () => {
    const fin = finishEntries(notchLayer({
      wallGap: 20, islandBbox: [5, 18, 54, 38],
    }));
    expect(fin.filter((f) => f.dia > 5.01)).toEqual([]);
    expect(fin.some((f) => f.tool_id === "EM4.76")).toBe(true);
  });

  test("overstated but bbox gap still wide (20 vs 14): EM6.35 stands", () => {
    // The bbox bound is 14, which clips nothing at EM6.35 —
    // validation clamps to the bound, it does not blanket-ban.
    const fin = finishEntries(notchLayer({ wallGap: 20 }));
    expect(fin.some((f) => f.tool_id === "EM6.35")).toBe(true);
  });

  test("island bbox outside the layer bbox, wall_gap 0: record refused", () => {
    const fin = finishEntries(notchLayer({
      wallGap: 0, islandBbox: [100, 18, 140, 38],
    }));
    expect(fin.some((f) => f.tool_id === "EM6.35")).toBe(true);
  });

  test("degenerate island bbox, wall_gap 0: record refused", () => {
    const fin = finishEntries(notchLayer({
      wallGap: 0, islandBbox: [54, 18, 14, 38],
    }));
    expect(fin.some((f) => f.tool_id === "EM6.35")).toBe(true);
  });

  test("understated wall_gap 0 vs bbox gap 14: trusted (unrefutable)", () => {
    // A reentrant face can truly touch the island inside a
    // wide bbox gap; no stored field refutes the value.
    const fin = finishEntries(notchLayer({ wallGap: 0 }));
    expect(fin).toEqual([]);
  });
});

// Absent wall_gap_mm narrow bbox gap (boguswallgap §4.2 +
// loopislandplanner §4.4, v426absentwallgapplanner). A
// pre-field / hand stored layer carries no wall_gap_mm and
// a stale min_width, but its island bbox still proves the
// clip: the true gap never exceeds the bbox side gap, and
// estFinish's bbox proof already prices the selected
// finish at 0. Measured §0 (probe
// ~/workspace/tmp-scratch/v426absentwallgapplanner/probe.ts):
// island bbox [5,18,54,38] (bbox gap 5), stale min_width 14,
// no wall_gap_mm — base planner selects EM6.35 finish priced
// 0.000 (generator clips it whole); recorded wall_gap 5
// refuses EM6.35 and EM4.76 flies. Bull-nose fillet R2:
// BR9.53R2.00 / BR6.35R2.00 selected priced 0. The guard
// mirrors the estimator's bbox proof, hairline bound
// included: a bbox gap <= 0.01 proves nothing (gap +
// thickness < 0.01 escapes the ring, thickness unrecorded),
// a degenerate / outside island record proves nothing, and
// with no usable layer bbox there is nothing to prove
// against — those forms select as today. A legit absent
// wide gap (bbox 14) selects EM6.35 at 28.6 s, pinned
// above. Invalid wall_gap_mm (NaN / negative) is no usable
// record and does not block the bbox proof, exactly as in
// estFinish. The bull-nose refusal note names the bbox
// source — it must not call a bbox bound a wall gap.
describe("planner: absent wall_gap_mm narrow bbox gap refuses the clipped finish", () => {
  test("absent, bbox gap 5, stale min_width: EM6.35 refused, EM4.76 remains", () => {
    const fin = finishEntries(notchLayer({ islandBbox: [5, 18, 54, 38] }));
    // Base: EM6.35 finish selected, priced 0.000.
    expect(fin.filter((f) => f.dia > 5.01)).toEqual([]);
    expect(fin.some((f) => f.tool_id === "EM4.76")).toBe(true);
  });

  test("boundary: absent bbox gap 6.30 refuses EM6.35, 6.34 admits it", () => {
    const refused = finishEntries(notchLayer({ islandBbox: [6.3, 18, 54, 38] }));
    expect(refused.filter((f) => f.dia > 6.31)).toEqual([]);
    const admitted = finishEntries(notchLayer({ islandBbox: [6.34, 18, 54, 38] }));
    expect(admitted.some((f) => f.tool_id === "EM6.35")).toBe(true);
  });

  test("invalid wall_gap_mm (NaN / negative) does not block the bbox proof", () => {
    for (const wallGap of [Number.NaN, -3]) {
      const fin = finishEntries(notchLayer({ wallGap, islandBbox: [5, 18, 54, 38] }));
      expect(fin.filter((f) => f.dia > 5.01)).toEqual([]);
      expect(fin.some((f) => f.tool_id === "EM4.76")).toBe(true);
    }
  });

  test("hairline bbox gap (0 / 0.004): proves nothing, EM6.35 stands", () => {
    for (const x of [0, 0.004]) {
      const fin = finishEntries(notchLayer({ islandBbox: [x, 18, 54, 38] }));
      expect(fin.some((f) => f.tool_id === "EM6.35" && Math.abs(f.seconds - 28.6) < 0.01)).toBe(true);
    }
  });

  test("degenerate / outside island bbox, absent wall_gap: record refused", () => {
    for (const islandBbox of [[54, 18, 14, 38], [100, 18, 140, 38]] as [number, number, number, number][]) {
      const fin = finishEntries(notchLayer({ islandBbox }));
      expect(fin.some((f) => f.tool_id === "EM6.35")).toBe(true);
    }
  });

  test("no usable layer bbox, absent wall_gap: selects as today", () => {
    const fin = finishEntries(notchLayer({ islandBbox: [5, 18, 54, 38], noLayerBbox: true }));
    expect(fin.some((f) => f.tool_id === "EM6.35")).toBe(true);
  });

  test("child-hosted island, absent wall_gap: parent finish stands", () => {
    // Island inside a valid child outer; its merged bbox
    // gap is 5, but estFinish subtracts only the child and
    // the parent finish flies (18.3 s) — the planner guard
    // must not refuse it (loopislandchildclip host rule).
    const fin = finishEntries(notchLayer({
      islandBbox: [5, 28, 20, 42],
      childOuters: [{ bbox_mm: [2, 20, 30, 50], perimeter_mm: 116, shrink: 6.283, start_mm: [30, 35] }],
    }));
    expect(fin.some((f) => f.tool_id === "EM6.35")).toBe(true);
  });

  test("bull-nose fillet R2, absent bbox gap 5: clipped BR dias refused", () => {
    const fin = finishEntries(notchLayer({ fillet: 2, islandBbox: [5, 18, 54, 38] }));
    // Base: BR9.53R2.00 / BR6.35R2.00 selected, priced 0.
    expect(fin.filter((f) => f.dia > 5.01)).toEqual([]);
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
  });

  test("bull-nose blocked by absent bbox gap 4.5: single pass names the bbox source", () => {
    const { plans, error } = planTools(
      [notchLayer({ fillet: 2, islandBbox: [4.5, 18, 54, 38] })],
      st, 70, { P01: 10 },
    );
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    for (const p of plans) {
      for (const l of p.layers.filter((x) => x.kind === "finish")) {
        expect(l.tool_id.startsWith("BR")).toBe(false);
        expect(p.tools.find((t) => t.id === l.tool_id)!.dia_mm).toBeLessThanOrEqual(4.51);
      }
    }
    const singles = plans.filter((p) => p.layers.length === 1);
    expect(singles.length).toBeGreaterThan(0);
    for (const p of singles) {
      expect(p.layers[0]!.note).toContain("NOT cut");
      expect(p.layers[0]!.note).toContain("island bbox gap 4.50");
      expect(p.layers[0]!.note).toContain("no usable wall_gap_mm");
    }
  });
});

describe("classifier: islandWallGapMm measures the true gap", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const rect = (x0: number, y0: number, x1: number, y1: number): ClassSeg[] => [
    line(x0, y0, x1, y0),
    line(x1, y0, x1, y1),
    line(x1, y1, x0, y1),
    line(x0, y1, x0, y0),
  ];

  test("L-notch: true gap 6 where the bbox gap reads 14", () => {
    const pts: [number, number][] = [[0, 0], [70, 0], [70, 70], [44, 70], [44, 44], [0, 44]];
    const outer = pts.map((p, i) => line(p[0], p[1], pts[(i + 1) % 6]![0], pts[(i + 1) % 6]![1]));
    expect(islandWallGapMm(outer, rect(14, 18, 54, 38))).toBeCloseTo(6, 9);
  });

  test("rect island: gap is the side gap", () => {
    expect(islandWallGapMm(rect(0, 0, 60, 60), rect(35, 20, 55, 40))).toBeCloseTo(5, 9);
  });

  test("offset circles: interior-interior arc minimum", () => {
    const outer: ClassSeg[] = [{ kind: "circle", c: { x: 0, y: 0 }, r: 30 }];
    const island: ClassSeg[] = [{ kind: "circle", c: { x: 15, y: 0 }, r: 10 }];
    expect(islandWallGapMm(outer, island)).toBeCloseTo(5, 3);
  });

  test("island touching the wall: gap 0", () => {
    expect(islandWallGapMm(rect(0, 0, 60, 60), rect(40, 20, 60, 40))).toBe(0);
  });
});

// Proving face (wallgapphantom §4.1, v426wallgapface): the
// outer line segment attaining the true gap, emitted as
// islands[].wall_gap_face_mm so the estimator's step guard
// can tell a sibling sharing that wall from one reaching
// the island on another wall. No line attaining the gap
// (arc/circle proving wall) emits the tangent segment at
// the proving point (v426arcwallface, below).
describe("classifier: islandWallGapFaceMm names the proving face", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const rect = (x0: number, y0: number, x1: number, y1: number): ClassSeg[] => [
    line(x0, y0, x1, y0),
    line(x1, y0, x1, y1),
    line(x1, y1, x0, y1),
    line(x0, y1, x0, y0),
  ];

  test("L-notch: the y=44 face, not the tied x=44 corner face", () => {
    // Both reentrant faces sit 6 from the island top; the
    // longer y=44 segment is the channel the ring clips
    // along, so the tie goes to it.
    const pts: [number, number][] = [[0, 0], [70, 0], [70, 70], [44, 70], [44, 44], [0, 44]];
    const outer = pts.map((p, i) => line(p[0], p[1], pts[(i + 1) % 6]![0], pts[(i + 1) % 6]![1]));
    expect(islandWallGapFaceMm(outer, rect(14, 18, 54, 38))).toEqual([44, 44, 0, 44]);
  });

  test("rect island: the right wall attains the side gap", () => {
    expect(islandWallGapFaceMm(rect(0, 0, 60, 60), rect(35, 20, 55, 40)))
      .toEqual([60, 0, 60, 60]);
  });

  // Curved/poly proving wall (wallgapface §4.2,
  // v426arcwallface): no line attains the gap, so no face was
  // emitted and the estimator's reaching guard priced whenever
  // a qualifying sibling reached within a diameter of the
  // island — circular pocket R30 / island R10 east gap 6,
  // deeper pocket west of the island flies 0 clipped, base
  // est 18.694 phantom (probe ~/workspace/tmp-scratch/
  // v426arcwallface/probe.ts). The face for a curved/poly
  // wall is the tangent segment at the proving point (the
  // outer-boundary point attaining the gap), 2 mm long: a
  // step edge can rescue the channel only by sharing the
  // boundary at that point, so only a sibling whose bbox
  // reaches the tangent segment can be sharing it.
  test("offset circles: tangent segment at the proving point", () => {
    const outer: ClassSeg[] = [{ kind: "circle", c: { x: 0, y: 0 }, r: 30 }];
    const island: ClassSeg[] = [{ kind: "circle", c: { x: 15, y: 0 }, r: 10 }];
    const face = islandWallGapFaceMm(outer, island)!;
    expect(face).not.toBeNull();
    expect(face[0]).toBeCloseTo(30, 3);
    expect(face[1]).toBeCloseTo(-1, 3);
    expect(face[2]).toBeCloseTo(30, 3);
    expect(face[3]).toBeCloseTo(1, 3);
  });

  test("arc proving wall: tangent segment at the proving point", () => {
    const outer: ClassSeg[] = [
      { kind: "arc", c: { x: 0, y: 0 }, r: 30, a0: -90, a1: 90 },
      line(0, 30, -20, 30), line(-20, 30, -20, -30), line(-20, -30, 0, -30),
    ];
    const face = islandWallGapFaceMm(outer, [{ kind: "circle", c: { x: 15, y: 0 }, r: 10 }])!;
    expect(face).not.toBeNull();
    expect(face[0]).toBeCloseTo(30, 3);
    expect(face[1]).toBeCloseTo(-1, 3);
    expect(face[2]).toBeCloseTo(30, 3);
    expect(face[3]).toBeCloseTo(1, 3);
  });

  test("poly proving wall: tangent segment at the proving point", () => {
    const outer: ClassSeg[] = [{
      kind: "poly",
      pts: [{ x: 30, y: 0 }, { x: 0, y: 30 }, { x: -30, y: 0 }, { x: 0, y: -30 }],
    }];
    const face = islandWallGapFaceMm(outer, rect(19, -5, 24, 5))!;
    expect(face).not.toBeNull();
    // Proving point (24.5, 5.5) on the NE edge, tangent along it.
    expect(face[0]).toBeCloseTo(25.207, 2);
    expect(face[1]).toBeCloseTo(4.793, 2);
    expect(face[2]).toBeCloseTo(23.793, 2);
    expect(face[3]).toBeCloseTo(6.207, 2);
  });

  test("island touching the wall: the touched wall is the face", () => {
    expect(islandWallGapFaceMm(rect(0, 0, 60, 60), rect(40, 20, 60, 40)))
      .toEqual([60, 0, 60, 60]);
  });
});

// Attaining interval + trims (wallgapface §4.1,
// v426facesharingexact): [t0, t1, trim0, trim1] along the
// proving face, so the estimator can compare attaining
// island extent against the shared interval shortened by
// toolR at each end instead of pricing every face touch.
describe("classifier: islandWallGapClipMm measures the attaining interval", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const rect = (x0: number, y0: number, x1: number, y1: number): ClassSeg[] => [
    line(x0, y0, x1, y0),
    line(x1, y0, x1, y1),
    line(x1, y1, x0, y1),
    line(x0, y1, x0, y0),
  ];
  const notchOuter = (): ClassSeg[] => {
    const pts: [number, number][] = [[0, 0], [70, 0], [70, 70], [44, 70], [44, 44], [0, 44]];
    return pts.map((p, i) => line(p[0], p[1], pts[(i + 1) % 6]![0], pts[(i + 1) % 6]![1]));
  };

  test("L-notch long island: attaining t 0..30, trims 0 / 1", () => {
    // Face [44,44,0,44]; island top y38 attains for foot
    // x 44..14 (t 0..30). Start end is the reentrant corner
    // (trim 0), end is the right-angle convex corner (1).
    expect(islandWallGapClipMm(notchOuter(), rect(14, 18, 54, 38)))
      .toEqual([0, 30, 0, 1]);
  });

  test("L-notch short island: attaining t 6..30", () => {
    expect(islandWallGapClipMm(notchOuter(), rect(14, 18, 38, 38)))
      .toEqual([6, 30, 0, 1]);
  });

  test("rect right wall: attaining t 20..40, trims 1 / 1", () => {
    expect(islandWallGapClipMm(rect(0, 0, 60, 60), rect(35, 20, 55, 40)))
      .toEqual([20, 40, 1, 1]);
  });

  test("offset circles: no face, no clip interval", () => {
    const outer: ClassSeg[] = [{ kind: "circle", c: { x: 0, y: 0 }, r: 30 }];
    const island: ClassSeg[] = [{ kind: "circle", c: { x: 15, y: 0 }, r: 10 }];
    expect(islandWallGapClipMm(outer, island)).toBeNull();
  });

  test("CW outer loop: same interval and trims", () => {
    const cw = [...notchOuter()].reverse().map((sg) =>
      sg.kind === "line" ? line(sg.p2.x, sg.p2.y, sg.p1.x, sg.p1.y) : sg);
    // Face is now [0,44,44,44]; attaining foot x 14..44.
    expect(islandWallGapFaceMm(cw, rect(14, 18, 54, 38))).toEqual([0, 44, 44, 44]);
    expect(islandWallGapClipMm(cw, rect(14, 18, 54, 38))).toEqual([14, 44, 1, 0]);
  });
});

// Arc-neighbour clip interval (facesharingexact §4.3,
// v426arcclipinterval): a proving line face whose neighbour
// is a tangent convex arc (filleted corner) carries
// islands[].wall_gap_clip_mm [t0, t1, trim0, trim1] so a
// face-sharing sibling whose shortened step interval leaves
// attaining island on the uniform ring tail no longer
// prices (rounded R10 wide island flown 0, est 26.655 ->
// 0; narrow flies 46 priced — est_finish_clip.test.ts).
// Line/line neighbours emit nothing here: that form is
// v426facesharingexact's, stacked before this slice. An
// arc/circle proving wall emits nothing either: a whole-arc
// step edge rescues it (R15 annular flies 10) while a
// partial arc share never overcuts, and stored fields
// cannot distinguish — decision pin, prices as today.
describe("classifier: islandWallGapArcClipMm names the arc-neighbour interval", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc", c: { x: cx, y: cy }, r, a0, a1,
  });
  const rect = (x0: number, y0: number, x1: number, y1: number): ClassSeg[] => [
    line(x0, y0, x1, y0),
    line(x1, y0, x1, y1),
    line(x1, y1, x0, y1),
    line(x0, y1, x0, y0),
  ];
  // Rounded rect 70x70, fillet R, CCW; top face
  // (70-R,70)->(R,70) with arc neighbours both ends.
  const rounded = (R: number): ClassSeg[] => [
    line(R, 0, 70 - R, 0), arc(70 - R, R, R, -90, 0),
    line(70, R, 70, 70 - R), arc(70 - R, 70 - R, R, 0, 90),
    line(70 - R, 70, R, 70), arc(R, 70 - R, R, 90, 180),
    line(0, 70 - R, 0, R), arc(R, R, R, 180, 270),
  ];

  test("rounded R10 wide island: attaining t 1..49, trims 0", () => {
    // R10 >= gap + 0.01: the offset arc meets the face
    // offset line at the face end for every relevant tool.
    expect(islandWallGapArcClipMm(rounded(10), rect(11, 58, 59, 64)))
      .toEqual([1, 49, 0, 0]);
  });

  test("rounded R10 narrow island: attaining t 5..45", () => {
    expect(islandWallGapArcClipMm(rounded(10), rect(15, 58, 55, 64)))
      .toEqual([5, 45, 0, 0]);
  });

  test("one arc neighbour: arc trim 0, sharp line trim 1", () => {
    const outer: ClassSeg[] = [
      line(0, 0, 70, 0), line(70, 0, 70, 60),
      arc(60, 60, 10, 0, 90), line(60, 70, 0, 70), line(0, 70, 0, 0),
    ];
    expect(islandWallGapArcClipMm(outer, rect(11, 58, 59, 64)))
      .toEqual([1, 49, 0, 1]);
  });

  test("small fillet R2: trim coefficient 1 - R/(gap+0.01)", () => {
    // Join trim max(0, toolR-R) for toolR <= gap+0.01 is
    // bounded by (1 - 2/6.01) * toolR, exact coefficient
    // (V4.26 notchwallgapexact; was rounded up to 0.668).
    const clip2 = islandWallGapArcClipMm(rounded(2), rect(11, 58, 59, 64))!;
    expect(clip2.slice(0, 2)).toEqual([9, 57]);
    expect(clip2[2]).toBeCloseTo(1 - 2 / 6.01, 9);
    expect(clip2[3]).toBeCloseTo(1 - 2 / 6.01, 9);
  });

  test("fillet R5: trim coefficient exact (was 0.169 rounded up)", () => {
    const clip5 = islandWallGapArcClipMm(rounded(5), rect(11, 58, 59, 64))!;
    expect(clip5.slice(0, 2)).toEqual([6, 54]);
    expect(clip5[2]).toBeCloseTo(0.16805324459234602, 12);
    expect(clip5[3]).toBeCloseTo(0.16805324459234602, 12);
  });

  test("CW loop order: mirrored face, same interval", () => {
    const cw = [...rounded(10)].reverse().map((sg): ClassSeg =>
      sg.kind === "line" ? line(sg.p2.x, sg.p2.y, sg.p1.x, sg.p1.y) : sg);
    expect(islandWallGapArcClipMm(cw, rect(11, 58, 59, 64)))
      .toEqual([1, 49, 0, 0]);
  });

  test("circle island attaining at a point: point interval", () => {
    const island: ClassSeg[] = [{ kind: "circle", c: { x: 35, y: 60 }, r: 4 }];
    expect(islandWallGapArcClipMm(rounded(10), island)).toEqual([25, 25, 0, 0]);
  });

  test("line/line neighbours: no interval here (facesharingexact form)", () => {
    const pts: [number, number][] = [[0, 0], [70, 0], [70, 70], [44, 70], [44, 44], [0, 44]];
    const outer = pts.map((p, i) => line(p[0], p[1], pts[(i + 1) % 6]![0], pts[(i + 1) % 6]![1]));
    expect(islandWallGapArcClipMm(outer, rect(14, 18, 54, 38))).toBeNull();
    expect(islandWallGapArcClipMm(rect(0, 0, 70, 70), rect(11, 58, 59, 64))).toBeNull();
  });

  test("arc/circle proving wall: no interval, prices as today", () => {
    const outer: ClassSeg[] = [{ kind: "circle", c: { x: 35, y: 35 }, r: 30 }];
    const island: ClassSeg[] = [{ kind: "circle", c: { x: 49, y: 35 }, r: 10 }];
    expect(islandWallGapArcClipMm(outer, island)).toBeNull();
  });

  test("concave arc neighbour: no interval", () => {
    // East neighbour arc centre (60,80) outward of the top
    // face: the offset join bridges, unmodelled.
    const outer: ClassSeg[] = [
      line(0, 0, 70, 0), line(70, 0, 70, 80),
      arc(60, 80, 10, 270, 360), line(60, 70, 10, 70),
      arc(10, 60, 10, 90, 180), line(0, 60, 0, 0),
    ];
    expect(islandWallGapArcClipMm(outer, rect(11, 58, 59, 64))).toBeNull();
  });

  test("degenerate arc neighbour (r 0): no interval", () => {
    const outer = rounded(10);
    outer[3] = arc(60, 70, 0, 0, 90);
    expect(islandWallGapArcClipMm(outer, rect(11, 58, 59, 64))).toBeNull();
  });

  test("out-of-order neighbours: no interval", () => {
    const outer = rounded(10);
    // Swap the two top arcs: neither adjoins its face end.
    [outer[3], outer[5]] = [outer[5]!, outer[3]!];
    expect(islandWallGapArcClipMm(outer, rect(11, 58, 59, 64))).toBeNull();
  });
});

// Proving arc (arcclipinterval §4.1, v426arcsweepextent):
// an arc/circle proving wall carries only the tangent face,
// so a deeper sibling covering the proving point priced
// whether it shared the whole arc (the only share that can
// overcut — arcs are whole-or-never in stepOvercutOffsets;
// annular R15 flies 10) or only part of it (east strip /
// sector flies 0 clipped, est priced). The classifier now
// emits the proving arc [cx, cy, r, a0Deg, sweepDeg] beside
// the tangent face; the estimator proof is pinned in
// est_finish_clip.test.ts. Measured §0 (battery
// _v426arcsweepextent_2026-12-10.log, probes
// ~/workspace/tmp-scratch/v426arcsweepextent/probe{,2}.ts).
describe("classifier: islandWallGapArcMm names the proving arc", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const rect = (x0: number, y0: number, x1: number, y1: number): ClassSeg[] => [
    line(x0, y0, x1, y0),
    line(x1, y0, x1, y1),
    line(x1, y1, x0, y1),
    line(x0, y1, x0, y0),
  ];
  const rounded = (): ClassSeg[] => [
    line(10, 0, 60, 0), { kind: "arc", c: { x: 60, y: 10 }, r: 10, a0: -90, a1: 0 },
    line(70, 10, 70, 60), { kind: "arc", c: { x: 60, y: 60 }, r: 10, a0: 0, a1: 90 },
    line(60, 70, 10, 70), { kind: "arc", c: { x: 10, y: 60 }, r: 10, a0: 90, a1: 180 },
    line(0, 60, 0, 10), { kind: "arc", c: { x: 10, y: 10 }, r: 10, a0: 180, a1: 270 },
  ];

  test("circle proving wall: full sweep record", () => {
    const outer: ClassSeg[] = [{ kind: "circle", c: { x: 50, y: 50 }, r: 30 }];
    const island: ClassSeg[] = [{ kind: "circle", c: { x: 64, y: 50 }, r: 10 }];
    expect(islandWallGapArcMm(outer, island)).toEqual([50, 50, 30, 0, 360]);
  });

  test("sweep > 180 arc proving wall: 270 degree record", () => {
    const outer: ClassSeg[] = [
      { kind: "arc", c: { x: 50, y: 50 }, r: 30, a0: -135, a1: 135 },
      line(50 - 21.213, 50 + 21.213, 50, 50), line(50, 50, 50 - 21.213, 50 - 21.213),
    ];
    const island: ClassSeg[] = [{ kind: "circle", c: { x: 69, y: 50 }, r: 5 }];
    expect(islandWallGapMm(outer, island)).toBeCloseTo(6, 3);
    expect(islandWallGapArcMm(outer, island)).toEqual([50, 50, 30, 225, 270]);
  });

  test("concave arc proving wall (east bite): stored CCW span", () => {
    const outer: ClassSeg[] = [
      line(0, 0, 70, 0), line(70, 0, 70, 20),
      { kind: "arc", c: { x: 70, y: 35 }, r: 15, a0: 90, a1: 270 },
      line(70, 50, 70, 70), line(70, 70, 0, 70), line(0, 70, 0, 0),
    ];
    expect(islandWallGapArcMm(outer, rect(29, 25, 49, 45)))
      .toEqual([70, 35, 15, 90, 180]);
  });

  test("fillet arc proving wall: quarter sweep record", () => {
    // Island c(61.414,61.414) r2 sits 6 from the NE fillet
    // arc along its diagonal, 6.59 from the east/north walls.
    const island: ClassSeg[] = [{ kind: "circle", c: { x: 61.414, y: 61.414 }, r: 2 }];
    expect(islandWallGapArcMm(rounded(), island)).toEqual([60, 60, 10, 0, 90]);
  });

  test("line face with arc neighbours: no arc record (arcclip form)", () => {
    // Top face attains; the arc neighbours are
    // v426arcclipinterval's interval, not this record.
    expect(islandWallGapArcMm(rounded(), rect(11, 58, 59, 64))).toBeNull();
  });

  test("line/line notch face: no arc record, clip interval stands", () => {
    const pts: [number, number][] = [[0, 0], [70, 0], [70, 70], [44, 70], [44, 44], [0, 44]];
    const outer = pts.map((p, i) => line(p[0], p[1], pts[(i + 1) % 6]![0], pts[(i + 1) % 6]![1]));
    expect(islandWallGapArcMm(outer, rect(14, 18, 54, 38))).toBeNull();
    expect(islandWallGapClipMm(outer, rect(14, 18, 54, 38))).toEqual([0, 30, 0, 1]);
  });

  test("poly proving wall: tangent face only, no arc record", () => {
    const outer: ClassSeg[] = [{
      kind: "poly",
      pts: [{ x: 80, y: 50 }, { x: 50, y: 80 }, { x: 20, y: 50 }, { x: 50, y: 20 }],
    }];
    expect(islandWallGapFaceMm(outer, rect(60, 45, 68, 55))).not.toBeNull();
    expect(islandWallGapArcMm(outer, rect(60, 45, 68, 55))).toBeNull();
  });
});
