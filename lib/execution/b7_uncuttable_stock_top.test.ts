// B7 regression: uncuttable parts drive the Z-span check.
//
// Bartop: G-code was refused — Z span 281.814 mm > 165 mm — with the
// clearance set by P07, a part with zero layers and no toolpaths.
// The tallest *cut* part is 101.6 mm (clearance 106.6 < 165).
// Clearance / Z-span must be computed over cut parts only, so the
// uncuttable part no longer drives the refusal.
//
// The stock top is the BOARD top: the explicitly given material's
// thickness, else the tallest CUT part's z_top. A part is cut iff it
// has >= 1 layer in the chosen plan. The suggested material is the
// classifier's suggestion for the full assembly (ceil of the tallest
// part, cut or not) — it never sets the board: on Bartop it is 277,
// which would refuse the job (282 > 165) through the back door even
// with P07 excluded from the max.
//
// The test builds a Bartop-like job inline (a 101.6 mm cut part with
// a profile + facing layer; a 276.814 mm part with no layers at all;
// suggested 277, no material) and runs the real generator + the real
// Masso post in-process. The M1 commit carries this file only; on
// the base it fails (stockTop 277, clearance 282, post refused).

import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { stockTopMm } from "./gcode";
import { stockTopMm as movesStockTopMm } from "./moves";
import { toolpathsEnvelope } from "./toolpaths";
import { validateJob } from "./validate_job";
import { postJob } from "./posts/common.ts";
import { getPost } from "./posts/registry.ts";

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

const CUT_SQUARE: [number, number][] = [[0, 0], [40, 0], [40, 40], [0, 40]];
const TOOL = {
  id: "EM6.35", kind: "endmill", dia_mm: 6.35,
  feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
  stepdown_mm: 3.0, stepover_mm: 2.54,
  // The post refuses a tool with no T number (post_tool_missing).
  tool_number: 1,
};

/** Bartop-like job object: P07 uncuttable (no layers), P17 cut. */
function bartopLikeJob(material: Record<string, unknown> | null = null): Record<string, unknown> {
  return {
    job_version: 2,
    job_id: "b7-bartop-like",
    parts: [
      { name: "P07_P07", z_top: 276.814 },
      { name: "P17_P17", z_top: 101.6 },
    ],
    material,
    // Suggested 277 (ceil of P07's 276.814 — the full-assembly
    // suggestion). The sheet XY is small on purpose: the post's
    // round-trip re-simulates the job, and the sim stock is the
    // suggested sheet — a 6450x510 sheet would make the test
    // slow for no benefit (the span check is Z-only).
    suggested_material: { x: 100, y: 100, thickness: 277 },
    layers: [
      { layer: "P17_P17__FACING", operation: "facing", part: "P17_P17", start_depth: 0, cut_depth: 0,
        floor_z: 101.6, est: { depth_mm: 0, area_mm2: 1600, min_width_mm: 40, perimeter_mm: 160 } },
      { layer: "P17_P17__PROFILE_THRU", operation: "profile", part: "P17_P17", start_depth: 0, cut_depth: 101.6,
        est: { depth_mm: 101.6, perimeter_mm: 160, area_mm2: 1600 } },
    ],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [TOOL],
        layers: [
          { operation: "facing", kind: "endmill", layer: "P17_P17__FACING", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
          { operation: "profile", kind: "endmill", layer: "P17_P17__PROFILE_THRU", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
        ],
      }],
    },
    cut_order: ["drill", "pocket", "profile"],
  };
}

function makeBartopLikeJobDir(job: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "b7-bartop-like-"));
  SYNTH_DIRS.push(dir);
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("P17_P17__FACING", CUT_SQUARE)}${lwpolyline("P17_P17__PROFILE_THRU", CUT_SQUARE)}  0\nENDSEC\n  0\nEOF\n`,
  );
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  return dir;
}

type Op = {
  layer: string;
  operation: string;
  z_top_mm: number;
  z_bottom_mm: number;
  moves: { t: string; z: number }[];
  skipped: { loop: number; reason: string; detail: string }[];
};

function runGenerator(jobDir: string): { clearance_z_mm: number; operations: Op[] } {
  const out = toolpathsEnvelope(jobDir) as {
    ok: boolean;
    error?: string;
    message?: string;
    toolpaths?: { clearance_z_mm: number; operations: Op[] };
  };
  expect(out.ok).toBe(true);
  return out.toolpaths!;
}

describe("B7 uncuttable parts do not drive the Z span", () => {
  test("stock top is the tallest CUT part, not the tallest part", () => {
    const job = bartopLikeJob();
    // P07 (276.814, zero layers) must not set the board; P17 (101.6) does.
    expect(stockTopMm(job)).toBe(101.6);
    // The view's copy agrees — the rule lives in one place.
    expect(movesStockTopMm(job)).toBe(101.6);
  });

  test("generator clearance comes from the tallest cut part", () => {
    const dir = makeBartopLikeJobDir(bartopLikeJob());
    const section = runGenerator(dir);
    expect(section.clearance_z_mm).toBe(106.6);
    // The zero-layer part contributes nothing: no operation, no move.
    expect(section.operations.every((o) => !o.layer.startsWith("P07_P07"))).toBe(true);
    expect(section.operations.length).toBeGreaterThan(0);
    const rapidZs = section.operations.flatMap((o) => o.moves.filter((m) => m.t === "rapid").map((m) => m.z));
    expect(rapidZs.length).toBeGreaterThan(0);
    expect(Math.max(...rapidZs)).toBeCloseTo(106.6, 6);
  });

  test("zero-depth facing (tallest cut part) is recorded as skipped, not vanished", () => {
    // B7 makes this the normal case for the tallest cut part: the
    // stock top IS its top, so its facing layer has no depth. The
    // layer must still be recorded (one zero-move entry carrying
    // the zero_depth skip) — otherwise the job validator refuses
    // the plan layer and the rest of the job never cuts.
    const dir = makeBartopLikeJobDir(bartopLikeJob());
    const section = runGenerator(dir);
    const facing = section.operations.filter((o) => o.operation === "facing");
    expect(facing.length).toBe(1);
    expect(facing[0]!.moves).toEqual([]);
    expect(facing[0]!.z_top_mm).toBe(101.6);
    expect(facing[0]!.z_bottom_mm).toBe(101.6);
    expect(facing[0]!.skipped.some((s) => s.reason === "zero_depth")).toBe(true);
    const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf8")) as Record<string, unknown>;
    job.toolpaths = section;
    const { checks } = validateJob(job) as unknown as {
      checks: { name: string; ok: boolean; detail: string }[];
    };
    const order = checks.filter((c) => c.name === "toolpaths.order");
    expect(order.length).toBeGreaterThan(0);
    expect(order.every((c) => c.ok)).toBe(true);
  });

  test("G-code posts through masso-mm: span 106.6 < 165", () => {
    // postJob is the Z-span check (posts/common.ts: the clearance
    // plane down to the stock bottom must fit the Z travel) — it
    // throws post_limit_exceeded on the base. The full
    // gcodeEnvelope adds a ~56 s round-trip re-simulation for a
    // 101.6 mm-deep cut, so the test posts directly; the full CLI
    // post on the real Bartop job is the §2 proof, not this test.
    const dir = makeBartopLikeJobDir(bartopLikeJob());
    const section = runGenerator(dir);
    const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf8")) as Record<string, unknown>;
    const jobIn = {
      toolpaths: section,
      planTools: [{ id: "EM6.35", name: "EM6.35", toolNumber: 1, diaMm: 6.35, kind: "endmill" }],
      stockTopMm: stockTopMm(job),
      zZero: "top" as const,
    };
    const posted = postJob(jobIn as never, getPost("masso-mm"));
    expect(posted.text.length).toBeGreaterThan(0);
    // The clearance rapid sits at machine Z +5.000 under top-zero
    // (jobZ 106.6 - stockTop 101.6) — the tool never travels to
    // the 281.814 the uncuttable part would have demanded.
    expect(posted.text).toContain(" Z5.000");
    expect(posted.text).not.toContain("Z281");
  });

  test("explicit material still sets the board when it is thicker (control)", () => {
    // All-cut job (no uncuttable part): material 150 > part 101.6.
    // Passes on the base too — it pins the material term surviving the fix.
    const job: Record<string, unknown> = {
      job_version: 2,
      job_id: "b7-material-control",
      parts: [{ name: "P17_P17", z_top: 101.6 }],
      material: { thickness: 150, x: 100, y: 100 },
      suggested_material: null,
      layers: [
        { layer: "P17_P17__PROFILE_THRU", operation: "profile", part: "P17_P17", start_depth: 0, cut_depth: 101.6,
          est: { depth_mm: 101.6, perimeter_mm: 160, area_mm2: 1600 } },
      ],
      tool_plan: {
        chosen: "A",
        plans: [{
          id: "A",
          tools: [TOOL],
          layers: [
            { operation: "profile", kind: "endmill", layer: "P17_P17__PROFILE_THRU", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
          ],
        }],
      },
      cut_order: ["drill", "pocket", "profile"],
    };
    expect(stockTopMm(job)).toBe(150);
    const dir = makeBartopLikeJobDir(job);
    // The dir builder writes P17 layers; reuse it (it writes both
    // FACING + PROFILE dxf layers — the plan only references PROFILE).
    const section = runGenerator(dir);
    expect(section.clearance_z_mm).toBe(155);
  });

  test("material thinner than the tallest cut part does not shrink the board", () => {
    // The max() guard survives: a 25.4 mm material under a 101.6 mm
    // cut part still cuts from the part top (the planner refuses
    // such a job; the generator stays on the old behaviour).
    const job = bartopLikeJob({ thickness: 25.4, x: 100, y: 100 });
    expect(stockTopMm(job)).toBe(101.6);
    const dir = makeBartopLikeJobDir(job);
    expect(runGenerator(dir).clearance_z_mm).toBe(106.6);
  });

  test("a suggestion above the tallest cut part does not set the board (kookabus pin)", () => {
    // Kookabus stored toolpaths carry 26.8 = 21.8 + 5 although the
    // job suggests 22 mm stock — the suggestion never set the board
    // in any generated fixture. The B1 suggested-term was never
    // the generated behaviour.
    const job: Record<string, unknown> = {
      job_version: 2,
      job_id: "b7-kookabus-pin",
      parts: [{ name: "P01_P01", z_top: 21.8 }],
      material: null,
      suggested_material: { x: 100, y: 100, thickness: 22 },
      layers: [],
      tool_plan: { chosen: "A", plans: [{ id: "A", tools: [TOOL], layers: [] }] },
      cut_order: ["drill", "pocket", "profile"],
    };
    expect(stockTopMm(job)).toBe(21.8);
  });
});
