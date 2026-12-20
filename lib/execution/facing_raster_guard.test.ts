// v426facingrasterguard (facingngridceil §4 residual):
// generator facingRaster hangs on stepover<=0 / dia<=0 and
// its runsAt x-loop is unguarded vs hostile outline width
// (0.5 mm sampling over x1-x0). Census on base 19d97c2
// (battery log §0, timeout probes): stepover 0 / 1e-6,
// width 1e5..1e9, height 1e7, Inf coord all hang (>3 s);
// stepover negative/NaN/Inf fly the 2 boundary lines only;
// toolR 0/negative/NaN fly 16-18 lines with runs reaching
// the wall (disc crosses it — invented geometry); envelope
// dia -6.35 flies a contour expanded to -3.175..43.175 on a
// 40x40 outline; dia 0 + stepover 0 hangs buildFacing
// (stepover fallback dia*0.4 = 0). Legit production (five-
// job fresh plans): dia 6.35-12.7, stepover 2.54-5.08,
// outline <=139x105.5 mm.
//
// Contract (M2): facingRaster refuses hostile inputs with
// [] (estimator facingLineYs guard lockstep — no invented
// lines); buildFacing refuses the job with the named
// facing_raster_refused error before any contour/raster
// flies (bad_stepdown precedent — never guess a tool).
// Caps: outline width/height <= 10000 mm (plausibleBbox
// precedent), grid ratio (y1-y0)/stepover <= 100000
// (facingngridceil estimator cap), sampled points
// (grid+boundary+edge lines) x (width/0.5+1) x
// (1+islands) <= 4,000,000. Legit tiny stepover (0.01 mm
// on 80x40 = 3367 lines) still flies; stepover<=0 with a
// legit dia keeps buildFacing's dia*0.4 fallback.
//
// M1 RED: non-hanging hostile forms below fail on base;
// hanging forms (stepover 0/tiny, huge width/height, Inf
// coord, budget/ratio overflow) are pinned in M2 — on base
// they hang the suite (probe timeouts in battery §0).
//
// Run: bun test lib/execution/facing_raster_guard.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { pocketGeometry, facingRaster, toolpathsEnvelope } from "./toolpaths.ts";
import type { Loop, Seg } from "../geometry/index.ts";

type Pt = [number, number];
const loopOf = (pts: Pt[]): Loop => ({
  layer: "FACING",
  closed: true,
  segs: pts.map((p, i): Seg => {
    const q = pts[(i + 1) % pts.length]!;
    return { kind: "line", p1: { x: p[0], y: p[1] }, p2: { x: q[0], y: q[1] } };
  }),
});
const outer = (x0: number, y0: number, x1: number, y1: number) =>
  pocketGeometry([loopOf([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])]).outers[0]!;
const rect = () => outer(0, 0, 80, 40);

describe("facingRaster guard: controls (pass on base)", () => {
  test("legit raster unchanged: 15 lines, inset bounds", () => {
    const lines = facingRaster(rect(), 3.175, 2.54);
    expect(lines.length).toBe(15);
    expect(lines[0]!.y).toBeCloseTo(3.175, 9);
    expect(lines.at(-1)!.y).toBeCloseTo(36.825, 9);
  });

  test("legit tiny stepover still flies (0.1 mm on 80x40)", () => {
    const lines = facingRaster(rect(), 3.175, 0.1);
    expect(lines.length).toBeGreaterThan(300);
    expect(lines[0]!.y).toBeGreaterThanOrEqual(3.17);
    expect(lines.at(-1)!.y).toBeLessThanOrEqual(36.83);
  });

  test("empty outline unchanged ([]), inverted pts same as legit", () => {
    const empty = { loop: { layer: "F", closed: true, segs: [] }, pts: [], islands: [] };
    expect(facingRaster(empty as never, 3.175, 2.54)).toEqual([]);
    expect(facingRaster(outer(80, 40, 0, 0), 3.175, 2.54).length).toBe(15);
  });

  test("NaN coord and infinite toolR already return []", () => {
    expect(facingRaster(outer(0, 0, NaN, 40), 3.175, 2.54)).toEqual([]);
    expect(facingRaster(rect(), Infinity, 2.54)).toEqual([]);
  });
});

describe("facingRaster guard: hostile forms refuse [] (RED on base)", () => {
  test("stepover negative / NaN / Inf: no boundary-only lines", () => {
    for (const so of [-2.54, NaN, Infinity]) {
      expect(facingRaster(rect(), 3.175, so)).toEqual([]);
    }
  });

  test("toolR zero / negative / NaN: no wall-crossing runs", () => {
    for (const r of [0, -3.175, NaN]) {
      expect(facingRaster(rect(), r, 2.54)).toEqual([]);
    }
  });

  test("outline width over 10000 mm refuses", () => {
    expect(facingRaster(outer(0, 0, 10001, 40), 3.175, 2.54)).toEqual([]);
  });
});

// Envelope synthetics (bull_facing_bore_clamp makeJob shape).
const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});
function envelope(tool: Record<string, unknown>, pts: Pt[] = [[0, 0], [40, 0], [40, 40], [0, 40]]) {
  const dir = mkdtempSync(join(process.cwd(), ".facing-guard-synth-"));
  SYNTH_DIRS.push(dir);
  const lw = `  0\nLWPOLYLINE\n  8\nFACING\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  writeFileSync(join(dir, "job.dxf"), `  0\nSECTION\n  2\nENTITIES\n${lw}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 2, z_top: 2, parts: null, material: { thickness: 5 },
    layers: [{ layer: "FACING", operation: "facing", start_depth: 0, cut_depth: 3, floor_z: 2, est: { depth_mm: 3 } }],
    tool_plan: { chosen: "A", plans: [{ id: "A", tools: [tool], layers: [{ operation: "facing", kind: "endmill", layer: "FACING", tool_id: tool.id, allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }));
  return toolpathsEnvelope(dir) as { ok: boolean; error?: string; message?: string; toolpaths?: { operations: { moves: unknown[] }[] } };
}
const tool = (over: Record<string, unknown> = {}) => ({
  id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10,
  spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54, ...over,
});

describe("buildFacing guard: envelope (controls pass, hostile RED)", () => {
  test("legit facing flies; stepover<=0 keeps dia*0.4 fallback identical", () => {
    const legit = envelope(tool());
    expect(legit.ok).toBe(true);
    const moves = legit.toolpaths!.operations[0]!.moves.length;
    expect(moves).toBeGreaterThan(0);
    for (const so of [0, -1]) {
      const fb = envelope(tool({ stepover_mm: so }));
      expect(fb.ok).toBe(true);
      expect(fb.toolpaths!.operations[0]!.moves.length).toBe(moves);
    }
  });

  test("dia negative / zero refuse named, no expanded contour", () => {
    for (const dia of [-6.35, 0]) {
      const out = envelope(tool({ dia_mm: dia }));
      expect(out.ok).toBe(false);
      expect(out.error).toBe("tool_invalid"); // stacked: toolinvalidcode supersedes
    }
  });

  test("outline width over 10000 mm refuses named", () => {
    const out = envelope(tool(), [[0, 0], [10001, 0], [10001, 40], [0, 40]]);
    expect(out.ok).toBe(false);
    expect(out.error).toBe("facing_raster_refused");
  });
});

// M2 pins: forms that hang on base (probe timeouts, §0).
describe("facingRaster guard: hanging forms refuse [] (M2)", () => {
  test("stepover zero / tiny refuse, legit tiny flies", () => {
    expect(facingRaster(rect(), 3.175, 0)).toEqual([]);
    expect(facingRaster(rect(), 3.175, 1e-6)).toEqual([]);
    // Budget form: ratio 40000 passes, sampled 6.4M refuses.
    expect(facingRaster(rect(), 3.175, 0.001)).toEqual([]);
    // Ratio form: narrow outline, h/stepover 400000.
    expect(facingRaster(outer(0, 0, 7, 40), 3.175, 0.0001)).toEqual([]);
    // Legit tiny: 0.01 mm stepover, 3367 lines, still flies.
    expect(facingRaster(rect(), 3.175, 0.01).length).toBe(3367);
  });

  test("hostile outline width/height/Inf coord refuse", () => {
    expect(facingRaster(outer(0, 0, 1e7, 40), 3.175, 2.54)).toEqual([]);
    expect(facingRaster(outer(0, 0, 80, 1e7), 3.175, 2.54)).toEqual([]);
    expect(facingRaster(outer(0, 0, Infinity, 40), 3.175, 2.54)).toEqual([]);
    // Plausible dims, unbounded work: 10000x10000 at so 5.08.
    expect(facingRaster(outer(0, 0, 10000, 10000), 3.175, 5.08)).toEqual([]);
    // Width exactly at the bound still flies.
    expect(facingRaster(outer(0, 0, 10000, 40), 3.175, 2.54).length).toBe(15);
  });

  test("envelope: dia 0 + stepover 0, tiny stepover, huge width refuse named", () => {
    const dia0 = envelope(tool({ dia_mm: 0, stepover_mm: 0 }));
    expect(dia0.ok).toBe(false);
    expect(dia0.error).toBe("tool_invalid"); // stacked: toolinvalidcode supersedes
    const tiny = envelope(tool({ stepover_mm: 1e-6 }));
    expect(tiny.ok).toBe(false);
    expect(tiny.error).toBe("tool_invalid"); // magnitude bound stepover, chunk14
    const wide = envelope(tool(), [[0, 0], [1e7, 0], [1e7, 40], [0, 40]]);
    expect(wide.ok).toBe(false);
    expect(wide.error).toBe("facing_raster_refused");
  });
});
