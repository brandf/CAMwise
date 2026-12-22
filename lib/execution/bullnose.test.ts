// V4.17: bull-nose corner-radius generation core.
//
// The tool model (tools.ts §3.2) already defines the bull-nose
// profile; the generator derives it via profileForPlanTool and uses
// two profile-derived quantities: the floor radius (R - rc, what the
// tool cuts at the tip plane) for the ring pitch, and the effective
// stepdown (max(stepdown, rc)) so no torus ridge survives below the
// finish's reach. The finish pass itself needs no geometric change —
// offset R, the torus leaves the intended fillet.
//
// Run: bun test lib/execution/bullnose.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  toolProfile,
  toolFloorRadiusMm,
  toolEffectiveStepdownMm,
  pocketRings,
  pocketGeometry,
  toolpathsEnvelope,
} from "./toolpaths.ts";
import { readDxfLoops } from "../geometry/dxf_read.ts";
import type { Loop, Seg } from "../geometry/index.ts";

type ToolIn = {
  id: string;
  kind: string;
  dia_mm: number;
  feed_mm_s: number;
  plunge_mm_s: number;
  spindle_rpm: number;
  stepdown_mm: number;
  stepover_mm: number;
  corner_radius_mm?: number | null;
  angle_deg?: number | null;
};

function tool(over: Partial<ToolIn>): ToolIn {
  return {
    id: "T", kind: "endmill", dia_mm: 6.35,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 0.5, stepover_mm: 2.54,
    ...over,
  };
}

describe("toolFloorRadiusMm", () => {
  test("flat endmill cuts R at the tip plane", () => {
    expect(toolFloorRadiusMm(tool({ kind: "endmill" }))).toBeCloseTo(3.175, 9);
  });

  test("bull-nose cuts R - rc at the tip plane", () => {
    expect(toolFloorRadiusMm(tool({ kind: "bull-nose", corner_radius_mm: 1 }))).toBeCloseTo(2.175, 9);
  });

  test("bull-nose rc = 0 degenerates to flat", () => {
    expect(toolProfile(tool({ kind: "bull-nose", corner_radius_mm: 0 })).kind).toBe("flat");
    expect(toolFloorRadiusMm(tool({ kind: "bull-nose", corner_radius_mm: 0 }))).toBeCloseTo(3.175, 9);
  });

  test("bull-nose rc = R degenerates to ball (floor radius 0)", () => {
    expect(toolProfile(tool({ kind: "bull-nose", corner_radius_mm: 3.175 })).kind).toBe("ball-nose");
    expect(toolFloorRadiusMm(tool({ kind: "bull-nose", corner_radius_mm: 3.175 }))).toBeCloseTo(0, 9);
  });

  test("ball-nose and V-bit have no flat at the tip", () => {
    expect(toolFloorRadiusMm(tool({ kind: "ball-nose" }))).toBeCloseTo(0, 9);
    expect(toolFloorRadiusMm(tool({ kind: "v-bit", angle_deg: 90 }))).toBeCloseTo(0, 9);
  });

  test("bull-nose without a recorded corner radius throws — never guessed", () => {
    expect(() => toolFloorRadiusMm(tool({ kind: "bull-nose" }))).toThrow(/corner_radius_mm/);
  });

  test("unknown kind throws", () => {
    expect(() => toolFloorRadiusMm(tool({ kind: "mystery" }))).toThrow(/unknown kind/);
  });
});

describe("toolEffectiveStepdownMm", () => {
  test("flat tool: stepdown unchanged", () => {
    expect(toolEffectiveStepdownMm(tool({ kind: "endmill", stepdown_mm: 0.5 }))).toBe(0.5);
  });

  test("bull-nose: stepdown clamped up to rc", () => {
    expect(toolEffectiveStepdownMm(tool({ kind: "bull-nose", corner_radius_mm: 1, stepdown_mm: 0.5 }))).toBe(1.0);
  });

  test("bull-nose: stepdown above rc unchanged", () => {
    expect(toolEffectiveStepdownMm(tool({ kind: "bull-nose", corner_radius_mm: 1, stepdown_mm: 2.0 }))).toBe(2.0);
  });

  test("bull-nose: stepdown equal to rc unchanged", () => {
    expect(toolEffectiveStepdownMm(tool({ kind: "bull-nose", corner_radius_mm: 0.5, stepdown_mm: 0.5 }))).toBe(0.5);
  });

  test("ball-nose: clamp is bull-nose only", () => {
    expect(toolEffectiveStepdownMm(tool({ kind: "ball-nose", stepdown_mm: 0.5 }))).toBe(0.5);
  });
});

function rectLoop(layer: string, x0: number, y0: number, x1: number, y1: number): Loop {
  const pts: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const segs = pts.map(([a, b], i) => {
    const [c, d] = pts[(i + 1) % pts.length]!;
    return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
  });
  return { layer, segs, closed: true };
}

// Offset of a square ring from its loop's walls: the ring is the
// square inset by d, so d is the minimum x over its line segments.
function ringOffset(segs: Seg[]): number {
  let m = Infinity;
  for (const s of segs) {
    if (s.kind !== "line") throw new Error("ringOffset expects line segments");
    m = Math.min(m, s.p1.x, s.p2.x);
  }
  return m;
}

describe("pocketRings bull-nose floor-radius pitch cap", () => {
  // 20x20 square, 6.35 mm tool, stepover 2.54: flat rings at
  // 3.175 / 5.715 / 8.255 (3 rings); bull-nose rc=1 (floorR 2.175)
  // rings at 3.175 / 5.35 / 7.525 / 9.7 (4 rings) — the pitch is
  // capped at the floor radius so the floor discs overlap and the
  // innermost ring covers the centre.
  const geom = pocketGeometry([rectLoop("P", 0, 0, 20, 20)]);
  const o = geom.outers[0]!;

  test("flat tool keeps the stepover pitch", () => {
    const rings = pocketRings(o, 3.175, 2.54, 3.175);
    expect(rings.rings.length).toBe(3);
    const offsets = rings.rings.map((r) => ringOffset(r.segs!));
    expect(offsets[0]).toBeCloseTo(3.175, 9);
    expect(offsets[1]).toBeCloseTo(5.715, 9);
    expect(offsets[2]).toBeCloseTo(8.255, 9);
  });

  test("bull-nose caps the pitch at the floor radius", () => {
    const rings = pocketRings(o, 3.175, 2.54, 3.175, 2.175);
    expect(rings.rings.length).toBe(4);
    const offsets = rings.rings.map((r) => ringOffset(r.segs!));
    expect(offsets[0]).toBeCloseTo(3.175, 9);
    expect(offsets[1]).toBeCloseTo(5.35, 9);
    expect(offsets[2]).toBeCloseTo(7.525, 9);
    expect(offsets[3]).toBeCloseTo(9.7, 9);
  });

  test("the cap closes the centre core the flat pitch leaves", () => {
    // 21.11x21.11 square (inradius 10.555): the flat pitch leaves
    // its last ring 2.30 mm from the centre — beyond the bull-nose
    // floor radius 2.175, so a 0.125 mm core stands at the floor.
    // The capped pitch puts the last ring 0.855 mm from the centre.
    const g2 = pocketGeometry([rectLoop("P", 0, 0, 21.11, 21.11)]);
    const o2 = g2.outers[0]!;
    const flat = pocketRings(o2, 3.175, 2.54, 3.175);
    const flatLast = ringOffset(flat.rings[flat.rings.length - 1]!.segs!);
    expect(10.555 - flatLast).toBeGreaterThan(2.175);
    const bull = pocketRings(o2, 3.175, 2.54, 3.175, 2.175);
    const bullLast = ringOffset(bull.rings[bull.rings.length - 1]!.segs!);
    expect(10.555 - bullLast).toBeLessThanOrEqual(2.175);
  });

  test("floorR >= stepover does not change the rings", () => {
    const rings = pocketRings(o, 3.175, 2.54, 3.175, 3.175);
    expect(rings.rings.length).toBe(3);
  });
});

// ---- synthetic job: 20x20 pocket, 5 mm deep, bull-nose vs flat ----
const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts
    .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`)
    .join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

function makePocketJob(toolEntry: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "bullnose-synth-"));
  SYNTH_DIRS.push(dir);
  // Closed flag only (70 = 1), no repeated first point: the
  // generator adds the closing segment for a closed LWPOLYLINE
  // (toolpaths.ts parseLwpl loop, F1 — pinned by the describe at
  // the end of this file), so the loop assembles closed as written.
  const square: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]];
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("POCKET_D5.00", square)}  0\nENDSEC\n  0\nEOF\n`,
  );
  const job = {
    job_version: 2,
    job_id: "bullnose-synthetic",
    z_top: 5.0,
    parts: null,
    material: null,
    suggested_material: { x: 100, y: 100, thickness: 5 },
    layers: [
      { layer: "POCKET_D5.00", operation: "pocket", start_depth: 0, cut_depth: 5.0,
        floor_z: 0, est: { depth_mm: 5.0, area_mm2: 400, min_width_mm: 20, perimeter_mm: 80 } },
    ],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [toolEntry],
        layers: [
          { operation: "pocket", kind: "rough", layer: "POCKET_D5.00", tool_id: toolEntry.id as string, allowance_mm: 0, tabs: null },
        ],
      }],
    },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  return dir;
}

type OpOut = { operation: string; layer: string; pass: { kind: string; stepdown_index: number | null }; z_mm: number | null; moves: unknown[]; skipped: unknown[] };

describe("bull-nose pocket end to end (toolpathsEnvelope)", () => {
  const bullTool = {
    id: "BR6.35", kind: "bull-nose", dia_mm: 6.35, corner_radius_mm: 1,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 0.5, stepover_mm: 2.54,
  };
  const flatTool = {
    id: "EM6.35", kind: "endmill", dia_mm: 6.35,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 0.5, stepover_mm: 2.54,
  };

  test("bull-nose rough levels use the clamped stepdown (5 levels, not 10)", () => {
    const dir = makePocketJob(bullTool);
    const out = toolpathsEnvelope(dir) as unknown as { ok: boolean; toolpaths?: { operations: OpOut[] } };
    expect(out.ok).toBe(true);
    const rough = out.toolpaths!.operations.filter((o) => o.operation === "pocket" && o.pass.kind === "rough");
    expect(rough.length).toBe(5);
    expect(rough.map((o) => o.z_mm)).toEqual([4, 3, 2, 1, 0]);
    for (const o of rough) {
      expect(o.moves.length).toBeGreaterThan(0);
      expect(o.skipped).toEqual([]);
    }
  });

  test("flat control on the same pocket: 10 levels at the recorded stepdown", () => {
    const dir = makePocketJob(flatTool);
    const out = toolpathsEnvelope(dir) as unknown as { ok: boolean; toolpaths?: { operations: OpOut[] } };
    expect(out.ok).toBe(true);
    const rough = out.toolpaths!.operations.filter((o) => o.operation === "pocket" && o.pass.kind === "rough");
    expect(rough.length).toBe(10);
    expect(rough.map((o) => o.z_mm)).toEqual([4.5, 4, 3.5, 3, 2.5, 2, 1.5, 1, 0.5, 0]);
  });
});

// ---- island-base fillet: rough floor level keeps off the island ----
// v427bullnoseislandbase: the classifier now shrinks a filleted
// island's outline to the island wall, so the generator's rough
// must not descend to the floor on the island contour (the
// island's wall ring — a flat disc at the floor cuts the
// island-base fillet, measured oopsie 22.6 mm3 on the fixture)
// nor on island-clipped inner rings at the clip distance (disc
// edge allowance from the wall, inside the fillet zone). The
// floor level (innerOnly) skips the island contour and re-clips
// rings/runs to centre-path clearance toolR + floor_stock from
// the island; the bull-nose finish contour shapes the fillet.
describe("bull-nose island-base floor level (toolpathsEnvelope)", () => {
  test("rough floor level keeps toolR + floor_stock from the island; finish contour reaches it", () => {
    const dir = mkdtempSync(join(tmpdir(), "bullnose-island-"));
    SYNTH_DIRS.push(dir);
    // 60x40 pocket around a 20x16 island (wall outlines, as the
    // classifier emits them), floor z9, depth 5.
    const outer: [number, number][] = [[-30, -20], [30, -20], [30, 20], [-30, 20]];
    const island: [number, number][] = [[-10, -8], [-10, 8], [10, 8], [10, -8]];
    writeFileSync(
      join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("POCKET_D5.00", outer)}${lwpolyline("POCKET_D5.00", island)}  0\nENDSEC\n  0\nEOF\n`,
    );
    const job = {
      job_version: 2,
      job_id: "bullnose-island-synthetic",
      z_top: 14.0,
      parts: null,
      material: null,
      suggested_material: { x: 120, y: 80, thickness: 14 },
      layers: [
        { layer: "POCKET_D5.00", operation: "pocket", start_depth: 0, cut_depth: 5.0,
          floor_z: 9, est: { depth_mm: 5.0, area_mm2: 2080, min_width_mm: 8, perimeter_mm: 200, floor_fillet_radius_mm: 2 } },
      ],
      tool_plan: {
        chosen: "A",
        plans: [{
          id: "A",
          tools: [
            { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 },
            { id: "BR6.35R2.00", kind: "bull-nose", dia_mm: 6.35, corner_radius_mm: 2, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 },
          ],
          layers: [
            { operation: "pocket", kind: "rough", layer: "POCKET_D5.00", tool_id: "EM6.35", allowance_mm: 0.5, floor_stock_mm: 2, tabs: null },
            { operation: "pocket", kind: "finish", layer: "POCKET_D5.00", tool_id: "BR6.35R2.00", allowance_mm: 0, tabs: null },
          ],
        }],
      },
      cut_order: ["drill", "pocket", "profile"],
    };
    writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
    type MoveOut = { t: string; x?: number; y?: number; z?: number };
    const out = toolpathsEnvelope(dir) as unknown as {
      ok: boolean;
      toolpaths?: {
        operations: {
          operation: string;
          pass: { kind: string };
          moves: MoveOut[];
        }[];
      };
    };
    expect(out.ok).toBe(true);
    const distIsland = (x: number, y: number): number => {
      const dx = Math.max(Math.abs(x) - 10, 0);
      const dy = Math.max(Math.abs(y) - 8, 0);
      return dx > 0 || dy > 0 ? Math.hypot(dx, dy) : -Math.min(10 - Math.abs(x), 8 - Math.abs(y));
    };
    // Sample every feed segment; at the floor (z <= 9.01) the
    // rough centre path must stay toolR + floor_stock - 0.01
    // from the island wall.
    const rough = out.toolpaths!.operations.filter(
      (o) => o.operation === "pocket" && o.pass.kind === "rough",
    );
    expect(rough.length).toBeGreaterThan(0);
    let minFloorGap = Infinity;
    for (const op of rough) {
      let prev: { x: number; y: number; z: number } | null = null;
      for (const m of op.moves) {
        if (m.x === undefined || m.y === undefined || m.z === undefined) continue;
        if (prev && m.t !== "rapid") {
          const n = Math.max(1, Math.ceil(Math.hypot(m.x - prev.x, m.y - prev.y) / 0.05));
          for (let i = 0; i <= n; i++) {
            const x = prev.x + ((m.x - prev.x) * i) / n;
            const y = prev.y + ((m.y - prev.y) * i) / n;
            const z = prev.z + ((m.z - prev.z) * i) / n;
            if (z <= 9.01) minFloorGap = Math.min(minFloorGap, distIsland(x, y));
          }
        }
        prev = { x: m.x, y: m.y, z: m.z };
      }
    }
    expect(minFloorGap).toBeGreaterThanOrEqual(3.175 + 2 - 0.01);
    // The finish contour does reach the island (centre path
    // toolR from the wall at the floor).
    const finish = out.toolpaths!.operations.find(
      (o) => o.operation === "pocket" && o.pass.kind === "finish",
    )!;
    const finishFloor = finish.moves.filter(
      (m) => m.t !== "rapid" && m.z !== undefined && m.z <= 9.01 && m.x !== undefined,
    );
    expect(finishFloor.length).toBeGreaterThan(0);
    expect(Math.min(...finishFloor.map((m) => distIsland(m.x!, m.y!)))).toBeLessThan(3.175 + 0.01);
  });
});

// ---- V4.14 follow-up F1: a closed LWPOLYLINE must close in the generator ----
// The same 20x20 pocket as makePocketJob, closed flag (70 = 1) only,
// no repeated first point: the flag is the only thing saying the loop
// closes, and both readDxfLoops and the generator honour it. (The
// older fixtures repeated the first point as a workaround for the
// generator not closing; that workaround is gone — v424stalecmts.)
function makePocketJobClosedFlagOnly(toolEntry: Record<string, unknown>): { dir: string; dxf: string } {
  const dir = mkdtempSync(join(tmpdir(), "f1-closed-flag-only-"));
  SYNTH_DIRS.push(dir);
  const square: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]];
  const dxf = `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("POCKET_D5.00", square)}  0\nENDSEC\n  0\nEOF\n`;
  writeFileSync(join(dir, "job.dxf"), dxf);
  const job = {
    job_version: 2,
    job_id: "f1-closed-flag-only",
    z_top: 5.0,
    parts: null,
    material: null,
    suggested_material: { x: 100, y: 100, thickness: 5 },
    layers: [
      { layer: "POCKET_D5.00", operation: "pocket", start_depth: 0, cut_depth: 5.0,
        floor_z: 0, est: { depth_mm: 5.0, area_mm2: 400, min_width_mm: 20, perimeter_mm: 80 } },
    ],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [toolEntry],
        layers: [
          { operation: "pocket", kind: "rough", layer: "POCKET_D5.00", tool_id: toolEntry.id as string, allowance_mm: 0, tabs: null },
        ],
      }],
    },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  return { dir, dxf };
}

describe("closed LWPOLYLINE without a repeated first point (toolpathsEnvelope)", () => {
  const flatTool = {
    id: "EM6.35", kind: "endmill", dia_mm: 6.35,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 0.5, stepover_mm: 2.54,
  };

  test("the view already closes it — readDxfLoops assembles 1 closed loop", () => {
    const { dxf } = makePocketJobClosedFlagOnly(flatTool);
    const loops = readDxfLoops(dxf).get("POCKET_D5.00")!;
    expect(loops.length).toBe(1);
    expect(loops[0]!.closed).toBe(true);
    expect(loops[0]!.segs.length).toBe(4);
  });

  test("the generator closes it too — the pocket cuts, not open_loop", () => {
    const { dir } = makePocketJobClosedFlagOnly(flatTool);
    const out = toolpathsEnvelope(dir) as unknown as { ok: boolean; toolpaths?: { operations: OpOut[] } };
    expect(out.ok).toBe(true);
    const rough = out.toolpaths!.operations.filter((o) => o.operation === "pocket" && o.pass.kind === "rough");
    expect(rough.length).toBe(10);
    expect(rough.map((o) => o.z_mm)).toEqual([4.5, 4, 3.5, 3, 2.5, 2, 1.5, 1, 0.5, 0]);
    // Exact moves per level, identical to the repeated-point flat
    // control above: the closed flag alone assembles the same loop
    // the repeated first point used to (v424stalecmts M1).
    // Decision pin (v426exactmovesaudit, grainmoves §4.2): this
    // pin is pocket-only — the fixture has no profile layer, so
    // the tab-less profile bottom traversal (buildProfile
    // isBottom && !useTabs, v426tablesszbot) that staled the
    // grain exact-moves pins cannot move it. Measured [17x9, 21]
    // unchanged at tablesszbot M1 parent, M2, and base 113410b;
    // no re-pin owed. The pocket-only assert below fails if a
    // profile op ever enters this fixture, forcing a re-audit.
    expect(
      out.toolpaths!.operations.every((o) => o.operation === "pocket"),
    ).toBe(true);
    expect(rough.map((o) => o.moves.length)).toEqual([17, 17, 17, 17, 17, 17, 17, 17, 17, 21]);
    for (const o of rough) {
      expect(o.skipped).toEqual([]);
    }
  });
});
