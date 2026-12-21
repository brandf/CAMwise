// estPocketIsland outer-wall straddle: an island hosted by a
// protruding child, straddling the OUTER wall, clips the
// outer ring set by disc partial overlap
// (islanddiscassign §4.4, v426straddlechildclip).
//
// The island belongs to the smallest containing set. When a
// protruding child contains the island (child centre inside
// the island, child outline reaching past it) and the island
// disc crosses the outer wall, the island part inside the
// outer pocket clips the outer rings into re-entered runs —
// the same cross-clip a straddled non-host child set takes
// (v426islanddiscassign, DONE awaiting cohort merge, not in
// this base). On this base the outer set prices unclipped
// closed rings: canonical island R10@(82,50) / child
// R25@(82,50) / outer R40@(50,50) est 97.423, where the
// cross-clip price (measured in the islanddiscassign tree,
// same classify/entry machinery) is 134.266. This slice
// carries the outer-set subset of that mechanism so the
// form is pinned now and the pins survive the stack rebase
// (the general mechanism supersedes; composition in battery
// §4). The island contour still rides only with the host
// (child) set.
//
// Census (§0, probe ~/workspace/tmp-scratch/
// v426straddlechildclip/, EM6.35 feed 30 plunge 10 stepover
// 2.54 stepdown 3, depth 3 one level, gap 5): wholly-inside
// (island @75) 97.283, tangent (@80) 97.383 and disjoint
// (@105) 97.883 price unclipped in both trees — no clip
// where the island is wholly inside the outer set, tangent
// to its wall, or disjoint from it; the clip switches on
// disc partial overlap only (just-out @80.5: 97.393 ->
// 133.303). The form is stored/hand-record only: a real
// island cannot cross the outer wall (it merges with the
// outside material), and the classifier's child_outer gate
// (child centre inside a host island of the parent pocket)
// does not emit it; five-job delta zero. Generator census:
// the single-layer form (outer + island + child loops)
// flies 49 moves nominal 97.221 with no skips, and the
// stepped outer+island layer alone is skipped
// tool_too_large (intersecting loops) — the cross-clip
// price is the ring-set model's partial-overlap price, not
// a flown-validated one; the tangency discontinuity and
// the flown gap are filed residuals (battery §4).
//
// Hostile: a non-square rect child's setBbox is its
// outline bbox (v426nonsquarerectchild; was r-square,
// islanddiscassign §4.5); a bogus island
// perimeter below the record-consistency bound refuses the
// branch to the MRR (v426bogusislandfields, in this base);
// a child perimeter off pi*w does not change the outer
// clip (the clip reads the island disc against the outer
// set, not the child proof); estFinish attribution is a
// separate site and prices the form unchanged.
//
// Run: bun test lib/pipeline/est_pocket_island_outer_straddle.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  estPocket,
  estFinish,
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, stepover 2.54

type B = [number, number, number, number];
const isl = (b: B, perim?: number) => ({
  perim_mm: perim ?? Math.round(Math.PI * (b[2] - b[0]) * 1000) / 1000,
  bbox_mm: b,
  start_mm: [b[2], (b[1] + b[3]) / 2] as [number, number],
  outward_mm: [1, 0] as [number, number],
});
const islC = (cx: number, cy: number, r: number, perim?: number) =>
  isl([cx - r, cy - r, cx + r, cy + r], perim);
const childCirc = (cx: number, cy: number, r: number, perim?: number) => ({
  bbox_mm: [cx - r, cy - r, cx + r, cy + r] as B,
  perimeter_mm: perim ?? Math.round(2 * Math.PI * r * 1000) / 1000,
  shrink: 6.283,
  start_mm: [cx + r, cy] as [number, number],
  collapse_mm: r + 0.001,
});
const childRect = (b: B, cornerStart = false) => ({
  bbox_mm: b,
  perimeter_mm: 2 * (b[2] - b[0] + (b[3] - b[1])),
  shrink: 8,
  start_mm: (cornerStart
    ? [b[0], b[1]]
    : [b[2], (b[1] + b[3]) / 2]) as [number, number],
  collapse_mm: Math.min(b[2] - b[0], b[3] - b[1]) / 2 + 0.026,
});

// Outer R40 at (50,50), circular outer (corner_angles []).
function layer(
  island: ReturnType<typeof isl>,
  children: object[] = [],
  depth = 3,
  outer: object = {},
): PlanInputLayer {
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
      ...outer,
    } as PlanInputLayer["est"],
  };
}
const rectOuter = {
  perimeter_mm: 320,
  corner_angles_deg: [90, 90, 90, 90],
  shrink: 8,
  start_mm: [10, 10],
  area_mm2: 6400,
};
const canonical = (depth = 3) =>
  layer(islC(82, 50, 10), [childCirc(82, 50, 25)], depth);

describe("estPocketIsland: outer-wall straddle clips the outer rings", () => {
  test("canonical: island R10@82 hosted by child R25, disc crosses outer R40", () => {
    // Base 97.423 (outer rings unclipped closed).
    expect(estPocket(canonical(), tool, st)).toBeCloseTo(134.266, 3);
  });

  test("canonical at depth 8 (3 passes)", () => {
    // Base 270.714.
    expect(estPocket(canonical(8), tool, st)).toBeCloseTo(404.587, 3);
  });

  test("canonical with allowance 0.5", () => {
    // Base 95.413; wallOff 3.675 moves every ring.
    expect(estPocket(canonical(), tool, st, null, 0.5)).toBeCloseTo(131.119, 3);
  });

  test("just-out @80.5: clip switches on past tangency", () => {
    // Base 97.393. Tangent @80 stays unclipped (below).
    const L = layer(islC(80.5, 50, 10), [childCirc(80.5, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(133.303, 3);
  });

  test("far partial overlap @95 still clips", () => {
    // Base 97.683; island centre outside the outer disc,
    // disc still overlapping it (45 < 40 + 10).
    const L = layer(islC(95, 50, 10), [childCirc(95, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(110.729, 3);
  });

  test("rect island straddling the outer wall clips by its rect keep zone", () => {
    // Island 72..92 x 42..58 (perim 72), child R25@82.
    // Base 98.034.
    const L = layer(isl([72, 42, 92, 58], 72), [childCirc(82, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(143.499, 3); // cohort F re-pin: rectislandkeepzone rect zone, not disc
  });

  test("rect island disc-tangent but corners poke out: clip by corner extent", () => {
    // Island 70..90 x 40..60 (perim 80, proven rect): disc
    // extent 30 + 10 = 40 tangent, far corner
    // hypot(40, 10) = 41.231 > 40 — the shape-true extent
    // (islanddiscassign) clips. Base 98.527.
    const L = layer(isl([70, 40, 90, 60], 80), [childCirc(80, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(143.5, 3); // cohort F re-pin: rect keep zone
  });

  test("rect child 50x30 corner-start: outer clips, child reads outline setBbox", () => {
    // Base 96.012.
    const L = layer(islC(82, 50, 10), [childRect([57, 35, 107, 65], true)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(140.297, 3); // cohort F re-pin: ringclip rect-child inset rings
  });

  test("rect child 50x30 mid-start (no rect proof): outer still clips", () => {
    // Base 96.129. Suite-debt chunk O: childringclassify
    // a398e1f7 sole mover (inset-rect child rings; corner-
    // start twin 140.297).
    const L = layer(islC(82, 50, 10), [childRect([57, 35, 107, 65])]);
    expect(estPocket(L, tool, st)).toBeCloseTo(139.647, 3);
  });

  test("non-square rect child outline hostile: island outside true rect, inside old r-square", () => {
    // Island R3@(88,68) bbox 85..91 x 65..71: true rect
    // 57..107 x 35..65 excludes it (y > 65) and the outer
    // bbox excludes it too (x 91 > 90), so no set hosts it
    // and it prices at the no-host fallback. The r-square
    // setBbox 57..107 x 25..75 contained it, child-hosting
    // it and clipping the outer set (102.764, cohort F).
    // v426nonsquarerectchild: setBbox is the outline bbox.
    const L = layer(islC(88, 68, 3), [childRect([57, 35, 107, 65], true)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(74.538, 3);
  });

  test("bogus island perim 80 (rect-proof value): clip + contour as recorded", () => {
    // Base 98.567.
    const L = layer(islC(82, 50, 10, 80), [childCirc(82, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(144.716, 3); // cohort F re-pin: perim-80 rect proof keep zone
  });

  test("huge island perim 9999: contour as recorded, clip increment stands", () => {
    // Base 759.832; the clip adds the same outer-run
    // increment as canonical. Decision-pinned huge-perim
    // contour (v426bogusislandfields), never invented here.
    const L = layer(islC(82, 50, 10, 9999), [childCirc(82, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(796.675, 3);
  });

  test("child perimeter off pi*w: outer clip independent of child proof", () => {
    // Perim +1 / +0.04 (in proof band) / +0.06 (outside):
    // host is the child by bbox or circle either way, and
    // the outer clip reads the island disc only.
    // Bases 97.590 / 97.430 / 97.433.
    expect(
      estPocket(layer(islC(82, 50, 10), [childCirc(82, 50, 25, 158.08)]), tool, st),
    ).toBeCloseTo(134.433, 3);
    expect(
      estPocket(layer(islC(82, 50, 10), [childCirc(82, 50, 25, 157.12)]), tool, st),
    ).toBeCloseTo(134.273, 3);
    expect(
      estPocket(layer(islC(82, 50, 10), [childCirc(82, 50, 25, 157.14)]), tool, st),
    ).toBeCloseTo(134.276, 3);
  });

  test("rect outer 80x80: straddle clips the rect rings", () => {
    // Island bbox 72..92 pokes past the rect wall x=90;
    // bbox partial overlap. Base 116.524.
    const L = layer(islC(82, 50, 10), [childCirc(82, 50, 25)], 3, rectOuter);
    expect(estPocket(L, tool, st)).toBeCloseTo(165.067, 3);
  });

  test("rect outer just-out @80.5 clips; tangent @80 does not", () => {
    // Bases 116.494 / 116.484 (= pin, island bbox inside).
    const out = layer(islC(80.5, 50, 10), [childCirc(80.5, 50, 25)], 3, rectOuter);
    expect(estPocket(out, tool, st)).toBeCloseTo(164.168, 3);
    const tan = layer(islC(80, 50, 10), [childCirc(80, 50, 25)], 3, rectOuter);
    expect(estPocket(tan, tool, st)).toBeCloseTo(116.484, 3);
  });

  test("two children: island hosts on the small child, outer still clips", () => {
    // Island R10@82 inside child R10@82 (tangent) and
    // child R25@82; smallest containing set hosts, the big
    // child set does not clip (island wholly inside it),
    // the outer set does. Base 104.955.
    const L = layer(islC(82, 50, 10), [childCirc(82, 50, 25), childCirc(82, 50, 10)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(141.799, 3);
  });

  test("cross-shift: repeat pricing is stateless, allowance round-trips", () => {
    // State carried across runs: pricing the straddle, then
    // an unclipped form, then the straddle again must not
    // leak clip state between calls or mutate the record.
    const L = canonical();
    const first = estPocket(L, tool, st);
    expect(
      estPocket(layer(islC(75, 50, 10), [childCirc(75, 50, 25)]), tool, st),
    ).toBeCloseTo(97.283, 3);
    expect(estPocket(L, tool, st, null, 0.5)).toBeCloseTo(131.119, 3);
    expect(estPocket(L, tool, st)).toBe(first);
    expect(first).toBeCloseTo(134.266, 3);
  });
});

describe("estPocketIsland outer straddle: unchanged forms byte-identical", () => {
  test("wholly-inside island @75: no outer clip", () => {
    const L = layer(islC(75, 50, 10), [childCirc(75, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(97.283, 3);
  });

  test("tangent island @80: no outer clip", () => {
    const L = layer(islC(80, 50, 10), [childCirc(80, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(97.383, 3);
  });

  test("disjoint island @105: no outer clip", () => {
    const L = layer(islC(105, 50, 10), [childCirc(105, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(97.883, 3);
  });

  test("rect outer wholly-inside island @75: no clip", () => {
    const L = layer(islC(75, 50, 10), [childCirc(75, 50, 25)], 3, rectOuter);
    expect(estPocket(L, tool, st)).toBeCloseTo(116.384, 3);
  });

  test("no child: island straddling outer wall has no host, MRR as today", () => {
    expect(estPocket(layer(islC(82, 50, 10)), tool, st)).toBeCloseTo(74.538, 3); // cohort F re-pin: MRR fallback -0.860 composed
  });

  test("island R25 hosts child R10 and straddles outer: no host, MRR as today", () => {
    const L = layer(islC(70, 50, 25), [childCirc(70, 50, 10)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(74.538, 3); // cohort F re-pin: MRR fallback -0.860 composed
  });

  test("genuine child island and annulus host unchanged", () => {
    expect(
      estPocket(layer(islC(60, 60, 3), [childCirc(50, 50, 25)]), tool, st),
    ).toBeCloseTo(118.78, 3);
    expect(
      estPocket(layer(islC(50, 50, 25), [childCirc(50, 50, 10)]), tool, st),
    ).toBeCloseTo(54.351, 3);
  });

  test("bogus island perim 30: branch refuses to MRR as today", () => {
    // Perim 30 < 2 * max bbox span 40: record-consistency
    // validation (v426bogusislandfields) refuses; no clip
    // is invented on a refused record.
    const L = layer(islC(82, 50, 10, 30), [childCirc(82, 50, 25)]);
    expect(estPocket(L, tool, st)).toBeCloseTo(74.538, 3); // cohort F re-pin: MRR fallback -0.860 composed
  });

  test("degenerate island records: MRR fallback as today", () => {
    const nan = layer(
      {
        perim_mm: 62.832,
        bbox_mm: [Number.NaN, 40, 92, 60] as B,
        start_mm: [92, 50] as [number, number],
        outward_mm: [1, 0] as [number, number],
      },
      [childCirc(82, 50, 25)],
    );
    expect(estPocket(nan, tool, st)).toBeCloseTo(74.538, 3);
    const neg = layer(islC(82, 50, 10, -5), [childCirc(82, 50, 25)]);
    expect(estPocket(neg, tool, st)).toBeCloseTo(74.538, 3);
  });

  test("estFinish attribution composition: finish price unchanged by the clip", () => {
    // estFinish is a separate assignment site
    // (islanddiscassign §4.6); the rough cross-clip does
    // not move it. Base = pin.
    expect(estFinish(canonical(), tool, st)).toBeCloseTo(32.67, 3);
    expect(estFinish(canonical(8), tool, st)).toBeCloseTo(32.991, 3);
  });
});

// Generator hostile (§0 first-hand): the single-layer form
// flies outer rings + child-with-island rings, 49 moves,
// nominal 97.221, no skips; the stepped outer+island layer
// alone is skipped tool_too_large. The cross-clip price
// 134.266 is the ring-set partial-overlap model price —
// the flown gap is a filed residual, not hidden.
const SCRATCH = join(
  process.env.HOME!,
  "workspace/tmp-scratch/v426straddlechildclip-test",
);
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

type Move = { t: string; x: number; y: number; z: number; i?: number; j?: number; cw?: boolean };
function nominal(moves: Move[]): number {
  let feed = 0;
  let plunge = 0;
  let rapid = 0;
  let prev: Move | null = null;
  for (const m of moves) {
    if (prev) {
      if (m.t === "arc") {
        const cx = prev.x + (m.i ?? 0);
        const cy = prev.y + (m.j ?? 0);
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

describe("generator hostile: outer-wall straddle flown census", () => {
  test("single-layer flies 49 moves / 97.221; stepped outer+island skips", () => {
    const circle = (ln: string, cx: number, cy: number, r: number) =>
      `  0\nCIRCLE\n  8\n${ln}\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;
    const mkJob = (name: string, spec: [string, [number, number, number][]][]) => {
      const dir = mkdtempSync(join(SCRATCH, name + "-"));
      DIRS.push(dir);
      let ents = "";
      for (const [ln, cs] of spec) for (const [cx, cy, r] of cs) ents += circle(ln, cx, cy, r);
      writeFileSync(
        join(dir, "job.dxf"),
        `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`,
      );
      writeFileSync(
        join(dir, "job.json"),
        JSON.stringify(
          {
            job_version: 3,
            job_id: name,
            config_snapshot: {},
            z_top: 3.0,
            parts: [{ name: "P01", height_mm: 3, z_top: 3, top_z: 3 }],
            material: null,
            suggested_material: { x: 300, y: 300, thickness: 3 },
            layers: spec.map(([ln]) => ({
              layer: ln,
              operation: "pocket",
              part: "P01",
              start_depth: 0,
              cut_depth: 3,
              floor_z: 0,
              est: { perimeter_mm: 251.327, depth_mm: 3, loop_count: 1 },
            })),
            tool_plan: {
              chosen: "A",
              plans: [
                {
                  id: "A",
                  tools: [
                    {
                      id: "EM6.35",
                      kind: "endmill",
                      dia_mm: 6.35,
                      feed_mm_s: 30,
                      plunge_mm_s: 10,
                      spindle_rpm: 20000,
                      stepdown_mm: 3.0,
                      stepover_mm: 2.54,
                    },
                  ],
                  layers: spec.map(([ln]) => ({
                    operation: "pocket",
                    kind: "rough",
                    layer: ln,
                    tool_id: "EM6.35",
                    allowance_mm: 0,
                    tabs: null,
                  })),
                },
              ],
            },
            cut_order: ["drill", "pocket", "profile"],
          },
          null,
          2,
        ),
      );
      return toolpathsEnvelope(dir) as {
        ok: boolean;
        toolpaths?: {
          operations: { moves: Move[]; skipped: { reason: string }[] }[];
        };
      };
    };
    const single = mkJob("single", [
      ["POCKET_D3.00", [[50, 50, 40], [82, 50, 10], [82, 50, 25]]],
    ]);
    expect(single.ok).toBe(true);
    const sops = single.toolpaths!.operations;
    expect(sops.map((o) => o.moves.length)).toEqual([49]);
    expect(sops.map((o) => o.skipped)).toEqual([[]]);
    expect(nominal(sops[0]!.moves)).toBeCloseTo(97.221, 3);
    const stepped = mkJob("stepped", [
      ["POCKET_D3.00", [[50, 50, 40], [82, 50, 10]]],
      ["CHILD_D3.00", [[82, 50, 25], [82, 50, 10]]],
    ]);
    expect(stepped.ok).toBe(true);
    const tops = stepped.toolpaths!.operations;
    expect(tops.map((o) => o.moves.length)).toEqual([0, 16]);
    expect(tops[0]!.skipped.map((s) => s.reason)).toEqual(["tool_too_large"]);
    expect(nominal(tops[1]!.moves)).toBeCloseTo(26.779, 3);
  });
});
