// Per-loop rough allowance on a clipped island loop
// (loopislandplanner §4.1, v426loopislandroughallow).
//
// A partial island finish (finish flies the clean loops,
// finish_clipped_by_island skips the clipped loop) strands
// the rough wall allowance on the clipped loop: the plan
// record carries ONE allowance_mm per entry, so the rough
// leaves stock on every loop and the finish removes it only
// where it flies. The unbuilt form is per-loop allowance:
// rough to design on the clipped loop, allowance only where
// the finish flies.
//
// Census / measured §0 (battery log, probe
// ~/workspace/tmp-scratch/v426loopislandroughallow/probe.ts):
// stored five jobs (container/eight_parts/kookabus/machined/
// real_container_auto job.json, read-only): 0 island layers,
// 0 loop_index, 0 wall_gap_mm in any; allowance_mm values
// only 0.0 / 0.5 — production delta on the five jobs zero.
// On this base the planner still refuses a partial finish
// whole-layer (adjacent v426loopislandplanner owns partial
// admission, DONE unmerged on the same base): gap 4.5 loop 0
// only — no EM4.76 finish in any of 10 plans, the EM3.17
// flies-both finish stands, so no produced plan strands
// allowance today. The flown form is the stored/hand pair:
// two 60x60 loops, loop 0 island right gap 5, rough EM9.53
// allowance 0.5 + finish EM6.35 — finish skips loop 0
// (finish_clipped_by_island), flies loop 1 (xmin 143.175 =
// wall + finishR); rough loop 0 xmin 25.265 = wall + roughR
// 4.765 + stranded 0.5, island contour xmax 80.265 (past the
// wall). Allowance 0 control: loop 0 xmin 24.765 (design).
// floor_stock 2 (bull-nose form): wall ring still allowance
// -offset above the stock, floor level inner rings only.
//
// Form: PlanLayer.allowance_by_loop_mm (per pocket outer
// loop index, the generator's skipped-record numbering)
// overrides allowance_mm loop by loop; absent = scalar on
// every loop, byte-identical. A bogus record (not an array,
// wrong length vs the flown outer loops, non-finite or
// negative entry) falls back to the scalar on every loop —
// never a partial bogus read. The planner does not emit the
// field until partial admission stacks (its producer +
// rough-price form ride that landing); stored/hand records
// are the producer today, as with the profile allowance.
//
// Run: bun test lib/execution/rough_allowance_by_loop.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { planTools, toolplanSettings, type PlanInputLayer } from "../pipeline/toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426loopislandroughallow-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

type Op = {
  pass: { kind: string };
  z_mm: number | null;
  moves: { x?: number; y?: number }[];
  skipped: { loop: number; reason: string }[];
  notes: string[];
};

function fly(roughExtra: Record<string, unknown>, finishExtra: Record<string, unknown> = {}): Op[] {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  const rect = (x0: number, y0: number, x1: number, y1: number) =>
    `  0\nLWPOLYLINE\n  8\nPOCKET_D8.00\n 90\n5\n 70\n1\n` +
    [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
      .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  // Loop 0: 20..80, island 55..75 (right gap 5 clips EM6.35).
  // Loop 1: 140..200, clean.
  const ents = rect(20, 20, 80, 80) + rect(55, 40, 75, 60) + rect(140, 20, 200, 80);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  const layers = [{
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0,
    est: {
      depth_mm: 8, area_mm2: 6400, min_width_mm: 14, perimeter_mm: 480,
      loop_count: 2, bbox_mm: [20, 20, 200, 80],
      loop_rings: [
        { perim_mm: 240, shrink: 8, notches: [], collapse_mm: 30, bbox_mm: [20, 20, 80, 80] },
        { perim_mm: 240, shrink: 8, notches: [], collapse_mm: 30, bbox_mm: [140, 20, 200, 80] },
      ],
      island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: [55, 40, 75, 60], start_mm: [75, 50],
        outward_mm: [1, 0], loop_index: 0, wall_gap_mm: 5,
      }],
    },
  }];
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: "roughallow", config_snapshot: {}, z_top: 8.0,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 240, y: 120, thickness: 8 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [
        { id: "EM9.53", kind: "endmill", dia_mm: 9.53, feed_mm_s: 30,
          plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 3.812 },
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
          plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
      layers: [
        { operation: "pocket", kind: "rough", layer: "POCKET_D8.00",
          tool_id: "EM9.53", allowance_mm: 0.5, tabs: null, ...roughExtra },
        { operation: "pocket", kind: "finish", layer: "POCKET_D8.00",
          tool_id: "EM6.35", allowance_mm: 0, tabs: null, ...finishExtra }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as { ok: boolean; toolpaths?: { operations: Op[] } };
  expect(env.ok).toBe(true);
  return env.toolpaths!.operations;
}

// Rough wall-ring extent per loop on the first rough level:
// xmin = wall + roughR + that loop's allowance.
function roughExtents(ops: Op[]) {
  const rough = ops.find((o) => o.pass.kind === "rough")!;
  const pts = rough.moves.filter((m) => m.x !== undefined) as { x: number; y: number }[];
  const loop0 = pts.filter((m) => m.x < 110);
  const loop1 = pts.filter((m) => m.x >= 110);
  return {
    loop0Xmin: Math.min(...loop0.map((m) => m.x)),
    loop0Xmax: Math.max(...loop0.map((m) => m.x)),
    loop1Xmin: Math.min(...loop1.map((m) => m.x)),
  };
}

describe("rough allowance by loop: clipped loop roughs to design", () => {
  test("allowance_by_loop [0, 0.5]: loop 0 design, loop 1 allowance, finish partial", () => {
    const ops = fly({ allowance_by_loop_mm: [0, 0.5] });
    const ext = roughExtents(ops);
    // Base: loop0Xmin 25.265 / loop0Xmax 80.265 (scalar 0.5
    // stranded; field unread).
    expect(ext.loop0Xmin).toBeCloseTo(24.765, 3);
    expect(ext.loop0Xmax).toBeCloseTo(75.245, 3); // v428fullpassh2pins re-pin: v428em1cavityrest disc-safe clip, xmax = wall 80 - (roughR 4.765 - 0.01); was 79.765 unclipped island contour, disc to 84.53 past the wall
    expect(ext.loop1Xmin).toBeCloseTo(145.265, 3);
    const finish = ops.find((o) => o.pass.kind === "finish")!;
    expect(finish.skipped).toEqual([
      expect.objectContaining({ loop: 0, reason: "finish_clipped_by_island" }),
    ]);
    const fpts = finish.moves.filter((m) => m.x !== undefined) as { x: number }[];
    expect(Math.min(...fpts.map((m) => m.x))).toBeCloseTo(143.175, 3);
  });

  test("absent field: scalar allowance on every loop (today)", () => {
    const ext = roughExtents(fly({}));
    expect(ext.loop0Xmin).toBeCloseTo(25.265, 3);
    expect(ext.loop1Xmin).toBeCloseTo(145.265, 3);
  });

  test("bogus records fall back to the scalar on every loop", () => {
    for (const bogus of [[0], [0, -0.5], [0, null], "0,0.5", [0, 0.5, 0]]) {
      const ext = roughExtents(fly({ allowance_by_loop_mm: bogus }));
      expect(ext.loop0Xmin).toBeCloseTo(25.265, 3);
      expect(ext.loop1Xmin).toBeCloseTo(145.265, 3);
    }
  });

  test("floor_stock form: clipped loop wall to design above the stock", () => {
    const ops = fly({ allowance_by_loop_mm: [0, 0.5], floor_stock_mm: 2 });
    const ext = roughExtents(ops);
    expect(ext.loop0Xmin).toBeCloseTo(24.765, 3);
    expect(ext.loop1Xmin).toBeCloseTo(145.265, 3);
    // Floor level still inner-rings only on both loops.
    const floor = ops.filter((o) => o.pass.kind === "rough").at(-1)!;
    expect(floor.z_mm).toBe(0);
    const pts = floor.moves.filter((m) => m.x !== undefined) as { x: number }[];
    expect(Math.min(...pts.filter((m) => m.x < 110).map((m) => m.x))).toBeGreaterThan(24.765);
  });
});

describe("planner coordination: producer wired at stack", () => {
  test("partial-clip layer: partial rough carries allowance_by_loop_mm [0, 0.5]", () => {
    const CFG: ToolplanConfig = {
      feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
      max_corner_radius_mm: null, max_plans: 10, plunge_mm_s: null,
      spindle_rpm: 20000,
      standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
      standard_endmills_mm: [1, 0.8, 0.5], stepdown_mm: 3, stepover_pct: 40,
      tool_change_seconds: 120,
      tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
      max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
    };
    const ring = (bbox: [number, number, number, number]) => ({
      perim_mm: 188.496, shrink: 6.283, notches: [], collapse_mm: 30, bbox_mm: bbox,
    });
    const L: PlanInputLayer = {
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8, floor_z: 0,
      est: {
        perimeter_mm: 376.992, area_mm2: 5340.708, depth_mm: 8,
        min_width_mm: 14, corner_radius_mm: 0, floor_fillet_radius_mm: null,
        bbox_mm: [20, 20, 200, 80], loop_count: 2, shrink: 12.566,
        loop_rings: [ring([20, 20, 80, 80]), ring([140, 20, 200, 80])],
        island_count: 1,
        islands: [{
          perim_mm: 62.832, bbox_mm: [55, 40, 75, 60], start_mm: [75, 50],
          outward_mm: [1, 0], loop_index: 0, wall_gap_mm: 4.5,
        }],
      },
    };
    const { plans, error } = planTools([L], toolplanSettings(CFG), 70, { P01: 10 });
    expect(error).toBeNull();
    expect(plans.length).toBe(10);
    const roughs = plans.flatMap((p) => p.layers).filter((l) => l.kind === "rough" && "allowance_by_loop_mm" in l);
    expect(roughs.length).toBeGreaterThan(0);
    for (const l of roughs) expect(l.allowance_by_loop_mm).toEqual([0, 0.5]);
    expect(plans.flatMap((p) => p.layers).some((l) => l.tool_id === "EM4.76")).toBe(true);
  });
});

// Bogus allowance_by_loop_mm surfacing (v426allowancebyloopbogus,
// loopislandroughallow §4.3). Census on ce75833 (probe
// ~/workspace/tmp-scratch/v426allowancebyloopbogus/probe.ts):
// short [0] / long [0,0.5,0] / empty [] / string / negative /
// null-entry all fly scalar 25.265/145.265 with rough notes []
// — the stranded allowance is indistinguishable in-plan from
// the deliberate scalar form. Finish-carried and profile-
// carried forms likewise ignored with no note. Stored five
// jobs: 0 allowance_by_loop_mm anywhere; the planner producer
// (partialAllowanceByLoop) emits only correct-length [0/allow]
// forms, so bogus is a hand/stored-record form only and the
// rough price (meanAllowance, producer-side) has no bogus
// surface. Huge finite entry [0,1e6] is a VALID form today:
// loop 1 rings vanish inward (tool_too_large recorded, stock
// left, never a gouge) — decision-pinned below, not bogus.
// Fix form: the entry that ignores the field carries a note
// naming why; geometry byte-identical in every form.
describe("bogus allowance_by_loop_mm is surfaced in-plan, geometry unchanged", () => {
  const bogusNote = (ops: Op[]) =>
    ops.filter((o) => o.pass.kind === "rough")
      .flatMap((o) => o.notes).filter((n) => n.includes("allowance_by_loop_mm ignored"));

  test("wrong-length forms: scalar geometry + one note naming both counts", () => {
    for (const [bogus, len] of [[[0], 1], [[0, 0.5, 0], 3], [[], 0]] as const) {
      const ops = fly({ allowance_by_loop_mm: bogus });
      const ext = roughExtents(ops);
      expect(ext.loop0Xmin).toBeCloseTo(25.265, 3);
      expect(ext.loop1Xmin).toBeCloseTo(145.265, 3);
      const notes = bogusNote(ops);
      expect(notes.length).toBe(1);
      expect(notes[0]).toContain(`length ${len} != 2 pocket outer loops`);
      expect(notes[0]).toContain("scalar allowance 0.5 mm on every loop");
    }
  });

  test("non-array / negative / null-entry forms: scalar + note naming the defect", () => {
    const cases: [unknown, string][] = [
      ["0,0.5", "not an array"],
      [[0, -0.5], "entry 1"],
      [[0, null], "entry 1"],
    ];
    for (const [bogus, frag] of cases) {
      const ops = fly({ allowance_by_loop_mm: bogus });
      expect(roughExtents(ops).loop0Xmin).toBeCloseTo(25.265, 3);
      const notes = bogusNote(ops);
      expect(notes.length).toBe(1);
      expect(notes[0]).toContain(frag);
    }
  });

  test("valid and absent forms carry no bogus note (byte-identical surface)", () => {
    expect(bogusNote(fly({ allowance_by_loop_mm: [0, 0.5] }))).toEqual([]);
    expect(bogusNote(fly({}))).toEqual([]);
  });

  test("bull-nose floor_stock + bogus: note + scalar wall above the stock", () => {
    const ops = fly({ allowance_by_loop_mm: [0], floor_stock_mm: 2 });
    expect(roughExtents(ops).loop0Xmin).toBeCloseTo(25.265, 3);
    expect(bogusNote(ops).length).toBe(1);
  });

  test("finish-carried field: ignored, noted on the finish entry", () => {
    const ops = fly({}, { allowance_by_loop_mm: [0, 0.5] });
    expect(roughExtents(ops).loop0Xmin).toBeCloseTo(25.265, 3);
    const finish = ops.find((o) => o.pass.kind === "finish")!;
    expect(finish.notes.some((n) => n.includes("allowance_by_loop_mm ignored on finish"))).toBe(true);
    expect(bogusNote(ops)).toEqual([]);
  });

  test("huge finite entry is a valid form: loop vanishes inward, no bogus note", () => {
    const ops = fly({ allowance_by_loop_mm: [0, 1e6] });
    const ext = roughExtents(ops);
    expect(ext.loop0Xmin).toBeCloseTo(24.765, 3);
    const rough = ops.find((o) => o.pass.kind === "rough")!;
    expect(rough.skipped.some((s) => s.loop === 1 && s.reason === "tool_too_large")).toBe(true);
    expect(bogusNote(ops)).toEqual([]);
  });

  test("cross-shift: re-flying the same stored record notes exactly once, every run", () => {
    // fly() writes a fresh stored record each call; the note is
    // derived from the record, not accumulated state — two runs
    // of the same bogus record produce the identical single note.
    const a = bogusNote(fly({ allowance_by_loop_mm: [0] }));
    const b = bogusNote(fly({ allowance_by_loop_mm: [0] }));
    expect(a.length).toBe(1);
    expect(b).toEqual(a);
  });

  test("profile-carried field: ignored, noted once on the profile rough", () => {
    const dir = mkdtempSync(join(SCRATCH, "prof-"));
    DIRS.push(dir);
    const rect: [number, number][] = [[0, 0], [40, 0], [40, 30], [0, 30], [0, 0]];
    const body = rect.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
    writeFileSync(join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n  0\nLWPOLYLINE\n  8\nPROFILE\n 90\n5\n 70\n1\n${body}  0\nENDSEC\n  0\nEOF\n`);
    writeFileSync(join(dir, "job.json"), JSON.stringify({
      job_version: 3, job_id: "prof-bogus", config_snapshot: {}, z_top: 8.0,
      parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
      material: null, suggested_material: { x: 80, y: 80, thickness: 8 },
      layers: [{ layer: "PROFILE", operation: "profile", part: "P01", start_depth: 0,
        cut_depth: 8.0, floor_z: 0,
        est: { depth_mm: 8.0, area_mm2: 1200, min_width_mm: 30, perimeter_mm: 140 } }],
      tool_plan: { chosen: "A", plans: [{ id: "A",
        tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
          plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
        layers: [{ operation: "profile", kind: "rough", layer: "PROFILE", tool_id: "EM6.35",
          allowance_mm: 0.5, allowance_by_loop_mm: [0], tabs: null }] }] },
      cut_order: ["drill", "pocket", "profile"],
    }, null, 2));
    const env = toolpathsEnvelope(dir) as { ok: boolean; toolpaths?: { operations: Op[] } };
    expect(env.ok).toBe(true);
    const notes = env.toolpaths!.operations.flatMap((o) => o.notes)
      .filter((n) => n.includes("allowance_by_loop_mm ignored on profile"));
    expect(notes.length).toBe(1);
  });
});
