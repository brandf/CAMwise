// Stored/hand-plan side of the fractional tab count
// (v426fractionaltabcount; planner/estimator pins in
// lib/pipeline/fractional_tab_count.test.ts).
//
// The generator reads plan.tabs.count straight from the
// stored job.json — no validation on that route — so a
// fractional stored count reached distributeTabs, whose
// fix-up produced a fractional per-loop count and
// tabSpans centred the last span on the loop end: at
// length 0.015 the clamped half-span filtered empty and
// the bottom pass flew the diagonal with 0 tabs declared
// (tabbedtinyspan §4.1); at length 5 the end span flew
// half-width with 2 verticals instead of 3. The fix
// rounds the stored count to the nearest integer at
// buildProfile entry (same rule as tabsForLayer), so
// spans centre inside the loop and the declared count,
// positions, and flown verticals agree. Integer stored
// counts are byte-identical; the stored record itself
// is never rewritten (cross-shift pin below).
//
// Run: bun test lib/execution/fractional_tab_count.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, readFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426fractionaltabcount");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function lw(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

type Move = { t: string; x: number; y: number; z: number };
type Op = {
  layer: string;
  pass?: { kind: string };
  tabs: { count: number; positions: { loop: number; s_mm: number }[] } | null;
  moves: Move[];
};

/** Through slot w x h, EM1 (feed 30, plunge 10, stepdown 3),
 * depth 10, stored tabs as given. The flown contour is the
 * slot offset inward by toolR 0.5 (+ allowance on the rough):
 * 8x8 allowance 0 -> perim 28. Returns every THROUGH_CUT
 * entry's declared tabs plus tab-band transitions. */
function run(w: number, h: number, tabs: { count: number; length_mm: number; thickness_mm: number }, allowance = 0) {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  const outer: [number, number][] = [[-20, -20], [80, -20], [80, 80], [-20, 80], [-20, -20]];
  const slot: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h], [0, 0]];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lw("PROFILE", outer)}${lw("THROUGH_CUT", slot)}  0\nENDSEC\n  0\nEOF\n`);
  const job = {
    job_version: 3, job_id: "fractab", config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 120, y: 120, thickness: 10 },
    layers: [
      { layer: "PROFILE", operation: "profile", part: "P01", start_depth: 0, cut_depth: 10, floor_z: 0, est: { depth_mm: 10, perimeter_mm: 400, min_width_mm: 8 } },
      { layer: "THROUGH_CUT", operation: "profile", part: "P01", start_depth: 0, cut_depth: 10, floor_z: 0, est: { depth_mm: 10, perimeter_mm: 2 * (w + h), min_width_mm: Math.min(w, h) } },
    ],
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM1", kind: "endmill", dia_mm: 1, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 0.4 }],
      layers: [
        { operation: "profile", kind: "rough", layer: "PROFILE", tool_id: "EM1", allowance_mm: 0, tabs: { count: 4, length_mm: 5, thickness_mm: 1 } },
        { operation: "profile", kind: "rough", layer: "THROUGH_CUT", tool_id: "EM1", allowance_mm: allowance, tabs },
      ] }] },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  const generate = () => {
    const env = toolpathsEnvelope(dir) as unknown as { ok: boolean; error?: string; toolpaths?: { operations: Op[] } };
    expect(env.ok).toBe(true);
    return env.toolpaths!.operations.filter((o) => o.layer === "THROUGH_CUT").map((op) => {
      let verticals = 0, diagonals = 0;
      for (let i = 1; i < op.moves.length; i++) {
        const m = op.moves[i]!, p = op.moves[i - 1]!;
        if (m.t !== "feed") continue;
        const dxy = Math.hypot(m.x - p.x, m.y - p.y), dz = m.z - p.z;
        if (dxy < 1e-9 && Math.abs(Math.abs(dz) - tabs.thickness_mm) < 1e-9) verticals++;
        if (dxy > 0.001 && Math.abs(dz + tabs.thickness_mm) < 1e-9) diagonals++;
      }
      return { kind: op.pass?.kind, declared: op.tabs, verticals, diagonals, moves: op.moves };
    });
  };
  return { dir, generate };
}
const bottom = (w: number, h: number, tabs: { count: number; length_mm: number; thickness_mm: number }, allowance = 0) => {
  const ops = run(w, h, tabs, allowance).generate();
  return ops[ops.length - 1]!;
};

describe("fractional stored tab count: generator rounds, spans centre inside the loop", () => {
  test("0.5 length 0.015: 1 tab centred at s=14, 3 verticals, no diagonal", () => {
    const r = bottom(8, 8, { count: 0.5, length_mm: 0.015, thickness_mm: 1 });
    expect(r.declared!.count).toBe(1);
    expect(r.declared!.positions.map((p) => p.s_mm)).toEqual([14]);
    expect(r.verticals).toBe(3);
    expect(r.diagonals).toBe(0);
  });

  test("1.5 length 5: 2 tabs at s=7/21, 5 verticals (no half-span on the seam)", () => {
    const r = bottom(8, 8, { count: 1.5, length_mm: 5, thickness_mm: 1 });
    expect(r.declared!.count).toBe(2);
    expect(r.declared!.positions.map((p) => p.s_mm)).toEqual([7, 21]);
    expect(r.verticals).toBe(5);
    expect(r.diagonals).toBe(0);
  });

  test("0.4 / negative round to 0: placed-0 diagonal, declared 0", () => {
    for (const count of [0.4, -1]) {
      const r = bottom(8, 8, { count, length_mm: 5, thickness_mm: 1 });
      expect(r.declared!.count).toBe(0);
      expect(r.verticals).toBe(0);
      expect(r.diagonals).toBe(1);
    }
  });

  test("hostile length 0.005 with count 0.5: spans still filter empty, diagonal flies", () => {
    const r = bottom(8, 8, { count: 0.5, length_mm: 0.005, thickness_mm: 1 });
    expect(r.declared!.count).toBe(0);
    expect(r.diagonals).toBe(1);
  });

  test("even-split fit cap: 2.5 on perim-7.6 contour places the 1 tab that fits", () => {
    const r = bottom(3.8, 2, { count: 2.5, length_mm: 5, thickness_mm: 1 });
    expect(r.declared!.count).toBe(1);
    expect(r.verticals).toBe(3);
    expect(r.diagonals).toBe(0);
  });

  test("huge stored count 10000: fit cap places 3, unchanged", () => {
    const r = bottom(8, 8, { count: 10000, length_mm: 5, thickness_mm: 1 });
    expect(r.declared!.count).toBe(3);
    expect(r.verticals).toBe(7);
    expect(r.diagonals).toBe(0);
  });

  test("finish pass: 0.5 length 0.02 allowance 0.5 — rough and finish each lift 1 centred tab", () => {
    const ops = run(8, 8, { count: 0.5, length_mm: 0.02, thickness_mm: 1 }, 0.5).generate();
    const rough = ops.filter((o) => o.kind === "rough").pop()!;
    const finish = ops.find((o) => o.kind === "finish")!;
    // Rough contour perim 24 (allowance offset), finish 28;
    // the finish span maps by arc fraction, centre 12 -> 14,
    // width shrinking/growing with the perimeter ratio but
    // never re-filtered.
    expect(rough.declared!.positions.map((p) => p.s_mm)).toEqual([12]);
    expect(finish.declared!.positions.map((p) => p.s_mm)).toEqual([14]);
    expect(rough.verticals).toBe(3);
    expect(finish.verticals).toBe(3);
    expect(rough.diagonals + finish.diagonals).toBe(0);
  });

  test("integer control: count 4 length 0.011 positions/verticals unchanged", () => {
    const r = bottom(8, 8, { count: 4, length_mm: 0.011, thickness_mm: 1 });
    expect(r.declared!.count).toBe(4);
    expect(r.declared!.positions.map((p) => p.s_mm)).toEqual([3.5, 10.5, 17.5, 24.5]);
    expect(r.verticals).toBe(9);
    expect(r.diagonals).toBe(0);
  });

  test("cross-shift: regenerating the same stored job is identical and never rewrites it", () => {
    const { dir, generate } = run(8, 8, { count: 0.5, length_mm: 0.015, thickness_mm: 1 });
    const before = readFileSync(join(dir, "job.json"), "utf8");
    const first = generate();
    const second = generate();
    expect(second.map((o) => o.moves)).toEqual(first.map((o) => o.moves));
    expect(first[first.length - 1]!.declared!.count).toBe(1);
    expect(readFileSync(join(dir, "job.json"), "utf8")).toBe(before);
    expect(JSON.parse(before).tool_plan.plans[0].layers[1].tabs.count).toBe(0.5);
  });
});
