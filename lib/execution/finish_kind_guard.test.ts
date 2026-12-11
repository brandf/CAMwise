// v426finishkindguard (malformedkindgen §4.2): buildFinish
// never read the tool profile — dia/stepover only, note
// asserting "ball-nose finish" — so a malformed, unknown, or
// wrong-operation kind on a finish layer flew ball-assumed
// geometry (measured base 19d97c2, probe in
// ~/workspace/tmp-scratch/v426finishkindguard/probe.ts: every
// variant below flew 295 moves byte-identical to the legit
// ball-nose on a 20x12 planar patch, stepover 2).
//
// The finish raster is ball-specific geometry (tool centre =
// surface + R*normal, tip = centre - R), and the planner
// assigns finish layers only to makeBallNosePlanTool — "no
// pocket tool substitutes for it" (toolplan finish branch).
// So, like buildVCarve's tool_not_vbit, a valid profile that
// is not a ball-nose refuses by name (tool_not_ballnose),
// while a malformed/unknown kind refuses through the shared
// toolProfile -> profileForPlanTool seam exactly as
// pocket/profile do (internal_error on this base; the named
// tool_invalid surface is v426toolinvalidcode's, inherited
// from the seam when stacked — these pins assert refusal +
// message, not that code). A bull-nose with rc == R IS a
// ball-nose profile (makeBullNose normalises) and flies
// byte-identical. T-slot dims are not forwarded by
// toolProfile (malformedkindgen §4.4 bound), so a t-slot
// refuses as missing-dims here either way.
//
// Reachability: stored five bench jobs carry 0 finish layers
// and endmill/drill tools only; the planner never assigns a
// non-ball tool to a finish layer. Exposure is stored /
// hand-edited plans only; legit ball-nose output is unmoved.
//
// Run: bun test lib/execution/finish_kind_guard.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});

const SURFACE = {
  kind: "bspline",
  nurbs: {
    degreeU: 1, degreeV: 1,
    poles: [
      [{ x: 0, y: 0, z: 5 }, { x: 0, y: 12, z: 5 }],
      [{ x: 20, y: 0, z: 5 }, { x: 20, y: 12, z: 5 }],
    ],
    knotsU: [0, 1], knotsV: [0, 1],
    multiplicitiesU: [2, 2], multiplicitiesV: [2, 2],
    periodicU: false, periodicV: false,
  },
  uv: [0, 1, 0, 1], bbox: [0, 0, 20, 12],
  normal: { x: 0, y: 0, z: 1 }, centerUv: [0.5, 0.5],
};

type Out = {
  ok: boolean; error?: string; message?: string;
  toolpaths?: { operations: { moves: unknown[]; notes: string[] }[] };
};

function run(tool: Record<string, unknown>): Out {
  // Scratch under the worktree, never /tmp (Dec 9 ENOSPC rule).
  const dir = mkdtempSync(join(process.cwd(), ".finish-kind-synth-"));
  SYNTH_DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    "  0\nSECTION\n  2\nENTITIES\n  0\nENDSEC\n  0\nEOF\n");
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: "finish-kind-synth", z_top: 5, parts: null,
    material: { thickness: 5 },
    suggested_material: { x: 30, y: 20, thickness: 5 },
    layers: [{
      layer: "FINISH", operation: "finish",
      start_depth: 0, cut_depth: 2, surface: SURFACE,
    }],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A", tools: [tool],
        layers: [{
          operation: "finish", kind: "endmill", layer: "FINISH",
          tool_id: tool.id, allowance_mm: 0, tabs: null,
        }],
      }],
    },
    cut_order: ["finish"],
  }));
  return toolpathsEnvelope(dir) as unknown as Out;
}

const BASE = {
  id: "T1", kind: "ball-nose", dia_mm: 6.35, feed_mm_s: 30,
  plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 1, stepover_mm: 2,
};
const variant = (over: Record<string, unknown>) => run({ ...BASE, ...over });

describe("finish layer tool-kind guard (v426finishkindguard)", () => {
  test("legit ball-nose flies 295 moves; bull rc == R byte-identical", () => {
    const ball = variant({});
    expect(ball.ok).toBe(true);
    const op = ball.toolpaths!.operations[0]!;
    expect(op.moves.length).toBe(295);
    expect(op.notes[0]).toContain("ball-nose finish");
    expect(op.notes[0]).toContain("7 passes");
    const bullBall = variant({ kind: "bull-nose", corner_radius_mm: 3.175 });
    expect(bullBall.ok).toBe(true);
    expect(bullBall.toolpaths!.operations[0]!.moves).toEqual(op.moves);
    expect(bullBall.toolpaths!.operations[0]!.notes).toEqual(op.notes);
  });

  test("malformed/unknown kinds refuse via the profile seam, never fly", () => {
    const malformed: [string, Record<string, unknown>][] = [
      ["v-bit angle missing", { kind: "v-bit" }],
      ["v-bit angle -30", { kind: "v-bit", angle_deg: -30 }],
      ["v-bit angle 180", { kind: "v-bit", angle_deg: 180 }],
      ["bull rc missing", { kind: "bull-nose" }],
      ["bull rc -1", { kind: "bull-nose", corner_radius_mm: -1 }],
      ["bull rc 99", { kind: "bull-nose", corner_radius_mm: 99 }],
      ["unknown laser", { kind: "laser" }],
      ["kind empty", { kind: "" }],
      ["kind Ball-Nose case-variant", { kind: "Ball-Nose" }],
      ["kind absent", { kind: undefined }],
      ["t-slot missing dims", { kind: "t-slot" }],
      // Dims recorded but toolProfile drops them (§4.4 bound):
      // refuses either way, never flies ball-assumed geometry.
      ["t-slot valid dims", {
        kind: "t-slot", neck_dia_mm: 3, head_dia_mm: 6,
        head_height_mm: 2, head_bottom_mm: 1,
      }],
    ];
    for (const [name, over] of malformed) {
      const out = variant(over);
      expect(out.ok, name).toBe(false);
      // internal_error on this base; tool_invalid once
      // v426toolinvalidcode stacks (shared seam names it).
      expect(["internal_error", "tool_invalid"].includes(out.error!), name).toBe(true);
      expect(out.message, name).toBeTruthy();
    }
  });

  test("valid wrong-operation kinds refuse tool_not_ballnose", () => {
    const wrong: [string, Record<string, unknown>][] = [
      ["endmill flat", { kind: "endmill" }],
      ["drill", { kind: "drill" }],
      ["v-bit 90", { kind: "v-bit", angle_deg: 90 }],
      ["bull rc 2", { kind: "bull-nose", corner_radius_mm: 2 }],
      ["bull rc 0 (flat)", { kind: "bull-nose", corner_radius_mm: 0 }],
    ];
    for (const [name, over] of wrong) {
      const out = variant(over);
      expect(out.ok, name).toBe(false);
      expect(out.error, name).toBe("tool_not_ballnose");
      expect(out.message, name).toContain("FINISH");
    }
  });

  test("absent/hostile dia refuses, never guesses a tool", () => {
    for (const [name, over] of [
      ["dia absent", { dia_mm: undefined }],
      ["dia null", { dia_mm: null }],
      ["dia 0", { dia_mm: 0 }],
      ["dia -6.35", { dia_mm: -6.35 }],
    ] as [string, Record<string, unknown>][]) {
      const out = variant(over);
      expect(out.ok, name).toBe(false);
      expect(["internal_error", "tool_invalid"].includes(out.error!), name).toBe(true);
    }
  });

  test("hostile stepover refuses instead of inventing a raster", () => {
    // Base: stepover 0 OOM-killed the probe (nPasses =
    // Infinity); -1 / absent flew or refused by accident.
    for (const [name, over] of [
      ["stepover 0", { stepover_mm: 0 }],
      ["stepover -1", { stepover_mm: -1 }],
      ["stepover absent", { stepover_mm: undefined }],
      ["stepover null", { stepover_mm: null }],
    ] as [string, Record<string, unknown>][]) {
      const out = variant(over);
      expect(out.ok, name).toBe(false);
      expect(out.error, name).toBe("bad_stepover");
    }
  });
});
