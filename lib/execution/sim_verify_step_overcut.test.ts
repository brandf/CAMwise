// v427stepovercutverify (full-pass RED adjudication 2026-12-22 §2):
// F13 step-boundary overcut (v426tangentialmarch 04017416) now fires
// on machined — POCKET_D5.00 (floor 9) overcuts into the THROUGH_CUT
// slot, declared in toolpaths.step_overcut {into:[THROUGH_CUT],
// maxMm:6.35} — but sim_verify's intended-floor map F never consumed
// the declaration, so the deliberate overcut of the tab-held slug
// read as gouge: fresh plan+toolpaths+sim --verify on v4 1df2a315
// = sim_mismatch 12247 columns / worst 5 mm (h=9, F=14 stock top,
// inside the slot). The fix mirrors the B24 overcut handling in
// sim_verify: F is lowered to the overcutting pocket's floor only
// inside the declared into-layer region and within maxMm of the
// source loop (the disc reach past the shared edge), and only when
// the into layer is genuinely deeper. Everything else stays gouge.
//
// Hostile pins: beyond the into region's far wall / outside the
// into loop (even within maxMm of the source) is NOT excused; an
// undeclared cut (no step_overcut entry) is NOT excused; a
// declaration naming a non-deeper layer does NOT excuse; inside the
// into region but beyond maxMm from the source loop is NOT excused.
// Cross-shift: a declaration round-tripped through JSON (the stored
// job.json form) lowers F identically to the fresh object — the
// verifier reads toolpaths.step_overcut from the job, so a stored
// job verifies the same as a fresh regen.
//
// Run: bun test lib/execution/sim_verify_step_overcut.test.ts
import { describe, test, expect } from "bun:test";
import * as simVerify from "./sim_verify.ts";
import type { Loop } from "../geometry/index.ts";

type LayerInfo = {
  layer: string;
  operation: string | null;
  part: string | null;
  floorMm: number;
  loops: Loop[];
};
type Grid = {
  nx: number; ny: number; pitchMm: number;
  x0: number; y0: number; topMm: number; heights: Float32Array;
};
const applyDeclaredStepOvercut = (simVerify as unknown as {
  applyDeclaredStepOvercut?: (
    grid: Grid, F: Float32Array, decls: unknown,
    source: LayerInfo, layers: LayerInfo[],
  ) => number;
}).applyDeclaredStepOvercut;

const TOP = 14;
function rectLoop(x0: number, y0: number, x1: number, y1: number, layer = "L"): Loop {
  return {
    layer,
    closed: true,
    segs: [
      { kind: "line", p1: { x: x0, y: y0 }, p2: { x: x1, y: y0 } },
      { kind: "line", p1: { x: x1, y: y0 }, p2: { x: x1, y: y1 } },
      { kind: "line", p1: { x: x1, y: y1 }, p2: { x: x0, y: y1 } },
      { kind: "line", p1: { x: x0, y: y1 }, p2: { x: x0, y: y0 } },
    ],
  };
}

// Source pocket (0,0)-(20,10) floor 9; into slot above the shared
// edge y=10. Grid covers x[-10,30] y[-10,30] at 0.5 mm pitch.
function fixture(into: LayerInfo): { grid: Grid; F: Float32Array; source: LayerInfo; layers: LayerInfo[] } {
  const grid: Grid = {
    nx: 80, ny: 80, pitchMm: 0.5, x0: -10, y0: -10, topMm: TOP,
    heights: new Float32Array(80 * 80).fill(TOP),
  };
  const F = new Float32Array(80 * 80).fill(TOP);
  const source: LayerInfo = {
    layer: "POCKET_D5.00", operation: "pocket", part: null, floorMm: 9,
    loops: [rectLoop(0, 0, 20, 10, "POCKET_D5.00")],
  };
  return { grid, F, source, layers: [source, into] };
}
function slot(floorMm = 0, y1 = 18, operation: string | null = "profile"): LayerInfo {
  return {
    layer: "THROUGH_CUT", operation, part: null, floorMm,
    loops: [rectLoop(0, 10, 20, y1, "THROUGH_CUT")],
  };
}
function fAt(grid: Grid, F: Float32Array, x: number, y: number): number {
  const i = Math.floor((x - grid.x0) / grid.pitchMm);
  const j = Math.floor((y - grid.y0) / grid.pitchMm);
  return F[j * grid.nx + i]!;
}
const DECL = [{ layer: "POCKET_D5.00", pass: "rough", into: ["THROUGH_CUT"], maxMm: 3 }];

describe("sim_verify consumes toolpaths.step_overcut (v427stepovercutverify)", () => {
  test("declared overcut lowers F to the pocket floor inside the into region within maxMm", () => {
    expect(applyDeclaredStepOvercut).toBeDefined();
    const { grid, F, source, layers } = fixture(slot());
    const lowered = applyDeclaredStepOvercut!(grid, F, DECL, source, layers);
    expect(lowered).toBeGreaterThan(0);
    // 2 mm past the shared edge, inside the slot: excused to floor 9.
    expect(fAt(grid, F, 10, 12)).toBe(9);
    // Inside the slot but 4 mm past the edge (> maxMm 3): still stock top.
    expect(fAt(grid, F, 10, 14)).toBe(TOP);
  });

  test("hostile: beyond the far wall / outside the into loop stays gouge even within maxMm", () => {
    // Thin slot (0,10)-(20,12), generous maxMm: points past the far
    // wall y=12 and past the side wall x=20 are within maxMm of the
    // source loop but outside the into region — never excused.
    const { grid, F, source, layers } = fixture(slot(0, 12));
    applyDeclaredStepOvercut?.(grid, F,
      [{ layer: "POCKET_D5.00", pass: "rough", into: ["THROUGH_CUT"], maxMm: 6 }],
      source, layers);
    expect(fAt(grid, F, 10, 11)).toBe(9); // inside slot: excused
    expect(fAt(grid, F, 10, 13)).toBe(TOP); // beyond far wall
    expect(fAt(grid, F, 22, 11)).toBe(TOP); // outside into loop, near corner
  });

  test("hostile: undeclared cut below F (no step_overcut entry) stays gouge", () => {
    const { grid, F, source, layers } = fixture(slot());
    expect(applyDeclaredStepOvercut?.(grid, F, undefined, source, layers) ?? 0).toBe(0);
    expect(applyDeclaredStepOvercut?.(grid, F, [], source, layers) ?? 0).toBe(0);
    expect(fAt(grid, F, 10, 12)).toBe(TOP);
  });

  test("hostile: declaration naming a non-deeper layer does not excuse", () => {
    for (const into of [slot(9, 18, "pocket"), slot(11, 18, "pocket"), slot(0, 18, "drill")]) {
      const { grid, F, source, layers } = fixture(into);
      const lowered = applyDeclaredStepOvercut?.(grid, F, DECL, source, layers) ?? 0;
      expect(lowered, `${into.operation} floor ${into.floorMm}`).toBe(0);
      expect(fAt(grid, F, 10, 12)).toBe(TOP);
    }
  });

  test("cross-shift: stored (JSON round-tripped) declaration verifies same as fresh", () => {
    const a = fixture(slot());
    const b = fixture(slot());
    applyDeclaredStepOvercut?.(a.grid, a.F, DECL, a.source, a.layers);
    const stored = JSON.parse(JSON.stringify(DECL)) as unknown;
    applyDeclaredStepOvercut?.(b.grid, b.F, stored, b.source, b.layers);
    expect([...b.F]).toEqual([...a.F]);
    expect(fAt(b.grid, b.F, 10, 12)).toBe(9);
  });
});
