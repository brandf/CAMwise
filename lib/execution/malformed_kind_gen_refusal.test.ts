// v426malformedkindgen (bullfacingclampgen §4.2-4.3): a
// malformed tool kind must refuse generation uniformly.
// Pocket/profile already refuse via toolEffectiveStepdownMm ->
// toolProfile -> profileForPlanTool (v-bit missing/invalid
// angle_deg, t-slot missing dims, unknown kind, bull-nose
// missing corner_radius_mm all throw "the generator never
// guesses a tool"). Facing, bore, and plain drill (peck)
// never read the profile, so on base 19d97c2 every malformed
// kind flies there with moves byte-identical to a flat
// endmill's (measured: facing 6 ops/474 moves, bore 33,
// drill 5) — the generator emits toolpaths for a tool whose
// shape it does not know, while the sim (toolTableFromPlan)
// refuses the same plan.
//
// Planner census (battery §0): five bench jobs, stored +
// fresh replan, 18 candidate plans — 0 facing layers, bore
// all endmill, drill all drill-kind, 0 v-bit/bull/ball/
// t-slot/unknown layers anywhere. The malformed path is
// live only for stored/hand-edited plans; zero production
// delta expected. Valid forms of every kind fly unchanged
// (valid-but-wrong-operation geometry stays flat-assumed —
// a separate policy question, filed in battery §4; the
// bull-nose facing/bore raw-stepdown decision stands).
// A t-slot with valid recorded dims flies facing/bore/drill
// (validation reads the dims); pocket/profile still refuse
// it because toolProfile does not forward t-slot dims —
// pinned below so widening pocket/profile acceptance is a
// deliberate act, not a side effect of this slice.
//
// Run: bun test lib/execution/malformed_kind_gen_refusal.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});

type Op = { operation: string; moves: unknown[] };
type Envelope = {
  ok: boolean;
  error?: string;
  message?: string;
  toolpaths?: { operations: Op[] };
};

function tool(over: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "T1", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
    plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 0.5,
    stepover_mm: 2.54, ...over,
  };
}

const lw = (layer: string) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n4\n 70\n1\n` +
  ` 10\n0\n 20\n0\n 10\n40\n 20\n0\n 10\n40\n 20\n40\n 10\n0\n 20\n40\n`;

function run(op: string, t: Record<string, unknown>): Envelope {
  let dxf = "", layers: unknown[] = [], plan: unknown[] = [], zTop = 2, th = 5;
  if (op === "facing") {
    dxf = lw("FACING");
    layers = [{ layer: "FACING", operation: "facing", start_depth: 0, cut_depth: 3, floor_z: 2, est: { depth_mm: 3, area_mm2: 1600, min_width_mm: 40, perimeter_mm: 160 } }];
    plan = [{ operation: "facing", kind: "endmill", layer: "FACING", tool_id: t.id, allowance_mm: 0, tabs: null }];
  } else if (op === "bore" || op === "drill") {
    dxf = "  0\nCIRCLE\n  8\nDRILL_D12.00\n 10\n20\n 20\n20\n 40\n6\n";
    layers = [{ layer: "DRILL_D12.00", operation: "drill", start_depth: 0, cut_depth: 7, diameter: 12, centres: [[20, 20]], est: { depth_mm: 7, hole_dia_mm: 12, hole_count: 1 } }];
    plan = [{ operation: "drill", kind: op, layer: "DRILL_D12.00", tool_id: t.id, allowance_mm: 0, tabs: null }];
    zTop = 7; th = 7;
  } else if (op === "pocket") {
    dxf = lw("POCKET_D5.00");
    layers = [{ layer: "POCKET_D5.00", operation: "pocket", start_depth: 0, cut_depth: 3, floor_z: 2, est: { depth_mm: 3, area_mm2: 1600, min_width_mm: 40, perimeter_mm: 160 } }];
    plan = [{ operation: "pocket", kind: "rough", layer: "POCKET_D5.00", tool_id: t.id, allowance_mm: 0, tabs: null }];
    zTop = 5; th = 5;
  } else {
    dxf = lw("PROFILE_THRU");
    layers = [{ layer: "PROFILE_THRU", operation: "profile", start_depth: 0, cut_depth: 5, floor_z: 0, est: { depth_mm: 5, perimeter_mm: 160 } }];
    plan = [{ operation: "profile", kind: "rough", layer: "PROFILE_THRU", tool_id: t.id, allowance_mm: 0, tabs: null }];
    zTop = 5; th = 5;
  }
  // Scratch under the worktree, never /tmp (Dec 9 ENOSPC rule).
  const dir = mkdtempSync(join(process.cwd(), ".malformed-kind-synth-"));
  SYNTH_DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"), `  0\nSECTION\n  2\nENTITIES\n${dxf}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 2, job_id: "malformed-kind-synthetic", z_top: zTop,
    parts: null, material: { thickness: th },
    suggested_material: { x: 100, y: 100, thickness: th },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A", tools: [t], layers: plan }] },
    cut_order: ["drill", "pocket", "profile"],
  }));
  return toolpathsEnvelope(dir) as unknown as Envelope;
}

const OPS = ["facing", "bore", "drill"] as const;

function expectRefuses(op: string, t: Record<string, unknown>, msg: RegExp): void {
  const out = run(op, t);
  expect(out.ok).toBe(false);
  // Uniform with pocket/profile today: plain throw surfaces
  // as internal_error, no new named code (bullfacingclampgen
  // §4.1 is a separate deliberate slice).
  expect(out.error).toBe("internal_error");
  expect(out.message ?? "").toMatch(msg);
}

const MALFORMED: [string, Record<string, unknown>, RegExp][] = [
  ["v-bit missing angle", tool({ kind: "v-bit" }), /no angle_deg recorded/],
  ["v-bit null angle", tool({ kind: "v-bit", angle_deg: null }), /no angle_deg recorded/],
  ["v-bit negative angle", tool({ kind: "v-bit", angle_deg: -30 }), /angle must be in \(0, 180\)/],
  ["v-bit zero angle", tool({ kind: "v-bit", angle_deg: 0 }), /angle must be in \(0, 180\)/],
  ["v-bit 180 angle", tool({ kind: "v-bit", angle_deg: 180 }), /angle must be in \(0, 180\)/],
  ["v-bit huge angle", tool({ kind: "v-bit", angle_deg: 1e9 }), /angle must be in \(0, 180\)/],
  ["t-slot missing dims", tool({ kind: "t-slot" }), /T-slot with missing dimensions/],
  ["t-slot partial dims", tool({ kind: "t-slot", neck_dia_mm: 3 }), /T-slot with missing dimensions/],
  ["t-slot head <= neck", tool({ kind: "t-slot", neck_dia_mm: 6, head_dia_mm: 3, head_height_mm: 2, head_bottom_mm: 1 }), /head diameter .* must exceed/],
  ["t-slot negative neck", tool({ kind: "t-slot", neck_dia_mm: -3, head_dia_mm: 6, head_height_mm: 2, head_bottom_mm: 1 }), /diameter/],
  ["t-slot zero head height", tool({ kind: "t-slot", neck_dia_mm: 3, head_dia_mm: 6, head_height_mm: 0, head_bottom_mm: 1 }), /head height/],
  ["t-slot negative head bottom", tool({ kind: "t-slot", neck_dia_mm: 3, head_dia_mm: 6, head_height_mm: 2, head_bottom_mm: -1 }), /head bottom/],
  ["unknown kind", tool({ kind: "laser" }), /unknown kind "laser"/],
  ["empty kind", tool({ kind: "" }), /unknown kind ""/],
  ["case-variant V-BIT", tool({ kind: "V-BIT", angle_deg: 90 }), /unknown kind "V-BIT"/],
  ["case-variant Endmill", tool({ kind: "Endmill" }), /unknown kind "Endmill"/],
  ["bull-nose missing rc", tool({ kind: "bull-nose" }), /no corner_radius_mm recorded/],
  ["bull-nose null rc", tool({ kind: "bull-nose", corner_radius_mm: null }), /no corner_radius_mm recorded/],
  ["bull-nose negative rc", tool({ kind: "bull-nose", corner_radius_mm: -1 }), /corner radius must be in/],
  ["bull-nose rc above R", tool({ kind: "bull-nose", corner_radius_mm: 99 }), /corner radius must be in/],
];

describe("malformed tool kinds refuse facing/bore/drill (v426malformedkindgen)", () => {
  for (const op of OPS) {
    test(`${op} refuses every malformed kind`, () => {
      for (const [, t, msg] of MALFORMED) expectRefuses(op, t, msg);
    });
  }

  test("pocket/profile refusal stands (control)", () => {
    for (const op of ["pocket", "profile"]) {
      for (const [, t, msg] of MALFORMED) {
        // toolProfile drops t-slot dims, so pocket/profile
        // refuse every t-slot as missing-dims whatever the
        // recorded dims say (pinned separately below).
        const m = t.kind === "t-slot" ? /T-slot with missing dimensions/ : msg;
        expectRefuses(op, t, m);
      }
    }
  });

  test("valid forms fly byte-identical to the flat endmill", () => {
    const valid: Record<string, unknown>[] = [
      tool({ kind: "endmill" }),
      tool({ kind: "drill" }),
      tool({ kind: "ball-nose" }),
      tool({ kind: "v-bit", angle_deg: 90 }),
      tool({ kind: "bull-nose", corner_radius_mm: 2 }),
      tool({ kind: "bull-nose", corner_radius_mm: 0 }),
      tool({ kind: "bull-nose", corner_radius_mm: 3.175 }),
      tool({ kind: "t-slot", neck_dia_mm: 3, head_dia_mm: 6.35, head_height_mm: 2, head_bottom_mm: 1 }),
    ];
    for (const op of OPS) {
      const base = run(op, tool({ kind: "endmill" }));
      expect(base.ok).toBe(true);
      const baseMoves = JSON.stringify(base.toolpaths!.operations.map((o) => o.moves));
      for (const t of valid) {
        const out = run(op, t);
        expect(out.ok).toBe(true);
        expect(JSON.stringify(out.toolpaths!.operations.map((o) => o.moves))).toBe(baseMoves);
      }
    }
  });

  test("t-slot with valid dims still refuses pocket/profile (dims not forwarded)", () => {
    const t = tool({ kind: "t-slot", neck_dia_mm: 3, head_dia_mm: 6.35, head_height_mm: 2, head_bottom_mm: 1 });
    for (const op of ["pocket", "profile"]) {
      expectRefuses(op, t, /T-slot with missing dimensions/);
    }
  });
});
