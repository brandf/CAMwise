// v426floorfilletguard: generator-side descriptor guards for
// est.floor_fillet_radius_mm (geometry.ts loadJobGeometry, feeding
// sim_validate's intended-solid fillet) and est.flat_endmill_dia_mm
// (toolpaths.ts vcarve dispatch, selecting the flat-clearing tool).
//
// Census on base 19d97c2 (battery log §0): floor_fillet was
// finite>0 only — rc 100 / 1e9 on a 5 mm-deep pocket loaded
// verbatim, so the intended solid's fillet floor rises
// rc - sqrt(rc^2-(rc-d)^2) above the pocket floor (≈43 mm at
// d=1 mm for rc=1000, past the part top), excusing uncut stock
// as intended fillet material. flat_endmill_dia was typeof-only —
// a negative/zero dia matching a same-dia plan endmill flew that
// tool (flat inset toolR+flatR shrinks below the V-bit radius,
// rastering into the sloped wall), and a dia wider than the
// V-bit (producer invariant: largest standard endmill <= bit,
// toolplan vcarveFlatEndmillDiaMm) flew too; 1e9 matching a
// 1e9 plan tool OOM-killed the generator probe.
//
// Guards (absent-field fallback, descriptor-guard philosophy):
// fillet rc plausible iff finite, >0, <= the layer's own depth
// span (z_top - floor: the fillet tangent point on the wall sits
// rc above the floor, so rc past the span is an impossible
// solid) and <= 1000 (the estimator depth cap, for a hostile
// floor_z widening the span); else null (sharp floor, the
// absent-field form). Flat dia plausible iff finite, >0 and
// <= the chosen V-bit's dia (+1e-9, the producer tolerance);
// else no flat tool (V-bit contour fallback, the stale-plan
// form). Legit forms (rc 2 on depth 5, rc == depth, flat 9.525
// under a 12 mm bit) are byte-identical. Plausible-but-wrong
// within bounds stands (consistency, not truth).
//
// Run: bun test lib/execution/floor_fillet_flat_guard.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, readFileSync, cpSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { loadJobGeometry } from "./geometry.ts";
import { toolpathsEnvelope } from "./toolpaths.ts";

const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
function synthDir(): string {
  mkdirSync(join(process.cwd(), ".tmp-floorfillet"), { recursive: true });
  const dir = mkdtempSync(join(process.cwd(), ".tmp-floorfillet", "job-"));
  DIRS.push(dir);
  return dir;
}

function pocketRc(rc: unknown, cutDepth = 5, floorZ = 7): number | null | undefined {
  const dir = synthDir();
  const pts: [number, number][] = [[0, 0], [40, 0], [40, 40], [0, 40], [0, 0]];
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n  0\nLWPOLYLINE\n  8\nPOCKET\n 90\n${pts.length}\n 70\n1\n${body}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_id: "p", z_top: 12, parts: null,
    layers: [{ layer: "POCKET", operation: "pocket", start_depth: 0, cut_depth: cutDepth, floor_z: floorZ, est: { floor_fillet_radius_mm: rc } }],
  }));
  return loadJobGeometry(dir).layers[0]!.floor_fillet_radius_mm;
}

describe("floor_fillet_radius_mm guard (geometry.ts)", () => {
  test("legit fillet radii load verbatim, incl. rc == depth span", () => {
    expect(pocketRc(2)).toBe(2);
    expect(pocketRc(0.3)).toBe(0.3);
    expect(pocketRc(5)).toBe(5);
  });
  test("absent-form values stay null (control)", () => {
    for (const v of [0, -2, "2", null]) expect(pocketRc(v)).toBeNull();
  });
  test("rc past the layer depth span is no fillet, never an impossible solid", () => {
    for (const v of [5.001, 12, 100, 1000, 1e9]) expect(pocketRc(v)).toBeNull();
  });
  test("hostile floor_z widening the span still hits the 1000 cap", () => {
    expect(pocketRc(1500, 2000, -1988)).toBeNull();
    expect(pocketRc(999, 2000, -1988)).toBe(999);
  });
});

type FlatResult = { ok: boolean; toolIds: string[]; moves: number };
function flatRun(flat: unknown, extraTool?: Record<string, unknown>): FlatResult {
  const dir = synthDir();
  cpSync("test/fixtures/vcarve-job/vcarve-job.dxf", join(dir, "vcarve-job.dxf"));
  const job = JSON.parse(readFileSync("test/fixtures/vcarve-job/job.json", "utf8"));
  job.layers[0].est.flat_endmill_dia_mm = flat;
  if (extraTool) job.tool_plan.plans[0].tools.push(extraTool);
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  const env = toolpathsEnvelope(dir) as unknown as {
    ok: boolean;
    stats?: { moves: number };
    toolpaths?: { operations: { operation: string; tool_id: string; moves: unknown[] }[] };
  };
  const ops = (env.toolpaths?.operations ?? []).filter((o) => o.operation === "vcarve");
  return {
    ok: env.ok,
    // All entries, incl. 0-move: a too-wide flat tool still gets
    // its (empty) raster entry pre-fix — selection is the pin.
    toolIds: [...new Set(ops.map((o) => o.tool_id))].sort(),
    moves: env.stats?.moves ?? -1,
  };
}
const endmill = (id: string, dia: number) => ({
  id, kind: "endmill", dia_mm: dia, angle_deg: null, name: id,
  feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
  stepdown_mm: 3, stepover_mm: 3.81, tool_number: 9,
});

describe("flat_endmill_dia_mm guard (toolpaths.ts vcarve dispatch)", () => {
  test("legit flat dia flies the matching endmill (control)", () => {
    const r = flatRun(9.525);
    expect(r.ok).toBe(true);
    expect(r.toolIds).toContain("EM9.53");
  }, 60_000);
  test("absent-form values fall back to the V-bit alone (control)", () => {
    for (const v of [null, "9.525", -5]) {
      const r = flatRun(v);
      expect(r.ok).toBe(true);
      expect(r.toolIds).toEqual(["VB90-12.00"]);
    }
  }, 120_000);
  test("negative/zero dia matching a same-dia plan tool never flies it", () => {
    for (const [dia, id] of [[-5, "EMNEG"], [0, "EMZERO"]] as const) {
      const r = flatRun(dia, endmill(id, dia));
      expect(r.ok).toBe(true);
      expect(r.toolIds).toEqual(["VB90-12.00"]);
    }
  }, 120_000);
  test("dia wider than the V-bit never flies, even matching a plan tool", () => {
    const r = flatRun(20, endmill("EM20", 20));
    expect(r.ok).toBe(true);
    expect(r.toolIds).toEqual(["VB90-12.00"]);
  }, 60_000);
});
