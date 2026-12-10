// Tabbed bottom placed-0 / full-coverage flown geometry
// (v426tabbedplaced0, generator primitives for the
// estProfile bound in profile_tabbed_bottom.test.ts).
//
// buildProfile bottom pass, useTabs: the descent ends at
// tabHeight (zBot + thickness). A contour placing no tab
// has empty lifted spans, so tabbedContourMoves falls
// through to contourMoves(segs, zBot, zBot) — flown from
// tabHeight on a single contour (already at its start),
// the first segment is diagonal hypot(seg, thickness) at
// feed; multi-contour loops are repositioned and plunged
// to entryZ = zBot first, so they fly flat exact.
// Full-coverage spans (spacing <= length + 2*toolR) ride
// flat at tabHeight the whole loop and never reach zBot;
// the XY length is the full contour, so the priced
// contourPerim/feed is exact for a single contour.
//
// Measured on base 919b377 (probe
// ~/workspace/tmp-scratch/v426tabbedplaced0/genprobe.ts):
// 8x8 through slot EM6.35 tabs 2x5x1 placed 0, first
// bottom seg 1.650 diagonal to zBot, 3D 1.9294, extra
// 0.2794 mm = 0.0093 s at feed 30 (bound thick/feed =
// 0.0333 s); 12x8 full-coverage bottom zmin 1 = tabHeight,
// no zBot move; two 8x8 loops placed [0,0] each plunged
// clearance -> zBot then flat.
//
// Run: bun test lib/execution/tabbed_placed0.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426tabbedplaced0-test");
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
  operation: string;
  pass: { kind: string; stepdown_index: number | null };
  tabs: { count: number; positions: unknown[] } | null;
  moves: Move[];
};

const OUTER: [number, number][] = [[-20, -20], [80, -20], [80, 80], [-20, 80], [-20, -20]];

function build(entities: string, layers: unknown[], planLayers: unknown[]): Op[] {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${entities}  0\nENDSEC\n  0\nEOF\n`);
  const job = {
    job_version: 3, job_id: "tabbed-placed0", config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 120, y: 120, thickness: 10 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
      layers: planLayers }] },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  const env = toolpathsEnvelope(dir) as unknown as { ok: boolean; error?: string; toolpaths?: { operations: Op[] } };
  expect(env.ok).toBe(true);
  return env.toolpaths!.operations;
}

const L = (layer: string, perim: number) => ({
  layer, operation: "profile", part: "P01", start_depth: 0, cut_depth: 10,
  floor_z: 0, est: { depth_mm: 10, perimeter_mm: perim, min_width_mm: 8 },
});
const P = (layer: string, tabs: unknown) => ({
  operation: "profile", kind: "rough", layer, tool_id: "EM6.35", allowance_mm: 0, tabs,
});
const bottom = (ops: Op[], layer: string) =>
  ops.filter((o) => o.layer === layer && o.tabs !== null).at(-1)!;

describe("tabbed bottom placed-0 / full-coverage flown geometry", () => {
  test("single placed-0 (fit cap): first bottom segment diagonal tabHeight -> zBot", () => {
    const ops = build(
      lw("PROFILE", OUTER) + lw("THROUGH_CUT", [[0, 0], [8, 0], [8, 8], [0, 8], [0, 0]]),
      [L("PROFILE", 400), L("THROUGH_CUT", 32)],
      [P("PROFILE", { count: 4, length_mm: 5, thickness_mm: 1 }),
       P("THROUGH_CUT", { count: 2, length_mm: 5, thickness_mm: 1 })],
    );
    const op = bottom(ops, "THROUGH_CUT");
    expect(op.tabs!.count).toBe(0);
    // Descent ends at tabHeight 1 at the contour start; the
    // next feed move is the first bottom segment, diagonal
    // over seg 1.650 dropping the full thickness to zBot.
    const i = op.moves.findIndex((m, k) => k > 0 && m.z === 0 && op.moves[k - 1]!.z === 1);
    expect(i).toBeGreaterThan(0);
    const a = op.moves[i - 1]!, b = op.moves[i]!;
    const dxy = Math.hypot(b.x - a.x, b.y - a.y);
    expect(dxy).toBeCloseTo(1.65, 3);
    expect(Math.hypot(dxy, 1) - dxy).toBeCloseTo(0.2794, 3);
    // Rest of the bottom traversal is flat at zBot.
    expect(op.moves.slice(i, -1).every((m) => m.z === 0)).toBe(true);
  });

  test("full-coverage single: bottom rides tabHeight, never reaches zBot", () => {
    const ops = build(
      lw("PROFILE", OUTER) + lw("THROUGH_CUT", [[0, 0], [12, 0], [12, 8], [0, 8], [0, 0]]),
      [L("PROFILE", 400), L("THROUGH_CUT", 40)],
      [P("PROFILE", { count: 4, length_mm: 5, thickness_mm: 1 }),
       P("THROUGH_CUT", { count: 2, length_mm: 4, thickness_mm: 1 })],
    );
    const op = bottom(ops, "THROUGH_CUT");
    expect(op.tabs!.count).toBe(2);
    // No move in the bottom entry goes below tabHeight 1
    // (descent floor and traversal alike); final retract
    // leaves from tabHeight.
    expect(Math.min(...op.moves.map((m) => m.z))).toBe(1);
    expect(op.moves.at(-2)!.z).toBe(1);
  });

  test("multi placed-0: each loop plunged to zBot, bottom flat, no diagonal", () => {
    const ops = build(
      lw("PROFILE", OUTER)
        + lw("THROUGH_CUT", [[0, 0], [8, 0], [8, 8], [0, 8], [0, 0]])
        + lw("THROUGH_CUT", [[20, 0], [28, 0], [28, 8], [20, 8], [20, 0]]),
      [L("PROFILE", 400), L("THROUGH_CUT", 64)],
      [P("PROFILE", { count: 4, length_mm: 5, thickness_mm: 1 }),
       P("THROUGH_CUT", { count: 1, length_mm: 5, thickness_mm: 1 })],
    );
    const op = bottom(ops, "THROUGH_CUT");
    expect(op.tabs!.count).toBe(0);
    // Two reposition plunges clearance 15 -> zBot 0 at the
    // loop starts, vertical (dxy 0); no diagonal feed into
    // zBot (every zBot arrival is vertical or flat).
    const plunges = op.moves.filter((m, k) =>
      k > 0 && m.z === 0 && op.moves[k - 1]!.z === 15 &&
      Math.hypot(m.x - op.moves[k - 1]!.x, m.y - op.moves[k - 1]!.y) === 0);
    expect(plunges.length).toBe(2);
    const diagonal = op.moves.filter((m, k) =>
      k > 0 && m.t === "feed" && m.z === 0 && op.moves[k - 1]!.z === 1 &&
      Math.hypot(m.x - op.moves[k - 1]!.x, m.y - op.moves[k - 1]!.y) > 0);
    expect(diagonal.length).toBe(0);
  });
});
