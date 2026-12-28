// estPocketIsland non-rect child ring classify: ring lengths
// were shape-true (perim - shrink*dK) but classify (closed /
// empty / run) read the disc rK = cw/2 - dK, so a wide/tall
// child's rings priced closed where the true inset outline
// clips the island, and a clipped ring's run length was the
// disc arc, not the ring's (childoutlinecontain §4.1,
// nonrectchildbbox §4.1 second half, v426childringclassify).
//
// Measured §0 (probe
// ~/workspace/tmp-scratch/v426childringclassify/probe.ts,
// outer R40 at (50,50), EM6.35 feed 30 plunge 10 stepover
// 2.54 stepdown 3, depth 3 one level; generator
// toolpathsEnvelope flown nominal feed/30 + plunge/10 +
// rapid/50, stepped decomposition; hexagon child 60x30 /
// 30x60 perim 144.853 shrink 7.314, stadium 60x30 perim
// 154.248 shrink 6.283; flownChildHost = outer alone 69.390
// + child+island flown):
//   hex wide near-top (50,60): base 92.777 (every disc ring
//     closed) vs flownChildHost 102.315; fixed 103.489.
//   hex wide centre: base 92.697 vs flown 96.784; fixed
//     98.192 (inner rings clip the centre island).
//   hex wide near-right (68,50): base 109.870 (disc-arc run
//     125.8 against shape-true ringLen 84.5) vs flown
//     103.083; fixed 99.437.
//   hex tall side (58,50): base 90.530 vs flown 102.064;
//     fixed 102.890. Stadium near-top: base 96.184 vs
//     flown 107.619; fixed 109.127.
//   hex tall top (50,72): 120.208 unchanged on this base —
//     the island outer-hosts on the r-square here; stacked
//     with childoutlinecontain/nonrectchildbbox it
//     child-hosts and these rings clip (cohort re-pin).
// Census: single-island child forms are stored/hand-record
// only; no child_outers in the five stored jobs, delta zero.
//
// The fix (M2): a non-rect, non-circular, non-square child
// set classifies rings on the inset bbox rect (half extents
// cw/2-dK, ch/2-dK) via the rect interval machinery, kept
// run lengths scaled by ringLen/rectPerim. Rect children,
// proven circles, square children, the outer set, and
// hostile records price byte-identical.
//
// Run: bun test lib/pipeline/est_pocket_island_child_ring_classify.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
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
const tool = makeEndmill(6.35, st);

type B = [number, number, number, number];
const isl = (cx: number, cy: number) => ({
  perim_mm: 18.85,
  bbox_mm: [cx - 3, cy - 3, cx + 3, cy + 3] as B,
  start_mm: [cx + 3, cy] as [number, number],
  outward_mm: [1, 0] as [number, number],
});
const WIDE: B = [20, 35, 80, 65];
const TALL: B = [35, 20, 65, 80];
const hex = (b: B) => ({
  bbox_mm: b,
  perimeter_mm: 144.853,
  shrink: 7.314,
  start_mm: [b[2], (b[1] + b[3]) / 2] as [number, number],
  collapse_mm: Math.min(b[2] - b[0], b[3] - b[1]) / 2 + 0.026,
});
const stadium = () => ({
  bbox_mm: WIDE,
  perimeter_mm: 154.248,
  shrink: 6.283,
  start_mm: [80, 50] as [number, number],
  collapse_mm: 15.026,
});
function layer(island: object, children: object[] = [], depth = 3): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 5026.548,
      perimeter_mm: 251.327,
      min_width_mm: 5,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [island],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(children.length ? { child_outers: children } : {}),
    } as PlanInputLayer["est"],
  };
}

describe("estPocketIsland: non-rect child ring classify", () => {
  test("hex wide: near-top / centre / top-edge rings clip", () => {
    // Base 92.777 / 92.697 / 98.639; flownChildHost
    // 102.315 / 96.784 / 100.809.
    expect(estPocket(layer(isl(50, 60), [hex(WIDE)]), tool, st)).toBeCloseTo(103.489, 3);
    expect(estPocket(layer(isl(50, 50), [hex(WIDE)]), tool, st)).toBeCloseTo(98.192, 3);
    expect(estPocket(layer(isl(50, 62), [hex(WIDE)]), tool, st)).toBeCloseTo(101.812, 3);
  });
  test("hex wide: near-right / cross / off-top run lengths shape-true", () => {
    // Base 109.870 / 116.893 / 110.759; flownChildHost
    // 103.083 / 101.442 / 102.012.
    expect(estPocket(layer(isl(68, 50), [hex(WIDE)]), tool, st)).toBeCloseTo(99.437, 3);
    expect(estPocket(layer(isl(68, 58), [hex(WIDE)]), tool, st)).toBeCloseTo(102.962, 3);
    expect(estPocket(layer(isl(35, 58), [hex(WIDE)]), tool, st)).toBeCloseTo(104.053, 3);
  });
  test("hex wide near-top with allowance 0.5 / depth 8", () => {
    expect(estPocket(layer(isl(50, 60), [hex(WIDE)]), tool, st, null, 0.5)).toBeCloseTo(100.645, 3);
    expect(estPocket(layer(isl(50, 60), [hex(WIDE)], 8), tool, st)).toBeCloseTo(302.75, 3);
  });
  test("rect island inside hex wide clips by expanded rect", () => {
    const rectIsl = (cy: number) => ({
      perim_mm: 32,
      bbox_mm: [46, cy - 4, 54, cy + 4] as B,
      start_mm: [54, cy] as [number, number],
      outward_mm: [1, 0] as [number, number],
    });
    expect(estPocket(layer(rectIsl(50), [hex(WIDE)]), tool, st)).toBeCloseTo(102.29, 3);
    expect(estPocket(layer(rectIsl(60), [hex(WIDE)]), tool, st)).toBeCloseTo(103.567, 3);
  });
  test("hex tall: centre / near-top / side rings clip", () => {
    // Base 88.255 / 92.209 / 90.530; flownChildHost
    // 96.736 / 99.115 / 102.064.
    expect(estPocket(layer(isl(50, 50), [hex(TALL)]), tool, st)).toBeCloseTo(97.713, 3);
    expect(estPocket(layer(isl(50, 62), [hex(TALL)]), tool, st)).toBeCloseTo(96.842, 3);
    expect(estPocket(layer(isl(58, 50), [hex(TALL)]), tool, st)).toBeCloseTo(102.89, 3);
  });
  test("stadium: centre / near-top / right rings clip", () => {
    // Base 96.104 / 96.184 / 119.445; flownChildHost
    // 100.944 / 107.619 / 106.748.
    expect(estPocket(layer(isl(50, 50), [stadium()]), tool, st)).toBeCloseTo(102.282, 3);
    expect(estPocket(layer(isl(50, 60), [stadium()]), tool, st)).toBeCloseTo(109.127, 3);
    expect(estPocket(layer(isl(72, 50), [stadium()]), tool, st)).toBeCloseTo(108.433, 3);
  });
  // Unchanged / bound pins (base == pin).
  test("tall top outer-hosts on this base (stacked host re-pin at cohort)", () => {
    // Suite-debt chunk O: childringclassify a398e1f7 sole
    // mover 92.636 -> 102.974 (flown 101.091; = outline pin).
    expect(estPocket(layer(isl(50, 72), [hex(TALL)]), tool, st)).toBeCloseTo(102.974, 3);
  });
  test("circular / rect / square children byte-identical", () => {
    const circ = { bbox_mm: [25, 25, 75, 75] as B, perimeter_mm: 157.08, shrink: 6.283, start_mm: [75, 50] as [number, number], collapse_mm: 25.001 };
    const rect = { bbox_mm: WIDE, perimeter_mm: 180, shrink: 8, start_mm: [20, 35] as [number, number], collapse_mm: 15.026 };
    const sq = { bbox_mm: [25, 25, 75, 75] as B, perimeter_mm: 150, shrink: 6.283, start_mm: [75, 50] as [number, number], collapse_mm: 25.026 };
    expect(estPocket(layer(isl(50, 50), [circ]), tool, st)).toBeCloseTo(99.828, 3);
    expect(estPocket(layer(isl(50, 60), [rect]), tool, st)).toBeCloseTo(112.845, 3); // suite-debt chunk O: ringclip/keepzone composition; flown stepped 112.367 (outer 69.390 + child+isl 42.977)
    expect(estPocket(layer(isl(50, 50), [sq]), tool, st)).toBeCloseTo(97.94, 3);
  });
  test("hostile child records price the fallback in kind", () => {
    for (const child of [
      { ...hex(WIDE), bbox_mm: [20, 35, Number.NaN, 65] as B },
      { ...hex(WIDE), bbox_mm: [80, 65, 20, 35] as B },
      { ...hex(WIDE), perimeter_mm: 1e9 },
    ]) {
      expect(estPocket(layer(isl(50, 60), [child]), tool, st)).toBeCloseTo(75.398, 3);
    }
  });
  test("cross-shift: repeated calls deterministic, no state carried", () => {
    const a = estPocket(layer(isl(50, 60), [hex(WIDE)]), tool, st);
    estPocket(layer(isl(58, 50), [hex(TALL)]), tool, st);
    expect(estPocket(layer(isl(50, 60), [hex(WIDE)]), tool, st)).toBe(a);
    expect(a).toBeCloseTo(103.489, 3);
  });
});

// Generator hostile: stepped flown decompositions §0.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426childringclassify/gen-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => { for (const d of DIRS) rmSync(d, { recursive: true, force: true }); });
type Move = { t: string; x: number; y: number; z: number; i?: number; j?: number; cw?: boolean };
function nominal(moves: Move[]): number {
  let feed = 0, plunge = 0, rapid = 0, prev: Move | null = null;
  for (const m of moves) {
    if (prev) {
      if (m.t === "arc") {
        const cx = prev.x + (m.i ?? 0), cy = prev.y + (m.j ?? 0);
        const r = Math.hypot(m.i ?? 0, m.j ?? 0);
        const a0 = Math.atan2(prev.y - cy, prev.x - cx);
        const a1 = Math.atan2(m.y - cy, m.x - cx);
        let sweep = m.cw ? a0 - a1 : a1 - a0;
        while (sweep <= 1e-12) sweep += 2 * Math.PI;
        feed += Math.hypot(r * sweep, m.z - prev.z);
      } else {
        const d = Math.hypot(m.x - prev.x, m.y - prev.y, m.z - prev.z);
        if (m.t === "rapid") rapid += d;
        else if (m.z < prev.z && m.x === prev.x && m.y === prev.y) plunge += d;
        else feed += d;
      }
    }
    prev = m;
  }
  return feed / 30 + plunge / 10 + rapid / 50;
}
function flown(name: string, ents: string, layers: string[]) {
  const dir = mkdtempSync(join(SCRATCH, "j-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"), `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  const mk = (layerName: string) => ({ layer: layerName, operation: "pocket", part: "P01", start_depth: 0, cut_depth: 3, floor_z: 0, est: { perimeter_mm: 251.327, depth_mm: 3, loop_count: 1 } });
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 3,
    parts: [{ name: "P01", height_mm: 3, z_top: 3, top_z: 3 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 3 },
    layers: layers.map(mk),
    tool_plan: { chosen: "A", plans: [{ id: "A", tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }], layers: layers.map((layerName) => ({ operation: "pocket", kind: "rough", layer: layerName, tool_id: "EM6.35", allowance_mm: 0, tabs: null })) }] },
    cut_order: ["drill", "pocket", "profile"],
  }));
  const env = toolpathsEnvelope(dir) as { ok: boolean; toolpaths?: { operations: { moves: Move[]; skipped: unknown[] }[] } };
  expect(env.ok).toBe(true);
  return env.toolpaths!.operations;
}
const circle = (l: string, cx: number, cy: number, r: number) => `  0\nCIRCLE\n  8\n${l}\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;
const poly = (l: string, pts: [number, number][]) =>
  `  0\nLWPOLYLINE\n  8\n${l}\n 90\n${pts.length}\n 70\n1\n` + pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
const hexWidePts: [number, number][] = [[20, 50], [35, 65], [65, 65], [80, 50], [65, 35], [35, 35]];
const hexTallPts: [number, number][] = [[50, 20], [65, 35], [65, 65], [50, 80], [35, 65], [35, 35]];

describe("generator hostile: flown child rings clip where disc priced closed", () => {
  test("hex wide near-top child+island flown 31.898; fixed est prices the clip", () => {
    const C = "CHILD_D3.00";
    const ops = flown("hexwideneartop", poly(C, hexWidePts) + circle(C, 50, 60, 3), [C]);
    expect(ops[0]!.moves.length).toBe(946); // v428fullpassh2pins re-pin: v428em1cavityrest disc-safe island-contour clip segmentation
    expect(ops[0]!.skipped).toEqual([]);
    expect(nominal(ops[0]!.moves)).toBeCloseTo(31.898, 3); // v428fullpassh2pins: disc-safe clip trims contour
    expect(estPocket(layer(isl(50, 60), [hex(WIDE)]), tool, st)).toBeCloseTo(103.489, 3);
  });
  test("hex tall side child+island flown 31.841; fixed est prices the clip", () => {
    const C = "CHILD_D3.00";
    const ops = flown("hextallside", poly(C, hexTallPts) + circle(C, 58, 50, 3), [C]);
    expect(ops[0]!.moves.length).toBe(982); // v428fullpassh2pins: same disc-safe clip
    expect(ops[0]!.skipped).toEqual([]);
    expect(nominal(ops[0]!.moves)).toBeCloseTo(31.841, 3); // v428fullpassh2pins: disc-safe clip trims contour
    expect(estPocket(layer(isl(58, 50), [hex(TALL)]), tool, st)).toBeCloseTo(102.89, 3);
  });
});
