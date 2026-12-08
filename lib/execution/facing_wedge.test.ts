// V4.14 follow-up: facing corner wedge — M1 regression test.
// At a sharp (convex) corner the EM6.35 disc centred on the inset
// contour can't reach the vertex (4.49 mm away), leaving a wedge of
// R^2*(1-pi/4) = 2.163 mm^2 per 90-degree corner uncut above the
// part top (stock_extra_above on eight_parts P01/P03/P04/P05/P08,
// kookabus P02/P03). The facing contour pass (offsetLoop -toolR)
// miters the corner; the raster's keep() also requires the centre
// to stay a tool radius from every wall, so no raster line reaches
// the wedge either. The test pins the geometric condition for a
// zero wedge: every convex corner vertex must lie within one tool
// radius of the cutting path (then the disc covers the vertex).
//
// Run: bun test lib/execution/facing_wedge.test.ts (pure, no kernel).
import { describe, test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolpathsEnvelope } from "./toolpaths.ts";

type Move =
  | { t: "rapid"; x: number; y: number; z: number }
  | { t: "feed"; x: number; y: number; z: number }
  | { t: "arc"; x: number; y: number; z: number; i: number; j: number; cw: boolean };

type Op = {
  layer: string;
  operation: string;
  z_mm: number | null;
  moves: Move[];
};

type ToolpathsSection = {
  operations: Op[];
};

const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts
    .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`)
    .join("");
  // 70/0 + the first point repeated at the end: the loop closes by
  // geometry (the assembler chains the last segment back to the
  // first point), which works on the base tree too — the closed
  // flag alone (70/1, no repeated point) assembles OPEN here until
  // the F1 closed-LWPOLYLINE fix lands.
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n0\n${body}`;
}

// The b16 synthetic job: a 2 mm part in 5 mm stock, 40x40 square,
// EM6.35, facing depth 3.0, stepdown 3.0 (one level).
function makeSyntheticJob(): string {
  const dir = mkdtempSync(join(tmpdir(), "wedge-synth-"));
  SYNTH_DIRS.push(dir);
  // 40x40 square, first point repeated to close it (see lwpolyline).
  const square: [number, number][] = [[0, 0], [40, 0], [40, 40], [0, 40], [0, 0]];
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("FACING", square)}${lwpolyline("PROFILE_THRU", square)}  0\nENDSEC\n  0\nEOF\n`,
  );
  const tool = {
    id: "EM6.35", kind: "endmill", dia_mm: 6.35,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 3.0, stepover_mm: 2.54,
  };
  const job = {
    job_version: 2,
    job_id: "wedge-synthetic",
    z_top: 2.0,
    parts: null,
    // B7: the 5 mm stock is EXPLICIT material — the suggested 5
    // below is a planning hint and never sets the board. (Before
    // B7 this fixture's facing depth came from suggested_material;
    // without this the facing is zero-depth and the contour pass
    // has no moves.)
    material: { thickness: 5 },
    suggested_material: { x: 100, y: 100, thickness: 5 },
    layers: [
      { layer: "FACING", operation: "facing", start_depth: 0, cut_depth: 3.0,
        floor_z: 2.0, est: { depth_mm: 3.0, area_mm2: 1600, min_width_mm: 40, perimeter_mm: 160 } },
      { layer: "PROFILE_THRU", operation: "profile", start_depth: 0, cut_depth: 2.0,
        est: { depth_mm: 2.0, perimeter_mm: 160, area_mm2: 1600 } },
    ],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [tool],
        layers: [
          { operation: "facing", kind: "endmill", layer: "FACING", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
          // Real plans always carry tabs on a profile layer (tabs:
          // null crashes buildProfile's tabSpans read on this base
          // — the F1 slice guards that; the facing layer takes none).
          { operation: "profile", kind: "endmill", layer: "PROFILE_THRU", tool_id: "EM6.35", allowance_mm: 0, tabs: { count: 4, length_mm: 5.0, thickness_mm: 1.0 } },
        ],
      }],
    },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  return dir;
}

function distToSeg(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
  let t = L2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Min distance from a point to the cutting path (feed + arc moves
 * at depth; rapids are travel, not cutting). Arc moves are sampled
 * at 1 degree so the distance is to the arc, not just its ends. */
function minDistToCuttingPath(moves: Move[], p: { x: number; y: number }): number {
  let md = Infinity;
  let prev: { x: number; y: number } | null = null;
  for (const m of moves) {
    if (m.t === "rapid") {
      prev = { x: m.x, y: m.y };
      continue;
    }
    if (prev !== null) {
      if (m.t === "feed") {
        md = Math.min(md, distToSeg(p, prev, { x: m.x, y: m.y }));
      } else {
        const c = { x: prev.x + m.i, y: prev.y + m.j };
        const r = Math.hypot(m.i, m.j);
        const a0 = Math.atan2(prev.y - c.y, prev.x - c.x);
        const a1 = Math.atan2(m.y - c.y, m.x - c.x);
        const span = m.cw ? -((a0 - a1 + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI) : ((a1 - a0 + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI);
        const steps = Math.max(8, Math.ceil(Math.abs(span) / (Math.PI / 180)));
        for (let k = 0; k <= steps; k++) {
          const a = a0 + (span * k) / steps;
          md = Math.min(md, Math.hypot(p.x - (c.x + r * Math.cos(a)), p.y - (c.y + r * Math.sin(a))));
        }
      }
    }
    prev = { x: m.x, y: m.y };
  }
  return md;
}

describe("facing corner wedge (V4.14 follow-up)", () => {
  test("the contour pass covers every convex corner vertex (no wedge)", () => {
    // 40x40 square, EM6.35 (R = 3.175). Base: the inset contour
    // miters each corner, so the nearest cutting point to a vertex
    // is the miter point at R*sqrt(2) = 4.490 mm — the disc leaves
    // a 2.163 mm^2 wedge per corner. With the corner arc the
    // contour swings around the vertex at distance R, so the
    // vertex is covered (min distance 3.175).
    const dir = makeSyntheticJob();
    const out = toolpathsEnvelope(dir) as {
      ok: boolean;
      error?: string;
      toolpaths?: ToolpathsSection;
    };
    expect(out.ok).toBe(true);
    const facing = out.toolpaths!.operations.filter((o) => o.operation === "facing");
    expect(facing.length).toBeGreaterThan(0);
    const corners = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 40 },
      { x: 0, y: 40 },
    ];
    for (const f of facing) {
      expect(f.moves.length).toBeGreaterThan(0);
      for (const c of corners) {
        const d = minDistToCuttingPath(f.moves, c);
        expect(d).toBeLessThanOrEqual(3.175 + 0.05);
      }
    }
  });
});
