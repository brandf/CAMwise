// Composition of the vanishing-loop island drop with the
// main-loop vanishing drops (islandvanishloopattr §4.1,
// v426vanishislandcompose).
//
// Cohort A composed helicalvanishfinish (main flat/entry),
// helicalvanishpartial (helical hypot) and
// islandvanishloopattr (island contour/entry): single and
// all-vanishing + island now read 0 whole, and a vanishing
// loop beside a flown loop drops whole on the fallthrough
// path. But the attributed clip early-return path — taken
// when a sibling loop is clip-proven and siblings are known
// — prices every non-clipped ring whole: it skips clipped
// rings, vanishIslands and vanishing children, never a
// collapse-proven vanishing main ring. The vanishing loop
// resurrects there (flat + helical + entry).
//
// Measured §0 (battery_v426vanishislandcompose_2026-12-11.log,
// probe ~/workspace/tmp-scratch/v426vanishislandcompose/,
// EM6.35 feed 30 plunge 10 depth 8, base fbc6db86):
// G form (vanishing loop + wide-gap island, clip-proven
// loop, clean rect, siblings=[]) est 18.044201 vs clean-only
// 2.772566 — phantom 15.271635 = loop0 contour 214.6
// flat+helical / feed + one entry 0.960. Realistic R form
// (vanishing 20x6 no island, clip R30, clean 20x60) est
// 12.713817 vs clean 9.941251 — phantom 2.772566 exact;
// generator flies 11 moves for vanish+clip+clean, identical
// to clean-only (skipped tool_too_large +
// finish_clipped_by_island). Vanish+clip+vanish reads
// 18.044201, not 0. Controls already composed: A 12.202823
// (both sibling forms), B/all-vanishing+islands 0;
// collapse 3.176 / hostile / filled-notch G 23.018523
// stands; malformed notch entry G 18.044201 (island drops,
// main reader proves nothing — decision pin). Stored
// five-job census: 0 loop_rings / 0 islands on 61 layers,
// so the stored replan cannot move; exposure is
// fresh-classified/hand ests with a clip sibling.
//
// Model: the early-return ring loop skips a ring whose
// collapse_mm in [0, toolR] proves vanishing, not filled
// (notch width < 2*toolR and mouth <= 2*toolR — the
// fallthrough main reader's exact form, malformed notch
// entries prove nothing), beside the clipped skip. Every
// other path/form byte-identical.
//
// Suite-debt chunk7: unknown-sibling A/B/AV superseded by
// v426vanishstepedge bound pricing (decomposed in
// est_finish_island_vanish_loop header; AV unknown =
// 2 bounds + 2 islands + 4 entries = 17.251520, measured
// fresh); malformed-notch pin superseded by
// v426malformednotchasym 4425ed51 (G 18.044201 -> 23.018523,
// island stands with main).
//
// Run: bun test lib/pipeline/est_finish_vanish_island_compose.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, toolR 3.175

type Bbox = [number, number, number, number];
function island(perim: number, bbox: Bbox, extra: Record<string, unknown> = {}) {
  return {
    perim_mm: perim, bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number], ...extra,
  };
}
type Notch = { width_mm: number; mouth_mm: number; orig_mm: number; bbox_mm: Bbox };
function ring(perim: number, shrink: number, collapse: number, bbox?: Bbox, notches: Notch[] = []) {
  return {
    perim_mm: perim, shrink, notches, collapse_mm: collapse,
    ...(bbox ? { bbox_mm: bbox } : {}),
  };
}
function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0, est,
  };
}

// G: vanishing loop0 + wide-gap island, clip loop1, clean loop2.
const G = {
  perimeter_mm: 480.496, depth_mm: 8, loop_count: 3, shrink: 22.283,
  bbox_mm: [0, 0, 320, 80] as Bbox,
  loop_rings: [
    ring(240, 8, 3.0, [0, 0, 60, 60]),
    ring(188.496, 6.283, 30, [90, 20, 150, 80]),
    ring(52, 8, 30, [260, 20, 280, 80]),
  ],
  island_count: 2,
  islands: [
    island(40, [25, 25, 35, 35], { loop_index: 0, wall_gap_mm: 25 }),
    island(62.832, [95, 40, 115, 60], { loop_index: 1, wall_gap_mm: 5 }),
  ],
};
// R: realistic vanishing 20x6 (no island), clip R30, clean 20x60.
const R = {
  perimeter_mm: 400.496, depth_mm: 8, loop_count: 3, shrink: 22.283,
  bbox_mm: [0, 0, 320, 80] as Bbox,
  loop_rings: [
    ring(52, 8, 3.0, [0, 0, 20, 6]),
    ring(188.496, 6.283, 30, [140, 20, 200, 80]),
    ring(160, 8, 30, [260, 20, 280, 80]),
  ],
  island_count: 1,
  islands: [island(62.832, [165, 40, 185, 60], { loop_index: 1, wall_gap_mm: 5 })],
};

describe("estFinish composition: vanishing main drops on clip early-return too", () => {
  test("G clip-compose: clean loop only (2.773), phantom 15.272 gone", () => {
    expect(estFinish(pocket(G), tool, st, [])).toBeCloseTo(2.772566, 6);
  });

  test("R realistic vanish+clip+clean: clean only (9.941)", () => {
    expect(estFinish(pocket(R), tool, st, [])).toBeCloseTo(9.941251, 6);
  });

  test("vanish+clip+vanish: nothing flies, reads 0 whole", () => {
    const est = {
      ...G,
      loop_rings: [G.loop_rings[0]!, G.loop_rings[1]!, ring(52, 8, 3.0, [260, 20, 280, 80])],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBe(0);
  });

  test("collapse 0 and exactly toolR drop; wide notch is not filled", () => {
    for (const c of [0, 3.175]) {
      const est = { ...G, loop_rings: [ring(240, 8, c, [0, 0, 60, 60]), G.loop_rings[1]!, G.loop_rings[2]!] };
      expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(2.772566, 6);
    }
    const wide: Notch = { width_mm: 9, mouth_mm: 9, orig_mm: 1, bbox_mm: [28, 0, 32, 60] };
    const est = { ...G, loop_rings: [ring(240, 8, 3.0, [0, 0, 60, 60], [wide]), G.loop_rings[1]!, G.loop_rings[2]!] };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(2.772566, 6);
  });

  test("flown island on clean loop still prices beside the drops", () => {
    // R2: clean 60x60 + its wide-gap island; base 22.222902,
    // phantom is the same 2.772566 vanishing main.
    const est = {
      perimeter_mm: 480.496, depth_mm: 8, loop_count: 3, shrink: 22.283,
      bbox_mm: [0, 0, 380, 80] as Bbox,
      loop_rings: [
        ring(52, 8, 3.0, [0, 0, 20, 6]),
        ring(188.496, 6.283, 30, [140, 20, 200, 80]),
        ring(240, 8, 30, [260, 10, 320, 70]),
      ],
      island_count: 2,
      islands: [
        island(62.832, [165, 40, 185, 60], { loop_index: 1, wall_gap_mm: 5 }),
        island(28, [285, 35, 295, 45], { loop_index: 2, wall_gap_mm: 25 }),
      ],
    };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(19.450336, 6);
  });
});

describe("estFinish composition controls stand", () => {
  test("already composed: A both sibling forms, B and all-vanishing read 0", () => {
    const A = {
      perimeter_mm: 240.496, depth_mm: 8, loop_count: 2, shrink: 14.283,
      bbox_mm: [0, 0, 200, 80] as Bbox,
      loop_rings: [ring(52, 8, 3.0, [0, 0, 20, 6]), ring(188.496, 6.283, 30, [140, 20, 200, 80])],
      island_count: 1,
      islands: [island(28, [5, 1, 15, 5], { loop_index: 0 })],
    };
    expect(estFinish(pocket(A), tool, st)).toBeCloseTo(20.828584, 6);
    expect(estFinish(pocket(A), tool, st, [])).toBeCloseTo(12.202823, 6);
    const B = {
      perimeter_mm: 52, depth_mm: 8, loop_count: 1, shrink: 8,
      bbox_mm: [0, 0, 20, 6] as Bbox,
      loop_rings: [ring(52, 8, 3.0, [0, 0, 20, 6])],
      island_count: 1,
      islands: [island(28, [5, 1, 15, 5], { loop_index: 0 })],
    };
    expect(estFinish(pocket(B), tool, st)).toBeCloseTo(8.625760, 6);
    expect(estFinish(pocket(B), tool, st, [])).toBe(0);
    const AV = {
      perimeter_mm: 104, depth_mm: 8, loop_count: 2, shrink: 16,
      bbox_mm: [0, 0, 200, 80] as Bbox,
      loop_rings: [ring(52, 8, 3.0, [0, 0, 20, 6]), ring(52, 8, 3.175, [100, 0, 120, 6])],
      island_count: 2,
      islands: [
        island(28, [5, 1, 15, 5], { loop_index: 0 }),
        island(28, [105, 1, 115, 5], { loop_index: 1 }),
      ],
    };
    expect(estFinish(pocket(AV), tool, st)).toBeCloseTo(17.251520, 6);
    expect(estFinish(pocket(AV), tool, st, [])).toBe(0);
  });

  test("sliver/hostile/filled collapse on G stands whole (23.019)", () => {
    for (const c of [3.176, -1, NaN, Infinity, 9999]) {
      const est = { ...G, loop_rings: [ring(240, 8, c, [0, 0, 60, 60]), G.loop_rings[1]!, G.loop_rings[2]!] };
      expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(23.018523, 6);
    }
    const notch: Notch = { width_mm: 4, mouth_mm: 4, orig_mm: 1, bbox_mm: [28, 0, 32, 60] };
    const est = { ...G, loop_rings: [ring(240, 8, 3.0, [0, 0, 60, 60], [notch]), G.loop_rings[1]!, G.loop_rings[2]!] };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(23.018523, 6);
  });

  test("malformed notch entry: proves nothing, island stands with main (23.019)", () => {
    const est = { ...G, loop_rings: [ring(240, 8, 3.0, [0, 0, 60, 60], [null as never]), G.loop_rings[1]!, G.loop_rings[2]!] };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(23.018523, 6);
  });

  test("cross-shift: same record re-priced across sibling knowledge, unmutated", () => {
    const layer = pocket(structuredClone(R));
    const before = JSON.stringify(layer.est);
    const unknown1 = estFinish(layer, tool, st);
    const known = estFinish(layer, tool, st, []);
    const unknown2 = estFinish(layer, tool, st);
    expect(unknown2).toBe(unknown1);
    expect(known).toBeCloseTo(9.941251, 6);
    expect(JSON.stringify(layer.est)).toBe(before);
  });
});

// Generator hostile (§0 first-hand): vanish + clip + clean
// flies the clean loop only, moves identical to clean-only.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426vanishislandcompose-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
function fly(name: string, ents: string, layers: PlanInputLayer[]) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 8.0,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 400, y: 200, thickness: 8 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: layers[0]!.layer,
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[]; skipped: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return { moves: op.moves.length, skipped: op.skipped.map((s) => s.reason) };
}
const circle = (layer: string, cx: number, cy: number, r: number) =>
  `  0\nCIRCLE\n  8\n${layer}\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;
const rectEnt = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n5\n 70\n1\n` +
  [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
    .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");

describe("generator hostile: vanish+clip+clean flies clean only", () => {
  test("moves identical to clean-only; est prices clean only", () => {
    const composed = fly("compose",
      rectEnt("POCKET_D8.00", 0, 0, 20, 6) + rectEnt("POCKET_D8.00", 5, 1, 15, 5) +
      circle("POCKET_D8.00", 170, 50, 30) + circle("POCKET_D8.00", 185, 50, 10) +
      rectEnt("POCKET_D8.00", 260, 20, 280, 80),
      [pocket(R)]);
    const clean = fly("clean-only",
      rectEnt("POCKET_D8.00", 260, 20, 280, 80), [pocket(R)]);
    expect(composed.moves).toBe(clean.moves);
    expect(composed.skipped).toEqual(["tool_too_large", "finish_clipped_by_island"]);
    expect(estFinish(pocket(R), tool, st, [])).toBeCloseTo(9.941251, 6);
  });
});
