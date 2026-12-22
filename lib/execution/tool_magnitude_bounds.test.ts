// Hostile-but-valid tool magnitudes (v426toolmagnitudebounds).
//
// Census on base 22204d8 (probe ~/workspace/tmp-scratch/
// v426toolmagnitudebounds/probe.ts, 40x40 loop / 20x12 planar
// finish patch): every builder checks dia/stepover > 0 at most,
// so magnitudes fly or explode —
//   finish dia 1e6 ball: 295 moves, note "tool R 500000 mm";
//     stepover 1e6: 85 moves / 2 passes; stepover 0.01:
//     1201 passes / 50443 moves (1e-9 => ceil(12/1e-9)+1
//     passes by the finishRaster formula — the OOM class).
//   pocket stepover 1e6: 68 moves (wall ring only, interior
//     silently uncut); facing stepover 1e6: 27 moves;
//     profile dia 1e6: 34 moves offset 500 km; drill dia 1e6
//     flies, dia 0.001: 12001 peck moves; facing dia 0.001 /
//     stepover 0.0004: 200007 moves in ~40 s.
// Legit census: stored five-job tools dia 0.5..12.7, stepover
// 0 (drill, unused) or 0.2..5.08; planner stepover is
// dia*stepover_pct/100 with pct config-capped (0,100], ball
// finish stepover <= 0.5*dia (scallop), drill stepover 0.
// Bounds pinned here: dia_mm in [0.01, 1000] mm (10 um micro
// tool to a 1 m tool — generous past any surfacing bit, the
// same 1 m physical cap the estimator puts on depth), and a
// consumed stepover_mm (pocket/facing/finish/vcarve-flat) in
// [0.01, dia_mm] (100% stepover is the config cap; > dia
// leaves uncut bands). Non-positive / non-finite values are
// NOT this slice: pocket/facing keep their legacy dia*0.4
// fallback, finish stepover <= 0 is finishkindguard's
// bad_stepover, malformed kinds/dia are the profile seam's
// (toolinvalidcode names it tool_invalid at stack).
//
// Run: bun test lib/execution/tool_magnitude_bounds.test.ts
//
// RED on v4 2754fe8e (v427toolmagnitudepin M1, pre-push full pass
// Dec 22): 8 pass / 2 fail — "legit tools fly byte-identical" finish
// leg (295 moves) and "huge legit custom tool" finish leg (dia 100)
// now refuse finish_edge_kiss (v427ballnoseedgekiss 2754fe8e): the
// synth planar patch z=5 sits below stock top, ball overhangs the
// footprint into the wall base — named refusal is intended behavior,
// this pin's flight expectation is stale. Intent adjudication: the
// magnitude intent is legit tools fly byte-identical, so M2 moves
// legit finish legs to crowning geometry (patch at stock top) and
// asserts the below-top geometry refuses finish_edge_kiss by name.
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { profileForPlanTool } from "../model/index.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426toolmagnitudebounds");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function lw(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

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

// Crowning variant: patch at stock top (material thickness 10),
// so the ball edge pass kisses nothing above the patch edge and
// legit finish tools fly (v427ballnoseedgekiss crowning case).
// The z=5 SURFACE below stock top now refuses finish_edge_kiss.
const SURFACE_CROWN = {
  ...SURFACE,
  nurbs: {
    ...SURFACE.nurbs,
    poles: [
      [{ x: 0, y: 0, z: 10 }, { x: 0, y: 12, z: 10 }],
      [{ x: 20, y: 0, z: 10 }, { x: 20, y: 12, z: 10 }],
    ],
  },
};

type Tool = Record<string, unknown>;
const EM: Tool = {
  id: "T", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
  plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54,
};

function runJob(op: string, tools: Tool[], opts: { size?: number; est?: Record<string, unknown>; crown?: boolean } = {}) {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  const s = opts.size ?? 40;
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lw("L1", [[0, 0], [s, 0], [s, s], [0, s], [0, 0]])}  0\nENDSEC\n  0\nEOF\n`);
  const layer: Record<string, unknown> = {
    layer: "L1", operation: op, part: "P", start_depth: 0,
    cut_depth: op === "facing" ? 0 : 6, est: opts.est ?? {},
  };
  if (op !== "facing") layer["floor_z"] = 2;
  if (op === "drill") { layer["centres"] = [[20, 20]]; layer["diameter"] = tools[0]!["dia_mm"]; }
  if (op === "finish") layer["surface"] = opts.crown ? SURFACE_CROWN : SURFACE;
  const job = {
    job_version: 3, job_id: "magnitude", config_snapshot: {}, z_top: 8,
    parts: [{ name: "P", height_mm: 8, z_top: 8, top_z: 8 }],
    material: { x: 50, y: 50, thickness: 10 },
    suggested_material: { x: 50, y: 50, thickness: 10 },
    layers: [layer],
    tool_plan: { chosen: "A", plans: [{ id: "A", tools,
      layers: [{ operation: op, kind: op === "drill" ? "drill" : "rough", layer: "L1",
        tool_id: tools[0]!["id"], allowance_mm: 0, tabs: null }] }] },
    cut_order: [op],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  const env = toolpathsEnvelope(dir) as unknown as {
    ok: boolean; error?: string; message?: string;
    toolpaths?: { operations: { moves: unknown[]; notes: string[] }[] };
  };
  const moves = env.ok
    ? env.toolpaths!.operations.reduce((a, o) => a + o.moves.length, 0)
    : -1;
  return { dir, job, env, moves };
}

function expectRefused(op: string, tools: Tool[], opts?: { size?: number; est?: Record<string, unknown> }) {
  const { env } = runJob(op, tools, opts);
  expect(env.ok).toBe(false);
  expect(env.error).toBe("tool_invalid");
  expect(env.message).toMatch(/dia_mm|stepover_mm/);
}

describe("tool magnitude bounds — hostile-but-valid dims refuse", () => {
  test("dia 1e6 refuses on every operation", () => {
    for (const op of ["pocket", "facing", "profile"]) {
      expectRefused(op, [{ ...EM, dia_mm: 1e6, stepover_mm: 4e5 }]);
    }
    expectRefused("drill", [{ ...EM, kind: "drill", dia_mm: 1e6, stepover_mm: 0 }]);
    expectRefused("finish", [{ ...EM, kind: "ball-nose", dia_mm: 1e6, stepover_mm: 2 }]);
  });

  test("dia below 0.01 refuses (peck/ring explosion class)", () => {
    expectRefused("drill", [{ ...EM, kind: "drill", dia_mm: 0.001, stepover_mm: 0 }]);
    expectRefused("pocket", [{ ...EM, dia_mm: 0.001, stepover_mm: 0.0004 }], { size: 10 });
    expect(() => profileForPlanTool({ id: "X", kind: "ball-nose", dia_mm: 1e6 })).toThrow(/dia_mm|diameter/);
    expect(() => profileForPlanTool({ id: "X", kind: "endmill", dia_mm: 0.001 })).toThrow(/dia_mm|diameter/);
  });

  test("stepover 1e6 (> dia) refuses where consumed", () => {
    expectRefused("pocket", [{ ...EM, stepover_mm: 1e6 }]);
    expectRefused("facing", [{ ...EM, stepover_mm: 1e6 }]);
    expectRefused("finish", [{ ...EM, kind: "ball-nose", stepover_mm: 1e6 }]);
    // Just over dia is already uncut bands, not a stepover.
    expectRefused("pocket", [{ ...EM, stepover_mm: 6.36 }]);
    // Seam-wide: a positive stepover is judged even where the
    // operation does not fly it as pitch (profile record).
    expectRefused("profile", [{ ...EM, stepover_mm: 1e6 }]);
  });

  test("tiny positive stepover (< 0.01) refuses where consumed", () => {
    // 0.005 stands in for 1e-9: on base it flies (thousands of
    // passes) without OOM-ing the test run; 1e-9 is the same
    // refusal by the bound, never generated.
    expectRefused("pocket", [{ ...EM, stepover_mm: 0.005 }], { size: 10 });
    expectRefused("facing", [{ ...EM, stepover_mm: 0.005 }], { size: 10 });
    expectRefused("finish", [{ ...EM, kind: "ball-nose", stepover_mm: 0.005 }]);
    expectRefused("finish", [{ ...EM, kind: "ball-nose", stepover_mm: 1e-9 }]);
  });

  test("vcarve flat-clearing endmill stepover bounds", () => {
    const vbit: Tool = { ...EM, id: "VB", kind: "v-bit", dia_mm: 12, angle_deg: 90, stepover_mm: 4.8 };
    const flat: Tool = { ...EM, id: "EM9.53", dia_mm: 9.525, stepover_mm: 1e6 };
    expectRefused("vcarve", [vbit, flat], { size: 60, est: { flat_endmill_dia_mm: 9.525 } });
    expectRefused("vcarve", [vbit, { ...flat, stepover_mm: 0.005 }],
      { size: 60, est: { flat_endmill_dia_mm: 9.525 } });
  });
});

describe("tool magnitude bounds — legit tools unmoved", () => {
  test("legit tools fly byte-identical move counts", () => {
    expect(runJob("pocket", [EM]).moves).toBe(78);
    expect(runJob("facing", [EM]).moves).toBe(79);
    expect(runJob("profile", [EM]).moves).toBe(34);
    expect(runJob("drill", [{ ...EM, kind: "drill", stepover_mm: 0 }]).moves).toBe(3);
    // Crowning patch: legit ball flies byte-identical 295 moves.
    // Below-top patch (z=5) refuses finish_edge_kiss by name
    // (v427ballnoseedgekiss) — not a magnitude refusal.
    expect(runJob("finish", [{ ...EM, kind: "ball-nose", stepover_mm: 2 }], { crown: true }).moves).toBe(295);
    const kiss = runJob("finish", [{ ...EM, kind: "ball-nose", stepover_mm: 2 }]);
    expect(kiss.env.ok).toBe(false);
    expect(kiss.env.error).toBe("finish_edge_kiss");
  });

  test("huge legit custom tool within bounds still flies", () => {
    // 100 mm surfacing/ball tool, 25.4 mm pocket tool.
    expect(runJob("finish", [{ ...EM, kind: "ball-nose", dia_mm: 100, stepover_mm: 2 }], { crown: true }).env.ok).toBe(true);
    expect(runJob("pocket", [{ ...EM, dia_mm: 25.4, stepover_mm: 10.16 }]).env.ok).toBe(true);
    expect(runJob("profile", [{ ...EM, dia_mm: 1000, stepover_mm: 400 }]).env.ok).toBe(true);
  });

  test("boundary values fly: stepover == dia, stepover == 0.01, dia == 0.01", () => {
    expect(runJob("pocket", [{ ...EM, stepover_mm: 6.35 }]).env.ok).toBe(true);
    expect(runJob("pocket", [{ ...EM, stepover_mm: 0.01 }], { size: 10 }).env.ok).toBe(true);
    expect(runJob("drill", [{ ...EM, kind: "drill", dia_mm: 0.01, stepover_mm: 0 }]).env.ok).toBe(true);
  });

  test("legacy non-positive stepover fallback unmoved (pocket/facing)", () => {
    const a = runJob("pocket", [{ ...EM, stepover_mm: 0 }]);
    const b = runJob("pocket", [{ ...EM, stepover_mm: 2.54 }]);
    expect(a.env.ok).toBe(true);
    expect(a.moves).toBe(b.moves);
  });

  test("cross-shift: stored job re-runs identical; hostile edit then refuses", () => {
    const first = runJob("pocket", [EM]);
    expect(first.env.ok).toBe(true);
    const again = toolpathsEnvelope(first.dir) as unknown as {
      ok: boolean; toolpaths?: { operations: { moves: unknown[] }[] };
    };
    expect(again.ok).toBe(true);
    expect(again.toolpaths!.operations[0]!.moves).toEqual(
      (first.env.toolpaths!.operations[0] as { moves: unknown[] }).moves);
    // Hand-edit the stored plan's tool to a hostile magnitude:
    // the next run (state carried across runs) refuses by name
    // instead of flying the edited geometry.
    const job = JSON.parse(JSON.stringify(first.job)) as {
      tool_plan: { plans: { tools: Tool[] }[] };
    };
    job.tool_plan.plans[0]!.tools[0]!["dia_mm"] = 1e6;
    writeFileSync(join(first.dir, "job.json"), JSON.stringify(job));
    const edited = toolpathsEnvelope(first.dir) as unknown as {
      ok: boolean; error?: string; message?: string;
    };
    expect(edited.ok).toBe(false);
    expect(edited.error).toBe("tool_invalid");
  });
});
