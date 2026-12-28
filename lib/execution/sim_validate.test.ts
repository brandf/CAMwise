// execution/sim_validate.test.ts — F10: stock validation on the
// V4.20 interval structure (design V3_SIM_VALIDATOR_DESIGN.md,
// interface V4_SIM_SPEC.md §11).
//
// The proof shape: the validator's FIRST V4 run must FAIL on a
// skinned grid (the B1 failure mode — a thin uncut layer under
// the part) and PASS on the clean tree. The synthetic tests below
// cover both directions per check; the end-to-end tests run the
// CPU oracle on the real bench jobs (container, machined,
// real_container_auto, eight_parts) and fault-inject a skin into
// the container grid.
//
// The synthetic overlays are built literally (StockOverlay is a
// plain data structure); the end-to-end overlay comes from
// buildStockOverlay via validateStockJob, so the real geometry
// path is exercised there. No Dawn is needed anywhere here —
// the CPU slice-manager engine is the oracle.

import { describe, test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareSim, type StockSpec } from "./sim.ts";
import {
  CHUNK_COLS,
  createSimGrid, gridColumnInterval, readChunkIntervals, setGridEndpointValue,
  cloneSimGrid,
  type SimGrid,
} from "./sim_grid.ts";
import { runPrepass } from "./sim_prepass.ts";
import { createSliceManager, createCpuSliceEngine, stepSlice } from "./sim_slices.ts";
import type { Loop } from "../geometry/index.ts";
import { loadJobGeometry, type LoadedJobGeometry } from "./geometry.ts";
import {
  buildStockOverlay, validateStock, validateStockJob, scanTabRuns, pointAlongSegs,
  distanceTransformSq, filletLoAt,
  type StockOverlay, type ToolpathEntryIn, type ToolpathMoveIn,
} from "./sim_validate.ts";

// ---------------------------------------------------------------- helpers

const PITCH = 0.1;
const TOP = 12;

function stockSpec(topMm: number): StockSpec {
  return {
    x_min: 0, y_min: 0,
    x_mm: 100, y_mm: 100,
    top_mm: topMm,
    suggested_thickness_mm: null,
  };
}

/** A tier-0 grid whose column heights come from `h(col)`. */
function tier0Grid(nx: number, ny: number, h: (col: number) => number): SimGrid {
  const grid = createSimGrid(stockSpec(TOP), PITCH, nx, ny);
  for (let col = 0; col < nx * ny; col++) setGridEndpointValue(grid, col, 1, h(col));
  return grid;
}

/** Column indices of the rectangle [x0,x1) × [y0,y1) in the
 * 20×20 synthetic grid. */
function rectCols(nx: number, x0: number, y0: number, x1: number, y1: number): number[] {
  const out: number[] = [];
  for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) out.push(j * nx + i);
  return out;
}
/** A rectangular mask [x0,x1) × [y0,y1) in column space. */
function rectMask(nx: number, ny: number, x0: number, y0: number, x1: number, y1: number): Uint8Array {
  const m = new Uint8Array(nx * ny);
  for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) m[j * nx + i] = 1;
  return m;
}

/** A synthetic overlay: one part, a square footprint, an
 * optional pocket void, optional tab zones, and a kerf band
 * (the 1-column ring around the footprint — the synthetic
 * analogue of the profile radius). The grid is 20×20; the part
 * is the 10×10 square [5,15) × [5,15) unless `part` says
 * otherwise, and the kerf ring is `kerf` columns wide (default
 * 1). */
function syntheticOverlay(opts: {
  heightMm?: number;
  pocket?: { x0: number; y0: number; x1: number; y1: number; floorMm: number; island?: { x0: number; y0: number; x1: number; y1: number } };
  tabs?: { cols: number[]; thicknessMm: number }[];
  facing?: boolean;
  part?: { x0: number; y0: number; x1: number; y1: number };
  kerf?: number;
} = {}): StockOverlay {
  const nx = 20, ny = 20;
  const H = opts.heightMm ?? 10;
  const part = opts.part ?? { x0: 5, y0: 5, x1: 15, y1: 15 };
  const kerfW = opts.kerf ?? 1;
  const partAt = new Uint8Array(nx * ny);
  for (let c = 0; c < partAt.length; c++) {
    const i = c % nx, j = (c / nx) | 0;
    if (i >= part.x0 && i < part.x1 && j >= part.y0 && j < part.y1) partAt[c] = 1;
  }
  const kerfAt = new Uint8Array(nx * ny);
  const kerfCoreAt = new Uint8Array(nx * ny);
  const kerfPartAt = new Uint8Array(nx * ny);
  for (let c = 0; c < kerfAt.length; c++) {
    const i = c % nx, j = (c / nx) | 0;
    const inRing = i >= part.x0 - kerfW && i < part.x1 + kerfW && j >= part.y0 - kerfW && j < part.y1 + kerfW && !partAt[c];
    if (inRing) { kerfAt[c] = 1; kerfCoreAt[c] = 1; kerfPartAt[c] = 1; }
  }
  const tabAt = new Uint8Array(nx * ny);
  const tabLoAt = new Int16Array(nx * ny).fill(32767);
  const tabHiAt = new Int16Array(nx * ny).fill(-32768);
  const zoneIdAt = new Uint16Array(nx * ny);
  const tabs = (opts.tabs ?? []).map((t, k) => {
    for (const c of t.cols) {
      tabAt[c] = 1; zoneIdAt[c] = k + 1;
      tabLoAt[c] = Math.min(tabLoAt[c]!, 0);
      tabHiAt[c] = Math.max(tabHiAt[c]!, Math.ceil(t.thicknessMm * 100));
    }
    return {
      part: 0, loop: k, sMm: 0,
      thicknessMm: t.thicknessMm,
      cxMm: 0, cyMm: 0, cols: t.cols,
    };
  });
  const voids = opts.pocket
    ? [{
        part: 0,
        mask: (() => {
          // Even-odd over the pocket's loops: an island (a rib
          // inside the pocket) stays solid. The mask is the
          // pocket rect minus the island rect.
          const m = rectMask(nx, ny, opts.pocket.x0, opts.pocket.y0, opts.pocket.x1, opts.pocket.y1);
          const isl = opts.pocket.island;
          if (isl) {
            for (let j = isl.y0; j < isl.y1; j++) {
              for (let i = isl.x0; i < isl.x1; i++) m[j * nx + i] = 0;
            }
          }
          return m;
        })(),
        loMm: opts.pocket.floorMm, hiMm: H,
        layer: "pocket", skipped: false,
      }]
    : [];
  return {
    nx, ny, pitchMm: PITCH, x0: 0, y0: 0, topMm: TOP,
    partAt, edgeAt: new Uint8Array(nx * ny),
    parts: [{ name: "P01", heightMm: H, facing: opts.facing ?? false }],
    voids, kerfAt, kerfCoreAt, kerfPartAt, kerfMm: 2 * PITCH,
    // No through-cut holes in these synthetic overlays — the
    // window-hole tests below build theirs via buildStockOverlay.
    holeAt: new Uint8Array(nx * ny),
    holePartAt: new Uint8Array(nx * ny),
    holeSkippedAt: new Uint8Array(nx * ny),
    tabAt, tabLoAt, tabHiAt, zoneIdAt, tabs,
    // V4.15: no finish surface in these synthetic overlays —
    // the flat height governs everywhere.
    topHeights: new Float32Array(nx * ny).fill(Infinity),
  };
}

/** Column index of (i, j) in the 20×20 synthetic grid. */
const col = (i: number, j: number) => j * 20 + i;

/** Chunk-local column index of a global column in the single
 * chunk of the 20×20 synthetic grid (planes are indexed by
 * local column, not global). */
const localCol = (c: number) => (((c / 20) | 0) * CHUNK_COLS) + (c % 20);

// ---------------------------------------------------------------- §11 round-trip

describe("readChunkIntervals (§11 round-trip)", () => {
  test("tier 0: the interface returns the oracle's intervals, bit-exact", () => {
    const grid = tier0Grid(20, 20, (c) => (c % 7 === 0 ? 0 : 10));
    const iv = readChunkIntervals(grid, 0, 0);
    expect(iv.tier).toBe(0);
    for (let c = 0; c < 400; c++) {
      const [lo, hi] = gridColumnInterval(grid, c, 0);
      expect([0, iv.planes[0]![localCol(c)]]).toEqual([lo, hi]);
    }
  });

  test("tier 2: two live intervals per column read back exactly", () => {
    const grid = createSimGrid(stockSpec(TOP), PITCH, 20, 20);
    grid.tiers[0] = 2;
    // A T-slot column: [0,4] and [6,10]; the rest stay solid.
    for (let c = 0; c < 400; c++) {
      if (c === col(7, 7)) {
        setGridEndpointValue(grid, c, 0, 0);
        setGridEndpointValue(grid, c, 1, 4);
        setGridEndpointValue(grid, c, 2, 6);
        setGridEndpointValue(grid, c, 3, 10);
      } else {
        setGridEndpointValue(grid, c, 0, 0);
        setGridEndpointValue(grid, c, 1, TOP);
      }
    }
    const iv = readChunkIntervals(grid, 0, 0);
    expect(iv.tier).toBe(2);
    expect(iv.depth).toBe(2);
    const [lo0, hi0] = gridColumnInterval(grid, col(7, 7), 0);
    const [lo1, hi1] = gridColumnInterval(grid, col(7, 7), 1);
    expect([lo0, hi0]).toEqual([0, 4]);
    expect([lo1, hi1]).toEqual([6, 10]);
    expect(iv.planes[0]![localCol(col(7, 7))]).toBe(0);
    expect(iv.planes[1]![localCol(col(7, 7))]).toBe(4);
    expect(iv.planes[2]![localCol(col(7, 7))]).toBe(6);
    expect(iv.planes[3]![localCol(col(7, 7))]).toBe(10);
    // No further planes exist (depth 2 → 4 planes).
    expect(iv.planes[4]).toBeUndefined();
  });
});

// ---------------------------------------------------------------- synthetic verdicts

// ---------------------------------------------------------------- floor fillet (V4.17)
//
// A pocket whose floor meets the wall in a fillet keeps the
// fillet material in the intended solid (the void's per-column
// floor, loAt). The distance transform is the input, so it is
// tested first — including the right-edge case the naive
// Felzenszwalb broke on (an Infinity parabola poisoned the
// intersection array with NaN and the walk never reached the
// seeds past it, so the right wall read 400 columns to the
// top/bottom instead of 3 to the wall).

describe("distanceTransformSq (exact EDT)", () => {
  test("rectangle mask: 1 at both edges, 25 at the centre", () => {
    const mask = rectMask(20, 20, 5, 5, 15, 15);
    const d2 = distanceTransformSq(mask, 20, 20, 0, 19, 0, 19);
    const at = (i: number, j: number) => d2[j * 20 + i]!;
    // Left edge column: 1 column to the unmasked column at i=4.
    expect(at(5, 10)).toBe(1);
    // Right edge column: 1 column to i=15 — the NaN regression
    // (before the fix this read 25, the distance to the top
    // and bottom edges, because the walk stopped at the first
    // Infinity parabola).
    expect(at(14, 10)).toBe(1);
    // Centre: 5 columns to the nearest edge.
    expect(at(10, 10)).toBe(25);
    // Near the corner: 2 columns to the unmasked column at
    // i=4 / j=4 (the mask's edge columns are masked themselves).
    expect(at(6, 6)).toBe(4);
    // A single masked column: the seed itself is 1 from the
    // nearest unmasked column, and every unmasked cell is 0 — it
    // is its own nearest unmasked column. (The transform
    // measures distance to the nearest UNMASKED cell, not to the
    // seed: the earlier `toBe(2)` / `toBe(4)` here read
    // seed-to-neighbour distances, which this function never
    // computes — parent fix-up, Dec 5, 2026.)
    const single = new Uint8Array(20 * 20);
    single[10 * 20 + 10] = 1;
    const d2s = distanceTransformSq(single, 20, 20, 0, 19, 0, 19);
    expect(d2s[10 * 20 + 10]!).toBe(1);
    expect(d2s[11 * 20 + 11]!).toBe(0);
    expect(d2s[10 * 20 + 12]!).toBe(0);
  });
});

describe("filletLoAt (floor-fillet void floor)", () => {
  test("rises along the fillet arc within rc, flat beyond it, null for rc <= 0", () => {
    const mask = rectMask(20, 20, 5, 5, 15, 15);
    const loAt = filletLoAt(mask, 20, 20, 0, 19, 0, 19, PITCH, 5, 0.3)!;
    expect(loAt).not.toBeNull();
    // Edge column (d = 0.05 mm after the half-pitch wall
    // correction): 5 + 0.3 - sqrt(0.09 - 0.25^2).
    expect(loAt[col(5, 10)]!).toBeCloseTo(5.1342, 3);
    // Two columns in (d = 0.25 mm): 5 + 0.3 - sqrt(0.09 - 0.05^2).
    expect(loAt[col(7, 10)]!).toBeCloseTo(5.0042, 3);
    // Centre (d = 0.45 mm > rc): the flat floor.
    expect(loAt[col(10, 10)]!).toBe(5);
    // Outside the mask: the flat floor (unused, but defined).
    expect(loAt[col(0, 0)]!).toBe(5);
    expect(filletLoAt(mask, 20, 20, 0, 19, 0, 19, PITCH, 5, 0)).toBeNull();
    expect(filletLoAt(mask, 20, 20, 0, 19, 0, 19, PITCH, 5, -1)).toBeNull();
  });

  test("validateStock: a filleted pocket passes when the sim is the fillet, fails sharp", () => {
    // Pocket [7,13) x [7,13), floor 5, fillet rc 1.0 mm — the
    // whole pocket is inside the fillet (no flat floor), so
    // the sharp-solid control reads the fillet as extra.
    const pocket = { x0: 7, y0: 7, x1: 13, y1: 13, floorMm: 5 };
    const mask = rectMask(20, 20, pocket.x0, pocket.y0, pocket.x1, pocket.y1);
    const loAt = filletLoAt(mask, 20, 20, 0, 19, 0, 19, PITCH, pocket.floorMm, 1.0)!;
    const filleted = syntheticOverlay({ pocket });
    filleted.voids[0]!.loAt = loAt;
    const grid = tier0Grid(20, 20, (c) => {
      if (filleted.partAt[c]) {
        // The sim is the fillet surface over the pocket, the
        // part top elsewhere.
        return filleted.voids[0]!.mask[c] ? loAt[c]! : 10;
      }
      if (filleted.kerfAt[c]) return 0;
      return TOP;
    });
    const v = validateStock(grid, filleted);
    expect(v.verdict).toBe("pass");
    expect(v.parts[0]!.released).toBe(true);
    expect(v.parts[0]!.extra_volume_mm3).toBe(0);
    expect(v.parts[0]!.oopsie_volume_mm3).toBe(0);
    // Control: the same sim against the sharp void (no loAt)
    // reads the fillet as extra stock above the flat floor.
    const sharp = syntheticOverlay({ pocket });
    const vSharp = validateStock(grid, sharp);
    expect(vSharp.verdict).toBe("fail");
    expect(vSharp.parts[0]!.error).toBe("stock_extra");
    expect(vSharp.parts[0]!.extra_volume_mm3).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------- tab spans
// from the moves

describe("scanTabRuns (tab spans from the moves)", () => {
  test("finds the lifted run, excludes the lead-in ramp, trims one radius per end", () => {
    // A tabbed pass on a circle of radius 56.35 (the container's
    // offset contour), entry at −5°, one tab centred at −50° —
    // the same move shape the real job emits.
    const R = 56.35, r = 6.35, zBot = 0, thick = 1;
    const pt = (deg: number): { x: number; y: number } => {
      const a = (deg * Math.PI) / 180;
      return { x: R * Math.cos(a), y: R * Math.sin(a) };
    };
    const arc = (fromDeg: number, toDeg: number, z: number): ToolpathMoveIn => {
      const s = pt(fromDeg), e = pt(toDeg);
      return { t: "arc", x: e.x, y: e.y, z, cw: true, i: -s.x, j: -s.y };
    };
    const moves: ToolpathMoveIn[] = [
      { t: "rapid", ...pt(-5), z: 17 },
      { t: "feed", ...pt(-5), z: 3 },
      arc(-5, 0, 1.028), // lead-in ramp (before any zBot move)
      arc(0, -5, 1), // ramp end at tab height — excluded by ordering
      { t: "feed", ...pt(-5), z: 0 },
      arc(-5, -41, 0), // cutting
      { t: "feed", ...pt(-41), z: 1 },
      arc(-41, -59, 1), // the tab span (extended: 18° = 17.7 mm)
      { t: "feed", ...pt(-59), z: 0 },
      arc(-59, -131, 0), // cutting
      { t: "rapid", ...pt(-131), z: 17 },
    ];
    const runs = scanTabRuns(moves, zBot, thick, r);
    expect(runs.length).toBe(1);
    const run = runs[0]!;
    expect(run.segs.length).toBe(1);
    const seg = run.segs[0]!;
    expect(seg.kind).toBe("arc");
    // The run is the FULL lifted span (extended: 18° = 17.7 mm);
    // the nominal span is the run trimmed by one radius per end.
    expect(seg.len).toBeCloseTo(17.7, 1);
    expect(seg.a0).toBeCloseTo((-41 * Math.PI) / 180, 2);
    expect(seg.a1).toBeCloseTo((-59 * Math.PI) / 180, 2);
    expect(run.nominalStart).toBeCloseTo(6.35, 2);
    // The nominal span is the extended span minus one radius per
    // end: 17.7 − 12.7 = 5.0 mm, centred on −50°.
    expect(run.nominalLen).toBeCloseTo(5, 2);
    const mid = pointAlongSegs(run.segs, run.nominalStart + run.nominalLen / 2);
    expect(Math.atan2(mid.y, mid.x)).toBeCloseTo((-50 * Math.PI) / 180, 2);
    // The contour position: the full-circle ramp (354.06) + the
    // 36° cut (35.41) is the run's start; the nominal span starts
    // one radius (6.35) later.
    expect(run.contourStart).toBeCloseTo(354.06 + 35.41, 1);
  });
});

/** A synthetic overlay with a WIDE tab zone (a real core): the
 * part is the 4×4 square [8,12) × [8,12), the kerf ring is 5
 * columns wide, and the tab zone is the 12×5 strip in the top
 * kerf band (i ∈ [4,16), j ∈ [3,8)) — core 10×3 = 30 columns.
 * The 1-column kerf ring of syntheticOverlay has no core (a
 * 1-row zone falls back to all its columns), so a
 * width-spanning sever — a 1-column slot along the span covering
 * 10/30 core columns — cannot be built on it. Returns the
 * overlay and the zone's columns. */
function wideTabOverlay(): { overlay: StockOverlay; tabCols: number[] } {
  const tabCols = rectCols(20, 4, 3, 16, 8);
  const overlay = syntheticOverlay({
    part: { x0: 8, y0: 8, x1: 12, y1: 12 },
    kerf: 5,
    tabs: [{ cols: tabCols, thicknessMm: 1 }],
  });
  return { overlay, tabCols };
}

/** A tier-0 grid for a wide-tab overlay: the part at its top
 * (10), the tab zone at the tab thickness (1), the cut columns
 * at 0, the rest of the kerf cut through (0), the sheet at the
 * stock top. */
function wideTabGrid(overlay: StockOverlay, tabCols: number[], cutCols: number[]): SimGrid {
  const cut = new Set(cutCols);
  const tab = new Set(tabCols);
  return tier0Grid(20, 20, (c) => {
    if (overlay.partAt[c]) return 10;
    if (cut.has(c)) return 0;
    if (tab.has(c)) return 1;
    if (overlay.kerfAt[c]) return 0;
    return TOP;
  });
}

describe("validateStock (synthetic)", () => {
  test("skin under the part: FAIL stock_not_released, attachment > 0", () => {
    const overlay = syntheticOverlay();
    // Clean everywhere except the kerf ring, which keeps a
    // 2 mm uncut skin — the B1 failure mode.
    const grid = tier0Grid(20, 20, (c) => {
      if (overlay.partAt[c]) return 10;
      if (overlay.kerfAt[c]) return 2;
      return TOP;
    });
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("fail");
    expect(v.ok).toBe(false);
    const p = v.parts[0]!;
    expect(p.verdict).toBe("fail");
    expect(p.error).toBe("stock_not_released");
    expect(p.released).toBe(false);
    expect(p.attachment_area_mm2).toBeGreaterThan(0);
  });

  test("attachment counts the escape component only, not the grazing ring", () => {
    // Chunk R (regen adjudication): kookabus P02's reported
    // attachment was 1402.4 mm², of which 1381.6 was the
    // tangent grazing row along the part's top edge — visited
    // by the release fill (kerf-core, full part height) but
    // not part of the bridge that escapes to the sheet (the
    // hole web, 20.8 mm²). Attachment is the release path's
    // cross-section, so it sums only the visited sheet
    // component containing the escape column. Synthetic
    // analogue: a filled grazing row along the top edge
    // (edgeAt set, so it cannot itself escape) plus a
    // 1-column bridge on the left. Old sum: grazing row
    // 10 cols × 0.1 × 10 = 10 plus bridge 1 = 11. Fixed: 1.
    const overlay = syntheticOverlay({ kerf: 3 });
    for (let j = 14; j <= 16; j++)
      for (let i = 4; i <= 15; i++) overlay.edgeAt[col(i, j)] = 1;
    const grazing = new Set(rectCols(20, 5, 15, 15, 16));
    const bridge = new Set([col(4, 10), col(3, 10), col(2, 10)]);
    const grid = tier0Grid(20, 20, (c) => {
      if (overlay.partAt[c]) return 10;
      if (grazing.has(c) || bridge.has(c)) return 10;
      if (overlay.kerfAt[c]) return 0;
      return TOP;
    });
    const v = validateStock(grid, overlay);
    const p = v.parts[0]!;
    expect(p.released).toBe(false);
    expect(p.error).toBe("stock_not_released");
    expect(p.attachment_area_mm2).toBeCloseTo(1, 6);
  });

  test("clean cut with tabs: PASS, released", () => {
    // Two tab columns in the kerf ring hold 1 mm; the rest of
    // the ring is cut through.
    const tabCols = [col(9, 4), col(10, 4)];
    const overlay = syntheticOverlay({ tabs: [{ cols: tabCols, thicknessMm: 1 }] });
    const grid = tier0Grid(20, 20, (c) => {
      if (overlay.partAt[c]) return 10;
      if (tabCols.includes(c)) return 1;
      if (overlay.kerfAt[c]) return 0;
      return TOP;
    });
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("pass");
    expect(v.parts[0]!.released).toBe(true);
    expect(v.parts[0]!.extra_volume_mm3).toBe(0);
  });

  test("pocket cut too deep: FAIL stock_oopsie with volume and depth", () => {
    const overlay = syntheticOverlay({
      pocket: { x0: 8, y0: 8, x1: 12, y1: 12, floorMm: 5 },
    });
    const grid = tier0Grid(20, 20, (c) => {
      if (overlay.partAt[c]) {
        // The pocket (4×4) is cut 0.5 mm too deep.
        if (c % 20 >= 8 && c % 20 < 12 && ((c / 20) | 0) >= 8 && ((c / 20) | 0) < 12) return 4.5;
        return 10;
      }
      if (overlay.kerfAt[c]) return 0;
      return TOP;
    });
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("fail");
    const p = v.parts[0]!;
    expect(p.error).toBe("stock_oopsie");
    expect(p.oopsie_volume_mm3).toBeCloseTo(16 * 0.5 * PITCH * PITCH, 6);
    expect(p.oopsie_max_depth_mm).toBeCloseTo(0.5, 6);
    expect(p.oopsie_worst_cluster).not.toBeNull();
  });

  test("solid cut clean through: FAIL stock_oopsie with the full depth", () => {
    // Regression: the per-column loop used to `continue` on an
    // empty sim, so a column cut to 0 never counted as oopsie
    // even where the solid demands material. The machined
    // window's profile band (cut to 0) was invisible for exactly
    // this reason; only the tab columns (sim [[0,1]]) showed.
    // A 2×2 block of interior footprint columns, cut to 0.
    const overlay = syntheticOverlay();
    const grid = tier0Grid(20, 20, (c) => {
      const i = c % 20, j = (c / 20) | 0;
      if (overlay.partAt[c]) {
        if (i >= 9 && i < 11 && j >= 9 && j < 11) return 0;
        return 10;
      }
      if (overlay.kerfAt[c]) return 0;
      return TOP;
    });
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("fail");
    const p = v.parts[0]!;
    expect(p.error).toBe("stock_oopsie");
    expect(p.oopsie_volume_mm3).toBeCloseTo(4 * 10 * PITCH * PITCH, 6);
    expect(p.oopsie_max_depth_mm).toBeCloseTo(10, 6);
  });

  test("pocket with an island (rib): the island stays solid, PASS", () => {
    // Regression: buildStockOverlay pushed one void per loop and
    // solidIntervalsAt subtracted each independently (a union),
    // so a rib inside a pocket was voided and its material read
    // as extra — real_container_auto P01 failed stock_extra on
    // 432.7 mm³ of rib. The void is even-odd over the layer's
    // loops, so the island is solid. Pocket [8,12) × [8,12)
    // floor 5, island [9,11) × [9,11): the sim cuts the pocket
    // to 5 and leaves the island at 10.
    const overlay = syntheticOverlay({
      pocket: { x0: 8, y0: 8, x1: 12, y1: 12, floorMm: 5, island: { x0: 9, y0: 9, x1: 11, y1: 11 } },
    });
    const grid = tier0Grid(20, 20, (c) => {
      const i = c % 20, j = (c / 20) | 0;
      if (overlay.partAt[c]) {
        if (i >= 9 && i < 11 && j >= 9 && j < 11) return 10; // island stays
        if (i >= 8 && i < 12 && j >= 8 && j < 12) return 5; // pocket floor
        return 10;
      }
      if (overlay.kerfAt[c]) return 0;
      return TOP;
    });
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("pass");
    const p = v.parts[0]!;
    expect(p.oopsie_volume_mm3).toBe(0);
    expect(p.extra_volume_mm3).toBe(0);
  });

  test("extra above the part: irregular → FAIL, uniform → FAIL (no facing allowance)", () => {
    // V4.14: the facing allowance is gone — facing is emitted
    // by the classifier, so stock standing above the part top
    // is a failure whether it is one column or the whole
    // footprint. (Before V4.14 the uniform case was
    // EXPECTED-EXTRA on the allowance; that excuse masked the
    // missing facing emission.)
    // Irregular: one footprint column stands 1 mm above the
    // part top (allowance is 2 mm) → FAIL stock_extra_above.
    const overlay = syntheticOverlay();
    const irregular = tier0Grid(20, 20, (c) => {
      if (c === col(7, 7)) return 11;
      if (overlay.partAt[c]) return 10;
      if (overlay.kerfAt[c]) return 0;
      return TOP;
    });
    const vi = validateStock(irregular, overlay);
    expect(vi.verdict).toBe("fail");
    expect(vi.parts[0]!.error).toBe("stock_extra_above");

    // Uniform: every footprint column stands at the stock top
    // (2 mm above the 10 mm part, no facing op) → FAIL too,
    // and the allowance is 0.
    const uniform = tier0Grid(20, 20, (c) => {
      if (overlay.partAt[c]) return TOP;
      if (overlay.kerfAt[c]) return 0;
      return TOP;
    });
    const vu = validateStock(uniform, overlay);
    expect(vu.verdict).toBe("fail");
    expect(vu.parts[0]!.error).toBe("stock_extra_above");
    expect(vu.parts[0]!.facing_allowance_mm3).toBe(0);
  });

  test("extra above after a facing op: FAIL stock_extra_above", () => {
    const overlay = syntheticOverlay({ facing: true });
    const grid = tier0Grid(20, 20, (c) => {
      if (overlay.partAt[c]) return TOP;
      if (overlay.kerfAt[c]) return 0;
      return TOP;
    });
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("fail");
    expect(v.parts[0]!.error).toBe("stock_extra_above");
  });

  test("tab cut through: FAIL stock_tab_destroyed", () => {
    const tabCols = [col(9, 4), col(10, 4)];
    const overlay = syntheticOverlay({ tabs: [{ cols: tabCols, thicknessMm: 1 }] });
    const grid = tier0Grid(20, 20, (c) => {
      if (overlay.partAt[c]) return 10;
      if (overlay.kerfAt[c]) return 0; // tabs cut away too
      return TOP;
    });
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("fail");
    expect(v.parts[0]!.error).toBe("stock_tab_destroyed");
    expect(v.parts[0]!.tab_destroyed).not.toBeNull();
  });

  test("tab severed across its full width: FAIL stock_tab_destroyed", () => {
    // The majority-of-core rule's blind spot (V4.14 follow-up):
    // a 1-column slot cut ALONG the tab (parallel to the
    // contour) spanning the tab's full 12-column width severs
    // the bridge part→sheet, but it covers only the middle core
    // row — 10 of the 30 core columns (33%) — so the majority
    // rule passes it. RED on the base (verdict pass); GREEN
    // after M2 (the width-spanning test).
    const { overlay, tabCols } = wideTabOverlay();
    const slot = rectCols(20, 4, 5, 16, 6); // the middle row, full span
    const grid = wideTabGrid(overlay, tabCols, slot);
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("fail");
    const p = v.parts[0]!;
    expect(p.error).toBe("stock_tab_destroyed");
    expect(p.tab_destroyed).not.toBeNull();
    expect(p.note).toMatch(/severed across its full width/);
    expect(p.note).toMatch(/10\/30 core columns below 1 mm/);
  });

  test("tab severed diagonally across its full width: FAIL stock_tab_destroyed", () => {
    // Same sever, cut diagonally: a staircase of
    // below-thickness core columns joining the two span-ends
    // still divides the tab (the chain is 8-connected; it
    // divides the 4-connected standing set). RED on the base;
    // GREEN after M2.
    const { overlay, tabCols } = wideTabOverlay();
    const slot: number[] = [];
    for (let i = 4; i < 16; i++) slot.push(col(i, 4 + Math.floor((i - 4) / 4)));
    const grid = wideTabGrid(overlay, tabCols, slot);
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("fail");
    const p = v.parts[0]!;
    expect(p.error).toBe("stock_tab_destroyed");
    expect(p.tab_destroyed).not.toBeNull();
    expect(p.note).toMatch(/severed across its full width/);
  });

  test("tab narrowed by a radial slot: PASS", () => {
    // A 1-column slot ACROSS the tab (perpendicular to the
    // contour, spanning the radial width) merely narrows it:
    // the tab splits into two side-by-side bridges, each still
    // connecting part to sheet. The width-spanning test must
    // not fire on it — its below-chain joins the two long
    // edges, not the span-ends. Green on the base and after M2
    // (it guards the fix against false positives).
    const { overlay, tabCols } = wideTabOverlay();
    const slot = rectCols(20, 10, 3, 11, 8); // one column, full radial width
    const grid = wideTabGrid(overlay, tabCols, slot);
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("pass");
    expect(v.parts[0]!.tab_destroyed).toBeNull();
  });

  test("tab grazed at the span's end: PASS", () => {
    // The eight_parts P07 case in miniature: a one-column row
    // at the span's end nicked below thickness (3/30 core
    // columns) while the tab still holds. The below-chain sits
    // in one end region only and must not fire the
    // width-spanning test. Green on the base and after M2.
    const { overlay, tabCols } = wideTabOverlay();
    const slot = rectCols(20, 4, 3, 6, 8); // the end columns, full radial width
    const grid = wideTabGrid(overlay, tabCols, slot);
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("pass");
    expect(v.parts[0]!.tab_destroyed).toBeNull();
  });

  test("boundary excuse: a 1-column oopsie ring at a void edge is excused", () => {
    const overlay = syntheticOverlay({
      pocket: { x0: 8, y0: 8, x1: 12, y1: 12, floorMm: 5 },
    });
    // The pocket (4×4) is cut 0.5 mm too deep, but ONLY on its
    // boundary ring — the columns adjacent to the void edge
    // (dexel quantization, the ring buildStockOverlay marks).
    const ring = [
      col(8, 8), col(9, 8), col(10, 8), col(11, 8),
      col(8, 11), col(9, 11), col(10, 11), col(11, 11),
      col(8, 9), col(8, 10), col(11, 9), col(11, 10),
    ];
    const grid = tier0Grid(20, 20, (c) => {
      if (overlay.partAt[c]) {
        // The pocket floor is 5 mm; the ring is cut 0.5 mm too
        // deep, the interior is clean.
        if (ring.includes(c)) return 4.5;
        if (c % 20 >= 8 && c % 20 < 12 && ((c / 20) | 0) >= 8 && ((c / 20) | 0) < 12) return 5;
        return 10;
      }
      if (overlay.kerfAt[c]) return 0;
      return TOP;
    });
    // Without the excuse the ring fails.
    const v0 = validateStock(grid, overlay);
    expect(v0.verdict).toBe("fail");
    expect(v0.parts[0]!.error).toBe("stock_oopsie");
    // With the ring marked as boundary columns it passes.
    for (const c of ring) overlay.edgeAt[c] = 1;
    const v1 = validateStock(grid, overlay);
    expect(v1.verdict).toBe("pass");
  });

  test("tier 2+ T-slot: PASS when both intervals match the solid", () => {
    const grid = createSimGrid(stockSpec(TOP), PITCH, 20, 20);
    grid.tiers[0] = 2;
    // The whole part is a T-slot column pair: solid [0,4] and
    // [6,10] (void [4,6]); the sim matches exactly.
    const overlay = syntheticOverlay({
      pocket: { x0: 5, y0: 5, x1: 15, y1: 15, floorMm: 4 },
    });
    // The pocket void as built is [floor, partTop] = [4,10] —
    // for a T-slot the solid's upper interval must survive, so
    // rebuild the void as the slot band [4,6] instead.
    overlay.voids = [{
      part: 0,
      mask: rectMask(20, 20, 5, 5, 15, 15),
      loMm: 4, hiMm: 6, layer: "tslot", skipped: false,
    }];
    for (let c = 0; c < 400; c++) {
      if (overlay.partAt[c]) {
        setGridEndpointValue(grid, c, 0, 0);
        setGridEndpointValue(grid, c, 1, 4);
        setGridEndpointValue(grid, c, 2, 6);
        setGridEndpointValue(grid, c, 3, 10);
      } else if (overlay.kerfAt[c]) {
        setGridEndpointValue(grid, c, 0, 0);
        setGridEndpointValue(grid, c, 1, 0);
      } else {
        setGridEndpointValue(grid, c, 0, 0);
        setGridEndpointValue(grid, c, 1, TOP);
      }
    }
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("pass");
    expect(v.parts[0]!.released).toBe(true);
  });
});

// ---------------------------------------------------------------- B24 overcut

describe("buildStockOverlay B24 overcut", () => {
  /** A square loop (CCW outer) in mm. */
  function squareLoop(layer: string, x0: number, y0: number, x1: number, y1: number): Loop {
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

  test("a B24-overcut pocket's void covers the overcut band: PASS with the map, FAIL oopsie without", () => {
    // One part (1.0 mm tall), a square pocket [0.8,1.2]² cut to
    // 0.5, overcut 0.5 mm/side by the planner — so the tool
    // deliberately removes the band out to [0.3,1.7]². The sim
    // grid cuts exactly that band. With the overcut map the
    // validator's void covers the band (PASS); without it the
    // band reads as removed solid (FAIL stock_oopsie).
    // Regression: the B24 port taught the F-build the overcut
    // but not this validator, so every fresh B24 job failed
    // `sim --verify` (real_container P01: 176.5 mm³ oopsie).
    const loaded: LoadedJobGeometry = {
      job: {}, job_id: "synthetic", dxf: "synthetic.dxf",
      layers: [
        { layer: "PROFILE", operation: "profile", part: "P01", z_top_mm: 1.0, z_bottom_mm: 0, loops: [squareLoop("PROFILE", 0.2, 0.2, 1.8, 1.8)] },
        { layer: "POCKET", operation: "pocket", part: "P01", z_top_mm: 1.0, z_bottom_mm: 0.5, loops: [squareLoop("POCKET", 0.8, 0.8, 1.2, 1.2)] },
      ],
      bounds: { x_min: 0, x_max: 2, y_min: 0, y_max: 2, z_min: 0, z_max: 1 },
    };
    const entries: ToolpathEntryIn[] = [
      { layer: "PROFILE", operation: "profile", tool_id: "EM1" },
      { layer: "POCKET", operation: "pocket", tool_id: "EM1", z_bottom_mm: 0.5 },
    ];
    const toolRadiusById = new Map([["EM1", 0.5]]);
    const heights = new Map([["P01", 1.0]]);
    const spec = { nx: 20, ny: 20, pitchMm: 0.1, x0: 0, y0: 0, topMm: 1.0 };
    const overcut = new Map([["POCKET", 0.5]]);
    const overlay = buildStockOverlay(loaded, heights, spec, entries, toolRadiusById, overcut);
    const overlayNoMap = buildStockOverlay(loaded, heights, spec, entries, toolRadiusById);
    // The sim cuts the pocket + the overcut band to the floor
    // (0.5) and the kerf through (0); the sheet stays at the top.
    const grid = tier0Grid(20, 20, (c) => {
      if (overlay.partAt[c]) {
        const i = c % 20, j = (c / 20) | 0;
        const x = (i + 0.5) * 0.1, y = (j + 0.5) * 0.1;
        if (x >= 0.3 && x <= 1.7 && y >= 0.3 && y <= 1.7) return 0.5;
        return 1.0;
      }
      if (overlay.kerfAt[c]) return 0;
      return 1.0;
    });
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("pass");
    expect(v.parts[0]!.oopsie_volume_mm3).toBe(0);
    const vNoMap = validateStock(grid, overlayNoMap);
    expect(vNoMap.verdict).toBe("fail");
    expect(vNoMap.parts[0]!.error).toBe("stock_oopsie");
    expect(vNoMap.parts[0]!.oopsie_volume_mm3).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------- B6: footprint at the grid edge
//
// Bartop P02 (corpus B6): `sim --verify` fails Check B with a
// 1-column oopsie (0.154 mm3, max depth 15.39 mm) at sheet
// (1094.13, 310.537) — a column 0.022 mm inside the PROFILE_THRU
// outline at the part's extreme right edge, which coincides with
// the stock/grid right edge (loop x_max = stock x_max). The exact
// toolpath misses it by 0.022 mm; the sim's arc chord dip
// (sagitta <= pitch/4 = 0.025 mm) cuts it. The boundary excuse
// exists for exactly this quantization, but edgeAt is never marked
// there: markMaskEdges only marks changes between adjacent
// columns, and the last column has no outside neighbour to differ
// from. NOT a real undercut — the toolpath is exactly tangent and
// 0.022 mm is sub-tolerance (0.15 mm).

describe("B6: footprint at the grid edge", () => {
  /** A square loop (CCW outer) in mm. */
  function squareLoopB6(layer: string, x0: number, y0: number, x1: number, y1: number): Loop {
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

  /** One part, 1.0 mm tall, whose profile square [0.2,0.2]–[2.0,1.8]
   * touches the grid's right edge exactly (x = 2.0 = 20 cols x 0.1 mm)
   * — the bartop P02 geometry in miniature. */
  function edgeFootprint(): StockOverlay {
    const loaded: LoadedJobGeometry = {
      job: {}, job_id: "synthetic", dxf: "synthetic.dxf",
      layers: [
        { layer: "PROFILE", operation: "profile", part: "P01", z_top_mm: 1.0, z_bottom_mm: 0, loops: [squareLoopB6("PROFILE", 0.2, 0.2, 2.0, 1.8)] },
      ],
      bounds: { x_min: 0, x_max: 2, y_min: 0, y_max: 2, z_min: 0, z_max: 1 },
    };
    const entries: ToolpathEntryIn[] = [
      { layer: "PROFILE", operation: "profile", tool_id: "EM1" },
    ];
    const toolRadiusById = new Map([["EM1", 0.5]]);
    const heights = new Map([["P01", 1.0]]);
    const spec = { nx: 20, ny: 20, pitchMm: 0.1, x0: 0, y0: 0, topMm: 1.0 };
    return buildStockOverlay(loaded, heights, spec, entries, toolRadiusById);
  }

  test("buildStockOverlay marks the footprint ring where it meets the grid edge", () => {
    const overlay = edgeFootprint();
    // The footprint's right edge IS the grid edge (column i=19, the
    // last column); the ring must be marked there even though the
    // column has no outside neighbour for markMaskEdges to differ from.
    for (let j = 2; j <= 17; j++) expect(overlay.edgeAt[col(19, j)]).toBe(1);
    // The interior stays unmarked: the ring is one column wide.
    expect(overlay.edgeAt[col(18, 10)]).toBe(0);
    // And the ring is marked on the left edge too (sanity: the
    // footprint changes against the sheet there).
    expect(overlay.edgeAt[col(2, 10)]).toBe(1);
  });

  test("validateStock: a 1-column chord-dip graze at the grid-edge footprint passes", () => {
    const overlay = edgeFootprint();
    // The sim cuts the kerf through (0) and grazes ONE edge column
    // 0.5 mm too deep — the chord-dip cut, in miniature. The sheet
    // stays at the top.
    const grid = tier0Grid(20, 20, (c) => {
      if (overlay.partAt[c]) {
        if (c === col(19, 10)) return 0.5;
        return 1.0;
      }
      if (overlay.kerfAt[c]) return 0;
      return 1.0;
    });
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("pass");
    expect(v.parts[0]!.oopsie_volume_mm3).toBe(0);
    expect(v.parts[0]!.released).toBe(true);
  });
});

// ---------------------------------------------------------------- window hole (F10 follow-up)
//
// A through-cut window is a hole in the part: the overlay removes
// it from the solid, and it is not kerf (the kerf band is built
// from the OUTER profiles only). So uncut stock inside the hole
// was invisible to every check — not solid (not oopsie), not
// footprint/kerf (not extra), not kerf-core (the flood fill
// cannot enter it). The machined window's 1.65 mm web (the 8 mm
// window is wider than the 6.35 mm tool; the outline-centred pass
// left sim [0,15] at the window centre — F10 diag 7, Nov 29 2026)
// was the filed case; on the current tree the inward-offset pass
// clears the web and what remains is the corner wedges the round
// disc cannot reach, but the validator gap is the same: hole
// stock is unflagged either way. These tests pin the gap through
// buildStockOverlay (the real hole path — a profile mask that is
// a strict subset of another profile mask of the same part).

describe("buildStockOverlay window hole", () => {
  /** A square loop (CCW outer) in mm. */
  function squareLoop(layer: string, x0: number, y0: number, x1: number, y1: number): Loop {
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

  /** One part (1.0 mm tall), an outer profile [0.2,1.8]² with a
   * through-cut window [0.6,1.4]² (8×8 columns at pitch 0.1) —
   * the machined window at synthetic scale. The tool radius is
   * 0.1 mm on purpose: the kerf band (0.2 mm diameter) must stay
   * clear of the window (0.4 mm from the outer outline), as the
   * real machined window sits far outside the kerf band — with
   * the B24 test's 0.5 mm radius the band swallows the whole
   * 2 mm part and the window reads as kerf, which the filed
   * defect is not. */
  function windowJob(skippedWindow: boolean): { loaded: LoadedJobGeometry; entries: ToolpathEntryIn[] } {
    const loaded: LoadedJobGeometry = {
      job: {}, job_id: "synthetic", dxf: "synthetic.dxf",
      layers: [
        { layer: "PROFILE", operation: "profile", part: "P01", z_top_mm: 1.0, z_bottom_mm: 0, loops: [squareLoop("PROFILE", 0.2, 0.2, 1.8, 1.8)] },
        { layer: "THROUGH_CUT", operation: "profile", part: "P01", z_top_mm: 1.0, z_bottom_mm: 0, loops: [squareLoop("THROUGH_CUT", 0.6, 0.6, 1.4, 1.4)] },
      ],
      bounds: { x_min: 0, x_max: 2, y_min: 0, y_max: 2, z_min: 0, z_max: 1 },
    };
    const entries: ToolpathEntryIn[] = [
      { layer: "PROFILE", operation: "profile", tool_id: "EM1" },
      {
        layer: "THROUGH_CUT", operation: "profile", tool_id: "EM1",
        ...(skippedWindow
          ? { skipped: [{ loop: 0, reason: "tool_too_large", detail: "hole narrower than the tool" }] }
          : {}),
      },
    ];
    return { loaded, entries };
  }

  /** The sim for the window job: the footprint stands at the
   * part top, the kerf is cut through, the sheet stands at the
   * top, and the window interior is cut to 0 except for
   * `webAt(col)` columns left at full height (the uncut web). */
  function windowGrid(overlay: StockOverlay, webAt: (i: number, j: number) => boolean): SimGrid {
    return tier0Grid(20, 20, (c) => {
      if (overlay.partAt[c]) return 1.0;
      if (overlay.kerfAt[c]) return 0;
      const i = c % 20, j = (c / 20) | 0;
      if (webAt(i, j)) return 1.0;
      // The window interior, cut clean — and the sheet, standing.
      if (i >= 6 && i < 14 && j >= 6 && j < 14) return 0;
      return 1.0;
    });
  }

  test("an uncut web in the window is flagged stock_extra", () => {
    // The filed web at synthetic scale: a 2-column strip down
    // the window's middle (cols i=9,10, the full window height)
    // left at the part top. The 2-column boundary excuse clears
    // the strip's end rows (j=6,7,12,13 — within two columns of
    // the hole edge), so 2×4 = 8 columns survive: 8 × 1.0 mm ×
    // 0.01 mm² = 0.08 mm³ of extra. RED on the base (the web is
    // invisible: verdict pass, extra 0); GREEN after M2.
    const { loaded, entries } = windowJob(false);
    const heights = new Map([["P01", 1.0]]);
    const toolRadiusById = new Map([["EM1", 0.1]]);
    const spec = { nx: 20, ny: 20, pitchMm: 0.1, x0: 0, y0: 0, topMm: 1.0 };
    const overlay = buildStockOverlay(loaded, heights, spec, entries, toolRadiusById);
    const grid = windowGrid(overlay, (i, j) => i >= 9 && i < 11 && j >= 6 && j < 14);
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("fail");
    const p = v.parts[0]!;
    expect(p.verdict).toBe("fail");
    expect(p.error).toBe("stock_extra");
    expect(p.extra_volume_mm3).toBeCloseTo(0.08, 6);
    expect(p.extra_kerf_void_mm3).toBeCloseTo(0.08, 6);
    expect(p.oopsie_volume_mm3).toBe(0);
    expect(p.released).toBe(true);
  });

  test("a cleanly cut window passes (control)", () => {
    // The same overlay with the window cut to 0 everywhere must
    // stay PASS — the fix must not false-fire on a clean hole.
    const { loaded, entries } = windowJob(false);
    const heights = new Map([["P01", 1.0]]);
    const toolRadiusById = new Map([["EM1", 0.1]]);
    const spec = { nx: 20, ny: 20, pitchMm: 0.1, x0: 0, y0: 0, topMm: 1.0 };
    const overlay = buildStockOverlay(loaded, heights, spec, entries, toolRadiusById);
    const grid = windowGrid(overlay, () => false);
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("pass");
    expect(v.parts[0]!.extra_volume_mm3).toBe(0);
    expect(v.parts[0]!.released).toBe(true);
  });

  test("a skipped window (tool too large) is expected-extra, not fail", () => {
    // Design calibration (2): a loop the toolpath deliberately
    // skipped (recorded in toolpaths.skipped) still voids the
    // solid, but the extra it leaves is EXPECTED-EXTRA (citing
    // the skip), not FAIL — the deviation is recorded, not
    // silent. The whole window is uncut (the tool cannot fit);
    // the surviving interior after the boundary excuse is 4×4
    // = 16 columns: 16 × 1.0 mm × 0.01 mm² = 0.16 mm³, all of
    // it skipped volume. RED on the base (verdict pass — the
    // hole is invisible either way); GREEN after M2.
    const { loaded, entries } = windowJob(true);
    const heights = new Map([["P01", 1.0]]);
    const toolRadiusById = new Map([["EM1", 0.1]]);
    const spec = { nx: 20, ny: 20, pitchMm: 0.1, x0: 0, y0: 0, topMm: 1.0 };
    const overlay = buildStockOverlay(loaded, heights, spec, entries, toolRadiusById);
    const grid = windowGrid(overlay, (i, j) => i >= 6 && i < 14 && j >= 6 && j < 14);
    const v = validateStock(grid, overlay);
    expect(v.verdict).toBe("expected_extra");
    const p = v.parts[0]!;
    expect(p.verdict).toBe("expected_extra");
    expect(p.error).toBeNull();
    expect(p.extra_volume_mm3).toBeCloseTo(0.16, 6);
    expect(p.extra_kerf_void_mm3).toBeCloseTo(0, 6);
    expect(p.oopsie_volume_mm3).toBe(0);
    expect(p.released).toBe(true);
  });
});

// ---------------------------------------------------------------- end-to-end (CPU oracle)

const JOBS_DIR = "docs-v4/bench/runs/jobs";

interface CpuSim {
  jobDir: string;
  prep: ReturnType<typeof prepareSim>;
  grid: SimGrid;
  loaded: ReturnType<typeof loadJobGeometry>;
}

/** Run the CPU oracle (slice manager, CPU engine) to the final
 * interval grid — the same path sim_equiv.test.ts uses.
 * The geometry bounds are passed to prepareSim (as production
 * does — sim_verify.ts, sim_gpu_v2.ts): without them the grid
 * origin defaults to (0,0), which silently cuts off any job
 * with negative coordinates — machined is centred at the origin
 * (x −60..60) and read oopsie 0 / stock_extra on the (0,0)
 * grid instead of the true stock_oopsie 2845.3 mm³. */
function runCpuSim(jobDir: string): CpuSim {
  const loaded = loadJobGeometry(jobDir);
  const job = loaded.job as Record<string, unknown>;
  const prep = prepareSim(job, loaded.bounds);
  const pp = runPrepass(prep);
  const man = createSliceManager(prep, pp, createCpuSliceEngine(), { retainDeltaLog: false });
  while (stepSlice(man) !== null) {}
  return { jobDir, prep, grid: man.grid, loaded };
}

describe("validateStockJob (real jobs, CPU oracle)", () => {
  // Fixture provenance (chunk Q adjudication, measured
  // 2026-12-20 at 9e66d518): the bench job fixtures in the tree
  // are the canonical Nov-27 generation (cli 2.0.0, no FACING
  // layers — sim_prepass_pin.test.ts records the same
  // adjudication for the segment pins; the replan harness pins
  // the stored-vs-current drift on these layers). The four
  // tests below previously asserted values measured 2026-12-02
  // on a V4.14 facing-era regeneration that never became the
  // bench fixture, so they failed on the fixture in the tree:
  // container P02 stock_extra_above 9945.28 (facing missing),
  // machined stock_oopsie (not stock_extra), real_container
  // P02 fail, eight_parts P03 stock_extra_above (not oopsie).
  // The validator is correct on every one — it catches exactly
  // the pre-facing / pre-through-cut-offset defects the Nov-27
  // toolpaths carry, at the originally measured magnitudes
  // (machined oopsie 2845.3, eight P01 attachment 168.0, P07
  // extra 27.0 — all three exact vs the 2026-11-29/12-02
  // records). The pins below are the measured Nov-27-fixture
  // values; the fresh-plan eight_parts tests further down (and
  // the five-job regen) cover the current planner, whose
  // facing clears the above-top extra on container/real and
  // whose through-cut offset removes the machined oopsie.
  // Regenerating the bench fixtures wholesale was rejected:
  // it would move the replan/multipart/stages/prepass pins
  // that deliberately describe the Nov-27 generation, and the
  // regen validation still fails on inherent kerf residue
  // (eight_parts) and bench-inventory corner wedges
  // (machined 857.3), so it would not make these tests pass
  // as written either.
  test("container: FAIL stock_extra_above on P02 — Nov-27 fixture has no facing op", () => {
    // Stock 12.00, P02 top 10.00: the uncut 2 mm above P02 is
    // 9945.28 mm³ with no facing op in the stored toolpaths.
    // P01 (top = stock top) passes clean.
    const { jobDir, prep, grid, loaded } = runCpuSim(`${JOBS_DIR}/container`);
    const v = validateStockJob(jobDir, prep, grid, loaded);
    expect(v).not.toBeNull();
    expect(v!.verdict).toBe("fail");
    const p01 = v!.parts.find((p) => p.part === "P01_P01")!;
    expect(p01.verdict).toBe("pass");
    expect(p01.extra_volume_mm3).toBeCloseTo(0, 6);
    const p02 = v!.parts.find((p) => p.part === "P02_P02")!;
    expect(p02.verdict).toBe("fail");
    expect(p02.error).toBe("stock_extra_above");
    expect(p02.extra_volume_mm3).toBeCloseTo(9945.28, 0);
    expect(p02.extra_max_thickness_mm).toBeCloseTo(2, 6);
    expect(p02.oopsie_volume_mm3).toBeCloseTo(0, 6);
    expect(p02.facing_allowance_mm3).toBe(0);
    expect(p02.released).toBe(true);
    console.log(`container validation: ${v!.verdict} — ` + v!.parts.map((p) => `${p.part}: ${p.verdict} ${p.error ?? ""}`).join(", "));
  }, 600_000);

  test("machined: FAIL stock_oopsie — Nov-27 THROUGH_CUT is centred on the window outline", () => {
    // The stored toolpath predates the V4.14 inward offset:
    // the EM6.35 disc straddles the 26×8 window outline and
    // gouges a 3.175 mm band of solid to 0 — oopsie 2845.325
    // mm³, max depth 14.00, exactly the 2026-11-29 pre-fix
    // measurement. Extra 524.04 mm³ in the kerf/voids.
    const { jobDir, prep, grid, loaded } = runCpuSim(`${JOBS_DIR}/machined`);
    const v = validateStockJob(jobDir, prep, grid, loaded);
    expect(v).not.toBeNull();
    expect(v!.verdict).toBe("fail");
    const p = v!.parts[0]!;
    expect(p.verdict).toBe("fail");
    expect(p.error).toBe("stock_oopsie");
    expect(p.oopsie_volume_mm3).toBeCloseTo(2845.325, 0);
    expect(p.oopsie_max_depth_mm).toBeCloseTo(14, 6);
    expect(p.extra_volume_mm3).toBeCloseTo(524.04, 0);
    expect(p.extra_kerf_void_mm3).toBeCloseTo(524.04, 0);
    expect(p.facing_allowance_mm3).toBe(0);
    console.log(`machined validation: ${v!.verdict} — ` + v!.parts.map((p) => `${p.part}: ${p.verdict} ${p.error ?? ""} oopsie ${p.oopsie_volume_mm3.toFixed(1)} mm3`).join(", "));
  }, 600_000);

  test("real_container_auto: FAIL stock_extra_above on P02 — Nov-27 fixture has no facing op", () => {
    // B7 stock top 9.50 (tallest cut part), P02 top 8.00: the
    // uncut 1.5 mm above P02 is 874.89 mm³, no facing op in
    // the stored toolpaths. P01 passes clean. (The current
    // planner's regen passes both parts.)
    const { jobDir, prep, grid, loaded } = runCpuSim(`${JOBS_DIR}/real_container_auto`);
    const v = validateStockJob(jobDir, prep, grid, loaded);
    expect(v).not.toBeNull();
    expect(v!.verdict).toBe("fail");
    const p01 = v!.parts.find((p) => p.part === "P01_P01")!;
    expect(p01.verdict).toBe("pass");
    expect(p01.extra_volume_mm3).toBeCloseTo(0, 6);
    const p02 = v!.parts.find((p) => p.part === "P02_P02")!;
    expect(p02.verdict).toBe("fail");
    expect(p02.error).toBe("stock_extra_above");
    expect(p02.extra_volume_mm3).toBeCloseTo(874.89, 0);
    expect(p02.extra_max_thickness_mm).toBeCloseTo(1.5, 6);
    expect(p02.oopsie_volume_mm3).toBeCloseTo(0, 6);
    expect(p02.facing_allowance_mm3).toBe(0);
    console.log(`real_container_auto validation: ${v!.verdict} — ` + v!.parts.map((p) => `${p.part}: ${p.verdict} ${p.error ?? ""}`).join(", "));
  }, 600_000);

  test("eight_parts: FAIL — Nov-27 fixture: no facing (stock 30, parts 6–15) + centred through-cuts", () => {
    // Every part but P07 carries the uncut stock above its top
    // (extra_above in the tens of thousands of mm³); P04/P06
    // additionally gouge (centred through-cut, oopsie
    // 2550.6 / 3157.5); P01 is not released (attachment
    // 168.0 mm², the pre-facing value); P07's 27.0 mm³ kerf
    // residual is unchanged from every generation. Kerf/void
    // shares that survive facing on the fresh job match the
    // fresh pins (P03 26.52, P08 26.325).
    const { jobDir, prep, grid, loaded } = runCpuSim(`${JOBS_DIR}/eight_parts`);
    const v = validateStockJob(jobDir, prep, grid, loaded);
    expect(v).not.toBeNull();
    expect(v!.verdict).toBe("fail");
    const byPart = new Map(v!.parts.map((p) => [p.part, p]));
    const expectFail = (name: string, error: string) => {
      const p = byPart.get(name)!;
      expect(p).toBeDefined();
      expect(p.verdict).toBe("fail");
      expect(p.error).toBe(error);
    };
    expectFail("P01_P01", "stock_not_released");
    expectFail("P02_P02", "stock_extra_above");
    expectFail("P03_P03", "stock_extra_above");
    expectFail("P04_P04", "stock_oopsie");
    expectFail("P05_P05", "stock_extra_above");
    expectFail("P06_P06", "stock_oopsie");
    expectFail("P07_P07", "stock_extra");
    expectFail("P08_P08", "stock_extra_above");
    expect(byPart.get("P01_P01")!.attachment_area_mm2).toBeCloseTo(168.0, 0);
    expect(byPart.get("P01_P01")!.released).toBe(false);
    expect(byPart.get("P04_P04")!.oopsie_volume_mm3).toBeCloseTo(2550.577, 0);
    expect(byPart.get("P06_P06")!.oopsie_volume_mm3).toBeCloseTo(3157.511, 0);
    expect(byPart.get("P01_P01")!.extra_volume_mm3).toBeCloseTo(31300.5, 0); // v428fullpassh2pins re-pin: 31336.97 -> 31300.505 (v428kookabussidebgouge kerf waste ring above part top is sheet not extra; P01 kerf 49.725 -> 13.260, -36.465 exact, bisect measured simvalidateeight vs kookabussidebgouge trees, other parts identical)
    expect(byPart.get("P02_P02")!.extra_volume_mm3).toBeCloseTo(27055.2, 0);
    expect(byPart.get("P03_P03")!.extra_volume_mm3).toBeCloseTo(55794.92, 0);
    expect(byPart.get("P03_P03")!.extra_kerf_void_mm3).toBeCloseTo(26.52, 0);
    expect(byPart.get("P04_P04")!.extra_volume_mm3).toBeCloseTo(21319.965, 0);
    expect(byPart.get("P05_P05")!.extra_volume_mm3).toBeCloseTo(26417.16, 0);
    expect(byPart.get("P06_P06")!.extra_volume_mm3).toBeCloseTo(48549.903, 0);
    expect(byPart.get("P07_P07")!.extra_volume_mm3).toBeCloseTo(27.0, 0);
    expect(byPart.get("P08_P08")!.extra_volume_mm3).toBeCloseTo(28850.55, 0);
    expect(byPart.get("P08_P08")!.extra_kerf_void_mm3).toBeCloseTo(26.325, 0);
    for (const p of v!.parts) expect(p.facing_allowance_mm3).toBe(0);
    console.log(`eight_parts validation: ${v!.verdict} — ` + v!.parts.map((p) => `${p.part}: ${p.verdict} ${p.error ?? ""}`).join(", "));
  }, 900_000);

// Home-config fixture (preferences/machine/tools/clamps) pinned
// inline — the tests must not read the user's home dir. Shared by
// the two fresh-plan eight_parts tests below (stock-triage M1,
// kerf/voids M1); the values are the home config.
const HOME_PREFS = {
  clamp_margin_mm: 20, inventory_mode: "advisory", material: null,
  min_tool_mm: 3.0, only: null,
  orientation_penalties: {
    flip: 25.0, hole_not_from_top: 0.5, no_plan: 60.0,
    pocket_not_from_top: 5.0, post_cnc_3d: 30.0,
    post_decision_needed: 5.0, post_drill_press: 3.0,
    post_hand_router: 3.0, post_router_table: 2.0,
  },
  orientation_tie_minutes: 0.5, pin_clearance_mm: 3,
  pin_diameter_mm: 6, tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
    max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
    spindle_rpm: 20000,
    standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
    standard_endmills_mm: [1.0, 0.8, 0.5],
    stepdown_mm: 3.0, stepover_pct: 40,
    tabs: { count: 4, enabled: true, length_mm: 5.0, thickness_mm: 1.0 },
    tool_change_seconds: 120,
  },
  two_sided: false, units: "mm",
  vcarve: {
    gadget_mode: "full", material_thickness_from_step: true,
    post_processor: "CHANGE_ME — e.g. GRBL (mm) / Mach3 / ShopBot",
    z_zero: "top",
  },
  web_min_mm: 5,
};
const HOME_MACHINE = {
  bed: { depth_mm: 1222.4, width_mm: 1222.4 }, controller: "masso",
  default_material: null, id: "onefinity-elite-foreman",
  name: "Onefinity Elite (Masso) Foreman",
  t_track: {
    placeholder: false, slot_width_mm: 8.0,
    slots: [
      { at_y_mm: 6.0, axis: "x", from_x_mm: 0.0, placeholder: false, to_x_mm: 1222.4 },
      { at_y_mm: 84.0, axis: "x", from_x_mm: 0.0, placeholder: false, to_x_mm: 1222.4 },
      { at_x_mm: 144.0, axis: "y", from_y_mm: 0.0, placeholder: false, to_y_mm: 1222.4 },
    ],
  },
  version: 1,
};
const HOME_TOOLS = {
  tools: [
    { dia_mm: 6.35, feeds: { feed_mm_s: 30.0, plunge_mm_s: 10.0, spindle_rpm: 20000 }, id: "EM6.35", kind: "endmill", native_label: "1/4in", notes: "1/4 in endmill." },
    { dia_mm: 3.175, id: "EM3.17", kind: "endmill", native_label: "1/8in", notes: "1/8 in endmill." },
    { dia_mm: 9.525, id: "EM9.53", kind: "endmill", native_label: "3/8in", notes: "3/8 in endmill." },
    { dia_mm: 0.5, id: "EM0.50", kind: "endmill", native_label: "0.50 mm", notes: "0.50 mm metric fine endmill." },
    { dia_mm: 2.25, id: "D2.25", kind: "drill", native_label: "2.25 mm", notes: "2.25 mm drill — the real container's magnet holes." },
  ],
  version: 1,
};
const HOME_CLAMPS = {
  clamps: [
    { count: 4, footprint_mm: [20, 12], id: "test-tt-clamp", keep_out_mm: 5, method: "t_track_clamp", notes: "SCRATCH TEST FIXTURE ONLY — not a real clamp measurement.", t_track: true, type: "top_down" },
  ],
  version: 1,
};

  test("eight_parts fresh (stock-triage M1): neighbour profile entries gouge P02/P06/P07 — pocket-corner kerf/voids pinned", () => {
    // V4.14 follow-up (stock-triage): the fresh-job triage of the
    // P03/P07/P08 stock_extra filing, measured 2026-12-07 on the
    // base tree (v4 149872b) with the home config, CPU oracle.
    // The filing's three parts decompose into THREE mechanisms:
    //  - the facing corner wedge (above the part top: P03 32.4,
    //    P07 19.5, P08 19.5 mm³) — the facing-wedge slice's fix,
    //    NOT this slice; this test does not assert it.
    //  - the pocket-corner wedge (kerf/voids: P03 26.5, P08 26.5
    //    mm³) — a round tool cannot clear a sharp 90° internal
    //    corner: the mitered ring-0 corner leaves r²−πr²/4 ≈ 2.16
    //    mm² per corner (EM6.35), 4 corners × 4 mm deep = 34.6
    //    mm³ geometric, 26.5 mm³ measured after the validator's
    //    2-column boundary excuse. The counted share is
    //    pitch-dependent (v426wedgepin adjudication, kerfextra
    //    §4.2): this test's slice-manager grid is the prepass
    //    grid at pitch 0.05, so the 2-column nearEdge ring is
    //    0.1 mm wide and 26.52 counts; simulateAllIntervals on
    //    the stock grid at pitch 0.1 has a 0.2 mm ring and
    //    counts 21.2 of the same raw wedge (37.44 rasterized).
    //    Same job, same validator — the pins are the
    //    production-path (prepass-pitch) values and stand.
    //    The generator cannot fix it
    //    without gouging the pocket walls (a round-join arc dips
    //    inside toolR of the adjacent wall — the offsetter's
    //    gouge guard keeps the miter), so it is PINNED here as a
    //    known residual, not asserted to 0.
    //  - the neighbour-entry gouge (oopsie: P02 20.5, P06 3.4,
    //    P07 7.7 mm³) — each part's profile level-0 lead-in ramp
    //    lands 12.7 mm out along the corner diagonal and the
    //    EM6.35 disc sweeps the neighbour's edge (P01's entry
    //    gouges P02's left edge, P05's gouges P06's top-left,
    //    P06's gouges P07's left edge). THIS slice's fix: the
    //    entry is capped so the disc clears the other parts.
    //    RED on the base (oopsies present); GREEN after M2.
    // The job is re-planned fresh inside the test (the checked-in
    // bench fixture is stale Nov-27, no facing layers) with the
    // home config pinned inline below — the test must not read
    // the user's home dir. The plan + toolpaths run through the
    // CLI (the production path); the sim + validation run
    // in-process via runCpuSim, as the other e2e tests do.
    const home = mkdtempSync(join(tmpdir(), "v424stock-triage-home-"));
    const work = mkdtempSync(join(tmpdir(), "v424stock-triage-work-"));
    writeFileSync(join(home, "preferences.json"), JSON.stringify(HOME_PREFS));
    writeFileSync(join(home, "machine.json"), JSON.stringify(HOME_MACHINE));
    writeFileSync(join(home, "tools.json"), JSON.stringify(HOME_TOOLS));
    writeFileSync(join(home, "clamps.json"), JSON.stringify(HOME_CLAMPS));
    const env = { ...process.env, MLDXF_HOME: home };
    const repo = join(import.meta.dir, "..", "..");
    const jobDir = join(work, "eight_parts_fresh");
    const runBun = (args: string[]) => {
      const res = Bun.spawnSync(["bun", "camwise.ts", ...args], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
      return { code: res.exitCode ?? 1, out: res.stdout.toString(), err: res.stderr.toString() };
    };
    const plan = runBun(["plan", "test/eight_parts.step", "-o", jobDir, "--auto", "--config", join(home, "preferences.json")]);
    expect(plan.code).toBe(0);
    const tp = runBun(["toolpaths", jobDir]);
    expect(tp.code).toBe(0);
    const { jobDir: jd, prep, grid, loaded } = runCpuSim(jobDir);
    const v = validateStockJob(jd, prep, grid, loaded);
    expect(v).not.toBeNull();
    const byPart = new Map(v!.parts.map((p) => [p.part, p]));
    // Neighbour-entry gouge — 0 after M2 (RED on the base).
    expect(byPart.get("P02_P02")!.oopsie_volume_mm3).toBeCloseTo(0, 6);
    expect(byPart.get("P06_P06")!.oopsie_volume_mm3).toBeCloseTo(0, 6);
    expect(byPart.get("P07_P07")!.oopsie_volume_mm3).toBeCloseTo(0, 6);
    // Pocket-corner wedge — pinned known residual. Shelf-layout
    // value 26.52; v428simvalidateeight re-pin: the default
    // nestdefault nested layout lands P03/P08 off the shelf grid
    // and the counted wedge rasterizes to 26.32 / 26.37 at pitch
    // 0.05 (shelf control restores 26.52 exact — decomposition in
    // sim_validate_eight_pin.test.ts).
    expect(byPart.get("P03_P03")!.extra_kerf_void_mm3).toBeCloseTo(26.3, 0);
    expect(byPart.get("P08_P08")!.extra_kerf_void_mm3).toBeCloseTo(26.4, 0);
    expect(byPart.get("P07_P07")!.extra_kerf_void_mm3).toBeCloseTo(0, 6);
    // P05 passes clean on the fresh job. P01 no longer does —
    // windowweb M2 re-pin: the hole rule flags the stock the
    // ring-only through-cut leaves inside P01's r15 window —
    // the separated slug core (disc r<8.65, full 10 mm height,
    // ~94k columns) + the tab bridges (1.0 mm) — 2344.4 mm³
    // after the boundary excuse (2332.4 before v426excuseasym
    // band-bounded the tab excuse; +12.0 is slug stock above
    // the tab band inside tabAt; column dump probe_holes.log:
    // raw 2468.32 mm³ over 142,309 uncut columns). The slug is
    // cut free by the annular pass and held only by the tabs,
    // so it must be knocked out for the hole to be empty — the
    // validator reports what the sim says is in the hole, and a
    // generator hole-clearing pass (or a separated-slug
    // carve-out) is filed in the windowweb battery log §4, not
    // built here. P01 stays released (attach 0.0); the failure
    // is the hole extra alone. v428simvalidateeight re-pin:
    // 2344.4 was the shelf-layout value (2344.417 measured); the
    // default nestdefault nested layout (P01 x 191.77) counts
    // 2343.788 — shelf control restores the old pin exact,
    // adaptive/chip/side-B defaults exonerated (decomposition in
    // sim_validate_eight_pin.test.ts). Slug residual stays red.
    expect(byPart.get("P01_P01")!.verdict).toBe("fail");
    expect(byPart.get("P01_P01")!.error).toBe("stock_extra");
    expect(byPart.get("P01_P01")!.extra_volume_mm3).toBeCloseTo(2343.8, 0);
    expect(byPart.get("P05_P05")!.verdict).toBe("pass");
    console.log(`eight_parts fresh (stock-triage): ` + v!.parts.map((p) => `${p.part}: ${p.verdict} ${p.error ?? ""} oopsie ${p.oopsie_volume_mm3.toFixed(1)} extra ${p.extra_volume_mm3.toFixed(1)} kerf/void ${p.extra_kerf_void_mm3.toFixed(1)}`).join(", "));
  }, 900_000);

  test("eight_parts fresh (kerf/voids M2): P02/P04/P06 kerf/voids + P04 not-released pinned as inherent corner residue", () => {
    // V4.14 follow-up (c): the residuals that remain on the merged
    // tree (c8a4db1) after the facing wedge (above-top 0 on every
    // part) and the stock-triage lead-in cap (oopsies P02/P06/P07
    // all 0) — measured fresh 2026-12-07 with `sim --verify` on a
    // fresh home-config job (Plan A 1460.1 s), pitch 0.1 mm,
    // 15116 probes, 0 failed, 0 gouge columns, and corroborated
    // exactly by the CPU oracle (column dump, same numbers):
    //   P02 kerf/voids 26.325 mm³ (max 5.00), cluster (153.336, 37.064)
    //   P04 kerf/voids 24.863 mm³ (max 15.00), cluster (295.164, 47.064)
    //       + not released, attachment 44.8 mm² at (294.57, 46.48)
    //   P06 kerf/voids 49.56 mm³ (max 8.00) — windowweb M2
    //   re-pin (was 12.16): the hole rule now counts the slot
    //   interior the kerf band never reached. Column dump
    //   (probe_holes2.log): 36,057 uncut columns at full 8.0 mm
    //   depth across the 40x8 slot (raw 151.11 mm³, 49.56 after
    //   the 2-column boundary excuse) — two bands at the slot
    //   ends + the corner wedges, NOT just the 4 corners (which
    //   account for ~12 mm³). The remainder's shape is filed
    //   in §4 of the windowweb battery log as a sim/generator
    //   triage item, not a validator question: the sim leaves
    //   full-height stock the ring toolpath should have swept,
    //   and the validator's job is to report it.
    // TRIAGE (§2 of the battery log): ONE mechanism — a sharp 90°
    // concave corner vs the round EM6.35 disc (r 3.175). Every
    // contributing column has len == the feature depth (P02 5.0,
    // P03/P08 4.0, P06 8.0, P04 15.0) at the corners only: P02's
    // 40×40 D5 pocket, P03/P08's D4 pockets, P06's 40×8 slot ends,
    // P04's single profile reflex corner (the L-notch inner corner
    // at (294.45, 46.35) — its wedge is also the not-released
    // bridge, so one corner carries both P04 failures). The disc
    // centre's closest legal approach is the miter point,
    // sqrt(2)×r = 4.49 mm from the corner; the wedge is
    // r² − πr²/4 = 2.16 mm² per corner. NO GENERATOR FIX EXISTS:
    // any disc position reaching the corner overlaps both adjacent
    // wall segments by up to 0.93 mm (the offsetter's gouge guard
    // already rejects the round join and keeps the miter); the
    // facing-wedge fix does not transfer (there the join removes
    // scrap above the part — here it would remove part material).
    // The only clean cuts are a smaller tool (EM3.17: 0.54 mm² /
    // corner; EM0.50: 0.05 mm² / corner) or a design fillet ≥ tool
    // radius. So these are PINNED here as known residuals, same
    // pattern as the stock-triage P03/P08 pins and the machined
    // 16.4 mm³ pin — the job verdict stays fail on them. The fix
    // that would close them (a planner corner-cleanup pass with a
    // smaller finish tool) is filed precisely in §4 of the battery
    // log, not built here: it is a feature (new layer type + tool
    // selection + pricing + five-job re-pins), and a validator
    // reclassification (fail → expected_extra) would redefine the
    // quality bar Quality owns. M1 was RED on these assertions
    // (P02 26.325 vs 0); M2 pins the measured values.
    // Same fresh-plan path as the stock-triage test (checked-in
    // bench fixture is stale Nov-27, no facing layers): the home
    // config is the shared module-scope fixture above; the plan +
    // toolpaths run through the CLI, the sim + validation run
    // in-process via runCpuSim.
    const home = mkdtempSync(join(tmpdir(), "v424kerfvoids-home-"));
    const work = mkdtempSync(join(tmpdir(), "v424kerfvoids-work-"));
    writeFileSync(join(home, "preferences.json"), JSON.stringify(HOME_PREFS));
    writeFileSync(join(home, "machine.json"), JSON.stringify(HOME_MACHINE));
    writeFileSync(join(home, "tools.json"), JSON.stringify(HOME_TOOLS));
    writeFileSync(join(home, "clamps.json"), JSON.stringify(HOME_CLAMPS));
    const env = { ...process.env, MLDXF_HOME: home };
    const repo = join(import.meta.dir, "..", "..");
    const jobDir = join(work, "eight_parts_fresh");
    const runBun = (args: string[]) => {
      const res = Bun.spawnSync(["bun", "camwise.ts", ...args], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
      return { code: res.exitCode ?? 1, out: res.stdout.toString(), err: res.stderr.toString() };
    };
    const plan = runBun(["plan", "test/eight_parts.step", "-o", jobDir, "--auto", "--config", join(home, "preferences.json")]);
    expect(plan.code).toBe(0);
    const tp = runBun(["toolpaths", jobDir]);
    expect(tp.code).toBe(0);
    const { jobDir: jd, prep, grid, loaded } = runCpuSim(jobDir);
    const v = validateStockJob(jd, prep, grid, loaded);
    expect(v).not.toBeNull();
    const byPart = new Map(v!.parts.map((p) => [p.part, p]));
    // Sharp-concave-corner wedge — pinned known residuals (M2; M1
    // asserted 0 and was RED). Per-corner volumes: P02 ~6.6 mm³
    // (4 pocket corners × 5 deep), P04 24.9 (1 reflex corner ×
    // 15 deep), P06 49.6 — windowweb M2 re-pin (was ~3.0, 4
    // slot-end corners × 8 deep): the hole rule counts the
    // slot interior beyond the kerf band, 36,057 columns
    // across the 40x8 slot (raw 151.11 mm³, 49.56 after the
    // boundary excuse). Triaged v424p06residue (windowweb §4
    // item 2, battery_v424p06residue_2026-12-08.log §0;
    // minimal case in slot_corner_wedge.test.ts): sim floor
    // == analytic disc sweep, generator loop correct — the
    // raw 151.11 is tab floor at 1 mm (~81.5 mm³, dropped
    // by the isTab rule) + the four corner wedges at full
    // height (~69.7 mm³; geometric 4 × (r² − πr²/4) × 8 =
    // 69.2), no ramp/stepdown residue. The counted 52.605
    // (49.56 before v426excuseasym band-bounded the tab
    // excuse) is wedge interior beyond the 2-column nearEdge
    // excuse plus the above-band wedge inside tabAt
    // (the pre-windowweb ~12 was the kerf-band subset, not
    // the wedge total). Unreachable material: closure is a
    // smaller-tool corner-cleanup pass or a design fillet
    // ≥ tool radius, not a sim/generator fix.
    // Counted-share adjudication (v426wedgepin, kerfextra
    // §4.2): these pins reproduce exactly on this path
    // (slice manager, prepass grid pitch 0.05 — P02 26.325,
    // P04 24.863, attachment 44.8), while the kerfextra
    // decomposition counted P02 19.55 / P03 21.2 / P04 18.45 /
    // P08 21.2 on simulateAllIntervals (stock grid pitch
    // 0.1), rasterized raw wedge identical both ways
    // (P03 raw 37.44 rasterized, 34.56 geometric =
    // counted 21.2 + nearEdge-excused 16.24 at pitch 0.1).
    // The nearEdge excuse is column-denominated (edgeAt +
    // 4-neighbour = 2 columns), so its ring is 0.2 mm wide
    // at pitch 0.1 vs 0.1 mm at pitch 0.05 and excuses more
    // wedge on the coarse grid. Verified same job / same
    // code both engines (battery v426wedgepin §0); no pin
    // moves — counted extra comparisons must name the grid
    // pitch. P06/P01 show the same split (41.69/2336.4 at
    // pitch 0.1 vs 52.605/2344.4 shelf here (52.0/2343.8 nested, v428simvalidateeight)).
    expect(byPart.get("P02_P02")!.error).toBe("stock_extra");
    expect(byPart.get("P02_P02")!.extra_kerf_void_mm3).toBeCloseTo(26.3, 0);
    // P04: not released (attachment 44.8 mm² — the wedge bridges
    // the part to the sheet) + kerf/voids 13.26
    // (v428fullpassh2pins re-pin from 24.9:
    // v428kookabussidebgouge kerf waste ring above part top
    // is sheet not extra — same accounting mover as the
    // stored P01 pin above; attachment unchanged).
    expect(byPart.get("P04_P04")!.error).toBe("stock_not_released");
    expect(byPart.get("P04_P04")!.released).toBe(false);
    expect(byPart.get("P04_P04")!.attachment_area_mm2).toBeCloseTo(44.8, 0);
    expect(byPart.get("P04_P04")!.extra_kerf_void_mm3).toBeCloseTo(13.26, 0); // v428fullpassh2pins
    // P06: kerf/voids 52.0 (windowweb M2 re-pin from 12.2 to
    // 49.6; v426excuseasym band-bounded the tab excuse, so
    // the above-band wedge inside tabAt counts: 52.605 on the
    // shelf layout, exactly the slot_corner_wedge minimal
    // case; v428simvalidateeight re-pin: default nestdefault
    // nested layout P06 x 269.48 counts 52.000, shelf control
    // restores 52.605 exact — decomposition in
    // sim_validate_eight_pin.test.ts).
    expect(byPart.get("P06_P06")!.error).toBe("stock_extra");
    expect(byPart.get("P06_P06")!.extra_kerf_void_mm3).toBeCloseTo(52.0, 0);
    // P07 passes clean on the fresh job (oopsie fixed by the
    // stock-triage cap, kerf was already 0).
    expect(byPart.get("P07_P07")!.verdict).toBe("pass");
    console.log(`eight_parts fresh (kerf/voids): ` + v!.parts.map((p) => `${p.part}: ${p.verdict} ${p.error ?? ""} oopsie ${p.oopsie_volume_mm3.toFixed(1)} extra ${p.extra_volume_mm3.toFixed(1)} kerf/void ${p.extra_kerf_void_mm3.toFixed(1)} released ${p.released}`).join(", "));
  }, 900_000);

  test("container, skinned by fault injection: FAIL stock_not_released", () => {
    const { jobDir, prep, grid, loaded } = runCpuSim(`${JOBS_DIR}/container`);
    const heights = new Map<string, number>();
    const rawParts = (loaded.job as Record<string, unknown>)["parts"] as Record<string, unknown>[];
    for (const p of rawParts) heights.set(p["name"] as string, p["height_mm"] as number);
    const entries: ToolpathEntryIn[] = ((loaded.job as Record<string, unknown>)["toolpaths"] as { operations: Record<string, unknown>[] }).operations.map((o) => ({
      layer: o["layer"] as string,
      operation: o["operation"] as string,
      tool_id: o["tool_id"] as string,
      tabs: (o["tabs"] as ToolpathEntryIn["tabs"]) ?? null,
      skipped: (o["skipped"] as ToolpathEntryIn["skipped"]) ?? [],
      z_bottom_mm: typeof o["z_bottom_mm"] === "number" ? o["z_bottom_mm"] : undefined,
      moves: Array.isArray(o["moves"]) ? (o["moves"] as ToolpathEntryIn["moves"]) : undefined,
    }));
    const toolRadiusById = new Map<string, number>();
    for (const [id, t] of prep.tools) toolRadiusById.set(id, t.radiusMm);
    const overlay = buildStockOverlay(loaded, heights, grid, entries, toolRadiusById);
    // Fault injection (test-only): leave a 2 mm skin in every
    // kerf column except the tab columns, which stay intact.
    const skinned = cloneSimGrid(grid);
    let skinnedCols = 0;
    for (let c = 0; c < overlay.kerfAt.length; c++) {
      if (!overlay.kerfAt[c] || overlay.tabAt[c]) continue;
      setGridEndpointValue(skinned, c, 1, 2);
      skinnedCols++;
    }
    expect(skinnedCols).toBeGreaterThan(0);
    const v = validateStock(skinned, overlay);
    console.log(`container skinned: ${JSON.stringify(v, null, 1)}`);
    expect(v.verdict).toBe("fail");
    expect(v.parts.some((p) => p.error === "stock_not_released")).toBe(true);
    const failed = v.parts.find((p) => p.error === "stock_not_released")!;
    expect(failed.released).toBe(false);
    expect(failed.attachment_area_mm2).toBeGreaterThan(0);
    console.log(`container skinned: ${v.verdict} — ${failed.part}: ${failed.error}, attachment ${failed.attachment_area_mm2} mm²`);
  }, 600_000);
});
