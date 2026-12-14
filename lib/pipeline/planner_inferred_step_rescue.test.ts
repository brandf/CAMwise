// Planner step-edge rescue for a recorded-but-unattributed
// island clip (recordedgapinfer §4.5, v426stepedgerescueplan).
//
// Census on base 19d97c2 (battery log §0, probe
// ~/workspace/tmp-scratch/v426stepedgerescueplan/probe.ts;
// two R30 loops, island bbox gap 5 / recorded 5 on loop 0,
// deeper rect sibling sharing loop 0's east wall):
//   attributed: EM6.35 partial @30.9, note "clips loop 1
//     of 2", estFinish 30.897 (step guard prices full) —
//     the note is conservative, the ring flies whole
//     (generator 45 moves, no skip; no sibling 11 moves +
//     finish_clipped_by_island, clean loop only).
//   unattributed recorded: EM6.35 refused whole (max
//     EM4.76 at gap 5; EM3.17 at gap 4.5), est 30.897 full
//     — even with a hand shared_step_mm record, which no
//     planner code reads on base (zero readers).
//   absent wall_gap: EM6.35 admitted @30.9 plain, est full
//     (absentwallgapplanner's arm, untouched here).
// The attributed rescue is sharedsteprecord's surface
// (DONE awaiting stack, not in this tree) and stays
// byte-identical here; this slice is the inferred-host
// arm: loop_index absent, host proven by unique ring-bbox
// containment + recorded-gap consistency, rescue proven
// by islands[].shared_step_mm pairs beside a qualifying
// deeper/profile sibling. estFinish needs no change: the
// unattributed form already prices full, which is the
// rescued flown price.
//
// Fix round (verifier §5.1, phantom rescue): the proving
// segment was never validated as attaining the recorded
// gap — a wrong-side face + west pair/sibling, a shifted
// x=84 face/pair/sibling, and a reentrant gap 2 << side
// gap 4.5 with an east pair all rescued @30.9 while the
// real channel still clipped. The proving segment is now
// validated before the pair proof (recorded face under
// estFinish's validFace semantics, invalid face refuses
// rather than falling back; no face requires sideGap -
// gap within 3dp rounding); east-face, reentrant-face and
// rounding controls still rescue.
//
// Generator span boundary (probe2.ts): a rect sibling
// sharing the east wall rescues only when the shared
// segment extends >= toolR + stepover (5.715 at EM6.35)
// past the island's projection each end (margin 5.7
// clips, 5.8 flies) and its extent >= dia - 0.01 - gap
// (extent 1 clips, 1.34 flies at gap 5).
//
// Run: bun test lib/pipeline/planner_inferred_step_rescue.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  planTools,
  toolplanSettings,
  estFinish,
  makeEndmill,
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
const st = toolplanSettings(CFG);

type Bbox = [number, number, number, number];
type Pair = [number, number, number, number, number, number];
const ring = (bbox: Bbox) => ({
  perim_mm: 188.496, shrink: 6.283, notches: [], collapse_mm: 30,
  bbox_mm: bbox,
});
// Island bbox east gap 4.5 to loop 0's east wall (x=80);
// recorded gap 4.5, no loop_index unless given. The proven
// pair: the whole east wall segment, extent 20 (cap; sibling
// [80,20,120,80]), other_gap 20.
const PAIR: Pair = [80, 20, 80, 80, 20, 20];
function layer(opts: {
  island?: object;
  est?: Partial<PlanInputLayer["est"]>;
} = {}): PlanInputLayer {
  const isl = {
    perim_mm: 62.832, bbox_mm: [55.5, 40, 75.5, 60] as Bbox,
    start_mm: [75.5, 50] as [number, number],
    outward_mm: [1, 0] as [number, number],
    wall_gap_mm: 4.5, shared_step_mm: [PAIR],
    ...opts.island,
  };
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 2,
    est: {
      perimeter_mm: 376.992, area_mm2: 5340.708, depth_mm: 8,
      min_width_mm: 14, corner_radius_mm: 0,
      floor_fillet_radius_mm: null,
      bbox_mm: [20, 20, 200, 80] as Bbox, loop_count: 2,
      shrink: 12.566,
      loop_rings: [ring([20, 20, 80, 80]), ring([140, 20, 200, 80])],
      island_count: 1, islands: [isl],
      ...opts.est,
    },
  } as PlanInputLayer;
}
function sibling(opts: {
  bbox?: Bbox; operation?: string; floor_z?: number; part?: string;
  layer?: string;
} = {}): PlanInputLayer {
  return {
    layer: opts.layer ?? "POCKET_D12.00",
    operation: opts.operation ?? "pocket", part: opts.part ?? "P01",
    start_depth: 0, cut_depth: 12, floor_z: opts.floor_z ?? 0,
    est: {
      perimeter_mm: 240, area_mm2: 2400, depth_mm: 12,
      min_width_mm: 40, corner_radius_mm: 0,
      bbox_mm: opts.bbox ?? [80, 20, 120, 80],
    },
  } as PlanInputLayer;
}
function finishes(layers: PlanInputLayer[]) {
  const { plans, error } = planTools(layers, st, 70, { P01: 10 });
  expect(error).toBeNull();
  const seen = new Map<string, { tool_id: string; seconds: number; note: string }>();
  for (const p of plans) {
    for (const l of p.layers) {
      if (l.kind === "finish" && l.layer === "POCKET_D8.00") {
        seen.set(l.tool_id, { tool_id: l.tool_id, seconds: l.seconds, note: l.note });
      }
    }
  }
  return [...seen.values()];
}
const em635 = (layers: PlanInputLayer[]) =>
  finishes(layers).find((f) => f.tool_id === "EM6.35");

describe("planner: inferred-host step rescue admits the flying finish", () => {
  test("unattributed recorded + pair + deeper sibling: EM6.35 whole @30.9, rescued note, no partial", () => {
    const fin = em635([layer(), sibling()]);
    // Base: refused whole (no shared_step reader).
    expect(fin).toBeDefined();
    expect(fin!.seconds).toBeCloseTo(30.9, 1);
    expect(fin!.note).toContain("rescued by the step edge into POCKET_D12.00");
    expect(fin!.note).not.toContain("clips loop");
    // estFinish already prices the guarded form full.
    expect(estFinish(layer(), makeEndmill(6.35, st), st, [sibling()]))
      .toBeCloseTo(30.897, 3);
  });

  test("profile sibling sharing the wall rescues identically", () => {
    const fin = em635([layer(), sibling({
      operation: "profile", layer: "THROUGH_CUT", floor_z: 0,
    })]);
    expect(fin).toBeDefined();
    expect(fin!.note).toContain("rescued by the step edge into THROUGH_CUT");
  });

  test("bull-nose fillet R2: BR6.35 pair admitted whole with rescued note", () => {
    const fin = finishes([
      layer({ est: { floor_fillet_radius_mm: 2 } }), sibling(),
    ]);
    const br = fin.find((f) => f.tool_id === "BR6.35R2.00");
    // Base: BR4.76R2.00 only.
    expect(br).toBeDefined();
    expect(br!.seconds).toBeCloseTo(30.9, 1);
    expect(br!.note).toContain("rescued by the step edge");
    expect(br!.note).not.toContain("clips loop");
  });

  test("recorded east face attaining the gap rescues identically", () => {
    const fin = em635([
      layer({ island: { wall_gap_face_mm: [80, 20, 80, 80] } }), sibling(),
    ]);
    expect(fin).toBeDefined();
    expect(fin!.seconds).toBeCloseTo(30.9, 1);
    expect(fin!.note).toContain("rescued by the step edge into POCKET_D12.00");
  });

  test("reentrant face attaining a sub-bbox gap rescues (face inside host bbox)", () => {
    const fin = em635([
      layer({ island: {
        wall_gap_mm: 2,
        wall_gap_face_mm: [77.5, 20, 77.5, 80],
        shared_step_mm: [[77.5, 20, 77.5, 80, 20, 20]],
      } }),
      sibling({ bbox: [77.5, 20, 117.5, 80] }),
    ]);
    expect(fin).toBeDefined();
    expect(fin!.note).toContain("rescued by the step edge into POCKET_D12.00");
    expect(fin!.note).not.toContain("clips loop");
  });

  test("no face, recorded gap within 3dp rounding of the side gap rescues", () => {
    const fin = em635([layer({ island: { wall_gap_mm: 4.499 } }), sibling()]);
    expect(fin).toBeDefined();
    expect(fin!.note).toContain("rescued by the step edge");
  });

  test("extent at the proven need (1.84) rescues; below it refuses", () => {
    const at = layer({ island: { shared_step_mm: [[80, 20, 80, 80, 1.84, 20]] } });
    expect(em635([at, sibling()])).toBeDefined();
    const below = layer({ island: { shared_step_mm: [[80, 20, 80, 80, 1.8, 20]] } });
    // Post-C recordedgapinfer: no rescue, partial admission.
    const belowFin = em635([below, sibling()]);
    expect(belowFin).toBeDefined();
    expect(belowFin!.note).toContain("clips loop 1 of 2");
    expect(belowFin!.note).not.toContain("rescued");
  });
});

describe("planner: no proof, no rescue (refuse/price as today)", () => {
  const refuse: [string, () => PlanInputLayer[]][] = [
    ["record but no sibling", () => [layer()]],
    ["sibling but no record", () => [
      layer({ island: { shared_step_mm: undefined } }), sibling(),
    ]],
    ["bogus extent NaN", () => [
      layer({ island: { shared_step_mm: [[80, 20, 80, 80, NaN, 20]] } }), sibling(),
    ]],
    ["bogus extent negative", () => [
      layer({ island: { shared_step_mm: [[80, 20, 80, 80, -5, 20]] } }), sibling(),
    ]],
    ["bogus extent huge (past sibling bound/cap)", () => [
      layer({ island: { shared_step_mm: [[80, 20, 80, 80, 1e9, 20]] } }), sibling(),
    ]],
    ["segment off the proving wall", () => [
      layer({ island: { shared_step_mm: [[84, 20, 84, 80, 20, 20]] } }), sibling(),
    ]],
    ["short segment (projection outside toolR+stepover shortening)", () => [
      layer({ island: { shared_step_mm: [[80, 36, 80, 64, 20, 20]] } }), sibling(),
    ]],
    ["other_gap under dia - 0.01", () => [
      layer({ island: { shared_step_mm: [[80, 20, 80, 80, 20, 4]] } }), sibling(),
    ]],
    ["shallower sibling", () => [layer(), sibling({ floor_z: 4 })]],
    ["other-part sibling", () => [layer(), sibling({ part: "P02" })]],
    ["far sibling (segment not on its bbox)", () => [
      layer(), sibling({ bbox: [130, 20, 170, 80] }),
    ]],
    ["ambiguous rings (island inside both)", () => [
      layer({ est: { loop_rings: [ring([20, 20, 80, 80]), ring([40, 20, 140, 80])] } }),
      sibling(),
    ]],
    ["bogus loop_index 2 never infers/rescues", () => [
      layer({ island: { loop_index: 2 } }), sibling(),
    ]],
    ["bogus loop_index 0.5 never infers/rescues", () => [
      layer({ island: { loop_index: 0.5 } }), sibling(),
    ]],
    // Phantom rescue (verifier §5.1): the proving segment
    // must attain the recorded gap — a pair beside a sibling
    // on some other wall rescues nothing.
    ["wrong-side face + west pair + deeper west sibling (east channel still clips)", () => [
      layer({ island: {
        wall_gap_face_mm: [20, 20, 20, 80],
        shared_step_mm: [[20, 20, 20, 80, 20, 20]],
      } }),
      sibling({ bbox: [-20, 20, 20, 80] }),
    ]],
    ["shifted face/pair x=84, sibling x>=84 (no shared wall with host east x=80)", () => [
      layer({ island: {
        wall_gap_face_mm: [84, 20, 84, 80],
        shared_step_mm: [[84, 20, 84, 80, 20, 20]],
      } }),
      sibling({ bbox: [84, 20, 124, 80] }),
    ]],
    ["reentrant recorded gap 2 << host bbox side gap 4.5, no face, east pair+sibling", () => [
      layer({ island: { wall_gap_mm: 2 } }), sibling(),
    ]],
    ["no face, recorded gap 4.48 vs side gap 4.5 (past 3dp rounding)", () => [
      layer({ island: { wall_gap_mm: 4.48 } }), sibling(),
    ]],
    ["malformed face present (NaN) refuses, never falls back to the bbox side", () => [
      layer({ island: { wall_gap_face_mm: [80, 20, 80, NaN] } }), sibling(),
    ]],
    ["child outers present", () => [
      layer({ est: { child_outers: [{
        bbox_mm: [150, 30, 170, 50] as Bbox, perimeter_mm: 80,
        shrink: 6.283, start_mm: [150, 40] as [number, number],
        collapse_mm: 10,
      }] } }),
      sibling(),
    ]],
  ];
  // Cohort D composition: boguswide clamp bounds the recorded
  // gap 6 to the host gap 4.5, so the partial gate admits the
  // clean loop (partial note, est full) — no rescue, not refuse.
  test("inconsistent recorded gap 6 > host bbox gap 4.5: partial admission, no rescue", () => {
    const layers = [layer({ island: { wall_gap_mm: 6 } }), sibling()];
    const fin = em635(layers);
    expect(fin).toBeDefined();
    expect(fin!.seconds).toBeCloseTo(30.9, 1);
    expect(fin!.note).toContain("clips loop 1 of 2");
    expect(fin!.note).not.toContain("rescued");
    expect(estFinish(layers[0]!, makeEndmill(6.35, st), st, layers.slice(1)))
      .toBeCloseTo(30.897, 3);
  });
  for (const [name, build] of refuse) {
    // Post-C composition (v426recordedgapinfer): a consistent
    // recorded gap resolves its host and admits the partial
    // finish when the step rescue is unproven — no rescue,
    // never full-silent. Ambiguous rings / bogus loop_index
    // still refuse whole (no host proof).
    const stillRefuses = name.startsWith("ambiguous") || name.startsWith("bogus loop_index");
    test(name + (stillRefuses ? ": EM6.35 refused, est full" : ": no rescue, partial admission"), () => {
      const layers = build();
      const fin = em635(layers);
      if (stillRefuses) {
        expect(fin).toBeUndefined();
      } else {
        expect(fin).toBeDefined();
        expect(fin!.note).toContain("clips loop 1 of 2");
        expect(fin!.note).not.toContain("rescued");
      }
      if (!name.startsWith("child")) {
        // Step guard prices full only beside a qualifying
        // reaching sibling; otherwise the recorded arm
        // subtracts the clipped host (clean loop only).
        const fullEst = [
          "sibling but no record", "bogus extent NaN",
          "bogus extent negative", "bogus extent huge (past sibling bound/cap)",
          "segment off the proving wall",
          "short segment (projection outside toolR+stepover shortening)",
          "other_gap under dia - 0.01",
          "ambiguous rings (island inside both)",
          "bogus loop_index 2 never infers/rescues",
          "bogus loop_index 0.5 never infers/rescues",
          "no face, recorded gap 4.48 vs side gap 4.5 (past 3dp rounding)",
          "malformed face present (NaN) refuses, never falls back to the bbox side",
        ].includes(name);
        expect(estFinish(layers[0]!, makeEndmill(6.35, st), st, layers.slice(1)))
          .toBeCloseTo(fullEst ? 30.897 : 12.203, 3);
      }
    });
  }
});

describe("planner: standing forms byte-identical", () => {
  test("attributed + record + sibling: partial note stands (sharedsteprecord surface)", () => {
    const fin = em635([layer({ island: { loop_index: 0 } }), sibling()]);
    expect(fin).toBeDefined();
    expect(fin!.seconds).toBeCloseTo(30.9, 1);
    expect(fin!.note).toContain("clips loop 1 of 2");
    expect(fin!.note).not.toContain("rescued");
  });

  test("attributed, no sibling: partial @12.2 stands", () => {
    const fin = em635([layer({ island: { loop_index: 0 } })]);
    expect(fin).toBeDefined();
    expect(fin!.seconds).toBeCloseTo(12.2, 1);
    expect(fin!.note).toContain("clips loop 1 of 2");
  });

  test("absent wall_gap + sibling: post-B inferred host, rescued note, no clips", () => {
    const fin = em635([
      layer({ island: { wall_gap_mm: undefined } }), sibling(),
    ]);
    expect(fin).toBeDefined();
    expect(fin!.seconds).toBeCloseTo(30.9, 1);
    expect(fin!.note).toContain("rescued by the step edge");
    expect(fin!.note).not.toContain("clips loop");
  });
});

// Generator ground truth for the rect form (gap 5 island):
// the rescued finish flies both loops; without the sibling
// (or with a short-segment / shallow sibling) only the
// clean loop flies and the clip is recorded.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426stepedgerescueplan");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => { for (const d of DIRS) rmSync(d, { recursive: true, force: true }); });

function fly(sibPts: [number, number][] | null) {
  const dir = mkdtempSync(join(SCRATCH, "fly-"));
  DIRS.push(dir);
  const poly = (name: string, pts: [number, number][]) =>
    `  0\nLWPOLYLINE\n  8\n${name}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  let ents =
    poly("POCKET_D8.00", [[20, 20], [80, 20], [80, 80], [20, 80], [20, 20]]) +
    poly("POCKET_D8.00", [[140, 20], [200, 20], [200, 80], [140, 80], [140, 20]]) +
    poly("POCKET_D8.00", [[55, 40], [75, 40], [75, 60], [55, 60], [55, 40]]);
  const layers: object[] = [{
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 2,
    est: {
      perimeter_mm: 480, area_mm2: 6800, depth_mm: 8, min_width_mm: 14,
      corner_radius_mm: 0, bbox_mm: [20, 20, 200, 80], loop_count: 2,
      island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: [55, 40, 75, 60], start_mm: [75, 50],
        outward_mm: [1, 0], wall_gap_mm: 5,
      }],
    },
  }];
  if (sibPts) {
    ents += poly("POCKET_D12.00", sibPts);
    const xs = sibPts.map((p) => p[0]);
    const ys = sibPts.map((p) => p[1]);
    layers.push({
      layer: "POCKET_D12.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 12, floor_z: 0,
      est: {
        perimeter_mm: 240, area_mm2: 2400, depth_mm: 12, min_width_mm: 40,
        corner_radius_mm: 0,
        bbox_mm: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
      },
    });
  }
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: "step-rescue", config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 220, y: 120, thickness: 10 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D8.00",
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return { moves: op.moves.length, skipped: (op.skipped ?? []).map((s) => s.reason) };
}

describe("generator: step-edge rescue ground truth", () => {
  test("deeper rect sibling sharing the wall: both loops fly (45), no skip", () => {
    const r = fly([[80, 20], [120, 20], [120, 80], [80, 80], [80, 20]]);
    expect(r.moves).toBe(45);
    expect(r.skipped).not.toContain("finish_clipped_by_island");
  });
  test("no sibling: clean loop only (11) + finish_clipped_by_island", () => {
    const r = fly(null);
    expect(r.moves).toBe(11);
    expect(r.skipped).toContain("finish_clipped_by_island");
  });
  test("short-segment sibling: still clipped (11)", () => {
    const r = fly([[80, 45], [120, 45], [120, 55], [80, 55], [80, 45]]);
    expect(r.moves).toBe(11);
    expect(r.skipped).toContain("finish_clipped_by_island");
  });
  test("shallow sibling extent 1 < need 1.34: still clipped (11)", () => {
    const r = fly([[80, 20], [81, 20], [81, 80], [80, 80], [80, 20]]);
    expect(r.moves).toBe(11);
    expect(r.skipped).toContain("finish_clipped_by_island");
  });
});
