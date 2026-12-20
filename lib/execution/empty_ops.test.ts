// V4.24 slice 2: empty ops must carry their skip record.
//
// The generator emits one rough entry per pocket/facing level, and the
// layer-level skips (no ring fits, open loops) used to be recorded only
// on level 0. When no ring fits at any level, levels 1..N were empty
// ops with skipped=[] — not fully-skipped by the validator's definition
// (moves=[] AND skipped non-empty) — so `bun camwise.ts toolpaths`
// failed job validation on a fresh kookabus job (operations[289..308],
// P03 D49.00_START33.00, 21 levels, EM1.59, wall offset 0.740 mm).
// The fix records the layer skips on every level entry that cuts
// nothing. These tests pin that shape on synthetic jobs, plus the
// validator accepting the envelope.
//
// Run: bun test lib/execution/empty_ops.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { validateJob } from "./validate_job.ts";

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

type ToolIn = {
  id: string;
  kind: string;
  dia_mm: number;
  feed_mm_s: number;
  plunge_mm_s: number;
  spindle_rpm: number;
  stepdown_mm: number;
  stepover_mm: number;
};

function tool(over: Partial<ToolIn>): ToolIn {
  return {
    id: "T", kind: "endmill", dia_mm: 6.35,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 0.5, stepover_mm: 2.54,
    ...over,
  };
}

// A 1x1 mm square pocket, 5 mm deep, in a 5 mm part. Closed flag
// only (70 = 1), no repeated first point: the generator adds the
// closing segment for a closed LWPOLYLINE (toolpaths.ts parseLwpl
// loop, F1), so the loop assembles closed as written.
function makePocketJob(toolEntry: ToolIn): string {
  const dir = mkdtempSync(join(tmpdir(), "emptyops-pocket-"));
  SYNTH_DIRS.push(dir);
  const square: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("POCKET_D5.00", square)}  0\nENDSEC\n  0\nEOF\n`,
  );
  const job = {
    job_version: 3,
    job_id: "emptyops-pocket",
    config_snapshot: {},
    z_top: 5.0,
    parts: null,
    material: null,
    suggested_material: { x: 100, y: 100, thickness: 5 },
    layers: [
      { layer: "POCKET_D5.00", operation: "pocket", start_depth: 0, cut_depth: 5.0,
        floor_z: 0, est: { depth_mm: 5.0, area_mm2: 1, min_width_mm: 1, perimeter_mm: 4 } },
    ],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [toolEntry],
        layers: [
          { operation: "pocket", kind: "rough", layer: "POCKET_D5.00", tool_id: toolEntry.id, allowance_mm: 0, tabs: null },
        ],
      }],
    },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  return dir;
}

// A 1x1 mm part in 10 mm stock: the FACING layer must clear 5 mm of
// stock above a 1 mm-wide part. EM6.35 cannot fit a raster line in it.
function makeFacingJob(toolEntry: ToolIn): string {
  const dir = mkdtempSync(join(tmpdir(), "emptyops-facing-"));
  SYNTH_DIRS.push(dir);
  const square: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("FACING", square)}  0\nENDSEC\n  0\nEOF\n`,
  );
  const job = {
    job_version: 3,
    job_id: "emptyops-facing",
    config_snapshot: {},
    z_top: 5.0,
    parts: null,
    // B7: the 10 mm stock is EXPLICIT material — the suggested 10
    // below is a planning hint and never sets the board. (Before
    // B7 this fixture's facing depth came from suggested_material;
    // the generator now reads stockTop from explicit material or
    // the tallest cut part, so without this the facing is zero-depth
    // and collapses to one skipped entry.)
    material: { thickness: 10 },
    suggested_material: { x: 100, y: 100, thickness: 10 },
    layers: [
      { layer: "FACING", operation: "facing", start_depth: 0, cut_depth: 5.0,
        floor_z: 5, est: { depth_mm: 5.0, area_mm2: 1, min_width_mm: 1, perimeter_mm: 4 } },
    ],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [toolEntry],
        layers: [
          { operation: "facing", kind: "rough", layer: "FACING", tool_id: toolEntry.id, allowance_mm: 0, tabs: null },
        ],
      }],
    },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  return dir;
}

type OpOut = {
  operation: string; layer: string;
  pass: { kind: string; stepdown_index: number | null };
  z_mm: number | null; moves: unknown[];
  skipped: { loop: number; reason: string; detail: string }[];
};
type EnvelopeOut = {
  ok: boolean; error?: string; message?: string;
  toolpaths?: { operations: OpOut[]; skipped: unknown[] };
};

function failedChecks(job: Record<string, unknown>): string[] {
  const { checks } = validateJob(job) as unknown as {
    checks: { name: string; ok: boolean; detail: string }[];
  };
  return checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
}

describe("empty ops carry their skip record (V4.24 slice 2)", () => {
  test("pocket no ring fits: every level entry is fully-skipped", () => {
    const dir = makePocketJob(tool({ id: "EM6.35", dia_mm: 6.35 }));
    const out = toolpathsEnvelope(dir) as unknown as EnvelopeOut;
    expect(out.ok).toBe(true);
    const rough = out.toolpaths!.operations.filter(
      (o) => o.operation === "pocket" && o.pass.kind === "rough",
    );
    // 5 mm at 0.5 mm stepdown: 10 levels, none of them cuts.
    expect(rough.length).toBe(10);
    for (const o of rough) {
      expect(o.moves).toEqual([]);
      expect(o.skipped.length).toBe(1);
      expect(o.skipped[0]!.reason).toBe("tool_too_large");
      expect(o.skipped[0]!.loop).toBe(0);
    }
    // The section list is the straight concat of entry skips, so the
    // one layer skip appears once per level entry. That is the honest
    // per-entry record (each level entry IS skipped for that reason);
    // deduping the section list would break the validator's canonical
    // equality with the entry concat, so it stays.
    expect(out.toolpaths!.skipped.length).toBe(10);
  });

  test("pocket no ring fits: the validator accepts the envelope", () => {
    const dir = makePocketJob(tool({ id: "EM6.35", dia_mm: 6.35 }));
    const out = toolpathsEnvelope(dir) as unknown as EnvelopeOut;
    expect(out.ok).toBe(true);
    const job = JSON.parse(
      readFileSync(join(dir, "job.json"), "utf8"),
    ) as Record<string, unknown>;
    job["toolpaths"] = out.toolpaths;
    expect(failedChecks(job)).toEqual([]);
  });

  test("pocket control: a fitting tool cuts every level with no skips", () => {
    const dir = makePocketJob(tool({ id: "EM0.50", dia_mm: 0.5, stepover_mm: 0.2 }));
    const out = toolpathsEnvelope(dir) as unknown as EnvelopeOut;
    expect(out.ok).toBe(true);
    const rough = out.toolpaths!.operations.filter(
      (o) => o.operation === "pocket" && o.pass.kind === "rough",
    );
    expect(rough.length).toBe(10);
    for (const o of rough) {
      expect(o.moves.length).toBeGreaterThan(0);
      expect(o.skipped).toEqual([]);
    }
    expect(out.toolpaths!.skipped).toEqual([]);
  });

  test("facing no raster fits: every level entry is fully-skipped", () => {
    const dir = makeFacingJob(tool({ id: "EM6.35", dia_mm: 6.35 }));
    const out = toolpathsEnvelope(dir) as unknown as EnvelopeOut;
    expect(out.ok).toBe(true);
    const rough = out.toolpaths!.operations.filter(
      (o) => o.operation === "facing" && o.pass.kind === "rough",
    );
    expect(rough.length).toBe(10);
    for (const o of rough) {
      expect(o.moves).toEqual([]);
      expect(o.skipped.length).toBeGreaterThanOrEqual(1);
      expect(o.skipped.some((s) => s.reason === "tool_too_large")).toBe(true);
    }
    // Level 0 also carries the contour_offset_vanished record (the
    // contour pass is recorded once, on the first level entry).
    expect(rough[0]!.skipped.length).toBe(2);
    const job = JSON.parse(
      readFileSync(join(dir, "job.json"), "utf8"),
    ) as Record<string, unknown>;
    job["toolpaths"] = out.toolpaths;
    expect(failedChecks(job)).toEqual([]);
  });

  // v424stalecmts: the closed flag alone closes the loop in the
  // generator (toolpaths.ts adds the closing segment for a closed
  // LWPOLYLINE) — the fixture carries no repeated first point.
  // Exact moves, identical to the old repeated-point fixture.
  // Decision pin (v426exactmovesaudit, grainmoves §4.2): this pin
  // is pocket-only — the fixture has no profile layer, so the
  // tab-less profile bottom traversal (buildProfile isBottom &&
  // !useTabs, v426tablesszbot) that staled the grain exact-moves
  // pins cannot move it. Measured [7x9, 11] unchanged at
  // tablesszbot M1 parent, M2, and base 113410b; no re-pin owed.
  // The pocket-only assert below fails if a profile op ever
  // enters this fixture, forcing a re-audit of that conclusion.
  test("closed-flag-only pocket fixture cuts every level (exact moves)", () => {
    const dir = makePocketJob(tool({ id: "EM0.50", dia_mm: 0.5, stepover_mm: 0.2 }));
    const out = toolpathsEnvelope(dir) as unknown as EnvelopeOut;
    expect(out.ok).toBe(true);
    expect(
      out.toolpaths!.operations.every((o) => o.operation === "pocket"),
    ).toBe(true);
    const rough = out.toolpaths!.operations.filter(
      (o) => o.operation === "pocket" && o.pass.kind === "rough",
    );
    expect(rough.length).toBe(10);
    expect(rough.map((o) => o.moves.length)).toEqual([12, 12, 12, 12, 12, 12, 12, 12, 12, 16]); // legit stepover 0.2, chunk14
    for (const o of rough) {
      expect(o.skipped).toEqual([]);
    }
    expect(out.toolpaths!.skipped).toEqual([]);
  });
});
