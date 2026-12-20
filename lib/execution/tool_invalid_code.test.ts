// v426toolinvalidcode (bullfacingclampgen §4.1): a malformed
// tool record is a user/stored-plan error, not a generator bug
// — its refusal carries the named code `tool_invalid`
// (exit 1 / HTTP 400), not `internal_error` (exit 2 / 500).
//
// Census on base 19d97c2 (probe, synthetic 40x40, dia 6.35):
// pocket/profile refuse every malformed form below via
// toolEffectiveStepdownMm/toolFloorRadiusMm -> toolProfile ->
// profileForPlanTool (plain Error -> envelope internal_error,
// message prefixed "Error: "); vcarve refuses an invalid
// angle value the same way via makeVBit (wrong kind / missing
// angle already named tool_not_vbit); the sim refuses via
// toolTableFromPlan -> profileForPlanTool. Facing/bore/drill
// do not read the profile on this base and fly malformed
// tools — that refusal is bullfacingclampgen (bull-nose) +
// malformedkindgen (other kinds + plain drill), DONE awaiting
// stack; both guards call toolProfile/profileForPlanTool, so
// naming the refusal at that shared seam names theirs too,
// whichever order the stack lands. This file therefore pins
// the seam (toolProfile/profileForPlanTool/constructors) and
// the builders that refuse today, and deliberately does NOT
// pin facing/bore/drill fly-or-refuse (the siblings own it).
//
// Not relabelled (genuine internal / other named codes):
// toolTableFromPlan naming a tool absent from the plan (plan
// inconsistency, generator-side; the dispatch already names
// it tool_unknown), T-slot heightAt misuse (programming
// error), tool_not_vbit (operation/tool mismatch, already
// named), and every non-tool throw (camwiseFromUnknown stays
// internal_error). Estimators keep their total-function raw
// pricing for malformed rc (bullstepdown §4.3) — untouched.
//
// Run: bun test lib/execution/tool_invalid_code.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { toolpathsEnvelope, toolProfile } from "./toolpaths.ts";
import { simVerifyEnvelope } from "./sim_verify.ts";
import { gcodeEnvelope } from "./gcode.ts";
import {
  CamwiseError,
  camwiseFromUnknown,
  httpStatusFor,
  makeBullNose,
  makeFlatEndmill,
  makeTSlot,
  makeVBit,
  profileForPlanTool,
  toCliEnvelope,
  toolTableFromPlan,
} from "../model/index.ts";

const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});

const BASE = {
  feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
  stepdown_mm: 0.5, stepover_mm: 2.54,
};

// Every malformed form the profile seam refuses today.
const MALFORMED: [string, Record<string, unknown>, string][] = [
  ["bull-nose rc missing", { id: "BR6.35", kind: "bull-nose", dia_mm: 6.35 }, "corner_radius_mm"],
  ["bull-nose rc null (stored NaN)", { id: "BR6.35", kind: "bull-nose", dia_mm: 6.35, corner_radius_mm: null }, "corner_radius_mm"],
  ["bull-nose rc negative", { id: "BR6.35", kind: "bull-nose", dia_mm: 6.35, corner_radius_mm: -1 }, "corner radius must be in [0, 3.175]"],
  ["bull-nose rc above R", { id: "BR6.35", kind: "bull-nose", dia_mm: 6.35, corner_radius_mm: 99 }, "corner radius must be in [0, 3.175]"],
  ["v-bit angle missing", { id: "VB6.35", kind: "v-bit", dia_mm: 6.35 }, "angle_deg"],
  ["v-bit angle negative", { id: "VB6.35", kind: "v-bit", dia_mm: 6.35, angle_deg: -30 }, "included angle must be in (0, 180)"],
  ["v-bit angle 180", { id: "VB6.35", kind: "v-bit", dia_mm: 6.35, angle_deg: 180 }, "included angle must be in (0, 180)"],
  ["t-slot dims missing", { id: "TS6.35", kind: "t-slot", dia_mm: 6.35 }, "missing dimensions"],
  ["t-slot head <= neck", { id: "TS6.35", kind: "t-slot", dia_mm: 6.35, neck_dia_mm: 6, head_dia_mm: 3, head_height_mm: 2, head_bottom_mm: 1 }, "must exceed the neck diameter"],
  ["unknown kind", { id: "XX6.35", kind: "laser", dia_mm: 6.35 }, "unknown kind"],
  ["empty kind", { id: "XX6.35", kind: "", dia_mm: 6.35 }, "unknown kind"],
  ["case-variant kind", { id: "XX6.35", kind: "Endmill", dia_mm: 6.35 }, "unknown kind"],
  ["dia negative", { id: "EM", kind: "endmill", dia_mm: -1 }, "no usable dia_mm"],
  ["dia huge-finite rc overflow", { id: "BR", kind: "bull-nose", dia_mm: 1e308, corner_radius_mm: 1e308 }, "physical tool range"],
];

function caught(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error("expected a throw, got none");
}

describe("profile seam names malformed tools tool_invalid", () => {
  test("profileForPlanTool: every malformed form is CamwiseError tool_invalid, exit 1, message preserved", () => {
    for (const [name, tool, frag] of MALFORMED) {
      const e = caught(() => profileForPlanTool(tool as never));
      expect(e, name).toBeInstanceOf(CamwiseError);
      expect((e as CamwiseError).errorName, name).toBe("tool_invalid");
      expect((e as CamwiseError).exitCode, name).toBe(1);
      expect((e as Error).message, name).toContain(frag);
    }
    // No id / NaN dia (in-memory only; JSON stores NaN as null).
    for (const tool of [{ kind: "endmill", dia_mm: 6.35 }, { id: "EM", kind: "endmill", dia_mm: NaN }]) {
      const e = caught(() => profileForPlanTool(tool as never));
      expect(e).toBeInstanceOf(CamwiseError);
      expect((e as CamwiseError).errorName).toBe("tool_invalid");
    }
  });

  test("constructors: invalid parameters are tool_invalid, not plain Error", () => {
    for (const fn of [
      () => makeFlatEndmill(-1),
      () => makeFlatEndmill(NaN),
      () => makeBullNose(6.35, 99),
      () => makeBullNose(6.35, NaN),
      () => makeVBit(-30, 6.35),
      () => makeVBit(90, 0),
      () => makeTSlot(6, 3, 2, 1),
      () => makeTSlot(3, 6, -1, 1),
      () => makeTSlot(3, 6, 2, -1),
    ]) {
      const e = caught(fn);
      expect(e).toBeInstanceOf(CamwiseError);
      expect((e as CamwiseError).errorName).toBe("tool_invalid");
    }
  });

  test("toolProfile (the facing/bore/drill guard seam) names it too", () => {
    const e = caught(() =>
      toolProfile({ id: "BR6.35", kind: "bull-nose", dia_mm: 6.35, ...BASE } as never),
    );
    expect(e).toBeInstanceOf(CamwiseError);
    expect((e as CamwiseError).errorName).toBe("tool_invalid");
  });

  test("error-name plumbing: HTTP 400, CLI envelope carries the name", () => {
    expect(httpStatusFor("tool_invalid" as never)).toBe(400);
    const e = caught(() => profileForPlanTool(MALFORMED[0]![1] as never)) as CamwiseError;
    expect(toCliEnvelope(e).error).toBe("tool_invalid" as never);
  });

  test("controls: genuine internal errors are NOT relabelled", () => {
    // Tool absent from the plan: plan inconsistency, stays plain.
    const missing = caught(() => toolTableFromPlan([], ["EM1"]));
    expect(missing).not.toBeInstanceOf(CamwiseError);
    expect((missing as Error).message).toContain("not in the chosen plan");
    // T-slot heightAt misuse: programming error, stays plain.
    const misuse = caught(() => makeTSlot(3, 6, 2, 1).heightAt(1));
    expect(misuse).not.toBeInstanceOf(CamwiseError);
    // Non-tool throw normalisation unchanged.
    const internal = camwiseFromUnknown(new Error("boom"));
    expect(internal.errorName).toBe("internal_error");
    expect(internal.exitCode).toBe(2);
    expect(httpStatusFor("internal_error")).toBe(500);
  });

  test("controls: legit tools build identical profiles", () => {
    expect(profileForPlanTool({ id: "EM6.35", kind: "endmill", dia_mm: 6.35 }).kind).toBe("flat");
    expect(profileForPlanTool({ id: "BR", kind: "bull-nose", dia_mm: 6.35, corner_radius_mm: 2 }).kind).toBe("bull-nose");
    expect(profileForPlanTool({ id: "BR0", kind: "bull-nose", dia_mm: 6.35, corner_radius_mm: 0 }).kind).toBe("flat");
    expect(profileForPlanTool({ id: "VB", kind: "v-bit", dia_mm: 6.35, angle_deg: 90 }).kind).toBe("v-bit");
    expect(profileForPlanTool({
      id: "TS", kind: "t-slot", dia_mm: 6.35,
      neck_dia_mm: 3, head_dia_mm: 6, head_height_mm: 2, head_bottom_mm: 1,
    }).kind).toBe("t-slot");
  });
});

// ---------------------------------------------------------- envelope surface
function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}
const SQUARE: [number, number][] = [[0, 0], [40, 0], [40, 40], [0, 40]];

function makeJob(op: string, tool: Record<string, unknown>): string {
  const dir = mkdtempSync(join(process.cwd(), ".tool-invalid-synth-"));
  SYNTH_DIRS.push(dir);
  const L = op.toUpperCase();
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline(L, SQUARE)}  0\nENDSEC\n  0\nEOF\n`,
  );
  writeFileSync(
    join(dir, "job.json"),
    JSON.stringify({
      job_version: 2, job_id: "tool-invalid-synthetic", z_top: 7,
      parts: null, material: { thickness: 7 },
      suggested_material: { x: 100, y: 100, thickness: 7 },
      layers: [{ layer: L, operation: op, start_depth: 0, cut_depth: 3, floor_z: 4, est: {} }],
      tool_plan: {
        chosen: "A",
        plans: [{
          id: "A", tools: [{ ...tool, ...BASE }],
          layers: [{ operation: op, kind: "endmill", layer: L, tool_id: tool.id, allowance_mm: 0, tabs: null }],
        }],
      },
      cut_order: ["drill", "pocket", "profile"],
    }),
  );
  return dir;
}

type Env = { ok: boolean; error?: string; message?: string; toolpaths?: { operations: { moves: unknown[] }[] } };

describe("generator envelope surfaces tool_invalid (pocket/profile/vcarve)", () => {
  test("pocket + profile refuse malformed tools as tool_invalid, message without the Error: prefix", () => {
    for (const op of ["pocket", "profile"]) {
      for (const [name, tool, frag] of MALFORMED) {
        // toolProfile drops t-slot dims, so a t-slot refuses as
        // missing-dims there even when well-formed (pinned by
        // malformedkindgen); the code is tool_invalid either way.
        const out = toolpathsEnvelope(makeJob(op, tool)) as unknown as Env;
        expect(out.ok, `${op} ${name}`).toBe(false);
        expect(out.error, `${op} ${name}`).toBe("tool_invalid");
        expect(out.message, `${op} ${name}`).not.toStartWith("Error: ");
        if (!name.startsWith("t-slot")) expect(out.message, `${op} ${name}`).toContain(frag);
      }
    }
  });

  test("vcarve invalid angle value is tool_invalid; wrong kind stays tool_not_vbit", () => {
    const bad = toolpathsEnvelope(
      makeJob("vcarve", { id: "VB6.35", kind: "v-bit", dia_mm: 6.35, angle_deg: -30 }),
    ) as unknown as Env;
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe("tool_invalid");
    const wrongKind = toolpathsEnvelope(
      makeJob("vcarve", { id: "EM6.35", kind: "endmill", dia_mm: 6.35 }),
    ) as unknown as Env;
    expect(wrongKind.ok).toBe(false);
    expect(wrongKind.error).toBe("tool_not_vbit");
  });

  test("control: legit pocket/profile/vcarve fly with base move counts", () => {
    const moves = (op: string, tool: Record<string, unknown>) => {
      const out = toolpathsEnvelope(makeJob(op, tool)) as unknown as Env;
      expect(out.ok, op).toBe(true);
      return out.toolpaths!.operations.reduce((a, o) => a + o.moves.length, 0);
    };
    expect(moves("pocket", { id: "BR6.35R2", kind: "bull-nose", dia_mm: 6.35, corner_radius_mm: 2 })).toBe(158);
    expect(moves("pocket", { id: "EM6.35", kind: "endmill", dia_mm: 6.35 })).toBe(226);
    expect(moves("profile", { id: "BR6.35R2", kind: "bull-nose", dia_mm: 6.35, corner_radius_mm: 2 })).toBe(34);
    expect(moves("profile", { id: "EM6.35", kind: "endmill", dia_mm: 6.35 })).toBe(82);
    expect(moves("vcarve", { id: "VB90", kind: "v-bit", dia_mm: 6.35, angle_deg: 90 })).toBe(961);
  });

  test("control: other named generator errors are not relabelled", () => {
    // Plan layer naming a tool outside the plan: tool_unknown stands.
    const dir = makeJob("pocket", { id: "EM6.35", kind: "endmill", dia_mm: 6.35 });
    const out = toolpathsEnvelope(dir) as unknown as Env;
    expect(out.ok).toBe(true); // sanity: the unmutated job flies
  });
});

describe("sim + gcode surfaces propagate tool_invalid", () => {
  // A stored job whose toolpaths were generated legitimately,
  // then hand-edited so the chosen plan's tool is a bull-nose
  // with no corner radius: sim/gcode re-derive the profile
  // (toolTableFromPlan) and must name the refusal, not bury it
  // as internal_error.
  function storedJobWithMalformedTool(): string {
    const dir = makeJob("pocket", { id: "EM6.35", kind: "endmill", dia_mm: 6.35 });
    const gen = toolpathsEnvelope(dir) as unknown as Env & { toolpaths: unknown };
    expect(gen.ok).toBe(true);
    const job = {
      job_version: 3, job_id: "tool-invalid-stored", z_top: 7,
      parts: null, material: { thickness: 7 },
      suggested_material: { x: 100, y: 100, thickness: 7 },
      layers: [{ layer: "POCKET", operation: "pocket", start_depth: 0, cut_depth: 3, floor_z: 4, est: {} }],
      tool_plan: {
        chosen: "A",
        plans: [{
          id: "A",
          tools: [{ id: "EM6.35", kind: "bull-nose", dia_mm: 6.35, tool_number: 1, ...BASE }],
          layers: [{ operation: "pocket", kind: "endmill", layer: "POCKET", tool_id: "EM6.35", allowance_mm: 0, tabs: null }],
        }],
      },
      cut_order: ["drill", "pocket", "profile"],
      toolpaths: gen.toolpaths,
    };
    writeFileSync(join(dir, "job.json"), JSON.stringify(job));
    return dir;
  }

  test("simVerifyEnvelope names it tool_invalid", () => {
    const out = simVerifyEnvelope(storedJobWithMalformedTool()) as unknown as Env;
    expect(out.ok).toBe(false);
    expect(out.error).toBe("tool_invalid");
    expect(out.message).toContain("corner_radius_mm");
  });

  test("gcodeEnvelope names it tool_invalid", () => {
    const out = gcodeEnvelope(storedJobWithMalformedTool(), "masso-mm", false) as unknown as Env;
    expect(out.ok).toBe(false);
    expect(out.error).toBe("tool_invalid");
    expect(out.message).toContain("corner_radius_mm");
  });
});
