// Outer profile rough must honour the wall allowance
// (roughfinish §4.2, v426outerrough).
//
// buildProfile's through-cut rough offsets inward by
// toolR + allowance (leaving the allowance on the hole wall for
// the finish entry), but the outer-profile rough offset outward
// by toolR alone — identical to the finish contour. A profile
// plan carrying allowance > 0 on an outer profile therefore
// flew the rough contour exactly on the wall (cutting the
// allowance away before the finish ever ran) and then flew the
// same contour again as the "finish": a duplicate traversal
// that finishes nothing.
//
// Reachability: the planner never emits a profile allowance
// (toolplan entry() hardcodes allowance_mm 0; finishVariant and
// the bull-nose pair split pockets only), so this exists only
// in stored/hand-written plans the generator accepts — the
// same caveat as the through-cut finish pass. The fix makes
// the outer rough offset toolR + allowance, mirroring the
// through-cut, so the finish entry is the only contour on the
// wall.
//
// Measured §0 (battery_v426outerrough_2026-12-09.log, 40x30
// outer rect, EM6.35 toolR 3.175, depth 8, tabs null):
//   allow0:   rough flat perim 159.949, bbox min -3.175
//   allow0.5: rough flat perim 159.949, bbox min -3.175,
//             finish flat perim 159.949, bbox min -3.175
//             (exact duplicate)
// After the fix allow0.5 rough sits at offset 3.675:
// perim 140 + 2*pi*3.675 = 163.090, bbox min -3.675, and the
// rough/finish perimeters differ by 2*pi*allowance = 3.142.
//
// Run: bun test lib/execution/outer_profile_rough_allowance.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426outerrough");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

type Move = { t: string; x: number; y: number; z: number; i?: number; j?: number; cw?: boolean };
type Op = {
  layer: string; operation: string; tool_id: string;
  pass: { kind: string; stepdown_index: number | null };
  moves: Move[];
};

function buildJob(allowance: number): Op[] {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  const rect: [number, number][] = [[0, 0], [40, 0], [40, 30], [0, 30], [0, 0]];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("PROFILE", rect)}  0\nENDSEC\n  0\nEOF\n`);
  const job = {
    job_version: 3, job_id: "outer-rough-allowance", config_snapshot: {}, z_top: 8.0,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 80, y: 80, thickness: 8 },
    layers: [
      { layer: "PROFILE", operation: "profile", part: "P01", start_depth: 0, cut_depth: 8.0,
        floor_z: 0, est: { depth_mm: 8.0, area_mm2: 1200, min_width_mm: 30, perimeter_mm: 140 } },
    ],
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [
        { operation: "profile", kind: "rough", layer: "PROFILE", tool_id: "EM6.35", allowance_mm: allowance,
          tabs: null },
      ] }] },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  const env = toolpathsEnvelope(dir) as unknown as {
    ok: boolean; error?: string;
    toolpaths?: { operations: Op[] };
  };
  expect(env.ok).toBe(true);
  return env.toolpaths!.operations;
}

// The flat traversal at zBot (rough bottom pass / finish planar
// revolution): its length is the contour perimeter and its
// extent is the offset contour's bbox — the lead-in approach
// point and the helical descent are excluded by the z filter.
function flatZBot(op: Op): { len: number; minX: number; maxX: number; minY: number; maxY: number } {
  let len = 0;
  const pts: [number, number][] = [];
  for (let k = 1; k < op.moves.length; k++) {
    const a = op.moves[k - 1]!, b = op.moves[k]!;
    if (b.t === "rapid" || Math.abs(a.z) > 1e-9 || Math.abs(b.z) > 1e-9) continue;
    pts.push([a.x, a.y], [b.x, b.y]);
    if (b.t === "arc") {
      const cx = a.x + (b.i ?? 0), cy = a.y + (b.j ?? 0);
      const r = Math.hypot(a.x - cx, a.y - cy);
      let d = Math.atan2(b.y - cy, b.x - cx) - Math.atan2(a.y - cy, a.x - cx);
      if (b.cw) { while (d >= 0) d -= 2 * Math.PI; } else { while (d <= 0) d += 2 * Math.PI; }
      len += r * Math.abs(d);
    } else {
      len += Math.hypot(b.x - a.x, b.y - a.y);
    }
  }
  return {
    len,
    minX: Math.min(...pts.map((p) => p[0])), maxX: Math.max(...pts.map((p) => p[0])),
    minY: Math.min(...pts.map((p) => p[1])), maxY: Math.max(...pts.map((p) => p[1])),
  };
}

describe("outer profile rough honours allowance (no duplicate finish contour)", () => {
  test("allow0.5: rough offset toolR+allowance, finish offset toolR", () => {
    const ops = buildJob(0.5);
    const rough = ops.filter((o) => o.pass.kind === "rough");
    const finish = ops.find((o) => o.pass.kind === "finish")!;
    expect(finish).toBeDefined();
    // Bottom rough level carries the flat zBot traversal.
    const r = flatZBot(rough[rough.length - 1]!);
    const f = flatZBot(finish);
    // Rough centre-line sits allowance outside the wall contour:
    // offset 3.175 + 0.5 = 3.675 from the 40x30 rect.
    expect(r.minX).toBeCloseTo(-3.675, 3);
    expect(r.maxX).toBeCloseTo(43.675, 3);
    expect(r.minY).toBeCloseTo(-3.675, 3);
    expect(r.maxY).toBeCloseTo(33.675, 3);
    expect(r.len).toBeCloseTo(140 + 2 * Math.PI * 3.675, 2);
    // Finish stays exactly on the wall: offset toolR.
    expect(f.minX).toBeCloseTo(-3.175, 3);
    expect(f.maxX).toBeCloseTo(43.175, 3);
    expect(f.len).toBeCloseTo(140 + 2 * Math.PI * 3.175, 2);
    // No duplicate contour: perimeters differ by 2*pi*allowance.
    expect(r.len - f.len).toBeCloseTo(2 * Math.PI * 0.5, 2);
    console.log(
      `outerrough allow0.5: rough perim ${r.len.toFixed(3)} minX ${r.minX} ` +
      `finish perim ${f.len.toFixed(3)} minX ${f.minX}`,
    );
  });

  test("allow0 control: no finish entry, rough offset toolR (unchanged)", () => {
    const ops = buildJob(0);
    expect(ops.find((o) => o.pass.kind === "finish")).toBeUndefined();
    const rough = ops.filter((o) => o.pass.kind === "rough");
    const r = flatZBot(rough[rough.length - 1]!);
    expect(r.minX).toBeCloseTo(-3.175, 3);
    expect(r.maxX).toBeCloseTo(43.175, 3);
    expect(r.len).toBeCloseTo(140 + 2 * Math.PI * 3.175, 2);
    console.log(`outerrough allow0: rough perim ${r.len.toFixed(3)} minX ${r.minX}`);
  });
});
