// Planner rescue admission reads wall_gap2_*
// (secondchannelrecord §4.4, v426admissiongap2).
//
// Census §0 (probe ~/workspace/tmp-scratch/v426admissiongap2/
// probe.ts, base fbc6db86; wall_gap2_* is a READY sibling
// record not in this tree, simulated here): host rect record
// [20,20,80,80], island [55,30,75,50] east gap 5 rescued by
// an east deeper sibling, second channel south gap2 5.5 to a
// reentrant tab face [55,24.5,75,24.5] clip [0,20,1,1].
// Generator: notch-tab host flies 0 at EM6.35, legit rect
// (south gap 10) flies 34. Planner on base admits BR6.35
// with a rescued note priced 22.7 s on BOTH proof forms —
// pair-proof (shared_step other_gap 20, refuted by the
// wall_gap2 record: true other gap is 5.5) and rect-fill
// (other bbox gaps clear, refuted by the reentrant face
// inside the bbox). At stack estFinish zeroes the second
// channel, so admission would price 0 against a rescued
// note. A classifier-consistent pair/rect record already
// implies gap2 clear (other_gap / other bbox gaps), so the
// exposed forms are stored/hand records whose clearance
// claim wall_gap2_* refutes — admission must read it as a
// veto, mirroring the estimator's second-channel gates
// (finite, > 0.01 hairline floor, >= proving gap - 0.002,
// face validates at the recorded gap, not collinear with
// the proving face; no veto without a face).
//
// Run: bun test lib/pipeline/planner_admission_second_channel.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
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
const CLIP2 = {
  wall_gap2_mm: 5.5,
  wall_gap2_face_mm: [55, 24.5, 75, 24.5],
  wall_gap2_clip_mm: [0, 20, 1, 1],
};
function host(opts: {
  fillet?: number | null;
  pairs?: boolean;
  gap2?: Record<string, unknown>;
} = {}): PlanInputLayer {
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: 3600, min_width_mm: 60,
      perimeter_mm: 240, corner_radius_mm: 0,
      floor_fillet_radius_mm: opts.fillet === undefined ? 2 : opts.fillet,
      shrink: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80],
      loop_rings: [{
        perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [],
        bbox_mm: [20, 20, 80, 80] as Bbox,
      }],
      island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: [55, 30, 75, 50] as Bbox,
        start_mm: [75, 40], outward_mm: [1, 0],
        wall_gap_mm: 5,
        wall_gap_face_mm: [80, 80, 80, 20] as Bbox,
        wall_gap_clip_mm: [30, 50, 1, 1],
        ...(opts.pairs === false
          ? {}
          : { shared_step_mm: [[80, 21, 80, 79, 1.9, 20], [80, 26, 80, 74, 11.9, 20]] as [number, number, number, number, number, number][] }),
        loop_index: 0,
        ...(opts.gap2 ?? {}),
      } as never],
    },
  };
}
function sibling(bbox: Bbox, area?: number): PlanInputLayer {
  const w = bbox[2] - bbox[0];
  const h = bbox[3] - bbox[1];
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0,
    est: {
      bbox_mm: bbox, loop_count: 1, depth_mm: 8,
      area_mm2: area ?? w * h,
      perimeter_mm: 2 * (w + h), min_width_mm: Math.min(w, h),
      corner_radius_mm: 0, shrink: 8,
      loop_rings: [{ perim_mm: 2 * (w + h), shrink: 8, collapse_mm: 30, notches: [] }],
    },
  };
}
const triangle = () => sibling([80, 20, 140, 80], 1800);
const rectSib = () => sibling([80, 20, 110, 80]);
function hostFinishes(layers: PlanInputLayer[]) {
  const { plans, error } = planTools(layers, st, 200, { P01: 8 });
  expect(error).toBeNull();
  expect(plans.length).toBeGreaterThan(0);
  return plans.flatMap((p) =>
    p.layers
      .filter((l) => l.kind === "finish" && l.layer === "POCKET_D4.00")
      .map((l) => ({
        tool_id: l.tool_id,
        dia: p.tools.find((t) => t.id === l.tool_id)!.dia_mm,
        seconds: l.seconds,
        note: l.note,
      })),
  );
}
const refuseRescue = (layers: PlanInputLayer[]) => {
  const fin = hostFinishes(layers);
  expect(fin.filter((f) => f.dia > 5.01)).toEqual([]);
  expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
  expect(fin.some((f) => (f.note ?? "").includes("rescued"))).toBe(false);
};

describe("planner: clipping second channel vetoes rescue admission", () => {
  test("pair-proof form: gap2 5.5 refuses BR6.35, smaller tool stands", () => {
    refuseRescue([host({ gap2: CLIP2 }), triangle()]);
  });
  test("rect-fill form: gap2 5.5 refuses BR6.35/BR9.53", () => {
    refuseRescue([host({ pairs: false, gap2: CLIP2 }), rectSib()]);
  });
  test("finishVariant: EM6.35 not admitted over clipping second channel", () => {
    const fin = hostFinishes([host({ fillet: null, gap2: CLIP2 }), triangle()]);
    expect(fin.some((f) => f.tool_id === "EM6.35")).toBe(false);
  });
  test("face without clip record still vetoes (estimator face guard)", () => {
    const { wall_gap2_clip_mm: _drop, ...noClip } = CLIP2;
    refuseRescue([host({ gap2: noClip }), triangle()]);
  });
  test("multi-loop partial: vetoed rescue leaves both loops clipped, refuses", () => {
    const mHost: PlanInputLayer = {
      layer: "POCKET_D4.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 4, floor_z: 4,
      est: {
        depth_mm: 4, area_mm2: 7200, min_width_mm: 60,
        perimeter_mm: 480, corner_radius_mm: 0,
        floor_fillet_radius_mm: 2, shrink: 16, loop_count: 2,
        bbox_mm: [20, 20, 180, 80],
        loop_rings: [
          { perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [], bbox_mm: [20, 20, 80, 80] as Bbox },
          { perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [], bbox_mm: [120, 20, 180, 80] as Bbox },
        ],
        island_count: 2,
        islands: [
          {
            perim_mm: 80, bbox_mm: [55, 30, 75, 50] as Bbox,
            start_mm: [75, 40], outward_mm: [1, 0], wall_gap_mm: 5,
            wall_gap_face_mm: [80, 80, 80, 20] as Bbox,
            wall_gap_clip_mm: [30, 50, 1, 1],
            shared_step_mm: [[80, 21, 80, 79, 1.9, 20], [80, 26, 80, 74, 11.9, 20]],
            loop_index: 0, ...CLIP2,
          } as never,
          {
            perim_mm: 80, bbox_mm: [155, 40, 175, 60] as Bbox,
            start_mm: [175, 50], outward_mm: [1, 0], wall_gap_mm: 5,
            wall_gap_face_mm: [180, 80, 180, 20] as Bbox,
            wall_gap_clip_mm: [20, 40, 1, 1], loop_index: 1,
          },
        ],
      },
    };
    refuseRescue([mHost, triangle()]);
  });
});

describe("planner: non-clipping / hostile second records admit as today", () => {
  test("absent record: rescued admission byte-identical control", () => {
    const fin = hostFinishes([host(), triangle()]);
    const rescued = fin.find((f) => f.tool_id === "BR6.35R2.00")!;
    expect(rescued.note).toContain("rescued by the step edge into POCKET_D8.00");
    expect(rescued.seconds).toBeGreaterThan(0);
  });
  test("legit gap2 10: finishes identical to absent record", () => {
    const legit = hostFinishes([host({
      gap2: { wall_gap2_mm: 10, wall_gap2_face_mm: [55, 20, 75, 20], wall_gap2_clip_mm: [0, 20, 1, 1] },
    }), triangle()]);
    expect(legit).toEqual(hostFinishes([host(), triangle()]));
  });
  test("hostile second values never veto (bounded, admit as today)", () => {
    const hostile: Record<string, unknown>[] = [
      { wall_gap2_mm: Number.NaN, wall_gap2_face_mm: CLIP2.wall_gap2_face_mm },
      { wall_gap2_mm: -1, wall_gap2_face_mm: CLIP2.wall_gap2_face_mm },
      { wall_gap2_mm: 9999, wall_gap2_face_mm: CLIP2.wall_gap2_face_mm },
      { wall_gap2_mm: "5.5", wall_gap2_face_mm: CLIP2.wall_gap2_face_mm },
      { wall_gap2_mm: null, wall_gap2_face_mm: CLIP2.wall_gap2_face_mm },
      // hairline floor: sliver protection, estimator proves nothing
      { wall_gap2_mm: 0.005, wall_gap2_face_mm: [55, 29.995, 75, 29.995] },
      // ordering bogus: second narrower than proving gap
      { wall_gap2_mm: 4, wall_gap2_face_mm: [55, 26, 75, 26] },
      // collinear with proving face: same channel, estimator skips
      { wall_gap2_mm: 5.5, wall_gap2_face_mm: [80, 80, 80, 20] },
      // face far from island: does not validate at recorded gap
      { wall_gap2_mm: 5.5, wall_gap2_face_mm: [20, 20, 40, 20] },
      // non-array / bogus face: no face, no veto
      { wall_gap2_mm: 5.5, wall_gap2_face_mm: "south" },
      { wall_gap2_mm: 5.5 },
      { wall_gap2_mm: 5.5, wall_gap2_face_mm: [55, 24.5, 75] },
      { wall_gap2_mm: 5.5, wall_gap2_face_mm: [55, Number.NaN, 75, 24.5] },
    ];
    for (const gap2 of hostile) {
      const fin = hostFinishes([host({ gap2 }), triangle()]);
      expect(fin.some((f) => f.tool_id === "BR6.35R2.00")).toBe(true);
    }
  });
  test("cross-shift: stored record JSON round-trip refuses identically, repeat byte-identical", () => {
    const layers = [host({ gap2: CLIP2 }), triangle()];
    const stored = JSON.parse(JSON.stringify(layers)) as PlanInputLayer[];
    const a = hostFinishes(stored);
    const b = hostFinishes(JSON.parse(JSON.stringify(layers)) as PlanInputLayer[]);
    expect(a).toEqual(b);
    expect(a.filter((f) => f.dia > 5.01)).toEqual([]);
  });
});

// Generator pins (§0): the vetoed form flies 0, legit flies 34.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426admissiongap2");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
type Pt = [number, number];
const poly = (layer: string, pts: Pt[]) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length + 1}\n 70\n1\n` +
  [...pts, pts[0]!].map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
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
describe("generator: second-channel forms fly / clip as recorded", () => {
  const isl = rect("POCKET_D4.00", 55, 30, 75, 50);
  const east = rect("POCKET_D8.00", 80, 20, 110, 80);
  test("notch-tab host (gap2 5.5) flies 0", () => {
    expect(fly("notch",
      poly("POCKET_D4.00", [[20, 20], [55, 20], [55, 24.5], [75, 24.5], [75, 20], [80, 20], [80, 80], [20, 80]]) + isl + east,
      [host({ gap2: CLIP2 }), rectSib()])).toBe(0);
  });
  test("legit rect host (south gap 10) flies 34", () => {
    expect(fly("legit",
      rect("POCKET_D4.00", 20, 20, 80, 80) + isl + east,
      [host(), rectSib()])).toBe(34);
  });
});
