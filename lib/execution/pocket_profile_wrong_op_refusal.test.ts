// v426pocketprofilewrongop (wrongopkindgen §4.1): a VALID
// ball-nose / v-bit plan tool must refuse pocket/profile,
// whose ring/contour geometry assumes a flat disc of radius
// R at the tip plane (pocket rings offset by R to a flat
// floor, profile contour offset by R through the full cut
// depth). On base fbc6db86 both fly with moves
// byte-identical to a flat endmill's (measured: pocket 226,
// profile 130), so the generator emits a flat-floor /
// straight-wall toolpath for a tool that cannot cut one: a
// ball leaves a scalloped floor and curved wall base, a
// v-bit a conical groove and sloped wall. floorR is read
// (0 for both) but only caps ring pitch when 0 < floorR <
// stepover, so the zero-floor kinds slip through uncapped.
//
// Decision (census, battery §0): ball-nose/v-bit refuse on
// pocket/profile, mirroring wrongopkindgen's facing/bore/
// drill refusal. Kinds with a flat at the tip fly —
// endmill and drill (flat profile) byte-identical, bull-
// nose with its floorR pitch cap + stepdown clamp (rc == R
// included, per the bullfacingclamp decision pin; planner
// never emits rc >= R as bull-nose). T-slot keeps refusing
// via toolProfile dropping its dims (§4.5 of source, not
// widened here). Malformed kinds keep refusing first with
// their malformed message. V-bit on vcarve and ball-nose on
// finish are the planner's legitimate assignments and are
// untouched (guard sits only in buildPocket/buildProfile).
//
// Planner census (battery §0): five bench jobs, stored +
// fresh replan — pocket/profile layers all endmill, 0
// ball/v-bit/bull/t-slot. Toolplan assigns v-bit only to
// vcarve, ball-nose only to finish, bull-nose only as
// pocket floor-fillet finish. Exposure is stored/hand-
// edited plans only; zero production delta expected.
//
// Run: bun test lib/execution/pocket_profile_wrong_op_refusal.test.ts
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

function run(op: string, t: Record<string, unknown>, planKind = "rough"): Envelope {
  let dxf = "", layers: unknown[] = [], plan: unknown[] = [];
  if (op === "pocket") {
    dxf = lw("POCKET_D5.00");
    layers = [{ layer: "POCKET_D5.00", operation: "pocket", start_depth: 0, cut_depth: 3, floor_z: 2, est: { depth_mm: 3, area_mm2: 1600, min_width_mm: 40, perimeter_mm: 160 } }];
    plan = [{ operation: "pocket", kind: planKind, layer: "POCKET_D5.00", tool_id: t.id, allowance_mm: 0, tabs: null }];
  } else {
    dxf = lw("PROFILE_THRU");
    layers = [{ layer: "PROFILE_THRU", operation: "profile", start_depth: 0, cut_depth: 5, floor_z: 0, est: { depth_mm: 5, perimeter_mm: 160 } }];
    plan = [{ operation: "profile", kind: planKind, layer: "PROFILE_THRU", tool_id: t.id, allowance_mm: 0, tabs: null }];
  }
  // Scratch under the worktree, never /tmp (Dec 9 ENOSPC rule).
  const dir = mkdtempSync(join(process.cwd(), ".pocket-profile-wrong-op-synth-"));
  SYNTH_DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"), `  0\nSECTION\n  2\nENTITIES\n${dxf}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 2, job_id: "pocket-profile-wrong-op-synthetic", z_top: 5,
    parts: null, material: { thickness: 5 },
    suggested_material: { x: 100, y: 100, thickness: 5 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A", tools: [t], layers: plan }] },
    cut_order: ["drill", "pocket", "profile"],
  }));
  return toolpathsEnvelope(dir) as unknown as Envelope;
}

const OPS = ["pocket", "profile"] as const;

// Valid wrong-operation forms (no flat at the tip).
const WRONG_OP: [string, Record<string, unknown>][] = [
  ["ball-nose", tool({ kind: "ball-nose" })],
  ["v-bit 90", tool({ kind: "v-bit", angle_deg: 90 })],
  ["v-bit 30", tool({ kind: "v-bit", angle_deg: 30 })],
];

describe("valid ball-nose/v-bit refuse pocket/profile (v426pocketprofilewrongop)", () => {
  for (const op of OPS) {
    test(`${op} refuses every wrong-operation valid kind`, () => {
      for (const [, t] of WRONG_OP) {
        const out = run(op, t);
        expect(out.ok).toBe(false);
        // Same refusal surface as malformedkindgen /
        // wrongopkindgen (plain throw -> internal_error);
        // a named tool_invalid code is toolinvalidcode's.
        expect(out.error).toBe("internal_error");
        expect(out.message ?? "").toMatch(/no flat at its tip/);
        expect(out.message ?? "").toContain(op);
      }
    });
  }

  test("pocket finish-kind entry refuses ball/v-bit too (hostile)", () => {
    // A hand-edited pocket finish entry (the bull-nose
    // fillet slot) carrying a ball/v-bit must not slip
    // through the finish branch of buildPocket.
    for (const [, t] of WRONG_OP) {
      const out = run("pocket", t, "finish");
      expect(out.ok).toBe(false);
      expect(out.message ?? "").toMatch(/no flat at its tip/);
    }
  });

  test("flat-at-tip kinds fly; endmill/drill byte-identical (control)", () => {
    for (const op of OPS) {
      const base = run(op, tool({ kind: "endmill" }));
      expect(base.ok).toBe(true);
      const baseMoves = JSON.stringify(base.toolpaths!.operations.map((o) => o.moves));
      for (const t of [tool({ kind: "endmill" }), tool({ kind: "drill" }), tool({ kind: "bull-nose", corner_radius_mm: 0 })]) {
        const out = run(op, t);
        expect(out.ok).toBe(true);
        expect(JSON.stringify(out.toolpaths!.operations.map((o) => o.moves))).toBe(baseMoves);
      }
      // Bull-nose rc > 0 flies with its clamp/cap applied
      // (moves differ); rc == R flies per the
      // bullfacingclamp decision pin.
      for (const rc of [2, 3.174, 3.175]) {
        expect(run(op, tool({ kind: "bull-nose", corner_radius_mm: rc })).ok).toBe(true);
      }
      // Pocket finish entry with bull-nose (the planner's
      // floor-fillet form) flies.
      if (op === "pocket") {
        expect(run(op, tool({ kind: "bull-nose", corner_radius_mm: 2 }), "finish").ok).toBe(true);
      }
    }
  });

  test("malformed kinds still refuse with the malformed message first (hostile)", () => {
    const malformed: [Record<string, unknown>, RegExp][] = [
      [tool({ kind: "v-bit" }), /no angle_deg recorded/],
      [tool({ kind: "t-slot" }), /T-slot with missing dimensions/],
      [tool({ kind: "t-slot", neck_dia_mm: 3, head_dia_mm: 6.35, head_height_mm: 2, head_bottom_mm: 1 }), /T-slot with missing dimensions/],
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
});
