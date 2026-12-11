// Span-filter tiny contour (tabbedplaced0 §4.3,
// v426tabbedtinyspan): premise REFUTED for integer counts.
//
// Claim was: contour length > 0.01 but every tab span
// clamped to <= 0.01 width, so tabSpans filters all spans,
// tabbedContourMoves flies empty spans, and the single-
// contour tabHeight diagonal is unpriced with placed > 0.
//
// Why it cannot happen: distributeTabs caps each loop at
// floor(perim / (1.5 * length)), so placed n > 0 implies
// perim >= 1.5 * length * n, i.e. spacing perim/n >=
// 1.5 * length. Span centres sit spacing/2 from the loop
// ends (nearest centre) and length/2 <= spacing/3, so no
// span is ever clamped: every span width is exactly
// length, which passes the > 0.01 filter iff length >
// 0.01. Empty spans with placed > 0 therefore require
// length <= 0.01 — the placed-0 length form owned by
// v426tabbedplaced0, not a tiny-span form. Sweep of the
// exact tabSpans/distributeTabs formulas (scratch
// sweep.ts): 31,680 cases, 45,030 placed loops, 0 empty,
// min span width / length = 1.0, min spacing / length =
// 1.5, 0 clamped spans. Bench census: every tabbed layer
// in all 18 plans is length 5, spacing >= 21.46.
//
// Hostile exception, stored/hand plans only: a fractional
// count (0.5) used to centre its one span on the loop end,
// the clamp halved it, and length in (0.01, 0.02] filtered
// to empty — diagonal flew. v426fractionaltabcount rounds
// the count to the nearest integer in tabsForLayer and at
// buildProfile entry, so that form no longer exists (pins
// in fractional_tab_count.test.ts both sides); the pin
// below records the rounded behaviour.
//
// Run: bun test lib/execution/tabbed_tinyspan.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426tabbedtinyspan");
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
  tabs: { count: number; positions: { loop: number; s_mm: number }[] } | null;
  moves: Move[];
};

/** Through slot w x h, EM1 (feed 30, plunge 10, stepdown 3),
 * depth 10, tabs as given. Returns the bottom entry's
 * declared tabs plus its tab-band z transitions: verticals
 * (dxy 0, |dz| = thickness) and diagonals (dxy > 0,
 * dz = -thickness; the helical descent drops 0.75/seg). */
function bottom(w: number, h: number, tabs: { count: number; length_mm: number; thickness_mm: number }) {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  const outer: [number, number][] = [[-20, -20], [80, -20], [80, 80], [-20, 80], [-20, -20]];
  const slot: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h], [0, 0]];
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lw("PROFILE", outer)}${lw("THROUGH_CUT", slot)}  0\nENDSEC\n  0\nEOF\n`);
  const job = {
    job_version: 3, job_id: "tinyspan", config_snapshot: {}, z_top: 10,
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
        { operation: "profile", kind: "rough", layer: "THROUGH_CUT", tool_id: "EM1", allowance_mm: 0, tabs },
      ] }] },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  const env = toolpathsEnvelope(dir) as unknown as { ok: boolean; error?: string; toolpaths?: { operations: Op[] } };
  expect(env.ok).toBe(true);
  const ops = env.toolpaths!.operations.filter((o) => o.layer === "THROUGH_CUT");
  const op = ops[ops.length - 1]!;
  let verticals = 0, diagonals = 0;
  for (let i = 1; i < op.moves.length; i++) {
    const m = op.moves[i]!, p = op.moves[i - 1]!;
    if (m.t !== "feed") continue;
    const dxy = Math.hypot(m.x - p.x, m.y - p.y), dz = m.z - p.z;
    if (dxy < 1e-9 && Math.abs(Math.abs(dz) - tabs.thickness_mm) < 1e-9) verticals++;
    if (dxy > 0.001 && Math.abs(dz + tabs.thickness_mm) < 1e-9) diagonals++;
  }
  return { declared: op.tabs, verticals, diagonals };
}

describe("tabbed tiny-span: empty spans need length <= 0.01 (fractional counts round)", () => {
  test("length 0.011 count 4 on contour perim 28: 4 spans survive, 9 verticals, no diagonal", () => {
    const r = bottom(8, 8, { count: 4, length_mm: 0.011, thickness_mm: 1 });
    expect(r.declared!.count).toBe(4);
    expect(r.declared!.positions.map((p) => p.s_mm)).toEqual([3.5, 10.5, 17.5, 24.5]);
    expect(r.verticals).toBe(9); // start drop + 2 per tab
    expect(r.diagonals).toBe(0);
  });

  test("fit boundary perim 7.6 = 1.5*5 + 0.1: span unclamped, 3 verticals", () => {
    const r = bottom(3.8, 2, { count: 1, length_mm: 5, thickness_mm: 1 });
    expect(r.declared!.count).toBe(1);
    expect(r.verticals).toBe(3);
    expect(r.diagonals).toBe(0);
  });

  test("just below fit perim 7.4: placed 0, diagonal flies (placed-0 form, not tiny-span)", () => {
    const r = bottom(3.7, 2, { count: 1, length_mm: 5, thickness_mm: 1 });
    expect(r.declared!.count).toBe(0);
    expect(r.verticals).toBe(0);
    expect(r.diagonals).toBe(1);
  });

  test("length 0.005 count 4: spans filtered empty, diagonal flies (length form)", () => {
    const r = bottom(8, 8, { count: 4, length_mm: 0.005, thickness_mm: 1 });
    expect(r.declared!.count).toBe(0);
    expect(r.diagonals).toBe(1);
  });

  test("hostile fractional count 0.5 length 0.015: rounds to 1 centred tab, no diagonal", () => {
    // v426fractionaltabcount: was declared 0 + diagonal.
    const r = bottom(8, 8, { count: 0.5, length_mm: 0.015, thickness_mm: 1 });
    expect(r.declared!.count).toBe(1);
    expect(r.verticals).toBe(3);
    expect(r.diagonals).toBe(0);
  });

  test("huge count 10000 length 5: fit cap places 3, spans survive", () => {
    const r = bottom(8, 8, { count: 10000, length_mm: 5, thickness_mm: 1 });
    expect(r.declared!.count).toBe(3);
    expect(r.verticals).toBe(7);
    expect(r.diagonals).toBe(0);
  });
});
