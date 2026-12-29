#!/usr/bin/env bun
// execution/toolpaths.ts — re-homed from ts/toolpaths.ts in V4.10, no logic change.
// This copy carries the B16 bottom-alignment rule + per-part facing (stockTopMm is the BOARD top). The generator provenance string "ts/toolpaths.ts" is intentionally unchanged (byte-identical job output).
// V3.1 TypeScript toolpath generator (Bun-runnable).
//
// Reads ONLY job-dir files: job.json (layers, chosen plan, cut_order,
// tabs, config snapshot) and the job's root DXF (layer outlines).
// It NEVER touches Python internals, the classifier, the planner, or
// the layout code. It prints exactly one JSON object on stdout
// (progress on stderr) and does NOT write job.json: the Python CLI
// (`camwise toolpaths`) merges the printed `toolpaths` section into
// job.json and bumps job_version to 3.
//
//   bun ts/toolpaths.ts <job-dir> [--json]
//   -> {"ok": true, "toolpaths": {...}, "stats": {...}}   (exit 0)
//   -> {"ok": false, "error": "<named>", "message": "..."} (exit 1/2)
//
// The section also carries the motion time (V3.14): `motion_time_s`
// plus `motion_by_tool` / `motion_by_operation` breakdowns, computed
// from the same duration model the 3D view uses
// (ts/view3d/model.ts flattenToolpaths). Motion is derived data —
// a deterministic function of the moves — so the rerun identity
// comparison ignores those three fields (see mldxf.py) and a
// pre-V3.14 v3 job gains them on its next toolpaths run.
//
// Move model (V3_SCOPE.md §3.4): moves are rapid/feed with XYZ (job
// coords, mm, Z=0 at the bottom of stock); arcs are FIRST-CLASS
// (centre offset i,j + direction cw), never polylines. A rapid is
// at or above the clearance plane — except a bore rapid-down,
// which is a straight vertical rapid from the clearance plane down
// the cleared column to one approach above a pocket floor (the
// driver guarantees the depended-on pocket was already emitted, so
// the column is cleared air). An arc whose end Z differs
// from its start Z is a helical arc (G2/G3 with Z) — that is how
// ramps and bore entries are expressed; a planar arc has equal Zs.
// Z-only feed moves use the entry's plunge_mm_s; XY feed moves and
// arcs use feed_mm_s; the post-processor (V3.2+) owns that mapping.
//
// Z model: Z=0 at the bottom of stock. Parts are BOTTOM-ALIGNED
// (B16 — the B1 top-alignment was a regression): a part's top in
// job coords is its own z_top and its bottom is 0 (the stock
// bottom), so a part's top is NOT the stock top. The stock top
// (stockTop — the given material's thickness, else the tallest
// CUT part's z_top; the suggested material never sets it — B7,
// lib/execution/stock_top.ts) is the top of the
// BOARD, and stock thicker than a part is faced off by a FACING
// operation (a pocket over the part's outer outline, from the
// stock top down to the part top) before any other cut of that
// part. Layer start_depth/cut_depth are depths below the part
// top, so cut-bottom Z = part top (z_top) - start_depth -
// cut_depth (= floor_z for pockets when present, an absolute Z
// in the part frame). A facing layer's cut-bottom Z is the part
// top and its cut top is the stock top. clearance_z = stockTop +
// 5.0 mm (no clearance plane exists in the config — only
// pin_clearance_mm — so the generator defines and records this
// value).
//
// Cut order: the plan's layers list IS machining order — the
// planner's order_entries is a dependency-aware topological sort
// (dependencies first, then tool-grouped, profiles always last),
// so a START pocket follows the pocket above it (its top is that
// pocket's floor, already cleared) and a bore follows the pocket
// it opens on. Entries are emitted in plan order; the generator
// must NOT re-sort by operation, because that breaks bore
// dependencies (a bore whose pocket has not run yet would helix
// down through solid stock — V3.14 follow-up, item 1).
//
// Traversal convention (climb milling, CW spindle viewed from
// above): outer profiles CW (G2), pockets / bores / through-cut
// slots CCW (G3), island contours CW (the island is an external
// feature to the tool going around it). All contours are emitted
// CCW by offsetLoop; outer profiles and island contours are
// reversed before emission. The sim (V3.2+) verifies the cut, not
// the convention. Per-loop cut direction (V4.21c) flips individual
// loops to conventional when their critical edges run with the
// recorded grain — the convention above is the layer default; see
// decideLoopCutDirection.
//
// Tabs: count/length/thickness come from the plan entry (the planner
// already resolved the config toolplan.tabs). Tabs apply on the
// bottom profile pass, and the allowance finish pass respects the
// same spans (v426finishtabs). Per loop, tabs are placed evenly by arc
// length, centred at (i+0.5)/N of the loop, each length_mm long;
// the per-loop counts sum to the layer's count (remainder to the
// longest loop; a loop too short to hold a tab with a gap gets none).
// Recorded in the entry's tabs field with arc-length positions, so
// the count/length can be checked against manifest.txt `# tabs:`.
//
// A loop the tool cannot fit (no offset ring at tool radius — e.g.
// the Kookabus groove pockets vs the 0.50 mm endmill) produces NO
// moves for that loop and is recorded in the entry's `skipped` list
// and the section's `skipped` list with reason `tool_too_large`.
// It is a recorded skip, never a silent omission and never a job
// failure: the rest of the job still cuts.
import { readFileSync, readdirSync } from "node:fs";
import { join, basename } from "node:path";
import {
  decodeDxfBytes, parseDxf, entitiesToSegs, parseLwpl, appendLwplSegs, assemble,
  offsetLoop,
  offsetLoopAll, vcarveStripContours, vcarveFallbackContours, vcarveContourTraversal, loopPoints, segPoints, areaOf, pointInLoop, pointInLoopExact, loopInsideLoop, distToLoop, distToLoopExact, distToSeg, distToSegFull, dist,
  TAU, norm, segStart, segEnd, segReverse, nestingDepth,
  stepOvercutOffsets, stepDeeperRegions,
  capLeadIn, segKeepOutDist, segRectDist, segSegDist, fillNarrowSlots, segOutlineSegDist,
  validatePartialSpan, partialAxisPoints, partialSpanDistanceMm, partialSpanContourError,
  validatePartialRoundoverSpan, partialRoundoverContourError,
  validateDogboneCensus, validateDogboneRelief, dogboneCornerOnLoops, dogboneNeighbourHit,
  validateEngravingRecord, engravingFlownPaths, engravingStrokeSamplePoints,
  engravingStrokeText,
  partialRoundoverSpanDistanceMm, partialRoundoverAxisPoints,
  partialRoundoverWedgeStockMm,
} from "../geometry/index.ts";
import { finishRasterToolpaths, finishBoundarySummary, finishConstantScallopSummary, validateFinishBoundary, validateFinishConstantScallop, nurbsSurfacePointOriented, nurbsSurfaceHeightAt } from "../geometry/index.ts";
import type { Pt, Seg, Loop, FinishSurface, StepDeeperRegion, LeadInKeepOut, PartialChamferGeom, PartialChamferSpan, PartialRoundoverSpan } from "../geometry/index.ts";

// F13 step-boundary overcut: the geometry core lives in
// lib/geometry/step_overcut.ts (shared with the planner's manifest
// mirror); re-exported here because the generator is its primary
// consumer and the tests pin it at this seam.
export { stepOvercutOffsets };
export type { StepDeeperRegion };
/** One fired F13 step overcut, per pocket layer and pass. */
export type StepOvercutReport = { layer: string; pass: string; into: string[]; maxMm: number };
import { CamwiseError, chipThinningFeedFactor, DEFAULT_ADAPTIVE_FEED_UP_MAX, throwIfCancelled, makeVBit, profileForPlanTool, toolMagnitudeProblem, bottomFeatureAlreadyCutLayer, bottomOutlineLoops, bottomPocketFlown, isThroughBottomFeature, mirrorBottomOutline, mirrorFootprint, mirrorPoint, pointInBottomOutline, sideBFeatureCollision, validateBottomPocketOutline, REST_CORNER_ENTRY_EXT_MM, roundoverPassCount, pocketFloorPassCount, roundoverRadiusBitPlacement, roundoverGrooveReachMm, roundoverTipDepthMm, validateThreadMillingRecord, threadOpeningOffsetMm, validateKeyholeSlotRecord, keyholeCentrelineDistanceMm, keyholeOpeningOffsetMm, validateTslotGrooveRecord, tslotCentrelineDistanceMm, tslotOpeningOffsetMm, validateDovetailGrooveRecord, dovetailCentrelineDistanceMm, dovetailOpeningOffsetMm, validateFlutingGrooveRecord, flutingCentrelineDistanceMm, validateDadoGrooveRecord, dadoFrame, dadoPassOffsetsMm, dadoStepdownLevels, dadoRectDistanceMm, dadoVoidContainsMm, DADO_ENTRY_EXT_MM, validateMortiseEdgeRecord, mortiseFrame, mortisePassOffsetsMm, mortiseStepdownLevels, mortiseRectDistanceMm, mortiseVoidContainsMm, validateTenonEdgeRecord, tenonFrame, tenonPassOffsetsMm, tenonStepdownLevels, tenonRectDistanceMm, tenonVoidContainsMm, tenonCornerCentresMm, validateBiscuitSlotRecord, biscuitFrame, biscuitPassOffsetsMm, biscuitStepdownLevels, biscuitRectDistanceMm, biscuitVoidContainsMm, validatePocketScrewRecord, pocketScrewFrame, pocketScrewPassOffsetsMm, pocketScrewStepdownLevels, pocketScrewRectDistanceMm, pocketScrewVoidContainsMm, validateHingeCupRecord, hingecupRingRadiiMm, hingecupStepdownLevels, hingecupDiscDistanceMm, hingecupVoidContainsMm, validateCamLockRecord, camlockRingRadiiMm, camlockStepdownLevels, camlockDiscDistanceMm, camlockVoidContainsMm, validateShelfPinRecord, shelfpinStepdownLevels, shelfpinDiscDistanceMm, shelfpinVoidContainsMm, validateVentSlotRecord, ventslotStepdownLevels, ventslotCapsuleDistanceMm, ventslotVoidContainsMm, ventslotEndCentresMm, validateOrringGrooveRecord, orringgrooveRingRadiiMm, orringgrooveStepdownLevels, orringgrooveAnnulusDistanceMm, orringgrooveVoidContainsMm, validateKerfBendRecord, kerfbendStepdownLevels, kerfbendCapsuleDistanceMm, kerfbendVoidContainsMm, kerfbendEndCentresMm, validatePencilTraceRecord, validatePeckDrillRecord, validateHelicalBoreRecord, validateTrochoidalSlotRecord, validateLeadInOutRecord, trochoidalslotLoops, validateRampEntryRecord, rampentryRingInsets, validatePlungeRoughingRecord, validateSpiralFinishRecord, validateFlatlandFinishRecord, flatlandfinishRowYsMm, penciltraceVoidContainsMm, penciltraceRectDistanceMm, penciltraceFrame, penciltraceTraceEndsMm, penciltracePassesMm, validateWaterlineRecord, waterlineVoidContainsMm, waterlineDiscDistanceMm, waterlineLevelsMm, validateFlowlineRecord, flowlineVoidContainsMm, flowlineRectDistanceMm, flowlineFrame, flowlinePassEndsMm, flowlinePassesMm, validateCommonLineRecord, commonlineFlownEndsMm, commonlineTabSpansMm, commonlineCentrelineDistanceMm, validateFoldVgrooveRecord, foldvgrooveApexDistanceMm, foldvgrooveStepdownLevels, validateOgeeEdgeRecord, ogeeBandProjectionMm, validateCoveEdgeRecord, coveBandProjectionMm, ogeeMiterPairingProblem, coveMiterPairingProblem, validateBeadEdgeRecord, beadBandProjectionMm, beadMiterPairingProblem, validateThumbnailEdgeRecord, thumbnailBandProjectionMm, thumbnailMiterPairingProblem, validateAstragalEdgeRecord, astragalBandProjectionMm, astragalMiterPairingProblem, validateOvoloEdgeRecord, ovoloBandProjectionMm, ovoloMiterPairingProblem, validateScotiaEdgeRecord, scotiaBandProjectionMm, scotiaMiterPairingProblem, validateCavettoEdgeRecord, cavettoBandProjectionMm, cavettoMiterPairingProblem, validateTonguegrooveEdgeRecord, tonguegrooveBandProjectionMm, tonguegrooveCornerPairingProblem, validateFingerjointEdgeRecord, fingerjointBandProjectionMm, validateHalflapEdgeRecord, halflapBandProjectionMm, halflapCornerPairingProblem, fingerjointCornerPairingProblem, validateBridleEdgeRecord, bridleBandProjectionMm, bridleCornerPairingProblem, validateRabbetEdgeRecord, rabbetBandProjectionMm, rabbetCornerPairingProblem, validateSpotDrillRecord, validateReamerFinishRecord, validateRigidTappingRecord, validateOnionSkinRecord } from "../model/index.ts";
import type { ToolProfile, GrainDirection, CutDirection, CommonLineRecord, LeadInOutRecord, BottomFeature, BottomOutline, FlipRegistration, FlipSheetPlan, OgeeEdgeRecord, CoveEdgeRecord, BeadEdgeRecord, ThumbnailEdgeRecord, AstragalEdgeRecord, OvoloEdgeRecord, ScotiaEdgeRecord, CavettoEdgeRecord, TonguegrooveEdgeRecord, FingerjointEdgeRecord, HalflapEdgeRecord, BridleEdgeRecord, RabbetEdgeRecord, OnionSkinRecord } from "../model/index.ts";
import { flattenToolpaths, summarizeMotion } from "./moves.ts";
import type { ToolpathsIn } from "./moves.ts";
import { stockTopMm } from "./stock_top.ts";

// ---------------------------------------------------------------- types
type Move =
  | { t: "rapid"; x: number; y: number; z: number }
  // Per-move feed (v428chipthinning): present only on
  // chip-thinning feed-up segments; absent = the operation's
  // feed_mm_s (byte-identical everywhere else).
  | { t: "feed"; x: number; y: number; z: number; feed_mm_s?: number }
  | { t: "arc"; x: number; y: number; z: number; i: number; j: number; cw: boolean; feed_mm_s?: number };

type ToolpathEntry = {
  operation: string;
  layer: string;
  tool_id: string;
  feed_mm_s: number;
  plunge_mm_s: number;
  spindle_rpm: number;
  pass: { kind: "rough" | "finish"; stepdown_index: number | null };
  z_mm: number | null; // the Z level this entry cuts at (null: spans levels)
  z_top_mm: number;
  z_bottom_mm: number;
  tabs: { count: number; length_mm: number; thickness_mm: number; positions: { loop: number; s_mm: number }[] } | null;
  moves: Move[];
  skipped: { loop: number; reason: string; detail: string }[];
  notes: string[];
  /** Per-loop cut directions (V4.21c), one record per source loop
   * that produced contours on this entry (profiles: the source loop
   * index; pockets: the pocket-outer index, the same numbering as
   * the entry's skipped records) — present only when grain is
   * recorded; absent otherwise, so a no-grain entry is
   * byte-identical to before. */
  cut_directions?: LoopCutDirection[];
  /** High-risk exit edges (V4.21e), one record per flagged source
   * loop that produced contours on this entry (profiles and
   * through-cuts only — pockets never separate a part, so they
   * have no breakthrough edge). Present only when grain is
   * recorded AND at least one loop flags; absent otherwise, so a
   * no-grain entry — and a grain entry with no risk — is
   * byte-identical to before. A warning, never a refusal: the
   * job still cuts. */
  tear_out_risks?: LoopTearOutRisk[];
  /** Setup (v428sidebtoolpaths): present only on a
   * two-sided job's operations. Absent one-sided. */
  side?: "A" | "B";
};

type NamedError = { code: string; message: string };
function fail(code: string, message: string): never {
  throw { code, message } as NamedError;
}
function isNamed(e: unknown): e is NamedError {
  return typeof e === "object" && e !== null && "code" in e && "message" in e;
}

// Round to 0.001 mm for deterministic output; normalise -0 to 0.
const r3 = (n: number) => {
  const v = Math.round(n * 1000) / 1000;
  return Object.is(v, -0) ? 0 : v;
};
// Motion seconds round to 0.1 s — the precision the plan's
// per-layer seconds carry (V3.14).
const r1 = (n: number) => Math.round(n * 10) / 10;
const r1map = (r: Record<string, number>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const k of Object.keys(r).sort()) out[k] = r1(r[k]);
  return out;
};
const mvRapid = (x: number, y: number, z: number): Move => ({ t: "rapid", x: r3(x), y: r3(y), z: r3(z) });
const mvFeed = (x: number, y: number, z: number, feedMmS?: number): Move =>
  feedMmS === undefined
    ? { t: "feed", x: r3(x), y: r3(y), z: r3(z) }
    : { t: "feed", x: r3(x), y: r3(y), z: r3(z), feed_mm_s: r3(feedMmS) };
const mvArc = (x: number, y: number, z: number, i: number, j: number, cw: boolean): Move =>
  ({ t: "arc", x: r3(x), y: r3(y), z: r3(z), i: r3(i), j: r3(j), cw });

// ---------------------------------------------------------------- contour helpers
function segLength(s: Seg): number {
  if (s.kind === "line") return dist(s.p1, s.p2);
  const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
  return s.r * span;
}
// Flown length (v426contourlengthsegsum): an offset contour can
// gap across a filled feature — at d >= r a semicircular bite's
// arc drops and the join arc ends short of the next segment's
// start (gap 6.180 mm at d = r = 5). contourMoves flies the gap
// anyway: a line segment is flown as the chord from the previous
// end to its p2, an arc segment as the arc moves.ts measures
// (centre = current + i,j, radius |i,j|, sweep to the end point
// around that shifted centre). The seg-sum therefore under-reads
// every arc-length consumer — tab spans/perim, helical Z
// interpolation, the slot-entry ramp, tabbed atom placement.
// flownSegs walks the contour once and returns, per segment, the
// effective segment actually flown (chord line / shifted-centre
// arc when gapped, the segment itself when continuous within
// 1e-9 mm, so continuous contours are byte-identical) and its
// flown length. The closing gap (last end to first start) is not
// flown by contourMoves and is not counted. XY emission in
// contourMoves stays on the original segments; only the
// arc-length accounting reads flown.
function flownSegs(segs: Seg[]): { seg: Seg; orig: Seg; len: number; gapped: boolean }[] {
  const out: { seg: Seg; orig: Seg; len: number; gapped: boolean }[] = [];
  let prev: Pt | null = null;
  for (const s of segs) {
    const start = segStart(s);
    if (prev === null || dist(prev, start) <= 1e-9) {
      out.push({ seg: s, orig: s, len: segLength(s), gapped: false });
    } else if (s.kind === "line") {
      out.push({ seg: { kind: "line", p1: prev, p2: s.p2 }, orig: s, len: dist(prev, s.p2), gapped: true });
    } else {
      // Shifted centre, exactly as moves.ts reconstructs it from
      // the emitted i,j: centre = current + (c - segStart).
      const c = { x: prev.x + s.c.x - start.x, y: prev.y + s.c.y - start.y };
      const end = segEnd(s);
      const a0 = Math.atan2(prev.y - c.y, prev.x - c.x);
      const a1 = Math.atan2(end.y - c.y, end.x - c.x);
      const sweep = dist(prev, end) < 1e-9 ? TAU : norm(s.ccw ? a1 - a0 : a0 - a1);
      if (sweep < 1e-12) {
        // End on the start ray around the shifted centre: moves.ts
        // reads zero arc length; keep the traversal reaching the
        // end point with a chord atom of that (zero-accounted) gap.
        out.push({ seg: { kind: "line", p1: prev, p2: end }, orig: s, len: 0, gapped: true });
      } else {
        out.push({
          seg: { kind: "arc", c, r: Math.abs(s.r), a0, a1: s.ccw ? a0 + sweep : a0 - sweep, ccw: s.ccw },
          orig: s, len: Math.abs(s.r) * sweep, gapped: true,
        });
      }
    }
    prev = segEnd(s);
  }
  return out;
}
function contourLength(segs: Seg[]): number {
  return flownSegs(segs).reduce((a, f) => a + f.len, 0);
}
function arcSpan(s: Extract<Seg, { kind: "arc" }>): number {
  return norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
}
function arcPoint(s: Extract<Seg, { kind: "arc" }>, a: number): Pt {
  return { x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) };
}
// Traverse a closed contour starting at its first segment's start.
// Z interpolates from z0 to z1 by arc length (z0 == z1: planar).
// The caller must already be at the contour start (at z0).
function contourMoves(segs: Seg[], z0: number, z1: number): Move[] {
  const flown = flownSegs(segs);
  const total = flown.reduce((a, f) => a + f.len, 0);
  const moves: Move[] = [];
  let done = 0;
  for (const { orig: s, len } of flown) {
    const zEnd = total > 0 ? z0 + ((z1 - z0) * (done + len)) / total : z1;
    if (s.kind === "line") {
      moves.push(mvFeed(s.p2.x, s.p2.y, zEnd));
    } else {
      const e = segEnd(s);
      moves.push(mvArc(e.x, e.y, zEnd, s.c.x - segStart(s).x, s.c.y - segStart(s).y, !s.ccw));
    }
    done += len;
  }
  return moves;
}
// First `lengthMm` of a closed contour as its own seg
// list (v428leadinout overlap): split the segment the
// length lands in; the caller flies it with
// contourMoves / tabbedContourMoves from the contour
// start, so the overlap is the contour's own geometry
// re-flown, never a chord guess.
function partialContour(segs: Seg[], lengthMm: number): Seg[] {
  const out: Seg[] = [];
  let done = 0;
  for (const s of segs) {
    const len = segLength(s);
    if (done + len <= lengthMm + 1e-9) {
      out.push(s);
      done += len;
      continue;
    }
    const rem = lengthMm - done;
    if (rem <= 1e-9) break;
    if (s.kind === "line") {
      const f = rem / len;
      out.push({ kind: "line", p1: s.p1, p2: {
        x: s.p1.x + (s.p2.x - s.p1.x) * f,
        y: s.p1.y + (s.p2.y - s.p1.y) * f,
      } });
    } else {
      const span = arcSpan(s);
      const a1 = s.ccw
        ? s.a0 + span * (rem / len)
        : s.a0 - span * (rem / len);
      out.push({ kind: "arc", c: s.c, r: s.r, a0: s.a0, a1, ccw: s.ccw });
    }
    break;
  }
  return out;
}
// Travel tangent at a segment's start / end.
function segTangentStart(s: Seg): Pt {
  if (s.kind === "line") {
    const L = dist(s.p1, s.p2) || 1;
    return { x: (s.p2.x - s.p1.x) / L, y: (s.p2.y - s.p1.y) / L };
  }
  const p = segStart(s);
  const rx = (p.x - s.c.x) / s.r, ry = (p.y - s.c.y) / s.r;
  return s.ccw ? { x: -ry, y: rx } : { x: ry, y: -rx };
}
function segTangentEnd(s: Seg): Pt {
  if (s.kind === "line") return segTangentStart(s);
  const p = segEnd(s);
  const rx = (p.x - s.c.x) / s.r, ry = (p.y - s.c.y) / s.r;
  return s.ccw ? { x: -ry, y: rx } : { x: ry, y: -rx };
}
// Current XY = the last emitted move's end point (used for the
// final retract; tracking it in a variable trips TS narrowing
// because the assignments happen inside forEach closures).
function lastXY(moves: Move[]): Pt | null {
  const m = moves[moves.length - 1];
  if (!m) return null;
  return { x: m.x, y: m.y };
}

// Reverse a closed contour's traversal (for CW outer profiles and
// island contours). Segment order reverses and each segment flips.
function reverseContour(segs: Seg[]): Seg[] {
  return [...segs].reverse().map(segReverse);
}

// Canonicalize a closed contour's traversal (v426profilecanon):
// offsetLoop preserves the outline's start vertex, so a profile /
// through-cut / island contour started wherever the CAD wire
// happened to start — entry point, inter-contour rapids and (via
// farthestPoint's first-in-traversal tie-break) the outer lead-in
// all rotated with the origin, and a split vertex on a straight
// edge shifted the sampled centroid behind the lead-in approach.
// Merge split collinear/co-arc pairs wrap-safely (exact geometry,
// zero-length segs dropped), then rotate to the lexicographically
// smallest segment start (tie-break segment end); a single
// full-circle arc starts at its east point, the classifier's
// profile anchor. Traversal becomes a function of the geometry
// alone; the outer profile's farthest-point rotation then reads a
// canonical traversal, so its tie pick is origin-invariant too.
// Drop zero-length line segs (a duplicated consecutive vertex)
// before offsetting: the offsetter turns a duplicated corner into
// a mitered join when the pair sits mid-list but a round arc when
// it wraps the list end, so the contour geometry itself depended
// on the origin. A zero-length seg carries no geometry.
function cleanLoop(loop: Loop): Loop {
  const segs = loop.segs.filter(
    (s) => s.kind !== "line" || dist(s.p1, s.p2) > 1e-12,
  );
  return segs.length && segs.length !== loop.segs.length
    ? { ...loop, segs }
    : loop;
}
function canonicalContour(segs: Seg[]): Seg[] {
  if (segs.length <= 1) {
    const s = segs[0];
    if (s && s.kind === "arc" && arcSpan(s) >= TAU - 1e-9) {
      return [{ ...s, a0: 0, a1: s.ccw ? TAU : -TAU }];
    }
    return segs;
  }
  const mergePair = (a: Seg, b: Seg): Seg | null => {
    if (dist(segEnd(a), segStart(b)) > 1e-9) return null;
    if (a.kind === "line" && b.kind === "line") {
      const ux = a.p2.x - a.p1.x, uy = a.p2.y - a.p1.y;
      const vx = b.p2.x - b.p1.x, vy = b.p2.y - b.p1.y;
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
      if (lu === 0) return b;
      if (lv === 0) return a;
      // Same direction, collinear: cross ~ 0 relative to lengths.
      if (Math.abs(ux * vy - uy * vx) > 1e-9 * lu * lv) return null;
      if (ux * vx + uy * vy <= 0) return null;
      return { kind: "line", p1: a.p1, p2: b.p2 };
    }
    if (a.kind === "arc" && b.kind === "arc" && a.ccw === b.ccw &&
        dist(a.c, b.c) <= 1e-9 && Math.abs(a.r - b.r) <= 1e-9) {
      // Contiguous angles (mod TAU): one arc a.a0 -> b.a1.
      const gap = norm(a.ccw ? b.a0 - a.a1 : a.a1 - b.a0);
      if (gap > 1e-9 && gap < TAU - 1e-9) return null;
      return { ...a, a1: a.a0 + (a.ccw ? 1 : -1) * (arcSpan(a) + arcSpan(b)) };
    }
    return null;
  };
  let ring = [...segs];
  // Linear merges, then the wrap pair, until stable (each merge
  // shrinks the ring, so this terminates).
  for (let merged = true; merged && ring.length > 1;) {
    merged = false;
    const out: Seg[] = [];
    for (const s of ring) {
      const m = out.length ? mergePair(out[out.length - 1]!, s) : null;
      if (m) { out[out.length - 1] = m; merged = true; }
      else out.push(s);
    }
    ring = out;
    if (ring.length > 1) {
      const m = mergePair(ring[ring.length - 1]!, ring[0]!);
      if (m) { ring = [m, ...ring.slice(1, -1)]; merged = true; }
    }
  }
  if (ring.length === 1) return canonicalContour(ring);
  let best = 0;
  for (let i = 1; i < ring.length; i++) {
    const a = segStart(ring[i]!), b = segStart(ring[best]!);
    const ea = segEnd(ring[i]!), eb = segEnd(ring[best]!);
    if (a.x < b.x - 1e-12 ||
        (Math.abs(a.x - b.x) <= 1e-12 && (a.y < b.y - 1e-12 ||
          (Math.abs(a.y - b.y) <= 1e-12 && (ea.x < eb.x - 1e-12 ||
            (Math.abs(ea.x - eb.x) <= 1e-12 && ea.y < eb.y - 1e-12)))))) {
      best = i;
    }
  }
  return best === 0 ? ring : [...ring.slice(best), ...ring.slice(0, best)];
}

// ---------------------------------------------------------------- per-loop cut direction (V4.21c)
//
// Each loop's cut direction is chosen so the loop's critical edges
// run with the recorded grain: a loop whose long axis is the grain
// axis cuts conventional (the favored direction — on an outer
// profile climb pulls the cutter into the finished edge while
// conventional pushes it away, and on a grain-aligned edge the
// pull-in lets the tooth split the top ply along the fibre); every
// other loop keeps the layer default (climb, the hard-coded
// convention above). With no grain recorded nothing changes: the
// layer default applies to every loop and no record is emitted.
//
// The loop's critical edges are its long axis — the longer side of
// the loop's own bounding box, with the orient term's square
// tolerance (long-short < 0.05 mm means no long axis, so no
// alignment). Climb vs conventional is a traversal sense, and the
// sense is opposite by loop kind (outer profiles climb CW, pockets /
// through-cuts climb CCW), so the decision records the DIRECTION
// and each builder translates it to a reversal for its own kind.
// Square tolerance shared with the orient grain term (V4.21b).
const GRAIN_SQUARE_TOL_MM = 0.05;

/** One loop's cut-direction record (V4.21c): the direction the loop
 * was cut in, whether the grain decided it, and the long axis the
 * decision read (null = no long axis). */
export type LoopCutDirection = {
  loop: number;
  direction: CutDirection;
  grain_aligned: boolean;
  long_axis: "x" | "y" | null;
};

/** The bounding-box extents of a loop's points, or null for a
 * degenerate loop. Shared by the long-axis decision and the
 * tear-out risk record, which also needs the long side's length. */
function loopBBoxExtents(loop: Loop): { dx: number; dy: number } | null {
  const pts = loopPoints(loop);
  if (pts.length < 2) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  return { dx: x1 - x0, dy: y1 - y0 };
}

/** The long axis of a loop's bounding box, or null when the loop is
 * (near-)square and has no long axis. */
function loopLongAxis(loop: Loop): "x" | "y" | null {
  const ext = loopBBoxExtents(loop);
  if (ext === null) return null;
  if (Math.max(ext.dx, ext.dy) - Math.min(ext.dx, ext.dy) < GRAIN_SQUARE_TOL_MM) return null;
  return ext.dx >= ext.dy ? "x" : "y";
}

/** The cut direction for one loop under the recorded grain:
 * grain-aligned critical edges take the favored (conventional)
 * direction; anything else keeps the layer default. */
export function decideLoopCutDirection(
  loop: Loop,
  grain: GrainDirection | null | undefined,
  layerDefault: CutDirection = "climb",
): { direction: CutDirection; grain_aligned: boolean; long_axis: "x" | "y" | null } {
  const longAxis = loopLongAxis(loop);
  const aligned = grain != null && longAxis !== null && longAxis === grain;
  return { direction: aligned ? "conventional" : layerDefault, grain_aligned: aligned, long_axis: longAxis };
}

// ---------------------------------------------------------------- tear-out risk flag (V4.21e)
//
// A profile/through-cut loop whose long (critical) edges run
// cross-grain is flagged: the tooth splits the top ply along the
// fibre on exit through a cross-grain edge, and the split runs
// from that edge into the part along the grain; on a with-grain
// edge any split runs along the edge line, least visible (the
// (b) model: "the long edges run cross-grain, the tear-out
// risk"). The rule is loop-level, the same critical-edge
// definition (b) and (c) use — an edge-level rule driven by the
// emitted contour's last traversed segment was probed and
// rejected: that segment is a split corner arc whose end tangent
// is the diagonal at the farthest point, and the last straight
// edge is the short edge under one cut direction and the long
// edge under the other, so it flags the grain-aligned loop and
// spares the cross-grain one, the opposite of the V4.21
// acceptance. The cut direction is recorded, not gating: no
// direction-dependent rule can agree with the acceptance on both
// directions, and flagged loops are exactly the ones (c) left on
// climb (it flips only grain-aligned loops), except under a
// conventional layer default. Pockets are excluded: a pocket
// never separates a part from the sheet, so there is no
// breakthrough edge for the top ply to split on. The flag is a
// WARNING, never a refusal: the record carries the numbers and
// the job still cuts.

/** One loop's tear-out risk record (V4.21e): the loop, its decided
 * cut direction, the long axis the decision read, the recorded
 * grain, the long edges' angle vs the grain, the long side's
 * length, and the risk score (sin of the cross angle: 1.00 when
 * flagged — the axes are x/y, so a flagged loop is always 90 deg
 * across). Only flagged loops are recorded. */
export type LoopTearOutRisk = {
  loop: number;
  direction: CutDirection;
  long_axis: "x" | "y";
  grain: GrainDirection;
  long_edge_angle_deg: number;
  grain_angle_deg: number;
  cross_angle_deg: number;
  long_edge_length_mm: number;
  risk: number;
};

/** The tear-out risk for one loop under the recorded grain, or null
 * when the loop is not high-risk (no grain recorded, no long axis,
 * or the long edges run with the grain). */
export function decideLoopTearOutRisk(
  loopIndex: number,
  loop: Loop,
  grain: GrainDirection | null | undefined,
  direction: CutDirection,
): LoopTearOutRisk | null {
  if (grain == null) return null;
  const ext = loopBBoxExtents(loop);
  if (ext === null) return null;
  if (Math.max(ext.dx, ext.dy) - Math.min(ext.dx, ext.dy) < GRAIN_SQUARE_TOL_MM) return null;
  const longAxis = ext.dx >= ext.dy ? "x" : "y";
  if (longAxis === grain) return null;
  const longAngle = longAxis === "x" ? 0 : 90;
  const grainAngle = grain === "x" ? 0 : 90;
  let cross = Math.abs(longAngle - grainAngle) % 180;
  if (cross > 90) cross = 180 - cross;
  return {
    loop: loopIndex,
    direction,
    long_axis: longAxis,
    grain,
    long_edge_angle_deg: longAngle,
    grain_angle_deg: grainAngle,
    cross_angle_deg: cross,
    long_edge_length_mm: r3(Math.max(ext.dx, ext.dy)),
    risk: Math.round(Math.sin((cross * Math.PI) / 180) * 100) / 100,
  };
}
// The point on a loop farthest from its centroid: a convex extreme
// point, safe to approach from outside the part.
//
// Deterministic epsilon tie-break (V4.10 motion determinism): on a
// (near-)circular loop every sampled point is (nearly) equidistant
// from the centroid, so a strict argmax over the distances is a
// noise-argmax — the cross-kernel 1e-7 centre noise (the P02
// profile's DXF centre is written 108.0500001, not 108.05) flips
// the pick between engines (235° on main, 65° in the v4 library),
// moving the container motion by ~1 s. The tie band is one part
// per million of the loop's own radius: eps = 1e-6 * max(R, 1 mm),
// where R is the largest centroid distance. That exceeds the noise
// the band must swallow (a 1e-7 centre shift moves any distance by
// at most ~2e-7 mm, so the band clears it by >= 5x at every scale)
// while staying below the 1e-3 mm output rounding at every profile
// size in this project (R <= ~500 mm gives eps <= 5e-4 mm). Within
// the band the pick is the first point in the loop's own traversal
// order — the order the generator already uses everywhere, so no new
// geometric preference is invented, and the pick cannot move under
// a centre perturbation, which leaves the traversal order (a
// combinatorial property of the loop) untouched. The entry-point
// logic itself is unchanged: this only decides among points the
// strict argmax could not distinguish from the farthest.
export function farthestPoint(segs: Seg[]): { p: Pt; c: Pt } {
  const pts = loopPoints({ segs });
  const c = { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
  const ds = pts.map((p) => dist(p, c));
  const R = Math.max(...ds);
  const eps = 1e-6 * Math.max(R, 1);
  let best = pts[0];
  for (let i = 0; i < pts.length; i++) {
    if (ds[i] >= R - eps) { best = pts[i]; break; }
  }
  return { p: best, c };
}

// Rotate a closed contour so it starts at point p (which lies on
// it): split the segment containing p and reorder the list. The
// lead-in ramp lands at the contour start, so the contour must start
// where the ramp lands — the farthest (convex extreme) point — or
// the first arc's i,j is computed from a start the tool never
// reaches (a real gouge: the P01/P02 container profiles' ramp landed
// at the farthest point while the contour started at segStart, and
// the contour arc then swept a different circle, dipping to 0.13 mm
// from the outline).
function rotateLoopStart(segs: Seg[], p: Pt): Seg[] {
  let hit = -1, hitT = 0, hitD = Infinity;
  segs.forEach((s, i) => {
    if (s.kind === "line") {
      const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y;
      const L2 = dx * dx + dy * dy;
      if (L2 < 1e-12) return;
      const t = ((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / L2;
      if (t < -0.001 || t > 1.001) return;
      const d = dist(p, { x: s.p1.x + t * dx, y: s.p1.y + t * dy });
      if (d < hitD) { hit = i; hitT = Math.min(1, Math.max(0, t)); hitD = d; }
    } else {
      if (Math.abs(dist(p, s.c) - s.r) > 0.05) return;
      const a = Math.atan2(p.y - s.c.y, p.x - s.c.x);
      const span = arcSpan(s);
      const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
      if (rel > span + 0.01) return;
      if (Math.abs(dist(p, s.c) - s.r) < hitD) { hit = i; hitT = rel / span; hitD = Math.abs(dist(p, s.c) - s.r); }
    }
  });
  if (hit < 0 || hitD > 0.05) return segs; // p not on the loop: leave it
  const s = segs[hit];
  const before = segs.slice(0, hit), after = segs.slice(hit + 1);
  if (hitT < 0.01) return [...segs.slice(hit), ...before]; // p is the segment start
  if (hitT > 0.99) return [...after, ...segs.slice(0, hit + 1)]; // p is the segment end
  let first: Seg, second: Seg;
  if (s.kind === "line") {
    first = { kind: "line", p1: s.p1, p2: p };
    second = { kind: "line", p1: p, p2: s.p2 };
  } else {
    const span = arcSpan(s);
    const aMid = s.ccw ? s.a0 + span * hitT : s.a0 - span * hitT;
    first = { kind: "arc", c: s.c, r: s.r, a0: s.a0, a1: aMid, ccw: s.ccw };
    second = { kind: "arc", c: s.c, r: s.r, a0: aMid, a1: s.a1, ccw: s.ccw };
  }
  return [second, ...after, ...before, first];
}

// Tabs: even spacing by arc length along one loop, centred at
// (i+0.5)/N so no tab straddles the contour start. Returns the
// [s0, s1] arc-length spans (clamped inside the loop). The
// clamp never bites for integer counts from distributeTabs:
// its fit cap floor(perim/(1.5*length)) makes spacing >=
// 1.5*length, so span width is exactly length and the > 0.01
// filter below empties spans only when length <= 0.01 (the
// placed-0 length form) — there is no tiny-contour form with
// placed > 0 and empty spans (v426tabbedtinyspan). Counts
// reaching here are integers: tabsForLayer rounds the
// configured count and buildProfile rounds a stored plan's
// (v426fractionaltabcount), so no span centres on the loop
// end any more.
function tabSpans(total: number, count: number, length: number): [number, number][] {
  if (count <= 0 || total <= 0) return [];
  const spans: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const centre = ((i + 0.5) * total) / count;
    const s0 = Math.max(0, centre - length / 2);
    const s1 = Math.min(total, centre + length / 2);
    if (s1 - s0 > 0.01) spans.push([s0, s1]);
  }
  return spans;
}
// Placed tab spans: tabSpans' even spacing, shifted along the
// contour when the even centre would be cut away by a NON-LOCAL
// part of the same layer's bottom pass. A folded/narrow loop can
// run a second edge within a tool radius of the tab centre (the
// kookabus P03 THROUGH_CUT slit: parallel edges 0.03 mm apart on
// the offset contour, EM0.50 — two of three even-spaced tabs sat
// on the neighbouring edge's zBot disc and simmed to 0, failing
// the verifier's two-sided tab probes 2/22, worst 3 mm). The tab
// material only exists where no zBot disc reaches, so a centre
// (sampled at centre ± length/4) must clear every contour sample
// that actually flies at zBot — outside every lifted span — by
// more than the tool radius. (A narrow slot's opposite edge is
// within a radius of every centre, but where that edge rides
// another tab's lifted span it cuts nothing below tab height;
// full-coverage contours never reach zBot at all.)
// Healthy even centres never move (byte-identical toolpaths);
// a doomed centre shifts by the smallest offset that clears,
// bounded so spans cannot cross their neighbours, and a span
// with no clear centre in range is dropped (the entry's tab
// count/positions already record placed tabs, not the request).
// Shifting changes no lift/drop count, so no estimate moves; a
// dropped tab leaves the estimator pricing one lift/drop pair
// (~2*thickness/plunge) the generator no longer flies.
//
// Capped tabs (v428cappedtabplanner): a tab slot can lie on
// material another cut already thinned — a top pocket /
// through-cut / drill floor below tabZ, or a side-B bottom
// pocket whose remaining web (part top - depth) is thinner
// than the tab band (kookabus P02 THROUGH_CUT inside
// SIDE_B_POCKET_D9.90: nominal 3 mm, physical web 2.00 mm).
// The lift rides in cavity air; the tab that exists is
// capped at the overlapping cut's floor. Placement therefore
// also prices remaining material thickness at the tab probes
// (centre ± length/4, the verifier's own sampling) against
// every same-part cap surface: a capped even centre shifts
// by the smallest offset to a full-thickness clear site; with
// no full site it takes the thickest clear site in bound
// (ties: smallest shift, + before -, deterministic) and the
// caller flags it by name; a cap at/below the profile floor
// (physical 0) is reported for refusal. Uncapped even
// centres never move and no cap surface means the search is
// exactly the pre-existing clear-only one (byte-identical).
export type TabCapSurface = {
  layer: string;
  /** Tab-band top cap in generator Z: material above this
   *  is already cut away where `contains` holds. */
  capZ: number;
  contains: (p: Pt) => boolean;
};
export type TabPlacementReport = {
  centre: number;
  evenCentre: number;
  /** Physical thickness at the placed centre (mm). */
  physical: number;
  /** Physical thickness at the even centre (mm). */
  evenPhysical: number;
  /** Layer capping the placed centre, or the even centre
   *  when relocation escaped the cap; null when uncapped. */
  capLayer: string | null;
  relocated: boolean;
};
function placedTabSpans(
  contours: { segs: Seg[]; perim: number }[],
  tabCounts: number[],
  length: number,
  toolR: number,
  cap: { zBot: number; thickness: number; surfaces: TabCapSurface[] } | null = null,
): { spans: [number, number][][]; reports: TabPlacementReport[][] } {
  const step = Math.min(0.25, Math.max(0.02, toolR / 2));
  const samples = contours.map((c) => {
    const pts: Pt[] = [];
    const ss: number[] = [];
    const n = Math.max(8, Math.ceil(c.perim / step));
    for (let k = 0; k < n; k++) {
      const s = (k * c.perim) / n;
      ss.push(s);
      pts.push(pointAtArc(c.segs, s));
    }
    return { pts, ss };
  });
  const initial = contours.map((c, ci) =>
    tabSpans(c.perim, tabCounts[ci] ?? 0, length));
  const liftedInitial = contours.map((c, ci) =>
    extendTabSpans(initial[ci]!, toolR, c.perim));
  const inLifted = (lifted: [number, number][], s: number): boolean =>
    lifted.some(([a, b]) => s >= a && s <= b);
  const clear = (ci: number, centre: number): boolean => {
    const c = contours[ci]!;
    const probes = [centre - length / 4, centre, centre + length / 4]
      .map((s) => pointAtArc(c.segs, s));
    // Own contour: the candidate span's lifted window replaces
    // its even span's; sibling spans keep their even windows.
    const ownSpans = initial[ci]!.map(([a, b]) =>
      Math.abs((a + b) / 2 - centre) <= (c.perim / Math.max(1, tabCounts[ci] ?? 1)) / 2
        ? [centre - length / 2, centre + length / 2] as [number, number]
        : [a, b] as [number, number]);
    const ownLifted = extendTabSpans(ownSpans, toolR, c.perim);
    for (let cj = 0; cj < contours.length; cj++) {
      const { pts, ss } = samples[cj]!;
      const lifted = cj === ci ? ownLifted : liftedInitial[cj]!;
      for (let k = 0; k < pts.length; k++) {
        if (inLifted(lifted, ss[k]!)) continue;
        if (cj === ci) {
          let d = Math.abs(ss[k]! - centre) % c.perim;
          if (d > c.perim / 2) d = c.perim - d;
          if (d <= length / 2 + toolR) continue;
        }
        for (const p of probes) {
          if (dist(pts[k]!, p) <= toolR) return false;
        }
      }
    }
    return true;
  };
  const thick = cap?.thickness ?? 0;
  const surfaces = cap
    ? cap.surfaces.filter((s) => s.capZ < cap.zBot + thick - 1e-9)
    : [];
  const physicalAt = (ci: number, centre: number): { physical: number; capLayer: string | null } => {
    if (!cap || !surfaces.length) return { physical: thick, capLayer: null };
    let capMin = Infinity;
    let capLayer: string | null = null;
    for (const s of [centre - length / 4, centre, centre + length / 4]) {
      const p = pointAtArc(contours[ci]!.segs, s);
      for (const surf of surfaces) {
        if (surf.capZ < capMin && surf.contains(p)) {
          capMin = surf.capZ;
          capLayer = surf.layer;
        }
      }
    }
    const physical = Math.max(0, Math.min(thick, capMin - cap.zBot));
    return { physical, capLayer: physical < thick - 1e-9 ? capLayer : null };
  };
  const spansOut: [number, number][][] = [];
  const reportsOut: TabPlacementReport[][] = [];
  contours.forEach((c, ci) => {
    const count = tabCounts[ci] ?? 0;
    const spans = tabSpans(c.perim, count, length);
    if (!spans.length) { spansOut.push(spans); reportsOut.push([]); return; }
    const spacing = count > 0 ? c.perim / count : c.perim;
    const maxShift = Math.max(0, spacing / 2 - length / 2);
    const shiftStep = Math.max(0.25, length / 20);
    const out: [number, number][] = [];
    const reports: TabPlacementReport[] = [];
    for (const [s0, s1] of spans) {
      const centre = (s0 + s1) / 2;
      const even = physicalAt(ci, centre);
      const evenClear = clear(ci, centre);
      if (evenClear && even.physical >= thick - 1e-9) {
        out.push([s0, s1]);
        reports.push({ centre, evenCentre: centre, physical: even.physical, evenPhysical: even.physical, capLayer: null, relocated: false });
        continue;
      }
      let placed: { centre: number; physical: number; capLayer: string | null } | null = null;
      let best: { centre: number; physical: number; capLayer: string | null } | null = null;
      for (let k = 1; k * shiftStep <= maxShift + 1e-9 && !placed; k++) {
        for (const delta of [k * shiftStep, -k * shiftStep]) {
          const cand = centre + delta;
          if (cand < length / 2 || cand > c.perim - length / 2) continue;
          if (!clear(ci, cand)) continue;
          const phys = physicalAt(ci, cand);
          if (phys.physical >= thick - 1e-9) {
            placed = { centre: cand, physical: phys.physical, capLayer: even.capLayer };
            break;
          }
          if (!best || phys.physical > best.physical + 1e-9) {
            best = { centre: cand, physical: phys.physical, capLayer: phys.capLayer };
          }
        }
      }
      const chosen = placed
        ?? (best && (!evenClear || best.physical > even.physical + 1e-9) ? best : null)
        ?? (evenClear ? { centre, physical: even.physical, capLayer: even.capLayer } : null);
      if (chosen) {
        out.push([chosen.centre - length / 2, chosen.centre + length / 2]);
        reports.push({
          centre: chosen.centre, evenCentre: centre,
          physical: chosen.physical, evenPhysical: even.physical,
          capLayer: chosen.capLayer,
          relocated: Math.abs(chosen.centre - centre) > 1e-9,
        });
      }
    }
    const order = out.map((_, i) => i).sort((a, b) => out[a]![0] - out[b]![0]);
    spansOut.push(order.map((i) => out[i]!));
    reportsOut.push(order.map((i) => reports[i]!));
  });
  return { spans: spansOut, reports: reportsOut };
}
// Extend each tab span by one tool radius on both sides, splitting
// across the contour start when the extension wraps. The tool must
// already be at tab height when its disc first touches the span:
// a lift exactly at the span boundary leaves the disc (at zBot)
// reaching one radius into the span from each end, so a 5 mm span
// under a 6.35 mm tool is cut away entirely. Lifting a radius
// early leaves exactly the intended span at tab height — the discs
// at the lift/drop points stop at the span edges. A span itself
// never straddles the start (tabSpans centres at (i+0.5)/N), so
// only the extension wraps. Overlapping extensions (max-density
// tabs: spacing 1.5x length < length + 2R) merge naturally — the
// atom test below is a midpoint membership test over the list.
function extendTabSpans(spans: [number, number][], toolR: number, total: number): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of spans) {
    const a2 = a - toolR, b2 = b + toolR;
    if (a2 >= 0 && b2 <= total) { out.push([a2, b2]); continue; }
    if (a2 < 0 && b2 <= total) { out.push([0, b2]); out.push([total + a2, total]); continue; }
    if (a2 >= 0 && b2 > total) { out.push([a2, total]); out.push([0, b2 - total]); continue; }
    // A span longer than the contour (degenerate input): the whole
    // contour is lifted.
    out.push([0, total]);
  }
  return out;
}

// Point at arc length s on a contour (flown accounting, the
// tabbed traversal's own coordinates); s wraps modulo the
// contour length.
function pointAtArc(segs: Seg[], s: number): Pt {
  const flown = flownSegs(segs);
  const total = flown.reduce((a, f) => a + f.len, 0);
  let want = total > 0 ? ((s % total) + total) % total : 0;
  for (const { seg, len } of flown) {
    if (want <= len || seg === flown[flown.length - 1]!.seg) {
      const f = len > 0 ? Math.min(1, want / len) : 0;
      if (seg.kind === "line") {
        return { x: seg.p1.x + (seg.p2.x - seg.p1.x) * f, y: seg.p1.y + (seg.p2.y - seg.p1.y) * f };
      }
      const span = arcSpan(seg);
      return arcPoint(seg, seg.ccw ? seg.a0 + span * f : seg.a0 - span * f);
    }
    want -= len;
  }
  return segStart(segs[0]!);
}
// Arc length of the contour point nearest pt (flown
// accounting) and that distance. Lines project clamped;
// arcs project radially when the angle is inside the sweep,
// else the nearer endpoint.
function nearestArc(segs: Seg[], pt: Pt): { s: number; d: number } {
  let best = { s: 0, d: Infinity };
  let done = 0;
  for (const { seg, len } of flownSegs(segs)) {
    const consider = (s: number, p: Pt) => {
      const d = dist(pt, p);
      if (d < best.d) best = { s: done + s, d };
    };
    if (seg.kind === "line") {
      const dx = seg.p2.x - seg.p1.x, dy = seg.p2.y - seg.p1.y;
      const l2 = dx * dx + dy * dy;
      const f = l2 > 0 ? Math.max(0, Math.min(1, ((pt.x - seg.p1.x) * dx + (pt.y - seg.p1.y) * dy) / l2)) : 0;
      consider(f * len, { x: seg.p1.x + dx * f, y: seg.p1.y + dy * f });
    } else {
      const span = arcSpan(seg);
      const ang = Math.atan2(pt.y - seg.c.y, pt.x - seg.c.x);
      const delta = norm(seg.ccw ? ang - seg.a0 : seg.a0 - ang);
      if (delta <= span) consider(seg.r * delta, arcPoint(seg, ang));
      consider(0, segStart(seg));
      consider(len, segEnd(seg));
    }
    done += len;
  }
  return best;
}

// Traverse a contour at zBot with tabs: inside a tab span the tool
// rides at zBot + thickness, outside at zBot. Segments are split at
// the (radius-extended) tab boundaries; a vertical feed move is
// emitted at each boundary. `spans` are the LIFTED intervals from
// extendTabSpans, not the plan spans. `startZ` is the tool's actual
// z on arrival at the contour start (the descent's end z, or the
// repositioning plunge's z) — the first atom's vertical move is
// emitted from it, so the traversal never assumes the tool is at
// zBot. The caller must already be at the contour start.
function tabbedContourMoves(segs: Seg[], zBot: number, thickness: number, spans: [number, number][], startZ: number): Move[] {
  if (!spans.length) return contourMoves(segs, zBot, zBot);
  const total = contourLength(segs);
  // Build atoms: each segment split at the tab boundaries inside
  // it, walking flown length over the effective segments — a tab
  // boundary inside a gap lands on the chord / shifted arc the
  // tool actually flies, not on the skipped segment geometry.
  // `end` overrides the final atom's end point for a gapped arc:
  // the effective arc's own end is the radial projection of the
  // segment end onto the shifted circle, but the traversal must
  // land on the segment end itself (as contourMoves does).
  type Atom = { seg: Seg; s0: number; s1: number; inTab: boolean; end?: Pt };
  const atoms: Atom[] = [];
  let done = 0;
  for (const { seg: s, orig, len, gapped } of flownSegs(segs)) {
    const cuts = new Set<number>([0, len]);
    for (const [a, b] of spans) {
      if (a > done && a < done + len) cuts.add(a - done);
      if (b > done && b < done + len) cuts.add(b - done);
    }
    const sorted = [...cuts].sort((x, y) => x - y);
    for (let k = 0; k + 1 < sorted.length; k++) {
      const f0 = sorted[k] / len, f1 = sorted[k + 1] / len;
      const mid = done + (sorted[k] + sorted[k + 1]) / 2;
      const inTab = spans.some(([a, b]) => mid >= a && mid <= b);
      let sub: Seg;
      if (s.kind === "line") {
        sub = { kind: "line",
          p1: { x: s.p1.x + (s.p2.x - s.p1.x) * f0, y: s.p1.y + (s.p2.y - s.p1.y) * f0 },
          p2: { x: s.p1.x + (s.p2.x - s.p1.x) * f1, y: s.p1.y + (s.p2.y - s.p1.y) * f1 } };
      } else {
        const span = arcSpan(s);
        const a0 = s.ccw ? s.a0 + span * f0 : s.a0 - span * f0;
        const a1 = s.ccw ? s.a0 + span * f1 : s.a0 - span * f1;
        sub = { kind: "arc", c: s.c, r: s.r, a0, a1, ccw: s.ccw };
      }
      atoms.push({ seg: sub, s0: done + sorted[k], s1: done + sorted[k + 1], inTab,
        ...(gapped && k + 2 === sorted.length ? { end: segEnd(orig) } : {}) });
    }
    done += len;
  }
  void total;
  const moves: Move[] = [];
  let curZ = startZ;
  let cur: Pt = segStart(segs[0]);
  for (const a of atoms) {
    const z = a.inTab ? zBot + thickness : zBot;
    const st = segStart(a.seg);
    if (Math.abs(z - curZ) > 1e-9) {
      moves.push(mvFeed(st.x, st.y, z)); // vertical rise / drop at the boundary
      curZ = z;
    }
    if (a.seg.kind === "line") {
      const e = a.end ?? a.seg.p2;
      moves.push(mvFeed(e.x, e.y, z));
    } else {
      const e = a.end ?? segEnd(a.seg);
      moves.push(mvArc(e.x, e.y, z, a.seg.c.x - st.x, a.seg.c.y - st.y, !a.seg.ccw));
    }
    cur = a.end ?? segEnd(a.seg);
  }
  void cur;
  return moves;
}

// ---------------------------------------------------------------- job model
type JobTool = { id: string; kind: string; dia_mm: number; feed_mm_s: number; plunge_mm_s: number; spindle_rpm: number; stepdown_mm: number; stepover_mm: number; corner_radius_mm?: number | null; angle_deg?: number | null; radius_mm?: number | null; neck_dia_mm?: number | null; head_dia_mm?: number | null; head_height_mm?: number | null; head_bottom_mm?: number | null; pitch_mm?: number | null; reach_mm?: number | null; profile_width_mm?: number | null; profile_height_mm?: number | null; concave_radius_mm?: number | null; convex_radius_mm?: number | null; inflection_offset_mm?: number | null; inflection_height_mm?: number | null; concave_centre_mm?: [number, number] | null; convex_centre_mm?: [number, number] | null; centre_mm?: [number, number] | null; bead_radius_mm?: number | null; quirk_radius_mm?: number | null; bead_centre_mm?: [number, number] | null; quirk_centre_mm?: [number, number] | null; crown_a_mm?: number | null; crown_b_mm?: number | null; crown_centre_mm?: [number, number] | null; fillet_radius_mm?: number | null; fillet_centre_mm?: [number, number] | null; top_quirk_radius_mm?: number | null; top_quirk_centre_mm?: [number, number] | null; bottom_quirk_radius_mm?: number | null; bottom_quirk_centre_mm?: [number, number] | null; crown_radius_mm?: number | null; scoop_radius_mm?: number | null; scoop_centre_mm?: [number, number] | null; arc_radius_mm?: number | null; arc_centre_mm?: [number, number] | null; ledge_mm?: number | null; top_ledge_mm?: number | null; top_band_mm?: number | null; joint?: "tongue" | "groove" | "pins" | "sockets" | "lower" | "upper" | "top" | "bottom" | "tenon" | "mortise" | null; tongue_thickness_mm?: number | null; groove_width_mm?: number | null; tongue_protrusion_mm?: number | null; groove_depth_mm?: number | null; pin_thickness_mm?: number | null; socket_width_mm?: number | null; pin_protrusion_mm?: number | null; socket_depth_mm?: number | null; pin_count?: number | null; lower_thickness_mm?: number | null; upper_thickness_mm?: number | null; lower_length_mm?: number | null; upper_length_mm?: number | null; top_remaining_mm?: number | null; bottom_remaining_mm?: number | null; top_width_mm?: number | null; bottom_width_mm?: number | null; tenon_thickness_mm?: number | null; mortise_width_mm?: number | null; tenon_length_mm?: number | null; mortise_depth_mm?: number | null; tenon_segment_mm?: number | null; mortise_segment_mm?: number | null; centre_offset_mm?: number | null; face_cheek_mm?: number | null; tip_cheek_mm?: number | null; top_fillet_radius_mm?: number | null; top_fillet_centre_mm?: [number, number] | null; bottom_fillet_radius_mm?: number | null; bottom_fillet_centre_mm?: [number, number] | null };
type PlanLayer = { operation: string; kind: string; layer: string; tool_id: string; allowance_mm: number; allowance_by_loop_mm?: unknown; overcut_mm_per_side?: number; floor_stock_mm?: number; floor_stock_outer_mm?: number; floor_stock_island_mm?: number; floor_stock_partial?: unknown; cut_direction?: CutDirection; clearing?: string; adaptive_engagement_mm?: number; adaptive_feed_up_max?: number; adaptive_max_feed_mm_s?: number; rest?: { corner_radius_before_mm?: unknown } | null; tabs: { count: number; length_mm: number; thickness_mm: number } | null; side?: "A" | "B"; dogbone_relief?: unknown };
type JobLayer = { layer: string; operation: string; part: string; start_depth: number; cut_depth: number; floor_z?: number | null; centres?: [number, number][]; diameter?: number; hole_dia_mm?: number; est?: { dogbone?: unknown } & Record<string, unknown>; depends_on?: string | null; surface?: FinishSurface; side?: "bottom"; footprint_mm?: [number, number, number, number]; outline_mm?: BottomOutline };
// z_top is the part's own height (from job.json); top_z is the
// part's top in job coords — its own z_top (bottom-aligned, B16),
// so the part's bottom is 0, the stock bottom.
type JobPart = { name: string; z_top: number; top_z: number };

function num(v: unknown, name: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail("job_invalid", `job.json: expected a number for ${name}, got ${JSON.stringify(v)}`);
  return v;
}
function str(v: unknown, name: string): string {
  if (typeof v !== "string") fail("job_invalid", `job.json: expected a string for ${name}, got ${JSON.stringify(v)}`);
  return v;
}

// The stock top lives in lib/execution/stock_top.ts (B16 + B7):
// max(explicit material, tallest CUT part) — the generator, post,
// sim, view, verifier, and validator must agree, because the
// generator, the post, the sim, the view, and the validator all
// convert through this one number. A part with no layers in the
// chosen plan (uncuttable) never sets the board. The suggested
// material never sets it either (B7).

// Z levels for a feature from top Z to bottom Z with a fixed
// stepdown; the last level lands exactly on the bottom.
function zLevels(zTop: number, zBot: number, stepdown: number): number[] {
  if (!(stepdown > 0)) fail("bad_stepdown", `stepdown must be > 0, got ${stepdown}`);
  const depth = zTop - zBot;
  if (depth <= 0) return [];
  const n = Math.ceil(depth / stepdown - 1e-9);
  const levels: number[] = [];
  for (let k = 1; k <= n; k++) levels.push(k === n ? zBot : zTop - k * stepdown);
  return levels;
}

// ---------------------------------------------------------------- drill (peck) + bore (helical)
// Bore rapid-down approach (V3.14 follow-up, item 1): when the bore
// opens on a pocket floor that has already been cut (the driver
// passes rapidDown only then), the tool rapids vertically down
// the cleared column to this far above the floor, plunges the last
// millimetre at feed rate, and helices only the cut depth — instead
// of helicing the full depth from the stock top at feed rate. The
// approach is a named constant so the estimator (toolplan.py
// _BORE_RAPID_APPROACH_MM) stays in lockstep.
const BORE_RAPID_APPROACH_MM = 1.0;

function buildDrill(layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart, clearanceZ: number, rapidDown = false, ctx?: ChamferCollisionCtx): ToolpathEntry {
  // Malformed kinds refuse (v426malformedkindgen): bore and
  // peck drill never read the profile, so a v-bit with no
  // angle, a t-slot with no dims, an unknown kind, or a
  // bull-nose with no corner radius flew as a flat disc.
  // Valid floor-radius-zero kinds refuse too
  // (v426wrongopkindgen, see validatePlanTool).
  validatePlanTool(tool, plan.kind === "bore" ? "bore" : "drill");
  const zTop = part.top_z;
  const zBot = zTop - layer.start_depth - layer.cut_depth;
  const centres = (layer.centres ?? []).map(([x, y]) => ({ x, y })).sort((a, b) => a.x - b.x || a.y - b.y);
  if (!centres.length) fail("no_hole_centres", `drill layer ${layer.layer} has no centres in job.json`);
  const entry: ToolpathEntry = {
    operation: "drill", layer: layer.layer, tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
    pass: { kind: "rough", stepdown_index: null }, z_mm: r3(zBot), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
    tabs: null, moves: [], skipped: [], notes: [],
  };
  if ((layer.est as { peckdrill?: unknown } | undefined)?.peckdrill !== undefined) {
    // Measured peck cycle (v428peckdrill): recorded
    // increment/retract with the recorded drill only —
    // a bore/endmill substitution, hostile record, or
    // clamp/neighbour in the hole disc refuses by name.
    if (plan.kind === "bore") {
      fail("peckdrill_tool_mismatch",
        `peckdrill layer ${layer.layer} was classified for a recorded drill, plan bores it with ${tool.id} — an endmill bore is never silently substituted for the measured peck cycle; re-plan from the STEP`);
    }
    const checked = validatePeckDrillRecord(
      (layer.est as { peckdrill?: unknown }).peckdrill);
    if ("error" in checked) {
      fail("peckdrill_record_missing",
        `peckdrill layer ${layer.layer} carries no usable est.peckdrill record (${checked.error}) — refusing to guess the cycle; re-plan from the STEP`);
    }
    const rec = checked.record;
    if (tool.kind !== "drill" ||
        Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.05) {
      fail("peckdrill_tool_mismatch",
        `peckdrill layer ${layer.layer} was classified for a recorded drill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is kind ${tool.kind} dia ${tool.dia_mm} mm — never substituted`);
    }
    if (Math.abs((layer.diameter ?? 0) - rec.hole_dia_mm) > 0.05 ||
        Math.abs(layer.start_depth - rec.start_depth_mm) > 0.05 ||
        Math.abs(layer.cut_depth - rec.hole_depth_mm) > 0.05) {
      fail("peckdrill_record_mismatch",
        `peckdrill layer ${layer.layer}: dia/start/cut ${layer.diameter}/${layer.start_depth}/${layer.cut_depth} mm do not match the record dia/start/depth ${rec.hole_dia_mm}/${rec.start_depth_mm}/${rec.hole_depth_mm} mm — refusing to fly a guessed cycle; re-plan from the STEP`);
    }
    if (centres.length !== rec.centres_mm.length) {
      fail("peckdrill_centres_mismatch",
        `peckdrill layer ${layer.layer} carries ${centres.length} centres but the record measured ${rec.centres_mm.length} — refusing to guess which holes fly`);
    }
    if (rec.edge === "top") {
      const want = [...rec.centres_mm]
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      if (centres.some((c, i) =>
        Math.abs(c.x - want[i]![0]) > 0.05 ||
        Math.abs(c.y - want[i]![1]) > 0.05)) {
        fail("peckdrill_centres_mismatch",
          `peckdrill layer ${layer.layer} centres do not match the record centres ${JSON.stringify(rec.centres_mm)} — re-plan from the STEP`);
      }
    }
    if (rec.through && zBot > 0.05) {
      fail("peckdrill_record_mismatch",
        `peckdrill layer ${layer.layer}: record says through but the hole bottom Z ${r3(zBot)} stands above the part bottom — re-plan from the STEP`);
    }
    if (!rec.through && rec.edge === "top" && zBot < -0.05) {
      fail("peckdrill_record_mismatch",
        `peckdrill layer ${layer.layer}: record says blind but the hole bottom Z ${r3(zBot)} passes the part bottom — re-plan from the STEP`);
    }
    const holeR = rec.hole_dia_mm / 2;
    for (const c of centres) {
      for (const ko of ctx?.keepOuts ?? []) {
        if (ko.pts.some((pt) =>
          Math.hypot(pt.x - c.x, pt.y - c.y) < holeR)) {
          fail("peckdrill_neighbour_collision",
            `peckdrill layer ${layer.layer}: neighbour part ${ko.name} stands inside the deep hole disc dia ${rec.hole_dia_mm} mm at (${c.x},${c.y}) — move the parts apart or hand-drill`);
        }
      }
      for (const cl of ctx?.clamps ?? []) {
        if (Math.abs(cl.x - c.x) <= cl.w / 2 + holeR &&
            Math.abs(cl.y - c.y) <= cl.d / 2 + holeR) {
          fail("peckdrill_clamp_collision",
            `peckdrill layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands over the deep hole at (${c.x},${c.y}) — move the clamp in guides or hand-drill`);
        }
      }
    }
    const openingZ = zTop - rec.start_depth_mm;
    const retractZ = openingZ + rec.retract_mm;
    for (const c of centres) {
      entry.moves.push(mvRapid(c.x, c.y, clearanceZ));
      for (let k = 1; k <= rec.peck_count; k++) {
        const pz = k === rec.peck_count
          ? zBot
          : openingZ - k * rec.peck_increment_mm;
        entry.moves.push(mvFeed(c.x, c.y, pz));
        entry.moves.push(mvRapid(
          c.x, c.y, k === rec.peck_count ? clearanceZ : retractZ));
      }
    }
    entry.notes.push(
      `peckdrill measured peck cycle: dia ${rec.hole_dia_mm} depth ` +
      `${rec.hole_depth_mm} ratio ${rec.depth_ratio.toFixed(2)}, ` +
      `${rec.peck_count} pecks at increment ${rec.peck_increment_mm} mm, ` +
      `retract ${rec.retract_mm} mm above the opening to clear chips, ` +
      `recorded drill dia ${rec.tool_dia_mm} mm` +
      (rec.edge === "bottom" ? ", side-B bottom hole in the flipped frame" : ""));
    return entry;
  }
  if ((layer.est as { helicalbore?: unknown } | undefined)?.helicalbore !== undefined) {
    // Helical bore interpolation (v428helicalbore):
    // recorded pitch + recorded endmill only — a
    // drill plan, tool substitution, hostile record,
    // or clamp/neighbour in the bore disc refuses by
    // name. Helical descent at the actual pitch over
    // the measured depth from the opening plane, one
    // finish revolution at the floor per clearing
    // radius (wall orbit first, then pillar tiling).
    if (plan.kind !== "bore") {
      fail("helicalbore_tool_mismatch",
        `helicalbore layer ${layer.layer} was classified for helical interpolation with a recorded endmill, plan kind is ${plan.kind} — a drill is never silently substituted for the measured bore; re-plan from the STEP`);
    }
    const checked = validateHelicalBoreRecord(
      (layer.est as { helicalbore?: unknown }).helicalbore);
    if ("error" in checked) {
      fail("helicalbore_record_missing",
        `helicalbore layer ${layer.layer} carries no usable est.helicalbore record (${checked.error}) — refusing to guess the helix; re-plan from the STEP`);
    }
    const rec = checked.record;
    if (tool.kind !== "endmill" ||
        Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.05) {
      fail("helicalbore_tool_mismatch",
        `helicalbore layer ${layer.layer} was classified for a recorded endmill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is kind ${tool.kind} dia ${tool.dia_mm} mm — never substituted`);
    }
    if (Math.abs((layer.diameter ?? 0) - rec.bore_dia_mm) > 0.05 ||
        Math.abs(layer.start_depth - rec.start_depth_mm) > 0.05 ||
        Math.abs(layer.cut_depth - rec.bore_depth_mm) > 0.05) {
      fail("helicalbore_record_mismatch",
        `helicalbore layer ${layer.layer}: dia/start/cut ${layer.diameter}/${layer.start_depth}/${layer.cut_depth} mm do not match the record dia/start/depth ${rec.bore_dia_mm}/${rec.start_depth_mm}/${rec.bore_depth_mm} mm — refusing to fly a guessed helix; re-plan from the STEP`);
    }
    if (centres.length !== rec.centres_mm.length) {
      fail("helicalbore_centres_mismatch",
        `helicalbore layer ${layer.layer} carries ${centres.length} centres but the record measured ${rec.centres_mm.length} — refusing to guess which bores fly`);
    }
    if (rec.edge === "top") {
      const want = [...rec.centres_mm]
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      if (centres.some((c, i) =>
        Math.abs(c.x - want[i]![0]) > 0.05 ||
        Math.abs(c.y - want[i]![1]) > 0.05)) {
        fail("helicalbore_centres_mismatch",
          `helicalbore layer ${layer.layer} centres do not match the record centres ${JSON.stringify(rec.centres_mm)} — re-plan from the STEP`);
      }
    }
    if (rec.through && zBot > 0.05) {
      fail("helicalbore_record_mismatch",
        `helicalbore layer ${layer.layer}: record says through but the bore bottom Z ${r3(zBot)} stands above the part bottom — re-plan from the STEP`);
    }
    if (!rec.through && rec.edge === "top" && zBot < -0.05) {
      fail("helicalbore_record_mismatch",
        `helicalbore layer ${layer.layer}: record says blind but the bore bottom Z ${r3(zBot)} passes the part bottom — re-plan from the STEP`);
    }
    const boreR = rec.bore_dia_mm / 2;
    for (const c of centres) {
      for (const ko of ctx?.keepOuts ?? []) {
        if (ko.pts.some((pt) =>
          Math.hypot(pt.x - c.x, pt.y - c.y) < boreR)) {
          fail("helicalbore_neighbour_collision",
            `helicalbore layer ${layer.layer}: neighbour part ${ko.name} stands inside the bore disc dia ${rec.bore_dia_mm} mm at (${c.x},${c.y}) — move the parts apart or hand-bore`);
        }
      }
      for (const cl of ctx?.clamps ?? []) {
        if (Math.abs(cl.x - c.x) <= cl.w / 2 + boreR &&
            Math.abs(cl.y - c.y) <= cl.d / 2 + boreR) {
          fail("helicalbore_clamp_collision",
            `helicalbore layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands over the bore at (${c.x},${c.y}) — move the clamp in guides or hand-bore`);
        }
      }
    }
    entry.operation = "bore";
    entry.pass = { kind: "rough", stepdown_index: null };
    const openingZ = zTop - rec.start_depth_mm;
    const dzPerArc = rec.bore_depth_mm / (rec.revolutions * 2);
    for (const c of centres) {
      for (const r of rec.clearing_radii_mm) {
        // Rapid down the cleared column to one approach
        // above the opening, feed to the opening, helix
        // at the recorded pitch, finish revolution flat
        // at the floor.
        entry.moves.push(mvRapid(c.x + r, c.y, clearanceZ));
        entry.moves.push(mvRapid(
          c.x + r, c.y, openingZ + BORE_RAPID_APPROACH_MM));
        entry.moves.push(mvFeed(c.x + r, c.y, openingZ));
        let z = openingZ;
        for (let rev = 0; rev < rec.revolutions; rev++) {
          for (let half = 0; half < 2; half++) {
            z -= dzPerArc;
            const endX = half === 0 ? c.x - r : c.x + r;
            const startX = half === 0 ? c.x + r : c.x - r;
            entry.moves.push(mvArc(endX, c.y, z, c.x - startX, 0, false));
          }
        }
        entry.moves.push(mvArc(c.x - r, c.y, zBot, -r, 0, false));
        entry.moves.push(mvArc(c.x + r, c.y, zBot, r, 0, false));
      }
      entry.moves.push(mvRapid(
        c.x + rec.orbit_radius_mm, c.y, clearanceZ));
    }
    entry.notes.push(
      `helicalbore helical interpolation: dia ${rec.bore_dia_mm} ` +
      `depth ${rec.bore_depth_mm}, orbit radius ` +
      `${rec.orbit_radius_mm} mm, pitch ${rec.actual_pitch_mm} ` +
      `mm/rev x ${rec.revolutions} revolutions + finish ` +
      `revolution at the floor, helix angle ` +
      `${rec.helix_angle_deg.toFixed(2)} deg, load proxy ` +
      `${rec.load_proxy.toFixed(2)}, diameter freedom ` +
      `${rec.diameter_freedom_mm} mm, recorded endmill dia ` +
      `${rec.tool_dia_mm} mm` +
      (rec.edge === "bottom" ? ", side-B bottom bore in the flipped frame" : ""));
    return entry;
  }
  if (plan.kind === "bore") {
    // Bore: helical entry then one full circular pass at the bottom.
    // Never a straight plunge: the tool orbits the bore centre while
    // descending, pitch = the tool's stepdown per revolution.
    const dia = num(layer.diameter, `layer ${layer.layer} diameter`);
    const rh = (dia - tool.dia_mm) / 2;
    if (!(rh > 0.05)) fail("bore_too_small", `bore ${layer.layer}: bore dia ${dia} leaves no room for a helix with tool ${tool.id} dia ${tool.dia_mm}`);
    // Raw pitch, deliberately NOT toolEffectiveStepdownMm
    // (v426bullfacingclamp decision pin): the helix descends
    // continuously into a flat bottom pass at zBot, so the wall
    // envelope above zBot + rc and the bottom fillet below it
    // are pitch-independent — clamping the pitch up to rc only
    // coarsens the helix. estBore mirrors this raw pitch.
    const pitch = tool.stepdown_mm;
    const depth = zTop - zBot;
    // Rapid-down: helix only the cut depth, starting on the pocket
    // floor (zFloor); otherwise helix the full depth from the part
    // top. The floor is the bore's start plane:
    // zFloor = zTop - start_depth.
    const zFloor = zTop - layer.start_depth;
    const helixTop = rapidDown ? zFloor : zTop;
    const helixDepth = rapidDown ? layer.cut_depth : depth;
    const revs = Math.max(1, Math.ceil(helixDepth / pitch - 1e-9));
    const dzPerArc = helixDepth / (revs * 2);
    // Entry for one helix at (x, y): horizontal rapid at the
    // clearance plane, then either a feed down through air to the
    // stock top (full-depth helix) or a vertical rapid down the
    // cleared column to one approach above the floor and a 1 mm
    // plunge feed to the floor (rapid-down). The vertical rapid is
    // safe only inside the cleared column — the driver guarantees
    // the depended-on pocket was already emitted — so it is a
    // straight Z move at the helix start XY, never a diagonal rapid
    // that would descend through solid stock on the way in.
    const enterHelix = (x: number, y: number): void => {
      entry.moves.push(mvRapid(x, y, clearanceZ));
      if (rapidDown) {
        entry.moves.push(mvRapid(x, y, zFloor + BORE_RAPID_APPROACH_MM));
        entry.moves.push(mvFeed(x, y, zFloor));
      } else {
        entry.moves.push(mvFeed(x, y, zTop)); // down through air to the surface
      }
    };
    entry.operation = "bore";
    entry.pass = { kind: "rough", stepdown_index: null };
    if (rapidDown) {
      entry.notes.push(`rapid-down: helices ${layer.cut_depth} mm from the ${layer.depends_on} floor (z ${r3(zFloor)}), not the full ${depth} mm from the stock top`);
    }
    for (const c of centres) {
      const sx = c.x + rh, sy = c.y;
      enterHelix(sx, sy);
      let z = helixTop;
      for (let r = 0; r < revs; r++) {
        for (let half = 0; half < 2; half++) {
          z -= dzPerArc;
          const endX = half === 0 ? c.x - rh : c.x + rh;
          // semicircle around the bore centre: i,j from the arc start
          const startX = half === 0 ? c.x + rh : c.x - rh;
          entry.moves.push(mvArc(endX, c.y, z, c.x - startX, 0, false)); // CCW (G3)
        }
      }
      // one full circular pass at the bottom to finish the wall
      entry.moves.push(mvArc(c.x - rh, c.y, zBot, -rh, 0, false));
      entry.moves.push(mvArc(c.x + rh, c.y, zBot, rh, 0, false));
      // Central pillar: the helix orbits at rh and its disc reaches
      // inward only to rh - toolR. When rh > toolR the bore leaves a
      // central pillar of radius rh - toolR running the full depth —
      // a through hole blocked by a 2.4 mm core on Kookabus D3.40 /
      // EM0.50 (the sim caught it: every drill probe read the stock
      // top). Clear it with a helical descent at each radius that
      // tiles the central disc (step < tool dia so the annuli
      // overlap; the first helix at toolR covers the centre). A
      // bottom-only circle would leave the pillar standing above the
      // floor, so the clearing helices descend the full depth, like
      // the main helix. Their discs reach at most rh - toolR, so
      // they cannot touch the wall.
      const toolR = tool.dia_mm / 2;
      if (rh > toolR) {
        const pillarR = rh - toolR;
        const step = tool.dia_mm * 0.8;
        const n = Math.max(0, Math.ceil((pillarR - 2 * toolR) / step - 1e-9));
        for (let k = 0; k <= n; k++) {
          const r = toolR + k * step;
          enterHelix(c.x + r, c.y);
          let z = helixTop;
          for (let rev = 0; rev < revs; rev++) {
            for (let half = 0; half < 2; half++) {
              z -= dzPerArc;
              const endX = half === 0 ? c.x - r : c.x + r;
              const startX = half === 0 ? c.x + r : c.x - r;
              entry.moves.push(mvArc(endX, c.y, z, c.x - startX, 0, false));
            }
          }
          // Flat pass at the bottom: the helix leaves a ramp (up to
          // a stepdown high) around the floor; a level circle at
          // zBot flattens it, as the wall pass does at rh.
          entry.moves.push(mvArc(c.x - r, c.y, zBot, -r, 0, false));
          entry.moves.push(mvArc(c.x + r, c.y, zBot, r, 0, false));
        }
      }
      entry.moves.push(mvRapid(c.x + rh, c.y, clearanceZ));
    }
    return entry;
  }
  // Peck drill: peck depth defaults to one tool diameter (no peck
  // depth exists in the config). Pecks start at the stock top (safe
  // whatever order the pockets run in) and retract to clearance
  // between pecks; the final peck ends exactly at the hole bottom.
  // Rapid-down (V3.14 leftovers, item 3): when the drill opens on
  // a pocket floor that has already been cut (the driver passes
  // rapidDown only then — the same gate as the bore), the pecks
  // start at the floor instead of the stock top: each peck rapids
  // down the cleared column to one approach above the floor, feeds
  // the peck depth, and retracts — the air above the floor is never
  // pecked at feed rate (Kookabus D2.90: 177.6 s of air-pecking
  // through the 18.8 mm D18.80 void becomes ~10 s).
  const peck = tool.dia_mm;
  const zFloor = zTop - layer.start_depth;
  const peckTop = rapidDown ? zFloor : zTop;
  const peckDepth = rapidDown ? layer.cut_depth : zTop - zBot;
  const nPecks = Math.max(1, Math.ceil(peckDepth / peck - 1e-9));
  for (const c of centres) {
    entry.moves.push(mvRapid(c.x, c.y, clearanceZ));
    for (let k = 1; k <= nPecks; k++) {
      const pz = k === nPecks ? zBot : peckTop - k * peck;
      if (rapidDown) entry.moves.push(mvRapid(c.x, c.y, zFloor + BORE_RAPID_APPROACH_MM));
      entry.moves.push(mvFeed(c.x, c.y, pz));
      entry.moves.push(mvRapid(c.x, c.y, clearanceZ));
    }
  }
  if (rapidDown) {
    entry.notes.push(`rapid-down: pecks ${layer.cut_depth} mm from the ${layer.depends_on} floor (z ${r3(zFloor)}), not the full ${zTop - zBot} mm from the stock top`);
  }
  return entry;
}

// Spot/center drill (v428spotdrill): one measured
// cone plunge per hole centre, before its drill, with
// the recorded spot drill only — a tool substitution,
// hostile record, or clamp/neighbour in the hole disc
// refuses by name. The tip lands spot_depth below the
// opening; spot dia <= hole dia, so the cone never
// widens the modeled hole.
function buildSpotDrill(layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart, clearanceZ: number, ctx?: ChamferCollisionCtx, drillLayer?: JobLayer, reamerDrillDia?: number): ToolpathEntry {
  const zTop = part.top_z;
  const centres = (layer.centres ?? []).map(([x, y]) => ({ x, y })).sort((a, b) => a.x - b.x || a.y - b.y);
  if (!centres.length) fail("no_hole_centres", `spotdrill layer ${layer.layer} has no centres in job.json`);
  const checked = validateSpotDrillRecord(
    (layer.est as { spotdrill?: unknown } | undefined)?.spotdrill);
  if ("error" in checked) {
    fail("spotdrill_record_missing",
      `spotdrill layer ${layer.layer} carries no usable est.spotdrill record (${checked.error}) — refusing to guess the spot; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (plan.kind !== "spot-drill" || tool.kind !== "spot-drill" ||
      Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.05 ||
      typeof tool.angle_deg !== "number" ||
      Math.abs(tool.angle_deg - rec.angle_deg) > 0.05) {
    fail("spotdrill_tool_mismatch",
      `spotdrill layer ${layer.layer} was classified for a recorded spot drill dia ${rec.tool_dia_mm} mm angle ${rec.angle_deg} deg, plan tool ${tool.id} is kind ${tool.kind} dia ${tool.dia_mm} mm angle ${tool.angle_deg ?? "none"} — an endmill/V-bit is never substituted`);
  }
  if (Math.abs((layer.diameter ?? 0) - rec.spot_dia_mm) > 0.05 ||
      Math.abs(layer.start_depth - rec.start_depth_mm) > 0.05 ||
      Math.abs(layer.cut_depth - rec.spot_depth_mm) > 0.05) {
    fail("spotdrill_record_mismatch",
      `spotdrill layer ${layer.layer}: dia/start/cut ${layer.diameter}/${layer.start_depth}/${layer.cut_depth} mm do not match the record spot dia/start/depth ${rec.spot_dia_mm}/${rec.start_depth_mm}/${rec.spot_depth_mm} mm — refusing to fly a guessed spot; re-plan from the STEP`);
  }
  if (centres.length !== rec.centres_mm.length) {
    fail("spotdrill_centres_mismatch",
      `spotdrill layer ${layer.layer} carries ${centres.length} centres but the record measured ${rec.centres_mm.length} — refusing to guess which holes spot`);
  }
  if (rec.edge === "top") {
    const want = [...rec.centres_mm]
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (centres.some((c, i) =>
      Math.abs(c.x - want[i]![0]) > 0.05 ||
      Math.abs(c.y - want[i]![1]) > 0.05)) {
      fail("spotdrill_centres_mismatch",
        `spotdrill layer ${layer.layer} centres do not match the record centres ${JSON.stringify(rec.centres_mm)} — re-plan from the STEP`);
    }
  }
  // The spot locates a specific drill: the drill layer
  // at the record centres must carry the record hole
  // dia/depth/start, or the record is hostile/stale.
  if (!drillLayer ||
      (Math.abs((drillLayer.diameter ?? 0) - rec.hole_dia_mm) > 0.05 &&
        // Reamer finish (v428reamerfinish): the spot
        // locates the undersize drill the reamer
        // layer names for this hole.
        !(reamerDrillDia !== undefined &&
          Math.abs((drillLayer.diameter ?? 0) - reamerDrillDia) <= 0.05)) ||
      Math.abs(drillLayer.cut_depth - rec.hole_depth_mm) > 0.05 ||
      Math.abs(drillLayer.start_depth - rec.start_depth_mm) > 0.05) {
    fail("spotdrill_record_mismatch",
      `spotdrill layer ${layer.layer} record hole dia/depth/start ${rec.hole_dia_mm}/${rec.hole_depth_mm}/${rec.start_depth_mm} matches no drill layer at its centres — the spot locates no measured drill; re-plan from the STEP`);
  }
  const holeBottomZ = zTop - rec.start_depth_mm - rec.hole_depth_mm;
  if (rec.through && holeBottomZ > 0.05) {
    fail("spotdrill_record_mismatch",
      `spotdrill layer ${layer.layer}: record says through but the hole bottom Z ${r3(holeBottomZ)} stands above the part bottom — re-plan from the STEP`);
  }
  if (!rec.through && rec.edge === "top" && holeBottomZ < -0.05) {
    fail("spotdrill_record_mismatch",
      `spotdrill layer ${layer.layer}: record says blind but the hole bottom Z ${r3(holeBottomZ)} passes the part bottom — re-plan from the STEP`);
  }
  const holeR = rec.hole_dia_mm / 2;
  for (const c of centres) {
    for (const ko of ctx?.keepOuts ?? []) {
      if (ko.pts.some((pt) =>
        Math.hypot(pt.x - c.x, pt.y - c.y) < holeR)) {
        fail("spotdrill_neighbour_collision",
          `spotdrill layer ${layer.layer}: neighbour part ${ko.name} stands inside the hole disc dia ${rec.hole_dia_mm} mm at (${c.x},${c.y}) — move the parts apart or hand-spot`);
      }
    }
    for (const cl of ctx?.clamps ?? []) {
      if (Math.abs(cl.x - c.x) <= cl.w / 2 + holeR &&
          Math.abs(cl.y - c.y) <= cl.d / 2 + holeR) {
        fail("spotdrill_clamp_collision",
          `spotdrill layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands over the hole at (${c.x},${c.y}) — move the clamp in guides or hand-spot`);
      }
    }
  }
  const openingZ = zTop - rec.start_depth_mm;
  const tipZ = openingZ - rec.spot_depth_mm;
  const entry: ToolpathEntry = {
    operation: "spotdrill", layer: layer.layer, tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
    pass: { kind: "rough", stepdown_index: null }, z_mm: r3(tipZ), z_top_mm: r3(openingZ), z_bottom_mm: r3(tipZ),
    tabs: null, moves: [], skipped: [], notes: [],
  };
  for (const c of centres) {
    entry.moves.push(mvRapid(c.x, c.y, clearanceZ));
    entry.moves.push(mvFeed(c.x, c.y, tipZ));
    entry.moves.push(mvRapid(c.x, c.y, clearanceZ));
  }
  entry.notes.push(
    `spotdrill spot before drill: hole dia ${rec.hole_dia_mm} depth ` +
    `${rec.hole_depth_mm}, spot dia ${rec.spot_dia_mm} mm depth ` +
    `${rec.spot_depth_mm} mm angle ${rec.angle_deg} deg, spot/hole ` +
    `ratio ${rec.spot_ratio.toFixed(2)}, recorded spot drill dia ` +
    `${rec.tool_dia_mm} mm` +
    (rec.edge === "bottom" ? ", side-B bottom hole in the flipped frame" : ""));
  return entry;
}

// Precision reaming after drill (v428reamerfinish):
// one measured reamer plunge per hole centre, after
// its undersize drill, with the recorded reamer only
// — a tool substitution, hostile record, or
// clamp/neighbour in the hole disc refuses by name.
// The tip lands at the measured hole floor; reamer
// dia == hole dia, so the pass finishes the wall the
// undersize drill left stock on, never widening the
// modeled hole.
function buildReamerFinish(layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart, clearanceZ: number, ctx?: ChamferCollisionCtx, drillLayer?: JobLayer): ToolpathEntry {
  const zTop = part.top_z;
  const centres = (layer.centres ?? []).map(([x, y]) => ({ x, y })).sort((a, b) => a.x - b.x || a.y - b.y);
  if (!centres.length) fail("no_hole_centres", `reamerfinish layer ${layer.layer} has no centres in job.json`);
  const checked = validateReamerFinishRecord(
    (layer.est as { reamerfinish?: unknown } | undefined)?.reamerfinish);
  if ("error" in checked) {
    fail("reamerfinish_record_missing",
      `reamerfinish layer ${layer.layer} carries no usable est.reamerfinish record (${checked.error}) — refusing to guess the reamer finish; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (plan.kind !== "reamer" || tool.kind !== "reamer" ||
      Math.abs(tool.dia_mm - rec.reamer_dia_mm) > 0.05) {
    fail("reamerfinish_tool_mismatch",
      `reamerfinish layer ${layer.layer} was classified for a recorded reamer dia ${rec.reamer_dia_mm} mm, plan tool ${tool.id} is kind ${tool.kind} dia ${tool.dia_mm} mm — an endmill/drill is never substituted`);
  }
  if (Math.abs((layer.diameter ?? 0) - rec.hole_dia_mm) > 0.05 ||
      Math.abs(layer.start_depth - rec.start_depth_mm) > 0.05 ||
      Math.abs(layer.cut_depth - rec.hole_depth_mm) > 0.05) {
    fail("reamerfinish_record_mismatch",
      `reamerfinish layer ${layer.layer}: dia/start/cut ${layer.diameter}/${layer.start_depth}/${layer.cut_depth} mm do not match the record hole dia/start/depth ${rec.hole_dia_mm}/${rec.start_depth_mm}/${rec.hole_depth_mm} mm — refusing to fly a guessed reamer finish; re-plan from the STEP`);
  }
  if (centres.length !== rec.centres_mm.length) {
    fail("reamerfinish_centres_mismatch",
      `reamerfinish layer ${layer.layer} carries ${centres.length} centres but the record measured ${rec.centres_mm.length} — refusing to guess which holes ream`);
  }
  if (rec.edge === "top") {
    const want = [...rec.centres_mm]
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (centres.some((c, i) =>
      Math.abs(c.x - want[i]![0]) > 0.05 ||
      Math.abs(c.y - want[i]![1]) > 0.05)) {
      fail("reamerfinish_centres_mismatch",
        `reamerfinish layer ${layer.layer} centres do not match the record centres ${JSON.stringify(rec.centres_mm)} — re-plan from the STEP`);
    }
  }
  // The reamer finishes a specific undersize drill:
  // the drill layer at the record centres must carry
  // the record drill dia/depth/start.
  if (!drillLayer ||
      Math.abs((drillLayer.diameter ?? 0) - rec.drill_dia_mm) > 0.05 ||
      Math.abs(drillLayer.cut_depth - rec.hole_depth_mm) > 0.05 ||
      Math.abs(drillLayer.start_depth - rec.start_depth_mm) > 0.05) {
    fail("reamerfinish_record_mismatch",
      `reamerfinish layer ${layer.layer} record drill dia/depth/start ${rec.drill_dia_mm}/${rec.hole_depth_mm}/${rec.start_depth_mm} matches no undersize drill layer at its centres — the reamer finishes no measured drill; re-plan from the STEP`);
  }
  const holeBottomZ = zTop - rec.start_depth_mm - rec.hole_depth_mm;
  if (rec.through && holeBottomZ > 0.05) {
    fail("reamerfinish_record_mismatch",
      `reamerfinish layer ${layer.layer}: record says through but the hole bottom Z ${r3(holeBottomZ)} stands above the part bottom — re-plan from the STEP`);
  }
  if (!rec.through && rec.edge === "top" && holeBottomZ < -0.05) {
    fail("reamerfinish_record_mismatch",
      `reamerfinish layer ${layer.layer}: record says blind but the hole bottom Z ${r3(holeBottomZ)} passes the part bottom — re-plan from the STEP`);
  }
  const holeR = rec.hole_dia_mm / 2;
  for (const c of centres) {
    for (const ko of ctx?.keepOuts ?? []) {
      if (ko.pts.some((pt) =>
        Math.hypot(pt.x - c.x, pt.y - c.y) < holeR)) {
        fail("reamerfinish_neighbour_collision",
          `reamerfinish layer ${layer.layer}: neighbour part ${ko.name} stands inside the hole disc dia ${rec.hole_dia_mm} mm at (${c.x},${c.y}) — move the parts apart or hand-ream`);
      }
    }
    for (const cl of ctx?.clamps ?? []) {
      if (Math.abs(cl.x - c.x) <= cl.w / 2 + holeR &&
          Math.abs(cl.y - c.y) <= cl.d / 2 + holeR) {
        fail("reamerfinish_clamp_collision",
          `reamerfinish layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands over the hole at (${c.x},${c.y}) — move the clamp in guides or hand-ream`);
      }
    }
  }
  const openingZ = zTop - rec.start_depth_mm;
  const floorZ = openingZ - rec.hole_depth_mm;
  const entry: ToolpathEntry = {
    operation: "reamerfinish", layer: layer.layer, tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
    pass: { kind: "rough", stepdown_index: null }, z_mm: r3(floorZ), z_top_mm: r3(openingZ), z_bottom_mm: r3(floorZ),
    tabs: null, moves: [], skipped: [], notes: [],
  };
  for (const c of centres) {
    entry.moves.push(mvRapid(c.x, c.y, clearanceZ));
    entry.moves.push(mvFeed(c.x, c.y, floorZ));
    entry.moves.push(mvRapid(c.x, c.y, clearanceZ));
  }
  entry.notes.push(
    `reamerfinish reamer finish after undersize drill: hole dia ` +
    `${rec.hole_dia_mm} depth ${rec.hole_depth_mm}, drill dia ` +
    `${rec.drill_dia_mm} mm leaves radial stock ` +
    `${rec.radial_stock_mm} mm, recorded reamer dia ` +
    `${rec.reamer_dia_mm} mm finishes to final dia` +
    (rec.edge === "bottom" ? ", side-B bottom hole in the flipped frame" : ""));
  return entry;
}


// Rigid tapping (v428rigidtapping): one synchronized
// tap cycle per hole centre, after its tap drill,
// with the recorded tap only — a tool substitution,
// hostile record, feed/spindle desync, or
// clamp/neighbour in the major disc refuses by name.
// The tap feeds at pitch x spindle to the measured
// reversal depth (thread depth + one pitch) and
// reverses out on the same axis at the same feed;
// tap dia == major, so the cycle forms the thread in
// the tap-drill wall, never widening past the major.
function buildRigidTapping(layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart, clearanceZ: number, ctx?: ChamferCollisionCtx, drillLayer?: JobLayer): ToolpathEntry {
  const zTop = part.top_z;
  const centres = (layer.centres ?? []).map(([x, y]) => ({ x, y })).sort((a, b) => a.x - b.x || a.y - b.y);
  if (!centres.length) fail("no_hole_centres", `rigidtapping layer ${layer.layer} has no centres in job.json`);
  const checked = validateRigidTappingRecord(
    (layer.est as { rigidtapping?: unknown } | undefined)?.rigidtapping);
  if ("error" in checked) {
    fail("rigidtapping_record_missing",
      `rigidtapping layer ${layer.layer} carries no usable est.rigidtapping record (${checked.error}) — refusing to guess the tap cycle; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (plan.kind !== "tap" || tool.kind !== "tap" ||
      Math.abs(tool.dia_mm - rec.tap_dia_mm) > 0.05 ||
      typeof tool.pitch_mm !== "number" ||
      Math.abs(tool.pitch_mm - rec.tap_pitch_mm) > 0.01 ||
      typeof tool.reach_mm !== "number" ||
      tool.reach_mm < rec.reversal_depth_mm - 0.01) {
    fail("rigidtapping_tool_mismatch",
      `rigidtapping layer ${layer.layer} was classified for a recorded tap dia ${rec.tap_dia_mm} mm pitch ${rec.tap_pitch_mm} mm reach ${rec.tap_reach_mm} mm, plan tool ${tool.id} is kind ${tool.kind} dia ${tool.dia_mm} mm pitch ${tool.pitch_mm} mm reach ${tool.reach_mm} mm — an endmill/thread-mill/drill is never substituted`);
  }
  if (tool.spindle_rpm !== rec.spindle_rpm ||
      Math.abs(tool.feed_mm_s * 60 - rec.feed_mm_min) > 1 ||
      Math.abs(tool.plunge_mm_s * 60 - rec.feed_mm_min) > 1) {
    fail("rigidtapping_feed_desync",
      `rigidtapping layer ${layer.layer}: plan feed/plunge/spindle ${tool.feed_mm_s}/${tool.plunge_mm_s} mm/s at ${tool.spindle_rpm} rpm is not the synchronized feed ${rec.feed_mm_min} mm/min = pitch ${rec.pitch_mm} mm x spindle ${rec.spindle_rpm} rpm — feed/pitch sync broken, the tap would tear the thread; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? 0) - rec.major_dia_mm) > 0.05 ||
      Math.abs(layer.start_depth - rec.start_depth_mm) > 0.05 ||
      Math.abs(layer.cut_depth - rec.reversal_depth_mm) > 0.05) {
    fail("rigidtapping_record_mismatch",
      `rigidtapping layer ${layer.layer}: dia/start/cut ${layer.diameter}/${layer.start_depth}/${layer.cut_depth} mm do not match the record major/start/reversal ${rec.major_dia_mm}/${rec.start_depth_mm}/${rec.reversal_depth_mm} mm — refusing to fly a guessed tap cycle; re-plan from the STEP`);
  }
  if (centres.length !== rec.centres_mm.length) {
    fail("rigidtapping_centres_mismatch",
      `rigidtapping layer ${layer.layer} carries ${centres.length} centres but the record measured ${rec.centres_mm.length} — refusing to guess which holes tap`);
  }
  if (rec.edge === "top") {
    const want = [...rec.centres_mm]
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (centres.some((c, i) =>
      Math.abs(c.x - want[i]![0]) > 0.05 ||
      Math.abs(c.y - want[i]![1]) > 0.05)) {
      fail("rigidtapping_centres_mismatch",
        `rigidtapping layer ${layer.layer} centres do not match the record centres ${JSON.stringify(rec.centres_mm)} — re-plan from the STEP`);
    }
  }
  if (!drillLayer ||
      Math.abs((drillLayer.diameter ?? 0) - rec.hole_dia_mm) > 0.05 ||
      Math.abs(drillLayer.cut_depth - rec.hole_depth_mm) > 0.05 ||
      Math.abs(drillLayer.start_depth - rec.start_depth_mm) > 0.05) {
    fail("rigidtapping_record_mismatch",
      `rigidtapping layer ${layer.layer} record tap-drill dia/depth/start ${rec.hole_dia_mm}/${rec.hole_depth_mm}/${rec.start_depth_mm} matches no tap-drill layer at its centres — the tap forms no measured thread; re-plan from the STEP`);
  }
  const holeBottomZ = zTop - rec.start_depth_mm - rec.hole_depth_mm;
  if (rec.through && holeBottomZ > 0.05) {
    fail("rigidtapping_record_mismatch",
      `rigidtapping layer ${layer.layer}: record says through but the hole bottom Z ${r3(holeBottomZ)} stands above the part bottom — re-plan from the STEP`);
  }
  if (!rec.through && rec.edge === "top" && holeBottomZ < -0.05) {
    fail("rigidtapping_record_mismatch",
      `rigidtapping layer ${layer.layer}: record says blind but the hole bottom Z ${r3(holeBottomZ)} passes the part bottom — re-plan from the STEP`);
  }
  const majorR = rec.major_dia_mm / 2;
  for (const c of centres) {
    for (const ko of ctx?.keepOuts ?? []) {
      if (ko.pts.some((pt) =>
        Math.hypot(pt.x - c.x, pt.y - c.y) < majorR)) {
        fail("rigidtapping_neighbour_collision",
          `rigidtapping layer ${layer.layer}: neighbour part ${ko.name} stands inside the major disc dia ${rec.major_dia_mm} mm at (${c.x},${c.y}) — move the parts apart or hand tap`);
      }
    }
    for (const cl of ctx?.clamps ?? []) {
      if (Math.abs(cl.x - c.x) <= cl.w / 2 + majorR &&
          Math.abs(cl.y - c.y) <= cl.d / 2 + majorR) {
        fail("rigidtapping_clamp_collision",
          `rigidtapping layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands over the hole at (${c.x},${c.y}) — move the clamp in guides or hand tap`);
      }
    }
  }
  const openingZ = zTop - rec.start_depth_mm;
  const reversalZ = openingZ - rec.reversal_depth_mm;
  const entry: ToolpathEntry = {
    operation: "rigidtapping", layer: layer.layer, tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
    pass: { kind: "rough", stepdown_index: null }, z_mm: r3(reversalZ), z_top_mm: r3(openingZ), z_bottom_mm: r3(reversalZ),
    tabs: null, moves: [], skipped: [], notes: [],
  };
  for (const c of centres) {
    entry.moves.push(mvRapid(c.x, c.y, clearanceZ));
    // Synchronized feed in to the measured reversal,
    // then reverse out on the same axis at the same
    // feed (spindle reversal at the reversal depth).
    entry.moves.push(mvFeed(c.x, c.y, reversalZ));
    entry.moves.push(mvFeed(c.x, c.y, openingZ + 2));
    entry.moves.push(mvRapid(c.x, c.y, clearanceZ));
  }
  entry.notes.push(
    `rigidtapping rigid tap cycle after tap drill: ${rec.thread} ` +
    `thread depth ${rec.thread_depth_mm} mm in hole dia ` +
    `${rec.hole_dia_mm} depth ${rec.hole_depth_mm}, feed ` +
    `${rec.feed_mm_min} mm/min = pitch ${rec.pitch_mm} mm x spindle ` +
    `${rec.spindle_rpm} rpm, measured reversal at depth ` +
    `${rec.reversal_depth_mm} mm, recorded tap dia ` +
    `${rec.tap_dia_mm} mm pitch ${rec.tap_pitch_mm} mm reach ` +
    `${rec.tap_reach_mm} mm` +
    (rec.edge === "bottom" ? ", side-B bottom hole in the flipped frame" : ""));
  return entry;
}

// ---------------------------------------------------------------- pockets
type PocketGeom = {
  outers: { loop: Loop; pts: Pt[]; islands: { loop: Loop; pts: Pt[] }[] }[];
  skipped: { loop: number; reason: string; detail: string }[];
};
// Group a layer's loops into outer loops (even nesting depth) with
// their islands (odd depth), by containment.
export function pocketGeometry(loops: Loop[]): PocketGeom {
  const pts = loops.map((l) => loopPoints(l));
  const depths = nestingDepth(loops, pts);
  const skipped: PocketGeom["skipped"] = [];
  const outers: PocketGeom["outers"] = [];
  loops.forEach((loop, i) => {
    if (!loop.closed) { skipped.push({ loop: i, reason: "open_loop", detail: `loop ${i} did not close during assembly` }); return; }
    if (depths[i] % 2 === 0) outers.push({ loop, pts: pts[i], islands: [] });
  });
  loops.forEach((loop, i) => {
    if (!loop.closed || depths[i] % 2 === 0) return;
    // parent = the smallest even-depth loop containing this island
    let parent: PocketGeom["outers"][number] | null = null;
    for (const o of outers) {
      if (loopInsideLoop(pts[i], o.pts) && (!parent || Math.abs(areaOf(o.pts)) < Math.abs(areaOf(parent.pts)))) parent = o;
    }
    if (parent) parent.islands.push({ loop, pts: pts[i] });
    else skipped.push({ loop: i, reason: "orphan_island", detail: `island loop ${i} has no containing outer loop` });
  });
  return { outers, skipped };
}
// Fill narrow rectangular notches (slots) in a pocket boundary before
// computing rings. A notch narrower than the tool can never be cut —
// the tool does not fit in it — but its two sides pinch the ring
// offsets: the bridge between two facing notches erodes away and the
// offset splits into two loops, which the single-loop offset cannot
// represent, so pocketRings stops at the first ring and the pocket's
// interior is never cut. (Kookabus P01: two 1.6 mm slots facing each
// other across a 12 mm bridge; EM9.53. The rings stopped after the
// outermost and the 18.8 mm pocket was left as a solid block — the
// sim caught it.) Filling the notch treats it as solid for clearing;
// the notch itself stays uncut, which is the correct outcome for a
// tool that cannot fit in it, and the verifier's probes (inset by a
// tool radius from every wall) never land in it.
// A notch is three consecutive line segments A->B, B->C, C->D where AB
// and CD are parallel and opposite (the slot's sides), BC is short and
// perpendicular (the end wall, whose length is the slot width), and
// the turns at B and C are concave (turning away from the pocket
// interior — right turns on a CCW loop, left turns on a CW one). A
// convex protrusion has the opposite turn sense and is NOT filled:
// it is a boss the tool must cut around. The fill replaces A->B->C->D
// with the straight mouth A->D. The filled slots are returned as
// axis-aligned bounding boxes (the ledges): the ring-clipping test
// needs them (see ringRuns) to know what the tool disc must not
// overlap. For an axis-aligned slot the bbox is exact; for a rotated
// slot it over-covers, which is conservative (a safe run may be
// dropped, never an unsafe one kept).
// fillNarrowSlots lives in geometry/offset.ts (v426filledtrimknots:
// the classifier measures filled-loop trim knots on the same filled
// outline the generator offsets; one implementation, no drift).
// Segment-to-segment distance (0 when the segments touch or cross).
// Exact distance between two segments' TRUE shapes (lines and
// arcs honoured — v426channelsliver). The chorded form this
// replaces sampled both arcs at 2 deg: at the exact channel
// tangency w = 2*wallOff - 0.01 the ring centreline sits
// exactly wallOff - 0.01 from the island outline (islandKeep's
// own threshold, kept, and the estimator's closed ring), but
// the chord-chord gap read 3.1645 < 3.165 at EM6.35/Ro25, so
// the closed ring was sent to clipRing and flew 44.080 s of
// island_clip_unresolved runs against the 19.811 s estimate
// (Ro40: 156.051 vs 32.376). Candidates: endpoints against
// the other segment's true shape, true intersections (0), and
// the interior critical points (arc normal points against a
// line; centre-line points arc against arc; concentric arcs
// by radius difference where the spans overlap).
function distToSegTrue(p: Pt, s: Seg): number {
  if (s.kind === "line") return distToSeg(p, s.p1, s.p2);
  const a = Math.atan2(p.y - s.c.y, p.x - s.c.x);
  const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
  const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
  if (rel <= span + 1e-9) return Math.abs(dist(p, s.c) - s.r);
  return Math.min(dist(p, segStart(s)), dist(p, segEnd(s)));
}
function arcHasAngle(s: Extract<Seg, { kind: "arc" }>, a: number): boolean {
  const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
  const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
  return rel <= span + 1e-9;
}
function segSegDistTrue(a: Seg, b: Seg): number {
  if (a.kind === "line" && b.kind === "line")
    return segSegDist(a.p1, a.p2, b.p1, b.p2);
  let md = Math.min(
    distToSegTrue(segStart(a), b), distToSegTrue(segEnd(a), b),
    distToSegTrue(segStart(b), a), distToSegTrue(segEnd(b), a),
  );
  if (md === 0) return 0;
  if (a.kind === "arc" && b.kind === "arc") {
    const d = dist(a.c, b.c);
    if (d <= 1e-12) {
      // Concentric: radius difference where the spans overlap.
      const overlap =
        arcHasAngle(a, b.a0) || arcHasAngle(a, b.a1) ||
        arcHasAngle(b, a.a0) || arcHasAngle(b, a.a1);
      if (overlap) md = Math.min(md, Math.abs(a.r - b.r));
      return md;
    }
    // Circle-circle intersections inside both spans touch.
    const x = (d * d + a.r * a.r - b.r * b.r) / (2 * d);
    const h2 = a.r * a.r - x * x;
    const ux = (b.c.x - a.c.x) / d, uy = (b.c.y - a.c.y) / d;
    if (h2 >= -1e-12) {
      const h = Math.sqrt(Math.max(0, h2));
      for (const sgn of [1, -1]) {
        const px = a.c.x + x * ux - sgn * h * uy;
        const py = a.c.y + x * uy + sgn * h * ux;
        if (
          arcHasAngle(a, Math.atan2(py - a.c.y, px - a.c.x)) &&
          arcHasAngle(b, Math.atan2(py - b.c.y, px - b.c.x))
        ) return 0;
      }
    }
    // Interior critical points lie on the centre line.
    for (const sgn of [1, -1]) {
      const pa = { x: a.c.x + sgn * a.r * ux, y: a.c.y + sgn * a.r * uy };
      if (arcHasAngle(a, Math.atan2(sgn * uy, sgn * ux)))
        md = Math.min(md, distToSegTrue(pa, b));
      const pb = { x: b.c.x + sgn * b.r * ux, y: b.c.y + sgn * b.r * uy };
      if (arcHasAngle(b, Math.atan2(sgn * uy, sgn * ux)))
        md = Math.min(md, distToSegTrue(pb, a));
    }
    return md;
  }
  const line = a.kind === "line" ? a : (b as Extract<Seg, { kind: "line" }>);
  const arc = a.kind === "arc" ? a : (b as Extract<Seg, { kind: "arc" }>);
  const dx = line.p2.x - line.p1.x, dy = line.p2.y - line.p1.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-12) return md;
  // Line-circle intersections inside the segment and the span.
  const fx = line.p1.x - arc.c.x, fy = line.p1.y - arc.c.y;
  const qa = dx * dx + dy * dy;
  const qb = 2 * (fx * dx + fy * dy);
  const qc = fx * fx + fy * fy - arc.r * arc.r;
  const disc = qb * qb - 4 * qa * qc;
  if (disc >= -1e-12) {
    const sq = Math.sqrt(Math.max(0, disc));
    for (const sgn of [1, -1]) {
      const t = (-qb + sgn * sq) / (2 * qa);
      if (t < -1e-9 || t > 1 + 1e-9) continue;
      const px = line.p1.x + t * dx, py = line.p1.y + t * dy;
      if (arcHasAngle(arc, Math.atan2(py - arc.c.y, px - arc.c.x))) return 0;
    }
  }
  // Interior critical points: arc points whose radius is
  // perpendicular to the line.
  const nx = -dy / len, ny = dx / len;
  for (const sgn of [1, -1]) {
    if (!arcHasAngle(arc, Math.atan2(sgn * ny, sgn * nx))) continue;
    const p = { x: arc.c.x + sgn * arc.r * nx, y: arc.c.y + sgn * arc.r * ny };
    md = Math.min(md, distToSeg(p, line.p1, line.p2));
  }
  return md;
}
// Minimum distance from a centre path (a closed ring or an open run
// of segments) to an island's boundary; 0 if any path vertex lies
// inside an island. Exact per segment pair (segSegDistTrue — the
// chorded predecessor misread the exact-tangency gap, above). A
// bounding-box pre-filter keeps the common far-apart case O(1):
// if the boxes are further than wallOff apart the gap is clear.
// Boxes use true arc extremes (endpoints + cardinal points in
// span), never chord points, whose inset boxes overstate the
// box gap by the sagitta.
function ringIslandGap(segs: Seg[], islands: PocketGeom["outers"][number]["islands"], wallOff: number, closed = false): number {
  // Gap chords (suite-debt chunk M): a gapped ring flies the
  // straight chord between consecutive segments (and, closed,
  // last -> first) — clipRing samples it, but the exact
  // seg-pair form measured only stored segments, so a chord
  // gouging an island (bay chord clearance 4.137 < 4.99 while
  // every seg clears) passed the pocketRings gate whole and
  // clipRing never ran. The chorded predecessor's polyline
  // included the chord implicitly. Measure each gap chord as
  // a line segment; ungapped paths insert nothing. Open runs
  // get consecutive chords only — their end -> start jump is
  // not flown (backward flat retraces the run).
  const path: Seg[] = [];
  segs.forEach((s, i) => {
    path.push(s);
    const next = segs[i + 1] ?? (closed ? segs[0] : undefined);
    if (next) {
      const a = segEnd(s), b = segStart(next);
      if (dist(a, b) > 1e-9) path.push({ kind: "line", p1: a, p2: b });
    }
  });
  const pathPts = (ss: Seg[]): Pt[] => {
    const pts: Pt[] = [];
    ss.forEach((s, i) => {
      const sp = segPoints(s, 2);
      pts.push(...(i === ss.length - 1 ? sp : sp.slice(0, -1)));
    });
    return pts;
  };
  const bboxOf = (ss: Seg[]) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const eat = (p: Pt) => {
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    };
    for (const s of ss) {
      eat(segStart(s)); eat(segEnd(s));
      if (s.kind === "arc")
        for (const a of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2])
          if (arcHasAngle(s, a))
            eat({ x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) });
    }
    return { x0, y0, x1, y1 };
  };
  const ringPts = pathPts(path);
  const rb = bboxOf(path);
  let md = Infinity;
  for (const isl of islands) {
    const ib = bboxOf(isl.loop.segs);
    const dx = Math.max(rb.x0 - ib.x1, ib.x0 - rb.x1, 0), dy = Math.max(rb.y0 - ib.y1, ib.y0 - rb.y1, 0);
    // Overlapping boxes (hypot 0) must still measure: at
    // wallOff == 0.01 the threshold is 0 and `>= 0` would
    // skip every island, reporting Infinity for a ring
    // straight through it (v426walloff001clip).
    const boxGap = Math.hypot(dx, dy);
    if (boxGap >= wallOff - 0.01 && boxGap > 0) continue;
    const islPts = pathPts(isl.loop.segs);
    for (const p of ringPts) if (pointInLoop(p, islPts)) return 0;
    for (const rs of path)
      for (const is of isl.loop.segs) {
        md = Math.min(md, segSegDistTrue(rs, is));
        if (md === 0) return 0;
      }
  }
  return md;
}

// Exact distance from a chord segment to a loop's boundary.
// Unlike ringIslandGap this does not return 0 for a chord inside
// the loop — it is the outer-wall side of the island-chord check
// in buildPocket's unfilled branch, where the chord must keep
// the clip clearance from the pocket wall as well as from
// every island. A chord that exited the pocket would cross
// the boundary, so this distance is 0 there. Arcs are measured
// exactly (segOutlineSegDist), never chorded: 2deg chording
// shifted the gap by the sagitta R(1-cos1deg), reading a wall
// bulging into the tool disc as clear (v426chordgap).
export function chordBoundaryGap(a: Pt, b: Pt, loop: Loop): number {
  // Hostile forms keep the verbatim 2deg chorded read
  // (v426chordboundarygapexact admitted guard, composed over
  // chordgap's unconditional exact form): NaN poison,
  // negative/huge radius, empty loop.
  const admittedPt = (p: Pt): boolean =>
    Number.isFinite(p.x) && Number.isFinite(p.y) &&
    Math.abs(p.x) <= 1e7 && Math.abs(p.y) <= 1e7;
  const admitted = admittedPt(a) && admittedPt(b) && loop.segs.length > 0 &&
    loop.segs.every((s) => s.kind === "line"
      ? admittedPt(s.p1) && admittedPt(s.p2)
      : admittedPt(s.c) && Number.isFinite(s.r) && s.r >= 0 && s.r <= 1e7 &&
        Number.isFinite(s.a0) && Number.isFinite(s.a1));
  let md = Infinity;
  if (admitted) {
    for (const s of loop.segs) md = Math.min(md, segOutlineSegDist(a, b, s));
    return md;
  }
  for (const s of loop.segs) {
    const pts = segPoints(s, 2);
    for (let i = 0; i + 1 < pts.length; i++)
      md = Math.min(md, segSegDist(a, b, pts[i]!, pts[i + 1]!));
  }
  return md;
}

// Rings for one outer loop at a given wall offset (toolR + allowance):
// successive inward offsets at stepover spacing until the offset
// vanishes. A ring is returned whole only when its centre path stays
// at least wallOff from every island (exact segment distance — the
// old sampled-point check accepted rectangular rings whose corners
// were far from an island while an edge ran straight through it:
// Kookabus P03 D6.00 in -Z, 18,932 gouge columns, worst 6 mm, B17).
// A ring that fails the exact test is NOT dropped — it is clipped
// into the runs that stay clear of the islands (see clipRing), so
// the interior keeps being cleared as the rings shrink: stopping at
// the first failed ring leaves the whole interior inside it uncut
// (the naive segment-check fix: gouge 18,932 -> 771, but 1,075
// probes above floor). Rings continue until the offset vanishes;
// a ring with no clear run at all contributes no item and the next
// (smaller) ring may still have one.
// ---------------------------------------------------------------- bull-nose (V4.17)
// The tool model (lib/model/tools.ts §3.2) is the canonical profile
// definition; the generator derives the profile from the plan-tool
// shape instead of re-defining it. profileForPlanTool throws on an
// unknown kind or a bull-nose with no corner_radius_mm recorded —
// the generator never guesses a tool.
//
// Floor radius: the radius the tool cuts at the tip plane.
// Flat R; bull-nose R - rc (the flat middle disc); ball-nose /
// V-bit 0 (no flat at the tip).
/** Validation only: refuse a plan tool whose kind profile
 * cannot be constructed (v-bit missing/invalid angle_deg,
 * t-slot missing/invalid dims, bull-nose missing/invalid
 * corner_radius_mm, unknown/empty/case-variant kind, unusable
 * dia_mm) — the same profileForPlanTool throw pocket/profile
 * surface via toolEffectiveStepdownMm, so refusal is uniform
 * across builders (plain throw -> internal_error; a named
 * tool_invalid code is a separate deliberate slice).
 * Facing/bore/drill call this because they never read the
 * profile themselves (v426malformedkindgen; subsumes the
 * bull-nose-only facing/bore guard). T-slot dims are
 * forwarded HERE so a t-slot with valid recorded dims is
 * recognised as well-formed; toolProfile deliberately does
 * not forward them, so pocket/profile keep refusing every
 * t-slot — widening their acceptance to a re-entrant tool
 * is a separate decision. Estimators keep pricing raw.
 *
 * Wrong-operation kinds refuse too (v426wrongopkindgen,
 * malformedkindgen §4.1): a VALID ball-nose / v-bit / t-slot
 * has no flat at its tip (floor radius 0) and cannot cut
 * the flat floor facing/bore/drill geometry assumes (facing
 * raster to a flat floor, bore helix + flat bottom pass,
 * drill peck to a flat depth), yet flew moves byte-identical
 * to a flat endmill. Endmill/drill (flat profile) and
 * bull-nose fly byte-identical — bull rc == R included:
 * bullfacingclamp decision-pins rc == R facing/bore flying
 * raw, and the planner never emits rc >= R as a bull-nose
 * (makeBullNosePlanTool throws), so that labelled-ball edge
 * stays with its decision pin (filed in battery §4).
 * Malformed refusal above runs first, so a malformed kind
 * keeps its malformed message. */
function validatePlanTool(tool: JobTool, op: "facing" | "bore" | "drill"): void {
  profileForPlanTool({
    id: tool.id,
    kind: tool.kind,
    dia_mm: tool.dia_mm,
    corner_radius_mm: tool.corner_radius_mm ?? null,
    angle_deg: tool.angle_deg ?? null,
    radius_mm: tool.radius_mm ?? null,
    neck_dia_mm: tool.neck_dia_mm ?? null,
    head_dia_mm: tool.head_dia_mm ?? null,
    head_height_mm: tool.head_height_mm ?? null,
    head_bottom_mm: tool.head_bottom_mm ?? null,
    profile_width_mm: tool.profile_width_mm ?? null,
    profile_height_mm: tool.profile_height_mm ?? null,
    concave_radius_mm: tool.concave_radius_mm ?? null,
    convex_radius_mm: tool.convex_radius_mm ?? null,
    inflection_offset_mm: tool.inflection_offset_mm ?? null,
    inflection_height_mm: tool.inflection_height_mm ?? null,
    concave_centre_mm: tool.concave_centre_mm ?? null,
    convex_centre_mm: tool.convex_centre_mm ?? null,
    centre_mm: tool.centre_mm ?? null,
    bead_radius_mm: tool.bead_radius_mm ?? null,
    quirk_radius_mm: tool.quirk_radius_mm ?? null,
    bead_centre_mm: tool.bead_centre_mm ?? null,
    quirk_centre_mm: tool.quirk_centre_mm ?? null,
    crown_a_mm: tool.crown_a_mm ?? null,
    crown_b_mm: tool.crown_b_mm ?? null,
    crown_centre_mm: tool.crown_centre_mm ?? null,
    fillet_radius_mm: tool.fillet_radius_mm ?? null,
    fillet_centre_mm: tool.fillet_centre_mm ?? null,
    top_quirk_radius_mm: tool.top_quirk_radius_mm ?? null,
    top_quirk_centre_mm: tool.top_quirk_centre_mm ?? null,
    bottom_quirk_radius_mm: tool.bottom_quirk_radius_mm ?? null,
    bottom_quirk_centre_mm: tool.bottom_quirk_centre_mm ?? null,
    crown_radius_mm: tool.crown_radius_mm ?? null,
    scoop_radius_mm: tool.scoop_radius_mm ?? null,
    scoop_centre_mm: tool.scoop_centre_mm ?? null,
    arc_radius_mm: tool.arc_radius_mm ?? null,
    arc_centre_mm: tool.arc_centre_mm ?? null,
    ledge_mm: tool.ledge_mm ?? null,
    top_ledge_mm: tool.top_ledge_mm ?? null,
    top_band_mm: tool.top_band_mm ?? null,
    top_fillet_radius_mm: tool.top_fillet_radius_mm ?? null,
    top_fillet_centre_mm: tool.top_fillet_centre_mm ?? null,
    bottom_fillet_radius_mm: tool.bottom_fillet_radius_mm ?? null,
    bottom_fillet_centre_mm: tool.bottom_fillet_centre_mm ?? null,
  });
  // Keyed on the plan kind, not the profile kind: bull-nose
  // rc == R normalises to a ball-nose profile but flies per
  // the bullfacingclamp decision pin above.
  if (tool.kind === "ball-nose" || tool.kind === "v-bit" || tool.kind === "spot-drill" || tool.kind === "t-slot" || tool.kind === "radius-bit" || tool.kind === "dovetail" || tool.kind === "core-box" || tool.kind === "ogee" || tool.kind === "cove" || tool.kind === "bead" || tool.kind === "thumbnail" || tool.kind === "astragal" || tool.kind === "ovolo" || tool.kind === "scotia" || tool.kind === "cavetto" || tool.kind === "tonguegroove" || tool.kind === "fingerjoint" || tool.kind === "halflap" || tool.kind === "rabbet" || tool.kind === "bridle") {
    throw new Error(
      `plan tool ${tool.id} (${tool.kind}) has no flat at its tip — ${op} geometry assumes a flat disc, refusing wrong-operation tool`,
    );
  }
}

/** Wrong-operation guard for pocket/profile
 * (v426pocketprofilewrongop, wrongopkindgen §4.1): a valid
 * ball-nose / v-bit has no flat at its tip (floorR 0), but
 * pocket rings and profile contours offset by the full
 * radius R and descend to a flat floor / straight wall —
 * geometry the tool cannot cut (ball: scalloped floor,
 * curved wall base; v-bit: conical groove, sloped wall).
 * floorR is read by buildPocket but only caps ring pitch
 * when 0 < floorR < stepover, so zero-floor kinds flew
 * moves byte-identical to a flat endmill. Refuse, mirroring
 * wrongopkindgen's facing/bore/drill refusal. Keyed on plan
 * kind, not profile kind, so bull-nose rc == R (ball-
 * normalised profile) keeps flying per the bullfacingclamp
 * decision pin; endmill/drill (flat) and bull-nose (flat
 * disc R - rc, pitch cap + stepdown clamp) fly unchanged.
 * toolProfile runs first so malformed kinds keep refusing
 * with their malformed message (ordering preserved) and
 * t-slot keeps refusing via its dropped dims — widening
 * t-slot acceptance is a separate decision. The planner
 * assigns v-bit only to vcarve and ball-nose only to
 * finish, so exposure is stored/hand-edited plans only.
 * Plain throw -> internal_error, uniform with
 * malformedkindgen; a named tool_invalid code is a
 * separate deliberate slice. */
function refuseWrongOpPocketProfile(tool: JobTool, op: "pocket" | "profile"): void {
  toolProfile(tool);
  if (tool.kind === "ball-nose" || tool.kind === "v-bit" || tool.kind === "radius-bit") {
    throw new Error(
      `plan tool ${tool.id} (${tool.kind}) has no flat at its tip — ${op} geometry assumes a flat disc, refusing wrong-operation tool`,
    );
  }
}

export function toolProfile(tool: JobTool): ToolProfile {
  return profileForPlanTool({
    id: tool.id,
    kind: tool.kind,
    dia_mm: tool.dia_mm,
    corner_radius_mm: tool.corner_radius_mm ?? null,
    angle_deg: tool.angle_deg ?? null,
    radius_mm: tool.radius_mm ?? null,
  });
}

/** Refuse a hostile-but-valid tool magnitude by name
 * (v426toolmagnitudebounds): dia outside [0.01, 1000] mm, or a
 * consumed stepover outside [0.01, dia_mm]. Builders that never
 * construct a profile (facing/drill/finish on this base) would
 * otherwise fly it; pocket/vcarve-flat direct callers are
 * covered at their entries, everything else at dispatch.
 * Non-positive/non-finite values stay with their existing
 * guards (profile seam, legacy stepover fallback, finish
 * bad_stepover) — see toolMagnitudeProblem. */
function assertToolMagnitude(
  tool: JobTool, stepoverConsumed: boolean, stepoverRequired = false,
): void {
  const problem = toolMagnitudeProblem(tool, { stepoverConsumed, stepoverRequired });
  if (problem) fail("tool_invalid", problem);
}

/** Radius the tool cuts at the tip plane (mm): the radius of the
 * flat at the tip — the largest r with heightAt(r) == 0. Flat R;
 * bull-nose R - rc (the flat middle disc); ball-nose / V-bit /
 * T-slot 0 (no flat at the tip). NOTE: this is NOT radiusAt(0) —
 * the profile's radiusAt returns 0 at z <= 0 by convention (the tip
 * is a point); the flat lives at height 0 over [0, R - rc]. */
export function toolFloorRadiusMm(tool: JobTool): number {
  const profile = toolProfile(tool);
  if (profile.kind === "flat") return profile.radiusMm;
  if (profile.kind === "bull-nose") return profile.radiusMm - (profile.cornerRadiusMm ?? 0);
  return 0;
}

// Effective rough stepdown for a bull-nose tool (V4.17).
//
// A bull-nose rough level leaves a torus ridge at the wall base of
// that level's floor (radial width rc at the floor, tapering to 0 at
// rc above it). The next level's descent clears that ridge iff the
// descent is >= rc — the tool must descend to (ridge height - rc)
// for its radius at the ridge height to reach R — and the finish's
// planar revolution (tip at the floor) clears ridges at heights >= rc
// above the floor, but NOT ridges below rc. So a ridge at height
// H < rc above the floor survives unless a descent of >= rc passes
// below it: every rough step for a bull-nose tool must be >= rc.
// The torus removes less material per unit axial depth than a flat
// tool, so a deeper bull-nose step is gentler than the same step with
// a flat tool — the clamp is safe from a load standpoint. Keyed to
// kind == "bull-nose" only: flat tools (rc == 0) are unchanged, and
// ball-nose roughing is V4.15 finish-layer territory, not pockets.
// Scope is pocket/profile ONLY, by decision (v426bullfacingclamp,
// bullstepdown §4.1): facing and bore fly raw stepdown because
// their final pass sets the envelope regardless of stepdown (see
// buildFacing and the bore helix), so clamping there would
// override the configured axial engagement for no geometry gain.
export function toolEffectiveStepdownMm(tool: JobTool): number {
  const profile = toolProfile(tool);
  if (profile.kind !== "bull-nose") return tool.stepdown_mm;
  return Math.max(tool.stepdown_mm, profile.cornerRadiusMm ?? 0);
}

type PocketRing = { k: number; segs: Seg[] | null; runs: Seg[][]; overcut?: boolean; lobed?: boolean };
export function pocketRings(outer: PocketGeom["outers"][number], wallOff: number, stepover: number, toolR: number, floorR: number = toolR, deeper?: StepDeeperRegion[]): { rings: PocketRing[]; firstFailedD: number | null; filled: boolean; ledges: { x0: number; y0: number; x1: number; y1: number }[]; droppedRuns: string[]; stepOvercut?: { into: string[]; maxMm: number } } {
  const rings: PocketRing[] = [];
  const droppedRuns: string[] = [];
  let firstFailedD: number | null = null;
  // Narrow notches are filled first (see fillNarrowSlots): without
  // it the ring offsets pinch off at the bridge between facing
  // notches and the interior is never cut.
  const { loop: filledLoop, ledges } = fillNarrowSlots(outer.loop, 2 * toolR);
  // `filled` means a slot was actually filled (ledges exist) —
  // the rings must then split into runs outside the ledges.
  // The old test (seg count changed) also fired on a pure
  // collinear merge, which changes no geometry: eight-parts P08
  // (a 5-seg loop whose right side is split into two collinear
  // segments) merged to 4 segs with ledges [], was treated as
  // filled, and its single ring was traversed twice per level
  // (ramp + backward flat) for no reason — the estimator prices
  // it from the notches ([]) as unfilled and cannot see the
  // flag (V4.24 slice 4). A loop whose count changed only by
  // merging collinear segments is not filled.
  const filled = ledges.length > 0;
  const loop = filledLoop;
  // F13: the k=0 ring overcuts the edges shared with a deeper
  // removal region (see stepOvercutOffsets). The variable offset
  // applies to the k=0 ring only; every deeper ring stays uniform.
  // `stepOvercut` is reported only when an overcut actually fires.
  let k0: { segs: Seg[]; ds: number[] } | null = null;
  let stepOvercut: { into: string[]; maxMm: number } | undefined;
  if (deeper && deeper.length) {
    const oc = stepOvercutOffsets(loop, deeper, toolR);
    const ringOff = oc.overcutDepth.map((od) => Math.min(wallOff, od));
    if (ringOff.some((r) => r < wallOff - 1e-9)) {
      k0 = { segs: oc.segs, ds: ringOff.map((r) => -r) };
      stepOvercut = { into: oc.into, maxMm: Math.max(...ringOff.map((r) => wallOff - r)) };
    }
  }
  const islandKeep = (p: Pt): boolean =>
    outer.islands.every((isl) => !pointInLoop(p, isl.pts) && distToLoopExact(p, isl.loop) >= wallOff - 0.01);
  // Run verification (v426walloffboundaryclip): ringIslandGap
  // chords island arcs at 2 deg, so its gap undershoots the
  // exact distance by up to the chord sagitta (0.00228 mm at
  // island r15). A run clipped to exact thr = wallOff - 0.01
  // therefore fails chorded verification whenever thr is
  // below the sagitta (wallOff ~= 0.01), and the 0.25 mm
  // re-clip fails identically — exact-clean runs were
  // dropped whole. Rescue: a run that fails the chorded
  // check is re-verified by dense exact sampling (<= 0.25 mm,
  // the re-clip resolution) against islandKeep's exact rule;
  // only a run that fails both is re-clipped/dropped. Runs
  // the chorded check already passes are untouched.
  const runVerified = (run: Seg[], closedRing = false): boolean => {
    if (ringIslandGap(run, outer.islands, wallOff, closedRing) >= (wallOff - 0.01) - Math.min(1e-9, Math.max(0, (wallOff - 0.01) / 2))) return true; // channelsliver tangency
    // Dense rescue samples gap chords too (chunk M): seg-only
    // sampling would rescue a chord-gouging whole ring.
    const path: Seg[] = [];
    run.forEach((s, i) => {
      path.push(s);
      const next = run[i + 1] ?? (closedRing ? run[0] : undefined);
      if (next) {
        const a = segEnd(s), b = segStart(next);
        if (dist(a, b) > 1e-9) path.push({ kind: "line", p1: a, p2: b });
      }
    });
    for (const s of path) {
      const pts: Pt[] = [];
      if (s.kind === "line") {
        const n = Math.max(1, Math.ceil(segLength(s) / 0.25));
        for (let i = 0; i <= n; i++)
          pts.push({ x: s.p1.x + ((s.p2.x - s.p1.x) * i) / n, y: s.p1.y + ((s.p2.y - s.p1.y) * i) / n });
      } else {
        pts.push(...segPoints(s, Math.max(0.01, Math.min(2, (0.25 / s.r) * (180 / Math.PI)))));
      }
      for (const p of pts) if (!islandKeep(p)) return false;
    }
    return true;
  };
  // Bull-nose floor coverage (V4.17): the rings are traversed at the
  // tip plane, where the tool cuts a disc of radius floorR (R - rc),
  // not the envelope R. Consecutive rings' floor discs overlap iff
  // the pitch is <= 2*floorR, and the innermost ring's disc covers
  // the pocket centre iff the ring sits within floorR of it — the
  // last ring is within one pitch of the collapse point, so pitch
  // <= floorR guarantees both. The cap applies only when 0 < floorR
  // < stepover (flat: floorR == R >= stepover, no change; a zero
  // floorR — ball-nose / V-bit — must never cap, a zero pitch would
  // loop forever).
  const pitch = floorR > 0 && floorR < stepover ? floorR : stepover;
  // The overcut must not replace the sole clearing ring
  // (v426kerfextra, slugcensus §4.3): in a narrow pocket whose
  // k=1 ring collapses, an overcut k=0 ring riding the shared
  // walls leaves the centre strip beyond disc reach standing
  // full depth (kookabus P01 D13.80 slot 60.5x1.6, EM1.00:
  // 969.31 mm³ counted extra, a 0.6-wide strip per loop). The
  // uniform k=0 ring clears such a pocket whole, and the
  // estimator already prices that one ring — so when no inner
  // ring survives and a uniform ring exists, the uniform ring
  // wins and no overcut fires. When an inner ring survives the
  // overcut stands (its disc plus the inner rings cover the
  // interior); when no uniform ring exists either, the overcut
  // ring is the only cut available and stands.
  if (k0 && offsetLoop(loop, -(wallOff + pitch)) === null && offsetLoop(loop, -wallOff) !== null) {
    k0 = null;
    stepOvercut = undefined;
  }
  // Ring-stop rescue (v426genringstopspike): the guarded single
  // offset goes null where a spike/tab/neck pinches (its width
  // drops below 2|d|) even though the body lobe still erodes
  // for many more rings — stopping there left the whole pocket
  // (spike EM6.35: zero rings) or its interior (tab EM6.35:
  // stop at k=1) uncut, while the estimator prices the
  // offsetLoopAll true-contour form. When the single offset is
  // null, fly the offsetLoopAll lobes at that k (one PocketRing
  // per lobe, same k) and stay in lobe form for every deeper
  // ring: past a pinch the single offset can reappear as a
  // spurious shadow ring (spike k=1 single 251.5 mm vs lobe
  // 150.3), so returning to it would gouge the feature walls.
  // offsetLoopAll's fast path returns a legit single offset
  // unchanged, so a resumed march whose deeper rings are whole
  // again flies exactly those rings. Lobes empty is the true
  // collapse (erosion is monotone) — the march stops there,
  // firstFailedD as before. Rings before the first null are
  // untouched: the normal march is byte-identical.
  let lobedMarch = false;
  // Hostile bound: a non-finite offset hangs the offsetter and
  // an inward offset past the bbox half-width is empty by
  // construction (inradius <= min(bw,bh)/2) — neither may invent
  // a ring or burn the split path. Production wallOff/pitch
  // are finite and the march ends well inside the bound.
  let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity;
  for (const p of outer.pts) {
    if (p.x < bx0) bx0 = p.x;
    if (p.x > bx1) bx1 = p.x;
    if (p.y < by0) by0 = p.y;
    if (p.y > by1) by1 = p.y;
  }
  const inwardBound = Math.min(bx1 - bx0, by1 - by0) / 2 + 1;
  for (let k = 0; ; k++) {
    const d = -(wallOff + k * pitch);
    if (!Number.isFinite(d)) { firstFailedD = d; break; }
    let off = k === 0 && k0
      ? offsetLoop({ layer: loop.layer, segs: k0.segs, closed: true }, k0.ds)
      : lobedMarch ? null : offsetLoop(loop, d);
    let overcutRing = k === 0 && k0 !== null && off !== null;
    // F13: if the overcut ring is invalid, fall back to the uniform
    // ring for k=0 — the pocket still cuts, it just does not
    // overcut. An overcut ring can self-intersect around a notch
    // the tool cannot enter (machined POCKET_D5.00: the overcut
    // step lands exactly on the through slot's notch offset, so
    // the ring retraces itself down the step and back up the same
    // line). Never let a failed overcut skip the pocket: without
    // the fallback the whole pocket was dropped as tool_too_large
    // and the job failed validation on two empty-moves operations.
    if (k === 0 && k0 && !off) {
      off = offsetLoop(loop, d);
      if (off) {
        k0 = null;
        stepOvercut = undefined;
        overcutRing = false;
      }
    }
    let offs: Seg[][] | null = off ? [off] : null;
    let lobed = false;
    if (!offs && pitch > 0 && (d >= 0 || -d <= inwardBound)) {
      const lobes = offsetLoopAll(loop, d);
      if (lobes.length) {
        offs = lobes;
        lobed = true;
        lobedMarch = true;
        if (k === 0 && k0) {
          // The overcut and the uniform single both failed; the
          // lobes are the cut, and no overcut fires.
          k0 = null;
          stepOvercut = undefined;
          overcutRing = false;
        }
      }
    }
    if (!offs) { firstFailedD = d; break; }
    for (const off of offs) {
    const thr = wallOff - 0.01;
    const gap = outer.islands.length ? ringIslandGap(off, outer.islands, wallOff, true) : Infinity;
    if (!outer.islands.length || (gap >= thr - Math.min(1e-9, Math.max(0, thr / 2)) && (thr !== 0 || gap > 0))) /* channelsliver tangency float + walloff001clip gap-0-at-thr-0 clips */ {
      rings.push({ k, segs: off, runs: [], ...(overcutRing ? { overcut: true } : {}), ...(lobed ? { lobed: true } : {}) });
    } else {
      // Clip to the island-clear runs. A 1 mm sample step catches
      // any island crossing >= 1 mm wide; each run is then verified
      // against the exact gap, and a run that still violates is
      // re-clipped at 0.25 mm. A run that fails even then is dropped
      // and recorded (never silently) — it can only be a sub-0.25 mm
      // island sliver the tool cannot resolve.
      let runs = clipRing(off, islandKeep, 1);
      const verified: Seg[][] = [];
      for (const run of runs) {
        if (runVerified(run, run === off)) { verified.push(run); continue; }
        const finer = clipRing(run, islandKeep, 0.25);
        for (const r2 of finer) {
          if (runVerified(r2, r2 === off)) verified.push(r2);
          else droppedRuns.push(`ring k=${k} run near island dropped after 0.25 mm re-clip (gap below ${(wallOff - 0.01).toFixed(3)} mm)`);
        }
      }
      if (verified.length) rings.push({ k, segs: null, runs: verified, ...(overcutRing ? { overcut: true } : {}), ...(lobed ? { lobed: true } : {}) });
    }
    }
    if (k > 200) { firstFailedD = d; break; }
  }
  return { rings, firstFailedD, filled, ledges, droppedRuns, ...(stepOvercut ? { stepOvercut } : {}) };
}

// Split a ring (or an open run) into the runs whose samples satisfy
// keep. Dense-sampled, with bisection to the entry/exit crossings
// (see the Kookabus bridge note inside). A run fully inside its
// region is returned unchanged (arcs preserved) — clipping only
// kicks in where the keep test fails. The wrap-merge at the end
// applies only to a CLOSED input ring: for an open run the first
// and last runs are not connected through the start point.
function clipRing(ring: Seg[], keep: (p: Pt) => boolean, stepMm: number): Seg[][] {
  const closed = ring.length > 0 && dist(segEnd(ring[ring.length - 1]), segStart(ring[0])) < 1e-9;
  const dense: Pt[] = [];
  ring.forEach((s, si) => {
    if (s.kind === "line") {
      const len = segLength(s);
      const n = Math.max(1, Math.ceil(len / stepMm));
      for (let i = 0; i < n; i++) {
        const t = i / n;
        dense.push({ x: s.p1.x + (s.p2.x - s.p1.x) * t, y: s.p1.y + (s.p2.y - s.p1.y) * t });
      }
    } else {
      // Arc step (v426clipringclosingarc): arcs were sampled at
      // a fixed 2 degrees, ignoring stepMm, so every arc
      // interval — the closing last-sample -> first-sample
      // interval included — was 2deg of arc (1.984 mm at ring
      // r56.825) at BOTH the first lattice and the 0.25 mm
      // re-clip. An island graze inside one interval returned
      // the whole ring, failed exact verification, re-clipped
      // on the identical lattice, and the ring was dropped
      // whole. Sample arcs at the clip step like lines and gap
      // chords, capped at the old 2deg so small arcs keep
      // byte-identical sampling; the re-clip then truly
      // refines. A non-positive/non-finite radius keeps 2deg
      // and invents no samples.
      const stepDeg = s.r > 0 && Number.isFinite(s.r)
        ? Math.min(2, (stepMm / s.r) * (180 / Math.PI))
        : 2;
      const sp = segPoints(s, stepDeg);
      dense.push(...sp.slice(0, -1));
    }
    // Gap chord (v426clipringgapchord): a gapped ring (a dropped
    // bay arc leaves the join arc's end 6.180 mm from the next
    // segment's start at wallOff = r) flies the chord between
    // consecutive segments, but seg-only sampling never
    // keep-tested the chord interior — an island near the chord
    // with every seg sample keeping returned the whole ring,
    // failed the exact verification, re-clipped identically at
    // 0.25 mm, and the ring was dropped whole instead of
    // clipping at the chord crossings. Sample the chord at the
    // clip step (segment end included, next start excluded —
    // it is the next segment's first sample). Ungapped rings
    // insert nothing and stay byte-identical; an all-keep
    // gapped ring still returns itself unchanged below.
    const next = ring[si + 1];
    if (next) {
      const a = segEnd(s), b = segStart(next);
      const gap = dist(a, b);
      if (gap > 1e-9 && Number.isFinite(gap)) {
        const n = Math.max(1, Math.ceil(gap / stepMm));
        for (let i = 0; i < n; i++) {
          const t = i / n;
          dense.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        }
      }
    }
  });
  // The loop above drops each segment's end point (the next segment's
  // start is the same point) — for an open run the final end point
  // has no next segment, so append it.
  if (!closed && ring.length) dense.push(segEnd(ring[ring.length - 1]));
  const runs: Pt[][] = [];
  let run: Pt[] = [];
  const flush = () => { if (run.length >= 2) runs.push(run); run = []; };
  // Bisect between a failing point a and a passing point b to find
  // the run's entry/exit crossing. Without this a kept window
  // narrower than the sampling step yields a single dense point and
  // is dropped (a run needs >= 2 points) — the Kookabus bridge is
  // 2.48 mm wide at a 2 mm step, so it vanished. The crossings give
  // it entry + sample + exit = a valid run.
  const crossing = (a: Pt, b: Pt): Pt => {
    let lo = a, hi = b;
    for (let i = 0; i < 12; i++) {
      const mid = { x: (lo.x + hi.x) / 2, y: (lo.y + hi.y) / 2 };
      if (keep(mid)) hi = mid; else lo = mid;
    }
    return hi;
  };
  let prev: Pt | null = null;
  let prevKeep = false;
  for (const p of dense) {
    const k = keep(p);
    if (k && !prevKeep) {
      if (prev) run.push(crossing(prev, p));
      run.push(p);
    } else if (k) {
      run.push(p);
    } else if (!k && prevKeep) {
      if (prev) run.push(crossing(p, prev));
      flush();
    }
    prev = p; prevKeep = k;
  }
  flush();
  // The ring is closed: a run split by the start point wraps around.
  if (closed && runs.length > 1 && dense.length > 0 && keep(dense[0]) && keep(dense[dense.length - 1])) {
    const first = runs.shift()!;
    const last = runs.pop()!;
    runs.push([...last, ...first]);
  }
  if (runs.length === 1 && runs[0].length === dense.length) return [ring];
  return runs.map((r) => {
    const segs: Seg[] = [];
    for (let i = 0; i + 1 < r.length; i++) segs.push({ kind: "line", p1: r[i], p2: r[i + 1] });
    return segs;
  });
}

/** Minimum distance from a centre path (a closed ring or an open run
 * of segments) to a ledge rect; 0 if any segment enters a rect.
 * Exact (segment-to-rect), unlike the sampled keep test in ringRuns
 * — a sub-step DROP zone between two samples is invisible to the
 * sampler but not to this check. Arcs are measured exactly against
 * the rect edges (segOutlineSegDist), never chorded: 2deg chording
 * shifted the gap by the sagitta and the sampled-point bbox
 * pre-filter returned Infinity for an arc bulging into the tool
 * disc (v426chordgap). The pre-filter bbox is the true segment
 * bbox (arc cardinal extremes included), so skipping still proves
 * clearance. (V3 ringLedgeGap, ported; V4.24 slice
 * 12g — V3's ledgeDropped recording was not in the V4 port.)
 * Exported for the skip-surfacing tests, which pin the verification
 * primitive the ledge-drop recorder is built on. */
export function ringLedgeGap(segs: Seg[], ledges: { x0: number; y0: number; x1: number; y1: number }[], toolR: number): number {
  if (!segs.length || !ledges.length) return Infinity;
  // True bbox of the segment set: endpoints plus arc cardinal
  // extremes inside the span (a sampled bbox understates the
  // bulge by the sagitta and must not gate the exact check).
  const rb = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const grow = (p: Pt) => {
    rb.x0 = Math.min(rb.x0, p.x); rb.y0 = Math.min(rb.y0, p.y);
    rb.x1 = Math.max(rb.x1, p.x); rb.y1 = Math.max(rb.y1, p.y);
  };
  for (const s of segs) {
    grow(segStart(s)); grow(segEnd(s));
    if (s.kind === "arc") {
      const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
      for (const ang of [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2]) {
        const rel = s.ccw ? norm(ang - s.a0) : norm(s.a0 - ang);
        if (rel <= span) grow({ x: s.c.x + s.r * Math.cos(ang), y: s.c.y + s.r * Math.sin(ang) });
      }
    }
  }
  let md = Infinity;
  for (const ledge of ledges) {
    const dx = Math.max(rb.x0 - ledge.x1, ledge.x0 - rb.x1, 0), dy = Math.max(rb.y0 - ledge.y1, ledge.y0 - rb.y1, 0);
    if (Math.hypot(dx, dy) >= toolR - 0.01) continue;
    const corners = [
      { x: ledge.x0, y: ledge.y0 }, { x: ledge.x1, y: ledge.y0 },
      { x: ledge.x1, y: ledge.y1 }, { x: ledge.x0, y: ledge.y1 },
    ];
    for (const s of segs) {
      if (s.kind === "line") {
        md = Math.min(md, segRectDist(s.p1, s.p2, ledge));
      } else {
        const st = segStart(s);
        if (st.x >= ledge.x0 && st.x <= ledge.x1 && st.y >= ledge.y0 && st.y <= ledge.y1) return 0;
        for (let i = 0; i < 4; i++)
          md = Math.min(md, segOutlineSegDist(corners[i]!, corners[(i + 1) % 4]!, s));
      }
      if (md === 0) return 0;
    }
  }
  return md;
}

/** ringRuns keep index (v426ringrunskeepindex): the filled-notch
 * keep test runs per clipRing dense sample + crossing bisection,
 * and both halves scan regionPts (loopPoints 5-degree chords)
 * whole — keeps x pts quadratic on a dense outline (census:
 * gon2000 dense2000 pipQxe 4.0M, overcut distQxe 2.002M).
 * Inside half: y-bucket edges in pointInLoop's own a=pts[i],
 * b=pts[i-1] order; the toggle condition a.y>p.y !== b.y>p.y is
 * exactly p.y in [min,max), so only bucket + long-edge
 * candidates can toggle, with the verbatim toggle expression —
 * parity xor is order-free. Dist half (overcut only): AABB
 * tree over polygon edges pts[j]->pts[j+1], boolean
 * distToLoop <= tol only, bbox lower-bound prune past
 * tol + margin, verbatim distToSeg leaf, early true.
 * Gates estKeeps>=64 && pts>64 && estKeeps*pts>=262144 per
 * half (below that the verbatim scan beats index build:
 * gon200 base keep 0.3ms vs branch 0.6ms; gon2000 overcut
 * 1093.7 -> 23.7ms); malformed/huge pts,
 * non-finite/negative tol, or a hostile query point keep the
 * verbatim scan each half independently. Ledges stay verbatim
 * (dead by census: 50 ledges = 8208 checks vs pipQxe 40k).
 * One build per ringRuns call; repeat/mutated calls rebuild. */
function ringRunsPtsAdmitted(pts: Pt[]): boolean {
  for (const q of pts) {
    if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.y) ||
      Math.abs(q.x) > 1e7 || Math.abs(q.y) > 1e7) return false;
  }
  return true;
}
function ringRunsInsideIndex(
  pts: Pt[], estKeeps: number,
): ((p: Pt) => boolean) | null {
  if (estKeeps < 64 || pts.length <= 64 || estKeeps * pts.length < 262144 ||
    !ringRunsPtsAdmitted(pts)) return null;
  let y0 = Infinity, y1 = -Infinity;
  for (const q of pts) { y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
  if (!(y1 > y0)) return null;
  const nBuckets = Math.min(512, Math.max(16, Math.floor(Math.sqrt(pts.length)) * 4));
  const h = (y1 - y0) / nBuckets;
  type Edge = { ax: number; ay: number; bx: number; by: number; lo: number; hi: number };
  const buckets: Edge[][] = Array.from({ length: nBuckets }, () => []);
  const always: Edge[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!, b = pts[(i + pts.length - 1) % pts.length]!;
    const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
    if (!(hi > lo)) continue;
    const e: Edge = { ax: a.x, ay: a.y, bx: b.x, by: b.y, lo, hi };
    const b0 = Math.max(0, Math.min(nBuckets - 1, Math.floor((lo - y0) / h)));
    const b1 = Math.max(0, Math.min(nBuckets - 1, Math.floor((hi - y0) / h)));
    if (b1 - b0 > 32) { always.push(e); continue; }
    for (let k = b0; k <= b1; k++) buckets[k]!.push(e);
  }
  return (p: Pt): boolean => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) ||
      Math.abs(p.x) > 1e7 || Math.abs(p.y) > 1e7) return pointInLoop(p, pts);
    let inside = false;
    const scan = (edges: Edge[]): void => {
      for (const e of edges) {
        if (p.y >= e.lo && p.y < e.hi &&
          p.x < ((e.bx - e.ax) * (p.y - e.ay)) / (e.by - e.ay) + e.ax) inside = !inside;
      }
    };
    if (p.y >= y0 && p.y < y1) {
      scan(buckets[Math.min(nBuckets - 1, Math.floor((p.y - y0) / h))]!);
    }
    scan(always);
    return inside;
  };
}
function ringRunsDistIndex(
  pts: Pt[], estKeeps: number, tol: number,
): ((p: Pt) => boolean) | null {
  if (estKeeps < 64 || pts.length <= 64 || estKeeps * pts.length < 262144 ||
    !Number.isFinite(tol) || tol < 0 ||
    !ringRunsPtsAdmitted(pts)) return null;
  const n = pts.length;
  const ex0 = new Float64Array(n), ey0 = new Float64Array(n);
  const ex1 = new Float64Array(n), ey1 = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    const a = pts[j]!, b = pts[(j + 1) % n]!;
    ex0[j] = Math.min(a.x, b.x); ex1[j] = Math.max(a.x, b.x);
    ey0[j] = Math.min(a.y, b.y); ey1[j] = Math.max(a.y, b.y);
  }
  type Node = {
    x0: number; y0: number; x1: number; y1: number;
    left: Node | null; right: Node | null; start: number; end: number;
  };
  const build = (start: number, end: number): Node => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let j = start; j < end; j++) {
      x0 = Math.min(x0, ex0[j]!); y0 = Math.min(y0, ey0[j]!);
      x1 = Math.max(x1, ex1[j]!); y1 = Math.max(y1, ey1[j]!);
    }
    if (end - start <= 8) return { x0, y0, x1, y1, left: null, right: null, start, end };
    const mid = (start + end) >> 1;
    return { x0, y0, x1, y1, left: build(start, mid), right: build(mid, end), start, end };
  };
  const root = build(0, n);
  const prune = tol + 1e-7 + 1e-9 * Math.abs(tol);
  return (p: Pt): boolean => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) ||
      Math.abs(p.x) > 1e7 || Math.abs(p.y) > 1e7) return distToLoop(p, pts) <= tol;
    const stack: Node[] = [root];
    while (stack.length) {
      const node = stack.pop()!;
      const dx = Math.max(node.x0 - p.x, 0, p.x - node.x1);
      const dy = Math.max(node.y0 - p.y, 0, p.y - node.y1);
      if (Math.hypot(dx, dy) > prune) continue;
      if (!node.left) {
        for (let j = node.start; j < node.end; j++) {
          if (distToSeg(p, pts[j]!, pts[(j + 1) % n]!) <= tol) return true;
        }
      } else {
        stack.push(node.left, node.right!);
      }
    }
    return false;
  };
}

export function ringRuns(ring: Seg[], regionPts: Pt[], ledges: { x0: number; y0: number; x1: number; y1: number }[], stepMm: number, toolR: number, overcut = false, boundaryTolMm = 0.01): Seg[][] {
  const distToRect = (p: Pt, r: { x0: number; y0: number; x1: number; y1: number }): number => {
    const dx = Math.max(r.x0 - p.x, 0, p.x - r.x1);
    const dy = Math.max(r.y0 - p.y, 0, p.y - r.y1);
    return Math.hypot(dx, dy);
  };
  // F13: an overcut k=0 ring rides ON the shared boundary, where
  // pointInLoop is ambiguous; points within the boundary tolerance
  // of the outline count as inside, or the filled-loop clip would
  // silently drop the overcut it exists to cut.
  // Dense-sample estimate (clipRing's own sampling: line
  // ceil(len/step), arc 2-degree samples, gap chords) — the
  // index gate; crossing bisections only add keeps.
  let estKeeps = 0;
  if (stepMm > 0 && Number.isFinite(stepMm)) {
    ring.forEach((s, si) => {
      estKeeps += s.kind === "line"
        ? Math.max(1, Math.ceil(segLength(s) / stepMm))
        : Math.max(2, Math.ceil(Math.abs(norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU) / ((2 * Math.PI) / 180)));
      const next = ring[si + 1];
      if (next) {
        const gap = dist(segEnd(s), segStart(next));
        if (gap > 1e-9 && Number.isFinite(gap)) estKeeps += Math.max(1, Math.ceil(gap / stepMm));
      }
    });
    if (!Number.isFinite(estKeeps)) estKeeps = 0;
  }
  const insideIdx = ringRunsInsideIndex(regionPts, estKeeps);
  const distIdx = overcut ? ringRunsDistIndex(regionPts, estKeeps, boundaryTolMm) : null;
  const keep = (p: Pt): boolean =>
    ((insideIdx ? insideIdx(p) : pointInLoop(p, regionPts)) ||
      (overcut && (distIdx ? distIdx(p) : distToLoop(p, regionPts) <= boundaryTolMm))) &&
    ledges.every((r) => distToRect(p, r) >= toolR - 0.01);
  return clipRing(ring, keep, stepMm);
}

/** Adaptive clearing morph spiral (v428adaptiveclear, ADa):
 * outside-in constant-engagement clearing. Rings are the
 * offset rings at pitch = engagement (outer -> inner); the
 * path traverses the wall ring, then morphs continuously
 * inward — point k of each turn interpolates between
 * segment-corresponding points of successive rings — and
 * finishes with the innermost ring. No ring-to-ring feed
 * jumps, no corner step-over spike: radial engagement is
 * the pitch everywhere, bounded by the named engagement
 * parameter. Measured (material-arc, full-depth samples):
 * square 60x40 EM6.35 max 105deg/mean 77 at pitch 2.54 vs
 * conventional rings 130/83; circle D60 EM12.70 max 85/56
 * at pitch 5.08 vs 145/65; ~+10% path at the same pitch.
 * Centre-out morph measured engagement-worse (narrow core)
 * and is not used. Returns null when ring segment topology
 * changes between rings (L-shape concave corner: seg counts
 * differ) — the caller falls back to conventional rings by
 * name, never silently. Points are feed-line vertices;
 * spacing bounds chord deviation, the caller verifies every
 * point/midpoint keeps the wall offset. */
export function adaptiveMorphPoints(
  rings: Seg[][], spacingMm: number,
): { points: Pt[]; turnPoints: number } | null {
  if (rings.length < 2) return null;
  const outer = rings[0]!;
  if (!rings.every((r) =>
    r.length === outer.length &&
    r.every((seg, i) => seg.kind === outer[i]!.kind))) return null;
  let counts = outer.map((seg) =>
    Math.max(4, Math.ceil(segLength(seg) / spacingMm)));
  let turnPoints = counts.reduce((a, b) => a + b, 0);
  // Bound total vertices on huge pockets: coarsen spacing
  // (wall-offset verification in the caller still guards
  // gouge; pitch/coverage are unchanged).
  while (turnPoints * (rings.length + 1) > 120000 && turnPoints > 64) {
    counts = counts.map((c) => Math.max(2, Math.floor(c / 2)));
    turnPoints = counts.reduce((a, b) => a + b, 0);
  }
  const sample = (seg: Seg, t: number): Pt => {
    if (seg.kind === "line")
      return {
        x: seg.p1.x + (seg.p2.x - seg.p1.x) * t,
        y: seg.p1.y + (seg.p2.y - seg.p1.y) * t,
      };
    const span = norm(seg.ccw ? seg.a1 - seg.a0 : seg.a0 - seg.a1) || TAU;
    const a = seg.a0 + (seg.ccw ? span : -span) * t;
    return { x: seg.c.x + seg.r * Math.cos(a), y: seg.c.y + seg.r * Math.sin(a) };
  };
  const ringPts = rings.map((segs) => {
    const pts: Pt[] = [];
    segs.forEach((seg, i) => {
      for (let k = 0; k < counts[i]!; k++) pts.push(sample(seg, k / counts[i]!));
    });
    pts.push(pts[0]!);
    return pts;
  });
  const points: Pt[] = [...ringPts[0]!];
  for (let i = 1; i < ringPts.length; i++)
    for (let k = 1; k <= turnPoints; k++) {
      const t = k / turnPoints;
      points.push({
        x: ringPts[i - 1]![k]!.x + (ringPts[i]![k]!.x - ringPts[i - 1]![k]!.x) * t,
        y: ringPts[i - 1]![k]!.y + (ringPts[i]![k]!.y - ringPts[i - 1]![k]!.y) * t,
      });
    }
  points.push(...ringPts[ringPts.length - 1]!.slice(1));
  return { points, turnPoints };
}

/** Corner-only rest runs (v428restcorneronly, REc): the
 * runs of a rest finish wall contour whose disc cuts
 * stock the rough tool's disc sweep did not cover —
 * exact disc-coverage test against the rough wall-ring
 * centre path (below). Along a straight wall the rest
 * disc is a subset of the rough sweep (tangent), and
 * only near a corner tighter than the rough radius, a
 * step, or a notch slot the rough tool cannot enter
 * does the disc reach uncovered stock — the wedge the
 * rest pass exists to clear.
 * Runs extend REST_CORNER_ENTRY_EXT_MM along the contour
 * at both ends so entry/exit columns sit in cleared
 * stock. Returns the runs as contour polylines, or null
 * with a named reason when the whole contour must fly
 * instead (rough contour underivable, no uncovered run
 * derived, or corner runs costing more motion than the
 * whole helical+planar contour — deep narrow pocket).
 * The whole contour is always safe: it is the REa form. */
function restCornerRuns(
  contour: Seg[],
  roughContours: Seg[][],
  insideVoid: (q: Pt) => boolean,
  roughR: number,
  toolR: number,
  depthMm: number,
  feedMmS: number,
  plungeMmS: number,
): { runs: Pt[][]; runLenMm: number; contourLenMm: number } | { runs: null; reason: string } {
  const contourLenMm = contourLength(contour);
  if (roughContours.length === 0)
    return { runs: null, reason: "rough contour underivable" };
  const step = 0.25;
  const pts: Pt[] = [];
  for (const s of contour) {
    const len = segLength(s);
    const n = Math.max(1, Math.ceil(len / step));
    for (let i = 0; i < n; i++) {
      const t = i / n;
      if (s.kind === "line") {
        pts.push({
          x: s.p1.x + (s.p2.x - s.p1.x) * t,
          y: s.p1.y + (s.p2.y - s.p1.y) * t,
        });
      } else {
        const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
        const a = s.a0 + (s.ccw ? span : -span) * t;
        pts.push({ x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) });
      }
    }
  }
  if (pts.length < 4) return { runs: null, reason: "contour too short" };
  // Rough contours are the rough tool's actual wall-ring
  // centre path (pocketRings k=0 at roughR for outer
  // loops): a single offsetLoop can self-intersect through
  // a narrow notch finger and read as covered where the
  // rough disc never entered (kookabus P01 slots: extra
  // 320 mm3 left; offsetLoopAll's fast path returns that
  // same single offset when its midpoints validate).
  // Exact disc-coverage keep test: a rest centre point
  // flies when some point of its disc inside the pocket
  // void lies outside the rough disc sweep (distance to
  // the rough centre path > roughR). The centre-distance
  // form (dist > roughR-restR) missed wedges where the
  // rough ring is clipped at a step/notch (kookabus P01:
  // sim extra 320-334 mm3 left by both offset forms).
  // Disc boundary sampled at 24 angles; along a straight
  // wall the wall-side sample sits exactly roughR from
  // the rough path (tangent, covered).
  const roughLoops = roughContours.map((rc) => ({ segs: rc }) as Loop);
  const distToRough = (q: Pt): number =>
    Math.min(...roughLoops.map((rc) => distToLoopExact(q, rc)));
  const keep = pts.map((p) => {
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * TAU;
      const q = {
        x: p.x + toolR * Math.cos(a),
        y: p.y + toolR * Math.sin(a),
      };
      if (insideVoid(q) && distToRough(q) > roughR + 0.01) return true;
    }
    return false;
  });
  if (!keep.some(Boolean))
    // Fully covered contour: a convex island contour (the
    // rough disc reaches its corners tangent, no wedge) or
    // a rounded loop. No run flies for this contour — that
    // is the corner-only point, named by the caller.
    return { runs: [], runLenMm: 0, contourLenMm };
  if (keep.every(Boolean))
    return { runs: null, reason: "whole contour uncovered" };
  // Extend keep ranges by the entry extension along the
  // contour (wrap-aware), then collect contiguous runs.
  const extIdx = Math.max(1, Math.round(REST_CORNER_ENTRY_EXT_MM / step));
  const ext = keep.slice();
  for (let i = 0; i < pts.length; i++) {
    if (!keep[i]) continue;
    for (let k = 1; k <= extIdx; k++) {
      ext[(i + k) % pts.length] = true;
      ext[(i - k + pts.length) % pts.length] = true;
    }
  }
  if (ext.every(Boolean))
    return { runs: null, reason: "corner runs cover the whole contour" };
  // Rotate to start at a non-extended point so runs do not
  // wrap the array seam.
  const start = ext.findIndex((v) => !v);
  const runs: Pt[][] = [];
  let run: Pt[] = [];
  for (let k = 0; k < pts.length; k++) {
    const i = (start + k) % pts.length;
    if (ext[i]) run.push(pts[i]!);
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  }
  if (run.length) runs.push(run);
  const valid = runs.filter((r) => r.length >= 2);
  if (valid.length === 0)
    return { runs: null, reason: "no uncovered corner run derived" };
  let runLenMm = 0;
  for (const r of valid)
    for (let i = 1; i < r.length; i++) runLenMm += dist(r[i - 1]!, r[i]!);
  // Motion choice: corner runs (plunge per run + one
  // planar pass) vs whole contour (helical + planar).
  // The estimator caps at the whole-contour price, so the
  // generator must not fly the pricier form.
  if (feedMmS > 0 && plungeMmS > 0 && depthMm > 0) {
    const cornerMotion =
      valid.length * (depthMm / plungeMmS) + runLenMm / feedMmS;
    const wholeMotion =
      (Math.hypot(contourLenMm, depthMm) + contourLenMm) / feedMmS;
    if (cornerMotion >= wholeMotion)
      return {
        runs: null,
        reason: "whole contour cheaper than corner runs",
      };
  }
  return { runs: valid, runLenMm, contourLenMm };
}

/** Disc-safe centre keep (v428em1cavityrest): the tool
 * centre stays inside the pocket void and at least
 * toolR-0.01 from every boundary (outer wall + islands),
 * so the disc never gouges wall or island. Island
 * contours offset outward by wallOff fly unclipped today
 * and cross the wall/other islands wherever the passage
 * is narrower than the tool (kookabus cavity bulk
 * EM9.53: centre 0.005 mm from the boundary, rib
 * destroyed) — the rings are island-clipped
 * (pocketRings), the contour pass was not. Clipping to
 * disc-safe runs is byte-identical where the contour
 * already is disc-safe (clipRing returns it whole). */
function discSafeKeep(
  outer: PocketGeom["outers"][number],
  toolR: number,
): (p: Pt) => boolean {
  const thr = toolR - 0.01;
  return (p: Pt): boolean =>
    pointInLoop(p, outer.pts) &&
    distToLoopExact(p, outer.loop) >= thr &&
    outer.islands.every(
      (isl) => !pointInLoop(p, isl.pts) && distToLoopExact(p, isl.loop) >= thr,
    );
}

/** Clip a contour to its disc-safe runs (1 mm lattice,
 * exact-sample verified, 0.25 mm re-clip — the
 * pocketRings island pattern). Returns [contour] whole
 * when already disc-safe. */
function clipDiscSafe(
  contour: Seg[],
  outer: PocketGeom["outers"][number],
  toolR: number,
): Seg[][] {
  if (!outer.islands.length) return [contour];
  const keep = discSafeKeep(outer, toolR);
  const verified = (run: Seg[]): boolean => {
    for (const s of run) {
      const len = segLength(s);
      const n = Math.max(1, Math.ceil(len / 0.25));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const p = s.kind === "line"
          ? { x: s.p1.x + (s.p2.x - s.p1.x) * t, y: s.p1.y + (s.p2.y - s.p1.y) * t }
          : {
              x: s.c.x + s.r * Math.cos(s.a0 + (norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU) * (s.ccw ? t : -t)),
              y: s.c.y + s.r * Math.sin(s.a0 + (norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU) * (s.ccw ? t : -t)),
            };
        if (!keep(p)) return false;
      }
    }
    return true;
  };
  const out: Seg[][] = [];
  for (const run of clipRing(contour, keep, 1)) {
    if (run === contour || verified(run)) { out.push(run); continue; }
    for (const r2 of clipRing(run, keep, 0.25)) {
      if (verified(r2)) out.push(r2);
    }
  }
  return out;
}

/** Cavity rest runs (v428em1cavityrest): the rest tool's
 * ring/contour runs whose disc cuts stock the bulk
 * tool's centre-path sweep did not cover — exact disc
 * coverage against the bulk centre path (bulk rings at
 * bulk stepover + disc-safe-clipped bulk island
 * contours, the path the bulk entry flies), the
 * restcorneronly keep test generalized from wall
 * contour to clearing rings: a rest centre flies when
 * some point of its disc inside the void lies farther
 * than bulkR from every bulk centre segment. Along a
 * straight wall the rest disc is a subset of the bulk
 * sweep and the run drops; in a passage narrower than
 * the bulk disc no bulk centre enters and the run
 * stands. Returns runs + lengths for the entry note. */
function cavityRestRuns(
  outer: PocketGeom["outers"][number],
  restItems: Seg[][],
  bulkR: number,
  bulkStepover: number,
  toolR: number,
): { runs: Seg[][]; runLenMm: number; totalLenMm: number } {
  // Bulk centre path segments (arcs chorded at <=1 mm).
  const bulkSegs: [number, number, number, number][] = [];
  const addPath = (segs: Seg[]) => {
    for (const s of segs) {
      const all = segPoints(
        s,
        s.kind === "line"
          ? 5
          : Math.max(0.5, Math.min(10, (1 / Math.max(s.r, 0.1)) * (180 / Math.PI))),
      );
      for (let i = 0; i + 1 < all.length; i++) {
        bulkSegs.push([all[i]!.x, all[i]!.y, all[i + 1]!.x, all[i + 1]!.y]);
      }
    }
  };
  const bulkRings = pocketRings(outer, bulkR, bulkStepover, bulkR);
  for (const item of bulkRings.rings) {
    if (item.segs) addPath(item.segs);
    else for (const run of item.runs) addPath(run);
  }
  for (const isl of outer.islands) {
    const ic = offsetLoop(cleanLoop(isl.loop), bulkR);
    if (!ic) continue;
    for (const run of clipDiscSafe(ic, outer, bulkR)) addPath(run);
  }
  // Bucket index: segments inserted into every cell their
  // bbox expanded by bulkR+0.02 overlaps.
  const cell = Math.max(bulkR + toolR, 2);
  const buckets = new Map<string, [number, number, number, number][]>();
  const reach = bulkR + 0.02;
  for (const s of bulkSegs) {
    const cx0 = Math.floor((Math.min(s[0], s[2]) - reach) / cell);
    const cx1 = Math.floor((Math.max(s[0], s[2]) + reach) / cell);
    const cy0 = Math.floor((Math.min(s[1], s[3]) - reach) / cell);
    const cy1 = Math.floor((Math.max(s[1], s[3]) + reach) / cell);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const k = `${cx},${cy}`;
        let arr = buckets.get(k);
        if (!arr) buckets.set(k, (arr = []));
        arr.push(s);
      }
    }
  }
  const distToBulk = (q: Pt): number => {
    const cand = buckets.get(
      `${Math.floor(q.x / cell)},${Math.floor(q.y / cell)}`,
    ) ?? [];
    let d = Infinity;
    for (const [ax, ay, bx, by] of cand) {
      const dx = bx - ax, dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0
        ? Math.max(0, Math.min(1, ((q.x - ax) * dx + (q.y - ay) * dy) / l2))
        : 0;
      d = Math.min(d, Math.hypot(q.x - (ax + t * dx), q.y - (ay + t * dy)));
      if (d <= bulkR) break;
    }
    return d;
  };
  const insideVoid = (q: Pt): boolean =>
    pointInLoop(q, outer.pts) &&
    outer.islands.every((isl) => !pointInLoop(q, isl.pts));
  const keep = (p: Pt): boolean => {
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * TAU;
      const q = { x: p.x + toolR * Math.cos(a), y: p.y + toolR * Math.sin(a) };
      if (insideVoid(q) && distToBulk(q) > bulkR + 0.01) return true;
    }
    return false;
  };
  const runs: Seg[][] = [];
  let runLenMm = 0, totalLenMm = 0;
  for (const item of restItems) {
    totalLenMm += contourLength(item);
    for (const run of clipRing(item, keep, 1)) {
      runs.push(run);
      runLenMm += contourLength(run);
    }
  }
  return { runs, runLenMm, totalLenMm };
}

/** Trochoidal slot (v428trochoidalslot): measured
 * looping centre path (radius (width-dia)/2, pitch
 * advance per revolution, radial engagement = actual
 * pitch) + wall finish contour per level, recorded
 * endmill only. Slot rects derive from the flown
 * loops (layout/mirror frame), validated against the
 * record; a hostile record, substituted tool,
 * adaptive/generic plan, or clamp/neighbour over the
 * slot refuses by name. */
function buildTrochoidalSlot(
  layer: JobLayer, plan: PlanLayer, tool: JobTool,
  clearanceZ: number, loops: Loop[], zTop: number, zBot: number,
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  const checked = validateTrochoidalSlotRecord(
    (layer.est as { trochoidalslot?: unknown } | undefined)?.trochoidalslot);
  if ("error" in checked) {
    fail("trochoidalslot_record_missing",
      `trochoidalslot layer ${layer.layer} carries no usable est.trochoidalslot record (${checked.error}) — refusing to guess the loops; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (tool.kind !== "endmill" ||
      Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.05) {
    fail("trochoidalslot_tool_mismatch",
      `trochoidalslot layer ${layer.layer} was classified for a recorded endmill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is kind ${tool.kind} dia ${tool.dia_mm} mm — never substituted`);
  }
  if ((plan.kind !== "rough" && plan.kind !== "endmill") ||
      (plan.allowance_mm ?? 0) > 0 ||
      (plan as { clearing?: unknown }).clearing !== undefined) {
    fail("trochoidalslot_plan_mismatch",
      `trochoidalslot layer ${layer.layer} plan kind ${plan.kind} allowance ${plan.allowance_mm} clearing ${JSON.stringify((plan as { clearing?: unknown }).clearing)} is not the measured trochoidal rough — generic/adaptive/finish clearing never substitutes; re-plan from the STEP`);
  }
  if (Math.abs(layer.cut_depth - rec.slot_depth_mm) > 0.05 ||
      Math.abs(layer.start_depth) > 0.05 ||
      Math.abs((zTop - zBot) - rec.slot_depth_mm) > 0.05) {
    fail("trochoidalslot_record_mismatch",
      `trochoidalslot layer ${layer.layer}: start/cut ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.slot_depth_mm} mm — refusing to fly guessed loops; re-plan from the STEP`);
  }
  const rects = loops
    .filter((lp) => lp.closed)
    .map((lp) => {
      const pts = loopPoints(lp);
      return [
        Math.min(...pts.map((p) => p.x)), Math.min(...pts.map((p) => p.y)),
        Math.max(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.y)),
      ] as [number, number, number, number];
    })
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (rects.length !== rec.slots_mm.length) {
    fail("trochoidalslot_slots_mismatch",
      `trochoidalslot layer ${layer.layer} carries ${rects.length} slot loops but the record measured ${rec.slots_mm.length} slots — refusing to guess which slots fly`);
  }
  const want = [...rec.slots_mm].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]!;
    const w = Math.min(r[2] - r[0], r[3] - r[1]);
    const len = Math.max(r[2] - r[0], r[3] - r[1]);
    const ww = Math.min(want[i]![2] - want[i]![0], want[i]![3] - want[i]![1]);
    const wl = Math.max(want[i]![2] - want[i]![0], want[i]![3] - want[i]![1]);
    if (Math.abs(w - rec.slot_width_mm) > 0.05 ||
        Math.abs(w - ww) > 0.05 || Math.abs(len - wl) > 0.05 ||
        (rec.edge === "top" &&
          r.some((v, k) => Math.abs(v - want[i]![k]!) > 0.05))) {
      fail("trochoidalslot_slots_mismatch",
        `trochoidalslot layer ${layer.layer} slot loop (${r.join(",")}) does not match the record slot (${want[i]!.join(",")}) width ${rec.slot_width_mm} mm — re-plan from the STEP`);
    }
    for (const ko of ctx?.keepOuts ?? []) {
      if (ko.pts.some((pt) =>
        pt.x > r[0] && pt.x < r[2] && pt.y > r[1] && pt.y < r[3])) {
        fail("trochoidalslot_neighbour_collision",
          `trochoidalslot layer ${layer.layer}: neighbour part ${ko.name} stands inside the slot (${r.join(",")}) — move the parts apart or hand-cut the slot`);
      }
    }
    for (const cl of ctx?.clamps ?? []) {
      if (cl.x + cl.w / 2 > r[0] && cl.x - cl.w / 2 < r[2] &&
          cl.y + cl.d / 2 > r[1] && cl.y - cl.d / 2 < r[3]) {
        fail("trochoidalslot_clamp_collision",
          `trochoidalslot layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands over the slot (${r.join(",")}) — move the clamp in guides or hand-cut the slot`);
      }
    }
  }
  const entries: ToolpathEntry[] = [];
  const rt = rec.tool_dia_mm / 2;
  const rc = rec.loop_radius_mm;
  const SEG = 16;
  for (let li = 0; li < rec.level_count; li++) {
    const levelZ = li === rec.level_count - 1
      ? zBot
      : zTop - rec.actual_stepdown_mm * (li + 1);
    const prevZ = zTop - rec.actual_stepdown_mm * li;
    const entry: ToolpathEntry = {
      operation: "pocket", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s,
      spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: li },
      z_mm: r3(levelZ), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [],
      notes: li === 0 ? [
        `trochoidalslot trochoidal slot milling: slot ` +
        `${rec.slot_length_mm}x${rec.slot_width_mm} depth ` +
        `${rec.slot_depth_mm} mm, ${rec.loop_count} loops radius ` +
        `${rec.loop_radius_mm} mm at pitch ${rec.actual_pitch_mm} mm, ` +
        `radial engagement ${rec.engagement_mm} mm = ` +
        `${rec.engagement_pct.toFixed(1)}% of tool dia vs full-width ` +
        `slot 100% (reduction ${rec.engagement_reduction_pct.toFixed(1)} ` +
        `points), ${rec.level_count} levels at stepdown ` +
        `${rec.actual_stepdown_mm} mm plus wall finish contour, ` +
        `recorded endmill dia ${rec.tool_dia_mm} mm` +
        (rec.edge === "bottom"
          ? ", side-B bottom slot in the flipped frame" : ""),
      ] : [],
    };
    for (const r of rects) {
      const alongX = (r[2] - r[0]) >= (r[3] - r[1]);
      const len = alongX ? r[2] - r[0] : r[3] - r[1];
      const wid = alongX ? r[3] - r[1] : r[2] - r[0];
      const loopsN = trochoidalslotLoops(len, wid, rec.pitch_mm);
      const c0 = (alongX ? r[0] : r[1]) + wid / 2;
      const tc = alongX ? (r[1] + r[3]) / 2 : (r[0] + r[2]) / 2;
      const pt = (along: number, trans: number): [number, number] =>
        alongX ? [along, trans] : [trans, along];
      const loopPt = (centre: number, theta: number): [number, number] =>
        pt(centre + rc * Math.cos(theta), tc + rc * Math.sin(theta));
      const [sx, sy] = loopPt(c0, 0);
      entry.moves.push(mvRapid(sx, sy, clearanceZ));
      entry.moves.push(mvFeed(sx, sy, prevZ));
      // Helical entry revolution at the first centre.
      for (let i = 1; i <= SEG; i++) {
        const [x, y] = loopPt(c0, (i / SEG) * 2 * Math.PI);
        entry.moves.push(mvFeed(
          x, y, prevZ + ((levelZ - prevZ) * i) / SEG));
      }
      // Trochoid: centre advances actual pitch per rev.
      const revs = loopsN.count - 1;
      const steps = revs * SEG;
      for (let i = 1; i <= steps; i++) {
        const theta = (i / SEG) * 2 * Math.PI;
        const centre = c0 + loopsN.actualPitchMm * (i / SEG);
        const [x, y] = loopPt(centre, theta);
        entry.moves.push(mvFeed(x, y, levelZ));
      }
      // Wall finish contour, centre inset tool radius.
      const corners: [number, number][] = [
        [r[0] + rt, r[1] + rt], [r[2] - rt, r[1] + rt],
        [r[2] - rt, r[3] - rt], [r[0] + rt, r[3] - rt],
      ];
      entry.moves.push(mvFeed(corners[0]![0], corners[0]![1], levelZ));
      for (let i = 1; i <= 4; i++) {
        const c = corners[i % 4]!;
        entry.moves.push(mvFeed(c[0], c[1], levelZ));
      }
      entry.moves.push(mvRapid(
        corners[0]![0], corners[0]![1], clearanceZ));
    }
    entries.push(entry);
  }
  return entries;
}

/** Ramp entry (v428rampentry): measured ramp along
 * the wall ring at the recorded angle (entry run
 * actual_stepdown / tan(angle) per level), ramp
 * segment flattened, then concentric clearing rings
 * at the recorded stepover, recorded endmill only.
 * Pocket rects derive from the flown loops (layout/
 * mirror frame), validated against the record; a
 * hostile record, substituted tool, adaptive/generic
 * plan, or clamp/neighbour over the pocket refuses
 * by name. */
function buildRampEntry(
  layer: JobLayer, plan: PlanLayer, tool: JobTool,
  clearanceZ: number, loops: Loop[], zTop: number, zBot: number,
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  const checked = validateRampEntryRecord(
    (layer.est as { rampentry?: unknown } | undefined)?.rampentry);
  if ("error" in checked) {
    fail("rampentry_record_missing",
      `rampentry layer ${layer.layer} carries no usable est.rampentry record (${checked.error}) — refusing to guess the entry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (tool.kind !== "endmill" ||
      Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.05) {
    fail("rampentry_tool_mismatch",
      `rampentry layer ${layer.layer} was classified for a recorded endmill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is kind ${tool.kind} dia ${tool.dia_mm} mm — never substituted`);
  }
  if ((plan.kind !== "rough" && plan.kind !== "endmill") ||
      (plan.allowance_mm ?? 0) > 0 ||
      (plan as { clearing?: unknown }).clearing !== undefined) {
    fail("rampentry_plan_mismatch",
      `rampentry layer ${layer.layer} plan kind ${plan.kind} allowance ${plan.allowance_mm} clearing ${JSON.stringify((plan as { clearing?: unknown }).clearing)} is not the measured ramp-entry rough — generic/adaptive/finish clearing never substitutes; re-plan from the STEP`);
  }
  if (Math.abs(layer.cut_depth - rec.pocket_depth_mm) > 0.05 ||
      Math.abs(layer.start_depth) > 0.05 ||
      Math.abs((zTop - zBot) - rec.pocket_depth_mm) > 0.05) {
    fail("rampentry_record_mismatch",
      `rampentry layer ${layer.layer}: start/cut ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.pocket_depth_mm} mm — refusing to fly a guessed entry; re-plan from the STEP`);
  }
  const rects = loops
    .filter((lp) => lp.closed)
    .map((lp) => {
      const pts = loopPoints(lp);
      return [
        Math.min(...pts.map((p) => p.x)), Math.min(...pts.map((p) => p.y)),
        Math.max(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.y)),
      ] as [number, number, number, number];
    })
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (rects.length !== rec.pockets_mm.length) {
    fail("rampentry_pockets_mismatch",
      `rampentry layer ${layer.layer} carries ${rects.length} pocket loops but the record measured ${rec.pockets_mm.length} pockets — refusing to guess which pockets fly`);
  }
  const want = [...rec.pockets_mm].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]!;
    const w = Math.min(r[2] - r[0], r[3] - r[1]);
    const len = Math.max(r[2] - r[0], r[3] - r[1]);
    const ww = Math.min(want[i]![2] - want[i]![0], want[i]![3] - want[i]![1]);
    const wl = Math.max(want[i]![2] - want[i]![0], want[i]![3] - want[i]![1]);
    if (Math.abs(w - rec.pocket_width_mm) > 0.05 ||
        Math.abs(w - ww) > 0.05 || Math.abs(len - wl) > 0.05 ||
        (rec.edge === "top" &&
          r.some((v, k) => Math.abs(v - want[i]![k]!) > 0.05))) {
      fail("rampentry_pockets_mismatch",
        `rampentry layer ${layer.layer} pocket loop (${r.join(",")}) does not match the record pocket (${want[i]!.join(",")}) width ${rec.pocket_width_mm} mm — re-plan from the STEP`);
    }
    for (const ko of ctx?.keepOuts ?? []) {
      if (ko.pts.some((pt) =>
        pt.x > r[0] && pt.x < r[2] && pt.y > r[1] && pt.y < r[3])) {
        fail("rampentry_neighbour_collision",
          `rampentry layer ${layer.layer}: neighbour part ${ko.name} stands inside the pocket (${r.join(",")}) — move the parts apart or hand-cut the pocket`);
      }
    }
    for (const cl of ctx?.clamps ?? []) {
      if (cl.x + cl.w / 2 > r[0] && cl.x - cl.w / 2 < r[2] &&
          cl.y + cl.d / 2 > r[1] && cl.y - cl.d / 2 < r[3]) {
        fail("rampentry_clamp_collision",
          `rampentry layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands over the pocket (${r.join(",")}) — move the clamp in guides or hand-cut the pocket`);
      }
    }
  }
  // Rectangular ring as an arclength-parameterised
  // loop (CCW from the min corner): pointAt(s) and
  // emitAlong walk corners + subdivisions so the
  // ramp descends exactly entry_length_mm of travel.
  type Ring = { x0: number; y0: number; x1: number; y1: number;
    w: number; h: number; perim: number };
  const ringOf = (r: [number, number, number, number], inset: number): Ring => {
    const x0 = r[0] + inset;
    const y0 = r[1] + inset;
    const x1 = r[2] - inset;
    const y1 = r[3] - inset;
    const w = x1 - x0;
    const h = y1 - y0;
    return { x0, y0, x1, y1, w, h, perim: 2 * (w + h) };
  };
  const pointAt = (g: Ring, s: number): [number, number] => {
    let t = ((s % g.perim) + g.perim) % g.perim;
    if (t < g.w) return [g.x0 + t, g.y0];
    t -= g.w;
    if (t < g.h) return [g.x1, g.y0 + t];
    t -= g.h;
    if (t < g.w) return [g.x1 - t, g.y1];
    t -= g.w;
    return [g.x0, g.y1 - t];
  };
  const emitAlong = (
    entry: ToolpathEntry, g: Ring, s0: number, len: number,
    zAt: (offset: number) => number, stepMm: number,
    breaks: number[] = [],
  ): [number, number] => {
    const offsets = new Set<number>([len]);
    // Exact breakpoints (the ramp foot at the entry
    // run) so descending travel measures the entry
    // run, never a subdivision past it.
    for (const b of breaks) {
      if (b > 1e-9 && b < len - 1e-9) offsets.add(b);
    }
    for (const corner of [0, g.w, g.w + g.h, 2 * g.w + g.h]) {
      let off = ((corner - s0) % g.perim + g.perim) % g.perim;
      if (off < 1e-9) off = g.perim;
      if (off < len - 1e-9) offsets.add(off);
      if (off + g.perim < len - 1e-9) offsets.add(off + g.perim);
    }
    if (Number.isFinite(stepMm)) {
      for (let off = stepMm; off < len - 1e-9; off += stepMm) {
        offsets.add(off);
      }
    }
    let last: [number, number] = pointAt(g, s0);
    for (const off of [...offsets].sort((a, b) => a - b)) {
      const [x, y] = pointAt(g, s0 + off);
      entry.moves.push(mvFeed(x, y, zAt(off)));
      last = [x, y];
    }
    return last;
  };
  const closestOnRing = (
    g: Ring, px: number, py: number,
  ): { x: number; y: number; s: number } => {
    let qx = Math.max(g.x0, Math.min(px, g.x1));
    let qy = Math.max(g.y0, Math.min(py, g.y1));
    if (qx > g.x0 && qx < g.x1 && qy > g.y0 && qy < g.y1) {
      // Inside the ring bounds: snap to nearest edge.
      const d = [qy - g.y0, g.x1 - qx, g.y1 - qy, qx - g.x0];
      const m = Math.min(...d);
      if (m === d[0]) qy = g.y0;
      else if (m === d[1]) qx = g.x1;
      else if (m === d[2]) qy = g.y1;
      else qx = g.x0;
    }
    let s: number;
    if (Math.abs(qy - g.y0) < 1e-9 && qx < g.x1) s = qx - g.x0;
    else if (Math.abs(qx - g.x1) < 1e-9 && qy < g.y1) s = g.w + (qy - g.y0);
    else if (Math.abs(qy - g.y1) < 1e-9 && qx > g.x0) s = g.w + g.h + (g.x1 - qx);
    else s = 2 * g.w + g.h + (g.y1 - qy);
    return { x: qx, y: qy, s };
  };
  const entries: ToolpathEntry[] = [];
  const insets = rampentryRingInsets(
    rec.pocket_width_mm, rec.tool_dia_mm, rec.stepover_mm);
  for (let li = 0; li < rec.level_count; li++) {
    const levelZ = li === rec.level_count - 1
      ? zBot
      : zTop - rec.actual_stepdown_mm * (li + 1);
    const prevZ = zTop - rec.actual_stepdown_mm * li;
    const entry: ToolpathEntry = {
      operation: "pocket", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s,
      spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: li },
      z_mm: r3(levelZ), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [],
      notes: li === 0 ? [
        `rampentry ramp entry: pocket ` +
        `${rec.pocket_length_mm}x${rec.pocket_width_mm} depth ` +
        `${rec.pocket_depth_mm} mm, ramp angle ${rec.angle_deg} deg ` +
        `over entry run ${rec.entry_length_mm} mm per level along ` +
        `the wall ring (perimeter ${rec.ring_perimeter_mm} mm), ` +
        `${rec.level_count} levels at stepdown ` +
        `${rec.actual_stepdown_mm} mm, ${rec.ring_count} clearing ` +
        `rings at stepover ${rec.stepover_mm} mm, axial engagement ` +
        `${rec.axial_per_dia_mm} mm per tool-dia of travel vs ` +
        `plunge ${rec.plunge_angle_deg} deg (reduction ` +
        `${rec.angle_reduction_deg} deg), recorded endmill dia ` +
        `${rec.tool_dia_mm} mm` +
        (rec.edge === "bottom"
          ? ", side-B bottom pocket in the flipped frame" : ""),
      ] : [],
    };
    for (const r of rects) {
      const wall = ringOf(r, insets[0]!);
      const [sx, sy] = pointAt(wall, 0);
      entry.moves.push(mvRapid(sx, sy, clearanceZ));
      entry.moves.push(mvFeed(sx, sy, prevZ));
      // Ramp entry: descend one actual stepdown over
      // the recorded entry run along the wall ring at
      // the recorded angle, then flat around the ring.
      emitAlong(entry, wall, 0, wall.perim,
        (off) => off <= rec.entry_length_mm
          ? prevZ + ((levelZ - prevZ) * off) / rec.entry_length_mm
          : levelZ,
        4, [rec.entry_length_mm]);
      // Flatten the ramp segment at the level.
      let cur = emitAlong(entry, wall, 0, rec.entry_length_mm,
        () => levelZ, 4);
      // Concentric clearing rings inward at the
      // recorded stepover, each entered by a stepover
      // feed from the previous ring.
      for (const inset of insets.slice(1)) {
        const g = ringOf(r, inset);
        const q = closestOnRing(g, cur[0], cur[1]);
        if (Math.hypot(q.x - cur[0], q.y - cur[1]) > 1e-6) {
          entry.moves.push(mvFeed(q.x, q.y, levelZ));
        }
        cur = emitAlong(entry, g, q.s, g.perim, () => levelZ, Infinity);
      }
      entry.moves.push(mvRapid(cur[0], cur[1], clearanceZ));
    }
    entries.push(entry);
  }
  return entries;
}


/** Plunge roughing (v428plungeroughing): measured
 * axial plunge grid inside a deep pocket (centres
 * inset tool radius + wall allowance, actual pitch
 * at most the recorded pitch so discs overlap),
 * plunging to floor + floor allowance, then the
 * finish sequence — wall-ring levels at the finish
 * stepdown removing the wall allowance, floor
 * raster at the finish stepover removing the floor
 * allowance and inter-plunge cusps — recorded
 * endmill only. Pocket rects derive from the flown
 * loops (layout/mirror frame), validated against
 * the record; a hostile record, substituted tool,
 * adaptive/generic plan, or clamp/neighbour over
 * the pocket refuses by name. */
function buildPlungeRoughing(
  layer: JobLayer, plan: PlanLayer, tool: JobTool,
  clearanceZ: number, loops: Loop[], zTop: number, zBot: number,
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  const checked = validatePlungeRoughingRecord(
    (layer.est as { plungeroughing?: unknown } | undefined)?.plungeroughing);
  if ("error" in checked) {
    fail("plungeroughing_record_missing",
      `plungeroughing layer ${layer.layer} carries no usable est.plungeroughing record (${checked.error}) — refusing to guess the grid; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (tool.kind !== "endmill" ||
      Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.05) {
    fail("plungeroughing_tool_mismatch",
      `plungeroughing layer ${layer.layer} was classified for a recorded endmill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is kind ${tool.kind} dia ${tool.dia_mm} mm — never substituted`);
  }
  if ((plan.kind !== "rough" && plan.kind !== "endmill") ||
      (plan.allowance_mm ?? 0) > 0 ||
      (plan as { clearing?: unknown }).clearing !== undefined) {
    fail("plungeroughing_plan_mismatch",
      `plungeroughing layer ${layer.layer} plan kind ${plan.kind} allowance ${plan.allowance_mm} clearing ${JSON.stringify((plan as { clearing?: unknown }).clearing)} is not the measured plunge rough — generic/adaptive/finish clearing never substitutes; re-plan from the STEP`);
  }
  if (Math.abs(layer.cut_depth - rec.pocket_depth_mm) > 0.05 ||
      Math.abs(layer.start_depth) > 0.05 ||
      Math.abs((zTop - zBot) - rec.pocket_depth_mm) > 0.05) {
    fail("plungeroughing_record_mismatch",
      `plungeroughing layer ${layer.layer}: start/cut ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.pocket_depth_mm} mm — refusing to fly a guessed grid; re-plan from the STEP`);
  }
  const rects = loops
    .filter((lp) => lp.closed)
    .map((lp) => {
      const pts = loopPoints(lp);
      return [
        Math.min(...pts.map((p) => p.x)), Math.min(...pts.map((p) => p.y)),
        Math.max(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.y)),
      ] as [number, number, number, number];
    })
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (rects.length !== rec.pockets_mm.length) {
    fail("plungeroughing_pockets_mismatch",
      `plungeroughing layer ${layer.layer} carries ${rects.length} pocket loops but the record measured ${rec.pockets_mm.length} pockets — refusing to guess which pockets fly`);
  }
  const want = [...rec.pockets_mm].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]!;
    const w = Math.min(r[2] - r[0], r[3] - r[1]);
    const len = Math.max(r[2] - r[0], r[3] - r[1]);
    const ww = Math.min(want[i]![2] - want[i]![0], want[i]![3] - want[i]![1]);
    const wl = Math.max(want[i]![2] - want[i]![0], want[i]![3] - want[i]![1]);
    if (Math.abs(w - rec.pocket_width_mm) > 0.05 ||
        Math.abs(w - ww) > 0.05 || Math.abs(len - wl) > 0.05 ||
        (rec.edge === "top" &&
          r.some((v, k) => Math.abs(v - want[i]![k]!) > 0.05))) {
      fail("plungeroughing_pockets_mismatch",
        `plungeroughing layer ${layer.layer} pocket loop (${r.join(",")}) does not match the record pocket (${want[i]!.join(",")}) width ${rec.pocket_width_mm} mm — re-plan from the STEP`);
    }
    for (const ko of ctx?.keepOuts ?? []) {
      if (ko.pts.some((pt) =>
        pt.x > r[0] && pt.x < r[2] && pt.y > r[1] && pt.y < r[3])) {
        fail("plungeroughing_neighbour_collision",
          `plungeroughing layer ${layer.layer}: neighbour part ${ko.name} stands inside the pocket (${r.join(",")}) — move the parts apart or hand-cut the pocket`);
      }
    }
    for (const cl of ctx?.clamps ?? []) {
      if (cl.x + cl.w / 2 > r[0] && cl.x - cl.w / 2 < r[2] &&
          cl.y + cl.d / 2 > r[1] && cl.y - cl.d / 2 < r[3]) {
        fail("plungeroughing_clamp_collision",
          `plungeroughing layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands over the pocket (${r.join(",")}) — move the clamp in guides or hand-cut the pocket`);
      }
    }
  }
  const toolR = rec.tool_dia_mm / 2;
  const plungeZ = zBot + rec.floor_allowance_mm;
  const entries: ToolpathEntry[] = [];
  // Plunge grid first: axial plunges only, each
  // retracting to clearance before the next centre,
  // leaving the measured wall/floor allowance.
  const plungeEntry: ToolpathEntry = {
    operation: "pocket", layer: layer.layer, tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "rough", stepdown_index: 0 },
    z_mm: r3(plungeZ), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
    tabs: null, moves: [], skipped: [],
    notes: [
      `plungeroughing plunge grid: deep pocket ` +
      `${rec.pocket_length_mm}x${rec.pocket_width_mm} depth ` +
      `${rec.pocket_depth_mm} mm, ${rec.grid_cols}x${rec.grid_rows} = ` +
      `${rec.plunge_count} axial plunges at pitch ` +
      `${rec.pitch_length_mm}x${rec.pitch_width_mm} mm (recorded pitch ` +
      `${rec.pitch_mm} mm, overlap ${rec.overlap_mm} mm), centres inset ` +
      `${rec.grid_inset_mm} mm leaving wall allowance ` +
      `${rec.wall_allowance_mm} mm, plunge depth ` +
      `${rec.plunge_depth_mm} mm leaving floor allowance ` +
      `${rec.floor_allowance_mm} mm, recorded endmill dia ` +
      `${rec.tool_dia_mm} mm` +
      (rec.edge === "bottom"
        ? ", side-B bottom pocket in the flipped frame" : ""),
    ],
  };
  for (const r of rects) {
    const alongX = (r[2] - r[0]) >= (r[3] - r[1]);
    const cols = alongX ? rec.grid_cols : rec.grid_rows;
    const rows = alongX ? rec.grid_rows : rec.grid_cols;
    const x0 = r[0] + rec.grid_inset_mm;
    const x1 = r[2] - rec.grid_inset_mm;
    const y0 = r[1] + rec.grid_inset_mm;
    const y1 = r[3] - rec.grid_inset_mm;
    for (let row = 0; row < rows; row++) {
      const y = rows === 1 ? (y0 + y1) / 2
        : y0 + ((y1 - y0) * row) / (rows - 1);
      // Boustrophedon centre order keeps rapids short;
      // every plunge is axial with a full retract.
      for (let ci = 0; ci < cols; ci++) {
        const col = row % 2 === 0 ? ci : cols - 1 - ci;
        const x = cols === 1 ? (x0 + x1) / 2
          : x0 + ((x1 - x0) * col) / (cols - 1);
        plungeEntry.moves.push(mvRapid(x, y, clearanceZ));
        plungeEntry.moves.push(mvFeed(x, y, plungeZ));
        plungeEntry.moves.push(mvRapid(x, y, clearanceZ));
      }
    }
  }
  entries.push(plungeEntry);
  // Finish wall-ring levels: centre inset one tool
  // radius, descending the finish stepdown per level,
  // removing the wall allowance (and the corner stock
  // the grid discs never reached) level by level.
  for (let li = 0; li < rec.finish_level_count; li++) {
    const levelZ = li === rec.finish_level_count - 1
      ? zBot
      : zTop - rec.finish_actual_stepdown_mm * (li + 1);
    const entry: ToolpathEntry = {
      operation: "pocket", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s,
      spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: li + 1 },
      z_mm: r3(levelZ), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [],
      notes: li === 0 ? [
        `plungeroughing finish wall ring: ${rec.finish_level_count} ` +
        `levels at stepdown ${rec.finish_actual_stepdown_mm} mm removing ` +
        `wall allowance ${rec.wall_allowance_mm} mm after the plunge grid`,
      ] : [
        `plungeroughing finish wall ring level ${li + 1}`,
      ],
    };
    for (const r of rects) {
      const corners: [number, number][] = [
        [r[0] + toolR, r[1] + toolR], [r[2] - toolR, r[1] + toolR],
        [r[2] - toolR, r[3] - toolR], [r[0] + toolR, r[3] - toolR],
      ];
      entry.moves.push(mvRapid(corners[0]![0], corners[0]![1], clearanceZ));
      entry.moves.push(mvFeed(corners[0]![0], corners[0]![1], levelZ));
      for (let i = 1; i <= 4; i++) {
        const c = corners[i % 4]!;
        entry.moves.push(mvFeed(c[0], c[1], levelZ));
      }
      entry.moves.push(mvRapid(corners[0]![0], corners[0]![1], clearanceZ));
    }
    entries.push(entry);
  }
  // Finish floor raster last at the floor: rows
  // across the width at most finish stepover apart,
  // centre inset one tool radius from every wall,
  // removing the floor allowance and the cusps
  // between plunge discs.
  const floorEntry: ToolpathEntry = {
    operation: "pocket", layer: layer.layer, tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "rough", stepdown_index: rec.finish_level_count + 1 },
    z_mm: r3(zBot), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
    tabs: null, moves: [], skipped: [],
    notes: [
      `plungeroughing finish floor raster: ${rec.floor_raster_rows} rows ` +
      `at stepover ${rec.finish_stepover_mm} mm removing floor allowance ` +
      `${rec.floor_allowance_mm} mm and inter-plunge cusps last`,
    ],
  };
  for (const r of rects) {
    const alongX = (r[2] - r[0]) >= (r[3] - r[1]);
    // Rows run along the length, stepping across the
    // width; centre inset tool radius from the walls.
    const a0 = (alongX ? r[0] : r[1]) + toolR;
    const a1 = (alongX ? r[2] : r[3]) - toolR;
    const b0 = (alongX ? r[1] : r[0]) + toolR;
    const b1 = (alongX ? r[3] : r[2]) - toolR;
    const rows = rec.floor_raster_rows;
    for (let row = 0; row < rows; row++) {
      const b = rows === 1 ? (b0 + b1) / 2
        : b0 + ((b1 - b0) * row) / (rows - 1);
      const aStart = row % 2 === 0 ? a0 : a1;
      const aEnd = row % 2 === 0 ? a1 : a0;
      const pt = (a: number): [number, number] =>
        alongX ? [a, b] : [b, a];
      if (row === 0) {
        const [sx, sy] = pt(aStart);
        floorEntry.moves.push(mvRapid(sx, sy, clearanceZ));
        floorEntry.moves.push(mvFeed(sx, sy, zBot));
      } else {
        const [sx, sy] = pt(aStart);
        floorEntry.moves.push(mvFeed(sx, sy, zBot));
      }
      const [ex, ey] = pt(aEnd);
      floorEntry.moves.push(mvFeed(ex, ey, zBot));
      if (row === rows - 1) {
        floorEntry.moves.push(mvRapid(ex, ey, clearanceZ));
      }
    }
  }
  entries.push(floorEntry);
  return entries;
}

/** Spiral finish (v428spiralfinish): measured
 * Archimedean spiral finishing of a circular pocket
 * floor — helical wall-ring entry descending one
 * actual stepdown per level, then constant-stepover
 * spiral inward crossing the centre once, recorded
 * ball-nose/endmill only. Discs derive from the
 * flown loops (layout/mirror frame), validated
 * against the record; a hostile record, substituted
 * tool, adaptive/generic plan, or clamp/neighbour
 * over the disc refuses by name. */
function buildSpiralFinish(
  layer: JobLayer, plan: PlanLayer, tool: JobTool,
  clearanceZ: number, loops: Loop[], zTop: number, zBot: number,
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  const checked = validateSpiralFinishRecord(
    (layer.est as { spiralfinish?: unknown } | undefined)?.spiralfinish);
  if ("error" in checked) {
    fail("spiralfinish_record_missing",
      `spiralfinish layer ${layer.layer} carries no usable est.spiralfinish record (${checked.error}) — refusing to guess the finish; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (tool.kind !== rec.tool_kind ||
      Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.05) {
    fail("spiralfinish_tool_mismatch",
      `spiralfinish layer ${layer.layer} was classified for a recorded ${rec.tool_kind} dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is kind ${tool.kind} dia ${tool.dia_mm} mm — never substituted`);
  }
  if ((plan.kind !== "rough" && plan.kind !== "endmill") ||
      (plan.allowance_mm ?? 0) > 0 ||
      (plan as { clearing?: unknown }).clearing !== undefined) {
    fail("spiralfinish_plan_mismatch",
      `spiralfinish layer ${layer.layer} plan kind ${plan.kind} allowance ${plan.allowance_mm} clearing ${JSON.stringify((plan as { clearing?: unknown }).clearing)} is not the measured spiral finish — generic/adaptive/finish clearing never substitutes; re-plan from the STEP`);
  }
  if (Math.abs(layer.cut_depth - rec.depth_mm) > 0.05 ||
      Math.abs(layer.start_depth) > 0.05 ||
      Math.abs((zTop - zBot) - rec.depth_mm) > 0.05) {
    fail("spiralfinish_record_mismatch",
      `spiralfinish layer ${layer.layer}: start/cut ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm — refusing to fly a guessed finish; re-plan from the STEP`);
  }
  const discs = loops
    .filter((lp) => lp.closed)
    .map((lp) => {
      const pts = loopPoints(lp);
      const x0 = Math.min(...pts.map((q) => q.x));
      const x1 = Math.max(...pts.map((q) => q.x));
      const y0 = Math.min(...pts.map((q) => q.y));
      const y1 = Math.max(...pts.map((q) => q.y));
      return {
        cx: (x0 + x1) / 2, cy: (y0 + y1) / 2,
        rx: (x1 - x0) / 2, ry: (y1 - y0) / 2,
      };
    })
    .sort((a, b) => a.cx - b.cx || a.cy - b.cy);
  if (discs.length !== rec.centres_mm.length) {
    fail("spiralfinish_discs_mismatch",
      `spiralfinish layer ${layer.layer} carries ${discs.length} disc loops but the record measured ${rec.centres_mm.length} discs — refusing to guess which discs fly`);
  }
  const want = [...rec.centres_mm]
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (let i = 0; i < discs.length; i++) {
    const d = discs[i]!;
    if (Math.abs(d.rx - rec.radius_mm) > 0.05 ||
        Math.abs(d.ry - rec.radius_mm) > 0.05 ||
        (rec.edge === "top" &&
          (Math.abs(d.cx - want[i]![0]) > 0.05 ||
           Math.abs(d.cy - want[i]![1]) > 0.05))) {
      fail("spiralfinish_discs_mismatch",
        `spiralfinish layer ${layer.layer} disc loop centre (${d.cx},${d.cy}) radius ${d.rx}x${d.ry} does not match the record disc (${want[i]!.join(",")}) radius ${rec.radius_mm} mm — re-plan from the STEP`);
    }
    for (const ko of ctx?.keepOuts ?? []) {
      if (ko.pts.some((pt) =>
        Math.hypot(pt.x - d.cx, pt.y - d.cy) < rec.radius_mm)) {
        fail("spiralfinish_neighbour_collision",
          `spiralfinish layer ${layer.layer}: neighbour part ${ko.name} stands inside the disc at (${d.cx},${d.cy}) radius ${rec.radius_mm} — move the parts apart or hand-cut the pocket`);
      }
    }
    for (const cl of ctx?.clamps ?? []) {
      const nx = Math.max(cl.x - cl.w / 2, Math.min(d.cx, cl.x + cl.w / 2));
      const ny = Math.max(cl.y - cl.d / 2, Math.min(d.cy, cl.y + cl.d / 2));
      if (Math.hypot(nx - d.cx, ny - d.cy) < rec.radius_mm) {
        fail("spiralfinish_clamp_collision",
          `spiralfinish layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands over the disc at (${d.cx},${d.cy}) radius ${rec.radius_mm} — move the clamp in guides or hand-cut the pocket`);
      }
    }
  }
  const entries: ToolpathEntry[] = [];
  for (let li = 0; li < rec.level_count; li++) {
    const levelZ = li === rec.level_count - 1
      ? zBot
      : zTop - rec.actual_stepdown_mm * (li + 1);
    const prevZ = zTop - rec.actual_stepdown_mm * li;
    const entry: ToolpathEntry = {
      operation: "pocket", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s,
      spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: li },
      z_mm: r3(levelZ), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [],
      notes: li === 0 ? [
        `spiralfinish spiral finish: circular pocket radius ` +
        `${rec.radius_mm} mm depth ${rec.depth_mm} mm, helical ` +
        `wall-ring entry then Archimedean spiral ${rec.turns} turns ` +
        `at stepover ${rec.stepover_mm} mm (spiral length ` +
        `${rec.spiral_length_mm} mm per level), ${rec.level_count} ` +
        `levels at stepdown ${rec.actual_stepdown_mm} mm, scallop ` +
        `${rec.scallop_mm} mm vs raster ${rec.raster_scallop_mm} mm, ` +
        `reversals ${rec.spiral_reversals} vs raster ` +
        `${rec.raster_reversals}, centre crossed once, recorded ` +
        `${rec.tool_kind} dia ${rec.tool_dia_mm} mm` +
        (rec.edge === "bottom"
          ? ", side-B bottom pocket in the flipped frame" : ""),
      ] : [],
    };
    for (const d of discs) {
      const pathR = rec.path_radius_mm;
      entry.moves.push(mvRapid(d.cx + pathR, d.cy, clearanceZ));
      entry.moves.push(mvFeed(d.cx + pathR, d.cy, prevZ));
      // Helical wall-ring entry: one turn at the wall
      // descending one actual stepdown to the level.
      const ringSteps = 72;
      for (let s = 1; s <= ringSteps; s++) {
        const a = (2 * Math.PI * s) / ringSteps;
        entry.moves.push(mvFeed(
          d.cx + pathR * Math.cos(a), d.cy + pathR * Math.sin(a),
          prevZ + ((levelZ - prevZ) * s) / ringSteps));
      }
      // Flat wall ring at the level: flattens the
      // helical wedge and finishes the wall uniformly
      // before the spiral leaves the wall.
      for (let s = 1; s <= ringSteps; s++) {
        const a = (2 * Math.PI * s) / ringSteps;
        entry.moves.push(mvFeed(
          d.cx + pathR * Math.cos(a), d.cy + pathR * Math.sin(a),
          levelZ));
      }
      // Archimedean spiral inward at the level:
      // r = pathR - stepover * theta / 2pi, sampled
      // at ~3 mm arc, ending exactly at the centre
      // (crossed once, no reversals).
      let theta = 0;
      for (;;) {
        const r = pathR - (rec.stepover_mm * theta) / (2 * Math.PI);
        if (r <= 0.01) break;
        const dTheta = Math.min(0.35, Math.max(0.02, 3 / Math.max(r, 3)));
        theta += dTheta;
        const r2 = pathR - (rec.stepover_mm * theta) / (2 * Math.PI);
        if (r2 <= 0.01) break;
        entry.moves.push(mvFeed(
          d.cx + r2 * Math.cos(theta), d.cy + r2 * Math.sin(theta),
          levelZ));
      }
      entry.moves.push(mvFeed(d.cx, d.cy, levelZ));
      entry.moves.push(mvRapid(d.cx, d.cy, clearanceZ));
    }
    entries.push(entry);
  }
  return entries;
}

/** Flatland finish (v428flatlandfinish): measured
 * horizontal finishing of terraced rectangular
 * flats — fine-stepover boustrophedon raster on
 * the flats only (tool centre inset one tool
 * radius from every wall, steep-wall passes 0) at
 * each stepdown level, recorded ball-nose/endmill
 * only. Flats derive from the flown loops (layout/
 * mirror frame), validated against the record; a
 * hostile record, substituted tool, adaptive/
 * generic plan, or clamp/neighbour over a flat
 * refuses by name. */
function buildFlatlandFinish(
  layer: JobLayer, plan: PlanLayer, tool: JobTool,
  clearanceZ: number, loops: Loop[], zTop: number, zBot: number,
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  const checked = validateFlatlandFinishRecord(
    (layer.est as { flatlandfinish?: unknown } | undefined)?.flatlandfinish);
  if ("error" in checked) {
    fail("flatlandfinish_record_missing",
      `flatlandfinish layer ${layer.layer} carries no usable est.flatlandfinish record (${checked.error}) — refusing to guess the finish; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (tool.kind !== rec.tool_kind ||
      Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.05) {
    fail("flatlandfinish_tool_mismatch",
      `flatlandfinish layer ${layer.layer} was classified for a recorded ${rec.tool_kind} dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is kind ${tool.kind} dia ${tool.dia_mm} mm — never substituted`);
  }
  if ((plan.kind !== "rough" && plan.kind !== "endmill") ||
      (plan.allowance_mm ?? 0) > 0 ||
      (plan as { clearing?: unknown }).clearing !== undefined) {
    fail("flatlandfinish_plan_mismatch",
      `flatlandfinish layer ${layer.layer} plan kind ${plan.kind} allowance ${plan.allowance_mm} clearing ${JSON.stringify((plan as { clearing?: unknown }).clearing)} is not the measured flatland finish — generic/adaptive/finish clearing never substitutes; re-plan from the STEP`);
  }
  if (Math.abs(layer.cut_depth - rec.depth_mm) > 0.05 ||
      Math.abs(layer.start_depth) > 0.05 ||
      Math.abs((zTop - zBot) - rec.depth_mm) > 0.05) {
    fail("flatlandfinish_record_mismatch",
      `flatlandfinish layer ${layer.layer}: start/cut ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm — refusing to fly a guessed finish; re-plan from the STEP`);
  }
  const rects = loops
    .filter((lp) => lp.closed)
    .map((lp) => {
      const pts = loopPoints(lp);
      return [
        Math.min(...pts.map((q) => q.x)), Math.min(...pts.map((q) => q.y)),
        Math.max(...pts.map((q) => q.x)), Math.max(...pts.map((q) => q.y)),
      ] as [number, number, number, number];
    })
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (rects.length !== rec.flats_mm.length) {
    fail("flatlandfinish_flats_mismatch",
      `flatlandfinish layer ${layer.layer} carries ${rects.length} flat loops but the record measured ${rec.flats_mm.length} flats — refusing to guess which flats fly`);
  }
  const want = [...rec.flats_mm].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]!;
    const w = r[2] - r[0];
    const h = r[3] - r[1];
    const ww = want[i]![2] - want[i]![0];
    const wh = want[i]![3] - want[i]![1];
    const sizeOk = (Math.abs(w - ww) <= 0.05 && Math.abs(h - wh) <= 0.05) ||
      (rec.edge === "bottom" &&
        Math.abs(w - wh) <= 0.05 && Math.abs(h - ww) <= 0.05);
    if (!sizeOk ||
        (rec.edge === "top" &&
          r.some((v, k) => Math.abs(v - want[i]![k]!) > 0.05))) {
      fail("flatlandfinish_flats_mismatch",
        `flatlandfinish layer ${layer.layer} flat loop (${r.join(",")}) does not match the record flat (${want[i]!.join(",")}) — re-plan from the STEP`);
    }
    for (const ko of ctx?.keepOuts ?? []) {
      if (ko.pts.some((pt) =>
        pt.x > r[0] && pt.x < r[2] && pt.y > r[1] && pt.y < r[3])) {
        fail("flatlandfinish_neighbour_collision",
          `flatlandfinish layer ${layer.layer}: neighbour part ${ko.name} stands inside the flat (${r.join(",")}) — move the parts apart or hand-cut the pocket`);
      }
    }
    for (const cl of ctx?.clamps ?? []) {
      if (cl.x + cl.w / 2 > r[0] && cl.x - cl.w / 2 < r[2] &&
          cl.y + cl.d / 2 > r[1] && cl.y - cl.d / 2 < r[3]) {
        fail("flatlandfinish_clamp_collision",
          `flatlandfinish layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands over the flat (${r.join(",")}) — move the clamp in guides or hand-cut the pocket`);
      }
    }
  }
  const entries: ToolpathEntry[] = [];
  const toolR = rec.tool_dia_mm / 2;
  for (let li = 0; li < rec.level_count; li++) {
    const levelZ = li === rec.level_count - 1
      ? zBot
      : zTop - rec.actual_stepdown_mm * (li + 1);
    const prevZ = zTop - rec.actual_stepdown_mm * li;
    const entry: ToolpathEntry = {
      operation: "pocket", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s,
      spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: li },
      z_mm: r3(levelZ), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [],
      notes: li === 0 ? [
        `flatlandfinish flatland finish: terraced flat depth ` +
        `${rec.depth_mm} mm of Z levels ` +
        `${rec.z_levels_mm.join("/")} mm, horizontal raster ` +
        `${rec.raster_rows} rows at stepover ${rec.stepover_mm} mm ` +
        `over flat area ${rec.flat_area_mm2} mm2 (raster length ` +
        `${rec.raster_length_mm} mm per level), ` +
        `${rec.level_count} levels at stepdown ` +
        `${rec.actual_stepdown_mm} mm, cusp ${rec.scallop_mm} mm ` +
        `vs clearing cusp ${rec.clearing_scallop_mm} mm at ` +
        `clearing stepover ${rec.clearing_stepover_mm} mm, wall ` +
        `exclusion ${rec.wall_exclusion_mm} mm steep-wall passes ` +
        `${rec.steep_wall_passes} (flats only, walls excluded), ` +
        `recorded ${rec.tool_kind} dia ${rec.tool_dia_mm} mm` +
        (rec.edge === "bottom"
          ? ", side-B bottom flat in the flipped frame" : ""),
      ] : [],
    };
    for (const r of rects) {
      const x0 = r[0] + toolR;
      const x1 = r[2] - toolR;
      const ys = flatlandfinishRowYsMm(r, rec.tool_dia_mm, rec.stepover_mm);
      entry.moves.push(mvRapid(x0, ys[0]!, clearanceZ));
      entry.moves.push(mvFeed(x0, ys[0]!, prevZ));
      entry.moves.push(mvFeed(x0, ys[0]!, levelZ));
      // Boustrophedon raster at the level: rows
      // inset one tool radius from every wall,
      // connectors at the row ends.
      for (let row = 0; row < ys.length; row++) {
        const y = ys[row]!;
        if (row > 0) {
          entry.moves.push(mvFeed(row % 2 === 1 ? x1 : x0, y, levelZ));
        }
        entry.moves.push(mvFeed(row % 2 === 0 ? x1 : x0, y, levelZ));
      }
      const lastY = ys[ys.length - 1]!;
      const lastX = (ys.length - 1) % 2 === 0 ? x1 : x0;
      entry.moves.push(mvRapid(lastX, lastY, clearanceZ));
    }
    entries.push(entry);
  }
  return entries;
}

export function buildPocket(layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart, clearanceZ: number, loops: Loop[], zOverride?: { zTop: number; zBot: number }, grain?: GrainDirection | null, deeper?: StepDeeperRegion[], report?: StepOvercutReport[], ctx?: ChamferCollisionCtx): ToolpathEntry[] {
  assertToolMagnitude(tool, true);
  const zTop = zOverride?.zTop ?? part.top_z - layer.start_depth;
  // floor_z is an absolute Z in the part frame (part bottom = 0),
  // which IS the job frame under bottom-alignment (B16) — no
  // shift. (Under B1's top-alignment the frame was lifted by
  // part.top_z - part.z_top; that shift is gone.)
  const zBotBase = zOverride?.zBot ?? (layer.floor_z != null
    ? layer.floor_z
    : part.top_z - layer.start_depth - layer.cut_depth);
  // Spiral finish (v428spiralfinish): measured spiral
  // replaces generic pocket clearing on this layer,
  // recorded ball-nose/endmill only. Dispatched
  // before the wrong-operation guard: a recorded
  // ball-nose flies only this validated layer (its
  // scallop is measured/decomposed), never a generic
  // pocket; buildSpiralFinish refuses any tool that
  // is not the recorded kind/dia by name.
  if ((layer.est as { spiralfinish?: unknown } | undefined)
        ?.spiralfinish !== undefined) {
    return buildSpiralFinish(
      layer, plan, tool, clearanceZ, loops, zTop, zBotBase, ctx);
  }
  // Flatland finish (v428flatlandfinish): measured
  // terraced-flat raster replaces generic pocket
  // clearing on this layer, recorded ball-nose/
  // endmill only. Dispatched before the wrong-
  // operation guard like spiralfinish: a recorded
  // ball-nose flies only this validated layer.
  if ((layer.est as { flatlandfinish?: unknown } | undefined)
        ?.flatlandfinish !== undefined) {
    return buildFlatlandFinish(
      layer, plan, tool, clearanceZ, loops, zTop, zBotBase, ctx);
  }
  refuseWrongOpPocketProfile(tool, "pocket");
  // Trochoidal slot (v428trochoidalslot): measured
  // loops + wall finish replace generic pocket
  // clearing on this layer, recorded endmill only.
  if ((layer.est as { trochoidalslot?: unknown } | undefined)
        ?.trochoidalslot !== undefined) {
    return buildTrochoidalSlot(
      layer, plan, tool, clearanceZ, loops, zTop, zBotBase, ctx);
  }
  // Ramp entry (v428rampentry): measured ramp entry
  // + clearing rings replace generic pocket clearing
  // on this layer, recorded endmill/angle only.
  if ((layer.est as { rampentry?: unknown } | undefined)
        ?.rampentry !== undefined) {
    return buildRampEntry(
      layer, plan, tool, clearanceZ, loops, zTop, zBotBase, ctx);
  }
  // Plunge roughing (v428plungeroughing): measured
  // plunge grid + finish replace generic pocket
  // clearing on this layer, recorded endmill only.
  if ((layer.est as { plungeroughing?: unknown } | undefined)
        ?.plungeroughing !== undefined) {
    return buildPlungeRoughing(
      layer, plan, tool, clearanceZ, loops, zTop, zBotBase, ctx);
  }
  const toolR = tool.dia_mm / 2;
  // Bull-nose (V4.17): the floor radius is what the tool cuts at the
  // tip plane (R - rc), and the rough stepdown is clamped to >= rc
  // so no torus ridge survives below the finish's reach (see
  // toolEffectiveStepdownMm). Flat tools: floorR == R, stepdown
  // unchanged — byte-identical behaviour.
  const floorR = toolFloorRadiusMm(tool);
  const stepdown = toolEffectiveStepdownMm(tool);
  const stepover = tool.stepover_mm > 0 ? tool.stepover_mm : tool.dia_mm * 0.4;
  const allowance = plan.allowance_mm > 0 ? plan.allowance_mm : 0;
  // A finish plan entry emits ONLY the finish contour, with the
  // finish tool; a rough plan entry emits ONLY the rough levels,
  // leaving the wall allowance for the finish entry to remove.
  // (V3.14 follow-up, item 3: buildPocket used to key the finish
  // on allowance > 0, so the rough entry emitted a finish contour
  // with the ROUGH tool — which cannot reach the corners the
  // finish exists for — and the finish entry, carrying allowance
  // 0, re-cut the whole pocket with the small tool instead of a
  // single wall contour. The finish variant's rough + finish
  // entries are a pair; each emits its own pass and nothing else.)
  const isFinish = plan.kind === "finish";
  // Adaptive clearing (v428adaptiveclear): plan.clearing
  // "adaptive" flies the morph spiral on eligible loops,
  // conventional fallback by name otherwise. Absent =
  // conventional, byte-identical. Unknown values and hostile
  // engagement refuse by name — never a silent substitution.
  const clearingRaw = (plan as { clearing?: unknown }).clearing;
  if (clearingRaw !== undefined && clearingRaw !== "adaptive")
    fail("adaptive_clearing_invalid",
      `plan layer ${layer.layer} clearing ${JSON.stringify(clearingRaw)} is not a known clearing strategy (only "adaptive")`);
  const adaptive = clearingRaw === "adaptive" && !isFinish;
  // Cavity bulk+rest (v428em1cavityrest): plan.cavity_rest
  // on the rest entry flies only residual runs the bulk
  // disc sweep did not cover (cavityRestRuns). A bogus
  // record (bulk dia at/below the rest tool, non-finite
  // dia/stepover) falls back to whole-pocket clearing,
  // named in the entry note — the safe form. Adaptive
  // morph never combines with a rest entry.
  const cavityRestRaw = (plan as { cavity_rest?: unknown }).cavity_rest as
    | { bulk_tool_id?: unknown; bulk_dia_mm?: unknown; bulk_stepover_mm?: unknown }
    | undefined;
  const cavityRestValid =
    cavityRestRaw !== undefined &&
    !isFinish &&
    typeof cavityRestRaw.bulk_dia_mm === "number" &&
    Number.isFinite(cavityRestRaw.bulk_dia_mm) &&
    cavityRestRaw.bulk_dia_mm > tool.dia_mm &&
    typeof cavityRestRaw.bulk_stepover_mm === "number" &&
    Number.isFinite(cavityRestRaw.bulk_stepover_mm) &&
    cavityRestRaw.bulk_stepover_mm > 0;
  const cavityRestFallbackNote =
    cavityRestRaw !== undefined && !cavityRestValid
      ? `cavity rest fallback: bogus cavity_rest record (bulk_dia_mm ${JSON.stringify(cavityRestRaw.bulk_dia_mm)} vs rest tool dia ${tool.dia_mm} mm, bulk_stepover_mm ${JSON.stringify(cavityRestRaw.bulk_stepover_mm)}) — whole pocket cleared`
      : null;
  const engagementMm = plan.adaptive_engagement_mm ?? stepover;
  if (adaptive && (!Number.isFinite(engagementMm) || engagementMm <= 0 || engagementMm > tool.dia_mm))
    fail("adaptive_engagement_invalid",
      `plan layer ${layer.layer} adaptive_engagement_mm ${engagementMm} must be > 0 and <= tool dia ${tool.dia_mm} mm (tool ${tool.id})`);
  const adaptivePitch = floorR > 0 && floorR < engagementMm ? floorR : engagementMm;
  // Chip-thinning feed-up (v428chipthinning, ADc): morph
  // segments after the two-turn entry ramp fly at
  // tool.feed x chipThinningFeedFactor(engagement, dia),
  // clamped by the named cap (plan adaptive_feed_up_max,
  // default x2, 1 = off) and by the machine max feed when
  // stamped (adaptive_max_feed_mm_s). Ramp + bottom
  // wall-ring repeat stay at base feed (axial entry / wall
  // contour). Hostile cap/max-feed refuse by name; every
  // clamp is named in the entry note, never silent.
  const feedUpCapRaw = (plan as { adaptive_feed_up_max?: unknown }).adaptive_feed_up_max;
  const maxFeedRaw = (plan as { adaptive_max_feed_mm_s?: unknown }).adaptive_max_feed_mm_s;
  if (adaptive && feedUpCapRaw !== undefined &&
      !(typeof feedUpCapRaw === "number" && Number.isFinite(feedUpCapRaw) && feedUpCapRaw >= 1))
    fail("adaptive_feed_up_invalid",
      `plan layer ${layer.layer} adaptive_feed_up_invalid: adaptive_feed_up_max ${JSON.stringify(feedUpCapRaw)} must be a finite multiplier >= 1 (1 = feed-up off)`);
  if (adaptive && maxFeedRaw !== undefined &&
      !(typeof maxFeedRaw === "number" && Number.isFinite(maxFeedRaw) && maxFeedRaw > 0))
    fail("adaptive_feed_up_invalid",
      `plan layer ${layer.layer} adaptive_feed_up_invalid: adaptive_max_feed_mm_s ${JSON.stringify(maxFeedRaw)} must be a positive finite feed (mm/s)`);
  const feedUpCap = typeof feedUpCapRaw === "number" ? feedUpCapRaw : DEFAULT_ADAPTIVE_FEED_UP_MAX;
  const derivedFeedUp = adaptive
    ? chipThinningFeedFactor(engagementMm, tool.dia_mm, Number.POSITIVE_INFINITY)
    : 1;
  let feedUpFactor = adaptive
    ? chipThinningFeedFactor(engagementMm, tool.dia_mm, feedUpCap)
    : 1;
  const feedUpClamps: string[] = [];
  if (adaptive && derivedFeedUp > feedUpCap)
    feedUpClamps.push(`derived x${derivedFeedUp.toFixed(3)} clamped to cap x${feedUpCap}`);
  let raisedFeedMmS = tool.feed_mm_s * feedUpFactor;
  if (adaptive && typeof maxFeedRaw === "number" && raisedFeedMmS > maxFeedRaw) {
    feedUpClamps.push(
      `machine max feed ${maxFeedRaw} mm/s clamps ${r3(raisedFeedMmS)} mm/s`);
    raisedFeedMmS = maxFeedRaw;
    feedUpFactor = tool.feed_mm_s > 0 ? raisedFeedMmS / tool.feed_mm_s : 1;
  }
  const feedUpActive = adaptive && raisedFeedMmS > tool.feed_mm_s + 1e-9;
  const feedUpNote = adaptive && (feedUpActive || feedUpClamps.length)
    ? `chip-thinning feed-up x${feedUpFactor.toFixed(3)} (engagement ${r3(engagementMm)} mm = ${Math.round((engagementMm / tool.dia_mm) * 100)}% dia, cap x${feedUpCap}, feed ${tool.feed_mm_s} -> ${r3(raisedFeedMmS)} mm/s on morph segments after the entry ramp; ramp/wall repeat at base feed${feedUpClamps.length ? `; ${feedUpClamps.join("; ")}` : ""})`
    : null;
  const adaptiveNotes: string[] = [];
  // V4.17: a rough whose finish is a bull-nose stops floor_stock
  // above the floor — the fillet zone belongs to the finish. A
  // flat rough descending to the floor cuts the fillet away by
  // the wall allowance (the finish's torus is inside the rough's
  // wall above h = rc - sqrt(rc^2 - (rc - allow)^2), so the
  // finish cannot restore it), leaving a gouged band. The
  // finish entry carries no floor stock: it descends to the
  // floor and shapes the fillet + the wall in one revolution.
  // Finish floor_stock (v428pocketfloorfillet ball route):
  // a flat finish contour stopping floor_stock above the
  // floor — the wall above the fillet tangent is finished,
  // the fillet band below belongs to the ball passes. A
  // bull-nose finish carries no floor stock (descends to
  // the floor, shapes the fillet itself): unchanged.
  // Per-boundary floor stock (v428islandbasefillet):
  // outer-wall vs island-wall fillet tangent heights
  // when they differ (ball route); absent/bogus reads
  // as the scalar on both boundaries (bull-nose and
  // pre-slice plans byte-identical). The rough stops
  // at the max; a finish entry's bottom is the min
  // (each contour stops at its own tangent, a sharp
  // boundary finishes to the floor).
  const stockScalar = plan.floor_stock_mm ?? 0;
  const stockOf = (v: number | undefined): number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : stockScalar;
  const outerStock = stockOf(plan.floor_stock_outer_mm);
  const islandStock = stockOf(plan.floor_stock_island_mm);
  // Span-aware floor stock (v428partialfloorisland):
  // partial pocket-floor / island-base spans flown on
  // this pocket — wedge stock stands only along each
  // measured span, the sharp remainder finishes to
  // the floor. A present-but-bogus record reads as no
  // span stock (the full-boundary stock stands, safe)
  // and is named in the entry notes, never silent.
  const spanStockRaw = plan.floor_stock_partial;
  const spanStock: { radius_mm: number; partial: PartialRoundoverSpan }[] = [];
  let spanStockBogusNote: string | null = null;
  if (spanStockRaw !== undefined) {
    const okEntry = (v: unknown): v is { radius_mm: number; partial: PartialRoundoverSpan } =>
      v !== null && typeof v === "object" &&
      typeof (v as { radius_mm?: unknown }).radius_mm === "number" &&
      Number.isFinite((v as { radius_mm: number }).radius_mm) &&
      (v as { radius_mm: number }).radius_mm > 0 &&
      (v as { radius_mm: number }).radius_mm <= stockScalar + 0.01 &&
      "span" in validatePartialRoundoverSpan(
        (v as { partial: PartialRoundoverSpan }).partial,
        { radiusMm: (v as { radius_mm: number }).radius_mm, ballDiaMm: 0.01 });
    if (Array.isArray(spanStockRaw) && spanStockRaw.length > 0 &&
        spanStockRaw.every(okEntry)) {
      spanStock.push(...spanStockRaw);
    } else {
      spanStockBogusNote =
        "floor_stock_partial ignored (bogus span stock record): full-boundary floor stock stands on every wall";
    }
  }
  const spanStockNote: string | null = spanStock.length
    ? `partial floor stock: wedge stock only along ${spanStock.length} measured roundover span(s) (${spanStock.map((x) => `R${x.radius_mm.toFixed(2)} ${x.partial.kind} ${x.partial.span_length_mm.toFixed(1)} mm`).join(", ")}); sharp remainder finishes to the floor`
    : null;
  const zBot = zBotBase + (isFinish
    ? (spanStock.length ? 0 : Math.min(outerStock, islandStock))
    : Math.max(outerStock, islandStock));
  const geom = pocketGeometry(loops);
  // Per-loop rough allowance (v426loopislandroughallow): a
  // partial island finish flies only the clean loops, so the
  // scalar allowance would strand stock on the clipped loop.
  // allowance_by_loop_mm overrides it loop by loop (outer-loop
  // index, the skipped-record numbering): 0 roughs that loop
  // to design. Absent, or bogus in any entry (not an array,
  // length != flown outer loops, non-finite/negative), reads
  // as the scalar on every loop — never a partial bogus read.
  // Finish entries ignore it (their rings sit at toolR today).
  const byLoop = plan.allowance_by_loop_mm;
  const byLoopValid = Array.isArray(byLoop) && byLoop.length === geom.outers.length &&
    byLoop.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0);
  const loopAllowances: number[] =
    !isFinish && byLoopValid
      ? (byLoop as number[])
      : geom.outers.map(() => allowance);
  // Bogus surfacing (v426allowancebyloopbogus): a present-but-
  // invalid field falls back to the scalar (safe today-form),
  // but silently — the stranded allowance was indistinguishable
  // in-plan from the deliberate scalar form. The entry that
  // ignores the field now notes why; geometry is unchanged in
  // every form. A huge finite entry stays a valid form: its
  // rings vanish inward (tool_too_large recorded, stock left,
  // never a gouge), same class as a huge scalar allowance.
  const byLoopBogusNote: string | null =
    byLoop === undefined ? null
    : isFinish
      ? "allowance_by_loop_mm ignored on finish entry: finish rings sit at the wall"
    : byLoopValid ? null
    : !Array.isArray(byLoop)
      ? `allowance_by_loop_mm ignored (not an array): scalar allowance ${allowance} mm on every loop`
    : byLoop.length !== geom.outers.length
      ? `allowance_by_loop_mm ignored (length ${byLoop.length} != ${geom.outers.length} pocket outer loops): scalar allowance ${allowance} mm on every loop`
      : `allowance_by_loop_mm ignored (entry ${byLoop.findIndex((v) => !(typeof v === "number" && Number.isFinite(v) && v >= 0))} is not a finite non-negative number): scalar allowance ${allowance} mm on every loop`;
  const entries: ToolpathEntry[] = [];
  const skipped = [...geom.skipped];
  // Per-loop cut direction (V4.21c), decided per pocket outer loop
  // from its own outline; all rings + island contours of that outer
  // loop share it (islands follow their pocket's outer loop). The
  // record's loop is the pocket-outer index — the same numbering as
  // the entry's skipped records.
  const layerDefault: CutDirection = plan.cut_direction ?? "climb";
  const loopDirs = new Map<number, { direction: CutDirection; grain_aligned: boolean; long_axis: "x" | "y" | null }>();
  geom.outers.forEach((o, i) => loopDirs.set(i, decideLoopCutDirection(o.loop, grain, layerDefault)));
  const dirsFor = (indices: number[]): LoopCutDirection[] | undefined => {
    if (grain == null) return undefined;
    const recs = [...new Set(indices)].sort((a, b) => a - b)
      .map((li) => {
        const d = loopDirs.get(li)!;
        return { loop: li, direction: d.direction, grain_aligned: d.grain_aligned, long_axis: d.long_axis };
      });
    return recs.length ? recs : undefined;
  };
  // Island contours take their pocket outer loop's direction:
  // climb islands are CW (reversed, as before); a conventional
  // outer loop's islands stay CCW.
  const islandContour = (ic: Seg[], oi: number): Seg[] =>
    canonicalContour(loopDirs.get(oi)?.direction === "conventional" ? ic : reverseContour(ic));
  // Ring sets are Z-independent: compute once per outer loop.
  // Runs are Z-independent too: a filled loop's rings are split
  // into runs once and reused at every level (and the split is
  // known here, so a loop whose rings clip to nothing is recorded
  // as skipped instead of silently cutting nothing — V3.4 fix
  // round: Kookabus D0.60 loop 4).
  const ringSets = geom.outers.map((o, oi) => {
    // B24: a deliberate overcut moves the rough rings INTO the
    // walls by overcut mm/side (the tool is wider than the
    // pocket, so it runs down the centreline) — plus a 0.01 mm
    // centreline nudge, so a ring whose offset collapses to a
    // point still emits instead of vanishing (the Kookabus D8.60
    // hexagon: its apothem is 3.70 mm and the 7.40 mm tool's
    // centreline ring collapses to the hexagon centre). The
    // finish rings never carry an overcut (the finish variant
    // skips overcut pockets).
    const overcut = plan.overcut_mm_per_side ?? 0;
    const loopAllowance = loopAllowances[oi]!;
    const wallOff = toolR + loopAllowance - overcut - (overcut > 0 ? 0.01 : 0);
    const rough = pocketRings(o, wallOff, stepover, toolR, floorR, deeper);
    const finishRings = isFinish ? pocketRings(o, toolR, stepover, toolR, floorR, deeper) : null;
    // Per-loop direction (V4.21c): a conventional outer loop's
    // rings run reversed. The ring machinery is sense-independent
    // (clipRing/ringRuns are point-based; the backward flat
    // reverses whatever sense the run has), so this changes the
    // traversal sense only. The reversal happens here, before the
    // runs are derived from the rings, so the runs inherit it.
    const flipRings = (rings: PocketRing[]): void => {
      if (loopDirs.get(oi)?.direction !== "conventional") return;
      for (const r of rings) {
        if (r.segs) r.segs = reverseContour(r.segs);
        r.runs = r.runs.map((run) => reverseContour(run));
      }
    };
    flipRings(rough.rings);
    if (finishRings) flipRings(finishRings.rings);
    // Runs carry their ring's k (V4.17): the floor level of a
    // bull-nose rough traverses the inner rings only (k >= 1) —
    // the wall ring (k = 0) stops above the fillet zone — so the
    // runs must know which ring they came from.
    const runs: { k: number; run: Seg[] }[] = [];
    const ledgeDropped: string[] = [];
    if (rough.filled) {
      // V4.24 slice 12 (g): clipRing's sampling can miss a sub-step
      // DROP zone (a filled notch's DROP stretch is ~notch height +
      // 2*(toolR - 0.01), < ~1 mm), so each run is verified against
      // the EXACT ledge gap and re-clipped at 0.25 mm if it still
      // violates; a run failing even then is dropped and recorded
      // (never silently) — it can only be a sub-0.25 mm sliver the
      // tool cannot resolve. Pattern copied from the island path in
      // pocketRings (1 mm step + 0.25 mm re-clip) and from V3's
      // clippedRuns, whose ledgeDropped recording the V4 port had
      // dropped — a ledge-clipped run vanished with no record at
      // all. The 2 mm clip step is V4's (V3 clips at 1 mm); only
      // the verification + re-clip + recording are ported, so the
      // traversal changes only where a run grazes a ledge.
      const clippedRuns = (input: Seg[], k: number, overcutRing = false): void => {
        for (const r of ringRuns(input, o.pts, rough.ledges, 2, toolR, overcutRing)) {
          if (ringLedgeGap(r, rough.ledges, toolR) >= toolR - 0.01) { runs.push({ k, run: r }); continue; }
          for (const r2 of ringRuns(r, o.pts, rough.ledges, 0.25, toolR, overcutRing)) {
            if (ringLedgeGap(r2, rough.ledges, toolR) >= toolR - 0.01) runs.push({ k, run: r2 });
            else ledgeDropped.push(`ring k=${k} run near ledge dropped after 0.25 mm re-clip (gap below ${(toolR - 0.01).toFixed(3)} mm)`);
          }
        }
      };
      for (const item of rough.rings) {
        if (item.segs) clippedRuns(item.segs, item.k, item.overcut === true);
        else for (const run of item.runs) clippedRuns(run, item.k, item.overcut === true);
      }
    }
    // Adaptive clearing eligibility (v428adaptiveclear):
    // morph only where it is provably the same pocket cleared
    // to the same floor/walls; every other form falls back to
    // the conventional rings above BY NAME (adaptiveNotes),
    // never a silent substitution.
    let adaptiveMorph: { points: Pt[]; turnPoints: number } | null = null;
    if (adaptive) {
      const fallback = (reason: string) =>
        adaptiveNotes.push(
          `adaptive clearing fallback (conventional rings) loop ${oi}: ${reason}`);
      if (cavityRestValid)
        fallback("cavity rest entry flies residual runs, not a morph spiral");
      else if ((plan.floor_stock_mm ?? 0) > 0)
        fallback("floor stock for a bull-nose finish (wall ring stops above the floor)");
      else if (overcut > 0)
        fallback(`tool wider than the pocket (overcut ${r3(overcut)} mm/side, engagement unavoidable)`);
      else if (o.islands.length)
        fallback(`${o.islands.length} island(s) (morph core does not clear around islands yet)`);
      else if (rough.filled)
        fallback("filled narrow slots (ledges clip the rings)");
      else if (rough.stepOvercut)
        fallback("step overcut into a deeper region (F13 wall ring)");
      else if (!rough.rings.length)
        fallback(`no ring fits at wall offset ${wallOff.toFixed(3)} mm (tool ${tool.id} too large)`);
      else {
        const ar = pocketRings(o, wallOff, engagementMm, toolR, floorR);
        if (ar.filled || ar.stepOvercut)
          fallback("filled/step-overcut ring form at engagement pitch");
        else if (ar.rings.length < 2)
          fallback(`narrow pocket: ${ar.rings.length} ring(s) at engagement pitch ${r3(adaptivePitch)} mm (morph needs >= 2)`);
        else if (ar.rings.some((r) => !r.segs || r.lobed))
          fallback("clipped/lobed rings at engagement pitch");
        else {
          const ringSegs = ar.rings.map((r) => r.segs!);
          if (loopDirs.get(oi)?.direction === "conventional")
            for (let i = 0; i < ringSegs.length; i++)
              ringSegs[i] = reverseContour(ringSegs[i]!);
          const spacing = Math.min(2, Math.max(0.5, toolR * 0.5));
          const morph = adaptiveMorphPoints(ringSegs, spacing);
          if (!morph)
            fallback("ring segment topology changes between rings (concave corner)");
          else {
            // Verify every morph vertex + chord midpoint keeps
            // the wall offset (no gouge into wall/allowance)
            // and stays inside the pocket.
            let clear = true;
            const pts = morph.points;
            for (let i = 0; i < pts.length && clear; i++) {
              const q = pts[i]!;
              if (distToLoopExact(q, o.loop) < wallOff - 0.005) clear = false;
              else if (i + 1 < pts.length) {
                const mid = {
                  x: (q.x + pts[i + 1]!.x) / 2,
                  y: (q.y + pts[i + 1]!.y) / 2,
                };
                if (distToLoopExact(mid, o.loop) < wallOff - 0.005) clear = false;
              }
            }
            if (!clear)
              fallback("morph path would cross the wall offset");
            else {
              adaptiveMorph = morph;
              adaptiveNotes.push(
                `adaptive clearing: morph spiral loop ${oi}, engagement ${r3(engagementMm)} mm (pitch ${r3(adaptivePitch)} mm), ${ar.rings.length} turns, two-turn entry ramp then spiral inward`);
              if (feedUpNote && !adaptiveNotes.includes(feedUpNote))
                adaptiveNotes.push(feedUpNote);
            }
          }
        }
      }
    }
    // Island contours, disc-safe-clipped once (Z-independent,
    // v428em1cavityrest): the outward offset contour crosses
    // wall/other islands where the passage is narrower than
    // the tool; clipped runs keep the disc off every
    // boundary. Whole contour unchanged where already
    // disc-safe; a deliberate overcut pocket keeps its
    // declared overcut contour unclipped. Null = vanished
    // offset (island_too_small, recorded per level).
    const islandContours = o.islands.map((isl) => {
      const ic = offsetLoop(cleanLoop(isl.loop), wallOff);
      if (!ic) return null;
      const rev = islandContour(ic, oi);
      const contourRuns =
        overcut > 0 ? [rev] : clipDiscSafe(rev, o, toolR);
      return {
        rev,
        runs: contourRuns,
        clipped: !(contourRuns.length === 1 && contourRuns[0] === rev),
      };
    });
    // Cavity rest runs for this outer loop: rest rings (or
    // filled-loop runs) + island contour runs, filtered to
    // residual the bulk sweep did not cover.
    let cavityRest: ReturnType<typeof cavityRestRuns> | null = null;
    if (cavityRestValid && !adaptiveMorph) {
      const restItems: Seg[][] = rough.filled
        ? runs.map((r) => r.run)
        : rough.rings.flatMap((item) =>
            item.segs ? [item.segs] : item.runs,
          );
      for (const ic of islandContours) {
        if (ic) restItems.push(...ic.runs);
      }
      cavityRest = cavityRestRuns(
        o,
        restItems,
        (cavityRestRaw!.bulk_dia_mm as number) / 2,
        cavityRestRaw!.bulk_stepover_mm as number,
        toolR,
      );
    }
    return {
      outer: o,
      wallOff,
      allowance: loopAllowance,
      rough,
      finish: finishRings,
      runs,
      ledgeDropped,
      adaptiveMorph,
      islandContours,
      cavityRest,
    };
  });
  // F13: aggregate the fired step overcuts across this layer's
  // outer loops for the pass being built. A ring set counts only
  // when its k=0 ring actually reaches the moves (a filled loop
  // whose runs all clip away, or a finish contour clipped by an
  // island, cuts no overcut and must not report one).
  const aggregateStepOvercut = (pass: "rough" | "finish"): { into: string[]; maxMm: number } | null => {
    const into: string[] = [];
    let maxMm = 0;
    for (const rs of ringSets) {
      const fired = pass === "rough" ? rs.rough.stepOvercut : rs.finish?.stepOvercut;
      if (!fired) continue;
      const reachesMoves = pass === "rough"
        ? rs.rough.rings.some((item) => item.k === 0 && item.overcut) &&
          (!rs.rough.filled || rs.runs.some((run) => run.k === 0))
        : rs.finish?.rings[0]?.k === 0 && !!rs.finish.rings[0].segs;
      if (!reachesMoves) continue;
      for (const name of fired.into) if (!into.includes(name)) into.push(name);
      maxMm = Math.max(maxMm, fired.maxMm);
    }
    return into.length ? { into, maxMm } : null;
  };
  // Zero depth (zLevels empty, incl. NaN): nothing flies, so
  // no step overcut fires either (v426finishzerodepth).
  const stepOvercutFired = zTop > zBot
    ? aggregateStepOvercut(isFinish ? "finish" : "rough")
    : null;
  const stepOvercutNote = stepOvercutFired
    ? `step overcut (F13): k=0 ring extended up to ${r3(stepOvercutFired.maxMm)} mm into ${stepOvercutFired.into.join(", ")} across the shared edge(s), capped at the deeper region's far wall`
    : null;
  if (stepOvercutFired && report) {
    report.push({
      layer: layer.layer,
      pass: isFinish ? "finish" : "rough",
      into: stepOvercutFired.into,
      maxMm: stepOvercutFired.maxMm,
    });
  }
  // The rough entries' direction record: outer loops that produced
  // rings (a loop whose rings clip to nothing is listed in skipped
  // on the same entry, so the record + the skip together are the
  // honest account of the loop).
  const roughDirs = dirsFor(ringSets.map((rs, i) => i).filter((i) => ringSets[i]!.rough.rings.length > 0));
  for (const rs of ringSets) {
    if (!rs.rough.rings.length) {
      skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "tool_too_large", detail: `no ring fits at wall offset ${rs.wallOff.toFixed(3)} mm (tool ${tool.id})` });
    } else if (rs.rough.filled && !rs.runs.length) {
      // The filled loop offsets, but every ring clips to nothing
      // inside the region (the tool cannot reach any of it without
      // overlapping a filled notch) — uncut, and recorded, never
      // silent. (Kookabus D0.60 loop 4: a comb whose fingers and
      // gaps are all narrower than the 0.50 mm tool.)
      skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "tool_too_large", detail: `filled-loop rings clip to no cuttable run (tool ${tool.id} cannot reach the region without overlapping a filled notch)` });
    }
    for (const detail of rs.rough.droppedRuns) {
      skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "island_clip_unresolved", detail });
    }
    for (const detail of rs.ledgeDropped) {
      skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "ledge_clip_unresolved", detail });
    }
  }
  const levels = zLevels(zTop, zBot, stepdown);
  if (!levels.length) {
    skipped.push({ loop: -1, reason: "zero_depth", detail: `pocket ${layer.layer} has no depth (top ${zTop} bottom ${zBot})` });
  }
  // V4.17: a rough with floor stock (bull-nose finish) stops its
  // wall ring at the floor + stock, but the inner rings must
  // still reach the floor — the finish is a single wall contour
  // and never touches the pocket's centre, so a rough that stops
  // every ring at the stock leaves the centre floor high by the
  // stock (the sim caught exactly that: 839/1692 probes 2 mm
  // above the floor). The extra floor level traverses the inner
  // rings only (k >= 1); the wall ring (k = 0) and the island
  // contours (the islands' wall rings) never descend below the
  // stock, so both fillet zones are the finish's alone.
  // A pocket with no inner ring needs no extra level — the
  // finish's disc spans a single-ring pocket's floor.
  const floorStock = !isFinish ? Math.max(outerStock, islandStock) : 0;
  // Floor-level island clearance (v427bullnoseislandbase): an
  // inner ring clipped by an island passes at the clip distance
  // (toolR + allowance) from the island wall, so its flat disc
  // at the floor cuts the island-base fillet zone (disc edge
  // allowance from the wall, inside the fillet). On the floor
  // level only, rings/runs re-clip to keep the centre path at
  // least toolR + islandStock from every island (disc edge
  // floorStock from the wall, outside the fillet zone); the
  // strip left is the bull-nose finish contour's. Returns null
  // when the whole ring/run already clears (traverse as today),
  // else the clear sub-runs (exact-gap verified; a sub-run that
  // still violates drops — it is island-adjacent floor strip
  // the finish covers, never a gouge).
  const floorIslandRuns = (
    segs: Seg[],
    islands: PocketGeom["outers"][number]["islands"],
    closed: boolean,
  ): Seg[][] | null => {
    if (!islands.length || islandStock <= 0) return null;
    const clear = toolR + islandStock;
    if (ringIslandGap(segs, islands, clear, closed) >= clear - 0.01) return null;
    const keep = (p: Pt): boolean =>
      islands.every(
        (isl) => !pointInLoop(p, isl.pts) && distToLoopExact(p, isl.loop) >= clear + 0.1,
      );
    return clipRing(segs, keep, 0.25).filter(
      (run) => ringIslandGap(run, islands, clear) >= clear - 0.01,
    );
  };
  // Span-aware floor level (v428partialfloorisland):
  // inner floor-level rings/runs re-clip so the flat
  // disc never enters a partial span's wedge strip
  // (centre at least toolR + R from the span capsule);
  // the sharp remainder's strip clears to the floor
  // in the finish contour. Null = already clear.
  const sampleSegPts = (sg: Seg, stepMm: number): Pt[] => {
    if (sg.kind === "line") {
      const len = Math.hypot(sg.p2.x - sg.p1.x, sg.p2.y - sg.p1.y);
      const n = Math.max(1, Math.ceil(len / stepMm));
      return Array.from({ length: n + 1 }, (_, i) => ({
        x: sg.p1.x + ((sg.p2.x - sg.p1.x) * i) / n,
        y: sg.p1.y + ((sg.p2.y - sg.p1.y) * i) / n,
      }));
    }
    const spanRad = Math.abs(sg.ccw
      ? ((sg.a1 - sg.a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)
      : ((sg.a0 - sg.a1) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)) ||
      2 * Math.PI;
    const n = Math.max(2, Math.ceil((spanRad * sg.r) / stepMm));
    return Array.from({ length: n + 1 }, (_, i) => {
      const a = sg.a0 + ((sg.ccw ? spanRad : -spanRad) * i) / n;
      return { x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) };
    });
  };
  const spanGapMargin = (segs: Seg[]): number => {
    let m = Infinity;
    for (const sg of segs)
      for (const q of sampleSegPts(sg, 0.25))
        for (const x of spanStock)
          m = Math.min(m,
            partialRoundoverSpanDistanceMm(x.partial, q) -
            (toolR + x.radius_mm));
    return m;
  };
  const floorSpanRuns = (segs: Seg[], closed: boolean): Seg[][] | null => {
    if (!spanStock.length) return null;
    if (spanGapMargin(segs) >= -0.01) return null;
    const keep = (p: Pt): boolean =>
      spanStock.every((x) =>
        partialRoundoverSpanDistanceMm(x.partial, p) >=
        toolR + x.radius_mm + 0.1);
    return clipRing(segs, keep, 0.25).filter(
      (run) => spanGapMargin(run) >= -0.01,
    );
  };
  const hasInnerRing = ringSets.some((rs) => rs.rough.rings.some((item) => item.k >= 1));
  // Cavity rest / island-clip entry notes (v428em1cavityrest).
  const cavityRestNote = cavityRestValid
    ? (() => {
        const runs = ringSets.reduce(
          (s, rs) => s + (rs.cavityRest?.runs.length ?? 0), 0);
        const runLen = ringSets.reduce(
          (s, rs) => s + (rs.cavityRest?.runLenMm ?? 0), 0);
        const totalLen = ringSets.reduce(
          (s, rs) => s + (rs.cavityRest?.totalLenMm ?? 0), 0);
        return `cavity rest: ${runs} residual run(s), ${runLen.toFixed(1)} mm of ${totalLen.toFixed(1)} mm ring/contour length — bulk ${String(cavityRestRaw!.bulk_tool_id ?? "")} disc sweep covered the rest, exact disc-coverage keep test`;
      })()
    : null;
  const clippedContours = ringSets.reduce(
    (s, rs) => s + rs.islandContours.filter((ic) => ic?.clipped).length, 0);
  const islandClipNote = clippedContours > 0 && !isFinish
    ? `island contour disc-safe clip: ${clippedContours} island contour(s) clipped to runs keeping the disc off wall/islands (passage narrower than tool ${tool.id})`
    : null;
  const levelDescs: { levelZ: number; li: number; innerOnly: boolean; bottomZ: number }[] =
    levels.map((levelZ, li) => ({ levelZ, li, innerOnly: false, bottomZ: zBot }));
  if (floorStock > 0 && hasInnerRing && levels.length > 0) {
    levelDescs.push({ levelZ: zBotBase, li: levels.length, innerOnly: true, bottomZ: zBotBase });
  }
  if (!isFinish) levelDescs.forEach(({ levelZ, li, innerOnly, bottomZ }) => {
    const prevZ = li === 0 ? zTop : levels[li - 1]!;
    const isBottom = innerOnly || li === levels.length - 1;
    const entry: ToolpathEntry = {
      operation: "pocket", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: li }, z_mm: r3(levelZ), z_top_mm: r3(zTop), z_bottom_mm: r3(bottomZ),
      tabs: null, moves: [], skipped: [], notes: li === 0 ? [stepOvercutNote, byLoopBogusNote, spanStockBogusNote, spanStockNote, cavityRestFallbackNote, cavityRestNote, islandClipNote, ...adaptiveNotes].filter((n): n is string => n !== null) : [],
      ...(roughDirs ? { cut_directions: roughDirs } : {}),
    };
    // Layer-level skips (no ring fits, open loops) are recorded on
    // the first level entry; per-entry skips (island contours that
    // vanish) are recorded on the entry where they happen. A level
    // entry that cuts nothing ALSO carries the layer skips (added
    // after the traversal below): without them it is an empty op
    // with no recorded reason and the job validator refuses it
    // (kookabus P03 D49.00: 21 levels, only level 0 recorded the
    // tool_too_large skip — V4.24 slice 2).
    if (li === 0) entry.skipped.push(...skipped);
    let cur: Pt | null = null;
    for (const rs of ringSets) {
      const oi = geom.outers.indexOf(rs.outer);
      const rings = rs.rough.rings;
      if (!rings.length) continue;
      if (rs.cavityRest) {
        // Cavity rest entry (v428em1cavityrest): only the
        // residual runs fly, each entered from clearance
        // with a ramp + backward flat (the island-clipped
        // run form — a forward chord could cross the
        // island/wall the run was clipped to avoid). The
        // ramp column at a run start sits in stock the
        // previous rest level cleared (same runs every
        // level) or, first level, ramps down the residual
        // run itself, never a straight plunge.
        if (!rs.cavityRest.runs.length) {
          entry.skipped.push({
            loop: oi, reason: "rest_contour_covered",
            detail: `cavity rest: bulk disc sweep already covers this loop (tool ${tool.id}); no residual run to fly`,
          });
        }
        for (const run of rs.cavityRest.runs) {
          const start = segStart(run[0]);
          if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
          entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
          const entryZ = Math.max(prevZ, Math.min(zTop, levelZ + stepdown));
          entry.moves.push(mvFeed(start.x, start.y, entryZ));
          entry.moves.push(...contourMoves(run, entryZ, levelZ));
          entry.moves.push(...contourMoves(reverseContour(run), levelZ, levelZ));
          cur = start;
        }
        continue;
      }
      if (rs.adaptiveMorph) {
        // Adaptive morph spiral (v428adaptiveclear): ramp down
        // over the first two turns (wall ring + first morph
        // turn, prevZ -> levelZ — gentler axial entry than the
        // conventional one-ring ramp, and no full-depth sample
        // at the wall corner where the ramp ends), spiral
        // inward flat, finish the innermost ring flat. The
        // ramp turns' floor slope is covered by the wall-ring
        // disc + next turn's disc (pitch < toolR) and, on the
        // bottom level, the flat wall-ring repeat below. Bottom level repeats the
        // wall ring flat AFTER the interior is cleared (the
        // corner-shadow flattening the conventional bottom
        // level does), re-entered from clearance so the repeat
        // never feeds across the pocket at depth.
        const { points, turnPoints } = rs.adaptiveMorph;
        const start = points[0]!;
        if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
        entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
        entry.moves.push(mvFeed(start.x, start.y, prevZ));
        const rampPoints = Math.min(points.length - 1, 2 * turnPoints);
        for (let i = 1; i <= rampPoints; i++) {
          const q = points[i]!;
          entry.moves.push(mvFeed(q.x, q.y, prevZ + ((levelZ - prevZ) * i) / rampPoints));
        }
        for (let i = rampPoints + 1; i < points.length; i++) {
          const q = points[i]!;
          entry.moves.push(mvFeed(
            q.x, q.y, levelZ,
            feedUpActive ? raisedFeedMmS : undefined,
          ));
        }
        cur = points[points.length - 1]!;
        if (isBottom) {
          entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
          entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
          entry.moves.push(mvFeed(start.x, start.y, levelZ));
          for (let i = 1; i <= turnPoints; i++) {
            const q = points[i]!;
            entry.moves.push(mvFeed(q.x, q.y, levelZ));
          }
          cur = start;
        }
        continue;
      }
      if (!rs.rough.filled) {
        // Unfilled loop: the rings already sit a tool radius from
        // every wall. A ring is traversed whole when it stays clear
        // of the islands; a ring that would cross an island is
        // clipped into runs (B17) and each run is entered from
        // clearance like a filled-loop run. Items are traversed in
        // k order (outermost first). A feed between two closed rings
        // at depth is safe only when they are consecutive k with no
        // clipped ring between them — otherwise the feed would cross
        // the uncut strip the clipped ring was going to clear — so
        // a non-contiguous ring is re-entered from clearance with
        // a ramp, exactly like a run. (A feed between two disjoint
        // outer loops at depth would plow through the material
        // between them — hence the retract before the first ring —
        // and a single diagonal rapid from depth to (start,
        // clearance) does the same thing while rising: the tool
        // drags across the island/wall between regions while still
        // below the stock top. The sim caught exactly that groove.)
        // For a pocket with no islands every ring is closed and
        // consecutive, so this traverses exactly as before.
        let first = true;
        let prevK = -1;
        let lastWasRun = false;
        // Whether any island contour vanishes at this offset
        // (the same offsetLoop the contour traversal below
        // flies) — gates the forward chord above.
        const contourVanished = rs.outer.islands.some(
          (isl) => !offsetLoop(cleanLoop(isl.loop), rs.wallOff));
        // A lobed ring (v426genringstopspike) may be one of
        // several disjoint lobes at its k, and the next ring may
        // sit in a different lobe than the one just traversed —
        // a feed at depth between them would plow through the
        // neck/wall between lobes. Lobed items, and the first
        // item after a lobed one, re-enter from clearance like a
        // clipped run. Normal (unlobed) marches are unchanged.
        let prevLobed = false;
        const enterRingFromClearance = (start: Pt, ramp: boolean) => {
          if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
          entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
          if (ramp) {
            const entryZ = Math.max(prevZ, Math.min(zTop, levelZ + stepdown));
            entry.moves.push(mvFeed(start.x, start.y, entryZ));
            return entryZ;
          }
          entry.moves.push(mvFeed(start.x, start.y, prevZ));
          return prevZ;
        };
        for (const item of rs.rough.rings) {
          // V4.17: the floor level (innerOnly) skips the wall
          // ring — it never descends below the floor stock.
          if (innerOnly && item.k === 0) continue;
          // Floor level: re-clip island-adjacent rings/runs to
          // the island fillet clearance (floorIslandRuns); a
          // whole ring that fails it traverses as its clear
          // sub-runs, exactly like an island-clipped ring.
          const floorRuns = innerOnly
            ? (() => {
                const base = item.segs
                  ? floorIslandRuns(item.segs, rs.outer.islands, true)
                  : item.runs.flatMap(
                      (run) => floorIslandRuns(run, rs.outer.islands, false) ?? [run],
                    );
                if (!spanStock.length) return base;
                const inputs = base ?? (item.segs ? [item.segs] : item.runs);
                const clipped = inputs.flatMap((run) =>
                  floorSpanRuns(run, base === null && !!item.segs) ?? [run]);
                return base === null && clipped.length === 1 &&
                    clipped[0] === inputs[0]
                  ? null
                  : clipped;
              })()
            : null;
          const itemSegs = floorRuns === null ? item.segs : null;
          const itemRuns = floorRuns ?? item.runs;
          if (itemSegs) {
            const start = segStart(itemSegs[0]);
            if (first) {
              enterRingFromClearance(start, false);
              entry.moves.push(...contourMoves(itemSegs, prevZ, levelZ));
              cur = start;
              // Single-ring pocket: the ramp IS the only traversal,
              // so the floor is left sloped (prevZ -> levelZ around
              // the loop) — nothing flattens it. On the bottom
              // level, add a planar traversal at levelZ so the floor
              // is flat. (Multi-ring pockets need it too: the inner
              // rings flatten the interior but NOT the diagonal
              // corner shadow — the inner ring's corner is inset, so
              // its disc misses the outer ring's corner region
              // (machined D3.00: the finish contour misses the
              // corner probes by 0.08 mm and the inner rough ring by
              // 4.19 mm; only the outer ring's planar traversal
              // covers them). The sim caught this on eight_parts P07
              // (a 4x10 slot, one ring): the floor read 7.61 at the
              // ramp's high end vs the 7.50 floor — and on the
              // machined finish pockets' corners, where the probes
              // sit above the floor.)
              if (isBottom) {
                entry.moves.push(...contourMoves(itemSegs, levelZ, levelZ));
              }
            } else if (!lastWasRun && !item.lobed && !prevLobed && item.k === prevK + 1 && cur && dist(cur, start) > 0.001 &&
              // Floor level: the feed chord itself must keep the
              // island fillet clearance, else re-enter below.
              (!innerOnly || !rs.outer.islands.length ||
                ringIslandGap([{ kind: "line", p1: cur, p2: start }], rs.outer.islands, toolR + islandStock) >= toolR + islandStock - 0.01) &&
              (!innerOnly || spanGapMargin([{ kind: "line", p1: cur, p2: start }]) >= -0.01) &&
              // Disc-safe chord (v428em1cavityrest): the link
              // feed between rings must keep the disc off
              // islands and wall, else re-enter from clearance.
              // A deliberate overcut pocket keeps its declared
              // overcut link.
              ((plan.overcut_mm_per_side ?? 0) > 0 || !rs.outer.islands.length ||
                (ringIslandGap([{ kind: "line", p1: cur, p2: start }], rs.outer.islands, toolR) >= toolR - 0.01 &&
                  chordBoundaryGap(cur, start, rs.outer.loop) >= toolR - 0.01))) {
              entry.moves.push(mvFeed(start.x, start.y, levelZ)); // feed between rings at depth
              entry.moves.push(...contourMoves(itemSegs, levelZ, levelZ));
              cur = start;
            } else if (!lastWasRun && !item.lobed && !prevLobed && item.k === prevK + 1 && cur &&
              (dist(cur, start) <= 0.001 || innerOnly)) {
              entry.moves.push(...contourMoves(itemSegs, levelZ, levelZ));
              cur = start;
            } else {
              // Re-enter from clearance (a clipped ring intervenes,
              // or the previous item was a run): ramp in, then
              // flatten — nothing else flattens this ring's ramp
              // slope, exactly as for a filled-loop run.
              const entryZ = enterRingFromClearance(start, true);
              entry.moves.push(...contourMoves(itemSegs, entryZ, levelZ));
              entry.moves.push(...contourMoves(itemSegs, levelZ, levelZ));
              cur = start;
            }
            prevK = item.k; lastWasRun = false; first = false; prevLobed = item.lobed === true;
          } else {
            for (const run of itemRuns) {
              const start = segStart(run[0]);
              const entryZ = enterRingFromClearance(start, true);
              entry.moves.push(...contourMoves(run, entryZ, levelZ));
              // Flat BACKWARD (end -> start): the ramp ends at the
              // run's end, so re-traversing forward would jump
              // straight back across the run — for an island-clipped
              // run that jump crosses the island the run was clipped
              // to avoid (Kookabus D6.00: a 31.8 mm chord through
              // island 0, B17). The backward flat starts where the
              // ramp ended and covers the same points at levelZ.
              // One proven exception (v426kookgougeislandchord,
              // the island twin of v426kookgougefix): when an
              // island's contour VANISHED (offsetLoop null — a
              // slit/bay narrower than twice the offset; recorded
              // island_too_small below), no contour pass clears
              // the island-adjacent strip, so a chord that keeps
              // the clip clearance (toolR + allowance - 0.01, the
              // islandKeep rule) from every island AND the outer
              // wall is a clearing pass, not waste feed — the
              // slit-island census measured 16.63 mm2 of floor
              // only the chord reaches. Where the contour flies
              // it already clears that strip (31-family census:
              // safe chords' unique clearing 0.00 mm2), so the
              // backward flat stands there — forwarding would
              // add unpriced waste feed and diverge from the
              // estimator's island model (run = 2x, no chord).
              const runEnd = segEnd(run[run.length - 1]);
              const chordTo = segEnd(run[0]);
              const chordSafe = contourVanished &&
                ringIslandGap(
                  [{ kind: "line", p1: runEnd, p2: chordTo }],
                  rs.outer.islands, toolR + allowance,
                ) >= toolR + allowance - 0.01 &&
                // Floor level: the chord must also keep the
                // island fillet clearance (floorIslandRuns).
                (!innerOnly ||
                  ringIslandGap(
                    [{ kind: "line", p1: runEnd, p2: chordTo }],
                    rs.outer.islands, toolR + islandStock,
                  ) >= toolR + islandStock - 0.01) &&
                (!innerOnly ||
                  spanGapMargin([{ kind: "line", p1: runEnd, p2: chordTo }]) >= -0.01) &&
                chordBoundaryGap(runEnd, chordTo, rs.outer.loop) >=
                  toolR + allowance - 0.01;
              if (chordSafe) {
                entry.moves.push(...contourMoves(run, levelZ, levelZ));
                cur = runEnd;
              } else {
                entry.moves.push(...contourMoves(reverseContour(run), levelZ, levelZ));
                // The tool ends at the run's start.
                cur = start;
              }
              prevK = item.k; lastWasRun = true; first = false; prevLobed = item.lobed === true;
            }
          }
        }
        // Island contours (outward offset from the island, CW): the
        // tool goes around the island material. The contour is
        // always re-entered from clearance with a ramp: a feed at
        // depth from the previous item to the contour start can
        // cross an island — after a closed ring as well as after a
        // run (Kookabus D6.00: the feed from the last ring to the
        // contour start cuts straight through island 0, and the
        // feed between the two island contours clips island 0's
        // edge, B17). Ramping in is the same entry a ring or run
        // re-entry uses, so it never plunges either.
        // The floor level (innerOnly, bull-nose floor stock) skips
        // the island contour like the wall ring: the contour is
        // the island's wall ring, and a flat rough descending to
        // the floor on it cuts the island-base fillet away (the
        // disc reaches allowance from the island wall, inside the
        // fillet zone — v427bullnoseislandbase measured oopsie
        // 22.6 mm3, max depth 0.68, on the R2 island fixture).
        // The bull-nose finish contour shapes the island base.
        for (const ic of innerOnly && islandStock > 0 ? [] : rs.islandContours) {
          // Island contour offset = the wall ring's wallOff
          // (v428v25test16sim B24 overcut rule), precomputed
          // disc-safe-clipped (v428em1cavityrest): a contour
          // crossing wall/islands where the passage is
          // narrower than the tool flies only its disc-safe
          // runs, ramp + backward flat per run; whole
          // contour byte-identical where already disc-safe.
          if (!ic) { entry.skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "island_too_small", detail: `island contour at offset ${rs.wallOff.toFixed(3)} mm vanished` }); continue; }
          if (!ic.clipped) {
            const rev = ic.rev;
            const ns = segStart(rev[0]);
            if (cur && dist(cur, ns) > 0.001) {
              const entryZ = enterRingFromClearance(ns, true);
              entry.moves.push(...contourMoves(rev, entryZ, levelZ));
              entry.moves.push(...contourMoves(rev, levelZ, levelZ));
            } else {
              entry.moves.push(...contourMoves(rev, levelZ, levelZ));
            }
            cur = ns;
          } else {
            for (const run of ic.runs) {
              const start = segStart(run[0]);
              const entryZ = enterRingFromClearance(start, true);
              entry.moves.push(...contourMoves(run, entryZ, levelZ));
              entry.moves.push(...contourMoves(reverseContour(run), levelZ, levelZ));
              cur = start;
            }
          }
          lastWasRun = false;
        }
        continue;
      }
      {
        // Filled loop: split each ring into the runs inside the
        // pocket's region (ringRuns) — a ring on the filled loop
        // that crosses a filled notch is clipped to the runs outside
        // the ledge, so the tool never cuts a neighbouring pocket's
        // floor. Each run is entered from clearance (a vertical
        // retract first, then a horizontal rapid at clearance, then
        // a feed down) — a diagonal rapid or a feed at depth between
        // runs would drag the tool across the ledge.
        // Entry (V3.4 fix round — supersedes fix 9): every run
        // ramps in, never plunges. Fix 9 fed non-first runs straight
        // down to levelZ, a vertical feed from clearance into solid
        // at a fresh XY (136 flagged plunges on Kookabus). Each run
        // now feeds vertically only to entryZ, ramps down the run
        // to the level, then traverses the run flat at the level:
        // the ramp alone leaves a sloped floor (high at the run
        // start), and only the first run's slope used to be
        // flattened by the inner rings' overlap, so every run
        // flattens itself. Flattening an OPEN run forward starts
        // with a feed from the run's end back to its second
        // vertex — a chord. Where that chord re-crosses the
        // ledge the clip just avoided it gouges (kookabus D0.60
        // loop 0: the chord cut the 8 sim-verify gouge columns
        // below the part top, v426kookgouge), so such a run
        // flattens BACKWARD (end -> start), exactly like an
        // island-clipped run. But where the chord stays clear of
        // every ledge by the clip's own clearance (exact
        // seg-to-ledge distance >= toolR - 0.01, the ringRuns
        // keep rule), the chord is a clearing pass, not waste
        // feed: on kookabus P01 POCKET_D18.80 each arc ends on
        // the clip line beside the 1.6 mm divider wall and the
        // chord's disc is the only pass clearing the strip
        // between clip line and divider — flattening those runs
        // backward left the divider strips full-height, counted
        // extra_kerf_void +2535.04 mm3 (v426censusdiv chain).
        // A ledge-safe open run therefore flattens forward and
        // ends at its end; only a ledge-crossing chord flattens
        // backward. A closed run (the whole ring kept) flattens
        // forward as before — the ramp ends at its start, so
        // forward re-cuts exactly the ring.
        // entryZ is the higher of the floor the previous level cut
        // (prevZ) and one stepdown above this level, capped at the
        // stock top. They agree except on a partial final step,
        // where the previous level sits less than a stepdown above
        // this one — feeding to prevZ there ends below the nominal
        // previous level and reads as a plunge. The feed to entryZ
        // is always through open space: the previous level cleared
        // the pocket down to prevZ, and entryZ >= prevZ.
        // Floor level: re-clip island-adjacent runs to the
        // island fillet clearance, as in the unfilled branch.
        const allRuns = innerOnly
          ? rs.runs.flatMap(({ k, run }) =>
              (floorIslandRuns(run, rs.outer.islands, false) ?? [run])
                .flatMap((r) => floorSpanRuns(r, false) ?? [r])
                .map((r) => ({ k, run: r })),
            )
          : rs.runs;
        for (const { k, run } of allRuns) {
          // V4.17: the floor level (innerOnly) skips the wall
          // ring's runs — they never descend below the stock
          // (sharp outer wall: outer stock 0 flies it).
          if (innerOnly && k === 0 && outerStock > 0) continue;
          const start = segStart(run[0]);
          if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
          entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
          const entryZ = Math.max(prevZ, Math.min(zTop, levelZ + stepdown));
          entry.moves.push(mvFeed(start.x, start.y, entryZ));
          entry.moves.push(...contourMoves(run, entryZ, levelZ));
          const runEnd = segEnd(run[run.length - 1]);
          // The forward flat's first feed is the chord runEnd ->
          // second vertex. It is ledge-safe when its exact
          // distance to every ledge keeps the clip clearance
          // (ringLedgeGap, the same primitive that verified the
          // run itself); a closed run's chord is zero-length.
          const chordSafe = (dist(runEnd, start) < 1e-9 ||
            ringLedgeGap(
              [{ kind: "line", p1: runEnd, p2: segEnd(run[0]) }],
              rs.rough.ledges, toolR,
            ) >= toolR - 0.01) &&
            // Floor level: the chord must also keep the island
            // fillet clearance (floorIslandRuns).
            (!innerOnly || !rs.outer.islands.length ||
              dist(runEnd, start) < 1e-9 ||
              ringIslandGap(
                [{ kind: "line", p1: runEnd, p2: segEnd(run[0]) }],
                rs.outer.islands, toolR + islandStock,
              ) >= toolR + islandStock - 0.01) &&
            (!innerOnly || dist(runEnd, start) < 1e-9 ||
              spanGapMargin(
                [{ kind: "line", p1: runEnd, p2: segEnd(run[0]) }],
              ) >= -0.01);
          if (chordSafe) {
            entry.moves.push(...contourMoves(run, levelZ, levelZ));
            cur = runEnd;
          } else {
            // Open run whose chord would cross a ledge: flat
            // backward, ending at the run's start (see the entry
            // note above).
            entry.moves.push(...contourMoves(reverseContour(run), levelZ, levelZ));
            cur = start;
          }
        }
      }
      // Island contours (outward offset from the island, CW): the
      // tool goes around the island material. Re-entered from
      // clearance with a ramp, as in the unfilled branch: a feed at
      // depth to the contour start can cross an island (B17).
      // Skipped on the floor level (innerOnly) like the unfilled
      // branch: the island contour is the island's wall ring and
      // stops at the floor stock; the bull-nose finish shapes
      // the island-base fillet.
      for (const ic of innerOnly && islandStock > 0 ? [] : rs.islandContours) {
        // Island contour offset = wallOff, disc-safe-clipped
        // precomputed, as in the unfilled branch
        // (v428em1cavityrest).
        if (!ic) { entry.skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "island_too_small", detail: `island contour at offset ${rs.wallOff.toFixed(3)} mm vanished` }); continue; }
        const enterRun = (run: Seg[]) => {
          const ns = segStart(run[0]);
          if (cur && dist(cur, ns) > 0.001) {
            entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
            entry.moves.push(mvRapid(ns.x, ns.y, clearanceZ));
            const entryZ = Math.max(prevZ, Math.min(zTop, levelZ + stepdown));
            entry.moves.push(mvFeed(ns.x, ns.y, entryZ));
            entry.moves.push(...contourMoves(run, entryZ, levelZ));
            entry.moves.push(...contourMoves(
              ic.clipped ? reverseContour(run) : run, levelZ, levelZ));
          } else {
            entry.moves.push(...contourMoves(run, levelZ, levelZ));
          }
          cur = ns;
        };
        if (!ic.clipped) enterRun(ic.rev);
        else for (const run of ic.runs) enterRun(run);
      }
    }
    if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
    // A level that cuts nothing carries the layer-level skips too:
    // otherwise it is an empty op with no recorded reason and the
    // job validator refuses it (see the comment at the entry
    // construction above). When `skipped` is empty there is nothing
    // to record, and the entry still fails validation — correctly:
    // a genuinely empty op with no reason must fail.
    if (entry.moves.length === 0 && li !== 0) entry.skipped.push(...skipped);
    entries.push(entry);
  });
  // Finish pass (single full-depth contour) where the plan calls for
  // one: helical descent over one revolution, then one planar
  // revolution at the bottom.
  if (isFinish) {
    const entry: ToolpathEntry = {
      operation: "pocket", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "finish", stepdown_index: null }, z_mm: null, z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [...skipped], notes: ["finish pass", stepOvercutNote, byLoopBogusNote, spanStockBogusNote, spanStockNote, ...(clearingRaw === "adaptive" ? ["adaptive clearing fallback (conventional rings): finish pass is a wall contour, not clearing"] : [])].filter((n): n is string => n !== null),
    };
    // A finish entry ends at the bottom of its last contour, and
    // the next operation starts at clearance — without a retract
    // here, the next operation's first rapid is a diagonal from
    // the finish depth to clearance, and the sim cuts along it
    // (the finish gouge: the job model calls a rapid below
    // clearance a generator bug, and the sim catches it). So every
    // contour after the first is entered from a vertical retract,
    // and the entry ends with one. The inter-loop retracts are
    // already in the finish estimate (the diagonal term); the
    // final retract is charged there too.
    const finishLoopIndices: number[] = [];
    // Corner-only rest (v428restcorneronly, REc): a finish
    // entry carrying a rest record flies only the corner
    // runs the rough disc sweep did not cover (restCornerRuns),
    // entered by a plunge in the cleared column and flown
    // once at the floor. A bogus rest record (rough radius
    // at/below the rest radius, non-finite, missing) or an
    // underivable/whole-cheaper corner form falls back to
    // the whole wall contour, named in the entry note —
    // never a silent substitution, never a gouge (the whole
    // contour is the REa form). Non-rest finish entries are
    // byte-identical to before.
    const restRaw = (plan as { rest?: unknown }).rest;
    const restRoughR =
      restRaw !== null && typeof restRaw === "object"
        ? (restRaw as { corner_radius_before_mm?: unknown })
            .corner_radius_before_mm
        : undefined;
    const restCorner =
      restRaw !== undefined && restRaw !== null
        ? typeof restRoughR === "number" &&
          Number.isFinite(restRoughR) &&
          restRoughR > toolR
          ? restRoughR
          : null
        : undefined;
    if (restCorner === null)
      entry.notes.push(
        `rest corner-only fallback: bogus rest record (corner_radius_before_mm ${JSON.stringify(restRoughR)} vs rest tool radius ${toolR.toFixed(3)} mm) — whole wall contour flown`,
      );
    let restRunCount = 0;
    let restRunLenMm = 0;
    let restContourLenMm = 0;
    let restCoveredCount = 0;
    const flyFinishContour = (
      contour: Seg[],
      roughContours: Seg[][],
      insideVoid: (q: Pt) => boolean,
      // Per-boundary tangent (v428islandbasefillet):
      // wall contours stop at the outer stock, island
      // contours at the island stock; equal stocks (the
      // pre-slice form) fly the scalar bottom.
      zBotContour: number = zBot,
    ): void => {
      // Span-aware finish (v428partialfloorisland): a
      // contour whose boundary carries a partial span
      // flies a sampled Z profile — wedge stock height
      // over the disc footprint along the span, floor
      // on the sharp remainder. Corner-only rest runs
      // at the floor would cut the wedge, so a rest
      // record falls back to the whole contour, named.
      const ownSpan = spanStock.length > 0 && spanStock.some((x) => {
        const probePts = x.partial.kind === "straight"
          ? (x.partial.endpoints_mm ?? []).map(([px, py]) => ({ x: px, y: py }))
          : partialRoundoverAxisPoints(x.partial, 0);
        return probePts.some((q) =>
          contour.some((sg) => distToSegFull(q, sg) <= toolR + x.radius_mm + 0.5));
      });
      if (ownSpan && typeof restCorner === "number") {
        entry.notes.push(
          "rest corner-only fallback: partial floor-stock span on this boundary — whole wall contour flown at span-aware Z",
        );
      }
      if (typeof restCorner === "number" && !ownSpan) {
        const res = restCornerRuns(
          contour, roughContours, insideVoid, restCorner, toolR,
          zTop - zBot, tool.feed_mm_s, tool.plunge_mm_s,
        );
        if (res.runs !== null) {
          if (res.runs.length === 0) {
            restCoveredCount += 1;
            entry.notes.push(
              "rest corner-only: contour already covered by rough sweep, no run flown",
            );
          }
          restRunCount += res.runs.length;
          restRunLenMm += res.runLenMm;
          restContourLenMm += res.contourLenMm;
          for (const run of res.runs) {
            const start = run[0]!;
            const at = lastXY(entry.moves);
            if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
            entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
            // Plunge in the cleared column (entry extension
            // sits in rough-swept stock) to the floor, then
            // the corner run once at the floor.
            entry.moves.push(mvFeed(start.x, start.y, zBotContour));
            for (let i = 1; i < run.length; i++)
              entry.moves.push(mvFeed(run[i]!.x, run[i]!.y, zBotContour));
          }
          return;
        }
        entry.notes.push(
          `rest corner-only fallback: ${res.reason} — whole wall contour flown`,
        );
      }
      const start = segStart(contour[0]);
      const at = lastXY(entry.moves);
      if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
      entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
      entry.moves.push(mvFeed(start.x, start.y, zTop));
      if (ownSpan) {
        const pts: Pt[] = [];
        for (const sg of contour) pts.push(...sampleSegPts(sg, 0.25).slice(0, -1));
        if (!pts.length) pts.push(start);
        const zAt = (q: Pt): number =>
          Math.max(zBotBase, ...spanStock.map((x) =>
            zBotBase + partialRoundoverWedgeStockMm(
              x.partial, x.radius_mm, q, toolR + 0.13)));
        const n = pts.length;
        // Helical first revolution never below the span
        // Z profile; second revolution at the profile.
        for (let i = 1; i <= n; i++) {
          const q = pts[i % n]!;
          const helixZ = zTop - ((zTop - zBotBase) * i) / n;
          entry.moves.push(mvFeed(q.x, q.y, Math.max(zAt(q), helixZ)));
        }
        for (let i = 1; i <= n; i++) {
          const q = pts[i % n]!;
          entry.moves.push(mvFeed(q.x, q.y, zAt(q)));
        }
        return;
      }
      entry.moves.push(...contourMoves(contour, zTop, zBotContour));
      entry.moves.push(...contourMoves(contour, zBotContour, zBotContour));
    };
    // Zero-depth finish (v426finishzerodepth): zLevels empty
    // means no wall exists — fly nothing, like the rough
    // levels and buildFacing. The entry still records the
    // zero_depth skip (in `skipped` above); without this guard
    // it flew the flat wall contour twice at the surface
    // (589.200 mm on the 100x60 census rect, upward-helical
    // at negative depth) while recording that skip.
    for (const rs of levels.length ? ringSets : []) {
      const oi = geom.outers.indexOf(rs.outer);
      const fr = rs.finish?.rings ?? [];
      // The finish contour is the outermost (k=0) ring at the wall.
      // If that ring was clipped by an island there is no closed
      // wall contour to finish — a deeper ring is not the wall, so
      // the finish is skipped for this loop (recorded, never
      // silent); the rough rings + island contours already cut it.
      // The k=0 ring may be several lobes (v426genringstopspike:
      // the single offset pinched null and the lobes resumed) —
      // every lobe is a wall contour and flies; a lobe clipped
      // by an island is recorded, the clear lobes still finish.
      // A normal single ring is the one-item case, unchanged.
      const wallItems = fr.filter((item) => item.k === 0);
      const contours = wallItems.filter((item) => item.segs);
      if (!contours.length) {
        if (fr.length) entry.skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "finish_clipped_by_island", detail: `outermost finish ring clipped by an island (tool ${tool.id}); no closed wall contour` });
        continue;
      }
      if (contours.length < wallItems.length) {
        entry.skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "finish_clipped_by_island", detail: `a lobe of the outermost finish ring clipped by an island (tool ${tool.id}); clear lobes finished` });
      }
      finishLoopIndices.push(oi);
      for (const item of contours) {
        const contour = item.segs!; // outermost = the wall contour
        flyFinishContour(
          contour,
          typeof restCorner === "number"
            ? (() => {
                // The rough tool's flown wall-ring centre
                // path: pocketRings k=0 at roughR, with the
                // same ledge clipping buildPocket applies to
                // a filled-notch rough entry — clipped
                // stretches never swept their disc, and the
                // stock beside them is rest work (kookabus
                // P01 west slot mouth, extra 333.9 mm3).
                const rough = pocketRings(
                  rs.outer, restCorner, stepover,
                  restCorner, restCorner, deeper,
                );
                const out: Seg[][] = [];
                for (const item of rough.rings) {
                  if (item.k !== 0) continue;
                  const inputs = item.segs ? [item.segs] : item.runs;
                  if (!rough.filled) {
                    out.push(...inputs);
                    continue;
                  }
                  for (const input of inputs) {
                    for (const r of ringRuns(
                      input, rs.outer.pts, rough.ledges, 2,
                      restCorner, item.overcut === true,
                    )) {
                      if (
                        ringLedgeGap(r, rough.ledges, restCorner) >=
                        restCorner - 0.01
                      ) {
                        out.push(r);
                        continue;
                      }
                      for (const r2 of ringRuns(
                        r, rs.outer.pts, rough.ledges, 0.25,
                        restCorner, item.overcut === true,
                      )) {
                        if (
                          ringLedgeGap(r2, rough.ledges, restCorner) >=
                          restCorner - 0.01
                        )
                          out.push(r2);
                      }
                    }
                  }
                }
                return out;
              })()
            : [],
          (q) =>
            pointInLoop(q, rs.outer.pts) &&
            rs.outer.islands.every((isl) => !pointInLoop(q, isl.pts)),
          zBotBase + outerStock,
        );
      }
      for (const isl of rs.outer.islands) {
        const ic = offsetLoop(cleanLoop(isl.loop), toolR);
        if (!ic) { entry.skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "island_too_small", detail: `finish island contour at offset ${toolR.toFixed(3)} mm vanished` }); continue; }
        const rev = islandContour(ic, oi);
        flyFinishContour(
          rev,
          typeof restCorner === "number"
            ? offsetLoopAll(cleanLoop(isl.loop), restCorner).map((rc) =>
                islandContour(rc, oi),
              )
            : [],
          (q) =>
            pointInLoop(q, rs.outer.pts) && !pointInLoop(q, isl.pts),
          zBotBase + islandStock,
        );
      }
    }
    // Floor ring (v428pocketfloorfillet ball route): the
    // wall/island contours stop at the fillet tangent, so
    // the flat floor strip between the rough discs and
    // the ball groove reach would stand high. A ring at
    // the floor, disc edge floor_stock from every wall
    // (tangent to the floor outline), clears it; runs
    // clip away from sharp corners, where the disc would
    // gouge the corner sphere (that residual is the ball
    // passes' decomposed corner extra).
    const finishStock = Math.max(outerStock, islandStock);
    if (finishStock > 0 && levels.length) {
      const floorEntry: ToolpathEntry = {
        operation: "pocket", layer: layer.layer, tool_id: tool.id,
        feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
        pass: { kind: "finish", stepdown_index: null }, z_mm: null,
        z_top_mm: r3(zTop), z_bottom_mm: r3(zBotBase),
        tabs: null, moves: [], skipped: [], notes: [],
      };
      let floorRingRuns = 0;
      let cornerRingRuns = 0;
      for (const rs of ringSets) {
        const outerCorners: Pt[] = [];
        for (const sg of rs.outer.loop.segs) if (sg.kind === "line") outerCorners.push(sg.p1);
        const islandCorners: Pt[] = [];
        for (const isl of rs.outer.islands)
          for (const sg of isl.loop.segs) if (sg.kind === "line") islandCorners.push(sg.p1);
        const clearOuter = toolR + outerStock;
        const clearIsland = toolR + islandStock;
        const keep = (p: Pt): boolean =>
          pointInLoop(p, rs.outer.pts) &&
          distToLoopExact(p, rs.outer.loop) >= clearOuter - 0.01 &&
          rs.outer.islands.every((isl) =>
            !pointInLoop(p, isl.pts) &&
            distToLoopExact(p, isl.loop) >= clearIsland - 0.01) &&
          outerCorners.every((c) => Math.hypot(p.x - c.x, p.y - c.y) >= clearOuter - 0.01) &&
          islandCorners.every((c) => Math.hypot(p.x - c.x, p.y - c.y) >= clearIsland - 0.01);
        const rings: Seg[][] = [];
        const outerRing = offsetLoop(cleanLoop(rs.outer.loop), -clearOuter, { join: "miter" });
        if (outerRing) rings.push(outerRing);
        for (const isl of rs.outer.islands) {
          const ir = offsetLoop(cleanLoop(isl.loop), clearIsland);
          if (ir) rings.push(ir);
        }
        const flyRing = (ring: Seg[], keepPt: (p: Pt) => boolean): number => {
          let flown = 0;
          for (const run of clipRing(ring, keepPt, 0.25)) {
            const pts: Pt[] = [];
            for (const sg of run) pts.push(...segPoints(sg, 2).slice(0, -1));
            if (run.length) pts.push(segEnd(run[run.length - 1]!));
            if (pts.length < 2) continue;
            flown++;
            const at = lastXY(floorEntry.moves);
            if (at) floorEntry.moves.push(mvRapid(at.x, at.y, clearanceZ));
            floorEntry.moves.push(mvRapid(pts[0]!.x, pts[0]!.y, clearanceZ));
            floorEntry.moves.push(mvFeed(pts[0]!.x, pts[0]!.y, zBotBase));
            for (let i = 1; i < pts.length; i++)
              floorEntry.moves.push(mvFeed(pts[i]!.x, pts[i]!.y, zBotBase));
          }
          return flown;
        };
        for (const ring of rings) floorRingRuns += flyRing(ring, keep);
        // Sharp outer boundary beside a flown island-base
        // ring (v428islandbasefillet): the finish disc and
        // the small third disc leave a diagonal strip at
        // each sharp pocket corner neither sweep covers
        // (the floor-fillet route decomposes that strip as
        // its corner residual; a sharp corner has no such
        // residual — the strip is uncut stock). Intermediate
        // corner rings at disc-edge steps of half a tool dia
        // clear it, disc edge never inside the wall and
        // never inside the island fillet tangent.
        if (outerStock === 0 && islandStock > 0 && tool.dia_mm <= islandStock + 1e-9) {
          for (
            let edge = tool.dia_mm / 2;
            edge <= islandStock + tool.dia_mm + 1e-9;
            edge += tool.dia_mm / 2
          ) {
            const ring = offsetLoop(cleanLoop(rs.outer.loop), -(edge + toolR));
            if (!ring) continue;
            const keepCorner = (p: Pt): boolean =>
              pointInLoop(p, rs.outer.pts) &&
              distToLoopExact(p, rs.outer.loop) >= edge + toolR - 0.01 &&
              rs.outer.islands.every((isl) =>
                !pointInLoop(p, isl.pts) &&
                distToLoopExact(p, isl.loop) >= clearIsland - 0.01) &&
              outerCorners.some((c) =>
                Math.hypot(p.x - c.x, p.y - c.y) <= edge + toolR + 4 * tool.dia_mm) &&
              islandCorners.every((c) =>
                Math.hypot(p.x - c.x, p.y - c.y) >= clearIsland - 0.01);
            cornerRingRuns += flyRing(ring, keepCorner);
          }
        }
      }
      if (cornerRingRuns)
        floorEntry.notes.push(
          `sharp-corner rings: ${cornerRingRuns} run(s) at the floor clearing the corner strip between the finish and third discs (disc edge steps of ${(tool.dia_mm / 2).toFixed(2)} mm from the pocket wall)`,
        );
      if (floorRingRuns) {
        const at = lastXY(floorEntry.moves);
        if (at) floorEntry.moves.push(mvRapid(at.x, at.y, clearanceZ));
        floorEntry.notes.push(
          outerStock === islandStock
            ? `floor ring: ${floorRingRuns} run(s) at the floor, disc edge ${finishStock.toFixed(2)} mm from the walls (tangent to the floor outline), clipped from sharp corners`
            : `floor ring: ${floorRingRuns} run(s) at the floor, disc edge ${outerStock.toFixed(2)} mm from the pocket wall / ${islandStock.toFixed(2)} mm from island walls (tangent to the floor outlines), clipped from sharp corners`,
        );
        entries.push(floorEntry);
      } else if (cornerRingRuns) {
        entries.push(floorEntry);
      }
    }
    if (restRunCount > 0)
      entry.notes.push(
        `rest corner-only: ${restRunCount} corner run(s), ${restRunLenMm.toFixed(1)} mm of ${restContourLenMm.toFixed(1)} mm wall contour`,
      );
    // Every contour covered: the entry flies nothing, and
    // the skip record is the honest account (an empty op
    // with no recorded reason fails job validation).
    if (entry.moves.length === 0 && restCoveredCount > 0 && levels.length)
      entry.skipped.push({
        loop: -1,
        reason: "rest_contour_covered",
        detail: `rest corner-only: all ${restCoveredCount} contour(s) already covered by the rough sweep (tool ${tool.id}); no corner run to fly`,
      });
    {
      const at = lastXY(entry.moves);
      if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
    }
    // The finish entry's direction record covers the loops it
    // actually finished (V4.21c).
    const finishDirs = dirsFor(finishLoopIndices);
    if (finishDirs) entry.cut_directions = finishDirs;
    entries.push(entry);
  }
  return entries;
}

// ---------------------------------------------------------------- V-carve (V4.16 slice A)
// V-carve paths from the layer outlines: the V-bit sinks until its
// flutes touch both sides, so the depth at a centerline point is
// set by the local outline width. At a point whose nearest
// boundary is halfWidth away, the bit's radius at depth h is
// h·tan(θ/2); touching both sides means h·tan(θ/2) = halfWidth, so
// h = halfWidth / tan(θ/2). The bit cannot sink past its full
// diameter depth hMax = R / tan(θ/2) (R = diameter/2); where the
// outline is wider than the bit at full depth (halfWidth >= R),
// flat-bottom clearing is needed — built in slice B below
// (boundary pass + ridge-bounded raster at hMax), never a capped
// centerline pass, which would gouge the flat.
// This slice is the depth rule + the centerline + the pass core
// + the flat clearing; dispatch / planner wiring is slice 2.

/** tan(θ/2) for a V-bit included angle in degrees. Throws unless 0 < θ < 180. */
function vcarveTanHalf(angleDeg: number): number {
  if (typeof angleDeg !== "number" || !Number.isFinite(angleDeg) || angleDeg <= 0 || angleDeg >= 180) {
    throw new Error(`V-bit included angle must be in (0, 180) degrees (got ${angleDeg})`);
  }
  return Math.tan(((angleDeg / 2) * Math.PI) / 180);
}

/** Depth of a V-bit tip whose flutes touch both sides of an outline
 * of local half-width halfWidthMm: h = halfWidth / tan(θ/2).
 * Uncapped — the caller checks vcarveNeedsClearing first. */
export function vcarveDepthMm(halfWidthMm: number, angleDeg: number): number {
  if (typeof halfWidthMm !== "number" || !Number.isFinite(halfWidthMm) || halfWidthMm < 0) {
    throw new Error(`V-carve half-width must be >= 0 (got ${halfWidthMm})`);
  }
  return halfWidthMm / vcarveTanHalf(angleDeg);
}

/** Deepest a V-bit of this angle and diameter can sink: the depth at
 * which its radius reaches R = diameter/2, hMax = R / tan(θ/2). */
export function vcarveMaxDepthMm(angleDeg: number, diameterMm: number): number {
  if (typeof diameterMm !== "number" || !Number.isFinite(diameterMm) || diameterMm <= 0) {
    throw new Error(`V-bit diameter must be > 0 (got ${diameterMm})`);
  }
  return (diameterMm / 2) / vcarveTanHalf(angleDeg);
}

/** Intended V-groove floor at a point inside an outline, from the
 * point's boundary clearance: zTop − min(clearance/tan(θ/2), hMax).
 * One rule, one place — the generator's centerline passes, the flat
 * clearing, and both sim verifiers all price the same surface. */
export function vcarveFloorMm(clearanceMm: number, angleDeg: number, diameterMm: number, zTopMm: number): number {
  return zTopMm - Math.min(vcarveDepthMm(clearanceMm, angleDeg), vcarveMaxDepthMm(angleDeg, diameterMm));
}

/** True when the outline is wider than the bit at full depth, so the
 * V-bit alone cannot clear it — flat-bottom clearing (later slice)
 * is required. Equivalent to vcarveDepthMm(halfWidth, angle) >=
 * vcarveMaxDepthMm(angle, diameter). */
export function vcarveNeedsClearing(halfWidthMm: number, diameterMm: number): boolean {
  if (typeof diameterMm !== "number" || !Number.isFinite(diameterMm) || diameterMm <= 0) {
    throw new Error(`V-bit diameter must be > 0 (got ${diameterMm})`);
  }
  return halfWidthMm >= diameterMm / 2;
}

/** Foot on an arc at a given angle from a unit direction (ux, uy)
 * as seen from p: the ray from p in the direction rotated by
 * `angle` meets the arc's circle; the nearer intersection, when
 * it lies on the arc's span. Null when the ray misses the circle
 * or the intersection is off-span.
 *
 * closestSecondFoot needs this because it computes one foot per
 * segment — the nearest — and on a single-arc loop that foot IS
 * the first foot (the radial projection, 0° away on the same
 * segment), so the angle test never sees a second distinct point
 * on the arc and the loop has no second wall at all: its centre
 * is never a ridge point and buildVCarve emits nothing for it.
 * The nearest boundary point on the arc at >= 60° from the first
 * foot is at exactly 60° (distance from p grows monotonically
 * with angular separation from the radial foot), so the ±60° feet
 * are the right candidates — a second wall on the same arc, valid
 * by construction, so they take the distance comparison directly
 * with no angle re-test. A ±60° foot only passes the ridge test
 * (d2 − d1 <= 0.5·pitch) when p sits within ~a pitch of the
 * arc's centre — the arc's own medial axis — so it cannot turn
 * a point hugging the arc into a ridge point. */
function arcFootAtAngle(
  p: Pt, s: Extract<Seg, { kind: "arc" }>, ux: number, uy: number, angle: number,
): Pt | null {
  const ca = Math.cos(angle), sa = Math.sin(angle);
  const dx = ux * ca - uy * sa, dy = ux * sa + uy * ca;
  const wx = p.x - s.c.x, wy = p.y - s.c.y;
  const b = dx * wx + dy * wy;
  const c = wx * wx + wy * wy - s.r * s.r;
  const disc = b * b - c;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  let t = -b - sq;
  if (t <= 0) t = -b + sq;
  if (t <= 0) return null;
  const foot = { x: p.x + t * dx, y: p.y + t * dy };
  const a = Math.atan2(foot.y - s.c.y, foot.x - s.c.x);
  const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
  if (rel > arcSpan(s) + 1e-9) return null;
  return foot;
}

/** Second foot for the centerline's ridge test: the nearest boundary
 * point that is a second wall — at least 60° away in direction from
 * the first foot, or on a different segment (see vcarveCenterline's
 * doc comment: the angle alone misses the branches at a shallow
 * corner). The per-segment foot math is closestBoundaryPoint's,
 * per segment. Returns null when no second wall exists. */
function closestSecondFoot(
  p: Pt, loop: Loop, b1: { d: number; foot: Pt; seg: number },
): { d: number; foot: Pt; seg: number } | null {
  const v1x = b1.foot.x - p.x, v1y = b1.foot.y - p.y;
  const v1len = Math.hypot(v1x, v1y);
  if (v1len <= 0) return null;
  let best: { d: number; foot: Pt; seg: number } | null = null;
  // A foot counts as a second wall; keep the nearest one.
  const take = (si: number, foot: Pt): void => {
    const d = dist(p, foot);
    if (best === null || d < best.d) best = { d, foot, seg: si };
  };
  for (let si = 0; si < loop.segs.length; si++) {
    const s = loop.segs[si]!;
    let foot: Pt;
    if (s.kind === "line") {
      const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / len2)) : 0;
      foot = { x: s.p1.x + t * dx, y: s.p1.y + t * dy };
    } else {
      const a = Math.atan2(p.y - s.c.y, p.x - s.c.x);
      const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
      if (rel <= arcSpan(s) + 1e-9) {
        foot = { x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) };
      } else {
        foot = dist(p, segStart(s)) <= dist(p, segEnd(s)) ? segStart(s) : segEnd(s);
      }
    }
    const vx = foot.x - p.x, vy = foot.y - p.y;
    const vl = Math.hypot(vx, vy);
    if (vl <= 0) continue;
    const cosA = Math.max(-1, Math.min(1, (v1x * vx + v1y * vy) / (v1len * vl)));
    if (Math.acos(cosA) < Math.PI / 3 && si === b1.seg) {
      // Same-segment foot at < 60°: not a second wall — unless
      // the segment is an arc, where a second distinct foot on
      // the same arc can still be one (arcFootAtAngle above).
      // The ±60° feet are valid by construction, so they take
      // the distance comparison directly.
      if (s.kind === "arc") {
        for (const sgn of [1, -1]) {
          const f2 = arcFootAtAngle(p, s, v1x / v1len, v1y / v1len, sgn * Math.PI / 3);
          if (f2 !== null) take(si, f2);
        }
      }
      continue;
    }
    take(si, foot);
  }
  return best;
}

/** The loop with split vertices removed, for the centerline
 * computation: contiguous collinear line pairs and co-arc pairs
 * merged (wrap-safely), zero-length line segs dropped. The ridge
 * test's second-wall rule is per segment (a foot on a different
 * segment counts whatever the angle — the shallow-corner branch
 * needs that), so a split vertex on one wall made that wall two
 * "walls" and the ridge test fired along spurious branches off
 * the split point (rect split-midpoint: 14 chains vs 3, flat
 * total +11.3 s; a circle split into 2/4 co-arcs: 15/25 chains
 * vs 1). Merging restores one segment per wall; geometry is
 * unchanged (merged endpoints are the outer endpoints). A shallow
 * corner's two walls are not collinear/co-arc, so they stay
 * distinct segments and the branch rule is untouched. */
function canonicalCenterlineLoop(loop: Loop): Loop {
  const mergePair = (a: Seg, b: Seg): Seg | null => {
    if (a.kind === "line" && b.kind === "line") {
      if (dist(a.p2, b.p1) > 1e-9) return null;
      const ax = a.p2.x - a.p1.x, ay = a.p2.y - a.p1.y;
      const bx = b.p2.x - b.p1.x, by = b.p2.y - b.p1.y;
      const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
      if (la < 1e-9 || lb < 1e-9) return null;
      const cross = (ax * by - ay * bx) / (la * lb);
      const dot = (ax * bx + ay * by) / (la * lb);
      if (Math.abs(cross) > 1e-9 || dot <= 0) return null;
      return { kind: "line", p1: a.p1, p2: b.p2 };
    }
    if (a.kind === "arc" && b.kind === "arc") {
      if (a.ccw !== b.ccw) return null;
      if (dist(a.c, b.c) > 1e-9 || Math.abs(a.r - b.r) > 1e-9) return null;
      if (dist(segEnd(a), segStart(b)) > 1e-9) return null;
      if (arcSpan(a) + arcSpan(b) > TAU + 1e-9) return null;
      return { kind: "arc", c: a.c, r: a.r, a0: a.a0, a1: b.a1, ccw: a.ccw };
    }
    return null;
  };
  const out: Seg[] = [];
  for (const s of loop.segs) {
    if (s.kind === "line" && dist(s.p1, s.p2) < 1e-9) continue;
    const prev = out[out.length - 1];
    const merged = prev ? mergePair(prev, s) : null;
    if (merged) out[out.length - 1] = merged;
    else out.push(s);
  }
  while (out.length > 1) {
    const merged = mergePair(out[out.length - 1]!, out[0]!);
    if (!merged) break;
    out.splice(0, 1);
    out[out.length - 1] = merged;
  }
  if (out.length === 0) return loop;
  return { ...loop, segs: out };
}

/** The two boundary feet of a point near the medial axis: the
 * nearest foot and the nearest second-wall foot (V4.16 F6 — the
 * refinement and its test need the same feet the ridge test uses).
 * Returns null when the point has no second wall (not a ridge
 * point). */
export function vcarveRidgeFeet(
  p: Pt, loopIn: Loop,
): { first: { d: number; foot: Pt; seg: number }; second: { d: number; foot: Pt; seg: number } } | null {
  const loop = canonicalCenterlineLoop(loopIn);
  const first = closestBoundaryPoint(p, loop);
  const second = closestSecondFoot(p, loop, first);
  if (second === null) return null;
  return { first, second };
}

/** Closest point on a loop's boundary to p, exactly (arcs honoured
 * — the radial foot when the projection falls inside the span, else
 * the nearer endpoint). Returns the distance, the foot, and the
 * segment index the foot lies on (the centerline's second-foot
 * test needs it: a foot on a different segment than the first is
 * a second wall, whatever the angle between the feet). */
function closestBoundaryPoint(p: Pt, loop: Loop): { d: number; foot: Pt; seg: number } {
  let best = { d: Infinity, foot: { x: 0, y: 0 }, seg: -1 };
  for (let si = 0; si < loop.segs.length; si++) {
    const s = loop.segs[si]!;
    let foot: Pt;
    if (s.kind === "line") {
      const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / len2)) : 0;
      foot = { x: s.p1.x + t * dx, y: s.p1.y + t * dy };
    } else {
      const a = Math.atan2(p.y - s.c.y, p.x - s.c.x);
      const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
      if (rel <= arcSpan(s) + 1e-9) {
        foot = { x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) };
      } else {
        foot = dist(p, segStart(s)) <= dist(p, segEnd(s)) ? segStart(s) : segEnd(s);
      }
    }
    const d = dist(p, foot);
    if (d < best.d) best = { d, foot, seg: si };
  }
  return best;
}


// Centerline guard index (v426centerlineindex): the pitch
// grid below pays pointInLoop O(pts) per cell +
// closestBoundaryPoint / closestSecondFoot O(segs) per
// inside cell, and refineVCarveChains pays
// vcarveRidgeFeet (2 scans) + up to 201 distToLoopExact
// scans per ridge point — quadratic in outline density
// in every half (gon200 40x20 p.25 refine alone
// 9637x103x200 = 198.5M seg items). Both halves indexed
// at this one site, byte-identical, keep-all: pip edges
// y-bucketed by [minY,maxY) (tall edges scanned per
// query, verbatim toggle on snapshot coords); dist segs
// in a seg-AABB BVH (tight arc AABB endpoints +
// in-span cardinals + pad, nearer-child-first, prune
// only padded lower bound > best.d so ties are
// explored, verbatim foot/dist leaf arithmetic on
// snapshot values, tie = smallest seg / (seg,sub) as
// the base scan order). Gates independent per half
// (cells>=256, pts>=128 / segs>=64, finite
// |coords|<=1e6, well-formed segs, r>=0); a gated-out
// half runs the verbatim base scan, so hostile
// NaN/null/huge/neg-r forms stand (null/NaN throw or
// empty in loopPoints/bbox before this builds).
// Snapshot per call, no cross-call cache. Guard grids
// keep-all; AABB/pointInLoopIndexed keep-one at stack.
type CenterlineIndex = {
  pip: ((p: Pt) => boolean) | null;
  distHalf: {
    closest: (p: Pt) => { d: number; foot: Pt; seg: number };
    second: (
      p: Pt,
      b1: { d: number; foot: Pt; seg: number },
    ) => { d: number; foot: Pt; seg: number } | null;
    dist: (p: Pt) => number;
  } | null;
};
function centerlineIndex(
  loop: Loop,
  pts: Pt[],
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  cells: number,
): CenterlineIndex {
  const MAG = 1e6;
  const finiteCap = (v: number) => Number.isFinite(v) && Math.abs(v) <= MAG;
  let pip: CenterlineIndex["pip"] = null;
  if (cells >= 256 && pts.length >= 128 && pts.every((q) => q && finiteCap(q.x) && finiteCap(q.y))) {
    const n = pts.length;
    const ax = new Float64Array(n), ay = new Float64Array(n);
    const bx = new Float64Array(n), by = new Float64Array(n);
    const rows = Math.min(512, Math.max(16, Math.round(Math.sqrt(n) * 4)));
    const rowH = (y1 - y0) / rows;
    const buckets: number[][] = Array.from({ length: rows }, () => []);
    const tall: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = pts[i]!, b = pts[(i + n - 1) % n]!;
      ax[i] = a.x; ay[i] = a.y; bx[i] = b.x; by[i] = b.y;
      const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
      const r0 = Math.min(rows - 1, Math.max(0, Math.floor((lo - y0) / rowH)));
      const r1 = Math.min(rows - 1, Math.max(0, Math.floor((hi - y0) / rowH)));
      if (r1 - r0 + 1 > 64) tall.push(i);
      else for (let r = r0; r <= r1; r++) buckets[r]!.push(i);
    }
    pip = (p: Pt): boolean => {
      let inside = false;
      const row = Math.min(rows - 1, Math.max(0, Math.floor((p.y - y0) / rowH)));
      for (const list of [buckets[row]!, tall])
        for (const i of list)
          if (ay[i]! > p.y !== by[i]! > p.y && p.x < ((bx[i]! - ax[i]!) * (p.y - ay[i]!)) / (by[i]! - ay[i]!) + ax[i]!)
            inside = !inside;
      return inside;
    };
  }
  let distHalf: CenterlineIndex["distHalf"] = null;
  const segs = loop ? loop.segs : undefined;
  if (cells >= 256 && Array.isArray(segs) && segs.length >= 64) {
    const m = segs.length;
    const snap: Seg[] = new Array(m);
    const sX0 = new Float64Array(m), sX1 = new Float64Array(m);
    const sY0 = new Float64Array(m), sY1 = new Float64Array(m);
    let ok = true;
    for (let i = 0; i < m && ok; i++) {
      const sg = segs[i]!;
      if (!sg || typeof sg !== "object") { ok = false; break; }
      if (sg.kind === "line") {
        if (!sg.p1 || !sg.p2 || !finiteCap(sg.p1.x) || !finiteCap(sg.p1.y) || !finiteCap(sg.p2.x) || !finiteCap(sg.p2.y)) { ok = false; break; }
        snap[i] = { kind: "line", p1: { x: sg.p1.x, y: sg.p1.y }, p2: { x: sg.p2.x, y: sg.p2.y } };
        sX0[i] = Math.min(sg.p1.x, sg.p2.x); sX1[i] = Math.max(sg.p1.x, sg.p2.x);
        sY0[i] = Math.min(sg.p1.y, sg.p2.y); sY1[i] = Math.max(sg.p1.y, sg.p2.y);
      } else if (sg.kind === "arc") {
        if (!sg.c || !finiteCap(sg.c.x) || !finiteCap(sg.c.y) || !finiteCap(sg.r) || sg.r < 0 || !finiteCap(sg.a0) || !finiteCap(sg.a1)) { ok = false; break; }
        const cp: Seg = { kind: "arc", c: { x: sg.c.x, y: sg.c.y }, r: sg.r, a0: sg.a0, a1: sg.a1, ccw: sg.ccw };
        snap[i] = cp;
        const pad = 1e-7 + 1e-9 * sg.r;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const eat = (x: number, y: number) => {
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        };
        const e0 = segStart(cp), e1 = segEnd(cp);
        eat(e0.x, e0.y); eat(e1.x, e1.y);
        const span = norm(sg.ccw ? sg.a1 - sg.a0 : sg.a0 - sg.a1) || TAU;
        const cardinals: [number, number, number][] = [
          [0, sg.c.x + sg.r, sg.c.y], [Math.PI / 2, sg.c.x, sg.c.y + sg.r],
          [Math.PI, sg.c.x - sg.r, sg.c.y], [(3 * Math.PI) / 2, sg.c.x, sg.c.y - sg.r],
        ];
        for (const [a, x, y] of cardinals) {
          const rel = sg.ccw ? norm(a - sg.a0) : norm(sg.a0 - a);
          if (rel <= span) eat(x, y);
        }
        sX0[i] = minX - pad; sX1[i] = maxX + pad;
        sY0[i] = minY - pad; sY1[i] = maxY + pad;
      } else { ok = false; break; }
    }
    if (ok) {
      // Seg-AABB BVH (keep-all, leaf 8, centroid median
      // split, nearer-child-first): branch-and-bound
      // exact nearest — padded node lower bound > best.d
      // prunes (ties explored), verbatim leaf below.
      const order = Array.from({ length: m }, (_, i) => i);
      const nX0: number[] = [], nX1: number[] = [], nY0: number[] = [], nY1: number[] = [];
      const nL: number[] = [], nR: number[] = [], nS: number[] = [], nC: number[] = [];
      const build = (lo: number, hi: number): number => {
        const node = nX0.length;
        nX0.push(0); nX1.push(0); nY0.push(0); nY1.push(0);
        nL.push(-1); nR.push(-1); nS.push(lo); nC.push(hi - lo);
        let x0b = Infinity, x1b = -Infinity, y0b = Infinity, y1b = -Infinity;
        let cx0 = Infinity, cx1 = -Infinity, cy0 = Infinity, cy1 = -Infinity;
        for (let k = lo; k < hi; k++) {
          const i = order[k]!;
          x0b = Math.min(x0b, sX0[i]!); x1b = Math.max(x1b, sX1[i]!);
          y0b = Math.min(y0b, sY0[i]!); y1b = Math.max(y1b, sY1[i]!);
          const cx = (sX0[i]! + sX1[i]!) / 2, cy = (sY0[i]! + sY1[i]!) / 2;
          cx0 = Math.min(cx0, cx); cx1 = Math.max(cx1, cx);
          cy0 = Math.min(cy0, cy); cy1 = Math.max(cy1, cy);
        }
        nX0[node] = x0b; nX1[node] = x1b; nY0[node] = y0b; nY1[node] = y1b;
        if (hi - lo > 8 && (cx1 > cx0 || cy1 > cy0)) {
          const axisX = cx1 - cx0 >= cy1 - cy0;
          const mid = (lo + hi) >> 1;
          const slice = order.slice(lo, hi).sort((a, b) =>
            axisX
              ? sX0[a]! + sX1[a]! - (sX0[b]! + sX1[b]!)
              : sY0[a]! + sY1[a]! - (sY0[b]! + sY1[b]!),
          );
          for (let k = lo; k < hi; k++) order[k] = slice[k - lo]!;
          nL[node] = build(lo, mid);
          nR[node] = build(mid, hi);
          nC[node] = 0;
        }
        return node;
      };
      build(0, m);
      const nodeLb = (node: number, p: Pt): number =>
        Math.hypot(
          Math.max(nX0[node]! - p.x, 0, p.x - nX1[node]!),
          Math.max(nY0[node]! - p.y, 0, p.y - nY1[node]!),
        );
      const stackNode: number[] = [];
      const stackLb: number[] = [];
      // Verbatim closestBoundaryPoint foot for one seg.
      const footOf = (p: Pt, s: Seg): Pt => {
        if (s.kind === "line") {
          const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y;
          const len2 = dx * dx + dy * dy;
          const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / len2)) : 0;
          return { x: s.p1.x + t * dx, y: s.p1.y + t * dy };
        }
        const a = Math.atan2(p.y - s.c.y, p.x - s.c.x);
        const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
        if (rel <= arcSpan(s) + 1e-9) {
          return { x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) };
        }
        return dist(p, segStart(s)) <= dist(p, segEnd(s)) ? segStart(s) : segEnd(s);
      };
      const closest = (p: Pt): { d: number; foot: Pt; seg: number } => {
        let best = { d: Infinity, foot: { x: 0, y: 0 }, seg: -1 };
        stackNode.length = 0; stackLb.length = 0;
        stackNode.push(0); stackLb.push(nodeLb(0, p));
        while (stackNode.length) {
          const node = stackNode.pop()!, lb = stackLb.pop()!;
          if (lb * (1 - 1e-12) - 1e-9 > best.d) continue;
          if (nC[node]! > 0) {
            for (let k = nS[node]!; k < nS[node]! + nC[node]!; k++) {
              const si = order[k]!;
              const foot = footOf(p, snap[si]!);
              const d = dist(p, foot);
              if (d < best.d || (d === best.d && si < best.seg)) best = { d, foot, seg: si };
            }
          } else {
            const l = nL[node]!, r = nR[node]!;
            const ll = nodeLb(l, p), lr = nodeLb(r, p);
            if (ll <= lr) { stackNode.push(r, l); stackLb.push(lr, ll); }
            else { stackNode.push(l, r); stackLb.push(ll, lr); }
          }
        }
        return best;
      };
      const second = (
        p: Pt,
        b1: { d: number; foot: Pt; seg: number },
      ): { d: number; foot: Pt; seg: number } | null => {
        const v1x = b1.foot.x - p.x, v1y = b1.foot.y - p.y;
        const v1len = Math.hypot(v1x, v1y);
        if (v1len <= 0) return null;
        let best: { d: number; foot: Pt; seg: number } | null = null;
        let bestKey = Infinity;
        const take = (si: number, sub: number, foot: Pt): void => {
          const d = dist(p, foot);
          const key = si * 4 + sub;
          if (best === null || d < best.d || (d === best.d && key < bestKey)) {
            best = { d, foot, seg: si };
            bestKey = key;
          }
        };
        stackNode.length = 0; stackLb.length = 0;
        stackNode.push(0); stackLb.push(nodeLb(0, p));
        while (stackNode.length) {
          const node = stackNode.pop()!, lb = stackLb.pop()!;
          const bd = best === null ? Infinity : (best as { d: number }).d;
          if (lb * (1 - 1e-12) - 1e-9 > bd) continue;
          if (nC[node]! > 0) {
            for (let k = nS[node]!; k < nS[node]! + nC[node]!; k++) {
              const si = order[k]!;
              const s = snap[si]!;
              const foot = footOf(p, s);
              const vx = foot.x - p.x, vy = foot.y - p.y;
              const vl = Math.hypot(vx, vy);
              if (vl <= 0) continue;
              const cosA = Math.max(-1, Math.min(1, (v1x * vx + v1y * vy) / (v1len * vl)));
              if (Math.acos(cosA) < Math.PI / 3 && si === b1.seg) {
                if (s.kind === "arc") {
                  let sub = 0;
                  for (const sgn of [1, -1]) {
                    const f2 = arcFootAtAngle(p, s, v1x / v1len, v1y / v1len, (sgn * Math.PI) / 3);
                    if (f2 !== null) take(si, sub, f2);
                    sub++;
                  }
                }
                continue;
              }
              take(si, 0, foot);
            }
          } else {
            const l = nL[node]!, r = nR[node]!;
            const ll = nodeLb(l, p), lr = nodeLb(r, p);
            if (ll <= lr) { stackNode.push(r, l); stackLb.push(lr, ll); }
            else { stackNode.push(l, r); stackLb.push(ll, lr); }
          }
        }
        return best;
      };
      const distQ = (p: Pt): number => {
        let bestD = Infinity;
        stackNode.length = 0; stackLb.length = 0;
        stackNode.push(0); stackLb.push(nodeLb(0, p));
        while (stackNode.length) {
          const node = stackNode.pop()!, lb = stackLb.pop()!;
          if (lb * (1 - 1e-12) - 1e-9 > bestD) continue;
          if (nC[node]! > 0) {
            for (let k = nS[node]!; k < nS[node]! + nC[node]!; k++) {
              const s = snap[order[k]!]!;
              // Verbatim distToSegFull leaf (geometry/offset.ts).
              let d: number;
              if (s.kind === "line") d = distToSeg(p, s.p1, s.p2);
              else {
                const a = Math.atan2(p.y - s.c.y, p.x - s.c.x);
                const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
                const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
                d = rel <= span + 1e-9
                  ? Math.abs(dist(p, s.c) - s.r)
                  : Math.min(dist(p, segStart(s)), dist(p, segEnd(s)));
              }
              bestD = Math.min(bestD, d);
            }
          } else {
            const l = nL[node]!, r = nR[node]!;
            const ll = nodeLb(l, p), lr = nodeLb(r, p);
            if (ll <= lr) { stackNode.push(r, l); stackLb.push(lr, ll); }
            else { stackNode.push(l, r); stackLb.push(ll, lr); }
          }
        }
        return bestD;
      };
      distHalf = { closest, second, dist: distQ };
    }
  }
  return { pip, distHalf };
}

export type VCarveCenterPoint = { x: number; y: number; clearance: number };

/** Medial-axis (centerline) of a closed outline, as chains of points
 * with their boundary clearance (the local half-width, so the depth
 * at a point is vcarveDepthMm(clearance, angle)).
 *
 * Grid method (no Voronoi machinery in the tree): sample the
 * interior on a pitch grid; a sample is a ridge point when the
 * nearest boundary foot has a second foot, within half a pitch
 * of the first in distance, that is a second wall — either at
 * least 60° away in direction, or on a different segment than
 * the first foot. The angle alone would false-negative the
 * medial-axis branches at a shallow corner: where two walls meet
 * at a small angle (the V4.16-C fixture's convex arc meeting a
 * tapered side), the branch points' two feet are under 60° apart
 * although they are on different walls, and the groove along the
 * branch went uncut (29 probes, worst 0.60 mm). The segment test
 * alone would false-negative a circular outline's centre (both
 * feet on the one arc), so the two tests are an OR, not a
 * replacement. The distance test alone would false-positive on
 * points hugging a straight edge (a second foot on the same edge
 * is only d1 farther at 60°), so ridge points must also clear the
 * boundary by at least one pitch. Ridge points chain by greedy
 * nearest-neighbour walk (both directions from the seed, so a
 * spine is one chain wherever the walk starts). Chains shorter
 * than 2 points are dropped unless their clearance is at least
 * two pitches (a tiny/circular outline's centerline is one point).
 * A short chain can appear hugging a gently convex arc; it cuts
 * the intended surface (its depth is its clearance, the same rule
 * as the surface) so it is redundant, not wrong — the fixture
 * slice's sim-verify is the check for it.
 * Pitch (V4.16-C): 0.125 mm, not 0.5. The chain is a grid
 * polyline approximating the smooth medial axis; a probe up to
 * half a pitch off the polyline reads short by up to ~0.3×pitch
 * (the cone loses 1:1 laterally while the clearance field varies
 * more slowly), and at junctions the polyline's staircase misses
 * the crotch between branches. On the fixture the 0.5 mm grid
 * left 7 probes 0.13–0.15 mm above the floor against the
 * verifier's 0.10 mm tolerance (pitch + 0.05); the 0.25 mm grid
 * halved that to ~0.07 mm for the probes — but check B, which
 * reads every column, still saw a 0.113 mm extra on the lower
 * arc branch, where the grid chain sits ~0.10 mm off the true
 * axis (nearest chain point (41.52, 51.25), clearance 5.832,
 * against the true axis (41.60, 51.30), clearance 5.908). The
 * 0.125 mm grid halves that again to ~0.06 mm. The principled
 * fix (V4.16 F6) refines the chain points off-grid onto the true
 * ridge — refineVCarveChains below, a post-pass on the chained
 * points, so it cannot change chain membership. */
export function vcarveCenterline(loopIn: Loop, pitchMm = 0.125): { chains: VCarveCenterPoint[][]; pitchMm: number } {
  const loop = canonicalCenterlineLoop(loopIn);
  const pitch = pitchMm > 0 ? pitchMm : 0.125;
  const pts = loopPoints(loop);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  if (!Number.isFinite(x0) || x1 - x0 < pitch || y1 - y0 < pitch) return { chains: [], pitchMm: pitch };
  const nx = Math.floor((x1 - x0) / pitch) + 1;
  const ny = Math.floor((y1 - y0) / pitch) + 1;
  const index = centerlineIndex(loop, pts, x0, x1, y0, y1, nx * ny);
  // Ridge points, keyed by grid index.
  const ridge = new Map<number, VCarveCenterPoint>();
  const key = (ix: number, iy: number) => iy * nx + ix;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const p = { x: x0 + ix * pitch, y: y0 + iy * pitch };
      if (!(index.pip ? index.pip(p) : pointInLoop(p, pts))) continue;
      const b1 = index.distHalf ? index.distHalf.closest(p) : closestBoundaryPoint(p, loop);
      if (!(b1.d >= pitch)) continue;
      const b2 = index.distHalf ? index.distHalf.second(p, b1) : closestSecondFoot(p, loop, b1);
      const d2 = b2 === null ? Infinity : b2.d;
      if (d2 - b1.d <= 0.5 * pitch) ridge.set(key(ix, iy), { x: p.x, y: p.y, clearance: b1.d });
    }
  }
  // Chain ridge points by greedy nearest-neighbour walk, both
  // directions from the seed.
  const visited = new Set<number>();
  const chains: VCarveCenterPoint[][] = [];
  const at = (k: number): VCarveCenterPoint | undefined => ridge.get(k);
  const nearestUnvisited = (from: VCarveCenterPoint, radius: number): number | null => {
    let bestK: number | null = null;
    let bestD = Infinity;
    const [fx, fy] = [from.x, from.y];
    const r = Math.ceil(radius / pitch);
    const ix0 = Math.max(0, Math.round((fx - x0) / pitch) - r);
    const ix1 = Math.min(nx - 1, Math.round((fx - x0) / pitch) + r);
    const iy0 = Math.max(0, Math.round((fy - y0) / pitch) - r);
    const iy1 = Math.min(ny - 1, Math.round((fy - y0) / pitch) + r);
    for (let iy = iy0; iy <= iy1; iy++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const k = key(ix, iy);
        if (visited.has(k)) continue;
        const q = at(k);
        if (!q) continue;
        const d = Math.hypot(q.x - fx, q.y - fy);
        if (d <= radius && d < bestD) { bestD = d; bestK = k; }
      }
    }
    return bestK;
  };
  for (const [k0, p0] of ridge) {
    if (visited.has(k0)) continue;
    visited.add(k0);
    const chain: VCarveCenterPoint[] = [p0];
    // Forward walk.
    for (;;) {
      const nk = nearestUnvisited(chain[chain.length - 1], 1.6 * pitch);
      if (nk === null) break;
      visited.add(nk);
      chain.push(at(nk)!);
    }
    // Backward walk from the seed.
    for (;;) {
      const nk = nearestUnvisited(chain[0], 1.6 * pitch);
      if (nk === null) break;
      visited.add(nk);
      chain.unshift(at(nk)!);
    }
    const maxClear = Math.max(...chain.map((c) => c.clearance));
    if (chain.length >= 2 || maxClear >= 2 * pitch) chains.push(chain);
  }
  chains.sort((a, b) => b.length - a.length);
  return { chains: refineVCarveChains(chains, loop, pitch, index), pitchMm: pitch };
}

/** Refine centerline chain points off-grid onto the true ridge
 * (V4.16 F6). A grid chain point sits up to a pitch off the medial
 * axis, and the cone cuts at depth = clearance, so the point cuts
 * up to ~0.1 mm shallow there (on the fixture's taper loop the
 * worst grid point is 0.080 mm off-ridge under the feet-based
 * measure — past the 0.06 mm the 0.125 grid was credited with).
 *
 * The ridge normal comes from the point's two feet, not from the
 * chain: the chain is a grid staircase, so its neighbour direction
 * zigzags and its perpendicular has an along-ridge component — the
 * search then runs to the boundary instead of finding the ridge
 * (measured: 66 points still off-ridge after a chain-direction
 * refinement). The ridge direction t keeps the distances to the
 * two walls equal to first order (t·u1 = t·u2 for the unit vectors
 * u1, u2 from the point to its feet), so the ridge normal is
 * u1 − u2, normalised. For each point, maximise the clearance
 * along that normal (t in [-pitch, +pitch], 0.005 mm steps,
 * distToLoopExact — the true segments, not the sampled polygon)
 * and take the argmax with its clearance. Points with no second
 * foot, or feet nearly in the same direction (|u1 − u2| < 0.1 —
 * no reliable normal), are left alone. Single-point chains refine
 * with the same feet-based normal — the normal needs no chain
 * direction, and a single grid point is NOT already the local max
 * (V4.16 F13: worst 0.030 mm off-ridge, 0.0241 mm short on
 * clearance, across 133 measured single-point chains, 49 over the
 * 0.01 mm bar — the old "already the local max" claim was measured
 * false). This is a post-pass on the chained points, so it cannot
 * change chain membership — the greedy walk already ran on the
 * grid — and it cannot gouge: a cone cut at depth = clearance(p)
 * is at or above the intended surface everywhere (clearance is
 * 1-Lipschitz, the F5 argument), and the refined clearance is
 * the true local maximum, so the refined depth is the intended
 * depth at that point. */
function refineVCarveChains(
  chains: VCarveCenterPoint[][],
  loop: Loop,
  pitch: number,
  index: CenterlineIndex,
): VCarveCenterPoint[][] {
  return chains.map((chain) =>
    chain.map((p) => {
      const feet = index.distHalf
        ? (() => {
            const first = index.distHalf.closest(p);
            const second = index.distHalf.second(p, first);
            return second === null ? null : { first, second };
          })()
        : vcarveRidgeFeet(p, loop);
      if (feet === null) return p;
      const u1x = (feet.first.foot.x - p.x) / feet.first.d;
      const u1y = (feet.first.foot.y - p.y) / feet.first.d;
      const u2x = (feet.second.foot.x - p.x) / feet.second.d;
      const u2y = (feet.second.foot.y - p.y) / feet.second.d;
      let nx = u1x - u2x, ny = u1y - u2y;
      const nl = Math.hypot(nx, ny);
      if (nl < 0.1) return p;
      nx /= nl; ny /= nl;
      let bestT = 0, bestC = p.clearance;
      for (let t = -pitch; t <= pitch + 1e-9; t += 0.005) {
        const q = { x: p.x + t * nx, y: p.y + t * ny };
        const c = index.distHalf ? index.distHalf.dist(q) : distToLoopExact(q, loop);
        if (c > bestC) { bestC = c; bestT = t; }
      }
      if (bestT === 0) return p;
      return { x: p.x + bestT * nx, y: p.y + bestT * ny, clearance: bestC };
    }),
  );
}

/** Centerline-run stats for one V-carve loop (V4.16 F6) — the
 * geometry buildVCarve's centerline passes actually cut, for the
 * estimator. Mirrors buildVCarve's centerline traversal for one
 * loop (refined chains → extend ends → split narrow/wide → the
 * emitted narrow runs, same emission rule: a <2-point run only
 * when its max clearance is at least two pitches) and returns the
 * quantities estVCarve prices, not the runs themselves:
 * - feedMm: total feed length at depth (run polylines including
 *   the end extensions), in 3D: consecutive points differ in
 *   depth as well as in x/y (depth = clearance / tan(θ/2)), and
 *   the generator's feed moves charge the 3D length — the 2D
 *   polyline under-prices the fixture's feed by 15.2 mm.
 * - runs: number of emitted narrow runs (one entry each: one
 *   plunge + one up-rapid + the feed).
 * - firstDepthMm / lastDepthMm: Σ depth (clearance / tan(θ/2),
 *   the generator's own heightAt) of each run's first/last point
 *   — the plunge down is gap + firstDepth, the up-rapid is gap +
 *   lastDepth, where gap is the clearance gap the estimator adds.
 * - acrossMm: Σ dist(end of run k, start of run k+1) WITHIN the
 *   loop — the horizontal rapids between runs. The rapid into a
 *   loop's first run is excluded from acrossMm: the first section's
 *   is inter-entry travel (E3's plan-level domain); later sections'
 *   are the vcarve_entry_mm chain (V4.16 F12).
 * - firstPt / lastPt: the first emitted run's first point and the
 *   last emitted run's last point (V4.16 F12) — the section's entry
 *   and exit, for chaining the inter-section rapids in buildVCarve's
 *   emission order. Undefined when the loop emits no run.
 * The mirror is kept honest by the fixture test, which pins these
 * numbers against the toolpaths the generator actually emits for
 * the same loop. */
export function vcarveCenterlineStats(
  loop: Loop, toolR: number, angleDeg: number, pitchMm = 0.125,
): { feedMm: number; runs: number; firstDepthMm: number; lastDepthMm: number; acrossMm: number; firstPt?: { x: number; y: number }; lastPt?: { x: number; y: number } } {
  const pitch = pitchMm > 0 ? pitchMm : 0.125;
  const { chains: rawChains } = vcarveCenterline(loop, pitch);
  const chains = extendVCarveChainEnds(rawChains, loop);
  const tanHalf = Math.tan(((angleDeg / 2) * Math.PI) / 180);
  let feedMm = 0, runs = 0, firstDepthMm = 0, lastDepthMm = 0, acrossMm = 0;
  let firstPt: { x: number; y: number } | undefined;
  let lastPt: { x: number; y: number } | undefined;
  let prevEnd: { x: number; y: number } | null = null;
  for (const chain of chains) {
    const { narrow } = splitVCarveChain(chain, toolR);
    for (const run of narrow) {
      const maxClear = Math.max(...run.map((c) => c.clearance));
      if (run.length < 2 && maxClear < 2 * pitch) continue;
      // 3D feed length: consecutive points differ in depth as well
      // as in x/y (depth = clearance / tan(θ/2), the generator's
      // own heightAt) — the moves charge the 3D length.
      let len = 0;
      for (let i = 1; i < run.length; i++) {
        const a = run[i - 1]!, b = run[i]!;
        const dz = (b.clearance - a.clearance) / tanHalf;
        len += Math.hypot(b.x - a.x, b.y - a.y, dz);
      }
      feedMm += len;
      runs += 1;
      firstDepthMm += run[0]!.clearance / tanHalf;
      lastDepthMm += run[run.length - 1]!.clearance / tanHalf;
      if (!firstPt) firstPt = { x: run[0]!.x, y: run[0]!.y };
      lastPt = { x: run[run.length - 1]!.x, y: run[run.length - 1]!.y };
      if (prevEnd !== null) {
        acrossMm += Math.hypot(run[0]!.x - prevEnd.x, run[0]!.y - prevEnd.y);
      }
      prevEnd = { x: run[run.length - 1]!.x, y: run[run.length - 1]!.y };
    }
  }
  return { feedMm, runs, firstDepthMm, lastDepthMm, acrossMm, firstPt, lastPt };
}

/** Inter-section entry rapids for one V-carve layer (V4.16 F12):
 * the horizontal rapids buildVCarve charges between the sections it
 * emits in order (per loop: centerline, boundary, strip/contours,
 * endmill/supplement; loops in order),
 * chained from the sections' first/last points (the stats'
 * firstPt/lastPt). The rapid into the FIRST section is excluded —
 * that rapid starts at the previous entry's end, so it is inter-entry
 * travel (E3's plan-level domain). A section with no emitted runs or
 * lines has no endpoints and emits no op, so it is skipped. The
 * boundary pass IS a chain section (F12 slack: vcarveFlatStats'
 * boundarySections, one per lobe, first == last == lobe start),
 * inserted between the centerline and the strip/contours in emission
 * order — without it the chain priced the direct jump and
 * under-priced by the boundary detour's triangle slack (0.063 mm
 * on the fixture, 161 mm on a two-lobe dumbbell). With it the
 * chain is the flown path: fixture F1 strip contours 108.708 mm;
 * fixture fallback (boundary lobe + contour family, F4 §4)
 * 59.610 + 0.113 + 60.203 = 119.926 mm. */
export function vcarveEntryMm(
  sections: ReadonlyArray<{ firstPt?: { x: number; y: number }; lastPt?: { x: number; y: number } }>,
): number {
  let mm = 0;
  let prevEnd: { x: number; y: number } | null = null;
  for (const s of sections) {
    if (!s.firstPt || !s.lastPt) continue;
    if (prevEnd !== null) mm += Math.hypot(s.firstPt.x - prevEnd.x, s.firstPt.y - prevEnd.y);
    prevEnd = s.lastPt;
  }
  return mm;
}

/** Ridge-bounded raster step for V-bit flat clearing (V4.16 slice B):
 * adjacent tip paths spaced `step` apart leave a ridge of height
 * step / (2 * tan(θ/2)) on the flat bottom (each tip's cone rises
 * at the bit angle from the flat). The step is chosen so the ridge
 * is at most 0.05 mm — the sim's band-check tolerance is 0.1 mm,
 * so a 0.05 mm ridge passes with margin. 90° -> 0.10 mm; 60° ->
 * 0.058 mm. The tool's own stepover_mm is NOT used here: it is an
 * endmill stepover (40% of diameter), which would leave a ridge
 * over a millimetre tall. */
export function vcarveFlatRidgeStepMm(angleDeg: number): number {
  return 2 * 0.05 * vcarveTanHalf(angleDeg);
}

// Flat raster keep index (v426flatrasterkeepindex):
// vcarveFlatRaster keep() below pays pointInLoop O(pts) +
// distToLoopExact O(segs) per grid sample — both quadratic
// on dense outlines (flown sibling of the indexed
// estimator mirror, flatstatskeepindex §4.2). These two
// helpers index each half at this one site only, with the
// verbatim leaf/fallback so every verdict is identical:
// dist needs only the boolean distToLoopExact < T (AABB
// tree, prune only past T + margin, verbatim leaf), inside
// is parity over y-bucket edges (verbatim toggle). Gate:
// estKeeps >= 64 and items > 64 per half, else the
// verbatim scan (few/small dead; flatstatskeepindex
// prototype break-even, same keep shape). AABB builder /
// pointInLoopIndexed keep-one at stack across guard
// grids/facinggrid/flatstats/supplement; this site's
// wiring is disjoint (execution vcarveFlatRaster only).
function flatRasterKeepDistIndex(
  loop: Loop,
  estKeeps: number,
  threshold: number,
): (x: number, y: number) => boolean {
  const verbatim = (x: number, y: number) =>
    distToLoopExact({ x, y }, loop) < threshold;
  if (!(estKeeps >= 64) || !(threshold > 0)) return verbatim;
  const ok = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1e7;
  type Item = {
    seg: Seg;
    minX: number; minY: number; maxX: number; maxY: number;
  };
  const items: Item[] = [];
  for (const sg of loop.segs) {
    if (sg.kind === "line") {
      if (!ok(sg.p1.x) || !ok(sg.p1.y) || !ok(sg.p2.x) || !ok(sg.p2.y)) return verbatim;
      items.push({
        seg: sg,
        minX: Math.min(sg.p1.x, sg.p2.x), minY: Math.min(sg.p1.y, sg.p2.y),
        maxX: Math.max(sg.p1.x, sg.p2.x), maxY: Math.max(sg.p1.y, sg.p2.y),
      });
    } else {
      if (!ok(sg.c.x) || !ok(sg.c.y) || !ok(sg.r) || sg.r < 0 || !ok(sg.a0) || !ok(sg.a1)) return verbatim;
      const pad = 1e-7 + 1e-9 * sg.r;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const eat = (x: number, y: number) => {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      };
      const e0 = segStart(sg), e1 = segEnd(sg);
      eat(e0.x, e0.y); eat(e1.x, e1.y);
      const span = norm(sg.ccw ? sg.a1 - sg.a0 : sg.a0 - sg.a1) || TAU;
      const cardinals: [number, number, number][] = [
        [0, sg.c.x + sg.r, sg.c.y], [Math.PI / 2, sg.c.x, sg.c.y + sg.r],
        [Math.PI, sg.c.x - sg.r, sg.c.y], [(3 * Math.PI) / 2, sg.c.x, sg.c.y - sg.r],
      ];
      for (const [a, x, y] of cardinals) {
        const rel = sg.ccw ? norm(a - sg.a0) : norm(sg.a0 - a);
        if (rel <= span) eat(x, y);
      }
      items.push({ seg: sg, minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad });
    }
  }
  if (items.length <= 64) return verbatim;
  type Node = {
    minX: number; minY: number; maxX: number; maxY: number;
    leaf: Item[] | null; left: Node | null; right: Node | null;
  };
  const build = (lo: number, hi: number): Node => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let cMinX = Infinity, cMinY = Infinity, cMaxX = -Infinity, cMaxY = -Infinity;
    for (let i = lo; i < hi; i++) {
      const it = items[i]!;
      minX = Math.min(minX, it.minX); maxX = Math.max(maxX, it.maxX);
      minY = Math.min(minY, it.minY); maxY = Math.max(maxY, it.maxY);
      const cx = (it.minX + it.maxX) / 2, cy = (it.minY + it.maxY) / 2;
      cMinX = Math.min(cMinX, cx); cMaxX = Math.max(cMaxX, cx);
      cMinY = Math.min(cMinY, cy); cMaxY = Math.max(cMaxY, cy);
    }
    if (hi - lo <= 8) return { minX, minY, maxX, maxY, leaf: items.slice(lo, hi), left: null, right: null };
    const mid = (lo + hi) >> 1;
    if (cMaxX > cMinX || cMaxY > cMinY) {
      const byX = cMaxX - cMinX >= cMaxY - cMinY;
      const part = items.slice(lo, hi).sort((a, b) => byX
        ? (a.minX + a.maxX) - (b.minX + b.maxX)
        : (a.minY + a.maxY) - (b.minY + b.maxY));
      for (let i = 0; i < part.length; i++) items[lo + i] = part[i]!;
    }
    return { minX, minY, maxX, maxY, leaf: null, left: build(lo, mid), right: build(mid, hi) };
  };
  const root = build(0, items.length);
  const leafDist = (x: number, y: number, sg: Seg): number => {
    // Verbatim distToSegFull leaf (geometry/offset.ts).
    const p = { x, y };
    if (sg.kind === "line") return distToSeg(p, sg.p1, sg.p2);
    const a = Math.atan2(p.y - sg.c.y, p.x - sg.c.x);
    const span = norm(sg.ccw ? sg.a1 - sg.a0 : sg.a0 - sg.a1) || TAU;
    const rel = sg.ccw ? norm(a - sg.a0) : norm(sg.a0 - a);
    if (rel <= span + 1e-9) return Math.abs(dist(p, sg.c) - sg.r);
    return Math.min(dist(p, segStart(sg)), dist(p, segEnd(sg)));
  };
  const pruneAt = threshold + 1e-7 + 1e-9 * Math.abs(threshold);
  const stack: Node[] = [];
  return (x: number, y: number) => {
    if (!ok(x) || !ok(y)) return verbatim(x, y);
    stack.length = 0;
    stack.push(root);
    while (stack.length) {
      const node = stack.pop()!;
      const dx = Math.max(node.minX - x, 0, x - node.maxX);
      const dy = Math.max(node.minY - y, 0, y - node.maxY);
      if (Math.hypot(dx, dy) >= pruneAt) continue;
      if (node.leaf) {
        for (const it of node.leaf) {
          if (leafDist(x, y, it.seg) < threshold) return true;
        }
      } else {
        stack.push(node.right!, node.left!);
      }
    }
    return false;
  };
}

function flatRasterKeepInsideIndex(
  pts: Pt[],
  estKeeps: number,
): (x: number, y: number) => boolean {
  const verbatim = (x: number, y: number) => pointInLoop({ x, y }, pts);
  if (!(estKeeps >= 64) || pts.length <= 64) return verbatim;
  const ok = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1e7;
  let y0 = Infinity, y1 = -Infinity;
  for (const pt of pts) {
    if (!ok(pt.x) || !ok(pt.y)) return verbatim;
    y0 = Math.min(y0, pt.y);
    y1 = Math.max(y1, pt.y);
  }
  if (!(y1 > y0)) return verbatim;
  const nb = Math.min(256, Math.max(16, Math.ceil(Math.sqrt(pts.length) * 4)));
  const h = (y1 - y0) / nb;
  const buckets: number[][] = Array.from({ length: nb }, () => []);
  const always: number[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const yi = pts[i]!.y;
    const yj = pts[(i + n - 1) % n]!.y;
    const lo = Math.min(yi, yj), hi = Math.max(yi, yj);
    if (!(hi > lo)) continue;
    if (hi - lo > (y1 - y0) / 2) { always.push(i); continue; }
    const first = Math.max(0, Math.min(nb - 1, Math.floor((lo - y0) / h)));
    const last = Math.max(0, Math.min(nb - 1, Math.floor((hi - y0) / h)));
    for (let b = first; b <= last; b++) buckets[b]!.push(i);
  }
  let qx = 0, qy = 0, inside = false;
  const toggle = (i: number) => {
    const a = pts[i]!, b = pts[(i + n - 1) % n]!;
    // Verbatim pointInLoop toggle (geometry/offset.ts).
    if (a.y > qy !== b.y > qy && qx < ((b.x - a.x) * (qy - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  };
  return (x: number, y: number) => {
    if (!ok(x) || !(y >= y0 && y < y1)) return verbatim(x, y);
    qx = x; qy = y; inside = false;
    const b = Math.max(0, Math.min(nb - 1, Math.floor((y - y0) / h)));
    for (const i of buckets[b]!) toggle(i);
    for (const i of always) toggle(i);
    return inside;
  };
}

/** Flat-bottom raster for one simple outline (V4.16 slice B):
 * horizontal tip paths at the flat depth, spaced one step apart,
 * over the flat region (points inside the loop at least `insetMm`
 * from the boundary — the bit radius on the V-bit path, the bit
 * radius plus the flat endmill's radius on the V4.25 F1 path, so
 * the endmill's disc reaches exactly the flat boundary and never
 * the slope). Mirrors facingRaster's sampling (0.5 mm sample,
 * endpoint snap by bisection so the tip reaches the flat boundary
 * instead of stopping a sample short, boundary lines at
 * y0+inset / y1-inset, inset lines on each side of every
 * horizontal edge) — the same strips the facing validator caught
 * apply to a V-bit flat. No islands: a simple outline, the same
 * assumption the centerline makes. */
export function vcarveFlatRaster(
  loop: Loop, insetMm: number, step: number,
): { y: number; runs: [number, number][] }[] {
  const pts = loopPoints(loop);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  const usableStep = step > 0 && Number.isFinite(step);
  const effStep = y1 > y0 ? Math.max(step, (y1 - y0) / 2000) : step;
  // Grid keep lower bound (snaps/edgeYs only add keeps)
  // gates the keep index per half; keep is never called
  // on a degenerate step, so estKeeps stays 0 there.
  const estKeeps = usableStep && Number.isFinite(x1 - x0) && Number.isFinite(y1 - y0) && effStep > 0
    ? (Math.floor((x1 - x0) / 0.5) + 1) * (Math.ceil((y1 - y0) / effStep) + 1)
    : 0;
  const keepInside = flatRasterKeepInsideIndex(pts, estKeeps);
  const keepNear = flatRasterKeepDistIndex(loop, estKeeps, insetMm - 0.01);
  // keep: the centre region for this raster, {clearance >=
  // insetMm} — the whole flat on the V-bit path, the endmill's
  // interior on the F1 path (the band between is the strip
  // contours', vcarveStripContours — V4.25 F4).
  const keep = (x: number, y: number): boolean => {
    if (!keepInside(x, y) && !pointInLoopExact({ x, y }, loop)) return false;
    if (keepNear(x, y)) return false;
    return true;
  };
  const sample = 0.5;
  const snapLeft = (x: number, y: number): number => {
    let lo = Math.max(x0, x - sample);
    let hi = x;
    if (keep(lo, y)) return lo;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2;
      if (keep(mid, y)) hi = mid;
      else lo = mid;
    }
    return hi;
  };
  const snapRight = (x: number, y: number): number => {
    let lo = x;
    let hi = Math.min(x1, x + sample);
    if (keep(hi, y)) return hi;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2;
      if (keep(mid, y)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const runsAt = (y: number): [number, number][] => {
    const runs: [number, number][] = [];
    let runStart: number | null = null;
    let prevX = x0;
    for (let x = x0; x <= x1 + 1e-9; x += sample) {
      const ok = keep(x, y);
      if (ok && runStart === null) runStart = x;
      if (!ok && runStart !== null) {
        runs.push([runStart, prevX]);
        runStart = null;
      }
      prevX = x;
    }
    if (runStart !== null) runs.push([runStart, prevX]);
    return runs.map(([a, b]) => [snapLeft(a, y), snapRight(b, y)] as [number, number]);
  };
  // Stepover cap (v426vcarverasterstep): this raster runs on the
  // flat endmill's stepover_mm, not the ridge step. A validated
  // stepover_pct near 0 rounds (makeEndmill, 3dp) to a tiny or
  // zero stepover, and a stored plan tool can carry any value —
  // the walk was h/step lines unbounded (0 hung on ceil(h/0);
  // negative/NaN/Infinity invented the two boundary lines). Cap
  // identically to the stats raster mirror (vcarveFlatStats,
  // v426vcarvetinystep: effective step floored at height/2000,
  // degenerate step invents nothing) so flown == priced. Where
  // the cap binds the lines sit wider than the stepover asked
  // for — still far inside the endmill diameter at any sane
  // height (binds only below stepover height/2000; legit 40%
  // stepover binds past ~5000 mm of height) — and the estimator
  // prices the same capped lines. Below the cap the step is
  // untouched, byte-identical.
  const lines: { y: number; runs: [number, number][] }[] = [];
  if (usableStep) {
    const n = Math.max(0, Math.ceil((y1 - y0) / effStep));
    for (let k = 0; k <= n; k++) {
      const y = Math.min(y0 + k * effStep, y1);
      const runs = runsAt(y);
      if (runs.length) lines.push({ y, runs });
    }
    const yBot = y0 + insetMm;
    const yTop = y1 - insetMm;
    if (lines.length === 0 || lines[0]!.y > yBot + 0.05) {
      const runs = runsAt(yBot);
      if (runs.length) lines.unshift({ y: yBot, runs });
    }
    if (lines.length === 0 || lines[lines.length - 1]!.y < yTop - 0.05) {
      const runs = runsAt(yTop);
      if (runs.length) lines.push({ y: yTop, runs });
    }
  }
  const edgeYs = new Set<number>();
  for (const s of loop.segs) {
    if (s.kind !== "line" || !s.p1 || !s.p2) continue;
    if (Math.abs(s.p1.y - s.p2.y) < 1e-9) edgeYs.add(Math.round(s.p1.y * 1e6) / 1e6);
  }
  const hasLineNear = (y: number): boolean => lines.some((l) => Math.abs(l.y - y) <= 0.05);
  for (const ey of usableStep ? edgeYs : []) {
    for (const y of [ey + insetMm, ey - insetMm]) {
      if (y < y0 - 1e-9 || y > y1 + 1e-9) continue;
      if (hasLineNear(y)) continue;
      const runs = runsAt(y);
      if (runs.length) lines.push({ y, runs });
    }
  }
  lines.sort((a, b) => a.y - b.y);
  return lines;
}

/** Split a centerline chain into maximal runs of narrow
 * (clearance < toolR) and wide (clearance >= toolR) points, in
 * chain order. A tapered outline's chain is narrow at its ends
 * and wide in the middle; the narrow runs still get centerline
 * passes and the wide runs are covered by the flat clearing. */
function splitVCarveChain(chain: VCarveCenterPoint[], toolR: number): { narrow: VCarveCenterPoint[][]; wide: VCarveCenterPoint[][] } {
  const narrow: VCarveCenterPoint[][] = [];
  const wide: VCarveCenterPoint[][] = [];
  let cur: VCarveCenterPoint[] = [];
  let curWide = false;
  for (const c of chain) {
    const w = c.clearance >= toolR;
    if (cur.length === 0) {
      cur = [c];
      curWide = w;
      continue;
    }
    if (w === curWide) {
      cur.push(c);
      continue;
    }
    (curWide ? wide : narrow).push(cur);
    cur = [c];
    curWide = w;
  }
  if (cur.length) (curWide ? wide : narrow).push(cur);
  return { narrow, wide };
}

/** Walk index for extendVCarveChainEnds (v426chainendwalkindex):
 * the extension walk rescanned the unchanged loop per 0.1mm
 * step — pointInLoop O(pts) + distToLoopExact O(segs), <=21
 * queries per chain end (~26/chain on a real comb; a subdivided
 * comb50 is 1050 + 1000 queries over 4060 segs). Each half is
 * indexed lazily: the first 16 queries of a half run verbatim,
 * so a walk that breaks early never pays a build, and query
 * 17+ builds that half's index once per call (snapshot, no
 * cross-call cache; failed validation = verbatim for the rest
 * of the call). Identical verdicts/values, so extended chains
 * are byte-identical:
 * - inside: y-band edge index (the pointinloopgrid /
 *   facinggrid inside form — keep one at stack). An edge
 *   toggles only for minY <= p.y < maxY; edges are inserted
 *   into every band they span (tall edges, spanning > nb/4
 *   bands, go to an always-scanned list; zero-height edges
 *   never toggle), candidates run the verbatim pointInLoop
 *   toggle, and parity xor is order-free. p.y outside
 *   [y0, y1) toggles nothing.
 * - clearance: AABB BVH over the segs (line endpoint bbox;
 *   arc tight endpoint + cardinal bbox, span verbatim, pad
 *   1e-7 + 1e-9r; median split, leaf <= 8). The exact min is
 *   required (it is appended as the point's clearance), so a
 *   node is pruned only when its bbox lower bound exceeds
 *   best + 1e-7 + 1e-9|best| — pruned segs provably cannot
 *   attain the min — and leaves run verbatim distToSegFull.
 * Verbatim fallback per half: fewer than 128 pts/segs, any
 * non-finite or |coord| > 1e7 point/seg field, negative arc
 * radius, non-finite angle, zero y extent, or a non-finite /
 * huge query (the NaN-clearance poison is preserved). */
function chainEndWalkIndex(
  pts: Pt[], loop: Loop,
): { inside: (p: Pt) => boolean; clearance: (p: Pt) => number } {
  const bounded = (v: number): boolean => Number.isFinite(v) && Math.abs(v) <= 1e7;
  let insideQueries = 0;
  let insideState: {
    bands: number[][]; tall: number[]; y0: number; y1: number; nb: number;
  } | null | undefined;
  const inside = (p: Pt): boolean => {
    if (!bounded(p.x) || !bounded(p.y)) return pointInLoop(p, pts);
    insideQueries++;
    if (insideQueries <= 16 || pts.length < 128) return pointInLoop(p, pts);
    if (insideState === undefined) {
      insideState = null;
      let y0 = Infinity, y1 = -Infinity, ok = true;
      for (const q of pts) {
        if (!bounded(q.x) || !bounded(q.y)) { ok = false; break; }
        y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y);
      }
      if (ok && y1 > y0) {
        const nb = Math.max(1, Math.ceil(Math.sqrt(pts.length)));
        const bandOf = (y: number): number =>
          Math.max(0, Math.min(nb - 1, Math.floor(((y - y0) / (y1 - y0)) * nb)));
        const bands: number[][] = Array.from({ length: nb }, () => []);
        const tall: number[] = [];
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const a = pts[i]!, b = pts[j]!;
          if (a.y === b.y) continue;
          const blo = bandOf(Math.min(a.y, b.y));
          const bhi = bandOf(Math.max(a.y, b.y));
          if (bhi - blo > nb / 4) tall.push(i);
          else for (let band = blo; band <= bhi; band++) bands[band]!.push(i);
        }
        insideState = { bands, tall, y0, y1, nb };
      }
    }
    if (!insideState) return pointInLoop(p, pts);
    const { bands, tall, y0, y1, nb } = insideState;
    if (p.y < y0 || p.y >= y1) return false;
    const band = Math.max(0, Math.min(nb - 1, Math.floor(((p.y - y0) / (y1 - y0)) * nb)));
    let result = false;
    for (const list of [bands[band]!, tall]) {
      for (const i of list) {
        const a = pts[i]!, b = pts[i === 0 ? pts.length - 1 : i - 1]!;
        if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
          result = !result;
        }
      }
    }
    return result;
  };

  type SegBox = {
    seg: Seg; minX: number; minY: number; maxX: number; maxY: number;
    cx: number; cy: number;
  };
  type Node = {
    minX: number; minY: number; maxX: number; maxY: number;
    left: Node | null; right: Node | null; items: SegBox[] | null;
  };
  let distQueries = 0;
  let distState: Node | null | undefined;
  const clearance = (p: Pt): number => {
    if (!bounded(p.x) || !bounded(p.y)) return distToLoopExact(p, loop);
    distQueries++;
    if (distQueries <= 16 || loop.segs.length < 128) return distToLoopExact(p, loop);
    if (distState === undefined) {
      distState = null;
      const items: SegBox[] = [];
      let ok = true;
      for (const s of loop.segs) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const grow = (q: Pt): void => {
          minX = Math.min(minX, q.x); minY = Math.min(minY, q.y);
          maxX = Math.max(maxX, q.x); maxY = Math.max(maxY, q.y);
        };
        if (s.kind === "line") {
          if (!s.p1 || !s.p2 || !bounded(s.p1.x) || !bounded(s.p1.y)
            || !bounded(s.p2.x) || !bounded(s.p2.y)) { ok = false; break; }
          grow(s.p1); grow(s.p2);
          const pad = 1e-7;
          items.push({
            seg: s, minX: minX - pad, minY: minY - pad,
            maxX: maxX + pad, maxY: maxY + pad,
            cx: (minX + maxX) / 2, cy: (minY + maxY) / 2,
          });
        } else {
          if (!s.c || !bounded(s.c.x) || !bounded(s.c.y)
            || !Number.isFinite(s.r) || s.r < 0 || s.r > 1e7
            || !Number.isFinite(s.a0) || !Number.isFinite(s.a1)) { ok = false; break; }
          grow(segStart(s)); grow(segEnd(s));
          const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
          for (const a of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
            const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
            if (rel <= span + 1e-9) {
              grow({ x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) });
            }
          }
          const pad = 1e-7 + 1e-9 * s.r;
          items.push({
            seg: s, minX: minX - pad, minY: minY - pad,
            maxX: maxX + pad, maxY: maxY + pad,
            cx: (minX + maxX) / 2, cy: (minY + maxY) / 2,
          });
        }
      }
      if (ok && items.length) {
        const build = (list: SegBox[]): Node => {
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          let cx0 = Infinity, cy0 = Infinity, cx1 = -Infinity, cy1 = -Infinity;
          for (const it of list) {
            minX = Math.min(minX, it.minX); minY = Math.min(minY, it.minY);
            maxX = Math.max(maxX, it.maxX); maxY = Math.max(maxY, it.maxY);
            cx0 = Math.min(cx0, it.cx); cy0 = Math.min(cy0, it.cy);
            cx1 = Math.max(cx1, it.cx); cy1 = Math.max(cy1, it.cy);
          }
          if (list.length <= 8 || (cx1 === cx0 && cy1 === cy0)) {
            return { minX, minY, maxX, maxY, left: null, right: null, items: list };
          }
          const sorted = [...list].sort((a, b) =>
            cx1 - cx0 >= cy1 - cy0 ? a.cx - b.cx : a.cy - b.cy);
          const mid = sorted.length >> 1;
          return {
            minX, minY, maxX, maxY,
            left: build(sorted.slice(0, mid)),
            right: build(sorted.slice(mid)),
            items: null,
          };
        };
        distState = build(items);
      }
    }
    if (!distState) return distToLoopExact(p, loop);
    const lowerBound = (n: Node): number => Math.hypot(
      Math.max(n.minX - p.x, p.x - n.maxX, 0),
      Math.max(n.minY - p.y, p.y - n.maxY, 0),
    );
    let best = Infinity;
    const stack: Node[] = [distState];
    while (stack.length) {
      const node = stack.pop()!;
      if (lowerBound(node) > best + 1e-7 + 1e-9 * Math.abs(best)) continue;
      if (node.items) {
        for (const it of node.items) best = Math.min(best, distToSegFull(p, it.seg));
      } else if (node.left && node.right) {
        // Nearer child last on the stack, so it is visited first.
        if (lowerBound(node.left) <= lowerBound(node.right)) {
          stack.push(node.right, node.left);
        } else {
          stack.push(node.left, node.right);
        }
      }
    }
    return best;
  };
  return { inside, clearance };
}

/** Extend each centerline chain's ends toward the outline walls
 * (V4.16-C). A ridge point needs clearance >= the grid pitch, so a
 * chain ends ~a pitch short of a corner or outline end — and the
 * V-bit cone loses depth 1:1 laterally, so the columns between the
 * chain end and the wall read up to ~0.15 mm above the intended
 * floor (the V4.16-C fixture's check B extra sat at the taper's
 * narrow-end corner, (99.76, 56.17), 0.155 mm thick). The extension
 * steps from each chain end (0.1 mm steps, at most 2 mm) while the
 * point stays inside the loop with clearance >= 0.05 mm, appending
 * points cut at depth = their own clearance. A chain end near a
 * corner aims at the corner, not along the chain: the grid
 * polyline's last segment is a grid direction, and on the taper's
 * narrow end it points due east from (99.52, 56.5), walking past
 * the corner instead of into the wedge — the direction-only
 * extension left the corner cluster untouched. The corner is the
 * wedge apex, so aiming at it walks the tip into the wedge, where
 * the clearance drops slowly along the bisector and the cone keeps
 * up; a chain end with no corner nearby extends along the chain
 * direction instead (a flat wall needs no aiming — the cone and
 * the intended floor coincide there). An extension point can never
 * gouge: clearance is 1-Lipschitz, so a cone cut at depth =
 * clearance(p) is at or above the intended surface everywhere
 * (the same argument as the F5 arc chain). The last appended point
 * sits ~0.05 mm from the wall, inside the sim's 2-column boundary
 * excuse, so the remaining shortfall is below tolerance. The
 * extension lives here, not in vcarveCenterline: the centerline's
 * contract is ridge points only (clearance >= pitch), and
 * extension points are reach points, not ridge points. */
export function extendVCarveChainEnds(
  chains: VCarveCenterPoint[][],
  loopIn: Loop,
): VCarveCenterPoint[][] {
  // Split vertices are not corners: aim only at canonical joints.
  const loop = canonicalCenterlineLoop(loopIn);
  const step = 0.1;
  const minClearance = 0.05;
  const maxSteps = 20;
  const maxVertexDist = 1.5;
  const pts = loopPoints(loop);
  // The loop's vertices (segment joints — corners and arc ends):
  // a chain end near a corner aims at the corner, not along the
  // chain (see below).
  const vertices: Pt[] = [];
  for (const s of loop.segs) {
    const sp = segPoints(s);
    for (const p of [sp[0]!, sp[sp.length - 1]!]) {
      if (!vertices.some((v) => Math.hypot(v.x - p.x, v.y - p.y) < 1e-6)) vertices.push(p);
    }
  }
  const walkIndex = chainEndWalkIndex(pts, loop);
  const walk = (px: number, py: number, ux: number, uy: number): VCarveCenterPoint[] => {
    const added: VCarveCenterPoint[] = [];
    let x = px;
    let y = py;
    for (let s = 0; s < maxSteps; s++) {
      x += ux * step;
      y += uy * step;
      const p = { x, y };
      if (!walkIndex.inside(p)) break;
      const clearance = walkIndex.clearance(p);
      if (clearance < minClearance) break;
      added.push({ x, y, clearance });
    }
    return added;
  };
  const extendEnd = (chain: VCarveCenterPoint[], fromTail: boolean): VCarveCenterPoint[] => {
    const end = chain[fromTail ? chain.length - 1 : 0]!;
    const next = chain[fromTail ? chain.length - 2 : 1]!;
    const dx = end.x - next.x;
    const dy = end.y - next.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return [];
    const ux = dx / len;
    const uy = dy / len;
    // A chain end near a corner aims at the corner. The grid
    // polyline's last segment is a grid direction — on the taper's
    // narrow end it points due east (1, 0) from (99.52, 56.5),
    // walking along y = 56.5 past the corner (100, 56) instead of
    // into the wedge, so the old direction-only extension left the
    // corner cluster (99.76, 56.17) untouched. The corner is the
    // wedge apex: aiming at it walks the tip into the wedge, where
    // the clearance drops slowly along the bisector and the cone
    // keeps up. Only a vertex in the forward hemisphere counts
    // (behind the end would retrace the chain); if aiming at it
    // adds nothing, fall back to the chain direction.
    let best: Pt | null = null;
    let bestD = Infinity;
    for (const v of vertices) {
      const vx = v.x - end.x;
      const vy = v.y - end.y;
      const d = Math.hypot(vx, vy);
      if (d > maxVertexDist || d >= bestD) continue;
      if (vx * ux + vy * uy <= 0) continue;
      best = v;
      bestD = d;
    }
    if (best) {
      const vx = (best.x - end.x) / bestD;
      const vy = (best.y - end.y) / bestD;
      const aimed = walk(end.x, end.y, vx, vy);
      if (aimed.length > 0) return aimed;
    }
    return walk(end.x, end.y, ux, uy);
  };
  return chains.map((chain) => {
    if (chain.length < 2) return chain;
    const head = extendEnd(chain, false);
    const tail = extendEnd(chain, true);
    return [...head.reverse(), ...chain, ...tail];
  });
}

/** Edge chamfer pass (v428chamferdetect): one V-bit
 * contour pass around the chamfer's top contour. The bit
 * axis flies offset OUTWARD from the top contour by
 *   axisOffset = tipMargin*tan(half) + max(height*tan(half), width)
 * with the tip tipMargin below the chamfer bottom, so
 * the cone's inner edge meets the top contour at the top
 * face and the wall outline at the chamfer bottom —
 * tangent to the chamfer plane when the bit angle matches
 * the measured chamfer, and never inside the part when
 * the angle is off within the classifier's tolerance
 * (the max() term shifts the axis out; the residual is a
 * lip, never a gouge). Refuses by name when the est
 * record is missing/hostile, the tool is not the est
 * V-bit, the bit cannot reach, or the axis offset does
 * not form one closed loop. */
export interface ChamferCollisionCtx {
  /** Neighbour part outline points (own part excluded by
   * the caller) in the contour's frame. */
  keepOuts?: { name: string; pts: Pt[] }[];
  /** Clamp footprints in the contour's frame (placed
   * clamps; a bottom edge's flipped groove vs mirrored
   * re-clamp is the same isometry). */
  clamps?: { id: string; x: number; y: number; w: number; d: number }[];
  /** Profile tab bridge thickness + part thickness: an
   * outer ring groove whose tip reaches the tab band
   * would sever the tabs holding the part. */
  tabThicknessMm?: number;
  partThicknessMm?: number;
}

export function buildChamfer(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "v-bit" || typeof tool.angle_deg !== "number") {
    fail("tool_not_vbit", `Chamfer layer ${layer.layer} needs a V-bit tool with angle_deg (got kind ${tool.kind})`);
  }
  assertToolMagnitude(tool, true);
  const rec = layer.est?.chamfer_edge as unknown as { width_mm?: unknown; height_mm?: unknown; tip_margin_mm?: unknown; ring?: unknown; contour_radius_mm?: unknown; wall_radius_mm?: unknown; centre_mm?: unknown; partial?: unknown; edge?: unknown } | undefined;
  if (rec?.edge !== undefined && rec.edge !== "top" && rec.edge !== "bottom") {
    fail(
      "chamfer_record_missing",
      `Chamfer layer ${layer.layer} carries a hostile est.chamfer_edge.edge ${JSON.stringify(rec.edge)} — refusing to guess which setup flies it`,
    );
  }
  const width = rec?.width_mm;
  const height = rec?.height_mm;
  const margin = rec?.tip_margin_mm;
  if (
    typeof width !== "number" || !Number.isFinite(width) || width <= 0 || width > 1000 ||
    typeof height !== "number" || !Number.isFinite(height) || height <= 0 || height > 1000 ||
    typeof margin !== "number" || !Number.isFinite(margin) || margin < 0 || margin > 100
  ) {
    fail(
      "chamfer_record_missing",
      `Chamfer layer ${layer.layer} carries no usable est.chamfer_edge record (width/height/tip_margin) — refusing to guess the chamfer geometry`,
    );
  }
  const angle = tool.angle_deg;
  if (
    typeof layer.est?.vbit_angle_deg === "number" &&
    Math.abs(layer.est!.vbit_angle_deg! - angle) > 0.01
  ) {
    fail(
      "chamfer_tool_mismatch",
      `Chamfer layer ${layer.layer} was classified for a ${layer.est!.vbit_angle_deg} deg V-bit, plan tool ${tool.id} is ${angle} deg`,
    );
  }
  const tanHalf = Math.tan(((angle / 2) * Math.PI) / 180);
  const reachR = (height + margin) * tanHalf;
  if (reachR > tool.dia_mm / 2 + 1e-9) {
    fail(
      "chamfer_beyond_reach",
      `Chamfer layer ${layer.layer}: height ${height} mm + tip margin ${margin} mm at ${angle} deg needs bit radius ${reachR.toFixed(2)} mm, tool ${tool.id} dia ${tool.dia_mm} mm gives ${(tool.dia_mm / 2).toFixed(2)} mm`,
    );
  }
  if (loops.length !== 1) {
    fail(
      "chamfer_contour_ambiguous",
      `Chamfer layer ${layer.layer} carries ${loops.length} contours — exactly one top contour flies`,
    );
  }
  const axisOffset = margin * tanHalf + Math.max(height * tanHalf, width);
  // Circular ring (v428circularchamfer): an outer disc/
  // boss ring offsets the axis outward like a straight
  // top chamfer; a pocket rim offsets inward, the cone's
  // outer surface landing on the rim cone. A hostile ring
  // value, or an inward offset collapsing past the ring
  // centre, refuses by name.
  const ring = rec?.ring;
  if (ring !== undefined && ring !== "outer" && ring !== "pocket") {
    fail(
      "chamfer_record_missing",
      `Chamfer layer ${layer.layer} carries a hostile est.chamfer_edge.ring ${JSON.stringify(ring)} — refusing to guess the chamfer geometry`,
    );
  }
  const pocketRing = ring === "pocket";
  if (pocketRing) {
    const contourR = typeof rec?.contour_radius_mm === "number" &&
        Number.isFinite(rec.contour_radius_mm) && rec.contour_radius_mm > 0
      ? rec.contour_radius_mm
      : null;
    if (contourR !== null && axisOffset >= contourR) {
      fail(
        "chamfer_ring_axis_collapse",
        `Pocket-rim chamfer layer ${layer.layer}: axis offset ${axisOffset.toFixed(2)} mm inward reaches the ring centre (contour R${contourR} mm) — the V-bit groove would gouge the opposite pocket wall; shrink the chamfer or chamfer by hand`,
      );
    }
  }
  // Partial span (v428partialarcchamfer): the record
  // carries the measured chamfered portion of the edge;
  // the axis flies exactly that span, feathered at the
  // terminations, never extended past the endpoints. A
  // hostile/inconsistent span record, endpoints off the
  // layer contour, or an inward normal refuses by name.
  let partialSpan: PartialChamferSpan | null = null;
  let partialGeom: PartialChamferGeom | null = null;
  if (rec?.partial !== undefined) {
    const centre = Array.isArray(rec.centre_mm) && rec.centre_mm.length === 2 &&
        rec.centre_mm.every((v) => typeof v === "number" && Number.isFinite(v))
      ? (rec.centre_mm as [number, number])
      : undefined;
    partialGeom = {
      widthMm: width, heightMm: height, tipMarginMm: margin,
      angleDeg: angle,
      ...(centre ? { centreMm: centre } : {}),
      ...(typeof rec.contour_radius_mm === "number"
        ? { contourRadiusMm: rec.contour_radius_mm }
        : {}),
      ...(typeof rec.wall_radius_mm === "number"
        ? { wallRadiusMm: rec.wall_radius_mm }
        : {}),
      ...(ring === "outer" || ring === "pocket" ? { ring } : {}),
    };
    const checked = validatePartialSpan(rec.partial, partialGeom);
    if ("error" in checked) {
      fail(
        "chamfer_partial_span_mismatch",
        `Chamfer layer ${layer.layer}: ${checked.error} — refusing to fly a guessed partial span; re-plan from the STEP`,
      );
    }
    partialSpan = checked.span;
    if (partialSpan.kind === "straight" && ring !== undefined) {
      fail(
        "chamfer_partial_span_mismatch",
        `Chamfer layer ${layer.layer}: a partial straight span carries a ring disposition (${JSON.stringify(ring)}) — refusing to guess the chamfer geometry`,
      );
    }
    const contour = loops[0]!;
    for (const [i, e] of partialSpan.endpoints_mm.entries()) {
      const d = distToLoopExact({ x: e[0], y: e[1] }, contour);
      if (d > 0.2) {
        fail(
          "chamfer_partial_span_mismatch",
          `Chamfer layer ${layer.layer}: partial span endpoint ${i} (${e[0]},${e[1]}) sits ${d.toFixed(2)} mm off the layer contour — the span is over-extended or stale; re-plan from the STEP`,
        );
      }
    }
    // Interior span points on the contour too
    // (v428bottompocketrimpartialarc): a wrongly-mirrored
    // arc record can land both endpoints on the contour
    // arc while its sweep crosses the sharp remainder —
    // the sim loader already drops such a record
    // (partialSpanContourError); the generator refuses
    // it by the same name before it can cut.
    const contourError = partialSpanContourError(
      partialSpan, partialGeom, contour);
    if (contourError) {
      fail(
        "chamfer_partial_span_mismatch",
        `Chamfer layer ${layer.layer}: ${contourError} — refusing to fly a guessed partial span; re-plan from the STEP`,
      );
    }
    if (partialSpan.kind === "straight") {
      const [e1, e2] = partialSpan.endpoints_mm;
      const [nx, ny] = partialSpan.normal_mm!;
      const mid = { x: (e1[0] + e2[0]) / 2, y: (e1[1] + e2[1]) / 2 };
      const contourPts = loopPoints(contour);
      const outPt = { x: mid.x + nx * (width / 2), y: mid.y + ny * (width / 2) };
      const inPt = { x: mid.x - nx * (width / 2), y: mid.y - ny * (width / 2) };
      if (pointInLoop(outPt, contourPts) || !pointInLoop(inPt, contourPts)) {
        fail(
          "chamfer_partial_span_mismatch",
          `Chamfer layer ${layer.layer}: partial span normal (${nx},${ny}) does not point out of the contour — the V-bit axis would fly into the part; refusing`,
        );
      }
      // The span segment itself must lie on the contour,
      // not just its endpoints (a chord across a corner
      // would cut the sharp remainder).
      for (const f of [0.25, 0.5, 0.75]) {
        const q = { x: e1[0] + (e2[0] - e1[0]) * f, y: e1[1] + (e2[1] - e1[1]) * f };
        if (distToLoopExact(q, contour) > 0.2) {
          fail(
            "chamfer_partial_span_mismatch",
            `Chamfer layer ${layer.layer}: partial span segment leaves the layer contour — refusing to fly a guessed partial span; re-plan from the STEP`,
          );
        }
      }
    }
  }
  // Groove collisions (v428circularchamfer, generalizing
  // the v428chamfersideb bottom checks to every chamfer):
  // the groove reaches axisOffset + cone radius at the
  // face plane from the contour, on the waste side
  // (outside an outer/straight contour, inside a pocket
  // rim). A neighbour outline or clamp footprint inside
  // that reach would be cut; an outer ring groove whose
  // tip reaches the profile tab band would sever the tabs.
  const grooveReach = axisOffset + (height + margin) * tanHalf;
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    const contour = loops[0]!;
    const contourPts = loopPoints(contour);
    const inGroove = (pt: Pt): boolean => {
      // Partial span: only the span's groove can cut —
      // a neighbour by the sharp remainder is safe.
      const dReach = partialSpan && partialGeom
        ? partialSpanDistanceMm(partialSpan, partialGeom, pt)
        : distToLoopExact(pt, contour);
      if (dReach >= grooveReach - 1e-9) return false;
      const inside = pointInLoop(pt, contourPts);
      return pocketRing ? inside : !inside;
    };
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some(inGroove)) {
        fail("chamfer_neighbour_collision", `Chamfer layer ${layer.layer}: the V-bit groove reaches ${grooveReach.toFixed(2)} mm from the chamfer contour and neighbour part ${ko.name} stands inside that reach — move the parts apart, shrink the chamfer, or chamfer on the router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let fx = -c.w / 2; fx <= c.w / 2 + 1e-9 && !hit; fx += Math.max(1, c.w / 8)) {
        for (let fy = -c.d / 2; fy <= c.d / 2 + 1e-9 && !hit; fy += Math.max(1, c.d / 8)) {
          if (inGroove({ x: c.x + fx, y: c.y + fy })) hit = true;
        }
      }
      if (hit) {
        fail("chamfer_clamp_collision", `Chamfer layer ${layer.layer}: the V-bit groove reaches ${grooveReach.toFixed(2)} mm from the chamfer contour and clamp ${c.id} at (${c.x},${c.y}) stands inside that reach — move the clamp in guides or chamfer on the router table`);
      }
    }
  }
  if (
    // Top form only: a bottom partial span's tab band
    // is priced from the bottom face below
    // (v428bottompartialchamfer) — a thick tab bridge
    // standing above the bottom chamfer plane is safe.
    ((ring === "outer" || partialSpan !== null) && rec?.edge !== "bottom") &&
    typeof ctx?.tabThicknessMm === "number" && ctx.tabThicknessMm > 0 &&
    typeof ctx?.partThicknessMm === "number" && ctx.partThicknessMm > 0 &&
    height + margin >= ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9
  ) {
    fail(
      "chamfer_tab_collision",
      `${partialSpan ? "Partial chamfer" : "Circular chamfer ring"} layer ${layer.layer}: groove tip depth ${(height + margin).toFixed(2)} mm reaches the profile tab band (part ${ctx.partThicknessMm} mm, tab bridge ${ctx.tabThicknessMm} mm) — the groove would sever the tabs; thin the tabs, shrink the chamfer, or chamfer on the router table`,
    );
  }
  // Bottom chamfer tab band (v428bottomedgesideb): the
  // chamfer plane stands height_mm above the bottom
  // face at the wall; a height reaching the tab bridge
  // thickness severs the tabs before the side-B profile.
  if (
    rec?.edge === "bottom" && ring !== "pocket" &&
    typeof ctx?.tabThicknessMm === "number" && ctx.tabThicknessMm > 0 &&
    height >= ctx.tabThicknessMm - 1e-9
  ) {
    fail(
      "chamfer_tab_collision",
      `Bottom chamfer layer ${layer.layer}: chamfer height ${height.toFixed(2)} mm reaches the ${ctx.tabThicknessMm} mm tab band — flying it before the side-B profile would sever the tabs; shrink the chamfer or chamfer on the router table`,
    );
  }
  const zTop = part.top_z - layer.start_depth;
  const zTip = zTop - height - margin;
  if (partialSpan && partialGeom) {
    // Partial span axis: exactly the measured span,
    // tip feathered by the contour-distance cap at the
    // terminations (partialAxisPoints) so the cone
    // never gouges the sharp remainder or the
    // terminating feature. Entry/exit are the feather
    // itself — no plunge at full depth, no overrun.
    const axisPts = partialAxisPoints(partialSpan, partialGeom, loops[0]!, zTop);
    const first = axisPts[0]!;
    const last = axisPts[axisPts.length - 1]!;
    const moves: Move[] = [
      mvRapid(first.x, first.y, clearanceZ),
      ...axisPts.map((q) => mvFeed(q.x, q.y, q.z)),
      mvRapid(last.x, last.y, clearanceZ),
    ];
    return [{
      operation: "chamfer",
      layer: layer.layer,
      tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s,
      plunge_mm_s: tool.plunge_mm_s,
      spindle_rpm: tool.spindle_rpm,
      pass: { kind: "finish", stepdown_index: null },
      z_mm: null,
      z_top_mm: r3(zTop),
      z_bottom_mm: r3(zTip),
      tabs: null,
      moves,
      skipped: [],
      notes: [
        `partial chamfer V-bit ${angle}° dia ${tool.dia_mm} mm; width ${width} mm, height ${height} mm, ` +
        `${partialSpan.kind} span ${partialSpan.span_length_mm} mm ` +
        `(${partialSpan.endpoints_mm[0][0]},${partialSpan.endpoints_mm[0][1]})-` +
        `(${partialSpan.endpoints_mm[1][0]},${partialSpan.endpoints_mm[1][1]}), ` +
        `termination ${partialSpan.termination[0]}/${partialSpan.termination[1]}, ` +
        `axis offset ${axisOffset.toFixed(2)} mm ${pocketRing ? "inward from the pocket opening" : "outward from the span contour"}, ` +
        `tip ${margin} mm below the chamfer bottom mid-span, feathered entry/exit at the terminations`,
      ],
    }];
  }
  // Miter joins: a round axis arc around a sharp corner
  // gouges the chamfer corner diagonal (the cone drops
  // below both face planes); the mitered axis corner keeps
  // the cone tangent to both planes.
  const segs = offsetLoop(loops[0]!, pocketRing ? -axisOffset : axisOffset, { join: "miter" });
  if (!segs || !segs.length) {
    fail(
      "chamfer_offset_failed",
      `Chamfer layer ${layer.layer}: top contour offset by ${axisOffset.toFixed(2)} mm does not form a closed axis path`,
    );
  }
  const start = segStart(segs[0]!);
  const moves: Move[] = [
    mvRapid(start.x, start.y, clearanceZ),
    mvFeed(start.x, start.y, zTip),
    ...contourMoves(segs, zTip, zTip),
  ];
  const end = lastXY(moves) ?? start;
  // Close the loop back to the start (contourMoves flies
  // each segment to its end; the last end is the start on
  // a closed contour, but fly the closing chord if the
  // offset left a gap).
  if (Math.hypot(end.x - start.x, end.y - start.y) > 1e-9) {
    moves.push(mvFeed(start.x, start.y, zTip));
  }
  moves.push(mvRapid(start.x, start.y, clearanceZ));
  return [{
    operation: "chamfer",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(zTop),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `chamfer V-bit ${angle}° dia ${tool.dia_mm} mm; width ${width} mm, height ${height} mm, ` +
      `axis offset ${axisOffset.toFixed(2)} mm ${pocketRing ? "inward from the pocket-rim contour" : "outward from the top contour"}, tip ${margin} mm below the chamfer bottom`,
    ],
  }];
}

/** Countersink pass (v428countersinkfly top,
 * v428bottomcountersink bottom/pocket-floor): one
 * V-bit plunge per hole centre, axis on the hole axis,
 * tip to the cone apex (apex_depth below the opening
 * plane — top face, pocket floor at start_depth, or
 * the former bottom face in the flipped side-B frame
 * the dispatch mirrors) so the bit cone lands exactly
 * on the modeled cone. Runs after the drill/pocket
 * (toolplan rank + depends_on), so the tip travels in
 * the drilled hole past the cone. Refuses by name
 * when the est record is missing/hostile/inconsistent
 * (apex/depth not the measured cone at the recorded
 * angle), the tool is not the est V-bit, the bit
 * cannot reach the cone opening radius, centres do
 * not match the opening circles, or a neighbour/clamp
 * stands inside the cone disc (bottom form). */
export function buildCountersink(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "v-bit" || typeof tool.angle_deg !== "number") {
    fail("tool_not_vbit", `Countersink layer ${layer.layer} needs a V-bit tool with angle_deg (got kind ${tool.kind})`);
  }
  assertToolMagnitude(tool, true);
  const rec = layer.est?.countersink as unknown as {
    hole_dia_mm?: unknown; top_dia_mm?: unknown; depth_mm?: unknown;
    included_angle_deg?: unknown; apex_depth_mm?: unknown; edge?: unknown;
  } | undefined;
  const topDia = rec?.top_dia_mm;
  const depth = rec?.depth_mm;
  const apexDepth = rec?.apex_depth_mm;
  const holeDia = rec?.hole_dia_mm;
  if (
    typeof topDia !== "number" || !Number.isFinite(topDia) || topDia <= 0 || topDia > 1000 ||
    typeof depth !== "number" || !Number.isFinite(depth) || depth <= 0 || depth > 1000 ||
    typeof apexDepth !== "number" || !Number.isFinite(apexDepth) || apexDepth < depth || apexDepth > 1000 ||
    typeof holeDia !== "number" || !Number.isFinite(holeDia) || holeDia <= 0 || holeDia >= topDia
  ) {
    fail(
      "countersink_record_missing",
      `Countersink layer ${layer.layer} carries no usable est.countersink record (hole/top/depth/apex) — refusing to guess the cone geometry`,
    );
  }
  if (
    rec?.edge !== undefined && rec.edge !== "bottom" &&
    rec.edge !== "pocket_floor" && rec.edge !== "bottom_pocket_floor"
  ) {
    fail(
      "countersink_record_missing",
      `Countersink layer ${layer.layer} carries an unknown est.countersink.edge ${JSON.stringify(rec.edge)} — refusing to guess the opening face`,
    );
  }
  // Record consistency: apex/depth must be the measured
  // cone at the recorded included angle — a hostile
  // over-deep apex or wrong-angle record refuses by
  // name instead of plunging a guessed cone.
  const included = rec?.included_angle_deg;
  if (
    typeof included !== "number" || !Number.isFinite(included) ||
    included <= 0 || included >= 180
  ) {
    fail(
      "countersink_record_missing",
      `Countersink layer ${layer.layer} carries no usable est.countersink.included_angle_deg — refusing to guess the cone angle`,
    );
  }
  const tanHalfRec = Math.tan(((included as number) / 2) * (Math.PI / 180));
  const apexWant = (topDia as number) / 2 / tanHalfRec;
  const depthWant =
    ((topDia as number) - (holeDia as number)) / 2 / tanHalfRec;
  if (
    Math.abs((apexDepth as number) - apexWant) > 0.05 ||
    Math.abs((depth as number) - depthWant) > 0.05
  ) {
    fail(
      "countersink_record_mismatch",
      `Countersink layer ${layer.layer}: est.countersink apex_depth ${apexDepth} mm / depth ${depth} mm ` +
        `do not match the measured cone D${topDia} over hole D${holeDia} at included angle ${included} deg ` +
        `(apex ${apexWant.toFixed(2)} mm, depth ${depthWant.toFixed(2)} mm) — refusing to plunge a guessed cone; re-plan from the STEP`,
    );
  }
  const angle = tool.angle_deg;
  if (
    typeof layer.est?.vbit_angle_deg === "number" &&
    Math.abs(layer.est!.vbit_angle_deg! - angle) > 0.01
  ) {
    fail(
      "countersink_tool_mismatch",
      `Countersink layer ${layer.layer} was classified for a ${layer.est!.vbit_angle_deg} deg V-bit, plan tool ${tool.id} is ${angle} deg`,
    );
  }
  if (topDia / 2 > tool.dia_mm / 2 + 1e-9) {
    fail(
      "countersink_beyond_reach",
      `Countersink layer ${layer.layer}: cone top dia ${topDia} mm needs bit radius ${(topDia / 2).toFixed(2)} mm, tool ${tool.id} dia ${tool.dia_mm} mm gives ${(tool.dia_mm / 2).toFixed(2)} mm`,
    );
  }
  const centres = (layer.centres ?? [])
    .map(([x, y]) => ({ x, y }))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  if (!centres.length) {
    fail("countersink_no_centres", `Countersink layer ${layer.layer} has no hole centres in job.json`);
  }
  if (loops.length && loops.length !== centres.length) {
    fail(
      "countersink_centres_mismatch",
      `Countersink layer ${layer.layer} carries ${centres.length} centres but ${loops.length} top circles — refusing to guess which holes fly`,
    );
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    const topR = (topDia as number) / 2;
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) =>
        centres.some((c) => Math.hypot(pt.x - c.x, pt.y - c.y) < topR - 1e-9))) {
        fail("countersink_neighbour_collision", `Countersink layer ${layer.layer}: the V-bit cone disc reaches ${topR.toFixed(2)} mm from the hole axis and neighbour part ${ko.name} stands inside that disc — move the parts apart or countersink on the drill press`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const hit = centres.some((cen) => {
        const ex = Math.max(Math.abs(c.x - cen.x) - c.w / 2, 0);
        const ey = Math.max(Math.abs(c.y - cen.y) - c.d / 2, 0);
        return Math.hypot(ex, ey) < topR - 1e-9;
      });
      if (hit) {
        fail("countersink_clamp_collision", `Countersink layer ${layer.layer}: the V-bit cone disc reaches ${topR.toFixed(2)} mm from the hole axis and clamp ${c.id} at (${c.x},${c.y}) stands inside that disc — move the clamp in guides or countersink on the drill press`);
      }
    }
  }
  const zTop = part.top_z - layer.start_depth;
  const zTip = zTop - apexDepth;
  const moves: Move[] = [];
  for (const c of centres) {
    moves.push(mvRapid(c.x, c.y, clearanceZ));
    moves.push(mvFeed(c.x, c.y, zTip));
    moves.push(mvRapid(c.x, c.y, clearanceZ));
  }
  return [{
    operation: "countersink",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(zTop),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `countersink V-bit ${angle}° dia ${tool.dia_mm} mm; hole D${holeDia} cone top D${topDia} ` +
      `depth ${depth} mm, tip plunged on the hole axis to the cone apex ${apexDepth} mm below the opening plane`,
    ],
  }];
}


/** Thread milling pass (v428threadmilling): helical
 * interpolation of the recorded single-form thread
 * mill inside the drilled tap hole — descend on the
 * hole axis to one pitch below the thread bottom
 * (runout), radial lead-in to the orbit radius
 * (major - tool dia)/2 so the tool edge reaches the
 * major radius exactly, helix up one pitch per
 * revolution to one pitch above the thread top,
 * radial lead-out to the axis, retract. Runs after
 * the drill/countersink, before the profile
 * (toolplan rank). Refuses by name when the est
 * record is missing/hostile/inconsistent (over-deep
 * past a blind floor, over-wide past the measured
 * hole, pitch/tool mismatch — the shared record
 * validation), the plan tool is not the recorded
 * thread mill, centres do not match the major
 * circles, or a neighbour/clamp stands inside the
 * major disc. */
export function buildThreadMilling(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "thread-mill" ||
      typeof tool.pitch_mm !== "number" || typeof tool.reach_mm !== "number") {
    fail("thread_milling_tool_mismatch",
      `thread_milling layer ${layer.layer} needs a thread-mill tool with pitch_mm/reach_mm (got kind ${tool.kind})`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateThreadMillingRecord(
    (layer.est as { thread_milling?: unknown } | undefined)?.thread_milling);
  if ("error" in checked) {
    fail("thread_milling_record_missing",
      `thread_milling layer ${layer.layer} carries no usable est.thread_milling record (${checked.error}) — refusing to guess the thread geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01 ||
      Math.abs(tool.pitch_mm! - rec.tool_pitch_mm) > 0.01 ||
      Math.abs(tool.reach_mm! - rec.tool_reach_mm) > 0.01) {
    fail("thread_milling_tool_mismatch",
      `thread_milling layer ${layer.layer} was classified for a thread mill dia ${rec.tool_dia_mm} mm pitch ${rec.tool_pitch_mm} mm reach ${rec.tool_reach_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm pitch ${tool.pitch_mm} mm reach ${tool.reach_mm} mm`);
  }
  const pocketDepth = threadOpeningOffsetMm(rec);
  if (Math.abs(layer.start_depth - (pocketDepth + rec.start_depth_mm)) > 0.01 ||
      Math.abs(layer.cut_depth - rec.thread_depth_mm) > 0.01) {
    fail("thread_milling_record_mismatch",
      `thread_milling layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record start/thread depth ${rec.start_depth_mm}/${rec.thread_depth_mm} mm${rec.counterbore_dia_mm !== undefined ? ` from the counterbore floor (counterbore D${rec.counterbore_dia_mm} depth ${rec.counterbore_depth_mm} mm, opening offset ${pocketDepth} mm)` : rec.edge === "pocket_floor" ? ` below the pocket floor (pocket depth ${pocketDepth} mm)` : rec.edge === "bottom_pocket_floor" ? ` above the bottom pocket floor (pocket depth ${pocketDepth} mm from the bottom face)` : ""} — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  const centres = (layer.centres ?? [])
    .map(([x, y]) => ({ x, y }))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  if (!centres.length) {
    fail("thread_milling_no_centres", `thread_milling layer ${layer.layer} has no hole centres in job.json`);
  }
  if (loops.length && loops.length !== centres.length) {
    fail("thread_milling_centres_mismatch",
      `thread_milling layer ${layer.layer} carries ${centres.length} centres but ${loops.length} major circles — refusing to guess which holes fly`);
  }
  const majorR = rec.major_dia_mm / 2;
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) =>
        centres.some((c) => Math.hypot(pt.x - c.x, pt.y - c.y) < majorR - 1e-9))) {
        fail("thread_milling_neighbour_collision", `thread_milling layer ${layer.layer}: the ${rec.thread} major disc reaches ${majorR.toFixed(2)} mm from the hole axis and neighbour part ${ko.name} stands inside that disc — move the parts apart or hand tap`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const hit = centres.some((cen) => {
        const ex = Math.max(Math.abs(c.x - cen.x) - c.w / 2, 0);
        const ey = Math.max(Math.abs(c.y - cen.y) - c.d / 2, 0);
        return Math.hypot(ex, ey) < majorR - 1e-9;
      });
      if (hit) {
        fail("thread_milling_clamp_collision", `thread_milling layer ${layer.layer}: the ${rec.thread} major disc reaches ${majorR.toFixed(2)} mm from the hole axis and clamp ${c.id} at (${c.x},${c.y}) stands inside that disc — move the clamp in guides or hand tap`);
      }
    }
  }
  // Bottom thread (v428bottomthreadmilling): built in
  // the pre-mirror frame against the flipped stock top
  // (part.top_z = sheet thickness, depths from the
  // former bottom face), then mirrorMoves flips XY
  // through the datum. The mirror also flips arc
  // direction, so the bottom helix is built CW-rising
  // here and lands CCW-rising toward the opening in
  // machine coordinates — right-hand, never the
  // left-hand thread a naive mirror would cut.
  const bottom = rec.edge === "bottom" ||
    rec.edge === "bottom_pocket_floor";
  // Pocket-floor thread (v428pocketfloorthread): depths
  // measure from the pocket floor, pocketDepth below
  // the part top; the helix is the same right-hand
  // side-A helix, entered through the pocket.
  const zThreadTop = part.top_z - pocketDepth - rec.start_depth_mm;
  const zEnvelopeBottom = zThreadTop - rec.thread_depth_mm - rec.pitch_mm;
  // A through thread's runout would dip below the part
  // bottom (stock bottom in job coords) — the helix
  // starts AT the part bottom instead; the last pitch
  // at the exit edge is the physical incomplete thread.
  const zStart = Math.max(
    zEnvelopeBottom, part.top_z - pocketDepth - rec.hole_depth_mm);
  const zHelixTop = zThreadTop + rec.pitch_mm;
  const orbit = (rec.major_dia_mm - tool.dia_mm) / 2;
  // Half-revolution arcs: rise is exactly one pitch per
  // revolution over the recorded turns (runout both
  // ends). A fractional final turn flies its exact
  // remainder arc.
  const halfTurns = ((zHelixTop - zStart) / rec.pitch_mm) * 2;
  const fullHalves = Math.floor(halfTurns + 1e-9);
  const moves: Move[] = [];
  for (const c of centres) {
    moves.push(mvRapid(c.x, c.y, clearanceZ));
    moves.push(mvFeed(c.x, c.y, zStart));
    moves.push(mvFeed(c.x + orbit, c.y, zStart));
    let z = zStart;
    let side = 1;
    for (let k = 0; k < fullHalves; k++) {
      z += rec.pitch_mm / 2;
      const endX = c.x - side * orbit;
      moves.push(mvArc(endX, c.y, z, -side * orbit, 0, bottom));
      side = -side;
    }
    const frac = halfTurns - fullHalves;
    if (frac > 1e-9) {
      const a0 = side > 0 ? 0 : Math.PI;
      const a1 = a0 + (bottom ? -frac : frac) * Math.PI;
      const startX = c.x + side * orbit;
      moves.push(mvArc(
        c.x + orbit * Math.cos(a1), c.y + orbit * Math.sin(a1),
        zHelixTop, c.x - startX, 0, bottom,
      ));
      moves.push(mvFeed(c.x, c.y, zHelixTop));
    } else {
      moves.push(mvFeed(c.x, c.y, zHelixTop));
    }
    moves.push(mvRapid(c.x, c.y, clearanceZ));
  }
  return [{
    operation: "thread_milling",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(zThreadTop),
    z_bottom_mm: r3(zThreadTop - rec.thread_depth_mm),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `${rec.thread} internal thread milling${rec.counterbore_dia_mm !== undefined ? ` (counterbore D${rec.counterbore_dia_mm} depth ${rec.counterbore_depth_mm} mm${rec.edge === "bottom" ? " opening on the bottom face, side-B flip setup, right-hand helix mirrored through the flip datum" : rec.edge === "pocket_floor" ? ` in the pocket floor, pocket depth ${rec.pocket_depth_mm} mm, pocket wall clearance ${rec.pocket_wall_clearance_mm} mm` : rec.edge === "bottom_pocket_floor" ? ` in the bottom pocket floor, pocket depth ${rec.pocket_depth_mm} mm from the bottom face, pocket wall clearance ${rec.pocket_wall_clearance_mm} mm, side-B flip setup, right-hand helix mirrored through the flip datum` : ""}, counterbore ${rec.edge === "bottom" || rec.edge === "bottom_pocket_floor" ? "ceiling" : "floor"} Z ${rec.opening_z_mm}, right-hand helix after the ${rec.edge === "bottom_pocket_floor" ? "side-B pocket, counterbore drill and drill from the counterbore ceiling" : "counterbore drill and drill from the counterbore floor"}, counterbore never double-flown)` : rec.edge === "bottom_pocket_floor" ? ` (bottom pocket floor opening Z ${rec.opening_z_mm}, pocket depth ${pocketDepth} mm from the bottom face, pocket wall clearance ${rec.pocket_wall_clearance_mm} mm, side-B flip setup, right-hand helix mirrored through the flip datum after the side-B pocket and drill from the pocket floor)` : bottom ? " (bottom opening, side-B flip setup, right-hand helix mirrored through the flip datum)" : rec.edge === "pocket_floor" ? ` (pocket floor opening Z ${rec.opening_z_mm}, pocket depth ${pocketDepth} mm, pocket wall clearance ${rec.pocket_wall_clearance_mm} mm, right-hand helix after the pocket and drill from the pocket floor)` : ""}: thread mill dia ${tool.dia_mm} mm pitch ${rec.tool_pitch_mm} mm reach ${rec.tool_reach_mm} mm from ${rec.tool_source}; ` +
      `hole D${rec.hole_dia_mm} ${rec.hole_kind} depth ${rec.hole_depth_mm} mm, thread depth ${rec.thread_depth_mm} mm from start depth ${rec.start_depth_mm} mm, ` +
      `${rec.turns} helical turns at orbit ${orbit.toFixed(2)} mm (tool edge to major D${rec.major_dia_mm}), lead-in/out on the hole axis` +
      (rec.countersink_top_dia_mm !== undefined
        ? `; countersink cone top D${rec.countersink_top_dia_mm} depth ${rec.countersink_depth_mm} mm flown by its own layer, never double-flown`
        : ""),
    ],
  }];
}

/** Modeled keyhole hanging slot pass (v428keyholeslot):
 * the recorded keyhole/T-slot bit plunges its cutter
 * through the entry hole to the undercut floor,
 * traverses the slot centreline at undercut depth
 * (neck in the narrow slot, head cutting the undercut
 * under the retaining lip), returns to the entry —
 * the head is wider than the slot, so it can never
 * retract at the slot end — and retracts through the
 * entry. The entry/slot opening itself is cleared by
 * the preceding pocket on the opening outline; this
 * pass cuts only the undercut. A bottom keyhole
 * builds in the pre-mirror frame against the flipped
 * stock top and the dispatch mirrors the moves
 * through the flip datum. Refuses by name when the
 * record is missing/hostile, the plan tool is not the
 * recorded bit, depths/centres disagree with the
 * record, or a neighbour/clamp/tab stands inside the
 * undercut capsule. */
export function buildKeyhole(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "t-slot" ||
      typeof tool.neck_dia_mm !== "number" ||
      typeof tool.head_dia_mm !== "number" ||
      typeof tool.head_height_mm !== "number" ||
      typeof tool.head_bottom_mm !== "number") {
    fail("keyhole_tool_mismatch",
      `keyhole layer ${layer.layer} needs a t-slot/keyhole tool with neck_dia_mm/head_dia_mm/head_height_mm/head_bottom_mm (got kind ${tool.kind})`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateKeyholeSlotRecord(
    (layer.est as { keyhole?: unknown } | undefined)?.keyhole);
  if ("error" in checked) {
    fail("keyhole_record_missing",
      `keyhole layer ${layer.layer} carries no usable est.keyhole record (${checked.error}) — refusing to guess the keyhole geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_cutter_dia_mm) > 0.01 ||
      Math.abs(tool.head_dia_mm! - rec.tool_cutter_dia_mm) > 0.01 ||
      Math.abs(tool.neck_dia_mm! - rec.tool_neck_dia_mm) > 0.01 ||
      Math.abs(tool.head_height_mm! - rec.tool_cutter_height_mm) > 0.01 ||
      Math.abs(tool.head_bottom_mm!) > 0.01) {
    fail("keyhole_tool_mismatch",
      `keyhole layer ${layer.layer} was classified for a keyhole bit cutter D${rec.tool_cutter_dia_mm} neck D${rec.tool_neck_dia_mm} cutter height ${rec.tool_cutter_height_mm} mm at the tip, plan tool ${tool.id} is dia ${tool.dia_mm} mm head D${tool.head_dia_mm} neck D${tool.neck_dia_mm} head height ${tool.head_height_mm} mm head bottom ${tool.head_bottom_mm} mm`);
  }
  if (Math.abs(layer.start_depth - keyholeOpeningOffsetMm(rec)) > 0.01 ||
      Math.abs(layer.cut_depth - rec.floor_depth_mm) > 0.01) {
    fail("keyhole_record_mismatch",
      `keyhole layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record pocket depth ${keyholeOpeningOffsetMm(rec)} mm + floor depth ${rec.floor_depth_mm} mm from the opening face/pocket floor — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - rec.entry_centre_mm[0]) > 0.05 ||
      Math.abs(centres[0]![1] - rec.entry_centre_mm[1]) > 0.05) {
    fail("keyhole_centres_mismatch",
      `keyhole layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record entry centre (${rec.entry_centre_mm[0]},${rec.entry_centre_mm[1]}) — refusing to guess which slot flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("keyhole_centres_mismatch",
      `keyhole layer ${layer.layer} carries ${loops.length} undercut capsule loops — exactly one measured slot per layer; re-plan from the STEP`);
  }
  const underR = rec.undercut_width_mm / 2;
  const segDist = (px: number, py: number): number =>
    keyholeCentrelineDistanceMm(rec, px, py);
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => segDist(pt.x, pt.y) < underR - 1e-9)) {
        fail("keyhole_neighbour_collision", `keyhole layer ${layer.layer}: the undercut capsule reaches ${underR.toFixed(2)} mm from the slot centreline and neighbour part ${ko.name} stands inside that capsule — move the parts apart or hand-cut the keyhole`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      // Distance from the centreline segment to the
      // clamp rectangle (0 when they intersect).
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
      ];
      const inRect = ([px, py]: [number, number]): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let dRect = Math.min(...corners.map(([px, py]) => segDist(px, py)));
      for (const p of [rec.entry_centre_mm, rec.slot_end_mm]) {
        if (inRect(p)) dRect = 0;
        else {
          const ex = Math.max(Math.abs(p[0] - c.x) - c.w / 2, 0);
          const ey = Math.max(Math.abs(p[1] - c.y) - c.d / 2, 0);
          dRect = Math.min(dRect, Math.hypot(ex, ey));
        }
      }
      // Segment crossing the rectangle with both ends
      // outside: a corner distance alone misses it, so
      // sample the centreline against the rectangle.
      for (let i = 0; i <= 40 && dRect > 0; i++) {
        const t = i / 40;
        const px = rec.entry_centre_mm[0] +
          t * (rec.slot_end_mm[0] - rec.entry_centre_mm[0]);
        const py = rec.entry_centre_mm[1] +
          t * (rec.slot_end_mm[1] - rec.entry_centre_mm[1]);
        if (inRect([px, py])) dRect = 0;
      }
      if (dRect < underR - 1e-9) {
        fail("keyhole_clamp_collision", `keyhole layer ${layer.layer}: the undercut capsule reaches ${underR.toFixed(2)} mm from the slot centreline and clamp ${c.id} at (${c.x},${c.y}) stands inside that capsule — move the clamp in guides or hand-cut the keyhole`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      // Strictly into the tab band: a floor tangent to
      // the band top (pocket + floor == thickness -
      // tabs) leaves the tabs standing.
      keyholeOpeningOffsetMm(rec) + rec.floor_depth_mm >
        ctx.partThicknessMm - ctx.tabThicknessMm + 1e-9) {
    fail("keyhole_tab_collision",
      `keyhole layer ${layer.layer}: pocket + floor depth ${keyholeOpeningOffsetMm(rec) + rec.floor_depth_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the traverse would sever the tabs holding the part; hand-cut the keyhole or remodel shallower`);
  }
  const [ex, ey] = rec.entry_centre_mm;
  const [sx, sy] = rec.slot_end_mm;
  const zFloor = part.top_z - keyholeOpeningOffsetMm(rec) -
    rec.floor_depth_mm;
  const moves: Move[] = [
    mvRapid(ex, ey, clearanceZ),
    mvFeed(ex, ey, zFloor),
    mvFeed(sx, sy, zFloor),
    mvFeed(ex, ey, zFloor),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "keyhole",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    // Model z_top is the opening face (part top -
    // start_depth): pocket floor for a pocket-floor slot.
    z_top_mm: r3(part.top_z - keyholeOpeningOffsetMm(rec)),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `keyhole hanging slot${rec.edge === "bottom_pocket_floor" ? " (bottom pocket floor opening, side-B flip setup, centreline mirrored through the flip datum, after the side-B host pocket and entry/slot pocket and before the side-B profile)" : rec.edge === "bottom" ? " (bottom opening, side-B flip setup, centreline mirrored through the flip datum, after the side-B entry/slot pocket and before the side-B profile)" : rec.edge === "pocket_floor" ? " (pocket floor opening, after the host pocket and entry/slot opening pocket, before the profile)" : " (after the entry/slot pocket, before the profile)"}: ` +
      `entry D${rec.entry_dia_mm} at (${ex},${ey}), slot width ${rec.slot_width_mm} mm length ${rec.slot_length_mm} mm end (${sx},${sy}), ` +
      `retaining lip ${rec.lip_thickness_mm} mm preserved, undercut width ${rec.undercut_width_mm} mm height ${rec.undercut_height_mm} mm, ` +
      `floor depth ${rec.floor_depth_mm} mm${rec.pocket_depth_mm !== undefined ? ` from the pocket floor (pocket depth ${rec.pocket_depth_mm} mm, pocket wall clearance ${rec.pocket_wall_clearance_mm} mm)` : ""}; keyhole bit cutter D${rec.tool_cutter_dia_mm} neck D${rec.tool_neck_dia_mm} ` +
      `cutter height ${rec.tool_cutter_height_mm} mm from ${rec.tool_source}; entry plunge + slot traverse at undercut depth + return + retract through the entry (head wider than the slot, never retract at the slot end)`,
    ],
  }];
}

/** Modeled T-slot groove pass (v428tslotgroove): the
 * recorded T-slot bit plunges its cutter in the
 * entry widening to the undercut floor, traverses
 * the groove centreline at undercut depth (neck in
 * the narrow slot, head cutting the undercut under
 * both retaining lips), returns to the entry — the
 * head is wider than the slot, so it can never
 * retract at the groove end — and retracts through
 * the entry widening, never plunged through a lip.
 * The entry/slot opening itself is cleared by the
 * preceding pocket on the opening outline; this
 * pass cuts only the undercut. A bottom groove
 * builds in the pre-mirror frame against the flipped
 * stock top and the dispatch mirrors the moves
 * through the flip datum. Refuses by name when the
 * record is missing/hostile, the plan tool is not the
 * recorded bit, depths/centres disagree with the
 * record, or a neighbour/clamp/tab stands inside the
 * undercut capsule. */
export function buildTslot(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "t-slot" ||
      typeof tool.neck_dia_mm !== "number" ||
      typeof tool.head_dia_mm !== "number" ||
      typeof tool.head_height_mm !== "number" ||
      typeof tool.head_bottom_mm !== "number") {
    fail("tslot_tool_mismatch",
      `tslot layer ${layer.layer} needs a t-slot tool with neck_dia_mm/head_dia_mm/head_height_mm/head_bottom_mm (got kind ${tool.kind})`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateTslotGrooveRecord(
    (layer.est as { tslot?: unknown } | undefined)?.tslot);
  if ("error" in checked) {
    fail("tslot_record_missing",
      `tslot layer ${layer.layer} carries no usable est.tslot record (${checked.error}) — refusing to guess the T-slot groove geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_cutter_dia_mm) > 0.01 ||
      Math.abs(tool.head_dia_mm! - rec.tool_cutter_dia_mm) > 0.01 ||
      Math.abs(tool.neck_dia_mm! - rec.tool_neck_dia_mm) > 0.01 ||
      Math.abs(tool.head_height_mm! - rec.tool_cutter_height_mm) > 0.01 ||
      Math.abs(tool.head_bottom_mm!) > 0.01) {
    fail("tslot_tool_mismatch",
      `tslot layer ${layer.layer} was classified for a T-slot bit cutter D${rec.tool_cutter_dia_mm} neck D${rec.tool_neck_dia_mm} cutter height ${rec.tool_cutter_height_mm} mm at the tip, plan tool ${tool.id} is dia ${tool.dia_mm} mm head D${tool.head_dia_mm} neck D${tool.neck_dia_mm} head height ${tool.head_height_mm} mm head bottom ${tool.head_bottom_mm} mm`);
  }
  if (Math.abs(layer.start_depth - tslotOpeningOffsetMm(rec)) > 0.01 ||
      Math.abs(layer.cut_depth - rec.floor_depth_mm) > 0.01) {
    fail("tslot_record_mismatch",
      `tslot layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record pocket depth ${tslotOpeningOffsetMm(rec)} mm + floor depth ${rec.floor_depth_mm} mm from the opening face/pocket floor — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - rec.entry_centre_mm[0]) > 0.05 ||
      Math.abs(centres[0]![1] - rec.entry_centre_mm[1]) > 0.05) {
    fail("tslot_centres_mismatch",
      `tslot layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record entry centre (${rec.entry_centre_mm[0]},${rec.entry_centre_mm[1]}) — refusing to guess which groove flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("tslot_centres_mismatch",
      `tslot layer ${layer.layer} carries ${loops.length} undercut capsule loops — exactly one measured groove per layer; re-plan from the STEP`);
  }
  const underR = rec.undercut_width_mm / 2;
  const segDist = (px: number, py: number): number =>
    tslotCentrelineDistanceMm(rec, px, py);
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => segDist(pt.x, pt.y) < underR - 1e-9)) {
        fail("tslot_neighbour_collision", `tslot layer ${layer.layer}: the undercut capsule reaches ${underR.toFixed(2)} mm from the groove centreline and neighbour part ${ko.name} stands inside that capsule — move the parts apart or hand-cut the T-slot groove`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      // Distance from the centreline segment to the
      // clamp rectangle (0 when they intersect).
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
      ];
      const inRect = ([px, py]: [number, number]): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let dRect = Math.min(...corners.map(([px, py]) => segDist(px, py)));
      for (const p of [rec.entry_centre_mm, rec.groove_end_mm]) {
        if (inRect(p)) dRect = 0;
        else {
          const ex = Math.max(Math.abs(p[0] - c.x) - c.w / 2, 0);
          const ey = Math.max(Math.abs(p[1] - c.y) - c.d / 2, 0);
          dRect = Math.min(dRect, Math.hypot(ex, ey));
        }
      }
      // Segment crossing the rectangle with both ends
      // outside: a corner distance alone misses it, so
      // sample the centreline against the rectangle.
      for (let i = 0; i <= 40 && dRect > 0; i++) {
        const t = i / 40;
        const px = rec.entry_centre_mm[0] +
          t * (rec.groove_end_mm[0] - rec.entry_centre_mm[0]);
        const py = rec.entry_centre_mm[1] +
          t * (rec.groove_end_mm[1] - rec.entry_centre_mm[1]);
        if (inRect([px, py])) dRect = 0;
      }
      if (dRect < underR - 1e-9) {
        fail("tslot_clamp_collision", `tslot layer ${layer.layer}: the undercut capsule reaches ${underR.toFixed(2)} mm from the groove centreline and clamp ${c.id} at (${c.x},${c.y}) stands inside that capsule — move the clamp in guides or hand-cut the T-slot groove`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      tslotOpeningOffsetMm(rec) + rec.floor_depth_mm >=
        ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("tslot_tab_collision",
      `tslot layer ${layer.layer}: pocket + floor depth ${tslotOpeningOffsetMm(rec) + rec.floor_depth_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the traverse would sever the tabs holding the part; hand-cut the T-slot groove or remodel shallower`);
  }
  const [ex, ey] = rec.entry_centre_mm;
  const [sx, sy] = rec.groove_end_mm;
  const zFloor = part.top_z - tslotOpeningOffsetMm(rec) -
    rec.floor_depth_mm;
  const moves: Move[] = [
    mvRapid(ex, ey, clearanceZ),
    mvFeed(ex, ey, zFloor),
    mvFeed(sx, sy, zFloor),
    mvFeed(ex, ey, zFloor),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "tslot",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    // Model z_top is the opening face (part top -
    // start_depth): pocket floor for a pocket-floor groove.
    z_top_mm: r3(part.top_z - tslotOpeningOffsetMm(rec)),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `T-slot groove${rec.edge === "bottom_pocket_floor" ? " (bottom pocket floor opening, side-B flip setup, centreline mirrored through the flip datum, after the side-B host pocket and entry/slot pocket and before the side-B profile)" : rec.edge === "bottom" ? " (bottom opening, side-B flip setup, centreline mirrored through the flip datum, after the side-B entry/slot pocket and before the side-B profile)" : rec.edge === "pocket_floor" ? " (pocket floor opening, after the host pocket and entry/slot opening pocket, before the profile)" : " (after the entry/slot pocket, before the profile)"}: ` +
      `entry widening ${rec.entry_width_mm}x${rec.entry_length_mm} mm at (${ex},${ey}), slot width ${rec.slot_width_mm} mm groove length ${rec.groove_length_mm} mm end (${sx},${sy}), ` +
      `retaining lips ${rec.lip_thickness_mm} mm preserved, undercut width ${rec.undercut_width_mm} mm height ${rec.undercut_height_mm} mm, ` +
      `floor depth ${rec.floor_depth_mm} mm${rec.pocket_depth_mm !== undefined ? ` from the pocket floor (pocket depth ${rec.pocket_depth_mm} mm, pocket wall clearance ${rec.pocket_wall_clearance_mm} mm)` : ""}; T-slot bit cutter D${rec.tool_cutter_dia_mm} neck D${rec.tool_neck_dia_mm} ` +
      `cutter height ${rec.tool_cutter_height_mm} mm from ${rec.tool_source}; entry plunge + groove traverse at undercut depth + return + retract through the entry widening (head wider than the slot, never retract at the groove end, never plunge through a lip)`,
    ],
  }];
}

/** Modeled dovetail groove pass (v428dovetailgroove):
 * the recorded dovetail bit plunges in the entry
 * widening to the floor (or descends outside the
 * profile edge at a modeled open end), traverses the
 * groove centreline at floor depth cutting both
 * angled wall wedges, returns to the entry — the
 * cutter is wider than the opening, so it can never
 * retract at a closed groove end — and retracts
 * through the entry, never plunged through an angled
 * wall. The opening itself is cleared by the preceding
 * pocket on the opening outline; this pass cuts only
 * the wedges. A bottom groove builds in the pre-mirror
 * frame against the flipped stock top and the dispatch
 * mirrors the moves through the flip datum. Refuses by
 * name when the record is missing/hostile, the plan
 * tool is not the recorded bit, depths/centres
 * disagree with the record, or a neighbour/clamp/tab
 * stands inside the floor capsule. */
export function buildDovetail(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "dovetail" ||
      typeof tool.angle_deg !== "number" ||
      typeof tool.head_dia_mm !== "number" ||
      typeof tool.head_height_mm !== "number" ||
      typeof tool.head_bottom_mm !== "number") {
    fail("dovetail_tool_mismatch",
      `dovetail layer ${layer.layer} needs a dovetail tool with angle_deg/head_dia_mm/head_height_mm/head_bottom_mm (got kind ${tool.kind})`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateDovetailGrooveRecord(
    (layer.est as { dovetail?: unknown } | undefined)?.dovetail);
  if ("error" in checked) {
    fail("dovetail_record_missing",
      `dovetail layer ${layer.layer} carries no usable est.dovetail record (${checked.error}) — refusing to guess the dovetail groove geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_cutter_dia_mm) > 0.01 ||
      Math.abs(tool.head_dia_mm! - rec.tool_cutter_dia_mm) > 0.01 ||
      Math.abs(tool.angle_deg! - rec.tool_angle_deg) > 0.01 ||
      Math.abs(tool.head_height_mm! - rec.tool_cutter_height_mm) > 0.01 ||
      Math.abs(tool.head_bottom_mm!) > 0.01) {
    fail("dovetail_tool_mismatch",
      `dovetail layer ${layer.layer} was classified for a dovetail bit cutter D${rec.tool_cutter_dia_mm} angle ${rec.tool_angle_deg} deg cutter height ${rec.tool_cutter_height_mm} mm at the tip, plan tool ${tool.id} is dia ${tool.dia_mm} mm head D${tool.head_dia_mm} angle ${tool.angle_deg} deg head height ${tool.head_height_mm} mm head bottom ${tool.head_bottom_mm} mm`);
  }
  if (Math.abs(layer.start_depth - dovetailOpeningOffsetMm(rec)) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("dovetail_record_mismatch",
      `dovetail layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record pocket depth ${dovetailOpeningOffsetMm(rec)} mm + depth ${rec.depth_mm} mm from the opening face/pocket floor — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - rec.entry_centre_mm[0]) > 0.05 ||
      Math.abs(centres[0]![1] - rec.entry_centre_mm[1]) > 0.05) {
    fail("dovetail_centres_mismatch",
      `dovetail layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record entry centre (${rec.entry_centre_mm[0]},${rec.entry_centre_mm[1]}) — refusing to guess which groove flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("dovetail_centres_mismatch",
      `dovetail layer ${layer.layer} carries ${loops.length} floor capsule loops — exactly one measured groove per layer; re-plan from the STEP`);
  }
  const floorR = rec.floor_width_mm / 2;
  const segDist = (px: number, py: number): number =>
    dovetailCentrelineDistanceMm(rec, px, py);
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => segDist(pt.x, pt.y) < floorR - 1e-9)) {
        fail("dovetail_neighbour_collision", `dovetail layer ${layer.layer}: the floor capsule reaches ${floorR.toFixed(2)} mm from the groove centreline and neighbour part ${ko.name} stands inside that capsule — move the parts apart or hand-cut the dovetail groove`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
      ];
      const inRect = ([px, py]: [number, number]): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let dRect = Math.min(...corners.map(([px, py]) => segDist(px, py)));
      for (const p of [rec.entry_centre_mm, rec.groove_end_mm]) {
        if (inRect(p)) dRect = 0;
        else {
          const ex = Math.max(Math.abs(p[0] - c.x) - c.w / 2, 0);
          const ey = Math.max(Math.abs(p[1] - c.y) - c.d / 2, 0);
          dRect = Math.min(dRect, Math.hypot(ex, ey));
        }
      }
      for (let i = 0; i <= 40 && dRect > 0; i++) {
        const t = i / 40;
        const px = rec.entry_centre_mm[0] +
          t * (rec.groove_end_mm[0] - rec.entry_centre_mm[0]);
        const py = rec.entry_centre_mm[1] +
          t * (rec.groove_end_mm[1] - rec.entry_centre_mm[1]);
        if (inRect([px, py])) dRect = 0;
      }
      if (dRect < floorR - 1e-9) {
        fail("dovetail_clamp_collision", `dovetail layer ${layer.layer}: the floor capsule reaches ${floorR.toFixed(2)} mm from the groove centreline and clamp ${c.id} at (${c.x},${c.y}) stands inside that capsule — move the clamp in guides or hand-cut the dovetail groove`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      dovetailOpeningOffsetMm(rec) + rec.depth_mm >=
        ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("dovetail_tab_collision",
      `dovetail layer ${layer.layer}: pocket + depth ${dovetailOpeningOffsetMm(rec) + rec.depth_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the traverse would sever the tabs holding the part; hand-cut the dovetail groove or remodel shallower`);
  }
  const [ex, ey] = rec.entry_centre_mm;
  const [sx, sy] = rec.groove_end_mm;
  const zFloor = part.top_z - dovetailOpeningOffsetMm(rec) - rec.depth_mm;
  const moves: Move[] = [
    mvRapid(ex, ey, clearanceZ),
    mvFeed(ex, ey, zFloor),
    mvFeed(sx, sy, zFloor),
    mvFeed(ex, ey, zFloor),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "dovetail",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z - dovetailOpeningOffsetMm(rec)),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Dovetail groove${rec.edge === "bottom" || rec.edge === "bottom_pocket_floor" ? ` (${rec.edge === "bottom_pocket_floor" ? "bottom pocket floor" : "bottom"} opening, side-B flip setup, centreline mirrored through the flip datum, after the side-B ${rec.edge === "bottom_pocket_floor" ? "host pocket and " : ""}opening pocket and before the side-B profile)` : rec.edge === "pocket_floor" ? " (pocket floor opening, after the host pocket and opening pocket, before the profile)" : " (after the opening pocket, before the profile)"}: ` +
      `entry ${rec.entry_form} ${rec.entry_width_mm}x${rec.entry_length_mm} mm at (${ex},${ey}), opening width ${rec.opening_width_mm} mm floor width ${rec.floor_width_mm} mm wall angle ${rec.wall_angle_deg} deg depth ${rec.depth_mm} mm${rec.pocket_depth_mm !== undefined ? ` from the pocket floor (pocket depth ${rec.pocket_depth_mm} mm, pocket wall clearance ${rec.pocket_wall_clearance_mm} mm)` : ""} groove length ${rec.groove_length_mm} mm end (${sx},${sy}), ` +
      `angled retaining walls preserved; dovetail bit cutter D${rec.tool_cutter_dia_mm} angle ${rec.tool_angle_deg} deg ` +
      `cutter height ${rec.tool_cutter_height_mm} mm from ${rec.tool_source}; ${rec.entry_form === "widening" ? "entry plunge" : "open-end entry"} + groove traverse at floor depth + return + retract through the entry (cutter wider than the opening, never retract at a closed groove end, never plunge through an angled wall)`,
    ],
  }];
}

/** Modeled fluting groove pass (v428flutinggroove):
 * the recorded core-box bit plunges at the start
 * centre (or descends outside the profile edge at a
 * modeled open end) to channel depth, traverses the
 * centreline in ONE pass cutting exactly the modeled
 * concave half-round channel, and retracts at the end
 * centre (spherical cap) or outside the profile edge
 * (open end) — before the profile. A bottom groove
 * builds in the pre-mirror frame against the flipped
 * stock top and the dispatch mirrors the moves through
 * the flip datum. Refuses by name when the record is
 * missing/hostile, the plan tool is not the recorded
 * core-box bit (a ball-nose never substitutes),
 * depths/centres disagree with the record, or a
 * neighbour/clamp/tab stands inside the opening
 * capsule. */
export function buildFluting(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "core-box") {
    fail("fluting_tool_mismatch",
      `fluting layer ${layer.layer} needs a core-box tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for a core-box bit`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateFlutingGrooveRecord(
    (layer.est as { fluting?: unknown } | undefined)?.fluting);
  if ("error" in checked) {
    fail("fluting_record_missing",
      `fluting layer ${layer.layer} carries no usable est.fluting record (${checked.error}) — refusing to guess the fluting channel geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_radius_mm * 2) > 0.01) {
    fail("fluting_tool_mismatch",
      `fluting layer ${layer.layer} was classified for a core-box bit radius R${rec.tool_radius_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  const flOffset = rec.pocket_depth_mm ?? 0;
  if (Math.abs(layer.start_depth - flOffset) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("fluting_record_mismatch",
      `fluting layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record pocket depth ${flOffset} / depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - rec.start_centre_mm[0]) > 0.05 ||
      Math.abs(centres[0]![1] - rec.start_centre_mm[1]) > 0.05) {
    fail("fluting_centres_mismatch",
      `fluting layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record start centre (${rec.start_centre_mm[0]},${rec.start_centre_mm[1]}) — refusing to guess which channel flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("fluting_centres_mismatch",
      `fluting layer ${layer.layer} carries ${loops.length} opening capsule loops — exactly one measured channel per layer; re-plan from the STEP`);
  }
  const halfW = rec.width_mm / 2;
  const segDist = (px: number, py: number): number =>
    flutingCentrelineDistanceMm(rec, px, py);
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => segDist(pt.x, pt.y) < halfW - 1e-9)) {
        fail("fluting_neighbour_collision", `fluting layer ${layer.layer}: the opening capsule reaches ${halfW.toFixed(2)} mm from the channel centreline and neighbour part ${ko.name} stands inside that capsule — move the parts apart or hand-cut the fluting groove`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
      ];
      const inRect = ([px, py]: [number, number]): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let dRect = Math.min(...corners.map(([px, py]) => segDist(px, py)));
      for (const p of [rec.start_centre_mm, rec.end_centre_mm]) {
        if (inRect(p)) dRect = 0;
        else {
          const ex = Math.max(Math.abs(p[0] - c.x) - c.w / 2, 0);
          const ey = Math.max(Math.abs(p[1] - c.y) - c.d / 2, 0);
          dRect = Math.min(dRect, Math.hypot(ex, ey));
        }
      }
      for (let i = 0; i <= 40 && dRect > 0; i++) {
        const t = i / 40;
        const px = rec.start_centre_mm[0] +
          t * (rec.end_centre_mm[0] - rec.start_centre_mm[0]);
        const py = rec.start_centre_mm[1] +
          t * (rec.end_centre_mm[1] - rec.start_centre_mm[1]);
        if (inRect([px, py])) dRect = 0;
      }
      if (dRect < halfW - 1e-9) {
        fail("fluting_clamp_collision", `fluting layer ${layer.layer}: the opening capsule reaches ${halfW.toFixed(2)} mm from the channel centreline and clamp ${c.id} at (${c.x},${c.y}) stands inside that capsule — move the clamp in guides or hand-cut the fluting groove`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      flOffset + rec.depth_mm >=
        ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("fluting_tab_collision",
      `fluting layer ${layer.layer}: ${flOffset > 0 ? "pocket + " : ""}depth ${flOffset + rec.depth_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the traverse would sever the tabs holding the part; hand-cut the fluting groove or remodel shallower`);
  }
  const [sx, sy] = rec.start_centre_mm;
  const [ex, ey] = rec.end_centre_mm;
  const zFloor = part.top_z - flOffset - rec.depth_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zFloor),
    mvFeed(ex, ey, zFloor),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "fluting",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z - flOffset),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Fluting groove${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, centreline mirrored through the flip datum, before the side-B profile)" : rec.edge === "bottom_pocket_floor" ? " (bottom pocket floor opening, side-B flip setup after the side-B host pocket, centreline mirrored through the flip datum, before the side-B profile)" : rec.edge === "pocket_floor" ? " (pocket floor opening, after the host pocket, before the profile)" : " (before the profile)"}: ` +
      `centreline (${sx},${sy})-(${ex},${ey}) ends ${rec.start_form}/${rec.end_form}, channel radius R${rec.radius_mm} mm width ${rec.width_mm} mm depth ${rec.depth_mm} mm${flOffset > 0 ? ` below the pocket floor (pocket depth ${flOffset} mm, pocket wall clearance ${rec.pocket_wall_clearance_mm} mm)` : ""} length ${rec.length_mm} mm, ` +
      `channel surface preserved; core-box bit radius R${rec.tool_radius_mm} mm from ${rec.tool_source}; ` +
      `${rec.start_form === "open" ? "open-end entry" : "start plunge"} + single centreline traverse at measured depth + retract`,
    ],
  }];
}

/** Modeled fold V-groove passes (v428foldvgroove):
 * the recorded V-bit plunges at an apex endpoint on
 * the profile edge and traverses the apex line in
 * stepdown levels (serpentine, tip depth increments
 * of at most FOLDVGROOVE_STEPDOWN_MM), the cone swept
 * along the apex cutting exactly the modeled V walls
 * and leaving the measured hinge skin — before the
 * profile. A bottom groove builds in the pre-mirror
 * frame against the flipped stock top and the dispatch
 * mirrors the moves through the flip datum. Refuses by
 * name when the record is missing/hostile, the plan
 * tool is not the recorded V-bit (a ball-nose/endmill
 * never substitutes), depths/centres disagree with the
 * record, or a neighbour/clamp stands inside the
 * opening band, or the hinge skin is thinner than the
 * tab bridge it must hold at the groove exits. */
export function buildFoldvgroove(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "v-bit" || typeof tool.angle_deg !== "number") {
    fail("foldvgroove_tool_mismatch",
      `foldvgroove layer ${layer.layer} needs a v-bit tool with angle_deg (got kind ${tool.kind}) — a ball-nose/endmill is never silently substituted for a V-bit`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateFoldVgrooveRecord(
    (layer.est as { foldvgroove?: unknown } | undefined)?.foldvgroove);
  if ("error" in checked) {
    fail("foldvgroove_record_missing",
      `foldvgroove layer ${layer.layer} carries no usable est.foldvgroove record (${checked.error}) — refusing to guess the fold groove geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.angle_deg - rec.tool_angle_deg) > 0.01 ||
      Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("foldvgroove_tool_mismatch",
      `foldvgroove layer ${layer.layer} was classified for a V-bit ${rec.tool_angle_deg} deg dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is ${tool.angle_deg} deg dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("foldvgroove_record_mismatch",
      `foldvgroove layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.width_mm) > 0.05) {
    fail("foldvgroove_record_mismatch",
      `foldvgroove layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record opening width ${rec.width_mm} mm — refusing to fly a guessed width; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - rec.start_mm[0]) > 0.05 ||
      Math.abs(centres[0]![1] - rec.start_mm[1]) > 0.05) {
    fail("foldvgroove_centres_mismatch",
      `foldvgroove layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record apex start (${rec.start_mm[0]},${rec.start_mm[1]}) — refusing to guess which fold line flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("foldvgroove_centres_mismatch",
      `foldvgroove layer ${layer.layer} carries ${loops.length} opening band loops — exactly one measured groove per layer; re-plan from the STEP`);
  }
  const halfW = rec.width_mm / 2;
  const segDist = (px: number, py: number): number =>
    foldvgrooveApexDistanceMm(rec, px, py);
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => segDist(pt.x, pt.y) < halfW - 1e-9)) {
        fail("foldvgroove_neighbour_collision", `foldvgroove layer ${layer.layer}: the opening band reaches ${halfW.toFixed(2)} mm from the apex line and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the fold groove`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
      ];
      const inRect = ([px, py]: [number, number]): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let dRect = Math.min(...corners.map(([px, py]) => segDist(px, py)));
      for (const p of [rec.start_mm, rec.end_mm]) {
        if (inRect(p)) dRect = 0;
        else {
          const ex = Math.max(Math.abs(p[0] - c.x) - c.w / 2, 0);
          const ey = Math.max(Math.abs(p[1] - c.y) - c.d / 2, 0);
          dRect = Math.min(dRect, Math.hypot(ex, ey));
        }
      }
      for (let i = 0; i <= 40 && dRect > 0; i++) {
        const t = i / 40;
        const px = rec.start_mm[0] +
          t * (rec.end_mm[0] - rec.start_mm[0]);
        const py = rec.start_mm[1] +
          t * (rec.end_mm[1] - rec.start_mm[1]);
        if (inRect([px, py])) dRect = 0;
      }
      if (dRect < halfW - 1e-9) {
        fail("foldvgroove_clamp_collision", `foldvgroove layer ${layer.layer}: the opening band reaches ${halfW.toFixed(2)} mm from the apex line and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the fold groove`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined &&
      rec.skin_mm < ctx.tabThicknessMm - 1e-9) {
    fail("foldvgroove_tab_collision",
      `foldvgroove layer ${layer.layer}: hinge skin ${rec.skin_mm} mm is thinner than the tab bridge ${ctx.tabThicknessMm} mm and the groove opens through both profile edges — the traverses would sever the tabs holding the part; thin the tabs, remodel a thicker skin, or hand-cut the fold groove`);
  }
  const [sx, sy] = rec.start_mm;
  const [ex, ey] = rec.end_mm;
  const levels = foldvgrooveStepdownLevels(rec);
  const moves: Move[] = [mvRapid(sx, sy, clearanceZ)];
  let atStart = true;
  for (const level of levels) {
    const zTip = part.top_z - level;
    if (atStart) {
      moves.push(mvFeed(sx, sy, zTip), mvFeed(ex, ey, zTip));
    } else {
      moves.push(mvFeed(ex, ey, zTip), mvFeed(sx, sy, zTip));
    }
    atStart = !atStart;
  }
  moves.push(mvRapid(atStart ? sx : ex, atStart ? sy : ey, clearanceZ));
  const zFloor = part.top_z - rec.depth_mm;
  return [{
    operation: "foldvgroove",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Fold V-groove${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, apex line mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `apex (${sx},${sy})-(${ex},${ey}) ends ${rec.start_form}/${rec.end_form}, span ${rec.span_mm} mm width ${rec.width_mm} mm depth ${rec.depth_mm} mm included angle ${rec.included_angle_deg} deg thickness ${rec.thickness_mm} mm hinge skin ${rec.skin_mm} mm, ` +
      `groove walls and hinge skin preserved; V-bit ${rec.tool_angle_deg} deg dia ${rec.tool_dia_mm} mm from ${rec.tool_source}; ` +
      `apex-line stepdown traverses (${levels.length} levels) at measured depth + retract` +
      (rec.fold_angle_deg !== undefined
        ? `; fold clearance ${rec.fold_clearance_deg} deg measured against recorded fold angle ${rec.fold_angle_deg} deg`
        : `; fold clearance unmeasured`),
    ],
  }];
}

/** Modeled dado/housing groove passes
 * (v428dadoedge): the recorded endmill flies contour
 * + longitudinal passes across the measured width
 * (exact-width bit = one centreline pass; smaller bit
 * = evenly spaced passes, outermost tool edges on the
 * measured walls, stepover <= 0.7 dia) in stepdown
 * levels of at most one tool diameter, serpentine
 * with transverse end passes — through terminations
 * entered/exited outside the profile edge, stopped
 * ends leaving the recorded tool-radius corner
 * fillet — before the profile. A bottom groove builds
 * in the pre-mirror frame against the flipped stock
 * top and the dispatch mirrors the moves through the
 * flip datum. Refuses by name when the record is
 * missing/hostile, the plan tool is not the recorded
 * endmill (a ball-nose never substitutes),
 * depths/centres disagree with the record, or a
 * neighbour/clamp/tab stands inside the groove
 * rectangle. */
export function buildDado(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "endmill") {
    fail("dado_tool_mismatch",
      `dado layer ${layer.layer} needs an endmill tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for the recorded endmill`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateDadoGrooveRecord(
    (layer.est as { dado?: unknown } | undefined)?.dado);
  if ("error" in checked) {
    fail("dado_record_missing",
      `dado layer ${layer.layer} carries no usable est.dado record (${checked.error}) — refusing to guess the dado groove geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("dado_tool_mismatch",
      `dado layer ${layer.layer} was classified for an endmill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("dado_record_mismatch",
      `dado layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.width_mm) > 0.05) {
    fail("dado_record_mismatch",
      `dado layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record groove width ${rec.width_mm} mm — refusing to fly a guessed width; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("dado_centres_mismatch",
      `dado layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record groove centre (${mid[0]},${mid[1]}) — refusing to guess which groove flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("dado_centres_mismatch",
      `dado layer ${layer.layer} carries ${loops.length} groove rectangle loops — exactly one measured groove per layer; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => dadoVoidContainsMm(rec, pt.x, pt.y))) {
        fail("dado_neighbour_collision", `dado layer ${layer.layer}: neighbour part ${ko.name} stands inside the groove rectangle ${rec.width_mm.toFixed(2)} mm wide — move the parts apart or hand-cut the dado groove`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      const { ux, uy, vx, vy, span } = dadoFrame(rec);
      let hit = corners.some(([px, py]) =>
        dadoRectDistanceMm(rec, px, py) < 1e-9);
      for (let i = 0; i <= 40 && !hit; i++) {
        for (const across of [-rec.width_mm / 2, 0, rec.width_mm / 2]) {
          const along = (span * i) / 40;
          const px = rec.start_mm[0] + ux * along + vx * across;
          const py = rec.start_mm[1] + uy * along + vy * across;
          if (inClamp(px, py)) { hit = true; break; }
        }
      }
      if (hit) {
        fail("dado_clamp_collision", `dado layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside the groove rectangle — move the clamp in guides or hand-cut the dado groove`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      rec.depth_mm >=
        ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("dado_tab_collision",
      `dado layer ${layer.layer}: depth ${rec.depth_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the passes would sever the tabs holding the part; hand-cut the dado groove or remodel shallower`);
  }
  const { ux, uy, vx, vy, span } = dadoFrame(rec);
  const r = rec.tool_dia_mm / 2;
  const ext = r + DADO_ENTRY_EXT_MM;
  const a0 = rec.start_form === "through" ? -ext : r;
  const a1 = rec.end_form === "through" ? span + ext : span - r;
  const offsets = dadoPassOffsetsMm(rec);
  const levels = dadoStepdownLevels(rec);
  const ptAt = (along: number, across: number): [number, number] => [
    rec.start_mm[0] + ux * along + vx * across,
    rec.start_mm[1] + uy * along + vy * across,
  ];
  const zFloor = part.top_z - rec.depth_mm;
  const moves: Move[] = [];
  for (let level = 1; level <= levels; level++) {
    const z = part.top_z - (rec.depth_mm * level) / levels;
    const [sx, sy] = ptAt(a0, offsets[0]!);
    moves.push(mvRapid(sx, sy, clearanceZ), mvFeed(sx, sy, z));
    if (offsets.length > 1) {
      // Contour first: both side walls + both end
      // walls (stopped) / entry crossings (through),
      // so no scallop stands at the end walls between
      // longitudinal passes.
      for (const [along, across] of [
        [a1, offsets[0]!],
        [a1, offsets[offsets.length - 1]!],
        [a0, offsets[offsets.length - 1]!],
        [a0, offsets[0]!],
      ] as [number, number][]) {
        const [px, py] = ptAt(along, across);
        moves.push(mvFeed(px, py, z));
      }
    }
    offsets.forEach((across, i) => {
      const from = i % 2 === 0 ? a0 : a1;
      const to = i % 2 === 0 ? a1 : a0;
      const [fx, fy] = ptAt(from, across);
      moves.push(mvFeed(fx, fy, z));
      const [ex, ey] = ptAt(to, across);
      moves.push(mvFeed(ex, ey, z));
    });
    const last = moves[moves.length - 1]!;
    moves.push(mvRapid(last.x, last.y, clearanceZ));
  }
  return [{
    operation: "dado",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Dado housing groove${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.start_form}/${rec.end_form}, width ${rec.width_mm} mm depth ${rec.depth_mm} mm span ${rec.span_mm} mm, ` +
      `floor/wall surfaces preserved; endmill dia ${rec.tool_dia_mm} mm from ${rec.tool_source}; ` +
      `${offsets.length === 1 ? "single exact-width centreline pass" : `contour + ${offsets.length} longitudinal passes`} in ${levels} stepdown level${levels === 1 ? "" : "s"} at measured depth + retract` +
      `${rec.corner_radius_mm > 0 ? `; stopped corners leave the tool-radius fillet R${rec.corner_radius_mm}` : ""}` +
      `${rec.mating ? `; mating clearance ${rec.mating.clearance_mm} mm measured against shelf thickness ${rec.mating.shelf_thickness_mm} mm (${rec.mating.source})` : "; mating clearance unmeasured"}`,
    ],
  }];
}

/** Modeled closed mortise passes
 * (v428mortiseedge): the recorded endmill flies
 * contour + longitudinal passes across the measured
 * width (exact-width bit = one centreline pass;
 * smaller bit = evenly spaced passes, outermost tool
 * edges on the measured walls, stepover <= 0.7 dia)
 * in stepdown levels of at most one tool diameter,
 * serpentine with transverse end-wall passes, leaving
 * the recorded tool-radius corner fillet — before the
 * profile. A bottom mortise builds in the pre-mirror
 * frame against the flipped stock top and the
 * dispatch mirrors the moves through the flip datum.
 * Refuses by name when the record is missing/hostile,
 * the plan tool is not the recorded endmill (a
 * ball-nose never substitutes), depths/centres
 * disagree with the record, or a neighbour/clamp
 * stands inside the mortise rectangle. No tab
 * refusal: the closed socket keeps >= 1.5 mm land to
 * the profile edge, so the tab bridge stands. */
export function buildMortise(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "endmill") {
    fail("mortise_tool_mismatch",
      `mortise layer ${layer.layer} needs an endmill tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for the recorded endmill`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateMortiseEdgeRecord(
    (layer.est as { mortise?: unknown } | undefined)?.mortise);
  if ("error" in checked) {
    fail("mortise_record_missing",
      `mortise layer ${layer.layer} carries no usable est.mortise record (${checked.error}) — refusing to guess the mortise geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("mortise_tool_mismatch",
      `mortise layer ${layer.layer} was classified for an endmill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("mortise_record_mismatch",
      `mortise layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.width_mm) > 0.05) {
    fail("mortise_record_mismatch",
      `mortise layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record mortise width ${rec.width_mm} mm — refusing to fly a guessed width; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("mortise_centres_mismatch",
      `mortise layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record mortise centre (${mid[0]},${mid[1]}) — refusing to guess which mortise flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("mortise_centres_mismatch",
      `mortise layer ${layer.layer} carries ${loops.length} mortise rectangle loops — exactly one measured mortise per layer; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => mortiseVoidContainsMm(rec, pt.x, pt.y))) {
        fail("mortise_neighbour_collision", `mortise layer ${layer.layer}: neighbour part ${ko.name} stands inside the mortise rectangle ${rec.length_mm.toFixed(2)}x${rec.width_mm.toFixed(2)} mm — move the parts apart or hand-cut the mortise`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      const { ux, uy, vx, vy, span } = mortiseFrame(rec);
      let hit = corners.some(([px, py]) =>
        mortiseRectDistanceMm(rec, px, py) < 1e-9);
      for (let i = 0; i <= 40 && !hit; i++) {
        for (const across of [-rec.width_mm / 2, 0, rec.width_mm / 2]) {
          const along = (span * i) / 40;
          const px = rec.start_mm[0] + ux * along + vx * across;
          const py = rec.start_mm[1] + uy * along + vy * across;
          if (inClamp(px, py)) { hit = true; break; }
        }
      }
      if (hit) {
        fail("mortise_clamp_collision", `mortise layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside the mortise rectangle — move the clamp in guides or hand-cut the mortise`);
      }
    }
  }
  const { ux, uy, vx, vy, span } = mortiseFrame(rec);
  const r = rec.tool_dia_mm / 2;
  const a0 = r;
  const a1 = span - r;
  const offsets = mortisePassOffsetsMm(rec);
  const levels = mortiseStepdownLevels(rec);
  const ptAt = (along: number, across: number): [number, number] => [
    rec.start_mm[0] + ux * along + vx * across,
    rec.start_mm[1] + uy * along + vy * across,
  ];
  const zFloor = part.top_z - rec.depth_mm;
  const moves: Move[] = [];
  for (let level = 1; level <= levels; level++) {
    const z = part.top_z - (rec.depth_mm * level) / levels;
    const [sx, sy] = ptAt(a0, offsets[0]!);
    moves.push(mvRapid(sx, sy, clearanceZ), mvFeed(sx, sy, z));
    if (offsets.length > 1) {
      // Contour first: both side walls + both end
      // walls, so no scallop stands at the end walls
      // between longitudinal passes.
      for (const [along, across] of [
        [a1, offsets[0]!],
        [a1, offsets[offsets.length - 1]!],
        [a0, offsets[offsets.length - 1]!],
        [a0, offsets[0]!],
      ] as [number, number][]) {
        const [px, py] = ptAt(along, across);
        moves.push(mvFeed(px, py, z));
      }
    }
    offsets.forEach((across, i) => {
      const from = i % 2 === 0 ? a0 : a1;
      const to = i % 2 === 0 ? a1 : a0;
      const [fx, fy] = ptAt(from, across);
      moves.push(mvFeed(fx, fy, z));
      const [ex, ey] = ptAt(to, across);
      moves.push(mvFeed(ex, ey, z));
    });
    const last = moves[moves.length - 1]!;
    moves.push(mvRapid(last.x, last.y, clearanceZ));
  }
  return [{
    operation: "mortise",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Closed mortise${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, end walls mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `end walls (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}), length ${rec.length_mm} mm width ${rec.width_mm} mm depth ${rec.depth_mm} mm, ` +
      `floor/wall surfaces preserved; endmill dia ${rec.tool_dia_mm} mm from ${rec.tool_source}; ` +
      `${offsets.length === 1 ? "single exact-width centreline pass" : `contour + ${offsets.length} longitudinal passes`} in ${levels} stepdown level${levels === 1 ? "" : "s"} at measured depth + retract` +
      `; corners leave the tool-radius fillet R${rec.corner_radius_mm}` +
      `${rec.mating ? `; mating clearance thickness ${rec.mating.thickness_clearance_mm} mm width ${rec.mating.width_clearance_mm} mm depth ${rec.mating.depth_clearance_mm} mm measured against tenon ${rec.mating.tenon_thickness_mm}x${rec.mating.tenon_width_mm}x${rec.mating.tenon_length_mm} mm (${rec.mating.source})` : "; mating clearance unmeasured"}`,
    ],
  }];
}

/** Modeled tenon cheek passes
 * (v428tenonedge): the recorded endmill flies
 * contour + longitudinal passes across the measured tenon
 * width (exact-width bit = one centreline pass;
 * smaller bit = evenly spaced passes, outermost tool
 * edges on the measured side walls, stepover <= 0.7 dia)
 * in stepdown levels of at most one tool diameter,
 * serpentine with transverse end-wall passes, leaving
 * the recorded tool-radius corner fillet — before the
 * profile. A bottom cheek builds in the pre-mirror
 * frame against the flipped stock top and the
 * dispatch mirrors the moves through the flip datum.
 * Refuses by name when the record is missing/hostile,
 * the plan tool is not the recorded endmill (a
 * ball-nose never substitutes), depths/centres
 * disagree with the record, or a neighbour/clamp
 * stands inside the cheek rectangle, or the cheek
 * depth reaches the tab band at the profile edge
 * the tongue reaches (tip/side walls). */
export function buildTenon(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "endmill") {
    fail("tenon_tool_mismatch",
      `tenon layer ${layer.layer} needs an endmill tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for the recorded endmill`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateTenonEdgeRecord(
    (layer.est as { tenon?: unknown } | undefined)?.tenon);
  if ("error" in checked) {
    fail("tenon_record_missing",
      `tenon layer ${layer.layer} carries no usable est.tenon record (${checked.error}) — refusing to guess the tenon geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("tenon_tool_mismatch",
      `tenon layer ${layer.layer} was classified for an endmill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.cheek_depth_mm) > 0.01) {
    fail("tenon_record_mismatch",
      `tenon layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.cheek_depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.width_mm) > 0.05) {
    fail("tenon_record_mismatch",
      `tenon layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record tenon width ${rec.width_mm} mm — refusing to fly a guessed width; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.shoulder_mm[0] + rec.tip_mm[0]) / 2,
    (rec.shoulder_mm[1] + rec.tip_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("tenon_centres_mismatch",
      `tenon layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record tenon centre (${mid[0]},${mid[1]}) — refusing to guess which tenon flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("tenon_centres_mismatch",
      `tenon layer ${layer.layer} carries ${loops.length} cheek rectangle loops — exactly one measured cheek per layer; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => tenonVoidContainsMm(rec, pt.x, pt.y))) {
        fail("tenon_neighbour_collision", `tenon layer ${layer.layer}: neighbour part ${ko.name} stands inside the cheek rectangle ${rec.length_mm.toFixed(2)}x${rec.width_mm.toFixed(2)} mm — move the parts apart or hand-cut the tenon`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      const { ux, uy, vx, vy, span } = tenonFrame(rec);
      let hit = corners.some(([px, py]) =>
        tenonRectDistanceMm(rec, px, py) < 1e-9 ||
        tenonVoidContainsMm(rec, px, py)) ||
        tenonCornerCentresMm(rec).some(([px, py]) => inClamp(px, py));
      for (let i = 0; i <= 40 && !hit; i++) {
        for (const across of [-rec.width_mm / 2, 0, rec.width_mm / 2]) {
          const along = (span * i) / 40;
          const px = rec.shoulder_mm[0] + ux * along + vx * across;
          const py = rec.shoulder_mm[1] + uy * along + vy * across;
          if (inClamp(px, py)) { hit = true; break; }
        }
      }
      if (hit) {
        fail("tenon_clamp_collision", `tenon layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside the cheek rectangle — move the clamp in guides or hand-cut the tenon`);
      }
    }
  }
  const { ux, uy, vx, vy, span } = tenonFrame(rec);
  const r = rec.tool_dia_mm / 2;
  const a0 = r;
  const a1 = span - r;
  const offsets = tenonPassOffsetsMm(rec);
  const levels = tenonStepdownLevels(rec);
  if (ctx?.tabThicknessMm !== undefined &&
      ctx?.partThicknessMm !== undefined &&
      rec.cheek_depth_mm >=
        ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("tenon_tab_collision",
      `tenon layer ${layer.layer}: cheek depth ${rec.cheek_depth_mm} mm reaches the ${ctx.tabThicknessMm} mm tab band and the tongue reaches the profile edge (tip/side walls) — flying the cheek before the profile would sever the tabs holding the part; move the tabs in guides or hand-cut the tenon`);
  }
  const ptAt = (along: number, across: number): [number, number] => [
    rec.shoulder_mm[0] + ux * along + vx * across,
    rec.shoulder_mm[1] + uy * along + vy * across,
  ];
  const zFloor = part.top_z - rec.cheek_depth_mm;
  const moves: Move[] = [];
  for (let level = 1; level <= levels; level++) {
    const z = part.top_z - (rec.cheek_depth_mm * level) / levels;
    const [sx, sy] = ptAt(a0, offsets[0]!);
    moves.push(mvRapid(sx, sy, clearanceZ), mvFeed(sx, sy, z));
    if (offsets.length > 1) {
      // Contour first: both side walls + both end
      // walls, so no scallop stands at the end walls
      // between longitudinal passes.
      for (const [along, across] of [
        [a1, offsets[0]!],
        [a1, offsets[offsets.length - 1]!],
        [a0, offsets[offsets.length - 1]!],
        [a0, offsets[0]!],
      ] as [number, number][]) {
        const [px, py] = ptAt(along, across);
        moves.push(mvFeed(px, py, z));
      }
    }
    offsets.forEach((across, i) => {
      const from = i % 2 === 0 ? a0 : a1;
      const to = i % 2 === 0 ? a1 : a0;
      const [fx, fy] = ptAt(from, across);
      moves.push(mvFeed(fx, fy, z));
      const [ex, ey] = ptAt(to, across);
      moves.push(mvFeed(ex, ey, z));
    });
    const last = moves[moves.length - 1]!;
    moves.push(mvRapid(last.x, last.y, clearanceZ));
  }
  // Shoulder corner relief: plunge discs tangent to
  // the shoulder plane and each side wall, in the
  // waste quadrant, down through the thickness band
  // (cheek + thickness) in stepdown levels — clears
  // the corner post above the cheek and the profile
  // wedge at the sharp concave shoulder corner
  // without touching shoulder/side/cheek surfaces.
  const reliefDepth = rec.cheek_depth_mm + rec.thickness_mm;
  const reliefLevels = Math.max(
    1, Math.ceil(reliefDepth / rec.tool_dia_mm - 1e-9));
  for (const [cx, cy] of tenonCornerCentresMm(rec)) {
    for (let level = 1; level <= reliefLevels; level++) {
      const z = part.top_z - (reliefDepth * level) / reliefLevels;
      moves.push(mvRapid(cx, cy, clearanceZ), mvFeed(cx, cy, z));
    }
    moves.push(mvRapid(cx, cy, clearanceZ));
  }
  return [{
    operation: "tenon",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Modeled tenon${rec.edge === "bottom" ? " (bottom cheek, side-B flip setup, shoulder/tip mirrored through the flip datum, before the side-B profile)" : " (top cheek, before the profile)"}: ` +
      `shoulder (${rec.shoulder_mm[0]},${rec.shoulder_mm[1]}) tip (${rec.tip_mm[0]},${rec.tip_mm[1]}), length ${rec.length_mm} mm width ${rec.width_mm} mm thickness ${rec.thickness_mm} mm cheek depth ${rec.cheek_depth_mm} mm side shoulders ${rec.shoulder_side_mm[0]}/${rec.shoulder_side_mm[1]} mm, ` +
      `cheek/shoulder surfaces preserved; endmill dia ${rec.tool_dia_mm} mm from ${rec.tool_source}; ` +
      `${offsets.length === 1 ? "single exact-width centreline pass" : `contour + ${offsets.length} longitudinal passes`} in ${levels} stepdown level${levels === 1 ? "" : "s"} at measured cheek depth + retract` +
      `; shoulder corner-relief discs R${rec.corner_radius_mm} tangent to shoulder/side walls clear the corner post + profile wedge` +
      `${rec.mating ? `; mating clearance thickness ${rec.mating.thickness_clearance_mm} mm width ${rec.mating.width_clearance_mm} mm depth ${rec.mating.depth_clearance_mm} mm measured against mortise ${rec.mating.mortise_width_mm}x${rec.mating.mortise_length_mm}x${rec.mating.mortise_depth_mm} mm (${rec.mating.source})` : "; mating clearance unmeasured"}`,
    ],
  }];
}


/** Modeled biscuit slot passes
 * (v428biscuitslot): the recorded endmill flies
 * contour + longitudinal passes across the measured
 * width (exact-width bit = one centreline pass;
 * smaller bit = evenly spaced passes, outermost tool
 * edges on the measured walls, stepover <= 0.7 dia)
 * in stepdown levels of at most one tool diameter,
 * serpentine with transverse end-wall passes, leaving
 * the recorded tool-radius corner fillet — before the
 * profile. A bottom biscuit slot builds in the pre-mirror
 * frame against the flipped stock top and the
 * dispatch mirrors the moves through the flip datum.
 * Refuses by name when the record is missing/hostile,
 * the plan tool is not the recorded endmill (a
 * ball-nose never substitutes), depths/centres
 * disagree with the record, or a neighbour/clamp
 * stands inside the biscuit slot rectangle. No tab
 * refusal: the closed slot keeps >= 1.5 mm land to
 * the profile edge, so the tab bridge stands. */
export function buildBiscuit(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "endmill") {
    fail("biscuit_tool_mismatch",
      `biscuit layer ${layer.layer} needs an endmill tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for the recorded endmill`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateBiscuitSlotRecord(
    (layer.est as { biscuit?: unknown } | undefined)?.biscuit);
  if ("error" in checked) {
    fail("biscuit_record_missing",
      `biscuit layer ${layer.layer} carries no usable est.biscuit record (${checked.error}) — refusing to guess the biscuit geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("biscuit_tool_mismatch",
      `biscuit layer ${layer.layer} was classified for an endmill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("biscuit_record_mismatch",
      `biscuit layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.width_mm) > 0.05) {
    fail("biscuit_record_mismatch",
      `biscuit layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record biscuit width ${rec.width_mm} mm — refusing to fly a guessed width; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("biscuit_centres_mismatch",
      `biscuit layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record biscuit centre (${mid[0]},${mid[1]}) — refusing to guess which biscuit flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("biscuit_centres_mismatch",
      `biscuit layer ${layer.layer} carries ${loops.length} biscuit rectangle loops — exactly one measured biscuit slot per layer; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => biscuitVoidContainsMm(rec, pt.x, pt.y))) {
        fail("biscuit_neighbour_collision", `biscuit layer ${layer.layer}: neighbour part ${ko.name} stands inside the biscuit slot rectangle ${rec.span_mm.toFixed(2)}x${rec.width_mm.toFixed(2)} mm — move the parts apart or hand-cut the biscuit slot`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      const { ux, uy, vx, vy, span } = biscuitFrame(rec);
      let hit = corners.some(([px, py]) =>
        biscuitRectDistanceMm(rec, px, py) < 1e-9);
      for (let i = 0; i <= 40 && !hit; i++) {
        for (const across of [-rec.width_mm / 2, 0, rec.width_mm / 2]) {
          const along = (span * i) / 40;
          const px = rec.start_mm[0] + ux * along + vx * across;
          const py = rec.start_mm[1] + uy * along + vy * across;
          if (inClamp(px, py)) { hit = true; break; }
        }
      }
      if (hit) {
        fail("biscuit_clamp_collision", `biscuit layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside the biscuit slot rectangle — move the clamp in guides or hand-cut the biscuit slot`);
      }
    }
  }
  const { ux, uy, vx, vy, span } = biscuitFrame(rec);
  const r = rec.tool_dia_mm / 2;
  const a0 = r;
  const a1 = span - r;
  const offsets = biscuitPassOffsetsMm(rec);
  const levels = biscuitStepdownLevels(rec);
  const ptAt = (along: number, across: number): [number, number] => [
    rec.start_mm[0] + ux * along + vx * across,
    rec.start_mm[1] + uy * along + vy * across,
  ];
  const zFloor = part.top_z - rec.depth_mm;
  const moves: Move[] = [];
  for (let level = 1; level <= levels; level++) {
    const z = part.top_z - (rec.depth_mm * level) / levels;
    const [sx, sy] = ptAt(a0, offsets[0]!);
    moves.push(mvRapid(sx, sy, clearanceZ), mvFeed(sx, sy, z));
    if (offsets.length > 1) {
      // Contour first: both side walls + both end
      // walls, so no scallop stands at the end walls
      // between longitudinal passes.
      for (const [along, across] of [
        [a1, offsets[0]!],
        [a1, offsets[offsets.length - 1]!],
        [a0, offsets[offsets.length - 1]!],
        [a0, offsets[0]!],
      ] as [number, number][]) {
        const [px, py] = ptAt(along, across);
        moves.push(mvFeed(px, py, z));
      }
    }
    offsets.forEach((across, i) => {
      const from = i % 2 === 0 ? a0 : a1;
      const to = i % 2 === 0 ? a1 : a0;
      const [fx, fy] = ptAt(from, across);
      moves.push(mvFeed(fx, fy, z));
      const [ex, ey] = ptAt(to, across);
      moves.push(mvFeed(ex, ey, z));
    });
    const last = moves[moves.length - 1]!;
    moves.push(mvRapid(last.x, last.y, clearanceZ));
  }
  return [{
    operation: "biscuit",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Biscuit slot${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, end walls mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `end walls (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}), span ${rec.span_mm} mm size class ${rec.size_class} width ${rec.width_mm} mm depth ${rec.depth_mm} mm, ` +
      `floor/wall surfaces preserved; endmill dia ${rec.tool_dia_mm} mm from ${rec.tool_source}; ` +
      `${offsets.length === 1 ? "single exact-width centreline pass" : `contour + ${offsets.length} longitudinal passes`} in ${levels} stepdown level${levels === 1 ? "" : "s"} at measured depth + retract` +
      `; corners leave the tool-radius fillet R${rec.corner_radius_mm}` +
      `${rec.mating ? `; biscuit clearance span ${rec.mating.span_clearance_mm} mm width ${rec.mating.width_clearance_mm} mm depth ${rec.mating.depth_clearance_mm} mm measured against biscuit/mating slot ${rec.mating.biscuit_length_mm}x${rec.mating.biscuit_width_mm}x${rec.mating.biscuit_thickness_mm} mm (${rec.mating.source})` : "; biscuit clearance unmeasured"}`,
    ],
  }];
}

/** Modeled pocket-screw slot passes
 * (v428pocketscrew): the recorded endmill flies the
 * head pocket contour + longitudinal passes across
 * the measured head width, then pilot passes across
 * the measured pilot width from the seat step to the
 * exit point on the profile edge (exact-width bit =
 * one pilot centreline pass; smaller bit = evenly
 * spaced passes, outermost tool edges on the measured
 * walls, stepover <= 0.7 dia), each in stepdown
 * levels of at most one tool diameter, leaving the
 * recorded tool-radius corner fillet — before the
 * profile. A bottom slot builds in the pre-mirror
 * frame against the flipped stock top and the
 * dispatch mirrors the moves through the flip datum.
 * Refuses by name when the record is missing/hostile,
 * the plan tool is not the recorded endmill (a
 * ball-nose never substitutes), depths/centres
 * disagree with the record, a neighbour/clamp stands
 * inside the stepped slot, or the pilot depth reaches
 * the profile tab band at the exit edge. */
export function buildPocketScrew(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "endmill") {
    fail("pocketscrew_tool_mismatch",
      `pocketscrew layer ${layer.layer} needs an endmill tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for the recorded endmill`);
  }
  assertToolMagnitude(tool, true);
  const checked = validatePocketScrewRecord(
    (layer.est as { pocketscrew?: unknown } | undefined)?.pocketscrew);
  if ("error" in checked) {
    fail("pocketscrew_record_missing",
      `pocketscrew layer ${layer.layer} carries no usable est.pocketscrew record (${checked.error}) — refusing to guess the pocket-screw geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("pocketscrew_tool_mismatch",
      `pocketscrew layer ${layer.layer} was classified for an endmill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.pilot_depth_mm) > 0.01) {
    fail("pocketscrew_record_mismatch",
      `pocketscrew layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record pilot depth ${rec.pilot_depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.pilot_width_mm) > 0.05) {
    fail("pocketscrew_record_mismatch",
      `pocketscrew layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record pilot width ${rec.pilot_width_mm} mm — refusing to fly a guessed width; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - rec.seat_mm[0]) > 0.05 ||
      Math.abs(centres[0]![1] - rec.seat_mm[1]) > 0.05) {
    fail("pocketscrew_centres_mismatch",
      `pocketscrew layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record seat (${rec.seat_mm[0]},${rec.seat_mm[1]}) — refusing to guess which pocket-screw slot flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("pocketscrew_centres_mismatch",
      `pocketscrew layer ${layer.layer} carries ${loops.length} stepped slot loops — exactly one measured pocket-screw slot per layer; re-plan from the STEP`);
  }
  if (ctx?.tabThicknessMm !== undefined &&
      ctx.partThicknessMm !== undefined &&
      rec.pilot_depth_mm >=
        ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("pocketscrew_tab_collision",
      `pocketscrew layer ${layer.layer}: pilot depth ${rec.pilot_depth_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) at the exit edge — the pilot passes would sever the tabs holding the part; hand-cut the pocket-screw slot or remodel shallower`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) =>
        pocketScrewVoidContainsMm(rec, pt.x, pt.y))) {
        fail("pocketscrew_neighbour_collision", `pocketscrew layer ${layer.layer}: neighbour part ${ko.name} stands inside the stepped pocket-screw slot — move the parts apart or hand-cut the pocket-screw slot`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      const { ux, uy, vx, vy } = pocketScrewFrame(rec);
      let hit = corners.some(([px, py]) =>
        pocketScrewRectDistanceMm(rec, px, py) < 1e-9);
      for (let i = 0; i <= 40 && !hit; i++) {
        const along = -rec.head_length_mm +
          ((rec.head_length_mm + rec.pilot_length_mm) * i) / 40;
        for (const across of [-rec.head_width_mm / 2, 0, rec.head_width_mm / 2]) {
          const px = rec.seat_mm[0] + ux * along + vx * across;
          const py = rec.seat_mm[1] + uy * along + vy * across;
          if (pocketScrewVoidContainsMm(rec, px, py) && inClamp(px, py)) {
            hit = true; break;
          }
        }
      }
      if (hit) {
        fail("pocketscrew_clamp_collision", `pocketscrew layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside the stepped pocket-screw slot — move the clamp in guides or hand-cut the pocket-screw slot`);
      }
    }
  }
  const { ux, uy, vx, vy } = pocketScrewFrame(rec);
  const r = rec.tool_dia_mm / 2;
  const ptAt = (along: number, across: number): [number, number] => [
    rec.seat_mm[0] + ux * along + vx * across,
    rec.seat_mm[1] + uy * along + vy * across,
  ];
  const zFloor = part.top_z - rec.pilot_depth_mm;
  const moves: Move[] = [];
  const flyRect = (
    a0: number, a1: number, offsets: number[],
    depth: number, contour: boolean,
  ) => {
    const levels = pocketScrewStepdownLevels(depth, rec.tool_dia_mm);
    for (let level = 1; level <= levels; level++) {
      const z = part.top_z - (depth * level) / levels;
      const [sx, sy] = ptAt(a0, offsets[0]!);
      moves.push(mvRapid(sx, sy, clearanceZ), mvFeed(sx, sy, z));
      if (contour && offsets.length > 1) {
        for (const [along, across] of [
          [a1, offsets[0]!],
          [a1, offsets[offsets.length - 1]!],
          [a0, offsets[offsets.length - 1]!],
          [a0, offsets[0]!],
        ] as [number, number][]) {
          const [px, py] = ptAt(along, across);
          moves.push(mvFeed(px, py, z));
        }
      }
      offsets.forEach((across, i) => {
        const from = i % 2 === 0 ? a0 : a1;
        const to = i % 2 === 0 ? a1 : a0;
        const [fx, fy] = ptAt(from, across);
        moves.push(mvFeed(fx, fy, z));
        const [ex, ey] = ptAt(to, across);
        moves.push(mvFeed(ex, ey, z));
      });
      const last = moves[moves.length - 1]!;
      moves.push(mvRapid(last.x, last.y, clearanceZ));
    }
  };
  const headOffsets =
    pocketScrewPassOffsetsMm(rec.head_width_mm, rec.tool_dia_mm);
  const pilotOffsets =
    pocketScrewPassOffsetsMm(rec.pilot_width_mm, rec.tool_dia_mm);
  flyRect(-rec.head_length_mm + r, -r, headOffsets, rec.head_depth_mm, true);
  flyRect(r, rec.pilot_length_mm, pilotOffsets, rec.pilot_depth_mm, false);
  const headLevels =
    pocketScrewStepdownLevels(rec.head_depth_mm, rec.tool_dia_mm);
  const pilotLevels =
    pocketScrewStepdownLevels(rec.pilot_depth_mm, rec.tool_dia_mm);
  return [{
    operation: "pocketscrew",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Pocket-screw slot${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, entry/seat/exit mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `entry (${rec.entry_mm[0]},${rec.entry_mm[1]}) seat (${rec.seat_mm[0]},${rec.seat_mm[1]}) exit (${rec.exit_mm[0]},${rec.exit_mm[1]}), ` +
      `head ${rec.head_length_mm}x${rec.head_width_mm} depth ${rec.head_depth_mm} mm pilot ${rec.pilot_length_mm}x${rec.pilot_width_mm} depth ${rec.pilot_depth_mm} mm angle ${rec.angle_deg} deg, ` +
      `seat/floor/wall surfaces preserved; endmill dia ${rec.tool_dia_mm} mm from ${rec.tool_source}; ` +
      `head contour + ${headOffsets.length} passes in ${headLevels} stepdown level${headLevels === 1 ? "" : "s"} then ` +
      `${pilotOffsets.length === 1 ? "single exact-width pilot centreline pass" : `${pilotOffsets.length} pilot passes`} to the exit in ${pilotLevels} stepdown level${pilotLevels === 1 ? "" : "s"} at measured depths + retract` +
      `; corners leave the tool-radius fillet R${rec.corner_radius_mm}` +
      `${rec.mating ? `; screw clearance head ${rec.mating.head_clearance_mm} mm seat ${rec.mating.seat_clearance_mm} mm shank ${rec.mating.shank_clearance_mm} mm penetration ${rec.mating.penetration_mm} mm measured against recorded screw head D${rec.mating.screw_head_dia_mm} shank D${rec.mating.screw_shank_dia_mm} length ${rec.mating.screw_length_mm} mm` : "; screw clearance unmeasured"}`,
    ],
  }];
}


/** Modeled hinge cup passes (v428hingecup): the
 * recorded endmill flies contour + concentric
 * clearing rings across the measured cup (exact-dia
 * bit = one centre plunge; smaller bit = rings from
 * the contour ring inward, stepover <= 0.7 dia) in
 * stepdown levels of at most one tool diameter —
 * before the profile; pilots fly as the measured
 * drill layers. A bottom cup builds in the
 * pre-mirror frame against the flipped stock top and
 * the dispatch mirrors the moves through the flip
 * datum. Refuses by name when the record is
 * missing/hostile, the plan tool is not the recorded
 * endmill (a ball-nose never substitutes),
 * depths/centres disagree with the record, or a
 * neighbour/clamp stands inside the cup disc. No tab
 * refusal: the cup keeps >= 1.5 mm land to the
 * profile edge, so the tab bridge stands. */
export function buildHingecup(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "endmill") {
    fail("hingecup_tool_mismatch",
      `hingecup layer ${layer.layer} needs an endmill tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for the recorded endmill`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateHingeCupRecord(
    (layer.est as { hingecup?: unknown } | undefined)?.hingecup);
  if ("error" in checked) {
    fail("hingecup_record_missing",
      `hingecup layer ${layer.layer} carries no usable est.hingecup record (${checked.error}) — refusing to guess the hinge cup geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("hingecup_tool_mismatch",
      `hingecup layer ${layer.layer} was classified for an endmill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("hingecup_record_mismatch",
      `hingecup layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.cup_dia_mm) > 0.05) {
    fail("hingecup_record_mismatch",
      `hingecup layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record cup dia ${rec.cup_dia_mm} mm — refusing to fly a guessed cup; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - rec.centre_mm[0]) > 0.05 ||
      Math.abs(centres[0]![1] - rec.centre_mm[1]) > 0.05) {
    fail("hingecup_centres_mismatch",
      `hingecup layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record cup centre (${rec.centre_mm[0]},${rec.centre_mm[1]}) — refusing to guess which cup flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("hingecup_centres_mismatch",
      `hingecup layer ${layer.layer} carries ${loops.length} cup loops — exactly one measured hinge cup per layer; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => hingecupVoidContainsMm(rec, pt.x, pt.y))) {
        fail("hingecup_neighbour_collision", `hingecup layer ${layer.layer}: neighbour part ${ko.name} stands inside the hinge cup disc D${rec.cup_dia_mm.toFixed(2)} mm — move the parts apart or hand-bore the hinge cup`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let hit = corners.some(([px, py]) =>
        hingecupDiscDistanceMm(rec, px, py) < 1e-9);
      for (let i = 0; i < 72 && !hit; i++) {
        const a = (i / 72) * 2 * Math.PI;
        for (const rr of [0, rec.cup_dia_mm / 4, rec.cup_dia_mm / 2]) {
          if (inClamp(
            rec.centre_mm[0] + rr * Math.cos(a),
            rec.centre_mm[1] + rr * Math.sin(a),
          )) { hit = true; break; }
        }
      }
      if (hit) {
        fail("hingecup_clamp_collision", `hingecup layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside the hinge cup disc — move the clamp in guides or hand-bore the hinge cup`);
      }
    }
  }
  const radii = hingecupRingRadiiMm(rec);
  const levels = hingecupStepdownLevels(rec);
  const [cx, cy] = rec.centre_mm;
  const zFloor = part.top_z - rec.depth_mm;
  const moves: Move[] = [];
  for (let level = 1; level <= levels; level++) {
    const z = part.top_z - (rec.depth_mm * level) / levels;
    moves.push(mvRapid(cx, cy, clearanceZ), mvFeed(cx, cy, z));
    for (const rr of radii) {
      if (rr <= 1e-9) continue;
      const segs = 72;
      moves.push(mvFeed(cx + rr, cy, z));
      for (let i = 1; i <= segs; i++) {
        const a = (i / segs) * 2 * Math.PI;
        moves.push(mvFeed(cx + rr * Math.cos(a), cy + rr * Math.sin(a), z));
      }
      moves.push(mvFeed(cx, cy, z));
    }
    moves.push(mvRapid(cx, cy, clearanceZ));
  }
  return [{
    operation: "hingecup",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Hinge cup${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, centre/pilots mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `centre (${rec.centre_mm[0]},${rec.centre_mm[1]}), cup dia ${rec.cup_dia_mm} mm depth ${rec.depth_mm} mm, ` +
      `pilots D${rec.pilot_dia_mm} depth ${rec.pilot_depth_mm} mm spacing ${rec.pilot_spacing_mm} mm offset ${rec.pilot_offset_mm} mm, ` +
      `edge distance ${rec.edge_distance_mm} mm edge land ${rec.edge_land_mm} mm, ` +
      `floor/wall surfaces preserved; endmill dia ${rec.tool_dia_mm} mm from ${rec.tool_source}; ` +
      `${radii.length === 1 && Math.abs(rec.tool_dia_mm - rec.cup_dia_mm) <= 0.05 ? "single exact-dia centre plunge" : `contour + ${radii.length} concentric clearing rings`} in ${levels} stepdown level${levels === 1 ? "" : "s"} at measured depth + retract; pilots fly as the measured drill layers` +
      `${rec.seat ? `; hinge seat dia clearance ${rec.seat.dia_clearance_mm} mm depth clearance ${rec.seat.depth_clearance_mm} mm spacing diff ${rec.seat.spacing_diff_mm} mm pilot dia diff ${rec.seat.pilot_dia_diff_mm} mm measured against recorded hinge cup D${rec.seat.hinge_cup_dia_mm} depth ${rec.seat.hinge_cup_depth_mm} mm` : "; hinge seat unmeasured"}`,
    ],
  }];
}

/** Modeled cam lock passes (v428camlock): the
 * recorded endmill flies contour + concentric
 * clearing rings across the measured housing (exact-dia
 * bit = one centre plunge; smaller bit = rings from
 * the contour ring inward, stepover <= 0.7 dia) in
 * stepdown levels of at most one tool diameter —
 * before the profile; bolts fly as the measured
 * drill layers. A bottom housing builds in the
 * pre-mirror frame against the flipped stock top and
 * the dispatch mirrors the moves through the flip
 * datum. Refuses by name when the record is
 * missing/hostile, the plan tool is not the recorded
 * endmill (a ball-nose never substitutes),
 * depths/centres disagree with the record, or a
 * neighbour/clamp stands inside the housing disc. No tab
 * refusal: the housing keeps >= 1.5 mm land to the
 * profile edge, so the tab bridge stands. */
export function buildCamlock(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "endmill") {
    fail("camlock_tool_mismatch",
      `camlock layer ${layer.layer} needs an endmill tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for the recorded endmill`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateCamLockRecord(
    (layer.est as { camlock?: unknown } | undefined)?.camlock);
  if ("error" in checked) {
    fail("camlock_record_missing",
      `camlock layer ${layer.layer} carries no usable est.camlock record (${checked.error}) — refusing to guess the cam lock geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("camlock_tool_mismatch",
      `camlock layer ${layer.layer} was classified for an endmill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("camlock_record_mismatch",
      `camlock layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.housing_dia_mm) > 0.05) {
    fail("camlock_record_mismatch",
      `camlock layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record housing dia ${rec.housing_dia_mm} mm — refusing to fly a guessed housing; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - rec.centre_mm[0]) > 0.05 ||
      Math.abs(centres[0]![1] - rec.centre_mm[1]) > 0.05) {
    fail("camlock_centres_mismatch",
      `camlock layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record housing centre (${rec.centre_mm[0]},${rec.centre_mm[1]}) — refusing to guess which housing flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("camlock_centres_mismatch",
      `camlock layer ${layer.layer} carries ${loops.length} housing loops — exactly one measured cam lock per layer; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => camlockVoidContainsMm(rec, pt.x, pt.y))) {
        fail("camlock_neighbour_collision", `camlock layer ${layer.layer}: neighbour part ${ko.name} stands inside the cam lock disc D${rec.housing_dia_mm.toFixed(2)} mm — move the parts apart or hand-bore the cam lock`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let hit = corners.some(([px, py]) =>
        camlockDiscDistanceMm(rec, px, py) < 1e-9);
      for (let i = 0; i < 72 && !hit; i++) {
        const a = (i / 72) * 2 * Math.PI;
        for (const rr of [0, rec.housing_dia_mm / 4, rec.housing_dia_mm / 2]) {
          if (inClamp(
            rec.centre_mm[0] + rr * Math.cos(a),
            rec.centre_mm[1] + rr * Math.sin(a),
          )) { hit = true; break; }
        }
      }
      if (hit) {
        fail("camlock_clamp_collision", `camlock layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside the cam lock disc — move the clamp in guides or hand-bore the cam lock`);
      }
    }
  }
  const radii = camlockRingRadiiMm(rec);
  const levels = camlockStepdownLevels(rec);
  const [cx, cy] = rec.centre_mm;
  const zFloor = part.top_z - rec.depth_mm;
  const moves: Move[] = [];
  for (let level = 1; level <= levels; level++) {
    const z = part.top_z - (rec.depth_mm * level) / levels;
    moves.push(mvRapid(cx, cy, clearanceZ), mvFeed(cx, cy, z));
    for (const rr of radii) {
      if (rr <= 1e-9) continue;
      const segs = 72;
      moves.push(mvFeed(cx + rr, cy, z));
      for (let i = 1; i <= segs; i++) {
        const a = (i / segs) * 2 * Math.PI;
        moves.push(mvFeed(cx + rr * Math.cos(a), cy + rr * Math.sin(a), z));
      }
      moves.push(mvFeed(cx, cy, z));
    }
    moves.push(mvRapid(cx, cy, clearanceZ));
  }
  return [{
    operation: "camlock",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Cam lock${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, centre/bolt mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `centre (${rec.centre_mm[0]},${rec.centre_mm[1]}), housing dia ${rec.housing_dia_mm} mm depth ${rec.depth_mm} mm, ` +
      `bolt D${rec.bolt_dia_mm} depth ${rec.bolt_depth_mm} mm offset ${rec.bolt_offset_mm} mm bolt edge distance ${rec.bolt_edge_distance_mm} mm, ` +
      `edge distance ${rec.edge_distance_mm} mm edge land ${rec.edge_land_mm} mm, ` +
      `floor/wall surfaces preserved; endmill dia ${rec.tool_dia_mm} mm from ${rec.tool_source}; ` +
      `${radii.length === 1 && Math.abs(rec.tool_dia_mm - rec.housing_dia_mm) <= 0.05 ? "single exact-dia centre plunge" : `contour + ${radii.length} concentric clearing rings`} in ${levels} stepdown level${levels === 1 ? "" : "s"} at measured depth + retract; bolt flies as the measured drill layer` +
      `${rec.seat ? `; cam seat dia clearance ${rec.seat.dia_clearance_mm} mm depth clearance ${rec.seat.depth_clearance_mm} mm bolt dia diff ${rec.seat.bolt_dia_diff_mm} mm measured against recorded cam lock D${rec.seat.cam_dia_mm} depth ${rec.seat.cam_depth_mm} mm` : "; cam seat unmeasured"}`,
    ],
  }];
}

/** Modeled shelf-pin passes (v428shelfpin): the
 * recorded exact-dia tool centre-plunges each measured
 * hole in peck stepdown levels of at most one tool
 * diameter — before the profile. A bottom row builds
 * in the pre-mirror frame against the flipped stock
 * top and the dispatch mirrors the moves through the
 * flip datum. Refuses by name when the record is
 * missing/hostile, the plan tool is not the recorded
 * exact-dia tool (a ball-nose never substitutes),
 * depths/centres disagree with the record, or a
 * neighbour/clamp stands inside a hole disc. No tab
 * refusal: the row keeps >= 1.5 mm land to the
 * profile edge, so the tab bridge stands. */
export function buildShelfpin(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "endmill") {
    fail("shelfpin_tool_mismatch",
      `shelfpin layer ${layer.layer} needs an endmill tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for the recorded tool`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateShelfPinRecord(
    (layer.est as { shelfpin?: unknown } | undefined)?.shelfpin);
  if ("error" in checked) {
    fail("shelfpin_record_missing",
      `shelfpin layer ${layer.layer} carries no usable est.shelfpin record (${checked.error}) — refusing to guess the shelf-pin geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("shelfpin_tool_mismatch",
      `shelfpin layer ${layer.layer} was classified for a tool dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("shelfpin_record_mismatch",
      `shelfpin layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.hole_dia_mm) > 0.05) {
    fail("shelfpin_record_mismatch",
      `shelfpin layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record hole dia ${rec.hole_dia_mm} mm — refusing to fly a guessed row; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== rec.centres_mm.length ||
      centres.some(([x, y], i) =>
        Math.abs(x - rec.centres_mm[i]![0]) > 0.05 ||
        Math.abs(y - rec.centres_mm[i]![1]) > 0.05)) {
    fail("shelfpin_centres_mismatch",
      `shelfpin layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record centres ${JSON.stringify(rec.centres_mm)} — refusing to guess which row flies; re-plan from the STEP`);
  }
  if (loops.length !== rec.centres_mm.length) {
    fail("shelfpin_centres_mismatch",
      `shelfpin layer ${layer.layer} carries ${loops.length} hole loops — exactly the ${rec.centres_mm.length} measured holes; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => shelfpinVoidContainsMm(rec, pt.x, pt.y))) {
        fail("shelfpin_neighbour_collision", `shelfpin layer ${layer.layer}: neighbour part ${ko.name} stands inside a shelf-pin hole disc D${rec.hole_dia_mm.toFixed(2)} mm — move the parts apart or hand-drill the shelf-pin row`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let hit = corners.some(([px, py]) =>
        shelfpinDiscDistanceMm(rec, px, py) < 1e-9);
      for (const [cx, cy] of rec.centres_mm) {
        for (let i = 0; i < 36 && !hit; i++) {
          const a = (i / 36) * 2 * Math.PI;
          for (const rr of [0, rec.hole_dia_mm / 4, rec.hole_dia_mm / 2]) {
            if (inClamp(cx + rr * Math.cos(a), cy + rr * Math.sin(a))) {
              hit = true; break;
            }
          }
        }
      }
      if (hit) {
        fail("shelfpin_clamp_collision", `shelfpin layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside a shelf-pin hole disc — move the clamp in guides or hand-drill the shelf-pin row`);
      }
    }
  }
  const levels = shelfpinStepdownLevels(rec);
  const zFloor = part.top_z - rec.depth_mm;
  const moves: Move[] = [];
  for (const [cx, cy] of rec.centres_mm) {
    for (let level = 1; level <= levels; level++) {
      const z = part.top_z - (rec.depth_mm * level) / levels;
      moves.push(mvRapid(cx, cy, clearanceZ), mvFeed(cx, cy, z));
      moves.push(mvRapid(cx, cy, clearanceZ));
    }
  }
  return [{
    operation: "shelfpin",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Shelf pin${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, centres mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `${rec.centres_mm.length} holes dia ${rec.hole_dia_mm} mm depth ${rec.depth_mm} mm, ` +
      `pitch ${rec.pitch_mm} mm pitch dev ${rec.pitch_dev_mm} mm straightness ${rec.straightness_mm} mm, ` +
      `edge distance ${rec.edge_distance_mm} mm edge land ${rec.edge_land_mm} mm, ` +
      `floor/wall surfaces preserved; tool dia ${rec.tool_dia_mm} mm from ${rec.tool_source}; ` +
      `exact-dia centre plunges in ${levels} peck level${levels === 1 ? "" : "s"} at measured depth + retract` +
      `${rec.fit ? `; pin fit dia clearance ${rec.fit.dia_clearance_mm} mm depth clearance ${rec.fit.depth_clearance_mm} mm measured against recorded pin D${rec.fit.pin_dia_mm} length ${rec.fit.pin_length_mm} mm` : "; pin fit unmeasured"}`,
    ],
  }];
}


/** Modeled O-ring groove passes (v428orringgroove):
 * the recorded endmill flies concentric clearing
 * rings across the measured annulus (exact-width bit
 * = one mean-radius ring; smaller bit = rings from
 * the inner contour to the outer contour, stepover
 * <= 0.7 dia) in stepdown levels of at most one tool
 * diameter — before the profile; the bore stands as
 * its measured artifact. A bottom groove builds in
 * the pre-mirror frame against the flipped stock top
 * and the dispatch mirrors the moves through the flip
 * datum. Refuses by name when the record is
 * missing/hostile, the plan tool is not the recorded
 * endmill (a ball-nose never substitutes), depths/
 * centres disagree with the record, or a neighbour/
 * clamp stands inside the groove annulus. No tab
 * refusal: the groove keeps >= 1.5 mm land to the
 * profile edge, so the tab bridge stands. */
export function buildOrringgroove(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "endmill") {
    fail("orringgroove_tool_mismatch",
      `orringgroove layer ${layer.layer} needs an endmill tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for the recorded endmill`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateOrringGrooveRecord(
    (layer.est as { orringgroove?: unknown } | undefined)?.orringgroove);
  if ("error" in checked) {
    fail("orringgroove_record_missing",
      `orringgroove layer ${layer.layer} carries no usable est.orringgroove record (${checked.error}) — refusing to guess the O-ring groove geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("orringgroove_tool_mismatch",
      `orringgroove layer ${layer.layer} was classified for an endmill dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("orringgroove_record_mismatch",
      `orringgroove layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - 2 * rec.outer_radius_mm) > 0.05) {
    fail("orringgroove_record_mismatch",
      `orringgroove layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record outer dia ${(2 * rec.outer_radius_mm).toFixed(2)} mm — refusing to fly a guessed groove; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - rec.centre_mm[0]) > 0.05 ||
      Math.abs(centres[0]![1] - rec.centre_mm[1]) > 0.05) {
    fail("orringgroove_centres_mismatch",
      `orringgroove layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record groove centre (${rec.centre_mm[0]},${rec.centre_mm[1]}) — refusing to guess which groove flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("orringgroove_centres_mismatch",
      `orringgroove layer ${layer.layer} carries ${loops.length} groove loops — exactly one measured O-ring groove per layer; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => orringgrooveVoidContainsMm(rec, pt.x, pt.y))) {
        fail("orringgroove_neighbour_collision", `orringgroove layer ${layer.layer}: neighbour part ${ko.name} stands inside the O-ring groove annulus (inner radius ${rec.inner_radius_mm.toFixed(2)} mm outer radius ${rec.outer_radius_mm.toFixed(2)} mm) — move the parts apart or hand-cut the O-ring groove`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let hit = corners.some(([px, py]) =>
        orringgrooveAnnulusDistanceMm(rec, px, py) < 1e-9);
      for (let i = 0; i < 72 && !hit; i++) {
        const a = (i / 72) * 2 * Math.PI;
        for (const rr of [
          rec.inner_radius_mm, rec.mean_radius_mm, rec.outer_radius_mm,
        ]) {
          if (inClamp(
            rec.centre_mm[0] + rr * Math.cos(a),
            rec.centre_mm[1] + rr * Math.sin(a),
          )) { hit = true; break; }
        }
      }
      if (hit) {
        fail("orringgroove_clamp_collision", `orringgroove layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside the O-ring groove annulus — move the clamp in guides or hand-cut the O-ring groove`);
      }
    }
  }
  const radii = orringgrooveRingRadiiMm(rec);
  const levels = orringgrooveStepdownLevels(rec);
  const [cx, cy] = rec.centre_mm;
  const zFloor = part.top_z - rec.depth_mm;
  const moves: Move[] = [];
  for (let level = 1; level <= levels; level++) {
    const z = part.top_z - (rec.depth_mm * level) / levels;
    moves.push(
      mvRapid(cx + rec.mean_radius_mm, cy, clearanceZ),
      mvFeed(cx + rec.mean_radius_mm, cy, z),
    );
    for (const rr of radii) {
      // Segment count keeps chord sag <= ~0.01 mm at
      // the inner contour ring, so the polygon stays
      // inside the annulus (a coarser polygon dips
      // into the island land).
      const segs = Math.min(720, Math.max(
        72, Math.ceil(Math.PI * Math.sqrt(rr / 0.02))));
      moves.push(mvFeed(cx + rr, cy, z));
      for (let i = 1; i <= segs; i++) {
        const a = (i / segs) * 2 * Math.PI;
        moves.push(mvFeed(cx + rr * Math.cos(a), cy + rr * Math.sin(a), z));
      }
    }
    moves.push(mvRapid(cx + rec.mean_radius_mm, cy, clearanceZ));
  }
  return [{
    operation: "orringgroove",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `O-ring groove${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, centre mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `centre (${rec.centre_mm[0]},${rec.centre_mm[1]}), inner radius ${rec.inner_radius_mm} mm outer radius ${rec.outer_radius_mm} mm width ${rec.groove_width_mm} mm depth ${rec.depth_mm} mm, ` +
      `edge land ${rec.edge_land_mm} mm` +
      `${rec.bore_dia_mm !== undefined ? ` bore D${rec.bore_dia_mm} bore land ${rec.bore_land_mm} mm` : ""}, ` +
      `floor/wall surfaces preserved; endmill dia ${rec.tool_dia_mm} mm from ${rec.tool_source}; ` +
      `${radii.length} concentric clearing ring${radii.length === 1 ? "" : "s"} in ${levels} stepdown level${levels === 1 ? "" : "s"} at measured depth + retract; bore stands as its measured artifact` +
      `${rec.seat ? `; seal seat squeeze ${rec.seat.squeeze_pct}% width clearance ${rec.seat.width_clearance_mm} mm stretch ${rec.seat.stretch_pct}% measured against recorded ring cross-section ${rec.seat.ring_cross_section_mm} mm inner dia ${rec.seat.ring_inner_dia_mm} mm` : "; seal seat unmeasured"}`,
    ],
  }];
}

/** Modeled vent slot passes (v428ventslot): the
 * recorded endmill (no wider than the slot) clears
 * each modeled capsule with centreline traverses at
 * stepover <= 0.7 tool dia plus a contour pass on the
 * capsule offset (tool centre radius (width-tool)/2
 * around the centreline segment), in stepdown levels
 * of at most one tool diameter through the panel —
 * before the profile, so the lands between slots and
 * the slot walls stand as modeled and the open area
 * is the modeled area. A bottom array builds in the
 * pre-mirror frame against the flipped stock top and
 * the dispatch mirrors the moves through the flip
 * datum. Refuses by name when the record is
 * missing/hostile, the plan tool is not the recorded
 * tool (a ball-nose never substitutes), depths/
 * centres disagree with the record, or a neighbour/
 * clamp stands inside a slot capsule. No tab refusal:
 * the array keeps >= 1.5 mm edge land, so the tab
 * bridge stands. */
export function buildVentslot(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "endmill") {
    fail("ventslot_tool_mismatch",
      `ventslot layer ${layer.layer} needs an endmill tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for the recorded tool`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateVentSlotRecord(
    (layer.est as { ventslot?: unknown } | undefined)?.ventslot);
  if ("error" in checked) {
    fail("ventslot_record_missing",
      `ventslot layer ${layer.layer} carries no usable est.ventslot record (${checked.error}) — refusing to guess the vent array geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("ventslot_tool_mismatch",
      `ventslot layer ${layer.layer} was classified for a tool dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("ventslot_record_mismatch",
      `ventslot layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.slot_width_mm) > 0.05) {
    fail("ventslot_record_mismatch",
      `ventslot layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record slot width ${rec.slot_width_mm} mm — refusing to fly a guessed array; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== rec.centres_mm.length ||
      centres.some(([x, y], i) =>
        Math.abs(x - rec.centres_mm[i]![0]) > 0.05 ||
        Math.abs(y - rec.centres_mm[i]![1]) > 0.05)) {
    fail("ventslot_centres_mismatch",
      `ventslot layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record centres ${JSON.stringify(rec.centres_mm)} — refusing to guess which array flies; re-plan from the STEP`);
  }
  if (loops.length !== rec.centres_mm.length) {
    fail("ventslot_centres_mismatch",
      `ventslot layer ${layer.layer} carries ${loops.length} slot loops — exactly the ${rec.centres_mm.length} measured slots; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => ventslotVoidContainsMm(rec, pt.x, pt.y))) {
        fail("ventslot_neighbour_collision", `ventslot layer ${layer.layer}: neighbour part ${ko.name} stands inside a vent slot capsule ${rec.slot_length_mm.toFixed(2)}x${rec.slot_width_mm.toFixed(2)} mm — move the parts apart or hand-cut the vent array`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let hit = corners.some(([px, py]) =>
        ventslotCapsuleDistanceMm(rec, px, py) < 1e-9);
      for (const centre of rec.centres_mm) {
        const [[ax, ay], [bx, by]] = ventslotEndCentresMm(rec, centre);
        for (let i = 0; i <= 20 && !hit; i++) {
          const cx = ax + ((bx - ax) * i) / 20;
          const cy = ay + ((by - ay) * i) / 20;
          for (let j = 0; j < 24 && !hit; j++) {
            const a = (j / 24) * 2 * Math.PI;
            for (const rr of [0, rec.slot_width_mm / 4, rec.slot_width_mm / 2]) {
              if (inClamp(cx + rr * Math.cos(a), cy + rr * Math.sin(a))) {
                hit = true; break;
              }
            }
          }
        }
      }
      if (hit) {
        fail("ventslot_clamp_collision", `ventslot layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside a vent slot capsule — move the clamp in guides or hand-cut the vent array`);
      }
    }
  }
  const levels = ventslotStepdownLevels(rec);
  const zFloor = part.top_z - rec.depth_mm;
  const rOff = Math.max(0, (rec.slot_width_mm - rec.tool_dia_mm) / 2);
  const nOff = Math.max(1, Math.ceil((2 * rOff) / (0.7 * rec.tool_dia_mm) - 1e-9));
  const offsets = Array.from({ length: nOff + 1 }, (_, i) =>
    -rOff + (2 * rOff * i) / nOff);
  const moves: Move[] = [];
  for (const centre of rec.centres_mm) {
    const [[ax, ay], [bx, by]] = ventslotEndCentresMm(rec, centre);
    const ux = rec.orientation === "x" ? 1 : 0;
    const uy = rec.orientation === "x" ? 0 : 1;
    const px = -uy;
    const py = ux;
    for (let level = 1; level <= levels; level++) {
      const z = part.top_z - (rec.depth_mm * level) / levels;
      for (const off of offsets) {
        const sx = ax + px * off;
        const sy = ay + py * off;
        const ex = bx + px * off;
        const ey = by + py * off;
        moves.push(mvRapid(sx, sy, clearanceZ), mvFeed(sx, sy, z));
        moves.push(mvFeed(ex, ey, z), mvRapid(ex, ey, clearanceZ));
      }
      if (rOff > 0.01) {
        // Contour: capsule offset around the centreline
        // segment, arcs sampled at the end centres.
        const pts: [number, number][] = [];
        const arc = (cx: number, cy: number, a0: number) => {
          for (let i = 0; i <= 12; i++) {
            const a = a0 + (Math.PI * i) / 12;
            pts.push([cx + rOff * Math.cos(a), cy + rOff * Math.sin(a)]);
          }
        };
        if (rec.orientation === "x") {
          arc(bx, by, -Math.PI / 2);
          arc(ax, ay, Math.PI / 2);
        } else {
          arc(bx, by, 0);
          arc(ax, ay, Math.PI);
        }
        moves.push(mvRapid(pts[0]![0], pts[0]![1], clearanceZ));
        moves.push(mvFeed(pts[0]![0], pts[0]![1], z));
        for (const [x, y] of pts.slice(1)) moves.push(mvFeed(x, y, z));
        moves.push(mvFeed(pts[0]![0], pts[0]![1], z));
        moves.push(mvRapid(pts[0]![0], pts[0]![1], clearanceZ));
      }
    }
  }
  return [{
    operation: "ventslot",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Vent slot${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, centres mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `${rec.centres_mm.length} slots ${rec.slot_length_mm} x ${rec.slot_width_mm} mm depth ${rec.depth_mm} mm, ` +
      `pitch ${rec.pitch_mm} mm pitch dev ${rec.pitch_dev_mm} mm alignment ${rec.alignment_mm} mm, ` +
      `land ${rec.land_mm} mm edge land ${rec.edge_land_mm} mm, ` +
      `open area ${rec.open_area_mm2} mm2 panel ratio ${rec.open_ratio}; ` +
      `lands/wall surfaces preserved; tool dia ${rec.tool_dia_mm} mm from ${rec.tool_source}; ` +
      `contour + centreline clearing in ${levels} stepdown level${levels === 1 ? "" : "s"} through at measured depth + retract` +
      `${rec.airflow ? `; airflow ratio ${rec.airflow.ratio} surplus ${rec.airflow.surplus_mm2} mm2 measured against recorded required open area ${rec.airflow.required_open_area_mm2} mm2` : "; airflow unmeasured"}`,
    ],
  }];
}

/** Modeled kerf bend passes (v428kerfbend): the
 * recorded endmill (no wider than the slot) clears
 * each modeled capsule with centreline traverses at
 * stepover <= 0.7 tool dia plus a contour pass on the
 * capsule offset (tool centre radius (width-tool)/2
 * around the centreline segment), in stepdown levels
 * of at most one tool diameter to the measured
 * blind floor (skin preserved below) —
 * before the profile, so the lands between slots, the
 * slot walls and the flexible skin stand as modeled. A bottom array builds in the
 * pre-mirror frame against the flipped stock top and
 * the dispatch mirrors the moves through the flip
 * datum. Refuses by name when the record is
 * missing/hostile, the plan tool is not the recorded
 * tool (a ball-nose never substitutes), depths/
 * centres disagree with the record, or a neighbour/
 * clamp stands inside a slot capsule. No tab refusal:
 * the array keeps >= 1.5 mm edge land, so the tab
 * bridge stands. */
export function buildKerfbend(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "endmill") {
    fail("kerfbend_tool_mismatch",
      `kerfbend layer ${layer.layer} needs an endmill tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for the recorded tool`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateKerfBendRecord(
    (layer.est as { kerfbend?: unknown } | undefined)?.kerfbend);
  if ("error" in checked) {
    fail("kerfbend_record_missing",
      `kerfbend layer ${layer.layer} carries no usable est.kerfbend record (${checked.error}) — refusing to guess the kerf pattern geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("kerfbend_tool_mismatch",
      `kerfbend layer ${layer.layer} was classified for a tool dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("kerfbend_record_mismatch",
      `kerfbend layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.slot_width_mm) > 0.05) {
    fail("kerfbend_record_mismatch",
      `kerfbend layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record slot width ${rec.slot_width_mm} mm — refusing to fly a guessed array; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== rec.centres_mm.length ||
      centres.some(([x, y], i) =>
        Math.abs(x - rec.centres_mm[i]![0]) > 0.05 ||
        Math.abs(y - rec.centres_mm[i]![1]) > 0.05)) {
    fail("kerfbend_centres_mismatch",
      `kerfbend layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record centres ${JSON.stringify(rec.centres_mm)} — refusing to guess which array flies; re-plan from the STEP`);
  }
  if (loops.length !== rec.centres_mm.length) {
    fail("kerfbend_centres_mismatch",
      `kerfbend layer ${layer.layer} carries ${loops.length} slot loops — exactly the ${rec.centres_mm.length} measured slots; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => kerfbendVoidContainsMm(rec, pt.x, pt.y))) {
        fail("kerfbend_neighbour_collision", `kerfbend layer ${layer.layer}: neighbour part ${ko.name} stands inside a kerf bend capsule ${rec.slot_length_mm.toFixed(2)}x${rec.slot_width_mm.toFixed(2)} mm — move the parts apart or hand-cut the kerf pattern`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let hit = corners.some(([px, py]) =>
        kerfbendCapsuleDistanceMm(rec, px, py) < 1e-9);
      for (const centre of rec.centres_mm) {
        const [[ax, ay], [bx, by]] = kerfbendEndCentresMm(rec, centre);
        for (let i = 0; i <= 20 && !hit; i++) {
          const cx = ax + ((bx - ax) * i) / 20;
          const cy = ay + ((by - ay) * i) / 20;
          for (let j = 0; j < 24 && !hit; j++) {
            const a = (j / 24) * 2 * Math.PI;
            for (const rr of [0, rec.slot_width_mm / 4, rec.slot_width_mm / 2]) {
              if (inClamp(cx + rr * Math.cos(a), cy + rr * Math.sin(a))) {
                hit = true; break;
              }
            }
          }
        }
      }
      if (hit) {
        fail("kerfbend_clamp_collision", `kerfbend layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside a kerf bend capsule — move the clamp in guides or hand-cut the kerf pattern`);
      }
    }
  }
  const levels = kerfbendStepdownLevels(rec);
  const zFloor = part.top_z - rec.depth_mm;
  const rOff = Math.max(0, (rec.slot_width_mm - rec.tool_dia_mm) / 2);
  const nOff = Math.max(1, Math.ceil((2 * rOff) / (0.7 * rec.tool_dia_mm) - 1e-9));
  const offsets = Array.from({ length: nOff + 1 }, (_, i) =>
    -rOff + (2 * rOff * i) / nOff);
  const moves: Move[] = [];
  for (const centre of rec.centres_mm) {
    const [[ax, ay], [bx, by]] = kerfbendEndCentresMm(rec, centre);
    const ux = rec.orientation === "x" ? 1 : 0;
    const uy = rec.orientation === "x" ? 0 : 1;
    const px = -uy;
    const py = ux;
    for (let level = 1; level <= levels; level++) {
      const z = part.top_z - (rec.depth_mm * level) / levels;
      for (const off of offsets) {
        const sx = ax + px * off;
        const sy = ay + py * off;
        const ex = bx + px * off;
        const ey = by + py * off;
        moves.push(mvRapid(sx, sy, clearanceZ), mvFeed(sx, sy, z));
        moves.push(mvFeed(ex, ey, z), mvRapid(ex, ey, clearanceZ));
      }
      if (rOff > 0.01) {
        // Contour: capsule offset around the centreline
        // segment, arcs sampled at the end centres.
        const pts: [number, number][] = [];
        const arc = (cx: number, cy: number, a0: number) => {
          for (let i = 0; i <= 12; i++) {
            const a = a0 + (Math.PI * i) / 12;
            pts.push([cx + rOff * Math.cos(a), cy + rOff * Math.sin(a)]);
          }
        };
        if (rec.orientation === "x") {
          arc(bx, by, -Math.PI / 2);
          arc(ax, ay, Math.PI / 2);
        } else {
          arc(bx, by, 0);
          arc(ax, ay, Math.PI);
        }
        moves.push(mvRapid(pts[0]![0], pts[0]![1], clearanceZ));
        moves.push(mvFeed(pts[0]![0], pts[0]![1], z));
        for (const [x, y] of pts.slice(1)) moves.push(mvFeed(x, y, z));
        moves.push(mvFeed(pts[0]![0], pts[0]![1], z));
        moves.push(mvRapid(pts[0]![0], pts[0]![1], clearanceZ));
      }
    }
  }
  return [{
    operation: "kerfbend",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Kerf bend${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, centres mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `${rec.centres_mm.length} slots ${rec.slot_length_mm} x ${rec.slot_width_mm} mm depth ${rec.depth_mm} mm, ` +
      `pitch ${rec.pitch_mm} mm pitch dev ${rec.pitch_dev_mm} mm alignment ${rec.alignment_mm} mm, ` +
      `land ${rec.land_mm} mm edge land ${rec.edge_land_mm} mm, ` +
      `thickness ${rec.thickness_mm} mm skin ${rec.skin_mm} mm ` +
      `pattern span ${rec.pattern_span_mm} mm; ` +
      `lands/wall surfaces and skin preserved; tool dia ${rec.tool_dia_mm} mm from ${rec.tool_source}; ` +
      `contour + centreline clearing in ${levels} stepdown level${levels === 1 ? "" : "s"} to measured depth + retract` +
      `${rec.bend ? `; bend clearance ${rec.bend.clearance_mm} mm neutral arc ${rec.bend.neutral_arc_mm} mm strain ${rec.bend.outer_strain_ratio} measured against recorded bend radius ${rec.bend.radius_mm} mm angle ${rec.bend.angle_deg} deg` : "; bend unmeasured"}`,
    ],
  }];
}


/** Common-line shared-edge pass (v428commonline):
 * the recorded kerf endmill flies the shared profile
 * centreline exactly once — stepdown levels mirroring
 * the profile rough levels (stopping at tab height),
 * then a bottom traversal riding tab height over the
 * tab bridge spans so both parts stay retained —
 * before the trimmed remaining profiles, forming both
 * part edges in one cut. Refuses by name when the
 * record is missing/hostile, the plan tool is not the
 * recorded kerf tool (a ball-nose never substitutes),
 * depths/diameter/centre disagree with the record, or
 * a neighbour part / clamp stands inside the kerf
 * capsule. */
export function buildCommonline(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  void loops;
  if (tool.kind !== "endmill") {
    fail("commonline_tool_mismatch",
      `commonline layer ${layer.layer} needs an endmill tool (got kind ${tool.kind}) — a ball-nose is never silently substituted for the recorded kerf tool`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateCommonLineRecord(
    (layer.est as { commonline?: unknown } | undefined)?.commonline);
  if ("error" in checked) {
    fail("commonline_record_missing",
      `commonline layer ${layer.layer} carries no usable est.commonline record (${checked.error}) — refusing to guess the shared edge; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01) {
    fail("commonline_tool_mismatch",
      `commonline layer ${layer.layer} was laid out for a kerf tool dia ${rec.tool_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm — remedy: record the matching tool or re-plan`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.thickness_mm) > 0.01) {
    fail("commonline_record_mismatch",
      `commonline layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record thickness ${rec.thickness_mm} mm — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.tool_dia_mm) > 0.05) {
    fail("commonline_record_mismatch",
      `commonline layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record kerf dia ${rec.tool_dia_mm} mm — re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("commonline_centres_mismatch",
      `commonline layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record segment midpoint ${JSON.stringify(mid)} — re-plan from the STEP`);
  }
  for (const ko of ctx?.keepOuts ?? []) {
    if (rec.parts.includes(ko.name)) continue;
    if (ko.pts.some((pt) =>
      commonlineCentrelineDistanceMm(rec, pt.x, pt.y) <
        rec.tool_dia_mm / 2 - 1e-9)) {
      fail("commonline_neighbour_collision",
        `commonline layer ${layer.layer}: neighbour part ${ko.name} stands inside the shared kerf capsule — move the parts apart or hand-cut the shared edge`);
    }
  }
  for (const c of ctx?.clamps ?? []) {
    // Clamp footprint vs kerf capsule: sample the
    // centreline; a sample disc reaching the footprint
    // is a collision.
    const [[ax, ay], [bx, by]] = commonlineFlownEndsMm(rec);
    let hit = false;
    for (let i = 0; i <= 40 && !hit; i++) {
      const x = ax + ((bx - ax) * i) / 40;
      const y = ay + ((by - ay) * i) / 40;
      const dx = Math.max(0, Math.abs(x - c.x) - c.w / 2);
      const dy = Math.max(0, Math.abs(y - c.y) - c.d / 2);
      if (Math.hypot(dx, dy) < rec.tool_dia_mm / 2 - 1e-9) hit = true;
    }
    if (hit) {
      fail("commonline_clamp_collision",
        `commonline layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside the shared kerf capsule — move the clamp in guides or hand-cut the shared edge`);
    }
  }
  const zTop = part.top_z;
  const zBot = part.top_z - rec.thickness_mm;
  const tabThick = rec.tab_count > 0 ? rec.tab_thickness_mm : 0;
  const roughBot = rec.tab_count > 0 ? zBot + tabThick : zBot;
  const levels = zLevels(zTop, roughBot, toolEffectiveStepdownMm(tool));
  const [[ax, ay], [bx, by]] = commonlineFlownEndsMm(rec);
  const moves: Move[] = [];
  // Stepdown traversals, alternating direction; each
  // level ramps down along the first stretch of the
  // segment (entry in the kerf itself, never a plunge
  // into either part).
  const rampLen = Math.min(
    Math.max(2 * tool.dia_mm, 10), rec.flown_length_mm / 2,
  );
  const ux = (bx - ax) / rec.flown_length_mm;
  const uy = (by - ay) / rec.flown_length_mm;
  levels.forEach((levelZ, li) => {
    const prevZ = li === 0 ? zTop + 0.5 : levels[li - 1]!;
    const fwd = li % 2 === 0;
    const [sx, sy, ex, ey] = fwd ? [ax, ay, bx, by] : [bx, by, ax, ay];
    const dirx = fwd ? ux : -ux;
    const diry = fwd ? uy : -uy;
    const at = lastXY(moves);
    if (at) moves.push(mvRapid(at.x, at.y, clearanceZ));
    moves.push(mvRapid(sx, sy, clearanceZ));
    moves.push(mvFeed(sx, sy, prevZ));
    moves.push(mvFeed(sx + dirx * rampLen, sy + diry * rampLen, levelZ));
    moves.push(mvFeed(ex, ey, levelZ));
  });
  // Bottom traversal with tab bridges: ride tab height
  // over the (radius-extended) bridge spans, zBot
  // elsewhere — retention never severed.
  if (rec.tab_count > 0) {
    const spans = commonlineTabSpansMm(rec).map(
      ([s0, s1]): [number, number] => [
        Math.max(0, s0 - rec.tool_dia_mm / 2),
        Math.min(rec.flown_length_mm, s1 + rec.tool_dia_mm / 2),
      ],
    );
    const cuts = new Set<number>([0, rec.flown_length_mm]);
    for (const [s0, s1] of spans) { cuts.add(s0); cuts.add(s1); }
    const sorted = [...cuts].sort((a, b) => a - b);
    const at = lastXY(moves);
    if (at) moves.push(mvRapid(at.x, at.y, clearanceZ));
    moves.push(mvRapid(ax, ay, clearanceZ));
    let curZ = zBot + tabThick;
    moves.push(mvFeed(ax, ay, curZ));
    for (let k = 0; k + 1 < sorted.length; k++) {
      const s0 = sorted[k]!;
      const s1 = sorted[k + 1]!;
      const midS = (s0 + s1) / 2;
      const inTab = spans.some(([a, b]) => midS >= a && midS <= b);
      const z = inTab ? zBot + tabThick : zBot;
      if (Math.abs(z - curZ) > 1e-9) {
        moves.push(mvFeed(ax + ux * s0, ay + uy * s0, z));
        curZ = z;
      }
      moves.push(mvFeed(ax + ux * s1, ay + uy * s1, z));
    }
  }
  const at = lastXY(moves);
  if (at) moves.push(mvRapid(at.x, at.y, clearanceZ));
  return [{
    operation: "commonline",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(zTop),
    z_bottom_mm: r3(zBot),
    tabs: rec.tab_count > 0
      ? { count: rec.tab_count, length_mm: rec.tab_length_mm,
          thickness_mm: rec.tab_thickness_mm,
          positions: commonlineTabSpansMm(rec).map(([a, b]) => ({
            loop: 0, s_mm: r3((a + b) / 2),
          })) }
      : null,
    moves,
    skipped: [],
    notes: [
      `Common line (before the remaining profiles): ${rec.parts[0]}/${rec.parts[1]} ` +
      `shared straight edge ${rec.shared_length_mm} mm flown once ` +
      `(${rec.flown_length_mm} mm centreline) at one-kerf gap ${rec.gap_after_mm} mm ` +
      `instead of ${rec.gap_before_mm} mm; width saving ${rec.width_saving_mm} mm ` +
      `area saving ${rec.area_saving_mm2} mm2; tool dia ${rec.tool_dia_mm} mm from ` +
      `${rec.tool_source}; ${rec.tab_count} tab bridge(s) ` +
      `${rec.tab_length_mm} mm long x ${rec.tab_thickness_mm} mm thick on the shared ` +
      `segment retain both parts (tab retention never severed); both part surfaces ` +
      `preserved; remaining profiles trimmed, segment never double-flown`,
    ],
  }];
}

/** Modeled pencil trace passes (v428penciltrace):
 * the recorded ball-nose flies valley finishing
 * passes across the measured profile (ball centre on
 * the tangent locus, odd interval count so the
 * contact-line scallop ridge stands between passes)
 * in stepdown levels to the measured depth, then a
 * final pencil trace along the valley contact line
 * (ball tangent to the fillet, leftover zero) inset
 * by the ball radius at the stopped end walls —
 * before the profile, so the valley walls/fillet and
 * lands stand as modeled. A bottom valley builds in
 * the pre-mirror frame against the flipped stock top
 * and the dispatch mirrors the moves through the flip
 * datum. Refuses by name when the record is
 * missing/hostile, the plan tool is not the recorded
 * ball-nose (an endmill/core-box never substitutes),
 * depths/centres disagree with the record, or a
 * neighbour/clamp stands inside the valley opening.
 * No tab refusal: the valley keeps >= 1.5 mm edge
 * land, so the tab bridge stands. */
export function buildPenciltrace(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "ball-nose") {
    fail("penciltrace_tool_mismatch",
      `penciltrace layer ${layer.layer} needs a ball-nose tool (got kind ${tool.kind}) — an endmill/core-box is never silently substituted for the recorded ball-nose`);
  }
  assertToolMagnitude(tool, true);
  const checked = validatePencilTraceRecord(
    (layer.est as { penciltrace?: unknown } | undefined)?.penciltrace);
  if ("error" in checked) {
    fail("penciltrace_record_missing",
      `penciltrace layer ${layer.layer} carries no usable est.penciltrace record (${checked.error}) — refusing to guess the valley geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.ball_dia_mm) > 0.01) {
    fail("penciltrace_tool_mismatch",
      `penciltrace layer ${layer.layer} was classified for a ball dia ${rec.ball_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("penciltrace_record_mismatch",
      `penciltrace layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.opening_width_mm) > 0.05) {
    fail("penciltrace_record_mismatch",
      `penciltrace layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record opening width ${rec.opening_width_mm} mm — refusing to fly a guessed valley; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("penciltrace_centres_mismatch",
      `penciltrace layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record contact line midpoint ${JSON.stringify(mid)} — refusing to guess which valley flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("penciltrace_centres_mismatch",
      `penciltrace layer ${layer.layer} carries ${loops.length} opening loops — exactly the one measured valley opening; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => penciltraceVoidContainsMm(rec, pt.x, pt.y))) {
        fail("penciltrace_neighbour_collision", `penciltrace layer ${layer.layer}: neighbour part ${ko.name} stands inside the valley opening ${rec.length_mm.toFixed(2)}x${rec.opening_width_mm.toFixed(2)} mm — move the parts apart or hand-finish the valley`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let hit = corners.some(([px, py]) =>
        penciltraceRectDistanceMm(rec, px, py) < 1e-9);
      const { vx, vy } = penciltraceFrame(rec);
      for (let i = 0; i <= 20 && !hit; i++) {
        const cx = rec.start_mm[0] +
          ((rec.end_mm[0] - rec.start_mm[0]) * i) / 20;
        const cy = rec.start_mm[1] +
          ((rec.end_mm[1] - rec.start_mm[1]) * i) / 20;
        for (let j = -10; j <= 10 && !hit; j++) {
          const across = (rec.opening_width_mm / 2) * (j / 10);
          if (inClamp(cx + vx * across, cy + vy * across)) hit = true;
        }
      }
      if (hit) {
        fail("penciltrace_clamp_collision", `penciltrace layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside the valley opening — move the clamp in guides or hand-finish the valley`);
      }
    }
  }
  const rb = rec.ball_dia_mm / 2;
  const { vx, vy } = penciltraceFrame(rec);
  const [traceStart, traceEnd] = penciltraceTraceEndsMm(rec);
  const zFloor = part.top_z - rec.depth_mm;
  const moves: Move[] = [];
  const runPass = (
    acrossMm: number, centreDepthMm: number, levelOffsetMm: number,
  ) => {
    // Ball tip Z: centre depth below opening face,
    // tip one radius below centre.
    const z = part.top_z - centreDepthMm - rb + levelOffsetMm;
    const sx = traceStart[0] + vx * acrossMm;
    const sy = traceStart[1] + vy * acrossMm;
    const ex = traceEnd[0] + vx * acrossMm;
    const ey = traceEnd[1] + vy * acrossMm;
    moves.push(mvRapid(sx, sy, clearanceZ), mvFeed(sx, sy, z));
    moves.push(mvFeed(ex, ey, z), mvRapid(ex, ey, clearanceZ));
  };
  const passes = penciltracePassesMm(rec);
  for (let level = rec.levels; level >= 1; level--) {
    const offset = (rec.depth_mm * (level - 1)) / rec.levels;
    for (const pass of passes) {
      runPass(pass.across_mm, pass.centre_depth_mm, offset);
    }
  }
  // Final pencil trace on the contact line: ball
  // centre depth = depth - rb, tip at the valley
  // bottom, tangent to the fillet.
  runPass(0, rec.depth_mm - rb, 0);
  return [{
    operation: "penciltrace",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Pencil trace${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, contact line mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `valley contact line (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) length ${rec.length_mm} mm, ` +
      `fillet R${rec.fillet_radius_mm} mm depth ${rec.depth_mm} mm opening width ${rec.opening_width_mm} mm wall angle ${rec.wall_angle_deg} deg edge land ${rec.edge_land_mm} mm; ` +
      `valley surfaces and lands preserved; ball-nose dia ${rec.ball_dia_mm} mm from ${rec.tool_source}; ` +
      `${rec.pass_count} finishing passes at actual stepover ${rec.actual_stepover_mm} mm in ${rec.levels} levels plus pencil trace ${rec.trace_length_mm} mm along the contact line; ` +
      `raster leftover ${rec.raster_leftover_mm} mm reduced to pencil leftover ${rec.pencil_leftover_mm} mm (reduction ${rec.leftover_reduction_mm} mm, wall clearance ${rec.wall_clearance_mm} mm)`,
    ],
  }];
}

/** Modeled waterline passes (v428waterline): the
 * recorded ball-nose flies constant-Z contour rings
 * tangent to the measured steep conical wall at each
 * recorded-stepdown level (ball centre rb along the
 * inward wall normal from the contact point; first
 * contour tangent at the opening edge, last tangent
 * to wall and floor together), plus inner clearing
 * rings at ball-dia/2 stepover per level so the crater
 * interior/floor clears — before the profile, so the
 * steep wall and lands stand as modeled. A bottom
 * crater builds in the pre-mirror frame against the
 * flipped stock top and the dispatch mirrors the
 * moves through the flip datum. Refuses by name when
 * the record is missing/hostile, the plan tool is not
 * the recorded ball-nose (an endmill/core-box never
 * substitutes), depths/centres disagree with the
 * record, or a neighbour/clamp stands inside the
 * crater opening. No tab refusal: the crater keeps
 * >= 1.5 mm edge land, so the tab bridge stands. */
export function buildWaterline(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "ball-nose") {
    fail("waterline_tool_mismatch",
      `waterline layer ${layer.layer} needs a ball-nose tool (got kind ${tool.kind}) — an endmill/core-box is never silently substituted for the recorded ball-nose`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateWaterlineRecord(
    (layer.est as { waterline?: unknown } | undefined)?.waterline);
  if ("error" in checked) {
    fail("waterline_record_missing",
      `waterline layer ${layer.layer} carries no usable est.waterline record (${checked.error}) — refusing to guess the steep wall geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.ball_dia_mm) > 0.01) {
    fail("waterline_tool_mismatch",
      `waterline layer ${layer.layer} was classified for a ball dia ${rec.ball_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("waterline_record_mismatch",
      `waterline layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.opening_radius_mm * 2) > 0.05) {
    fail("waterline_record_mismatch",
      `waterline layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record opening diameter ${rec.opening_radius_mm * 2} mm — refusing to fly a guessed crater; re-plan from the STEP`);
  }
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - rec.centre_mm[0]) > 0.05 ||
      Math.abs(centres[0]![1] - rec.centre_mm[1]) > 0.05) {
    fail("waterline_centres_mismatch",
      `waterline layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record crater centre ${JSON.stringify(rec.centre_mm)} — refusing to guess which crater flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("waterline_centres_mismatch",
      `waterline layer ${layer.layer} carries ${loops.length} opening loops — exactly the one measured crater opening; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => waterlineVoidContainsMm(rec, pt.x, pt.y))) {
        fail("waterline_neighbour_collision", `waterline layer ${layer.layer}: neighbour part ${ko.name} stands inside the crater opening radius ${rec.opening_radius_mm.toFixed(2)} mm — move the parts apart or hand-finish the steep wall`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      let hit = corners.some(([px, py]) =>
        waterlineDiscDistanceMm(rec, px, py) < 1e-9);
      for (let i = 0; i < 72 && !hit; i++) {
        const a = (i / 72) * 2 * Math.PI;
        for (let j = 0; j <= 10 && !hit; j++) {
          const rr = (rec.opening_radius_mm * j) / 10;
          const px = rec.centre_mm[0] + rr * Math.cos(a);
          const py = rec.centre_mm[1] + rr * Math.sin(a);
          if (Math.abs(px - c.x) <= c.w / 2 &&
              Math.abs(py - c.y) <= c.d / 2) hit = true;
        }
      }
      if (hit) {
        fail("waterline_clamp_collision", `waterline layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside the crater opening — move the clamp in guides or hand-finish the steep wall`);
      }
    }
  }
  const rb = rec.ball_dia_mm / 2;
  const zFloor = part.top_z - rec.depth_mm;
  const moves: Move[] = [];
  const runRing = (radiusMm: number, tipZ: number) => {
    if (radiusMm < 0.05) {
      moves.push(
        mvRapid(rec.centre_mm[0], rec.centre_mm[1], clearanceZ),
        mvFeed(rec.centre_mm[0], rec.centre_mm[1], tipZ),
        mvRapid(rec.centre_mm[0], rec.centre_mm[1], clearanceZ),
      );
      return;
    }
    const segs = 48;
    const x0 = rec.centre_mm[0] + radiusMm;
    const y0 = rec.centre_mm[1];
    moves.push(mvRapid(x0, y0, clearanceZ), mvFeed(x0, y0, tipZ));
    for (let i = 1; i <= segs; i++) {
      const a = (i / segs) * 2 * Math.PI;
      moves.push(mvFeed(
        rec.centre_mm[0] + radiusMm * Math.cos(a),
        rec.centre_mm[1] + radiusMm * Math.sin(a),
        tipZ,
      ));
    }
    moves.push(mvRapid(x0, y0, clearanceZ));
  };
  for (const level of waterlineLevelsMm(rec)) {
    // Ball tip Z: centre depth below opening face,
    // tip one radius below centre.
    const tipZ = part.top_z - level.centre_depth_mm - rb;
    runRing(level.centre_radius_mm, tipZ);
    for (let rr = level.centre_radius_mm - rec.ball_dia_mm / 2;
         rr > 0.05; rr -= rec.ball_dia_mm / 2) {
      runRing(rr, tipZ);
    }
    runRing(0, tipZ);
  }
  return [{
    operation: "waterline",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Waterline steep-wall contour finishing${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, centre mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `crater centre (${rec.centre_mm[0]},${rec.centre_mm[1]}) opening radius ${rec.opening_radius_mm} mm floor radius ${rec.floor_radius_mm} mm depth ${rec.depth_mm} mm wall angle ${rec.wall_angle_deg} deg edge land ${rec.edge_land_mm} mm; ` +
      `steep wall surfaces and lands preserved; ball-nose dia ${rec.ball_dia_mm} mm from ${rec.tool_source}; ` +
      `${rec.level_count} constant-Z contour levels at actual stepdown ${rec.actual_stepdown_mm} mm (wall spacing ${rec.wall_spacing_mm} mm) plus inner clearing rings; ` +
      `raster scallop ${rec.raster_scallop_mm} mm reduced to waterline scallop ${rec.waterline_scallop_mm} mm (reduction ${rec.scallop_reduction_mm} mm)`,
    ],
  }];
}

/** Modeled flowline passes (v428flowline): the
 * recorded ball-nose flies flow passes along the
 * trough length (the surface flow direction) at the
 * recorded constant arc stepover between the two
 * boundary curves (ball centre on the (R-rb) locus,
 * even interval count so a centre pass stands on the
 * trough bottom line) in stepdown levels to the
 * measured depth, inset by the ball radius at the
 * stopped end walls — before the profile, so the
 * trough surface and lands stand as modeled. A
 * bottom trough builds in the pre-mirror frame
 * against the flipped stock top and the dispatch
 * mirrors the moves through the flip datum. Refuses
 * by name when the record is missing/hostile, the
 * plan tool is not the recorded ball-nose (an
 * endmill/core-box never substitutes), depths/
 * centres disagree with the record, or a neighbour/
 * clamp stands inside the trough opening. No tab
 * refusal: the trough keeps >= 1.5 mm edge land, so
 * the tab bridge stands. */
export function buildFlowline(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "ball-nose") {
    fail("flowline_tool_mismatch",
      `flowline layer ${layer.layer} needs a ball-nose tool (got kind ${tool.kind}) — an endmill/core-box is never silently substituted for the recorded ball-nose`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateFlowlineRecord(
    (layer.est as { flowline?: unknown } | undefined)?.flowline);
  if ("error" in checked) {
    fail("flowline_record_missing",
      `flowline layer ${layer.layer} carries no usable est.flowline record (${checked.error}) — refusing to guess the trough geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.ball_dia_mm) > 0.01) {
    fail("flowline_tool_mismatch",
      `flowline layer ${layer.layer} was classified for a ball dia ${rec.ball_dia_mm} mm, plan tool ${tool.id} is dia ${tool.dia_mm} mm`);
  }
  if (Math.abs(layer.start_depth - 0) > 0.01 ||
      Math.abs(layer.cut_depth - rec.depth_mm) > 0.01) {
    fail("flowline_record_mismatch",
      `flowline layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${rec.depth_mm} mm from the opening face — refusing to fly a guessed depth; re-plan from the STEP`);
  }
  if (Math.abs((layer.diameter ?? -1) - rec.boundary_span_mm) > 0.05) {
    fail("flowline_record_mismatch",
      `flowline layer ${layer.layer}: layer diameter ${layer.diameter} mm does not match the record boundary span ${rec.boundary_span_mm} mm — refusing to fly a guessed trough; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("flowline_centres_mismatch",
      `flowline layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record centreline midpoint ${JSON.stringify(mid)} — refusing to guess which trough flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("flowline_centres_mismatch",
      `flowline layer ${layer.layer} carries ${loops.length} opening loops — exactly the one measured trough opening; re-plan from the STEP`);
  }
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => flowlineVoidContainsMm(rec, pt.x, pt.y))) {
        fail("flowline_neighbour_collision", `flowline layer ${layer.layer}: neighbour part ${ko.name} stands inside the trough opening ${rec.length_mm.toFixed(2)}x${rec.boundary_span_mm.toFixed(2)} mm — move the parts apart or hand-finish the trough`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      const corners: [number, number][] = [
        [c.x - c.w / 2, c.y - c.d / 2], [c.x + c.w / 2, c.y - c.d / 2],
        [c.x + c.w / 2, c.y + c.d / 2], [c.x - c.w / 2, c.y + c.d / 2],
        [c.x, c.y],
      ];
      const inClamp = (px: number, py: number): boolean =>
        Math.abs(px - c.x) <= c.w / 2 && Math.abs(py - c.y) <= c.d / 2;
      let hit = corners.some(([px, py]) =>
        flowlineRectDistanceMm(rec, px, py) < 1e-9);
      const { vx, vy } = flowlineFrame(rec);
      for (let i = 0; i <= 20 && !hit; i++) {
        const cx = rec.start_mm[0] +
          ((rec.end_mm[0] - rec.start_mm[0]) * i) / 20;
        const cy = rec.start_mm[1] +
          ((rec.end_mm[1] - rec.start_mm[1]) * i) / 20;
        for (let j = -10; j <= 10 && !hit; j++) {
          const across = (rec.boundary_span_mm / 2) * (j / 10);
          if (inClamp(cx + vx * across, cy + vy * across)) hit = true;
        }
      }
      if (hit) {
        fail("flowline_clamp_collision", `flowline layer ${layer.layer}: clamp ${c.id} at (${c.x},${c.y}) stands inside the trough opening — move the clamp in guides or hand-finish the trough`);
      }
    }
  }
  const rb = rec.ball_dia_mm / 2;
  const { vx, vy } = flowlineFrame(rec);
  const [passStart, passEnd] = flowlinePassEndsMm(rec);
  const zFloor = part.top_z - rec.depth_mm;
  const moves: Move[] = [];
  const runPass = (
    acrossMm: number, centreDepthMm: number, levelOffsetMm: number,
  ) => {
    // Ball tip Z: centre depth below opening face,
    // tip one radius below centre.
    const z = part.top_z - centreDepthMm - rb + levelOffsetMm;
    const sx = passStart[0] + vx * acrossMm;
    const sy = passStart[1] + vy * acrossMm;
    const ex = passEnd[0] + vx * acrossMm;
    const ey = passEnd[1] + vy * acrossMm;
    moves.push(mvRapid(sx, sy, clearanceZ), mvFeed(sx, sy, z));
    moves.push(mvFeed(ex, ey, z), mvRapid(ex, ey, clearanceZ));
  };
  const passes = flowlinePassesMm(rec);
  for (let level = rec.levels; level >= 1; level--) {
    const offset = (rec.depth_mm * (level - 1)) / rec.levels;
    for (const pass of passes) {
      runPass(pass.across_mm, pass.centre_depth_mm, offset);
    }
  }
  return [{
    operation: "flowline",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zFloor),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Flowline finishing${rec.edge === "bottom" ? " (bottom opening, side-B flip setup, centreline mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `trough centreline (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) length ${rec.length_mm} mm, ` +
      `radius R${rec.radius_mm} mm depth ${rec.depth_mm} mm boundary span ${rec.boundary_span_mm} mm boundary angle ${rec.boundary_angle_deg} deg arc ${rec.arc_length_mm} mm edge land ${rec.edge_land_mm} mm; ` +
      `trough surface and lands preserved; ball-nose dia ${rec.ball_dia_mm} mm from ${rec.tool_source}; ` +
      `${rec.pass_count} flow passes along the length at actual arc stepover ${rec.actual_stepover_mm} mm between the boundary curves in ${rec.levels} levels (pass length ${rec.pass_length_mm} mm); ` +
      `raster scallop ${rec.raster_scallop_mm} mm at the boundary curves reduced to flowline scallop ${rec.flowline_scallop_mm} mm (reduction ${rec.scallop_reduction_mm} mm)`,
    ],
  }];
}

/** Modeled ogee edge pass (v428ogeeedge): the
 * recorded ogee bit enters outside the span corner at
 * tip height (wall point), traverses the edge contour
 * in ONE pass with its axis offset outside the wall
 * outline by the bearing radius (dia/2 - profile
 * width) cutting exactly the modeled S-curve, and
 * retracts past the far corner — before the profile.
 * A bottom ogee builds in the pre-mirror frame against
 * the flipped stock top and the dispatch mirrors the
 * moves through the flip datum. Refuses by name when
 * the record is missing/hostile, the plan tool is not
 * the recorded ogee bit (roundover/cove bits never
 * substitute), depths/centres disagree with the
 * record, or a neighbour/clamp/tab stands inside the
 * bit envelope band. */
export function buildOgee(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "ogee") {
    fail("ogee_tool_mismatch",
      `ogee layer ${layer.layer} needs an ogee tool (got kind ${tool.kind}) — a roundover/cove/core-box bit is never silently substituted for an ogee bit`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateOgeeEdgeRecord(
    (layer.est as { ogee?: unknown } | undefined)?.ogee);
  if ("error" in checked) {
    fail("ogee_record_missing",
      `ogee layer ${layer.layer} carries no usable est.ogee record (${checked.error}) — refusing to guess the ogee S-curve geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.tool.profile_width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.concave_radius_mm != null &&
        Math.abs(tool.concave_radius_mm - rec.tool.concave_radius_mm) > 0.01) ||
      (tool.convex_radius_mm != null &&
        Math.abs(tool.convex_radius_mm - rec.tool.convex_radius_mm) > 0.01)) {
    fail("ogee_tool_mismatch",
      `ogee layer ${layer.layer} was classified for an ogee bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm concave R${rec.tool.concave_radius_mm} convex R${rec.tool.convex_radius_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm concave R${tool.concave_radius_mm} convex R${tool.convex_radius_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("ogee_record_mismatch",
      `ogee layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("ogee_centres_mismatch",
      `ogee layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which edge flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("ogee_centres_mismatch",
      `ogee layer ${layer.layer} carries ${loops.length} band loops — exactly one measured ogee edge per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  // Exact disc envelope: capsule around the bit centre
  // traverse (offset outward by the bearing radius,
  // extended past both corners), radius dia/2. A
  // rectangle band under-approximates the capsule ends
  // and misses a neighbour part standing past the
  // corner inside the disc sweep (measured bottom
  // sheet: neighbour corner 4.7 mm from the centre
  // traverse, disc radius 12.7).
  const inBand = (px: number, py: number): boolean => {
    const proj = ogeeBandProjectionMm(rec, px, py);
    const ext = reach + 2;
    const bearing = reach - rec.width_mm;
    const alongC = Math.max(-ext,
      Math.min(rec.span_length_mm + ext, proj.along));
    return Math.hypot(proj.along - alongC,
      proj.offset + bearing) < reach - 1e-9;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("ogee_neighbour_collision", `ogee layer ${layer.layer}: the ogee bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the ogee edge on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("ogee_clamp_collision", `ogee layer ${layer.layer}: the ogee bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the ogee edge on a router table`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      rec.height_mm >= ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("ogee_tab_collision",
      `ogee layer ${layer.layer}: profile height ${rec.height_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the contour pass would sever the tabs holding the part; hand-cut the ogee edge or remodel shallower`);
  }
  const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ext = reach + 2;
  const sx = rec.start_mm[0] - ux * ext + rec.normal_mm[0] * bearing;
  const sy = rec.start_mm[1] - uy * ext + rec.normal_mm[1] * bearing;
  const ex = rec.end_mm[0] + ux * ext + rec.normal_mm[0] * bearing;
  const ey = rec.end_mm[1] + uy * ext + rec.normal_mm[1] * bearing;
  const zTip = part.top_z - rec.height_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zTip),
    mvFeed(ex, ey, zTip),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "ogee",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Ogee edge${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, profile width ${rec.width_mm} mm height ${rec.height_mm} mm concave R${rec.concave_radius_mm} mm convex R${rec.convex_radius_mm} mm inflection offset ${rec.inflection_offset_mm} mm height ${rec.inflection_height_mm} mm, ` +
      `S-curve surface preserved${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) with adjacent perpendicular ogee partner span (${m.partner_start_mm[0]},${m.partner_start_mm[1]})-(${m.partner_end_mm[0]},${m.partner_end_mm[1]}) — both contour passes meet at the measured miter`).join("; ") : ``}; ogee bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `corner entry + single contour traverse at tip height + retract`,
    ],
  }];
}

/** Modeled cove edge pass (v428coveedge): the
 * recorded cove bit enters outside the span corner at
 * tip height (wall point), traverses the edge contour
 * in ONE pass with its axis offset outside the wall
 * outline by the bearing radius (dia/2 - profile
 * width) cutting exactly the modeled concave curve, and
 * retracts past the far corner — before the profile.
 * A bottom cove builds in the pre-mirror frame against
 * the flipped stock top and the dispatch mirrors the
 * moves through the flip datum. Refuses by name when
 * the record is missing/hostile, the plan tool is not
 * the recorded cove bit (roundover/cove bits never
 * substitute), depths/centres disagree with the
 * record, or a neighbour/clamp/tab stands inside the
 * bit envelope band. */
export function buildCove(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "cove") {
    fail("cove_tool_mismatch",
      `cove layer ${layer.layer} needs an cove tool (got kind ${tool.kind}) — a roundover/cove/core-box bit is never silently substituted for an cove bit`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateCoveEdgeRecord(
    (layer.est as { cove?: unknown } | undefined)?.cove);
  if ("error" in checked) {
    fail("cove_record_missing",
      `cove layer ${layer.layer} carries no usable est.cove record (${checked.error}) — refusing to guess the cove concave curve geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.tool.profile_width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.radius_mm != null &&
        Math.abs(tool.radius_mm - rec.tool.radius_mm) > 0.01)) {
    fail("cove_tool_mismatch",
      `cove layer ${layer.layer} was classified for an cove bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm concave R${rec.tool.radius_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm concave R${tool.radius_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("cove_record_mismatch",
      `cove layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("cove_centres_mismatch",
      `cove layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which edge flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("cove_centres_mismatch",
      `cove layer ${layer.layer} carries ${loops.length} band loops — exactly one measured cove edge per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  // Exact disc envelope: capsule around the bit centre
  // traverse (offset outward by the bearing radius,
  // extended past both corners), radius dia/2. A
  // rectangle band under-approximates the capsule ends
  // and misses a neighbour part standing past the
  // corner inside the disc sweep (measured bottom
  // sheet: neighbour corner 4.7 mm from the centre
  // traverse, disc radius 12.7).
  const inBand = (px: number, py: number): boolean => {
    const proj = coveBandProjectionMm(rec, px, py);
    const ext = reach + 2;
    const bearing = reach - rec.width_mm;
    const alongC = Math.max(-ext,
      Math.min(rec.span_length_mm + ext, proj.along));
    return Math.hypot(proj.along - alongC,
      proj.offset + bearing) < reach - 1e-9;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("cove_neighbour_collision", `cove layer ${layer.layer}: the cove bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the cove edge on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("cove_clamp_collision", `cove layer ${layer.layer}: the cove bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the cove edge on a router table`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      rec.height_mm >= ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("cove_tab_collision",
      `cove layer ${layer.layer}: profile height ${rec.height_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the contour pass would sever the tabs holding the part; hand-cut the cove edge or remodel shallower`);
  }
  const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ext = reach + 2;
  const sx = rec.start_mm[0] - ux * ext + rec.normal_mm[0] * bearing;
  const sy = rec.start_mm[1] - uy * ext + rec.normal_mm[1] * bearing;
  const ex = rec.end_mm[0] + ux * ext + rec.normal_mm[0] * bearing;
  const ey = rec.end_mm[1] + uy * ext + rec.normal_mm[1] * bearing;
  const zTip = part.top_z - rec.height_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zTip),
    mvFeed(ex, ey, zTip),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "cove",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Cove edge${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, profile width ${rec.width_mm} mm height ${rec.height_mm} mm concave R${rec.radius_mm} mm centre offset ${rec.centre_mm[0]} mm height ${rec.centre_mm[1]} mm, ` +
      `concave curve surface preserved${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) with adjacent perpendicular cove partner span (${m.partner_start_mm[0]},${m.partner_start_mm[1]})-(${m.partner_end_mm[0]},${m.partner_end_mm[1]}) — both contour passes meet at the measured miter`).join("; ") : ``}; cove bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `corner entry + single contour traverse at tip height + retract`,
    ],
  }];
}

/** Modeled bead edge pass (v428beadedge): the
 * recorded bead bit enters outside the span corner at
 * tip height (wall point), traverses the edge contour
 * in ONE pass with its axis offset outside the wall
 * outline by the bearing radius (dia/2 - profile
 * width) cutting exactly the modeled bead+quirk profile, and
 * retracts past the far corner — before the profile.
 * A bottom bead builds in the pre-mirror frame against
 * the flipped stock top and the dispatch mirrors the
 * moves through the flip datum. Refuses by name when
 * the record is missing/hostile, the plan tool is not
 * the recorded bead bit (roundover/bead bits never
 * substitute), depths/centres disagree with the
 * record, or a neighbour/clamp/tab stands inside the
 * bit envelope band. */
export function buildBead(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "bead") {
    fail("bead_tool_mismatch",
      `bead layer ${layer.layer} needs a bead tool (got kind ${tool.kind}) — a roundover/cove/ogee/core-box bit is never silently substituted for a bead bit`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateBeadEdgeRecord(
    (layer.est as { bead?: unknown } | undefined)?.bead);
  if ("error" in checked) {
    fail("bead_record_missing",
      `bead layer ${layer.layer} carries no usable est.bead record (${checked.error}) — refusing to guess the bead+quirk profile geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.tool.profile_width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.bead_radius_mm != null &&
        Math.abs(tool.bead_radius_mm - rec.tool.bead_radius_mm) > 0.01) ||
      (tool.quirk_radius_mm != null &&
        Math.abs(tool.quirk_radius_mm - rec.tool.quirk_radius_mm) > 0.01)) {
    fail("bead_tool_mismatch",
      `bead layer ${layer.layer} was classified for a bead bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm bead R${rec.tool.bead_radius_mm} quirk R${rec.tool.quirk_radius_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm bead R${tool.bead_radius_mm} quirk R${tool.quirk_radius_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("bead_record_mismatch",
      `bead layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("bead_centres_mismatch",
      `bead layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which edge flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("bead_centres_mismatch",
      `bead layer ${layer.layer} carries ${loops.length} band loops — exactly one measured bead edge per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  // Exact disc envelope: capsule around the bit centre
  // traverse (offset outward by the bearing radius,
  // extended past both corners), radius dia/2. A
  // rectangle band under-approximates the capsule ends
  // and misses a neighbour part standing past the
  // corner inside the disc sweep (measured bottom
  // sheet: neighbour corner 4.7 mm from the centre
  // traverse, disc radius 12.7).
  const inBand = (px: number, py: number): boolean => {
    const proj = beadBandProjectionMm(rec, px, py);
    const ext = reach + 2;
    const bearing = reach - rec.width_mm;
    const alongC = Math.max(-ext,
      Math.min(rec.span_length_mm + ext, proj.along));
    return Math.hypot(proj.along - alongC,
      proj.offset + bearing) < reach - 1e-9;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("bead_neighbour_collision", `bead layer ${layer.layer}: the bead bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the bead edge on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("bead_clamp_collision", `bead layer ${layer.layer}: the bead bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the bead edge on a router table`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      rec.height_mm >= ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("bead_tab_collision",
      `bead layer ${layer.layer}: profile height ${rec.height_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the contour pass would sever the tabs holding the part; hand-cut the bead edge or remodel shallower`);
  }
  const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ext = reach + 2;
  const sx = rec.start_mm[0] - ux * ext + rec.normal_mm[0] * bearing;
  const sy = rec.start_mm[1] - uy * ext + rec.normal_mm[1] * bearing;
  const ex = rec.end_mm[0] + ux * ext + rec.normal_mm[0] * bearing;
  const ey = rec.end_mm[1] + uy * ext + rec.normal_mm[1] * bearing;
  const zTip = part.top_z - rec.height_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zTip),
    mvFeed(ex, ey, zTip),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "bead",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Bead edge${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, profile width ${rec.width_mm} mm height ${rec.height_mm} mm bead R${rec.bead_radius_mm} mm centre offset ${rec.bead_centre_mm[0]} mm height ${rec.bead_centre_mm[1]} mm quirk R${rec.quirk_radius_mm} mm centre offset ${rec.quirk_centre_mm[0]} mm height ${rec.quirk_centre_mm[1]} mm, ` +
      `bead surface preserved${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) with adjacent perpendicular bead partner span (${m.partner_start_mm[0]},${m.partner_start_mm[1]})-(${m.partner_end_mm[0]},${m.partner_end_mm[1]}) — both contour passes meet at the measured miter`).join("; ") : ``}; bead bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `corner entry + single contour traverse at tip height + retract`,
    ],
  }];
}

/** Modeled thumbnail edge pass (v428thumbnailedge):
 * the recorded thumbnail bit enters outside the span corner at
 * tip height (wall point), traverses the edge contour
 * in ONE pass with its axis offset outside the wall
 * outline by the bearing radius (dia/2 - profile
 * width) cutting exactly the modeled crown/shoulder/fillet profile, and
 * retracts past the far corner — before the profile.
 * A bottom thumbnail builds in the pre-mirror frame against
 * the flipped stock top and the dispatch mirrors the
 * moves through the flip datum. Refuses by name when
 * the record is missing/hostile, the plan tool is not
 * the recorded thumbnail bit (roundover/bead/cove/ogee/core-box bits never
 * substitute), depths/centres disagree with the
 * record, or a neighbour/clamp/tab stands inside the
 * bit envelope band. */
export function buildThumbnail(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "thumbnail") {
    fail("thumbnail_tool_mismatch",
      `thumbnail layer ${layer.layer} needs a thumbnail tool (got kind ${tool.kind}) — a roundover/cove/ogee/core-box bit is never silently substituted for a thumbnail bit`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateThumbnailEdgeRecord(
    (layer.est as { thumbnail?: unknown } | undefined)?.thumbnail);
  if ("error" in checked) {
    fail("thumbnail_record_missing",
      `thumbnail layer ${layer.layer} carries no usable est.thumbnail record (${checked.error}) — refusing to guess the crown/shoulder/fillet profile geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.tool.profile_width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.crown_a_mm != null &&
        Math.abs(tool.crown_a_mm - rec.tool.crown_a_mm) > 0.01) ||
      (tool.crown_b_mm != null &&
        Math.abs(tool.crown_b_mm - rec.tool.crown_b_mm) > 0.01) ||
      (tool.fillet_radius_mm != null &&
        Math.abs(tool.fillet_radius_mm - rec.tool.fillet_radius_mm) > 0.01)) {
    fail("thumbnail_tool_mismatch",
      `thumbnail layer ${layer.layer} was classified for a thumbnail bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm crown a${rec.tool.crown_a_mm} b${rec.tool.crown_b_mm} fillet R${rec.tool.fillet_radius_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm crown a${tool.crown_a_mm} b${tool.crown_b_mm} fillet R${tool.fillet_radius_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("thumbnail_record_mismatch",
      `thumbnail layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("thumbnail_centres_mismatch",
      `thumbnail layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which edge flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("thumbnail_centres_mismatch",
      `thumbnail layer ${layer.layer} carries ${loops.length} band loops — exactly one measured thumbnail edge per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  // Exact disc envelope: capsule around the bit centre
  // traverse (offset outward by the bearing radius,
  // extended past both corners), radius dia/2. A
  // rectangle band under-approximates the capsule ends
  // and misses a neighbour part standing past the
  // corner inside the disc sweep (measured bottom
  // sheet: neighbour corner 4.7 mm from the centre
  // traverse, disc radius 12.7).
  const inBand = (px: number, py: number): boolean => {
    const proj = thumbnailBandProjectionMm(rec, px, py);
    const ext = reach + 2;
    const bearing = reach - rec.width_mm;
    const alongC = Math.max(-ext,
      Math.min(rec.span_length_mm + ext, proj.along));
    return Math.hypot(proj.along - alongC,
      proj.offset + bearing) < reach - 1e-9;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("thumbnail_neighbour_collision", `thumbnail layer ${layer.layer}: the thumbnail bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the thumbnail edge on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("thumbnail_clamp_collision", `thumbnail layer ${layer.layer}: the thumbnail bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the thumbnail edge on a router table`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      rec.height_mm >= ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("thumbnail_tab_collision",
      `thumbnail layer ${layer.layer}: profile height ${rec.height_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the contour pass would sever the tabs holding the part; hand-cut the thumbnail edge or remodel shallower`);
  }
  const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ext = reach + 2;
  const sx = rec.start_mm[0] - ux * ext + rec.normal_mm[0] * bearing;
  const sy = rec.start_mm[1] - uy * ext + rec.normal_mm[1] * bearing;
  const ex = rec.end_mm[0] + ux * ext + rec.normal_mm[0] * bearing;
  const ey = rec.end_mm[1] + uy * ext + rec.normal_mm[1] * bearing;
  const zTip = part.top_z - rec.height_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zTip),
    mvFeed(ex, ey, zTip),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "thumbnail",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Thumbnail edge${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, profile width ${rec.width_mm} mm height ${rec.height_mm} mm ellipse crown a ${rec.crown_a_mm} mm b ${rec.crown_b_mm} mm centre offset ${rec.crown_centre_mm[0]} mm height ${rec.crown_centre_mm[1]} mm shoulder ${rec.shoulder_mm} mm fillet R${rec.fillet_radius_mm} mm centre offset ${rec.fillet_centre_mm[0]} mm height ${rec.fillet_centre_mm[1]} mm, ` +
      `crown surface preserved${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) with adjacent perpendicular thumbnail partner span (${m.partner_start_mm[0]},${m.partner_start_mm[1]})-(${m.partner_end_mm[0]},${m.partner_end_mm[1]}) — both contour passes meet at the measured miter`).join("; ") : ``}; thumbnail bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `corner entry + single contour traverse at tip height + retract`,
    ],
  }];
}

/** Modeled astragal edge pass (v428astragaledge):
 * the recorded astragal bit enters outside the span corner at
 * tip height (ledge plane), traverses the edge contour
 * in ONE pass with its axis offset outside the wall
 * outline by the bearing radius (dia/2 - profile
 * width) cutting exactly the modeled bottom-quirk/half-round/top-quirk profile, and
 * retracts past the far corner — before the profile.
 * A bottom astragal builds in the pre-mirror frame against
 * the flipped stock top and the dispatch mirrors the
 * moves through the flip datum. Refuses by name when
 * the record is missing/hostile, the plan tool is not
 * the recorded astragal bit (roundover/bead/cove/ogee/core-box bits never
 * substitute), depths/centres disagree with the
 * record, or a neighbour/clamp/tab stands inside the
 * bit envelope band. */
export function buildAstragal(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "astragal") {
    fail("astragal_tool_mismatch",
      `astragal layer ${layer.layer} needs an astragal tool (got kind ${tool.kind}) — a bead/thumbnail/roundover/cove/ogee/core-box bit is never silently substituted for an astragal bit`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateAstragalEdgeRecord(
    (layer.est as { astragal?: unknown } | undefined)?.astragal);
  if ("error" in checked) {
    fail("astragal_record_missing",
      `astragal layer ${layer.layer} carries no usable est.astragal record (${checked.error}) — refusing to guess the half-round/quirk profile geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.tool.profile_width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.bead_radius_mm != null &&
        Math.abs(tool.bead_radius_mm - rec.tool.bead_radius_mm) > 0.01) ||
      (tool.top_quirk_radius_mm != null &&
        Math.abs(tool.top_quirk_radius_mm - rec.tool.top_quirk_radius_mm) > 0.01) ||
      (tool.bottom_quirk_radius_mm != null &&
        Math.abs(tool.bottom_quirk_radius_mm - rec.tool.bottom_quirk_radius_mm) > 0.01)) {
    fail("astragal_tool_mismatch",
      `astragal layer ${layer.layer} was classified for an astragal bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm half-round R${rec.tool.bead_radius_mm} top quirk R${rec.tool.top_quirk_radius_mm} bottom quirk R${rec.tool.bottom_quirk_radius_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm half-round R${tool.bead_radius_mm} top quirk R${tool.top_quirk_radius_mm} bottom quirk R${tool.bottom_quirk_radius_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("astragal_record_mismatch",
      `astragal layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("astragal_centres_mismatch",
      `astragal layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which edge flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("astragal_centres_mismatch",
      `astragal layer ${layer.layer} carries ${loops.length} band loops — exactly one measured astragal edge per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  // Exact disc envelope: capsule around the bit centre
  // traverse (offset outward by the bearing radius,
  // extended past both corners), radius dia/2. A
  // rectangle band under-approximates the capsule ends
  // and misses a neighbour part standing past the
  // corner inside the disc sweep (measured bottom
  // sheet: neighbour corner 4.7 mm from the centre
  // traverse, disc radius 12.7).
  const inBand = (px: number, py: number): boolean => {
    const proj = astragalBandProjectionMm(rec, px, py);
    const ext = reach + 2;
    const bearing = reach - rec.width_mm;
    const alongC = Math.max(-ext,
      Math.min(rec.span_length_mm + ext, proj.along));
    return Math.hypot(proj.along - alongC,
      proj.offset + bearing) < reach - 1e-9;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("astragal_neighbour_collision", `astragal layer ${layer.layer}: the astragal bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the astragal edge on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("astragal_clamp_collision", `astragal layer ${layer.layer}: the astragal bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the astragal edge on a router table`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      rec.height_mm >= ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("astragal_tab_collision",
      `astragal layer ${layer.layer}: profile height ${rec.height_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the contour pass would sever the tabs holding the part; hand-cut the astragal edge or remodel shallower`);
  }
  const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ext = reach + 2;
  const sx = rec.start_mm[0] - ux * ext + rec.normal_mm[0] * bearing;
  const sy = rec.start_mm[1] - uy * ext + rec.normal_mm[1] * bearing;
  const ex = rec.end_mm[0] + ux * ext + rec.normal_mm[0] * bearing;
  const ey = rec.end_mm[1] + uy * ext + rec.normal_mm[1] * bearing;
  const zTip = part.top_z - rec.height_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zTip),
    mvFeed(ex, ey, zTip),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "astragal",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Astragal edge${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, profile width ${rec.width_mm} mm height ${rec.height_mm} mm half-round R${rec.bead_radius_mm} mm centre offset ${rec.bead_centre_mm[0]} mm height ${rec.bead_centre_mm[1]} mm top quirk R${rec.top_quirk_radius_mm} mm centre offset ${rec.top_quirk_centre_mm[0]} mm height ${rec.top_quirk_centre_mm[1]} mm bottom quirk R${rec.bottom_quirk_radius_mm} mm centre offset ${rec.bottom_quirk_centre_mm[0]} mm height ${rec.bottom_quirk_centre_mm[1]} mm ledge ${rec.ledge_mm} mm, ` +
      `half-round surface preserved${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) with adjacent perpendicular astragal partner span (${m.partner_start_mm[0]},${m.partner_start_mm[1]})-(${m.partner_end_mm[0]},${m.partner_end_mm[1]}) — both contour passes meet at the measured miter`).join("; ") : ``}; astragal bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `corner entry + single contour traverse at tip height + retract`,
    ],
  }];
}

/** Modeled ovolo edge pass (v428ovoloedge):
 * the recorded ovolo bit enters outside the span corner at
 * tip height (ledge plane), traverses the edge contour
 * in ONE pass with its axis offset outside the wall
 * outline by the bearing radius (dia/2 - profile
 * width) cutting exactly the modeled bottom-fillet/crown/top-fillet profile, and
 * retracts past the far corner — before the profile.
 * A bottom ovolo builds in the pre-mirror frame against
 * the flipped stock top and the dispatch mirrors the
 * moves through the flip datum. Refuses by name when
 * the record is missing/hostile, the plan tool is not
 * the recorded ovolo bit (roundover/bead/cove/ogee/core-box bits never
 * substitute), depths/centres disagree with the
 * record, or a neighbour/clamp/tab stands inside the
 * bit envelope band. */
export function buildOvolo(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "ovolo") {
    fail("ovolo_tool_mismatch",
      `ovolo layer ${layer.layer} needs an ovolo tool (got kind ${tool.kind}) — a bead/thumbnail/roundover/cove/ogee/core-box bit is never silently substituted for an ovolo bit`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateOvoloEdgeRecord(
    (layer.est as { ovolo?: unknown } | undefined)?.ovolo);
  if ("error" in checked) {
    fail("ovolo_record_missing",
      `ovolo layer ${layer.layer} carries no usable est.ovolo record (${checked.error}) — refusing to guess the crown/fillet profile geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.tool.profile_width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.crown_radius_mm != null &&
        Math.abs(tool.crown_radius_mm - rec.tool.crown_radius_mm) > 0.01) ||
      (tool.top_fillet_radius_mm != null &&
        Math.abs(tool.top_fillet_radius_mm - rec.tool.top_fillet_radius_mm) > 0.01) ||
      (tool.bottom_fillet_radius_mm != null &&
        Math.abs(tool.bottom_fillet_radius_mm - rec.tool.bottom_fillet_radius_mm) > 0.01)) {
    fail("ovolo_tool_mismatch",
      `ovolo layer ${layer.layer} was classified for an ovolo bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm crown R${rec.tool.crown_radius_mm} top fillet R${rec.tool.top_fillet_radius_mm} bottom fillet R${rec.tool.bottom_fillet_radius_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm crown R${tool.crown_radius_mm} top fillet R${tool.top_fillet_radius_mm} bottom fillet R${tool.bottom_fillet_radius_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("ovolo_record_mismatch",
      `ovolo layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("ovolo_centres_mismatch",
      `ovolo layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which edge flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("ovolo_centres_mismatch",
      `ovolo layer ${layer.layer} carries ${loops.length} band loops — exactly one measured ovolo edge per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  // Exact disc envelope: capsule around the bit centre
  // traverse (offset outward by the bearing radius,
  // extended past both corners), radius dia/2. A
  // rectangle band under-approximates the capsule ends
  // and misses a neighbour part standing past the
  // corner inside the disc sweep (measured bottom
  // sheet: neighbour corner 4.7 mm from the centre
  // traverse, disc radius 12.7).
  const inBand = (px: number, py: number): boolean => {
    const proj = ovoloBandProjectionMm(rec, px, py);
    const ext = reach + 2;
    const bearing = reach - rec.width_mm;
    const alongC = Math.max(-ext,
      Math.min(rec.span_length_mm + ext, proj.along));
    return Math.hypot(proj.along - alongC,
      proj.offset + bearing) < reach - 1e-9;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("ovolo_neighbour_collision", `ovolo layer ${layer.layer}: the ovolo bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the ovolo edge on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("ovolo_clamp_collision", `ovolo layer ${layer.layer}: the ovolo bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the ovolo edge on a router table`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      rec.height_mm >= ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("ovolo_tab_collision",
      `ovolo layer ${layer.layer}: profile height ${rec.height_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the contour pass would sever the tabs holding the part; hand-cut the ovolo edge or remodel shallower`);
  }
  const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ext = reach + 2;
  const sx = rec.start_mm[0] - ux * ext + rec.normal_mm[0] * bearing;
  const sy = rec.start_mm[1] - uy * ext + rec.normal_mm[1] * bearing;
  const ex = rec.end_mm[0] + ux * ext + rec.normal_mm[0] * bearing;
  const ey = rec.end_mm[1] + uy * ext + rec.normal_mm[1] * bearing;
  const zTip = part.top_z - rec.height_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zTip),
    mvFeed(ex, ey, zTip),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "ovolo",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Ovolo edge${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, profile width ${rec.width_mm} mm height ${rec.height_mm} mm crown R${rec.crown_radius_mm} mm centre offset ${rec.crown_centre_mm[0]} mm height ${rec.crown_centre_mm[1]} mm top fillet R${rec.top_fillet_radius_mm} mm centre offset ${rec.top_fillet_centre_mm[0]} mm height ${rec.top_fillet_centre_mm[1]} mm bottom fillet R${rec.bottom_fillet_radius_mm} mm centre offset ${rec.bottom_fillet_centre_mm[0]} mm height ${rec.bottom_fillet_centre_mm[1]} mm ledge ${rec.ledge_mm} mm, ` +
      `crown surface preserved${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) with adjacent perpendicular ovolo partner span (${m.partner_start_mm[0]},${m.partner_start_mm[1]})-(${m.partner_end_mm[0]},${m.partner_end_mm[1]}) — both contour passes meet at the measured miter`).join("; ") : ``}; ovolo bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `corner entry + single contour traverse at tip height + retract`,
    ],
  }];
}

/** Modeled scotia edge pass (v428scotiaedge):
 * the recorded scotia bit enters outside the span corner at
 * tip height (ledge plane), traverses the edge contour
 * in ONE pass with its axis offset outside the wall
 * outline by the bearing radius (dia/2 - profile
 * width) cutting exactly the modeled bottom-fillet/scoop/top-fillet profile, and
 * retracts past the far corner — before the profile.
 * A bottom scotia builds in the pre-mirror frame against
 * the flipped stock top and the dispatch mirrors the
 * moves through the flip datum. Refuses by name when
 * the record is missing/hostile, the plan tool is not
 * the recorded scotia bit (roundover/bead/cove/ogee/core-box bits never
 * substitute), depths/centres disagree with the
 * record, or a neighbour/clamp/tab stands inside the
 * bit envelope band. */
export function buildScotia(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "scotia") {
    fail("scotia_tool_mismatch",
      `scotia layer ${layer.layer} needs a scotia tool (got kind ${tool.kind}) — a bead/thumbnail/roundover/cove/ogee/ovolo/core-box bit is never silently substituted for a scotia bit`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateScotiaEdgeRecord(
    (layer.est as { scotia?: unknown } | undefined)?.scotia);
  if ("error" in checked) {
    fail("scotia_record_missing",
      `scotia layer ${layer.layer} carries no usable est.scotia record (${checked.error}) — refusing to guess the scoop/fillet profile geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.tool.profile_width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.scoop_radius_mm != null &&
        Math.abs(tool.scoop_radius_mm - rec.tool.scoop_radius_mm) > 0.01) ||
      (tool.top_fillet_radius_mm != null &&
        Math.abs(tool.top_fillet_radius_mm - rec.tool.top_fillet_radius_mm) > 0.01) ||
      (tool.bottom_fillet_radius_mm != null &&
        Math.abs(tool.bottom_fillet_radius_mm - rec.tool.bottom_fillet_radius_mm) > 0.01)) {
    fail("scotia_tool_mismatch",
      `scotia layer ${layer.layer} was classified for a scotia bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm scoop R${rec.tool.scoop_radius_mm} top fillet R${rec.tool.top_fillet_radius_mm} bottom fillet R${rec.tool.bottom_fillet_radius_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm scoop R${tool.scoop_radius_mm} top fillet R${tool.top_fillet_radius_mm} bottom fillet R${tool.bottom_fillet_radius_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("scotia_record_mismatch",
      `scotia layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("scotia_centres_mismatch",
      `scotia layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which edge flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("scotia_centres_mismatch",
      `scotia layer ${layer.layer} carries ${loops.length} band loops — exactly one measured scotia edge per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  // Exact disc envelope: capsule around the bit centre
  // traverse (offset outward by the bearing radius,
  // extended past both corners), radius dia/2. A
  // rectangle band under-approximates the capsule ends
  // and misses a neighbour part standing past the
  // corner inside the disc sweep (measured bottom
  // sheet: neighbour corner 4.7 mm from the centre
  // traverse, disc radius 12.7).
  const inBand = (px: number, py: number): boolean => {
    const proj = scotiaBandProjectionMm(rec, px, py);
    const ext = reach + 2;
    const bearing = reach - rec.width_mm;
    const alongC = Math.max(-ext,
      Math.min(rec.span_length_mm + ext, proj.along));
    return Math.hypot(proj.along - alongC,
      proj.offset + bearing) < reach - 1e-9;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("scotia_neighbour_collision", `scotia layer ${layer.layer}: the scotia bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the scotia edge on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("scotia_clamp_collision", `scotia layer ${layer.layer}: the scotia bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the scotia edge on a router table`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      rec.height_mm >= ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("scotia_tab_collision",
      `scotia layer ${layer.layer}: profile height ${rec.height_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the contour pass would sever the tabs holding the part; hand-cut the scotia edge or remodel shallower`);
  }
  const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ext = reach + 2;
  const sx = rec.start_mm[0] - ux * ext + rec.normal_mm[0] * bearing;
  const sy = rec.start_mm[1] - uy * ext + rec.normal_mm[1] * bearing;
  const ex = rec.end_mm[0] + ux * ext + rec.normal_mm[0] * bearing;
  const ey = rec.end_mm[1] + uy * ext + rec.normal_mm[1] * bearing;
  const zTip = part.top_z - rec.height_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zTip),
    mvFeed(ex, ey, zTip),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "scotia",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Scotia edge${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, profile width ${rec.width_mm} mm height ${rec.height_mm} mm scoop R${rec.scoop_radius_mm} mm centre offset ${rec.scoop_centre_mm[0]} mm height ${rec.scoop_centre_mm[1]} mm top fillet R${rec.top_fillet_radius_mm} mm centre offset ${rec.top_fillet_centre_mm[0]} mm height ${rec.top_fillet_centre_mm[1]} mm bottom fillet R${rec.bottom_fillet_radius_mm} mm centre offset ${rec.bottom_fillet_centre_mm[0]} mm height ${rec.bottom_fillet_centre_mm[1]} mm ledge ${rec.ledge_mm} mm, ` +
      `scoop surface preserved${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) with adjacent perpendicular scotia partner span (${m.partner_start_mm[0]},${m.partner_start_mm[1]})-(${m.partner_end_mm[0]},${m.partner_end_mm[1]}) — both contour passes meet at the measured miter`).join("; ") : ``}; scotia bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `corner entry + single contour traverse at tip height + retract`,
    ],
  }];
}

/** Modeled cavetto edge pass (v428cavettoedge):
 * the recorded cavetto bit enters outside the span corner at
 * tip height (ledge plane), traverses the edge contour
 * in ONE pass with its axis offset outside the wall
 * outline by the bearing radius (dia/2 - profile
 * width) cutting exactly the modeled bottom-fillet/arc/top-ledge/band profile, and
 * retracts past the far corner — before the profile.
 * A bottom cavetto builds in the pre-mirror frame against
 * the flipped stock top and the dispatch mirrors the
 * moves through the flip datum. Refuses by name when
 * the record is missing/hostile, the plan tool is not
 * the recorded cavetto bit (roundover/bead/cove/ogee/core-box bits never
 * substitute), depths/centres disagree with the
 * record, or a neighbour/clamp/tab stands inside the
 * bit envelope band. */
export function buildCavetto(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "cavetto") {
    fail("cavetto_tool_mismatch",
      `cavetto layer ${layer.layer} needs a cavetto tool (got kind ${tool.kind}) — a scotia/bead/thumbnail/roundover/cove/ogee/ovolo/core-box bit is never silently substituted for a cavetto bit`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateCavettoEdgeRecord(
    (layer.est as { cavetto?: unknown } | undefined)?.cavetto);
  if ("error" in checked) {
    fail("cavetto_record_missing",
      `cavetto layer ${layer.layer} carries no usable est.cavetto record (${checked.error}) — refusing to guess the arc/fillet/ledge profile geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.tool.profile_width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.arc_radius_mm != null &&
        Math.abs(tool.arc_radius_mm - rec.tool.arc_radius_mm) > 0.01) ||
      (tool.bottom_fillet_radius_mm != null &&
        Math.abs(tool.bottom_fillet_radius_mm - rec.tool.bottom_fillet_radius_mm) > 0.01) ||
      (tool.ledge_mm != null &&
        Math.abs(tool.ledge_mm - rec.tool.ledge_mm) > 0.01) ||
      (tool.top_ledge_mm != null &&
        Math.abs(tool.top_ledge_mm - rec.tool.top_ledge_mm) > 0.01) ||
      (tool.top_band_mm != null &&
        Math.abs(tool.top_band_mm - rec.tool.top_band_mm) > 0.01)) {
    fail("cavetto_tool_mismatch",
      `cavetto layer ${layer.layer} was classified for a cavetto bit dia ${rec.tool.dia_mm} mm profile ${rec.tool.profile_width_mm}x${rec.tool.profile_height_mm} mm arc R${rec.tool.arc_radius_mm} bottom fillet R${rec.tool.bottom_fillet_radius_mm} ledge ${rec.tool.ledge_mm} top ledge ${rec.tool.top_ledge_mm} top band ${rec.tool.top_band_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm arc R${tool.arc_radius_mm} bottom fillet R${tool.bottom_fillet_radius_mm} ledge ${tool.ledge_mm} top ledge ${tool.top_ledge_mm} top band ${tool.top_band_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("cavetto_record_mismatch",
      `cavetto layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("cavetto_centres_mismatch",
      `cavetto layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which edge flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("cavetto_centres_mismatch",
      `cavetto layer ${layer.layer} carries ${loops.length} band loops — exactly one measured cavetto edge per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  // Exact disc envelope: capsule around the bit centre
  // traverse (offset outward by the bearing radius,
  // extended past both corners), radius dia/2. A
  // rectangle band under-approximates the capsule ends
  // and misses a neighbour part standing past the
  // corner inside the disc sweep (measured bottom
  // sheet: neighbour corner 4.7 mm from the centre
  // traverse, disc radius 12.7).
  const inBand = (px: number, py: number): boolean => {
    const proj = cavettoBandProjectionMm(rec, px, py);
    const ext = reach + 2;
    const bearing = reach - rec.width_mm;
    const alongC = Math.max(-ext,
      Math.min(rec.span_length_mm + ext, proj.along));
    return Math.hypot(proj.along - alongC,
      proj.offset + bearing) < reach - 1e-9;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("cavetto_neighbour_collision", `cavetto layer ${layer.layer}: the cavetto bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the cavetto edge on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("cavetto_clamp_collision", `cavetto layer ${layer.layer}: the cavetto bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the cavetto edge on a router table`);
      }
    }
  }
  if (ctx?.tabThicknessMm !== undefined && ctx.partThicknessMm !== undefined &&
      rec.height_mm >= ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9) {
    fail("cavetto_tab_collision",
      `cavetto layer ${layer.layer}: profile height ${rec.height_mm} mm reaches the tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the contour pass would sever the tabs holding the part; hand-cut the cavetto edge or remodel shallower`);
  }
  const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ext = reach + 2;
  const sx = rec.start_mm[0] - ux * ext + rec.normal_mm[0] * bearing;
  const sy = rec.start_mm[1] - uy * ext + rec.normal_mm[1] * bearing;
  const ex = rec.end_mm[0] + ux * ext + rec.normal_mm[0] * bearing;
  const ey = rec.end_mm[1] + uy * ext + rec.normal_mm[1] * bearing;
  const zTip = part.top_z - rec.height_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zTip),
    mvFeed(ex, ey, zTip),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "cavetto",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Cavetto edge${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, profile width ${rec.width_mm} mm height ${rec.height_mm} mm arc R${rec.arc_radius_mm} mm centre offset ${rec.arc_centre_mm[0]} mm height ${rec.arc_centre_mm[1]} mm top ledge ${rec.top_ledge_mm} mm top band ${rec.top_band_mm} mm bottom fillet R${rec.bottom_fillet_radius_mm} mm centre offset ${rec.bottom_fillet_centre_mm[0]} mm height ${rec.bottom_fillet_centre_mm[1]} mm ledge ${rec.ledge_mm} mm, ` +
      `arc surface preserved${rec.miters?.length ? `; miter corner ` + rec.miters.map((m) => `(${m.corner_mm[0]},${m.corner_mm[1]}) seam to (${m.seam_end_mm[0]},${m.seam_end_mm[1]}) with adjacent perpendicular cavetto partner span (${m.partner_start_mm[0]},${m.partner_start_mm[1]})-(${m.partner_end_mm[0]},${m.partner_end_mm[1]}) — both contour passes meet at the measured miter`).join("; ") : ``}; cavetto bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `corner entry + single contour traverse at tip height + retract`,
    ],
  }];
}

/** Modeled tongue-and-groove edge pass
 * (v428tonguegrooveedge): the recorded tonguegroove
 * bit (tongue: two discs at the cheek bands; groove:
 * one disc at the channel band) enters outside the
 * span corner at tip height (tip plane), traverses
 * the edge contour in ONE pass with its axis offset
 * outside the wall outline by the bearing radius
 * (dia/2 - width) cutting exactly the modeled
 * cheeks/channel, and retracts past the far corner
 * — before the profile. A bottom joint builds in
 * the pre-mirror frame against the flipped stock
 * top and the dispatch mirrors the moves through
 * the flip datum. No tab refusal: the disc bands
 * cut only cheek/channel waste, the tongue band /
 * groove lips retain the tab bridge. Refuses by
 * name when the record is missing/hostile, the plan
 * tool is not the recorded tonguegroove bit
 * (scotia/cove/bead/roundover/core-box bits never
 * substitute), depths/centres disagree with the
 * record, or a neighbour/clamp stands inside the
 * bit envelope band. */
export function buildTonguegroove(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "tonguegroove") {
    fail("tonguegroove_tool_mismatch",
      `tonguegroove layer ${layer.layer} needs a tonguegroove tool (got kind ${tool.kind}) — a scotia/cove/bead/astragal/thumbnail/ovolo/ogee/roundover/core-box bit is never silently substituted for a tonguegroove bit set`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateTonguegrooveEdgeRecord(
    (layer.est as { tonguegroove?: unknown } | undefined)?.tonguegroove);
  if ("error" in checked) {
    fail("tonguegroove_record_missing",
      `tonguegroove layer ${layer.layer} carries no usable est.tonguegroove record (${checked.error}) — refusing to guess the tongue/groove joint geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.joint != null && tool.joint !== rec.joint) ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.tongue_thickness_mm != null &&
        Math.abs(tool.tongue_thickness_mm - rec.tool.tongue_thickness_mm) > 0.01) ||
      (tool.groove_width_mm != null &&
        Math.abs(tool.groove_width_mm - rec.tool.groove_width_mm) > 0.01) ||
      (tool.tongue_protrusion_mm != null &&
        Math.abs(tool.tongue_protrusion_mm - rec.tool.tongue_protrusion_mm) > 0.01) ||
      (tool.groove_depth_mm != null &&
        Math.abs(tool.groove_depth_mm - rec.tool.groove_depth_mm) > 0.01) ||
      (tool.centre_offset_mm != null &&
        Math.abs(tool.centre_offset_mm - rec.centre_offset_mm) > 0.01) ||
      (tool.face_cheek_mm != null &&
        Math.abs(tool.face_cheek_mm - rec.face_cheek_mm) > 0.01) ||
      (tool.tip_cheek_mm != null &&
        Math.abs(tool.tip_cheek_mm - rec.tip_cheek_mm) > 0.01)) {
    fail("tonguegroove_tool_mismatch",
      `tonguegroove layer ${layer.layer} was classified for a tonguegroove bit set dia ${rec.tool.dia_mm} mm profile height ${rec.tool.profile_height_mm} mm tongue thickness ${rec.tool.tongue_thickness_mm} groove width ${rec.tool.groove_width_mm} tongue protrusion ${rec.tool.tongue_protrusion_mm} groove depth ${rec.tool.groove_depth_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm joint ${tool.joint} profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm tongue thickness ${tool.tongue_thickness_mm} groove width ${tool.groove_width_mm} tongue protrusion ${tool.tongue_protrusion_mm} groove depth ${tool.groove_depth_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("tonguegroove_record_mismatch",
      `tonguegroove layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("tonguegroove_centres_mismatch",
      `tonguegroove layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which edge flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("tonguegroove_centres_mismatch",
      `tonguegroove layer ${layer.layer} carries ${loops.length} band loops — exactly one measured tongue/groove edge per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  // Exact disc envelope: capsule around the bit centre
  // traverse (offset outward by the bearing radius,
  // extended past both corners), radius dia/2. A
  // rectangle band under-approximates the capsule ends
  // and misses a neighbour part standing past the
  // corner inside the disc sweep (measured bottom
  // sheet: neighbour corner 4.7 mm from the centre
  // traverse, disc radius 12.7).
  const inBand = (px: number, py: number): boolean => {
    const proj = tonguegrooveBandProjectionMm(rec, px, py);
    const ext = reach + 2;
    const bearing = reach - rec.width_mm;
    const alongC = Math.max(-ext,
      Math.min(rec.span_length_mm + ext, proj.along));
    return Math.hypot(proj.along - alongC,
      proj.offset + bearing) < reach - 1e-9;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("tonguegroove_neighbour_collision", `tonguegroove layer ${layer.layer}: the tonguegroove bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the tongue/groove edge on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("tonguegroove_clamp_collision", `tonguegroove layer ${layer.layer}: the tonguegroove bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the tongue/groove edge on a router table`);
      }
    }
  }
  const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ext = reach + 2;
  const sx = rec.start_mm[0] - ux * ext + rec.normal_mm[0] * bearing;
  const sy = rec.start_mm[1] - uy * ext + rec.normal_mm[1] * bearing;
  const ex = rec.end_mm[0] + ux * ext + rec.normal_mm[0] * bearing;
  const ey = rec.end_mm[1] + uy * ext + rec.normal_mm[1] * bearing;
  const zTip = part.top_z - rec.height_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zTip),
    mvFeed(ex, ey, zTip),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "tonguegroove",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Tonguegroove ${rec.joint} edge${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, ${rec.joint === "tongue" ? "protrusion" : "depth"} ${rec.width_mm} mm height ${rec.height_mm} mm ${rec.joint === "tongue" ? "tongue thickness" : "groove width"} ${rec.band_thickness_mm} mm centre offset ${rec.centre_offset_mm} mm face cheek/lip ${rec.face_cheek_mm} mm tip cheek/lip ${rec.tip_cheek_mm} mm, ` +
      (rec.mating
        ? `mating clearance ${rec.mating.clearance_mm} mm depth clearance ${rec.mating.depth_clearance_mm} mm centre mismatch ${rec.mating.centre_mismatch_mm} mm, `
        : "mating clearance unmeasured (no partner edge), ") +
      `${rec.joint} surface preserved${rec.corners?.length ? `; corner joint ` + rec.corners.map((c) => `(${c.corner_mm[0]},${c.corner_mm[1]}) seam to (${c.seam_end_mm[0]},${c.seam_end_mm[1]}) with adjacent perpendicular ${c.partner_joint} partner span (${c.partner_start_mm[0]},${c.partner_start_mm[1]})-(${c.partner_end_mm[0]},${c.partner_end_mm[1]}) — both contour passes meet at the corner, corner square preserved`).join("; ") : ``}; tonguegroove bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `corner entry + single contour traverse at tip height + retract`,
    ],
  }];
}

/** Modeled finger/box edge pass
 * (v428fingerjointedge): the recorded fingerjoint
 * bit (tongue: two discs at the cheek bands; groove:
 * one disc at the channel band) enters outside the
 * span corner at tip height (tip plane), traverses
 * the edge contour in ONE pass with its axis offset
 * outside the wall outline by the bearing radius
 * (dia/2 - width) cutting exactly the modeled
 * void bands/channel bands, and retracts past the far corner
 * — before the profile. A bottom joint builds in
 * the pre-mirror frame against the flipped stock
 * top and the dispatch mirrors the moves through
 * the flip datum. No tab refusal: the disc bands
 * cut only void/channel waste, the pins /
 * socket lands retain the tab bridge. Refuses by
 * name when the record is missing/hostile, the plan
 * tool is not the recorded fingerjoint bit
 * (tonguegroove/scotia/cove/bead/roundover/core-box bits never
 * substitute), depths/centres disagree with the
 * record, or a neighbour/clamp stands inside the
 * bit envelope band. */
export function buildFingerjoint(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "fingerjoint") {
    fail("fingerjoint_tool_mismatch",
      `fingerjoint layer ${layer.layer} needs a fingerjoint tool (got kind ${tool.kind}) — a tonguegroove/scotia/cove/bead/astragal/thumbnail/ovolo/ogee/roundover/core-box bit is never silently substituted for a fingerjoint bit set`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateFingerjointEdgeRecord(
    (layer.est as { fingerjoint?: unknown } | undefined)?.fingerjoint);
  if ("error" in checked) {
    fail("fingerjoint_record_missing",
      `fingerjoint layer ${layer.layer} carries no usable est.fingerjoint record (${checked.error}) — refusing to guess the pins/sockets joint geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.joint != null && tool.joint !== rec.joint) ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.pin_thickness_mm != null &&
        Math.abs(tool.pin_thickness_mm - rec.tool.pin_thickness_mm) > 0.01) ||
      (tool.socket_width_mm != null &&
        Math.abs(tool.socket_width_mm - rec.tool.socket_width_mm) > 0.01) ||
      (tool.pin_protrusion_mm != null &&
        Math.abs(tool.pin_protrusion_mm - rec.tool.pin_protrusion_mm) > 0.01) ||
      (tool.socket_depth_mm != null &&
        Math.abs(tool.socket_depth_mm - rec.tool.socket_depth_mm) > 0.01) ||
      (tool.pin_count != null && tool.pin_count !== rec.tool.pin_count) ||
      (tool.pitch_mm != null &&
        Math.abs(tool.pitch_mm - rec.tool.pitch_mm) > 0.01) ||
      (tool.centre_offset_mm != null &&
        Math.abs(tool.centre_offset_mm - rec.centre_offset_mm) > 0.01) ||
      (tool.face_cheek_mm != null &&
        Math.abs(tool.face_cheek_mm - rec.face_cheek_mm) > 0.01) ||
      (tool.tip_cheek_mm != null &&
        Math.abs(tool.tip_cheek_mm - rec.tip_cheek_mm) > 0.01)) {
    fail("fingerjoint_tool_mismatch",
      `fingerjoint layer ${layer.layer} was classified for a fingerjoint bit set dia ${rec.tool.dia_mm} mm profile height ${rec.tool.profile_height_mm} mm pin thickness ${rec.tool.pin_thickness_mm} socket width ${rec.tool.socket_width_mm} pin protrusion ${rec.tool.pin_protrusion_mm} socket depth ${rec.tool.socket_depth_mm} count ${rec.tool.pin_count} pitch ${rec.tool.pitch_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm joint ${tool.joint} profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm pin thickness ${tool.pin_thickness_mm} socket width ${tool.socket_width_mm} pin protrusion ${tool.pin_protrusion_mm} socket depth ${tool.socket_depth_mm} count ${tool.pin_count} pitch ${tool.pitch_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("fingerjoint_record_mismatch",
      `fingerjoint layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("fingerjoint_centres_mismatch",
      `fingerjoint layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which edge flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("fingerjoint_centres_mismatch",
      `fingerjoint layer ${layer.layer} carries ${loops.length} band loops — exactly one measured pins/sockets edge per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  // Exact disc envelope: capsule around the bit centre
  // traverse (offset outward by the bearing radius,
  // extended past both corners), radius dia/2. A
  // rectangle band under-approximates the capsule ends
  // and misses a neighbour part standing past the
  // corner inside the disc sweep (measured bottom
  // sheet: neighbour corner 4.7 mm from the centre
  // traverse, disc radius 12.7).
  const inBand = (px: number, py: number): boolean => {
    const proj = fingerjointBandProjectionMm(rec, px, py);
    const ext = reach + 2;
    const bearing = reach - rec.width_mm;
    const alongC = Math.max(-ext,
      Math.min(rec.span_length_mm + ext, proj.along));
    return Math.hypot(proj.along - alongC,
      proj.offset + bearing) < reach - 1e-9;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("fingerjoint_neighbour_collision", `fingerjoint layer ${layer.layer}: the fingerjoint bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the pins/sockets edge on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("fingerjoint_clamp_collision", `fingerjoint layer ${layer.layer}: the fingerjoint bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the pins/sockets edge on a router table`);
      }
    }
  }
  const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ext = reach + 2;
  const sx = rec.start_mm[0] - ux * ext + rec.normal_mm[0] * bearing;
  const sy = rec.start_mm[1] - uy * ext + rec.normal_mm[1] * bearing;
  const ex = rec.end_mm[0] + ux * ext + rec.normal_mm[0] * bearing;
  const ey = rec.end_mm[1] + uy * ext + rec.normal_mm[1] * bearing;
  const zTip = part.top_z - rec.height_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zTip),
    mvFeed(ex, ey, zTip),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "fingerjoint",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Fingerjoint ${rec.joint} edge${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, ${rec.joint === "pins" ? "protrusion" : "depth"} ${rec.width_mm} mm height ${rec.height_mm} mm ${rec.joint === "pins" ? "pin thickness" : "socket width"} ${rec.band_width_mm} mm count ${rec.count} pitch ${rec.pitch_mm} mm centre offset ${rec.centre_offset_mm} mm face cheek/lip ${rec.face_cheek_mm} mm tip cheek/lip ${rec.tip_cheek_mm} mm, ` +
      (rec.mating
        ? `mating clearance ${rec.mating.clearance_mm} mm depth clearance ${rec.mating.depth_clearance_mm} mm centre mismatch ${rec.mating.centre_mismatch_mm} mm, `
        : "mating clearance unmeasured (no partner edge), ") +
      `${rec.joint} surface preserved${rec.corners?.length ? `; corner joint ` + rec.corners.map((c) => `(${c.corner_mm[0]},${c.corner_mm[1]}) seam to (${c.seam_end_mm[0]},${c.seam_end_mm[1]}) with adjacent perpendicular ${c.partner_joint} partner span (${c.partner_start_mm[0]},${c.partner_start_mm[1]})-(${c.partner_end_mm[0]},${c.partner_end_mm[1]}) — both contour passes meet at the corner, corner square preserved`).join("; ") : ``}; fingerjoint bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `corner entry + single contour traverse at tip height + retract`,
    ],
  }];
}

/** Modeled half-lap edge pass (v428halflapedge):
 * the recorded halflap bit (cutter disc over the
 * lap-depth waste band, bearing over the lap
 * material) enters outside the span corner at tip
 * height (tip plane), traverses the edge contour
 * in ONE pass with its axis offset outside the
 * wall outline by the bearing radius (dia/2 -
 * lap length) cutting exactly the modeled lap
 * waste, and retracts past the far corner — before
 * the profile. An upper (bottom) lap builds in the
 * pre-mirror frame against the flipped stock top
 * and the dispatch mirrors the moves through the
 * flip datum. No tab refusal: the disc cuts only
 * lap-depth waste, the lap material retains the
 * tab bridge. Refuses by name when the record is
 * missing/hostile, the plan tool is not the
 * recorded halflap bit (tonguegroove/fingerjoint/
 * scotia/cove/bead/roundover/core-box bits never
 * substitute), depths/centres disagree with the
 * record, or a neighbour/clamp stands inside the
 * bit envelope band. */
export function buildHalflap(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "halflap") {
    fail("halflap_tool_mismatch",
      `halflap layer ${layer.layer} needs a halflap tool (got kind ${tool.kind}) — a tonguegroove/fingerjoint/scotia/cove/bead/astragal/thumbnail/ovolo/ogee/roundover/core-box bit is never silently substituted for a halflap bit set`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateHalflapEdgeRecord(
    (layer.est as { halflap?: unknown } | undefined)?.halflap);
  if ("error" in checked) {
    fail("halflap_record_missing",
      `halflap layer ${layer.layer} carries no usable est.halflap record (${checked.error}) — refusing to guess the half-lap joint geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.joint != null && tool.joint !== rec.joint) ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.lower_thickness_mm != null &&
        Math.abs(tool.lower_thickness_mm - rec.tool.lower_thickness_mm) > 0.01) ||
      (tool.upper_thickness_mm != null &&
        Math.abs(tool.upper_thickness_mm - rec.tool.upper_thickness_mm) > 0.01) ||
      (tool.lower_length_mm != null &&
        Math.abs(tool.lower_length_mm - rec.tool.lower_length_mm) > 0.01) ||
      (tool.upper_length_mm != null &&
        Math.abs(tool.upper_length_mm - rec.tool.upper_length_mm) > 0.01)) {
    fail("halflap_tool_mismatch",
      `halflap layer ${layer.layer} was classified for a halflap bit set dia ${rec.tool.dia_mm} mm profile height ${rec.tool.profile_height_mm} mm lower thickness ${rec.tool.lower_thickness_mm} upper thickness ${rec.tool.upper_thickness_mm} lower length ${rec.tool.lower_length_mm} upper length ${rec.tool.upper_length_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm joint ${tool.joint} profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm lower thickness ${tool.lower_thickness_mm} upper thickness ${tool.upper_thickness_mm} lower length ${tool.lower_length_mm} upper length ${tool.upper_length_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("halflap_record_mismatch",
      `halflap layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("halflap_centres_mismatch",
      `halflap layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which edge flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("halflap_centres_mismatch",
      `halflap layer ${layer.layer} carries ${loops.length} band loops — exactly one measured half-lap edge per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  const inBand = (px: number, py: number): boolean => {
    const proj = halflapBandProjectionMm(rec, px, py);
    const ext = reach + 2;
    const bearing = reach - rec.width_mm;
    const alongC = Math.max(-ext,
      Math.min(rec.span_length_mm + ext, proj.along));
    return Math.hypot(proj.along - alongC,
      proj.offset + bearing) < reach - 1e-9;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("halflap_neighbour_collision", `halflap layer ${layer.layer}: the halflap bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the half-lap edge on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("halflap_clamp_collision", `halflap layer ${layer.layer}: the halflap bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the half-lap edge on a router table`);
      }
    }
  }
  const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ext = reach + 2;
  const sx = rec.start_mm[0] - ux * ext + rec.normal_mm[0] * bearing;
  const sy = rec.start_mm[1] - uy * ext + rec.normal_mm[1] * bearing;
  const ex = rec.end_mm[0] + ux * ext + rec.normal_mm[0] * bearing;
  const ey = rec.end_mm[1] + uy * ext + rec.normal_mm[1] * bearing;
  const zTip = part.top_z - rec.height_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zTip),
    mvFeed(ex, ey, zTip),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "halflap",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Halflap ${rec.joint} lap edge${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, lap length ${rec.width_mm} mm height ${rec.height_mm} mm lap thickness ${rec.lap_thickness_mm} mm lap depth ${rec.lap_depth_mm} mm shoulder offset ${rec.shoulder_offset_mm} mm, ` +
      (rec.mating
        ? `mating clearance ${rec.mating.clearance_mm} mm length clearance ${rec.mating.length_clearance_mm} mm, `
        : "mating clearance unmeasured (no partner lap), ") +
      `${rec.joint} lap/shoulder surfaces preserved${rec.corners?.length ? `; corner joint ` + rec.corners.map((c) => `(${c.corner_mm[0]},${c.corner_mm[1]}) seam to (${c.seam_end_mm[0]},${c.seam_end_mm[1]}) with adjacent perpendicular ${c.partner_joint} partner span (${c.partner_start_mm[0]},${c.partner_start_mm[1]})-(${c.partner_end_mm[0]},${c.partner_end_mm[1]}) — both contour passes meet at the corner, corner square preserved`).join("; ") : ``}; halflap bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `corner entry + single contour traverse at tip height + retract`,
    ],
  }];
}

/** Modeled rabbet edge pass (v428rabbetedge):
 * the recorded rabbet bit (cutter disc over the
 * depth waste band, bearing over the remaining
 * material) enters outside the span corner at tip
 * height (tip plane), traverses the edge contour
 * in ONE pass with its axis offset outside the
 * wall outline by the bearing radius (dia/2 -
 * rabbet width) cutting exactly the modeled rabbet
 * waste, and retracts past the far corner — before
 * the profile. An bottom rabbet builds in the
 * pre-mirror frame against the flipped stock top
 * and the dispatch mirrors the moves through the
 * flip datum. No tab refusal: the disc cuts only
 * depth waste, the remaining material retains the
 * tab bridge. Refuses by name when the record is
 * missing/hostile, the plan tool is not the
 * recorded rabbet bit (halflap/tonguegroove/fingerjoint/
 * scotia/cove/bead/roundover/core-box bits never
 * substitute), depths/centres disagree with the
 * record, or a neighbour/clamp stands inside the
 * bit envelope band. */
export function buildRabbet(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "rabbet") {
    fail("rabbet_tool_mismatch",
      `rabbet layer ${layer.layer} needs a rabbet tool (got kind ${tool.kind}) — a halflap/halflap/tonguegroove/fingerjoint/scotia/cove/bead/astragal/thumbnail/ovolo/ogee/roundover/core-box bit is never silently substituted for a rabbet bit set`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateRabbetEdgeRecord(
    (layer.est as { rabbet?: unknown } | undefined)?.rabbet);
  if ("error" in checked) {
    fail("rabbet_record_missing",
      `rabbet layer ${layer.layer} carries no usable est.rabbet record (${checked.error}) — refusing to guess the rabbet joint geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.joint != null && tool.joint !== rec.joint) ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.top_remaining_mm != null &&
        Math.abs(tool.top_remaining_mm - rec.tool.top_remaining_mm) > 0.01) ||
      (tool.bottom_remaining_mm != null &&
        Math.abs(tool.bottom_remaining_mm - rec.tool.bottom_remaining_mm) > 0.01) ||
      (tool.top_width_mm != null &&
        Math.abs(tool.top_width_mm - rec.tool.top_width_mm) > 0.01) ||
      (tool.bottom_width_mm != null &&
        Math.abs(tool.bottom_width_mm - rec.tool.bottom_width_mm) > 0.01)) {
    fail("rabbet_tool_mismatch",
      `rabbet layer ${layer.layer} was classified for a rabbet bit set dia ${rec.tool.dia_mm} mm profile height ${rec.tool.profile_height_mm} mm top remaining ${rec.tool.top_remaining_mm} bottom remaining ${rec.tool.bottom_remaining_mm} top width ${rec.tool.top_width_mm} bottom width ${rec.tool.bottom_width_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm joint ${tool.joint} profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm top remaining ${tool.top_remaining_mm} bottom remaining ${tool.bottom_remaining_mm} top width ${tool.top_width_mm} bottom width ${tool.bottom_width_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("rabbet_record_mismatch",
      `rabbet layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("rabbet_centres_mismatch",
      `rabbet layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which edge flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("rabbet_centres_mismatch",
      `rabbet layer ${layer.layer} carries ${loops.length} band loops — exactly one measured rabbet edge per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  const inBand = (px: number, py: number): boolean => {
    const proj = rabbetBandProjectionMm(rec, px, py);
    const ext = reach + 2;
    const bearing = reach - rec.width_mm;
    const alongC = Math.max(-ext,
      Math.min(rec.span_length_mm + ext, proj.along));
    return Math.hypot(proj.along - alongC,
      proj.offset + bearing) < reach - 1e-9;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("rabbet_neighbour_collision", `rabbet layer ${layer.layer}: the rabbet bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and neighbour part ${ko.name} stands inside that band — move the parts apart or hand-cut the rabbet edge on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("rabbet_clamp_collision", `rabbet layer ${layer.layer}: the rabbet bit envelope band reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and ${reach.toFixed(2)} mm outside it and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or hand-cut the rabbet edge on a router table`);
      }
    }
  }
  const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ext = reach + 2;
  const sx = rec.start_mm[0] - ux * ext + rec.normal_mm[0] * bearing;
  const sy = rec.start_mm[1] - uy * ext + rec.normal_mm[1] * bearing;
  const ex = rec.end_mm[0] + ux * ext + rec.normal_mm[0] * bearing;
  const ey = rec.end_mm[1] + uy * ext + rec.normal_mm[1] * bearing;
  const zTip = part.top_z - rec.height_mm;
  const moves: Move[] = [
    mvRapid(sx, sy, clearanceZ),
    mvFeed(sx, sy, zTip),
    mvFeed(ex, ey, zTip),
    mvRapid(ex, ey, clearanceZ),
  ];
  return [{
    operation: "rabbet",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Rabbet ${rec.joint} rabbet edge${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, rabbet width ${rec.width_mm} mm height ${rec.height_mm} mm remaining thickness ${rec.remaining_thickness_mm} mm rabbet depth ${rec.depth_mm} mm shoulder offset ${rec.shoulder_offset_mm} mm, ` +
      (rec.mating
        ? `mating clearance ${rec.mating.clearance_mm} mm width clearance ${rec.mating.width_clearance_mm} mm, `
        : "mating clearance unmeasured (no partner rabbet), ") +
      `${rec.joint} step-floor/shoulder surfaces preserved${rec.corners?.length ? `; corner joint ` + rec.corners.map((c) => `(${c.corner_mm[0]},${c.corner_mm[1]}) seam to (${c.seam_end_mm[0]},${c.seam_end_mm[1]}) with adjacent perpendicular ${c.partner_joint} partner span (${c.partner_start_mm[0]},${c.partner_start_mm[1]})-(${c.partner_end_mm[0]},${c.partner_end_mm[1]}) — both contour passes meet at the corner, corner square preserved`).join("; ") : ``}; rabbeting bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `corner entry + single contour traverse at tip height + retract`,
    ],
  }];
}

/** Modeled bridle (open mortise-tenon) segment
 * pass (v428bridleedge): the recorded bridle bit
 * (paired cheek discs / channel disc, dia/2 =
 * measured inner corner radius) enters outside
 * the mouth at tip height (tip plane) and runs
 * contour loops inset by the cutter radius from
 * the segment side walls and shoulder/bottom,
 * exiting the mouth — the disc union is exactly
 * the modeled segment volume with filleted inner
 * corners, before the profile. A disc-band
 * contour traverse along the wall cannot form
 * the mortise side walls (capsule lobes gouge
 * the cheeks beside the slot), so loops are the
 * form. A bottom joint builds in the pre-mirror
 * frame against the flipped stock top and the
 * dispatch mirrors the moves through the flip
 * datum. No tab refusal: the discs cut only
 * cheek/channel bands, the tenon/lips retain the
 * tab bridge. Refuses by name when the record is
 * missing/hostile, the plan tool is not the
 * recorded bridle bit (tonguegroove/fingerjoint/
 * halflap/scotia/cove/bead/roundover/core-box
 * bits never substitute), depths/centres disagree
 * with the record, or a neighbour/clamp stands
 * inside the segment rectangle. */
export function buildBridle(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  if (tool.kind !== "bridle") {
    fail("bridle_tool_mismatch",
      `bridle layer ${layer.layer} needs a bridle tool (got kind ${tool.kind}) — a tonguegroove/fingerjoint/halflap/scotia/cove/bead/astragal/thumbnail/ovolo/ogee/roundover/core-box bit is never silently substituted for a bridle bit set`);
  }
  assertToolMagnitude(tool, true);
  const checked = validateBridleEdgeRecord(
    (layer.est as { bridle?: unknown } | undefined)?.bridle);
  if ("error" in checked) {
    fail("bridle_record_missing",
      `bridle layer ${layer.layer} carries no usable est.bridle record (${checked.error}) — refusing to guess the bridle joint geometry; re-plan from the STEP`);
  }
  const rec = checked.record;
  if (Math.abs(tool.dia_mm - rec.tool.dia_mm) > 0.01 ||
      (tool.joint != null && tool.joint !== rec.joint) ||
      (tool.profile_width_mm != null &&
        Math.abs(tool.profile_width_mm - rec.width_mm) > 0.01) ||
      (tool.profile_height_mm != null &&
        Math.abs(tool.profile_height_mm - rec.tool.profile_height_mm) > 0.01) ||
      (tool.tenon_thickness_mm != null &&
        Math.abs(tool.tenon_thickness_mm - rec.tool.tenon_thickness_mm) > 0.01) ||
      (tool.mortise_width_mm != null &&
        Math.abs(tool.mortise_width_mm - rec.tool.mortise_width_mm) > 0.01) ||
      (tool.tenon_length_mm != null &&
        Math.abs(tool.tenon_length_mm - rec.tool.tenon_length_mm) > 0.01) ||
      (tool.mortise_depth_mm != null &&
        Math.abs(tool.mortise_depth_mm - rec.tool.mortise_depth_mm) > 0.01) ||
      (tool.tenon_segment_mm != null &&
        Math.abs(tool.tenon_segment_mm - rec.tool.tenon_segment_mm) > 0.01) ||
      (tool.mortise_segment_mm != null &&
        Math.abs(tool.mortise_segment_mm - rec.tool.mortise_segment_mm) > 0.01) ||
      (tool.corner_radius_mm != null &&
        Math.abs(tool.corner_radius_mm - rec.tool.corner_radius_mm) > 0.01)) {
    fail("bridle_tool_mismatch",
      `bridle layer ${layer.layer} was classified for a bridle bit set dia ${rec.tool.dia_mm} mm profile height ${rec.tool.profile_height_mm} mm tenon thickness ${rec.tool.tenon_thickness_mm} mortise width ${rec.tool.mortise_width_mm} tenon length ${rec.tool.tenon_length_mm} mortise depth ${rec.tool.mortise_depth_mm} tenon segment ${rec.tool.tenon_segment_mm} mortise segment ${rec.tool.mortise_segment_mm} corner radius ${rec.tool.corner_radius_mm}, plan tool ${tool.id} is dia ${tool.dia_mm} mm joint ${tool.joint} profile ${tool.profile_width_mm}x${tool.profile_height_mm} mm tenon thickness ${tool.tenon_thickness_mm} mortise width ${tool.mortise_width_mm} tenon length ${tool.tenon_length_mm} mortise depth ${tool.mortise_depth_mm} corner radius ${tool.corner_radius_mm}`);
  }
  if (Math.abs(layer.start_depth) > 0.01 ||
      Math.abs(layer.cut_depth - rec.height_mm) > 0.01) {
    fail("bridle_record_mismatch",
      `bridle layer ${layer.layer}: start/cut depth ${layer.start_depth}/${layer.cut_depth} mm do not match the record profile height ${rec.height_mm} mm from the face — refusing to fly a guessed height; re-plan from the STEP`);
  }
  const mid: [number, number] = [
    (rec.start_mm[0] + rec.end_mm[0]) / 2,
    (rec.start_mm[1] + rec.end_mm[1]) / 2,
  ];
  const centres = layer.centres ?? [];
  if (centres.length !== 1 ||
      Math.abs(centres[0]![0] - mid[0]) > 0.05 ||
      Math.abs(centres[0]![1] - mid[1]) > 0.05) {
    fail("bridle_centres_mismatch",
      `bridle layer ${layer.layer} centres ${JSON.stringify(centres)} do not match the record span midpoint (${mid[0]},${mid[1]}) — refusing to guess which segment flies; re-plan from the STEP`);
  }
  if (loops.length !== 1) {
    fail("bridle_centres_mismatch",
      `bridle layer ${layer.layer} carries ${loops.length} band loops — exactly one measured bridle segment per layer; re-plan from the STEP`);
  }
  const reach = rec.tool.dia_mm / 2;
  const inBand = (px: number, py: number): boolean => {
    const proj = bridleBandProjectionMm(rec, px, py);
    return proj.along >= 0 && proj.along <= rec.span_length_mm &&
      proj.offset >= -reach && proj.offset <= rec.width_mm;
  };
  if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => inBand(pt.x, pt.y))) {
        fail("bridle_neighbour_collision", `bridle layer ${layer.layer}: the bridle segment rectangle reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and neighbour part ${ko.name} stands inside that rectangle — move the parts apart or hand-cut the bridle joint on a router table`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let i = 0; i <= 20 && !hit; i++) {
        for (let j = 0; j <= 20 && !hit; j++) {
          const px = c.x - c.w / 2 + (c.w * i) / 20;
          const py = c.y - c.d / 2 + (c.d * j) / 20;
          if (inBand(px, py)) hit = true;
        }
      }
      if (hit) {
        fail("bridle_clamp_collision", `bridle layer ${layer.layer}: the bridle segment rectangle reaches ${rec.width_mm.toFixed(2)} mm inside the wall outline and clamp ${c.id} at (${c.x},${c.y}) stands inside that rectangle — move the clamp in guides or hand-cut the bridle joint on a router table`);
      }
    }
  }
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - rec.start_mm[0]) / len;
  const uy = (rec.end_mm[1] - rec.start_mm[1]) / len;
  const ptAt = (along: number, offset: number): [number, number] => [
    rec.start_mm[0] + ux * along - rec.normal_mm[0] * offset,
    rec.start_mm[1] + uy * along - rec.normal_mm[1] * offset,
  ];
  // Axis rectangle inset by the cutter radius from
  // side walls + shoulder/bottom, exiting the
  // mouth; contour loops step inward by 0.9R so
  // the disc union covers the segment exactly.
  const a0 = reach, a1 = rec.span_length_mm - reach;
  const o0 = -(reach + 2), o1 = rec.width_mm - reach;
  const zTip = part.top_z - rec.height_mm;
  const [entryX, entryY] = ptAt(a0, o0);
  const moves: Move[] = [
    mvRapid(entryX, entryY, clearanceZ),
    mvFeed(entryX, entryY, zTip),
  ];
  const step = reach * 0.9;
  for (let inset = 0; ; inset += step) {
    const la0 = a0 + inset, la1 = a1 - inset;
    const lo0 = o0 + inset, lo1 = o1 - inset;
    if (la1 < la0 - 1e-9 || lo1 < lo0 - 1e-9) break;
    const ca0 = Math.min(la0, la1), ca1 = Math.max(la0, la1);
    const co0 = Math.min(lo0, lo1), co1 = Math.max(lo0, lo1);
    for (const [along, offset] of [
      [ca0, co0], [ca1, co0], [ca1, co1], [ca0, co1], [ca0, co0],
    ] as const) {
      const [px, py] = ptAt(along, offset);
      moves.push(mvFeed(px, py, zTip));
    }
    if (ca1 - ca0 <= step && co1 - co0 <= step) break;
  }
  moves.push(mvFeed(entryX, entryY, zTip));
  moves.push(mvRapid(entryX, entryY, clearanceZ));
  return [{
    operation: "bridle",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(part.top_z),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `Bridle ${rec.joint} segment${rec.edge === "bottom" ? " (bottom face, side-B flip setup, span mirrored through the flip datum, before the side-B profile)" : " (before the profile)"}: ` +
      `span (${rec.start_mm[0]},${rec.start_mm[1]})-(${rec.end_mm[0]},${rec.end_mm[1]}) terminations ${rec.termination[0]}/${rec.termination[1]}, segment width ${rec.span_length_mm} mm ${rec.joint === "tenon" ? "length" : "depth"} ${rec.width_mm} mm height ${rec.height_mm} mm ${rec.joint === "tenon" ? "thickness" : "channel width"} ${rec.band_thickness_mm} mm cheek/lip face ${rec.face_cheek_mm} mm tip ${rec.tip_cheek_mm} mm corner radius ${rec.corner_radius_mm} mm, ` +
      (rec.mating
        ? `mating clearance ${rec.mating.clearance_mm} mm depth clearance ${rec.mating.depth_clearance_mm} mm segment clearance ${rec.mating.span_clearance_mm} mm centre mismatch ${rec.mating.centre_mismatch_mm} mm, `
        : "mating clearance unmeasured (no partner edge), ") +
      `${rec.joint} cheek/lip/shoulder surfaces preserved${rec.corners?.length ? `; corner joint ` + rec.corners.map((c) => `(${c.corner_mm[0]},${c.corner_mm[1]}) seam to (${c.seam_end_mm[0]},${c.seam_end_mm[1]}) with adjacent perpendicular ${c.partner_joint} partner span (${c.partner_start_mm[0]},${c.partner_start_mm[1]})-(${c.partner_end_mm[0]},${c.partner_end_mm[1]}) — both contour loops meet at the corner seam, corner square preserved`).join("; ") : ``}; bridle bit dia ${rec.tool.dia_mm} mm from ${rec.tool_source}; ` +
      `mouth entry + contour loops inset by cutter radius at tip height + retract`,
    ],
  }];
}

/** Modeled engraving groove pass (v428engraving top,
 * v428bottomengraving bottom): the recorded tool
 * flown along each measured stroke centreline at the
 * measured groove depth, before profile. A bottom
 * groove builds in the side-A frame against the
 * flipped stock top and the dispatch mirrors the
 * moves through the flip datum (arc handedness flips
 * with the mirror). Free stroke ends are inset by the
 * groove half-width so the tool disc at the plunge is
 * tangent to the modeled end wall, never overcutting
 * past it (the small end-corner residual is declared
 * in sim); an end joining another stroke is flown to
 * the join. A U-flat groove wider than its endmill
 * flies offset passes covering the width. Refuses by
 * name when the record is missing/hostile/off-
 * centreline, the plan tool is not the recorded tool,
 * or the groove disc hits a neighbour part, a clamp,
 * or the tab band. */
export function buildEngraving(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  const checked = validateEngravingRecord(layer.est?.engraving, loops);
  if ("error" in checked) {
    fail(
      "engraving_record_missing",
      `Engraving layer ${layer.layer}: ${checked.error} — refusing to fly a guessed groove; re-plan from the STEP`,
    );
  }
  const rec = checked.record;
  assertToolMagnitude(tool, rec.tool_kind === "v-bit");
  if (
    tool.kind !== rec.tool_kind ||
    Math.abs(tool.dia_mm - rec.tool_dia_mm) > 0.01 ||
    (rec.tool_kind === "v-bit" &&
      (typeof tool.angle_deg !== "number" ||
        Math.abs(tool.angle_deg - (rec.tool_angle_deg ?? NaN)) > 0.01))
  ) {
    fail(
      "engraving_tool_mismatch",
      `Engraving layer ${layer.layer} was classified for the recorded ${rec.tool_kind}` +
      `${rec.tool_angle_deg !== undefined ? ` ${rec.tool_angle_deg} deg` : ""} dia ${rec.tool_dia_mm} mm ` +
      `(${rec.tool_source}), plan tool ${tool.id} is ${tool.kind} dia ${tool.dia_mm} mm` +
      `${typeof tool.angle_deg === "number" ? ` angle ${tool.angle_deg} deg` : ""} — refusing to engrave with a substituted tool`,
    );
  }
  const halfW = rec.width_mm / 2;
  // Collision refusals: the groove disc (half-width
  // around each centreline) vs neighbour outlines and
  // clamp footprints; the tab band when the groove
  // depth reaches it.
  const strokeSegs: [Pt, Pt][] = [];
  for (const stroke of rec.strokes) {
    // Arc strokes sample at sagitta <= 0.01 mm for the
    // collision band (the flown move is a true arc).
    const pts = engravingStrokeSamplePoints(stroke);
    for (let i = 0; i + 1 < pts.length; i++) {
      strokeSegs.push([
        { x: pts[i]![0], y: pts[i]![1] },
        { x: pts[i + 1]![0], y: pts[i + 1]![1] },
      ]);
    }
  }
  for (const ko of ctx?.keepOuts ?? []) {
    const hit = ko.pts.some((pt) =>
      strokeSegs.some(([a, b]) => distToSeg(pt, a, b) < halfW - 1e-9));
    if (hit) {
      fail(
        "engraving_neighbour_collision",
        `Engraving layer ${layer.layer}: the groove reaches ${halfW.toFixed(2)} mm from its centreline(s) and neighbour part ${ko.name} stands inside that band — move the parts apart or engrave by hand`,
      );
    }
  }
  for (const c of ctx?.clamps ?? []) {
    const rect = {
      x0: c.x - c.w / 2, y0: c.y - c.d / 2,
      x1: c.x + c.w / 2, y1: c.y + c.d / 2,
    };
    const hit = strokeSegs.some(([a, b]) => segRectDist(a, b, rect) < halfW - 1e-9);
    if (hit) {
      fail(
        "engraving_clamp_collision",
        `Engraving layer ${layer.layer}: the groove reaches ${halfW.toFixed(2)} mm from its centreline(s) and clamp ${c.id} at (${c.x},${c.y}) stands inside that band — move the clamp in guides or engrave by hand`,
      );
    }
  }
  if (
    ctx?.tabThicknessMm !== undefined &&
    ctx?.partThicknessMm !== undefined &&
    (rec.face === "bottom"
      // Bottom groove occupies [0, depth] from the
      // bottom face where the tab band sits; synthesis
      // strips the edge-reaching case precisely, this
      // is the stored-job backstop.
      ? rec.depth_mm >= ctx.tabThicknessMm - 1e-9
      : rec.depth_mm >= ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9)
  ) {
    fail(
      "engraving_tab_collision",
      `Engraving layer ${layer.layer}: groove depth ${rec.depth_mm} mm reaches the profile tab band (part ${ctx.partThicknessMm} mm, tabs ${ctx.tabThicknessMm} mm) — the groove would sever the tabs holding the part; engrave shallower or by hand`,
    );
  }
  const zTop = part.top_z - layer.start_depth;
  const zTip = zTop - rec.depth_mm;
  const moves: Move[] = [];
  for (const path of engravingFlownPaths(rec)) {
    const start = path.points[0]!;
    moves.push(mvRapid(start[0], start[1], clearanceZ));
    moves.push(mvFeed(start[0], start[1], zTip));
    if (path.kind === "arc") {
      // True arc moves along the measured centreline,
      // never a chord polyline approximation. Segmented
      // so each move spans at most the angle whose
      // half-chord sagitta is 0.005 mm (and never over
      // 180 deg, so no move is ambiguous): the sim
      // sweeps arc moves as sampled chords, and an
      // unsegmented flat-floor arc would read as a
      // chord-sagitta gouge strip on the inner wall.
      const chunkDeg = Math.min(180, Math.max(1,
        4 * Math.acos(Math.max(-1, 1 - 0.005 / path.radius_mm)) *
          180 / Math.PI));
      const chunks = Math.max(1,
        Math.ceil(Math.abs(path.sweep_deg) / chunkDeg));
      for (let k = 1; k <= chunks; k++) {
        const deg = path.start_deg + (path.sweep_deg * k) / chunks;
        const a = (deg * Math.PI) / 180;
        const ex = path.centre_mm[0] + path.radius_mm * Math.cos(a);
        const ey = path.centre_mm[1] + path.radius_mm * Math.sin(a);
        const prevDeg = path.start_deg + (path.sweep_deg * (k - 1)) / chunks;
        const pa = (prevDeg * Math.PI) / 180;
        const px = path.centre_mm[0] + path.radius_mm * Math.cos(pa);
        const py = path.centre_mm[1] + path.radius_mm * Math.sin(pa);
        moves.push(mvArc(
          ex, ey, zTip,
          path.centre_mm[0] - px, path.centre_mm[1] - py,
          path.sweep_deg < 0,
        ));
      }
    } else {
      for (const [x, y] of path.points.slice(1)) {
        moves.push(mvFeed(x, y, zTip));
      }
    }
    const last = path.points[path.points.length - 1]!;
    moves.push(mvRapid(last[0], last[1], clearanceZ));
  }
  if (!moves.length) {
    fail(
      "engraving_no_moves",
      `Engraving layer ${layer.layer}: every stroke is shorter than the groove width — refusing to plunge a guessed mark; re-plan from the STEP`,
    );
  }
  return [{
    operation: "engraving",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(zTop),
    z_bottom_mm: r3(zTip),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `engraving ${rec.strokes.length} ${rec.profile} groove stroke(s) width ${rec.width_mm} mm depth ${rec.depth_mm} mm ` +
      `on the ${rec.face} face with ${rec.tool_source} ${rec.tool_kind}` +
      `${rec.tool_angle_deg !== undefined ? ` ${rec.tool_angle_deg}°` : ""} dia ${rec.tool_dia_mm} mm ` +
      `along the measured centreline(s) before profile; free ends inset by the groove half-width, joins flown to the join` +
      (rec.face === "bottom"
        ? `: ${engravingStrokeText(rec)}`
        : rec.strokes.flatMap((stroke, i) => stroke.arc
          ? [`; arc stroke ${i + 1} centre (${stroke.arc.centre_mm[0]},${stroke.arc.centre_mm[1]}) ` +
             `radius ${stroke.arc.radius_mm} mm start ${stroke.arc.start_deg} deg ` +
             `end ${stroke.arc.end_deg} deg sweep ${Math.abs(stroke.arc.sweep_deg)} deg flown as true arc moves`]
          : []).join("")),
    ],
  }];
}

/** Dogbone/T-bone relief pass (v428dogbonerelief): one
 * plunge of the host layer's planned tool at each flown
 * corner's relief disc centre, pecked by stepdown from
 * the host top plane to the host floor/bottom, after the
 * pocket clearing (before the final profile level, so
 * the part is still attached). Refuses by name when the
 * plan record is missing/hostile/inconsistent with the
 * census + tool (over-large/moved centre, unmeasured
 * corner), the corner is not on the host contour, or
 * the relief disc hits neighbour geometry (re-derived
 * from the real loops), a neighbour part, a clamp, or a
 * placed tab — never a silent overcut. */
export function buildDogboneRelief(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  zBand: { zTop: number; zBot: number },
  ctx?: ChamferCollisionCtx & {
    neighbourSegs?: [number, number, number, number][];
    neighbourCircles?: [number, number, number][];
    tabPositions?: { s_mm: number; length_mm: number }[];
  },
): ToolpathEntry[] {
  assertToolMagnitude(tool, true);
  const census = validateDogboneCensus(layer.est?.dogbone);
  const checked = validateDogboneRelief(plan.dogbone_relief, census, tool.dia_mm);
  if ("error" in checked) {
    fail("dogbone_record_missing",
      `Dogbone relief on layer ${layer.layer}: ${checked.error} — refusing to plunge a guessed relief; re-plan from the STEP`);
  }
  const record = checked.record;
  if (!record.corners.length) return [];
  if (tool.kind !== "endmill" || (tool.corner_radius_mm ?? 0) > 0) {
    fail("dogbone_tool_mismatch",
      `Dogbone relief on layer ${layer.layer} needs a plain endmill, plan tool ${tool.id} is ${tool.kind}` +
      `${(tool.corner_radius_mm ?? 0) > 0 ? ` with corner radius ${tool.corner_radius_mm}` : ""}`);
  }
  const toolR = tool.dia_mm / 2;
  for (const c of record.corners) {
    const censusCorner = census!.corners.find((k) =>
      Math.hypot(k.corner_mm[0] - c.corner_mm[0],
        k.corner_mm[1] - c.corner_mm[1]) <= 0.02)!;
    if (!dogboneCornerOnLoops(censusCorner, loops)) {
      fail("dogbone_record_mismatch",
        `Dogbone relief corner at (${c.corner_mm[0]},${c.corner_mm[1]}) on layer ${layer.layer} is not on the host contour with its measured walls — refusing a relief in the wrong frame; re-plan from the STEP`);
    }
    // Neighbour break-in re-derived from the real loops
    // (a census whose neighbour list was edited away
    // does not excuse the disc).
    if (ctx?.neighbourSegs?.length || ctx?.neighbourCircles?.length) {
      const real: typeof censusCorner = {
        ...censusCorner,
        neighbours_mm: (ctx.neighbourSegs ?? []).filter((sg) => {
          const incident =
            Math.hypot(sg[0] - c.corner_mm[0], sg[1] - c.corner_mm[1]) < 0.02 ||
            Math.hypot(sg[2] - c.corner_mm[0], sg[3] - c.corner_mm[1]) < 0.02;
          if (incident) return false;
          const filletR = censusCorner.fillet_radius_mm;
          if (filletR !== undefined &&
              Math.hypot(sg[0] - c.corner_mm[0], sg[1] - c.corner_mm[1]) <= 1.6 * filletR + 0.02 &&
              Math.hypot(sg[2] - c.corner_mm[0], sg[3] - c.corner_mm[1]) <= 1.6 * filletR + 0.02) {
            return false;
          }
          // Own walls (line through the corner) stand.
          const dx = sg[2] - sg[0];
          const dy = sg[3] - sg[1];
          const l2 = dx * dx + dy * dy;
          const len = Math.sqrt(l2);
          const lineDist = len > 0
            ? Math.abs((c.corner_mm[0] - sg[0]) * dy -
              (c.corner_mm[1] - sg[1]) * dx) / len
            : Math.hypot(c.corner_mm[0] - sg[0], c.corner_mm[1] - sg[1]);
          return lineDist >= 0.02;
        }),
        neighbour_circles_mm: ctx.neighbourCircles ?? [],
      };
      const hit = dogboneNeighbourHit(c.centre_mm, toolR, real);
      if (hit) {
        fail("dogbone_neighbour_collision",
          `Dogbone relief ${c.style} corner at (${c.corner_mm[0]},${c.corner_mm[1]}) on layer ${layer.layer}: ${hit} — move the feature apart, plan a smaller tool, or square the corner by hand`);
      }
    }
    for (const ko of ctx?.keepOuts ?? []) {
      if (ko.pts.some((pt) =>
        Math.hypot(pt.x - c.centre_mm[0], pt.y - c.centre_mm[1]) < toolR - 1e-9)) {
        fail("dogbone_neighbour_collision",
          `Dogbone relief ${c.style} corner at (${c.corner_mm[0]},${c.corner_mm[1]}) on layer ${layer.layer}: relief disc reaches ${toolR.toFixed(2)} mm and neighbour part ${ko.name} stands inside it — move the parts apart or square the corner by hand`);
      }
    }
    for (const cl of ctx?.clamps ?? []) {
      const ex = Math.max(Math.abs(cl.x - c.centre_mm[0]) - cl.w / 2, 0);
      const ey = Math.max(Math.abs(cl.y - c.centre_mm[1]) - cl.d / 2, 0);
      if (Math.hypot(ex, ey) < toolR - 1e-9) {
        fail("dogbone_clamp_collision",
          `Dogbone relief ${c.style} corner at (${c.corner_mm[0]},${c.corner_mm[1]}) on layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands inside the relief disc — move the clamp in guides or square the corner by hand`);
      }
    }
    for (const tab of ctx?.tabPositions ?? []) {
      const perim = censusCorner.loop_perimeter_mm;
      if (!(perim > 0)) continue;
      let d = Math.abs(censusCorner.s_mm - tab.s_mm) % perim;
      d = Math.min(d, perim - d);
      if (d < tab.length_mm / 2 + 1.5 * toolR) {
        fail("dogbone_tab_collision",
          `Dogbone relief ${c.style} corner at (${c.corner_mm[0]},${c.corner_mm[1]}) on layer ${layer.layer}: a placed tab (s=${tab.s_mm.toFixed(1)} mm) stands inside the relief reach — move the tabs or square the corner by hand`);
      }
    }
  }
  const stepdown = tool.stepdown_mm > 0 ? tool.stepdown_mm : Math.max(0.1, zBand.zTop - zBand.zBot);
  const moves: Move[] = [];
  for (const c of record.corners) {
    const [cx, cy] = c.centre_mm;
    moves.push(mvRapid(cx, cy, clearanceZ));
    let z = zBand.zTop;
    while (z > zBand.zBot + 1e-9) {
      const next = Math.max(zBand.zBot, z - stepdown);
      moves.push(mvFeed(cx, cy, next));
      z = next;
      if (z > zBand.zBot + 1e-9) {
        moves.push(mvRapid(cx, cy, clearanceZ));
        moves.push(mvFeed(cx, cy, Math.min(clearanceZ, z + 1)));
      }
    }
    moves.push(mvRapid(cx, cy, clearanceZ));
  }
  return [{
    operation: layer.operation,
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(zBand.zTop),
    z_bottom_mm: r3(zBand.zBot),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `dogbone_relief: ${record.corners.map((c) =>
        `${c.style} corner (${c.corner_mm[0]},${c.corner_mm[1]}) disc centre (${c.centre_mm[0]},${c.centre_mm[1]}) overcut ${c.overcut_mm} mm`,
      ).join("; ")} — relief dia = planned tool ${tool.id} dia ${tool.dia_mm} mm, ` +
      `plunged to the host floor so a square mating corner seats` +
      (record.refused.length
        ? `; NOT RELIEVED: ${record.refused.map((r) => `${r.reason} at (${r.corner_mm[0]},${r.corner_mm[1]})`).join(", ")}`
        : ""),
    ],
  }];
}

/** Roundover pass (v428roundoverfly top,
 * v428bottomedgesideb bottom,
 * v428pocketholeroundover pocket-top/hole-edge,
 * v428radiusbitroute form route): ball-nose contour
 * levels on the arc centre locus, or one radius-bit
 * contour pass at the placed axis offset (outer/bottom
 * only; internal edges are ball-only). The layer
 * contour is the roundover edge-face outline (outer)
 * or opening contour (internal); ball pass phi sits
 * (R+rb) sin(phi) outside it — inward from the opening
 * for an internal edge (miter joins, so the sphere
 * never dips below the top face outside the opening) —
 * with tip zTop-R+(R+rb)cos(phi)-rb; the form pass sits
 * at the placement axis offset (round joins) with tip
 * at the placement depth. A bottom roundover flies the
 * same passes in the flipped frame (dispatch mirrors
 * the moves). Refuses by name on a wrong-kind/mismatched
 * tool, missing/hostile/mismatched record (internal
 * records must carry measured depth/clearance; a radius
 * bit whose radius differs from measured R beyond the
 * recorded tolerance never flies), non-single contour,
 * a bottom radius reaching the tab band, an internal
 * groove reaching the pocket floor / hole bottom, the
 * opposite wall, or the tab band, neighbour/clamp
 * inside an outer/bottom route's groove reach, or an
 * offset that cannot form. */
export function buildRoundover(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[],
  ctx?: ChamferCollisionCtx,
): ToolpathEntry[] {
  assertToolMagnitude(tool, true);
  const rec = layer.est?.roundover as unknown as {
    radius_mm?: unknown; ball_dia_mm?: unknown; scallop_mm?: unknown;
    passes?: unknown; stepover_mm?: unknown; edge?: unknown;
    depth_mm?: unknown; clearance_mm?: unknown; through?: unknown;
    route?: unknown; radius_bit?: { radius_mm?: unknown; dia_mm?: unknown };
    radius_tolerance_mm?: unknown; partial?: unknown;
  } | undefined;
  if (
    rec?.edge !== undefined && rec.edge !== "top" && rec.edge !== "bottom" &&
    rec.edge !== "pocket_top" && rec.edge !== "hole" &&
    rec.edge !== "bottom_pocket_top" && rec.edge !== "bottom_hole" &&
    rec.edge !== "pocket_floor" && rec.edge !== "island_top" &&
    rec.edge !== "island_base"
  ) {
    fail(
      "roundover_record_missing",
      `Roundover layer ${layer.layer} carries a hostile est.roundover.edge ${JSON.stringify(rec.edge)} — refusing to guess which setup flies it`,
    );
  }
  if (rec?.route !== undefined && rec.route !== "ball-nose" && rec.route !== "radius-bit") {
    fail(
      "roundover_record_missing",
      `Roundover layer ${layer.layer} carries a hostile est.roundover.route ${JSON.stringify(rec.route)} — refusing to guess which route flies it`,
    );
  }
  const radius = rec?.radius_mm;
  if (
    typeof radius !== "number" || !Number.isFinite(radius) || radius <= 0 || radius > 1000 ||
    loops.length !== 1 || !loops[0]!.closed
  ) {
    if (typeof radius === "number" && Number.isFinite(radius) && radius > 0 && radius <= 1000) {
      fail(
        "roundover_contour_ambiguous",
        `Roundover layer ${layer.layer} carries ${loops.length} contour(s) — exactly one closed edge contour flies`,
      );
    }
    fail(
      "roundover_record_missing",
      `Roundover layer ${layer.layer} carries no usable est.roundover record (radius/route/tool/passes) — refusing to guess the roundover geometry`,
    );
  }
  // Bottom roundover tab band: the arc stands R above
  // the bottom face at the wall (outer) or opening
  // (internal, v428bottominternalroundover); R
  // reaching the tab bridge thickness refuses by name
  // before the side-B profile (either route).
  const bottomInternalEdge = rec?.edge === "bottom_pocket_top" ||
    rec?.edge === "bottom_hole";
  if (
    (rec?.edge === "bottom" || bottomInternalEdge) &&
    typeof ctx?.tabThicknessMm === "number" && ctx.tabThicknessMm > 0 &&
    radius >= ctx.tabThicknessMm - 1e-9
  ) {
    fail(
      "roundover_tab_collision",
      `Bottom roundover layer ${layer.layer}: radius ${radius.toFixed(2)} mm reaches the ${ctx.tabThicknessMm} mm tab band — flying it before the side-B profile would sever the tabs; shrink the roundover or round over on the router table`,
    );
  }
  // Neighbour/clamp groove collisions at the route's
  // reach (ball R+dia, form placement reach): a
  // neighbour outline or clamp footprint inside that
  // reach would be cut — refuse by name.
  const grooveReach = roundoverGrooveReachMm(rec as never);
  const internalEdge = rec?.edge === "pocket_top" || rec?.edge === "hole" ||
    bottomInternalEdge;
  // Top internal groove is inside the opening (exempt);
  // a bottom internal groove in the flipped setup
  // prices neighbour/clamp reach from the opening
  // contour like a bottom outer edge. Pocket floor /
  // island-top (v428pocketfloorfillet): the groove
  // flies in the pocket air, so a neighbour outline
  // or clamp footprint inside its reach from the
  // contour would be cut — same refusal as outer.
  if (rec?.edge !== "pocket_top" && rec?.edge !== "hole" &&
      rec?.partial === undefined &&
      grooveReach !== null && (ctx?.keepOuts?.length || ctx?.clamps?.length)) {
    const contour = loops[0]!;
    const routeWord = rec?.route === "radius-bit" ? "radius-bit" : "ball";
    const remedy = rec?.route === "radius-bit"
      ? "move the parts apart, use a smaller radius bit or the ball-nose route, or round over on the router table"
      : "move the parts apart, use a smaller ball, or round over on the router table";
    for (const ko of ctx.keepOuts ?? []) {
      if (ko.pts.some((pt) => distToLoopExact(pt, contour) < grooveReach - 1e-9)) {
        fail("roundover_neighbour_collision", `Roundover layer ${layer.layer}: the ${routeWord} groove reaches ${grooveReach.toFixed(2)} mm from the edge contour and neighbour part ${ko.name} stands inside that reach — ${remedy}`);
      }
    }
    for (const c of ctx.clamps ?? []) {
      let hit = false;
      for (let fx = -c.w / 2; fx <= c.w / 2 + 1e-9 && !hit; fx += Math.max(1, c.w / 8)) {
        for (let fy = -c.d / 2; fy <= c.d / 2 + 1e-9 && !hit; fy += Math.max(1, c.d / 8)) {
          if (distToLoopExact({ x: c.x + fx, y: c.y + fy }, contour) < grooveReach - 1e-9) hit = true;
        }
      }
      if (hit) {
        fail("roundover_clamp_collision", `Roundover layer ${layer.layer}: the ${routeWord} groove reaches ${grooveReach.toFixed(2)} mm from the edge contour and clamp ${c.id} at (${c.x},${c.y}) stands inside that reach — move the clamp in guides, ${rec?.route === "radius-bit" ? "use a smaller radius bit or the ball-nose route" : "use a smaller ball"}, or round over on the router table`);
      }
    }
  }
  const zTop = part.top_z - layer.start_depth;
  const contourPass = (
    offset: number, zTip: number, label: string,
    join: "round" | "miter" = "round",
  ): Move[] => {
    const segs = Math.abs(offset) <= 1e-9
      ? loops[0]!.segs
      : offsetLoop(loops[0]!, offset, { join });
    if (!segs || !segs.length) {
      fail(
        "roundover_offset_failed",
        `Roundover layer ${layer.layer}: ${label} offset ${Math.abs(offset).toFixed(2)} mm does not form a closed path (concave contour tighter than the axis locus?) — use a smaller tool or round over on the router table`,
      );
    }
    const start = segStart(segs[0]!);
    const moves: Move[] = [mvRapid(start.x, start.y, clearanceZ), mvFeed(start.x, start.y, zTip)];
    moves.push(...contourMoves(segs, zTip, zTip));
    const end = lastXY(moves) ?? start;
    if (Math.hypot(end.x - start.x, end.y - start.y) > 1e-9) {
      moves.push(mvFeed(start.x, start.y, zTip));
    }
    moves.push(mvRapid(start.x, start.y, clearanceZ));
    return moves;
  };
  if (rec?.route === "radius-bit") {
    if (rec?.partial !== undefined) {
      fail(
        "roundover_record_mismatch",
        `Roundover layer ${layer.layer} pairs a partial span with the radius-bit route — a partial roundover flies ball-nose only (span feathering needs the ball); re-plan from the STEP`,
      );
    }
    if ((internalEdge && !bottomInternalEdge) ||
        rec?.edge === "pocket_floor" || rec?.edge === "island_top" ||
        rec?.edge === "island_base") {
      fail(
        "roundover_record_mismatch",
        `Roundover layer ${layer.layer} pairs an internal ${rec.edge} edge with the radius-bit route — internal pocket-top/hole/floor/island-top/island-base roundovers fly ball-nose only; re-plan from the STEP`,
      );
    }
    if (tool.kind !== "radius-bit" || typeof tool.radius_mm !== "number") {
      fail("tool_not_radiusbit", `Roundover layer ${layer.layer} is a radius-bit route and needs a radius-bit tool with radius_mm (got kind ${tool.kind}) — a V-bit or ball-nose cannot fly the form route`);
    }
    const bitR = rec.radius_bit?.radius_mm;
    const bitDia = rec.radius_bit?.dia_mm;
    const tol = rec.radius_tolerance_mm;
    if (
      typeof bitR !== "number" || !Number.isFinite(bitR) || bitR <= 0 || bitR > 1000 ||
      typeof bitDia !== "number" || !Number.isFinite(bitDia) || bitDia <= 2 * bitR ||
      typeof tol !== "number" || !Number.isFinite(tol) || tol < 0 || tol > 5 ||
      rec.passes !== 1
    ) {
      fail(
        "roundover_record_missing",
        `Roundover layer ${layer.layer} carries no usable radius-bit record (radius_bit radius/dia, radius_tolerance_mm, passes 1) — refusing to guess the form geometry`,
      );
    }
    if (Math.abs(bitR - radius) > tol + 1e-9) {
      fail(
        "roundover_record_mismatch",
        `Roundover layer ${layer.layer} record pairs measured R${radius} mm with a radius-bit R${bitR} mm, ` +
          `outside the recorded ${tol} mm tolerance — refusing to fly a mismatched form bit`,
      );
    }
    if (Math.abs(bitDia - tool.dia_mm) > 0.01 || Math.abs(bitR - tool.radius_mm) > 0.01) {
      fail(
        "roundover_tool_mismatch",
        `Roundover layer ${layer.layer} was classified for a radius-bit R${bitR} mm dia ${bitDia} mm, plan tool ${tool.id} is R${tool.radius_mm} mm dia ${tool.dia_mm} mm`,
      );
    }
    const place = roundoverRadiusBitPlacement(radius, bitR, bitDia)!;
    if (bottomInternalEdge) {
      // Measured depth/clearance record + form-disc
      // groove checks (floor / opposite wall), mirroring
      // the classifier pricing — hostile records refuse.
      const depth = rec?.depth_mm;
      const clearance = rec?.clearance_mm;
      if (
        typeof depth !== "number" || !Number.isFinite(depth) || depth <= radius || depth > 1000 ||
        typeof clearance !== "number" || !Number.isFinite(clearance) || clearance <= 0 || clearance > 1000 ||
        (rec?.through !== undefined && rec.through !== true)
      ) {
        fail(
          "roundover_record_missing",
          `Roundover layer ${layer.layer} is a bottom internal ${rec?.edge} edge but carries no usable measured depth/clearance record — refusing to guess the groove geometry; re-plan from the STEP`,
        );
      }
      if (rec?.through !== true && depth < place.tipDepthMm - 1e-9) {
        fail(
          "roundover_groove_collision",
          `Roundover layer ${layer.layer}: the radius-bit form reaches the ${rec?.edge === "bottom_hole" ? "hole bottom" : "pocket floor"} (depth ${depth.toFixed(2)} mm < tip depth ${place.tipDepthMm.toFixed(2)} mm) — round over by hand`,
        );
      }
      if (clearance < bitDia + place.shiftMm - radius - 1e-9) {
        fail(
          "roundover_groove_collision",
          `Roundover layer ${layer.layer}: the radius-bit disc reaches the opposite wall (interior clearance ${clearance.toFixed(2)} mm < disc reach ${(bitDia + place.shiftMm - radius).toFixed(2)} mm past the wall) — use a smaller radius bit or round over by hand`,
        );
      }
    }
    const zTip = zTop - place.tipDepthMm;
    const moves = contourPass(
      bottomInternalEdge ? -place.axisOffsetMm : place.axisOffsetMm,
      zTip, "radius-bit axis", bottomInternalEdge ? "miter" : "round",
    );
    return [{
      operation: "roundover",
      layer: layer.layer,
      tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s,
      plunge_mm_s: tool.plunge_mm_s,
      spindle_rpm: tool.spindle_rpm,
      pass: { kind: "finish", stepdown_index: null },
      z_mm: null,
      z_top_mm: r3(zTop),
      z_bottom_mm: r3(zTip),
      tabs: null,
      moves,
      skipped: [],
      notes: [
        `roundover R${radius} mm radius-bit R${bitR} mm dia ${bitDia} mm; 1 contour pass at axis offset ` +
        `${place.axisOffsetMm.toFixed(2)} mm, tip ${place.tipDepthMm.toFixed(2)} mm below the edge face, ` +
        `before the profile; groove reaches ${(place.reachMm - radius).toFixed(2)} mm beyond the wall and ` +
        `removes corner-ledge material in the waste band (decomposed in sim extra/envelope); no scallop residual`,
      ],
    }];
  }
  if (tool.kind !== "ball-nose") {
    fail("tool_not_ballnose", `Roundover layer ${layer.layer} needs a ball-nose tool (got kind ${tool.kind}) — a V-bit cannot fly a radius`);
  }
  const ballDia = rec?.ball_dia_mm;
  const scallop = rec?.scallop_mm;
  const passes = rec?.passes;
  const stepover = rec?.stepover_mm;
  if (
    typeof ballDia !== "number" || !Number.isFinite(ballDia) || ballDia <= 0 || ballDia > 1000 ||
    typeof scallop !== "number" || !Number.isFinite(scallop) || scallop < 0.001 || scallop > 0.5 ||
    typeof passes !== "number" || !Number.isInteger(passes) ||
    passes < (rec?.edge === "pocket_floor" || rec?.edge === "island_base" ? 1 : 2) || passes > 721 ||
    typeof stepover !== "number" || !Number.isFinite(stepover) || stepover <= 0
  ) {
    fail(
      "roundover_record_missing",
      `Roundover layer ${layer.layer} carries no usable est.roundover record (radius/ball/scallop/passes/stepover) — refusing to guess the roundover geometry`,
    );
  }
  if (Math.abs(ballDia - tool.dia_mm) > 0.01) {
    fail(
      "roundover_tool_mismatch",
      `Roundover layer ${layer.layer} was classified for a ${ballDia} mm ball-nose, plan tool ${tool.id} is ${tool.dia_mm} mm`,
    );
  }
  const priced = rec?.edge === "pocket_floor" || rec?.edge === "island_base"
    ? pocketFloorPassCount(radius, ballDia, scallop)
    : roundoverPassCount(radius, ballDia, scallop);
  if (!priced || priced.passes !== passes) {
    fail(
      "roundover_record_mismatch",
      `Roundover layer ${layer.layer} record prices ${passes} passes but R${radius} mm / ball ${ballDia} mm / scallop ${scallop} mm prices ${priced?.passes ?? "none"} — refusing to guess which is intended`,
    );
  }
  const rb = ballDia / 2;
  // Internal edge (pocket-top/hole): the record must
  // carry the measured depth + clearance the groove
  // checks price from — a hostile record naming
  // neither refuses by name, never a guessed groove.
  const internal = rec?.edge === "pocket_top" || rec?.edge === "hole" ||
    bottomInternalEdge;
  const floorEdge = rec?.edge === "pocket_floor";
  const baseEdge = rec?.edge === "island_base";
  const concaveEdge = floorEdge || baseEdge;
  const islandEdge = rec?.edge === "island_top";
  if (internal || concaveEdge || islandEdge) {
    const depth = rec?.depth_mm;
    const clearance = rec?.clearance_mm;
    if (
      typeof depth !== "number" || !Number.isFinite(depth) || depth <= radius || depth > 1000 ||
      typeof clearance !== "number" || !Number.isFinite(clearance) || clearance <= 0 || clearance > 1000 ||
      (rec?.through !== undefined && rec.through !== true)
    ) {
      fail(
        "roundover_record_missing",
        `Roundover layer ${layer.layer} is an internal ${rec?.edge} edge but carries no usable measured depth/clearance record — refusing to guess the groove geometry; re-plan from the STEP`,
      );
    }
    if (concaveEdge && rb > radius + 1e-9) {
      fail(
        "roundover_groove_collision",
        `Roundover layer ${layer.layer}: ball radius ${rb.toFixed(2)} mm does not fit the concave ${baseEdge ? "island-base" : "pocket-floor"} fillet R${radius.toFixed(2)} mm — use a smaller ball (dia <= ${(2 * radius).toFixed(2)} mm) or finish the fillet by hand`,
      );
    }
    if (!concaveEdge && rec?.through !== true && depth < radius + rb - 1e-9) {
      fail(
        "roundover_groove_collision",
        `Roundover layer ${layer.layer}: the ball groove reaches the ${rec?.edge === "hole" || rec?.edge === "bottom_hole" ? "hole bottom" : "pocket floor"} (depth ${depth.toFixed(2)} mm < R${radius.toFixed(2)} + ball radius ${rb.toFixed(2)} mm) — use a smaller ball or round over by hand`,
      );
    }
    if (concaveEdge && clearance < radius + rb - 1e-9) {
      fail(
        "roundover_groove_collision",
        `Roundover layer ${layer.layer}: the ball groove reaches the ${baseEdge ? "pocket wall/opposite fillet" : "opposite wall/island obstruction"} (clearance run ${clearance.toFixed(2)} mm < R${radius.toFixed(2)} + ball radius ${rb.toFixed(2)} mm) — use a smaller ball or finish the fillet by hand`,
      );
    }
    if (!concaveEdge && clearance <= ballDia + 1e-9) {
      fail(
        "roundover_groove_collision",
        `Roundover layer ${layer.layer}: the ball groove reaches the ${islandEdge ? "pocket wall" : "opposite wall"} (interior clearance ${clearance.toFixed(2)} mm <= ball dia ${ballDia.toFixed(2)} mm) — use a smaller ball or round over by hand`,
      );
    }
    if (
      !bottomInternalEdge &&
      !concaveEdge &&
      typeof ctx?.tabThicknessMm === "number" && ctx.tabThicknessMm > 0 &&
      typeof ctx?.partThicknessMm === "number" && ctx.partThicknessMm > 0 &&
      layer.start_depth + radius + rb >= ctx.partThicknessMm - ctx.tabThicknessMm - 1e-9
    ) {
      fail(
        "roundover_tab_collision",
        `Roundover layer ${layer.layer}: groove tip depth ${(layer.start_depth + radius + rb).toFixed(2)} mm reaches the ${ctx.tabThicknessMm} mm tab band of a ${ctx.partThicknessMm} mm part — flying it before the profile would sever the tabs; shrink the roundover or round over by hand`,
      );
    }
  }
  // Partial span (v428partialinternalroundover
  // pocket-top/hole, v428partialfloorisland pocket-
  // floor/island-top/island-base): validate the
  // measured span against the record + layer contour,
  // price neighbour/clamp groove reach from the span
  // itself (a neighbour by the sharp remainder is
  // safe; one inside the span groove reach would be
  // cut), then fly each pass over exactly the span,
  // feathered at the terminations (convex) or to the
  // endpoints on the concave locus (floor/base).
  let partialSpan: PartialRoundoverSpan | null = null;
  if (rec?.partial !== undefined) {
    if (rec?.edge !== "pocket_top" && rec?.edge !== "hole" &&
        rec?.edge !== "pocket_floor" && rec?.edge !== "island_top" &&
        rec?.edge !== "island_base" && rec?.edge !== "bottom_pocket_top" &&
        rec?.edge !== "bottom_hole") {
      fail(
        "roundover_record_mismatch",
        `Roundover layer ${layer.layer} carries a partial span on a ${JSON.stringify(rec?.edge)} edge — partial spans fly pocket-top/hole-edge (top or bottom)/pocket-floor/island-top/island-base only; re-plan from the STEP`,
      );
    }
    const checked = validatePartialRoundoverSpan(rec.partial, {
      radiusMm: radius, ballDiaMm: ballDia,
    });
    if ("error" in checked) {
      fail(
        "roundover_partial_span_mismatch",
        `Roundover layer ${layer.layer}: ${checked.error} — refusing to fly a guessed partial span; re-plan from the STEP`,
      );
    }
    partialSpan = checked.span;
    const contourErr = partialRoundoverContourError(partialSpan, loops[0]!);
    if (contourErr) {
      fail(
        "roundover_partial_span_mismatch",
        `Roundover layer ${layer.layer}: ${contourErr} — refusing to fly a guessed partial span; re-plan from the STEP`,
      );
    }
    if (partialSpan.kind === "straight") {
      const [e1, e2] = partialSpan.endpoints_mm;
      const [nx, ny] = partialSpan.normal_mm!;
      const mid = { x: (e1[0] + e2[0]) / 2, y: (e1[1] + e2[1]) / 2 };
      const contourPts = loopPoints(loops[0]!);
      const inPt = { x: mid.x + nx * (radius / 2), y: mid.y + ny * (radius / 2) };
      const outPt = { x: mid.x - nx * (radius / 2), y: mid.y - ny * (radius / 2) };
      // Groove side: inside the contour loop for
      // pocket-top/hole opening + pocket-floor wall,
      // outside it for island wall/top contours.
      const grooveInside = rec?.edge !== "island_top" &&
        rec?.edge !== "island_base";
      if (pointInLoop(inPt, contourPts) !== grooveInside ||
          pointInLoop(outPt, contourPts) === grooveInside) {
        fail(
          "roundover_partial_span_mismatch",
          `Roundover layer ${layer.layer}: partial span normal (${nx},${ny}) does not point to the groove side of the ${rec?.edge} contour — the ball axis would fly into the sharp remainder; refusing`,
        );
      }
    }
    const reach = grooveReach ?? radius + ballDia;
    if (ctx?.keepOuts?.length || ctx?.clamps?.length) {
      const contourPts = loopPoints(loops[0]!);
      const inGroove = (pt: Pt): boolean =>
        partialRoundoverSpanDistanceMm(partialSpan!, pt) < reach - 1e-9 &&
        !pointInLoop(pt, contourPts);
      for (const ko of ctx.keepOuts ?? []) {
        if (ko.pts.some(inGroove)) {
          fail("roundover_neighbour_collision", `Roundover layer ${layer.layer}: the ball groove reaches ${reach.toFixed(2)} mm from the partial span and neighbour part ${ko.name} stands inside that reach — move the parts apart, use a smaller ball, or round over by hand`);
        }
      }
      for (const c of ctx.clamps ?? []) {
        let hit = false;
        for (let fx = -c.w / 2; fx <= c.w / 2 + 1e-9 && !hit; fx += Math.max(1, c.w / 8)) {
          for (let fy = -c.d / 2; fy <= c.d / 2 + 1e-9 && !hit; fy += Math.max(1, c.d / 8)) {
            if (inGroove({ x: c.x + fx, y: c.y + fy })) hit = true;
          }
        }
        if (hit) {
          fail("roundover_clamp_collision", `Roundover layer ${layer.layer}: the ball groove reaches ${reach.toFixed(2)} mm from the partial span and clamp ${c.id} at (${c.x},${c.y}) stands inside that reach — move the clamp in guides, use a smaller ball, or round over by hand`);
        }
      }
    }
  }
  const moves: Move[] = [];
  for (let i = 0; i < passes; i++) {
    const phi = passes === 1 ? Math.PI / 4 : (i / (passes - 1)) * (Math.PI / 2);
    if (partialSpan) {
      // Concave floor/base span (v428partialfloor-
      // island): centre offset R-(R-rb)cos(phi) from
      // the wall contour along the groove normal, tip
      // zTop-(R-rb)sin(phi)-rb (zTop = floor+R), axis
      // to the span endpoints exactly — the sphere
      // stays tangent to the wall and floor planes, so
      // the sharp remainder is never gouged and no
      // feather lift applies. Convex span (pocket-top/
      // hole/island-top): offset (R+rb)sin(phi),
      // shortened + lifted feather below.
      const offset = concaveEdge
        ? radius - (radius - rb) * Math.cos(phi)
        : (radius + rb) * Math.sin(phi);
      const zTipNominal = concaveEdge
        ? zTop - (radius - rb) * Math.sin(phi) - rb
        : zTop - radius + (radius + rb) * Math.cos(phi) - rb;
      const pts = partialRoundoverAxisPoints(partialSpan, offset,
        concaveEdge ? { exact: true } : undefined);
      // Entry/exit feather (convex): lift the ball
      // centre so its distance to the sharp-remainder
      // solid (outside the opening / inside the island
      // top contour, at/below the edge face) stays
      // >= rb — cap centre height at
      // zTop+sqrt(rb^2-d^2) where d is the plan
      // distance to the contour boundary on the groove
      // side. Mid-span the nominal locus already
      // clears; near a termination the pass feathers
      // out instead of gouging the sharp remainder.
      const contourPts = loopPoints(loops[0]!);
      const grooveInside = !islandEdge;
      const zTipAt = (q: Pt): number => {
        if (concaveEdge) return zTipNominal;
        const d = pointInLoop(q, contourPts) === grooveInside
          ? distToLoopExact(q, loops[0]!)
          : 0;
        if (d >= rb) return zTipNominal;
        const capTip = zTop + Math.sqrt(rb * rb - d * d) - rb;
        return Math.max(zTipNominal, capTip);
      };
      const first = pts[0]!;
      moves.push(mvRapid(first.x, first.y, clearanceZ));
      moves.push(mvFeed(first.x, first.y, zTipAt(first)));
      for (const q of pts.slice(1)) moves.push(mvFeed(q.x, q.y, zTipAt(q)));
      const last = pts[pts.length - 1]!;
      moves.push(mvRapid(last.x, last.y, clearanceZ));
      continue;
    }
    if (concaveEdge) {
      // Concave locus (v428pocketfloorfillet floor,
      // v428islandbasefillet island-base): centre offset
      // R-(R-rb)cos(phi) from the wall contour — inset
      // from the pocket wall, outward from the island
      // wall — tip zTop-(R-rb)sin(phi)-rb with
      // zTop = floor+R; wall-tangent pass first,
      // floor-tangent last (tip exactly on the floor).
      // Miter joins: a round join arc around a sharp
      // corner flies the ball centre toward the corner
      // material (pocket corner / island corner sphere
      // centre sits at the miter point); the miter
      // centre stays tangent to both walls.
      const inset = radius - (radius - rb) * Math.cos(phi);
      const zTip = zTop - (radius - rb) * Math.sin(phi) - rb;
      moves.push(...contourPass(
        baseEdge ? inset : -inset, zTip,
        `pass ${i + 1}/${passes} centre-locus`, "miter",
      ));
      continue;
    }
    const offset = (radius + rb) * Math.sin(phi);
    const zTip = zTop - radius + (radius + rb) * Math.cos(phi) - rb;
    // Internal passes join miter, not round: a round
    // join lobe at a sharp opening corner flies the
    // ball centre to the opening edge lines, where the
    // sphere dips below the top face outside the
    // opening (gouge). The miter corner leaves a
    // decomposed corner-sphere residual instead.
    // Island-top passes offset outward from the top
    // contour with round joins, like the outer edge.
    moves.push(...contourPass(
      internal ? -offset : offset, zTip,
      `pass ${i + 1}/${passes} centre-locus`,
      internal ? "miter" : "round",
    ));
  }
  return [{
    operation: "roundover",
    layer: layer.layer,
    tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s,
    plunge_mm_s: tool.plunge_mm_s,
    spindle_rpm: tool.spindle_rpm,
    pass: { kind: "finish", stepdown_index: null },
    z_mm: null,
    z_top_mm: r3(zTop),
    z_bottom_mm: r3(concaveEdge ? zTop - radius : zTop - radius - rb),
    tabs: null,
    moves,
    skipped: [],
    notes: [
      `roundover R${radius} mm ball-nose dia ${ballDia} mm; ${passes} contour passes at scallop target ${scallop} mm ` +
      `(arc stepover ${stepover} mm) on the arc centre locus, before the profile; ` +
      (partialSpan
        ? `partial ${partialSpan.kind} span ${partialSpan.span_length_mm.toFixed(2)} mm flown exactly ${concaveEdge ? "on the concave arc centre locus to the span endpoints, tip reaching the pocket floor" : "with feathered entry/exit"}, sharp remainder uncut ` +
          `(decomposed in sim extra/envelope)`
        : concaveEdge
        ? `passes ${baseEdge ? "offset outward from the island wall" : "inset from the pocket wall"} on the concave arc centre locus, tip reaching the pocket floor; ` +
          `ball reaches ${(radius + rb).toFixed(2)} mm ${baseEdge ? "outward from the island wall" : "inward from the wall"} over the floor (decomposed in sim extra/envelope)`
        : islandEdge
          ? `passes offset outward from the island top contour into the pocket air, groove reaches ${(2 * rb).toFixed(2)} mm ` +
            `beyond the island wall (decomposed in sim extra/envelope)`
            : internal
            ? `passes offset inward from the opening, groove reaches ${(2 * rb).toFixed(2)} mm ` +
              `from the wall into the ${rec?.edge === "hole" || rec?.edge === "bottom_hole" ? "hole" : "pocket"} air (decomposed in sim extra/envelope)`
            : `groove reaches ${(2 * rb).toFixed(2)} mm ` +
              `beyond the wall and removes corner-ledge material in the waste band (decomposed in sim extra/envelope)`),
    ],
  }];
}

/** V-carve pass generation (V4.16 slices A + B): one ToolpathEntry
 * per centerline chain run, plus flat-bottom clearing where the
 * outline is wider than the bit at full depth. The bit rapids to
 * the chain start at clearance, plunges (feed) to the first
 * point's tip Z, feeds along the chain with Z = surface − depth
 * (point), then rapids back to clearance.
 *
 * Wide outlines (V4.16 slice B): a centerline pass at hMax would
 * gouge the flat (the cone at distance s from the tip is deeper
 * than the flat by s/tan(θ/2)), so the wide part is cut by
 * flat-bottom clearing instead — a boundary pass plus a raster,
 * both at the flat depth hMax:
 * - boundary: the tip follows the flat region's boundary (the
 *   inward offset of the outline by R) at hMax. Its cone
 *   coincides with the sloped sides (cone angle = slope angle)
 *   and stays above the flat, so it cuts the slopes exactly
 *   with no gouge.
 * - raster: the tip sweeps the flat region (clearance >= R) at
 *   hMax on the ridge-bounded step (vcarveFlatRidgeStepMm), so
 *   the flat is cleared with at most a 0.05 mm ridge between
 *   adjacent tip paths. Connects feed at depth only where the
 *   straight path stays inside the flat region (sample-checked
 *   at 0.5 mm); otherwise it retracts and re-enters, like the
 *   facing raster.
 * A chain is split at the wide/narrow boundary, so a tapered
 * outline's narrow ends still get centerline passes. The flat
 * region is empty iff all chains are narrow (clearance attains
 * its max on the medial axis), so the two mechanisms are
 * complementary and never double-cut; where they meet, both cut
 * to the same floor. The boundary pass needs the whole loop's
 * inward offset, which pinches off on a tapered outline (the
 * offset collapses at the narrow end while a real flat sits at
 * the wide end) — but the raster needs no offset (it samples
 * points and tests clearance), so it still runs and clears the
 * flat to the 0.05 mm ridge bound; only the boundary pass is
 * omitted, recorded on the raster entry's notes. The one case
 * that still skips, recorded never silent: a wide chain whose
 * flat the raster cannot reach at all (no cuttable line) — the
 * flat has no pass that can cut it.
 * The surface is the part top less the layer's start_depth; the
 * entries span levels (z_mm null, per the validator's finish rule). */
export function buildVCarve(
  layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart,
  clearanceZ: number, loops: Loop[], opts?: { pitchMm?: number; flatTool?: JobTool },
): ToolpathEntry[] {
  if (tool.kind !== "v-bit" || typeof tool.angle_deg !== "number") {
    fail("tool_not_vbit", `V-carve layer ${layer.layer} needs a V-bit tool with angle_deg (got kind ${tool.kind})`);
  }
  assertToolMagnitude(tool, true);
  // The flat-clearing endmill flies its stepover raw (no legacy
  // fallback), so its stepover is judged required.
  if (opts?.flatTool) assertToolMagnitude(opts.flatTool, true, true);
  const profile = makeVBit(tool.angle_deg, tool.dia_mm);
  const angleDeg = tool.angle_deg;
  const toolR = tool.dia_mm / 2;
  const hMax = vcarveMaxDepthMm(angleDeg, tool.dia_mm);
  const zTop = part.top_z - layer.start_depth;
  const zFlat = zTop - hMax;
  const step = vcarveFlatRidgeStepMm(angleDeg);
  // Centerline grid pitch (V4.16-C): 0.125 mm — see vcarveCenterline's
  // doc comment. The dispatch arm passes no opts, so this default is
  // what real jobs cut with.
  const pitch = opts?.pitchMm ?? 0.125;
  const entries: ToolpathEntry[] = [];
  for (let li = 0; li < loops.length; li++) {
    const loop = loops[li];
    const pts = loopPoints(loop);
    const { chains: rawChains } = vcarveCenterline(loop, opts?.pitchMm);
    // Chain ends stop ~a pitch short of the walls (V4.16-C):
    // extend them to the wall so the corners are cut to the floor.
    const chains = extendVCarveChainEnds(rawChains, loop);
    // Flat clearing for this loop, when it has a wide region.
    // The raster needs no offset (it samples points and tests
    // clearance), so it is computed independently of the whole-loop
    // inward offset — on a tapered outline the offset pinches off
    // at the narrow end while a real flat sits at the wide end,
    // and gating the raster on the offset would leave that flat
    // entirely uncut (found by the V4.16-C fixture: the taper's
    // wide region had 0 moves and a vcarve_needs_clearing skip).
    // Only the boundary pass needs the offset.
    // V4.25 F1: when a flat endmill is supplied (opts.flatTool),
    // it clears the flat's INTERIOR — its centre inset by its
    // radius from the flat boundary, on its own stepover — and
    // V-bit STRIP contours clear the band the endmill cannot reach
    // (clearance R..R+r_em) on the ridge step (V4.25 F4; F1's strip
    // raster fed across the interior on every ridge line); the
    // V-bit boundary pass traces the flat region's boundary per
    // offset lobe (offsetLoopAll), which survives a collapsed
    // whole-loop offset (taper). The strip is not optional: a V-bit
    // tip tracing the boundary leaves the strip at 6+rho (the
    // cone rises 1:1 from the path — e2e-proven: 256 failed probes,
    // worst 3.894 mm on the endmill-only attempt), and no endmill
    // size can reach the band, so it needs dense V-bit paths.
    // Without a flat tool (no standard endmill fits the bit, or a
    // stale plan names none) the V-bit clears the whole flat
    // contour-parallel (F4 §4 — vcarveFallbackContours: boundary
    // lobes plus tip paths at R+step, R+2step, ... until the lobes
    // vanish, with a supplement raster over any hole the family
    // leaves; the whole-flat raster it replaces ran 481 lines /
    // 481 plunges on a 40x60 rect, the family 139 passes).
    const flatTool = opts?.flatTool;
    const flatR = flatTool ? flatTool.dia_mm / 2 : 0;
    const flatInset = toolR + flatR;
    let flatLobes: Seg[][] = flatTool ? offsetLoopAll(loop, -toolR) : [];
    let hasWide = false;
    for (const chain of chains) {
      const { narrow, wide } = splitVCarveChain(chain, toolR);
      if (wide.length) hasWide = true;
      for (const run of narrow) {
        const maxClear = Math.max(...run.map((c) => c.clearance));
        // Same rule as the chain filter: a single-point run is
        // emitted only when it is a real dot (clearance >= 2
        // pitches), never grid noise at a taper tip.
        if (run.length < 2 && maxClear < 2 * pitch) continue;
        // Depth from the tool model itself: heightAt(r) = r / tan(θ/2),
        // the same rule as vcarveDepthMm (kept as the tested predicate).
        const depths = run.map((c) => profile.heightAt(c.clearance));
        const maxDepth = Math.max(...depths);
        const moves: Move[] = [];
        const p0 = run[0];
        moves.push(mvRapid(p0.x, p0.y, clearanceZ));
        moves.push(mvFeed(p0.x, p0.y, zTop - depths[0]));
        for (let i = 1; i < run.length; i++) {
          moves.push(mvFeed(run[i].x, run[i].y, zTop - depths[i]));
        }
        const plast = run[run.length - 1];
        moves.push(mvRapid(plast.x, plast.y, clearanceZ));
        entries.push({
          operation: "vcarve",
          layer: layer.layer,
          tool_id: tool.id,
          feed_mm_s: tool.feed_mm_s,
          plunge_mm_s: tool.plunge_mm_s,
          spindle_rpm: tool.spindle_rpm,
          pass: { kind: "finish", stepdown_index: null },
          z_mm: null,
          z_top_mm: r3(zTop),
          z_bottom_mm: r3(zTop - maxDepth),
          tabs: null,
          moves,
          skipped: [],
          notes: [`v-bit ${angleDeg}° dia ${tool.dia_mm} mm; ${run.length} centerline points, max depth ${r3(maxDepth)} mm`],
        });
      }
    }
    if (!hasWide) continue;
    // Flat clearing runs whenever a wide region exists, offset or
    // not. On the flat-endmill path: contour-parallel strip passes
    // over the band {R <= clearance <= R + r_em} (V4.25 F4 — tip
    // paths parallel to the boundary one ridge step apart in
    // clearance; the F1 strip raster fed across the interior on
    // every ridge line, 481 lines / 18,768.6 mm on a 40x60 rect,
    // where the contours are 48 passes / 6,355.5 mm) plus the
    // endmill raster over the interior {clearance >= R + r_em}
    // (stepover). On the fallback path the contour family covers
    // the whole flat, with the supplement raster over any hole.
    const fallback = flatTool ? null : vcarveFallbackContours(loop, toolR, step);
    if (fallback) flatLobes = fallback.boundary;
    const stripContours = flatTool ? vcarveStripContours(loop, toolR, flatInset, step) : fallback!.contours;
    const flatLines = flatTool
      ? vcarveFlatRaster(loop, flatInset, flatTool.stepover_mm)
      : fallback!.supplement.lines;
    // Boundary pass: the tip traces the flat region's boundary at
    // the flat depth, cutting the sloped sides exactly — the finish
    // of the flat's edge, not the strip's clearing (the cone leaves
    // the strip at 6+rho; the strip contours cut it). One entry per lobe.
    for (let bi = 0; bi < flatLobes.length; bi++) {
      const lobe = flatLobes[bi]!;
      const bStart = segStart(lobe[0]);
      const bMoves: Move[] = [];
      bMoves.push(mvRapid(bStart.x, bStart.y, clearanceZ));
      bMoves.push(mvFeed(bStart.x, bStart.y, zFlat));
      bMoves.push(...contourMoves(lobe, zFlat, zFlat));
      bMoves.push(mvRapid(bStart.x, bStart.y, clearanceZ));
      entries.push({
        operation: "vcarve",
        layer: layer.layer,
        tool_id: tool.id,
        feed_mm_s: tool.feed_mm_s,
        plunge_mm_s: tool.plunge_mm_s,
        spindle_rpm: tool.spindle_rpm,
        pass: { kind: "finish", stepdown_index: null },
        z_mm: null,
        z_top_mm: r3(zTop),
        z_bottom_mm: r3(zFlat),
        tabs: null,
        moves: bMoves,
        skipped: [],
        notes: [`v-bit ${angleDeg}° dia ${tool.dia_mm} mm; flat-boundary pass at max depth ${r3(hMax)} mm, ${lobe.length} segs${flatLines.length || stripContours.length ? "" : flatTool ? "; flat is a sliver the boundary pass already cut" : "; flat is a sliver within the ridge bound of the boundary pass"}${flatLobes.length > 1 ? ` (lobe ${bi + 1} of ${flatLobes.length})` : ""}`],
      });
    }
    if (!flatLines.length && !stripContours.length) {
      if (!flatLobes.length) {
        // A wide region exists but neither raster found a line to cut
        // (the flat is thinner than the raster's sampling) — the
        // flat has no pass that can cut it. Recorded, never silent.
        entries.push({
          operation: "vcarve",
          layer: layer.layer,
          tool_id: tool.id,
          feed_mm_s: tool.feed_mm_s,
          plunge_mm_s: tool.plunge_mm_s,
          spindle_rpm: tool.spindle_rpm,
          pass: { kind: "finish", stepdown_index: null },
          z_mm: null,
          z_top_mm: r3(zTop),
          z_bottom_mm: r3(zTop),
          tabs: null,
          moves: [],
          skipped: [{
            loop: li,
            reason: "vcarve_needs_clearing",
            detail: `wide region max half-width >= bit radius ${(tool.dia_mm / 2).toFixed(3)} mm but the ${flatTool ? "flat-endmill + strip" : "fallback contour family + supplement raster"} found no cuttable pass`,
          }],
          notes: [`v-bit ${angleDeg}° dia ${tool.dia_mm} mm; wide region skipped, no clearing pass`],
        });
      }
      // Else the flat is a sliver the boundary pass already cut.
      continue;
    }
    // Emit one raster's lines as an entry, zigzag over its region
    // at the flat depth. connectInset is the clearance a feed at
    // depth between runs must stay above: the strip's V-bit tip may
    // cross the interior at the flat depth (clearance >= R — the
    // floor there IS the flat), while the endmill's disc must stay
    // inside its own centre region (clearance >= R + r_em, the
    // raster's own inset). Sample-checked at 0.5 mm.
    const emitRaster = (
      lines: { y: number; runs: [number, number][] }[],
      tid: string, feed: number, plunge: number, spindle: number,
      note: string, connectInset: number,
    ): void => {
      const entry: ToolpathEntry = {
        operation: "vcarve",
        layer: layer.layer,
        tool_id: tid,
        feed_mm_s: feed,
        plunge_mm_s: plunge,
        spindle_rpm: spindle,
        pass: { kind: "finish", stepdown_index: null },
        z_mm: null,
        z_top_mm: r3(zTop),
        z_bottom_mm: r3(zFlat),
        tabs: null,
        moves: [],
        skipped: [],
        notes: [note],
      };
      let cur: Pt | null = null;
      const enterFromClearance = (start: Pt) => {
        if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
        entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
        entry.moves.push(mvFeed(start.x, start.y, zFlat));
        cur = start;
      };
      // A feed at depth between runs is safe only while the
      // straight path stays inside the connect region (clearance
      // >= connectInset - 0.01, the raster keep floor — V4.26
      // connectalign; snapped endpoints sit at that floor, so the
      // old -0.005 threshold rejected every same-end link):
      // outside it the floor is the slope,
      // shallower than the flat, and the tool at hMax would gouge
      // it — and on the flat-endmill path the disc must stay
      // inside the flat region too.
      const connectSafe = (from: Pt, to: Pt): boolean => {
        const d = dist(from, to);
        const n = Math.max(1, Math.ceil(d / 0.5));
        for (let i = 0; i <= n; i++) {
          const p = { x: from.x + (to.x - from.x) * (i / n), y: from.y + (to.y - from.y) * (i / n) };
          if (!pointInLoopExact(p, loop)) return false;
          if (distToLoopExact(p, loop) < connectInset - 0.01) return false;
        }
        return true;
      };
      let dir = 1;
      for (const line of lines) {
        const runs = dir === 1 ? line.runs : [...line.runs].reverse().map(([a, b]) => [b, a] as [number, number]);
        for (const [rx0, rx1] of runs) {
          const start: Pt = { x: rx0, y: line.y };
          const end: Pt = { x: rx1, y: line.y };
          if (!cur) {
            enterFromClearance(start);
          } else if (cur.x === start.x && cur.y === start.y) {
            // already there
          } else if (connectSafe(cur, start)) {
            entry.moves.push(mvFeed(start.x, start.y, zFlat));
          } else {
            enterFromClearance(start);
          }
          entry.moves.push(mvFeed(end.x, end.y, zFlat));
          cur = end;
        }
        dir = -dir;
      }
      if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
      entries.push(entry);
    };
    // Strip first (V-bit), then the endmill — the tool sequence
    // stays V-bit -> endmill -> profile, one change. Contour passes
    // link at the flat depth (V4.26 pass-linking —
    // vcarveContourTraversal, the identical computation the stats
    // price): a linked pass feeds straight from the previous pass's
    // start; a guard-rejected link (clearance < R on the way — the
    // slope) retracts and re-enters from clearance, like the
    // boundary pass (the clearance-R contour of the same family).
    if (stripContours.length) {
      const trav = vcarveContourTraversal(loop, stripContours, toolR);
      const moves: Move[] = [];
      let prevStart: Pt | null = null;
      for (let i = 0; i < stripContours.length; i++) {
        const lobe = stripContours[i]!;
        const start = segStart(lobe[0]);
        if (trav.linked[i]) {
          moves.push(mvFeed(start.x, start.y, zFlat));
        } else {
          if (prevStart) moves.push(mvRapid(prevStart.x, prevStart.y, clearanceZ));
          moves.push(mvRapid(start.x, start.y, clearanceZ));
          moves.push(mvFeed(start.x, start.y, zFlat));
        }
        moves.push(...contourMoves(lobe, zFlat, zFlat));
        prevStart = start;
      }
      if (prevStart) moves.push(mvRapid(prevStart.x, prevStart.y, clearanceZ));
      entries.push({
        operation: "vcarve",
        layer: layer.layer,
        tool_id: tool.id,
        feed_mm_s: tool.feed_mm_s,
        plunge_mm_s: tool.plunge_mm_s,
        spindle_rpm: tool.spindle_rpm,
        pass: { kind: "finish", stepdown_index: null },
        z_mm: null,
        z_top_mm: r3(zTop),
        z_bottom_mm: r3(zFlat),
        tabs: null,
        moves,
        skipped: [],
        notes: [flatTool
          ? `v-bit ${angleDeg}° dia ${tool.dia_mm} mm; flat strip contours at max depth ${r3(hMax)} mm, step ${r3(step)} mm (<= 0.05 mm ridge), ${stripContours.length} passes linked at depth (${trav.plunges} ${trav.plunges === 1 ? "entry" : "entries"}); clears the band the flat endmill cannot reach`
          : `v-bit ${angleDeg}° dia ${tool.dia_mm} mm; flat contours at max depth ${r3(hMax)} mm, step ${r3(step)} mm (<= 0.05 mm ridge, <= 0.10 mm at the medial axis), ${stripContours.length} passes linked at depth (${trav.plunges} ${trav.plunges === 1 ? "entry" : "entries"}); no flat endmill — contour-parallel clearing of the whole flat`],
      });
    }
    if (flatLines.length) {
      emitRaster(
        flatLines,
        flatTool ? flatTool.id : tool.id,
        flatTool ? flatTool.feed_mm_s : tool.feed_mm_s,
        flatTool ? flatTool.plunge_mm_s : tool.plunge_mm_s,
        flatTool ? flatTool.spindle_rpm : tool.spindle_rpm,
        flatTool
          ? `flat endmill ${flatTool.dia_mm} mm; flat clearing at max depth ${r3(hMax)} mm, stepover ${r3(flatTool.stepover_mm)} mm, ${flatLines.length} lines${flatLobes.length ? "; V-bit strip contours cut the band the endmill cannot reach" : "; no boundary pass — flat region boundary unrecovered, endmill raster covers the flat"}`
          : `v-bit ${angleDeg}° dia ${tool.dia_mm} mm; flat supplement raster at max depth ${r3(hMax)} mm, step ${r3(step)} mm (<= 0.05 mm ridge), ${flatLines.length} lines; covers the flat region the contour family cannot reach`,
        flatInset,
      );
    }
  }
  return entries;
}

// ---------------------------------------------------------------- facing (B16)
// A facing layer is a pocket over the part's outer outline, from
// the stock top down to the part top — it clears the stock the
// part does not occupy. It is cleared by a ZIGZAG RASTER, not by
// the pocket's concentric rings: the ring march's inward offset
// self-intersects on any outline with a pinch (eight_parts P01
// and kookabus P02 both stop at the fourth ring, d=-10.795, and
// leave the interior uncut — the sim catches it), and a ring
// march can never clear an outline whose offset splits. A raster
// needs no offset at all: horizontal lines spaced one stepover
// apart span the outline's bbox, and on each line the cuttable
// runs are found by sampling (0.5 mm) — a sample is cuttable
// iff it lies inside the outer polygon, at least a tool radius
// from every wall (the exact distance, so arcs are honoured),
// and clear of every island (outside it and a tool radius from
// its wall). Consecutive cuttable samples merge into runs. A
// run's endpoints are cuttable samples, so the tool disc never
// crosses a wall. The raster is Z-independent (computed once
// per outer loop, reused at every level), the entries mirror
// the pocket's shape (rough, one per stepdown level, no tabs,
// no finish variant — the facing cut has no walls to finish
// and nothing to hold down), and the planner orders a part's
// facing entry before every other entry of that part
// (order_entries), so a pocket/drill/profile never feeds
// through uncleared stock.
//
// Hostile-input guard (v426facingrasterguard, facingngridceil
// §4 residual): stepover 0/tiny made the grid loop unbounded
// (n = ceil(h/0) = Infinity), dia<=0 resolved stepover<=0
// the same way, toolR<=0/NaN flew runs reaching the wall
// (disc crosses it), and runsAt sampled 0.5 mm over an
// unbounded outline width — all hangs or invented geometry
// from a stored/hand-edited plan. Refusal, never a guessed
// tool (bad_stepdown precedent): facingRaster returns []
// (estimator facingLineYs guard lockstep) and buildFacing
// fails named before any contour flies. Caps are generous
// vs production (five-job facing: dia 6.35-12.7, stepover
// 2.54-5.08, outline <=139x105.5 mm): outline width/height
// <= 10000 mm (plausibleBbox precedent), grid ratio
// h/stepover <= 100000 (facingngridceil estimator cap), and
// sampled points (grid+boundary+edge lines) x (width/0.5+1)
// x (1+islands) <= 4,000,000 — the runsAt work bound, so a
// legit tiny stepover (0.01 mm on 80x40) still flies while
// the unbounded forms refuse. An empty outline is not a
// refusal (unchanged []); a legit tool-too-large outline
// still records its tool_too_large skip.
function facingRasterRefusal(
  outer: PocketGeom["outers"][number], toolR: number, stepover: number,
): string | null {
  if (typeof toolR !== "number" || !Number.isFinite(toolR) || toolR <= 0) {
    return `tool radius ${toolR} mm is not a positive finite number`;
  }
  if (typeof stepover !== "number" || !Number.isFinite(stepover) || stepover <= 0) {
    return `stepover ${stepover} mm is not a positive finite number`;
  }
  if (!outer.pts.length) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of outer.pts) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  const w = x1 - x0;
  const h = y1 - y0;
  if (!Number.isFinite(w) || !Number.isFinite(h)) {
    return `outline bbox ${w}x${h} mm is not finite`;
  }
  if (w > 10000 || h > 10000) {
    return `outline ${w}x${h} mm exceeds the 10000 mm facing bound`;
  }
  if (h / stepover > 100000) {
    return `facing grid ${h} mm / stepover ${stepover} mm exceeds 100000 lines`;
  }
  const edgeYs = new Set<number>();
  const collectEdges = (loop: { segs: { kind: string; p1?: { x: number; y: number }; p2?: { x: number; y: number } }[] }) => {
    for (const s of loop.segs) {
      if (s.kind !== "line" || !s.p1 || !s.p2) continue;
      if (Math.abs(s.p1.y - s.p2.y) < 1e-9) edgeYs.add(Math.round(s.p1.y * 1e6) / 1e6);
    }
  };
  collectEdges(outer.loop);
  for (const isl of outer.islands) collectEdges(isl.loop);
  const linesEst = Math.ceil(h / stepover) + 1 + 2 + 2 * edgeYs.size;
  const sampled = linesEst * (Math.floor(w / 0.5) + 1) * (1 + outer.islands.length);
  if (sampled > 4000000) {
    return `facing raster sampling ${sampled} points exceeds the 4000000 bound (outline ${w}x${h} mm, stepover ${stepover} mm)`;
  }
  return null;
}
export function facingRaster(
  outer: PocketGeom["outers"][number], toolR: number, stepover: number,
): { y: number; runs: [number, number][] }[] {
  if (facingRasterRefusal(outer, toolR, stepover)) return [];
  const pts = outer.pts;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  const keep = (x: number, y: number): boolean => {
    const p = { x, y };
    if (!pointInLoop(p, pts)) return false;
    if (distToLoopExact(p, outer.loop) < toolR - 0.01) return false;
    for (const isl of outer.islands) {
      if (pointInLoop(p, isl.pts)) return false;
      if (distToLoopExact(p, isl.loop) < toolR - 0.01) return false;
    }
    return true;
  };
  const lines: { y: number; runs: [number, number][] }[] = [];
  const step = 0.5;
  // Runs at a given y, with endpoints snapped outward to the
  // keep() boundary (bisection) so the tool disc reaches the
  // outline instead of stopping up to one sample short of it
  // (the 0.5 mm sampling left up to a 0.5 mm strip uncut at
  // each side — the facing validator caught it).
  const snapLeft = (x: number, y: number): number => {
    let lo = Math.max(x0, x - step);
    let hi = x;
    if (keep(lo, y)) return lo;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2;
      if (keep(mid, y)) hi = mid;
      else lo = mid;
    }
    return hi;
  };
  const snapRight = (x: number, y: number): number => {
    let lo = x;
    let hi = Math.min(x1, x + step);
    if (keep(hi, y)) return hi;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2;
      if (keep(mid, y)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const runsAt = (y: number): [number, number][] => {
    const runs: [number, number][] = [];
    let runStart: number | null = null;
    let prevX = x0;
    for (let x = x0; x <= x1 + 1e-9; x += step) {
      const ok = keep(x, y);
      if (ok && runStart === null) runStart = x;
      if (!ok && runStart !== null) {
        runs.push([runStart, prevX]);
        runStart = null;
      }
      prevX = x;
    }
    if (runStart !== null) runs.push([runStart, prevX]);
    return runs.map(([a, b]) => [snapLeft(a, y), snapRight(b, y)] as [number, number]);
  };
  const n = Math.max(0, Math.ceil((y1 - y0) / stepover));
  for (let k = 0; k <= n; k++) {
    const y = Math.min(y0 + k * stepover, y1);
    const runs = runsAt(y);
    if (runs.length) lines.push({ y, runs });
  }
  // Boundary lines: the quantized grid (lines at y0 + k*stepover)
  // can leave the tool disc up to a stepover short of the outline
  // at the first/last line — the first kept line is the first grid
  // line whose centre clears the tool radius, up to a stepover
  // inside the inset. Add the inset-boundary lines so the disc
  // reaches the outline (keep() still clips them to the loop and
  // islands). Skip a boundary line a kept line already covers
  // within a hair (its disc already reaches the outline).
  const yBot = y0 + toolR;
  const yTop = y1 - toolR;
  if (lines.length === 0 || lines[0]!.y > yBot + 0.05) {
    const runs = runsAt(yBot);
    if (runs.length) lines.unshift({ y: yBot, runs });
  }
  if (lines.length === 0 || lines[lines.length - 1]!.y < yTop - 0.05) {
    const runs = runsAt(yTop);
    if (runs.length) lines.push({ y: yTop, runs });
  }
  // Interior horizontal edges: the quantized grid + the two
  // boundary lines cover the OUTER top/bottom, but a concave
  // edge (an L-notch, an island's top/bottom) falls between
  // grid lines, and the lines on either side are both too far
  // away — their discs do not meet across the edge, leaving a
  // strip along it uncut (eight_parts P01: a 1.27 mm strip along
  // the L's inner edge, 46 mm² at full facing depth). Add an
  // inset line on each side of every horizontal line segment
  // (outer loop + islands); keep() drops the side that lies in
  // empty space and clips the line to the valid runs. Lines are
  // re-sorted into Y order for the zigzag traversal.
  const edgeYs = new Set<number>();
  const collectEdges = (loop: { segs: { kind: string; p1?: { x: number; y: number }; p2?: { x: number; y: number } }[] }) => {
    for (const s of loop.segs) {
      if (s.kind !== "line" || !s.p1 || !s.p2) continue;
      if (Math.abs(s.p1.y - s.p2.y) < 1e-9) edgeYs.add(Math.round(s.p1.y * 1e6) / 1e6);
    }
  };
  collectEdges(outer.loop);
  for (const isl of outer.islands) collectEdges(isl.loop);
  const hasLineNear = (y: number): boolean => lines.some((l) => Math.abs(l.y - y) <= 0.05);
  for (const ey of edgeYs) {
    for (const y of [ey + toolR, ey - toolR]) {
      if (y < y0 - 1e-9 || y > y1 + 1e-9) continue;
      if (hasLineNear(y)) continue;
      const runs = runsAt(y);
      if (runs.length) lines.push({ y, runs });
    }
  }
  lines.sort((a, b) => a.y - b.y);
  return lines;
}

function buildFacing(layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart, clearanceZ: number, stockTop: number, loops: Loop[]): ToolpathEntry[] {
  // Malformed kinds refuse (v426malformedkindgen), as in
  // buildDrill: facing never reads the profile, so malformed
  // kinds flew as a flat disc. Valid floor-radius-zero kinds
  // refuse too (v426wrongopkindgen); flat-at-tip kinds are
  // unchanged — the raw-stepdown decision below stands.
  validatePlanTool(tool, "facing");
  const zTop = stockTop;
  const zBot = part.top_z;
  // Hostile tool refusal (v426facingrasterguard): a stored/
  // hand-edited plan naming dia<=0/non-finite hung the raster
  // (stepover fallback dia*0.4 <= 0) or flew an expanded
  // contour outside the outline (offsetLoop by -toolR > 0).
  // Refuse named before any geometry; stepover<=0/NaN with a
  // legit dia keeps the dia*0.4 fallback below.
  if (typeof tool.dia_mm !== "number" || !Number.isFinite(tool.dia_mm) || tool.dia_mm <= 0) {
    fail("facing_raster_refused", `facing ${layer.layer}: tool ${tool.id} dia_mm ${tool.dia_mm} is not a positive finite number`);
  }
  const toolR = tool.dia_mm / 2;
  const stepover = tool.stepover_mm > 0 ? tool.stepover_mm : tool.dia_mm * 0.4;
  if (typeof stepover !== "number" || !Number.isFinite(stepover) || stepover <= 0) {
    fail("facing_raster_refused", `facing ${layer.layer}: tool ${tool.id} stepover ${stepover} mm is not a positive finite number`);
  }
  const geom = pocketGeometry(loops);
  for (const o of geom.outers) {
    const refusal = facingRasterRefusal(o, toolR, stepover);
    if (refusal) fail("facing_raster_refused", `facing ${layer.layer}: ${refusal} (tool ${tool.id})`);
  }
  const entries: ToolpathEntry[] = [];
  const skipped = [...geom.skipped];
  // Raster sets are Z-independent: compute once per outer loop.
  const rasterSets = geom.outers.map((o) => ({ outer: o, lines: facingRaster(o, toolR, stepover) }));
  for (const rs of rasterSets) {
    if (!rs.lines.length) {
      skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "tool_too_large", detail: `no raster line fits inside the outline at wall offset ${toolR.toFixed(3)} mm (tool ${tool.id})` });
    }
  }
  // Raw stepdown, deliberately NOT toolEffectiveStepdownMm
  // (v426bullfacingclamp decision pin): the XY above is
  // Z-independent and zLevels lands the last level exactly on
  // zBot, so the final planar pass sets the cut envelope at any
  // stepdown — a bull-nose torus rim at the outline (heightAt(R)
  // = rc) is final-level geometry a clamp cannot change, only
  // the level count. estFacing mirrors this raw stepdown.
  const levels = zLevels(zTop, zBot, tool.stepdown_mm);
  if (!levels.length) {
    skipped.push({ loop: -1, reason: "zero_depth", detail: `facing ${layer.layer} has no depth (top ${zTop} bottom ${zBot})` });
  }
  levels.forEach((levelZ, li) => {
    const entry: ToolpathEntry = {
      operation: "facing", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: li }, z_mm: r3(levelZ), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [], notes: [],
    };
    if (li === 0) entry.skipped.push(...skipped);
    // Traversal: zigzag. Lines in Y order; the direction
    // alternates per line so consecutive lines connect at the
    // same end. A run is a feed at depth. Between runs the tool
    // feeds at depth when the connect path stays a tool radius
    // from every wall (sample-checked at 0.5 mm) — the usual
    // case, between consecutive lines at the same end — and
    // retracts to clearance and re-enters when it does not
    // (the jump across a bay or island between runs on one
    // line, or a wall that bulges between two lines). A feed
    // between two closed rings at depth is safe only when the
    // path is wall-clear; the sample check is that test.
    let cur: Pt | null = null; // XY at depth (levelZ)
    const enterFromClearance = (start: Pt) => {
      if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
      entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
      entry.moves.push(mvFeed(start.x, start.y, levelZ));
      cur = start;
    };
    const connectSafe = (from: Pt, to: Pt, outer: PocketGeom["outers"][number]): boolean => {
      const d = dist(from, to);
      const n = Math.max(1, Math.ceil(d / 0.5));
      for (let i = 0; i <= n; i++) {
        const p = { x: from.x + (to.x - from.x) * (i / n), y: from.y + (to.y - from.y) * (i / n) };
        if (!pointInLoop(p, outer.pts)) return false;
        if (distToLoopExact(p, outer.loop) < toolR - 0.005) return false;
        for (const isl of outer.islands) {
          if (pointInLoop(p, isl.pts)) return false;
          if (distToLoopExact(p, isl.loop) < toolR - 0.005) return false;
        }
      }
      return true;
    };
    for (const rs of rasterSets) {
      // Contour pass: a single inset contour (offset by toolR)
      // per outer loop and per island, cut at this level before
      // the raster. The raster's straight lines cannot hug a
      // curved wall: near a circle's top/bottom the disc leaves
      // crescent strips along the wall (eight_parts P06: 39.8 mm²
      // at full facing depth, the largest residual). The contour's
      // disc sweeps the wall itself, so the perimeter is cleared
      // and the raster only has to fill the interior. A contour
      // whose offset vanishes or splits (a pinch narrower than
      // 2·toolR) is skipped and recorded — the raster still covers
      // the interior. (One contour, not a ring march: the march
      // self-intersects on pinches — see the facing comment above
      // — but a single outermost offset has no march to fail.)
      const contours: Seg[][] = [];
      // Corner wedge (V4.14 facing corner wedge): the contour
      // takes a round join at convex corners — the tool centre
      // swings around the vertex on an arc of radius toolR, so
      // the disc clears the wedge a miter leaves (2.16 mm² per
      // 90° corner at EM6.35). The arc's centre path stays inside
      // the outline; the disc necessarily overlaps the walls
      // while swinging, but the contour cuts at or above the part
      // top, so it removes stock above the part top, never the
      // wall below (the sim validator is the arbiter — check B).
      // Only the facing contour takes an inward round join: a
      // round join on a pocket ring or profile would cut into
      // the wall, so those keep the miter (offsetLoop's default).
      // A rounded corner smaller than the tool (arc radius <
      // toolR ≤ 2×arc radius) takes the vanished-arc swing
      // around the arc centre instead (v426p02facing — the
      // kookabus P02 r4/EM9.53 crescent); same opt-in.
      const outerOff = offsetLoop(rs.outer.loop, -toolR, { join: "round" });
      if (outerOff) contours.push(outerOff);
      else if (li === 0) entry.skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "contour_offset_vanished", detail: `facing contour offset ${toolR.toFixed(3)} mm vanished (tool ${tool.id}); raster only` });
      for (const isl of rs.outer.islands) {
        const islOff = offsetLoop(isl.loop, toolR);
        if (islOff) contours.push(islOff);
        else if (li === 0) entry.skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "island_contour_vanished", detail: `facing island contour offset ${toolR.toFixed(3)} mm vanished (tool ${tool.id}); raster only` });
      }
      for (const contour of contours) {
        const start = segStart(contour[0]);
        enterFromClearance(start);
        entry.moves.push(...contourMoves(contour, levelZ, levelZ));
        cur = lastXY(entry.moves);
      }
    }
    for (const rs of rasterSets) {
      let dir = 1; // 1: left->right, -1: right->left
      for (const line of rs.lines) {
        const runs = dir === 1 ? line.runs : [...line.runs].reverse().map(([a, b]) => [b, a] as [number, number]);
        for (const [rx0, rx1] of runs) {
          const start: Pt = { x: rx0, y: line.y };
          const end: Pt = { x: rx1, y: line.y };
          if (!cur) {
            enterFromClearance(start);
          } else if (cur.x === start.x && cur.y === start.y) {
            // already there
          } else if (connectSafe(cur, start, rs.outer)) {
            entry.moves.push(mvFeed(start.x, start.y, levelZ));
          } else {
            enterFromClearance(start);
          }
          entry.moves.push(mvFeed(end.x, end.y, levelZ));
          cur = end;
        }
        dir = -dir;
      }
    }
    // End at clearance (the next operation's first rapid must not
    // be a diagonal from depth — see the pocket's final retract).
    if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
    // A level that cuts nothing carries the layer-level skips too —
    // same rule as buildPocket (V4.24 slice 2): without them it is
    // an empty op with no recorded reason and the job validator
    // refuses it. Level 0 already carries them (above).
    if (entry.moves.length === 0 && li !== 0) entry.skipped.push(...skipped);
    entries.push(entry);
  });
  // No levels at all (zero depth — the stock top IS the part top,
  // which B7 makes the normal case for the tallest cut part): emit
  // one zero-move entry carrying the skip record, so the layer is
  // recorded as skipped rather than vanishing. Without it the job
  // validator refuses the plan layer ("no operations and no
  // recorded skip") and the rest of the job never cuts.
  if (!entries.length) {
    entries.push({
      operation: "facing", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: 0 }, z_mm: r3(zBot), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [...skipped], notes: [],
    });
  }
  return entries;
}

// ---------------------------------------------------------------- profiles
// Distribute a layer's tab count across its loops by perimeter share
// (remainder to the longest loop; a loop too short to hold a tab
// with a gap between tabs gets none). Returns per-loop tab counts
// that sum to the layer count whenever the total perimeter can hold
// them, else as many as fit.
function distributeTabs(perims: number[], count: number, length: number): number[] {
  const total = perims.reduce((a, b) => a + b, 0);
  const out = perims.map((p) => {
    if (total <= 0) return 0;
    let n = Math.round((count * p) / total);
    const maxFit = Math.floor(p / (length * 1.5));
    return Math.max(0, Math.min(n, maxFit));
  });
  let placed = out.reduce((a, b) => a + b, 0);
  // Fix the total up/down on the longest loop (within its capacity).
  const order = perims.map((p, i) => i).sort((a, b) => perims[b] - perims[a]);
  for (const i of order) {
    if (placed >= count) break;
    const maxFit = Math.floor(perims[i] / (length * 1.5));
    const add = Math.min(count - placed, maxFit - out[i]);
    if (add > 0) { out[i] += add; placed += add; }
  }
  for (const i of order) {
    if (placed <= count) break;
    const cut = Math.min(placed - count, out[i]);
    out[i] -= cut; placed -= cut;
  }
  return out;
}

function buildProfile(layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart, clearanceZ: number, loops: Loop[], keepOut: LeadInKeepOut[] = [], grain?: GrainDirection | null, capSurfaces: TabCapSurface[] = [], commonlineTrim: CommonLineRecord | null = null, clamps: { id: string; x: number; y: number; w: number; d: number }[] = []): ToolpathEntry[] {
  refuseWrongOpPocketProfile(tool, "profile");
  const zTop = part.top_z - layer.start_depth;
  const zBot = part.top_z - layer.start_depth - layer.cut_depth;
  const toolR = tool.dia_mm / 2;
  // Bull-nose (V4.17): the rough stepdown is clamped to >= rc so no
  // torus ridge survives below the finish's reach (see
  // toolEffectiveStepdownMm). Flat tools: unchanged.
  const stepdown = toolEffectiveStepdownMm(tool);
  // Tabs only make sense when the tab height sits below the cut
  // top: a tab thicker than the cut would ride above the stock and
  // there is nothing to leave. (No reference job hits this; it is
  // a guard, not a behaviour change for real plans.)
  const useTabs = !!plan.tabs && zBot + plan.tabs.thickness_mm < zTop;
  const tabThick = useTabs ? plan.tabs!.thickness_mm : 0;
  // A stored/hand plan's tab count is read unvalidated, so
  // apply tabsForLayer's rule here too
  // (v426fractionaltabcount): round to the nearest integer
  // (0.5 -> 1), hostile negative/non-finite -> 0. A
  // fractional per-loop count centred the last span on the
  // loop end, where the clamp halved/filtered it and the
  // bottom pass flew the diagonal. Integer counts are
  // unchanged; the stored record is never rewritten.
  const tabCount = useTabs && Number.isFinite(plan.tabs!.count)
    ? Math.max(0, Math.round(plan.tabs!.count))
    : 0;
  const isThroughCut = /THROUGH_CUT/.test(layer.layer);
  const entries: ToolpathEntry[] = [];
  const skipped: ToolpathEntry["skipped"] = [];
  // One contour per closed loop: outward by tool radius for an outer
  // profile, inward by tool radius for a through-cut (a hole).
  // Outer profiles traverse CW (climb); through-cuts CCW — the
  // layer default. A loop whose critical edges run with the grain
  // takes the favored (conventional) direction instead (V4.21c).
  type Contour = { segs: Seg[]; perim: number; loopIndex: number };
  const contours: Contour[] = [];
  // Per-loop cut direction (V4.21c), decided per source loop from
  // its own outline; the finish pass is the same loop's wall cut,
  // so it takes the same decision. The record's loop is the source
  // loop index.
  const layerDefault: CutDirection = plan.cut_direction ?? "climb";
  const loopDirs = new Map<number, { direction: CutDirection; grain_aligned: boolean; long_axis: "x" | "y" | null }>();
  loops.forEach((loop, li) => { if (loop.closed) loopDirs.set(li, decideLoopCutDirection(loop, grain, layerDefault)); });
  const dirsFor = (indices: number[]): LoopCutDirection[] | undefined => {
    if (grain == null) return undefined;
    const recs = [...new Set(indices)].sort((a, b) => a - b)
      .map((li) => {
        const d = loopDirs.get(li)!;
        return { loop: li, direction: d.direction, grain_aligned: d.grain_aligned, long_axis: d.long_axis };
      });
    return recs.length ? recs : undefined;
  };
  // Tear-out risk (V4.21e): one record per flagged source loop,
  // same indices and conditional emission as dirsFor — undefined
  // when no grain is recorded or no loop flags, so the key stays
  // absent on those entries.
  const risksFor = (indices: number[]): LoopTearOutRisk[] | undefined => {
    if (grain == null) return undefined;
    const recs = [...new Set(indices)].sort((a, b) => a - b)
      .map((li) => decideLoopTearOutRisk(li, loops[li]!, grain, loopDirs.get(li)!.direction))
      .filter((r): r is LoopTearOutRisk => r !== null);
    return recs.length ? recs : undefined;
  };
  const allowance = plan.allowance_mm > 0 ? plan.allowance_mm : 0;
  // Profile lead-in/out (v428leadinout): a layer
  // carrying est.leadinout flies tangent lead arcs +
  // overlap with the recorded endmill only. Hostile
  // record / tool substitution / allowance finish /
  // common-line trim / through-cut refuse by name —
  // never a guessed start or a double-flown wall.
  let leadRec: LeadInOutRecord | null = null;
  if ((layer.est as { leadinout?: unknown } | undefined)
        ?.leadinout !== undefined) {
    const checked = validateLeadInOutRecord(
      (layer.est as { leadinout?: unknown }).leadinout);
    if ("error" in checked) {
      fail("leadinout_record_missing",
        `leadinout layer ${layer.layer} carries no usable est.leadinout record (${checked.error}) — refusing to guess the tangent lead arcs; re-plan from the STEP`);
    }
    leadRec = checked.record;
    if (tool.kind !== "endmill" ||
        Math.abs(tool.dia_mm - leadRec.tool_dia_mm) > 0.05) {
      fail("leadinout_tool_mismatch",
        `leadinout layer ${layer.layer} was classified for a recorded endmill dia ${leadRec.tool_dia_mm} mm, plan tool ${tool.id} is ${tool.kind} dia ${tool.dia_mm} mm — remedy: record the profile endmill in config leadinout.dia_mm or the tool crib, never substitute`);
    }
    if (isThroughCut || allowance > 0 || commonlineTrim !== null) {
      fail("leadinout_plan_mismatch",
        `leadinout layer ${layer.layer} is ${isThroughCut ? "a through-cut" : allowance > 0 ? `an allowance finish (${allowance} mm)` : "common-line trimmed"} — tangent lead arcs fly the closed outer profile only, never double-flown; remedy: drop the allowance/commonline or re-plan without leadinout.fly`);
    }
    if (Math.abs(layer.cut_depth - leadRec.depth_mm) > 0.05 ||
        Math.abs(layer.start_depth) > 0.05) {
      fail("leadinout_record_mismatch",
        `leadinout layer ${layer.layer} start/cut ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${leadRec.depth_mm} mm — re-plan from the STEP`);
    }
  }
  // Onion-skin holding (v428onionskin): a layer
  // carrying est.onionskin flies the profile pass to
  // the measured skin, tabs replaced, sever last at
  // full depth, recorded endmill only. Hostile
  // record / tool substitution / tabs also planned /
  // lead-in/out also recorded / allowance / common-
  // line trim / through-cut refuse by name — never
  // both silently, never a guessed skin.
  let onionRec: OnionSkinRecord | null = null;
  if ((layer.est as { onionskin?: unknown } | undefined)
        ?.onionskin !== undefined) {
    const checked = validateOnionSkinRecord(
      (layer.est as { onionskin?: unknown }).onionskin);
    if ("error" in checked) {
      fail("onionskin_record_missing",
        `onionskin layer ${layer.layer} carries no usable est.onionskin record (${checked.error}) — refusing to guess the skin/sever depths; re-plan from the STEP`);
    }
    onionRec = checked.record;
    if (tool.kind !== "endmill" ||
        Math.abs(tool.dia_mm - onionRec.tool_dia_mm) > 0.05) {
      fail("onionskin_tool_mismatch",
        `onionskin layer ${layer.layer} was classified for a recorded endmill dia ${onionRec.tool_dia_mm} mm, plan tool ${tool.id} is ${tool.kind} dia ${tool.dia_mm} mm — remedy: record the profile endmill in config onionskin.dia_mm or the tool crib, never substitute`);
    }
    if (isThroughCut || allowance > 0 || commonlineTrim !== null ||
        leadRec !== null) {
      fail("onionskin_plan_mismatch",
        `onionskin layer ${layer.layer} is ${isThroughCut ? "a through-cut" : allowance > 0 ? `an allowance finish (${allowance} mm)` : commonlineTrim !== null ? "common-line trimmed" : "also lead-in/out recorded"} — onion skin flies the closed outer profile only, never double-flown; remedy: drop the allowance/commonline/leadinout or re-plan without onionskin.fly`);
    }
    if (plan.tabs) {
      fail("onionskin_tabs_conflict",
        `onionskin layer ${layer.layer} also plans tabs (count ${plan.tabs.count}) — onion skin replaces tabs, never both silently; remedy: re-plan so the planner nulls tabs for the onionskin layer, or drop onionskin.fly and keep the tabbed profile`);
    }
    if (Math.abs(layer.cut_depth - onionRec.depth_mm) > 0.05 ||
        Math.abs(layer.start_depth) > 0.05) {
      fail("onionskin_record_mismatch",
        `onionskin layer ${layer.layer} start/cut ${layer.start_depth}/${layer.cut_depth} mm do not match the record depth ${onionRec.depth_mm} mm — re-plan from the STEP`);
    }
  }
  const onionNote = onionRec
    ? `onionskin holding: profile pass stops at skin ` +
      `${onionRec.skin_mm} mm above stock bottom (profile ` +
      `depth ${onionRec.profile_depth_mm} mm of ` +
      `${onionRec.depth_mm} mm, perimeter ` +
      `${onionRec.perimeter_mm} mm), tabs replaced, sever ` +
      `pass last at full depth ${onionRec.sever_depth_mm} mm, ` +
      `recorded endmill dia ${onionRec.tool_dia_mm} mm`
    : "";
  loops.forEach((loop, li) => {
    if (!loop.closed) { skipped.push({ loop: li, reason: "open_loop", detail: `loop ${li} did not close during assembly` }); return; }
    // A through-cut climbs CCW (the offset as emitted) and an outer
    // profile climbs CW (reversed); a grain-aligned loop cuts
    // conventional instead (V4.21c) — the reversal flips.
    const climb = loopDirs.get(li)!.direction === "climb";
    if (isThroughCut) {
      // A through-cut is a hole: the toolpath sits INSIDE the
      // design outline, so the disc's edge is tangent to the outline
      // and never crosses into the part. The centred path (offset 0)
      // made the window oversized by one tool diameter and gouged
      // the part around it — machined stock_oopsie 2845.3 mm³,
      // eight_parts P04/P06 (F10, Nov 29 2026). A hole narrower than
      // the tool has no inward offset at all: skip it as
      // tool_too_large, never centre it.
      // B24 overcut (V4.24 slice 11): when the planner assigns a
      // too-wide tool with a deliberate overcut, the tool runs down
      // the slot centreline -- the inward offset is toolR - overcut
      // (plus the 0.01 mm centreline nudge, as in buildPocket), NOT
      // the full tool radius. The offset stays strictly above 0
      // (overcut < toolR always), so the F10 rule still holds: the
      // tool never centres. Without the overcut the planner's
      // promise ("the generator centres the tool on the slot") was
      // never generated -- kookabus P02's EM1.59 at overcut 0.075
      // skipped all four loops while the plan charged 2505 s.
      // But an empty offset is NOT always "too small": offsetLoopAll
      // also gives up when the loop pinches at a neck narrower
      // than the tool diameter AND no lobe survives trimming —
      // the offset region splits into lobes and the offsetter
      // returns those (kookabus P02 loops 0/2: 0.01 mm waists;
      // P02 loop 3 / P03 loop 0: 0.36/0.40 mm necks vs a 0.50 mm
      // tool — measured Dec 1 2026; the trimming offsetter
      // recovers the lobes, V4.14 follow-up). When no lobe
      // survives trimming the loop is offset_failed, not
      // tool_too_large: the hole is bigger than the tool, it is
      // the pinch that defeats the offset (see
      // docs-v3/offset_spike.md known limits). The bbox test
      // separates the two: a hole whose smallest dimension is
      // under the tool diameter genuinely cannot fit the tool.
      const overcut = plan.overcut_mm_per_side ?? 0;
      const wallOff = toolR + allowance - overcut - (overcut > 0 ? 0.01 : 0);
      const offs = offsetLoopAll(cleanLoop(loop), -wallOff);
      if (!offs.length) {
        const pts = loopPoints(loop);
        const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
        const minDim = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
        if (minDim < 2 * toolR) {
          skipped.push({ loop: li, reason: "tool_too_large", detail: `inward offset by ${wallOff.toFixed(3)} mm vanished (hole ${minDim.toFixed(2)} mm across, narrower than the ${tool.dia_mm} mm tool)` });
        } else {
          skipped.push({ loop: li, reason: "offset_failed", detail: `inward offset by ${wallOff.toFixed(3)} mm produced no cuttable lobe (loop pinches at a neck narrower than the ${tool.dia_mm} mm tool; the trimming offsetter recovers lobes where any survive — see docs-v3/offset_spike.md known limits)` });
        }
        return;
      }
      // Perim on the actual traversal: flown length is
      // direction-dependent across a gap (the chord/shifted arc
      // flown reversed differs), where the seg-sum was not.
      for (const off of offs) { const segs = canonicalContour(climb ? off : reverseContour(off)); contours.push({ segs, perim: contourLength(segs), loopIndex: li }); }
    } else {
      // Outer profile: the rough contour sits toolR + allowance
      // outside the wall, leaving the allowance for the finish
      // entry (offset exactly toolR) — mirroring the through-cut
      // rough above. Offsetting by toolR alone (the pre-fix
      // behaviour) cut the allowance away on the rough pass and
      // made the finish entry an exact duplicate of the rough
      // contour (roughfinish §4.2, v426outerrough). The planner
      // never emits a profile allowance, so allowance > 0 here
      // is a stored/hand-written plan; allowance 0 is unchanged.
      const offs = offsetLoopAll(cleanLoop(loop), toolR + allowance);
      if (!offs.length) { skipped.push({ loop: li, reason: "offset_failed", detail: `outward offset by ${(toolR + allowance).toFixed(3)} mm (tool radius + allowance) failed (see docs-v3/offset_spike.md known limits)` }); return; }
      for (const off of offs) { const segs = canonicalContour(climb ? reverseContour(off) : off); contours.push({ segs, perim: contourLength(segs), loopIndex: li }); }
    }
  });
  // Outer profiles: rotate each contour to start at its farthest
  // (convex extreme) point, where the level-0 lead-in ramp lands
  // (see rotateLoopStart) — read from the canonical traversal, so
  // the tie pick does not rotate with the outline origin.
  // Through-cuts ramp along the slot from the canonical start.
  if (!isThroughCut && commonlineTrim === null && leadRec === null) {
    contours.forEach((c) => {
      const { p } = farthestPoint(c.segs);
      c.segs = rotateLoopStart(c.segs, p);
      c.perim = contourLength(c.segs);
    });
  }
  // Lead-in/out start (v428leadinout): rotate the
  // single offset contour to the measured start
  // (wall start + outward*toolR on the longest
  // straight edge) instead of the farthest corner.
  // Multiple contours / start not on the contour /
  // tangent or outward disagreeing with the record
  // refuse by name (ambiguous profile).
  const leadNote = leadRec
    ? `leadinout tangent lead-in/lead-out arcs radius ` +
      `${leadRec.lead_radius_mm} mm angle ${leadRec.lead_angle_deg} deg, ` +
      `overlap ${leadRec.overlap_mm} mm past start ` +
      `(${leadRec.start_mm[0]},${leadRec.start_mm[1]}), arc ` +
      `${leadRec.arc_length_mm} mm at level depth in the waste ` +
      `before wall contact, tangent deviation 0 deg vs generic ` +
      `radial ${leadRec.generic_tangent_deviation_deg.toFixed(1)} deg, ` +
      `recorded endmill dia ${leadRec.tool_dia_mm} mm`
    : "";
  // Outward normal from travel tangent + contour
  // orientation: CW contour outward is left of travel,
  // CCW outward is right of travel.
  const leadOutward = (segs: Seg[], tangent: Pt): Pt => {
    const area = areaOf(loopPoints({ segs }));
    return area < 0
      ? { x: -tangent.y, y: tangent.x }
      : { x: tangent.y, y: -tangent.x };
  };
  if (leadRec !== null) {
    if (contours.length !== 1) {
      fail("leadinout_ambiguous",
        `leadinout layer ${layer.layer} produced ${contours.length} offset contours — tangent lead arcs are measured on one closed outer profile only; remedy: remodel as a single closed profile or hand-cut`);
    }
    const c = contours[0]!;
    const target = {
      x: leadRec.start_mm[0] + leadRec.outward_mm[0] * toolR,
      y: leadRec.start_mm[1] + leadRec.outward_mm[1] * toolR,
    };
    c.segs = rotateLoopStart(c.segs, target);
    c.perim = contourLength(c.segs);
    const start = segStart(c.segs[0]!);
    if (dist(start, target) > 0.05) {
      fail("leadinout_start_mismatch",
        `leadinout layer ${layer.layer} offset contour start (${start.x.toFixed(2)},${start.y.toFixed(2)}) does not reach the measured start (${target.x.toFixed(2)},${target.y.toFixed(2)}) — refusing to guess the tangent point; re-plan from the STEP`);
    }
    // Offset contour perimeter = wall perimeter +
    // 2*pi*toolR (Steiner, outer parallel curve).
    const expectedPerim = leadRec.perimeter_mm + 2 * Math.PI * toolR;
    if (Math.abs(c.perim - expectedPerim) >
        0.5 + 0.01 * leadRec.perimeter_mm) {
      fail("leadinout_perimeter_mismatch",
        `leadinout layer ${layer.layer} offset contour perimeter ${c.perim.toFixed(2)} mm does not match the record perimeter ${leadRec.perimeter_mm} mm + 2*pi*tool radius (${expectedPerim.toFixed(2)} mm) — re-plan from the STEP`);
    }
    // Start is the midpoint of the straight edge:
    // both straight remainders of the offset contour
    // from the target must reach edge_length/2 (a
    // moved start near a corner fails by name).
    {
      const first = c.segs[0]!;
      const last = c.segs[c.segs.length - 1]!;
      const half = leadRec.edge_length_mm / 2;
      if (first.kind !== "line" || last.kind !== "line" ||
          segLength(first) < half - 0.05 ||
          segLength(last) < half - 0.05) {
        fail("leadinout_start_mismatch",
          `leadinout layer ${layer.layer} measured start (${leadRec.start_mm[0]},${leadRec.start_mm[1]}) is not the midpoint of a ${leadRec.edge_length_mm} mm straight edge on the offset contour — refusing to fly lead arcs into a corner; re-plan from the STEP`);
      }
    }
    const tangent = segTangentStart(c.segs[0]!);
    const outward = leadOutward(c.segs, tangent);
    if (Math.abs(tangent.x * leadRec.tangent_mm[0] +
          tangent.y * leadRec.tangent_mm[1]) < 0.99 ||
        outward.x * leadRec.outward_mm[0] +
          outward.y * leadRec.outward_mm[1] < 0.99) {
      fail("leadinout_start_mismatch",
        `leadinout layer ${layer.layer} contour tangent/outward at the measured start disagree with the record — refusing to fly a non-tangent lead arc; re-plan from the STEP`);
    }
    // Neighbour/clamp collision: sample both lead arcs
    // (lead-out at the overlap end) — the tool disc
    // must clear neighbour outlines and clamps in the
    // waste, else refuse by name (never cap the arc
    // silently into a non-tangent entry).
    const A = leadRec.lead_angle_deg * Math.PI / 180;
    const R = leadRec.lead_radius_mm;
    const arcPts = (S: Pt, tg: Pt, n: Pt, leadIn: boolean): Pt[] => {
      const pts: Pt[] = [];
      for (let i = 0; i <= 16; i++) {
        const th = A * i / 16;
        pts.push(leadIn
          ? { x: S.x + n.x * R * (1 - Math.cos(th)) - tg.x * R * Math.sin(th),
              y: S.y + n.y * R * (1 - Math.cos(th)) - tg.y * R * Math.sin(th) }
          : { x: S.x + n.x * R * (1 - Math.cos(th)) + tg.x * R * Math.sin(th),
              y: S.y + n.y * R * (1 - Math.cos(th)) + tg.y * R * Math.sin(th) });
      }
      return pts;
    };
    const partial = partialContour(c.segs, leadRec.overlap_mm);
    const endSeg = partial[partial.length - 1]!;
    const E = segEnd(endSeg);
    const tE = segTangentEnd(endSeg);
    const nE = leadOutward(c.segs, tE);
    const pts = [
      ...arcPts(start, tangent, outward, true),
      ...arcPts(E, tE, nE, false),
    ];
    for (const ko of keepOut.filter((k) => k.name !== part.name)) {
      for (const q of pts) {
        if (segKeepOutDist(q, q, ko) < toolR - 1e-9) {
          fail("leadinout_neighbour_collision",
            `leadinout layer ${layer.layer}: neighbour part ${ko.name} stands inside the tangent lead arc waste reach ${leadRec.waste_reach_mm} mm — move the parts apart, record a smaller lead radius/tool, or generic-profile the part`);
        }
      }
    }
    for (const cl of clamps) {
      const rect = {
        x0: cl.x - cl.w / 2, y0: cl.y - cl.d / 2,
        x1: cl.x + cl.w / 2, y1: cl.y + cl.d / 2,
      };
      for (const q of pts) {
        if (segRectDist(q, q, rect) < toolR - 1e-9) {
          fail("leadinout_clamp_collision",
            `leadinout layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands over the tangent lead arc — move the clamp out of the waste reach ${leadRec.waste_reach_mm} mm or generic-profile the part`);
        }
      }
    }
  }
  // Wrap one contour traversal in tangent lead-in/out
  // arcs + overlap (v428leadinout). Lead-in descends
  // zFrom -> zIn along the arc (at level depth before
  // wall contact); body + overlap are caller-built at
  // their z; lead-out exits flat at the overlap end z.
  const leadWrap = (
    c: Contour, zFrom: number, zIn: number,
    body: Move[], overlap: Move[], zOutEnd?: number,
  ): Move[] => {
    const rec = leadRec!;
    const A = rec.lead_angle_deg * Math.PI / 180;
    const R = rec.lead_radius_mm;
    const S = segStart(c.segs[0]!);
    const tg = segTangentStart(c.segs[0]!);
    const n = leadOutward(c.segs, tg);
    const P0 = {
      x: S.x + n.x * R * (1 - Math.cos(A)) - tg.x * R * Math.sin(A),
      y: S.y + n.y * R * (1 - Math.cos(A)) - tg.y * R * Math.sin(A),
    };
    // Arc centre S + n*R; cw when cross(-n, t) < 0.
    const cwIn = (-n.x) * tg.y - (-n.y) * tg.x < 0;
    const moves: Move[] = [
      mvRapid(P0.x, P0.y, clearanceZ),
      mvFeed(P0.x, P0.y, zFrom),
      mvArc(S.x, S.y, zIn,
        n.x * R * Math.cos(A) + tg.x * R * Math.sin(A),
        n.y * R * Math.cos(A) + tg.y * R * Math.sin(A), cwIn),
      ...body,
      ...overlap,
    ];
    const partial = partialContour(c.segs, rec.overlap_mm);
    const endSeg = partial[partial.length - 1]!;
    const E = segEnd(endSeg);
    const tE = segTangentEnd(endSeg);
    const nE = leadOutward(c.segs, tE);
    const P1 = {
      x: E.x + nE.x * R * (1 - Math.cos(A)) + tE.x * R * Math.sin(A),
      y: E.y + nE.y * R * (1 - Math.cos(A)) + tE.y * R * Math.sin(A),
    };
    const cwOut = (-nE.x) * tE.y - (-nE.y) * tE.x < 0;
    const zOut = zOutEnd ??
      (overlap.length ? overlap[overlap.length - 1]!.z : zIn);
    moves.push(mvArc(P1.x, P1.y, zOut, nE.x * R, nE.y * R, cwOut));
    return moves;
  };
  // Onion-skin contour checks (v428onionskin): one
  // closed outer contour whose offset perimeter and
  // bbox match the measured record, and no clamp
  // over the sever contour — else refuse by name.
  if (onionRec !== null) {
    if (contours.length !== 1) {
      fail("onionskin_ambiguous",
        `onionskin layer ${layer.layer} produced ${contours.length} offset contours — onion skin is measured on one closed outer profile only; remedy: remodel as a single closed profile or hand-cut`);
    }
    const c = contours[0]!;
    const expectedPerim = onionRec.perimeter_mm + 2 * Math.PI * toolR;
    if (Math.abs(c.perim - expectedPerim) >
        0.5 + 0.01 * onionRec.perimeter_mm) {
      fail("onionskin_perimeter_mismatch",
        `onionskin layer ${layer.layer} offset contour perimeter ${c.perim.toFixed(2)} mm does not match the record perimeter ${onionRec.perimeter_mm} mm + 2*pi*tool radius (${expectedPerim.toFixed(2)} mm) — re-plan from the STEP`);
    }
    const pts = c.segs.flatMap((s) => [segStart(s), segEnd(s)]);
    const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
    const bb = onionRec.bbox_mm;
    if (Math.abs(Math.min(...xs) - (bb[0] - toolR)) > 1.5 ||
        Math.abs(Math.max(...xs) - (bb[2] + toolR)) > 1.5 ||
        Math.abs(Math.min(...ys) - (bb[1] - toolR)) > 1.5 ||
        Math.abs(Math.max(...ys) - (bb[3] + toolR)) > 1.5) {
      fail("onionskin_bbox_mismatch",
        `onionskin layer ${layer.layer} offset contour bbox (${Math.min(...xs).toFixed(2)},${Math.min(...ys).toFixed(2)})-(${Math.max(...xs).toFixed(2)},${Math.max(...ys).toFixed(2)}) does not match the record bbox (${bb.join(",")}) expanded by tool radius — re-plan from the STEP`);
    }
    const samples = c.segs.flatMap((s) => {
      const a = segStart(s), b = segEnd(s);
      return [a, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, b];
    });
    for (const cl of clamps) {
      const rect = {
        x0: cl.x - cl.w / 2, y0: cl.y - cl.d / 2,
        x1: cl.x + cl.w / 2, y1: cl.y + cl.d / 2,
      };
      for (const q of samples) {
        if (segRectDist(q, q, rect) < toolR - 1e-9) {
          fail("onionskin_clamp_collision",
            `onionskin layer ${layer.layer}: clamp ${cl.id} at (${cl.x},${cl.y}) stands over the sever contour — move the clamp off the profile perimeter or tabbed-profile the part`);
        }
      }
    }
  }
  // Common-line trim (v428commonline): the shared
  // centreline segment of this profile's offset contour
  // is flown once by the COMMONLINE operation; remove
  // exactly that segment, leaving an open chain over
  // the remaining edges (tabs redistribute on the
  // chain). A contour with no such segment, or a stored
  // allowance finish that would re-fly it, refuses by
  // name — never a double-flown shared edge.
  if (commonlineTrim !== null) {
    if (allowance > 0) {
      fail("commonline_trim_allowance",
        `profile layer ${layer.layer}: allowance finish would re-fly the common-line shared segment — remedy: drop the allowance or re-plan without commonline.fly`);
    }
    // The offset contour's straight on the centreline
    // runs corner to corner: exactly the shared length
    // between the record endpoints (the corner arcs
    // stay with the remaining profile; the commonline
    // pass overshoots one radius past each end).
    const [fx0, fy0] = commonlineTrim.start_mm;
    const [fx1, fy1] = commonlineTrim.end_mm;
    for (const c of contours) {
      const idx = c.segs.findIndex((s) => {
        if (s.kind !== "line") return false;
        const len = Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
        if (Math.abs(len - commonlineTrim.shared_length_mm) > 0.05) return false;
        const ends = [
          Math.hypot(s.p1.x - fx0, s.p1.y - fy0) +
            Math.hypot(s.p2.x - fx1, s.p2.y - fy1),
          Math.hypot(s.p1.x - fx1, s.p1.y - fy1) +
            Math.hypot(s.p2.x - fx0, s.p2.y - fy0),
        ];
        return Math.min(...ends) < 0.05;
      });
      if (idx < 0) {
        fail("commonline_trim_missing",
          `profile layer ${layer.layer}: offset contour carries no segment on the common-line centreline (${fx0},${fy0})-(${fx1},${fy1}) — refusing to guess the trim; re-plan from the STEP`);
      }
      c.segs = [...c.segs.slice(idx + 1), ...c.segs.slice(0, idx)];
      c.perim = contourLength(c.segs);
    }
  }
  if (!contours.length) {
    // No contour at all: record the layer as a single empty entry so
    // the 1:1 plan-layer mapping is auditable.
    entries.push({
      operation: "profile", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: null }, z_mm: null, z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: useTabs ? { count: tabCount, length_mm: plan.tabs!.length_mm, thickness_mm: plan.tabs!.thickness_mm, positions: [] } : null,
      moves: [], skipped, notes: ["no contour produced for any loop"],
    });
    return entries;
  }
  // Tabs (bottom pass only) are distributed across the loops.
  const tabCounts = useTabs ? distributeTabs(contours.map((c) => c.perim), tabCount, plan.tabs!.length_mm) : contours.map(() => 0);
  // Placed spans (even spacing shifted off non-local zBot discs;
  // see placedTabSpans) — the one span set every consumer below
  // (positions record, bottom traversal, finish mapping) reads,
  // so the declared tabs are the tabs actually flown.
  const placed = useTabs
    ? placedTabSpans(contours, tabCounts, plan.tabs!.length_mm, toolR,
        { zBot, thickness: tabThick, surfaces: capSurfaces })
    : { spans: contours.map(() => [] as [number, number][]), reports: contours.map(() => [] as TabPlacementReport[]) };
  const placedSpans: [number, number][][] = placed.spans;
  // Capped-tab accounting (v428cappedtabplanner): a placed
  // tab whose physical thickness is 0 does not exist — the
  // slug/part is released mid-cut — so refuse by name; a
  // thinner-than-nominal tab is flagged by name with the
  // measured thickness and remedy; a cap-driven relocation
  // to full-thickness material is noted. Notes ride the
  // bottom (tabs) entry; uncapped jobs gain no note and no
  // placement change.
  const tabNotes: string[] = [];
  if (useTabs) {
    const reports = placed.reports.flat();
    const destroyed = reports.filter((r) => r.physical <= 1e-9);
    if (destroyed.length) {
      const layers = [...new Set(destroyed.map((r) => r.capLayer ?? "?"))].join(", ");
      fail("tab_destroyed_by_overlapping_cut",
        `${layer.layer}: ${destroyed.length} tab(s) destroyed by overlapping cut ${layers} — ` +
        `physical tab thickness 0 mm vs nominal ${tabThick} mm at every site within the tab spacing along the profile; ` +
        `the tabbed piece would release mid-cut. remedy: shallow the overlapping cut, move the profile, ` +
        `or disable tabs for this layer and hold the piece another way`);
    }
    const relocated = reports.filter((r) => r.relocated && r.evenPhysical < tabThick - 1e-9 && r.physical >= tabThick - 1e-9);
    if (relocated.length) {
      const layers = [...new Set(relocated.map((r) => r.capLayer ?? "?"))].join(", ");
      const worst = Math.min(...relocated.map((r) => r.evenPhysical));
      tabNotes.push(
        `tab relocated: ${relocated.length} tab(s) on ${layer.layer} moved along the profile to full-thickness material ` +
        `(even centre capped by ${layers} to ${worst.toFixed(2)} mm physical vs nominal ${tabThick} mm)`);
    }
    const capped = reports.filter((r) => r.physical < tabThick - 1e-9);
    if (capped.length) {
      const layers = [...new Set(capped.map((r) => r.capLayer ?? "?"))].join(", ");
      const worst = Math.min(...capped.map((r) => r.physical));
      tabNotes.push(
        `capped tab: ${capped.length} tab(s) on ${layer.layer} physical thickness ${worst.toFixed(2)} mm vs nominal ${tabThick} mm ` +
        `(capped by ${layers}; no full-thickness site within the tab spacing along the profile) — ` +
        `remedy: lengthen or add tabs, shallow the overlapping cut, or accept the thinner tab explicitly`);
    }
  }
  const tabPositions: { loop: number; s_mm: number }[] = [];
  // Guarded: tabSpans reads plan.tabs.length_mm as an argument, so
  // the loop must not run when the plan carries no tabs at all —
  // with tabCounts all 0 the spans are empty anyway. (V4.14 F1:
  // the closed-loop fix lets a tabs:null profile reach this point
  // for the first time — on the open loop it returned early at the
  // no-contour branch above — and the unguarded read crashed the
  // envelope with `plan.tabs.length_mm` on null.)
  if (useTabs) {
    contours.forEach((c, ci) => {
      for (const [s0, s1] of placedSpans[ci]!) {
        tabPositions.push({ loop: c.loopIndex, s_mm: r3((s0 + s1) / 2) });
      }
    });
  }
  // count is the tabs actually PLACED, not the plan's request:
  // distributeTabs caps each loop by fit (perimeter / 1.5×length),
  // so a layer whose surviving contours are short places fewer
  // than the plan asks. The entry must agree with its positions
  // (the validator's count == positions rule); the request stays
  // in plan.tabs.count.
  const tabsField = useTabs ? { count: tabPositions.length, length_mm: plan.tabs!.length_mm, thickness_mm: plan.tabs!.thickness_mm, positions: tabPositions } : null;
  // The rough levels stop at the tab height, not zBot: a rough
  // level below the tab height cuts the tab spans away before the
  // bottom pass ever runs (the sim caught this — with levels down
  // to 0.5 the tabs came out at 0.57 mm, not 1 mm). The tabbed
  // traversal on the last level is the only thing that cuts below
  // the tab height, and it skips the spans. Without tabs the
  // levels run to zBot as before.
  // Onion skin: rough levels stop at the skin, the
  // bottom flat traversal is the skin pass, and the
  // sever entry below cuts the skin last.
  const roughBot = onionRec ? zBot + onionRec.skin_mm
    : useTabs ? zBot + tabThick : zBot;
  const levels = zLevels(zTop, roughBot, stepdown);
  const rampLen = Math.max(2 * tool.dia_mm, 10);
  // The rough entries' direction record: the loops that produced
  // contours (V4.21c). The tear-out record covers the same loops
  // (V4.21e).
  const roughDirs = dirsFor(contours.map((c) => c.loopIndex));
  const roughRisks = risksFor(contours.map((c) => c.loopIndex));
  levels.forEach((levelZ, li) => {
    const prevZ = li === 0 ? zTop : levels[li - 1];
    const isBottom = li === levels.length - 1;
    // On the bottom pass with tabs the cutting floor is the tab
    // height, not zBot: the level's entry ramp / helical descent
    // falls linearly with arc length, so descending to zBot would
    // cut the tab spans in the second half of the contour below the
    // tab height, and the tabbed traversal that follows cannot
    // restore material. The tabbed traversal then cuts zBot outside
    // the spans; the entry still reaches zBot, so z_mm is unchanged.
    const bottomZ = isBottom && useTabs
      ? Math.max(levelZ, zBot + tabThick)
      : levelZ;
    const entry: ToolpathEntry = {
      operation: "profile", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: li }, z_mm: r3(levelZ), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: isBottom ? tabsField : null, moves: [], skipped: li === 0 ? [...skipped] : [],
      // allowance_by_loop_mm is a pocket-outer-loop form; on a
      // profile entry it is ignored — noted, never silent
      // (v426allowancebyloopbogus). Geometry unchanged.
      notes: [
        ...(li === 0 && plan.allowance_by_loop_mm !== undefined
          ? [`allowance_by_loop_mm ignored on profile entry: scalar allowance ${allowance} mm`]
          : []),
        ...(isBottom ? tabNotes : []),
        ...(li === 0 && onionRec ? [onionNote] : []),
        ...(isBottom && onionRec
          ? [`onionskin skin pass at skin ${onionRec.skin_mm} mm ` +
             `above stock bottom; sever pass follows last`]
          : []),
      ],
      ...(roughDirs ? { cut_directions: roughDirs } : {}),
      ...(roughRisks ? { tear_out_risks: roughRisks } : {}),
    };
    contours.forEach((c, ci) => {
      const start = segStart(c.segs[0]);
      if (leadRec !== null) {
        // Tangent lead-in/out (v428leadinout): descend
        // along the lead arc in the waste to the level,
        // fly the contour flat, overlap, lead out —
        // no on-wall plunge/ramp landing at the start
        // on any level.
        const at0 = lastXY(entry.moves);
        if (at0) entry.moves.push(mvRapid(at0.x, at0.y, clearanceZ));
        if (isBottom && useTabs) {
          // Bottom rough level rides tab height: a flat
          // body/overlap/lead-out at tab height would
          // read as a giant tab atom to the sim and
          // leave the tab band uncut in its model.
          // Helical body prevZ -> tab height (generic
          // form), no overlap here (the tabbed bottom
          // traversal below carries it), lead-out
          // rising back to prevZ in the waste.
          entry.moves.push(...leadWrap(
            c, prevZ, prevZ,
            contourMoves(c.segs, prevZ, bottomZ),
            [], prevZ,
          ));
        } else {
          entry.moves.push(...leadWrap(
            c, li === 0 ? zTop + 0.5 : prevZ, bottomZ,
            contourMoves(c.segs, bottomZ, bottomZ),
            contourMoves(
              partialContour(c.segs, leadRec.overlap_mm),
              bottomZ, bottomZ),
          ));
        }
        if (li === 0) entry.notes.push(leadNote);
      } else if (li === 0 && commonlineTrim !== null) {
        // Trimmed open chain: entry ramps down along the
        // chain itself from its start corner (the shared
        // segment beside it is already cut by the
        // common-line pass; no outside approach ploughs
        // the neighbour part).
        const at0 = lastXY(entry.moves);
        if (at0) entry.moves.push(mvRapid(at0.x, at0.y, clearanceZ));
        entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
        entry.moves.push(mvFeed(start.x, start.y, zTop + 0.5));
        entry.moves.push(...contourMoves(c.segs, zTop + 0.5, bottomZ));
      } else if (li === 0 && !isThroughCut) {
        // Lead-in: approach from outside the part (convex extreme
        // point, outward from the centroid), ramp down to the level.
        // The approach direction is computed from the contour's
        // actual START, not from a fresh farthestPoint call: on a
        // circle every sampled point is (nearly) equidistant from
        // the centroid, so re-computing the farthest point after
        // the rotation's arc-split shifts the sampled centroid by
        // a fraction of a millimetre and flips the argmax to the
        // opposite side of the circle — the approach point then
        // sits across the part from the start and the ramp ploughs
        // straight through it (a real gouge the sim caught: the
        // container profiles' ramps were 65 mm chords across the
        // part instead of 12.7 mm approaches from outside it).
        const { c: cen } = farthestPoint(c.segs);
        const dx = start.x - cen.x, dy = start.y - cen.y;
        const dl = Math.hypot(dx, dy) || 1;
        const ux = dx / dl, uy = dy / dl;
        // Neighbour-aware lead-in (stock-triage M2): cap the
        // approach so the entry disc clears the other parts'
        // outlines (footprint rect only when a neighbour has no
        // closed outer-profile loop). The cap is per contour (the
        // contour's own part is excluded — its disc is tangent to
        // its own outline by construction).
        const mine = keepOut.filter((k) => k.name !== part.name);
        const approachLen = capLeadIn(start, ux, uy, rampLen, toolR, mine);
        if (approachLen < rampLen - 1e-9) {
          const binding = mine.map((k) => ({ k, d: segKeepOutDist({ x: start.x + ux * rampLen, y: start.y + uy * rampLen }, start, k) })).sort((a, b) => a.d - b.d)[0];
          entry.notes.push(`lead-in capped to ${r3(approachLen)} mm (was ${r3(rampLen)} mm): neighbour ${binding?.k.name ?? "?"} within ${r3(binding?.d ?? 0)} mm of the uncapped approach`);
        }
        const ax = start.x + ux * approachLen, ay = start.y + uy * approachLen;
        // Retract vertically to clearance at the current XY before
        // the horizontal rapid to the approach point: a diagonal
        // rapid from the previous contour's end (at the level) drags
        // the tool across the part while still below the stock top
        // (the sim caught this on Kookabus P02's through-cut: a
        // rapid from (221.82,61.36,11.65) to (316.15,62.12,26.80)
        // gouged a ramp across the part). The later-levels branch
        // already retracts; the level-0 branches did not.
        const at0 = lastXY(entry.moves);
        if (at0) entry.moves.push(mvRapid(at0.x, at0.y, clearanceZ));
        entry.moves.push(mvRapid(ax, ay, clearanceZ));
        entry.moves.push(mvFeed(ax, ay, zTop + 0.5));
        // The ramp lands at the contour start (== the farthest point
        // after the rotation above), so the contour arc's i,j is
        // computed from the point the tool actually reaches.
        entry.moves.push(mvFeed(start.x, start.y, bottomZ)); // lead-in ramp
        entry.moves.push(...contourMoves(c.segs, bottomZ, bottomZ));
      } else if (li === 0 && isThroughCut) {
        // Slot entry: ramp down along the start of the slot itself.
        // (Vertical retract first — see the lead-in branch above:
        // a diagonal rapid from the previous contour's end gouges.)
        const at0 = lastXY(entry.moves);
        if (at0) entry.moves.push(mvRapid(at0.x, at0.y, clearanceZ));
        entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
        entry.moves.push(mvFeed(start.x, start.y, zTop + 0.5));
        const total = contourLength(c.segs);
        const ramp = Math.min(rampLen, total / 2);
        // Descend from zTop+0.5 to the floor over the first `ramp` mm.
        const zAt = (s: number) => (s >= ramp ? bottomZ : zTop + 0.5 + ((bottomZ - (zTop + 0.5)) * s) / ramp);
        let done = 0;
        for (const { orig: s, len } of flownSegs(c.segs)) {
          if (s.kind === "line") {
            entry.moves.push(mvFeed(s.p2.x, s.p2.y, zAt(done + len)));
          } else {
            const e = segEnd(s);
            entry.moves.push(mvArc(e.x, e.y, zAt(done + len), s.c.x - segStart(s).x, s.c.y - segStart(s).y, !s.ccw));
          }
          done += len;
        }
      } else {
        // Later levels: helical descent along the contour itself.
        const at = lastXY(entry.moves);
        if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
        entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
        entry.moves.push(mvFeed(start.x, start.y, prevZ));
        entry.moves.push(...contourMoves(c.segs, prevZ, bottomZ));
      }
      void ci;
    });
    // Bottom pass: one more full traversal at zBot with the tabs
    // (the tool rides tab_thickness high over each tab span). The
    // lift/drop points sit one tool radius outside each span (see
    // extendTabSpans), so the tool is already up when its disc
    // first touches the span.
    if (isBottom && useTabs) {
      contours.forEach((c, ci) => {
        const start = segStart(c.segs[0]);
        const spans = placedSpans[ci]!;
        const lifted = extendTabSpans(spans, toolR, c.perim);
        const tabHeight = zBot + tabThick;
        // Entry height: the descent ended at tabHeight, so a tool
        // already at the contour start arrives at tabHeight; a tool
        // repositioned from another contour is plunged to the first
        // atom's z (tabHeight when the lifted interval wraps over
        // the start, else zBot).
        const firstTab = lifted.some(([a, b]) => 0 >= a && 0 <= b);
        const entryZ = firstTab ? tabHeight : zBot;
        if (leadRec !== null) {
          // Tabbed bottom traversal wrapped in tangent
          // arcs: lead in flat at the entry z, tabbed
          // contour, tab-aware overlap (rides tab
          // height over a lifted span), lead out.
          const at0 = lastXY(entry.moves);
          if (at0) entry.moves.push(mvRapid(at0.x, at0.y, clearanceZ));
          const body = tabbedContourMoves(
            c.segs, zBot, tabThick, lifted, entryZ);
          const overlapStartZ = body.length
            ? body[body.length - 1]!.z : entryZ;
          const overlapMoves = tabbedContourMoves(
            partialContour(c.segs, leadRec.overlap_mm),
            zBot, tabThick, lifted, overlapStartZ);
          const overlapEndZ = overlapMoves.length
            ? overlapMoves[overlapMoves.length - 1]!.z : entryZ;
          entry.moves.push(...leadWrap(
            // Descend/rise through tab height along the
            // arcs so no level tab-height run outside a
            // real tab atom reaches the sim.
            c, entryZ + tabThick, entryZ, body, overlapMoves,
            Math.abs(overlapEndZ - (zBot + tabThick)) < 1e-9
              ? overlapEndZ + tabThick : overlapEndZ,
          ));
        } else {
        const at = lastXY(entry.moves);
        let startZ: number;
        if (at && dist(at, start) > 0.001) {
          entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
          entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
          entry.moves.push(mvFeed(start.x, start.y, entryZ));
          startZ = entryZ;
        } else {
          startZ = tabHeight;
        }
        entry.moves.push(...tabbedContourMoves(c.segs, zBot, tabThick, lifted, startZ));
        }
      });
    }
    // Bottom pass, tab-less: one more full traversal flat at
    // zBot. Without it the last level is only the helical
    // descent prevZ->zBot (and a single-level through-cut only
    // its entry ramp), leaving a ramp floor along the contour —
    // reachable today via config tabs.enabled=false
    // (p06residue §4.1: slot residue 262.3 vs wedge-only 69.7).
    // The descent ends at each contour's start, so a single
    // contour needs no reposition; later contours re-enter
    // from clearance, mirroring the tabbed traversal.
    if (isBottom && !useTabs) {
      const flatZ = onionRec ? zBot + onionRec.skin_mm : zBot;
      contours.forEach((c) => {
        const start = segStart(c.segs[0]);
        if (leadRec !== null) {
          const at0 = lastXY(entry.moves);
          if (at0) entry.moves.push(mvRapid(at0.x, at0.y, clearanceZ));
          entry.moves.push(...leadWrap(
            c, zBot, zBot,
            contourMoves(c.segs, zBot, zBot),
            contourMoves(
              partialContour(c.segs, leadRec.overlap_mm), zBot, zBot),
          ));
          return;
        }
        const at = lastXY(entry.moves);
        if (at && dist(at, start) > 0.001) {
          entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
          entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
          entry.moves.push(mvFeed(start.x, start.y, flatZ));
        }
        entry.moves.push(...contourMoves(c.segs, flatZ, flatZ));
      });
    }
    const at = lastXY(entry.moves);
    if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
    entries.push(entry);
  });
  // Onion-skin sever (v428onionskin): one final
  // flat traversal at full depth, last for this
  // layer, cutting only the measured skin increment
  // — the part was held by the skin until here.
  if (onionRec !== null) {
    const entry: ToolpathEntry = {
      operation: "profile", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "finish", stepdown_index: null }, z_mm: null, z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [],
      notes: [
        `onionskin sever pass last at full depth ` +
        `${onionRec.sever_depth_mm} mm (increment ` +
        `${onionRec.sever_increment_mm} mm through the skin), ` +
        `tabs replaced, recorded endmill dia ` +
        `${onionRec.tool_dia_mm} mm`,
      ],
      ...(roughDirs ? { cut_directions: roughDirs } : {}),
      ...(roughRisks ? { tear_out_risks: roughRisks } : {}),
    };
    contours.forEach((c) => {
      const start = segStart(c.segs[0]);
      const at = lastXY(entry.moves);
      if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
      entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
      entry.moves.push(mvFeed(start.x, start.y, zBot + onionRec.skin_mm));
      entry.moves.push(...contourMoves(
        c.segs, zBot + onionRec.skin_mm, zBot));
      entry.moves.push(...contourMoves(c.segs, zBot, zBot));
    });
    const at = lastXY(entry.moves);
    if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
    entries.push(entry);
  }
  // Finish pass for a profile where the plan calls for one.
  // Decision record (v426roughfinish, tablesszbot §4.2): the
  // rough bottom traversal flat at zBot (tabbed, and tab-less
  // since v426tablesszbot) is NOT skipped when allowance > 0,
  // even though this finish also flat-traverses. The finish
  // contour sits allowance closer to the wall than the rough
  // contour, so its disc reach stops allowance short of the
  // rough disc's reach into the interior: in a hole wider than
  // two tool diameters the opposite wall's finish disc cannot
  // cover that strip, and skipping the rough traversal leaves
  // its ramp floor there (measured 40x40 hole, allowance 0.5:
  // ramp/other residue 52.37 mm3, max height 1.94). In a narrow
  // slot the finish does cover the ramp (40x8: wedge-only,
  // ramp 0) and the rough traversal is duplicated waste — one
  // rough contour per loop, accepted over a per-loop coverage
  // proof. The planner never emits a profile allowance
  // (toolplan entry() hardcodes allowance_mm 0; the finish
  // variant splits pockets only), so this pass is reachable
  // only from stored/hand-written plans, and no estimator term
  // prices it — there is no estimator double-count to mirror.
  // Pins: lib/execution/rough_finish_allowance.test.ts.
  //
  // The finish respects tabs (v426finishtabs, roughfinish
  // §4.1): it used to carry tabs:null and flat-traverse at zBot
  // through the tab spans, cutting the tabs away (40x8 tabbed
  // allowance 0.5: tab floor 81.43 -> 0; 40x40: 119.04 ->
  // 10.62). Now, per finish contour paired with its rough
  // contour (same loop, same lobe ordinal), the rough tab spans
  // map onto the finish contour by arc fraction (the finish
  // perimeter differs by the allowance offset; the span length
  // scales with it), the helical descent floors at the tab
  // height instead of zBot (descending to zBot would cut the
  // spans in the second half of the contour, as on the rough
  // bottom pass), and the bottom traversal is the tabbed
  // traversal riding tab height over the radius-extended spans.
  // A finish contour with no rough counterpart (the rough
  // offset vanished where the finish fits) has no tab material
  // to preserve and cuts flat as before. The entry declares the
  // tabs with finish-contour positions so the validator's tab
  // zones cover the allowance band the finish leaves at tab
  // height inside the spans. The added flown length is the
  // vertical lift/drop at each span boundary (2 x tabThick per
  // tab); no estimator term prices a profile finish, so no
  // estimate moves. Pins: lib/execution/finish_tabs.test.ts.
  if (allowance > 0) {
    const entry: ToolpathEntry = {
      operation: "profile", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "finish", stepdown_index: null }, z_mm: null, z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [], notes: [`finish allowance ${allowance} mm`],
    };
    // Finish contour: offset by exactly toolR (the wall), not the
    // rough offset. For through-cuts the finish is the inward
    // offset, as the rough pass — a centred finish would re-gouge
    // the band the rough pass just saved. A pinched loop finishes
    // lobe by lobe, like the rough pass. The finish is the same
    // loop's wall cut, so it takes the same per-loop direction as
    // the rough (V4.21c).
    const finishLoopIndices: number[] = [];
    const finishTabPositions: { loop: number; s_mm: number }[] = [];
    // Rough contours by loop, in emission order, for span pairing.
    const roughByLoop = new Map<number, { ci: number; perim: number; segs: Seg[] }[]>();
    contours.forEach((c, ci) => {
      const list = roughByLoop.get(c.loopIndex) ?? [];
      list.push({ ci, perim: c.perim, segs: c.segs });
      roughByLoop.set(c.loopIndex, list);
    });
    loops.forEach((loop, li) => {
      if (!loop.closed) return;
      let lobes: Seg[][];
      if (isThroughCut) {
        lobes = offsetLoopAll(cleanLoop(loop), -toolR);
      } else {
        lobes = offsetLoopAll(cleanLoop(loop), toolR);
      }
      if (lobes.length) finishLoopIndices.push(li);
      const climb = loopDirs.get(li)!.direction === "climb";
      const finishContours = lobes.map((off) => {
        let contour = canonicalContour(isThroughCut ? (climb ? off : reverseContour(off)) : (climb ? reverseContour(off) : off));
        // Outer rough contours are rotated to start at their
        // farthest point; rotate the tabbed finish contour the
        // same way so the arc-fraction span mapping starts from
        // the same point.
        if (useTabs && !isThroughCut) {
          const { p } = farthestPoint(contour);
          contour = rotateLoopStart(contour, p);
        }
        return contour;
      });
      const roughList = roughByLoop.get(li) ?? [];
      // Outer-profile lobe mismatch (v426outerlobemismatch,
      // finishlobepairing §4.2): outward offsets merge/split
      // opposite to inward — a mouth/slit in
      // [2*toolR, 2*(toolR + allowance)) is bridged by the
      // rough (+toolR + allowance) but entered by the finish
      // (+toolR). The rough then carries an enclosed-void
      // contour the finish lacks (C mouth6.8 cavity20
      // allow0.5: rough 2 contours / 4 tabs, finish 1
      // declaring 3, lifted 38.007 vs the rough's 45.400),
      // or, with equal counts, the finish contour gains the
      // slit excursion (slit6.8: perimeter 267.22 vs the
      // rough's bridged 224.97) and arc-fraction spans scale
      // and drift past it (lifted 49.156). Either way the
      // finish cuts rough tab material at zBot. When the
      // rough outnumbers the finish, or the finish's outer
      // contour is LONGER than the rough's despite the
      // smaller offset (the excursion signature — a stable
      // outer contour only shrinks), map every rough tab
      // span geometrically: the span centre's nearest finish
      // contour owns it, at the projected centre +/-
      // length/2. Otherwise (stable topology, finish-only
      // void contour with no rough tab in it, all inner
      // profiles) the ordinal arc-fraction mapping is
      // byte-identical. Lobe order itself is traversal
      // order, stable between offsets (double-C unequal
      // voids pin in outer_lobe_mismatch.test.ts).
      const geoSpans: [number, number][][] | null =
        useTabs && !isThroughCut && roughList.length > 0 && finishContours.length > 0 &&
        (roughList.length > finishContours.length ||
          contourLength(finishContours[0]!) > roughList[0]!.perim + 1e-9)
          ? finishContours.map(() => [])
          : null;
      if (geoSpans !== null) {
        for (const rough of roughList) {
          for (const [s0, s1] of placedSpans[rough.ci]!) {
            const centre = pointAtArc(rough.segs, (s0 + s1) / 2);
            let owner = -1;
            let ownerS = 0;
            let ownerD = Infinity;
            finishContours.forEach((contour, fi) => {
              const near = nearestArc(contour, centre);
              if (near.d < ownerD) { ownerD = near.d; owner = fi; ownerS = near.s; }
            });
            if (owner < 0) continue;
            geoSpans[owner]!.push([ownerS - plan.tabs!.length_mm / 2, ownerS + plan.tabs!.length_mm / 2]);
          }
        }
        for (const list of geoSpans) list.sort((x, y) => x[0] - y[0]);
      }
      finishContours.forEach((contour, lobeIdx) => {
        const perim = contourLength(contour);
        const rough = roughList[lobeIdx];
        const spans: [number, number][] = geoSpans !== null
          ? geoSpans[lobeIdx]!
          : useTabs && rough
            ? placedSpans[rough.ci]!
                .map(([s0, s1]): [number, number] => [s0 * perim / rough.perim, s1 * perim / rough.perim])
            : [];
        for (const [s0, s1] of spans) {
          const mid = (s0 + s1) / 2;
          finishTabPositions.push({ loop: li, s_mm: r3(perim > 0 ? ((mid % perim) + perim) % perim : mid) });
        }
        const start = segStart(contour[0]);
        const at = lastXY(entry.moves);
        if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
        entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
        entry.moves.push(mvFeed(start.x, start.y, zTop));
        if (spans.length) {
          const tabHeight = zBot + tabThick;
          entry.moves.push(...contourMoves(contour, zTop, tabHeight));
          entry.moves.push(...tabbedContourMoves(contour, zBot, tabThick, extendTabSpans(spans, toolR, perim), tabHeight));
        } else {
          entry.moves.push(...contourMoves(contour, zTop, zBot));
          entry.moves.push(...contourMoves(contour, zBot, zBot));
        }
      });
    });
    if (finishTabPositions.length) {
      entry.tabs = {
        count: finishTabPositions.length,
        length_mm: plan.tabs!.length_mm,
        thickness_mm: plan.tabs!.thickness_mm,
        positions: finishTabPositions,
      };
    }
    {
      const at = lastXY(entry.moves);
      if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
    }
    // The finish entry's direction record covers the loops it
    // actually finished (V4.21c). The tear-out record covers the
    // same loops (V4.21e).
    const finishDirs = dirsFor(finishLoopIndices);
    if (finishDirs) entry.cut_directions = finishDirs;
    const finishRisks = risksFor(finishLoopIndices);
    if (finishRisks) entry.tear_out_risks = finishRisks;
    entries.push(entry);
  }
  return entries;
}

// Exact distance from a point to a loop's boundary, following arcs.
// (distToLoop in offset.ts chords arcs through their endpoints,
// which overestimates the clearance on a convex arc — a disc could
// cross the true boundary while the chord distance says it is
// clear.) Used by the bore rapid-down gate, where a false "clear"
// would rapid the tool into solid stock.
// Safety margin on the bore disc in the rapid-down gate: the disc
// must clear pocket walls, islands, and skipped loops by this much,
// covering the point-in-polygon chord error (~0.01 mm on arcs) and
// float noise.
const BORE_GATE_MARGIN_MM = 0.05;

// Bore rapid-down geometry gate (V3.14 follow-up, item 1): the bore's
// opening disc must lie inside the depended-on pocket's CUT region.
// depends_on used to be a Z match from the classifier, not a
// containment match — a hole can share a pocket floor's Z without
// being inside the pocket (Kookabus P02 D2.60/D4.40 used to open
// on a face at the D0.60 floor's Z but sit in the solid between
// the pocket's grooves), so trusting depends_on alone would rapid
// the tool into solid stock. The classifier now sets depends_on
// only for holes inside the pocket, and this geometric check stays
// as the safety (it re-checks against the exact loops the
// generator cut, so a chord-vs-arc difference cannot rapid the
// tool into solid stock).
// The disc (radius = bore dia / 2) is cleared iff, for every centre,
// it sits inside a non-skipped outer loop of the pocket, clear of
// that loop's boundary and islands, and clear of every skipped outer
// loop (uncut solid). The pocket's outers come from pocketGeometry
// on the same DXF loops the generator cut, so the indices match the
// skipped records buildPocket produced.
function boreDiscCleared(
  bore: JobLayer, depLoops: Loop[], skippedOuters: Set<number>,
): boolean {
  const dia = num(bore.diameter, `layer ${bore.layer} diameter`);
  const r = dia / 2 + BORE_GATE_MARGIN_MM;
  const geom = pocketGeometry(depLoops);
  const centres = (bore.centres ?? []).map(([x, y]) => ({ x, y }));
  if (!centres.length) return false;
  for (const c of centres) {
    // Innermost containing outer (smallest area wins if nested).
    let containing = -1, containingArea = Infinity;
    geom.outers.forEach((o, i) => {
      if (pointInLoop(c, o.pts)) {
        const a = Math.abs(areaOf(o.pts));
        if (a < containingArea) { containingArea = a; containing = i; }
      }
    });
    if (containing < 0 || skippedOuters.has(containing)) return false;
    const outer = geom.outers[containing];
    if (distToLoopExact(c, outer.loop) < r) return false;
    for (const isl of outer.islands) {
      if (pointInLoop(c, isl.pts) || distToLoopExact(c, isl.loop) < r) return false;
    }
    for (const si of skippedOuters) {
      if (si === containing || si >= geom.outers.length) continue;
      const sOuter = geom.outers[si];
      if (pointInLoop(c, sOuter.pts) || distToLoopExact(c, sOuter.loop) < r) return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------- finish (V4.15: ball-nose 3D finish)
// A finish layer has no DXF loops — its geometry is the surface
// payload on the job layer. The moves are the raster
// finishRasterToolpaths builds (the SAME raster the planner's
// estFinishSurface prices, so the estimate and the generated
// path agree on the pass count and length): one rapid in to
// clearance above the first tool-centre point, one feed down to
// it, serpentine feed passes with straight feed connections
// along the surface edge, one rapid out to clearance.
//
// Entry/exit: the feed down from clearance is through air — the
// facing already cleared the stock above the part top, and the
// first tool-centre point sits above the part top by up to R.
// The edge passes run ON the patch boundary (see the raster's
// comment): where the surface meets a neighbour wall ABOVE the
// edge, the ball overhangs the footprint and kisses the wall's
// base. That used to surface only downstream as a sim-verify
// gouge FAIL (v427ballnoseedgekiss: synth patch z=5 in stock
// top 10, 131211 gouge columns, worst 5 mm); generation now
// refuses it pre-posting by name (finish_edge_kiss) when the
// ball envelope outside the footprint cuts below the intended
// neighbour floor. An edge inset/clip would lose required edge
// coverage — that sub-choice is Brandon's, not picked silently
// here (gated-queue item 5).

/** One neighbour layer's intended floor, for the edge-kiss
 * check: the sim verifier's F semantics (stock-top default,
 * pocket/facing even-odd fill, profile kerf capsule, drill
 * discs, sibling finish surface) restricted to what generation
 * knows before posting. Approximations all err toward NOT
 * refusing (skipped pocket loops, tabs, vcarve fill and
 * step-overcut declarations are not modelled, so a kiss only
 * those would excuse still refuses; a kiss only those create
 * stays the sim verifier's catch, as before). */
type NeighbourFloor = {
  layer: string;
  operation: string;
  floorZ: number;
  loops: { loop: Loop; pts: Pt[]; x0: number; y0: number; x1: number; y1: number }[];
  overcutMm: number;
  kerfReachMm: number;
  centres: [number, number][];
  centreRadiusMm: number;
  surface?: FinishSurface;
};
type FinishNeighbourCtx = { stockTop: number; floors: NeighbourFloor[] };

function finishNeighbourCtx(
  layers: JobLayer[], planLayers: PlanLayer[], tools: Map<string, JobTool>,
  loopsByLayer: Map<string, Loop[]>, partByName: Map<string, JobPart>,
  fallbackPart: JobPart, stockTop: number,
): FinishNeighbourCtx {
  const floors: NeighbourFloor[] = [];
  for (const jl of layers) {
    const part = (jl.part ? partByName.get(jl.part) : undefined) ?? fallbackPart;
    const zTop = jl.operation === "facing" ? stockTop : part.top_z - jl.start_depth;
    const floorZ = typeof jl.floor_z === "number" && Number.isFinite(jl.floor_z)
      ? jl.floor_z : zTop - jl.cut_depth;
    let overcutMm = 0;
    let kerfReachMm = 0;
    for (const pl of planLayers) {
      if (pl.layer !== jl.layer) continue;
      overcutMm = Math.max(overcutMm, pl.overcut_mm_per_side ?? 0);
      const t = tools.get(pl.tool_id);
      if (t && Number.isFinite(t.dia_mm)) {
        // Kerf reach from the loop: the contour centre rides
        // R + allowance outside the loop and the sim's F capsule
        // extends another R around that path.
        kerfReachMm = Math.max(kerfReachMm, t.dia_mm + Math.max(0, pl.allowance_mm ?? 0));
      }
    }
    const loops = (loopsByLayer.get(jl.layer) ?? [])
      .filter((loop) => loop.closed)
      .map((loop) => {
        const pts = loopPoints(loop);
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const p of pts) {
          if (p.x < x0) x0 = p.x;
          if (p.y < y0) y0 = p.y;
          if (p.x > x1) x1 = p.x;
          if (p.y > y1) y1 = p.y;
        }
        return { loop, pts, x0, y0, x1, y1 };
      });
    floors.push({
      layer: jl.layer, operation: jl.operation, floorZ, loops,
      overcutMm, kerfReachMm,
      centres: jl.centres ?? [],
      centreRadiusMm: typeof jl.diameter === "number" && Number.isFinite(jl.diameter)
        ? jl.diameter / 2 : 0,
      ...(jl.operation === "finish" && jl.surface ? { surface: jl.surface } : {}),
    });
  }
  return { stockTop, floors };
}

/** Intended floor at (x, y) and the layer that sets it (null =
 * uncut stock top), mirroring sim_verify's F build. */
function intendedFloorAt(
  ctx: FinishNeighbourCtx, selfLayer: string, x: number, y: number,
): { z: number; layer: string | null } {
  let z = ctx.stockTop;
  let layer: string | null = null;
  const p = { x, y };
  for (const f of ctx.floors) {
    if (f.layer === selfLayer) continue;
    let cand: number | null = null;
    if (f.operation === "pocket" || f.operation === "facing") {
      let inside = 0;
      for (const l of f.loops) {
        if (x < l.x0 - f.overcutMm || x > l.x1 + f.overcutMm
          || y < l.y0 - f.overcutMm || y > l.y1 + f.overcutMm) continue;
        if (pointInLoop(p, l.pts)) inside++;
        else if (f.overcutMm > 0 && distToLoopExact(p, l.loop) <= f.overcutMm) inside++;
      }
      if (inside % 2 === 1) cand = f.floorZ;
    } else if (f.operation === "profile") {
      for (const l of f.loops) {
        if (x < l.x0 - f.kerfReachMm || x > l.x1 + f.kerfReachMm
          || y < l.y0 - f.kerfReachMm || y > l.y1 + f.kerfReachMm) continue;
        if (distToLoopExact(p, l.loop) <= f.kerfReachMm) { cand = f.floorZ; break; }
      }
    } else if (f.operation === "drill" || f.operation === "bore") {
      if (f.centreRadiusMm > 0) {
        for (const [cx, cy] of f.centres) {
          if (Math.hypot(x - cx, y - cy) <= f.centreRadiusMm) { cand = f.floorZ; break; }
        }
      }
    } else if (f.operation === "finish" && f.surface) {
      const [bx0, by0, bx1, by1] = f.surface.bbox;
      if (x >= bx0 && x <= bx1 && y >= by0 && y <= by1) {
        cand = nurbsSurfaceHeightAt(f.surface.nurbs, f.surface.uv, x, y);
      }
    }
    if (cand !== null && cand < z) { z = cand; layer = f.layer; }
  }
  return { z, layer };
}

// Refuse when the ball, riding the patch boundary, would cut
// below the intended floor OUTSIDE the footprint — the exact
// columns sim-verify flags as gouge, named here pre-posting
// instead. Samples ring each boundary tool centre (first/last
// pass + pass endpoints, strided to ~1 mm spacing); the
// envelope at a sample is the min over ALL raster centres
// within R (bucketed), c.z - sqrt(R^2 - d^2). Tolerance 0.1 mm
// matches the sim verifier's (pitch + 0.05 at 0.05 pitch).
function refuseFinishEdgeKiss(
  layer: JobLayer, surface: FinishSurface,
  raster: { passes: { x: number; y: number; z: number }[][] },
  R: number, ctx: FinishNeighbourCtx,
): void {
  const tol = 0.1;
  // Footprint polygon: the classified trim boundary when the
  // raster is boundary-controlled (v428boundaryraster — the
  // ball rides THAT boundary, and the kiss semantics are
  // unchanged there), else the surface's UV rectangle.
  const boundary = validateFinishBoundary(surface);
  const edgePts: Pt[] = [];
  const innerPts: Pt[][] = [];
  if (boundary !== null) {
    for (const [u, v] of boundary.outer) {
      const sp = nurbsSurfacePointOriented(surface.nurbs, u, v, surface.normal);
      edgePts.push({ x: sp.point.x, y: sp.point.y });
    }
    for (const inner of boundary.inners) {
      innerPts.push(inner.map(([u, v]) => {
        const sp = nurbsSurfacePointOriented(surface.nurbs, u, v, surface.normal);
        return { x: sp.point.x, y: sp.point.y };
      }));
    }
  } else {
    const [uMin, uMax, vMin, vMax] = surface.uv;
    const edgeSteps = 64;
    // Perimeter order: v=vMin edge, u=uMax, v=vMax reversed, u=uMin reversed.
    const edgeUv: [number, number][] = [];
    for (let i = 0; i <= edgeSteps; i++) edgeUv.push([uMin + ((uMax - uMin) * i) / edgeSteps, vMin]);
    for (let i = 1; i <= edgeSteps; i++) edgeUv.push([uMax, vMin + ((vMax - vMin) * i) / edgeSteps]);
    for (let i = 1; i <= edgeSteps; i++) edgeUv.push([uMax - ((uMax - uMin) * i) / edgeSteps, vMax]);
    for (let i = 1; i < edgeSteps; i++) edgeUv.push([uMin, vMax - ((vMax - vMin) * i) / edgeSteps]);
    for (const [u, v] of edgeUv) {
      const sp = nurbsSurfacePointOriented(surface.nurbs, u, v, surface.normal);
      edgePts.push({ x: sp.point.x, y: sp.point.y });
    }
  }
  // Bucket every raster centre by R-sized cells for envelope queries.
  const buckets = new Map<string, { x: number; y: number; z: number }[]>();
  const key = (x: number, y: number) => `${Math.floor(x / R)},${Math.floor(y / R)}`;
  for (const pass of raster.passes) {
    for (const c of pass) {
      const k = key(c.x, c.y);
      const arr = buckets.get(k);
      if (arr) arr.push(c); else buckets.set(k, [c]);
    }
  }
  const envelopeAt = (x: number, y: number): number => {
    let env = Infinity;
    const cx = Math.floor(x / R), cy = Math.floor(y / R);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cy - 1; j <= cy + 1; j++) {
        for (const c of buckets.get(`${i},${j}`) ?? []) {
          const d2 = (x - c.x) ** 2 + (y - c.y) ** 2;
          if (d2 < R * R) env = Math.min(env, c.z - Math.sqrt(R * R - d2));
        }
      }
    }
    return env;
  };
  // Boundary centres: first/last pass points + every pass
  // endpoint. Boundary-controlled: segment endpoints land on
  // the boundary, and any centre within R of the footprint
  // (outer or inner) can kiss — include those too.
  const boundaryCentres: { x: number; y: number; z: number }[] = [];
  raster.passes.forEach((pass, pi) => {
    if (pi === 0 || pi === raster.passes.length - 1) boundaryCentres.push(...pass);
    else if (pass.length) boundaryCentres.push(pass[0]!, pass[pass.length - 1]!);
    if (boundary !== null) {
      for (const c of pass) {
        if (distToLoop({ x: c.x, y: c.y }, edgePts) < R
          || innerPts.some((pts) => distToLoop({ x: c.x, y: c.y }, pts) < R)) {
          boundaryCentres.push(c);
        }
      }
    }
  });
  const stride = Math.max(1, Math.ceil(boundaryCentres.length / 800));
  const radii = [0.15, 0.4, 0.65, 0.85, 0.97].map((f) => f * R);
  const seen = new Set<string>();
  let worst: { x: number; y: number; env: number; floor: number; layer: string | null; depth: number } | null = null;
  for (let bi = 0; bi < boundaryCentres.length; bi += stride) {
    const c = boundaryCentres[bi]!;
    for (const r of radii) {
      for (let a = 0; a < 12; a++) {
        const x = c.x + r * Math.cos((a * Math.PI) / 6);
        const y = c.y + r * Math.sin((a * Math.PI) / 6);
        const dedupe = `${Math.round(x * 4)},${Math.round(y * 4)}`;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        const env = envelopeAt(x, y);
        // No material removed at/above the stock top: cannot gouge.
        if (!(env < ctx.stockTop - tol)) continue;
        if (pointInLoop({ x, y }, edgePts)
          && !innerPts.some((pts) => pointInLoop({ x, y }, pts))) continue;
        // On-boundary samples are inside/outside-ambiguous; the
        // kiss shows at the next sample out regardless.
        if (distToLoop({ x, y }, edgePts) < 0.02) continue;
        if (innerPts.some((pts) => distToLoop({ x, y }, pts) < 0.02)) continue;
        const floor = intendedFloorAt(ctx, layer.layer, x, y);
        const depth = floor.z - env;
        if (depth > tol && (worst === null || depth > worst.depth)) {
          worst = { x, y, env, floor: floor.z, layer: floor.layer, depth };
        }
      }
    }
  }
  if (worst !== null) {
    const neighbour = worst.layer !== null
      ? `neighbour layer ${worst.layer} intended floor z=${r3(worst.floor)}`
      : `uncut stock top z=${r3(worst.floor)}`;
    fail("finish_edge_kiss",
      `finish layer ${layer.layer}: ball-nose edge pass on the patch boundary would cut ` +
      `${r3(worst.depth)} mm below the ${neighbour} at (${r3(worst.x)}, ${r3(worst.y)}) ` +
      `(ball envelope z=${r3(worst.env)}, tool R=${r3(R)} mm) — the surface meets a neighbour ` +
      `wall above the patch edge and the ball kisses its base; refusing pre-posting instead ` +
      `of a downstream sim-verify gouge (an edge inset would lose required edge coverage)`);
  }
}

function buildFinish(layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart, clearanceZ: number, neighbours: FinishNeighbourCtx): ToolpathEntry {
  const surface = layer.surface;
  if (surface === undefined) fail("finish_no_surface", `finish layer ${layer.layer} has no surface payload in job.json`);
  // The raster below is ball-specific geometry (centre =
  // surface + R*normal, tip = centre - R), so the tool must
  // actually be a ball-nose: toolProfile refuses a
  // malformed/unknown kind or unusable dia through the shared
  // profileForPlanTool seam (as pocket/profile do — never
  // guess a tool), and a valid non-ball profile refuses by
  // name, like buildVCarve's tool_not_vbit. A bull-nose with
  // rc == R normalises to a ball-nose profile and flies
  // byte-identical (v426finishkindguard).
  const profile = toolProfile(tool);
  if (profile.kind !== "ball-nose") {
    fail("tool_not_ballnose", `finish layer ${layer.layer} needs a ball-nose tool (got kind ${tool.kind})`);
  }
  if (typeof tool.stepover_mm !== "number" || !Number.isFinite(tool.stepover_mm) || tool.stepover_mm <= 0) {
    fail("bad_stepover", `finish layer ${layer.layer}: stepover must be > 0, got ${tool.stepover_mm}`);
  }
  const R = tool.dia_mm / 2;
  // Hostile stored boundary / scallop target refuses by
  // name pre-posting (v428boundaryraster / v428scallop),
  // never a guessed clip or spacing.
  try {
    validateFinishBoundary(surface);
  } catch (e) {
    fail("finish_boundary_invalid",
      `finish layer ${layer.layer}: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    validateFinishConstantScallop(surface);
  } catch (e) {
    fail("finish_constant_scallop_invalid",
      `finish layer ${layer.layer}: ${e instanceof Error ? e.message : String(e)}`);
  }
  let raster;
  try {
    raster = finishRasterToolpaths(surface, R, tool.stepover_mm);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("finish_boundary_invalid")) {
      fail("finish_boundary_invalid", `finish layer ${layer.layer}: ${e.message}`);
    }
    if (e instanceof Error && e.message.startsWith("finish_constant_scallop_invalid")) {
      fail("finish_constant_scallop_invalid", `finish layer ${layer.layer}: ${e.message}`);
    }
    throw e;
  }
  if (!raster.passes.length || !raster.passes[0]!.length) fail("finish_no_passes", `finish layer ${layer.layer}: the raster is empty`);
  refuseFinishEdgeKiss(layer, surface, raster, R, neighbours);
  // The cut's Z band is the surface's exact Z range, from the
  // layer's own depths (the validator's model: z_top = part top
  // − start_depth, z_bottom = z_top − cut_depth) — not a sampled
  // grid, whose min/max miss the true extrema by the grid spacing
  // (measured: the grid min was 9.99 against the true 9.959).
  const zTopMm = part.top_z - layer.start_depth;
  const zBotMm = zTopMm - layer.cut_depth;
  const entry: ToolpathEntry = {
    operation: "finish", layer: layer.layer, tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
    // A finish pass spans Z (the tool centre rides the surface),
    // so z_mm is null — validate_job requires a finish pass to
    // have stepdown_index null AND z_mm null.
    pass: { kind: "finish", stepdown_index: null }, z_mm: null, z_top_mm: r3(zTopMm), z_bottom_mm: r3(zBotMm),
    tabs: null, moves: [], skipped: [],
    notes: [
      `ball-nose finish over the sculpted surface: ${raster.passes.length} passes along ${raster.direction}, stepover ${r3(tool.stepover_mm)} mm, tool R ${r3(R)} mm`,
      ...(finishBoundarySummary(raster) !== null
        ? [`boundary-controlled finish raster (classified_trim): ${finishBoundarySummary(raster)}`]
        : []),
      ...(finishConstantScallopSummary(raster) !== null
        ? [finishConstantScallopSummary(raster)!]
        : []),
    ],
  };
  const first = raster.passes[0]![0]!;
  // The moves carry the tool TIP z, not the centre z: the sim's
  // envelope is tip_z + heightAt(r) (the ball's lower hemisphere
  // above its tip), and G-code Z is the tip too. The raster gives
  // CENTRE positions (surface + R*normal); the tip is straight
  // below the centre by R, so tip_z = centre_z - R. Emitting the
  // centre z made the sim read the tip as ~13.2 mm at the rim —
  // above the facing floor — and cut nothing (measured: 449/459
  // finish probes above floor, worst 1.985 mm, on the first
  // verify run). With the tip z, the ball's surface touches the
  // design surface exactly at the contact point (centre - R*n).
  const tipZ = (p: { z: number }) => r3(p.z - R);
  entry.moves.push(mvRapid(first.x, first.y, clearanceZ));
  entry.moves.push(mvFeed(first.x, first.y, tipZ(first)));
  let prevEnd: { x: number; y: number; z: number } | null = null;
  raster.passes.forEach((pass, pi) => {
    if (prevEnd !== null && raster.links[pi] === "retract") {
      // Boundary link (v428boundaryraster): the chord to the
      // next segment crosses excluded region — rapid up to
      // clearance, across, feed down, exactly as the
      // estimator prices it. Never cut across excluded
      // region at depth.
      const s = pass[0]!;
      entry.moves.push(mvRapid(prevEnd.x, prevEnd.y, clearanceZ));
      entry.moves.push(mvRapid(s.x, s.y, clearanceZ));
      entry.moves.push(mvFeed(s.x, s.y, tipZ(s)));
    } else if (prevEnd !== null) {
      // Straight feed connection along the surface edge to the
      // next pass's start — the tool stays at cutting depth, no
      // retract (serpentine).
      const s = pass[0]!;
      entry.moves.push(mvFeed(s.x, s.y, tipZ(s)));
    }
    // The first point of the first pass is already the feed-down
    // target — do not emit it twice (a zero-length feed move).
    const start = pi === 0 ? 1 : 0;
    for (let i = start; i < pass.length; i++) {
      const p = pass[i]!;
      entry.moves.push(mvFeed(p.x, p.y, tipZ(p)));
    }
    prevEnd = pass[pass.length - 1]!;
  });
  const last = prevEnd!;
  entry.moves.push(mvRapid(last.x, last.y, clearanceZ));
  return entry;
}

// ---------------------------------------------------------------- side-B (F2c)
/** Mirror generated moves into the flipped frame: the
 * profile is built in side-A coordinates (DXF loops,
 * lead-in keep-outs, tabs) and mirrored whole — arc centre
 * offsets flip sign on the mirror axis and the sweep sense
 * reverses, tab lifts land at the mirrored tab spots. */
/** Mirror a deferred profile into the flipped frame.
 * XY mirrors through the datum; Z shifts by
 * thickness - part_top: the profile was built in the
 * side-A band [0, part_top], and in the flipped frame
 * the part occupies [thickness-part_top, thickness] —
 * flying side-A Z on a part shorter than the stock
 * plunges past the part, leaves no tab band in it, and
 * a through slot never cuts it (kookabus P02/P03).
 * Clearance rapids above part_top stay at clearance;
 * feed/arc moves always shift — the level-0 lead-in /
 * slot-entry plunge feed sits at part_top+0.5, and
 * leaving it unshifted plunged short P03 to 9.5, below
 * its B floor 12.8 (v428kookabuschecka).
 * Full-height part: offset 0, byte-identical. */
function mirrorMoves(
  entries: ToolpathEntry[], sheet: FlipSheetPlan,
  zOffset: number, partTop: number,
): void {
  for (const e of entries) {
    e.z_top_mm = r3(e.z_top_mm + zOffset);
    e.z_bottom_mm = r3(e.z_bottom_mm + zOffset);
    if (e.z_mm !== null) e.z_mm = r3(e.z_mm + zOffset);
    e.moves = e.moves.map((m) => {
      const [x, y] = mirrorPoint(sheet, m.x, m.y);
      const z = m.t !== "rapid" || m.z <= partTop + 1e-9 ? r3(m.z + zOffset) : m.z;
      // Per-move feed (v428chipthinning) rides the mirror.
      const feed = m.t !== "rapid" && m.feed_mm_s !== undefined
        ? { feed_mm_s: m.feed_mm_s } : {};
      if (m.t === "arc") {
        return sheet.frame.axis === "vertical"
          ? { t: "arc" as const, x, y, z, i: r3(-m.i), j: m.j, cw: !m.cw, ...feed }
          : { t: "arc" as const, x, y, z, i: m.i, j: r3(-m.j), cw: !m.cw, ...feed };
      }
      return m.t === "feed"
        ? { t: "feed" as const, x, y, z, ...feed }
        : { t: "rapid" as const, x, y, z };
    });
  }
}

/** The mirrored rectangle loop a side-B pocket clears. */
function rectLoop(fp: [number, number, number, number]): Loop {
  const [x1, y1, x2, y2] = fp;
  const pts: Pt[] = [
    { x: x1, y: y1 },
    { x: x2, y: y1 },
    { x: x2, y: y2 },
    { x: x1, y: y2 },
  ];
  return {
    layer: "",
    segs: pts.map((pt, i) => ({
      kind: "line" as const,
      p1: pt,
      p2: pts[(i + 1) % pts.length]!,
    })),
    closed: true,
  };
}

// ---------------------------------------------------------------- main
/** Generate the toolpaths for a job dir, in-process. Returns
 * the CLI envelope: {ok:true, toolpaths, stats} on success, the
 * {ok:false, error, message} envelope on a named failure or an
 * internal error. main() prints it; the CLI calls it directly.
 * The per-operation progress lines still go to stderr, as the
 * subprocess's did. */
export function toolpathsEnvelope(jobDir: string, signal?: AbortSignal | null): Record<string, unknown> {
  try {
    const jobText = (() => {
      try { return readFileSync(join(jobDir, "job.json"), "utf-8"); }
      catch { fail("job_invalid", `no job.json in ${jobDir} — not a job dir`); }
    })();
    const job = JSON.parse(jobText as string) as Record<string, unknown>;
    const layers = job.layers as JobLayer[];
    // Multi-part jobs carry a parts list; single-part jobs (e.g. the
    // machined plate) have parts: null and a top-level z_top, and
    // their layers carry no `part` field. Normalise to one implicit
    // part so the rest of the generator is shape-agnostic.
    const rawParts = job.parts as { name: string; z_top: number }[] | null | undefined;
    const baseParts: { name: string; z_top: number }[] = (Array.isArray(rawParts) && rawParts.length)
      ? rawParts
      : [{ name: "__single__", z_top: num(job.z_top, "z_top (single-part job)") }];
    // Bottom-aligned (B16): a part's top in job coords is its
    // own z_top; its bottom is the stock bottom (Z=0). The stock
    // top is the board top, not the part top — stock thicker than
    // a part is faced off by that part's FACING layer.
    // (B7: the board is the tallest CUT part's top — a part with
    // no layers in the chosen plan never sets it.)
    const stockTopOrNull = stockTopMm(job);
    if (stockTopOrNull === null) fail("job_invalid", "job has no part z_top (or top-level z_top) — cannot determine the stock top");
    const stockTop = stockTopOrNull;
    const parts: JobPart[] = baseParts.map((p) => ({ ...p, top_z: p.z_top }));
    const toolPlan = job.tool_plan as { chosen?: string; plans: { tools: JobTool[]; layers: PlanLayer[] }[] };
    if (!toolPlan?.plans?.length) fail("no_plan", `${jobDir} has no tool plan in job.json`);
    const chosenLetter = typeof toolPlan.chosen === "string" ? toolPlan.chosen : "A";
    const planIndex = Math.max(0, Math.min(toolPlan.plans.length - 1, chosenLetter.charCodeAt(0) - 65));
    const plan = toolPlan.plans[planIndex];
    const tools = new Map(plan.tools.map((t) => [t.id, t]));
    // Grain direction (V4.21a/c): the sheet's grain, recorded on the
    // job by classify(); the toolpath builders choose each loop's
    // cut direction against it. Anything other than "x"/"y" (a
    // hand-edited job) reads as no grain — never a failure.
    const grain: GrainDirection | null =
      job.grain_direction === "x" || job.grain_direction === "y" ? job.grain_direction : null;
    const layerByName = new Map(layers.map((l) => [l.layer, l]));
    // Ogee miter pairing (v428ogeemitercorner): an
    // adjacent miter pair flies together or not at
    // all — a missing/asymmetric/mismatched partner
    // record refuses by name before any ogee pass.
    {
      const byPart = new Map<string, OgeeEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "ogee") continue;
        const checked = validateOgeeEdgeRecord(
          (l.est as { ogee?: unknown } | undefined)?.ogee);
        if ("error" in checked) continue; // buildOgee names it
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = ogeeMiterPairingProblem(recs);
        if (problem) fail("ogee_miter_unpaired", problem);
      }
    }
    // Cove miter pairing (v428covemitercorner): an
    // adjacent miter pair flies together or not at
    // all — a missing/asymmetric/mismatched partner
    // record refuses by name before any cove pass.
    {
      const byPart = new Map<string, CoveEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "cove") continue;
        const checked = validateCoveEdgeRecord(
          (l.est as { cove?: unknown } | undefined)?.cove);
        if ("error" in checked) continue; // buildCove names it
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = coveMiterPairingProblem(recs);
        if (problem) fail("cove_miter_unpaired", problem);
      }
    }
    // Bead miter pairing (v428beadmitercorner): an
    // adjacent miter pair flies together or not at
    // all — a missing/asymmetric/mismatched partner
    // record refuses by name before any bead pass.
    {
      const byPart = new Map<string, BeadEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "bead") continue;
        const checked = validateBeadEdgeRecord(
          (l.est as { bead?: unknown } | undefined)?.bead);
        if ("error" in checked) continue; // buildBead names it
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = beadMiterPairingProblem(recs);
        if (problem) fail("bead_miter_unpaired", problem);
      }
    }
    // Thumbnail miter pairing (v428thumbnailmitercorner): an
    // adjacent miter pair flies together or not at
    // all — a missing/asymmetric/mismatched partner
    // record refuses by name before any thumbnail pass.
    {
      const byPart = new Map<string, ThumbnailEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "thumbnail") continue;
        const checked = validateThumbnailEdgeRecord(
          (l.est as { thumbnail?: unknown } | undefined)?.thumbnail);
        if ("error" in checked) continue; // buildThumbnail names it
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = thumbnailMiterPairingProblem(recs);
        if (problem) fail("thumbnail_miter_unpaired", problem);
      }
    }
    // Astragal miter pairing (v428astragalmitercorner): an
    // adjacent miter pair flies together or not at
    // all — a missing/asymmetric/mismatched partner
    // record refuses by name before any astragal pass.
    {
      const byPart = new Map<string, AstragalEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "astragal") continue;
        const checked = validateAstragalEdgeRecord(
          (l.est as { astragal?: unknown } | undefined)?.astragal);
        if ("error" in checked) continue; // buildAstragal names it
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = astragalMiterPairingProblem(recs);
        if (problem) fail("astragal_miter_unpaired", problem);
      }
    }
    // Ovolo miter pairing (v428ovolomitercorner): an
    // adjacent miter pair flies together or not at
    // all — a missing/asymmetric/mismatched partner
    // record refuses by name before any ovolo pass.
    {
      const byPart = new Map<string, OvoloEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "ovolo") continue;
        const checked = validateOvoloEdgeRecord(
          (l.est as { ovolo?: unknown } | undefined)?.ovolo);
        if ("error" in checked) continue; // buildOvolo names it
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = ovoloMiterPairingProblem(recs);
        if (problem) fail("ovolo_miter_unpaired", problem);
      }
    }
    // Scotia miter pairing (v428scotiamitercorner): an
    // adjacent miter pair flies together or not at
    // all — a missing/asymmetric/mismatched partner
    // record refuses by name before any scotia pass.
    {
      const byPart = new Map<string, ScotiaEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "scotia") continue;
        const checked = validateScotiaEdgeRecord(
          (l.est as { scotia?: unknown } | undefined)?.scotia);
        if ("error" in checked) continue; // buildScotia names it
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = scotiaMiterPairingProblem(recs);
        if (problem) fail("scotia_miter_unpaired", problem);
      }
    }
    // Cavetto miter pairing (v428cavettomitercorner): an
    // adjacent miter pair flies together or not at
    // all — a missing/asymmetric/mismatched partner
    // record refuses by name before any cavetto pass.
    {
      const byPart = new Map<string, CavettoEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "cavetto") continue;
        const checked = validateCavettoEdgeRecord(
          (l.est as { cavetto?: unknown } | undefined)?.cavetto);
        if ("error" in checked) continue; // buildCavetto names it
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = cavettoMiterPairingProblem(recs);
        if (problem) fail("cavetto_miter_unpaired", problem);
      }
    }
    // Tonguegroove corner pairing
    // (v428tonguegroovecorner): an adjacent corner
    // pair flies together or not at all — a missing/
    // asymmetric/mismatched partner record refuses
    // by name before any tonguegroove pass.
    {
      const byPart = new Map<string, TonguegrooveEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "tonguegroove") continue;
        const checked = validateTonguegrooveEdgeRecord(
          (l.est as { tonguegroove?: unknown } | undefined)?.tonguegroove);
        if ("error" in checked) continue; // buildTonguegroove names it
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = tonguegrooveCornerPairingProblem(recs);
        if (problem) fail("tonguegroove_corner_unpaired", problem);
      }
    }
    // Fingerjoint corner pairing
    // (v428fingerjointcorner): an adjacent corner
    // pair flies together or not at all — a missing/
    // asymmetric/mismatched partner record refuses
    // by name before any fingerjoint pass.
    {
      const byPart = new Map<string, FingerjointEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "fingerjoint") continue;
        const checked = validateFingerjointEdgeRecord(
          (l.est as { fingerjoint?: unknown } | undefined)?.fingerjoint);
        if ("error" in checked) continue;
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = fingerjointCornerPairingProblem(recs);
        if (problem) fail("fingerjoint_corner_unpaired", problem);
      }
    }
    // Halflap corner pairing
    // (v428halflapcorner): an adjacent corner pair
    // flies together or not at all — a missing/
    // asymmetric/mismatched partner record refuses
    // by name before any halflap pass. A mixed
    // lower+upper pair spans setups (lower side A,
    // upper side B), grouped by part alone.
    {
      const byPart = new Map<string, HalflapEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "halflap") continue;
        const checked = validateHalflapEdgeRecord(
          (l.est as { halflap?: unknown } | undefined)?.halflap);
        if ("error" in checked) continue; // buildHalflap names it
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = halflapCornerPairingProblem(recs);
        if (problem) fail("halflap_corner_unpaired", problem);
      }
    }
    // Bridle corner pairing
    // (v428bridlecorner): an adjacent corner pair
    // flies together or not at all — a missing/
    // asymmetric/mismatched partner record refuses
    // by name before any bridle pass. A mixed-face
    // pair spans setups, grouped by part alone.
    {
      const byPart = new Map<string, BridleEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "bridle") continue;
        const checked = validateBridleEdgeRecord(
          (l.est as { bridle?: unknown } | undefined)?.bridle);
        if ("error" in checked) continue; // buildBridle names it
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = bridleCornerPairingProblem(recs);
        if (problem) fail("bridle_corner_unpaired", problem);
      }
    }
    // Rabbet corner pairing
    // (v428rabbetcorner): an adjacent corner pair
    // flies together or not at all — a missing/
    // asymmetric/mismatched partner record refuses
    // by name before any rabbet pass. A mixed
    // top+bottom pair spans setups (top side A,
    // bottom side B), grouped by part alone.
    {
      const byPart = new Map<string, RabbetEdgeRecord[]>();
      for (const l of layers) {
        if (l.operation !== "rabbet") continue;
        const checked = validateRabbetEdgeRecord(
          (l.est as { rabbet?: unknown } | undefined)?.rabbet);
        if ("error" in checked) continue; // buildRabbet names it
        const key = l.part ?? "__single__";
        byPart.set(key, [...(byPart.get(key) ?? []), checked.record]);
      }
      for (const recs of byPart.values()) {
        const problem = rabbetCornerPairingProblem(recs);
        if (problem) fail("rabbet_corner_unpaired", problem);
      }
    }
    const partByName = new Map(parts.map((p) => [p.name, p]));
    const cutOrder = (job.cut_order as string[] | undefined) ?? ["drill", "pocket", "vcarve", "profile"];
    const clearanceZ = stockTop + 5.0;
    // The job's root DXF: prefer the file named after the job dir.
    const rootFiles = readdirSync(jobDir).filter((f: string) => f.toLowerCase().endsWith(".dxf"));
    let dxfName = rootFiles.find((f: string) => f === `${basename(jobDir)}.dxf`) ?? (rootFiles.length === 1 ? rootFiles[0] : undefined);
    if (!dxfName) {
      if (!rootFiles.length) fail("dxf_not_found", `no .dxf file in ${jobDir}`);
      fail("dxf_ambiguous", `multiple .dxf files in ${jobDir}: ${rootFiles.join(", ")}`);
    }
    const dxfText = decodeDxfBytes(readFileSync(join(jobDir, dxfName)));
    const ents = parseDxf(dxfText);
    const byLayer = entitiesToSegs(ents);
    // LWPOLYLINE chains via the shared reader rule: a closing
    // segment only for a dangling endpoint (appendLwplSegs) — the
    // legacy closed=true on joined edge-chains must not shortcut
    // the loop (bra20 P02 THROUGH_CUT open_loop fragments).
    appendLwplSegs(byLayer, parseLwpl(dxfText));
    // Assemble loops per job layer only: guide layers
    // (GUIDE_SIDE_B etc.) are operator drawings, never cut,
    // and assembling their overlapping outlines hung fresh
    // kookabus guides->toolpaths >600 s (v428kookabuschecka).
    const loopsByLayer = new Map<string, Loop[]>();
    const jobLayerNames = new Set(layers.map((l) => l.layer));
    for (const [name, segs] of byLayer) {
      if (!jobLayerNames.has(name)) continue;
      loopsByLayer.set(name, assemble(segs));
    }
    // Keep-outs for the neighbour-aware profile lead-in
    // (stock-triage M2, outline form v426capleadin): every part's
    // true outline — the closed loops of its outer-profile layers
    // (through-cut layers are interior slots, not the part
    // outline) — by name; buildProfile excludes the contour's own
    // part. A part with no closed outer-profile loop in the DXF
    // falls back to its footprint rect (unknown shape, conservative
    // — never a guess). A part with neither (single-part jobs carry
    // parts: null) contributes nothing — no neighbour to gouge.
    const keepOuts: LeadInKeepOut[] = (Array.isArray(job.parts) ? (job.parts as Record<string, unknown>[]) : [])
      .map((p): LeadInKeepOut | null => {
        const name = String(p["name"] ?? "");
        const loops: LeadInKeepOut["loops"] = [];
        for (const l of layers) {
          if (l.part !== name || l.operation !== "profile" || /THROUGH_CUT/.test(l.layer)) continue;
          for (const loop of loopsByLayer.get(l.layer) ?? []) {
            if (!loop.closed) continue;
            const pts: Pt[] = [];
            for (const s of loop.segs) pts.push(...segPoints(s, 2).slice(0, -1));
            loops.push({ segs: loop.segs, pts });
          }
        }
        const fp = p["footprint_mm"];
        const rect = (typeof p["x_mm"] === "number" && typeof p["y_mm"] === "number" && Array.isArray(fp) && fp.length >= 2 && typeof fp[0] === "number" && typeof fp[1] === "number")
          ? { x0: p["x_mm"] as number, y0: p["y_mm"] as number, x1: (p["x_mm"] as number) + (fp[0] as number), y1: (p["y_mm"] as number) + (fp[1] as number) }
          : null;
        if (!loops.length && !rect) return null;
        // Exact outline bbox: segment endpoints plus arc cardinal
        // extrema inside the span (sampled points can miss an
        // extremum by a sagitta, which would break the pre-filter's
        // outline-inside-bbox premise).
        let bbox = rect ?? { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
        if (loops.length) {
          bbox = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
          const eat = (q: Pt) => {
            bbox.x0 = Math.min(bbox.x0, q.x); bbox.y0 = Math.min(bbox.y0, q.y);
            bbox.x1 = Math.max(bbox.x1, q.x); bbox.y1 = Math.max(bbox.y1, q.y);
          };
          for (const loop of loops) for (const s of loop.segs) {
            eat(segStart(s)); eat(segEnd(s));
            if (s.kind === "arc") {
              const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
              for (const cardinal of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
                const rel = s.ccw ? norm(cardinal - s.a0) : norm(s.a0 - cardinal);
                if (rel <= span) eat({ x: s.c.x + s.r * Math.cos(cardinal), y: s.c.y + s.r * Math.sin(cardinal) });
              }
            }
          }
        }
        return { name, rect: rect ?? bbox, bbox, loops };
      })
      .filter((k): k is LeadInKeepOut => k !== null);
    // Emit in plan order (see the Cut order comment at the top):
    // the plan's layers list is the dependency-aware machining
    // order, and the generator must not re-sort it by operation.
    const planLayers = plan.layers;
    // ---- side-B program (v428sidebtoolpaths, F2c) ----
    // Census + flip datum + synthesised plan layers decide
    // the mode. Two-sided: registration + top work side A,
    // bottom features + deferred profile side B. Flip
    // refused after synthesis (guides finalised against
    // clamps): side-B/registration layers record a named
    // skip and the profile flies side A unmirrored — never
    // a flip the datum refused. Census with a ready flip
    // but no synthesised layers refuses by name instead of
    // silently omitting side B — per feature, structurally
    // (v428sidebplanmissing): a feature synthesis would not
    // fly (already cut from side A, through, non-rectangular
    // pocket with no validated outline) is accounted and
    // the job is one-sided (the old global SIDE-B+NOT
    // FLOWN flag-text exemption both refused an
    // already-cut-only job forever and exempted a
    // flown-eligible feature whenever any unrelated
    // not-flown flag existed; undercut ceilings are no
    // longer censused at all, v428kookabussidebgouge).
    // A flown-eligible feature with no side-B layers is a
    // pre-synthesis stored job: refuse, naming it.
    const censusParts = (Array.isArray(job.parts) ? (job.parts as Record<string, unknown>[]) : [])
      .filter((pt) => Array.isArray(pt.bottom_features) && (pt.bottom_features as unknown[]).length > 0);
    const flip = (job.flip_registration ?? null) as FlipRegistration | null;
    const readySheets = new Map<number, FlipSheetPlan>(
      (flip?.sheets ?? []).filter((sh) => sh.status === "ready").map((sh) => [sh.sheet, sh]),
    );
    const hasSideBLayers = planLayers.some(
      (l) => l.side === "B" || l.layer.startsWith("FLIP_REGISTRATION"),
    );
    const layoutSheetOf = (partName: string): number => {
      const layout = Array.isArray(job.layout) ? (job.layout as Record<string, unknown>[]) : [];
      const placement = layout.find((l) => l.name === partName);
      return typeof placement?.sheet === "number" ? placement.sheet : 0;
    };
    let sideBMode: "none" | "two-sided" | "flip-refused" = "none";
    if (censusParts.length > 0 && hasSideBLayers) {
      sideBMode = readySheets.size > 0 ? "two-sided" : "flip-refused";
    } else if (censusParts.length > 0 && readySheets.size > 0) {
      const unaccounted: string[] = [];
      for (const pt of censusParts) {
        const sheet = readySheets.get(layoutSheetOf(String(pt.name)));
        if (!sheet) continue;
        const thickness = sheet.thickness_mm ?? stockTop;
        for (const f of pt.bottom_features as BottomFeature[]) {
          if (bottomFeatureAlreadyCutLayer(layers as never, String(pt.name), f)) continue;
          if (isThroughBottomFeature(f, thickness)) continue;
          if (
            f.type === "pocket" &&
            Array.isArray(f.footprint_mm) &&
            f.footprint_mm.length === 4 &&
            f.footprint_mm.every((v) => Number.isFinite(v)) &&
            !bottomPocketFlown(f)
          ) continue;
          unaccounted.push(
            `${String(pt.name)} bottom ${f.type} footprint ` +
              `(${f.footprint_mm?.[0]},${f.footprint_mm?.[1]})..` +
              `(${f.footprint_mm?.[2]},${f.footprint_mm?.[3]}) depth ${f.depth_mm}`,
          );
        }
      }
      if (unaccounted.length > 0) {
        fail(
          "side_b_plan_missing",
          "this job carries bottom features and a ready flip registration but its plan " +
            "has no side-B layers for flown-eligible feature(s) " +
            `${unaccounted.join("; ")} (planned before side-B synthesis) — re-plan the job ` +
            "so the side-B program is planned, instead of silently omitting second-side work",
        );
      }
    }
    const flipSheetFor = (jl: JobLayer): FlipSheetPlan | null =>
      readySheets.get(layoutSheetOf(jl.part)) ?? null;
    if (sideBMode === "two-sided") {
      // Hostile checks against the FINAL datum (guides may
      // have relocated the holes after plan synthesis): a
      // flown bottom feature colliding with a dowel pin or
      // the fence, or a through feature censused as bottom
      // work, refuses by name — never a silent overlap or
      // a double-cut.
      for (const pt of censusParts) {
        const sheet = readySheets.get(layoutSheetOf(String(pt.name)));
        if (!sheet) continue;
        const thickness = sheet.thickness_mm ?? stockTop;
        for (const f of pt.bottom_features as BottomFeature[]) {
          if (isThroughBottomFeature(f, thickness)) {
            fail(
              "side_b_through_feature",
              `${String(pt.name)} bottom ${f.type} reaches the top face (floor Z ` +
                `${f.floor_z_mm} of ${thickness} stock) — it is a through feature ` +
                "side A already cuts; refusing to double-cut it on side B",
            );
          }
          const flownEligible = f.type === "drill" || bottomPocketFlown(f);
          if (!flownEligible) continue;
          const collision = sideBFeatureCollision(sheet, f);
          if (collision) {
            fail(
              collision.kind === "dowel"
                ? "side_b_feature_collides_dowel"
                : "side_b_feature_collides_fence",
              `${String(pt.name)} bottom ${f.type}: ${collision.detail} — ` +
                "move the feature, enlarge the stock, or re-layout, then re-run guides",
            );
          }
        }
      }
    }
    const operations: ToolpathEntry[] = [];
    const skippedAll: { layer: string; loop: number; reason: string; detail: string }[] = [];
    // Layers that emitted at least one move, and the outer-loop
    // indices each pocket layer skipped as tool_too_large: the
    // rapid-down gate. A drill or bore rapids down only when its
    // depends_on pocket is already in `emitted` (so the pocket ran
    // in this job) AND its opening disc lies inside that pocket's
    // cut region (boreDiscCleared — a geometric check, because
    // depends_on is a Z match, not a containment match). The gate
    // is the safety, not the plan order: a stale plan, a --only
    // run, a missing dependency, or a hole outside its pocket all
    // fall back to the full-depth cut, which is safe in any order.
    const emitted = new Set<string>();
    const pocketSkippedOuters = new Map<string, Set<number>>();
    // F13: the deeper removal regions adjacent to a pocket layer —
    // deeper pockets and through-cut profiles of the SAME part
    // only. A deeper pocket contributes its outers AND their island
    // loops as boundaries (the island rule: the annulus surrounds
    // the island, so the island's boundary is adjacent to the
    // removal region; containment is outer-minus-islands). A
    // profile contributes ALL its closed loops (its inner slots are
    // removal regions too). Facing, drill, and bore layers are not
    // removal regions for a step edge. Layers without a `part`
    // field belong to the single part, so both undefined counts as
    // the same part.
    const deeperFor = (jl: JobLayer): StepDeeperRegion[] => {
      const out: StepDeeperRegion[] = [];
      const samePart = (other: JobLayer): boolean => (other.part ?? null) === (jl.part ?? null);
      for (const other of layers) {
        if (other.layer === jl.layer || !samePart(other)) continue;
        const oloops = loopsByLayer.get(other.layer);
        if (!oloops) continue;
        if (
          other.operation === "pocket" &&
          other.floor_z != null &&
          jl.floor_z != null &&
          other.floor_z < jl.floor_z
        ) {
          out.push(...stepDeeperRegions(other.layer, oloops, "pocket"));
        } else if (other.operation === "profile") {
          out.push(...stepDeeperRegions(other.layer, oloops, "profile"));
        }
      }
      return out;
    };
    // Capped-tab cap surfaces (v428cappedtabplanner): every
    // OTHER flown same-part cut that can thin the material
    // under a profile's tab slot, as a generator-Z cap on the
    // tab band where the tab probe lies inside it. Top
    // pocket / through-cut / drill floors cap at their floor;
    // side-B bottom pockets/drills cap at the remaining web
    // (part top - depth). Outer profiles (interior is part
    // material), facing, vcarve and finish (sloped) never cap.
    // A flip-refused bottom cut is not flown, so it cannot cap.
    const flownLayers = new Set(planLayers.map((l) => l.layer));
    const capLoopPts = new Map<string, { pts: Pt[]; x0: number; y0: number; x1: number; y1: number }[]>();
    const capSurfacesFor = (
      jl: JobLayer, part: JobPart, tabThickMm = 0,
    ): TabCapSurface[] => {
      const out: TabCapSurface[] = [];
      for (const other of layers) {
        if (other.layer === jl.layer || !flownLayers.has(other.layer)) continue;
        if ((other.part ?? null) !== (jl.part ?? null)) continue;
        if (other.layer.startsWith("FLIP_REGISTRATION") || other.layer.startsWith("GUIDE")) continue;
        const otherTop = (other.part ? partByName.get(other.part)?.top_z : undefined) ?? part.top_z;
        const bottom = other.side === "bottom";
        if (bottom && sideBMode !== "two-sided") continue;
        if (other.operation === "pocket" && bottom) {
          const capZ = part.top_z - other.cut_depth;
          const outline = other.outline_mm;
          const fp = other.footprint_mm;
          if (outline) {
            out.push({ layer: other.layer, capZ, contains: (p) => pointInBottomOutline(p.x, p.y, outline) });
          } else if (fp && fp.length === 4) {
            out.push({ layer: other.layer, capZ, contains: (p) => p.x >= fp[0] && p.x <= fp[2] && p.y >= fp[1] && p.y <= fp[3] });
          }
        } else if (
          other.operation === "chamfer" &&
          (other.est?.chamfer_edge as unknown as { edge?: string; ring?: string } | undefined)?.edge === "bottom" &&
          (other.est?.chamfer_edge as unknown as { ring?: string } | undefined)?.ring !== "pocket" &&
          sideBMode === "two-sided" && tabThickMm > 0
        ) {
          // Bottom chamfer slope (v428chamfersideb): the
          // groove removes the tab band below the chamfer
          // plane; at the wall the plane stands height_mm
          // above the profile floor, so the physical tab
          // bridge is tabThick - height (the capZ form
          // prices exactly that remaining thickness).
          // Probes sit on the wall outline = chamfer
          // contour bbox expanded by the width. A partial
          // span (v428bottompartialchamfer) caps only
          // probes within a width of the measured span —
          // a tab on the sharp remainder keeps its full
          // bridge; a hostile span record keeps the
          // conservative bbox cap (the generator refuses
          // the span by name before it can cut).
          const rec = other.est!.chamfer_edge as unknown as {
            width_mm: number; height_mm: number; tip_margin_mm?: number;
            included_angle_deg?: number; partial?: unknown;
            centre_mm?: [number, number];
            contour_radius_mm?: number; wall_radius_mm?: number;
          };
          const bb = other.est!.bbox_mm as unknown as number[] | undefined;
          if (bb && bb.length === 4) {
            const wall: [number, number, number, number] = [
              bb[0]! - rec.width_mm, bb[1]! - rec.width_mm,
              bb[2]! + rec.width_mm, bb[3]! + rec.width_mm,
            ];
            const geom: PartialChamferGeom = {
              widthMm: rec.width_mm, heightMm: rec.height_mm,
              tipMarginMm: rec.tip_margin_mm ?? 0,
              angleDeg: (typeof other.est?.vbit_angle_deg === "number" ? other.est.vbit_angle_deg : undefined) ??
                rec.included_angle_deg ?? 90,
              ...(rec.centre_mm ? { centreMm: rec.centre_mm } : {}),
              ...(rec.contour_radius_mm !== undefined
                ? { contourRadiusMm: rec.contour_radius_mm }
                : {}),
              ...(rec.wall_radius_mm !== undefined
                ? { wallRadiusMm: rec.wall_radius_mm }
                : {}),
            };
            const checked = rec.partial !== undefined
              ? validatePartialSpan(rec.partial, geom)
              : null;
            const span = checked && "span" in checked ? checked.span : null;
            out.push({
              layer: other.layer,
              capZ: part.top_z - jl.cut_depth +
                Math.max(0, tabThickMm - rec.height_mm),
              contains: span
                ? (pt) => partialSpanDistanceMm(span, geom, pt) <=
                    rec.width_mm + 0.01
                : (pt) =>
                    pt.x >= wall[0] - 0.01 && pt.x <= wall[2] + 0.01 &&
                    pt.y >= wall[1] - 0.01 && pt.y <= wall[3] + 0.01,
            });
          }
        } else if (
          other.operation === "roundover" &&
          (other.est?.roundover as unknown as { edge?: string } | undefined)?.edge === "bottom" &&
          sideBMode === "two-sided" && tabThickMm > 0
        ) {
          // Bottom roundover arc (v428bottomedgesideb):
          // the groove removes the tab band below the
          // design arc; at the wall the arc stands R
          // above the profile floor, so the physical tab
          // bridge is tabThick - R (the capZ form prices
          // exactly that remaining thickness). Probes sit
          // on the wall outline = bottom-contour bbox
          // expanded by R, groove reach ball dia beyond.
          const rec = other.est?.roundover as unknown as {
            radius_mm?: unknown; ball_dia_mm?: unknown;
            route?: unknown; radius_bit?: { radius_mm?: unknown; dia_mm?: unknown };
          } | undefined;
          const bb = other.est?.bbox_mm as unknown as number[] | undefined;
          const reach = roundoverGrooveReachMm(rec as never);
          if (
            typeof rec?.radius_mm === "number" && Number.isFinite(rec.radius_mm) && rec.radius_mm > 0 &&
            reach !== null &&
            bb && bb.length === 4
          ) {
            out.push({
              layer: other.layer,
              capZ: part.top_z - jl.cut_depth +
                Math.max(0, tabThickMm - rec.radius_mm),
              contains: (pt) =>
                pt.x >= bb[0]! - reach - 0.01 && pt.x <= bb[2]! + reach + 0.01 &&
                pt.y >= bb[1]! - reach - 0.01 && pt.y <= bb[3]! + reach + 0.01,
            });
          }
        } else if (
          !bottom && other.operation === "roundover" &&
          ((other.est?.roundover as unknown as { edge?: string } | undefined)?.edge === undefined ||
            (other.est?.roundover as unknown as { edge?: string } | undefined)?.edge === "top") &&
          tabThickMm > 0
        ) {
          // Roundover groove (v428roundoverfly): the
          // lowest ball tip flies R+rb below the top
          // face; where that reaches into the tab band
          // the physical tab bridge is thinned to the
          // tip plane (conservative capZ form). Probes
          // sit on the wall outline = top-contour bbox
          // expanded by R, groove reach 2rb beyond it.
          const rec = other.est?.roundover as unknown as {
            radius_mm?: unknown; ball_dia_mm?: unknown;
            route?: unknown; radius_bit?: { radius_mm?: unknown; dia_mm?: unknown };
          } | undefined;
          const bb = other.est?.bbox_mm as unknown as number[] | undefined;
          const reach = roundoverGrooveReachMm(rec as never);
          const tipDepth = roundoverTipDepthMm(rec as never);
          if (
            typeof rec?.radius_mm === "number" && Number.isFinite(rec.radius_mm) && rec.radius_mm > 0 &&
            reach !== null && tipDepth !== null &&
            bb && bb.length === 4
          ) {
            const floorZ = part.top_z - jl.cut_depth;
            const tipZ = otherTop - other.start_depth - tipDepth;
            out.push({
              layer: other.layer,
              capZ: floorZ + Math.max(0, Math.min(tabThickMm, tipZ - floorZ)),
              contains: (pt) =>
                pt.x >= bb[0]! - reach - 0.01 && pt.x <= bb[2]! + reach + 0.01 &&
                pt.y >= bb[1]! - reach - 0.01 && pt.y <= bb[3]! + reach + 0.01,
            });
          }
        } else if ((other.operation === "drill" || other.operation === "bore") && other.centres?.length && other.diameter) {
          const capZ = bottom ? part.top_z - other.cut_depth : otherTop - other.start_depth - other.cut_depth;
          const r = other.diameter / 2;
          const centres = other.centres;
          out.push({ layer: other.layer, capZ, contains: (p) => centres.some(([x, y]) => Math.hypot(p.x - x, p.y - y) <= r) });
        } else if (!bottom && (other.operation === "pocket" || (other.operation === "profile" && /THROUGH_CUT/.test(other.layer)))) {
          const capZ = otherTop - other.start_depth - other.cut_depth;
          if (!capLoopPts.has(other.layer)) {
            capLoopPts.set(other.layer, (loopsByLayer.get(other.layer) ?? [])
              .filter((l) => l.closed)
              .map((l) => {
                const pts = loopPoints(l);
                return {
                  pts,
                  x0: Math.min(...pts.map((p) => p.x)), y0: Math.min(...pts.map((p) => p.y)),
                  x1: Math.max(...pts.map((p) => p.x)), y1: Math.max(...pts.map((p) => p.y)),
                };
              }));
          }
          const loops = capLoopPts.get(other.layer)!;
          if (loops.length) {
            out.push({
              layer: other.layer, capZ,
              contains: (p) => loops.some((l) => p.x >= l.x0 && p.x <= l.x1 && p.y >= l.y0 && p.y <= l.y1 && pointInLoop(p, l.pts)),
            });
          }
        }
      }
      return out;
    };
    // F13: one entry per pocket layer (per pass) where a step
    // overcut fired; the section gains a step_overcut array only
    // when non-empty, so jobs without an overcut keep a
    // byte-identical toolpaths section.
    const stepOvercutReport: StepOvercutReport[] = [];
    // Neighbour intended floors for the finish edge-kiss refusal
    // (v427ballnoseedgekiss), built once from the whole job.
    const finishNeighbours = finishNeighbourCtx(
      layers, planLayers, tools, loopsByLayer, partByName, parts[0]!, stockTop,
    );
    for (const pl of planLayers) {
      // Cancellation lands per plan layer (V4.10 slice C).
      throwIfCancelled(signal);
      const jl = layerByName.get(pl.layer);
      if (!jl) fail("layer_missing", `plan layer ${pl.layer} is not in job.json layers`);
      // Layers without a `part` field belong to the single part.
      const part = jl.part ? partByName.get(jl.part) : parts[0];
      if (!part) fail("part_missing", `layer ${pl.layer} names part ${jl.part}, not in job.json parts`);
      const tool = tools.get(pl.tool_id);
      if (!tool) fail("tool_unknown", `plan layer ${pl.layer} names tool ${pl.tool_id}, not in the chosen plan`);
      // Magnitude bounds at dispatch (v426toolmagnitudebounds):
      // dia and any positive stepover are judged seam-wide,
      // whatever operation flies the tool.
      assertToolMagnitude(tool, true);
      const loops = loopsByLayer.get(pl.layer);
      // V4.15: a finish layer has no DXF entities by design —
      // its geometry is the surface payload on the job layer.
      // Anything else without entities is still an error.
      const synthetic = jl.side === "bottom" || pl.layer.startsWith("FLIP_REGISTRATION");
      if (loops === undefined && !synthetic && (pl.operation !== "finish" || jl.surface === undefined)) {
        fail("layer_missing_in_dxf", `plan layer ${pl.layer} has no entities in ${dxfName}`);
      }
      const cutLoops = loops ?? [];
      let made: ToolpathEntry[] = [];
      let rapidDown = false;
      const sheet = sideBMode === "two-sided" ? flipSheetFor(jl) : null;
      const thickness = sheet?.thickness_mm ?? stockTop;
      const bPart: JobPart = { ...part, top_z: thickness };
      if (sideBMode === "flip-refused" && (pl.side === "B" || pl.layer.startsWith("FLIP_REGISTRATION"))) {
        // The datum refused after synthesis: record the
        // named skip, fly nothing for this layer. The
        // profile (side B in the plan) flies side A below.
        made = [{
          operation: pl.operation === "drill" && pl.kind === "bore" ? "bore" : pl.operation,
          layer: pl.layer, tool_id: tool.id,
          feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
          pass: { kind: "rough", stepdown_index: pl.operation === "drill" ? null : 0 },
          z_mm: null, z_top_mm: r3(thickness), z_bottom_mm: r3(thickness - jl.start_depth - jl.cut_depth),
          tabs: null, moves: [],
          skipped: [{
            loop: 0, reason: "flip_refused",
            detail: "flip registration refused at guides — side-B work is not flown and the profile stays on side A; do not flip this sheet",
          }],
          notes: ["flip registration refused — layer not flown (see job flags)"],
          side: pl.side ?? "B",
        }];
      }
      else if (pl.layer.startsWith("FLIP_REGISTRATION") && sheet) {
        // Registration holes at the FINAL datum pair.
        const regLayer: JobLayer = {
          ...jl,
          centres: sheet.registration_holes.map((h) => [h.x_mm, h.y_mm] as [number, number]),
          diameter: sheet.registration_holes[0]?.diameter_mm ?? jl.diameter,
          cut_depth: thickness,
        };
        made = [buildDrill(regLayer, pl, tool, bPart, clearanceZ, false)];
        made[0]!.notes.push(
          `flip registration holes D${regLayer.diameter} drilled on side A through ` +
            "the stock into the spoilboard (dowel datum for side B)",
        );
      }
      else if (jl.side === "bottom" && pl.operation === "pocket" && sheet) {
        const fp = jl.footprint_mm;
        if (!fp) fail("job_invalid", `side-B pocket layer ${pl.layer} carries no footprint_mm`);
        const mirrored = mirrorFootprint(sheet, fp!);
        // Non-rectangular floor (F2e): clear the mirrored
        // census outline with the top-side pocket machinery
        // (buildPocket rings/islands), never the bbox. A
        // hand-edited degenerate outline refuses by name.
        let loops: Loop[] = [rectLoop(mirrored)];
        let outlineNote = "";
        if (jl.outline_mm !== undefined) {
          const v = validateBottomPocketOutline({
            type: "pocket", side: "bottom",
            footprint_mm: fp!, depth_mm: jl.cut_depth,
            floor_z_mm: jl.cut_depth,
            area_mm2: typeof jl.est?.area_mm2 === "number" ? jl.est.area_mm2 : undefined,
            outline_mm: jl.outline_mm,
          });
          if ("error" in v) {
            fail(
              "side_b_outline_degenerate",
              `side-B pocket layer ${pl.layer}: ${v.error} — refusing to ` +
                "bbox-cut a non-rectangular bottom pocket; re-plan from the STEP",
            );
          }
          loops = bottomOutlineLoops(
            pl.layer, mirrorBottomOutline(sheet, (v as { outline: BottomOutline }).outline),
          ) as Loop[];
          outlineNote =
            `, non-rectangular floor cleared on its mirrored census outline ` +
            `(${(v as { outline: BottomOutline }).outline.outer.length} outer vertices), never bbox-cut`;
        }
        made = buildPocket(
          jl, pl, tool, bPart, clearanceZ, loops,
          { zTop: thickness, zBot: thickness - jl.cut_depth }, null, undefined, stepOvercutReport,
        );
        for (const e of made) {
          e.notes.push(
            `side-B bottom pocket in the flipped frame: footprint ` +
              `(${mirrored[0]},${mirrored[1]})..(${mirrored[2]},${mirrored[3]}), ` +
              `floor Z ${r3(thickness - jl.cut_depth)} (depth ${jl.cut_depth} from the former bottom face)` +
              outlineNote,
          );
        }
      }
      else if (jl.side === "bottom" && pl.operation === "spotdrill" && sheet) {
        const spotLayer: JobLayer = {
          ...jl,
          centres: (jl.centres ?? []).map(([x, y]) => mirrorPoint(sheet, x, y)),
        };
        made = [buildSpotDrill(spotLayer, pl, tool, bPart, clearanceZ, undefined,
          layers.find((q) => q.operation === "drill" && q.side === "bottom" &&
            (q.centres ?? []).some(([x, y]) =>
              (jl.centres ?? []).some(([cx, cy]) =>
                Math.abs(x - cx) <= 0.05 && Math.abs(y - cy) <= 0.05))),
          (layers.find((q) => q.operation === "reamerfinish" &&
            q.side === "bottom" &&
            (q.centres ?? []).some(([x, y]) =>
              (jl.centres ?? []).some(([cx, cy]) =>
                Math.abs(x - cx) <= 0.05 && Math.abs(y - cy) <= 0.05)))
            ?.est as { reamerfinish?: { drill_dia_mm?: number } } | undefined)
            ?.reamerfinish?.drill_dia_mm)];
        made[0]!.notes.push(
          "side-B bottom spot in the flipped frame at the mirrored centre, before the side-B drill",
        );
      }
      else if (jl.side === "bottom" && pl.operation === "reamerfinish" && sheet) {
        const reamerLayer: JobLayer = {
          ...jl,
          centres: (jl.centres ?? []).map(([x, y]) => mirrorPoint(sheet, x, y)),
        };
        made = [buildReamerFinish(reamerLayer, pl, tool, bPart, clearanceZ, undefined,
          layers.find((q) => q.operation === "drill" && q.side === "bottom" &&
            (q.centres ?? []).some(([x, y]) =>
              (jl.centres ?? []).some(([cx, cy]) =>
                Math.abs(x - cx) <= 0.05 && Math.abs(y - cy) <= 0.05))))];
        made[0]!.notes.push(
          "side-B bottom reamer finish in the flipped frame at the mirrored centre, after the side-B undersize drill",
        );
      }
      else if (jl.side === "bottom" && pl.operation === "rigidtapping" && sheet) {
        const rigidLayer: JobLayer = {
          ...jl,
          centres: (jl.centres ?? []).map(([x, y]) => mirrorPoint(sheet, x, y)),
        };
        made = [buildRigidTapping(rigidLayer, pl, tool, bPart, clearanceZ, undefined,
          layers.find((q) => q.operation === "drill" && q.side === "bottom" &&
            (q.centres ?? []).some(([x, y]) =>
              (jl.centres ?? []).some(([cx, cy]) =>
                Math.abs(x - cx) <= 0.05 && Math.abs(y - cy) <= 0.05))))];
        made[0]!.notes.push(
          "side-B bottom rigid tapping in the flipped frame at the mirrored centre, after the side-B tap drill",
        );
      }
      else if (jl.side === "bottom" && pl.operation === "drill" && sheet) {
        const drillLayer: JobLayer = {
          ...jl,
          centres: (jl.centres ?? []).map(([x, y]) => mirrorPoint(sheet, x, y)),
        };
        made = [buildDrill(drillLayer, pl, tool, bPart, clearanceZ, false)];
        made[0]!.notes.push(
          "side-B bottom drill in the flipped frame at the mirrored centre",
        );
      }
      else if (pl.operation === "spotdrill") {
        const wh = (job.workholding ?? null) as {
          clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
        } | null;
        const spotCtx: ChamferCollisionCtx = {
          keepOuts: keepOuts.map((ko) => ({
            name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts),
          })),
          clamps: (wh?.clamps ?? []).flatMap((c) => {
            if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
            if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
            const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
            const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
            const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
            return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
          }),
        };
        made = [buildSpotDrill(jl, pl, tool, part, clearanceZ, spotCtx,
          layers.find((q) => q.operation === "drill" && q.side !== "bottom" &&
            (q.centres ?? []).some(([x, y]) =>
              (jl.centres ?? []).some(([cx, cy]) =>
                Math.abs(x - cx) <= 0.05 && Math.abs(y - cy) <= 0.05))),
          (layers.find((q) => q.operation === "reamerfinish" &&
            q.side !== "bottom" &&
            (q.centres ?? []).some(([x, y]) =>
              (jl.centres ?? []).some(([cx, cy]) =>
                Math.abs(x - cx) <= 0.05 && Math.abs(y - cy) <= 0.05)))
            ?.est as { reamerfinish?: { drill_dia_mm?: number } } | undefined)
            ?.reamerfinish?.drill_dia_mm)];
      }
      else if (pl.operation === "reamerfinish") {
        const wh = (job.workholding ?? null) as {
          clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
        } | null;
        const reamerCtx: ChamferCollisionCtx = {
          keepOuts: keepOuts.map((ko) => ({
            name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts),
          })),
          clamps: (wh?.clamps ?? []).flatMap((c) => {
            if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
            if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
            const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
            const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
            const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
            return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
          }),
        };
        made = [buildReamerFinish(jl, pl, tool, part, clearanceZ, reamerCtx,
          layers.find((q) => q.operation === "drill" && q.side !== "bottom" &&
            (q.centres ?? []).some(([x, y]) =>
              (jl.centres ?? []).some(([cx, cy]) =>
                Math.abs(x - cx) <= 0.05 && Math.abs(y - cy) <= 0.05))))];
      }
      else if (pl.operation === "rigidtapping") {
        const wh = (job.workholding ?? null) as {
          clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
        } | null;
        const rigidCtx: ChamferCollisionCtx = {
          keepOuts: keepOuts.map((ko) => ({
            name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts),
          })),
          clamps: (wh?.clamps ?? []).flatMap((c) => {
            if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
            if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
            const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
            const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
            const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
            return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
          }),
        };
        made = [buildRigidTapping(jl, pl, tool, part, clearanceZ, rigidCtx,
          layers.find((q) => q.operation === "drill" && q.side !== "bottom" &&
            (q.centres ?? []).some(([x, y]) =>
              (jl.centres ?? []).some(([cx, cy]) =>
                Math.abs(x - cx) <= 0.05 && Math.abs(y - cy) <= 0.05))))];
      }
      else if (pl.operation === "drill") {
        const dep = typeof jl.depends_on === "string" ? jl.depends_on : null;
        if (dep !== null
          && layerByName.get(dep)?.operation === "pocket" && emitted.has(dep)) {
          const depLoops = loopsByLayer.get(dep);
          const skipped = pocketSkippedOuters.get(dep) ?? new Set<number>();
          rapidDown = depLoops !== undefined && boreDiscCleared(jl, depLoops, skipped);
        }
        const wh = (job.workholding ?? null) as {
          clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
        } | null;
        const drillCtx: ChamferCollisionCtx = {
          keepOuts: keepOuts.map((ko) => ({
            name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts),
          })),
          clamps: (wh?.clamps ?? []).flatMap((c) => {
            if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
            if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
            const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
            const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
            const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
            return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
          }),
        };
        made = [buildDrill(jl, pl, tool, part, clearanceZ, rapidDown, drillCtx)];
      }
      else if (pl.operation === "pocket" || pl.operation === "profile") {
        // Dogbone/T-bone relief (v428dogbonerelief) rides
        // the host pocket/profile entry: appended after
        // pocket clearing, inserted before the final
        // profile level (part still attached). Side-B
        // profile relief mirrors with the profile below.
        // A bottom-side layer carrying a relief record
        // refuses by name (bottom corners are not
        // censused/flown in this slice).
        if (pl.dogbone_relief && jl.side === "bottom") {
          fail("dogbone_side_b_unsupported",
            `Dogbone relief on bottom-side layer ${jl.layer} is not flown — bottom inside corners are not censused; square them by hand or re-plan from the STEP`);
        }
        // Common-line trim record for this profile
        // (v428commonline): the COMMONLINE layer naming
        // this part; validated here so a hostile record
        // refuses by name before any profile flies.
        let clTrim: CommonLineRecord | null = null;
        if (pl.operation === "profile") {
          const clLayer = layers.find((q) =>
            q.operation === "commonline" &&
            (q.est?.commonline as CommonLineRecord | undefined)?.parts?.includes(jl.part));
          if (clLayer !== undefined) {
            const checked = validateCommonLineRecord(clLayer.est?.commonline);
            if ("error" in checked) {
              fail("commonline_record_missing",
                `commonline layer ${clLayer.layer} carries no usable est.commonline record (${checked.error}) — refusing to trim profile ${jl.layer} by guess; re-plan from the STEP`);
            }
            clTrim = checked.record;
          }
        }
        made = pl.operation === "pocket"
          ? buildPocket(jl, pl, tool, part, clearanceZ, cutLoops, undefined, grain, deeperFor(jl), stepOvercutReport, {
              keepOuts: keepOuts.map((ko) => ({
                name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts),
              })),
              clamps: (((job.workholding ?? null) as {
                clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
              } | null)?.clamps ?? []).flatMap((c) => {
                if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
                if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
                const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
                const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
                const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
                return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
              }),
            })
          : buildProfile(jl, pl, tool, part, clearanceZ, cutLoops, keepOuts, grain, capSurfacesFor(jl, part, pl.tabs?.thickness_mm ?? 0), clTrim,
              // Clamps for the leadinout arc check
              // (v428leadinout); unused otherwise.
              (((job.workholding ?? null) as {
                clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
              } | null)?.clamps ?? []).flatMap((c) => {
                if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
                if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
                const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
                const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
                const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
                return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
              }));
        if (clTrim !== null) {
          for (const e of made) {
            e.notes.push(
              `common-line trim: shared segment ${clTrim.shared_length_mm} mm already flown once by ${clTrim.parts[0]}__COMMONLINE; this profile flies the remaining edges only, tabs on the remaining contour`,
            );
          }
        }
        if (pl.dogbone_relief) {
          const wh = (job.workholding ?? null) as {
            clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
          } | null;
          const neighbourSegs: [number, number, number, number][] = [];
          const neighbourCircles: [number, number, number][] = [];
          for (const other of layers) {
            if (other.operation === "drill" && Array.isArray(other.centres)) {
              for (const [hx, hy] of other.centres) {
                neighbourCircles.push([hx, hy, (other.hole_dia_mm ?? 0) / 2]);
              }
              continue;
            }
            for (const loop of loopsByLayer.get(other.layer) ?? []) {
              if (!loop.closed) continue;
              for (const sg of loop.segs) {
                const pts = segPoints(sg, 10);
                for (let i = 0; i + 1 < pts.length; i++) {
                  neighbourSegs.push([
                    pts[i]!.x, pts[i]!.y, pts[i + 1]!.x, pts[i + 1]!.y,
                  ]);
                }
              }
            }
          }
          const relief = buildDogboneRelief(
            jl, pl, tool, part, clearanceZ, cutLoops,
            {
              zTop: Math.max(...made.map((e) => e.z_top_mm)),
              zBot: Math.min(...made.map((e) => e.z_bottom_mm)),
            },
            {
              keepOuts: keepOuts
                .filter((ko) => ko.name !== jl.part)
                .map((ko) => ({ name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts) })),
              clamps: (wh?.clamps ?? []).flatMap((c) => {
                if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
                if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
                const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
                const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
                const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
                return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
              }),
              neighbourSegs,
              neighbourCircles,
              tabPositions: made.flatMap((e) =>
                (e.tabs?.positions ?? []).map((pos) => ({
                  s_mm: pos.s_mm, length_mm: e.tabs!.length_mm,
                }))),
            },
          );
          if (relief.length) {
            if (pl.operation === "profile" && made.length > 1) {
              made = [...made.slice(0, -1), ...relief, made[made.length - 1]!];
            } else {
              made = [...made, ...relief];
            }
          }
        }
        if (pl.operation === "profile" && sideBMode === "two-sided" && pl.side === "B" && sheet) {
          // Profile-last on side B: mirror the whole
          // profile (tabs included) into the flipped frame.
          mirrorMoves(made, sheet, thickness - part.top_z, part.top_z);
          for (const e of made) {
            e.notes.push(
              "profile last on side B (mirrored into the flipped frame); tabs " +
                "side-aware — they hold the part to the sheet through the flip " +
                "and the side-B cuts, released by hand after side B",
            );
          }
        }
      }
      else if (pl.operation === "facing") made = buildFacing(jl, pl, tool, part, clearanceZ, stockTop, cutLoops);
      else if (pl.operation === "vcarve") {
        // V4.25 F1: the flat-clearing endmill, when the layer's est
        // names one and the chosen plan carries it — else the V-bit
        // contour family clears the whole flat (F4 §4; a stale plan
        // that names none still cuts).
        // Plausibility (v426floorfilletguard): finite, >0 and no
        // wider than the V-bit (the producer invariant — largest
        // standard endmill <= bit, +1e-9). A negative/zero dia
        // matching a same-dia plan tool would shrink the flat
        // inset below the bit radius and raster into the slope;
        // an unbounded dia makes strip-contour generation
        // unbounded. Implausible = no flat tool (the fallback).
        const flatRaw = jl.est?.flat_endmill_dia_mm;
        const flatDia = typeof flatRaw === "number" && Number.isFinite(flatRaw)
          && flatRaw > 0 && flatRaw <= tool.dia_mm + 1e-9
          ? flatRaw : null;
        let flatTool: JobTool | undefined;
        if (flatDia !== null) {
          for (const t of tools.values()) {
            if (t.kind === "endmill" && Math.abs(t.dia_mm - flatDia) < 1e-6) { flatTool = t; break; }
          }
        }
        made = buildVCarve(jl, pl, tool, part, clearanceZ, cutLoops, flatTool ? { flatTool } : undefined);
      }
      else if (pl.operation === "chamfer") {
        // Edge chamfer (v428chamferdetect top,
        // v428chamfersideb bottom, v428circularchamfer
        // circular ring): a top chamfer flies side A only,
        // a bottom chamfer flies side B only (mirrored
        // through the flip datum, tip below the chamfer
        // bottom in the flipped frame). Any other pairing
        // is a stored/hand-edited job refusing by name —
        // never a chamfer cut from the wrong setup.
        // Neighbour/clamp groove collisions refuse in
        // buildChamfer from the ctx below. The check runs
        // in the side-A contour frame against the placed
        // clamps: in the flipped frame the groove mirrors
        // and the operator re-clamps mirrored, so the
        // mirrored-clamp collision set is the same isometry
        // (guides/clamp_check model). An outer ring also
        // checks the profile tab band.
        const edge = (jl.est?.chamfer_edge as unknown as { edge?: string } | undefined)?.edge ?? "top";
        if (jl.side === "bottom") {
          fail("chamfer_side_b_unsupported", `Chamfer layer ${jl.layer} is marked side:"bottom" (synthetic census form) — a bottom chamfer carries its contour in the DXF and flies as a plan side-B layer; re-plan from the STEP`);
        }
        if ((edge === "bottom" || edge === "bottom_pocket_floor") &&
            pl.side !== "B") {
          fail("chamfer_bottom_not_side_b", `Bottom-edge chamfer layer ${jl.layer} is planned on side ${pl.side ?? "A"} — it flies only in the side-B flip setup, never from side A; re-plan so synthesis dispositions it`);
        }
        if (edge !== "bottom" && pl.side === "B") {
          fail("chamfer_side_b_unsupported", `Top-edge chamfer layer ${jl.layer} is marked side-B — a top chamfer flies from side A only`);
        }
        const wh = (job.workholding ?? null) as {
          clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
        } | null;
        const chamferCtx: ChamferCollisionCtx = {
          keepOuts: keepOuts
            .filter((ko) => ko.name !== jl.part)
            .map((ko) => ({ name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts) })),
          clamps: (wh?.clamps ?? []).flatMap((c) => {
            if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
            if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
            const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
            const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
            const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
            return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
          }),
        };
        const profilePlan = planLayers.find((q) => {
          const ql = layerByName.get(q.layer);
          return q.operation === "profile" && q.tabs &&
            (ql?.part ?? null) === (jl.part ?? null);
        });
        if (profilePlan?.tabs) {
          chamferCtx.tabThicknessMm = profilePlan.tabs.thickness_mm;
          chamferCtx.partThicknessMm =
            layerByName.get(profilePlan.layer)?.cut_depth;
        }
        if (edge === "bottom") {
          if (!sheet) {
            fail("chamfer_bottom_no_flip", `Bottom-edge chamfer layer ${jl.layer} has no ready flip datum for its sheet — the mirrored side-B frame cannot register; re-run guides or chamfer on the router table`);
          }
          made = buildChamfer(jl, pl, tool, bPart, clearanceZ, cutLoops, chamferCtx);
          mirrorMoves(made, sheet!, 0, thickness);
          for (const e of made) {
            e.notes.push(
              "bottom-edge chamfer in the flipped side-B frame (contour " +
                "mirrored through the flip datum), before the side-B profile",
            );
          }
        } else {
          made = buildChamfer(jl, pl, tool, part, clearanceZ, cutLoops, chamferCtx);
        }
      }
      else if (pl.operation === "countersink") {
        // Countersink (v428countersinkfly top,
        // v428bottomcountersink bottom/pocket-floor): a
        // top/pocket-floor countersink flies side A only,
        // a bottom countersink flies side B only (mirrored
        // through the flip datum, opening plane at the
        // flipped stock top). Any other pairing is a
        // stored/hand-edited job refusing by name — never
        // a cone cut from the wrong setup. Neighbour/clamp
        // disc collisions refuse in buildCountersink from
        // the ctx below (side-A frame; flipped disc vs
        // mirrored re-clamp is the same isometry).
        const edge = (jl.est?.countersink as unknown as { edge?: string } | undefined)?.edge;
        if (jl.side === "bottom") {
          fail("countersink_side_b_unsupported", `Countersink layer ${jl.layer} is marked side:"bottom" (synthetic census form) — a bottom countersink carries its opening circle in the DXF and flies as a plan side-B layer; re-plan from the STEP`);
        }
        if ((edge === "bottom" || edge === "bottom_pocket_floor") && pl.side !== "B") {
          fail("countersink_bottom_not_side_b", `Bottom countersink layer ${jl.layer} is planned on side ${pl.side ?? "A"} — it flies only in the side-B flip setup, never from side A; re-plan so synthesis dispositions it`);
        }
        if (edge !== "bottom" && edge !== "bottom_pocket_floor" && pl.side === "B") {
          fail("countersink_side_b_unsupported", `Top/pocket-floor countersink layer ${jl.layer} is marked side-B — it flies from side A only`);
        }
        const wh = (job.workholding ?? null) as {
          clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
        } | null;
        const csCtx: ChamferCollisionCtx = {
          keepOuts: keepOuts
            .filter((ko) => ko.name !== jl.part)
            .map((ko) => ({ name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts) })),
          clamps: (wh?.clamps ?? []).flatMap((c) => {
            if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
            if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
            const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
            const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
            const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
            return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
          }),
        };
        if (edge === "bottom" || edge === "bottom_pocket_floor") {
          if (!sheet) {
            fail("countersink_bottom_no_flip", `Bottom countersink layer ${jl.layer} has no ready flip datum for its sheet — the mirrored side-B frame cannot register; re-run guides or countersink on the drill press`);
          }
          made = buildCountersink(jl, pl, tool, bPart, clearanceZ, cutLoops, csCtx);
          mirrorMoves(made, sheet!, 0, thickness);
          for (const e of made) {
            e.notes.push(
              `${edge === "bottom_pocket_floor" ? "bottom pocket floor" : "bottom"} countersink in the flipped side-B frame (hole axis ` +
                "mirrored through the flip datum), after the side-B " +
                "pocket/drill and before the side-B profile",
            );
          }
        } else {
          made = buildCountersink(jl, pl, tool, part, clearanceZ, cutLoops, csCtx);
        }
      }
      else if (pl.operation === "thread_milling") {
        // Thread milling (v428threadmilling top,
        // v428bottomthreadmilling bottom): a top thread
        // flies side A only, a bottom thread flies side
        // B only (mirrored through the flip datum, helix
        // built CW pre-mirror so it lands right-hand in
        // machine coordinates). Any other pairing is a
        // stored/hand-edited job refusing by name — never
        // a thread cut from the wrong setup. Neighbour/
        // clamp major-disc collisions refuse in
        // buildThreadMilling from the ctx below (side-A
        // frame; flipped disc vs mirrored re-clamp is the
        // same isometry).
        const edge = (jl.est?.thread_milling as unknown as { edge?: string } | undefined)?.edge;
        if (jl.side === "bottom") {
          fail("thread_milling_side_b_unsupported", `thread_milling layer ${jl.layer} is marked side:"bottom" (synthetic census form) — a bottom thread carries its major circle in the DXF and flies as a plan side-B layer; re-plan from the STEP or hand tap`);
        }
        if ((edge === "bottom" || edge === "bottom_pocket_floor") && pl.side !== "B") {
          fail("thread_milling_bottom_not_side_b", `Bottom thread_milling layer ${jl.layer} is planned on side ${pl.side ?? "A"} — it flies only in the side-B flip setup, never from side A; re-plan so synthesis dispositions it or hand tap`);
        }
        if (edge !== "bottom" && edge !== "bottom_pocket_floor" && pl.side === "B") {
          fail("thread_milling_side_b_unsupported", `${edge === "pocket_floor" ? "Pocket-floor" : "Top"} thread_milling layer ${jl.layer} is marked side-B — a ${edge === "pocket_floor" ? "pocket-floor" : "top-face"} thread flies from side A only; re-plan from the STEP or hand tap`);
        }
        const wh = (job.workholding ?? null) as {
          clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
        } | null;
        const tmCtx: ChamferCollisionCtx = {
          keepOuts: keepOuts
            .filter((ko) => ko.name !== jl.part)
            .map((ko) => ({ name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts) })),
          clamps: (wh?.clamps ?? []).flatMap((c) => {
            if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
            if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
            const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
            const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
            const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
            return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
          }),
        };
        if (edge === "bottom" || edge === "bottom_pocket_floor") {
          if (!sheet) {
            fail("thread_milling_bottom_no_flip", `Bottom thread_milling layer ${jl.layer} has no ready flip datum for its sheet — the mirrored side-B frame cannot register; re-run guides or hand tap`);
          }
          made = buildThreadMilling(jl, pl, tool, bPart, clearanceZ, cutLoops, tmCtx);
          mirrorMoves(made, sheet!, 0, thickness);
          for (const e of made) {
            e.notes.push(
              `${edge === "bottom_pocket_floor" ? "bottom pocket floor" : "bottom"} thread milling in the flipped side-B frame (hole axis ` +
                "mirrored through the flip datum, right-hand helix in machine " +
                "coordinates), after the side-B pocket/drill/countersink and before " +
                "the side-B profile",
            );
          }
        } else {
          made = buildThreadMilling(jl, pl, tool, part, clearanceZ, cutLoops, tmCtx);
        }
      }
      else if (pl.operation === "commonline") {
        // Common-line shared edge (v428commonline):
        // side A only, before the trimmed profiles
        // (rank 1.9). Neighbour/clamp capsule collisions
        // refuse in the builder; the two sharing parts
        // are excluded from keep-outs by the builder.
        if (jl.side === "bottom" || pl.side === "B") {
          fail("commonline_side_b_unsupported",
            `Commonline layer ${jl.layer} is marked side-B — the shared edge flies from side A only, before the remaining profiles; re-plan from the STEP or hand-cut the shared edge`);
        }
        const wh = (job.workholding ?? null) as {
          clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
        } | null;
        const clCtx: ChamferCollisionCtx = {
          keepOuts: keepOuts.map((ko) => ({
            name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts),
          })),
          clamps: (wh?.clamps ?? []).flatMap((c) => {
            if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
            if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
            const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
            const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
            const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
            return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
          }),
        };
        made = buildCommonline(jl, pl, tool, part, clearanceZ, cutLoops, clCtx);
      }
      else if (pl.operation === "keyhole" || pl.operation === "tslot" || pl.operation === "dovetail" || pl.operation === "fluting" || pl.operation === "dado" || pl.operation === "mortise" || pl.operation === "tenon" || pl.operation === "biscuit" || pl.operation === "pocketscrew" || pl.operation === "hingecup" || pl.operation === "camlock" || pl.operation === "shelfpin" || pl.operation === "ventslot" || pl.operation === "orringgroove" || pl.operation === "kerfbend" || pl.operation === "penciltrace" || pl.operation === "waterline" || pl.operation === "flowline" || pl.operation === "foldvgroove" || pl.operation === "ogee" || pl.operation === "cove" || pl.operation === "bead" || pl.operation === "thumbnail" || pl.operation === "astragal" || pl.operation === "ovolo" || pl.operation === "scotia" || pl.operation === "cavetto" || pl.operation === "tonguegroove" || pl.operation === "fingerjoint" || pl.operation === "halflap" || pl.operation === "bridle" || pl.operation === "rabbet") {
        // Modeled keyhole slot (v428keyholeslot) /
        // T-slot groove (v428tslotgroove): a top layer
        // flies side A only, a bottom layer flies side
        // B only (mirrored through the flip datum). Any
        // other pairing refuses by name — never a slot
        // cut from the wrong setup. Neighbour/clamp/tab
        // capsule collisions refuse in the builder from
        // the ctx below (side-A frame; flipped capsule
        // vs mirrored re-clamp is the same isometry).
        const khOp = pl.operation;
        const khName = khOp === "tslot" ? "T-slot groove" : khOp === "dovetail" ? "dovetail groove" : khOp === "fluting" ? "fluting groove" : khOp === "ogee" ? "ogee edge" : khOp === "cove" ? "cove edge" : khOp === "bead" ? "bead edge" : khOp === "thumbnail" ? "thumbnail edge" : khOp === "astragal" ? "astragal edge" : khOp === "ovolo" ? "ovolo edge" : khOp === "scotia" ? "scotia edge" : khOp === "cavetto" ? "cavetto edge" : khOp === "tonguegroove" ? "tongue/groove edge" : khOp === "fingerjoint" ? "pins/sockets edge" : khOp === "halflap" ? "half-lap edge" : khOp === "rabbet" ? "rabbet edge" : khOp === "dado" ? "dado groove" : khOp === "mortise" ? "mortise socket" : khOp === "tenon" ? "tenon cheek" : khOp === "biscuit" ? "biscuit slot" : khOp === "pocketscrew" ? "pocket-screw slot" : khOp === "hingecup" ? "hinge cup" : khOp === "camlock" ? "cam lock" : khOp === "shelfpin" ? "shelf-pin row" : khOp === "foldvgroove" ? "fold V-groove" : khOp === "ventslot" ? "vent slot array" : khOp === "orringgroove" ? "O-ring groove" : khOp === "kerfbend" ? "kerf-bend living hinge" : khOp === "penciltrace" ? "pencil trace valley" : khOp === "waterline" ? "waterline steep wall" : khOp === "flowline" ? "flowline trough" : khOp === "bridle" ? "bridle tenon/mortise segment" : "keyhole";
        const edge = ((khOp === "tslot" ? jl.est?.tslot : khOp === "dovetail" ? jl.est?.dovetail : khOp === "fluting" ? jl.est?.fluting : khOp === "ogee" ? jl.est?.ogee : khOp === "cove" ? jl.est?.cove : khOp === "bead" ? jl.est?.bead : khOp === "thumbnail" ? jl.est?.thumbnail : khOp === "astragal" ? jl.est?.astragal : khOp === "ovolo" ? jl.est?.ovolo : khOp === "scotia" ? jl.est?.scotia : khOp === "cavetto" ? jl.est?.cavetto : khOp === "tonguegroove" ? jl.est?.tonguegroove : khOp === "fingerjoint" ? jl.est?.fingerjoint : khOp === "halflap" ? jl.est?.halflap : khOp === "rabbet" ? jl.est?.rabbet : khOp === "dado" ? jl.est?.dado : khOp === "mortise" ? jl.est?.mortise : khOp === "tenon" ? jl.est?.tenon : khOp === "biscuit" ? jl.est?.biscuit : khOp === "pocketscrew" ? jl.est?.pocketscrew : khOp === "hingecup" ? jl.est?.hingecup : khOp === "camlock" ? jl.est?.camlock : khOp === "shelfpin" ? jl.est?.shelfpin : khOp === "foldvgroove" ? jl.est?.foldvgroove : khOp === "ventslot" ? jl.est?.ventslot : khOp === "orringgroove" ? jl.est?.orringgroove : khOp === "kerfbend" ? jl.est?.kerfbend : khOp === "penciltrace" ? jl.est?.penciltrace : khOp === "waterline" ? jl.est?.waterline : khOp === "flowline" ? jl.est?.flowline : khOp === "bridle" ? jl.est?.bridle : jl.est?.keyhole) as unknown as { edge?: string } | undefined)?.edge;
        if (jl.side === "bottom") {
          fail(`${khOp}_side_b_unsupported`, `${khOp} layer ${jl.layer} is marked side:"bottom" (synthetic census form) — a bottom layer carries its undercut capsule in the DXF and flies as a plan side-B layer; re-plan from the STEP or hand-cut the ${khName}`);
        }
        if ((edge === "bottom" || edge === "bottom_pocket_floor") &&
            pl.side !== "B") {
          fail(`${khOp}_bottom_not_side_b`, `Bottom ${khOp} layer ${jl.layer} is planned on side ${pl.side ?? "A"} — it flies only in the side-B flip setup, never from side A; re-plan so synthesis dispositions it or hand-cut the ${khName}`);
        }
        if (edge !== "bottom" && edge !== "bottom_pocket_floor" &&
            pl.side === "B") {
          fail(`${khOp}_side_b_unsupported`, `Top ${khOp} layer ${jl.layer} is marked side-B — a top-face/pocket-floor ${khName} flies from side A only; re-plan from the STEP or hand-cut the ${khName}`);
        }
        const wh = (job.workholding ?? null) as {
          clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
        } | null;
        const khCtx: ChamferCollisionCtx = {
          keepOuts: keepOuts
            .filter((ko) => ko.name !== jl.part)
            .map((ko) => ({ name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts) })),
          clamps: (wh?.clamps ?? []).flatMap((c) => {
            if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
            if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
            const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
            const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
            const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
            return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
          }),
        };
        const profilePlan = planLayers.find((q) => {
          const ql = layerByName.get(q.layer);
          return q.operation === "profile" && q.tabs &&
            (ql?.part ?? null) === (jl.part ?? null);
        });
        if (profilePlan?.tabs) {
          khCtx.tabThicknessMm = profilePlan.tabs.thickness_mm;
          khCtx.partThicknessMm = thickness;
        }
        if (edge === "bottom" || edge === "bottom_pocket_floor") {
          if (!sheet) {
            fail(`${khOp}_bottom_no_flip`, `Bottom ${khOp} layer ${jl.layer} has no ready flip datum for its sheet — the mirrored side-B frame cannot register; re-run guides or hand-cut the ${khName}`);
          }
          made = khOp === "tslot"
            ? buildTslot(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
            : khOp === "dovetail"
              ? buildDovetail(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
              : khOp === "fluting"
                ? buildFluting(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "dado"
                  ? buildDado(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "mortise"
                  ? buildMortise(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "tenon"
                  ? buildTenon(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "biscuit"
                  ? buildBiscuit(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "pocketscrew"
                  ? buildPocketScrew(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "hingecup"
                  ? buildHingecup(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "camlock"
                  ? buildCamlock(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "shelfpin"
                  ? buildShelfpin(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "foldvgroove"
                  ? buildFoldvgroove(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "ventslot"
                  ? buildVentslot(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "orringgroove"
                  ? buildOrringgroove(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "kerfbend"
                  ? buildKerfbend(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "penciltrace"
                  ? buildPenciltrace(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "waterline"
                  ? buildWaterline(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "flowline"
                  ? buildFlowline(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "ogee"
                  ? buildOgee(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "cove"
                  ? buildCove(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "bead"
                  ? buildBead(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "thumbnail"
                  ? buildThumbnail(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "astragal"
                  ? buildAstragal(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "ovolo"
                  ? buildOvolo(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "scotia"
                  ? buildScotia(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "cavetto"
                  ? buildCavetto(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "tonguegroove"
                  ? buildTonguegroove(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "fingerjoint"
                  ? buildFingerjoint(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "halflap"
                  ? buildHalflap(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "rabbet"
                  ? buildRabbet(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                : khOp === "bridle"
                  ? buildBridle(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx)
                  : buildKeyhole(jl, pl, tool, bPart, clearanceZ, cutLoops, khCtx);
          mirrorMoves(made, sheet!, 0, thickness);
          for (const e of made) {
            e.notes.push(
              `${edge === "bottom_pocket_floor" ? "bottom pocket floor" : "bottom"} ${khName} in the flipped side-B frame (centreline ` +
                "mirrored through the flip datum), after the side-B " +
                `${edge === "bottom_pocket_floor" ? "host pocket" : ""}${khOp === "fluting" || khOp === "dado" || khOp === "mortise" || khOp === "tenon" ? "" : khOp === "biscuit" || khOp === "pocketscrew" || khOp === "hingecup" || khOp === "camlock" || khOp === "shelfpin" || khOp === "foldvgroove" || khOp === "orringgroove" ? "" : `${edge === "bottom_pocket_floor" ? " and " : ""}${khOp === "dovetail" ? "opening" : "entry/slot"} pocket`} and before the side-B profile`,
                `${edge === "bottom_pocket_floor" ? "host pocket" : ""}${khOp === "fluting" || khOp === "dado" || khOp === "mortise" || khOp === "tenon" ? "" : khOp === "biscuit" || khOp === "pocketscrew" || khOp === "hingecup" || khOp === "camlock" || khOp === "shelfpin" || khOp === "ventslot" || khOp === "orringgroove" || khOp === "kerfbend" || khOp === "penciltrace" || khOp === "waterline" || khOp === "flowline" ? "" : `${edge === "bottom_pocket_floor" ? " and " : ""}${khOp === "dovetail" ? "opening" : "entry/slot"} pocket`} and before the side-B profile`,
            );
          }
        } else {
          made = khOp === "tslot"
            ? buildTslot(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
            : khOp === "dovetail"
              ? buildDovetail(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
              : khOp === "fluting"
                ? buildFluting(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "dado"
                  ? buildDado(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "mortise"
                  ? buildMortise(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "tenon"
                  ? buildTenon(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "biscuit"
                  ? buildBiscuit(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "pocketscrew"
                  ? buildPocketScrew(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "hingecup"
                  ? buildHingecup(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "camlock"
                  ? buildCamlock(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "shelfpin"
                  ? buildShelfpin(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "foldvgroove"
                  ? buildFoldvgroove(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "ventslot"
                  ? buildVentslot(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "orringgroove"
                  ? buildOrringgroove(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "kerfbend"
                  ? buildKerfbend(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "penciltrace"
                  ? buildPenciltrace(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "waterline"
                  ? buildWaterline(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "flowline"
                  ? buildFlowline(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "ogee"
                  ? buildOgee(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "cove"
                  ? buildCove(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "bead"
                  ? buildBead(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "thumbnail"
                  ? buildThumbnail(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "astragal"
                  ? buildAstragal(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "ovolo"
                  ? buildOvolo(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "scotia"
                  ? buildScotia(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "cavetto"
                  ? buildCavetto(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "tonguegroove"
                  ? buildTonguegroove(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "fingerjoint"
                  ? buildFingerjoint(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "halflap"
                  ? buildHalflap(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "rabbet"
                  ? buildRabbet(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                : khOp === "bridle"
                  ? buildBridle(jl, pl, tool, part, clearanceZ, cutLoops, khCtx)
                  : buildKeyhole(jl, pl, tool, part, clearanceZ, cutLoops, khCtx);
        }
      }
      else if (pl.operation === "roundover") {
        // Edge roundover (v428roundoverfly top,
        // v428bottomedgesideb bottom): a top roundover
        // flies side A only, a bottom roundover flies
        // side B only (mirrored through the flip datum).
        // Any other pairing is a stored/hand-edited job
        // refusing by name — never an edge cut from the
        // wrong setup.
        const rec = jl.est?.roundover as unknown as {
          radius_mm?: unknown; ball_dia_mm?: unknown; edge?: unknown;
        } | undefined;
        const edge = rec?.edge ?? "top";
        if (jl.side === "bottom") {
          fail("roundover_side_b_unsupported", `Roundover layer ${jl.layer} is marked side:"bottom" (synthetic census form) — a bottom roundover carries its contour in the DXF and flies as a plan side-B layer; re-plan from the STEP`);
        }
        const bottomEdge = edge === "bottom" ||
          edge === "bottom_pocket_top" || edge === "bottom_hole";
        if (bottomEdge && pl.side !== "B") {
          fail("roundover_bottom_not_side_b", `Bottom-edge roundover layer ${jl.layer} is planned on side ${pl.side ?? "A"} — it flies only in the side-B flip setup, never from side A; re-plan so synthesis dispositions it`);
        }
        if (!bottomEdge && pl.side === "B") {
          fail("roundover_side_b_unsupported", `Top-edge roundover layer ${jl.layer} is marked side-B — a top roundover flies from side A only`);
        }
        // Hostile collisions: the route groove reaches
        // R+ball dia (ball) or the form placement reach
        // (radius-bit) from the edge contour; a
        // neighbour part outline or clamp footprint
        // inside that reach would be cut — buildRoundover
        // refuses by name from this ctx. Side-A contour
        // frame against placed clamps, as the chamfer
        // dispatch: flipped groove vs mirrored re-clamp
        // is the same isometry.
        const wh = (job.workholding ?? null) as {
          clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
        } | null;
        const roundCollisionCtx: ChamferCollisionCtx = {
          keepOuts: keepOuts
            .filter((ko) => ko.name !== jl.part)
            .map((ko) => ({ name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts) })),
          clamps: (wh?.clamps ?? []).flatMap((c) => {
            if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
            if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
            const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
            const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
            const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
            return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
          }),
        };
        const profilePlan = planLayers.find((q) => {
          const ql = layerByName.get(q.layer);
          return q.operation === "profile" && q.tabs &&
            (ql?.part ?? null) === (jl.part ?? null);
        });
        const roundCtx: ChamferCollisionCtx = {
          ...roundCollisionCtx,
          ...(profilePlan?.tabs
            ? {
                tabThicknessMm: profilePlan.tabs.thickness_mm,
                partThicknessMm: thickness,
              }
            : {}),
        };
        if (bottomEdge) {
          if (!sheet) {
            fail("roundover_bottom_no_flip", `Bottom-edge roundover layer ${jl.layer} has no ready flip datum for its sheet — the mirrored side-B frame cannot register; re-run guides or round over on the router table`);
          }
          made = buildRoundover(jl, pl, tool, bPart, clearanceZ, cutLoops, roundCtx);
          mirrorMoves(made, sheet!, 0, thickness);
          for (const e of made) {
            e.notes.push(
              "bottom-edge roundover in the flipped side-B frame (contour " +
                "mirrored through the flip datum), before the side-B profile",
            );
          }
        } else {
          made = buildRoundover(jl, pl, tool, part, clearanceZ, cutLoops, roundCtx);
        }
      }
      else if (pl.operation === "engraving") {
        // Modeled engraving groove (v428engraving top,
        // v428bottomengraving bottom): a top groove
        // flies side A only, a bottom groove flies side
        // B only (mirrored through the flip datum, arc
        // handedness flipped by the mirror). Any other
        // pairing is a stored/hand-edited job refusing
        // by name — never a groove cut from the wrong
        // setup. Neighbour/clamp/tab collisions refuse
        // in buildEngraving from the ctx below (side-A
        // frame; flipped groove vs mirrored re-clamp is
        // the same isometry).
        const face = (jl.est?.engraving as unknown as { face?: string } | undefined)?.face;
        if (jl.side === "bottom") {
          fail("engraving_side_b_unsupported", `Engraving layer ${jl.layer} is marked side:"bottom" (synthetic census form) — a bottom groove carries its centreline contour in the DXF and flies as a plan side-B layer; re-plan from the STEP or engrave by hand`);
        }
        if (face === "bottom" && pl.side !== "B") {
          fail("engraving_bottom_not_side_b", `Bottom engraving layer ${jl.layer} is planned on side ${pl.side ?? "A"} — it flies only in the side-B flip setup, never from side A; re-plan so synthesis dispositions it or engrave by hand`);
        }
        if (face !== "bottom" && pl.side === "B") {
          fail("engraving_side_b_unsupported", `Top engraving layer ${jl.layer} is marked side-B — a top-face groove flies from side A only; re-plan from the STEP or engrave by hand`);
        }
        const wh = (job.workholding ?? null) as {
          clamps?: { clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown; footprint_mm?: unknown; sheet?: unknown }[];
        } | null;
        const engCtx: ChamferCollisionCtx = {
          keepOuts: keepOuts
            .filter((ko) => ko.name !== jl.part)
            .map((ko) => ({ name: ko.name, pts: ko.loops.flatMap((lp) => lp.pts) })),
          clamps: (wh?.clamps ?? []).flatMap((c) => {
            if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return [];
            if (typeof c.sheet === "number" && c.sheet !== layoutSheetOf(jl.part)) return [];
            const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
            const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
            const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
            return [{ id: String(c.clamp_id ?? "?"), x: c.x_mm, y: c.y_mm, w, d }];
          }),
        };
        const profilePlan = planLayers.find((q) => {
          const ql = layerByName.get(q.layer);
          return q.operation === "profile" && q.tabs &&
            (ql?.part ?? null) === (jl.part ?? null);
        });
        if (profilePlan?.tabs) {
          engCtx.tabThicknessMm = profilePlan.tabs.thickness_mm;
          engCtx.partThicknessMm = thickness;
        }
        if (face === "bottom") {
          if (!sheet) {
            fail("engraving_bottom_no_flip", `Bottom engraving layer ${jl.layer} has no ready flip datum for its sheet — the mirrored side-B frame cannot register; re-run guides or engrave by hand`);
          }
          made = buildEngraving(jl, pl, tool, bPart, clearanceZ, cutLoops, engCtx);
          mirrorMoves(made, sheet!, 0, thickness);
          for (const e of made) {
            e.notes.push(
              "bottom engraving in the flipped side-B frame (stroke " +
                "centrelines mirrored through the flip datum, arc " +
                "handedness correct in machine coordinates), after " +
                "the side-B pocket/drill and before the side-B profile",
            );
          }
        } else {
          made = buildEngraving(jl, pl, tool, part, clearanceZ, cutLoops, engCtx);
        }
      }
      else if (pl.operation === "finish") made = [buildFinish(jl, pl, tool, part, clearanceZ, finishNeighbours)];
      else fail("operation_unknown", `plan layer ${pl.layer} has unknown operation ${pl.operation}`);
      if (sideBMode !== "none") {
        for (const e of made) {
          if (e.side === undefined) {
            e.side = sideBMode === "flip-refused" ? "A" : (pl.side ?? "A");
          }
        }
      }
      let moves = 0;
      for (const e of made) {
        console.error(`toolpaths: ${e.layer} ${e.operation} pass=${e.pass.kind} level=${e.pass.stepdown_index} moves=${e.moves.length}`);
        for (const s of e.skipped) {
          skippedAll.push({ layer: e.layer, ...s });
          if (s.reason === "tool_too_large" && pl.operation === "pocket") {
            if (!pocketSkippedOuters.has(pl.layer)) pocketSkippedOuters.set(pl.layer, new Set());
            pocketSkippedOuters.get(pl.layer)!.add(s.loop);
          }
        }
        moves += e.moves.length;
        operations.push(e);
      }
      if (moves > 0) emitted.add(pl.layer);
    }
    const stats = { operations: operations.length, moves: 0, rapid: 0, feed: 0, arc: 0 };
    for (const e of operations) for (const m of e.moves) { stats.moves++; stats[m.t]++; }
    const section = {
      version: 1,
      generator: "ts/toolpaths.ts",
      plan: chosenLetter,
      clearance_z_mm: r3(clearanceZ),
      z_model: "Z=0 at bottom of stock; part tops at own z_top (bottom-aligned); stock top is stockTop (material, else tallest CUT part z_top — B7, suggested never sets it); facing cuts stockTop down to the part top; cut-bottom Z = z_top - start_depth - cut_depth" +
        (sideBMode === "two-sided"
          ? "; side-B operations are in the flipped frame (Z=0 at the spoilboard face after the flip, stock top = sheet thickness, XY mirrored through the flip datum)"
          : ""),
      cut_order: cutOrder,
      operations,
      skipped: skippedAll,
      stats,
      ...(stepOvercutReport.length ? { step_overcut: stepOvercutReport } : {}),
    };
    // V3.14: motion time, from the same duration model the 3D view's
    // playback timeline uses (flattenToolpaths). It is derived data —
    // a deterministic function of the moves — so the rerun identity
    // comparison ignores these three fields (mldxf.py) and old v3
    // jobs gain them on their next toolpaths run.
    const motion = summarizeMotion(flattenToolpaths(section as unknown as ToolpathsIn));
    const sectionWithMotion = {
      ...section,
      motion_time_s: r1(motion.totalSeconds),
      motion_by_tool: r1map(motion.byTool),
      motion_by_operation: r1map(motion.byOperation),
    };
    return { ok: true, toolpaths: sectionWithMotion, stats };
  } catch (e) {
    if (isNamed(e)) {
      return { ok: false, error: e.code, message: e.message };
    }
    // A named library error (tool_invalid from the profile seam)
    // keeps its name; only an unnamed throw is internal_error.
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
    console.log(JSON.stringify({ ok: false, error: "usage_error", message: "usage: bun ts/toolpaths.ts <job-dir>" }));
    process.exit(1);
  }
  const body = toolpathsEnvelope(jobDirArg);
  console.log(JSON.stringify(body));
  process.exit(body.ok === true ? 0 : body.error === "internal_error" ? 2 : 1);
}

if (import.meta.main) main();
