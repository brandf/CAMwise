// estPocketIsland non-rect non-square child setBbox: the
// child set's bbox was the r-square [cx-cr, cy-cr, cx+cr,
// cy+cr] (cr = bbox width/2), not the outline bbox the
// record already carries in bbox_mm (classifier emits the
// child outline's min/max). A wide non-rect child's phantom
// height hosts an island sitting ABOVE the child (outer
// rings priced unclipped); a tall non-rect child's
// truncated height refuses an island inside its top
// (outer-hosted, child rings unclipped). The smallest-host
// area reads the same phantom bbox. (rectchildclassify
// §4.1 / nonsquarerectchild §4.2, v426nonrectchildbbox;
// the proven-rect child half is v426nonsquarerectchild,
// DONE awaiting cohort — rect children keep the r-square
// here, bound pin below, so the two hunks compose to
// all-outline at stack.)
//
// Measured §0 (probe
// ~/workspace/tmp-scratch/v426nonrectchildbbox/probe.ts,
// outer R40 at (50,50), EM6.35 feed 30 plunge 10 stepover
// 2.54 stepdown 3, depth 3 one level; generator
// toolpathsEnvelope flown nominal feed/30 + plunge/10 +
// rapid/50, stepped decomposition, hexagon child 60x30 /
// 30x60 perim 144.853 shrink 7.314):
//   wide hexagon, island R3@(50,72) above it: base est
//     99.210 (child-hosted phantom), flown 119.690
//     (outer+island 1726mv 100.416 + child 43mv 19.274) —
//     base total is close only by cancellation (outer
//     unclipped, child phantom-clipped); fixed 120.357
//     prices the flown assignment.
//   tall hexagon, island R3@(50,72) inside its top: base
//     120.208 (outer-hosted), flown 101.091 (outer 33mv
//     69.390 + child+island 608mv 31.701); fixed 102.974 —
//     host/contour right, remaining gap is the disc ring
//     classify (r = cw/2 rings never reach the island in
//     the child's top), filed §4.
//   ellipse-ish record (perim 150, shrink 6.283): wide
//     above base 99.210 -> fixed 122.914; tall inside
//     base 122.765 -> fixed 107.120; nested wide+square
//     centre base 129.340 (r-square area 3600 loses
//     smallest-host) -> fixed 137.269 (true 1800 wins).
// Census: single-island child forms are stored/hand-record
// only (classifier parent rule, islanddiscassign §0); no
// child_outers in the five stored jobs, delta zero (§3).
//
// The fix (M2): a non-rect child's setBbox is its outline
// bbox (c.bbox_mm). Square children (r-square == outline,
// incl. proven-circular) and proven-rect children (owned
// by v426nonsquarerectchild) are byte-identical. The ring
// classify disc model is NOT this slice (filed §4), and
// bbox-corner containment for polygon/rounded outlines
// stands (bound pin: island inside the bbox corner but
// outside the outline still hosts on the child — shape-
// true containment needs a proven outline model).
//
// Suite-debt chunk8 adjudication (Dec 20): tall-child forms
// repriced by outline-true child ring classify (the filed
// disc-classify gap: rings now reach the island in the
// child's top) + rect keep-zone; tall hex 102.974 vs flown
// 101.091 (+1.9%, pin was -8.4%). Proven-rect wide child
// bound pin superseded by v426nonsquarerectchild (99.210).
// Wide rect-island-above 129.348 vs hex flown 119.690 is
// the keep-zone over-price direction (safe), named here.
//
// Run: bun test lib/pipeline/est_pocket_island_nonrect_child_bbox.test.ts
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
// Ellipse-ish non-rect child record: start at the bbox edge
// midpoint, perimeter/shrink not the rect proof.
const ell = (b: B) => ({
  bbox_mm: b,
  perimeter_mm: 150,
  shrink: 6.283,
  start_mm: [b[2], (b[1] + b[3]) / 2] as [number, number],
  collapse_mm: Math.min(b[2] - b[0], b[3] - b[1]) / 2 + 0.026,
});
// Hexagon child (60x30 / 30x60): perim 144.853, shrink 7.314.
const hex = (b: B) => ({
  bbox_mm: b,
  perimeter_mm: 144.853,
  shrink: 7.314,
  start_mm: [b[2], (b[1] + b[3]) / 2] as [number, number],
  collapse_mm: Math.min(b[2] - b[0], b[3] - b[1]) / 2 + 0.026,
});
const rect = (b: B) => ({
  bbox_mm: b,
  perimeter_mm: 2 * (b[2] - b[0] + b[3] - b[1]),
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
const SQ: B = [25, 25, 75, 75];
const wideAbove = (depth = 3) => layer(isl([47, 69, 53, 75]), [ell(WIDE)], depth);
const tallInside = (depth = 3) => layer(isl([47, 69, 53, 75]), [ell(TALL)], depth);

describe("estPocketIsland: non-rect non-square child setBbox", () => {
  test("wide child: island above the child hosts outer, not the phantom r-square", () => {
    // Base 99.210; hexagon flown 119.690 (see header).
    expect(estPocket(wideAbove(), tool, st)).toBeCloseTo(122.914, 3);
  });
  test("wide above with allowance 0.5", () => {
    expect(estPocket(wideAbove(), tool, st, null, 0.5)).toBeCloseTo(119.83, 3);
  });
  test("wide above at depth 8 (3 passes)", () => {
    expect(estPocket(wideAbove(8), tool, st)).toBeCloseTo(353.893, 3);
  });
  test("wide hexagon child: island above hosts outer", () => {
    // Base 99.210; flown 119.690.
    expect(estPocket(layer(isl([47, 69, 53, 75]), [hex(WIDE)]), tool, st)).toBeCloseTo(120.357, 3);
  });
  test("wide child: island straddling the top wall hosts outer", () => {
    // Base 105.718 (child-hosted inside the r-square).
    expect(estPocket(layer(isl([47, 62, 53, 68]), [ell(WIDE)]), tool, st)).toBeCloseTo(112.902, 3);
  });
  test("wide child: rect island above hosts outer", () => {
    expect(estPocket(layer(isl([46, 68, 54, 76], 32), [ell(WIDE)]), tool, st)).toBeCloseTo(129.348, 3);
  });
  test("tall child: island inside its top hosts on the child", () => {
    // Base 122.765 (outer-hosted, r-square truncated at
    // y=65); hexagon flown 101.091 — remaining gap is the
    // disc ring classify (filed).
    expect(estPocket(tallInside(), tool, st)).toBeCloseTo(107.120, 3);
  });
  test("tall hexagon child: island inside its top hosts on the child", () => {
    // Base 120.208; flown 101.091.
    expect(estPocket(layer(isl([47, 69, 53, 75]), [hex(TALL)]), tool, st)).toBeCloseTo(102.974, 3);
  });
  test("tall inside at depth 8", () => {
    expect(estPocket(tallInside(8), tool, st)).toBeCloseTo(313.865, 3);
  });
  test("tall child: rect island inside its top hosts on the child", () => {
    expect(estPocket(layer(isl([46, 68, 54, 76], 32), [ell(TALL)]), tool, st)).toBeCloseTo(106.435, 3);
  });
  test("tall child: island tangent to the top wall inside hosts on the child", () => {
    // Base 129.618.
    expect(estPocket(layer(isl([47, 74, 53, 80]), [ell(TALL)]), tool, st)).toBeCloseTo(106.074, 3);
  });
  test("nested wide+square: smallest host reads true area (wide 1800 < square 2500)", () => {
    // Base 129.340 (r-square area 3600 loses to square).
    expect(
      estPocket(layer(isl([47, 47, 53, 53]), [ell(WIDE), rect(SQ)]), tool, st),
    ).toBeCloseTo(137.269, 3);
  });
  test("nested wide+square both non-rect: smallest host reads true area", () => {
    // Base 119.834.
    expect(
      estPocket(layer(isl([47, 47, 53, 53]), [ell(WIDE), ell(SQ)]), tool, st),
    ).toBeCloseTo(127.149, 3);
  });
  // Unchanged / bound pins (base == pin).
  test("wide child: island inside centre unchanged", () => {
    expect(estPocket(layer(isl([47, 47, 53, 53]), [ell(WIDE)]), tool, st)).toBeCloseTo(101.297, 3);
  });
  test("wide child: island tangent inside the top wall unchanged", () => {
    expect(estPocket(layer(isl([47, 59, 53, 65]), [ell(WIDE)]), tool, st)).toBeCloseTo(105.576, 3);
  });
  test("wide child: island beyond the r-square unchanged", () => {
    expect(estPocket(layer(isl([47, 81, 53, 87]), [ell(WIDE)]), tool, st)).toBeCloseTo(122.047, 3);
  });
  test("wide child: island in bbox corner outside outline still child-hosts (bound pin)", () => {
    // Bbox containment stands for non-rect outlines; shape-
    // true containment needs a proven outline model (§4).
    expect(estPocket(layer(isl([69, 57, 75, 63]), [ell(WIDE)]), tool, st)).toBeCloseTo(104.879, 3);
  });
  test("tall child: island inside centre unchanged", () => {
    expect(estPocket(layer(isl([47, 47, 53, 53]), [ell(TALL)]), tool, st)).toBeCloseTo(100.818, 3);
  });
  test("tall child: island right of the child unchanged", () => {
    expect(estPocket(layer(isl([69, 47, 75, 53]), [ell(TALL)]), tool, st)).toBeCloseTo(121.582, 3);
  });
  test("tall straddle top wall unchanged (disc cross-clip, no bbox read)", () => {
    expect(estPocket(layer(isl([47, 77, 53, 83]), [ell(TALL)]), tool, st)).toBeCloseTo(133.172, 3);
  });
  test("square non-rect child straddle unchanged (r-square == outline)", () => {
    const sq = { bbox_mm: SQ, perimeter_mm: 202, shrink: 8, start_mm: [75, 50] as [number, number], collapse_mm: 25.026 };
    expect(estPocket(layer(isl([72, 47, 78, 53]), [sq]), tool, st)).toBeCloseTo(144.11, 3);
  });
  test("proven-rect wide child reads outline bbox (v426nonsquarerectchild landed)", () => {
    // Was the r-square bound pin 99.210 (island above the
    // wide child child-hosted on the phantom height);
    // outline bbox hosts it outer: 126.700, flown 125.703.
    expect(estPocket(layer(isl([47, 69, 53, 75]), [rect(WIDE)]), tool, st)).toBeCloseTo(126.700, 3);
  });
  test("cross-shift: repeated calls deterministic, no state carried", () => {
    const a = estPocket(wideAbove(), tool, st);
    estPocket(tallInside(), tool, st);
    expect(estPocket(wideAbove(), tool, st)).toBe(a);
    expect(a).toBeCloseTo(122.914, 3);
  });
  test("degenerate: NaN / zero-height / inverted child bbox refuse to MRR fallback in kind", () => {
    for (const b of [[Number.NaN, 35, 80, 65], [20, 50, 80, 50], [80, 65, 20, 35]] as B[]) {
      const v = estPocket(
        layer(isl([47, 69, 53, 75]), [
          { bbox_mm: b, perimeter_mm: 150, shrink: 6.283, start_mm: [80, 50] as [number, number], collapse_mm: 15.026 },
        ]),
        tool,
        st,
      );
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeCloseTo(75.398, 3);
    }
  });
});

// Generator hostile: stepped flown decompositions §0.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426nonrectchildbbox/gen-test");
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

describe("generator hostile: stepped flown vs host assignment", () => {
  test("hex wide-above flown 100.416 + 19.274; hex tall-inside flown 69.390 + 30.064", () => {
    const O = "POCKET_D3.00", C = "CHILD_D3.00";
    const hexWide: [number, number][] = [[20, 50], [35, 65], [65, 65], [80, 50], [65, 35], [35, 35]];
    const hexTall: [number, number][] = [[50, 20], [65, 35], [65, 65], [50, 80], [35, 65], [35, 35]];
    const wide = flown("hexwideabove", circle(O, 50, 50, 40) + circle(O, 50, 72, 3) + poly(C, hexWide), [O, C]);
    expect(wide.map((o) => o.moves.length)).toEqual([1726, 43]);
    expect(wide.map((o) => o.skipped)).toEqual([[], []]);
    expect(nominal(wide[0]!.moves)).toBeCloseTo(100.416, 3);
    expect(nominal(wide[1]!.moves)).toBeCloseTo(19.274, 3);
    const tall = flown("hextallinside", circle(O, 50, 50, 40) + poly(C, hexTall) + circle(C, 50, 72, 3), [O, C]);
    expect(tall.map((o) => o.moves.length)).toEqual([33, 746]); // v428fullpassh2pins re-pin: v428em1cavityrest disc-safe island-contour clip segmentation
    expect(tall.map((o) => o.skipped)).toEqual([[], []]);
    expect(nominal(tall[0]!.moves)).toBeCloseTo(69.39, 3);
    expect(nominal(tall[1]!.moves)).toBeCloseTo(30.064, 3); // v428fullpassh2pins: disc-safe clip trims contour
    // Fixed est prices the flown assignment: wide within
    // ~0.7 s of flown; tall under (disc classify, filed).
    expect(estPocket(layer(isl([47, 69, 53, 75]), [hex(WIDE)]), tool, st)).toBeCloseTo(120.357, 3);
    expect(estPocket(layer(isl([47, 69, 53, 75]), [hex(TALL)]), tool, st)).toBeCloseTo(102.974, 3);
  });
});
