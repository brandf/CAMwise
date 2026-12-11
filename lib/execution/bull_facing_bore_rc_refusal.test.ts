// v426bullfacingclampgen (bullstepdown §4.1 / guidesbullforce
// §4.1, generator side): the facing/bore raw-stepdown decision
// itself is already pinned by bull_facing_bore_clamp.test.ts
// (v426bullfacingclamp, merged in stack57) — facing flies raw
// levels, bore flies raw pitch, estimators mirror raw. What
// that pin did not cover: a stored/hand-edited bull-nose with a
// missing or invalid corner_radius_mm on a facing/bore layer.
// buildPocket/buildProfile refuse it (toolEffectiveStepdownMm
// -> toolProfile -> profileForPlanTool throws: "the generator
// never guesses a tool"), and the sim refuses it too
// (toolTableFromPlan), but buildFacing and the bore helix never
// read the profile at all, so the generator silently emits
// toolpaths for a tool whose torus rim (facing outline,
// bore bottom fillet) it cannot know. Measured on base
// 19d97c2: rc missing/null/-1/99 all fly facing 6 levels and
// bore 30 arcs, ok=true, while the pocket/profile stepdown
// helper throws on every one.
//
// The fix (M2) validates the bull-nose profile in buildFacing
// and the bore branch — refusal only, no stepdown change: the
// raw-stepdown decision stands, legit bull-nose (incl. rc == 0
// flat-normalised and rc == R ball-normalised) flies exactly
// as before, and the estimators/guides keep their deliberate
// total-function raw pricing for malformed rc (bullstepdown
// §4.3) — pricing never invents geometry, generation must not
// emit it.
//
// Run: bun test lib/execution/bull_facing_bore_rc_refusal.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { toolpathsEnvelope, toolEffectiveStepdownMm } from "./toolpaths.ts";

const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});

type Op = { operation: string; z_mm: number | null; moves: { t: string }[] };
type Envelope = {
  ok: boolean; error?: string; message?: string;
  toolpaths?: { operations: Op[] };
};

function bullTool(over: Record<string, unknown> = {}) {
  return {
    id: "BR6.35R2.00", kind: "bull-nose", dia_mm: 6.35,
    corner_radius_mm: 2, feed_mm_s: 30, plunge_mm_s: 10,
    spindle_rpm: 20000, stepdown_mm: 0.5, stepover_mm: 2.54,
    ...over,
  };
}

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

function makeJob(
  dxfEntities: string,
  layers: Record<string, unknown>[],
  planLayers: Record<string, unknown>[],
  tool: Record<string, unknown>,
  zTop: number,
  thickness: number,
): string {
  // Scratch under the worktree, never /tmp (Dec 9 ENOSPC rule).
  const dir = mkdtempSync(join(process.cwd(), ".bull-rc-synth-"));
  SYNTH_DIRS.push(dir);
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${dxfEntities}  0\nENDSEC\n  0\nEOF\n`,
  );
  writeFileSync(
    join(dir, "job.json"),
    JSON.stringify({
      job_version: 2, job_id: "bull-rc-synthetic", z_top: zTop,
      parts: null, material: { thickness },
      suggested_material: { x: 100, y: 100, thickness },
      layers,
      tool_plan: {
        chosen: "A",
        plans: [{ id: "A", tools: [tool], layers: planLayers }],
      },
      cut_order: ["drill", "pocket", "profile"],
    }),
  );
  return dir;
}

const SQUARE: [number, number][] = [[0, 0], [40, 0], [40, 40], [0, 40]];

// 40x40 facing, part top z=2 in 5 mm stock: depth 3.
function facingEnvelope(tool: Record<string, unknown>): Envelope {
  const dir = makeJob(
    lwpolyline("FACING", SQUARE),
    [{ layer: "FACING", operation: "facing", start_depth: 0, cut_depth: 3,
       floor_z: 2, est: { depth_mm: 3, area_mm2: 1600, min_width_mm: 40, perimeter_mm: 160 } }],
    [{ operation: "facing", kind: "endmill", layer: "FACING",
       tool_id: tool.id as string, allowance_mm: 0, tabs: null }],
    tool, 2, 5,
  );
  return toolpathsEnvelope(dir) as unknown as Envelope;
}

// D12 bore, 7 mm deep, centre (20,20).
function boreEnvelope(tool: Record<string, unknown>): Envelope {
  const dir = makeJob(
    "  0\nCIRCLE\n  8\nDRILL_D12.00\n 10\n20\n 20\n20\n 40\n6\n",
    [{ layer: "DRILL_D12.00", operation: "drill", start_depth: 0, cut_depth: 7,
       diameter: 12, centres: [[20, 20]],
       est: { depth_mm: 7, hole_dia_mm: 12, hole_count: 1 } }],
    [{ operation: "drill", kind: "bore", layer: "DRILL_D12.00",
       tool_id: tool.id as string, allowance_mm: 0, tabs: null }],
    tool, 7, 7,
  );
  return toolpathsEnvelope(dir) as unknown as Envelope;
}

const MALFORMED: [string, Record<string, unknown>][] = [
  ["missing", { corner_radius_mm: undefined }],
  ["null", { corner_radius_mm: null }],
  ["negative", { corner_radius_mm: -1 }],
  ["above R", { corner_radius_mm: 99 }],
];

describe("facing bull-nose missing/invalid corner_radius refuses (v426bullfacingclampgen)", () => {
  for (const [name, over] of MALFORMED) {
    test(`facing rc ${name}: generator refuses, does not fly`, () => {
      const out = facingEnvelope(bullTool(over));
      expect(out.ok).toBe(false);
      expect(out.message ?? "").toContain("corner");
    });
  }
});

describe("bore bull-nose missing/invalid corner_radius refuses (v426bullfacingclampgen)", () => {
  for (const [name, over] of MALFORMED) {
    test(`bore rc ${name}: generator refuses, does not helix`, () => {
      const out = boreEnvelope(bullTool(over));
      expect(out.ok).toBe(false);
      expect(out.message ?? "").toContain("corner");
    });
  }
});

describe("controls: legit tools fly raw exactly as before", () => {
  test("legit bull-nose facing flies 6 raw levels, bore 30 arcs", () => {
    const f = facingEnvelope(bullTool());
    expect(f.ok).toBe(true);
    expect(f.toolpaths!.operations.filter((o) => o.operation === "facing").length).toBe(6);
    const b = boreEnvelope(bullTool());
    expect(b.ok).toBe(true);
    expect(b.toolpaths!.operations[0]!.moves.filter((m) => m.t === "arc").length).toBe(30);
  });

  test("rc == 0 (flat) and rc == R (ball) bull-nose facing/bore still fly", () => {
    for (const rc of [0, 3.175]) {
      expect(facingEnvelope(bullTool({ corner_radius_mm: rc })).ok).toBe(true);
      expect(boreEnvelope(bullTool({ corner_radius_mm: rc })).ok).toBe(true);
    }
  });

  test("flat endmill facing/bore unaffected (no corner_radius needed)", () => {
    const flat = bullTool({ id: "EM6.35", kind: "endmill", corner_radius_mm: undefined });
    expect(facingEnvelope(flat).ok).toBe(true);
    expect(boreEnvelope(flat).ok).toBe(true);
  });

  test("pocket/profile refusal stands: effective stepdown throws on missing rc", () => {
    expect(() => toolEffectiveStepdownMm(bullTool({ corner_radius_mm: undefined }) as never))
      .toThrow("corner_radius_mm");
    expect(toolEffectiveStepdownMm(bullTool() as never)).toBe(2);
  });
});
