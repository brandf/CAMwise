// estPocketIsland non-square rect child setBbox: the child
// set's bbox was the r-square [cx-cr, cy-cr, cx+cr, cy+cr]
// (cr = bbox width/2), not the outline bbox
// (islanddiscassign §4.5, v426nonsquarerectchild). A wide
// rect child's phantom height hosts an island sitting
// ABOVE the child (outer rings priced unclipped); a tall
// rect child's truncated height refuses an island inside
// its top (outer-hosted, child rings unclipped). The rect
// cross-clip branch and the smallest-host area read the
// same phantom bbox.
//
// Measured §0 (probe
// ~/workspace/tmp-scratch/v426nonsquarerectchild/, outer
// R40 at (50,50), EM6.35 feed 30 plunge 10 stepover 2.54
// stepdown 3, depth 3 one level; generator
// toolpathsEnvelope flown nominal feed/30 + plunge/10 +
// rapid/50, stepped decomposition):
//   wide child 20..80x35..65, island R3@(50,72) above it:
//     base est 119.443 (child-hosted), flown 125.703
//     (outer+island 1726mv 100.416 + child 31mv 25.287).
//   tall child 35..65x20..80, island R3@(50,72) inside
//     its top: base 126.890 (outer-hosted), flown 111.211
//     (outer 33mv 69.390 + child+island 1092mv 41.821).
//   wide straddle (50,65): base 108.762 (child-hosted);
//     tall straddle (50,80): base = fixed 137.300 (clip
//     flag set by the true bbox, but the rect child's ring
//     classify is still the r-disc — filed residual).
// Census: single-island child forms are stored/hand-record
// only (classifier parent rule, islanddiscassign §0);
// five-job delta zero (battery §3).
//
// The fix (M2): a proven-rect child's setBbox is its
// outline bbox. Square rect children (r-square == outline)
// and every non-rect child keep the r-square byte-
// identical (bound pins). The rect child's ring classify
// disc model (r = cw/2) is NOT this slice: tall-inside
// still under-prices flown after the host fix because the
// disc rings never reach the island — filed §4.
//
// Run: bun test lib/pipeline/est_pocket_island_nonsquare_rect_child.test.ts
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
const isl = (b: B, perim?: number) => ({
  perim_mm: perim ?? Math.round(Math.PI * (b[2] - b[0]) * 1000) / 1000,
  bbox_mm: b,
  start_mm: [b[2], (b[1] + b[3]) / 2] as [number, number],
  outward_mm: [1, 0] as [number, number],
});
const childRect = (b: B) => ({
  bbox_mm: b,
  perimeter_mm: 2 * (b[2] - b[0] + (b[3] - b[1])),
  shrink: 8,
  start_mm: [b[2], b[1]] as [number, number],
  collapse_mm: Math.min(b[2] - b[0], b[3] - b[1]) / 2 + 0.026,
});
function layer(island: ReturnType<typeof isl>, children: object[] = [], depth = 3): PlanInputLayer {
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
const WIDE: B = [20, 35, 80, 65];
const TALL: B = [35, 20, 65, 80];
const wideAbove = (depth = 3) => layer(isl([47, 69, 53, 75]), [childRect(WIDE)], depth);
const tallInside = (depth = 3) => layer(isl([47, 69, 53, 75]), [childRect(TALL)], depth);

describe("estPocketIsland: non-square rect child setBbox", () => {
  test("wide child: island above the child hosts outer, not the phantom r-square", () => {
    // Base 119.443; flown 125.703.
    expect(estPocket(wideAbove(), tool, st)).toBeCloseTo(126.7, 3);
  });
  test("wide above with allowance 0.5", () => {
    expect(estPocket(wideAbove(), tool, st, null, 0.5)).toBeCloseTo(123.438, 3);
  });
  test("wide above at depth 8 (3 passes)", () => {
    expect(estPocket(wideAbove(8), tool, st)).toBeCloseTo(363.615, 3);
  });
  test("wide child: island straddling the top wall hosts outer + child clip", () => {
    // Base 108.762 (child-hosted inside the r-square).
    expect(estPocket(layer(isl([47, 62, 53, 68]), [childRect(WIDE)]), tool, st)).toBeCloseTo(126.488, 3);
  });
  test("wide child: rect island above hosts outer", () => {
    expect(estPocket(layer(isl([46, 68, 54, 76], 32), [childRect(WIDE)]), tool, st)).toBeCloseTo(126.757, 3);
  });
  test("tall child: island inside its top hosts on the child", () => {
    // Base 126.890 (outer-hosted, r-square truncated at
    // y=65); flown 111.211 — the remaining gap is the
    // rect-child ring classify disc model (filed).
    expect(estPocket(tallInside(), tool, st)).toBeCloseTo(99.484, 3);
  });
  test("tall inside with allowance 0.5", () => {
    expect(estPocket(tallInside(), tool, st, null, 0.5)).toBeCloseTo(97.201, 3);
  });
  test("tall inside at depth 8", () => {
    expect(estPocket(tallInside(8), tool, st)).toBeCloseTo(276.909, 3);
  });
  test("tall child: rect island inside its top hosts on the child", () => {
    expect(estPocket(layer(isl([46, 68, 54, 76], 32), [childRect(TALL)]), tool, st)).toBeCloseTo(100.362, 3);
  });
  test("tall child: island tangent to the top wall inside hosts on the child", () => {
    // Base 133.745.
    expect(estPocket(layer(isl([47, 74, 53, 80]), [childRect(TALL)]), tool, st)).toBeCloseTo(99.584, 3);
  });
  test("nested wide+square: smallest host reads true area (wide 1800 < square 2500)", () => {
    // Base 132.956 (r-square area 3600 loses to square).
    expect(
      estPocket(layer(isl([47, 47, 53, 53]), [childRect(WIDE), childRect([25, 25, 75, 75])]), tool, st),
    ).toBeCloseTo(134.877, 3);
  });
  // Unchanged / bound pins (base == pin).
  test("wide child: island inside centre unchanged", () => {
    expect(estPocket(layer(isl([47, 47, 53, 53]), [childRect(WIDE)]), tool, st)).toBeCloseTo(98.905, 3);
  });
  test("wide child: island tangent inside the top wall unchanged", () => {
    expect(estPocket(layer(isl([47, 59, 53, 65]), [childRect(WIDE)]), tool, st)).toBeCloseTo(103.993, 3);
  });
  test("wide child: island beyond the r-square unchanged", () => {
    expect(estPocket(layer(isl([47, 81, 53, 87]), [childRect(WIDE)]), tool, st)).toBeCloseTo(125.853, 3);
  });
  test("tall child: island inside centre unchanged", () => {
    expect(estPocket(layer(isl([47, 47, 53, 53]), [childRect(TALL)]), tool, st)).toBeCloseTo(93.336, 3);
  });
  test("tall child: island right of the child unchanged", () => {
    expect(estPocket(layer(isl([69, 47, 75, 53]), [childRect(TALL)]), tool, st)).toBeCloseTo(125.48, 3);
  });
  test("tall straddle top wall: clip flag set, disc classify prices closed (bound pin)", () => {
    expect(estPocket(layer(isl([47, 77, 53, 83]), [childRect(TALL)]), tool, st)).toBeCloseTo(137.3, 3);
  });
  test("square rect child straddle unchanged (r-square == outline)", () => {
    expect(estPocket(layer(isl([72, 47, 78, 53]), [childRect([25, 25, 75, 75])]), tool, st)).toBeCloseTo(144.102, 3);
  });
  test("non-rect wide child keeps the r-square (bound pin)", () => {
    // Start not at a corner, perimeter/shrink not the rect
    // proof: assignment stands as today.
    const bogus = {
      bbox_mm: WIDE,
      perimeter_mm: 150,
      shrink: 6.283,
      start_mm: [80, 50] as [number, number],
      collapse_mm: 15.026,
    };
    expect(estPocket(layer(isl([47, 69, 53, 75]), [bogus]), tool, st)).toBeCloseTo(119.443, 3);
  });
  test("cross-shift: repeated calls deterministic, no state carried", () => {
    const a = estPocket(wideAbove(), tool, st);
    estPocket(tallInside(), tool, st);
    expect(estPocket(wideAbove(), tool, st)).toBe(a);
    expect(a).toBeCloseTo(126.7, 3);
  });
  test("degenerate: NaN child bbox refuses to MRR fallback in kind", () => {
    const nanChild = layer(isl([47, 69, 53, 75]), [
      { bbox_mm: [Number.NaN, 35, 80, 65] as B, perimeter_mm: 180, shrink: 8, start_mm: [80, 35] as [number, number], collapse_mm: 15.026 },
    ]);
    const v = estPocket(nanChild, tool, st);
    expect(Number.isFinite(v)).toBe(true);
    expect(v).toBeCloseTo(75.398, 3);
  });
});

// Generator hostile: stepped flown decompositions §0.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426nonsquarerectchild/gen-test");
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
const rect = (l: string, x0: number, y0: number, x1: number, y1: number) =>
  `  0\nLWPOLYLINE\n  8\n${l}\n 90\n4\n 70\n1\n` + [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");

describe("generator hostile: stepped flown vs host assignment", () => {
  test("wide-above flown 100.416 + 25.287; tall-inside flown 69.390 + 41.821", () => {
    const O = "POCKET_D3.00", C = "CHILD_D3.00";
    const wide = flown("wideabove", circle(O, 50, 50, 40) + circle(O, 50, 72, 3) + rect(C, 20, 35, 80, 65), [O, C]);
    expect(wide.map((o) => o.moves.length)).toEqual([1726, 31]);
    expect(wide.map((o) => o.skipped)).toEqual([[], []]);
    expect(nominal(wide[0]!.moves)).toBeCloseTo(100.416, 3);
    expect(nominal(wide[1]!.moves)).toBeCloseTo(25.287, 3);
    const tall = flown("tallinside", circle(O, 50, 50, 40) + rect(C, 35, 20, 65, 80) + circle(C, 50, 72, 3), [O, C]);
    expect(tall.map((o) => o.moves.length)).toEqual([33, 1092]);
    expect(tall.map((o) => o.skipped)).toEqual([[], []]);
    expect(nominal(tall[0]!.moves)).toBeCloseTo(69.39, 3);
    expect(nominal(tall[1]!.moves)).toBeCloseTo(41.821, 3);
    // Fixed est prices the wide form within ~1s of flown;
    // tall remains under (disc classify residual, filed).
    expect(estPocket(wideAbove(), tool, st)).toBeCloseTo(126.7, 3);
    expect(estPocket(tallInside(), tool, st)).toBeCloseTo(99.484, 3);
  });
});
