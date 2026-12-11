// Tangential march invents a shared interval (v426tangentialmarch,
// fullheightsibling §4.2): stepExtent's march counts a point on the
// deeper region's boundary as inside, so a sample whose outward
// march rides the boundary tangentially attains full extent without
// ever entering the region. Census on base fbc6db86 (probe
// ~/workspace/tmp-scratch/v426tangentialmarch/probe.ts, EM6.35):
//   full-height sibling across the notch mouth: notch segments
//     split at x109.9844 (0.0156 mm piece), offsetLoop null,
//     legit+clip forms fly 0 vs two-sibling 58, est 54.198.
//   corner-touch deeper region (shares only the host corner
//     point): both edges split with 0.0156 mm pieces, into [],
//     offsetLoop null — a region sharing no edge still breaks
//     the variable-offset ring.
//   disc tangent at the host corner: top edge split with a
//     0.0156 mm piece (march north tangent to the disc).
//   overlap 0.05 sibling: end samples march along the sibling's
//     south/north boundary, 0.0156 mm pieces at both ends.
//   lean-west sibling: 0.0156 mm piece at the top corner.
// Coalescing (v426fullheightsibling, awaiting cohort) masks these
// line forms after the split; the root fix is strict-interior
// entry as an existence check per shared interval: an interval
// counts only if some march in it enters the region's strict
// interior (inside the outer loop, outside every island, off
// every boundary) within the on-boundary tolerance plus one
// march step — genuine interval endpoints are themselves
// tangential, so gating every sample would truncate genuine
// intervals at their corners instead. Sub-0.05 mm intervals merge
// the same way (they can never overcut; the tolerance invents
// them at overlap corners). Tolerance-gap entries (gap 0.01/0.02,
// lean-east west edge, disc near-tangent samples) enter strict
// interior and keep their ungated bounds/depths byte-identical.
//
// Run: bun test lib/execution/step_overcut_tangential_march.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import {
  estFinish,
  toolplanSettings,
  makeEndmill,
  type PlanInputLayer,
} from "../pipeline/toolplan.ts";
import { stepOvercutOffsets, offsetLoop } from "../geometry/index.ts";
import type { Loop, Pt, Seg } from "../geometry/index.ts";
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
const tool = makeEndmill(6.35, st);
const PRICE = 54.198;

type Bbox = [number, number, number, number];
type XY = [number, number];
const HOST_PTS: XY[] = [[20, 20], [110, 20], [110, 60], [70, 60], [70, 85], [110, 85], [110, 114], [20, 114]];
const ISL_PTS: XY[] = [[50, 30], [104, 30], [104, 50], [60, 50], [60, 95], [104, 95], [104, 104], [50, 104]];
const ISL_LEGIT_PTS: XY[] = [[50, 30], [104, 30], [104, 50], [60, 50], [60, 95], [100, 95], [100, 104], [50, 104]];
const shift = (pts: XY[], dx: number, dy: number): XY[] =>
  pts.map(([x, y]) => [x + dx, y + dy]);

function hostLayer(dx = 0, dy = 0): PlanInputLayer {
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: 7460,
      min_width_mm: 6,
      perimeter_mm: 448, corner_radius_mm: 0,
      floor_fillet_radius_mm: null,
      shrink: 8, loop_count: 1,
      bbox_mm: [20 + dx, 20 + dy, 110 + dx, 114 + dy],
      loop_rings: [{ perim_mm: 448, shrink: 8, collapse_mm: 30, notches: [] }],
      island_count: 1,
      islands: [{
        perim_mm: 344, bbox_mm: [50 + dx, 30 + dy, 104 + dx, 104 + dy],
        start_mm: [104 + dx, 40 + dy], outward_mm: [1, 0],
        wall_gap_mm: 6,
        wall_gap_face_mm: [110 + dx, 20 + dy, 110 + dx, 60 + dy],
        wall_gap_clip_mm: [10, 30, 1, 1],
        loop_index: 0,
      }],
    },
  } as PlanInputLayer;
}
function sibling(name: string, bbox: Bbox, cut = 8, floor = 0): PlanInputLayer {
  return {
    layer: name, operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: cut, floor_z: floor,
    est: {
      bbox_mm: bbox, loop_count: 1, depth_mm: cut,
      area_mm2: (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]),
      perimeter_mm: 2 * ((bbox[2] - bbox[0]) + (bbox[3] - bbox[1])),
      min_width_mm: Math.min(bbox[2] - bbox[0], bbox[3] - bbox[1]),
      corner_radius_mm: 0, shrink: 8,
      loop_rings: [{
        perim_mm: 2 * ((bbox[2] - bbox[0]) + (bbox[3] - bbox[1])),
        shrink: 8, collapse_mm: 30, notches: [],
      }],
    },
  } as PlanInputLayer;
}
const est = (layers: PlanInputLayer[]) =>
  estFinish(layers[0]!, tool, st, layers.slice(1));

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426tangentialmarch-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
const poly = (layer: string, pts: XY[]) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
  pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
const rectDxf = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
  poly(layer, [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]);
function fly(name: string, ents: string, layers: PlanInputLayer[]) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 8,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 350, y: 300, thickness: 8 },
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
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[]; notes?: string[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: (op.skipped ?? []).map((s) => s.reason),
    notes: op.notes ?? [],
    estS: est(layers),
  };
}
const H = poly("POCKET_D4.00", [...HOST_PTS, HOST_PTS[0]!]);
const islDxf = (pts: XY[]) => poly("POCKET_D4.00", [...pts, pts[0]!]);

describe("generator: tangential march no longer clips the finish (RED)", () => {
  test("legit + clip full-height sibling flies 58, est priced", () => {
    for (const [name, isl] of [["legitfull", ISL_LEGIT_PTS], ["clipfull", ISL_PTS]] as const) {
      const r = fly(name, H + islDxf(isl) + rectDxf("POCKET_D8.00", 110, 20, 170, 114),
        [hostLayer(), sibling("POCKET_D8.00", [110, 20, 170, 114])]);
      expect(r.moves).toBe(58);
      expect(r.skipped).toEqual([]);
      expect(r.notes.some((n) => n.includes("step overcut"))).toBe(true);
      expect(r.estS).toBeCloseTo(PRICE, 3);
    }
  });
  test("legit lower sibling extended past the mouth flies 54", () => {
    const r = fly("legitlowerext",
      H + islDxf(ISL_LEGIT_PTS) + rectDxf("POCKET_D8.00", 110, 20, 170, 70),
      [hostLayer(), sibling("POCKET_D8.00", [110, 20, 170, 70])]);
    expect(r.moves).toBe(54);
    expect(r.estS).toBeCloseTo(PRICE, 3);
  });
  test("cross-shift: translated legit full-height flies 58, repeat identical", () => {
    const dx = 100, dy = 50;
    const ents = poly("POCKET_D4.00", [...shift(HOST_PTS, dx, dy), shift(HOST_PTS, dx, dy)[0]!]) +
      islDxf(shift(ISL_LEGIT_PTS, dx, dy)) + rectDxf("POCKET_D8.00", 210, 70, 270, 164);
    const layers = [hostLayer(dx, dy), sibling("POCKET_D8.00", [210, 70, 270, 164])];
    const a = fly("legitfullshift", ents, layers);
    const b = fly("legitfullshift2", ents, layers);
    expect(a.moves).toBe(58);
    expect(b.moves).toBe(a.moves);
    expect(a.estS).toBeCloseTo(PRICE, 3);
    expect(est(layers)).toBe(est(layers));
  });
});

describe("stepOvercutOffsets: boundary-riding attains no extent (RED)", () => {
  const line = (a: XY, b: XY): Seg =>
    ({ kind: "line", p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } });
  const loopOf = (pts: XY[]): Loop => ({
    layer: "POCKET_D4.00", closed: true,
    segs: pts.map((p, i) => line(p, pts[(i + 1) % pts.length]!)),
  });
  const region = (name: string, pts: XY[], islands?: XY[][]) => ({
    name,
    pts: pts.map(([x, y]) => ({ x, y })) as Pt[],
    islands: islands?.map((isl) => isl.map(([x, y]) => ({ x, y })) as Pt[]),
  });
  const rect = (name: string, x0: number, y0: number, x1: number, y1: number) =>
    region(name, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  const shape = (oc: ReturnType<typeof stepOvercutOffsets>) =>
    oc.segs.map((s, i) => [s, oc.overcutDepth[i]] as const);
  const minLen = (oc: ReturnType<typeof stepOvercutOffsets>) =>
    Math.min(...oc.segs.map((s) =>
      s.kind === "line" ? Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) : Infinity));
  const RECT_PTS: XY[] = [[20, 20], [110, 20], [110, 114], [20, 114]];

  test("full-height segs/depths equal the two-sibling segs/depths", () => {
    const host = loopOf(HOST_PTS);
    const full = stepOvercutOffsets(host, [rect("D8", 110, 20, 170, 114)], 3.175);
    const two = stepOvercutOffsets(host,
      [rect("D8", 110, 20, 170, 60), rect("D12", 110, 85, 170, 114)], 3.175);
    expect(shape(full)).toEqual(shape(two));
    expect(full.into).toEqual(["D8"]);
  });
  test("lower-extended segs/depths equal the lower-sibling ones", () => {
    const host = loopOf(HOST_PTS);
    const ext = stepOvercutOffsets(host, [rect("D8", 110, 20, 170, 70)], 3.175);
    const lower = stepOvercutOffsets(host, [rect("D8", 110, 20, 170, 60)], 3.175);
    expect(shape(ext)).toEqual(shape(lower));
  });
  test("corner-touch region splits nothing and offsets closed", () => {
    const host = loopOf(RECT_PTS);
    const oc = stepOvercutOffsets(host, [rect("D8", 110, 114, 170, 170)], 3.175);
    expect(shape(oc)).toEqual(shape(stepOvercutOffsets(host, [], 3.175)));
    expect(oc.into).toEqual([]);
    const ds = oc.overcutDepth.map((d) => -Math.min(3.175, d));
    const off = offsetLoop({ layer: host.layer, segs: oc.segs, closed: true }, ds);
    expect(off).not.toBeNull();
    expect(off!.length).toBe(4);
  });
  test("disc tangent at the corner splits no tiny piece", () => {
    const disc: XY[] = [];
    for (let i = 0; i < 128; i++) {
      const a = (i / 128) * 2 * Math.PI;
      disc.push([160 + 50 * Math.cos(a), 60 + 50 * Math.sin(a)]);
    }
    const host = loopOf([[20, 20], [110, 20], [110, 60], [20, 60]]);
    const oc = stepOvercutOffsets(host, [region("DISC", disc)], 3.175);
    expect(minLen(oc)).toBeGreaterThan(0.05);
    expect(oc.into).toEqual([]);
    expect(oc.overcutDepth.every((d) => d === Infinity)).toBe(true);
  });
  test("overlap 0.05 sibling splits nothing", () => {
    const host = loopOf(RECT_PTS);
    const oc = stepOvercutOffsets(host, [rect("D8", 109.95, 20, 170, 114)], 3.175);
    expect(shape(oc)).toEqual(shape(stepOvercutOffsets(host, [], 3.175)));
    expect(oc.into).toEqual([]);
  });
  test("lean-west sibling has no tiny top piece", () => {
    const host = loopOf(HOST_PTS);
    const oc = stepOvercutOffsets(host,
      [region("D8", [[110, 20], [170, 20], [170, 114], [109, 114]])], 3.175);
    expect(minLen(oc)).toBeGreaterThan(0.05);
  });
});

describe("standing forms unchanged", () => {
  const line = (a: XY, b: XY): Seg =>
    ({ kind: "line", p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } });
  const loopOf = (pts: XY[]): Loop => ({
    layer: "POCKET_D4.00", closed: true,
    segs: pts.map((p, i) => line(p, pts[(i + 1) % pts.length]!)),
  });
  const region = (name: string, pts: XY[], islands?: XY[][]) => ({
    name,
    pts: pts.map(([x, y]) => ({ x, y })) as Pt[],
    islands: islands?.map((isl) => isl.map(([x, y]) => ({ x, y })) as Pt[]),
  });
  const rect = (name: string, x0: number, y0: number, x1: number, y1: number) =>
    region(name, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  const RECT_PTS: XY[] = [[20, 20], [110, 20], [110, 114], [20, 114]];

  test("legit lower 54 / two siblings 58 / clip two 58, all priced", () => {
    const lower = fly("legitlower",
      H + islDxf(ISL_LEGIT_PTS) + rectDxf("POCKET_D8.00", 110, 20, 170, 60),
      [hostLayer(), sibling("POCKET_D8.00", [110, 20, 170, 60])]);
    expect(lower.moves).toBe(54);
    expect(lower.estS).toBeCloseTo(PRICE, 3);
    for (const [name, isl] of [["legittwo", ISL_LEGIT_PTS], ["cliptwo", ISL_PTS]] as const) {
      const two = fly(name,
        H + islDxf(isl) + rectDxf("POCKET_D8.00", 110, 20, 170, 60) +
          rectDxf("POCKET_D12.00", 110, 85, 170, 114),
        [hostLayer(), sibling("POCKET_D8.00", [110, 20, 170, 60]),
          sibling("POCKET_D12.00", [110, 85, 170, 114])]);
      expect(two.moves).toBe(58);
      expect(two.estS).toBeCloseTo(PRICE, 3);
    }
  });
  test("no / upper / mouth-only / shallow sibling flies 0, est 0", () => {
    const forms: [string, string, PlanInputLayer[]][] = [
      ["legitnone", "", []],
      ["legitupper", rectDxf("POCKET_D8.00", 110, 85, 170, 114),
        [sibling("POCKET_D8.00", [110, 85, 170, 114])]],
      ["legitmouth", rectDxf("POCKET_D8.00", 110, 60, 170, 85),
        [sibling("POCKET_D8.00", [110, 60, 170, 85])]],
      ["legitshallow", rectDxf("POCKET_D2.00", 110, 20, 170, 114),
        [sibling("POCKET_D2.00", [110, 20, 170, 114], 2, 6)]],
    ];
    for (const [name, dxf, sibs] of forms) {
      const r = fly(name, H + islDxf(ISL_LEGIT_PTS) + dxf, [hostLayer(), ...sibs]);
      expect(r.moves).toBe(0);
      expect(r.skipped).toContain("finish_clipped_by_island");
      expect(r.estS).toBe(0);
    }
  });
  test("tolerance-gap and narrow entries keep their depths", () => {
    const host = loopOf(RECT_PTS);
    // Gap 0.01 and exactly-at-tolerance 0.02: the march enters
    // strict interior within tolerance + one step, depth 0.
    for (const g of [0.01, 0.02]) {
      const oc = stepOvercutOffsets(host, [rect("D8", 110 + g, 20, 170, 114)], 3.175);
      expect(oc.into).toEqual(["D8"]);
      expect(Math.min(...oc.overcutDepth)).toBe(0);
    }
    // Narrow deeper width caps the depth as today.
    const narrow = stepOvercutOffsets(host, [rect("D8", 110, 20, 112, 114)], 3.175);
    expect(Math.min(...narrow.overcutDepth)).toBeCloseTo(1.155, 3);
    // Lean-east west edge: tolerance entry, no finite depth.
    const lean = stepOvercutOffsets(loopOf(HOST_PTS),
      [region("D8", [[110, 20], [170, 20], [170, 114], [111, 114]])], 3.175);
    expect(lean.into).toEqual([]);
    expect(lean.overcutDepth.every((d) => d === Infinity)).toBe(true);
  });
  test("annulus island entry keeps depth 0 on every edge", () => {
    const host = loopOf([[40, 40], [60, 40], [60, 60], [40, 60]]);
    const oc = stepOvercutOffsets(host, [
      region("ANN", [[0, 0], [100, 0], [100, 100], [0, 100]],
        [[[40, 40], [60, 40], [60, 60], [40, 60]]]),
    ], 3.175);
    expect(oc.into).toEqual(["ANN"]);
    expect(oc.overcutDepth.filter((d) => d === 0).length).toBe(4);
  });
  test("unknown siblings and hostile descriptors price as today", () => {
    expect(estFinish(hostLayer(), tool, st, undefined)).toBeCloseTo(PRICE, 3);
    const full = sibling("POCKET_D8.00", [110, 20, 170, 114]);
    for (const mutate of [
      (h: PlanInputLayer) => { h.est.islands![0]!.wall_gap_mm = Number.NaN; },
      (h: PlanInputLayer) => { h.est.islands![0]!.wall_gap_mm = -6; },
      (h: PlanInputLayer) => { h.est.islands![0]!.wall_gap_mm = 1e9; },
      (h: PlanInputLayer) => { h.est.islands![0]!.wall_gap_face_mm = [20, 114, 110, 114]; },
    ]) {
      const h = hostLayer();
      mutate(h);
      expect(est([h, full])).toBeCloseTo(PRICE, 3);
    }
  });
});
