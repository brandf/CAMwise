#!/usr/bin/env bun
// execution/sim_verify.ts — re-homed from ts/sim_verify.ts in V4.10, no logic change.
// V3.4 headless verifier — `camwise sim --verify <job-dir>` (no browser).
//
// Runs the dexel engine (ts/sim.ts) over the job's toolpaths and
// compares the simmed stock against the intended geometry from the
// job's layers (DXF geometry via ts/geometry.ts, the V3.3 extractor):
// pocket depths, hole diameters, profile outline — within a
// tolerance (the dexel pitch + a stated epsilon). A mismatch is a
// generator bug (or a sim bug — told apart by the independent
// checker in ~/workspace/v31-spike/check_toolpaths.py). This is the
// watcher for V3.1 §3.3's offsetting risk.
//
// How it checks (V3_SCOPE.md §5.6):
//   1. Simulate every move (rapids included — a rapid below the
//      stock top gouges, and the sim shows it).
//   2. Build the intended-floor map F: for every column, the
//      lowest height any feature covering it should reach — pocket
//      and facing floors (even-odd fill of the layer loops, floor
//      = the entries' z_bottom_mm: the pocket floor, or the part
//      top for a facing layer), hole bottoms (discs), profile kerf
//      (the toolpath capsule, floor 0 or the layer floor), tab zones
//      (tab thickness, read from the bottom pass's lift segments),
//      and declared F13 step overcuts (toolpaths.step_overcut: the
//      pocket floor inside the deeper into region within maxMm of
//      the source loop — applyDeclaredStepOvercut).
//      Skipped loops are NOT covered —
//      uncut by design, they must stay at stock height. Uncovered
//      columns keep F = stock top.
//   3. Probes (cut deep enough, one-sided): pocket interiors inset
//      by tool radius + 2*pitch from every wall, hole centres,
//      bottom-pass toolpath points (expected = the move's Z there,
//      so tab lifts expect the tab height). A probe fails when the
//      simmed height is ABOVE floor + tolerance — material the
//      toolpaths should have removed but did not.
//   4. Global no-gouge (one-sided the other way): every column's
//      simmed height must be >= F - tolerance. Material the
//      toolpaths should not have touched (F = stock top), floors
//      cut too deep, tabs destroyed, low rapids — all show up here.
//      Unreachable material (pocket corners the tool cannot reach)
//      passes by design: it sits ABOVE its floor, which the
//      one-sided check allows; only the inset probes demand depth.
//
// Tolerance: pitch_mm + 0.05 mm, stated in the output. The engine
// is exact to its sampling (sagitta-bounded arc chords, analytic
// segment sweep), so the tolerance covers the dexel quantisation
// (a probe reads the nearest column, up to pitch/2 away) and the
// loop sampling (5 deg), not engine error.
//
// Output: exactly one JSON object on stdout (progress on stderr),
// exit 0 when the stock matches, 1 on a verification mismatch
// (`sim_mismatch`) or a named load error, 2 on an internal error.
// The `sim` object in the output IS the sim section for job.json
// (stock, pitch_mm, pitch_coarse, coarse_reason, checkpoints) —
// the Python CLI writes it into job.json + manifest.json on a pass
// only; a failed verification writes nothing. `checkpoints` is
// the V3.5 checkpoint index (docs-v3/job_model_v3.md §6.2); the
// verifier also writes the delta log itself (sim/delta.bin) on a
// pass — the log + the index are the seek state, built by the
// same single sim run (buildSeekData, ts/sim_seek.ts).
import { loadJobGeometry } from "./geometry.ts";
import {
  prepareSim, heightAt, arcStepDeg, simulateRangeIntervals,
} from "./sim.ts";
import type { DexelGrid, PreparedSim } from "./sim.ts";
import { buildSeekDataToSink, replayDeltaLog, checkpointIndex, serializeGridSnapshotTo, snapshotFileName, snapshotBytes, tierDigestFor, DELTA_FILE, CHECKPOINT_CUT_SECONDS } from "./sim_seek.ts";
import { createSimGrid, downsampleHeights, gridToHeights } from "./sim_grid.ts";
import { SLICE_CUT_SECONDS } from "./sim_prepass.ts";
import { buildSimSection } from "./sim_verify_kernel.ts";
import { toolpathsSha256 } from "./toolpaths_hash.ts";
import { validateStockJob, validateStockWithEntries, validationEntriesFromOps, gcHint } from "./sim_validate.ts";
import { jobNeedsSideBVerify, verifySideBSim } from "./side_b_sim.ts";
import { mkdirSync, openSync, writeSync, readSync, closeSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { sampleMove, clampBoxes } from "./moves.ts";
import type { FlatMove, FlatToolpaths } from "./moves.ts";
import { checkClampCollisions, checkHolderCollisions } from "./clamp_check.ts";
import { loopPoints, segPoints, pointInPolygon, offsetLoop, distToLoop, distToLoopExact, distToSeg, partialAxisPoints, partialDesignFloorMm, partialGrooveFloorMm, partialGrooveReachMm, partialSpanDistanceMm, partialRoundoverSpanDistanceMm, partialRoundoverSpanCoordMm, engravingGrooveFloorMm, engravingEnvelopeFloorMm, engravingStrokeSamplePoints, engravingArcPoint, engravingStrokeDistanceMm } from "../geometry/index.ts";
import { sampleSurfaceColumns, nurbsSurfaceHeightAt, nurbsSurfaceUvAt, validateFinishBoundary, pointInFinishBoundary } from "../geometry/index.ts";
import type { Pt, Seg, Loop, PartialChamferGeom, PartialChamferSpan, PartialRoundoverSpan } from "../geometry/index.ts";
import { vcarveFloorMm } from "./toolpaths.ts";
import { simLoopIndex, simPolyIndex, loopRowCrossings, insideCrossings, type SimLoopIndex } from "./sim_loop_index.ts";
import { CamwiseError, mirrorPoint, roundoverBallEnvelopeMm, pocketFloorBallEnvelopeMm, roundoverRadiusBitEnvelopeMm, roundoverGrooveReachMm, flutingCentrelineDistanceMm, dadoVoidContainsMm, mortiseVoidContainsMm, tenonVoidContainsMm, tenonReliefContainsMm, biscuitVoidContainsMm, pocketScrewHeadVoidContainsMm, pocketScrewPilotVoidContainsMm, pocketScrewFrame, hingecupVoidContainsMm, camlockVoidContainsMm, shelfpinVoidContainsMm, ventslotVoidContainsMm, ventslotEndCentresMm, kerfbendVoidContainsMm, kerfbendEndCentresMm, penciltraceVoidContainsMm, penciltraceFrame, flowlineFrame, flowlinePassEndsMm, flowlineSurfaceDepthMm, flowlineVoidContainsMm, penciltraceSurfaceDepthMm, penciltraceTraceEndsMm, waterlineVoidContainsMm, waterlineSurfaceDepthMm, commonlineVoidContainsMm, commonlineTabSpansMm, orringgrooveVoidContainsMm, foldvgrooveApexDistanceMm, foldvgrooveDepthAtMm, ogeeBandProjectionMm, ogeeHeightAtOffsetMm, coveBandProjectionMm, coveHeightAtOffsetMm, beadBandProjectionMm, beadUpperHeightAtOffsetMm, thumbnailBandProjectionMm, thumbnailHeightAtOffsetMm, astragalBandProjectionMm, astragalUpperHeightAtOffsetMm, ovoloBandProjectionMm, ovoloUpperHeightAtOffsetMm, scotiaBandProjectionMm, scotiaUpperHeightAtOffsetMm, cavettoBandProjectionMm, cavettoUpperHeightAtOffsetMm, tonguegrooveBandProjectionMm, tonguegrooveUpperHeightAtOffsetMm, tonguegrooveVoidIntervalsAtOffsetMm, throwIfCancelled, fingerjointBandProjectionMm, fingerjointUpperHeightAtOffsetMm, halflapBandProjectionMm, halflapUpperHeightAtOffsetMm, halflapVoidIntervalsAtOffsetMm, fingerjointVoidIntervalsAtOffsetMm, bridleBandProjectionMm, bridleUpperHeightAtOffsetMm, bridleInSegmentMm, rabbetBandProjectionMm, rabbetUpperHeightAtOffsetMm, rabbetVoidIntervalsAtOffsetMm } from "../model/index.ts";
import type { FlipRegistration } from "../model/index.ts";

type OpEntry = {
  operation: string;
  layer: string;
  tool_id: string;
  z_top_mm: number;
  z_bottom_mm: number;
  z_mm: number | null;
  tabs: { count: number; length_mm: number; thickness_mm: number; positions: { loop: number; s_mm: number }[] } | null;
  moves: FlatMove[];
  skipped: { loop: number; reason: string }[];
  /** Synchronized tap cycle rates (v428rigidtapping):
   * present on every toolpath entry; the rigid branch
   * checks feed = pitch x spindle from the record. */
  feed_mm_s?: number;
  plunge_mm_s?: number;
  spindle_rpm?: number;
};

/** Loop points sampled at the sagitta-bounded step (the same rule
 * the sim sweeps by), not the 5 deg default: a chord polygon sits
 * inside the true loop by up to its sagitta, and the tool reaches
 * the true wall — a coarse polygon would leave a thin band the sim
 * cut but the intended-floor map did not cover. */
function loopPointsFine(loop: { segs: Seg[] }, pitch: number): Pt[] {
  const pts: Pt[] = [];
  for (const s of loop.segs) {
    const step = s.kind === "arc" ? arcStepDeg(s.r, pitch) : 5;
    pts.push(...segPoints(s, step).slice(0, -1));
  }
  return pts;
}

/** Arc sampling step for a toolpath move (the sim's rule). */
function stepFor(m: FlatMove, pitch: number): number {
  return m.t === "arc" && m.radius != null && m.radius > 0
    ? arcStepDeg(m.radius, pitch)
    : 5;
}

class NamedError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
function fail(code: string, message: string): never {
  throw new NamedError(code, message);
}

// ---------------------------------------------------------------- raster
//
// All rasterisation is row-wise over the dexel grid: for each grid
// row, the feature's intersection with that row is a set of x-spans,
// and the columns whose centres fall in a span are written. The
// grid is the same one the sim ran on, so a span maps exactly.

type Span = [number, number];

/** Column (or row) indices whose centres fall in [a, b]. The
 * origin and count differ per axis — x uses (x0, nx), y uses
 * (y0, ny) — so they are parameters, not read off the grid's x.
 * (fillDisc once passed its y-range through the x helper, which
 * silently filled the disc 400 rows off on a negative-origin
 * grid and was invisible on the (0,0) container.)
 * The 1e-9 slack (5e-11 mm) is floating-point noise only: when a
 * span edge lands exactly on a column centre, (a-origin)/pitch
 * can come out an epsilon above the integer (176.50000000000006
 * for -51.175 on a -60 grid), and the bare ceil would drop the
 * column the sim's distance test keeps. The slack is far below
 * the 0.001 mm toolpath rounding, so it changes no real
 * geometry. */
function indicesInSpan(origin: number, pitch: number, maxIndex: number, a: number, b: number): [number, number] {
  const i0 = Math.ceil((a - origin) / pitch - 0.5 - 1e-9);
  const i1 = Math.floor((b - origin) / pitch - 0.5 + 1e-9);
  return [Math.max(0, i0), Math.min(maxIndex, i1)];
}

function colsInSpan(grid: DexelGrid, x0: number, x1: number): [number, number] {
  return indicesInSpan(grid.x0, grid.pitchMm, grid.nx - 1, x0, x1);
}

function rowsInSpan(grid: DexelGrid, y0: number, y1: number): [number, number] {
  return indicesInSpan(grid.y0, grid.pitchMm, grid.ny - 1, y0, y1);
}

/** Even-odd fill of closed polygons (outer loops + islands together:
 * the even-odd rule makes an island a hole automatically). Skipped /
 * open loops are excluded by the caller. Sets F = min(F, value).
 * Spans and the row range are expanded by pitch/2: the fill polygon
 * is a chord sampling of the true loop, so its edges sit up to a
 * sagitta inside the true wall — without the expansion, the thin
 * band between the chord polygon and the true wall would read as
 * uncut (F = stock top) although the tool reaches the true wall.
 * The expansion only ever over-covers by half a column, in the
 * one-sided-safe direction (an over-covered column reads high,
 * which the no-gouge check allows). */
export function fillEvenOdd(grid: DexelGrid, F: Float32Array, polys: Pt[][], value: number): void {
  if (!polys.length) return;
  const { nx, pitchMm: pitch, y0 } = grid;
  // Row range over all polygons.
  let yLo = Infinity, yHi = -Infinity;
  for (const poly of polys) for (const p of poly) {
    if (p.y < yLo) yLo = p.y;
    if (p.y > yHi) yHi = p.y;
  }
  const j0 = Math.max(0, Math.floor((yLo - pitch / 2 - y0) / pitch - 0.5));
  const j1 = Math.min(grid.ny - 1, Math.floor((yHi + pitch / 2 - y0) / pitch - 0.5));
  const xs: number[] = [];
  for (let j = j0; j <= j1; j++) {
    const y = y0 + (j + 0.5) * pitch;
    xs.length = 0;
    for (const poly of polys) {
      const n = poly.length;
      for (let k = 0; k < n; k++) {
        const a = poly[k], b = poly[(k + 1) % n];
        // Half-open rule: count the edge when y is in [min, max) —
        // a vertex on the scanline is counted once, never twice.
        if ((a.y <= y) !== (b.y <= y)) {
          xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
        }
      }
    }
    if (xs.length < 2) continue;
    xs.sort((p, q) => p - q);
    const row = j * nx;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const [i0, i1] = colsInSpan(grid, xs[k] - pitch / 2, xs[k + 1] + pitch / 2);
      for (let i = i0; i <= i1; i++) {
        const idx = row + i;
        if (value < F[idx]) F[idx] = value;
      }
    }
  }
}

/** One layer as the step-overcut excuse sees it: name, operation,
 * part, floor (z_bottom), and its closed, non-skipped loops. */
export type StepOvercutLayerInfo = {
  layer: string;
  operation: string | null;
  part: string | null;
  floorMm: number;
  loops: Loop[];
};

/** F13 step-boundary overcut in the intended-floor map (the B24
 * handling's sibling): the generator declares each fired overcut in
 * toolpaths.step_overcut ({layer, pass, into[], maxMm}) — the pocket
 * ring rides the edge shared with a deeper removal region, so the
 * tool disc cuts the into region down to the pocket floor, up to
 * maxMm past the shared edge (the disc reach). Without this, F
 * keeps the stock top over the into region's interior the profile
 * kerf does not cover (the tab-held slug) and the deliberate
 * overcut reads as gouge (machined POCKET_D5.00 into THROUGH_CUT:
 * 12,247 columns, adjudication 2026-12-22 §2).
 *
 * The excuse is bounded exactly as the generator bounds the cut:
 * F drops to the source pocket's floor only in columns that are
 * (a) inside a declared into layer's removal region — a pocket's
 * even-odd fill (outer minus islands) or a profile's loop union,
 * the stepDeeperRegions definitions — and (b) within maxMm of the
 * source loop. The into layer must be genuinely deeper than the
 * source floor, on the same part, and a pocket/profile (the only
 * regions the generator overcuts into); anything else — undeclared,
 * non-deeper, beyond the far wall, outside the into loop, beyond
 * maxMm — keeps its F and still counts as gouge. Declarations are
 * read from the job's toolpaths section, so a stored job verifies
 * the same as a fresh regen. Span/distance bounds carry the host
 * floor path's pitch/2 expansion (see fillEvenOdd/fillDisc): the
 * sim runs on the fine grid, F on the stock grid.
 * Returns the number of columns lowered. */
export function applyDeclaredStepOvercut(
  grid: DexelGrid, F: Float32Array, decls: unknown,
  source: StepOvercutLayerInfo, layers: StepOvercutLayerInfo[],
): number {
  if (!Array.isArray(decls) || source.operation !== "pocket") return 0;
  if (!Number.isFinite(source.floorMm) || !source.loops.length) return 0;
  const pitch = grid.pitchMm;
  let lowered = 0;
  // Source-loop distance: exact segments, indexed per bound when
  // dense (the index is built for one query radius).
  const srcIndexByBound = new Map<number, (SimLoopIndex | null)[]>();
  const distToSource = (p: Pt, bound: number): number => {
    let indexes = srcIndexByBound.get(bound);
    if (!indexes) {
      indexes = source.loops.map((loop) => simLoopIndex(loop.segs, bound));
      srcIndexByBound.set(bound, indexes);
    }
    let d = Infinity;
    for (let li = 0; li < source.loops.length; li++) {
      const cand = indexes[li]?.capped(p, bound) ?? distToLoopExact(p, source.loops[li]!);
      if (cand < d) d = cand;
      if (d <= bound) break;
    }
    return d;
  };
  let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity;
  for (const loop of source.loops) {
    for (const p of loopPointsFine(loop, pitch)) {
      if (p.x < sx0) sx0 = p.x;
      if (p.x > sx1) sx1 = p.x;
      if (p.y < sy0) sy0 = p.y;
      if (p.y > sy1) sy1 = p.y;
    }
  }
  for (const raw of decls) {
    const decl = raw as { layer?: unknown; into?: unknown; maxMm?: unknown } | null;
    if (!decl || typeof decl !== "object" || decl.layer !== source.layer) continue;
    const maxMm = decl.maxMm;
    if (typeof maxMm !== "number" || !Number.isFinite(maxMm) || maxMm <= 0) continue;
    if (!Array.isArray(decl.into)) continue;
    const bound = maxMm + pitch / 2;
    // A bound past the grid diagonal excuses on region alone —
    // every column is within it of the source loop.
    const gridDiag = Math.hypot(grid.nx * pitch, grid.ny * pitch);
    for (const name of decl.into) {
      if (typeof name !== "string" || name === source.layer) continue;
      const into = layers.find((l) => l.layer === name);
      if (!into || !into.loops.length) continue;
      if (into.operation !== "pocket" && into.operation !== "profile") continue;
      if ((into.part ?? null) !== (source.part ?? null)) continue;
      if (!Number.isFinite(into.floorMm) || !(into.floorMm < source.floorMm - 1e-9)) continue;
      const polys = into.loops.map((loop) => loopPointsFine(loop, pitch));
      // Scan bbox: into region ∩ source bbox expanded by the bound.
      let yLo = Infinity, yHi = -Infinity;
      for (const poly of polys) for (const p of poly) {
        if (p.y < yLo) yLo = p.y;
        if (p.y > yHi) yHi = p.y;
      }
      yLo = Math.max(yLo, sy0 - bound);
      yHi = Math.min(yHi, sy1 + bound);
      if (!(yHi >= yLo)) continue;
      const [j0, j1] = rowsInSpan(grid, yLo - pitch / 2, yHi + pitch / 2);
      const xs: number[] = [];
      for (let j = j0; j <= j1; j++) {
        const y = grid.y0 + (j + 0.5) * pitch;
        // Removal-region spans on this row: pocket = even-odd over
        // all loops together (islands are holes); profile = union
        // of each loop's interior (inner slots are regions too).
        const spans: Span[] = [];
        const crossingsOf = (poly: Pt[]): number[] => {
          const out: number[] = [];
          const n = poly.length;
          for (let k = 0; k < n; k++) {
            const a = poly[k]!, b = poly[(k + 1) % n]!;
            if ((a.y <= y) !== (b.y <= y)) {
              out.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
            }
          }
          return out;
        };
        if (into.operation === "pocket") {
          xs.length = 0;
          for (const poly of polys) xs.push(...crossingsOf(poly));
          xs.sort((p, q) => p - q);
          for (let k = 0; k + 1 < xs.length; k += 2) spans.push([xs[k]!, xs[k + 1]!]);
        } else {
          for (const poly of polys) {
            const cx = crossingsOf(poly).sort((p, q) => p - q);
            for (let k = 0; k + 1 < cx.length; k += 2) spans.push([cx[k]!, cx[k + 1]!]);
          }
          spans.sort((p, q) => p[0] - q[0]);
        }
        const row = j * grid.nx;
        for (const [a, b] of spans) {
          const lo = Math.max(a, sx0 - bound), hi = Math.min(b, sx1 + bound);
          if (!(hi >= lo)) continue;
          const [i0, i1] = colsInSpan(grid, lo - pitch / 2, hi + pitch / 2);
          for (let i = i0; i <= i1; i++) {
            const idx = row + i;
            if (!(F[idx]! > source.floorMm)) continue;
            if (bound < gridDiag) {
              const p = { x: grid.x0 + (i + 0.5) * pitch, y };
              if (distToSource(p, bound) > bound) continue;
            }
            F[idx] = source.floorMm;
            lowered++;
          }
        }
      }
    }
  }
  return lowered;
}

/** Even-odd spans of closed polygons per row (for the profile
 * kerf: the kerf is the capsule MINUS the outline). Returns a map
 * row -> sorted spans. */
export function outlineSpansByRow(grid: DexelGrid, polys: Pt[][]): Map<number, Span[]> {
  const out = new Map<number, Span[]>();
  if (!polys.length) return out;
  const { pitchMm: pitch, y0 } = grid;
  let yLo = Infinity, yHi = -Infinity;
  for (const poly of polys) for (const p of poly) {
    if (p.y < yLo) yLo = p.y;
    if (p.y > yHi) yHi = p.y;
  }
  const j0 = Math.max(0, Math.floor((yLo - y0) / pitch - 0.5));
  const j1 = Math.min(grid.ny - 1, Math.floor((yHi - y0) / pitch - 0.5));
  const xs: number[] = [];
  for (let j = j0; j <= j1; j++) {
    const y = y0 + (j + 0.5) * pitch;
    xs.length = 0;
    for (const poly of polys) {
      const n = poly.length;
      for (let k = 0; k < n; k++) {
        const a = poly[k], b = poly[(k + 1) % n];
        if ((a.y <= y) !== (b.y <= y)) {
          xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
        }
      }
    }
    if (xs.length < 2) continue;
    xs.sort((p, q) => p - q);
    const spans: Span[] = [];
    for (let k = 0; k + 1 < xs.length; k += 2) spans.push([xs[k], xs[k + 1]]);
    out.set(j, spans);
  }
  return out;
}

/** Fill a disc (a drill/bore hole) with F = min(F, value).
 * `expand` widens the disc by half a column — host verifier
 * floor path only. The sim runs on the fine prepass grid while
 * F is rasterised on the stock grid, so a disc edge can pass
 * within half a stock column of a stock column centre while the
 * fine block under it is fully inside the cut — measured on a
 * synthetic EM6.35 drill (verifier disc 0.04 mm off-centre and
 * 0.03 under the tool radius, the classifier-tolerance corner):
 * the edge passes 0.0441 mm from a stock centre, all four fine
 * columns cut to 0, F = stock top, 17 such columns on the
 * config. Same pitch/2 convention as fillEvenOdd's span
 * expansion and rasteriseCapsule's expand, and the same class
 * as capsuleRowInterval's 1e-9 slack.
 * The expansion is NOT the default: the exact disc is the
 * contract for every other reader (the kernel verifier keeps
 * the exact disc, as it does for the capsule), and the
 * expansion is opted into only at the host floor path below.
 * Over-covering a floor is one-sided-safe there: it can only
 * lower F at edge columns, and the drill probes sit at the
 * centre + r/2, out of reach of the half-column widening. */
export function fillDisc(grid: DexelGrid, F: Float32Array, cx: number, cy: number, r: number, value: number, expand = false): void {
  const { nx, pitchMm: pitch, x0, y0 } = grid;
  const re = expand ? r + pitch / 2 : r;
  const [i0, i1] = colsInSpan(grid, cx - re, cx + re);
  const [j0, j1] = rowsInSpan(grid, cy - re, cy + re);
  const rSq = re * re;
  for (let j = j0; j <= j1; j++) {
    const dy = (y0 + (j + 0.5) * pitch) - cy;
    const row = j * nx;
    for (let i = i0; i <= i1; i++) {
      const dx = (x0 + (i + 0.5) * pitch) - cx;
      if (dx * dx + dy * dy > rSq) continue;
      const idx = row + i;
      if (value < F[idx]) F[idx] = value;
    }
  }
}

/** Fill a V-groove into F: for every column inside the (fine-sampled)
 * loop, F = min(F, vcarveFloorMm(clearance, angle, dia, zTop)) — the
 * intended groove surface, where clearance is the exact distance to
 * the loop's true segments (distToLoopExact, the same definition the
 * generator's centerline uses). Skipped loops are excluded by the
 * caller. Row spans come from the fine polygon (even-odd, half-open
 * rule, as in fillEvenOdd) — but the span edges are NOT expanded by
 * pitch/2 here: the floor is a continuous function of the clearance,
 * so a column just outside the chord polygon still gets (nearly) the
 * right floor from its own clearance, and the chord band is within
 * the sagitta (pitch/4) of the wall, where the floor is within
 * pitch/4 of the stock top anyway. */
export function fillVCarve(
  grid: DexelGrid, F: Float32Array, loop: Loop, finePts: Pt[],
  angleDeg: number, diaMm: number, zTopMm: number,
  // VCc plug job (v428inlayplugjob): the male outline sits
  // start_depth below the plug stock top (grid.topMm), so
  // the cone surface extends OUTSIDE the outline, rising
  // from zTopMm at the wall to the stock top one
  // start_depth*tan(angle/2) away — the nick in the waste
  // frame is intended, not gouge. Absent: inside only,
  // byte-identical.
  plugTopMm?: number,
): void {
  const { nx, pitchMm: pitch, x0, y0 } = grid;
  let yLo = Infinity, yHi = -Infinity;
  for (const p of finePts) {
    if (p.y < yLo) yLo = p.y;
    if (p.y > yHi) yHi = p.y;
  }
  const [j0, j1] = rowsInSpan(grid, yLo, yHi);
  // v426simverifyindex: the floor saturates at clearance
  // dia/2, so a capped index answers byte-identically;
  // null (small/hostile/bad dia) -> exact scan as base.
  const tanHalf = Math.tan((angleDeg / 2) * (Math.PI / 180));
  const bandMm =
    plugTopMm !== undefined && plugTopMm > zTopMm && tanHalf > 0
      ? (plugTopMm - zTopMm) * tanHalf
      : 0;
  const clearIndex = simLoopIndex(loop.segs, Math.max(diaMm / 2, bandMm));
  const xs: number[] = [];
  for (let j = j0; j <= j1; j++) {
    const y = y0 + (j + 0.5) * pitch;
    xs.length = 0;
    const n = finePts.length;
    for (let k = 0; k < n; k++) {
      const a = finePts[k]!, b = finePts[(k + 1) % n]!;
      if ((a.y <= y) !== (b.y <= y)) {
        xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((p, q) => p - q);
    const row = j * nx;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const [i0, i1] = colsInSpan(grid, xs[k]!, xs[k + 1]!);
      for (let i = i0; i <= i1; i++) {
        const x = x0 + (i + 0.5) * pitch;
        const clearance = clearIndex?.capped({ x, y }, diaMm / 2) ?? distToLoopExact({ x, y }, loop);
        const fl = vcarveFloorMm(clearance, angleDeg, diaMm, zTopMm);
        const idx = row + i;
        if (fl < F[idx]) F[idx] = fl;
      }
    }
  }
  if (bandMm > 0) {
    // Waste-frame band pass over the expanded bbox (corner
    // rows outside the loop's own rows included): F =
    // min(F, zTop + dist/tan) capped at the plug top. Inside
    // the outline this is >= the groove floor already
    // filled, so the min combine never raises it.
    let xLo = Infinity, xHi = -Infinity;
    for (const p of finePts) {
      if (p.x < xLo) xLo = p.x;
      if (p.x > xHi) xHi = p.x;
    }
    const [bi0, bi1] = colsInSpan(grid, xLo - bandMm, xHi + bandMm);
    const [bj0, bj1] = rowsInSpan(grid, yLo - bandMm, yHi + bandMm);
    for (let j = bj0; j <= bj1; j++) {
      const y = y0 + (j + 0.5) * pitch;
      const row = j * nx;
      for (let i = bi0; i <= bi1; i++) {
        if (i < 0 || i >= nx) continue;
        const x = x0 + (i + 0.5) * pitch;
        const dist = clearIndex?.capped({ x, y }, bandMm)
          ?? distToLoopExact({ x, y }, loop);
        if (dist > bandMm) continue;
        const fl = Math.min(plugTopMm!, zTopMm + dist / tanHalf);
        const idx = row + i;
        if (fl < F[idx]) F[idx] = fl;
      }
    }
  }
}

/** Fill a flown edge chamfer into F (v428chamferdetect):
 * for every column OUTSIDE the top contour, F = min(F,
 * design chamfer surface, cone groove surface). The
 * design surface is zTop - d*height/width for d <= width
 * (d = distance outside the top contour); the groove is
 * the V-bit cone the generator flies — axis offset
 * tipMargin*tan(half) + max(height*tan(half), width)
 * outside the contour, tip tipMargin below the chamfer
 * bottom — so its floor at distance d is
 * zTip + |d - axisOffset|/tan(half), capped at zTop.
 * Both derive from the layer's measured record + the
 * plan tool, never from the moves, so a generator offset
 * error still reads as gouge/uncut. Inside the contour
 * nothing is lowered: the cone's inner edge meets the
 * contour at zTop. */
export function fillChamfer(
  grid: DexelGrid, F: Float32Array, loop: Loop, finePts: Pt[],
  widthMm: number, heightMm: number, tipMarginMm: number,
  angleDeg: number, zTopMm: number,
  ring?: "outer" | "pocket",
): void {
  // Pocket rim (v428circularchamfer): the band is INSIDE
  // the top-opening contour, the wall outline is the
  // contour shrunk by the width, and the design/groove
  // floors key on distance from the contour/wall exactly
  // as the outer form — only the side flips.
  const pocketRing = ring === "pocket";
  const { nx, pitchMm: pitch, x0, y0 } = grid;
  const tanHalf = Math.tan((angleDeg / 2) * (Math.PI / 180));
  if (!(tanHalf > 0) || !(widthMm > 0) || !(heightMm > 0)) return;
  const axisOffset = tipMarginMm * tanHalf + Math.max(heightMm * tanHalf, widthMm);
  const zTip = zTopMm - heightMm - tipMarginMm;
  const bandMm = axisOffset + (heightMm + tipMarginMm) * tanHalf;
  const index = simLoopIndex(loop.segs, bandMm);
  // Design surface keys on distance to the WALL outline
  // (top contour expanded by the width, mitered): at a
  // convex corner the Euclidean distance to the top
  // contour overstates the inset, and a design floor from
  // it would excuse a real corner gouge.
  const wallSegs = offsetLoop(loop, pocketRing ? -widthMm : widthMm, { join: "miter" });
  const wallIndex = wallSegs ? simLoopIndex(wallSegs, widthMm) : null;
  const wallPts = wallSegs ? loopPoints({ ...loop, segs: wallSegs }) : null;
  let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity;
  for (const p of finePts) {
    if (p.x < xLo) xLo = p.x;
    if (p.x > xHi) xHi = p.x;
    if (p.y < yLo) yLo = p.y;
    if (p.y > yHi) yHi = p.y;
  }
  const [i0, i1] = colsInSpan(grid, xLo - bandMm, xHi + bandMm);
  const [j0, j1] = rowsInSpan(grid, yLo - bandMm, yHi + bandMm);
  for (let j = j0; j <= j1; j++) {
    const y = y0 + (j + 0.5) * pitch;
    const crossings = loopRowCrossings(finePts, y);
    const wallCrossings = wallPts ? loopRowCrossings(wallPts, y) : null;
    const row = j * nx;
    for (let i = i0; i <= i1; i++) {
      if (i < 0 || i >= nx) continue;
      const x = x0 + (i + 0.5) * pitch;
      if (pocketRing ? !insideCrossings(crossings, x) : insideCrossings(crossings, x)) continue;
      const d = index?.capped({ x, y }, bandMm) ?? distToLoopExact({ x, y }, loop);
      if (d > bandMm) continue;
      let design = Infinity;
      if (wallSegs && wallCrossings &&
          (pocketRing ? !insideCrossings(wallCrossings, x) : insideCrossings(wallCrossings, x))) {
        const dw = wallIndex?.capped({ x, y }, widthMm)
          ?? distToLoopExact({ x, y }, { ...loop, segs: wallSegs });
        if (dw <= widthMm) {
          design = zTopMm - heightMm + (dw * heightMm) / widthMm;
        }
      }
      const groove = Math.min(zTopMm, zTip + Math.abs(d - axisOffset) / tanHalf);
      const fl = Math.min(design, groove);
      const idx = row + i;
      if (fl < F[idx]) F[idx] = fl;
    }
  }
}


/** Fill a flown partial chamfer span into F
 * (v428partialarcchamfer): design surface only inside
 * the measured span band, groove surface from the
 * feathered axis over exactly that span — both from
 * the span record + plan tool, never the moves, so an
 * over-extended generator span still reads as gouge on
 * the sharp remainder. Outside the span band the sharp
 * edge stands at the top plane. */
export function fillPartialChamfer(
  grid: DexelGrid, F: Float32Array, loop: Loop,
  geom: PartialChamferGeom, span: PartialChamferSpan, zTopMm: number,
): void {
  const { nx, pitchMm: pitch, x0, y0 } = grid;
  const axisPts = partialAxisPoints(span, geom, loop, zTopMm);
  const reach = partialGrooveReachMm(geom);
  let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity;
  for (const p of axisPts) {
    xLo = Math.min(xLo, p.x); xHi = Math.max(xHi, p.x);
    yLo = Math.min(yLo, p.y); yHi = Math.max(yHi, p.y);
  }
  const [i0, i1] = colsInSpan(grid, xLo - reach, xHi + reach);
  const [j0, j1] = rowsInSpan(grid, yLo - reach, yHi + reach);
  for (let j = j0; j <= j1; j++) {
    const y = y0 + (j + 0.5) * pitch;
    const row = j * nx;
    for (let i = i0; i <= i1; i++) {
      if (i < 0 || i >= nx) continue;
      const x = x0 + (i + 0.5) * pitch;
      const p = { x, y };
      if (partialSpanDistanceMm(span, geom, p) > reach) continue;
      const design = partialDesignFloorMm(span, geom, zTopMm, p);
      const groove = partialGrooveFloorMm(span, geom, loop, zTopMm, p, axisPts);
      const fl = Math.min(design ?? Infinity, groove);
      const idx = row + i;
      if (fl < F[idx]) F[idx] = fl;
    }
  }
}

/** Fill a flown countersink into F
 * (v428countersinkfly top, v428bottomcountersink
 * bottom/pocket-floor): for every column in the cone
 * disc (r <= top radius about the hole axis),
 * F = min(F, design cone surface, V-bit groove
 * surface). The design surface is
 * zTop - (topR - r)/tan(semi) from the measured
 * record; the groove is the bit cone plunged on axis
 * to the apex, floor apexZ + r/tan(tool half) capped
 * at zTop. Both derive from the layer's measured
 * record + the plan tool, never from the moves, so a
 * generator plunge-depth error still reads as
 * gouge/uncut. Inside the hole radius the design
 * extension reaches the apex and the drill fill owns
 * below it — except a bottom countersink, whose hole
 * was drilled in the other setup's frame, so the disc
 * fill is what excuses the tip groove there. */
export function fillCountersink(
  grid: DexelGrid, F: Float32Array, cx: number, cy: number,
  holeDiaMm: number, topDiaMm: number, includedDeg: number,
  apexDepthMm: number, toolAngleDeg: number, zTopMm: number,
): void {
  const { nx, pitchMm: pitch, x0, y0 } = grid;
  const topR = topDiaMm / 2;
  const holeR = holeDiaMm / 2;
  const tanDesign = Math.tan((includedDeg / 2) * (Math.PI / 180));
  const tanTool = Math.tan((toolAngleDeg / 2) * (Math.PI / 180));
  if (!(tanDesign > 0) || !(tanTool > 0) || !(topR > holeR)) return;
  const apexZ = zTopMm - apexDepthMm;
  const [i0, i1] = colsInSpan(grid, cx - topR, cx + topR);
  const [j0, j1] = rowsInSpan(grid, cy - topR, cy + topR);
  for (let j = j0; j <= j1; j++) {
    const y = y0 + (j + 0.5) * pitch;
    const row = j * nx;
    for (let i = i0; i <= i1; i++) {
      if (i < 0 || i >= nx) continue;
      const x = x0 + (i + 0.5) * pitch;
      const r = Math.hypot(x - cx, y - cy);
      if (r > topR) continue;
      const design = zTopMm - (topR - r) / tanDesign;
      const groove = Math.min(zTopMm, apexZ + r / tanTool);
      const fl = Math.min(design, groove);
      const idx = row + i;
      if (fl < F[idx]) F[idx] = fl;
    }
  }
}

/** Fill a flown spot drill cone into F
 * (v428spotdrill): for every column in the spot disc
 * (r <= spot radius about the hole axis), F = min(F,
 * cone surface tipZ + r/tan(half)) capped at the
 * opening plane. Spot dia <= hole dia, so the cone
 * is a subset of the hole cylinder the drill fill
 * already declares — this fill never excuses material
 * outside the modeled hole, and a deeper/wider spot
 * plunge still reads as gouge. Derived from the
 * validated record, never the moves. */
export function fillSpotDrill(
  grid: DexelGrid, F: Float32Array, cx: number, cy: number,
  spotDiaMm: number, spotDepthMm: number, angleDeg: number,
  zTopMm: number,
): void {
  const { nx, pitchMm: pitch, x0, y0 } = grid;
  const spotR = spotDiaMm / 2;
  const tanHalf = Math.tan((angleDeg / 2) * (Math.PI / 180));
  if (!(tanHalf > 0) || !(spotR > 0)) return;
  const tipZ = zTopMm - spotDepthMm;
  const [i0, i1] = colsInSpan(grid, cx - spotR, cx + spotR);
  const [j0, j1] = rowsInSpan(grid, cy - spotR, cy + spotR);
  for (let j = j0; j <= j1; j++) {
    const y = y0 + (j + 0.5) * pitch;
    const row = j * nx;
    for (let i = i0; i <= i1; i++) {
      if (i < 0 || i >= nx) continue;
      const x = x0 + (i + 0.5) * pitch;
      const r = Math.hypot(x - cx, y - cy);
      if (r > spotR) continue;
      const fl = Math.min(zTopMm, tipZ + r / tanHalf);
      const idx = row + i;
      if (fl < F[idx]) F[idx] = fl;
    }
  }
}

/** Fill a flown thread milling groove into F
 * (v428threadmilling): the declared helical groove
 * envelope is the disc to the major radius floored at
 * the runout bottom (one pitch below the thread
 * bottom) — derived from the validated record, never
 * the moves, so a generator orbit/depth error still
 * reads as gouge/uncut. Inside the hole radius the
 * drill fill owns below; the annulus between hole and
 * major is exactly the groove material. */
export function fillThreadMilling(
  grid: DexelGrid, F: Float32Array, cx: number, cy: number,
  majorDiaMm: number, envelopeBottomMm: number,
): void {
  fillDisc(grid, F, cx, cy, majorDiaMm / 2, envelopeBottomMm, true);
}

/** Fill a flown roundover into F
 * (v428roundoverfly outer, v428pocketholeroundover
 * internal): on the wall side of the contour,
 * distance s — outside the top contour for an outer
 * edge, inside the opening for a pocket-top/hole
 * edge. In-band s<=R intended floor is design arc
 * zTop-R+sqrt(R^2-s^2) (exact straight cylinder and
 * sphere corner by Euclidean distance to contour).
 * Waste/ledge band R<s<=R+2rb intended floor is ball
 * envelope (corner-ledge removal / groove in the
 * pocket/hole air), capped zTop. Derived from
 * measured record, never moves. The other side of
 * the contour is untouched. */
export function fillRoundover(
  grid: DexelGrid, F: Float32Array, loop: Loop, finePts: Pt[],
  radiusMm: number, ballDiaMm: number, passes: number, zTopMm: number,
  inside = false,
  radiusBit?: { radius_mm: number; dia_mm: number },
  edge?: string,
  partial?: PartialRoundoverSpan,
): void {
  const { nx, pitchMm: pitch, x0, y0 } = grid;
  if (!(radiusMm > 0)) return;
  const floorEdge = edge === "pocket_floor" || edge === "island_base";
  if (!radiusBit && (!(ballDiaMm > 0) || passes < (floorEdge ? 1 : 2))) return;
  const bandMm = radiusBit
    ? (roundoverGrooveReachMm({
        radius_mm: radiusMm, route: "radius-bit", radius_bit: radiusBit,
      }) ?? radiusMm)
    : floorEdge
      ? radiusMm + ballDiaMm / 2
      : radiusMm + ballDiaMm;
  const index = simLoopIndex(loop.segs, bandMm);
  let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity;
  for (const p of finePts) {
    xLo = Math.min(xLo, p.x); xHi = Math.max(xHi, p.x);
    yLo = Math.min(yLo, p.y); yHi = Math.max(yHi, p.y);
  }
  const [i0, i1] = colsInSpan(grid, xLo - bandMm, xHi + bandMm);
  const [j0, j1] = rowsInSpan(grid, yLo - bandMm, yHi + bandMm);
  for (let j = j0; j <= j1; j++) {
    const y = y0 + (j + 0.5) * pitch;
    const crossings = loopRowCrossings(finePts, y);
    const row = j * nx;
    for (let i = i0; i <= i1; i++) {
      if (i < 0 || i >= nx) continue;
      const x = x0 + (i + 0.5) * pitch;
      if (edge === "island_top" && insideCrossings(crossings, x)) {
        // Island top face interior: intended floor is the
        // island top (below stock top) — no other layer
        // fills it (the pocket fill treats the island as
        // a hole).
        const idx = row + i;
        if (zTopMm < F[idx]) F[idx] = zTopMm;
        continue;
      }
      if (insideCrossings(crossings, x) !== inside) continue;
      // Partial span (v428partialinternalroundover):
      // design/envelope coordinate is distance to the
      // measured span, never the whole ring — the sharp
      // remainder keeps its intended floor.
      // Concave partial span (v428partialfloorisland):
      // design arc only inside the measured span —
      // past a termination the sharp floor/wall stands
      // (pocket fill governs; the ball envelope there
      // never dips below the floor), so raising F to
      // the arc capsule would read the sharp floor as
      // gouge.
      const spanCoord = partial && floorEdge
        ? partialRoundoverSpanCoordMm(partial, { x, y })
        : null;
      if (spanCoord && !spanCoord.inSpan) continue;
      const d = spanCoord
        ? Math.max(0, spanCoord.sMm)
        : partial
          ? partialRoundoverSpanDistanceMm(partial, { x, y })
          : index?.capped({ x, y }, bandMm) ?? distToLoopExact({ x, y }, loop);
      if (d > bandMm) continue;
      // Horizontal sampling allowance: design arc and
      // ball envelope are near-vertical at s=R / groove
      // reach, where a pitch/2 column offset + arc-chord
      // sagitta (boundaryTol = 0.75 pitch, the global
      // check's wall band) translates to a large vertical
      // difference. Intended floor is the surface minimum
      // over that horizontal band, else sampled columns
      // at the wall tangent read as gouge.
      const delta = pitch * 0.75;
      if (floorEdge) {
        // Concave floor fillet (v428pocketfloorfillet):
        // contour is the pocket wall, s inward from it,
        // zTopMm = floor+R. Design arc in-band rises
        // from the floor to the wall tangent; intended
        // floor there is the arc (material below it is
        // the fillet — RAISE F over the pocket's sharp
        // floor fill, else a gouged fillet is invisible).
        // Beyond the arc the ball envelope over the flat
        // floor lowers F like any groove. Sampling
        // allowance: arc minimum over +/-0.75 pitch
        // (arc falls as s grows, so s+delta).
        const floorZ = zTopMm - radiusMm;
        const arc = (ss: number): number => ss <= radiusMm
          ? zTopMm - Math.sqrt(Math.max(0,
              radiusMm * radiusMm - (radiusMm - ss) * (radiusMm - ss)))
          : floorZ;
        const idx = row + i;
        if (d <= radiusMm) {
          const fl = arc(d + delta);
          if (fl > F[idx]) F[idx] = fl;
        } else {
          const env = Math.min(
            pocketFloorBallEnvelopeMm(Math.max(0, d - delta), radiusMm, ballDiaMm, passes, floorZ),
            pocketFloorBallEnvelopeMm(d + delta, radiusMm, ballDiaMm, passes, floorZ));
          if (Number.isFinite(env) && env < F[idx]) F[idx] = env;
        }
        continue;
      }
      const surface = (ss: number): number => ss <= radiusMm
        ? zTopMm - radiusMm + Math.sqrt(Math.max(0, radiusMm * radiusMm - ss * ss))
        : radiusBit
          ? roundoverRadiusBitEnvelopeMm(
              ss, radiusMm, radiusBit.radius_mm, radiusBit.dia_mm, zTopMm,
            )
          : roundoverBallEnvelopeMm(ss, radiusMm, ballDiaMm, passes, zTopMm);
      const fl = Math.min(surface(Math.max(0, d - delta)), surface(d + delta));
      if (!Number.isFinite(fl)) continue;
      const idx = row + i;
      if (fl < F[idx]) F[idx] = fl;
    }
  }
}

/** The x-interval of a toolpath segment's capsule (the segment
 * dilated by R) on the horizontal line y = cy, or null when the
 * capsule does not reach that row. The interval's endpoints are
 * among the endpoint-disc and tube candidate x values; candidates
 * are kept only when they are really within R of the segment
 * (verified by direct distance), so the [min, max] of the kept
 * candidates IS the interval (the capsule's intersection with a
 * line is a single interval). */
export function capsuleRowInterval(
  p0: { x: number; y: number }, p1: { x: number; y: number },
  R: number, cy: number,
): Span | null {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const dd = dx * dx + dy * dy;
  const cand: number[] = [];
  for (const e of [p0, p1]) {
    const ddy = cy - e.y;
    // 1e-9 slack: at a row exactly R from an endpoint, ddy comes
    // out an epsilon over R in floating point (3.175000000000002
    // > 3.175) and the disc contributes nothing — and for a
    // horizontal segment the tube branch below is skipped
    // (dy = 0), so the whole row reads as no capsule at all
    // (eight_parts: a 672-column gouge along a through-cut's edge
    // row). The slack is far below any geometric tolerance.
    if (Math.abs(ddy) <= R + 1e-9) {
      const s = Math.sqrt(Math.max(0, R * R - ddy * ddy));
      cand.push(e.x - s, e.x + s);
    }
  }
  if (dy !== 0 && dd > 0) {
    const len = Math.sqrt(dd);
    const base = ((cy - p0.y) * dx) / dy;
    cand.push(p0.x + base - (R * len) / dy, p0.x + base + (R * len) / dy);
  }
  let lo = Infinity, hi = -Infinity;
  for (const x of cand) {
    if (distToSeg({ x, y: cy }, p0, p1) <= R + 1e-9) {
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
  }
  if (!Number.isFinite(lo)) return null;
  return [lo, hi];
}

/** Rasterise a toolpath polyline's capsule into F: every column
 * within R of the polyline gets F = min(F, value) — minus the
 * outline spans when `outside` is given (an outer profile's kerf
 * is outside the part outline only; the tool never cuts inside
 * it). `apply` chooses the combine (min for floors, max for tabs).
 * `expand` widens the capsule by half a column — host verifier
 * floor path only. The sim runs on the fine prepass grid while F
 * is rasterised on the stock grid, so a kerf edge can pass within
 * half a stock column of a stock column centre while the fine
 * block under it is fully inside the sweep — measured on kookabus
 * (P02_P02__THROUGH_CUT, EM0.50: the edge passes 0.0041 mm from
 * a stock centre, all four fine columns cut to 0, F = 22, one
 * false gouge column). Same pitch/2 convention as fillEvenOdd's
 * span expansion, and the same class as capsuleRowInterval's
 * 1e-9 slack (eight_parts' 672-column edge-row gouge).
 * The expansion is NOT the default: over-covering a floor is
 * one-sided-safe for the host verifier's global check (it allows
 * a column to read high, and its probes are inset R + 2*pitch
 * from walls, out of reach of the half-column widening), but the
 * kernel verifier's moveBasedF probes are sampled at move
 * endpoints — widening its F would expect cutting where the tool
 * never went and fails a probe (measured: machined/eight_parts/
 * two-sided each 1/20-1/12 probe failures with the expansion
 * on). Tabs ("max") are never expanded: a wider tab band would
 * raise the intended floor where the sim cut to the floor — a
 * false gouge. */
export function rasteriseCapsule(
  grid: DexelGrid, F: Float32Array,
  pts: { x: number; y: number }[], R: number, value: number,
  outside: Map<number, Span[]> | null,
  apply: "min" | "max",
  skipMask: Uint8Array | null = null,
  expand = false,
): void {
  if (pts.length < 2) return;
  const { nx, pitchMm: pitch, y0 } = grid;
  for (let k = 0; k + 1 < pts.length; k++) {
    const p0 = pts[k], p1 = pts[k + 1];
    const yLo = Math.min(p0.y, p1.y) - R;
    const yHi = Math.max(p0.y, p1.y) + R;
    const j0 = Math.max(0, Math.floor((yLo - y0) / pitch - 0.5));
    const j1 = Math.min(grid.ny - 1, Math.floor((yHi - y0) / pitch - 0.5));
    for (let j = j0; j <= j1; j++) {
      const cy = y0 + (j + 0.5) * pitch;
      const iv = capsuleRowInterval(p0, p1, R, cy);
      if (!iv) continue;
      // Expand the capsule interval by half a column before the
      // outline subtraction — host floor path only (see the doc
      // comment above: "expand" is false everywhere else).
      // The capsule interval, minus the outline spans (outer only).
      let spans: Span[] = [
        expand && apply === "min"
          ? [iv[0] - pitch / 2, iv[1] + pitch / 2]
          : iv,
      ];
      if (outside) {
        const cut = outside.get(j);
        if (cut) {
          const kept: Span[] = [];
          for (const [a, b] of spans) {
            let cur: Span[] = [[a, b]];
            for (const [s0, s1] of cut) {
              const next: Span[] = [];
              for (const [c0, c1] of cur) {
                if (s1 <= c0 || s0 >= c1) { next.push([c0, c1]); continue; }
                if (c0 < s0) next.push([c0, Math.min(c1, s0)]);
                if (c1 > s1) next.push([Math.max(c0, s1), c1]);
              }
              cur = next;
              if (!cur.length) break;
            }
            kept.push(...cur);
          }
          spans = kept;
        }
      }
      const row = j * nx;
      for (const [a, b] of spans) {
        const [i0, i1] = colsInSpan(grid, a, b);
        for (let i = i0; i <= i1; i++) {
          const idx = row + i;
          if (skipMask && skipMask[idx]) continue;
          if (apply === "min") {
            if (value < F[idx]) F[idx] = value;
          } else if (value > F[idx]) {
            F[idx] = value;
          }
        }
      }
    }
  }
}

/** Rasterise a capsule into a boolean mask (1 = covered). Same
 * row-wise sweep as rasteriseCapsule, without the outline
 * subtraction: the mask is only ever read where a tab capsule is,
 * and a tab capsule never extends inside the part outline (its
 * inner edge is the loop itself). */
export function rasteriseCapsuleMask(
  grid: DexelGrid, mask: Uint8Array,
  pts: { x: number; y: number }[], R: number,
): void {
  if (pts.length < 2) return;
  const { nx, pitchMm: pitch, y0 } = grid;
  for (let k = 0; k + 1 < pts.length; k++) {
    const p0 = pts[k], p1 = pts[k + 1];
    const yLo = Math.min(p0.y, p1.y) - R;
    const yHi = Math.max(p0.y, p1.y) + R;
    const j0 = Math.max(0, Math.floor((yLo - y0) / pitch - 0.5));
    const j1 = Math.min(grid.ny - 1, Math.floor((yHi - y0) / pitch - 0.5));
    for (let j = j0; j <= j1; j++) {
      const cy = y0 + (j + 0.5) * pitch;
      const iv = capsuleRowInterval(p0, p1, R, cy);
      if (!iv) continue;
      const [i0, i1] = colsInSpan(grid, iv[0], iv[1]);
      const row = j * nx;
      for (let i = i0; i <= i1; i++) mask[row + i] = 1;
    }
  }
}

// ---------------------------------------------------------------- verify

type LayerResult = {
  layer: string;
  operation: string | null;
  floor_mm: number | null;
  probes: number;
  failed: number;
  worst_mm: number;
  note: string | null;
  overcut_mm_per_side: number;
};

/** Verify a job's sim against the intended geometry,
 * in-process. Returns the CLI envelope: the verdict object
 * ({ok:true/false, error: null/"sim_mismatch"/"clamp_collision"/
 * "holder_collision", message, sim, timing, seek, layers,
 * global, counts}) — ok is the stock-match verdict (check A),
 * not just success. When the job carries placed clamps the
 * envelope also carries `clamp_collision` (the tool-cylinder
 * check, COa) and `verified` (check A AND check B AND no
 * clamp/holder collision); when the plan tools carry holder
 * dims it also carries `holder_collision` (the holder/shank
 * check, COb). A clamp/holder collision with matching stock
 * is ok:true, verified:false, error naming the collision.
 * On a named failure
 * or an internal error it returns the {ok:false, error,
 * message} envelope instead. On PASS it writes the delta log
 * (sim/delta.bin) into the job dir, as the subprocess did.
 * main() prints it; the CLI calls it directly. */
export function simVerifyEnvelope(jobDir: string, signal?: AbortSignal | null): Record<string, unknown> {
  // The delta log + snapshots stream to a temp dir during the
  // build (retaining the log cost 1.18 GB on Kookabus, the
  // snapshots another 294 MB); on a pass they rename into sim/,
  // on any other outcome the temp dir is removed — a present
  // log/snapshot still always belongs to a verified sim. A hard
  // kill can leave the temp dir behind; it is never read.
  const tmpSnapDir = join(jobDir, "sim", `.tmp-snap-${process.pid}`);
  const tmpDeltaPath = join(tmpSnapDir, "delta.bin");
  const snapshotIndex: { slice: number; move: number; file: string; bytes: number }[] = [];
  let snapshotsMoved = false;
  const cleanupTmpSnapshots = (): void => {
    if (!snapshotsMoved) rmSync(tmpSnapDir, { recursive: true, force: true });
  };
  try {
    const loaded = loadJobGeometry(jobDir);
    const job = loaded.job;
    // Inlay male plug (v428inlaypair): declared separate
    // plug stock — its ops are excluded from the female
    // stock sim (they would read as gouge in the female
    // solid) and counted by name in the envelope. No male
    // layer: simJob is the job itself, byte-identical path.
    const inlayMaleLayers = loaded.layers
      .filter((l) => l.inlay_role === "male")
      .map((l) => l.layer);
    const inlayMaleSet = new Set(inlayMaleLayers);
    const rawTp = job.toolpaths as { operations?: { layer?: unknown }[] } | undefined;
    const inlayExcludedOps = inlayMaleLayers.length
      ? (rawTp?.operations ?? []).filter(
          (o) => typeof o.layer === "string" && inlayMaleSet.has(o.layer),
        ).length
      : 0;
    const simJob: Record<string, unknown> = inlayMaleLayers.length
      ? {
          ...job,
          toolpaths: {
            ...(job.toolpaths as Record<string, unknown>),
            operations: (rawTp?.operations ?? []).filter(
              (o) => !(typeof o.layer === "string" && inlayMaleSet.has(o.layer)),
            ),
          },
        }
      : job;
    const prep: PreparedSim = prepareSim(simJob, loaded.bounds);
    const { grid, flat, tools } = prep;
    const pitch = prep.pitch.pitch_mm;
    const tol = pitch + 0.05;
    const t0 = performance.now();
    // V3.5: the sim runs chunk by chunk with the delta recorder —
    // the same sweep as simulateAll (the final grid is identical),
    // plus the delta log + checkpoints for seeking. The build stats
    // carry the sim timing (sim_ms below is the build time).
    mkdirSync(tmpSnapDir, { recursive: true });
    const deltaFd = openSync(tmpDeltaPath, "w+");
    let built: ReturnType<typeof buildSeekDataToSink>;
    try {
      built = buildSeekDataToSink(prep, {
        signal,
        onSnapshot: (snap) => {
          const file = snapshotFileName(snap.slice);
          const fd = openSync(join(tmpSnapDir, file), "w");
          try {
            serializeGridSnapshotTo((buf) => {
              let off = 0;
              while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off);
            }, snap, tierDigestFor(prep));
          } finally {
            closeSync(fd);
          }
          snapshotIndex.push({ slice: snap.slice, move: snap.move, file, bytes: snapshotBytes(snap.grid) });
        },
      }, {
        write: (buf) => {
          let off = 0;
          while (off < buf.length) off += writeSync(deltaFd, buf, off, buf.length - off);
        },
        writeAt: (buf, pos) => {
          let off = 0;
          while (off < buf.length) off += writeSync(deltaFd, buf, off, buf.length - off, pos + off);
        },
      });
    } finally {
      closeSync(deltaFd);
    }
    const seekStats = built.stats;
    // A SeekData shell for the section builders: header fields +
    // checkpoints + tier table, no retained slices/snapshots
    // (the checkpoint index's snapshots come from snapshotIndex).
    const seekData = {
      format: 2 as const,
      nx: built.grid.nx, ny: built.grid.ny, pitchMm: built.grid.pitchMm,
      topMm: built.grid.topMm, x0: built.grid.x0, y0: built.grid.y0,
      sliceCutSeconds: SLICE_CUT_SECONDS,
      checkpointCutSeconds: CHECKPOINT_CUT_SECONDS,
      moves: prep.flat.moves.length,
      totalSeconds: prep.flat.totalSeconds,
      slices: [],
      checkpoints: built.checkpoints,
      tierDigest: built.tierDigest,
      tierTable: built.tierTable,
      bytes: built.bytes,
      snapshots: [],
    };
    const simStats = { movesSimulated: seekStats.movesSimulated, loweredWrites: seekStats.loweredWrites };
    const simMs = performance.now() - t0;

    // The layer checks below read the sim's TOP heights from
    // prep.grid.heights — but buildSeekData simulates into the
    // pre-pass's interval grid (the slice manager's grid), NOT
    // prep.grid, so the heightfield stays at the stock top and
    // every probe fails (measured on the r3 container:
    // 6,615/6,617 probes above floor, gouge_columns 0 — the
    // signature of an unpopulated heightfield, not of a bad
    // sim). Materialise the final grid from the log itself
    // (seekTo to the end — the log IS the sim's record, so this
    // is a replay, not a re-sim) and sync the heights. This
    // also proves the log reproduces the sim before the layer
    // checks trust it.
    //
    // The replay grid is built from the log's own header
    // (§6.4: the header describes the sim/prepass grid), NOT
    // from the stock grid: whenever the chosen pitch is
    // coarsened (eight_parts, kookabus) the log's grid is
    // finer than the stock grid, and building the replay on
    // the stock grid overflows the tier table (RangeError at
    // tiers.set: 414 entries into 115 slots on eight_parts).
    // The probes below run on the stock grid, so the replayed
    // heights are mapped back (downsampled, max of the block)
    // when the grids differ; when they agree (container) the
    // heights copy across unchanged.
    const simGrid = createSimGrid(prep.stock, seekData.pitchMm, seekData.nx, seekData.ny);
    simGrid.tiers.set(seekData.tierTable);
    {
      // fineHeights (the replay grid's full heightfield) is dead
      // once the stock heights are synced — block-scoped so it
      // does not stay pinned through the F build + validation
      // (eight_parts: 102 MB). The replay streams the temp log
      // slice by slice (replayDeltaLog), never retaining it.
      const fd = openSync(tmpDeltaPath, "r");
      try {
        replayDeltaLog((buf, pos) => {
          let off = 0;
          while (off < buf.length) {
            const read = readSync(fd, buf, off, buf.length - off, pos + off);
            if (read === 0) throw new Error(`delta log is truncated at byte ${pos + off}`);
            off += read;
          }
        }, statSync(tmpDeltaPath).size, simGrid);
      } finally {
        closeSync(fd);
      }
      const fineHeights = gridToHeights(simGrid);
      grid.heights.set(
        simGrid.nx === grid.nx && simGrid.ny === grid.ny
          ? fineHeights
          : downsampleHeights(fineHeights, simGrid.nx, simGrid.ny, grid.nx, grid.ny),
      );
    }

    const tp = simJob.toolpaths as { operations: OpEntry[]; skipped: { layer: string; loop: number; reason: string }[]; step_overcut?: unknown };

    // Per-frame check A: a frame is one (setup, sheet) pair.
    // Per-setup (v428basepinadjudicate): a two-sided job's
    // side-A and side-B programs live in different frames
    // (side B mirrored through the flip datum), so
    // simulating/verdicting both setups in one grid + one F
    // superimposes mirror-image points: a side-A cut gouges
    // a side-B expectation wherever the frames overlap in
    // sheet coordinates (measured: rect side-B e2e, P01
    // side-A through-drill disc vs P02 mirrored side-B tab
    // strip, 318 false gouge columns worst 3 mm, side_b_sim
    // residual clean). Per-sheet (v428sheetsimsep): a
    // multi-sheet job's sheets share per-sheet coordinates,
    // so one grid + one F superimposes sheets at the same
    // XY — measured on two 60x40 plates, D10 drill depth 2
    // on sheet 1 vs depth 6 on sheet 2 at the same layout
    // XY: removing sheet 1's drill ops verified
    // ok/verified true (sheet 2's deeper drill covered
    // sheet 1's expectation in the merged heights, F, and
    // check-B overlay), and check B masked sheet 1's
    // pocket-corner extra the same way. When side-B
    // layers/ops or multiple sheets are present, heights
    // and F are built per frame (interval sim of that
    // frame's moves only, same grid/pitch mapping as the
    // merged replay above, one frame at a time so peak
    // memory stays one heights + one F) and every layer
    // probe + the global no-gouge check verdicts in its
    // own frame. The merged grid/seek log above is
    // unchanged (playback record); single-sheet one-sided
    // jobs take the identical path and envelope.
    type Setup = "A" | "B";
    // A bottom layer whose plan carries no side tag still
    // flies side B (every entry side B) — verdicting it
    // in frame A probes the cavity floor against side-A
    // heights (kookabus D9.90/D6.00 all probes failed).
    const entrySidesByLayer = new Map<string, unknown[]>();
    for (const op of tp.operations ?? []) {
      if (!entrySidesByLayer.has(op.layer)) entrySidesByLayer.set(op.layer, []);
      entrySidesByLayer.get(op.layer)!.push((op as { side?: unknown }).side);
    }
    const setupOfLayer = (l: { side?: string; layer?: string }): Setup => {
      if (l.side === "B") return "B";
      const es = l.layer ? entrySidesByLayer.get(l.layer) ?? [] : [];
      return es.length && es.every((s) => s === "B") ? "B" : "A";
    };
    const opSetup = (i: number): Setup =>
      (tp.operations[i] as { side?: unknown } | undefined)?.side === "B"
        ? "B" : "A";
    const perSetup = loaded.layers.some((l) => setupOfLayer(l) === "B")
      && (tp.operations ?? []).some(
        (o) => (o as { side?: unknown }).side === "B");
    // Sheet assignment is canonical job.sheets[].parts (the
    // gcode sheetContexts rule): an operation/layer on no
    // sheet, a part on two sheets, or a layout sheet that
    // disagrees refuses by name — never superimposed into
    // another sheet's verdict, never dropped.
    const rawSheets = Array.isArray(job.sheets) ? job.sheets : [];
    const multiSheet = rawSheets.length > 1;
    const sheetOfPart = new Map<string, number>();
    const sheetIndexes: number[] = [];
    const layerByName = new Map(loaded.layers.map((l) => [l.layer, l]));
    if (multiSheet) {
      const unassigned = (what: string): never => fail(
        "sim_multi_sheet_unassigned",
        `${what} on a ${rawSheets.length}-sheet job — sim verify will not guess its sheet, drop it, or merge it into another sheet's verdict; re-plan the job`,
      );
      for (const raw of rawSheets) {
        const sheet = raw as { index?: unknown; parts?: unknown };
        if (typeof sheet.index !== "number" || !Number.isInteger(sheet.index)
          || !Array.isArray(sheet.parts)) {
          unassigned("a sheets[] entry carries no integer index / parts list");
        }
        const index = sheet.index as number;
        if (sheetIndexes.includes(index)) {
          unassigned(`sheet index ${index} is declared twice`);
        }
        sheetIndexes.push(index);
        for (const name of sheet.parts as unknown[]) {
          if (typeof name !== "string") {
            unassigned(`sheet ${index + 1} lists a non-string part`);
          }
          if (sheetOfPart.has(name as string)) {
            unassigned(
              `part ${name} is assigned to both sheet ${sheetOfPart.get(name as string)! + 1} and sheet ${index + 1}`,
            );
          }
          sheetOfPart.set(name as string, index);
        }
      }
      for (const entry of (job.layout ?? []) as { name?: unknown; sheet?: unknown }[]) {
        if (typeof entry.name === "string" && typeof entry.sheet === "number"
          && sheetOfPart.get(entry.name) !== entry.sheet) {
          unassigned(
            `layout places part ${entry.name} on sheet ${entry.sheet + 1} but sheets[] assigns it to ${sheetOfPart.has(entry.name) ? `sheet ${sheetOfPart.get(entry.name)! + 1}` : "no sheet"}`,
          );
        }
      }
      for (const l of loaded.layers) {
        if (l.part === null || !sheetOfPart.has(l.part)) {
          unassigned(
            `layer ${l.layer} (part ${JSON.stringify(l.part)}) is assigned to no sheet`,
          );
        }
      }
      for (const op of tp.operations ?? []) {
        const layer = layerByName.get(op.layer);
        if (!layer || layer.part === null || !sheetOfPart.has(layer.part)) {
          unassigned(
            `toolpath operation on layer ${JSON.stringify(op.layer)} is assigned to no sheet`,
          );
        }
      }
      sheetIndexes.sort((a, b) => a - b);
    }
    type Frame = { setup: Setup; sheet: number | null; key: string };
    const frameKey = (setup: Setup, sheet: number | null): string =>
      `${setup}:${sheet ?? ""}`;
    const sheetOfLayer = (l: { part: string | null }): number | null =>
      multiSheet && l.part !== null ? sheetOfPart.get(l.part) ?? null : null;
    const frameOfLayer = (l: { side?: string; part: string | null }): Frame => {
      const setup = setupOfLayer(l);
      const sheet = sheetOfLayer(l);
      return { setup, sheet, key: frameKey(setup, sheet) };
    };
    const opFrame = (i: number): Frame => {
      const setup = opSetup(i);
      const layer = layerByName.get(tp.operations[i]?.layer ?? "");
      const sheet = layer ? sheetOfLayer(layer) : null;
      return { setup, sheet, key: frameKey(setup, sheet) };
    };
    const perFrame = perSetup || multiSheet;
    const frames: Frame[] = [];
    if (!perFrame) {
      frames.push({ setup: "A", sheet: null, key: frameKey("A", null) });
    } else {
      const seen = new Map<string, Frame>();
      const addFrame = (f: Frame): void => {
        if (!seen.has(f.key)) seen.set(f.key, f);
      };
      for (const l of loaded.layers) addFrame(frameOfLayer(l));
      (tp.operations ?? []).forEach((_, i) => addFrame(opFrame(i)));
      frames.push(...[...seen.values()].sort((a, b) =>
        a.setup === b.setup
          ? (a.sheet ?? -1) - (b.sheet ?? -1)
          : a.setup === "A" ? -1 : 1));
    }
    const mergedHeights: Float32Array | null = perFrame
      ? Float32Array.from(grid.heights) : null;
    const heightsForFrame = (frame: Frame): Float32Array => {
      const opRemap = new Map<number, number>();
      const operations = flat.operations.filter((op) => {
        if (opFrame(op.index).key !== frame.key) return false;
        opRemap.set(op.index, opRemap.size);
        return true;
      });
      const moves = flat.moves
        .filter((m) => opRemap.has(m.opIndex))
        .map((m, i) => ({ ...m, index: i, opIndex: opRemap.get(m.opIndex)! }));
      const subFlat: FlatToolpaths = {
        moves, operations,
        totalSeconds: flat.totalSeconds,
        clearanceZ: flat.clearanceZ,
        timeAtMoveStart: flat.timeAtMoveStart,
      };
      const frameGrid = createSimGrid(
        prep.stock, seekData.pitchMm, seekData.nx, seekData.ny);
      simulateRangeIntervals(
        frameGrid, subFlat, tools, 0, moves.length, null, signal);
      const fine = gridToHeights(frameGrid);
      return frameGrid.nx === grid.nx && frameGrid.ny === grid.ny
        ? fine
        : downsampleHeights(fine, frameGrid.nx, frameGrid.ny, grid.nx, grid.ny);
    };
    // Per-sheet check-A verdicts for the envelope (multi-
    // sheet only; single-sheet carries no sheet_sim section).
    type SheetStat = {
      sheet: number; gougeColumns: number; boundaryColumns: number;
      worstGougeMm: number; probes: number; failedProbes: number;
    };
    const sheetStats = new Map<number, SheetStat>(
      sheetIndexes.map((sheet) => [sheet, {
        sheet, gougeColumns: 0, boundaryColumns: 0,
        worstGougeMm: 0, probes: 0, failedProbes: 0,
      }]),
    );

    // Intended-floor map F (init = stock top: uncovered = uncut).
    // Rebound fresh per frame in the frame loop below.
    let F = new Float32Array(grid.heights.length);
    F.fill(grid.topMm);
    let currentFrame: Frame = frames[0]!;
    const entriesByLayer = new Map<string, OpEntry[]>();
    for (const op of tp.operations ?? []) {
      if (!entriesByLayer.has(op.layer)) entriesByLayer.set(op.layer, []);
      entriesByLayer.get(op.layer)!.push(op);
    }
    const skippedByLayer = new Map<string, Set<number>>();
    for (const s of tp.skipped ?? []) {
      // island_too_small / island_clip_unresolved record a
      // dropped island contour/run on a loop that IS cut —
      // treating the outer as skipped leaves F at stock
      // top over the whole pocket and reads the cut as
      // gouge (kookabus cavity D9.90, 1.9M columns).
      if (s.reason === "island_too_small" ||
          s.reason === "island_clip_unresolved") continue;
      if (!skippedByLayer.has(s.layer)) skippedByLayer.set(s.layer, new Set());
      skippedByLayer.get(s.layer)!.add(s.loop);
    }

    // B24 overcut map (layer -> mm/side) from the chosen plan: a
    // pocket the planner overcut must have its intended-floor map
    // built from the overcut loops, or the global no-gouge check
    // reads the deliberate overcut as gouge. Pre-B24 plans carry
    // no overcut field (undefined -> 0).
    const overcutByLayer = new Map<string, number>();
    {
      const plan = job.tool_plan as
        | { chosen?: unknown; plans?: { id?: unknown; layers?: { layer?: unknown; overcut_mm_per_side?: unknown }[] }[] }
        | undefined;
      const chosenPlan = (plan?.plans ?? []).find((p) => p.id === plan?.chosen);
      for (const l of chosenPlan?.layers ?? []) {
        const o = typeof l.overcut_mm_per_side === "number" ? l.overcut_mm_per_side : 0;
        if (typeof l.layer === "string" && o > 0) overcutByLayer.set(l.layer, o);
      }
    }

    // F13 step-overcut layer infos (see applyDeclaredStepOvercut):
    // closed, non-skipped loops per layer, floor = the layer's
    // z_bottom. Built once; the pocket branch applies the declared
    // excuse right after its own fill, mirroring B24 — later layers
    // (the into profile's kerf/tab pass, a deeper pocket's fill)
    // still overwrite F where their own intended floor rules.
    const stepOvercutLayers: StepOvercutLayerInfo[] = loaded.layers.map((l) => {
      const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
      return {
        layer: l.layer, operation: l.operation, part: l.part,
        floorMm: l.z_bottom_mm,
        loops: l.loops.filter((loop, li) => loop.closed && !skipped.has(li)),
      };
    });

    const results: LayerResult[] = new Array(loaded.layers.length);
    let totalProbes = 0, totalFailed = 0;
    // B24: the overcut walls (the offset loops F was built from)
    // are walls too — the boundary excuse must know them, or the
    // chord-vs-chord disagreement at the offset wall flags the
    // knife-edge columns as gouge (real_container step pocket:
    // 10 columns within 0.01 mm of the offset wall, cut 1.5 mm
    // below an F that says uncut). Collected during the F build,
    // consumed by the global check's boundary set below.
    const overcutWalls: { pts: Pt[]; frame: string }[] = [];
    // Step-overcut excuse regions are frame-bound too: a
    // declared into region from another frame must not
    // lower this frame's F (same cross-frame rule as above).
    const frameByLayerName = new Map(
      loaded.layers.map((l) => [l.layer, frameOfLayer(l).key]));
    const stepOvercutLayersFor = (frame: Frame): StepOvercutLayerInfo[] =>
      perFrame
        ? stepOvercutLayers.filter(
            (l) => frameByLayerName.get(l.layer) === frame.key)
        : stepOvercutLayers;
    // Global no-gouge aggregates across frames (the check
    // itself runs per frame at the end of the frame loop).
    const sagitta = pitch / 4;
    const boundaryTol = sagitta + pitch / 2;
    let gougeColumns = 0;
    let boundaryColumns = 0;
    let worstGouge = 0;
    const gougeSample: string[] = [];
    let gougeSeen = 0;

    for (const frame of frames) {
      currentFrame = frame;
      if (perFrame) grid.heights.set(heightsForFrame(frame));
      F = new Float32Array(grid.heights.length);
      F.fill(grid.topMm);
      const sheetStat = frame.sheet !== null
        ? sheetStats.get(frame.sheet) : undefined;
      for (const [layerIndex, jl] of loaded.layers.entries()) {
        if (frameOfLayer(jl).key !== frame.key) continue;
        // Cancellation lands per layer (V4.10 slice C) — the
        // sweep itself checks every 1024 moves via simulateRange.
        throwIfCancelled(signal);
        const entries = entriesByLayer.get(jl.layer) ?? [];
        const skipped = skippedByLayer.get(jl.layer) ?? new Set<number>();
        const res: LayerResult = {
          layer: jl.layer, operation: entries[0]?.operation ?? jl.operation ?? null,
          floor_mm: null, probes: 0, failed: 0, worst_mm: 0, note: null,
          overcut_mm_per_side: overcutByLayer.get(jl.layer) ?? 0,
        };
        results[layerIndex] = res;
        if (!entries.length) {
          res.note = inlayMaleSet.has(jl.layer)
            ? "inlay male plug — declared separate plug stock, ops excluded from the female stock sim (see inlay_pair_sim)"
            : "no toolpaths entries — must stay uncut (the global check enforces it)";
          continue;
        }
        const floor = Math.min(...entries.map((e) => e.z_bottom_mm));
        res.floor_mm = floor;
        const op = entries[0].operation;
        const loopPts = jl.loops.map((loop) => loopPoints(loop));
        // Fine-sampled loops for the F build (fill + outline spans):
        // the chord polygon must track the true loop to a sagitta,
        // not to 5 deg, or the wall band is mis-covered (see
        // loopPointsFine). Probes keep the 5-deg points — their inset
        // (R + 2*pitch) dwarfs the sampling error.
        const loopPtsFineList = jl.loops.map((loop) => loopPointsFine(loop, pitch));
        // Tool radii across the layer's entries (rough + finish may
        // differ — the smallest defines what is reachable).
        let rMin = Infinity;
        for (const e of entries) {
          const t = tools.get(e.tool_id);
          if (t) rMin = Math.min(rMin, t.radiusMm);
        }
        if (!Number.isFinite(rMin)) {
          fail("tool_unknown", `layer ${jl.layer} uses a tool with no resolved profile`);
        }

        // Dogbone/T-bone relief (v428dogbonerelief): a
        // hostile plan record fails by name and declares
        // no disc; a validated record declares exactly
        // its discs at the host floor (relief material is
        // declared removal — anything beyond still reads
        // as gouge) and probes the corner wedge the
        // square mating corner seats into.
        if (jl.dogbone_hostile) {
          fail("dogbone_record_missing",
            `layer ${jl.layer}: dogbone relief record is missing/hostile (${jl.dogbone_hostile}) — refusing to declare a guessed relief disc; re-plan from the STEP`);
        }
        if (jl.dogbone) {
          const reliefR = jl.dogbone.record.tool_dia_mm / 2;
          for (const c of jl.dogbone.record.corners) {
            fillDisc(grid, F, c.centre_mm[0], c.centre_mm[1], reliefR, floor, true);
            const bis = [
              c.wall_dirs_mm[0][0] + c.wall_dirs_mm[1][0],
              c.wall_dirs_mm[0][1] + c.wall_dirs_mm[1][1],
            ];
            const bl = Math.hypot(bis[0], bis[1]) || 1;
            const probes: Pt[] = [
              { x: c.centre_mm[0], y: c.centre_mm[1] },
              {
                x: c.corner_mm[0] + (c.centre_mm[0] - c.corner_mm[0]) * 0.25,
                y: c.corner_mm[1] + (c.centre_mm[1] - c.corner_mm[1]) * 0.25,
              },
              {
                x: c.corner_mm[0] + (bis[0] / bl) * reliefR * 0.3,
                y: c.corner_mm[1] + (bis[1] / bl) * reliefR * 0.3,
              },
            ];
            for (const probe of probes) {
              const h = heightAt(grid, probe.x, probe.y);
              res.probes++;
              if (h > floor + tol) {
                res.failed++;
                if (h - floor > res.worst_mm) res.worst_mm = h - floor;
              }
            }
          }
          if (jl.dogbone.record.corners.length) {
            res.note = `dogbone_relief: ${jl.dogbone.record.corners.length} declared relief disc(s) at the host floor`;
          }
        }

        if (op === "pocket" && (jl.trochoidalslot_hostile || jl.trochoidalslot)) {
          // Trochoidal slot (v428trochoidalslot): hostile
          // record / wrong tool / moves outside the slot
          // or below the floor fail by name; the pocket
          // void declaration below is the slot volume.
          const rec = jl.trochoidalslot;
          if (jl.trochoidalslot_hostile || !rec) {
            fail("trochoidalslot_record_missing",
              `trochoidalslot layer ${jl.layer}: ${jl.trochoidalslot_hostile ?? "no usable est.trochoidalslot record"} — refusing to declare guessed loops; re-plan from the STEP`);
          } else {
            const entry = entries[0];
            const tool = entry ? tools.get(entry.tool_id) : undefined;
            if (!tool || Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.05) {
              fail("trochoidalslot_tool_mismatch",
                `layer ${jl.layer} trochoidalslot record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill"} — the verifier checks the recorded endmill, never a substituted tool`);
            } else {
              const rt = rec.tool_dia_mm / 2;
              let bad = "";
              let feedCount = 0;
              for (const e of entries) {
                for (const m of e.moves) {
                  if (m.t !== "feed" && m.t !== "arc") continue;
                  feedCount++;
                  const p = (m as { end?: { x: number; y: number; z: number } }).end ??
                    (m as unknown as { x: number; y: number; z: number });
                  if (p.z < floor - 0.05) {
                    bad = `move z ${p.z} below slot floor ${floor}`;
                    break;
                  }
                  if (p.z <= floor + rec.slot_depth_mm + 0.05 &&
                      !rec.slots_mm.some((r) =>
                        p.x >= r[0] + rt - 0.05 && p.x <= r[2] - rt + 0.05 &&
                        p.y >= r[1] + rt - 0.05 && p.y <= r[3] - rt + 0.05)) {
                    bad = `move (${p.x},${p.y},${p.z}) outside the slot walls`;
                    break;
                  }
                }
                if (bad) break;
              }
              if (!bad && feedCount < rec.loop_count * rec.level_count) {
                bad = `${feedCount} feed moves for ${rec.loop_count} loops x ${rec.level_count} levels`;
              }
              if (bad) {
                fail("trochoidalslot_moves_mismatch",
                  `layer ${jl.layer} trochoidal moves do not match the record: ${bad} — re-plan from the STEP`);
              } else {
                res.note = `trochoidalslot: slot ${rec.slot_length_mm}x${rec.slot_width_mm} depth ${rec.slot_depth_mm}, ${rec.loop_count} loops at pitch ${rec.actual_pitch_mm} mm, radial engagement ${rec.engagement_pct.toFixed(1)}% vs full-width 100%, recorded endmill declared from the validated record`;
              }
            }
          }
        }
        if (op === "pocket" && (jl.rampentry_hostile || jl.rampentry)) {
          // Ramp entry (v428rampentry): hostile record
          // / wrong tool / moves outside the pocket,
          // below the floor, or descending run not at
          // the recorded angle fail by name; the pocket
          // void declaration below is the pocket volume.
          const rec = jl.rampentry;
          if (jl.rampentry_hostile || !rec) {
            fail("rampentry_record_missing",
              `rampentry layer ${jl.layer}: ${jl.rampentry_hostile ?? "no usable est.rampentry record"} — refusing to declare a guessed entry; re-plan from the STEP`);
          } else {
            const entry = entries[0];
            const tool = entry ? tools.get(entry.tool_id) : undefined;
            if (!tool || Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.05) {
              fail("rampentry_tool_mismatch",
                `layer ${jl.layer} rampentry record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill"} — the verifier checks the recorded endmill, never a substituted tool`);
            } else {
              const rt = rec.tool_dia_mm / 2;
              let bad = "";
              let feedCount = 0;
              let descLen = 0;
              let descDz = 0;
              for (const e of entries) {
                let prev: { x: number; y: number; z: number } | null = null;
                for (const m of e.moves) {
                  const p = (m as { end?: { x: number; y: number; z: number } }).end ??
                    (m as unknown as { x: number; y: number; z: number });
                  if (m.t === "feed" || m.t === "arc") {
                    feedCount++;
                    if (p.z < floor - 0.05) {
                      bad = `move z ${p.z} below pocket floor ${floor}`;
                      break;
                    }
                    if (p.z <= floor + rec.pocket_depth_mm + 0.05 &&
                        !rec.pockets_mm.some((r) =>
                          p.x >= r[0] + rt - 0.05 && p.x <= r[2] - rt + 0.05 &&
                          p.y >= r[1] + rt - 0.05 && p.y <= r[3] - rt + 0.05)) {
                      bad = `move (${p.x},${p.y},${p.z}) outside the pocket walls`;
                      break;
                    }
                    if (prev) {
                      const dxy = Math.hypot(p.x - prev.x, p.y - prev.y);
                      const dz = p.z - prev.z;
                      if (dxy > 1e-6 && dz < -1e-9) {
                        descLen += dxy;
                        descDz += -dz;
                      }
                    }
                  }
                  prev = p;
                }
                if (bad) break;
              }
              if (!bad && feedCount < rec.entry_count * rec.ring_count) {
                bad = `${feedCount} feed moves for ${rec.entry_count} entries x ${rec.ring_count} rings`;
              }
              if (!bad && (Math.abs(descLen - rec.total_entry_length_mm) >
                    Math.max(1, rec.total_entry_length_mm * 0.02) ||
                  Math.abs(descDz - rec.pocket_depth_mm *
                    rec.pockets_mm.length) > 0.1)) {
                bad = `descending entry run ${descLen.toFixed(2)} mm / ` +
                  `${descDz.toFixed(2)} mm drop != record total entry ` +
                  `${rec.total_entry_length_mm} mm at angle ` +
                  `${rec.angle_deg} deg`;
              }
              if (bad) {
                fail("rampentry_moves_mismatch",
                  `layer ${jl.layer} ramp entry moves do not match the record: ${bad} — re-plan from the STEP`);
              } else {
                res.note = `rampentry: pocket ${rec.pocket_length_mm}x${rec.pocket_width_mm} depth ${rec.pocket_depth_mm}, ramp angle ${rec.angle_deg} deg over entry run ${rec.entry_length_mm} mm x ${rec.entry_count} entries, axial ${rec.axial_per_dia_mm} mm per tool-dia vs plunge ${rec.plunge_angle_deg} deg, recorded endmill declared from the validated record`;
              }
            }
          }
        }
        if (op === "pocket" && (jl.plungeroughing_hostile || jl.plungeroughing)) {
          // Plunge roughing (v428plungeroughing):
          // hostile record / wrong tool / moves outside
          // the pocket, below the floor, plunge grid not
          // first at the measured inset/allowance, or
          // finish not after the grid fail by name; the
          // pocket void declaration below is the pocket
          // volume.
          const rec = jl.plungeroughing;
          if (jl.plungeroughing_hostile || !rec) {
            fail("plungeroughing_record_missing",
              `plungeroughing layer ${jl.layer}: ${jl.plungeroughing_hostile ?? "no usable est.plungeroughing record"} — refusing to declare a guessed grid; re-plan from the STEP`);
          } else {
            const entry = entries[0];
            const tool = entry ? tools.get(entry.tool_id) : undefined;
            if (!tool || Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.05) {
              fail("plungeroughing_tool_mismatch",
                `layer ${jl.layer} plungeroughing record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill"} — the verifier checks the recorded endmill, never a substituted tool`);
            } else {
              const rt = rec.tool_dia_mm / 2;
              const plungeZ = floor + rec.floor_allowance_mm;
              let bad = "";
              let plungeBottoms = 0;
              if (entries.length < rec.finish_level_count + 2) {
                bad = `${entries.length} entries for plunge grid + ` +
                  `${rec.finish_level_count} finish levels + floor raster`;
              }
              for (let ei = 0; ei < entries.length && !bad; ei++) {
                const e = entries[ei]!;
                let prev: { x: number; y: number; z: number } | null = null;
                for (const m of e.moves) {
                  const p = (m as { end?: { x: number; y: number; z: number } }).end ??
                    (m as unknown as { x: number; y: number; z: number });
                  if (m.t === "feed" || m.t === "arc") {
                    if (p.z < floor - 0.05) {
                      bad = `move z ${p.z} below pocket floor ${floor}`;
                      break;
                    }
                    if (p.z <= floor + rec.pocket_depth_mm + 0.05 &&
                        !rec.pockets_mm.some((r) =>
                          p.x >= r[0] + rt - 0.05 && p.x <= r[2] - rt + 0.05 &&
                          p.y >= r[1] + rt - 0.05 && p.y <= r[3] - rt + 0.05)) {
                      bad = `move (${p.x},${p.y},${p.z}) outside the pocket walls`;
                      break;
                    }
                    if (ei === 0) {
                      // Plunge grid first: axial feeds
                      // only, bottoms at floor + floor
                      // allowance, centres inset tool
                      // radius + wall allowance.
                      if (prev && Math.hypot(p.x - prev.x, p.y - prev.y) > 0.01) {
                        bad = `plunge grid feed to (${p.x},${p.y}) is not axial`;
                        break;
                      }
                      if (Math.abs(p.z - plungeZ) <= 0.05) {
                        plungeBottoms++;
                        if (!rec.pockets_mm.some((r) =>
                            p.x >= r[0] + rec.grid_inset_mm - 0.05 &&
                            p.x <= r[2] - rec.grid_inset_mm + 0.05 &&
                            p.y >= r[1] + rec.grid_inset_mm - 0.05 &&
                            p.y <= r[3] - rec.grid_inset_mm + 0.05)) {
                          bad = `plunge centre (${p.x},${p.y}) inside the wall allowance`;
                          break;
                        }
                      } else if (p.z < plungeZ - 0.05) {
                        bad = `plunge z ${p.z} below floor + floor allowance ${plungeZ}`;
                        break;
                      }
                    }
                  }
                  prev = p;
                }
              }
              if (!bad && plungeBottoms !== rec.plunge_count) {
                bad = `${plungeBottoms} plunge bottoms at floor + ` +
                  `allowance for record plunge count ${rec.plunge_count}`;
              }
              if (!bad) {
                const last = entries[entries.length - 1]!;
                const lastMinZ = Math.min(...last.moves.map((m) =>
                  ((m as { end?: { z: number } }).end ??
                    (m as unknown as { z: number })).z));
                if (Math.abs(lastMinZ - floor) > 0.05) {
                  bad = `finish floor raster min z ${lastMinZ} != pocket floor ${floor}`;
                }
              }
              if (bad) {
                fail("plungeroughing_moves_mismatch",
                  `layer ${jl.layer} plunge roughing moves do not match the record: ${bad} — re-plan from the STEP`);
              } else {
                res.note = `plungeroughing: deep pocket ${rec.pocket_length_mm}x${rec.pocket_width_mm} depth ${rec.pocket_depth_mm}, plunge grid ${rec.grid_cols}x${rec.grid_rows} = ${rec.plunge_count} plunges at pitch ${rec.pitch_length_mm}x${rec.pitch_width_mm} mm overlap ${rec.overlap_mm} mm, wall allowance ${rec.wall_allowance_mm} mm / floor allowance ${rec.floor_allowance_mm} mm, finish after grid, recorded endmill declared from the validated record`;
              }
            }
          }
        }
        if (op === "pocket" && (jl.spiralfinish_hostile || jl.spiralfinish)) {
          // Spiral finish (v428spiralfinish): hostile
          // record / wrong tool / moves outside the
          // disc, below the floor, centre not crossed
          // once per level, or spiral travel not matching
          // the record fail by name; the pocket void
          // declaration below is the pocket volume.
          const rec = jl.spiralfinish;
          if (jl.spiralfinish_hostile || !rec) {
            fail("spiralfinish_record_missing",
              `spiralfinish layer ${jl.layer}: ${jl.spiralfinish_hostile ?? "no usable est.spiralfinish record"} — refusing to declare a guessed finish; re-plan from the STEP`);
          } else {
            const entry = entries[0];
            const tool = entry ? tools.get(entry.tool_id) : undefined;
            const wantKind = rec.tool_kind === "endmill" ? "flat" : "ball-nose";
            if (!tool || tool.kind !== wantKind ||
                Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.05) {
              fail("spiralfinish_tool_mismatch",
                `layer ${jl.layer} spiralfinish record names a ${rec.tool_kind} dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tool"} — the verifier checks the recorded tool, never a substituted tool`);
            } else {
              let bad = "";
              let feedCount = 0;
              let centreHits = 0;
              let travel = 0;
              for (const e of entries) {
                let prev: { x: number; y: number; z: number } | null = null;
                for (const m of e.moves) {
                  const p = (m as { end?: { x: number; y: number; z: number } }).end ??
                    (m as unknown as { x: number; y: number; z: number });
                  if (m.t === "feed" || m.t === "arc") {
                    feedCount++;
                    if (p.z < floor - 0.05) {
                      bad = `move z ${p.z} below pocket floor ${floor}`;
                      break;
                    }
                    if (p.z <= floor + rec.depth_mm + 0.05 &&
                        !rec.centres_mm.some(([cx, cy]) =>
                          Math.hypot(p.x - cx, p.y - cy) <=
                            rec.path_radius_mm + 0.05)) {
                      bad = `move (${p.x},${p.y},${p.z}) outside the disc wall`;
                      break;
                    }
                    if (rec.centres_mm.some(([cx, cy]) =>
                        Math.hypot(p.x - cx, p.y - cy) < 0.01)) {
                      centreHits++;
                    }
                    if (prev) {
                      travel += Math.hypot(p.x - prev.x, p.y - prev.y);
                    }
                    prev = p;
                  } else {
                    prev = null;
                  }
                }
                if (bad) break;
              }
              const wantCentre = rec.centres_mm.length * rec.level_count;
              if (!bad && centreHits !== wantCentre) {
                bad = `centre crossed ${centreHits} times, record ` +
                  `crosses once per disc per level (${wantCentre})`;
              }
              if (!bad && feedCount < wantCentre * 10) {
                bad = `${feedCount} feed moves for ${wantCentre} disc-levels`;
              }
              if (!bad && Math.abs(travel - rec.total_length_mm) >
                    Math.max(5, rec.total_length_mm * 0.03)) {
                bad = `spiral travel ${travel.toFixed(2)} mm != record ` +
                  `total length ${rec.total_length_mm} mm at stepover ` +
                  `${rec.stepover_mm} mm`;
              }
              if (bad) {
                fail("spiralfinish_moves_mismatch",
                  `layer ${jl.layer} spiral finish moves do not match the record: ${bad} — re-plan from the STEP`);
              } else {
                res.note = `spiralfinish: disc radius ${rec.radius_mm} depth ${rec.depth_mm}, ${rec.turns} turns at stepover ${rec.stepover_mm} mm, scallop ${rec.scallop_mm} mm vs raster ${rec.raster_scallop_mm} mm, reversals ${rec.spiral_reversals} vs raster ${rec.raster_reversals}, recorded ${rec.tool_kind} declared from the validated record`;
              }
            }
          }
        }
        if (op === "pocket" && (jl.flatlandfinish_hostile || jl.flatlandfinish)) {
          // Flatland finish (v428flatlandfinish):
          // hostile record / wrong tool / moves
          // outside a flat (walls not excluded), below
          // the floor, or raster travel not matching
          // the record fail by name; the pocket void
          // declaration below is the pocket volume.
          const rec = jl.flatlandfinish;
          if (jl.flatlandfinish_hostile || !rec) {
            fail("flatlandfinish_record_missing",
              `flatlandfinish layer ${jl.layer}: ${jl.flatlandfinish_hostile ?? "no usable est.flatlandfinish record"} — refusing to declare a guessed finish; re-plan from the STEP`);
          } else {
            const entry = entries[0];
            const tool = entry ? tools.get(entry.tool_id) : undefined;
            const wantKind = rec.tool_kind === "endmill" ? "flat" : "ball-nose";
            if (!tool || tool.kind !== wantKind ||
                Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.05) {
              fail("flatlandfinish_tool_mismatch",
                `layer ${jl.layer} flatlandfinish record names a ${rec.tool_kind} dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tool"} — the verifier checks the recorded tool, never a substituted tool`);
            } else {
              let bad = "";
              let feedCount = 0;
              let travel = 0;
              const rt = rec.tool_dia_mm / 2;
              for (const e of entries) {
                let prev: { x: number; y: number; z: number } | null = null;
                for (const m of e.moves) {
                  const p = (m as { end?: { x: number; y: number; z: number } }).end ??
                    (m as unknown as { x: number; y: number; z: number });
                  if (m.t === "feed" || m.t === "arc") {
                    feedCount++;
                    if (p.z < floor - 0.05) {
                      bad = `move z ${p.z} below flat floor ${floor}`;
                      break;
                    }
                    if (p.z <= floor + rec.depth_mm + 0.05 &&
                        !rec.flats_mm.some((r) =>
                          p.x >= r[0] + rt - 0.05 &&
                          p.x <= r[2] - rt + 0.05 &&
                          p.y >= r[1] + rt - 0.05 &&
                          p.y <= r[3] - rt + 0.05)) {
                      bad = `move (${p.x},${p.y},${p.z}) outside the flat wall exclusion (tool centre inset ${rt} mm, steep walls excluded)`;
                      break;
                    }
                    if (prev) {
                      travel += Math.hypot(p.x - prev.x, p.y - prev.y);
                    }
                    prev = p;
                  } else {
                    prev = null;
                  }
                }
                if (bad) break;
              }
              if (!bad && feedCount < rec.flats_mm.length * rec.level_count * 10) {
                bad = `${feedCount} feed moves for ${rec.flats_mm.length} flats x ${rec.level_count} levels`;
              }
              if (!bad && Math.abs(travel - rec.total_length_mm) >
                    Math.max(5, rec.total_length_mm * 0.03)) {
                bad = `raster travel ${travel.toFixed(2)} mm != record ` +
                  `total length ${rec.total_length_mm} mm at stepover ` +
                  `${rec.stepover_mm} mm`;
              }
              if (bad) {
                fail("flatlandfinish_moves_mismatch",
                  `layer ${jl.layer} flatland finish moves do not match the record: ${bad} — re-plan from the STEP`);
              } else {
                res.note = `flatlandfinish: terraced flat depth ${rec.depth_mm} of Z levels ${rec.z_levels_mm.join("/")}, ${rec.raster_rows} rows at stepover ${rec.stepover_mm} mm, cusp ${rec.scallop_mm} mm vs clearing cusp ${rec.clearing_scallop_mm} mm, wall exclusion ${rec.wall_exclusion_mm} mm steep-wall passes ${rec.steep_wall_passes}, recorded ${rec.tool_kind} declared from the validated record`;
              }
            }
          }
        }
        if (op === "profile" && (jl.leadinout_hostile || jl.leadinout)) {
          // Profile lead-in/out (v428leadinout): hostile
          // record / wrong tool / missing tangent arcs
          // fail by name; the profile kerf declaration
          // below is the wall volume, lead arcs ride
          // the waste.
          const rec = jl.leadinout;
          if (jl.leadinout_hostile || !rec) {
            fail("leadinout_record_missing",
              `leadinout layer ${jl.layer}: ${jl.leadinout_hostile ?? "no usable est.leadinout record"} — refusing to declare guessed lead arcs; re-plan from the STEP`);
          } else {
            const entry = entries[0];
            const tool = entry ? tools.get(entry.tool_id) : undefined;
            if (!tool || Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.05) {
              fail("leadinout_tool_mismatch",
                `layer ${jl.layer} leadinout record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill"} — the verifier checks the recorded endmill, never a substituted tool`);
            } else {
              let leadArcs = 0;
              for (const e of entries) {
                for (const m of e.moves) {
                  if (m.t !== "arc") continue;
                  const mm = m as unknown as { i?: number; j?: number };
                  if (typeof mm.i === "number" &&
                      typeof mm.j === "number" &&
                      Math.abs(Math.hypot(mm.i, mm.j) -
                        rec.lead_radius_mm) < 0.05) {
                    leadArcs++;
                  }
                }
              }
              // A lead-in arc must land on the measured
              // start (wall start + outward*tool radius).
              const tx = rec.start_mm[0] +
                rec.outward_mm[0] * rec.tool_dia_mm / 2;
              const ty = rec.start_mm[1] +
                rec.outward_mm[1] * rec.tool_dia_mm / 2;
              let landsOnStart = false;
              for (const e of entries) {
                for (const m of e.moves) {
                  if (m.t !== "arc") continue;
                  const mm = m as unknown as {
                    i?: number; j?: number; x?: number; y?: number;
                    end?: { x: number; y: number };
                  };
                  const ex = mm.end?.x ?? mm.x;
                  const ey = mm.end?.y ?? mm.y;
                  if (typeof mm.i === "number" &&
                      typeof mm.j === "number" &&
                      Math.abs(Math.hypot(mm.i, mm.j) -
                        rec.lead_radius_mm) < 0.05 &&
                      typeof ex === "number" &&
                      typeof ey === "number" &&
                      Math.hypot(ex - tx, ey - ty) < 0.1) {
                    landsOnStart = true;
                  }
                }
              }
              if (leadArcs < 2 || !landsOnStart) {
                fail("leadinout_moves_mismatch",
                  `layer ${jl.layer} tangent lead arcs do not match the record: ${leadArcs} arc move(s) at lead radius ${rec.lead_radius_mm} mm, expected lead-in + lead-out per traversal landing on the measured start — re-plan from the STEP`);
              } else {
                res.note = `leadinout: profile perimeter ${rec.perimeter_mm} depth ${rec.depth_mm}, tangent lead-in/lead-out arcs radius ${rec.lead_radius_mm} mm angle ${rec.lead_angle_deg} deg, overlap ${rec.overlap_mm} mm, tangent deviation 0 deg vs generic radial ${rec.generic_tangent_deviation_deg.toFixed(1)} deg, recorded endmill declared from the validated record`;
              }
            }
          }
        }
        if (op === "profile" && (jl.onionskin_hostile || jl.onionskin)) {
          // Onion-skin holding (v428onionskin): hostile
          // record / wrong tool / tabs also flown /
          // early sever / missing sever fail by name;
          // the profile kerf declaration below is the
          // wall volume, skin+sever ride the kerf.
          const rec = jl.onionskin;
          if (jl.onionskin_hostile || !rec) {
            fail("onionskin_record_missing",
              `onionskin layer ${jl.layer}: ${jl.onionskin_hostile ?? "no usable est.onionskin record"} — refusing to declare a guessed skin; re-plan from the STEP`);
          } else {
            const entry = entries[0];
            const tool = entry ? tools.get(entry.tool_id) : undefined;
            if (!tool || Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.05) {
              fail("onionskin_tool_mismatch",
                `layer ${jl.layer} onionskin record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill"} — the verifier checks the recorded endmill, never a substituted tool`);
            } else if (entries.some((e) => e.tabs !== null)) {
              fail("onionskin_tabs_conflict",
                `layer ${jl.layer} onionskin record replaces tabs but a profile entry also declares tabs — never both silently; re-plan from the STEP`);
            } else {
              const zBot = Math.min(...entries.map((e) => e.z_bottom_mm));
              const skinZ = zBot + rec.skin_mm;
              const minZOf = (e: typeof entries[number]) =>
                e.moves.length
                  ? Math.min(...e.moves.map((m) =>
                      (m as unknown as { z: number }).z))
                  : Infinity;
              const sever = entries[entries.length - 1]!;
              const early = entries.slice(0, -1)
                .some((e) => minZOf(e) < skinZ - 0.05);
              const skinReached = entries.slice(0, -1)
                .some((e) => Math.abs(minZOf(e) - skinZ) <= 0.05);
              if (entries.length < 2 || early || !skinReached ||
                  Math.abs(minZOf(sever) - zBot) > 0.05) {
                fail("onionskin_moves_mismatch",
                  `layer ${jl.layer} onionskin moves do not match the record: skin ${rec.skin_mm} mm at z ${skinZ.toFixed(2)}, sever last at z ${zBot.toFixed(2)} (entries ${entries.length}, early sever ${early}, skin reached ${skinReached}, sever min z ${minZOf(sever)}) — re-plan from the STEP`);
              } else {
                res.note = `onionskin: profile perimeter ${rec.perimeter_mm} depth ${rec.depth_mm}, skin ${rec.skin_mm} mm (profile depth ${rec.profile_depth_mm}), sever last at full depth ${rec.sever_depth_mm} increment ${rec.sever_increment_mm}, tabs replaced, recorded endmill declared from the validated record`;
              }
            }
          }
        }
        if (op === "pocket" || op === "facing") {
          // Fill the non-skipped closed loops (even-odd: islands
          // are holes automatically). A skipped loop stays uncut.
          // A facing layer fills its part outline with floor = the
          // part top (the entries' z_bottom_mm) — without this the
          // faced region keeps F = stock top and the sim (cut to
          // the part top) fails the global no-gouge check there.
          const polys: Pt[][] = [];
          // Facing centre path rides the outline, so the
          // disc overhangs into waste by the tool radius;
          // the intended floor covers that band too. With
          // the profile deferred to side B no A-frame kerf
          // covers it, and the band read as gouge at stock
          // top (kookabus facing P02/P03, ~1.18M columns).
          let rMax = 0;
          for (const e of entries) {
            const t = tools.get(e.tool_id);
            if (t) rMax = Math.max(rMax, t.radiusMm);
          }
          const overcut = Math.max(
            overcutByLayer.get(jl.layer) ?? 0,
            op === "facing" ? rMax : 0,
          );
          jl.loops.forEach((loop, li) => {
            if (!loop.closed || skipped.has(li)) return;
            if (overcut > 0) {
              // B24: the tool overcut this pocket's walls by
              // `overcut` per side, so the intended floor covers the
              // overcut region too — outer loops outward, island
              // loops (odd containment depth) inward. A loop the
              // offset degenerates (null) keeps its design shape, so
              // the job fails loudly on gouge, never silently.
              const depth = jl.loops.reduce(
                (n, other, oi) => n + (oi !== li && pointInPolygon(loopPts[li]![0]!.x, loopPts[li]![0]!.y, loopPts[oi]!) ? 1 : 0), 0);
              const shifted = offsetLoop(loop, depth % 2 === 1 ? -overcut : overcut);
              // The offset wall joins the boundary set (see
              // overcutWalls): a column within the boundary band of
              // the effective wall is a boundary column, exactly as
              // for a design wall.
              const shiftedPts = shifted ? loopPointsFine({ segs: shifted }, pitch) : loopPtsFineList[li]!;
              if (shifted) overcutWalls.push({ pts: shiftedPts, frame: frame.key });
              polys.push(shiftedPts);
            } else {
              polys.push(loopPtsFineList[li]!);
            }
          });
          fillEvenOdd(grid, F, polys, floor);
          // F13: a declared step overcut from this pocket lowers F
          // to this floor inside the deeper into region within
          // maxMm of the source loop (see applyDeclaredStepOvercut).
          if (op === "pocket") {
            applyDeclaredStepOvercut(grid, F, tp.step_overcut, {
              layer: jl.layer, operation: jl.operation, part: jl.part,
              floorMm: floor,
              loops: jl.loops.filter((loop, li) => loop.closed && !skipped.has(li)),
            }, stepOvercutLayersFor(frame));
          }
          if (!polys.length) {
            res.note = "all loops skipped — uncut by design (see toolpaths.skipped)";
            continue;
          }
          // Probes: interior points inset by R + 2*pitch from every
          // wall (outer + islands) — the tool centre can reach there,
          // so the floor must be reached. Cap 2000 per layer.
          // Floor-fillet band (bull-nose record or flown
          // pocket-floor roundover): probes inside the
          // band expect the arc, not the flat floor — the
          // ball/bull-nose shapes it after clearing, so
          // inset past the fillet radius.
          const floorRo = loaded.layers.find((x) =>
            (x.roundover?.edge === "pocket_floor" ||
              x.roundover?.edge === "island_base") &&
            Math.abs(x.z_bottom_mm - floor) <= 0.01);
          const inset = Math.max(
            rMin, jl.floor_fillet_radius_mm ?? 0,
            floorRo?.roundover
              ? floorRo.roundover.radius_mm +
                (floorRo.roundover.ball_dia_mm ?? 0) / 2
              : 0) + 2 * pitch;
          const cand: Pt[] = [];
          let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity;
          for (const poly of polys) for (const p of poly) {
            if (p.x < xLo) xLo = p.x; if (p.x > xHi) xHi = p.x;
            if (p.y < yLo) yLo = p.y; if (p.y > yHi) yHi = p.y;
          }
          const step = 0.5;
          const insetIndex = loopPts.map((pts) => simPolyIndex(pts, inset));
          for (let y = yLo + step / 2; y <= yHi; y += step) {
            const crossings = polys.map((poly) => loopRowCrossings(poly, y));
            for (let x = xLo + step / 2; x <= xHi; x += step) {
              const p = { x, y };
              let insideCount = 0;
              for (const xs of crossings) if (insideCrossings(xs, x)) insideCount++;
              if (insideCount % 2 === 0) continue;
              let ok = true;
              for (let li = 0; li < loopPts.length; li++) {
                const near = insetIndex[li]?.within(p, inset, true)
                  ?? distToLoop(p, loopPts[li]!) <= inset;
                if (near) { ok = false; break; }
              }
              if (ok) cand.push(p);
            }
          }
          const stride = Math.max(1, Math.ceil(cand.length / 2000));
          // Spiral/flatland finish (v428spiralfinish /
          // v428flatlandfinish): a recorded ball-nose
          // leaves the measured scallop/cusp above
          // the floor between passes — probes expect
          // floor + scallop, never the flat floor.
          const probeTol = tol + (jl.spiralfinish?.tool_kind === "ball-nose"
            ? jl.spiralfinish.scallop_mm
            : jl.flatlandfinish?.tool_kind === "ball-nose"
              ? jl.flatlandfinish.scallop_mm : 0);
          for (let k = 0; k < cand.length; k += stride) {
            const p = cand[k];
            const h = heightAt(grid, p.x, p.y);
            res.probes++;
            if (h > floor + probeTol) {
              res.failed++;
              if (h - floor > res.worst_mm) res.worst_mm = h - floor;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${floor.toFixed(2)} sim h=${h.toFixed(2)}`);
              }
            }
          }
          if (!res.probes) res.note = "no interior probe point fits (pocket too small for the tool to reach an inset point)";
        } else if (op === "drill" || op === "bore") {
          // Measured peck cycle (v428peckdrill): hostile
          // record / wrong tool / peck moves not matching
          // the recorded increment+count+retract fail by
          // name; the drill disc declaration below is the
          // hole volume either way.
          if (jl.peckdrill_hostile || jl.peckdrill) {
            const rec = jl.peckdrill;
            if (jl.peckdrill_hostile || !rec) {
              fail("peckdrill_record_missing",
                `peckdrill layer ${jl.layer}: ${jl.peckdrill_hostile ?? "no usable est.peckdrill record"} — refusing to declare a guessed cycle; re-plan from the STEP`);
            } else {
              const entry = entries[0];
              const tool = entry ? tools.get(entry.tool_id) : undefined;
              if (!tool || tool.kind !== "flat" ||
                  Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.05) {
                fail("peckdrill_tool_mismatch",
                  `layer ${jl.layer} peckdrill record names a drill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching drill"} — the verifier checks the recorded drill, never a substituted bore`);
              } else {
                // Peck bottoms per centre: feed moves at
                // the centre, count == peck_count, deepest
                // == floor, increments == recorded.
                const moves = entry.moves;
                for (const [cx, cy] of rec.centres_mm) {
                  const bottoms = moves
                    .filter((m) => {
                      const e = (m as { end?: { x: number; y: number; z: number } }).end ??
                        (m as unknown as { x: number; y: number; z: number });
                      return m.t === "feed" &&
                        Math.abs(e.x - cx) < 0.05 &&
                        Math.abs(e.y - cy) < 0.05;
                    })
                    .map((m) => ((m as { end?: { z: number } }).end ??
                      (m as unknown as { z: number })).z)
                    .sort((a, b) => b - a);
                  const openingZ = floor + rec.hole_depth_mm;
                  const want = Array.from(
                    { length: rec.peck_count },
                    (_, k) => k === rec.peck_count - 1
                      ? floor
                      : openingZ - (k + 1) * rec.peck_increment_mm);
                  if (bottoms.length !== want.length ||
                      bottoms.some((z, i) => Math.abs(z - want[i]!) > 0.05)) {
                    fail("peckdrill_cycle_mismatch",
                      `layer ${jl.layer} peck bottoms at (${cx},${cy}) are ${JSON.stringify(bottoms)} but the record measured ${rec.peck_count} pecks at increment ${rec.peck_increment_mm} mm to floor ${floor} — re-plan from the STEP`);
                    break;
                  }
                }
                res.note = `peckdrill: dia ${rec.hole_dia_mm} depth ${rec.hole_depth_mm} ratio ${rec.depth_ratio.toFixed(2)}, ${rec.peck_count} pecks at ${rec.peck_increment_mm} mm, retract ${rec.retract_mm} mm, recorded drill declared from the validated record`;
              }
            }
          }
          // Helical bore (v428helicalbore): hostile
          // record / wrong tool / arc moves not matching
          // the recorded pitch+revolutions+finish fail
          // by name; the bore disc declaration below is
          // the hole volume either way.
          if (jl.helicalbore_hostile || jl.helicalbore) {
            const rec = jl.helicalbore;
            if (jl.helicalbore_hostile || !rec) {
              fail("helicalbore_record_missing",
                `helicalbore layer ${jl.layer}: ${jl.helicalbore_hostile ?? "no usable est.helicalbore record"} — refusing to declare a guessed helix; re-plan from the STEP`);
            } else {
              const entry = entries[0];
              const tool = entry ? tools.get(entry.tool_id) : undefined;
              if (!tool ||
                  Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.05) {
                fail("helicalbore_tool_mismatch",
                  `layer ${jl.layer} helicalbore record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill"} — the verifier checks the recorded endmill, never a substituted drill`);
              } else {
                const arcs = entry.moves.filter((m) => m.t === "arc");
                const arcZ = arcs.map((m) =>
                  ((m as { end?: { z: number } }).end ??
                    (m as unknown as { z: number })).z);
                const wantArcs = rec.centres_mm.length *
                  rec.clearing_radii_mm.length *
                  (2 * rec.revolutions + 2);
                const finishArcs = arcZ.filter(
                  (z) => Math.abs(z - floor) < 0.01).length;
                // Per radius: last helix semicircle + 2
                // finish semicircles end at the floor.
                const wantFinish = rec.centres_mm.length *
                  rec.clearing_radii_mm.length * 3;
                const openingZ = floor + rec.bore_depth_mm;
                const firstDrop = arcZ.length
                  ? openingZ - arcZ[0]! : 0;
                const arcEnds = arcs.map((m) =>
                  (m as { end?: { x: number; y: number } }).end ??
                    (m as unknown as { x: number; y: number }));
                const centred = arcEnds.every((e) =>
                  rec.centres_mm.some(([cx, cy]) =>
                    rec.clearing_radii_mm.some((r) =>
                      Math.abs(Math.hypot(e.x - cx, e.y - cy) - r) <
                        0.05)));
                if (!centred || arcs.length !== wantArcs ||
                    finishArcs !== wantFinish ||
                    Math.abs(Math.min(...arcZ) - floor) > 0.01 ||
                    Math.abs(firstDrop -
                      rec.actual_pitch_mm / 2) > 0.05) {
                  fail("helicalbore_helix_mismatch",
                    `layer ${jl.layer} helicalbore arcs (${arcs.length} arcs, ${finishArcs} at floor ${floor}, first drop ${firstDrop.toFixed(3)} mm) do not match the record (${wantArcs} arcs, ${wantFinish} finish arcs, pitch ${rec.actual_pitch_mm} mm/rev x ${rec.revolutions} revolutions) — re-plan from the STEP`);
                }
                res.note = `helicalbore: dia ${rec.bore_dia_mm} depth ${rec.bore_depth_mm}, orbit radius ${rec.orbit_radius_mm} mm, pitch ${rec.actual_pitch_mm} mm/rev x ${rec.revolutions} revolutions + finish revolution, load proxy ${rec.load_proxy.toFixed(2)}, recorded endmill declared from the validated record`;
              }
            }
          }
          jl.loops.forEach((loop, li) => {
            if (!loop.closed || skipped.has(li)) return;
            const pts = loopPts[li];
            let cx = 0, cy = 0;
            for (const p of pts) { cx += p.x; cy += p.y; }
            cx /= pts.length; cy /= pts.length;
            let r = 0;
            for (const p of pts) r += Math.hypot(p.x - cx, p.y - cy);
            r /= pts.length;
            // expand=true: the host floor path (see fillDisc's doc
            // comment — the same pitch/2 convention as
            // rasteriseCapsule's expand on the profile-kerf path).
            fillDisc(grid, F, cx, cy, r, floor, true);
            // Probes: centre + 4 points at r/2.
            const probes: Pt[] = [
              { x: cx, y: cy },
              { x: cx + r / 2, y: cy }, { x: cx - r / 2, y: cy },
              { x: cx, y: cy + r / 2 }, { x: cx, y: cy - r / 2 },
            ];
            for (const p of probes) {
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > floor + tol) {
                res.failed++;
                if (h - floor > res.worst_mm) res.worst_mm = h - floor;
              }
            }
          });
          if (!res.probes) res.note = "all loops skipped — uncut by design (see toolpaths.skipped)";
        } else if (op === "vcarve") {
          // The intended surface is the V-groove: at a point inside a
          // non-skipped closed loop the floor is zTop − min(clearance /
          // tan(θ/2), hMax) — the depth rule (vcarveFloorMm), the same
          // surface the generator's centerline passes and flat clearing
          // cut. A skipped loop stays uncut (F keeps the stock top).
          // The layer's floor (res.floor_mm, the min entry bottom) is
          // only the flat's depth — the per-column floor is the groove
          // surface, so the probes below compare against the groove
          // floor at each probe point, not the flat.
          // The V-bit is the first entry whose tool resolves to one
          // (V4.25 F1: the flat-clearing entry carries an endmill, so
          // entries[0] is the V-bit only when the loop has a
          // centerline pass first — a pure-wide loop with a collapsed
          // offset puts the endmill raster first).
          const vbitEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "v-bit" && typeof t.angleDeg === "number";
          });
          const tool = vbitEntry ? tools.get(vbitEntry.tool_id) : undefined;
          if (!vbitEntry || !tool || tool.kind !== "v-bit" || typeof tool.angleDeg !== "number") {
            fail("tool_unknown", `layer ${jl.layer} uses a tool with no V-bit profile`);
          } else {
            const angleDeg = tool.angleDeg;
            const diaMm = tool.diameterMm;
            const zTop = vbitEntry.z_top_mm;
            jl.loops.forEach((loop, li) => {
              if (!loop.closed || skipped.has(li)) return;
              fillVCarve(
                grid, F, loop, loopPtsFineList[li]!, angleDeg, diaMm, zTop,
                jl.inlay_plug ? grid.topMm : undefined,
              );
            });
            // Probes: 0.5 mm lattice over the loops' bbox, inset 1 mm
            // from every wall (the wall band is the global check's
            // business — a probe on the wall reads the chord sagitta,
            // not the groove). Expected = the groove floor at the
            // probe's own clearance to its containing loop. Cap 2000
            // per layer, mirroring the pocket branch.
            const inset = 1;
            const cand: { p: Pt; floor: number }[] = [];
            let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity;
            for (const poly of loopPtsFineList) for (const p of poly) {
              if (p.x < xLo) xLo = p.x; if (p.x > xHi) xHi = p.x;
              if (p.y < yLo) yLo = p.y; if (p.y > yHi) yHi = p.y;
            }
            const step = 0.5;
            const exactIndex = jl.loops.map((loop) =>
              simLoopIndex(loop.segs, Math.max(inset, diaMm / 2)));
            for (let y = yLo + step / 2; y <= yHi; y += step) {
              const crossings = loopPtsFineList.map((poly) => loopRowCrossings(poly, y));
              for (let x = xLo + step / 2; x <= xHi; x += step) {
                const p = { x, y };
                let containing: number | null = null;
                for (let li = 0; li < jl.loops.length; li++) {
                  if (jl.loops[li]!.closed && !skipped.has(li) && insideCrossings(crossings[li]!, x)) {
                    containing = li;
                    break;
                  }
                }
                if (containing === null) continue;
                let ok = true;
                for (let li = 0; li < jl.loops.length; li++) {
                  if (!jl.loops[li]!.closed || skipped.has(li)) continue;
                  const near = exactIndex[li]?.within(p, inset, true)
                    ?? distToLoopExact(p, jl.loops[li]!) <= inset;
                  if (near) { ok = false; break; }
                }
                if (!ok) continue;
                const clearance = exactIndex[containing]?.capped(p, diaMm / 2)
                  ?? distToLoopExact(p, jl.loops[containing]!);
                cand.push({ p, floor: vcarveFloorMm(clearance, angleDeg, diaMm, zTop) });
              }
            }
            const stride = Math.max(1, Math.ceil(cand.length / 2000));
            for (let k = 0; k < cand.length; k += stride) {
              const { p, floor: expFloor } = cand[k]!;
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expFloor + tol) {
                res.failed++;
                if (h - expFloor > res.worst_mm) res.worst_mm = h - expFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${expFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            if (!res.probes) res.note = "no probe point fits (groove too narrow for a 1 mm wall inset)";
          }
        } else if (op === "chamfer") {
          // Flown edge chamfer (v428chamferdetect): the
          // intended surface is the design chamfer plane
          // outside the top contour plus the V-bit cone
          // groove in the waste (fillChamfer, from the
          // measured record + plan tool — never the moves).
          // Probes sit mid-band outside the contour against
          // the design surface. A missing record/tool fails
          // by name rather than passing uncut.
          const rec = jl.chamfer;
          const vbitEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "v-bit" && typeof t.angleDeg === "number";
          });
          const tool = vbitEntry ? tools.get(vbitEntry.tool_id) : undefined;
          if (!rec) {
            fail("chamfer_record_missing", `chamfer layer ${jl.layer} carries no usable est.chamfer_edge record`);
          } else if (!vbitEntry || !tool || tool.kind !== "v-bit" || typeof tool.angleDeg !== "number") {
            fail("tool_unknown", `layer ${jl.layer} uses a tool with no V-bit profile`);
          } else {
            const zTop = vbitEntry.z_top_mm;
            const chamferAngleDeg = tool.angleDeg;
            if (rec.partial) {
              // Partial span (v428partialarcchamfer): fill
              // + probes from the measured span record.
              // Probes inside the span expect the design
              // surface, at the endpoints the feathered
              // groove floor, and on the sharp remainder
              // the untouched top plane.
              const geom: PartialChamferGeom = {
                widthMm: rec.width_mm, heightMm: rec.height_mm,
                tipMarginMm: rec.tip_margin_mm, angleDeg: chamferAngleDeg,
                ...(rec.centre_mm ? { centreMm: rec.centre_mm } : {}),
                ...(rec.contour_radius_mm !== undefined
                  ? { contourRadiusMm: rec.contour_radius_mm }
                  : {}),
                ...(rec.wall_radius_mm !== undefined
                  ? { wallRadiusMm: rec.wall_radius_mm }
                  : {}),
                ...(rec.ring ? { ring: rec.ring } : {}),
              };
              const span = rec.partial;
              const loop = jl.loops.find((l, li) => l.closed && !skipped.has(li));
              if (!loop) {
                fail("chamfer_record_missing", `partial chamfer layer ${jl.layer} carries no closed contour loop`);
              } else {
                fillPartialChamfer(grid, F, loop, geom, span, zTop);
                const axisPts = partialAxisPoints(span, geom, loop, zTop);
                const probes: { p: Pt; floor: number }[] = [];
                const midBand = (f: number): Pt => {
                  if (span.kind === "straight") {
                    const [e1, e2] = span.endpoints_mm;
                    const [nx2, ny2] = span.normal_mm!;
                    return {
                      x: e1[0] + (e2[0] - e1[0]) * f + nx2 * (rec.width_mm / 2),
                      y: e1[1] + (e2[1] - e1[1]) * f + ny2 * (rec.width_mm / 2),
                    };
                  }
                  const [cx, cy] = rec.centre_mm!;
                  const ang = (span.start_angle_deg! +
                    (span.ccw ? 1 : -1) * span.sweep_deg! * f) * (Math.PI / 180);
                  const r = rec.contour_radius_mm! +
                    (rec.ring === "pocket" ? -rec.width_mm / 2 : rec.width_mm / 2);
                  return { x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) };
                };
                for (const f of [0.25, 0.5, 0.75]) {
                  const p = midBand(f);
                  const design = partialDesignFloorMm(span, geom, zTop, p);
                  if (design !== null) probes.push({ p, floor: design });
                }
                // Endpoint probes sit just inside the span:
                // the exact endpoint column is the
                // termination boundary (waste beyond a flat,
                // step face at a step), not design material.
                for (const f of span.kind === "arc" ? [0.02, 0.98] : [0, 1]) {
                  const p = midBand(f);
                  probes.push({
                    p,
                    floor: partialGrooveFloorMm(span, geom, loop, zTop, p, axisPts),
                  });
                }
                // Sharp remainder: top-face points just
                // beyond each termination, inside the
                // contour — the chamfer op must not have
                // cut them.
                if (span.kind === "straight") {
                  const [e1, e2] = span.endpoints_mm;
                  const [nx2, ny2] = span.normal_mm!;
                  const L = span.span_length_mm;
                  const ux = (e2[0] - e1[0]) / L;
                  const uy = (e2[1] - e1[1]) / L;
                  const back = partialGrooveReachMm(geom);
                  probes.push({
                    p: {
                      x: e1[0] - ux * back - nx2 * (rec.width_mm / 2 + 1),
                      y: e1[1] - uy * back - ny2 * (rec.width_mm / 2 + 1),
                    },
                    floor: zTop,
                  });
                  probes.push({
                    p: {
                      x: e2[0] + ux * back - nx2 * (rec.width_mm / 2 + 1),
                      y: e2[1] + uy * back - ny2 * (rec.width_mm / 2 + 1),
                    },
                    floor: zTop,
                  });
                } else if (rec.ring === "pocket") {
                  // Sharp rim remainder: top-face point at
                  // mid-remainder angle, mid-band radius —
                  // the inward arc op must not have cut it.
                  const [cx, cy] = rec.centre_mm!;
                  const remMid = (span.start_angle_deg! +
                    (span.ccw ? 1 : -1) *
                      (span.sweep_deg! + (360 - span.sweep_deg!) / 2)) *
                    (Math.PI / 180);
                  const r = rec.wall_radius_mm! + rec.width_mm / 2;
                  probes.push({
                    p: { x: cx + r * Math.cos(remMid), y: cy + r * Math.sin(remMid) },
                    floor: zTop,
                  });
                } else {
                  const [cx, cy] = rec.centre_mm!;
                  const [e1, e2] = span.endpoints_mm;
                  // Chord midpoint pulled toward the centre:
                  // flat-face top material the arc op must
                  // not have cut.
                  const mx = (e1[0] + e2[0]) / 2;
                  const my = (e1[1] + e2[1]) / 2;
                  const pull = 0.15;
                  probes.push({
                    p: { x: mx + (cx - mx) * pull, y: my + (cy - my) * pull },
                    floor: zTop,
                  });
                }
                for (const { p, floor: expFloor } of probes) {
                  const h = heightAt(grid, p.x, p.y);
                  res.probes++;
                  // Sharp-remainder probes (floor = top
                  // plane) fail on any cut below the top;
                  // span probes fail on uncut stock above
                  // the expected surface.
                  const bad = expFloor >= zTop - 1e-9
                    ? h < zTop - tol
                    : h > expFloor + tol;
                  if (bad) {
                    res.failed++;
                    const err = Math.abs(h - expFloor);
                    if (err > res.worst_mm) res.worst_mm = err;
                    if (process.env.SIM_VERIFY_DEBUG) {
                      console.error(`[debug] failed partial probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${expFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                    }
                  }
                }
                if (!res.probes) res.note = "no partial span probe point fits";
              }
            } else {
            jl.loops.forEach((loop, li) => {
              if (!loop.closed || skipped.has(li)) return;
              fillChamfer(
                grid, F, loop, loopPtsFineList[li]!,
                rec.width_mm, rec.height_mm, rec.tip_margin_mm,
                chamferAngleDeg, zTop, rec.ring,
              );
            });
            const cand: { p: Pt; floor: number }[] = [];
            let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity;
            for (const poly of loopPtsFineList) for (const p of poly) {
              if (p.x < xLo) xLo = p.x; if (p.x > xHi) xHi = p.x;
              if (p.y < yLo) yLo = p.y; if (p.y > yHi) yHi = p.y;
            }
            const step = 0.5;
            const exactIndex = jl.loops.map((loop) =>
              simLoopIndex(loop.segs, rec.width_mm));
            const wallSegsByLi = jl.loops.map((loop) =>
              loop.closed ? offsetLoop(loop, rec.ring === "pocket" ? -rec.width_mm : rec.width_mm, { join: "miter" }) : null);
            for (let y = yLo - rec.width_mm + step / 2; y <= yHi + rec.width_mm; y += step) {
              const crossings = loopPtsFineList.map((poly) => loopRowCrossings(poly, y));
              for (let x = xLo - rec.width_mm + step / 2; x <= xHi + rec.width_mm; x += step) {
                const p = { x, y };
                let inside = false;
                for (let li = 0; li < jl.loops.length; li++) {
                  if (jl.loops[li]!.closed && !skipped.has(li) && insideCrossings(crossings[li]!, x)) {
                    inside = true;
                    break;
                  }
                }
                if (rec.ring === "pocket" ? !inside : inside) continue;
                let dMin = Infinity;
                for (let li = 0; li < jl.loops.length; li++) {
                  if (!jl.loops[li]!.closed || skipped.has(li)) continue;
                  const d = exactIndex[li]?.capped(p, rec.width_mm)
                    ?? distToLoopExact(p, jl.loops[li]!);
                  if (d < dMin) dMin = d;
                }
                if (dMin < 0.25 * rec.width_mm || dMin > 0.75 * rec.width_mm) continue;
                // Expected = design surface via wall distance
                // (corner-correct; see fillChamfer).
                let expFloor = zTop - (dMin * rec.height_mm) / rec.width_mm;
                for (let li = 0; li < jl.loops.length; li++) {
                  const loop = jl.loops[li]!;
                  if (!loop.closed || skipped.has(li)) continue;
                  const wallSegs = wallSegsByLi[li];
                  if (!wallSegs) continue;
                  const dw = distToLoopExact(p, { ...loop, segs: wallSegs });
                  if (dw <= rec.width_mm) {
                    expFloor = zTop - rec.height_mm + (dw * rec.height_mm) / rec.width_mm;
                  }
                }
                cand.push({ p, floor: expFloor });
              }
            }
            const stride = Math.max(1, Math.ceil(cand.length / 2000));
            for (let k = 0; k < cand.length; k += stride) {
              const { p, floor: expFloor } = cand[k]!;
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expFloor + tol) {
                res.failed++;
                if (h - expFloor > res.worst_mm) res.worst_mm = h - expFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${expFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            if (!res.probes) res.note = "no probe point fits (chamfer band too narrow for the probe lattice)";
            }
          }
        } else if (op === "spotdrill") {
          // Flown spot drill (v428spotdrill): hostile
          // record / wrong tool / spot moves or sequence
          // not matching the record fail by name; the
          // cone declaration is a subset of the hole
          // cylinder (fillSpotDrill, from the validated
          // record — never the moves).
          const rec = jl.spotdrill;
          if (jl.spotdrill_hostile || !rec) {
            fail("spotdrill_record_missing",
              `spotdrill layer ${jl.layer}: ${jl.spotdrill_hostile ?? "no usable est.spotdrill record"} — refusing to declare a guessed spot; re-plan from the STEP`);
          } else {
            const entry = entries[0];
            const tool = entry ? tools.get(entry.tool_id) : undefined;
            if (!tool || tool.kind !== "v-bit" ||
                Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.05 ||
                typeof tool.angleDeg !== "number" ||
                Math.abs(tool.angleDeg - rec.angle_deg) > 0.05) {
              fail("spotdrill_tool_mismatch",
                `layer ${jl.layer} spotdrill record names a spot drill dia ${rec.tool_dia_mm} mm angle ${rec.angle_deg} deg but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm angle ${tool.angleDeg ?? "none"}` : "no matching spot drill"} — the verifier checks the recorded spot drill, never a substituted endmill/V-bit`);
            } else {
              const zTop = entry!.z_top_mm;
              const tanHalf = Math.tan((rec.angle_deg / 2) * (Math.PI / 180));
              const ops = tp.operations ?? [];
              const spotIdx = ops.indexOf(entry as never);
              for (const [cx, cy] of rec.centres_mm) {
                fillSpotDrill(
                  grid, F, cx, cy,
                  rec.spot_dia_mm, rec.spot_depth_mm, rec.angle_deg, zTop,
                );
                const feeds = entry!.moves.filter((m) => {
                  const e = (m as { end?: { x: number; y: number; z: number } }).end ??
                    (m as unknown as { x: number; y: number; z: number });
                  return m.t === "feed" &&
                    Math.abs(e.x - cx) < 0.05 && Math.abs(e.y - cy) < 0.05;
                });
                const tipZ = zTop - rec.spot_depth_mm;
                const feedZ = feeds.map((m) =>
                  ((m as { end?: { z: number } }).end ??
                    (m as unknown as { z: number })).z);
                if (feeds.length !== 1 || Math.abs(feedZ[0]! - tipZ) > 0.05) {
                  fail("spotdrill_moves_mismatch",
                    `layer ${jl.layer} spot plunges at (${cx},${cy}) are ${JSON.stringify(feedZ)} but the record measured one plunge to tip Z ${tipZ} (spot depth ${rec.spot_depth_mm} mm below the opening) — re-plan from the STEP`);
                }
                // Sequence: a drill/bore feed at this
                // centre must follow the spot, and none
                // may precede it.
                const drillIdxs = ops
                  .map((o, i) => ({ o, i }))
                  .filter(({ o }) =>
                    (o.operation === "drill" || o.operation === "bore") &&
                    o.moves.some((m) => {
                      const e = (m as { end?: { x: number; y: number } }).end ??
                        (m as unknown as { x: number; y: number });
                      // Drill feeds on centre; a bore helix
                      // orbits inside the hole disc.
                      return (m.t === "feed" || m.t === "arc") &&
                        Math.hypot(e.x - cx, e.y - cy) <=
                          rec.hole_dia_mm / 2 + 0.05;
                    }))
                  .map(({ i }) => i);
                if (!drillIdxs.length ||
                    Math.min(...drillIdxs) < spotIdx) {
                  fail("spotdrill_sequence",
                    `layer ${jl.layer} spot at (${cx},${cy}) does not precede its drill (spot operation ${spotIdx}, drill operations ${JSON.stringify(drillIdxs)}) — the spot must fly before the drill it locates`);
                }
                const rMid = rec.spot_dia_mm / 4;
                const expFloor = Math.min(
                  zTop, tipZ + rMid / tanHalf);
                for (let k = 0; k < 4; k++) {
                  const a = (k * Math.PI) / 2;
                  const p = {
                    x: cx + rMid * Math.cos(a),
                    y: cy + rMid * Math.sin(a),
                  };
                  const h = heightAt(grid, p.x, p.y);
                  res.probes++;
                  if (h > expFloor + tol) {
                    res.failed++;
                    if (h - expFloor > res.worst_mm) {
                      res.worst_mm = h - expFloor;
                    }
                  }
                }
              }
              res.note = `spotdrill: hole dia ${rec.hole_dia_mm} depth ${rec.hole_depth_mm}, spot dia ${rec.spot_dia_mm} depth ${rec.spot_depth_mm} angle ${rec.angle_deg} ratio ${rec.spot_ratio.toFixed(2)}, recorded spot drill declared from the validated record, spot before drill`;
            }
          }
        } else if (op === "reamerfinish") {
          // Flown reamer finish (v428reamerfinish):
          // hostile record / wrong tool / reamer moves
          // or sequence not matching the record fail by
          // name; the declaration is the final hole disc
          // floored at the measured depth (fillDisc,
          // from the validated record — never the
          // moves), so a deeper/wider plunge still
          // reads as gouge and an unreamed stock annulus
          // probes uncut.
          const rec = jl.reamerfinish;
          if (jl.reamerfinish_hostile || !rec) {
            fail("reamerfinish_record_missing",
              `reamerfinish layer ${jl.layer}: ${jl.reamerfinish_hostile ?? "no usable est.reamerfinish record"} — refusing to declare a guessed reamer finish; re-plan from the STEP`);
          } else {
            const entry = entries[0];
            const tool = entry ? tools.get(entry.tool_id) : undefined;
            if (!tool || tool.kind !== "reamer" ||
                Math.abs(tool.diameterMm - rec.reamer_dia_mm) > 0.05) {
              fail("reamerfinish_tool_mismatch",
                `layer ${jl.layer} reamerfinish record names a reamer dia ${rec.reamer_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching reamer"} — the verifier checks the recorded reamer, never a substituted endmill/drill`);
            } else {
              const zTop = entry!.z_top_mm;
              const floorZ = zTop - rec.hole_depth_mm;
              const ops = tp.operations ?? [];
              const reamerIdx = ops.indexOf(entry as never);
              for (const [cx, cy] of rec.centres_mm) {
                fillDisc(
                  grid, F, cx, cy, rec.hole_dia_mm / 2, floorZ, true,
                );
                const feeds = entry!.moves.filter((m) => {
                  const e = (m as { end?: { x: number; y: number; z: number } }).end ??
                    (m as unknown as { x: number; y: number; z: number });
                  return m.t === "feed" &&
                    Math.abs(e.x - cx) < 0.05 && Math.abs(e.y - cy) < 0.05;
                });
                const feedZ = feeds.map((m) =>
                  ((m as { end?: { z: number } }).end ??
                    (m as unknown as { z: number })).z);
                if (feeds.length !== 1 || Math.abs(feedZ[0]! - floorZ) > 0.05) {
                  fail("reamerfinish_moves_mismatch",
                    `layer ${jl.layer} reamer plunges at (${cx},${cy}) are ${JSON.stringify(feedZ)} but the record measured one plunge to floor Z ${floorZ} (hole depth ${rec.hole_depth_mm} mm below the opening) — re-plan from the STEP`);
                }
                // Sequence: the undersize drill feed at
                // this centre (drill tool dia = record
                // drill dia) must precede the reamer.
                const drillIdxs = ops
                  .map((o, i) => ({ o, i }))
                  .filter(({ o }) => {
                    if (o.operation !== "drill") return false;
                    const dt = tools.get(o.tool_id);
                    if (!dt || Math.abs(dt.diameterMm -
                        rec.drill_dia_mm) > 0.05) return false;
                    return o.moves.some((m) => {
                      const e = (m as { end?: { x: number; y: number } }).end ??
                        (m as unknown as { x: number; y: number });
                      return m.t === "feed" &&
                        Math.abs(e.x - cx) < 0.05 &&
                        Math.abs(e.y - cy) < 0.05;
                    });
                  })
                  .map(({ i }) => i);
                if (!drillIdxs.length ||
                    Math.min(...drillIdxs) > reamerIdx) {
                  fail("reamerfinish_sequence",
                    `layer ${jl.layer} reamer at (${cx},${cy}) does not follow its undersize drill dia ${rec.drill_dia_mm} mm (reamer operation ${reamerIdx}, drill operations ${JSON.stringify(drillIdxs)}) — the drill must leave the stock before the reamer finishes it`);
                }
                // Probes: centre floor + mid-stock annulus
                // (the material only the reamer removes).
                const rMid = (rec.drill_dia_mm + rec.hole_dia_mm) / 4;
                for (const [px, py] of [
                  [cx, cy],
                  [cx + rMid, cy], [cx - rMid, cy],
                  [cx, cy + rMid], [cx, cy - rMid],
                ] as [number, number][]) {
                  const h = heightAt(grid, px, py);
                  res.probes++;
                  if (h > floorZ + tol) {
                    res.failed++;
                    if (h - floorZ > res.worst_mm) {
                      res.worst_mm = h - floorZ;
                    }
                  }
                }
              }
              res.note = `reamerfinish: hole dia ${rec.hole_dia_mm} depth ${rec.hole_depth_mm}, undersize drill dia ${rec.drill_dia_mm} radial stock ${rec.radial_stock_mm} mm, recorded reamer dia ${rec.reamer_dia_mm} declared from the validated record, reamer after drill`;
            }
          }
        } else if (op === "rigidtapping") {
          // Flown rigid tapping (v428rigidtapping):
          // hostile record / wrong tool / feed-spindle
          // desync / tap moves or sequence not matching
          // the record fail by name; the declaration is
          // the major disc floored at the measured
          // reversal depth (fillDisc, from the validated
          // record — never the moves), so a deeper/wider
          // plunge still reads as gouge and an untapped
          // thread annulus probes uncut.
          const rec = jl.rigidtapping;
          if (jl.rigidtapping_hostile || !rec) {
            fail("rigidtapping_record_missing",
              `rigidtapping layer ${jl.layer}: ${jl.rigidtapping_hostile ?? "no usable est.rigidtapping record"} — refusing to declare a guessed tap cycle; re-plan from the STEP`);
          } else {
            const entry = entries[0];
            const tool = entry ? tools.get(entry.tool_id) : undefined;
            if (!tool || tool.kind !== "tap" ||
                Math.abs(tool.diameterMm - rec.tap_dia_mm) > 0.05) {
              fail("rigidtapping_tool_mismatch",
                `layer ${jl.layer} rigidtapping record names a tap dia ${rec.tap_dia_mm} mm pitch ${rec.tap_pitch_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tap"} — the verifier checks the recorded tap, never a substituted endmill/thread-mill`);
            } else if (!entry ||
                entry.spindle_rpm !== rec.spindle_rpm ||
                Math.abs((entry.feed_mm_s ?? -1) * 60 - rec.feed_mm_min) > 1 ||
                Math.abs((entry.plunge_mm_s ?? -1) * 60 - rec.feed_mm_min) > 1) {
              fail("rigidtapping_feed_desync",
                `layer ${jl.layer} tap feed/plunge/spindle ${entry?.feed_mm_s}/${entry?.plunge_mm_s} mm/s at ${entry?.spindle_rpm} rpm is not the synchronized feed ${rec.feed_mm_min} mm/min = pitch ${rec.pitch_mm} mm x spindle ${rec.spindle_rpm} rpm — feed/pitch sync broken; re-plan from the STEP`);
            } else {
              const zTop = entry!.z_top_mm;
              const floorZ = zTop - rec.reversal_depth_mm;
              const ops = tp.operations ?? [];
              const tapIdx = ops.indexOf(entry as never);
              for (const [cx, cy] of rec.centres_mm) {
                fillDisc(
                  grid, F, cx, cy, rec.major_dia_mm / 2, floorZ, true,
                );
                const feeds = entry!.moves.filter((m) => {
                  const e = (m as { end?: { x: number; y: number; z: number } }).end ??
                    (m as unknown as { x: number; y: number; z: number });
                  return m.t === "feed" &&
                    Math.abs(e.x - cx) < 0.05 && Math.abs(e.y - cy) < 0.05;
                });
                const feedZ = feeds.map((m) =>
                  ((m as { end?: { z: number } }).end ??
                    (m as unknown as { z: number })).z);
                if (feedZ.length !== 2 ||
                    Math.abs(feedZ[0]! - floorZ) > 0.05 ||
                    feedZ[1]! < zTop) {
                  fail("rigidtapping_moves_mismatch",
                    `layer ${jl.layer} tap cycle at (${cx},${cy}) feeds to ${JSON.stringify(feedZ)} but the record measured synchronized feed to reversal Z ${floorZ} (reversal depth ${rec.reversal_depth_mm} mm below the opening) then reverse out above the opening — re-plan from the STEP`);
                }
                const drillIdxs = ops
                  .map((o, i) => ({ o, i }))
                  .filter(({ o }) => {
                    if (o.operation !== "drill") return false;
                    const dt = tools.get(o.tool_id);
                    if (!dt || Math.abs(dt.diameterMm -
                        rec.hole_dia_mm) > 0.05) return false;
                    return o.moves.some((m) => {
                      const e = (m as { end?: { x: number; y: number } }).end ??
                        (m as unknown as { x: number; y: number });
                      return m.t === "feed" &&
                        Math.abs(e.x - cx) < 0.05 &&
                        Math.abs(e.y - cy) < 0.05;
                    });
                  })
                  .map(({ i }) => i);
                if (!drillIdxs.length ||
                    Math.min(...drillIdxs) > tapIdx) {
                  fail("rigidtapping_sequence",
                    `layer ${jl.layer} tap at (${cx},${cy}) does not follow its tap drill dia ${rec.hole_dia_mm} mm (tap operation ${tapIdx}, drill operations ${JSON.stringify(drillIdxs)}) — the tap drill must precede the synchronized cycle`);
                }
                // Probes: centre + mid-thread annulus
                // (the material only the tap removes);
                // probe floor clamps at the part bottom
                // for a through reversal below the face.
                const probeFloor = Math.max(floorZ, zTop - rec.hole_depth_mm);
                const rMid = (rec.hole_dia_mm + rec.major_dia_mm) / 4;
                for (const [px, py] of [
                  [cx, cy],
                  [cx + rMid, cy], [cx - rMid, cy],
                  [cx, cy + rMid], [cx, cy - rMid],
                ] as [number, number][]) {
                  const h = heightAt(grid, px, py);
                  res.probes++;
                  if (h > probeFloor + tol) {
                    res.failed++;
                    if (h - probeFloor > res.worst_mm) {
                      res.worst_mm = h - probeFloor;
                    }
                  }
                }
              }
              res.note = `rigidtapping: ${rec.thread} thread depth ${rec.thread_depth_mm} hole dia ${rec.hole_dia_mm} depth ${rec.hole_depth_mm}, feed ${rec.feed_mm_min} mm/min = pitch ${rec.pitch_mm} x spindle ${rec.spindle_rpm} rpm, reversal depth ${rec.reversal_depth_mm}, recorded tap dia ${rec.tap_dia_mm} pitch ${rec.tap_pitch_mm} declared from the validated record, tap after tap drill`;
            }
          }
        } else if (op === "countersink") {
          // Flown countersink (v428countersinkfly): the
          // intended surface is the design cone annulus
          // plus the V-bit groove (fillCountersink, from
          // the measured record + plan tool — never the
          // moves). Probes sit mid-annulus against the
          // design surface. A missing record/tool fails
          // by name rather than passing uncut.
          const rec = jl.countersink;
          const vbitEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "v-bit" && typeof t.angleDeg === "number";
          });
          const tool = vbitEntry ? tools.get(vbitEntry.tool_id) : undefined;
          if (!rec) {
            fail("countersink_record_missing", `countersink layer ${jl.layer} carries no usable est.countersink record`);
          } else if (!vbitEntry || !tool || tool.kind !== "v-bit" || typeof tool.angleDeg !== "number") {
            fail("tool_unknown", `layer ${jl.layer} uses a tool with no V-bit profile`);
          } else {
            const zTop = vbitEntry.z_top_mm;
            const toolAngleDeg = tool.angleDeg;
            const tanDesign = Math.tan((rec.included_angle_deg / 2) * (Math.PI / 180));
            jl.loops.forEach((loop, li) => {
              if (!loop.closed || skipped.has(li)) return;
              const pts = loopPtsFineList[li]!;
              let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity;
              for (const q of pts) {
                xLo = Math.min(xLo, q.x); xHi = Math.max(xHi, q.x);
                yLo = Math.min(yLo, q.y); yHi = Math.max(yHi, q.y);
              }
              const cx = (xLo + xHi) / 2;
              const cy = (yLo + yHi) / 2;
              fillCountersink(
                grid, F, cx, cy,
                rec.hole_dia_mm, rec.top_dia_mm, rec.included_angle_deg,
                rec.apex_depth_mm, toolAngleDeg, zTop,
              );
              const holeR = rec.hole_dia_mm / 2;
              const topR = rec.top_dia_mm / 2;
              const rMid = (holeR + topR) / 2;
              const expFloor = zTop - (topR - rMid) / tanDesign;
              for (let k = 0; k < 8; k++) {
                const a = (k * Math.PI) / 4;
                const p = { x: cx + rMid * Math.cos(a), y: cy + rMid * Math.sin(a) };
                const h = heightAt(grid, p.x, p.y);
                res.probes++;
                if (h > expFloor + tol) {
                  res.failed++;
                  if (h - expFloor > res.worst_mm) res.worst_mm = h - expFloor;
                  if (process.env.SIM_VERIFY_DEBUG) {
                    console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${expFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                  }
                }
              }
            });
            if (!res.probes) res.note = "no probe point fits (countersink annulus too narrow)";
          }
        } else if (op === "thread_milling") {
          // Flown thread milling (v428threadmilling top,
          // v428bottomthreadmilling bottom): the intended
          // surface is the declared helical
          // groove envelope (fillThreadMilling, from the
          // validated record + plan tool — never the
          // moves). Probes sit mid-annulus against the
          // envelope bottom (clamped at the part bottom
          // for a through thread). A missing record/tool
          // fails by name rather than passing uncut.
          const rec = jl.thread_milling;
          const tmEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "thread-mill";
          });
          const tool = tmEntry ? tools.get(tmEntry.tool_id) : undefined;
          if (!rec) {
            fail("thread_milling_record_missing", `thread_milling layer ${jl.layer} carries no usable est.thread_milling record`);
          } else if (!tmEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("thread_milling_tool_mismatch", `layer ${jl.layer} thread record names a thread mill dia ${rec.tool_dia_mm} mm pitch ${rec.tool_pitch_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tool"} — the verifier checks the recorded tool, never a guessed one`);
          } else if (entries.some((e) => {
              // Raw stored moves (t/x/y/z/i/j/cw): a helical
              // arc is wrong-handed when CW rises or CCW
              // falls toward/away from the opening.
              const raw = e.moves as unknown as
                { t: string; z: number; cw?: boolean }[];
              return raw.some((m, i) =>
                m.t === "arc" && i > 0 &&
                (m.cw === true) === (m.z > raw[i - 1]!.z + 1e-9) &&
                Math.abs(m.z - raw[i - 1]!.z) > 1e-9);
            })) {
            // Wrongly-mirrored helix: CW-rising (or
            // CCW-falling) in machine coordinates cuts a
            // left-hand thread. The side-B mirror flips
            // arc direction, so this is exactly the
            // failure a naive bottom mirror produces —
            // named, never verified.
            fail("thread_milling_wrong_handed", `layer ${jl.layer} helical arcs run CW-rising/CCW-falling in machine coordinates — a wrongly-mirrored helix that cuts a left-hand ${rec.thread} thread; the right-hand helix is CCW-rising toward the opening in both setups, re-plan from the STEP`);
          } else {
            const zThreadTop = tmEntry.z_top_mm;
            const envelopeBottom = zThreadTop - rec.thread_depth_mm - rec.pitch_mm;
            const partBottom = zThreadTop + rec.start_depth_mm - rec.hole_depth_mm;
            // The helical groove floor varies by up to one
            // pitch around the circumference at the runout,
            // so probes accept within one pitch of the
            // envelope bottom (an uncut groove still fails
            // by the full thread depth).
            const expFloor = Math.max(envelopeBottom, partBottom) + rec.pitch_mm;
            jl.loops.forEach((loop, li) => {
              if (!loop.closed || skipped.has(li)) return;
              const pts = loopPtsFineList[li]!;
              let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity;
              for (const q of pts) {
                xLo = Math.min(xLo, q.x); xHi = Math.max(xHi, q.x);
                yLo = Math.min(yLo, q.y); yHi = Math.max(yHi, q.y);
              }
              const cx = (xLo + xHi) / 2;
              const cy = (yLo + yHi) / 2;
              fillThreadMilling(grid, F, cx, cy, rec.major_dia_mm, envelopeBottom);
              const rMid = (rec.hole_dia_mm / 2 + rec.major_dia_mm / 2) / 2;
              for (let k = 0; k < 8; k++) {
                const a = (k * Math.PI) / 4;
                const p = { x: cx + rMid * Math.cos(a), y: cy + rMid * Math.sin(a) };
                const h = heightAt(grid, p.x, p.y);
                res.probes++;
                if (h > expFloor + tol) {
                  res.failed++;
                  if (h - expFloor > res.worst_mm) res.worst_mm = h - expFloor;
                  if (process.env.SIM_VERIFY_DEBUG) {
                    console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${expFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                  }
                }
              }
            });
            if (!res.probes) res.note = "no probe point fits (thread annulus too narrow)";
            else res.note = `thread_milling: ${rec.thread} groove envelope to major D${rec.major_dia_mm} declared from the validated record${rec.counterbore_dia_mm !== undefined ? ` (counterbore D${rec.counterbore_dia_mm} depth ${rec.counterbore_depth_mm} mm, counterbore ${rec.edge === "bottom" || rec.edge === "bottom_pocket_floor" ? "ceiling" : "floor"} opening Z ${rec.opening_z_mm}${rec.edge === "pocket_floor" || rec.edge === "bottom_pocket_floor" ? `, ${rec.edge === "bottom_pocket_floor" ? "bottom pocket floor, " : ""}pocket depth ${rec.pocket_depth_mm} mm` : ""})` : rec.edge === "pocket_floor" ? ` (pocket floor opening Z ${rec.opening_z_mm}, pocket depth ${rec.pocket_depth_mm} mm)` : rec.edge === "bottom_pocket_floor" ? ` (bottom pocket floor opening Z ${rec.opening_z_mm}, pocket depth ${rec.pocket_depth_mm} mm from the bottom face)` : ""}`;
          }
        } else if (op === "keyhole" || op === "tslot") {
          // Flown keyhole slot (v428keyholeslot): the
          // intended undercut capsule band is declared
          // in sim_validate from the validated record —
          // never the moves. Here the recorded bit is
          // checked against the toolpaths, centreline
          // probes must read cleared to the floor, and
          // lip-strip probes beside the slot must still
          // read the opening face (lip preserved — a
          // traverse offset into the lip fails the probe
          // and reads gouge against the intended top).
          // A missing/hostile record or wrong tool fails
          // by name rather than passing uncut.
          const rec = op === "tslot" ? jl.tslot : jl.keyhole;
          const khEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "t-slot";
          });
          const tool = khEntry ? tools.get(khEntry.tool_id) : undefined;
          if ((op === "tslot" ? jl.tslot_hostile : jl.keyhole_hostile) || !rec) {
            fail(`${op}_record_missing`,
              `${op} layer ${jl.layer}: ${(op === "tslot" ? jl.tslot_hostile : jl.keyhole_hostile) ?? `no usable est.${op} record`} — refusing to declare a guessed undercut; re-plan from the STEP`);
          } else if (!khEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_cutter_dia_mm) > 0.01 ||
              Math.abs((tool.headRadiusMm ?? -1) * 2 - rec.tool_cutter_dia_mm) > 0.01 ||
              Math.abs((tool.neckRadiusMm ?? -1) * 2 - rec.tool_neck_dia_mm) > 0.01 ||
              Math.abs(((tool.headTopMm ?? 0) - (tool.headBottomMm ?? 0)) -
                rec.tool_cutter_height_mm) > 0.01 ||
              Math.abs(tool.headBottomMm ?? -1) > 0.01) {
            fail(`${op}_tool_mismatch`,
              `layer ${jl.layer} ${op} record names a ${op === "tslot" ? "T-slot" : "keyhole"} bit cutter D${rec.tool_cutter_dia_mm} neck D${rec.tool_neck_dia_mm} cutter height ${rec.tool_cutter_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tool"} — the verifier checks the recorded tool, never a guessed one`);
          } else {
            // Entry z_top is the opening face (pocket
            // floor for a pocket-floor slot).
            const zOpening = khEntry.z_top_mm;
            const zFloor = zOpening - rec.floor_depth_mm;
            const [ex, ey] = rec.entry_centre_mm;
            const [sx, sy] = op === "tslot" ? (rec as { groove_end_mm: [number, number] }).groove_end_mm : (rec as { slot_end_mm: [number, number] }).slot_end_mm;
            const len = Math.max(op === "tslot" ? (rec as { groove_length_mm: number }).groove_length_mm : (rec as { slot_length_mm: number }).slot_length_mm, 1e-9);
            const ux = (sx - ex) / len, uy = (sy - ey) / len;
            const nx = -uy, ny = ux;
            // Centreline probes: opening cleared to floor.
            for (const t of [0, 0.5, 1]) {
              const p = { x: ex + t * (sx - ex), y: ey + t * (sy - ey) };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Lip-strip probes: midway between slot wall
            // and undercut wall, both sides, mid-slot —
            // the retaining lip must stand at the opening
            // face.
            const lipOff = (rec.slot_width_mm + rec.undercut_width_mm) / 4;
            for (const sign of [1, -1]) {
              const p = {
                x: ex + 0.5 * (sx - ex) + sign * lipOff * nx,
                y: ey + 0.5 * (sy - ey) + sign * lipOff * ny,
              };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h < zOpening - tol) {
                res.failed++;
                if (zOpening - h > res.worst_mm) res.worst_mm = zOpening - h;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed lip probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected lip top=${zOpening.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            res.note = op === "tslot"
              ? `tslot: entry widening ${(rec as { entry_width_mm: number }).entry_width_mm}x${(rec as { entry_length_mm: number }).entry_length_mm} mm slot width ${rec.slot_width_mm} mm ` +
                `groove length ${(rec as { groove_length_mm: number }).groove_length_mm} mm lip ${rec.lip_thickness_mm} mm ` +
                `undercut width ${rec.undercut_width_mm} mm height ` +
                `${rec.undercut_height_mm} mm${(rec as { pocket_depth_mm?: number }).pocket_depth_mm !== undefined ? ` from the pocket floor (pocket depth ${(rec as { pocket_depth_mm?: number }).pocket_depth_mm} mm, pocket wall clearance ${(rec as { pocket_wall_clearance_mm?: number }).pocket_wall_clearance_mm} mm)` : ""} declared exactly from the ` +
                `validated record; retaining lips preserved in sim stock`
              : `keyhole: entry D${(rec as { entry_dia_mm: number }).entry_dia_mm} slot width ${rec.slot_width_mm} mm ` +
                `length ${(rec as { slot_length_mm: number }).slot_length_mm} mm lip ${rec.lip_thickness_mm} mm ` +
                `undercut width ${rec.undercut_width_mm} mm height ` +
                `${rec.undercut_height_mm} mm${(rec as { pocket_depth_mm?: number }).pocket_depth_mm !== undefined ? ` from the pocket floor (pocket depth ${(rec as { pocket_depth_mm?: number }).pocket_depth_mm} mm, pocket wall clearance ${(rec as { pocket_wall_clearance_mm?: number }).pocket_wall_clearance_mm} mm)` : ""} declared exactly from the ` +
                `validated record; retaining lip preserved in sim stock`;
          }
        } else if (op === "dovetail") {
          // Flown dovetail groove (v428dovetailgroove):
          // the intended trapezoid volume is declared in
          // sim_validate from the validated record — never
          // the moves. Here the recorded bit is checked
          // against the toolpaths, centreline probes must
          // read cleared to the floor, and probes just
          // outside the floor capsule must still read the
          // opening face (the traverse never wandered
          // into the wall stock; the angled wall itself
          // is judged in the interval form against the
          // declared trapezoid, where cutting it reads
          // gouge/oopsie). A missing/hostile record or
          // wrong tool fails by name.
          const rec = jl.dovetail;
          const dvEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "dovetail";
          });
          const tool = dvEntry ? tools.get(dvEntry.tool_id) : undefined;
          if (jl.dovetail_hostile || !rec) {
            fail("dovetail_record_missing",
              `dovetail layer ${jl.layer}: ${jl.dovetail_hostile ?? "no usable est.dovetail record"} — refusing to declare a guessed trapezoid; re-plan from the STEP`);
          } else if (!dvEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_cutter_dia_mm) > 0.01 ||
              Math.abs((tool.headRadiusMm ?? -1) * 2 - rec.tool_cutter_dia_mm) > 0.01 ||
              Math.abs((tool.angleDeg ?? -1) - rec.tool_angle_deg) > 0.01 ||
              Math.abs(((tool.headTopMm ?? 0) - (tool.headBottomMm ?? 0)) -
                rec.tool_cutter_height_mm) > 0.01 ||
              Math.abs(tool.headBottomMm ?? -1) > 0.01) {
            fail("dovetail_tool_mismatch",
              `layer ${jl.layer} dovetail record names a dovetail bit cutter D${rec.tool_cutter_dia_mm} angle ${rec.tool_angle_deg} deg cutter height ${rec.tool_cutter_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tool"} — the verifier checks the recorded tool, never a guessed one`);
          } else {
            const zOpening = dvEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            const [ex, ey] = rec.entry_centre_mm;
            const [sx, sy] = rec.groove_end_mm;
            const len = Math.max(rec.groove_length_mm, 1e-9);
            const ux = (sx - ex) / len, uy = (sy - ey) / len;
            const nx = -uy, ny = ux;
            for (const t of [0, 0.5, 1]) {
              const p = { x: ex + t * (sx - ex), y: ey + t * (sy - ey) };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            const wallOff = rec.floor_width_mm / 2 + 1;
            for (const sign of [1, -1]) {
              const p = {
                x: ex + 0.5 * (sx - ex) + sign * wallOff * nx,
                y: ey + 0.5 * (sy - ey) + sign * wallOff * ny,
              };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h < zOpening - tol) {
                res.failed++;
                if (zOpening - h > res.worst_mm) res.worst_mm = zOpening - h;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed wall probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected wall top=${zOpening.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            res.note =
              `dovetail: entry ${rec.entry_form} ${rec.entry_width_mm}x${rec.entry_length_mm} mm opening width ${rec.opening_width_mm} mm ` +
              `floor width ${rec.floor_width_mm} mm wall angle ${rec.wall_angle_deg} deg ` +
              `depth ${rec.depth_mm} mm${rec.pocket_depth_mm !== undefined ? ` from the pocket floor (pocket depth ${rec.pocket_depth_mm} mm, pocket wall clearance ${rec.pocket_wall_clearance_mm} mm)` : ""} groove length ${rec.groove_length_mm} mm declared exactly from the ` +
              `validated record; angled retaining walls preserved in sim stock`;
          }
        } else if (op === "fluting") {
          // Flown fluting groove (v428flutinggroove):
          // the intended channel volume is declared in
          // sim_validate from the validated record — never
          // the moves. Here the recorded core-box bit is
          // checked against the toolpaths, centreline
          // probes must read cleared to the channel floor,
          // and probes just outside the opening capsule
          // must still read the opening face (the traverse
          // never wandered into the wall stock; the
          // channel wall itself is judged in the interval
          // form against the declared channel, where
          // cutting it reads gouge/oopsie). A missing/
          // hostile record or wrong tool (ball-nose
          // substituted) fails by name.
          const rec = jl.fluting;
          const flEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "core-box";
          });
          const tool = flEntry ? tools.get(flEntry.tool_id) : undefined;
          if (jl.fluting_hostile || !rec) {
            fail("fluting_record_missing",
              `fluting layer ${jl.layer}: ${jl.fluting_hostile ?? "no usable est.fluting record"} — refusing to declare a guessed channel; re-plan from the STEP`);
          } else if (!flEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_radius_mm * 2) > 0.01) {
            fail("fluting_tool_mismatch",
              `layer ${jl.layer} fluting record names a core-box bit radius R${rec.tool_radius_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching core-box tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zOpening = flEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            const [sx, sy] = rec.start_centre_mm;
            const [ex, ey] = rec.end_centre_mm;
            const len = Math.max(rec.length_mm, 1e-9);
            const ux = (ex - sx) / len, uy = (ey - sy) / len;
            const nx = -uy, ny = ux;
            for (const t of [0, 0.5, 1]) {
              const p = { x: sx + t * (ex - sx), y: sy + t * (ey - sy) };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: the channel surface
            // zFloor + R - sqrt(R^2-d^2) at centreline
            // distance d (exactly the validated record,
            // never the moves) — a traverse cutting the
            // wall reads gouge against it.
            {
              const halfW = rec.width_mm / 2;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - halfW - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + halfW + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - halfW - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + halfW + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const d = flutingCentrelineDistanceMm(rec, cx, cy);
                  if (d > halfW) continue;
                  const surf = zFloor + rec.radius_mm -
                    Math.sqrt(Math.max(0, rec.radius_mm ** 2 - d * d));
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const wallOff = rec.width_mm / 2 + 1;
            for (const sign of [1, -1]) {
              const p = {
                x: sx + 0.5 * (ex - sx) + sign * wallOff * nx,
                y: sy + 0.5 * (ey - sy) + sign * wallOff * ny,
              };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h < zOpening - tol) {
                res.failed++;
                if (zOpening - h > res.worst_mm) res.worst_mm = zOpening - h;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed wall probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected wall top=${zOpening.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            res.note =
              `fluting: centreline (${sx},${sy})-(${ex},${ey}) ends ${rec.start_form}/${rec.end_form} ` +
              `channel radius R${rec.radius_mm} mm width ${rec.width_mm} mm ` +
              `depth ${rec.depth_mm} mm${rec.pocket_depth_mm !== undefined ? ` from the pocket floor (pocket depth ${rec.pocket_depth_mm} mm, pocket wall clearance ${rec.pocket_wall_clearance_mm} mm)` : ""} length ${rec.length_mm} mm declared exactly from the ` +
              `validated record; channel surface preserved in sim stock`;
          }
        } else if (op === "dado") {
          // Flown dado groove (v428dadoedge): the
          // intended groove rectangle is declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded endmill
          // is checked against the toolpaths, centreline
          // probes must read cleared to the groove
          // floor, and probes just outside the walls
          // must still read the opening face (the passes
          // never wandered into the wall stock; the
          // floor/walls are judged in the interval form
          // against the declared rectangle, where
          // cutting them reads gouge/oopsie). A missing/
          // hostile record or wrong tool (ball-nose
          // substituted) fails by name.
          const rec = jl.dado;
          const ddEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "flat";
          });
          const tool = ddEntry ? tools.get(ddEntry.tool_id) : undefined;
          if (jl.dado_hostile || !rec) {
            fail("dado_record_missing",
              `dado layer ${jl.layer}: ${jl.dado_hostile ?? "no usable est.dado record"} — refusing to declare a guessed groove; re-plan from the STEP`);
          } else if (!ddEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("dado_tool_mismatch",
              `layer ${jl.layer} dado record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zOpening = ddEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const len = Math.max(rec.span_mm, 1e-9);
            const ux = (ex - sx) / len, uy = (ey - sy) / len;
            const nx = -uy, ny = ux;
            for (const t of [0.25, 0.5, 0.75]) {
              const p = { x: sx + t * (ex - sx), y: sy + t * (ey - sy) };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: the groove floor inside
            // the declared rectangle (exactly the
            // validated record, never the moves) — a
            // pass cutting a wall reads gouge against it.
            {
              const halfW = rec.width_mm / 2;
              const ext = rec.tool_dia_mm / 2 + 4;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - halfW - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + halfW + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - halfW - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + halfW + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  if (!dadoVoidContainsMm(rec, cx, cy)) continue;
                  const idx = j * grid.nx + i;
                  if (zFloor < F[idx]!) F[idx] = zFloor;
                }
              }
            }
            const wallOff = rec.width_mm / 2 + 1;
            for (const sign of [1, -1]) {
              const p = {
                x: sx + 0.5 * (ex - sx) + sign * wallOff * nx,
                y: sy + 0.5 * (ey - sy) + sign * wallOff * ny,
              };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h < zOpening - tol) {
                res.failed++;
                if (zOpening - h > res.worst_mm) res.worst_mm = zOpening - h;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed wall probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected wall top=${zOpening.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            res.note =
              `dado: span (${sx},${sy})-(${ex},${ey}) terminations ${rec.start_form}/${rec.end_form} ` +
              `width ${rec.width_mm} mm depth ${rec.depth_mm} mm span ${rec.span_mm} mm ` +
              `corner radius R${rec.corner_radius_mm} mm declared exactly from the ` +
              `validated record; floor/wall surfaces preserved in sim stock` +
              (rec.mating
                ? `; mating clearance ${rec.mating.clearance_mm} mm measured against shelf thickness ${rec.mating.shelf_thickness_mm} mm`
                : "; mating clearance unmeasured");
          }
        } else if (op === "mortise") {
          // Flown closed mortise (v428mortiseedge): the
          // intended mortise rectangle is declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded endmill
          // is checked against the toolpaths, centreline
          // probes must read cleared to the mortise
          // floor, and probes just outside the walls
          // must still read the opening face (the passes
          // never wandered into the wall stock; the
          // floor/walls are judged in the interval form
          // against the declared rectangle, where
          // cutting them reads gouge/oopsie). A missing/
          // hostile record or wrong tool (ball-nose
          // substituted) fails by name.
          const rec = jl.mortise;
          const mtEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "flat";
          });
          const tool = mtEntry ? tools.get(mtEntry.tool_id) : undefined;
          if (jl.mortise_hostile || !rec) {
            fail("mortise_record_missing",
              `mortise layer ${jl.layer}: ${jl.mortise_hostile ?? "no usable est.mortise record"} — refusing to declare a guessed mortise; re-plan from the STEP`);
          } else if (!mtEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("mortise_tool_mismatch",
              `layer ${jl.layer} mortise record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zOpening = mtEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const len = Math.max(rec.length_mm, 1e-9);
            const ux = (ex - sx) / len, uy = (ey - sy) / len;
            const nx = -uy, ny = ux;
            for (const t of [0.25, 0.5, 0.75]) {
              const p = { x: sx + t * (ex - sx), y: sy + t * (ey - sy) };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: the mortise floor inside
            // the declared rectangle (exactly the
            // validated record, never the moves) — a
            // pass cutting a wall reads gouge against it.
            {
              const halfW = rec.width_mm / 2;
              const ext = rec.tool_dia_mm / 2 + 4;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - halfW - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + halfW + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - halfW - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + halfW + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  if (!mortiseVoidContainsMm(rec, cx, cy)) continue;
                  const idx = j * grid.nx + i;
                  if (zFloor < F[idx]!) F[idx] = zFloor;
                }
              }
            }
            const wallOff = rec.width_mm / 2 + 1;
            for (const sign of [1, -1]) {
              const p = {
                x: sx + 0.5 * (ex - sx) + sign * wallOff * nx,
                y: sy + 0.5 * (ey - sy) + sign * wallOff * ny,
              };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h < zOpening - tol) {
                res.failed++;
                if (zOpening - h > res.worst_mm) res.worst_mm = zOpening - h;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed wall probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected wall top=${zOpening.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
              const q = {
                x: (sign > 0 ? ex : sx) + sign * ux,
                y: (sign > 0 ? ey : sy) + sign * uy,
              };
              const hq = heightAt(grid, q.x, q.y);
              res.probes++;
              if (hq < zOpening - tol) {
                res.failed++;
                if (zOpening - hq > res.worst_mm) res.worst_mm = zOpening - hq;
              }
            }
            res.note =
              `mortise: end walls (${sx},${sy})-(${ex},${ey}) ` +
              `length ${rec.length_mm} mm width ${rec.width_mm} mm depth ${rec.depth_mm} mm ` +
              `corner radius R${rec.corner_radius_mm} mm declared exactly from the ` +
              `validated record; floor/wall surfaces preserved in sim stock` +
              (rec.mating
                ? `; mating clearance thickness ${rec.mating.thickness_clearance_mm} mm width ${rec.mating.width_clearance_mm} mm depth ${rec.mating.depth_clearance_mm} mm measured against tenon ${rec.mating.tenon_thickness_mm}x${rec.mating.tenon_width_mm}x${rec.mating.tenon_length_mm} mm`
                : "; mating clearance unmeasured");
          }
        } else if (op === "tenon") {
          // Flown modeled tenon cheek (v428tenonedge): the
          // intended cheek rectangle is declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded endmill
          // is checked against the toolpaths, centreline
          // probes must read cleared to the cheek
          // plane, and a probe behind the shoulder
          // must still read the opening face (the passes
          // never wandered into the shoulder stock; the
          // cheek/shoulder are judged in the interval form
          // against the declared rectangle, where
          // cutting them reads gouge/oopsie). A missing/
          // hostile record or wrong tool (ball-nose
          // substituted) fails by name.
          const rec = jl.tenon;
          const tnEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "flat";
          });
          const tool = tnEntry ? tools.get(tnEntry.tool_id) : undefined;
          if (jl.tenon_hostile || !rec) {
            fail("tenon_record_missing",
              `tenon layer ${jl.layer}: ${jl.tenon_hostile ?? "no usable est.tenon record"} — refusing to declare a guessed tenon; re-plan from the STEP`);
          } else if (!tnEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("tenon_tool_mismatch",
              `layer ${jl.layer} tenon record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zOpening = tnEntry.z_top_mm;
            const zFloor = zOpening - rec.cheek_depth_mm;
            const [sx, sy] = rec.shoulder_mm;
            const [ex, ey] = rec.tip_mm;
            const len = Math.max(rec.length_mm, 1e-9);
            const ux = (ex - sx) / len, uy = (ey - sy) / len;
            for (const t of [0.25, 0.5, 0.75]) {
              const p = { x: sx + t * (ex - sx), y: sy + t * (ey - sy) };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected cheek=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: the cheek plane inside
            // the declared rectangle (exactly the
            // validated record, never the moves) — a
            // pass cutting a wall reads gouge against it.
            {
              const halfW = rec.width_mm / 2;
              const ext = rec.tool_dia_mm / 2 + 4;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - halfW - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + halfW + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - halfW - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + halfW + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const idx = j * grid.nx + i;
                  if (tenonReliefContainsMm(rec, cx, cy)) {
                    const zRelief = zFloor - rec.thickness_mm;
                    if (zRelief < F[idx]!) F[idx] = zRelief;
                  } else if (tenonVoidContainsMm(rec, cx, cy)) {
                    if (zFloor < F[idx]!) F[idx] = zFloor;
                  }
                }
              }
            }
            // Shoulder probe: just behind the shoulder
            // plane on the centreline the board face
            // must still read the opening height (the
            // cheek passes never cut into the shoulder
            // stock). Side/tip neighbours are profile
            // waste, judged by the profile itself.
            {
              const p = { x: sx - ux, y: sy - uy };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h < zOpening - tol) {
                res.failed++;
                if (zOpening - h > res.worst_mm) res.worst_mm = zOpening - h;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed shoulder probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected shoulder top=${zOpening.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            res.note =
              `tenon: shoulder (${sx},${sy}) tip (${ex},${ey}) ` +
              `length ${rec.length_mm} mm width ${rec.width_mm} mm thickness ${rec.thickness_mm} mm cheek depth ${rec.cheek_depth_mm} mm ` +
              `corner radius R${rec.corner_radius_mm} mm declared exactly from the ` +
              `validated record; cheek/shoulder surfaces preserved in sim stock` +
              (rec.mating
                ? `; mating clearance thickness ${rec.mating.thickness_clearance_mm} mm width ${rec.mating.width_clearance_mm} mm depth ${rec.mating.depth_clearance_mm} mm measured against mortise ${rec.mating.mortise_width_mm}x${rec.mating.mortise_length_mm}x${rec.mating.mortise_depth_mm} mm`
                : "; mating clearance unmeasured");
          }
        } else if (op === "biscuit") {
          // Flown biscuit slot (v428biscuitslot): the
          // intended biscuit rectangle is declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded endmill
          // is checked against the toolpaths, centreline
          // probes must read cleared to the biscuit
          // floor, and probes just outside the walls
          // must still read the opening face (the passes
          // never wandered into the wall stock; the
          // floor/walls are judged in the interval form
          // against the declared rectangle, where
          // cutting them reads gouge/oopsie). A missing/
          // hostile record or wrong tool (ball-nose
          // substituted) fails by name.
          const rec = jl.biscuit;
          const bsEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "flat";
          });
          const tool = bsEntry ? tools.get(bsEntry.tool_id) : undefined;
          if (jl.biscuit_hostile || !rec) {
            fail("biscuit_record_missing",
              `biscuit layer ${jl.layer}: ${jl.biscuit_hostile ?? "no usable est.biscuit record"} — refusing to declare a guessed biscuit; re-plan from the STEP`);
          } else if (!bsEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("biscuit_tool_mismatch",
              `layer ${jl.layer} biscuit record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zOpening = bsEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const len = Math.max(rec.span_mm, 1e-9);
            const ux = (ex - sx) / len, uy = (ey - sy) / len;
            const nx = -uy, ny = ux;
            for (const t of [0.25, 0.5, 0.75]) {
              const p = { x: sx + t * (ex - sx), y: sy + t * (ey - sy) };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: the biscuit floor inside
            // the declared rectangle (exactly the
            // validated record, never the moves) — a
            // pass cutting a wall reads gouge against it.
            {
              const halfW = rec.width_mm / 2;
              const ext = rec.tool_dia_mm / 2 + 4;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - halfW - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + halfW + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - halfW - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + halfW + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  if (!biscuitVoidContainsMm(rec, cx, cy)) continue;
                  const idx = j * grid.nx + i;
                  if (zFloor < F[idx]!) F[idx] = zFloor;
                }
              }
            }
            const wallOff = rec.width_mm / 2 + 1;
            for (const sign of [1, -1]) {
              const p = {
                x: sx + 0.5 * (ex - sx) + sign * wallOff * nx,
                y: sy + 0.5 * (ey - sy) + sign * wallOff * ny,
              };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h < zOpening - tol) {
                res.failed++;
                if (zOpening - h > res.worst_mm) res.worst_mm = zOpening - h;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed wall probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected wall top=${zOpening.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
              const q = {
                x: (sign > 0 ? ex : sx) + sign * ux,
                y: (sign > 0 ? ey : sy) + sign * uy,
              };
              const hq = heightAt(grid, q.x, q.y);
              res.probes++;
              if (hq < zOpening - tol) {
                res.failed++;
                if (zOpening - hq > res.worst_mm) res.worst_mm = zOpening - hq;
              }
            }
            res.note =
              `biscuit: end walls (${sx},${sy})-(${ex},${ey}) ` +
              `span ${rec.span_mm} mm width ${rec.width_mm} mm depth ${rec.depth_mm} mm ` +
              `corner radius R${rec.corner_radius_mm} mm declared exactly from the ` +
              `validated record; floor/wall surfaces preserved in sim stock` +
              (rec.mating
                ? `; biscuit clearance span ${rec.mating.span_clearance_mm} mm width ${rec.mating.width_clearance_mm} mm depth ${rec.mating.depth_clearance_mm} mm measured against biscuit/mating slot ${rec.mating.biscuit_length_mm}x${rec.mating.biscuit_width_mm}x${rec.mating.biscuit_thickness_mm} mm`
                : "; biscuit clearance unmeasured");
          }
        } else if (op === "pocketscrew") {
          // Flown pocket-screw slot (v428pocketscrew):
          // the intended stepped slot is declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded endmill
          // is checked against the toolpaths, head/seat
          // and pilot centreline probes must read
          // cleared to their floors, and probes just
          // outside the walls must still read the
          // opening face (the passes never wandered
          // into the wall stock; seat/floors/walls are
          // judged in the interval form against the
          // declared stepped void, where cutting them
          // reads gouge/oopsie). A missing/hostile
          // record or wrong tool (ball-nose substituted)
          // fails by name.
          const rec = jl.pocketscrew;
          const psEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "flat";
          });
          const tool = psEntry ? tools.get(psEntry.tool_id) : undefined;
          if (jl.pocketscrew_hostile || !rec) {
            fail("pocketscrew_record_missing",
              `pocketscrew layer ${jl.layer}: ${jl.pocketscrew_hostile ?? "no usable est.pocketscrew record"} — refusing to declare a guessed pocket-screw slot; re-plan from the STEP`);
          } else if (!psEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("pocketscrew_tool_mismatch",
              `layer ${jl.layer} pocketscrew record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zOpening = psEntry.z_top_mm;
            const zSeat = zOpening - rec.head_depth_mm;
            const zPilot = zOpening - rec.pilot_depth_mm;
            const { ux, uy, vx, vy } = pocketScrewFrame(rec);
            const ptAt = (along: number, across: number) => ({
              x: rec.seat_mm[0] + ux * along + vx * across,
              y: rec.seat_mm[1] + uy * along + vy * across,
            });
            const floorProbe = (
              along: number, across: number, zFloor: number,
            ) => {
              const p = ptAt(along, across);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            };
            floorProbe(-rec.head_length_mm / 2, 0, zSeat);
            floorProbe(-rec.head_length_mm / 4, 0, zSeat);
            for (const t of [0.25, 0.5, 0.75]) {
              floorProbe(t * rec.pilot_length_mm, 0, zPilot);
            }
            // Intended floors F: seat floor inside the
            // declared head rectangle, pilot floor
            // inside the declared pilot rectangle
            // (exactly the validated record, never the
            // moves) — a pass cutting a wall/seat reads
            // gouge against it.
            {
              const halfW = rec.head_width_mm / 2;
              const ext = rec.tool_dia_mm / 2 + 4 + rec.head_length_mm / 2;
              const xs = [rec.entry_mm[0], rec.seat_mm[0], rec.exit_mm[0]];
              const ys = [rec.entry_mm[1], rec.seat_mm[1], rec.exit_mm[1]];
              const i0 = Math.max(0, Math.floor(
                (Math.min(...xs) - halfW - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(...xs) + halfW + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(...ys) - halfW - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(...ys) + halfW + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const idx = j * grid.nx + i;
                  if (pocketScrewHeadVoidContainsMm(rec, cx, cy) &&
                      zSeat < F[idx]!) F[idx] = zSeat;
                  if (pocketScrewPilotVoidContainsMm(rec, cx, cy) &&
                      zPilot < F[idx]!) F[idx] = zPilot;
                }
              }
            }
            const wallProbe = (along: number, across: number) => {
              const p = ptAt(along, across);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h < zOpening - tol) {
                res.failed++;
                if (zOpening - h > res.worst_mm) res.worst_mm = zOpening - h;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed wall probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected wall top=${zOpening.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            };
            for (const sign of [1, -1]) {
              wallProbe(-rec.head_length_mm / 2,
                sign * (rec.head_width_mm / 2 + 1));
              wallProbe(rec.pilot_length_mm / 2,
                sign * (rec.pilot_width_mm / 2 + 1));
            }
            wallProbe(-rec.head_length_mm - 1, 0);
            res.note =
              `pocketscrew: entry (${rec.entry_mm[0]},${rec.entry_mm[1]}) ` +
              `seat (${rec.seat_mm[0]},${rec.seat_mm[1]}) exit (${rec.exit_mm[0]},${rec.exit_mm[1]}) ` +
              `head ${rec.head_length_mm}x${rec.head_width_mm} depth ${rec.head_depth_mm} mm ` +
              `pilot ${rec.pilot_length_mm}x${rec.pilot_width_mm} depth ${rec.pilot_depth_mm} mm ` +
              `angle ${rec.angle_deg} deg corner radius R${rec.corner_radius_mm} mm ` +
              `declared exactly from the validated record; seat/floor/wall ` +
              `surfaces preserved in sim stock` +
              (rec.mating
                ? `; screw clearance head ${rec.mating.head_clearance_mm} mm seat ${rec.mating.seat_clearance_mm} mm shank ${rec.mating.shank_clearance_mm} mm penetration ${rec.mating.penetration_mm} mm measured against recorded screw head D${rec.mating.screw_head_dia_mm} shank D${rec.mating.screw_shank_dia_mm} length ${rec.mating.screw_length_mm} mm`
                : "; screw clearance unmeasured");
          }
        } else if (op === "hingecup") {
          // Flown hinge cup (v428hingecup): the
          // intended cup disc is declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded endmill
          // is checked against the toolpaths, floor
          // probes must read cleared to the cup floor,
          // and probes just outside the wall must still
          // read the opening face (the rings never
          // wandered into the wall stock; the floor/
          // wall are judged in the interval form
          // against the declared disc, where cutting
          // them reads gouge/oopsie). A missing/hostile
          // record or wrong tool (ball-nose substituted)
          // fails by name.
          const rec = jl.hingecup;
          const hcEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "flat";
          });
          const tool = hcEntry ? tools.get(hcEntry.tool_id) : undefined;
          if (jl.hingecup_hostile || !rec) {
            fail("hingecup_record_missing",
              `hingecup layer ${jl.layer}: ${jl.hingecup_hostile ?? "no usable est.hingecup record"} — refusing to declare a guessed hinge cup; re-plan from the STEP`);
          } else if (!hcEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("hingecup_tool_mismatch",
              `layer ${jl.layer} hingecup record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zOpening = hcEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            const [cx, cy] = rec.centre_mm;
            for (const [fx, fy] of [[0, 0], [0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]] as [number, number][]) {
              const p = {
                x: cx + fx * rec.cup_dia_mm / 2,
                y: cy + fy * rec.cup_dia_mm / 2,
              };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: the cup floor inside the
            // declared disc (exactly the validated
            // record, never the moves) — a ring cutting
            // the wall reads gouge against it.
            {
              const ext = rec.tool_dia_mm / 2 + 4;
              const i0 = Math.max(0, Math.floor(
                (cx - rec.cup_dia_mm / 2 - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (cx + rec.cup_dia_mm / 2 + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (cy - rec.cup_dia_mm / 2 - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (cy + rec.cup_dia_mm / 2 + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const gy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const gx = grid.x0 + (i + 0.5) * pitch;
                  if (!hingecupVoidContainsMm(rec, gx, gy)) continue;
                  const idx = j * grid.nx + i;
                  if (zFloor < F[idx]!) F[idx] = zFloor;
                }
              }
            }
            for (const [fx, fy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as [number, number][]) {
              const p = {
                x: cx + fx * (rec.cup_dia_mm / 2 + 1),
                y: cy + fy * (rec.cup_dia_mm / 2 + 1),
              };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h < zOpening - tol) {
                res.failed++;
                if (zOpening - h > res.worst_mm) res.worst_mm = zOpening - h;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed wall probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected wall top=${zOpening.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            res.note =
              `hingecup: centre (${cx},${cy}) cup dia ${rec.cup_dia_mm} mm ` +
              `depth ${rec.depth_mm} mm pilots D${rec.pilot_dia_mm} ` +
              `spacing ${rec.pilot_spacing_mm} mm edge distance ` +
              `${rec.edge_distance_mm} mm declared exactly from the ` +
              `validated record; floor/wall surfaces preserved in sim stock` +
              (rec.seat
                ? `; hinge seat dia clearance ${rec.seat.dia_clearance_mm} mm depth clearance ${rec.seat.depth_clearance_mm} mm spacing diff ${rec.seat.spacing_diff_mm} mm measured against recorded hinge cup D${rec.seat.hinge_cup_dia_mm} depth ${rec.seat.hinge_cup_depth_mm} mm`
                : "; hinge seat unmeasured");
          }
        } else if (op === "camlock") {
          // Flown cam lock (v428camlock): the
          // intended housing disc is declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded endmill
          // is checked against the toolpaths, floor
          // probes must read cleared to the housing floor,
          // and probes just outside the wall must still
          // read the opening face (the rings never
          // wandered into the wall stock; the floor/
          // wall are judged in the interval form
          // against the declared disc, where cutting
          // them reads gouge/oopsie). A missing/hostile
          // record or wrong tool (ball-nose substituted)
          // fails by name.
          const rec = jl.camlock;
          const clEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "flat";
          });
          const tool = clEntry ? tools.get(clEntry.tool_id) : undefined;
          if (jl.camlock_hostile || !rec) {
            fail("camlock_record_missing",
              `camlock layer ${jl.layer}: ${jl.camlock_hostile ?? "no usable est.camlock record"} — refusing to declare a guessed cam lock; re-plan from the STEP`);
          } else if (!clEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("camlock_tool_mismatch",
              `layer ${jl.layer} camlock record names an endmill dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching endmill tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zOpening = clEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            const [cx, cy] = rec.centre_mm;
            for (const [fx, fy] of [[0, 0], [0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]] as [number, number][]) {
              const p = {
                x: cx + fx * rec.housing_dia_mm / 2,
                y: cy + fy * rec.housing_dia_mm / 2,
              };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: the housing floor inside the
            // declared disc (exactly the validated
            // record, never the moves) — a ring cutting
            // the wall reads gouge against it.
            {
              const ext = rec.tool_dia_mm / 2 + 4;
              const i0 = Math.max(0, Math.floor(
                (cx - rec.housing_dia_mm / 2 - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (cx + rec.housing_dia_mm / 2 + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (cy - rec.housing_dia_mm / 2 - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (cy + rec.housing_dia_mm / 2 + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const gy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const gx = grid.x0 + (i + 0.5) * pitch;
                  if (!camlockVoidContainsMm(rec, gx, gy)) continue;
                  const idx = j * grid.nx + i;
                  if (zFloor < F[idx]!) F[idx] = zFloor;
                }
              }
            }
            for (const [fx, fy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as [number, number][]) {
              const p = {
                x: cx + fx * (rec.housing_dia_mm / 2 + 1),
                y: cy + fy * (rec.housing_dia_mm / 2 + 1),
              };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h < zOpening - tol) {
                res.failed++;
                if (zOpening - h > res.worst_mm) res.worst_mm = zOpening - h;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed wall probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected wall top=${zOpening.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            res.note =
              `camlock: centre (${cx},${cy}) housing dia ${rec.housing_dia_mm} mm ` +
              `depth ${rec.depth_mm} mm bolt D${rec.bolt_dia_mm} ` +
              `offset ${rec.bolt_offset_mm} mm edge distance ` +
              `${rec.edge_distance_mm} mm declared exactly from the ` +
              `validated record; floor/wall surfaces preserved in sim stock` +
              (rec.seat
                ? `; cam seat dia clearance ${rec.seat.dia_clearance_mm} mm depth clearance ${rec.seat.depth_clearance_mm} mm bolt dia diff ${rec.seat.bolt_dia_diff_mm} mm measured against recorded cam lock D${rec.seat.cam_dia_mm} depth ${rec.seat.cam_depth_mm} mm`
                : "; cam seat unmeasured");
          }
        } else if (op === "shelfpin") {
          // Flown shelf-pin row (v428shelfpin): the
          // intended hole discs are declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded tool is
          // checked against the toolpaths, floor probes
          // at each centre must read cleared to the hole
          // floor, and probes just outside each wall
          // must still read the opening face. A
          // missing/hostile record or wrong tool
          // (ball-nose substituted) fails by name.
          const rec = jl.shelfpin;
          const spEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "flat";
          });
          const tool = spEntry ? tools.get(spEntry.tool_id) : undefined;
          if (jl.shelfpin_hostile || !rec) {
            fail("shelfpin_record_missing",
              `shelfpin layer ${jl.layer}: ${jl.shelfpin_hostile ?? "no usable est.shelfpin record"} — refusing to declare a guessed shelf-pin row; re-plan from the STEP`);
          } else if (!spEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("shelfpin_tool_mismatch",
              `layer ${jl.layer} shelfpin record names a tool dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zOpening = spEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            for (const [cx, cy] of rec.centres_mm) {
              const h = heightAt(grid, cx, cy);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${cx.toFixed(2)},${cy.toFixed(2)}) expected floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
              for (const [fx, fy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as [number, number][]) {
                const p = {
                  x: cx + fx * (rec.hole_dia_mm / 2 + 1),
                  y: cy + fy * (rec.hole_dia_mm / 2 + 1),
                };
                const wh = heightAt(grid, p.x, p.y);
                res.probes++;
                if (wh < zOpening - tol) {
                  res.failed++;
                  if (zOpening - wh > res.worst_mm) res.worst_mm = zOpening - wh;
                  if (process.env.SIM_VERIFY_DEBUG) {
                    console.error(`[debug] failed wall probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected wall top=${zOpening.toFixed(2)} sim h=${wh.toFixed(2)}`);
                  }
                }
              }
            }
            // Intended floor F: the hole floors inside
            // the declared discs (exactly the validated
            // record, never the moves) — a plunge
            // cutting the wall reads gouge against it.
            {
              const ext = rec.tool_dia_mm / 2 + 4;
              const minX = Math.min(...rec.centres_mm.map(([x]) => x));
              const maxX = Math.max(...rec.centres_mm.map(([x]) => x));
              const minY = Math.min(...rec.centres_mm.map(([, y]) => y));
              const maxY = Math.max(...rec.centres_mm.map(([, y]) => y));
              const i0 = Math.max(0, Math.floor(
                (minX - rec.hole_dia_mm / 2 - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (maxX + rec.hole_dia_mm / 2 + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (minY - rec.hole_dia_mm / 2 - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (maxY + rec.hole_dia_mm / 2 + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const gy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const gx = grid.x0 + (i + 0.5) * pitch;
                  if (!shelfpinVoidContainsMm(rec, gx, gy)) continue;
                  const idx = j * grid.nx + i;
                  if (zFloor < F[idx]!) F[idx] = zFloor;
                }
              }
            }
            res.note =
              `shelfpin: ${rec.centres_mm.length} holes dia ${rec.hole_dia_mm} mm ` +
              `depth ${rec.depth_mm} mm pitch ${rec.pitch_mm} mm ` +
              `pitch dev ${rec.pitch_dev_mm} mm straightness ${rec.straightness_mm} mm ` +
              `edge distance ${rec.edge_distance_mm} mm declared exactly from the ` +
              `validated record; floor/wall surfaces preserved in sim stock` +
              (rec.fit
                ? `; pin fit dia clearance ${rec.fit.dia_clearance_mm} mm depth clearance ${rec.fit.depth_clearance_mm} mm measured against recorded pin D${rec.fit.pin_dia_mm} length ${rec.fit.pin_length_mm} mm`
                : "; pin fit unmeasured");
          }
        } else if (op === "foldvgroove") {
          // Flown fold V-groove (v428foldvgroove): the
          // intended V volume is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded V-bit is checked against
          // the toolpaths, apex probes must read cleared
          // to the apex floor (the hinge skin below it
          // stays), and probes just outside the opening
          // band must still read the opening face. A
          // missing/hostile record or wrong tool
          // (ball-nose/endmill substituted) fails by name.
          const rec = jl.foldvgroove;
          const fvEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "v-bit";
          });
          const tool = fvEntry ? tools.get(fvEntry.tool_id) : undefined;
          if (jl.foldvgroove_hostile || !rec) {
            fail("foldvgroove_record_missing",
              `foldvgroove layer ${jl.layer}: ${jl.foldvgroove_hostile ?? "no usable est.foldvgroove record"} — refusing to declare a guessed fold groove; re-plan from the STEP`);
          } else if (!fvEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01 ||
              typeof tool.angleDeg !== "number" ||
              Math.abs(tool.angleDeg - rec.tool_angle_deg) > 0.01) {
            fail("foldvgroove_tool_mismatch",
              `layer ${jl.layer} foldvgroove record names a V-bit ${rec.tool_angle_deg} deg dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm angle ${tool.angleDeg}` : "no matching V-bit tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose/endmill never substituted)`);
          } else {
            const zOpening = fvEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const len = Math.max(rec.span_mm, 1e-9);
            const ux = (ex - sx) / len, uy = (ey - sy) / len;
            const nx = -uy, ny = ux;
            for (const t of [0.25, 0.5, 0.75]) {
              const p = { x: sx + t * (ex - sx), y: sy + t * (ey - sy) };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected apex floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: the V surface zFloor +
            // depth - depthAt(d) at apex distance d
            // (exactly the validated record, never the
            // moves) — a traverse cutting a wall or the
            // hinge skin reads gouge against it.
            {
              const halfW = rec.width_mm / 2;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - halfW - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + halfW + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - halfW - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + halfW + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const d = foldvgrooveApexDistanceMm(rec, cx, cy);
                  if (d > halfW) continue;
                  const surf = zFloor + rec.depth_mm -
                    foldvgrooveDepthAtMm(rec, d);
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const wallOff = rec.width_mm / 2 + 1;
            for (const sign of [1, -1]) {
              const p = {
                x: sx + 0.5 * (ex - sx) + sign * wallOff * nx,
                y: sy + 0.5 * (ey - sy) + sign * wallOff * ny,
              };
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h < zOpening - tol) {
                res.failed++;
                if (zOpening - h > res.worst_mm) res.worst_mm = zOpening - h;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed wall probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected wall top=${zOpening.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            res.note =
              `foldvgroove: apex (${sx},${sy})-(${ex},${ey}) ends ${rec.start_form}/${rec.end_form} ` +
              `span ${rec.span_mm} mm width ${rec.width_mm} mm ` +
              `depth ${rec.depth_mm} mm included angle ${rec.included_angle_deg} deg ` +
              `thickness ${rec.thickness_mm} mm hinge skin ${rec.skin_mm} mm declared exactly from the ` +
              `validated record; groove walls and hinge skin preserved in sim stock` +
              (rec.fold_angle_deg !== undefined
                ? `; fold clearance ${rec.fold_clearance_deg} deg measured against recorded fold angle ${rec.fold_angle_deg} deg`
                : "; fold clearance unmeasured");
          }
        } else if (op === "ventslot") {
          // Flown vent slot array (v428ventslot): the
          // intended slot capsules are declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded tool is
          // checked against the toolpaths, probes at
          // each slot centre/end centre must read
          // cleared through, and land probes midway
          // between adjacent slots must still read the
          // opening face (the lands survive). A
          // missing/hostile record or wrong tool
          // (ball-nose substituted) fails by name.
          const rec = jl.ventslot;
          const vsEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "flat";
          });
          const tool = vsEntry ? tools.get(vsEntry.tool_id) : undefined;
          if (jl.ventslot_hostile || !rec) {
            fail("ventslot_record_missing",
              `ventslot layer ${jl.layer}: ${jl.ventslot_hostile ?? "no usable est.ventslot record"} — refusing to declare a guessed vent array; re-plan from the STEP`);
          } else if (!vsEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("ventslot_tool_mismatch",
              `layer ${jl.layer} ventslot record names a tool dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zOpening = vsEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            for (const centre of rec.centres_mm) {
              const probes: [number, number][] = [
                centre,
                ...ventslotEndCentresMm(rec, centre),
              ];
              for (const [px, py] of probes) {
                const h = heightAt(grid, px, py);
                res.probes++;
                if (h > zFloor + tol) {
                  res.failed++;
                  if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                  if (process.env.SIM_VERIFY_DEBUG) {
                    console.error(`[debug] failed probe ${jl.layer}: (${px.toFixed(2)},${py.toFixed(2)}) expected through floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                  }
                }
              }
            }
            for (let i = 1; i < rec.centres_mm.length; i++) {
              const a = rec.centres_mm[i - 1]!;
              const b = rec.centres_mm[i]!;
              const px = (a[0] + b[0]) / 2;
              const py = (a[1] + b[1]) / 2;
              const wh = heightAt(grid, px, py);
              res.probes++;
              if (wh < zOpening - tol) {
                res.failed++;
                if (zOpening - wh > res.worst_mm) res.worst_mm = zOpening - wh;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed land probe ${jl.layer}: (${px.toFixed(2)},${py.toFixed(2)}) expected land top=${zOpening.toFixed(2)} sim h=${wh.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: through inside the
            // declared capsules (exactly the validated
            // record, never the moves) — a pass cutting
            // a land/wall reads gouge against it.
            {
              const ext = rec.tool_dia_mm / 2 + 4;
              const halfL = rec.slot_length_mm / 2;
              const halfW = rec.slot_width_mm / 2;
              const minX = Math.min(...rec.centres_mm.map(([x]) => x)) -
                (rec.orientation === "x" ? halfL : halfW);
              const maxX = Math.max(...rec.centres_mm.map(([x]) => x)) +
                (rec.orientation === "x" ? halfL : halfW);
              const minY = Math.min(...rec.centres_mm.map(([, y]) => y)) -
                (rec.orientation === "x" ? halfW : halfL);
              const maxY = Math.max(...rec.centres_mm.map(([, y]) => y)) +
                (rec.orientation === "x" ? halfW : halfL);
              const i0 = Math.max(0, Math.floor(
                (minX - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (maxX + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (minY - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (maxY + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const gy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const gx = grid.x0 + (i + 0.5) * pitch;
                  if (!ventslotVoidContainsMm(rec, gx, gy)) continue;
                  const idx = j * grid.nx + i;
                  if (zFloor < F[idx]!) F[idx] = zFloor;
                }
              }
            }
            res.note =
              `ventslot: ${rec.centres_mm.length} slots ` +
              `${rec.slot_length_mm}x${rec.slot_width_mm} mm ` +
              `depth ${rec.depth_mm} mm pitch ${rec.pitch_mm} mm ` +
              `land ${rec.land_mm} mm open area ${rec.open_area_mm2} mm2 ` +
              `declared exactly from the validated record; ` +
              `lands/wall surfaces preserved in sim stock` +
              (rec.airflow
                ? `; airflow ratio ${rec.airflow.ratio} surplus ${rec.airflow.surplus_mm2} mm2 measured against recorded required open area ${rec.airflow.required_open_area_mm2} mm2`
                : "; airflow unmeasured");
          }
        } else if (op === "orringgroove") {
          // Flown O-ring groove (v428orringgroove): the
          // intended annulus is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded tool is checked against
          // the toolpaths, mean-radius probes must read
          // the groove floor, and island/outside land
          // probes must still read the opening face (the
          // seal lands survive). A missing/hostile
          // record or wrong tool (ball-nose substituted)
          // fails by name.
          const rec = jl.orringgroove;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "flat";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.orringgroove_hostile || !rec) {
            fail("orringgroove_record_missing",
              `orringgroove layer ${jl.layer}: ${jl.orringgroove_hostile ?? "no usable est.orringgroove record"} — refusing to declare a guessed O-ring groove; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("orringgroove_tool_mismatch",
              `layer ${jl.layer} orringgroove record names a tool dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zOpening = ogEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            for (let i = 0; i < 8; i++) {
              const a = (i / 8) * 2 * Math.PI;
              const px = rec.centre_mm[0] + rec.mean_radius_mm * Math.cos(a);
              const py = rec.centre_mm[1] + rec.mean_radius_mm * Math.sin(a);
              const h = heightAt(grid, px, py);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${px.toFixed(2)},${py.toFixed(2)}) expected groove floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            const islandR = rec.bore_dia_mm !== undefined
              ? (rec.bore_dia_mm / 2 + rec.inner_radius_mm) / 2
              : rec.inner_radius_mm / 2;
            const landProbes: [number, number][] = [
              [rec.centre_mm[0] + islandR, rec.centre_mm[1]],
              [rec.centre_mm[0] + rec.outer_radius_mm +
                Math.min(2, Math.max(0.5, rec.edge_land_mm / 2)),
                rec.centre_mm[1]],
            ];
            for (const [px, py] of landProbes) {
              const wh = heightAt(grid, px, py);
              res.probes++;
              if (wh < zOpening - tol) {
                res.failed++;
                if (zOpening - wh > res.worst_mm) res.worst_mm = zOpening - wh;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed land probe ${jl.layer}: (${px.toFixed(2)},${py.toFixed(2)}) expected land top=${zOpening.toFixed(2)} sim h=${wh.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: groove depth inside the
            // declared annulus (exactly the validated
            // record, never the moves) — a pass cutting
            // a land/wall reads gouge against it.
            {
              const ext = rec.tool_dia_mm / 2 + 4;
              const minX = rec.centre_mm[0] - rec.outer_radius_mm;
              const maxX = rec.centre_mm[0] + rec.outer_radius_mm;
              const minY = rec.centre_mm[1] - rec.outer_radius_mm;
              const maxY = rec.centre_mm[1] + rec.outer_radius_mm;
              const i0 = Math.max(0, Math.floor(
                (minX - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (maxX + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (minY - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (maxY + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const gy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const gx = grid.x0 + (i + 0.5) * pitch;
                  if (!orringgrooveVoidContainsMm(rec, gx, gy)) continue;
                  const idx = j * grid.nx + i;
                  if (zFloor < F[idx]!) F[idx] = zFloor;
                }
              }
            }
            res.note =
              `orringgroove: centre (${rec.centre_mm[0]},${rec.centre_mm[1]}) ` +
              `inner radius ${rec.inner_radius_mm} mm outer radius ` +
              `${rec.outer_radius_mm} mm width ${rec.groove_width_mm} mm ` +
              `depth ${rec.depth_mm} mm declared exactly from the ` +
              `validated record; floor/wall/island surfaces preserved ` +
              `in sim stock` +
              (rec.seat
                ? `; seal seat squeeze ${rec.seat.squeeze_pct}% width clearance ${rec.seat.width_clearance_mm} mm stretch ${rec.seat.stretch_pct}% measured against recorded ring cross-section ${rec.seat.ring_cross_section_mm} mm inner dia ${rec.seat.ring_inner_dia_mm} mm`
                : "; seal seat unmeasured");
          }
        } else if (op === "kerfbend") {
          // Flown kerf bend array (v428kerfbend): the
          // intended slot capsules are declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded tool is
          // checked against the toolpaths, probes at
          // each slot centre/end centre must read
          // cleared to the floor, and land probes midway
          // between adjacent slots must still read the
          // opening face (the lands survive). A
          // missing/hostile record or wrong tool
          // (ball-nose substituted) fails by name.
          const rec = jl.kerfbend;
          const vsEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "flat";
          });
          const tool = vsEntry ? tools.get(vsEntry.tool_id) : undefined;
          if (jl.kerfbend_hostile || !rec) {
            fail("kerfbend_record_missing",
              `kerfbend layer ${jl.layer}: ${jl.kerfbend_hostile ?? "no usable est.kerfbend record"} — refusing to declare a guessed kerf pattern; re-plan from the STEP`);
          } else if (!vsEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("kerfbend_tool_mismatch",
              `layer ${jl.layer} kerfbend record names a tool dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zOpening = vsEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            for (const centre of rec.centres_mm) {
              const probes: [number, number][] = [
                centre,
                ...kerfbendEndCentresMm(rec, centre),
              ];
              for (const [px, py] of probes) {
                const h = heightAt(grid, px, py);
                res.probes++;
                if (h > zFloor + tol) {
                  res.failed++;
                  if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                  if (process.env.SIM_VERIFY_DEBUG) {
                    console.error(`[debug] failed probe ${jl.layer}: (${px.toFixed(2)},${py.toFixed(2)}) expected blind floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                  }
                }
              }
            }
            for (let i = 1; i < rec.centres_mm.length; i++) {
              const a = rec.centres_mm[i - 1]!;
              const b = rec.centres_mm[i]!;
              const px = (a[0] + b[0]) / 2;
              const py = (a[1] + b[1]) / 2;
              const wh = heightAt(grid, px, py);
              res.probes++;
              if (wh < zOpening - tol) {
                res.failed++;
                if (zOpening - wh > res.worst_mm) res.worst_mm = zOpening - wh;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed land probe ${jl.layer}: (${px.toFixed(2)},${py.toFixed(2)}) expected land top=${zOpening.toFixed(2)} sim h=${wh.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: blind floor inside the
            // declared capsules (exactly the validated
            // record, never the moves) — a pass cutting
            // a land/wall reads gouge against it.
            {
              const ext = rec.tool_dia_mm / 2 + 4;
              const halfL = rec.slot_length_mm / 2;
              const halfW = rec.slot_width_mm / 2;
              const minX = Math.min(...rec.centres_mm.map(([x]) => x)) -
                (rec.orientation === "x" ? halfL : halfW);
              const maxX = Math.max(...rec.centres_mm.map(([x]) => x)) +
                (rec.orientation === "x" ? halfL : halfW);
              const minY = Math.min(...rec.centres_mm.map(([, y]) => y)) -
                (rec.orientation === "x" ? halfW : halfL);
              const maxY = Math.max(...rec.centres_mm.map(([, y]) => y)) +
                (rec.orientation === "x" ? halfW : halfL);
              const i0 = Math.max(0, Math.floor(
                (minX - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (maxX + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (minY - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (maxY + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const gy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const gx = grid.x0 + (i + 0.5) * pitch;
                  if (!kerfbendVoidContainsMm(rec, gx, gy)) continue;
                  const idx = j * grid.nx + i;
                  if (zFloor < F[idx]!) F[idx] = zFloor;
                }
              }
            }
            res.note =
              `kerfbend: ${rec.centres_mm.length} slots ` +
              `${rec.slot_length_mm}x${rec.slot_width_mm} mm ` +
              `depth ${rec.depth_mm} mm pitch ${rec.pitch_mm} mm ` +
              `land ${rec.land_mm} mm skin ${rec.skin_mm} mm ` +
              `pattern span ${rec.pattern_span_mm} mm ` +
              `declared exactly from the validated record; ` +
              `lands/wall surfaces and skin preserved in sim stock` +
              (rec.bend
                ? `; bend clearance ${rec.bend.clearance_mm} mm strain ${rec.bend.outer_strain_ratio} measured against recorded bend radius ${rec.bend.radius_mm} mm angle ${rec.bend.angle_deg} deg`
                : "; bend unmeasured");
          }
        } else if (op === "commonline") {
          // Flown common-line shared edge
          // (v428commonline): the intended kerf capsule
          // is declared in sim_validate from the
          // validated record — never the moves. Here the
          // recorded tool is checked, centreline probes
          // outside tab bridges must read through, tab
          // bridge probes must still hold tab material,
          // and probes 1 mm inside each part surface
          // must still read full height (both surfaces
          // preserved). Hostile record/wrong tool fails
          // by name.
          const rec = jl.commonline;
          const clEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "flat";
          });
          const tool = clEntry ? tools.get(clEntry.tool_id) : undefined;
          if (jl.commonline_hostile || !rec) {
            fail("commonline_record_missing",
              `commonline layer ${jl.layer}: ${jl.commonline_hostile ?? "no usable est.commonline record"} — refusing to declare a guessed shared edge; re-plan from the STEP`);
          } else if (!clEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool_dia_mm) > 0.01) {
            fail("commonline_tool_mismatch",
              `layer ${jl.layer} commonline record names a tool dia ${rec.tool_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tool"} — the verifier checks the recorded tool, never a guessed one (ball-nose never substituted)`);
          } else {
            const zTop = clEntry.z_top_mm;
            const zBot = clEntry.z_bottom_mm;
            // Tab spans are flown-centreline coords;
            // convert to shared-segment coords.
            const spans = commonlineTabSpansMm(rec).map(
              ([a, b]): [number, number] => [
                a - rec.tool_dia_mm / 2, b - rec.tool_dia_mm / 2,
              ]);
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const L = rec.shared_length_mm;
            const ux = (ex - sx) / L, uy = (ey - sy) / L;
            const nxv = -uy, nyv = ux;
            const probe = (px: number, py: number, ok: (h: number) => boolean, expected: number) => {
              const h = heightAt(grid, px, py);
              res.probes++;
              if (!ok(h)) {
                res.failed++;
                const d = Math.abs(h - expected);
                if (d > res.worst_mm) res.worst_mm = d;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed commonline probe ${jl.layer}: (${px.toFixed(2)},${py.toFixed(2)}) expected ${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            };
            for (const t of [0.08, 0.3, 0.5, 0.7, 0.92]) {
              const s = t * L;
              if (spans.some(([a, b]) => s > a - 1 && s < b + 1)) continue;
              probe(sx + ux * s, sy + uy * s,
                (h) => h <= zBot + tol, zBot);
            }
            for (const [a, b] of spans) {
              const s = (a + b) / 2;
              probe(sx + ux * s, sy + uy * s,
                (h) => h >= zBot + rec.tab_thickness_mm - tol,
                zBot + rec.tab_thickness_mm);
            }
            for (const sideSign of [1, -1]) {
              for (const t of [0.25, 0.5, 0.75]) {
                const s = t * L;
                const off = rec.tool_dia_mm / 2 + 1;
                probe(sx + ux * s + nxv * off * sideSign,
                  sy + uy * s + nyv * off * sideSign,
                  (h) => h >= zTop - tol, zTop);
              }
            }
            {
              const ext = rec.tool_dia_mm / 2 + 4;
              const minX = Math.min(sx, ex) - ext, maxX = Math.max(sx, ex) + ext;
              const minY = Math.min(sy, ey) - ext, maxY = Math.max(sy, ey) + ext;
              const i0 = Math.max(0, Math.floor((minX - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil((maxX + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor((minY - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil((maxY + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const gy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const gx = grid.x0 + (i + 0.5) * pitch;
                  if (!commonlineVoidContainsMm(rec, gx, gy)) continue;
                  const idx = j * grid.nx + i;
                  if (zBot < F[idx]!) F[idx] = zBot;
                }
              }
            }
            res.note =
              `commonline: shared edge ${rec.shared_length_mm} mm between ` +
              `${rec.parts.join(" and ")} flown once (${rec.flown_length_mm} mm ` +
              `centreline) at one-kerf gap ${rec.gap_after_mm} mm, width ` +
              `saving ${rec.width_saving_mm} mm, area saving ` +
              `${rec.area_saving_mm2} mm2, ${rec.tab_count} tab bridge(s); ` +
              `declared exactly from the validated record; both part ` +
              `surfaces preserved in sim stock`;
          }
        } else if (op === "penciltrace") {
          // Flown pencil valley (v428penciltrace): the
          // intended valley opening is declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded ball-nose
          // is checked against the toolpaths, contact
          // line probes must read cleared to the valley
          // bottom (pencil leftover zero), wall probes
          // must read the valley surface, and land
          // probes outside the opening must still read
          // the opening face. A missing/hostile record
          // or wrong tool (endmill/core-box substituted)
          // fails by name.
          const rec = jl.penciltrace;
          const ptEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "ball-nose";
          });
          const tool = ptEntry ? tools.get(ptEntry.tool_id) : undefined;
          if (jl.penciltrace_hostile || !rec) {
            fail("penciltrace_record_missing",
              `penciltrace layer ${jl.layer}: ${jl.penciltrace_hostile ?? "no usable est.penciltrace record"} — refusing to declare a guessed valley; re-plan from the STEP`);
          } else if (!ptEntry || !tool ||
              Math.abs(tool.diameterMm - rec.ball_dia_mm) > 0.01) {
            fail("penciltrace_tool_mismatch",
              `layer ${jl.layer} penciltrace record names a ball dia ${rec.ball_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching ball-nose tool"} — the verifier checks the recorded tool, never a guessed one (endmill/core-box never substituted)`);
          } else {
            const zOpening = ptEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            const { vx, vy } = penciltraceFrame(rec);
            const [traceStart, traceEnd] = penciltraceTraceEndsMm(rec);
            const mid: [number, number] = [
              (rec.start_mm[0] + rec.end_mm[0]) / 2,
              (rec.start_mm[1] + rec.end_mm[1]) / 2,
            ];
            for (const [px, py] of [traceStart, mid, traceEnd]) {
              const h = heightAt(grid, px, py);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${px.toFixed(2)},${py.toFixed(2)}) expected valley bottom=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            for (const sign of [-1, 1]) {
              const across = sign * (rec.opening_width_mm / 2 - 2);
              const px = mid[0] + vx * across;
              const py = mid[1] + vy * across;
              const want = zOpening -
                penciltraceSurfaceDepthMm(rec, across);
              const h = heightAt(grid, px, py);
              res.probes++;
              if (h > want + tol + rec.raster_leftover_mm) {
                res.failed++;
                if (h - want > res.worst_mm) res.worst_mm = h - want;
              }
              const landAcross = sign * (rec.opening_width_mm / 2 + 3);
              const lx = mid[0] + vx * landAcross;
              const ly = mid[1] + vy * landAcross;
              const lh = heightAt(grid, lx, ly);
              res.probes++;
              if (lh < zOpening - tol) {
                res.failed++;
                if (zOpening - lh > res.worst_mm) {
                  res.worst_mm = zOpening - lh;
                }
              }
            }
            // Intended floor F: valley surface inside
            // the declared opening rectangle (exactly
            // the validated record, never the moves) — a
            // pass cutting a wall/land reads gouge.
            {
              const ext = rec.ball_dia_mm / 2 + 4;
              const halfOpen = rec.opening_width_mm / 2;
              const corners = [
                [rec.start_mm[0] - vx * halfOpen, rec.start_mm[1] - vy * halfOpen],
                [rec.end_mm[0] - vx * halfOpen, rec.end_mm[1] - vy * halfOpen],
                [rec.end_mm[0] + vx * halfOpen, rec.end_mm[1] + vy * halfOpen],
                [rec.start_mm[0] + vx * halfOpen, rec.start_mm[1] + vy * halfOpen],
              ];
              const minX = Math.min(...corners.map(([x]) => x!));
              const maxX = Math.max(...corners.map(([x]) => x!));
              const minY = Math.min(...corners.map(([, y]) => y!));
              const maxY = Math.max(...corners.map(([, y]) => y!));
              const i0 = Math.max(0, Math.floor(
                (minX - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (maxX + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (minY - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (maxY + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const gy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const gx = grid.x0 + (i + 0.5) * pitch;
                  if (!penciltraceVoidContainsMm(rec, gx, gy)) continue;
                  const dx = gx - rec.start_mm[0];
                  const dy = gy - rec.start_mm[1];
                  const across = dx * vx + dy * vy;
                  const want = zOpening -
                    penciltraceSurfaceDepthMm(rec, across);
                  const idx = j * grid.nx + i;
                  if (want < F[idx]!) F[idx] = want;
                }
              }
            }
            res.note =
              `penciltrace: contact line ` +
              `(${rec.start_mm[0]},${rec.start_mm[1]})-` +
              `(${rec.end_mm[0]},${rec.end_mm[1]}) length ` +
              `${rec.length_mm} mm fillet R${rec.fillet_radius_mm} ` +
              `mm depth ${rec.depth_mm} mm opening width ` +
              `${rec.opening_width_mm} mm declared exactly from ` +
              `the validated record; valley surfaces/lands ` +
              `preserved in sim stock; raster leftover ` +
              `${rec.raster_leftover_mm} mm reduced to pencil ` +
              `leftover ${rec.pencil_leftover_mm} mm`;
          }
        } else if (op === "waterline") {
          // Flown waterline crater (v428waterline): the
          // intended crater volume is declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded ball-nose
          // is checked against the toolpaths, floor
          // probes must read cleared to the crater floor
          // (within the clearing scallop), wall probes
          // must read the steep wall surface (within the
          // waterline scallop), and land probes outside
          // the opening must still read the opening face.
          // A missing/hostile record or wrong tool
          // (endmill/core-box substituted) fails by name.
          const rec = jl.waterline;
          const wlEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "ball-nose";
          });
          const tool = wlEntry ? tools.get(wlEntry.tool_id) : undefined;
          if (jl.waterline_hostile || !rec) {
            fail("waterline_record_missing",
              `waterline layer ${jl.layer}: ${jl.waterline_hostile ?? "no usable est.waterline record"} — refusing to declare a guessed crater; re-plan from the STEP`);
          } else if (!wlEntry || !tool ||
              Math.abs(tool.diameterMm - rec.ball_dia_mm) > 0.01) {
            fail("waterline_tool_mismatch",
              `layer ${jl.layer} waterline record names a ball dia ${rec.ball_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching ball-nose tool"} — the verifier checks the recorded tool, never a guessed one (endmill/core-box never substituted)`);
          } else {
            const zOpening = wlEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            const rb = rec.ball_dia_mm / 2;
            const floorScallop = rb - Math.sqrt(Math.max(0,
              rb * rb - (rec.ball_dia_mm / 4) ** 2));
            for (const [px, py] of [
              rec.centre_mm,
              [rec.centre_mm[0] + rec.floor_radius_mm / 2, rec.centre_mm[1]],
              [rec.centre_mm[0], rec.centre_mm[1] - rec.floor_radius_mm / 2],
            ] as [number, number][]) {
              const h = heightAt(grid, px, py);
              res.probes++;
              if (h > zFloor + tol + floorScallop) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${px.toFixed(2)},${py.toFixed(2)}) expected crater floor=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            for (const sign of [-1, 1]) {
              const radius = (rec.opening_radius_mm + rec.floor_radius_mm) / 2;
              const px = rec.centre_mm[0] + sign * radius;
              const py = rec.centre_mm[1];
              const want = zOpening -
                waterlineSurfaceDepthMm(rec, radius);
              const h = heightAt(grid, px, py);
              res.probes++;
              // Steep wall: the scallop ridge protrudes
              // normal to the wall, which at a fixed
              // radius reads scallop*tan(phi) of height,
              // and the probed grid cell centre sits up
              // to ~pitch/2 radially from the probe
              // point (pitch/2*tan(phi) more) — allowance,
              // not a wall claim.
              const tanPhi =
                Math.tan(rec.wall_angle_deg * Math.PI / 180);
              const cellAllowance = pitch * tanPhi * 0.75;
              if (h > want + tol +
                  rec.waterline_scallop_mm * tanPhi +
                  cellAllowance) {
                res.failed++;
                if (h - want > res.worst_mm) {
                  res.worst_mm = h - want;
                }
              }
              const landR = rec.opening_radius_mm + 3;
              const lx = rec.centre_mm[0] + sign * landR;
              const lh = heightAt(grid, lx, py);
              res.probes++;
              if (lh < zOpening - tol) {
                res.failed++;
                if (zOpening - lh > res.worst_mm) {
                  res.worst_mm = zOpening - lh;
                }
              }
            }
            // Intended floor F: crater surface inside
            // the declared opening disc (exactly the
            // validated record, never the moves) — a
            // contour cutting the wall/land reads gouge.
            {
              const ext = rec.ball_dia_mm / 2 + 4;
              const minX = rec.centre_mm[0] - rec.opening_radius_mm;
              const maxX = rec.centre_mm[0] + rec.opening_radius_mm;
              const minY = rec.centre_mm[1] - rec.opening_radius_mm;
              const maxY = rec.centre_mm[1] + rec.opening_radius_mm;
              const i0 = Math.max(0, Math.floor(
                (minX - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (maxX + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (minY - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (maxY + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const gy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const gx = grid.x0 + (i + 0.5) * pitch;
                  if (!waterlineVoidContainsMm(rec, gx, gy)) continue;
                  const radius = Math.hypot(
                    gx - rec.centre_mm[0], gy - rec.centre_mm[1]);
                  const want = zOpening -
                    waterlineSurfaceDepthMm(rec, radius);
                  const idx = j * grid.nx + i;
                  if (want < F[idx]!) F[idx] = want;
                }
              }
            }
            res.note =
              `waterline: crater centre ` +
              `(${rec.centre_mm[0]},${rec.centre_mm[1]}) opening ` +
              `radius ${rec.opening_radius_mm} mm floor radius ` +
              `${rec.floor_radius_mm} mm depth ${rec.depth_mm} ` +
              `mm wall angle ${rec.wall_angle_deg} deg declared ` +
              `exactly from the validated record; steep wall/` +
              `floor/lands preserved in sim stock; raster ` +
              `scallop ${rec.raster_scallop_mm} mm reduced to ` +
              `waterline scallop ${rec.waterline_scallop_mm} mm`;
          }
        } else if (op === "flowline") {
          // Flown flowline trough (v428flowline): the
          // intended trough opening is declared in
          // sim_validate from the validated record —
          // never the moves. Here the recorded ball-nose
          // is checked against the toolpaths, bottom-line
          // probes must read cleared to the trough
          // bottom (centre flow pass), surface probes
          // must read the trough surface (within the
          // flowline scallop), and land probes outside
          // the boundary curves must still read the
          // opening face. A missing/hostile record or
          // wrong tool (endmill/core-box substituted)
          // fails by name.
          const rec = jl.flowline;
          const flEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "ball-nose";
          });
          const tool = flEntry ? tools.get(flEntry.tool_id) : undefined;
          if (jl.flowline_hostile || !rec) {
            fail("flowline_record_missing",
              `flowline layer ${jl.layer}: ${jl.flowline_hostile ?? "no usable est.flowline record"} — refusing to declare a guessed trough; re-plan from the STEP`);
          } else if (!flEntry || !tool ||
              Math.abs(tool.diameterMm - rec.ball_dia_mm) > 0.01) {
            fail("flowline_tool_mismatch",
              `layer ${jl.layer} flowline record names a ball dia ${rec.ball_dia_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching ball-nose tool"} — the verifier checks the recorded tool, never a guessed one (endmill/core-box never substituted)`);
          } else {
            const zOpening = flEntry.z_top_mm;
            const zFloor = zOpening - rec.depth_mm;
            const { vx, vy } = flowlineFrame(rec);
            const [passStart, passEnd] = flowlinePassEndsMm(rec);
            const mid: [number, number] = [
              (rec.start_mm[0] + rec.end_mm[0]) / 2,
              (rec.start_mm[1] + rec.end_mm[1]) / 2,
            ];
            for (const [px, py] of [passStart, mid, passEnd]) {
              const h = heightAt(grid, px, py);
              res.probes++;
              if (h > zFloor + tol) {
                res.failed++;
                if (h - zFloor > res.worst_mm) res.worst_mm = h - zFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${px.toFixed(2)},${py.toFixed(2)}) expected trough bottom=${zFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            for (const sign of [-1, 1]) {
              const across = sign * (rec.boundary_span_mm / 2 - 2);
              const px = mid[0] + vx * across;
              const py = mid[1] + vy * across;
              const want = zOpening -
                flowlineSurfaceDepthMm(rec, across);
              const h = heightAt(grid, px, py);
              res.probes++;
              // Surface slope at the probe: the scallop
              // ridge protrudes normal to the surface,
              // reading scallop/cos(slope) of height, and
              // the probed grid cell centre sits up to
              // ~pitch/2 across from the probe point
              // (pitch/2*tan(slope) more) — allowance, not
              // a surface claim.
              const sinSlope = Math.abs(across) / rec.radius_mm;
              const cosSlope = Math.sqrt(Math.max(0.05,
                1 - sinSlope * sinSlope));
              const cellAllowance = pitch * (sinSlope / cosSlope) * 0.75;
              if (h > want + tol +
                  rec.flowline_scallop_mm / cosSlope +
                  cellAllowance) {
                res.failed++;
                if (h - want > res.worst_mm) {
                  res.worst_mm = h - want;
                }
              }
              const landAcross = sign * (rec.boundary_span_mm / 2 + 3);
              const lx = mid[0] + vx * landAcross;
              const ly = mid[1] + vy * landAcross;
              const lh = heightAt(grid, lx, ly);
              res.probes++;
              if (lh < zOpening - tol) {
                res.failed++;
                if (zOpening - lh > res.worst_mm) {
                  res.worst_mm = zOpening - lh;
                }
              }
            }
            // Intended floor F: trough surface inside
            // the declared opening rectangle (exactly
            // the validated record, never the moves) — a
            // pass cutting the surface/land reads gouge.
            {
              const ext = rec.ball_dia_mm / 2 + 4;
              const halfSpan = rec.boundary_span_mm / 2;
              const corners = [
                [rec.start_mm[0] - vx * halfSpan, rec.start_mm[1] - vy * halfSpan],
                [rec.end_mm[0] - vx * halfSpan, rec.end_mm[1] - vy * halfSpan],
                [rec.end_mm[0] + vx * halfSpan, rec.end_mm[1] + vy * halfSpan],
                [rec.start_mm[0] + vx * halfSpan, rec.start_mm[1] + vy * halfSpan],
              ];
              const minX = Math.min(...corners.map(([x]) => x!));
              const maxX = Math.max(...corners.map(([x]) => x!));
              const minY = Math.min(...corners.map(([, y]) => y!));
              const maxY = Math.max(...corners.map(([, y]) => y!));
              const i0 = Math.max(0, Math.floor(
                (minX - ext - pitch - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (maxX + ext + pitch - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (minY - ext - pitch - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (maxY + ext + pitch - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const gy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const gx = grid.x0 + (i + 0.5) * pitch;
                  if (!flowlineVoidContainsMm(rec, gx, gy)) continue;
                  const dx = gx - rec.start_mm[0];
                  const dy = gy - rec.start_mm[1];
                  const across = dx * vx + dy * vy;
                  const want = zOpening -
                    flowlineSurfaceDepthMm(rec, across);
                  const idx = j * grid.nx + i;
                  if (want < F[idx]!) F[idx] = want;
                }
              }
            }
            res.note =
              `flowline: centreline ` +
              `(${rec.start_mm[0]},${rec.start_mm[1]})-` +
              `(${rec.end_mm[0]},${rec.end_mm[1]}) length ` +
              `${rec.length_mm} mm radius R${rec.radius_mm} ` +
              `mm depth ${rec.depth_mm} mm boundary span ` +
              `${rec.boundary_span_mm} mm declared exactly from ` +
              `the validated record; trough surface/lands ` +
              `preserved in sim stock; raster scallop ` +
              `${rec.raster_scallop_mm} mm reduced to flowline ` +
              `scallop ${rec.flowline_scallop_mm} mm`;
          }
        } else if (op === "ogee") {
          // Flown ogee edge (v428ogeeedge): the intended
          // S-curve volume is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded ogee bit is checked against
          // the toolpaths, mid-band probes must read
          // cleared to the S surface, and a probe just
          // inside the face contour must still read the
          // face (the contour pass never wandered into
          // the face stock; the S surface itself is judged
          // in the interval form against the declared
          // curve, where cutting it reads gouge/oopsie).
          // A missing/hostile record or wrong tool
          // (roundover/cove substituted) fails by name.
          const rec = jl.ogee;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "ogee";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.ogee_hostile || !rec) {
            fail("ogee_record_missing",
              `ogee layer ${jl.layer}: ${jl.ogee_hostile ?? "no usable est.ogee record"} — refusing to declare a guessed S-curve; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("ogee_tool_mismatch",
              `layer ${jl.layer} ogee record names an ogee bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching ogee tool"} — the verifier checks the recorded tool, never a guessed one (roundover/cove never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * rec.inflection_offset_mm,
                y: sy + t * (ey - sy) + inw[1] * rec.inflection_offset_mm,
              };
              const expected = zTip + rec.inflection_height_mm;
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected S surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the band
            // the S surface zTip + h(offset) — a contour
            // pass cutting the curve reads gouge against
            // it. The disc envelope also sweeps the waste
            // outside the wall and past both corners
            // (capsule around the centre traverse, radius
            // dia/2, profile height at that radius): that
            // waste removal is declared at its envelope
            // surface, or every waste column the disc
            // shaves reads gouge (measured bottom sheet,
            // margin 45: 239966 columns). A neighbour
            // part inside the capsule is refused in the
            // generator, never declared away here — the
            // validation overlay still judges part stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = ogeeBandProjectionMm(rec, cx, cy);
                  const ext = reach + 2;
                  const bearing = reach - rec.width_mm;
                  const alongC = Math.max(-ext,
                    Math.min(rec.span_length_mm + ext, proj.along));
                  const d = Math.hypot(proj.along - alongC,
                    proj.offset + bearing);
                  if (d > reach) continue;
                  const surf = zTip + ogeeHeightAtOffsetMm(rec,
                    Math.max(0, Math.min(rec.width_mm,
                      d - bearing)));
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `ogee: span (${sx},${sy})-(${ex},${ey}) profile ` +
              `width ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `concave R${rec.concave_radius_mm} mm convex ` +
              `R${rec.convex_radius_mm} mm inflection offset ` +
              `${rec.inflection_offset_mm} mm height ` +
              `${rec.inflection_height_mm} mm declared exactly from ` +
              `the validated record${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) declared as the union of both adjacent bands`).join("; ") : ``}; S-curve surface preserved in sim stock`;
          }
        } else if (op === "cove") {
          // Flown cove edge (v428coveedge): the intended
          // concave curve volume is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded cove bit is checked against
          // the toolpaths, mid-band probes must read
          // cleared to the concave surface, and a probe just
          // inside the face contour must still read the
          // face (the contour pass never wandered into
          // the face stock; the concave surface itself is judged
          // in the interval form against the declared
          // curve, where cutting it reads gouge/oopsie).
          // A missing/hostile record or wrong tool
          // (roundover/cove substituted) fails by name.
          const rec = jl.cove;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "cove";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.cove_hostile || !rec) {
            fail("cove_record_missing",
              `cove layer ${jl.layer}: ${jl.cove_hostile ?? "no usable est.cove record"} — refusing to declare a guessed concave curve; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("cove_tool_mismatch",
              `layer ${jl.layer} cove record names an cove bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching cove tool"} — the verifier checks the recorded tool, never a guessed one (roundover/cove never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * (rec.width_mm / 2),
                y: sy + t * (ey - sy) + inw[1] * (rec.width_mm / 2),
              };
              const expected = zTip + coveHeightAtOffsetMm(rec, rec.width_mm / 2);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected concave surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the band
            // the concave surface zTip + h(offset) — a contour
            // pass cutting the curve reads gouge against
            // it. The disc envelope also sweeps the waste
            // outside the wall and past both corners
            // (capsule around the centre traverse, radius
            // dia/2, profile height at that radius): that
            // waste removal is declared at its envelope
            // surface, or every waste column the disc
            // shaves reads gouge (measured bottom sheet,
            // margin 45: 239966 columns). A neighbour
            // part inside the capsule is refused in the
            // generator, never declared away here — the
            // validation overlay still judges part stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = coveBandProjectionMm(rec, cx, cy);
                  const ext = reach + 2;
                  const bearing = reach - rec.width_mm;
                  const alongC = Math.max(-ext,
                    Math.min(rec.span_length_mm + ext, proj.along));
                  const d = Math.hypot(proj.along - alongC,
                    proj.offset + bearing);
                  if (d > reach) continue;
                  const surf = zTip + coveHeightAtOffsetMm(rec,
                    Math.max(0, Math.min(rec.width_mm,
                      d - bearing)));
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `cove: span (${sx},${sy})-(${ex},${ey}) profile ` +
              `width ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `concave R${rec.radius_mm} mm centre offset ` +
              `${rec.centre_mm[0]} mm height ` +
              `${rec.centre_mm[1]} mm declared exactly from ` +
              `the validated record${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) declared as the union of both adjacent bands`).join("; ") : ``}; concave curve surface preserved in sim stock`;
          }
        } else if (op === "thumbnail") {
          // Flown thumbnail edge (v428thumbnailedge): the intended
          // crown/shoulder/fillet void volume is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded thumbnail bit is checked against
          // the toolpaths, mid-band probes must read
          // cleared to the profile surface, and a probe just
          // inside the face contour must still read the
          // face (the contour pass never wandered into
          // the face stock; the crown surface itself is judged
          // in the interval form against the declared
          // profile, where cutting it reads gouge/oopsie).
          // A missing/hostile record or wrong tool
          // (roundover/bead/cove/ogee substituted) fails by name.
          const rec = jl.thumbnail;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "thumbnail";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.thumbnail_hostile || !rec) {
            fail("thumbnail_record_missing",
              `thumbnail layer ${jl.layer}: ${jl.thumbnail_hostile ?? "no usable est.thumbnail record"} — refusing to declare a guessed crown/shoulder/fillet profile; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("thumbnail_tool_mismatch",
              `layer ${jl.layer} thumbnail record names a thumbnail bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching thumbnail tool"} — the verifier checks the recorded tool, never a guessed one (roundover/bead/cove/ogee never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * (rec.width_mm / 2),
                y: sy + t * (ey - sy) + inw[1] * (rec.width_mm / 2),
              };
              const expected = zTip + thumbnailHeightAtOffsetMm(rec, rec.width_mm / 2);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected profile surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the band
            // the profile surface zTip + h(offset) — a contour
            // pass cutting the crown reads gouge against
            // it. The disc envelope also sweeps the waste
            // outside the wall and past both corners
            // (capsule around the centre traverse, radius
            // dia/2, profile height at that radius): that
            // waste removal is declared at its envelope
            // surface, or every waste column the disc
            // shaves reads gouge (measured bottom sheet,
            // margin 45: 239966 columns). A neighbour
            // part inside the capsule is refused in the
            // generator, never declared away here — the
            // validation overlay still judges part stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = thumbnailBandProjectionMm(rec, cx, cy);
                  const ext = reach + 2;
                  const bearing = reach - rec.width_mm;
                  const alongC = Math.max(-ext,
                    Math.min(rec.span_length_mm + ext, proj.along));
                  const d = Math.hypot(proj.along - alongC,
                    proj.offset + bearing);
                  if (d > reach) continue;
                  const surf = zTip + thumbnailHeightAtOffsetMm(rec,
                    Math.max(0, Math.min(rec.width_mm,
                      d - bearing)));
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `thumbnail: span (${sx},${sy})-(${ex},${ey}) profile ` +
              `width ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `ellipse crown a ${rec.crown_a_mm} mm b ` +
              `${rec.crown_b_mm} mm centre offset ` +
              `${rec.crown_centre_mm[0]} mm height ` +
              `${rec.crown_centre_mm[1]} mm shoulder ` +
              `${rec.shoulder_mm} mm fillet R${rec.fillet_radius_mm} mm ` +
              `declared exactly from ` +
              `the validated record${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) declared as the union of both adjacent bands`).join("; ") : ``}; crown surface preserved in sim stock`;
          }
        } else if (op === "astragal") {
          // Flown astragal edge (v428astragaledge): the intended
          // astragal void volume (above the half-round + bottom-quirk recess below it) is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded astragal bit is checked against
          // the toolpaths, mid-band probes must read
          // cleared to the astragal upper surface, and a probe just
          // inside the face contour must still read the
          // face (the contour pass never wandered into
          // the face stock; the half-round surface itself is judged
          // in the interval form against the declared
          // astragal, where cutting it reads gouge/oopsie).
          // A missing/hostile record or wrong tool
          // (bead/thumbnail/roundover/cove/ogee substituted) fails by name.
          const rec = jl.astragal;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "astragal";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.astragal_hostile || !rec) {
            fail("astragal_record_missing",
              `bead layer ${jl.layer}: ${jl.astragal_hostile ?? "no usable est.bead record"} — refusing to declare a guessed half-round/quirk profile; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("astragal_tool_mismatch",
              `layer ${jl.layer} bead record names an astragal bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching astragal tool"} — the verifier checks the recorded tool, never a guessed one (bead/thumbnail/roundover never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * (rec.width_mm / 2),
                y: sy + t * (ey - sy) + inw[1] * (rec.width_mm / 2),
              };
              const expected = zTip + astragalUpperHeightAtOffsetMm(rec, rec.width_mm / 2);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected astragal upper surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the band
            // the astragal upper surface zTip + upper(offset) — a contour
            // pass cutting the half-round reads gouge against
            // it. The disc envelope also sweeps the waste
            // outside the wall and past both corners
            // (capsule around the centre traverse, radius
            // dia/2, profile height at that radius): that
            // waste removal is declared at its envelope
            // surface, or every waste column the disc
            // shaves reads gouge (measured bottom sheet,
            // margin 45: 239966 columns). A neighbour
            // part inside the capsule is refused in the
            // generator, never declared away here — the
            // validation overlay still judges part stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = astragalBandProjectionMm(rec, cx, cy);
                  const ext = reach + 2;
                  const bearing = reach - rec.width_mm;
                  const alongC = Math.max(-ext,
                    Math.min(rec.span_length_mm + ext, proj.along));
                  const d = Math.hypot(proj.along - alongC,
                    proj.offset + bearing);
                  if (d > reach) continue;
                  const oF = d - bearing;
                  // Entry plunge / retract at the centre
                  // traverse endpoints sweep the re-entrant
                  // profile through the full height: waste
                  // columns inside an endpoint disc are cut
                  // down to the ledge (the disc never reaches
                  // the part band — the endpoint stands
                  // reach+2 past the corner), so F declares
                  // the ledge there, not the upper surface.
                  const dEnd = Math.min(
                    Math.hypot(proj.along + ext, proj.offset + bearing),
                    Math.hypot(
                      proj.along - (rec.span_length_mm + ext),
                      proj.offset + bearing));
                  const surf = oF <= 0 || dEnd <= reach
                    ? zTip
                    : zTip + astragalUpperHeightAtOffsetMm(rec,
                        Math.min(rec.width_mm, oF));
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `astragal: span (${sx},${sy})-(${ex},${ey}) profile ` +
              `width ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `half-round R${rec.bead_radius_mm} mm centre offset ` +
              `${rec.bead_centre_mm[0]} mm height ` +
              `${rec.bead_centre_mm[1]} mm top quirk R${rec.top_quirk_radius_mm} mm ` +
              `bottom quirk R${rec.bottom_quirk_radius_mm} mm ledge ${rec.ledge_mm} mm ` +
              `declared exactly from ` +
              `the validated record${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) declared as the union of both adjacent bands`).join("; ") : ``}; half-round surface preserved in sim stock`;
          }
        } else if (op === "ovolo") {
          // Flown ovolo edge (v428ovoloedge): the intended
          // ovolo void volume (above the bottom-fillet/crown/top-fillet surface) is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded ovolo bit is checked against
          // the toolpaths, mid-band probes must read
          // cleared to the ovolo upper surface, and a probe just
          // inside the face contour must still read the
          // face (the contour pass never wandered into
          // the face stock; the crown surface itself is judged
          // in the interval form against the declared
          // ovolo, where cutting it reads gouge/oopsie).
          // A missing/hostile record or wrong tool
          // (roundover/bead/astragal/thumbnail/cove/ogee substituted) fails by name.
          const rec = jl.ovolo;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "ovolo";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.ovolo_hostile || !rec) {
            fail("ovolo_record_missing",
              `ovolo layer ${jl.layer}: ${jl.ovolo_hostile ?? "no usable est.ovolo record"} — refusing to declare a guessed crown/fillet profile; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("ovolo_tool_mismatch",
              `layer ${jl.layer} ovolo record names an ovolo bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching ovolo tool"} — the verifier checks the recorded tool, never a guessed one (roundover/bead/astragal/thumbnail never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * (rec.width_mm / 2),
                y: sy + t * (ey - sy) + inw[1] * (rec.width_mm / 2),
              };
              const expected = zTip + ovoloUpperHeightAtOffsetMm(rec, rec.width_mm / 2);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected ovolo upper surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the band
            // the ovolo upper surface zTip + upper(offset) — a contour
            // pass cutting the crown reads gouge against
            // it. The disc envelope also sweeps the waste
            // outside the wall and past both corners
            // (capsule around the centre traverse, radius
            // dia/2, profile height at that radius): that
            // waste removal is declared at its envelope
            // surface, or every waste column the disc
            // shaves reads gouge (measured bottom sheet,
            // margin 45: 239966 columns). A neighbour
            // part inside the capsule is refused in the
            // generator, never declared away here — the
            // validation overlay still judges part stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = ovoloBandProjectionMm(rec, cx, cy);
                  const ext = reach + 2;
                  const bearing = reach - rec.width_mm;
                  const alongC = Math.max(-ext,
                    Math.min(rec.span_length_mm + ext, proj.along));
                  const d = Math.hypot(proj.along - alongC,
                    proj.offset + bearing);
                  if (d > reach) continue;
                  const oF = d - bearing;
                  // Entry plunge / retract at the centre
                  // traverse endpoints sweep the form
                  // profile through the full height: waste
                  // columns inside an endpoint disc are cut
                  // down to the ledge (the disc never reaches
                  // the part band — the endpoint stands
                  // reach+2 past the corner), so F declares
                  // the ledge there, not the upper surface.
                  const dEnd = Math.min(
                    Math.hypot(proj.along + ext, proj.offset + bearing),
                    Math.hypot(
                      proj.along - (rec.span_length_mm + ext),
                      proj.offset + bearing));
                  const surf = oF <= 0 || dEnd <= reach
                    ? zTip
                    : zTip + ovoloUpperHeightAtOffsetMm(rec,
                        Math.min(rec.width_mm, oF));
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `ovolo: span (${sx},${sy})-(${ex},${ey}) profile ` +
              `width ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `crown R${rec.crown_radius_mm} mm centre offset ` +
              `${rec.crown_centre_mm[0]} mm height ` +
              `${rec.crown_centre_mm[1]} mm top fillet R${rec.top_fillet_radius_mm} mm ` +
              `bottom fillet R${rec.bottom_fillet_radius_mm} mm ledge ${rec.ledge_mm} mm ` +
              `declared exactly from ` +
              `the validated record${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) declared as the union of both adjacent bands`).join("; ") : ``}; crown surface preserved in sim stock`;
          }
        } else if (op === "scotia") {
          // Flown scotia edge (v428scotiaedge): the intended
          // scotia void volume (above the bottom-fillet/scoop/top-fillet surface) is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded scotia bit is checked against
          // the toolpaths, mid-band probes must read
          // cleared to the scotia upper surface, and a probe just
          // inside the face contour must still read the
          // face (the contour pass never wandered into
          // the face stock; the scoop surface itself is judged
          // in the interval form against the declared
          // scotia, where cutting it reads gouge/oopsie).
          // A missing/hostile record or wrong tool
          // (roundover/bead/astragal/thumbnail/cove/ogee substituted) fails by name.
          const rec = jl.scotia;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "scotia";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.scotia_hostile || !rec) {
            fail("scotia_record_missing",
              `scotia layer ${jl.layer}: ${jl.scotia_hostile ?? "no usable est.scotia record"} — refusing to declare a guessed scoop/fillet profile; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("scotia_tool_mismatch",
              `layer ${jl.layer} scotia record names a scotia bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching scotia tool"} — the verifier checks the recorded tool, never a guessed one (roundover/bead/astragal/thumbnail never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * (rec.width_mm / 2),
                y: sy + t * (ey - sy) + inw[1] * (rec.width_mm / 2),
              };
              const expected = zTip + scotiaUpperHeightAtOffsetMm(rec, rec.width_mm / 2);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected scotia upper surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the band
            // the scotia upper surface zTip + upper(offset) — a contour
            // pass cutting the scoop reads gouge against
            // it. The disc envelope also sweeps the waste
            // outside the wall and past both corners
            // (capsule around the centre traverse, radius
            // dia/2, profile height at that radius): that
            // waste removal is declared at its envelope
            // surface, or every waste column the disc
            // shaves reads gouge (measured bottom sheet,
            // margin 45: 239966 columns). A neighbour
            // part inside the capsule is refused in the
            // generator, never declared away here — the
            // validation overlay still judges part stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = scotiaBandProjectionMm(rec, cx, cy);
                  const ext = reach + 2;
                  const bearing = reach - rec.width_mm;
                  const alongC = Math.max(-ext,
                    Math.min(rec.span_length_mm + ext, proj.along));
                  const d = Math.hypot(proj.along - alongC,
                    proj.offset + bearing);
                  if (d > reach) continue;
                  const oF = d - bearing;
                  // Entry plunge / retract at the centre
                  // traverse endpoints sweep the form
                  // profile through the full height: waste
                  // columns inside an endpoint disc are cut
                  // down to the ledge (the disc never reaches
                  // the part band — the endpoint stands
                  // reach+2 past the corner), so F declares
                  // the ledge there, not the upper surface.
                  const dEnd = Math.min(
                    Math.hypot(proj.along + ext, proj.offset + bearing),
                    Math.hypot(
                      proj.along - (rec.span_length_mm + ext),
                      proj.offset + bearing));
                  const surf = oF <= 0 || dEnd <= reach
                    ? zTip
                    : zTip + scotiaUpperHeightAtOffsetMm(rec,
                        Math.min(rec.width_mm, oF));
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `scotia: span (${sx},${sy})-(${ex},${ey}) profile ` +
              `width ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `scoop R${rec.scoop_radius_mm} mm centre offset ` +
              `${rec.scoop_centre_mm[0]} mm height ` +
              `${rec.scoop_centre_mm[1]} mm top fillet R${rec.top_fillet_radius_mm} mm ` +
              `bottom fillet R${rec.bottom_fillet_radius_mm} mm ledge ${rec.ledge_mm} mm ` +
              `declared exactly from ` +
              `the validated record${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) declared as the union of both adjacent bands`).join("; ") : ``}; scoop surface preserved in sim stock`;
          }
        } else if (op === "cavetto") {
          // Flown cavetto edge (v428cavettoedge): the intended
          // cavetto void volume (above the bottom-fillet/arc/top-ledge/band surface) is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded cavetto bit is checked against
          // the toolpaths, mid-band probes must read
          // cleared to the cavetto upper surface, and a probe just
          // inside the face contour must still read the
          // face (the contour pass never wandered into
          // the face stock; the arc surface itself is judged
          // in the interval form against the declared
          // cavetto, where cutting it reads gouge/oopsie).
          // A missing/hostile record or wrong tool
          // (roundover/bead/astragal/thumbnail/cove/ogee substituted) fails by name.
          const rec = jl.cavetto;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "cavetto";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.cavetto_hostile || !rec) {
            fail("cavetto_record_missing",
              `cavetto layer ${jl.layer}: ${jl.cavetto_hostile ?? "no usable est.cavetto record"} — refusing to declare a guessed arc/fillet/ledge profile; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("cavetto_tool_mismatch",
              `layer ${jl.layer} cavetto record names a cavetto bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching cavetto tool"} — the verifier checks the recorded tool, never a guessed one (roundover/bead/astragal/thumbnail never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * (rec.width_mm / 2),
                y: sy + t * (ey - sy) + inw[1] * (rec.width_mm / 2),
              };
              const expected = zTip + cavettoUpperHeightAtOffsetMm(rec, rec.width_mm / 2);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected cavetto upper surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the band
            // the cavetto upper surface zTip + upper(offset) — a contour
            // pass cutting the arc reads gouge against
            // it. The disc envelope also sweeps the waste
            // outside the wall and past both corners
            // (capsule around the centre traverse, radius
            // dia/2, profile height at that radius): that
            // waste removal is declared at its envelope
            // surface, or every waste column the disc
            // shaves reads gouge (measured bottom sheet,
            // margin 45: 239966 columns). A neighbour
            // part inside the capsule is refused in the
            // generator, never declared away here — the
            // validation overlay still judges part stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = cavettoBandProjectionMm(rec, cx, cy);
                  const ext = reach + 2;
                  const bearing = reach - rec.width_mm;
                  const alongC = Math.max(-ext,
                    Math.min(rec.span_length_mm + ext, proj.along));
                  const d = Math.hypot(proj.along - alongC,
                    proj.offset + bearing);
                  if (d > reach) continue;
                  const oF = d - bearing;
                  // Entry plunge / retract at the centre
                  // traverse endpoints sweep the form
                  // profile through the full height: waste
                  // columns inside an endpoint disc are cut
                  // down to the ledge (the disc never reaches
                  // the part band — the endpoint stands
                  // reach+2 past the corner), so F declares
                  // the ledge there, not the upper surface.
                  const dEnd = Math.min(
                    Math.hypot(proj.along + ext, proj.offset + bearing),
                    Math.hypot(
                      proj.along - (rec.span_length_mm + ext),
                      proj.offset + bearing));
                  const surf = oF <= 0 || dEnd <= reach
                    ? zTip
                    : zTip + cavettoUpperHeightAtOffsetMm(rec,
                        Math.min(rec.width_mm, oF));
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `cavetto: span (${sx},${sy})-(${ex},${ey}) profile ` +
              `width ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `arc R${rec.arc_radius_mm} mm centre offset ` +
              `${rec.arc_centre_mm[0]} mm height ` +
              `${rec.arc_centre_mm[1]} mm top ledge ${rec.top_ledge_mm} mm top band ${rec.top_band_mm} mm ` +
              `bottom fillet R${rec.bottom_fillet_radius_mm} mm ledge ${rec.ledge_mm} mm ` +
              `declared exactly from ` +
              `the validated record${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) declared as the union of both adjacent bands`).join("; ") : ``}; arc surface preserved in sim stock`;
          }
        } else if (op === "tonguegroove") {
          // Flown tonguegroove edge (v428tonguegrooveedge): the intended
          // cheek/channel void volume is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded tonguegroove bit is checked against
          // the toolpaths, mid-band probes must read
          // cleared to the tonguegroove upper surface (tongue top / groove lip), and a probe just
          // inside the face contour must still read the
          // face (the contour pass never wandered into
          // the face stock; the tongue/lip surface itself is judged
          // in the interval form against the declared
          // tonguegroove, where cutting it reads gouge/oopsie).
          // A missing/hostile record or wrong tool
          // (roundover/bead/astragal/thumbnail/cove/ogee substituted) fails by name.
          const rec = jl.tonguegroove;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "tonguegroove";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.tonguegroove_hostile || !rec) {
            fail("tonguegroove_record_missing",
              `tonguegroove layer ${jl.layer}: ${jl.tonguegroove_hostile ?? "no usable est.tonguegroove record"} — refusing to declare a guessed tongue/groove joint profile; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("tonguegroove_tool_mismatch",
              `layer ${jl.layer} tonguegroove record names a tonguegroove bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tonguegroove tool"} — the verifier checks the recorded tool, never a guessed one (roundover/bead/astragal/thumbnail never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * (rec.width_mm / 2),
                y: sy + t * (ey - sy) + inw[1] * (rec.width_mm / 2),
              };
              const expected = zTip + tonguegrooveUpperHeightAtOffsetMm(rec, rec.width_mm / 2);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected tonguegroove upper surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the band
            // the tonguegroove upper surface zTip + upper(offset) — a contour
            // pass cutting the tongue/lips reads gouge against
            // it. The disc envelope also sweeps the waste
            // outside the wall and past both corners
            // (capsule around the centre traverse, radius
            // dia/2, profile height at that radius): that
            // waste removal is declared at its envelope
            // surface, or every waste column the disc
            // shaves reads gouge (measured bottom sheet,
            // margin 45: 239966 columns). A neighbour
            // part inside the capsule is refused in the
            // generator, never declared away here — the
            // validation overlay still judges part stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = tonguegrooveBandProjectionMm(rec, cx, cy);
                  const ext = reach + 2;
                  const bearing = reach - rec.width_mm;
                  const alongC = Math.max(-ext,
                    Math.min(rec.span_length_mm + ext, proj.along));
                  const d = Math.hypot(proj.along - alongC,
                    proj.offset + bearing);
                  if (d > reach) continue;
                  const oF = d - bearing;
                  // Entry plunge / retract at the centre
                  // traverse endpoints sweep the form
                  // profile through the full height: waste
                  // columns inside an endpoint disc are cut
                  // down to the ledge (the disc never reaches
                  // the part band — the endpoint stands
                  // reach+2 past the corner), so F declares
                  // the tip plane there, not the upper surface.
                  const dEnd = Math.min(
                    Math.hypot(proj.along + ext, proj.offset + bearing),
                    Math.hypot(
                      proj.along - (rec.span_length_mm + ext),
                      proj.offset + bearing));
                  let surf = oF <= 0 || dEnd <= reach
                    ? zTip
                    : zTip + tonguegrooveUpperHeightAtOffsetMm(rec,
                        Math.min(rec.width_mm, oF));
                  // Corner square (v428tonguegroovecorner):
                  // a column inside both adjacent bands
                  // keeps only the material neither band's
                  // void intervals remove — a mixed
                  // tongue+groove corner is void through
                  // the full height (cheeks + channel),
                  // so the intended top is the union
                  // material top, not min(upper surfaces).
                  if (rec.corners?.length &&
                      proj.along >= 0 &&
                      proj.along <= rec.span_length_mm &&
                      proj.offset >= 0 &&
                      proj.offset <= rec.width_mm) {
                    for (const c of rec.corners) {
                      const pSpan = Math.hypot(
                        c.partner_end_mm[0] - c.partner_start_mm[0],
                        c.partner_end_mm[1] - c.partner_start_mm[1]);
                      const pProj = tonguegrooveBandProjectionMm(
                        {
                          start_mm: c.partner_start_mm,
                          end_mm: c.partner_end_mm,
                          normal_mm: c.partner_normal_mm,
                          span_length_mm: pSpan,
                        }, cx, cy);
                      if (pProj.along < 0 || pProj.along > pSpan ||
                          pProj.offset < 0 ||
                          pProj.offset > c.partner_width_mm) continue;
                      const voids = [
                        ...tonguegrooveVoidIntervalsAtOffsetMm(
                          rec, Math.min(rec.width_mm, proj.offset)),
                        ...tonguegrooveVoidIntervalsAtOffsetMm(
                          {
                            joint: c.partner_joint,
                            width_mm: c.partner_width_mm,
                            height_mm: c.partner_height_mm,
                            band_thickness_mm: c.partner_band_mm,
                            centre_offset_mm:
                              c.partner_centre_offset_mm,
                            face_cheek_mm: c.partner_face_cheek_mm,
                            tip_cheek_mm: c.partner_tip_cheek_mm,
                          },
                          Math.min(c.partner_width_mm, pProj.offset)),
                      ];
                      let material: [number, number][] =
                        [[0, rec.height_mm]];
                      for (const [a, b] of voids) {
                        material = material.flatMap(([m0, m1]) => {
                          if (b <= m0 || a >= m1) return [[m0, m1]];
                          const out: [number, number][] = [];
                          if (a > m0) out.push([m0, a]);
                          if (b < m1) out.push([b, m1]);
                          return out;
                        });
                      }
                      const top = material.length
                        ? Math.max(...material.map((m) => m[1])) : 0;
                      surf = Math.min(surf, zTip + top);
                    }
                  }
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `tonguegroove ${rec.joint}: span (${sx},${sy})-(${ex},${ey}) ` +
              `${rec.joint === "tongue" ? "protrusion" : "depth"} ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `band ${rec.band_thickness_mm} mm centre offset ${rec.centre_offset_mm} mm ` +
              `face cheek/lip ${rec.face_cheek_mm} mm tip cheek/lip ${rec.tip_cheek_mm} mm ` +
              (rec.mating
                ? `mating clearance ${rec.mating.clearance_mm} mm depth clearance ${rec.mating.depth_clearance_mm} mm centre mismatch ${rec.mating.centre_mismatch_mm} mm `
                : "mating clearance unmeasured ") +
              `declared exactly from the validated record${rec.corners?.length ? `; corner joint ` + rec.corners.map((c) => `(${c.corner_mm[0]},${c.corner_mm[1]}) seam to (${c.seam_end_mm[0]},${c.seam_end_mm[1]}) declared as the union of both adjacent bands`).join("; ") : ``}; ${rec.joint} surface preserved in sim stock`;
          }
        } else if (op === "fingerjoint") {
          // Flown fingerjoint edge (v428fingerjointedge): the intended
          // void/channel void volume is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded fingerjoint bit is checked against
          // the toolpaths, mid-band probes must read
          // cleared to the fingerjoint upper surface (pin top / socket lip), and a probe just
          // inside the face contour must still read the
          // face (the contour pass never wandered into
          // the face stock; the pin/land surface itself is judged
          // in the interval form against the declared
          // fingerjoint, where cutting it reads gouge/oopsie).
          // A missing/hostile record or wrong tool
          // (roundover/bead/astragal/thumbnail/cove/ogee substituted) fails by name.
          const rec = jl.fingerjoint;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "fingerjoint";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.fingerjoint_hostile || !rec) {
            fail("fingerjoint_record_missing",
              `fingerjoint layer ${jl.layer}: ${jl.fingerjoint_hostile ?? "no usable est.fingerjoint record"} — refusing to declare a guessed pins/sockets joint profile; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("fingerjoint_tool_mismatch",
              `layer ${jl.layer} fingerjoint record names a fingerjoint bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching fingerjoint tool"} — the verifier checks the recorded tool, never a guessed one (roundover/bead/astragal/thumbnail never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * (rec.width_mm / 2),
                y: sy + t * (ey - sy) + inw[1] * (rec.width_mm / 2),
              };
              const expected = zTip + fingerjointUpperHeightAtOffsetMm(rec, rec.width_mm / 2);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected fingerjoint upper surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the band
            // the fingerjoint upper surface zTip + upper(offset) — a contour
            // pass cutting the pins/lands reads gouge against
            // it. The disc envelope also sweeps the waste
            // outside the wall and past both corners
            // (capsule around the centre traverse, radius
            // dia/2, profile height at that radius): that
            // waste removal is declared at its envelope
            // surface, or every waste column the disc
            // shaves reads gouge (measured bottom sheet,
            // margin 45: 239966 columns). A neighbour
            // part inside the capsule is refused in the
            // generator, never declared away here — the
            // validation overlay still judges part stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = fingerjointBandProjectionMm(rec, cx, cy);
                  const ext = reach + 2;
                  const bearing = reach - rec.width_mm;
                  const alongC = Math.max(-ext,
                    Math.min(rec.span_length_mm + ext, proj.along));
                  const d = Math.hypot(proj.along - alongC,
                    proj.offset + bearing);
                  if (d > reach) continue;
                  const oF = d - bearing;
                  // Entry plunge / retract at the centre
                  // traverse endpoints sweep the form
                  // profile through the full height: waste
                  // columns inside an endpoint disc are cut
                  // down to the ledge (the disc never reaches
                  // the part band — the endpoint stands
                  // reach+2 past the corner), so F declares
                  // the tip plane there, not the upper surface.
                  const dEnd = Math.min(
                    Math.hypot(proj.along + ext, proj.offset + bearing),
                    Math.hypot(
                      proj.along - (rec.span_length_mm + ext),
                      proj.offset + bearing));
                  let surf = oF <= 0 || dEnd <= reach
                    ? zTip
                    : zTip + fingerjointUpperHeightAtOffsetMm(rec,
                        Math.min(rec.width_mm, oF));
                  // Corner square (v428fingerjointcorner):
                  // a column inside both adjacent bands
                  // keeps only the material neither band's
                  // void intervals remove — a mixed
                  // pins+sockets corner void is the union
                  // of pin void bands and socket channels,
                  // so the intended top is the union
                  // material top, not min(upper surfaces).
                  if (rec.corners?.length &&
                      proj.along >= 0 &&
                      proj.along <= rec.span_length_mm &&
                      proj.offset >= 0 &&
                      proj.offset <= rec.width_mm) {
                    for (const c of rec.corners) {
                      const pSpan = Math.hypot(
                        c.partner_end_mm[0] - c.partner_start_mm[0],
                        c.partner_end_mm[1] - c.partner_start_mm[1]);
                      const pProj = fingerjointBandProjectionMm(
                        {
                          start_mm: c.partner_start_mm,
                          end_mm: c.partner_end_mm,
                          normal_mm: c.partner_normal_mm,
                          span_length_mm: pSpan,
                        }, cx, cy);
                      if (pProj.along < 0 || pProj.along > pSpan ||
                          pProj.offset < 0 ||
                          pProj.offset > c.partner_width_mm) continue;
                      const voids = [
                        ...fingerjointVoidIntervalsAtOffsetMm(
                          rec, Math.min(rec.width_mm, proj.offset)),
                        ...fingerjointVoidIntervalsAtOffsetMm(
                          {
                            joint: c.partner_joint,
                            width_mm: c.partner_width_mm,
                            height_mm: c.partner_height_mm,
                            band_width_mm: c.partner_band_mm,
                            count: c.partner_count,
                            pitch_mm: c.partner_pitch_mm,
                            centre_offset_mm:
                              c.partner_centre_offset_mm,
                            face_cheek_mm: c.partner_face_cheek_mm,
                            tip_cheek_mm: c.partner_tip_cheek_mm,
                          },
                          Math.min(c.partner_width_mm, pProj.offset)),
                      ];
                      let material: [number, number][] =
                        [[0, rec.height_mm]];
                      for (const [va, vb] of voids) {
                        material = material.flatMap(([m0, m1]) => {
                          if (vb <= m0 || va >= m1) return [[m0, m1]];
                          const out: [number, number][] = [];
                          if (va > m0) out.push([m0, va]);
                          if (vb < m1) out.push([vb, m1]);
                          return out;
                        });
                      }
                      const top = material.length
                        ? Math.max(...material.map((mm) => mm[1])) : 0;
                      surf = Math.min(surf, zTip + top);
                    }
                  }
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `fingerjoint ${rec.joint}: span (${sx},${sy})-(${ex},${ey}) ` +
              `${rec.joint === "pins" ? "protrusion" : "depth"} ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `band ${rec.band_width_mm} mm count ${rec.count} pitch ${rec.pitch_mm} mm centre offset ${rec.centre_offset_mm} mm ` +
              `face cheek/lip ${rec.face_cheek_mm} mm tip cheek/lip ${rec.tip_cheek_mm} mm ` +
              (rec.mating
                ? `mating clearance ${rec.mating.clearance_mm} mm depth clearance ${rec.mating.depth_clearance_mm} mm centre mismatch ${rec.mating.centre_mismatch_mm} mm `
                : "mating clearance unmeasured ") +
              `declared exactly from the validated record${rec.corners?.length ? `; corner joint ` + rec.corners.map((c) => `(${c.corner_mm[0]},${c.corner_mm[1]}) seam to (${c.seam_end_mm[0]},${c.seam_end_mm[1]}) declared as the union of both adjacent bands`).join("; ") : ``}; ${rec.joint} surface preserved in sim stock`;
          }
        } else if (op === "halflap") {
          // Flown halflap edge (v428halflapedge): the intended
          // lap-depth waste volume is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded halflap bit is checked against
          // the toolpaths, mid-band probes must read
          // cleared to the halflap upper surface (lap face), and a probe just
          // inside the face contour must still read the
          // face (the contour pass never wandered into
          // the face stock; the lap surface itself is judged
          // in the interval form against the declared
          // halflap, where cutting it reads gouge/oopsie).
          // A missing/hostile record or wrong tool
          // (roundover/bead/astragal/thumbnail/cove/ogee substituted) fails by name.
          const rec = jl.halflap;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "halflap";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.halflap_hostile || !rec) {
            fail("halflap_record_missing",
              `halflap layer ${jl.layer}: ${jl.halflap_hostile ?? "no usable est.halflap record"} — refusing to declare a guessed half-lap joint profile; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("halflap_tool_mismatch",
              `layer ${jl.layer} halflap record names a halflap bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching halflap tool"} — the verifier checks the recorded tool, never a guessed one (roundover/bead/astragal/thumbnail never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * (rec.width_mm / 2),
                y: sy + t * (ey - sy) + inw[1] * (rec.width_mm / 2),
              };
              const expected = zTip + halflapUpperHeightAtOffsetMm(rec, rec.width_mm / 2);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected halflap upper surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the band
            // the halflap upper surface zTip + upper(offset) — a contour
            // pass cutting the lap reads gouge against
            // it. The disc envelope also sweeps the waste
            // outside the wall and past both corners
            // (capsule around the centre traverse, radius
            // dia/2, profile height at that radius): that
            // waste removal is declared at its envelope
            // surface, or every waste column the disc
            // shaves reads gouge (measured bottom sheet,
            // margin 45: 239966 columns). A neighbour
            // part inside the capsule is refused in the
            // generator, never declared away here — the
            // validation overlay still judges part stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = halflapBandProjectionMm(rec, cx, cy);
                  const ext = reach + 2;
                  const bearing = reach - rec.width_mm;
                  const alongC = Math.max(-ext,
                    Math.min(rec.span_length_mm + ext, proj.along));
                  const d = Math.hypot(proj.along - alongC,
                    proj.offset + bearing);
                  if (d > reach) continue;
                  const oF = d - bearing;
                  // Entry plunge / retract at the centre
                  // traverse endpoints sweep the form
                  // profile through the full height: waste
                  // columns inside an endpoint disc are cut
                  // down to the ledge (the disc never reaches
                  // the part band — the endpoint stands
                  // reach+2 past the corner), so F declares
                  // the tip plane there, not the upper surface.
                  const dEnd = Math.min(
                    Math.hypot(proj.along + ext, proj.offset + bearing),
                    Math.hypot(
                      proj.along - (rec.span_length_mm + ext),
                      proj.offset + bearing));
                  let surf = oF <= 0 || dEnd <= reach
                    ? zTip
                    : zTip + halflapUpperHeightAtOffsetMm(rec,
                        Math.min(rec.width_mm, oF));
                  // Corner square (v428halflapcorner):
                  // a column inside both adjacent bands
                  // keeps only the material neither
                  // band's waste intervals remove — a
                  // mixed lower+upper corner is void
                  // through the full height (the partner
                  // waste mirrors in z across setups),
                  // so the intended top is the union
                  // material top, not the lap face.
                  if (rec.corners?.length &&
                      proj.along >= 0 &&
                      proj.along <= rec.span_length_mm &&
                      proj.offset >= 0 &&
                      proj.offset <= rec.width_mm) {
                    for (const c of rec.corners) {
                      const pSpan = Math.hypot(
                        c.partner_end_mm[0] - c.partner_start_mm[0],
                        c.partner_end_mm[1] - c.partner_start_mm[1]);
                      const pProj = halflapBandProjectionMm(
                        {
                          start_mm: c.partner_start_mm,
                          end_mm: c.partner_end_mm,
                          normal_mm: c.partner_normal_mm,
                          span_length_mm: pSpan,
                        }, cx, cy);
                      if (pProj.along < 0 || pProj.along > pSpan ||
                          pProj.offset < 0 ||
                          pProj.offset > c.partner_width_mm) continue;
                      const partnerVoids =
                        halflapVoidIntervalsAtOffsetMm(
                          {
                            joint: c.partner_joint,
                            width_mm: c.partner_width_mm,
                            height_mm: c.partner_height_mm,
                            lap_thickness_mm:
                              c.partner_thickness_mm,
                            lap_depth_mm: c.partner_height_mm -
                              c.partner_thickness_mm,
                          },
                          Math.min(c.partner_width_mm,
                            pProj.offset));
                      const voids = [
                        ...halflapVoidIntervalsAtOffsetMm(
                          rec, Math.min(rec.width_mm, proj.offset)),
                        ...(c.partner_joint === rec.joint
                          ? partnerVoids
                          : partnerVoids.map(([a, b]) =>
                              [rec.height_mm - b,
                                rec.height_mm - a] as
                                [number, number])),
                      ];
                      let material: [number, number][] =
                        [[0, rec.height_mm]];
                      for (const [a, b] of voids) {
                        material = material.flatMap(([m0, m1]) => {
                          if (b <= m0 || a >= m1) return [[m0, m1]];
                          const out: [number, number][] = [];
                          if (a > m0) out.push([m0, a]);
                          if (b < m1) out.push([b, m1]);
                          return out;
                        });
                      }
                      const top = material.length
                        ? Math.max(...material.map((m) => m[1])) : 0;
                      surf = Math.min(surf, zTip + top);
                    }
                  }
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `halflap ${rec.joint}: span (${sx},${sy})-(${ex},${ey}) ` +
              `lap length ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `lap thickness ${rec.lap_thickness_mm} mm lap depth ${rec.lap_depth_mm} mm ` +
              `shoulder offset ${rec.shoulder_offset_mm} mm ` +
              (rec.mating
                ? `mating clearance ${rec.mating.clearance_mm} mm length clearance ${rec.mating.length_clearance_mm} mm `
                : "mating clearance unmeasured ") +
              `declared exactly from the validated record${rec.corners?.length ? `; corner joint ` + rec.corners.map((c) => `(${c.corner_mm[0]},${c.corner_mm[1]}) seam to (${c.seam_end_mm[0]},${c.seam_end_mm[1]}) declared as the union of both adjacent bands`).join("; ") : ``}; ${rec.joint} lap/shoulder surfaces preserved in sim stock`;
          }
        } else if (op === "rabbet") {
          // Flown rabbet edge (v428rabbetedge): the intended
          // depth waste volume is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded rabbet bit is checked against
          // the toolpaths, mid-band probes must read
          // cleared to the rabbet upper surface (step floor), and a probe just
          // inside the face contour must still read the
          // face (the contour pass never wandered into
          // the face stock; the step-floor surface itself is judged
          // in the interval form against the declared
          // rabbet, where cutting it reads gouge/oopsie).
          // A missing/hostile record or wrong tool
          // (roundover/bead/astragal/thumbnail/cove/ogee substituted) fails by name.
          const rec = jl.rabbet;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "rabbet";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.rabbet_hostile || !rec) {
            fail("rabbet_record_missing",
              `rabbet layer ${jl.layer}: ${jl.rabbet_hostile ?? "no usable est.rabbet record"} — refusing to declare a guessed rabbet joint profile; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("rabbet_tool_mismatch",
              `layer ${jl.layer} rabbet record names a rabbet bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching rabbet tool"} — the verifier checks the recorded tool, never a guessed one (roundover/bead/astragal/thumbnail never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * (rec.width_mm / 2),
                y: sy + t * (ey - sy) + inw[1] * (rec.width_mm / 2),
              };
              const expected = zTip + rabbetUpperHeightAtOffsetMm(rec, rec.width_mm / 2);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected rabbet upper surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the band
            // the rabbet upper surface zTip + upper(offset) — a contour
            // pass cutting the remaining material reads gouge against
            // it. The disc envelope also sweeps the waste
            // outside the wall and past both corners
            // (capsule around the centre traverse, radius
            // dia/2, profile height at that radius): that
            // waste removal is declared at its envelope
            // surface, or every waste column the disc
            // shaves reads gouge (measured bottom sheet,
            // margin 45: 239966 columns). A neighbour
            // part inside the capsule is refused in the
            // generator, never declared away here — the
            // validation overlay still judges part stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = rabbetBandProjectionMm(rec, cx, cy);
                  const ext = reach + 2;
                  const bearing = reach - rec.width_mm;
                  const alongC = Math.max(-ext,
                    Math.min(rec.span_length_mm + ext, proj.along));
                  const d = Math.hypot(proj.along - alongC,
                    proj.offset + bearing);
                  if (d > reach) continue;
                  const oF = d - bearing;
                  // Entry plunge / retract at the centre
                  // traverse endpoints sweep the form
                  // profile through the full height: waste
                  // columns inside an endpoint disc are cut
                  // down to the ledge (the disc never reaches
                  // the part band — the endpoint stands
                  // reach+2 past the corner), so F declares
                  // the tip plane there, not the upper surface.
                  const dEnd = Math.min(
                    Math.hypot(proj.along + ext, proj.offset + bearing),
                    Math.hypot(
                      proj.along - (rec.span_length_mm + ext),
                      proj.offset + bearing));
                  let surf = oF <= 0 || dEnd <= reach
                    ? zTip
                    : zTip + rabbetUpperHeightAtOffsetMm(rec,
                        Math.min(rec.width_mm, oF));
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `rabbet ${rec.joint}: span (${sx},${sy})-(${ex},${ey}) ` +
              `rabbet width ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `remaining thickness ${rec.remaining_thickness_mm} mm rabbet depth ${rec.depth_mm} mm ` +
              `shoulder offset ${rec.shoulder_offset_mm} mm ` +
              (rec.mating
                ? `mating clearance ${rec.mating.clearance_mm} mm width clearance ${rec.mating.width_clearance_mm} mm `
                : "mating clearance unmeasured ") +
              `declared exactly from the validated record; ${rec.joint} step-floor/shoulder surfaces preserved in sim stock`;
          }
        } else if (op === "bridle") {
          // Flown bridle segment (v428bridleedge):
          // the intended cheek/channel void volume is
          // declared in sim_validate from the
          // validated record — never the moves. Here
          // the recorded bridle bit is checked
          // against the toolpaths, mid-segment probes
          // must read cleared to the bridle upper
          // surface, and a probe just past the
          // shoulder/bottom must still read the face
          // (the contour loops never wandered into
          // the face stock; the tenon/lip surfaces
          // themselves are judged in the interval
          // form against the declared bridle, where
          // cutting them reads gouge/oopsie). A
          // missing/hostile record or wrong tool
          // (tonguegroove/fingerjoint/halflap/bead/
          // astragal/thumbnail substituted) fails by
          // name.
          const rec = jl.bridle;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "bridle";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.bridle_hostile || !rec) {
            fail("bridle_record_missing",
              `bridle layer ${jl.layer}: ${jl.bridle_hostile ?? "no usable est.bridle record"} — refusing to declare a guessed bridle joint profile; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("bridle_tool_mismatch",
              `layer ${jl.layer} bridle record names a bridle bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching bridle tool"} — the verifier checks the recorded tool, never a guessed one (tonguegroove/fingerjoint/halflap/bead/astragal/thumbnail never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * (rec.width_mm / 2),
                y: sy + t * (ey - sy) + inw[1] * (rec.width_mm / 2),
              };
              const expected = zTip + bridleUpperHeightAtOffsetMm(rec, rec.width_mm / 2);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected bridle upper surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the
            // segment footprint (inner corners
            // filleted at the measured radius) the
            // bridle upper surface; the disc union
            // also sweeps the mouth-exit waste outside
            // the wall (axis contour loops inset by
            // the cutter radius, capsule around the
            // axis rectangle): that waste removal is
            // declared at its envelope surface, or
            // every waste column the disc shaves reads
            // gouge. A neighbour part inside the swept
            // footprint is refused in the generator,
            // never declared away here — the
            // validation overlay still judges part
            // stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = bridleBandProjectionMm(rec, cx, cy);
                  const inSeg = bridleInSegmentMm(
                    rec, proj.along, proj.offset);
                  // Distance to the axis rectangle
                  // [reach, span-reach] x
                  // [-(reach+2), width-reach].
                  const da = Math.max(reach - proj.along,
                    proj.along - (rec.span_length_mm - reach), 0);
                  const doff = Math.max(-(reach + 2) - proj.offset,
                    proj.offset - (rec.width_mm - reach), 0);
                  const swept = Math.hypot(da, doff) <= reach;
                  if (!inSeg && !swept) continue;
                  if (!inSeg && proj.offset > rec.width_mm) continue;
                  // Swept-only waste (mouth exit / past
                  // the segment ends) declares the tip
                  // plane: the profile through-cut
                  // clears that waste to the tip, so
                  // declaring the upper surface there
                  // reads every profile-cleared waste
                  // column as gouge (measured bottom
                  // sheet: 60888 columns, worst 13 mm).
                  const surf = inSeg
                    ? zTip + bridleUpperHeightAtOffsetMm(rec, 0)
                    : zTip;
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `bridle ${rec.joint}: span (${sx},${sy})-(${ex},${ey}) ` +
              `segment width ${rec.span_length_mm} mm ` +
              `${rec.joint === "tenon" ? "length" : "depth"} ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `${rec.joint === "tenon" ? "thickness" : "channel width"} ${rec.band_thickness_mm} mm ` +
              `cheek/lip face ${rec.face_cheek_mm} mm tip ${rec.tip_cheek_mm} mm ` +
              `corner radius ${rec.corner_radius_mm} mm ` +
              (rec.mating
                ? `mating clearance ${rec.mating.clearance_mm} mm depth clearance ${rec.mating.depth_clearance_mm} mm segment clearance ${rec.mating.span_clearance_mm} mm centre mismatch ${rec.mating.centre_mismatch_mm} mm `
                : "mating clearance unmeasured ") +
              `declared exactly from the validated record; ${rec.joint} cheek/lip/shoulder surfaces preserved in sim stock`;
          }
        } else if (op === "bead") {
          // Flown bead edge (v428beadedge): the intended
          // bead void volume (above the bead + recess below it) is declared in sim_validate
          // from the validated record — never the moves.
          // Here the recorded bead bit is checked against
          // the toolpaths, mid-band probes must read
          // cleared to the bead upper surface, and a probe just
          // inside the face contour must still read the
          // face (the contour pass never wandered into
          // the face stock; the bead surface itself is judged
          // in the interval form against the declared
          // bead, where cutting it reads gouge/oopsie).
          // A missing/hostile record or wrong tool
          // (roundover/cove/ogee substituted) fails by name.
          const rec = jl.bead;
          const ogEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === "bead";
          });
          const tool = ogEntry ? tools.get(ogEntry.tool_id) : undefined;
          if (jl.bead_hostile || !rec) {
            fail("bead_record_missing",
              `bead layer ${jl.layer}: ${jl.bead_hostile ?? "no usable est.bead record"} — refusing to declare a guessed bead+quirk profile; re-plan from the STEP`);
          } else if (!ogEntry || !tool ||
              Math.abs(tool.diameterMm - rec.tool.dia_mm) > 0.01) {
            fail("bead_tool_mismatch",
              `layer ${jl.layer} bead record names an bead bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm but its toolpaths use ${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching bead tool"} — the verifier checks the recorded tool, never a guessed one (roundover/bead never substituted)`);
          } else {
            const zFace = ogEntry.z_top_mm;
            const zTip = ogEntry.z_bottom_mm;
            const [sx, sy] = rec.start_mm;
            const [ex, ey] = rec.end_mm;
            const inw: [number, number] = [
              -rec.normal_mm[0], -rec.normal_mm[1],
            ];
            for (const t of [0.25, 0.5, 0.75]) {
              const p = {
                x: sx + t * (ex - sx) + inw[0] * (rec.width_mm / 2),
                y: sy + t * (ey - sy) + inw[1] * (rec.width_mm / 2),
              };
              const expected = zTip + beadUpperHeightAtOffsetMm(rec, rec.width_mm / 2);
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) {
                  res.worst_mm = h - expected;
                }
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected bead upper surface=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            // Intended floor F: exactly the validated
            // record, never the moves. Inside the band
            // the bead upper surface zTip + upper(offset) — a contour
            // pass cutting the bead reads gouge against
            // it. The disc envelope also sweeps the waste
            // outside the wall and past both corners
            // (capsule around the centre traverse, radius
            // dia/2, profile height at that radius): that
            // waste removal is declared at its envelope
            // surface, or every waste column the disc
            // shaves reads gouge (measured bottom sheet,
            // margin 45: 239966 columns). A neighbour
            // part inside the capsule is refused in the
            // generator, never declared away here — the
            // validation overlay still judges part stock.
            {
              const reach = rec.tool.dia_mm / 2;
              const pad = reach + 2 + reach + pitch;
              const i0 = Math.max(0, Math.floor(
                (Math.min(sx, ex) - pad - grid.x0) / pitch));
              const i1 = Math.min(grid.nx - 1, Math.ceil(
                (Math.max(sx, ex) + pad - grid.x0) / pitch));
              const j0 = Math.max(0, Math.floor(
                (Math.min(sy, ey) - pad - grid.y0) / pitch));
              const j1 = Math.min(grid.ny - 1, Math.ceil(
                (Math.max(sy, ey) + pad - grid.y0) / pitch));
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const proj = beadBandProjectionMm(rec, cx, cy);
                  const ext = reach + 2;
                  const bearing = reach - rec.width_mm;
                  const alongC = Math.max(-ext,
                    Math.min(rec.span_length_mm + ext, proj.along));
                  const d = Math.hypot(proj.along - alongC,
                    proj.offset + bearing);
                  if (d > reach) continue;
                  const oF = d - bearing;
                  // Entry plunge / retract at the centre
                  // traverse endpoints sweep the re-entrant
                  // profile through the full height: waste
                  // columns inside an endpoint disc are cut
                  // down to the ledge (the disc never reaches
                  // the part band — the endpoint stands
                  // reach+2 past the corner), so F declares
                  // the ledge there, not the upper surface.
                  const dEnd = Math.min(
                    Math.hypot(proj.along + ext, proj.offset + bearing),
                    Math.hypot(
                      proj.along - (rec.span_length_mm + ext),
                      proj.offset + bearing));
                  const surf = oF <= 0 || dEnd <= reach
                    ? zTip
                    : zTip + beadUpperHeightAtOffsetMm(rec,
                        Math.min(rec.width_mm, oF));
                  const idx = j * grid.nx + i;
                  if (surf < F[idx]!) F[idx] = surf;
                }
              }
            }
            const faceProbe = {
              x: sx + 0.5 * (ex - sx) + inw[0] * (rec.width_mm + 1),
              y: sy + 0.5 * (ey - sy) + inw[1] * (rec.width_mm + 1),
            };
            const fh = heightAt(grid, faceProbe.x, faceProbe.y);
            res.probes++;
            if (fh < zFace - tol) {
              res.failed++;
              if (zFace - fh > res.worst_mm) res.worst_mm = zFace - fh;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed face probe ${jl.layer}: (${faceProbe.x.toFixed(2)},${faceProbe.y.toFixed(2)}) expected face=${zFace.toFixed(2)} sim h=${fh.toFixed(2)}`);
              }
            }
            res.note =
              `bead: span (${sx},${sy})-(${ex},${ey}) profile ` +
              `width ${rec.width_mm} mm height ${rec.height_mm} mm ` +
              `bead R${rec.bead_radius_mm} mm centre offset ` +
              `${rec.bead_centre_mm[0]} mm height ` +
              `${rec.bead_centre_mm[1]} mm quirk R${rec.quirk_radius_mm} mm ` +
              `declared exactly from ` +
              `the validated record${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) declared as the union of both adjacent bands`).join("; ") : ``}; bead surface preserved in sim stock`;
          }
        } else if (op === "roundover") {
          // Flown roundover (v428roundoverfly): intended
          // surface design arc + ball groove/ledge
          // envelope (fillRoundover from measured record,
          // never moves). Probes mid-band against design
          // arc; scallop-high sim within tol passes,
          // uncut band fails. Missing record/tool named.
          const rec = jl.roundover;
          const isBit = rec?.route === "radius-bit";
          const toolEntry = entries.find((e) => {
            const t = tools.get(e.tool_id);
            return !!t && t.kind === (isBit ? "radius-bit" : "ball-nose");
          });
          const tool = toolEntry ? tools.get(toolEntry.tool_id) : undefined;
          const toolMatches = !!rec && !!tool && (isBit
            ? Math.abs(tool.diameterMm - rec!.radius_bit!.dia_mm) <= 0.01 &&
              Math.abs((tool.formRadiusMm ?? -1) - rec!.radius_bit!.radius_mm) <= 0.01
            : Math.abs(tool.diameterMm - (rec!.ball_dia_mm ?? -1)) <= 0.01);
          if (!rec) {
            fail("roundover_record_missing", `roundover layer ${jl.layer} carries no usable est.roundover record`);
          } else if (!toolEntry || !tool || !toolMatches) {
            fail(
              "roundover_tool_mismatch",
              `layer ${jl.layer} roundover record names ${isBit
                ? `a radius-bit R${rec.radius_bit!.radius_mm} mm dia ${rec.radius_bit!.dia_mm} mm`
                : `a ball-nose dia ${rec.ball_dia_mm} mm`} but its toolpaths use ` +
                `${tool ? `${tool.kind} dia ${tool.diameterMm} mm` : "no matching tool"} — ` +
                `the verifier checks the recorded tool, never a guessed one`,
            );
          } else {
            const zTop = toolEntry.z_top_mm;
            const internal = rec.edge === "pocket_top" || rec.edge === "hole" ||
              rec.edge === "bottom_pocket_top" || rec.edge === "bottom_hole" ||
              rec.edge === "pocket_floor";
            const concave = rec.edge === "pocket_floor" ||
              rec.edge === "island_base";
            jl.loops.forEach((loop, li) => {
              if (!loop.closed || skipped.has(li)) return;
              fillRoundover(
                grid, F, loop, loopPtsFineList[li]!,
                rec.radius_mm, rec.ball_dia_mm ?? 0, rec.passes, zTop,
                internal, isBit ? rec.radius_bit : undefined, rec.edge,
                rec.partial,
              );
            });
            const cand: { p: Pt; floor: number; dMin: number }[] = [];
            let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity;
            for (const poly of loopPtsFineList) for (const p of poly) {
              xLo = Math.min(xLo, p.x); xHi = Math.max(xHi, p.x);
              yLo = Math.min(yLo, p.y); yHi = Math.max(yHi, p.y);
            }
            const step = 0.5;
            const exactIndex = jl.loops.map((loop) =>
              simLoopIndex(loop.segs, rec.radius_mm));
            for (let y = yLo - rec.radius_mm + step / 2; y <= yHi + rec.radius_mm; y += step) {
              const crossings = loopPtsFineList.map((poly) => loopRowCrossings(poly, y));
              for (let x = xLo - rec.radius_mm + step / 2; x <= xHi + rec.radius_mm; x += step) {
                const p = { x, y };
                let inside = false;
                for (let li = 0; li < jl.loops.length; li++) {
                  if (jl.loops[li]!.closed && !skipped.has(li) && insideCrossings(crossings[li]!, x)) {
                    inside = true;
                    break;
                  }
                }
                if (inside !== internal) continue;
                let dMin = Infinity;
                if (rec.partial) {
                  dMin = partialRoundoverSpanDistanceMm(rec.partial, p);
                } else {
                  for (let li = 0; li < jl.loops.length; li++) {
                    if (!jl.loops[li]!.closed || skipped.has(li)) continue;
                    const d = exactIndex[li]?.capped(p, rec.radius_mm)
                      ?? distToLoopExact(p, jl.loops[li]!);
                    if (d < dMin) dMin = d;
                  }
                }
                // Mid-band probes both routes; the form
                // route also probes toward the tangent
                // lines (0.1R..0.9R) — its single pass
                // must meet both tangents, no scallop
                // allowance to hide behind.
                const probeLo = isBit ? 0.1 : 0.25;
                const probeHi = isBit ? 0.9 : 0.75;
                if (dMin < probeLo * rec.radius_mm || dMin > probeHi * rec.radius_mm) continue;
                // Internal miter locus cannot reach the
                // corner sphere fully (round join would
                // gouge the top face); corner residual is
                // decomposed extra, not a probe failure.
                if ((internal || concave) && jl.loops.some((loop) =>
                  loop.segs.some((sg) =>
                    sg.kind === "line" &&
                    Math.hypot(p.x - sg.p1.x, p.y - sg.p1.y) <
                      rec.radius_mm +
                        (rec.ball_dia_mm ?? rec.radius_bit?.dia_mm ?? 0) / 2))) continue;
                // Partial termination feather residual is
                // decomposed extra, not a probe failure.
                if (rec.partial && rec.partial.endpoints_mm.some((e) =>
                  Math.hypot(p.x - e[0], p.y - e[1]) <
                    rec.radius_mm + (rec.ball_dia_mm ?? 0) / 2)) continue;
                const expFloor = concave
                  ? zTop - Math.sqrt(Math.max(0,
                      rec.radius_mm * rec.radius_mm -
                        (rec.radius_mm - dMin) * (rec.radius_mm - dMin)))
                  : zTop - rec.radius_mm +
                    Math.sqrt(Math.max(0, rec.radius_mm * rec.radius_mm - dMin * dMin));
                cand.push({ p, floor: expFloor, dMin });
              }
            }
            const stride = Math.max(1, Math.ceil(cand.length / 2000));
            for (let k = 0; k < cand.length; k += stride) {
              const { p, floor: expFloor, dMin } = cand[k]!;
              const h = heightAt(grid, p.x, p.y);
              res.probes++;
              // Slope-aware sampling allowance: near the
              // wall tangent the design arc is steep, so a
              // dexel column's height legitimately reads
              // slope x 0.75-pitch (fillRoundover's
              // horizontal sampling allowance) above the
              // probe point's exact floor.
              const slope = (concave ? rec.radius_mm - dMin : dMin) / Math.max(0.05,
                Math.sqrt(Math.max(0, rec.radius_mm * rec.radius_mm -
                  (concave ? rec.radius_mm - dMin : dMin) ** 2)));
              if (h > expFloor + tol + slope * pitch * 0.75) {
                res.failed++;
                if (h - expFloor > res.worst_mm) res.worst_mm = h - expFloor;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected floor=${expFloor.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
            if (!res.probes) res.note = "no probe point fits (roundover band too narrow for the probe lattice)";
          }
        } else if (op === "engraving") {
          // Modeled engraving groove (v428engraving top,
          // v428bottomengraving bottom): intended surface
          // is exactly the validated groove in this
          // setup's frame (design floor from the record,
          // mirrored for a bottom groove — never the
          // moves); probes along each stroke centreline +
          // mid-wall against the design floor, with the
          // flown-envelope residual at free-end corners
          // decomposed as allowance. A hostile/missing
          // record, a substituted tool, or wrongly-
          // mirrored moves (feed/arc path leaving the
          // declared groove band) fail by name and
          // declare nothing.
          const rec = jl.engraving;
          if (jl.engraving_hostile || !rec) {
            fail(
              "engraving_record_missing",
              `engraving layer ${jl.layer}: ${jl.engraving_hostile ?? "no usable est.engraving record"} — refusing to declare a guessed groove; re-plan from the STEP`,
            );
          } else {
            const toolEntry = entries.find((e) => {
              const t = tools.get(e.tool_id);
              return !!t && t.kind === (rec.tool_kind === "endmill" ? "flat" : rec.tool_kind) &&
                Math.abs(t.diameterMm - rec.tool_dia_mm) <= 0.01 &&
                (rec.tool_kind !== "v-bit" ||
                  (typeof t.angleDeg === "number" &&
                    Math.abs(t.angleDeg - (rec.tool_angle_deg ?? NaN)) <= 0.01));
            });
            if (!toolEntry) {
              fail(
                "engraving_tool_mismatch",
                `engraving layer ${jl.layer} record names the recorded ${rec.tool_kind}` +
                `${rec.tool_angle_deg !== undefined ? ` ${rec.tool_angle_deg} deg` : ""} dia ${rec.tool_dia_mm} mm ` +
                `(${rec.tool_source}) but its toolpaths use no matching tool — the verifier checks the recorded tool, never a guessed one`,
              );
            } else if (entries.some((e) => {
              // Wrongly-mirrored moves: every feed endpoint
              // and arc midpoint must sit inside the
              // declared groove band (half-width about a
              // stroke centreline, this setup's frame).
              // Flipping an arc's cw bulges it to the
              // mirror side — endpoints stay, the midpoint
              // leaves the band. A straight stroke mirrored
              // about the wrong axis leaves it whole.
              const raw = e.moves as unknown as {
                t: string; x: number; y: number;
                i?: number; j?: number; cw?: boolean;
              }[];
              const inBand = (x: number, y: number): boolean =>
                rec.strokes.some((s) =>
                  engravingStrokeDistanceMm(s, x, y) <=
                    rec.width_mm / 2 + 0.1);
              return raw.some((m, i) => {
                if (m.t === "rapid") return false;
                if (!inBand(m.x, m.y)) return true;
                if (m.t !== "arc" || i === 0) return false;
                const prev = raw[i - 1]!;
                const cx = prev.x + (m.i ?? 0);
                const cy = prev.y + (m.j ?? 0);
                const r = Math.hypot(m.i ?? 0, m.j ?? 0);
                if (!(r > 0)) return false;
                const a0 = Math.atan2(prev.y - cy, prev.x - cx);
                const a1 = Math.atan2(m.y - cy, m.x - cx);
                let sweep = a1 - a0;
                if (m.cw) {
                  while (sweep >= 0) sweep -= 2 * Math.PI;
                } else {
                  while (sweep <= 0) sweep += 2 * Math.PI;
                }
                const mid = a0 + sweep / 2;
                return !inBand(cx + r * Math.cos(mid), cy + r * Math.sin(mid));
              });
            })) {
              fail(
                "engraving_wrongly_mirrored",
                `engraving layer ${jl.layer} moves leave the declared ${rec.face}-face groove band — a wrongly-mirrored engraving (arc handedness / mirror axis) cutting the mirror image of the modeled marking; re-plan from the STEP`,
              );
            } else {
              const zTop = toolEntry.z_top_mm;
              const halfW = rec.width_mm / 2;
              let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
              for (const stroke of rec.strokes) {
                for (const [x, y] of engravingStrokeSamplePoints(stroke)) {
                  minX = Math.min(minX, x - halfW); maxX = Math.max(maxX, x + halfW);
                  minY = Math.min(minY, y - halfW); maxY = Math.max(maxY, y + halfW);
                }
              }
              const [i0, i1] = colsInSpan(grid, minX, maxX);
              const [j0, j1] = rowsInSpan(grid, minY, maxY);
              for (let j = j0; j <= j1; j++) {
                const cy = grid.y0 + (j + 0.5) * pitch;
                for (let i = i0; i <= i1; i++) {
                  const cx = grid.x0 + (i + 0.5) * pitch;
                  const design = engravingGrooveFloorMm(rec, zTop, cx, cy);
                  if (design === null) continue;
                  const idx = j * grid.nx + i;
                  if (design < F[idx]!) F[idx] = design;
                }
              }
              // Probes: centreline + mid-wall points along
              // every stroke leg.
              for (const stroke of rec.strokes) {
                if (stroke.arc) {
                  // Probes along the arc centreline + radial
                  // mid-wall, inset from the radial ends.
                  const arc = stroke.arc;
                  const steps = Math.max(2, Math.min(40,
                    Math.floor(stroke.length_mm / 2)));
                  const fInset = Math.min(0.25, halfW / stroke.length_mm);
                  for (let k = 0; k <= steps; k++) {
                    const f = fInset + (1 - 2 * fInset) * (k / steps);
                    const deg = arc.start_deg + arc.sweep_deg * f;
                    for (const off of [0, -halfW / 2, halfW / 2]) {
                      const [px, py] = engravingArcPoint(
                        { ...arc, radius_mm: arc.radius_mm + off }, deg);
                      const design = engravingGrooveFloorMm(rec, zTop, px, py);
                      if (design === null) continue;
                      const envelope = engravingEnvelopeFloorMm(rec, zTop, px, py);
                      const h = heightAt(grid, px, py);
                      res.probes++;
                      const allowance = Math.max(0, envelope - design) + tol + pitch;
                      if (h > design + allowance) {
                        res.failed++;
                        if (h - design > res.worst_mm) res.worst_mm = h - design;
                        if (process.env.SIM_VERIFY_DEBUG) {
                          console.error(`[debug] failed probe ${jl.layer}: (${px.toFixed(2)},${py.toFixed(2)}) expected floor=${design.toFixed(2)} sim h=${h.toFixed(2)}`);
                        }
                      }
                    }
                  }
                  continue;
                }
                const pts = stroke.points_mm;
                for (let s = 0; s + 1 < pts.length; s++) {
                  const [ax, ay] = pts[s]!;
                  const [bx, by] = pts[s + 1]!;
                  const len = Math.hypot(bx - ax, by - ay);
                  if (!(len > 0)) continue;
                  const ux = (bx - ax) / len;
                  const uy = (by - ay) / len;
                  const steps = Math.max(2, Math.min(40, Math.floor(len / 2)));
                  // Inset from the leg ends: the free-end
                  // corner residual is decomposed in the
                  // validate leg; probes demand depth
                  // where the tool disc fully covers.
                  const fInset = Math.min(0.25, halfW / len);
                  for (let k = 0; k <= steps; k++) {
                    const f = fInset + (1 - 2 * fInset) * (k / steps);
                    for (const off of [0, -halfW / 2, halfW / 2]) {
                      const px = ax + (bx - ax) * f + -uy * off;
                      const py = ay + (by - ay) * f + ux * off;
                      const design = engravingGrooveFloorMm(rec, zTop, px, py);
                      if (design === null) continue;
                      const envelope = engravingEnvelopeFloorMm(rec, zTop, px, py);
                      const h = heightAt(grid, px, py);
                      res.probes++;
                      const allowance = Math.max(0, envelope - design) + tol + pitch;
                      if (h > design + allowance) {
                        res.failed++;
                        if (h - design > res.worst_mm) res.worst_mm = h - design;
                        if (process.env.SIM_VERIFY_DEBUG) {
                          console.error(`[debug] failed probe ${jl.layer}: (${px.toFixed(2)},${py.toFixed(2)}) expected floor=${design.toFixed(2)} sim h=${h.toFixed(2)}`);
                        }
                      }
                    }
                  }
                }
              }
              res.note =
                `engraving: ${rec.strokes.length} ${rec.profile} groove stroke(s) width ${rec.width_mm} mm depth ${rec.depth_mm} mm declared exactly` +
                rec.strokes.flatMap((stroke, i) => stroke.arc
                  ? [`; arc stroke ${i + 1} centre (${stroke.arc.centre_mm[0]},${stroke.arc.centre_mm[1]}) radius ${stroke.arc.radius_mm} mm sweep ${Math.abs(stroke.arc.sweep_deg)} deg`]
                  : []).join("");
            }
          }
        } else if (op === "profile") {
          // Through-cut slots are centred on the outline; outer
          // profiles run at tool radius outside it (the generator's
          // rule, mirrored here: /THROUGH_CUT/ in the layer name).
          const isThroughCut = /THROUGH_CUT/.test(jl.layer);
          const outlinePolys: Pt[][] = [];
          jl.loops.forEach((loop, li) => {
            if (loop.closed) outlinePolys.push(loopPtsFineList[li]);
          });
          const outside = isThroughCut ? null : outlineSpansByRow(grid, outlinePolys);
          // Bottom pass = the entry carrying tabs, else the lowest z.
          const bottom = entries.find((e) => e.tabs !== null)
            ?? entries.reduce((a, b) => ((a.z_mm ?? Infinity) < (b.z_mm ?? Infinity) ? a : b));
          const bottomTool = tools.get(bottom.tool_id);
          if (!bottomTool) fail("tool_unknown", `layer ${jl.layer} uses tool ${bottom.tool_id} with no resolved profile`);
          const R = bottomTool.radiusMm;
          // Kerf from every pass's feed/arc moves (rapids excluded:
          // a rapid's capsule is air, not a cut — rasterising it
          // would erase the no-stray-cut check under its path).
          // flat.moves carry opIndex = the index into
          // toolpaths.operations, so moves per entry are a filter.
          // The capsule is rasterised WITHOUT subtracting the outline
          // spans: the offset contour sits exactly one tool radius
          // outside the loop, so the capsule never goes inside the
          // part except for the chord-sagitta strip (up to pitch/4)
          // at the loop itself — and the sim genuinely cuts that
          // strip (its chords sag the same way). Subtracting the
          // outline removes exactly the strip the sim cuts and
          // manufactures a false gouge around every circular profile.
          const opIndex = new Map<OpEntry, number>();
          tp.operations.forEach((e, i) => opIndex.set(e, i));
          const movesOf = (e: OpEntry): FlatMove[] => {
            const idx = opIndex.get(e);
            return flat.moves.filter((m) => m.opIndex === idx);
          };
          for (const e of entries) {
            const moves = movesOf(e);
            for (const m of moves) {
              if (m.t === "rapid") continue;
              const pts = sampleMove(m, stepFor(m, pitch));
              // expand=true: the host floor path (see rasteriseCapsule's
              // doc comment — the kernel verifier's moveBasedF keeps the
              // exact capsule).
              rasteriseCapsule(grid, F, pts, R, floor, null, "min", null, true);
            }
          }
          // Tabs: the bottom pass rides at floor + thickness over the
          // tab spans (vertical lifts at the span boundaries in the
          // moves, then level contour segments at floor + thickness).
          // A tab segment is one that sits LEVEL at exactly the tab
          // height — merely being above the floor is NOT a tab: the
          // bottom pass also reaches the contour by a helical descent
          // that traverses the whole kerf while descending, and
          // mistaking the descent for tabs raises F to the tab height
          // across the whole kerf (a real bug this verifier had:
          // 877k false gouge columns before this condition).
          // The tab survives only where no other move cut below the
          // tab height: the lift/drop discs at the span ends (at the
          // floor) reach one tool radius into the span, and the
          // non-tab segments cut the kerf to the floor on both sides
          // of it. So the tab mask is the tab atoms' capsules MINUS
          // the capsules of every move that dips below the tab height
          // — this layer's own entries AND every other same-frame
          // layer's moves near a tab atom. A through-cut slot inside
          // a pocket footprint has its kerf inside the part, so the
          // pocket raster legitimately clears the tab band down to
          // the pocket floor (kookabus P02: tab band 9.90..12.90,
          // cavity floor 11.90, slots entirely inside the pocket
          // footprint — no tab placement avoids it, the physical
          // tab is flush with the cavity floor). Masking only this
          // layer raised F to tabZ over pocket-cleared columns:
          // 240 false gouge columns (v428tabbandplacement).
          // A two-sided probe at each atom's middle then checks the
          // tab EXISTS at the tab height: a one-sided probe (h <=
          // tabZ) passes when the tab is cut away to 0, which is
          // exactly the failure the old generator had (its lifts sat
          // at the span boundaries, so the end discs ate the whole
          // 5 mm span under a 6.35 mm tool).
          if (bottom.tabs) {
            const thick = bottom.tabs.thickness_mm;
            const tabZ = floor + thick;
            let tabSkipped = 0;
            let tabCapped = 0;
            let tabCapMinAboveFloor = Infinity;
            // Maximal runs of level segments at tabZ in the bottom
            // entry = the tab atoms (the generator lifts one radius
            // outside each span, so an atom spans the plan span plus
            // one radius on each side, and its middle is the span
            // middle — safely clear of the lift/drop discs).
            const moves = movesOf(bottom);
            const tabAtoms: { x: number; y: number }[][] = [];
            let run: { x: number; y: number }[] = [];
            const flush = () => { if (run.length >= 2) tabAtoms.push(run); run = []; };
            for (const m of moves) {
              if (m.t === "rapid") { flush(); continue; }
              const pts = sampleMove(m, stepFor(m, pitch));
              for (let k = 0; k + 1 < pts.length; k++) {
                const a = pts[k], b = pts[k + 1];
                if (Math.abs(a.z - b.z) < 1e-9
                  && Math.abs(a.z - tabZ) < 0.01 && Math.abs(b.z - tabZ) < 0.01) {
                  if (!run.length) run.push(a);
                  run.push(b);
                } else {
                  flush();
                }
              }
            }
            flush();
            // Cut-below-tab mask: this layer's entries (whole
            // kerf, as before) plus other same-frame layers'
            // moves whose capsule can reach a tab atom (per-atom
            // bbox filter, each op's own tool radius — scanning
            // flat.moves once, never rasterising a whole pocket
            // raster into the mask). The other-layer candidates
            // are kept for the probe cap below.
            const cutBelowTab = new Uint8Array(grid.heights.length);
            for (const e of entries) {
              for (const m of movesOf(e)) {
                if (m.t !== "rapid" && Math.min(m.start.z, m.end.z) < tabZ - 1e-9) {
                  rasteriseCapsuleMask(grid, cutBelowTab, sampleMove(m, stepFor(m, pitch)), R);
                }
              }
            }
            const atomBoxes = tabAtoms.map((atom) => {
              let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
              for (const pt of atom) {
                x0 = Math.min(x0, pt.x); x1 = Math.max(x1, pt.x);
                y0 = Math.min(y0, pt.y); y1 = Math.max(y1, pt.y);
              }
              return { x0: x0 - R, x1: x1 + R, y0: y0 - R, y1: y1 + R };
            });
            const otherCandidates: { m: FlatMove; r: number }[] = [];
            if (atomBoxes.length) {
              const radiusByOp = new Map<number, number>();
              const frameKeyByOp = new Map<number, string>();
              for (const m of flat.moves) {
                if (m.t === "rapid" || Math.min(m.start.z, m.end.z) >= tabZ - 1e-9) continue;
                const op = tp.operations[m.opIndex];
                if (!op || op.layer === jl.layer) continue;
                if (perFrame) {
                  let fk = frameKeyByOp.get(m.opIndex);
                  if (fk === undefined) {
                    fk = opFrame(m.opIndex).key;
                    frameKeyByOp.set(m.opIndex, fk);
                  }
                  if (fk !== frame.key) continue;
                }
                let rc = radiusByOp.get(m.opIndex);
                if (rc === undefined) {
                  rc = tools.get(op.tool_id)?.radiusMm ?? R;
                  radiusByOp.set(m.opIndex, rc);
                }
                const bx0 = (m.t === "arc" && m.center && m.radius != null
                  ? m.center.x - m.radius : Math.min(m.start.x, m.end.x)) - rc;
                const bx1 = (m.t === "arc" && m.center && m.radius != null
                  ? m.center.x + m.radius : Math.max(m.start.x, m.end.x)) + rc;
                const by0 = (m.t === "arc" && m.center && m.radius != null
                  ? m.center.y - m.radius : Math.min(m.start.y, m.end.y)) - rc;
                const by1 = (m.t === "arc" && m.center && m.radius != null
                  ? m.center.y + m.radius : Math.max(m.start.y, m.end.y)) + rc;
                if (!atomBoxes.some((b) => bx0 <= b.x1 && bx1 >= b.x0 && by0 <= b.y1 && by1 >= b.y0)) continue;
                otherCandidates.push({ m, r: rc });
                rasteriseCapsuleMask(grid, cutBelowTab, sampleMove(m, stepFor(m, pitch)), rc);
              }
            }
            // Lowest other-layer cut height covering a point, or
            // null when no other layer cuts below tabZ there.
            const otherLayerCapAt = (mid: { x: number; y: number }): number | null => {
              let cap: number | null = null;
              for (const { m, r } of otherCandidates) {
                if (mid.x < Math.min(m.start.x, m.end.x) - r - (m.radius ?? 0)
                  || mid.x > Math.max(m.start.x, m.end.x) + r + (m.radius ?? 0)
                  || mid.y < Math.min(m.start.y, m.end.y) - r - (m.radius ?? 0)
                  || mid.y > Math.max(m.start.y, m.end.y) + r + (m.radius ?? 0)) continue;
                const pts = sampleMove(m, stepFor(m, pitch));
                for (let k = 0; k + 1 < pts.length; k++) {
                  const a = pts[k]!, b = pts[k + 1]!;
                  const dx = b.x - a.x, dy = b.y - a.y;
                  const l2 = dx * dx + dy * dy;
                  const t = l2 > 0
                    ? Math.max(0, Math.min(1, ((mid.x - a.x) * dx + (mid.y - a.y) * dy) / l2))
                    : 0;
                  const d = Math.hypot(mid.x - (a.x + t * dx), mid.y - (a.y + t * dy));
                  if (d > r) continue;
                  const z = a.z + t * (b.z - a.z);
                  if (cap === null || z < cap) cap = z;
                }
              }
              return cap;
            };
            for (const atom of tabAtoms) {
              for (let k = 0; k + 1 < atom.length; k++) {
                // Raise F to the tab height tabZ=floor+thick, not
                // thick: identical for a full-height profile
                // (floor 0), but a short part's deferred B profile
                // floor > 0 left the tab band unraised
                // (v428kookabuschecka).
                rasteriseCapsule(grid, F, [atom[k], atom[k + 1]], R, tabZ, outside, "max", cutBelowTab);
              }
              // The atom's middle is the point at half its arclength
              // — NOT atom[len/2]: a line segment samples to 2 points,
              // so atom[len/2] is the segment's END (the drop point,
              // cut to the floor), and the two-sided probe fails
              // spuriously on a healthy tab. (The container's atoms
              // are arcs with many points, so this never showed there.)
              let total = 0;
              for (let k = 0; k + 1 < atom.length; k++) total += Math.hypot(atom[k + 1].x - atom[k].x, atom[k + 1].y - atom[k].y);
              let mid = atom[atom.length - 1];
              if (total > 0) {
                let acc = 0;
                for (let k = 0; k + 1 < atom.length; k++) {
                  const segLen = Math.hypot(atom[k + 1].x - atom[k].x, atom[k + 1].y - atom[k].y);
                  if (acc + segLen >= total / 2) {
                    const t = segLen > 0 ? (total / 2 - acc) / segLen : 0;
                    mid = {
                      x: atom[k].x + t * (atom[k + 1].x - atom[k].x),
                      y: atom[k].y + t * (atom[k + 1].y - atom[k].y),
                    };
                    break;
                  }
                  acc += segLen;
                }
              }
              // A tab atom on an outer profile sits on the offset
              // contour — outside the stock when the part IS the sheet
              // (the machined plate). There is no stock there to
              // probe; heightAt would clamp it to the edge column and
              // fail spuriously. Skip it (counted, not hidden).
              if (mid.x < grid.x0 || mid.x >= grid.x0 + grid.nx * grid.pitchMm
                || mid.y < grid.y0 || mid.y >= grid.y0 + grid.ny * grid.pitchMm) {
                tabSkipped++;
                continue;
              }
              // Only probe atoms long enough to be a tab. The bottom
              // entry's helical descent and the tabbed traversal's
              // boundary splits leave hairline level fragments at the
              // tab height (0.02–0.06 mm) that are not tabs — a ramp
              // crossing z=1, or a sub-segment sliver — and the tool
              // cuts straight through them to the floor, so a
              // two-sided probe on one fails by the full tab
              // thickness (Kookabus P02 through-cut: 20 such
              // fragments vs 3 real 5.5 mm tabs). A real tab is
              // length_mm long (plus the tool-radius extension), so
              // an atom under half the tab length is a fragment.
              const minTabLen = (bottom.tabs?.length_mm ?? 0) * 0.5;
              if (total < minTabLen) continue;
              const h = heightAt(grid, mid.x, mid.y);
              res.probes++;
              // An overlapping other-layer cut (a pocket floor
              // inside the tab band) caps the tab that can
              // exist: expected height is that cap, named in
              // the note — but only while the cap stays above
              // the profile floor. A cap at/below the floor
              // destroyed the tab and still fails at tabZ; a
              // same-layer cutter never caps (otherCandidates
              // excludes this layer), so a neighbour loop
              // cutting its own tab still fails.
              let expectedZ = tabZ;
              const capZ = otherLayerCapAt(mid);
              if (capZ !== null && capZ < tabZ - tol && capZ > floor + tol) {
                expectedZ = capZ;
                tabCapped++;
                tabCapMinAboveFloor = Math.min(tabCapMinAboveFloor, capZ - floor);
              }
              if (Math.abs(h - expectedZ) > tol) {
                res.failed++;
                if (Math.abs(h - expectedZ) > res.worst_mm) res.worst_mm = Math.abs(h - expectedZ);
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed tab probe ${jl.layer}: atom ${tabAtoms.indexOf(atom)} mid=(${mid.x.toFixed(2)},${mid.y.toFixed(2)}) expected tabZ=${expectedZ.toFixed(2)} sim h=${h.toFixed(2)} atomLen=${total.toFixed(2)}`);
                }
              }
            }
            if (process.env.SIM_VERIFY_DEBUG) {
              console.error(`[debug] ${jl.layer}: tabAtoms=${tabAtoms.length} tabZ=${tabZ} R=${R}`);
            }
            res.note = `${bottom.tabs.count} tab(s) of ${thick} mm on the bottom pass${tabCapped ? `; ${tabCapped} tab probe(s) capped by an overlapping cut to ${tabCapMinAboveFloor.toFixed(2)} mm above the floor (tab flush with that cut's floor)` : ""}${tabSkipped ? `; ${tabSkipped} tab probe(s) outside the stock (part is the sheet), skipped` : ""}`;
          }
          // Probes: bottom-pass toolpath points (expected = the
          // move's Z there — floor, or the tab height over a tab).
          // Points outside the stock are skipped (an outer profile's
          // tool centre sits a radius outside the part, which is
          // outside the sheet when the part IS the sheet — there is
          // no stock there to probe, and heightAt would clamp to the
          // uncut edge column and fail spuriously).
          const probes: { x: number; y: number; z: number }[] = [];
          const moves = movesOf(bottom);
          let lastKept: { x: number; y: number } | null = null;
          let skippedOut = 0;
          for (const m of moves) {
            if (m.t === "rapid") continue;
            const pts = sampleMove(m, stepFor(m, pitch));
            for (const p of pts) {
              if (p.x < grid.x0 || p.x >= grid.x0 + grid.nx * grid.pitchMm
                || p.y < grid.y0 || p.y >= grid.y0 + grid.ny * grid.pitchMm) { skippedOut++; continue; }
              if (!lastKept || Math.hypot(p.x - lastKept.x, p.y - lastKept.y) >= 2) {
                probes.push(p);
                lastKept = p;
              }
            }
          }
          for (const p of probes.slice(0, 2000)) {
            const h = heightAt(grid, p.x, p.y);
            res.probes++;
            // The expected height is the move's Z, raised to the
            // intended floor F at that point: a probe on a z=0 move
            // that sits inside a tab's disc (within a tool radius of
            // a level segment at the tab height) is cut to the tab
            // height, not the floor, and F already encodes the tabs
            // (the tab pass raises F over the tab capsule). Without
            // the max, such probes fail by exactly the tab thickness
            // (Kookabus P02 through-cut: 20 probes at 1 mm).
            const gx = Math.floor((p.x - grid.x0) / grid.pitchMm);
            const gy = Math.floor((p.y - grid.y0) / grid.pitchMm);
            const expected = Math.max(p.z, F[gy * grid.nx + gx]);
            if (h > expected + tol) {
              res.failed++;
              if (h - expected > res.worst_mm) res.worst_mm = h - expected;
              if (process.env.SIM_VERIFY_DEBUG) {
                console.error(`[debug] failed probe ${jl.layer}: (${p.x.toFixed(2)},${p.y.toFixed(2)}) expected z=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
              }
            }
          }
          if (!res.probes) {
            res.note = (res.note ? res.note + "; " : "") +
              (skippedOut > 0
                ? `no bottom-pass probe points (${skippedOut} sampled point(s) outside the stock — part is the sheet, skipped)`
                : "no bottom-pass probe points (empty moves)");
          }
        } else if (op === "finish") {
          // V4.15: the finish layer's intended floor IS the
          // sculpted surface — F = min(F, surface height) over the
          // footprint, from the shared NURBS evaluator's
          // per-column sampler (the same surface the generator's
          // raster rode, so the intended floor and the cut agree
          // to the column pitch). A finish layer with no entries
          // never reaches this branch: the no-entries continue
          // above leaves F at stock top — nothing cuts it, so it
          // must stay uncut.
          const surface = jl.surface;
          if (surface === undefined) {
            fail("finish_no_surface", `finish layer ${jl.layer} has no surface payload in the loaded geometry`);
          }
          // Boundary-controlled finish (v428boundaryraster):
          // F is the surface only inside the classified trim
          // boundary; outside it the neighbour floor stands.
          const finishBoundary = validateFinishBoundary(surface);
          const cols = sampleSurfaceColumns(surface.nurbs, surface.uv, pitch, pitch, surface.bbox, finishBoundary);
          if (cols === null) {
            fail("finish_not_heightfield", `finish layer ${jl.layer}: the surface sampler degenerated (the classifier's heightfield guard passed it, so this is a verifier bug)`);
          }
          // cols is a grid over the surface bbox at the sim pitch,
          // heights[j*nx+i] the minimum surface z in that column
          // (null where no sample fell — the sampler's pitch is
          // capped at 0.8x the column pitch, so a null is a hole
          // in the footprint, not an uncovered column; F keeps
          // the stock top there and the global check guards it).
          for (let j = 0; j < cols.ny; j++) {
            for (let i = 0; i < cols.nx; i++) {
              const z = cols.heights[j * cols.nx + i];
              if (z === null) continue;
              const gx = Math.floor((cols.x0 + i * cols.pitch - grid.x0) / pitch);
              const gy = Math.floor((cols.y0 + j * cols.pitch - grid.y0) / pitch);
              if (gx < 0 || gx >= grid.nx || gy < 0 || gy >= grid.ny) continue;
              const idx = gy * grid.nx + gx;
              if (z < F[idx]) F[idx] = z;
            }
          }
          // Probes: interior points of the footprint, inset by the
          // tool radius + 2*pitch from every edge (the pocket
          // probes' inset rule — the ball's centre at the
          // footprint edge leaves the edge column half-cut), on a
          // ~2 mm grid. Expected = the surface height at the probe
          // (two-sided the same way: the sim must have cut DOWN
          // to the surface — a probe fails when material the
          // finish should have removed is still there). The sim's
          // height at a probe is the surface height at the nearest
          // raster tangency point (within stepover/2 = 0.25 mm
          // horizontally), so the slope error is ~0.04 mm on the
          // gentle dome — inside tol (pitch + 0.05).
          const R = rMin;
          const inset = R + 2 * pitch;
          const [bx0, by0, bx1, by1] = surface.bbox;
          let probeTotal = 0;
          for (let y = by0 + inset; y <= by1 - inset + 1e-9; y += 2) {
            for (let x = bx0 + inset; x <= bx1 - inset + 1e-9; x += 2) {
              if (x < grid.x0 || x >= grid.x0 + grid.nx * pitch
                || y < grid.y0 || y >= grid.y0 + grid.ny * pitch) continue;
              const hit = nurbsSurfaceUvAt(surface.nurbs, surface.uv, x, y);
              if (hit === null) continue;
              // Probes only inside the classified boundary —
              // outside it no finish is required (or flown).
              if (finishBoundary !== null && !pointInFinishBoundary(finishBoundary, hit[0], hit[1])) continue;
              const expected = hit[2];
              const h = heightAt(grid, x, y);
              res.probes++;
              probeTotal++;
              if (h > expected + tol) {
                res.failed++;
                if (h - expected > res.worst_mm) res.worst_mm = h - expected;
                if (process.env.SIM_VERIFY_DEBUG) {
                  console.error(`[debug] failed finish probe ${jl.layer}: (${x.toFixed(2)},${y.toFixed(2)}) expected surface z=${expected.toFixed(2)} sim h=${h.toFixed(2)}`);
                }
              }
            }
          }
          res.note = `${probeTotal} surface probes (inset ${inset.toFixed(2)} mm), expected = the sculpted surface`;
        } else {
          res.note = `unknown operation ${JSON.stringify(op)} — no feature built (the global check still guards it)`;
        }
        totalProbes += res.probes;
        totalFailed += res.failed;
        if (sheetStat) {
          sheetStat.probes += res.probes;
          sheetStat.failedProbes += res.failed;
        }
        if (process.env.SIM_VERIFY_DEBUG) {
          let covered = 0;
          for (let i = 0; i < F.length; i++) if (F[i] < grid.topMm) covered++;
          console.error(`[debug] after ${jl.layer}: covered=${covered} probes=${res.probes} failed=${res.failed}`);
        }
      }

      // Global no-gouge: every column >= F - tol, except columns
      // within the boundary uncertainty band of a loop wall. Both
      // the sim and the verifier sample arcs as chords (sagitta <=
      // pitch/4), so at a feature boundary the two disagree by up to
      // a sagitta: the sim's toolpath chord reaches a sagitta past
      // the wall, and the fill's chord polygon stops a sagitta short
      // of it (the span expansion only partly compensates, because a
      // diagonal chord's sag projects to more than pitch/2 in x).
      // A column within (sagitta + pitch/2) of a loop wall is
      // therefore indistinguishable from the sampling error and is
      // not a gouge. This cannot hide a real defect: a real gouge
      // (a rapid groove, a ring plowing an island) cuts columns
      // millimetres from any wall, so it is still flagged by the
      // columns outside the band. Boundary columns are counted
      // separately and reported, never silently dropped.
      // Per-frame verdict (see frames above): this frame's
      // heights are checked against this frame's F with this
      // frame's boundary walls only. Single-frame jobs run
      // the one pass on the merged grid/F, unchanged.
      {
        const heights = grid.heights;
        const setupF = F;
        const loopPtsAll: { pts: Pt[]; x0: number; x1: number; y0: number; y1: number; index?: SimLoopIndex | null }[] = [];
        const pushWall = (pts: Pt[]) => {
          if (!pts.length) return;
          let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
          for (const pt of pts) {
            if (pt.x < x0) x0 = pt.x;
            if (pt.x > x1) x1 = pt.x;
            if (pt.y < y0) y0 = pt.y;
            if (pt.y > y1) y1 = pt.y;
          }
          loopPtsAll.push({ pts, x0, x1, y0, y1 });
        };
        for (const jl of loaded.layers) {
          if (perFrame && frameOfLayer(jl).key !== frame.key) continue;
          for (const loop of jl.loops) pushWall(loopPointsFine(loop, pitch));
          // Engraving groove walls are design walls too
          // (v428arcengraving): the layer loop is the
          // centreline, but the cut boundary is the groove
          // edge at +/- half-width (radial ends on an arc
          // stroke) — chord-sampled arc moves disagree
          // with that wall by a sagitta exactly as at a
          // loop wall, so its band is boundary, not gouge.
          // Only the validated record declares walls; a
          // hostile record declares nothing.
          // O-ring groove walls are design walls too
          // (v428orringgroove): the layer loop is the
          // outer circle, but the inner wall is equally
          // a cut boundary — chord-sampled ring moves
          // disagree with it by a sagitta exactly as at
          // a loop wall, so its band is boundary, not
          // gouge. Only the validated record declares
          // walls; a hostile record declares nothing.
          if (jl.operation === "orringgroove" && jl.orringgroove) {
            for (const rr of [
              jl.orringgroove.inner_radius_mm,
              jl.orringgroove.outer_radius_mm,
            ]) {
              const pts: Pt[] = [];
              for (let k = 0; k <= 72; k++) {
                const a = (k / 72) * 2 * Math.PI;
                pts.push({
                  x: jl.orringgroove.centre_mm[0] + rr * Math.cos(a),
                  y: jl.orringgroove.centre_mm[1] + rr * Math.sin(a),
                });
              }
              pushWall(pts);
            }
          }
          if (jl.operation === "engraving" && jl.engraving) {
            const halfW = jl.engraving.width_mm / 2;
            for (const stroke of jl.engraving.strokes) {
              if (stroke.arc) {
                const arc = stroke.arc;
                for (const off of [-halfW, halfW]) {
                  const pts: Pt[] = [];
                  const n = Math.max(8, Math.ceil(
                    Math.abs(arc.sweep_deg) / 2));
                  for (let k = 0; k <= n; k++) {
                    const [x, y] = engravingArcPoint(
                      { ...arc, radius_mm: arc.radius_mm + off },
                      arc.start_deg + (arc.sweep_deg * k) / n);
                    pts.push({ x, y });
                  }
                  pushWall(pts);
                }
                for (const deg of [
                  arc.start_deg, arc.start_deg + arc.sweep_deg,
                ]) {
                  const [x0, y0] = engravingArcPoint(
                    { ...arc, radius_mm: arc.radius_mm - halfW }, deg);
                  const [x1, y1] = engravingArcPoint(
                    { ...arc, radius_mm: arc.radius_mm + halfW }, deg);
                  pushWall([{ x: x0, y: y0 }, { x: x1, y: y1 }]);
                }
              } else {
                const pts = stroke.points_mm;
                for (let i = 0; i + 1 < pts.length; i++) {
                  const [ax, ay] = pts[i]!;
                  const [bx, by] = pts[i + 1]!;
                  const len = Math.hypot(bx - ax, by - ay);
                  if (!(len > 0)) continue;
                  const nx = (-(by - ay) / len) * halfW;
                  const ny = ((bx - ax) / len) * halfW;
                  pushWall([
                    { x: ax + nx, y: ay + ny }, { x: bx + nx, y: by + ny },
                  ]);
                  pushWall([
                    { x: ax - nx, y: ay - ny }, { x: bx - nx, y: by - ny },
                  ]);
                }
              }
            }
          }
        }
        // B24: the overcut walls join the boundary set — a column
        // within the band of the effective (offset) wall is a boundary
        // column, exactly as for a design wall. Without this the
        // chord-vs-chord disagreement at the offset wall (the sim's
        // toolpath chord reaches a sagitta past it, the fill's chord
        // polygon stops a sagitta short) flags knife-edge columns as
        // gouge.
        for (const wall of overcutWalls) {
          if (perFrame && wall.frame !== frame.key) continue;
          pushWall(wall.pts);
        }
        const isBoundary = (x: number, y: number): boolean => {
          const pt = { x, y };
          for (const l of loopPtsAll) {
            if (x < l.x0 - boundaryTol || x > l.x1 + boundaryTol || y < l.y0 - boundaryTol || y > l.y1 + boundaryTol) continue;
            if (l.index === undefined) l.index = simPolyIndex(l.pts, boundaryTol);
            const near = l.index?.within(pt, boundaryTol, false)
              ?? distToLoop(pt, l.pts) < boundaryTol;
            if (near) return true;
          }
          return false;
        };
        const setupTag = perFrame ? `${frame.key}:` : "";
        let frameGouge = 0;
        for (let i = 0; i < heights.length; i++) {
          const d = heights[i] - setupF[i];
          if (d < -tol) {
            const gx = i % grid.nx, gy = Math.floor(i / grid.nx);
            const cx = grid.x0 + (gx + 0.5) * grid.pitchMm;
            const cy = grid.y0 + (gy + 0.5) * grid.pitchMm;
            if (isBoundary(cx, cy)) {
              boundaryColumns++;
              if (sheetStat) sheetStat.boundaryColumns++;
              continue;
            }
            gougeColumns++;
            frameGouge++;
            if (sheetStat) {
              sheetStat.gougeColumns++;
              if (-d > sheetStat.worstGougeMm) sheetStat.worstGougeMm = -d;
            }
            if (-d > worstGouge) worstGouge = -d;
            if (process.env.SIM_VERIFY_DEBUG) {
              gougeSeen++;
              // Spread the samples across the grid (every ~75th gouge
              // column) instead of the first 20 in index order, so the
              // samples show every region, not just the lowest rows.
              if (gougeSample.length < 20 && gougeSeen % 75 === 1) {
                gougeSample.push(`${setupTag}(${cx.toFixed(2)},${cy.toFixed(2)}) h=${heights[i].toFixed(2)} F=${setupF[i].toFixed(2)}`);
              }
            }
          }
        }
        if (process.env.SIM_VERIFY_DEBUG) {
          const isRealGouge = (i: number): boolean => {
            if (heights[i] - setupF[i] >= -tol) return false;
            const gx = i % grid.nx, gy = Math.floor(i / grid.nx);
            return !isBoundary(grid.x0 + (gx + 0.5) * grid.pitchMm, grid.y0 + (gy + 0.5) * grid.pitchMm);
          };
          const byF = new Map<string, number>();
          const byH = new Map<string, number>();
          const byCell = new Map<string, number>();
          for (let i = 0; i < heights.length; i++) {
            if (!isRealGouge(i)) continue;
            byF.set(setupF[i].toFixed(2), (byF.get(setupF[i].toFixed(2)) ?? 0) + 1);
            byH.set(heights[i].toFixed(2), (byH.get(heights[i].toFixed(2)) ?? 0) + 1);
            const gx = i % grid.nx, gy = Math.floor(i / grid.nx);
            const cx = Math.floor((grid.x0 + (gx + 0.5) * grid.pitchMm) / 10) * 10;
            const cy = Math.floor((grid.y0 + (gy + 0.5) * grid.pitchMm) / 10) * 10;
            const key = `${cx},${cy}`;
            byCell.set(key, (byCell.get(key) ?? 0) + 1);
          }
          console.error(`[debug] gouge by F (${frame.key}): ${[...byF.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(" ")}`);
          const topH = [...byH.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
          console.error(`[debug] gouge by h (top 8, ${frame.key}): ${topH.map(([k, v]) => `${k}:${v}`).join(" ")}`);
          console.error(`[debug] gouge by 10mm cell (${frame.key}): ${[...byCell.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(" ")}`);
          // When the count is small, list every column: a residual
          // handful is usually a boundary artefact, and the list is
          // what diagnoses it.
          if (frameGouge > 0 && frameGouge <= 50) {
            const all: string[] = [];
            for (let i = 0; i < heights.length; i++) {
              if (!isRealGouge(i)) continue;
              const gx = i % grid.nx, gy = Math.floor(i / grid.nx);
              all.push(`${setupTag}(${(grid.x0 + (gx + 0.5) * grid.pitchMm).toFixed(2)},${(grid.y0 + (gy + 0.5) * grid.pitchMm).toFixed(2)}) h=${heights[i].toFixed(2)} F=${setupF[i].toFixed(2)}`);
            }
            console.error(`[debug] gouge all (${frameGouge}, ${frame.key}): ${all.join(" ")}`);
          }
        }
      }
      if (process.env.SIM_VERIFY_DEBUG) {
        console.error(`[debug] gouge samples: ${gougeSample.join(" ")}`);
        console.error(`[debug] boundary columns (within ${boundaryTol.toFixed(4)} mm of a loop wall, excused): ${boundaryColumns}`);
      }
    }
    // Restore the merged heights the frame loop rebound;
    // downstream sections read the merged grid.
    if (mergedHeights) grid.heights.set(mergedHeights);

    const plan = job.tool_plan as { chosen?: unknown; plans?: { id?: unknown; total_seconds?: number }[] } | undefined;
    const planTotal = (plan?.plans ?? []).find((p) => p.id === plan?.chosen)?.total_seconds;
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    const failedLayers = results.filter((r) => r.failed > 0);
    const ok = failedLayers.length === 0 && gougeColumns === 0;
    // V3.5: on PASS only, write the delta log (sim/delta.bin) into
    // the job dir and carry its checkpoint index in the sim section.
    // A failing verification writes nothing — no log, no section —
    // so a present log always belongs to a verified sim. The write
    // is sync and its failure is an internal error (exit 2): the
    // section references the file, so a missing file would be a lie.
    let checkpoints: ReturnType<typeof checkpointIndex> | null = null;
    if (ok) {
      checkpoints = { ...checkpointIndex(seekData), slices: seekStats.slices, snapshots: snapshotIndex };
      try {
        mkdirSync(join(jobDir, "sim"), { recursive: true });
        // The log + snapshots streamed to the temp dir during
        // the build; rename them into sim/ so a later
        // `sim --seek` loads the nearest snapshot instead of
        // applying the whole log. Same sync rule as the old
        // write (a failure is an internal error — the index
        // lists the files, so a missing file would be a lie).
        renameSync(tmpDeltaPath, join(jobDir, DELTA_FILE));
        for (const snap of snapshotIndex) {
          renameSync(join(tmpSnapDir, snap.file), join(jobDir, "sim", snap.file));
        }
        snapshotsMoved = true;
        rmSync(tmpSnapDir, { recursive: true, force: true });
      } catch (e) {
        const err = e as Error;
        throw new Error(`failed to write the delta log (${DELTA_FILE}): ${err?.message ?? String(e)}`);
      }
    }
    // Side-B sim+verify (v428sidebsimverify, F2d): check A
    // probes run per setup in each setup's frame; check B
    // now runs across the flip — the stock is simulated
    // side A -> mirrored frame -> side B on the interval
    // grid and validated against the STEP-derived solid
    // both sides (side_b_sim.ts). It runs even when check
    // A failed, so a side-B gouge/leftover/misregistration
    // is named with its location instead of hiding behind
    // a generic sim_mismatch; the validation section still
    // publishes only on a check-A pass (below). F is
    // released first: validation's overlay + classify
    // arrays are the envelope's second peak.
    const twoSided = ((job.toolpaths as { operations?: { side?: unknown }[] })?.operations ?? [])
      .some((o) => o.side === "B");
    F = null as unknown as typeof F;
    gcHint();
    const sideB = jobNeedsSideBVerify(job as Record<string, any>)
      ? verifySideBSim({
          jobDir,
          job: simJob as Record<string, any>,
          loaded,
          prep,
          gridDims: { nx: simGrid.nx, ny: simGrid.ny, pitchMm: simGrid.pitchMm },
          tol,
          signal,
        })
      : null;
    const sideBSection = sideB
      ? {
          verdict: sideB.verdict,
          reason: sideB.reason,
          failures: sideB.failures,
          residual: sideB.residual,
          // Per-sheet cross-flip verdicts (multi-sheet
          // two-sided only; single-sheet byte-identical).
          ...(sideB.sheets ? { sheets: sideB.sheets } : {}),
        }
      : null;
    const simSection = {
      // Slice 7 (§7.4): the section carries the `backend`
      // actually used and the per-chunk tier summary (`tiers`).
      // This path is the CPU oracle's (its provenance is "cpu" —
      // honest, not a GPU label); the GPU path records its
      // backend through verifySim. `checkpoints` stays null on
      // failure (nothing was written), overriding the helper's
      // index — the section must not reference a log that does
      // not exist.
      // B17 verified-gate: the section also carries the
      // fingerprint of the toolpaths this sim verified, so a
      // later gcode verification can prove the sim is for the
      // CURRENT toolpaths. The fingerprint is stamped on a fully
      // passing sim only (Check A AND Check B): cmdSim strips
      // it before publishing when the Check B verdict is "fail",
      // and simGate refuses on a failing validation section even
      // when a fingerprint is present. A Check A failure never
      // reaches the publish (throwIfNotOk above), so its section
      // is never written.
      ...buildSimSection(prep, seekData, "cpu", toolpathsSha256(job.toolpaths)),
      checkpoints,
      ...(sideBSection ? { side_b_sim: sideBSection } : {}),
    };
    // Check B (F10): the stock validation runs on the same
    // replayed interval grid, only when check A passed — a
    // failed job is never diagnosed by B. It reuses the sim
    // grid, no re-sim. A two-sided job's check B is the
    // cross-flip validation above, on its own interval
    // grid simmed across the flip. A multi-sheet one-sided
    // job validates per sheet (v428sheetsimsep): each
    // sheet's interval grid (that sheet's moves only),
    // layers, parts, and entries — the merged overlay
    // superimposed sheets at the same XY and masked one
    // sheet's extra/oopsie behind another sheet's cut.
    // Sections merge parts in sheet order, verdict ladder
    // fail > expected_extra > pass. A sheet with no ops
    // validates its uncut stock (never vanishes from the
    // section). A multi-sheet two-sided job's cross-flip
    // check B likewise runs per sheet inside side_b_sim
    // (v428sheetsidebsim) — check A verdicts per (setup,
    // sheet) frame above, check B per sheet across the
    // flip, per-sheet side-B verdicts in the envelope.
    const validatePerSheet = () => {
      const sections = sheetIndexes.map((sheet) => {
        const partsOnSheet = new Set(
          [...sheetOfPart].filter(([, s]) => s === sheet).map(([n]) => n));
        const layersOnSheet = loaded.layers.filter(
          (l) => l.part !== null && partsOnSheet.has(l.part));
        const layerNames = new Set(layersOnSheet.map((l) => l.layer));
        const rawOps = ((job.toolpaths as { operations?: unknown[] } | undefined)
          ?.operations ?? []).filter((o) => {
            const layer = (o as { layer?: unknown }).layer;
            return typeof layer === "string" && layerNames.has(layer);
          });
        const opRemap = new Map<number, number>();
        const operations = flat.operations.filter((op) => {
          if (opFrame(op.index).sheet !== sheet) return false;
          opRemap.set(op.index, opRemap.size);
          return true;
        });
        const moves = flat.moves
          .filter((m) => opRemap.has(m.opIndex))
          .map((m, i) => ({ ...m, index: i, opIndex: opRemap.get(m.opIndex)! }));
        const sheetGrid = createSimGrid(
          prep.stock, seekData.pitchMm, seekData.nx, seekData.ny);
        simulateRangeIntervals(sheetGrid, {
          moves, operations,
          totalSeconds: flat.totalSeconds,
          clearanceZ: flat.clearanceZ,
          timeAtMoveStart: flat.timeAtMoveStart,
        }, tools, 0, moves.length, null, signal);
        const sheetJob: Record<string, unknown> = {
          ...job,
          parts: ((job.parts as { name?: unknown }[] | null | undefined) ?? [])
            .filter((p) => typeof p.name === "string" && partsOnSheet.has(p.name)),
          layout: ((job.layout ?? []) as { name?: unknown }[])
            .filter((l) => typeof l.name === "string" && partsOnSheet.has(l.name)),
          sheets: rawSheets.filter(
            (s) => (s as { index?: unknown }).index === sheet),
          toolpaths: {
            ...(job.toolpaths as Record<string, unknown>),
            operations: rawOps,
          },
        };
        return validateStockWithEntries(
          jobDir, prep, sheetGrid,
          { ...loaded, job: sheetJob, layers: layersOnSheet },
          validationEntriesFromOps(rawOps));
      });
      const verdict = sections.some((s) => s.verdict === "fail")
        ? "fail" as const
        : sections.some((s) => s.verdict === "expected_extra")
          ? "expected_extra" as const
          : "pass" as const;
      return {
        ok: verdict !== "fail",
        verdict,
        tolerance_mm: sections[0]!.tolerance_mm,
        parts: sections.flatMap((s) => s.parts),
      };
    };
    const validation = !ok
      ? null
      : sideB
        ? sideB.validation
        : multiSheet
          ? validatePerSheet()
          : validateStockJob(jobDir, prep, simGrid, loaded);
    // Clamp collision (v428clampcollision, COa): the tool
    // cylinder against the placed clamp boxes from workholding.
    // Stock verification alone passes a clamp sitting in the
    // toolpath — guides clear clamp rects against cut loops,
    // not the flown path — so a collision is a named verify
    // failure beside check A/B: `ok` still means the stock
    // matches, `verified` is the whole verdict (check A AND
    // check B AND no clamp collision), and cmdSim strips the
    // fingerprint + throws `clamp_collision` on a fail, exactly
    // as a check B fail. No placed clamps: no section and no
    // `verified` key — the envelope is byte-identical to before.
    const boxes = clampBoxes(job as Record<string, unknown>);
    // Multi-sheet layer -> sheet (layout part assignment), so
    // per-sheet coordinates never pair a clamp with another
    // sheet's moves.
    const sheetByPart = new Map<string, number>();
    for (const entry of (job.layout ?? []) as { name?: unknown; sheet?: unknown }[]) {
      if (typeof entry.name === "string" && typeof entry.sheet === "number") {
        sheetByPart.set(entry.name, entry.sheet);
      }
    }
    const sheetByLayer = new Map<string, number>();
    for (const l of loaded.layers) {
      const sheet = l.part !== null ? sheetByPart.get(l.part) : undefined;
      if (sheet !== undefined) sheetByLayer.set(l.layer, sheet);
    }
    const sideByLayer = new Map<string, string>();
    for (const l of loaded.layers) {
      if (l.side) sideByLayer.set(l.layer, l.side);
    }
    const flipReg = (job.flip_registration ?? null) as FlipRegistration | null;
    const mirroredBoxes = (layer: string) => {
      if (sideByLayer.get(layer) !== "B" || !flipReg) return null;
      const sheetIdx = sheetByLayer.get(layer) ?? 0;
      const sheet = flipReg.sheets.find(
        (sh) => sh.sheet === sheetIdx && sh.status === "ready",
      );
      if (!sheet) return null;
      // The operator re-clamps at the mirrored positions
      // after the flip (guides instruction), so side-B
      // moves check against mirrored clamp boxes.
      return boxes.map((box) => {
        const [mx, my] = mirrorPoint(sheet, box.xMm, box.yMm);
        return {
          ...box,
          xMm: mx,
          yMm: my,
        };
      });
    };
    const clampSummary = boxes.length > 0
      ? checkClampCollisions(
          flat, boxes,
          (toolId) => tools.get(toolId)?.diameterMm ?? null,
          (layer) => sheetByLayer.get(layer) ?? null,
          twoSided ? mirroredBoxes : undefined,
        )
      : null;
    const clampSection = clampSummary === null ? null : {
      verdict: clampSummary.verdict,
      clamps_checked: clampSummary.clampsChecked,
      moves_checked: clampSummary.movesChecked,
      collision_count: clampSummary.collisionCount,
      min_clearance_mm: clampSummary.minClearanceMm === null
        ? null : r3(clampSummary.minClearanceMm),
      collisions: clampSummary.collisions.map((c) => ({
        clamp_id: c.clampId,
        clamp_index: c.clampIndex,
        clamp_x_mm: c.clampXMm,
        clamp_y_mm: c.clampYMm,
        clamp_sheet: c.clampSheet,
        move_index: c.moveIndex,
        type: c.type,
        operation: c.operation,
        layer: c.layer,
        tool_id: c.toolId,
        tool_dia_mm: c.toolDiaMm,
        clearance_mm: r3(c.clearanceMm),
      })),
    };
    const clampFail = clampSummary !== null && clampSummary.verdict === "fail";
    const firstCollision = clampSummary?.collisions[0];
    const clampMessage = clampFail && firstCollision
      ? `clamp_collision: tool cylinder overlaps clamp ${firstCollision.clampId} ` +
        `(clamp ${firstCollision.clampIndex + 1} at ${firstCollision.clampXMm}, ${firstCollision.clampYMm}) ` +
        `at move ${firstCollision.moveIndex} (${firstCollision.type}, ${firstCollision.operation} ` +
        `${firstCollision.layer}, ${firstCollision.toolId}, clearance ${r3(firstCollision.clearanceMm)} mm); ` +
        `${clampSummary.collisionCount} colliding move/clamp overlap(s) — move the clamp or re-run guides`
      : null;
    // Holder collision (v428holdercollision, COb): the
    // holder/shank cylinder (dims stamped on the chosen
    // plan's tools at plan time — crib/config/labelled
    // default) against the same clamp boxes and the stock
    // top. A holder strike is a named verify failure beside
    // clamp_collision: `verified` requires no holder
    // collision and cmdSim strips the fingerprint + throws
    // `holder_collision`. No holder data on any plan tool
    // (pre-slice stored job): no section, byte-identical
    // envelope. Holder data but no placed clamps and no
    // stock collision: also no section (the clean no-clamp
    // envelope is unchanged); a stock-top strike still
    // names itself. Multi-sheet jobs skip the stock rect
    // (coordinates are per-sheet; the clamp check pairs by
    // sheet) — stated residual.
    const holderByTool = new Map<string, { dia_mm: number; length_mm: number }>();
    {
      const tpHolder = job.tool_plan as
        | { chosen?: unknown; plans?: { id?: unknown; tools?: { id?: unknown; holder?: { dia_mm?: unknown; length_mm?: unknown } }[] }[] }
        | undefined;
      const plans = tpHolder?.plans ?? [];
      const chosenPlan = plans.find((p) => p.id === tpHolder?.chosen)
        ?? plans[Math.max(0, Math.min(plans.length - 1,
          (typeof tpHolder?.chosen === "string" ? tpHolder.chosen.charCodeAt(0) : 65) - 65))];
      for (const t of chosenPlan?.tools ?? []) {
        if (typeof t.id === "string"
          && typeof t.holder?.dia_mm === "number" && t.holder.dia_mm > 0
          && typeof t.holder?.length_mm === "number" && t.holder.length_mm > 0) {
          holderByTool.set(t.id, {
            dia_mm: t.holder.dia_mm, length_mm: t.holder.length_mm,
          });
        }
      }
    }
    const holderSummary = holderByTool.size > 0
      ? checkHolderCollisions(
          flat, boxes,
          (toolId) => holderByTool.get(toolId) ?? null,
          {
            stock: sheetByLayer.size > 0 ? null : {
              x0Mm: prep.stock.x_min,
              y0Mm: prep.stock.y_min,
              x1Mm: prep.stock.x_min + prep.stock.x_mm,
              y1Mm: prep.stock.y_min + prep.stock.y_mm,
              topMm: prep.stock.top_mm,
            },
            opSheet: (layer) => sheetByLayer.get(layer) ?? null,
            boxesForLayer: twoSided ? mirroredBoxes : undefined,
          },
        )
      : null;
    const holderSection = holderSummary === null
      || (boxes.length === 0 && holderSummary.verdict === "pass")
      ? null
      : {
          verdict: holderSummary.verdict,
          clamps_checked: holderSummary.clampsChecked,
          moves_checked: holderSummary.movesChecked,
          tools_checked: holderSummary.toolsChecked,
          tools_without_holder: holderSummary.toolsWithoutHolder,
          collision_count: holderSummary.collisionCount,
          clamp_collision_count: holderSummary.clampCollisionCount,
          stock_collision_count: holderSummary.stockCollisionCount,
          min_clearance_mm: holderSummary.minClearanceMm === null
            ? null : r3(holderSummary.minClearanceMm),
          min_clamp_clearance_mm: holderSummary.minClampClearanceMm === null
            ? null : r3(holderSummary.minClampClearanceMm),
          min_stock_clearance_mm: holderSummary.minStockClearanceMm === null
            ? null : r3(holderSummary.minStockClearanceMm),
          collisions: holderSummary.collisions.map((c) => ({
            target: c.target,
            clamp_id: c.clampId,
            clamp_index: c.clampIndex,
            clamp_x_mm: c.clampXMm,
            clamp_y_mm: c.clampYMm,
            clamp_sheet: c.clampSheet,
            move_index: c.moveIndex,
            type: c.type,
            operation: c.operation,
            layer: c.layer,
            tool_id: c.toolId,
            holder_dia_mm: c.holderDiaMm,
            holder_length_mm: c.holderLengthMm,
            clearance_mm: r3(c.clearanceMm),
          })),
        };
    const holderFail = holderSummary !== null && holderSummary.verdict === "fail";
    const firstHolderCollision = holderSummary?.collisions.find((c) => c.target === "clamp")
      ?? holderSummary?.collisions[0];
    const holderMessage = holderFail && firstHolderCollision
      ? `holder_collision: holder cylinder (dia ${firstHolderCollision.holderDiaMm} mm, ` +
        `stickout ${firstHolderCollision.holderLengthMm} mm, ${firstHolderCollision.toolId}) overlaps ` +
        (firstHolderCollision.target === "clamp"
          ? `clamp ${firstHolderCollision.clampId} (clamp ${(firstHolderCollision.clampIndex ?? 0) + 1} ` +
            `at ${firstHolderCollision.clampXMm}, ${firstHolderCollision.clampYMm})`
          : "the stock top") +
        ` at move ${firstHolderCollision.moveIndex} (${firstHolderCollision.type}, ` +
        `${firstHolderCollision.operation} ${firstHolderCollision.layer}, ` +
        `clearance ${r3(firstHolderCollision.clearanceMm)} mm); ` +
        `${holderSummary.collisionCount} colliding move overlap(s) ` +
        `(${holderSummary.clampCollisionCount} clamp, ${holderSummary.stockCollisionCount} stock top) — ` +
        `move the clamp, record a longer stickout, or re-run guides`
      : null;
    cleanupTmpSnapshots();
    // Side-B verdict (F2d): verified:true only when BOTH
    // sides verify — a side-B failure is a named error
    // beside clamp_collision (`ok` still means check A
    // stock matches; cmdSim strips the fingerprint and
    // throws the named code via the validation section).
    // A check-A failure with a side-B failure names the
    // side-B code first (it carries the location).
    const sideBFail = sideB !== null && sideB.verdict === "fail";
    const sideBFirst = sideBFail ? sideB.failures[0] : undefined;
    return {
      ok,
      ...(clampSection === null && holderSection === null && sideB === null ? {} : {
        verified:
          ok && validation?.verdict !== "fail" && !clampFail && !holderFail && !sideBFail,
        ...(clampSection === null ? {} : { clamp_collision: clampSection }),
        ...(holderSection === null ? {} : { holder_collision: holderSection }),
      }),
      error: !ok
        ? (sideBFirst?.code ?? "sim_mismatch")
        : clampFail
          ? "clamp_collision"
          : holderFail
            ? "holder_collision"
            : sideBFirst
              ? sideBFirst.code
              : null,
      message: [
        ok
          ? `simmed stock matches the intended geometry (${totalProbes} probes, 0 failed; ${gougeColumns} gouge columns; ${boundaryColumns} boundary columns within ${r3(boundaryTol)} mm of a wall, excused)`
          : [
              ...failedLayers.map((r) => `${r.layer}: ${r.failed}/${r.probes} probes above floor (worst ${r3(r.worst_mm)} mm)`),
              ...(multiSheet
                ? [...sheetStats.values()]
                    .filter((s) => s.gougeColumns > 0)
                    .map((s) => `sheet ${s.sheet + 1}: ${s.gougeColumns} columns below intended floor (worst ${r3(s.worstGougeMm)} mm)`)
                : gougeColumns ? [`global: ${gougeColumns} columns below intended floor (worst ${r3(worstGouge)} mm)`] : []),
            ].join("; "),
        ...(sideB ? [sideB.reason] : []),
        ...(clampMessage ? [clampMessage] : []),
        ...(holderMessage ? [holderMessage] : []),
      ].join("; "),
      job_id: loaded.job_id,
      sim: simSection,
      // F10 (check B): the stock-validation section, beside
      // `sim` — null when check A failed (never diagnosed).
      validation,
      tolerance_mm: r3(tol),
      timing: {
        sim_ms: r3(simMs),
        ratio_vs_plan: typeof planTotal === "number" && simMs > 0 ? r3(planTotal / (simMs / 1000)) : null,
        ratio_vs_moves: simMs > 0 ? r3(flat.totalSeconds / (simMs / 1000)) : null,
        moves: simStats.movesSimulated,
        lowered_writes: simStats.loweredWrites,
      },
      // V3.5: the delta log + checkpoint index built by this run
      // (null on a failed verification — nothing was written).
      // The v2 log's units are slices (Slice 6); the field is
      // named `slices`, not `chunks`.
      seek: ok ? {
        file: DELTA_FILE,
        slices: seekStats.slices,
        entries: seekStats.entries,
        checkpoints: seekStats.checkpoints,
        bytes: seekStats.bytes,
        build_ms: r3(seekStats.buildMs),
      } : null,
      layers: results.map((r) => ({
        layer: r.layer,
        operation: r.operation,
        floor_mm: r.floor_mm,
        probes: r.probes,
        failed: r.failed,
        worst_mm: r3(r.worst_mm),
        note: r.note,
      })),
      global: {
        columns: grid.heights.length,
        gouge_columns: gougeColumns,
        boundary_columns: boundaryColumns,
        boundary_tol_mm: r3(boundaryTol),
        worst_gouge_mm: r3(worstGouge),
      },
      counts: { probes: totalProbes, failed_probes: totalFailed },
      // Per-sheet check-A verdicts (v428sheetsimsep):
      // multi-sheet jobs only — a single-sheet envelope is
      // byte-identical to before. Verdict aggregates the
      // sheet's frames (both setups when two-sided).
      ...(multiSheet
        ? {
            sheet_sim: [...sheetStats.values()].map((s) => ({
              sheet: s.sheet,
              verdict: s.gougeColumns === 0 && s.failedProbes === 0
                ? "pass" : "fail",
              gouge_columns: s.gougeColumns,
              boundary_columns: s.boundaryColumns,
              worst_gouge_mm: r3(s.worstGougeMm),
              probes: s.probes,
              failed_probes: s.failedProbes,
            })),
          }
        : {}),
      ...(inlayMaleLayers.length
        ? {
            inlay_pair_sim: {
              declared_male_layers: inlayMaleLayers,
              excluded_operations: inlayExcludedOps,
              note: "male plug ops are declared separate plug stock — excluded from the female stock sim, never counted as gouge",
            },
          }
        : {}),
    };
  } catch (e) {
    cleanupTmpSnapshots();
    if (e instanceof NamedError) {
      return { ok: false, error: e.code, message: e.message };
    }
    if (e instanceof CamwiseError) {
      return { ok: false, error: e.errorName, message: e.message };
    }
    const err = e as Error;
    return { ok: false, error: "internal_error", message: `${err?.name ?? "Error"}: ${err?.message ?? String(e)}` };
  }
}

export function main(): void {
  const argv = process.argv.slice(2);
  const jobDirArg = argv.find((a: string) => !a.startsWith("-"));
  if (!jobDirArg) {
    console.log(JSON.stringify({ ok: false, error: "usage_error", message: "usage: bun ts/sim_verify.ts <job-dir>" }));
    process.exit(1);
  }
  const body = simVerifyEnvelope(jobDirArg);
  console.log(JSON.stringify(body));
  process.exit(body.ok === true && body.error == null ? 0 : body.error === "internal_error" ? 2 : 1);
}

if (import.meta.main) main();
