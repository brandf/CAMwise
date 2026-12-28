// estPocketIsland non-rect child bbox-corner containment:
// host assignment read the child set's bbox (r-square on this
// base), so an island inside a non-rect child's bbox corner
// but OUTSIDE its outline child-hosted and the outer rings
// priced unclipped; a tall child's top island outer-hosted
// on the truncated r-square. Shape-true containment needed
// a proven outline model the record did not carry
// (nonrectchildbbox §4.1, v426childoutlinecontain).
//
// Measured §0 (probe
// ~/workspace/tmp-scratch/v426childoutlinecontain/probe.ts,
// outer R40 at (50,50), EM6.35 feed 30 plunge 10 stepover
// 2.54 stepdown 3, depth 3 one level; generator
// toolpathsEnvelope flown nominal feed/30 + plunge/10 +
// rapid/50, stepped decomposition, hexagon child 60x30 /
// 30x60 perim 144.853 shrink 7.314, stadium 60x30 perim
// 154.248 shrink 6.283):
//   wide hexagon, island R3@(72,60) in the bbox corner
//     outside the outline: base est 116.306 (child-hosted),
//     flown stepped 122.205 (outer+island 1738mv 102.931 +
//     child 43mv 19.274, child+island flown 19.274 with the
//     island skipped — centre-out clips nothing); fixed
//     122.470 prices the flown assignment.
//   tall hexagon, island R3@(50,72) inside its top: base
//     120.208 (outer-hosted on the r-square), flown 101.091
//     (outer 69.390 + child+island 31.701); fixed 92.636 —
//     host/contour right, remaining gap is the disc ring
//     classify (filed §4, nonrectchildbbox §4.1 second half).
//   centre-inside disc-crossing (68,58): child-host stands
//     116.893 (parent rule; hosting outer + clipping both
//     sets priced 140.127 against ~125 stepped).
// Census: single-island child forms are stored/hand-record
// only (classifier parent rule, islanddiscassign §0); no
// child_outers in the five stored jobs, delta zero (§3).
//
// The fix (M2): the classifier emits child_outers[].outline_segs
// when the stored fields prove neither rect nor circle; the
// estimator validates the outline against bbox/perimeter/start
// (closed chained loop, arc records unordered) and reads host
// containment off the island centre in the outline (the
// generator's parent rule), the smallest-host area off the
// outline's true area, and the non-host straddle clip off
// centre-in-but-not-wholly-in. Absent/hostile/mismatched
// outline prices the bbox/disc path byte-identical. Disc ring
// classify is NOT this slice (filed §4).
//
// Run: bun test lib/pipeline/est_pocket_island_child_outline_contain.test.ts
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
import { translateChildOuters } from "./nested_bbox.ts";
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
const WIDE: B = [20, 35, 80, 65];
const TALL: B = [35, 20, 65, 80];
const SQ: B = [25, 25, 75, 75];
const hexWidePts: [number, number][] = [[20, 50], [35, 65], [65, 65], [80, 50], [65, 35], [35, 35]];
const hexTallPts: [number, number][] = [[50, 20], [65, 35], [65, 65], [50, 80], [35, 65], [35, 35]];
const outline = (pts: [number, number][]) =>
  pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return ["L", p[0], p[1], q[0], q[1]];
  });
const hex = (b: B, pts: [number, number][], withOutline = true) => ({
  bbox_mm: b,
  perimeter_mm: 144.853,
  shrink: 7.314,
  start_mm: [b[2], (b[1] + b[3]) / 2] as [number, number],
  collapse_mm: Math.min(b[2] - b[0], b[3] - b[1]) / 2 + 0.026,
  ...(withOutline ? { outline_segs: outline(pts) } : {}),
});
// Stadium 60x30: lines + semicircles r15 at (35,50)/(65,50);
// arc records carry the CCW span set, not traversal order.
const stadium = (withOutline = true) => ({
  bbox_mm: WIDE,
  perimeter_mm: 154.248,
  shrink: 6.283,
  start_mm: [80, 50] as [number, number],
  collapse_mm: 15.026,
  ...(withOutline
    ? {
        outline_segs: [
          ["L", 35, 65, 65, 65],
          ["A", 65, 50, 15, -90, 90],
          ["L", 65, 35, 35, 35],
          ["A", 35, 50, 15, 90, 270],
        ],
      }
    : {}),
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
const corner = (depth = 3) => layer(isl([69, 57, 75, 63]), [hex(WIDE, hexWidePts)], depth);

describe("estPocketIsland: non-rect child outline containment", () => {
  test("wide hexagon: island in bbox corner outside outline hosts outer", () => {
    // Base 116.306 child-hosted; flown stepped 122.205.
    expect(estPocket(corner(), tool, st)).toBeCloseTo(122.47, 3);
  });
  test("wide corner with allowance 0.5", () => {
    expect(estPocket(corner(), tool, st, null, 0.5)).toBeCloseTo(119.3, 3);
  });
  test("wide corner at depth 8 (3 passes)", () => {
    expect(estPocket(corner(8), tool, st)).toBeCloseTo(353.123, 3);
  });
  test("wide hexagon: far-corner island hosts outer, child unclipped", () => {
    // Base 105.752 child-hosted.
    expect(estPocket(layer(isl([73, 59, 79, 65]), [hex(WIDE, hexWidePts)]), tool, st)).toBeCloseTo(129.139, 3);
  });
  test("wide hexagon: rect island in bbox corner hosts outer", () => {
    // Base 116.610. Suite-debt chunk O: ringclip/keepzone
    // composition composed (rect keep-zone clip); flown
    // stepped 131.646 (outer+rect-isl 112.371 + child
    // 19.274), est +0.566.
    expect(estPocket(layer(isl([68, 56, 76, 64], 32), [hex(WIDE, hexWidePts)]), tool, st)).toBeCloseTo(132.212, 3);
  });
  test("tall hexagon: island inside its top hosts on the child", () => {
    // Base 120.208 outer-hosted; flown 101.091, disc
    // classify gap filed.
    // Drain stack3: childringclassify inset-rect ring model
    // composed (92.636 disc-classify -> 102.974, flown 101.091).
    expect(estPocket(layer(isl([47, 69, 53, 75]), [hex(TALL, hexTallPts)]), tool, st)).toBeCloseTo(102.974, 3);
  });
  test("stadium: far-corner island outside the arc outline hosts outer", () => {
    // Base 108.605 child-hosted on the bbox.
    expect(estPocket(layer(isl([74, 59, 80, 65]), [stadium()]), tool, st)).toBeCloseTo(132.535, 3);
  });
  test("nested hex-wide + square: smallest host reads outline true area", () => {
    // Base 117.277 (r-square 3600 loses to square 2500;
    // hexagon true area 1350 wins).
    const sq = { bbox_mm: SQ, perimeter_mm: 150, shrink: 6.283, start_mm: [75, 50] as [number, number], collapse_mm: 25.026 };
    expect(estPocket(layer(isl([47, 47, 53, 53]), [hex(WIDE, hexWidePts), sq]), tool, st)).toBeCloseTo(124.044, 3); // drain stack3 childringclassify composed
  });
  // Unchanged / bound pins (base == pin).
  test("absent outline: bbox containment stands (bound pin)", () => {
    expect(estPocket(layer(isl([69, 57, 75, 63]), [hex(WIDE, hexWidePts, false)]), tool, st)).toBeCloseTo(101.153, 3); // drain stack3 childringclassify composed; bbox containment stands
    expect(estPocket(layer(isl([74, 59, 80, 65]), [stadium(false)]), tool, st)).toBeCloseTo(103.972, 3); // drain stack3 childringclassify composed
  });
  test("centre-inside disc-crossing island still child-hosts (parent rule)", () => {
    expect(estPocket(layer(isl([65, 55, 71, 61]), [hex(WIDE, hexWidePts)]), tool, st)).toBeCloseTo(102.962, 3); // drain stack3 childringclassify composed
    expect(estPocket(layer(isl([71, 57, 77, 63]), [stadium()]), tool, st)).toBeCloseTo(106.388, 3); // drain stack3 childringclassify composed
  });
  test("island inside centre / near top / tangent to edge unchanged", () => {
    expect(estPocket(layer(isl([47, 47, 53, 53]), [hex(WIDE, hexWidePts)]), tool, st)).toBeCloseTo(98.192, 3); // drain stack3 childringclassify composed
    expect(estPocket(layer(isl([47, 57, 53, 63]), [hex(WIDE, hexWidePts)]), tool, st)).toBeCloseTo(103.489, 3); // drain stack3 childringclassify composed
    expect(estPocket(layer(isl([62.757, 57, 68.757, 63]), [hex(WIDE, hexWidePts)]), tool, st)).toBeCloseTo(103.160, 3); // drain stack3 childringclassify composed
    expect(estPocket(layer(isl([47, 47, 53, 53]), [stadium()]), tool, st)).toBeCloseTo(102.282, 3); // drain stack3 childringclassify composed
    expect(estPocket(layer(isl([69, 47, 75, 53]), [stadium()]), tool, st)).toBeCloseTo(108.433, 3); // drain stack3 childringclassify composed
  });
  test("rect island wholly inside unchanged; tall corner already outer on this base", () => {
    expect(estPocket(layer(isl([46, 46, 54, 54], 32), [hex(WIDE, hexWidePts)]), tool, st)).toBeCloseTo(102.29, 3); // suite-debt chunk O: childringclassify a398e1f7 sole mover (= ring_classify rect-island pin)
    // Tall r-square truncates at y=65, so the corner island
    // already outer-hosts here; the outline read keeps it
    // outer at cohort when setBbox becomes the outline bbox
    // (nonrectchildbbox composition, §4).
    expect(estPocket(layer(isl([57, 69, 63, 75]), [hex(TALL, hexTallPts)]), tool, st)).toBeCloseTo(123.284, 3);
    expect(estPocket(layer(isl([47, 47, 53, 53]), [hex(TALL, hexTallPts)]), tool, st)).toBeCloseTo(97.713, 3); // suite-debt chunk O: childringclassify sole mover (= ring_classify centre pin)
  });
  test("hostile outline: NaN / shifted / open / rect impostor price byte-identical", () => {
    const shifted = outline(hexWidePts.map(([x, y]) => [x + 5, y] as [number, number]));
    for (const outline_segs of [
      [["L", 20, 50, Number.NaN, 65]],
      shifted,
      outline(hexWidePts).slice(0, 5),
      outline([[20, 35], [80, 35], [80, 65], [20, 65]]),
      "bogus",
      [],
    ]) {
      const child = { ...hex(WIDE, hexWidePts), outline_segs };
      expect(estPocket(layer(isl([69, 57, 75, 63]), [child]), tool, st)).toBeCloseTo(101.153, 3); // drain stack3 childringclassify composed (= absent outline)
    }
  });
  test("layout translation shifts the outline with the child; malformed drops it", () => {
    const [moved] = translateChildOuters([hex(WIDE, hexWidePts) as never], 10, 5) as { bbox_mm: B; start_mm: [number, number]; outline_segs?: unknown[] }[];
    expect(moved!.bbox_mm).toEqual([30, 40, 90, 70]);
    expect(moved!.start_mm).toEqual([90, 55]);
    expect(moved!.outline_segs![0]).toEqual(["L", 30, 55, 45, 70]);
    const [dropped] = translateChildOuters(
      [{ ...hex(WIDE, hexWidePts), outline_segs: [["L", 1, 2, Number.NaN, 4]] } as never],
      10,
      5,
    ) as { outline_segs?: unknown[] }[];
    expect(dropped!.outline_segs).toBeUndefined();
  });
  test("cross-shift: repeated calls deterministic, no state carried", () => {
    const a = estPocket(corner(), tool, st);
    estPocket(layer(isl([47, 69, 53, 75]), [hex(TALL, hexTallPts)]), tool, st);
    expect(estPocket(corner(), tool, st)).toBe(a);
    expect(a).toBeCloseTo(122.47, 3);
  });
});

// Generator hostile: stepped flown decompositions §0.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426childoutlinecontain/gen-test");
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

describe("generator hostile: stepped flown vs outline containment", () => {
  test("hex wide corner flown 102.930 + 19.274; child+corner-island clips nothing", () => {
    // Batch4 fullpass repin (clipringclosingarc): clipRing arc
    // sampling at the clip step subdivides the island-clipped
    // rings — 1738 -> 1746 moves (+8 feed, arcs/rapids same),
    // feed 2888.625 -> 2888.618 mm, nominal 102.931 -> 102.930.
    // Segmentation only; est pin below unchanged.
    const O = "POCKET_D3.00", C = "CHILD_D3.00";
    const wide = flown("hexwidecorner", circle(O, 50, 50, 40) + circle(O, 72, 60, 3) + poly(C, hexWidePts), [O, C]);
    expect(wide.map((o) => o.moves.length)).toEqual([1746, 43]);
    expect(wide.map((o) => o.skipped)).toEqual([[], []]);
    expect(nominal(wide[0]!.moves)).toBeCloseTo(102.930, 3);
    expect(nominal(wide[1]!.moves)).toBeCloseTo(19.274, 3);
    const childIsl = flown("hexwidechildisl", poly(C, hexWidePts) + circle(C, 72, 60, 3), [C]);
    expect(childIsl[0]!.moves.length).toBe(43);
    expect(childIsl[0]!.skipped.length).toBe(1);
    expect(nominal(childIsl[0]!.moves)).toBeCloseTo(19.274, 3);
    // Fixed est prices the flown assignment within ~0.3 s.
    expect(estPocket(corner(), tool, st)).toBeCloseTo(122.47, 3);
  });
  test("hex tall corner flown 103.497 + 19.274; centre-cross child+island clipped", () => {
    const O = "POCKET_D3.00", C = "CHILD_D3.00";
    const tall = flown("hextallcorner", circle(O, 50, 50, 40) + circle(O, 60, 72, 3) + poly(C, hexTallPts), [O, C]);
    expect(tall.map((o) => o.moves.length)).toEqual([1746, 43]); // clipring segmentation, nominal unchanged
    expect(nominal(tall[0]!.moves)).toBeCloseTo(103.497, 3);
    expect(nominal(tall[1]!.moves)).toBeCloseTo(19.274, 3);
    const cross = flown("hexwidecross", poly(C, hexWidePts) + circle(C, 68, 58, 3), [C]);
    expect(cross[0]!.moves.length).toBe(792); // v428fullpassh2pins re-pin: v428em1cavityrest disc-safe island-contour clip segmentation
    expect(nominal(cross[0]!.moves)).toBeCloseTo(30.638, 3); // v428fullpassh2pins: disc-safe clip trims contour, nominal down
  });
});
