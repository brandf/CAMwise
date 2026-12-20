// v426wrongopkindgen (malformedkindgen §4.1): a VALID tool
// kind with no flat at its tip — ball-nose, v-bit, t-slot —
// must refuse facing/bore/drill, whose geometry assumes a
// flat disc of radius R at the tip plane (facing raster to a
// flat floor, bore helix + flat bottom pass, drill peck to a
// flat depth). On base fbc6db86 every valid kind flies there
// with moves byte-identical to a flat endmill's (measured:
// facing 474, bore 33, drill 5), so the generator emits a
// flat-floor toolpath for a tool that cannot cut a flat
// floor: a ball leaves a dome/scallop, a v-bit a cone, a
// t-slot head cannot even enter solid stock neck-first.
//
// Decision (census, battery §0): ball/v-bit/t-slot refuse.
// Kinds with a flat at the tip fly byte-identical — endmill
// and drill (both flat profile in the model) and bull-nose
// (the bullfacingclampgen precedent: final pass sets the
// envelope, raw stepdown stands), rc == R included: that
// slice decision-pins rc == R facing/bore flying raw and
// the planner never emits rc >= R as a bull-nose, so the
// labelled-ball edge stays with its pin (battery §4).
// Malformed kinds
// keep refusing first with their malformed message
// (malformedkindgen ordering). Pocket/profile are out of
// scope here: they read the profile (floorR/stepdown clamp)
// and t-slot already refuses there; ball/v-bit pocket/
// profile moves are pinned as-is below, filed in battery §4.
//
// Planner census (battery §0): five bench jobs, stored +
// fresh replan — facing 0 layers, bore all endmill, drill
// all drill-kind, 0 ball/v-bit/bull/t-slot on these ops.
// Exposure is stored/hand-edited plans only; zero
// production delta expected.
//
// Run: bun test lib/execution/wrong_op_kind_gen_refusal.test.ts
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
  const dir = mkdtempSync(join(process.cwd(), ".wrong-op-kind-synth-"));
  SYNTH_DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"), `  0\nSECTION\n  2\nENTITIES\n${dxf}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 2, job_id: "wrong-op-kind-synthetic", z_top: zTop,
    parts: null, material: { thickness: th },
    suggested_material: { x: 100, y: 100, thickness: th },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A", tools: [t], layers: plan }] },
    cut_order: ["drill", "pocket", "profile"],
  }));
  return toolpathsEnvelope(dir) as unknown as Envelope;
}

const OPS = ["facing", "bore", "drill"] as const;

// Valid wrong-operation forms (no flat at the tip).
const WRONG_OP: [string, Record<string, unknown>][] = [
  ["ball-nose", tool({ kind: "ball-nose" })],
  ["v-bit 90", tool({ kind: "v-bit", angle_deg: 90 })],
  ["v-bit 30", tool({ kind: "v-bit", angle_deg: 30 })],
  ["t-slot valid dims", tool({ kind: "t-slot", neck_dia_mm: 3, head_dia_mm: 6.35, head_height_mm: 2, head_bottom_mm: 1 })],
];

describe("valid wrong-operation kinds refuse facing/bore/drill (v426wrongopkindgen)", () => {
  for (const op of OPS) {
    test(`${op} refuses every wrong-operation valid kind`, () => {
      for (const [, t] of WRONG_OP) {
        const out = run(op, t);
        expect(out.ok).toBe(false);
        // Same refusal surface as malformedkindgen (plain
        // throw -> internal_error); a named tool_invalid
        // code is toolinvalidcode's slice, not duplicated.
        expect(out.error).toBe("internal_error");
        expect(out.message ?? "").toMatch(/no flat at its tip/);
        expect(out.message ?? "").toContain(op);
      }
    });
  }

  test("flat-at-tip kinds fly byte-identical to the flat endmill (control)", () => {
    const valid: Record<string, unknown>[] = [
      tool({ kind: "endmill" }),
      tool({ kind: "drill" }),
      tool({ kind: "bull-nose", corner_radius_mm: 0 }),
      tool({ kind: "bull-nose", corner_radius_mm: 2 }),
      tool({ kind: "bull-nose", corner_radius_mm: 3.174 }),
      // rc == R flies per the bullfacingclamp decision pin.
      tool({ kind: "bull-nose", corner_radius_mm: 3.175 }),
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

  test("malformed kinds still refuse with the malformed message first (hostile)", () => {
    const malformed: [Record<string, unknown>, RegExp][] = [
      [tool({ kind: "v-bit" }), /no angle_deg recorded/],
      [tool({ kind: "t-slot" }), /T-slot with missing dimensions/],
      [tool({ kind: "bull-nose" }), /no corner_radius_mm recorded/],
      [tool({ kind: "laser" }), /unknown kind "laser"/],
    ];
    for (const op of OPS) {
      for (const [t, msg] of malformed) {
        const out = run(op, t);
        expect(out.ok).toBe(false);
        expect(out.message ?? "").toMatch(msg);
      }
    }
  });

  test("stored wrong-op plan refuses identically on regeneration (cross-shift)", () => {
    for (const op of OPS) {
      const first = run(op, tool({ kind: "ball-nose" }));
      const second = run(op, tool({ kind: "ball-nose" }));
      expect(first.ok).toBe(false);
      expect(second.ok).toBe(false);
      expect(second.message).toBe(first.message);
    }
  });

  test("pocket/profile ball/v-bit now refuse too (chunk14)", () => {
    for (const op of ["pocket", "profile"]) {
      for (const t of [tool({ kind: "ball-nose" }), tool({ kind: "v-bit", angle_deg: 90 })]) {
        expect(run(op, t).ok).toBe(false);
      }
      const tslot = run(op, tool({ kind: "t-slot", neck_dia_mm: 3, head_dia_mm: 6.35, head_height_mm: 2, head_bottom_mm: 1 }));
      expect(tslot.ok).toBe(false);
      expect(tslot.message ?? "").toMatch(/T-slot with missing dimensions/);
    }
  });
});
