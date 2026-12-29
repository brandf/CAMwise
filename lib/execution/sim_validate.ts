// execution/sim_validate.ts — F10: post-sim stock validation
// (check B). The design lives in
// `files/V3_SIM_VALIDATOR_DESIGN.md`; the interface contract in
// `files/V4_SIM_SPEC.md` §11.
//
// Check A (`sim --verify`, sim_verify.ts) proves the toolpaths
// execute the job's layers. Check B proves the finished stock
// IS the part: it classifies every sim interval against the
// part solid (the classifier's geometry, NOT the toolpaths) and
// flood-fills from the part to test release. A wrong layer the
// toolpaths execute faithfully passes A and fails B; that is
// the independence (design §1, §6 — B is independent of the
// LAYERS/toolpaths, not of the classifier).
//
// The five classes (design §2.3): Part (filled ∩ solid),
// Oopsie (empty ∩ solid), Extra stock (filled outside the
// solid), Tab (filled outside the solid, inside a tab zone),
// Scrap (filled outside the solid, not connected to any part).
// The flood fill (design §2.4) answers RELEASE: a filled path
// from the part to the sheet that does not cross a tab. The
// verdict ladder (design §2.5): PASS / EXPECTED-EXTRA / FAIL.
// FAIL never posts.
//
// Split (spec §11): the spec names GPU classification + host
// flood fill. This build does BOTH on the host, chunk-blocked
// over readChunkIntervals (the §11 interface — it reads the
// live slots and unallocated chunks as solid stock, never a
// height). The host classifier is the reference the WGSL kernel
// must match when it lands; the per-column classification is
// independent, so the kernel is a mechanical port of
// classifyColumn below. Follow-up, not this build.
//
// Two calibrations, stated so the next reader does not have to
// re-derive them:
//
// (1) Facing. The V4 library classifier emits facing layers
// (B16, V4.14): stock thicker than a part gets a facing
// operation over the part's outer outline, from the stock top
// down to the part top. So uncut stock above a part's top is
// never excused as outstanding facing work anymore — the
// facing allowance is gone. Extra above where a facing op
// EXISTS is FAIL (stock_extra_above) — the facing ran wrong
// or something else cut the top unevenly. Extra above with
// NO facing op is also FAIL: the classifier should have
// emitted facing (the stock is thicker than the part) and did
// not, so the job is incomplete. The one remaining
// expected-extra path is a part whose post-processing plan
// explicitly names facing / router-table work (a deliberate
// deferral, reported, not silent). A PARTIAL extra above
// (0 < extra < allowance, or extra beyond the allowance) is
// FAIL as irregular extra.
//
// (2) Skipped loops. A loop the toolpath deliberately skipped
// (recorded in toolpaths.skipped) still voids the solid — the
// part design is the reference — but the extra stock it leaves
// behind is EXPECTED-EXTRA (citing the skip), not FAIL: the
// deviation is recorded, not silent.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Job, ValidationSection, ValidationPartResult } from "../model/index.ts";
import { roundoverBallEnvelopeMm, pocketFloorBallEnvelopeMm, roundoverRadiusBitEnvelopeMm, roundoverGrooveReachMm, roundoverTipDepthMm, keyholeCentrelineDistanceMm, tslotCentrelineDistanceMm, dovetailCentrelineDistanceMm, flutingCentrelineDistanceMm, dadoVoidContainsMm, mortiseVoidContainsMm, tenonVoidContainsMm, tenonReliefContainsMm, tenonFrame, biscuitVoidContainsMm, pocketScrewHeadVoidContainsMm, pocketScrewPilotVoidContainsMm, hingecupVoidContainsMm, camlockVoidContainsMm, shelfpinVoidContainsMm, ventslotVoidContainsMm, orringgrooveVoidContainsMm, kerfbendVoidContainsMm, penciltraceVoidContainsMm, penciltraceFrame, flowlineFrame, flowlineSurfaceDepthMm, flowlineVoidContainsMm, penciltraceSurfaceDepthMm, waterlineVoidContainsMm, waterlineSurfaceDepthMm, commonlineVoidContainsMm, foldvgrooveApexDistanceMm, foldvgrooveDepthAtMm, ogeeBandProjectionMm, ogeeHeightAtOffsetMm, coveBandProjectionMm, coveHeightAtOffsetMm, beadBandProjectionMm, beadUpperHeightAtOffsetMm, beadLowerHeightAtOffsetMm, thumbnailBandProjectionMm, thumbnailHeightAtOffsetMm, astragalBandProjectionMm, astragalUpperHeightAtOffsetMm, astragalLowerHeightAtOffsetMm, ovoloBandProjectionMm, ovoloUpperHeightAtOffsetMm, ovoloLowerHeightAtOffsetMm, scotiaBandProjectionMm, scotiaUpperHeightAtOffsetMm, scotiaLowerHeightAtOffsetMm, cavettoBandProjectionMm, cavettoUpperHeightAtOffsetMm, cavettoLowerHeightAtOffsetMm, tonguegrooveBandProjectionMm, tonguegrooveVoidIntervalsAtOffsetMm, fingerjointBandProjectionMm, fingerjointVoidIntervalsAtOffsetMm, halflapBandProjectionMm, halflapVoidIntervalsAtOffsetMm, bridleBandProjectionMm, bridleVoidIntervalsAtOffsetMm, bridleInSegmentMm, rabbetBandProjectionMm, rabbetVoidIntervalsAtOffsetMm } from "../model/index.ts";
import type { Loop, Pt, Seg, PartialChamferGeom } from "../geometry/index.ts";
import { areaOf, loopPoints, norm, offsetLoop, pointInPolygon, segReverse, TAU, sampleSurfaceColumns, validateFinishBoundary, distToLoopExact, partialAxisPoints, partialDesignFloorMm, partialGrooveFloorMm, partialGrooveReachMm, partialRoundoverSpanDistanceMm, partialRoundoverSpanCoordMm, engravingGrooveFloorMm, engravingEnvelopeFloorMm, engravingStrokeSamplePoints } from "../geometry/index.ts";
import type { JobLayerGeometry, LoadedJobGeometry } from "./geometry.ts";
import type { PreparedSim } from "./sim.ts";
import { vcarveFloorMm } from "./toolpaths.ts";
import { simLoopIndex, polyRowCrossings, insideCrossings } from "./sim_loop_index.ts";
import {
  CHUNK_COLS, MAX_INTERVALS,
  gridColumnInterval,
  readChunkIntervals,
  type SimGrid,
} from "./sim_grid.ts";

// ---------------------------------------------------------------- types

/** One void in the overlay: a pocket / drill / bore layer's
 * loops rasterized at the sim pitch, over its Z band. The
 * solid at a column is [0, part height] minus the voids
 * covering it. */
export interface OverlayVoid {
  mask: Uint8Array;
  /** When present, mask/loAt/loMap are cropped to this column
   * bbox (row-major, (j1-j0+1) rows of (i1-i0+1)) instead of
   * full-grid — a pocket void retained a full-grid mask (and
   * full-grid floor map) per layer, ~20 B/column across the
   * overlay's voids on the big jobs. Absent = full-grid
   * indexing (synthetic overlays). Readers go through
   * voidMaskAt/voidLoAt, which also accept a full-grid array
   * assigned onto a cropped void. */
  bbox?: { i0: number; i1: number; j0: number; j1: number };
  loMm: number;
  hiMm: number;
  layer: string;
  part: number;
  /** The toolpath skipped this loop — the extra it leaves is
   * expected-extra (citing the skip), not a failure. */
  skipped: boolean;
  /** Per-column void floor (the floor-fillet surface, V4.17):
   * when present, the void's lo at this column, replacing
   * loMm. A pocket whose floor meets the wall in a fillet of
   * radius rc has its void floor rising along the fillet arc
   * within rc of the wall — without it the bull-nose fillet
   * reads as extra stock above the sharp floor. Absent = the
   * void's floor is flat at loMm. */
  loAt?: Float32Array;
  /** V-carve only: the per-column floor (same grid indexing as
   * mask) — the V-groove surface, which a flat [loMm, hiMm]
   * band cannot express. solidIntervalsAt uses loMap[col]
   * where present, else loMm. Absent on every non-vcarve void. */
  loMap?: Float32Array;
  /** Bottom-edge only (v428chamfersideb chamfer,
   * v428bottomedgesideb roundover): per-column void
   * ceiling — the design surface in the side-A frame,
   * void [0, surface]. Absent elsewhere. */
  hiMap?: Float32Array;
  /** Roundover only (v428roundoverfly): per-column
   * expected-extra thickness cap (cropped like loMap).
   * The void floor is lowered by the horizontal
   * sampling allowance (near-vertical arc), so sim
   * material above it up to surface(s-delta)-floor+
   * scallop is the decomposed scallop/sampling
   * residual — expected-extra, counted, not FAIL.
   * Above the cap it is genuine extra. */
  expectedExtraAt?: Float32Array;
  expectedExtraLabel?: string;
}

/** A void's mask at a grid column (cropped or full-grid). */
function voidMaskAt(v: OverlayVoid, col: number, nx: number, ny: number): number {
  const b = v.bbox;
  if (!b || v.mask.length === nx * ny) return v.mask[col] ?? 0;
  const i = col % nx;
  const j = (col / nx) | 0;
  if (i < b.i0 || i > b.i1 || j < b.j0 || j > b.j1) return 0;
  return v.mask[(j - b.j0) * (b.i1 - b.i0 + 1) + (i - b.i0)] ?? 0;
}

/** A void's per-column floor at a grid column: loAt/loMap when
 * present (cropped or full-grid), else the flat loMm. Outside
 * a cropped floor map the value is the flat floor (fillet) /
 * z_top (vcarve) the full-grid form was filled with — but the
 * floor is only read where the mask is set, and the mask is
 * inside the bbox, so loMm is a safe outside value. */
function voidHiAt(v: OverlayVoid, col: number, nx: number, ny: number): number {
  const arr = v.hiMap;
  if (!arr) return v.hiMm;
  const b = v.bbox;
  if (!b || arr.length === nx * ny) return arr[col] ?? v.hiMm;
  const i = col % nx;
  const j = (col / nx) | 0;
  if (i < b.i0 || i > b.i1 || j < b.j0 || j > b.j1) return v.hiMm;
  return arr[(j - b.j0) * (b.i1 - b.i0 + 1) + (i - b.i0)] ?? v.hiMm;
}

function voidLoAt(v: OverlayVoid, col: number, nx: number, ny: number): number {
  const arr = v.loAt ?? v.loMap;
  if (!arr) return v.loMm;
  const b = v.bbox;
  if (!b || arr.length === nx * ny) return arr[col] ?? v.loMm;
  const i = col % nx;
  const j = (col / nx) | 0;
  if (i < b.i0 || i > b.i1 || j < b.j0 || j > b.j1) return v.loMm;
  return arr[(j - b.j0) * (b.i1 - b.i0 + 1) + (i - b.i0)] ?? v.loMm;
}

function voidExpectedExtraAt(
  v: OverlayVoid, col: number, nx: number, ny: number,
): number {
  const arr = v.expectedExtraAt;
  if (!arr) return 0;
  const b = v.bbox;
  if (!b || arr.length === nx * ny) return arr[col] ?? 0;
  const i = col % nx;
  const j = (col / nx) | 0;
  if (i < b.i0 || i > b.i1 || j < b.j0 || j > b.j1) return 0;
  return arr[(j - b.j0) * (b.i1 - b.i0 + 1) + (i - b.i0)] ?? 0;
}

/** Crop a full-grid mask to a bbox (row-major). */
function cropMask(
  mask: Uint8Array, nx: number,
  b: { i0: number; i1: number; j0: number; j1: number },
): Uint8Array {
  const w = b.i1 - b.i0 + 1;
  const out = new Uint8Array(w * (b.j1 - b.j0 + 1));
  for (let j = b.j0; j <= b.j1; j++) {
    out.set(mask.subarray(j * nx + b.i0, j * nx + b.i1 + 1), (j - b.j0) * w);
  }
  return out;
}

/** One part in the overlay: its solid is its footprint ×
 * [0, heightMm], minus its voids. Bottom-aligned by the B16
 * rule (part bottom at the stock bottom, z = 0). */
export interface OverlayPart {
  name: string;
  heightMm: number;
  /** A facing op exists for this part (the facing pass ran). */
  facing: boolean;
}

/** One tab zone: the kerf columns at a declared tab position,
 * where the sim must still hold material at the tab thickness.
 * The zone is the kerf within one tool radius of the generator's
 * contour (tabContour — the offset loop for a non-THROUGH_CUT
 * profile) over the tab's nominal span — tight, so the
 * min-height check is not polluted by cut-through kerf columns
 * past the span ends. */
export interface TabZone {
  part: number;
  loop: number;
  sMm: number;
  thicknessMm: number;
  cxMm: number;
  cyMm: number;
  /** The zone's columns (global column indices). */
  cols: number[];
}

/** The intended stock, rasterized at the sim pitch on the sim
 * grid's frame (spec §11 Input 2). */
export interface StockOverlay {
  nx: number;
  ny: number;
  pitchMm: number;
  x0: number;
  y0: number;
  topMm: number;
  /** Per column: owning part index + 1, or 0 outside every
   * footprint. */
  partAt: Uint8Array;
  parts: OverlayPart[];
  voids: OverlayVoid[];
  /** V4.15: the sculpted top per column — a finish layer's
   * surface lowers the part's top over its footprint, so the
   * solid there is [0, surface] instead of [0, heightMm].
   * +Infinity where no finish surface covers the column (the
   * flat height governs). The sampler's per-column MIN height
   * is used (the same value check A's F build uses), so a
   * column's solid top is the lowest surface point over it.
   * Two finish surfaces over one column take the min (both
   * cut — the lower governs). */
  topHeights: Float32Array;
  /** Kerf band: each part's footprint dilated EUCLIDEANLY by
   * its profile tool's DIAMETER (the band the profile cut
   * clears outside the outline — the toolpath is offset outward
   * by one radius, so the disc reaches two radii past the
   * outline), minus the footprints. The footprint-local
   * extra-stock volume is measured here. A square dilation must
   * not be used: it over-covers diagonally by up to (√2−1)·d,
   * and the over-cover is uncut sheet the tool never reaches
   * (see euclidBand). `kerfCoreAt` is the same band at 0.6×
   * the diameter, strictly inside the true cut region, and only
   * a full-height column inside the CORE counts as extra — the
   * band's edge still carries a column of quantization (the
   * disc's edge vs the column grid), and a full-height column
   * there is uncut sheet at the tool's reach limit, not a missed
   * cut. A partial column anywhere in the band is a genuine
   * partial cut (nothing reaches the overhang to cut it
   * partway).
   *
   * Decision record (v426kerfextra, slugcensus §4.3): the
   * kerf-class extra (zero hole columns) decomposes on fresh
   * home-config jobs (battery v426kerfextra §0) as corner
   * wedge only on eight_parts P02/P03/P04/P08 (counted
   * 19.55/21.2/18.45/21.2; raw wedge matches geometric
   * (r²−πr²/4)·depth, tab floor dropped, ramp ~0) and, on
   * kookabus P01 (1491.099), a fixable D13.80 slot centre
   * strip 969.31 (step overcut replacing the sole clearing
   * ring — fixed in pocketRings, pinned in
   * step_overcut_narrow_slot.test.ts; post-fix P01 extra
   * 642.123, all D18.80: the overcut disc had also been
   * clearing part of the divider-base strip to z8) plus
   * D18.80 pocket residue (pre-fix counted 521.79:
   * EM9.53 corner wedges ~347 + divider-base strip
   * 170.18 + ramp/chamfer 4.49). The
   * wedge/strip residue is unreachable material at the
   * planned tool; closure is the HELD smaller-tool
   * corner-cleanup decision (p04), not a validator change.
   *
   * Counted-share reconciliation (v426wedgepin, kerfextra
   * §4.2): the counted values above are stock-grid values
   * (simulateAllIntervals, pitch 0.1 on eight_parts). The
   * Dec 7 pins in sim_validate.test (P02 26.3 / P03+P08
   * 26.5 / P04 24.9) are slice-manager values on the
   * prepass grid (pitch 0.05) and reproduce exactly there
   * (26.325 / 26.52 / 24.863, P04 attachment 44.8 vs 56.6
   * at pitch 0.1). Same job (moves identical), same
   * validator, rasterized raw wedge identical both ways
   * (37.44; geometric wedge 34.56) — the split
   * is the nearEdge excuse ring, which is
   * column-denominated (edgeAt + 4-neighbour = 2 columns):
   * 0.2 mm wide at pitch 0.1, 0.1 mm at pitch 0.05, so
   * the coarse grid excuses more wedge (P03 raw 37.44 =
   * counted 21.2 + excused 16.24 at pitch 0.1; counted
   * 26.52 at pitch 0.05). Counted extra_kerf_void is
   * therefore pitch-dependent by construction; any
   * comparison across paths must name the grid pitch.
   * The pins stand as the production-path values; whether
   * the excuse ring should be mm-denominated instead is a
   * design/Quality call (it would move every counted pin),
   * filed in battery v426wedgepin §4, not changed here.
   *
   * Decision prep (v426nearedgemm, wedgepin residual 2;
   * measurement only, ring and pins unchanged, decision
   * Brandon/Quality's): counted extra_kerf_void measured
   * per corpus job/part at pitch 0.05 and 0.1 under
   * candidate mm ring widths W (total extent from the
   * boundary; excuse = dilate(edgeAt, round(W/pitch)-1);
   * probe-side replication cross-checked exact vs
   * validateStock at the current ring; table pinned in
   * near_edge_mm.test.ts). Corpus counted pitch delta
   * |0.05 - 0.1|: current column ring 535.04 mm³
   * (7316.97 vs 6781.94), W0.1 (prepass-equivalent) 49.06,
   * W0.2 (stock-equivalent) 47.97, W0.15 (minimax
   * midpoint) 280.59 — no exact 0.15 ring exists on the
   * 0.1 grid, it rounds to an effective 0.2. An mm ring
   * cuts the pitch delta ~11x, not to zero: the residual
   * is sim/overlay rasterization (eight P01 slug counted
   * 2344.417 vs 2336.397 at every ring width) plus
   * whole-column ring quantization; tol = pitch + 0.05
   * contributes ~nothing (tol fixed 0.1 moved no counted
   * value at pitch 0.1). Oopsie and above-top stay 0
   * under every candidate on every corpus part at both
   * pitches (narrowing to W0.1 at pitch 0.1 un-zeroes
   * nothing; edgeAt itself excuses the grazing columns),
   * and no verdict changes; the ring is load-bearing
   * only against removal (no-ring oopsie would
   * false-fail clean parts: container 29.91@0.05, eight
   * 837.45@0.1). Options: (a) keep the column ring —
   * pins stand, zero re-baseline, but counted mixes
   * units across jobs/paths (census corpus 2789.07 sums
   * 0.1 mm-ring machined with 0.2 mm-ring eight/kookabus)
   * and every comparison must name pitch forever;
   * (b) mm ring W0.1 — every prepass-pitch production
   * pin stands unchanged, stock-pitch counted moves up
   * toward it (eight wedge 21.2 -> 28.08 vs pin 26.52,
   * P06 41.69 -> 55.3 vs 52.605, kookabus P01
   * 3551.70 -> 3921.37 vs 3959.11@0.05), re-baseline
   * cost is stock-grid records only, bar reads "extra
   * beyond 0.1 mm of a boundary" at any pitch (needs a
   * k>=0 floor so pitch >= 0.2 sheets keep the edgeAt
   * excuse); (c) mm ring W0.2 — stock pins stand, every
   * prepass pin moves down (wedge 26.52 -> 19.88, P06
   * 52.605 -> 39.405, machined 481.89 -> 408.99) and
   * the bar loosens at fine pitch, excusing 0.2 mm of
   * real wedge/slug rim; (d) W0.15 — moves both paths'
   * pins for a worse delta than either equivalent
   * width, rejected. Recommendation: (b) W0.1 if
   * pitch-comparable counted is worth a stock-grid
   * re-baseline, else (a) with pitch named; the
   * release-escape 2-column exclusion (P04 attachment
   * 44.8@0.05 vs 56.6@0.1) is a separate surface an
   * mm-ring change does not by itself settle. Not
   * implemented here.
   *
   * Record qualification (v426kerfrecord, censusdiv
   * §4.3; prior records above verbatim): the 642.123
   * above is the kerfextra BRANCH figure, measured
   * pre-kookgouge (kerfextra base 0126a8d, Plan A
   * 159.1 min); it was never the merged-tree current.
   * Kerfextra merged onto a tree already carrying
   * kookgouge (f6fe3db), so merged-tree kookabus P01
   * counted (census recipe, pitch 0.1) is 3551.696,
   * not 642.123: 1491.099 (census) + 2535.041
   * (kookgouge D18.80 divider-strip clearing loss)
   * - 474.444 (kerfextra on the merged tree;
   * branch-measured -848.976 was pre-kookgouge, the
   * D13.80 overcut disc's divider clearing interacts)
   * = 3551.696, re-measured fresh with a0f3ee6 code
   * on the census-recipe job (Plan A 155.5 min, P02
   * 33.346 / P03 327.81, oopsie 0; battery
   * v426kerfrecord §0). The holeAt qualification
   * below carries the same chain; this record was
   * the unqualified copy. v426kookgougefix (READY,
   * unmerged at this writing; not assumed here)
   * restores the ledge-safe chord and measures P01
   * back at 642.123 (-2909.573 = -2535.041 - 374.532
   * interaction) — if/when it merges, 642.123
   * becomes current again and the 3551.696-current
   * figures here, on holeAt, and in
   * census_divergence.test.ts need a dated
   * re-qualification; until then 3551.696 is current
   * and 642.123 is branch history, not a live pin.
   * The D18.80 residue either way (642.123 post-fix:
   * corner wedges + strip remainder) stays the HELD
   * p04 smaller-tool class above. Pinned in
   * kerf_record.test.ts.
   *
   * Re-qualification (v426kerfrecord fix round,
   * Dec 10, 2026; prior records above verbatim):
   * the condition above has fired — v426kookgougefix
   * landed in the stack21 cohort (d6c3b45, stack tip
   * 919b377 on v4), so 642.123 is current again and
   * 3551.696 is the superseded pre-fix merged-tree
   * figure. Re-measured fresh on the rebased tree
   * (toolpaths regenerated with current code on the
   * census-recipe kookabus job, Plan A EM9.53+EM0.50+
   * EM1.00, pitch 0.1): P01 extra_kerf_void 642.123,
   * P02 33.346, P03 327.81, oopsie 0 (battery
   * v426kerfrecord §5.1). Chain: 3551.696 - 2909.573
   * (kookgougefix restoration) = 642.123. The
   * nearedgemm prep above (3551.70) is likewise a
   * pre-fix reading; its ring decision is unchanged
   * and still open. The D18.80 residue at 642.123
   * (corner wedges + strip remainder) stays the
   * HELD p04 smaller-tool class. Pinned in
   * kerf_record.test.ts. */
  kerfAt: Uint8Array;
  kerfCoreAt: Uint8Array;
  /** Per column: the owning part index + 1 for kerf columns (the
   * part whose band covers the column — first wins where two
   * bands overlap), or 0 outside every band. The extra loop
   * counts a kerf column only for its owning part: kerfAt is a
   * union, and without this a band's extra would double-count
   * (measured 2026-11-29: each part's extraVol was its own kerf
   * residual PLUS the other part's — 0.207 + 0.759 = 0.966). */
  kerfPartAt: Uint8Array;
  kerfMm: number;
  /** Hole interiors: the through-cut windows — a profile mask
   * that is a strict subset of another profile mask of the same
   * part. The hole is intended empty (it is not solid and not
   * kerf), so sim stock inside it is extra stock the validator
   * must flag (the machined window's uncut web — F10 follow-up:
   * the web sits in the hole, neither solid nor kerf, so no
   * check flagged it). `holePartAt` is the owning part index +
   * 1 (first wins where two holes overlap), 0 outside every
   * hole — the extra loop counts a hole column only for its
   * owning part, mirroring kerfPartAt. `holeSkippedAt` marks
   * the columns of a hole layer with a skipped loop (recorded
   * in toolpaths.skipped): their extra is expected-extra, not
   * FAIL, per design calibration (2) — the deviation is
   * recorded, not silent. The flood fill does NOT use these
   * masks: a web inside a hole joins part to part, not part to
   * sheet, so hole columns are never traversable sheet.
   *
   * Decision record (v426p02decomp, p06residue §4 item 2):
   * the kookabus P02 hole-extra windowweb surfaced (+47.45
   * branch−base) is slug-core interior, NOT corner wedges.
   * Measured on a fresh home-config job (battery
   * v426p02decomp §0): hole residue 40.97 = full-height
   * 37.72 (counted 28.44 = the whole P02 extra_kerf_void,
   * tab-dropped 5.35, nearEdge-excused 3.93) + tab floor
   * 3.25 (all dropped) + ramp/other 0.00. EM0.50 wedge per
   * sharp corner is 0.16 mm³ — two orders below the
   * full-height residue; loop 1 (~4.0×4.8 mm) is wider than
   * the tool, so the contour-only pass leaves the interior
   * beyond disc reach standing full-height on its tabs, the
   * eight_parts P01 window-slug mechanism. Closure is the
   * windowweb §4 item 1 decision (generator hole-clearing
   * or a separated-slug carve-out), pinned minimally in
   * hole_slug_core.test.ts.
   *
   * Census (v426slugcensus, windowweb §4.1 prep): across
   * fresh home-config jobs for all five bench parts, counted
   * slug total is 2789.07 mm³ — eight_parts P01 window slug
   * 2312.40 (83%), eight P06 36.72, machined 92.82,
   * kookabus P02 28.44 + P03 318.69; container and
   * real_container have no slugs. Counted slug equals
   * extra_kerf_void wherever a part's extra is hole-only, so
   * nothing is silently hidden. Totals pinned in
   * slug_census.test.ts.
   * (Accounting update, v426excuseasym: the tab excuse is
   * now band-bounded, so the above-band share of tab-dropped
   * stock counts as extra — eight_parts P06 extra 52.605,
   * P01 2344.4 re-pinned measured; the decomposition and
   * census totals above are the pre-fix record.)
   *
   * Loop-bbox correction (v426slugbbox, slugcensus §4.1):
   * true THROUGH_CUT loop bboxes read DXF-side (est
   * loops[].min_width_mm agrees) — eight P01 30×30 circle
   * EM6.35 and kookabus P02 loop1 4.049×4.792 EM0.50 match
   * the census inferred dims exactly, but eight P06 and
   * machined are each ONE slot loop (40×8 / 26×8, EM6.35,
   * min width 8 between dia and 2·dia) whose four residue
   * components are corner caps, not four slugs in ~15.5 mm
   * loops; kookabus P03 is a 22.4×4.6 channel (slug-bearing
   * bar 2.6 tall), not 22.5×2.7. No hybrid clear/carve-out
   * flip (the tool ≥ 3 mm clause keeps the EM6.35 rows
   * clear, kookabus stays carve-out); the correction is
   * mechanism — corner caps take a centreline/corner pass,
   * a separated-slug carve-out does not apply to them.
   * Census volumes unchanged. Pinned in
   * slug_loop_bbox.test.ts.
   *
   * Clearing priced with the estimator's own terms
   * (v426clearprice, slugcensus §4.2; replaces the census
   * battery §3 hand estimate at assumed 0.5-dia caps):
   * makeEndmill terms (stepover 0.40-dia, stepdown
   * min(3.0, 0.5-dia), feed min(30, max(8, 5-dia))) and
   * estPocket's cut term min(MRR, ring sum) per counted
   * slug, integrated at the contour's own levels (entry
   * terms already charged by estProfile). Clear-all
   * 686.64 s across the corpus — machined 0.57, eight_parts
   * 12.64 (P01 window 12.27), kookabus 673.43 (P03 ring
   * term 588.23, P02 85.20) — vs hybrid (clear when tool
   * >= slug width or >= 3 mm) 16.51 s capturing 87.6% of
   * counted volume, vs carve-out-all 0 s. As a standalone
   * pocket layer (estPocket entry terms per loop group)
   * clear-all is 1443.67 s, hybrid groups 36.86 s; even
   * the in-plan EM1.00 clears kookabus only for 118.63 s
   * integrated. Figures pinned in slug_clearprice.test.ts;
   * the clear/carve-out decision itself is Brandon's
   * (windowweb §4.1), not implemented here.
   *
   * Zero-counted residue priced (v426zeroresidue,
   * clearprice §4 residual 4): census-rule classes
   * (not tabAt, not nearEdge; the validator now counts
   * the above-band tab share per excuseasym above) on
   * the census jobs, stock pitch 0.05 mm machined /
   * container / real_container, 0.1 mm eight_parts /
   * kookabus — nearEdge's 2-column ring and 1-col noise
   * are pitch-sized (0.1 vs 0.2 mm ring). Corpus
   * zero-counted 372.47 mm³: tabDropped 51.68, nearEdge
   * 63.75, tabFloor 256.05 (1.0 mm tab strips), other
   * 1.00; 1-col noise (eight P01, 29 comps, 2.90 mm³)
   * sits inside tabDropped+nearEdge, not additive.
   * Most full-height zero-counted stock (108.60 of
   * 115.42 mm³) lies inside counted components, already
   * inside clearprice's slug areas, so its incremental
   * price is 0. Genuinely unpriced residue, same
   * estimator terms integrated: zero-counted components
   * 7.39 s (eight 1-col 0.02, kook P02 16/17-col
   * nearEdge comps 4.80 + 2.58) + tabFloor bottom pass
   * 25.49 s (MRR over tabFloor area at 1.0 mm depth;
   * kook EM0.50 pays 4 levels, 22.25 of it) + other
   * 0.01 = 32.89 s. With residue removal: clear-all
   * 719.54 s integrated (standalone bound 1476.65),
   * hybrid 27.16 per-component / 19.78 per-loop
   * (standalone groups 40.12), carve-out-all 0 with
   * 372.47 mm³ left standing. Residue-alone standalone
   * 476.18 s — never a separate pocket layer. Pinned in
   * slug_zeroresidue.test.ts; decision still Brandon's
   * (windowweb §4.1), not implemented here.
   *
   * Record qualification (v426censusdiv, nearedgemm
   * residual 4; prior records above verbatim, their
   * figures are the census-rule record): census counted
   * 2789.07 is the hole-slug subset, never validator
   * counted. Census-era validator extra_kerf_void
   * (mixed census pitches 0.05 machined/container/real,
   * 0.1 eight/kookabus) was 4750.24; current is
   * 6853.23. Delta +2102.99 = excuseasym +42.39
   * (eight P01 +23.399, P06 +4.97, kook P02 +4.905,
   * P03 +9.12 — above-band tab share, intended) +
   * kookgouge +2535.04 - kerfextra 474.44 (merged-tree
   * value). Superseded readings: machined validator
   * extra was 481.89 already at census (hole slug
   * 92.82 + EM12.70 pocket corner wedges 389.07), not
   * 92.82 — the census counted==extra claim was wrong
   * for machined and it has not moved; kookabus P01
   * 1491.099 (census) / 642.123 (kerfextra branch,
   * pre-kookgouge) are superseded by current 3551.696,
   * all POCKET_D18.80 void: kookgouge's backward
   * flattening (anti-gouge, intended) removed the
   * chord that was also clearing the D18.80 filled-
   * slot divider strips inside the void, leaving them
   * full-height (4 strips 3009.50 + corner wedges);
   * that clearing loss was unmeasured at merge and is
   * a named defect candidate, not a §4.1 slug volume.
   * Current hole-slug counted is 2829.05 (machined
   * 92.82, eight P01 2336.397, P06 hole 38.68, kook
   * P02 33.346, P03 327.81; container/real 0). The
   * §4.1 policy shape survives on current volumes:
   * hybrid (per-loop) captures 2467.90/2829.05 =
   * 87.2% vs census 87.6% (~0.3 points, under the
   * 5-point re-price trigger; slug areas unchanged),
   * at 19.78 s vs clear-all 719.54 s integrated
   * (2.75%). No full re-price owed; decision still
   * Brandon's. Pinned in census_divergence.test.ts.
   *
   * Re-qualification (v426kerfrecord fix round,
   * Dec 10, 2026; prior records above verbatim):
   * v426kookgougefix landed in stack21 (d6c3b45,
   * stack tip 919b377), restoring the ledge-safe
   * chord, so kookabus P01 counted is 642.123
   * current again (re-measured fresh, battery
   * v426kerfrecord §5.1; P02 33.346 / P03 327.81 /
   * oopsie 0 unchanged) and 3551.696 is superseded.
   * Current validator extra_kerf_void is therefore
   * 3943.66, not 6853.23: delta vs census-era
   * 4750.24 is -806.58 = excuseasym +42.39 +
   * kookgouge +2535.04 - kerfextra 474.44 -
   * kookgougefix 2909.573. Hole-slug counted
   * 2829.05 and the §4.1 hybrid shape (87.2%,
   * 19.78 s vs 719.54 s) are unchanged — P01's
   * 642.123 is pocket class, not hole slug; no
   * re-price owed, decision still Brandon's.
   * Pinned in census_divergence.test.ts. */
  holeAt: Uint8Array;
  holePartAt: Uint8Array;
  holeSkippedAt: Uint8Array;
  /** Boundary excuse: 1 = within one column of a solid
   * boundary (a footprint edge or any void edge). Dexel
   * quantization makes the rasterized solid and the sim's swept
   * discs disagree by a column at every boundary, so the
   * oopsie/extra/above accumulation skips these columns — and
   * the accumulation actually excuses TWO columns (nearEdge in
   * validateStock: the chord dip + the disc's edge + the grid
   * alignment leave the grazing ring two columns wide in places).
   * A real violation extends inward past the ring, so its
   * interior still counts. The release fill and the tab check
   * do NOT use it (the fill's attachment is the real signal;
   * the tab check has its own core rule below). */
  edgeAt: Uint8Array;
  /** Tab-zone columns (1 = inside a tab zone). The mask is the
   * FULL lifted run dilated by one column (the flood fill's
   * blocking mask), so it is wider than the nominal tab span. */
  tabAt: Uint8Array;
  /** Per column: the tab band [tabLoAt, tabHiAt] =
   * [zBot, zBot + thickness] of the tab zone(s) covering the
   * column (union where zones overlap; propagated through the
   * one-column dilation), or tabHiAt <= tabLoAt outside every
   * zone. The extra accumulation excuses only sim stock inside
   * this band — tab material by design. Stock above the band
   * in a tab column (a full-height corner wedge or slug core
   * the disc cannot reach) is extra exactly as it is tab-less:
   * the blanket isTab drop discarded it whole, which made
   * counted extra depend on tab presence for identical stock
   * (v426excuseasym: p06 slot wedge 69.680 both ways, counted
   * 49.560 tabbed vs 53.040 tab-less; the 3.480 delta was
   * full-height wedge inside the dilated tabAt, none of it in
   * a nominal zone). Stored as Int16 centi-mm (lo rounded
   * down, hi rounded up — generous by <0.01 mm, well under
   * tol) to keep the overlay planes small on capped grids. */
  tabLoAt: Int16Array;
  tabHiAt: Int16Array;
  /** Per column: the tab zone's id (its index in `tabs` + 1),
   * or 0 outside every zone. The tab-integrity check takes the
   * min over a zone's CORE columns (all four neighbours in the
   * same zone) — the zone's boundary layer is dexel fuzz (the
   * disc's edge) plus, on the s_mm fallback path, the end-cap
   * bleed, so a boundary column at 0 must not false-fire a
   * destroyed tab. A real cut through the tab reaches the core. */
  zoneIdAt: Uint16Array;
  tabs: TabZone[];
}

/** One post-processing entry (manifest.json's post_process) —
 * the plan that can name extra stock above a part as expected
 * (design §2.5). */
export interface PostPlanEntry {
  feature: string;
  location: string;
  method: string;
}

// ---------------------------------------------------------------- raster

/** Column index range whose centres fall in [a, b] (the
 * indicesInSpan convention from sim_verify.ts). */
function colsInRange(origin: number, pitch: number, maxIndex: number, a: number, b: number): [number, number] {
  const i0 = Math.ceil((a - origin) / pitch - 0.5 - 1e-9);
  const i1 = Math.floor((b - origin) / pitch - 0.5 + 1e-9);
  return [Math.max(0, i0), Math.min(maxIndex, i1)];
}

/** Even-odd scanline fill of closed polylines into a byte
 * mask (1 = inside). A row's fill runs between sorted edge
 * crossings of the row-centre line; the half-open straddle
 * rule keeps shared vertices from double-counting. */
export function fillMask(
  polys: Pt[][],
  nx: number, ny: number, x0: number, y0: number, pitch: number,
): Uint8Array {
  const mask = new Uint8Array(nx * ny);
  const xs: number[] = [];
  for (let j = 0; j < ny; j++) {
    const y = y0 + (j + 0.5) * pitch;
    xs.length = 0;
    for (const poly of polys) {
      const n = poly.length;
      if (n < 3) continue;
      for (let k = 0; k < n; k++) {
        const p1 = poly[k]!;
        const p2 = poly[(k + 1) % n]!;
        if ((p1.y <= y && p2.y > y) || (p2.y <= y && p1.y > y)) {
          xs.push(p1.x + (y - p1.y) * (p2.x - p1.x) / (p2.y - p1.y));
        }
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const [i0, i1] = colsInRange(x0, pitch, nx - 1, xs[k]!, xs[k + 1]!);
      for (let i = i0; i <= i1; i++) mask[j * nx + i] = 1;
    }
  }
  return mask;
}

/** Dilate a mask by rMm (separable span dilation: rows, then
 * columns). Returns the dilated mask. */
export function dilateMask(
  mask: Uint8Array, nx: number, ny: number, pitch: number, rMm: number,
  scratch?: { v: Uint8Array; out: Uint8Array },
): Uint8Array {
  const r = Math.max(0, Math.ceil(rMm / pitch));
  if (r === 0) return mask.slice();
  // Vertical pass: for each column, dilate the runs by r rows.
  // Scratch buffers are caller-owned and reused across parts
  // (the kerf loop) — two full-grid arrays per part otherwise.
  const v = scratch?.v ?? new Uint8Array(nx * ny);
  v.fill(0);
  for (let i = 0; i < nx; i++) {
    let j = 0;
    while (j < ny) {
      if (!mask[j * nx + i]) { j++; continue; }
      let j1 = j;
      while (j1 + 1 < ny && mask[(j1 + 1) * nx + i]) j1++;
      const lo = Math.max(0, j - r), hi = Math.min(ny - 1, j1 + r);
      for (let k = lo; k <= hi; k++) v[k * nx + i] = 1;
      j = j1 + 1;
    }
  }
  // Horizontal pass: dilate each row's runs by r columns.
  const out = scratch?.out ?? new Uint8Array(nx * ny);
  out.fill(0);
  for (let j = 0; j < ny; j++) {
    const base = j * nx;
    let i = 0;
    while (i < nx) {
      if (!v[base + i]) { i++; continue; }
      let i1 = i;
      while (i1 + 1 < nx && v[base + i1 + 1]) i1++;
      const lo = Math.max(0, i - r), hi = Math.min(nx - 1, i1 + r);
      for (let k = lo; k <= hi; k++) out[base + k] = 1;
      i = i1 + 1;
    }
  }
  return out;
}

/** 1D squared-Euclidean distance transform (Felzenszwalb &
 * Huttenlocher 2004): d[i] = min_j (f[j] + (i-j)^2), O(n) via
 * the lower envelope of parabolas. f holds the seed costs
 * (0 at a seed, Infinity elsewhere); d is written in place
 * over the same range. Non-finite entries are skipped as
 * parabola vertices — an Infinity parabola is +Infinity
 * everywhere, so it can never win the minimum, but letting
 * one into the envelope poisons the intersection array with
 * NaN (Inf - Inf) and the walk never reaches the seeds past
 * it (measured: the right wall of a pocket read 400 columns
 * to the top/bottom instead of 3 to the wall). At least one
 * finite seed is required; with none the output is Infinity. */
function edt1d(f: Float64Array, n: number, d: Float64Array): void {
  let first = -1;
  for (let q = 0; q < n; q++) {
    if (Number.isFinite(f[q]!)) { first = q; break; }
  }
  if (first < 0) { d.fill(Infinity); return; }
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  let k = 0;
  v[0] = first;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = first + 1; q < n; q++) {
    if (!Number.isFinite(f[q]!)) continue;
    let s = ((f[q]! + q * q) - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    while (s <= z[k]!) {
      k--;
      s = ((f[q]! + q * q) - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    const dv = q - v[k]!;
    d[q] = f[v[k]!]! + dv * dv;
  }
}

/** Exact squared Euclidean distance (column units) from every
 * column in the bbox to the nearest UNMASKED column — the
 * 2D distance transform over the bbox (Felzenszwalb: the 1D
 * transform along rows, then along columns). Returned as a
 * bbox-sized array, row-major over (i0..i1) x (j0..j1); the
 * caller indexes [(j - j0) * w + (i - i0)]. The bbox must
 * contain the mask plus at least one column of margin, so
 * the nearest seed of every masked column is inside it —
 * restricting the seeds can only overestimate a distance,
 * never underestimate it, so a masked column's distance is
 * exact and a deep column's is at worst too large (which
 * clamps to the flat floor, never to a fillet). */
export function distanceTransformSq(
  mask: Uint8Array, nx: number, _ny: number,
  i0: number, i1: number, j0: number, j1: number,
): Float64Array {
  const w = i1 - i0 + 1;
  const h = j1 - j0 + 1;
  const f = new Float64Array(w * h);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      f[(j - j0) * w + (i - i0)] = mask[j * nx + i] ? Infinity : 0;
    }
  }
  // Row pass: the 1D transform along each row.
  const tmp = new Float64Array(Math.max(w, h));
  const out = new Float64Array(w * h);
  for (let j = 0; j < h; j++) {
    const base = j * w;
    for (let i = 0; i < w; i++) tmp[i] = f[base + i]!;
    edt1d(tmp, w, f.subarray(base, base + w));
  }
  // Column pass: the 1D transform along each column.
  const col = new Float64Array(h);
  const colOut = new Float64Array(h);
  for (let i = 0; i < w; i++) {
    for (let j = 0; j < h; j++) col[j] = f[j * w + i]!;
    edt1d(col, h, colOut);
    for (let j = 0; j < h; j++) out[j * w + i] = colOut[j]!;
  }
  return out;
}

/** Per-column void floor for a pocket whose floor meets the
 * wall in a fillet of radius rcMm (V4.17): the floor rises
 * along the fillet arc within rcMm of the wall — lo = floor
 * + rc - sqrt(rc^2 - (rc - d)^2) at plan-distance d from the
 * wall — and stays at the floor beyond it. The distance is
 * the exact distance transform of the void mask (the distance
 * from a masked column's centre to the nearest unmasked
 * column's centre), less half a pitch: the wall sits between
 * the last masked and the first unmasked column centre, so
 * half a pitch is the unbiased wall position. Returns a
 * full-grid Float32Array (floor everywhere, the fillet in the
 * band), or null when rcMm is not a usable fillet. */
export function filletLoAt(
  mask: Uint8Array, nx: number, ny: number,
  i0: number, i1: number, j0: number, j1: number,
  pitchMm: number, floorZ: number, rcMm: number,
): Float32Array | null {
  const cropped = filletLoAtCropped(mask, nx, ny, i0, i1, j0, j1, pitchMm, floorZ, rcMm);
  if (!cropped) return null;
  const loAt = new Float32Array(nx * ny);
  loAt.fill(floorZ);
  const w = i1 - i0 + 1;
  for (let j = j0; j <= j1; j++) {
    loAt.set(cropped.subarray((j - j0) * w, (j - j0 + 1) * w), j * nx + i0);
  }
  return loAt;
}

/** filletLoAt cropped to the bbox (row-major over
 * (i0..i1) x (j0..j1), floorZ outside the fillet band) — the
 * overlay retains this form (see OverlayVoid.bbox). */
export function filletLoAtCropped(
  mask: Uint8Array, nx: number, ny: number,
  i0: number, i1: number, j0: number, j1: number,
  pitchMm: number, floorZ: number, rcMm: number,
): Float32Array | null {
  if (!(rcMm > 0) || !Number.isFinite(rcMm)) return null;
  const w = i1 - i0 + 1;
  const loAt = new Float32Array(w * (j1 - j0 + 1));
  loAt.fill(floorZ);
  const d2 = distanceTransformSq(mask, nx, ny, i0, i1, j0, j1);
  const half = pitchMm / 2;
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const col = j * nx + i;
      if (!mask[col]) continue;
      const d = Math.sqrt(d2[(j - j0) * w + (i - i0)]!) * pitchMm - half;
      if (d <= 0 || d >= rcMm) continue;
      const u = rcMm - d;
      loAt[(j - j0) * w + (i - i0)] = floorZ + rcMm - Math.sqrt(Math.max(0, rcMm * rcMm - u * u));
    }
  }
  return loAt;
}

/** Mark both sides of a mask's boundary (within the given
 * column range, already expanded by one column so the outside
 * ring is included) into `edgeAt`. A mask that runs off the
 * grid edge is a boundary there too: the grid ends, so the
 * last column has no outside neighbour to differ from, and
 * the ring would otherwise go unmarked (B6: a bartop P02
 * footprint column 0.022 mm inside the outline at the grid's
 * right edge read as oopsie — the chord-dip graze the ring
 * exists to excuse). Only where the range edge coincides with
 * the grid edge, and only where the mask is set. */
function markMaskEdges(mask: Uint8Array, edgeAt: Uint8Array, nx: number, i0: number, i1: number, j0: number, j1: number): void {
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const c = j * nx + i;
      if (i < i1 && mask[c] !== mask[c + 1]) { edgeAt[c] = 1; edgeAt[c + 1] = 1; }
      if (j < j1 && mask[c] !== mask[c + nx]) { edgeAt[c] = 1; edgeAt[c + nx] = 1; }
    }
  }
  const ny = mask.length / nx;
  if (i0 === 0) for (let j = j0; j <= j1; j++) if (mask[j * nx]) edgeAt[j * nx] = 1;
  if (i1 === nx - 1) for (let j = j0; j <= j1; j++) if (mask[j * nx + i1]) edgeAt[j * nx + i1] = 1;
  if (j0 === 0) for (let i = i0; i <= i1; i++) if (mask[i]) edgeAt[i] = 1;
  if (j1 === ny - 1) for (let i = i0; i <= i1; i++) if (mask[j1 * nx + i]) edgeAt[j1 * nx + i] = 1;
}

/** Euclidean dilation of an outline: the columns whose distance
 * to the outline's polyline is <= dMm. `polys` are the outline's
 * closed polylines (one per loop — never concatenated, or the
 * wrap edge between two loops is a spurious segment). The
 * distance is to the SEGMENTS, not the points, so a coarse
 * sampling (5°) still places the band's edge within a column.
 * Only columns in `candidate` are tested (the square band is a
 * superset of the Euclidean band, so it is a valid candidate).
 * The square dilation must NOT be used for the kerf band: it
 * over-covers diagonally (to r + (√2−1)·d), and the over-cover
 * is uncut sheet the tool never reaches — it false-fires the
 * extra check and gives the release fill a path out (measured
 * 2026-11-29: the container's square band reaches r≈68 while
 * the tool reaches 62.7; the over-cover sits uncut at 12 mm). */
function euclidBand(
  polys: Pt[][],
  dMm: number,
  nx: number, ny: number, x0: number, y0: number, pitchMm: number,
  candidate: Uint8Array,
  outBuf?: Uint8Array,
): Uint8Array {
  const out = outBuf ?? new Uint8Array(nx * ny);
  out.fill(0);
  const d2 = dMm * dMm;
  for (const pts of polys) {
    const n = pts.length;
    if (n < 2) continue;
    for (let k = 0; k < n; k++) {
      const a = pts[k]!;
      const b = pts[(k + 1) % n]!;
      const [i0, i1] = colsInRange(x0, pitchMm, nx - 1, Math.min(a.x, b.x) - dMm, Math.max(a.x, b.x) + dMm);
      const [j0, j1] = colsInRange(y0, pitchMm, ny - 1, Math.min(a.y, b.y) - dMm, Math.max(a.y, b.y) + dMm);
      const dx = b.x - a.x, dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const c = j * nx + i;
          if (!candidate[c] || out[c]) continue;
          const px = x0 + (i + 0.5) * pitchMm;
          const py = y0 + (j + 0.5) * pitchMm;
          let t = l2 > 0 ? ((px - a.x) * dx + (py - a.y) * dy) / l2 : 0;
          t = Math.min(1, Math.max(0, t));
          const qx = a.x + dx * t, qy = a.y + dy * t;
          const dd = (px - qx) * (px - qx) + (py - qy) * (py - qy);
          if (dd <= d2) out[c] = 1;
        }
      }
    }
  }
  return out;
}

/** Normalise a contour to CCW (toolpaths.ts's normaliseCCW). */
function normaliseCCW(segs: Seg[]): Seg[] {
  const pts = loopPoints({ segs });
  if (areaOf(pts) < 0) return [...segs].reverse().map(segReverse);
  return segs;
}

/** Reverse a closed contour's traversal (toolpaths.ts's
 * reverseContour): segment order reverses and each segment
 * flips. */
function reverseContour(segs: Seg[]): Seg[] {
  return [...segs].reverse().map(segReverse);
}

/** The contour the generator measured a tab's s_mm along
 * (toolpaths.ts buildProfile, tab placement): the outline,
 * normalised CCW, when the layer is a THROUGH_CUT; otherwise
 * the outward offset loop by the tool radius, reversed. The
 * offset loop's perimeter is what s_mm is measured on — for
 * the container the offset perimeter is 354.06 mm against the
 * outline's 314.06, so mapping s_mm onto the outline rotates
 * the tabs by up to 40° and the zones miss the real tabs
 * entirely (measured 2026-11-29: zones at 50.7°/152°/253°/355°
 * against real tabs at 45°/135°/225°/315°). */
function tabContour(loop: Loop, toolR: number, layerName: string): Seg[] {
  if (/THROUGH_CUT/.test(layerName)) return normaliseCCW(loop.segs);
  const off = offsetLoop(loop, toolR);
  return off ? reverseContour(off) : loop.segs;
}

/** Arc-length walk of a closed sampled loop: returns the
 * cumulative length at each point (pts[0] = 0) and the total. */
function arcLengths(pts: Pt[]): { cum: number[]; total: number } {
  const cum: number[] = [0];
  let total = 0;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k]!;
    const q = pts[(k + 1) % pts.length]!;
    total += Math.hypot(q.x - p.x, q.y - p.y);
    cum.push(total);
  }
  return { cum, total };
}

/** The loop point at arc position s (interpolated, wrapped). */
function pointAtArc(pts: Pt[], cum: number[], total: number, s: number): Pt {
  let t = ((s % total) + total) % total;
  let k = 0;
  while (k + 1 < cum.length - 1 && cum[k + 1]! < t) k++;
  const p = pts[k % pts.length]!;
  const q = pts[(k + 1) % pts.length]!;
  const segLen = cum[k + 1]! - cum[k]!;
  const f = segLen > 0 ? (t - cum[k]!) / segLen : 0;
  return { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f };
}

// ---------------------------------------------------------------- tab spans
//
// A tab zone is built from the tabbed operation's MOVES, not from
// the declared s_mm positions (design §2.1's s_mm mapping is
// inexact for circular profiles: the DXF CIRCLE has no start
// angle, so the re-assembled loop starts at 0° while the
// generator's contour starts at its entry point — measured 5°
// off on the container). The moves are exact: the tabbed pass
// lifts to zBot + thickness over each tab (a `feed` rise, an arc
// or line at tab height, a `feed` drop), and the lifted span is
// the tab's extended span (the generator extends each nominal
// span by one tool radius per end — see extendTabSpans in
// toolpaths.ts). Trimming one radius per end recovers the
// nominal span; the zone is the columns within one radius of it,
// with no end caps (a column past either end, beyond the end
// tangent, is cut kerf, not tab).

/** One segment of a lifted tab span (a line or a contour arc),
 * with its arc length and its cumulative start position along
 * the run. */
interface TabSeg {
  kind: "line" | "arc";
  x1: number; y1: number; x2: number; y2: number;
  cx: number; cy: number; r: number; a0: number; a1: number; ccw: boolean;
  len: number;
  start: number;
}

function tabSegLen(kind: "line" | "arc", x1: number, y1: number, x2: number, y2: number, cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean): number {
  if (kind === "line") return Math.hypot(x2 - x1, y2 - y1);
  const span = norm(ccw ? a1 - a0 : a0 - a1) || TAU;
  return r * span;
}

function tabSegPoint(s: TabSeg, d: number): Pt {
  if (s.kind === "line") {
    const f = s.len > 0 ? Math.min(1, Math.max(0, d / s.len)) : 0;
    return { x: s.x1 + (s.x2 - s.x1) * f, y: s.y1 + (s.y2 - s.y1) * f };
  }
  const a = s.ccw ? s.a0 + d / s.r : s.a0 - d / s.r;
  return { x: s.cx + s.r * Math.cos(a), y: s.cy + s.r * Math.sin(a) };
}

function tabSegTangent(s: TabSeg, d: number): Pt {
  if (s.kind === "line") {
    const l = Math.hypot(s.x2 - s.x1, s.y2 - s.y1) || 1;
    return { x: (s.x2 - s.x1) / l, y: (s.y2 - s.y1) / l };
  }
  const a = s.ccw ? s.a0 + d / s.r : s.a0 - d / s.r;
  return s.ccw ? { x: -Math.sin(a), y: Math.cos(a) } : { x: Math.sin(a), y: -Math.cos(a) };
}

/** Distance from a point to a segment, with the arc position of
 * the closest point (0..len) and whether it is the segment's
 * start or end. */
function tabSegDist(p: Pt, s: TabSeg): { dist: number; arc: number; atStart: boolean; atEnd: boolean } {
  if (s.kind === "line") {
    const dx = s.x2 - s.x1, dy = s.y2 - s.y1;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((p.x - s.x1) * dx + (p.y - s.y1) * dy) / l2 : 0;
    t = Math.min(1, Math.max(0, t));
    const qx = s.x1 + dx * t, qy = s.y1 + dy * t;
    return { dist: Math.hypot(p.x - qx, p.y - qy), arc: t * s.len, atStart: t === 0, atEnd: t === 1 };
  }
  const phi = Math.atan2(p.y - s.cy, p.x - s.cx);
  const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
  const rel = norm(s.ccw ? phi - s.a0 : s.a0 - phi);
  if (rel <= span) {
    const d = Math.hypot(p.x - s.cx, p.y - s.cy);
    return { dist: Math.abs(d - s.r), arc: s.r * rel, atStart: rel === 0, atEnd: rel === span };
  }
  // Outside the sweep: the nearer endpoint.
  const d0 = Math.hypot(p.x - s.x1, p.y - s.y1);
  const d1 = Math.hypot(p.x - s.x2, p.y - s.y2);
  return d0 <= d1
    ? { dist: d0, arc: 0, atStart: true, atEnd: false }
    : { dist: d1, arc: s.len, atStart: false, atEnd: true };
}

/** Split a segment at arc distance d (0..len) into its head and
 * tail (either may be null when d is at an end). */
function tabSegSplit(s: TabSeg, d: number): [TabSeg | null, TabSeg | null] {
  if (d <= 0) return [null, s];
  if (d >= s.len) return [s, null];
  if (s.kind === "line") {
    const f = d / s.len;
    const mx = s.x1 + (s.x2 - s.x1) * f, my = s.y1 + (s.y2 - s.y1) * f;
    const head: TabSeg = { ...s, x2: mx, y2: my, len: d, start: s.start };
    const tail: TabSeg = { ...s, x1: mx, y1: my, len: s.len - d, start: s.start + d };
    return [head, tail];
  }
  const a = s.ccw ? s.a0 + d / s.r : s.a0 - d / s.r;
  const mx = s.cx + s.r * Math.cos(a), my = s.cy + s.r * Math.sin(a);
  const head: TabSeg = { ...s, x2: mx, y2: my, a1: a, len: d, start: s.start };
  const tail: TabSeg = { ...s, x1: mx, y1: my, a0: a, len: s.len - d, start: s.start + d };
  return [head, tail];
}

/** Trim `trimStart` from the front and `trimEnd` from the back
 * of a segment list (by arc length); returns the surviving
 * segments, or [] when the trim consumes the run. */
function tabTrimSegs(segs: TabSeg[], trimStart: number, trimEnd: number): TabSeg[] {
  // Copy: the split heads/tails are new objects, but unsplit
  // segments would otherwise keep their (full-run) start
  // positions while the recomputation below overwrites them.
  let out = segs.map((s) => ({ ...s }));
  let t = trimStart;
  while (t > 0 && out.length) {
    const first = out[0]!;
    if (t >= first.len) { t -= first.len; out = out.slice(1); continue; }
    const [, tail] = tabSegSplit(first, t);
    out = tail ? [tail, ...out.slice(1)] : out.slice(1);
    t = 0;
  }
  t = trimEnd;
  while (t > 0 && out.length) {
    const last = out[out.length - 1]!;
    if (t >= last.len) { t -= last.len; out = out.slice(0, -1); continue; }
    const [head] = tabSegSplit(last, last.len - t);
    out = head ? [...out.slice(0, -1), head] : out.slice(0, -1);
    t = 0;
  }
  // Recompute the cumulative starts.
  let acc = 0;
  for (const s of out) { s.start = acc; acc += s.len; }
  return out;
}

/** One lifted run: the segments the tool traverses at tab
 * height (the FULL run — the extended span), plus the run's arc
 * position along the contour (measured from the contour's start
 * — the entry — so the nominal span's midpoint reports an exact
 * s_mm) and the nominal span's start/length within the run
 * (the run trimmed by one tool radius per end). The ZONE is
 * built from the full run: the remnant the lift leaves is the
 * full swept span plus its ragged extensions (measured
 * 2026-11-29: ~24 mm² per tab of (0,1] material outside the
 * nominal span), and the zone must cover all of it or the fill
 * escapes through the ragged edge. The nominal span (for the
 * s_mm label and the zone's centre) is the trimmed span. */
interface TabRun {
  segs: TabSeg[];
  contourStart: number;
  nominalStart: number;
  nominalLen: number;
}

/** Scan a tabbed operation's moves for its lifted runs: maximal
 * runs at z == zBot + thickness occurring after the first move
 * at z == zBot. The lead-in ramp (which ends at tab height
 * before any cutting move) is excluded by the ordering rule.
 * `contourLen` accumulates the contour length traversed so far
 * (arcs + horizontal feeds only — vertical feeds and rapids are
 * not on the contour). Returns the runs with their full segments
 * (the zone is built from these) and the nominal span's start
 * and length within each run (the run trimmed by one tool
 * radius per end — see TabRun). */
export function scanTabRuns(moves: ToolpathMoveIn[], zBot: number, thickness: number, toolR: number): TabRun[] {
  const zTab = zBot + thickness;
  const EPS = 0.01;
  const runs: TabRun[] = [];
  let pos: Pt | null = null;
  let curZ = NaN;
  let seenCutting = false;
  let contourLen = 0;
  let runSegs: TabSeg[] = [];
  let runContourStart = 0;
  const closeRun = () => {
    if (!runSegs.length) return;
    const total = runSegs.reduce((a, s) => a + s.len, 0);
    if (total > 2 * toolR + 0.01) {
      runs.push({
        segs: runSegs,
        contourStart: runContourStart,
        nominalStart: toolR,
        nominalLen: total - 2 * toolR,
      });
    }
    runSegs = [];
  };
  for (const m of moves) {
    if (m.x === undefined || m.y === undefined) continue;
    const end: Pt = { x: m.x, y: m.y };
    if (m.z !== undefined) curZ = m.z;
    if (pos === null) { pos = end; continue; }
    const start = pos;
    const isArc = m.t === "arc" && m.i !== undefined && m.j !== undefined;
    const horizontal = Math.hypot(end.x - start.x, end.y - start.y) > 1e-9;
    // A rapid is never on the contour (approach / retract) — it
    // must not enter the contour length or a run.
    const onContour = m.t !== "rapid" && (isArc || horizontal);
    const atTab = Math.abs(curZ - zTab) <= EPS;
    const atBot = Math.abs(curZ - zBot) <= EPS;
    if (atBot) seenCutting = true;
    if (onContour) {
      // A contour move: build its segment.
      let seg: TabSeg;
      if (isArc) {
        const cx = start.x + m.i!, cy = start.y + m.j!;
        const r = Math.hypot(m.i!, m.j!);
        const a0 = Math.atan2(start.y - cy, start.x - cx);
        const a1 = Math.atan2(end.y - cy, end.x - cx);
        const ccw = !m.cw;
        seg = { kind: "arc", x1: start.x, y1: start.y, x2: end.x, y2: end.y, cx, cy, r, a0, a1, ccw, len: 0, start: 0 };
        seg.len = tabSegLen("arc", 0, 0, 0, 0, cx, cy, r, a0, a1, ccw);
      } else {
        seg = { kind: "line", x1: start.x, y1: start.y, x2: end.x, y2: end.y, cx: 0, cy: 0, r: 0, a0: 0, a1: 0, ccw: false, len: 0, start: 0 };
        seg.len = tabSegLen("line", start.x, start.y, end.x, end.y, 0, 0, 0, 0, 0, false);
      }
      if (atTab && seenCutting) {
        if (!runSegs.length) { runContourStart = contourLen; }
        seg.start = runSegs.reduce((a, s) => a + s.len, 0);
        runSegs.push(seg);
      } else {
        closeRun();
      }
      contourLen += seg.len;
    } else {
      // A rapid, a vertical feed, or a zero-length move: it ends
      // any run.
      closeRun();
    }
    pos = end;
  }
  closeRun();
  return runs;
}

/** Point at arc distance d along a segment list. */
export function pointAlongSegs(segs: TabSeg[], d: number): Pt {
  let acc = 0;
  for (const s of segs) {
    if (d <= acc + s.len) return tabSegPoint(s, d - acc);
    acc += s.len;
  }
  const last = segs[segs.length - 1]!;
  return tabSegPoint(last, last.len);
}

/** Mark a tab zone from a segment list: the kerf columns within
 * one tool radius of the span, excluding end caps — a column
 * whose closest point is the span's start/end and which lies
 * past the end tangent is cut kerf, not tab (the disc's end cap
 * reaches one radius past the span into kerf the tool cut at
 * zBot). Returns the zone's columns. When `markZoneId` is set
 * the columns are also recorded in `zoneIdAt` (the integrity
 * check's core test uses it); the blocking mask (`tabAt`) is
 * always set. */
function markSegZone(
  segs: TabSeg[],
  r: number,
  nx: number, ny: number, x0: number, y0: number, pitchMm: number,
  partAt: Uint8Array,
  tabAt: Uint8Array,
  tabLoAt: Int16Array,
  tabHiAt: Int16Array,
  bandLo: number, // centi-mm
  bandHi: number, // centi-mm
  zoneIdAt: Uint16Array,
  zoneId: number,
  markZoneId: boolean,
): number[] {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const s of segs) {
    if (s.kind === "line") {
      minX = Math.min(minX, s.x1, s.x2); maxX = Math.max(maxX, s.x1, s.x2);
      minY = Math.min(minY, s.y1, s.y2); maxY = Math.max(maxY, s.y1, s.y2);
    } else {
      minX = Math.min(minX, s.cx - s.r); maxX = Math.max(maxX, s.cx + s.r);
      minY = Math.min(minY, s.cy - s.r); maxY = Math.max(maxY, s.cy + s.r);
    }
  }
  const first = segs[0]!;
  const last = segs[segs.length - 1]!;
  const startPt = tabSegPoint(first, 0);
  const endPt = tabSegPoint(last, last.len);
  const tanStart = tabSegTangent(first, 0);
  const tanEnd = tabSegTangent(last, last.len);
  const [i0, i1] = colsInRange(x0, pitchMm, nx - 1, minX - r, maxX + r);
  const [j0, j1] = colsInRange(y0, pitchMm, ny - 1, minY - r, maxY + r);
  const cols: number[] = [];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const col = j * nx + i;
      if (partAt[col]) continue;
      const p: Pt = { x: x0 + (i + 0.5) * pitchMm, y: y0 + (j + 0.5) * pitchMm };
      let best = Infinity, bestAtStart = false, bestAtEnd = false, bestIdx = -1;
      for (let k = 0; k < segs.length; k++) {
        const d = tabSegDist(p, segs[k]!);
        if (d.dist < best) { best = d.dist; bestAtStart = d.atStart; bestAtEnd = d.atEnd; bestIdx = k; }
      }
      if (best > r) continue;
      if (bestIdx === 0 && bestAtStart && (p.x - startPt.x) * tanStart.x + (p.y - startPt.y) * tanStart.y < 0) continue;
      if (bestIdx === segs.length - 1 && bestAtEnd && (p.x - endPt.x) * tanEnd.x + (p.y - endPt.y) * tanEnd.y > 0) continue;
      if (tabAt[col]) {
        // Already claimed by an earlier zone: still union this
        // zone's band in, so the excuse covers either tab.
        if (bandLo < tabLoAt[col]!) tabLoAt[col] = bandLo;
        if (bandHi > tabHiAt[col]!) tabHiAt[col] = bandHi;
        continue;
      }
      tabAt[col] = 1;
      tabLoAt[col] = bandLo;
      tabHiAt[col] = bandHi;
      if (markZoneId) zoneIdAt[col] = zoneId;
      cols.push(col);
    }
  }
  return cols;
}

/** The loop whose outline passes nearest a point (for the
 * tab zone's loop label on multi-loop layers). */
function nearestLoop(layer: JobLayerGeometry, pt: Pt): number {
  let best = 0, bestD = Infinity;
  layer.loops.forEach((loop, li) => {
    for (const q of loopPoints(loop)) {
      const d = (q.x - pt.x) * (q.x - pt.x) + (q.y - pt.y) * (q.y - pt.y);
      if (d < bestD) { bestD = d; best = li; }
    }
  });
  return best;
}

// ---------------------------------------------------------------- overlay

/** One toolpath move (the subset the validator reads): rapids,
 * feeds and arcs, each with its end XY and Z. Arc moves carry
 * the centre offset (i, j) from the move's start point, and
 * `cw` for a clockwise (G2) arc. */
export interface ToolpathMoveIn {
  t: string;
  x?: number;
  y?: number;
  z?: number;
  cw?: boolean;
  i?: number;
  j?: number;
}

export interface ToolpathEntryIn {
  layer: string;
  operation: string;
  tool_id: string;
  z_bottom_mm?: number;
  tabs?: {
    count: number;
    length_mm: number;
    thickness_mm: number;
    positions: { loop: number; s_mm: number }[];
  } | null;
  skipped?: { loop: number; reason: string; detail: string }[];
  moves?: ToolpathMoveIn[];
}

/** Build the intended stock (spec §11 Input 2) from the loaded
 * job geometry: the part solid is each part's profile footprint
 * × [0, height], minus its pocket/drill voids. The Z bands come
 * from the loader (classifier output, bottom-aligned) — never
 * from the toolpaths, which is the independence. */
export function buildStockOverlay(
  loaded: LoadedJobGeometry,
  partHeights: Map<string, number>,
  grid: { nx: number; ny: number; pitchMm: number; x0: number; y0: number; topMm: number },
  entries: ToolpathEntryIn[],
  toolRadiusById: Map<string, number>,
  // B24 overcut map (layer -> mm/side) from the chosen plan:
  // a pocket the planner overcut must have its void built from
  // the overcut loops, or the validator reads the deliberate
  // overcut as oopsie (the rib shave on a B24 job). Same
  // containment-depth parity as the F-build in sim_verify.ts.
  // Absent/empty means no overcut (pre-B24 plans, synthetic
  // overlays built without a plan).
  overcutByLayer: Map<string, number> = new Map(),
  // V-bit profiles (tool id -> angle + diameter) for vcarve
  // layers: the void's floor is the sloped groove surface, which
  // needs the bit. Absent/empty means no vcarve profile is known
  // (a synthetic overlay built without a plan) — the void falls
  // back to the flat floor and the groove's sides read as
  // oopsie, i.e. the job fails loudly, never silently.
  toolProfileById: Map<string, { angleDeg: number | null; diameterMm: number }> = new Map(),
  // B3 (V4.25 corpus-b3): layers the planner skipped — pockets
  // no standard endmill admits, left uncut by design. Their
  // voids are marked skipped (whole-layer), so the uncut volume
  // reads as expected-extra, not a failure. Absent/empty means
  // no planner skips (pre-B3 plans, synthetic overlays built
  // without a plan) — the job fails loudly, never silently.
  plannerSkippedLayers: Set<string> = new Set(),
): StockOverlay {
  const { nx, ny, pitchMm, x0, y0, topMm } = grid;
  const partNames: string[] = [];
  const partIndex = new Map<string, number>();
  for (const l of loaded.layers) {
    const p = l.part ?? "__single__";
    if (!partIndex.has(p)) {
      partIndex.set(p, partNames.length);
      partNames.push(p);
    }
  }
  const parts: OverlayPart[] = partNames.map((name) => ({
    name,
    heightMm: partHeights.get(name) ?? 0,
    facing: false,
  }));
  // A facing op exists for a part when a facing layer of that
  // part has a facing toolpath entry.
  const facingLayers = new Set(loaded.layers.filter((l) => l.operation === "facing").map((l) => l.layer));
  for (const e of entries) {
    if (e.operation === "facing" && facingLayers.has(e.layer)) {
      const layer = loaded.layers.find((l) => l.layer === e.layer);
      const p = layer?.part ?? "__single__";
      const idx = partIndex.get(p);
      if (idx !== undefined) parts[idx]!.facing = true;
    }
  }

  const partAt = new Uint8Array(nx * ny);
  const edgeAt = new Uint8Array(nx * ny);
  const voids: OverlayVoid[] = [];
  let kerfMm = 0;
  const kerfDiamByPart: number[] = parts.map(() => 0);
  // Profile masks, collected per part (the footprint is built
  // after the loop, once holes are known — see below).
  const profileMasks: { part: number; layer: string; mask: Uint8Array; toolR: number; loops: Loop[] }[] = [];
  const skippedByLayer = new Map<string, Set<number>>();
  for (const e of entries) {
    for (const s of e.skipped ?? []) {
      if (!skippedByLayer.has(e.layer)) skippedByLayer.set(e.layer, new Set());
      skippedByLayer.get(e.layer)!.add(s.loop);
    }
  }
  for (const l of loaded.layers) {
    const p = partIndex.get(l.part ?? "__single__")!;
    const polys = l.loops.map((loop) => loopPoints(loop));
    if (l.operation === "profile") {
      // Only profile layers use this mask — pocket/vcarve build
      // their own from (possibly shifted) polys and facing
      // discards it. Filling it for every layer was a full-grid
      // allocation + scan per layer of pure waste.
      const mask = fillMask(polys, nx, ny, x0, y0, pitchMm);
      // Collect the mask; the footprint is built after the loop
      // (a profile mask that is a subset of another profile mask
      // of the same part is a through cutout — a hole, not solid).
      const entry = entries.find((e) => e.layer === l.layer && e.operation === "profile");
      const r = entry ? toolRadiusById.get(entry.tool_id) ?? 0 : 0;
      profileMasks.push({ part: p, layer: l.layer, mask, toolR: r, loops: l.loops });
    } else if (l.operation === "pocket" || l.operation === "drill" || l.operation === "bore" || l.operation === "reamerfinish" || l.operation === "rigidtapping") {
      // Reamer finish (v428reamerfinish): the reamer
      // layer's disc is the final hole void — the
      // undersize drill void alone would read the
      // stock annulus the reamer removes as oopsie.
      const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
      // ONE void per layer, even-odd over ALL its loops. The old
      // code pushed one void per loop and solidIntervalsAt
      // subtracted each independently — a union, not even-odd —
      // which voided islands: real_container_auto's POCKET_D1.50
      // has three nested loops (Ø46 outer, Ø36, Ø30) and the
      // rib annulus r∈[15,18] must stay solid, but the per-loop
      // voids removed [8,9.5] over the whole Ø46 disc, so the
      // rib read as 432.7 mm³ of extra. fillMask already does
      // even-odd over the polygons it is given (the profile path
      // uses it that way); the void path must too. `skipped` is
      // per-layer now (any loop skipped marks the layer — a
      // skipped loop in a multi-loop layer is rare, and the
      // extra it leaves is still expected-extra, just at layer
      // granularity).
      // B24: a pocket the planner overcut has its void built
      // from the overcut loops — outer loops outward, island
      // loops (odd containment depth) inward — so the intended
      // solid excludes the band the tool deliberately removed.
      // A loop the offset degenerates (null) keeps its design
      // shape, so the job fails loudly on gouge, never silently.
      // The void mask AND the edgeAt scan bbox use the shifted
      // polys, so the boundary excuse covers the overcut wall.
      const overcut = overcutByLayer.get(l.layer) ?? 0;
      let voidPolys = polys;
      if (overcut > 0 && l.operation === "pocket") {
        const loopPtsList = l.loops.map((loop) => loopPoints(loop));
        voidPolys = l.loops.map((loop, li) => {
          const depth = l.loops.reduce(
            (n, _other, oi) => n + (oi !== li && pointInPolygon(loopPtsList[li]![0]!.x, loopPtsList[li]![0]!.y, loopPtsList[oi]!) ? 1 : 0), 0);
          const shifted = offsetLoop(loop, depth % 2 === 1 ? -overcut : overcut);
          return shifted ? loopPoints({ segs: shifted }) : loopPtsList[li]!;
        });
      }
      const m = fillMask(voidPolys, nx, ny, x0, y0, pitchMm);
      // The void's bbox (expanded by one column so the outside
      // ring is included) — shared by the fillet surface and
      // the edgeAt scan below.
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const pts of voidPolys) {
        for (const q of pts) {
          minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
          minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
        }
      }
      const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
      const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
      // Floor fillet (V4.17): a pocket whose floor meets the
      // wall in a fillet has its void floor rising along the
      // fillet arc within the radius of the wall — the
      // intended solid keeps the fillet material, so the
      // bull-nose finish that cuts it reads as clean, not as
      // extra stock above a sharp floor.
      // Flown pocket-floor roundover (v428pocketfloor-
      // fillet): the classifier suppresses the bull-nose
      // floor-fillet record so the fillet is never
      // double-flown; the intended fillet surface then
      // comes from the roundover record whose wall
      // contour matches this pocket outline + floor.
      const floorRo = loaded.layers.find((q) =>
        q.operation === "roundover" &&
        q.roundover?.edge === "pocket_floor" &&
        Math.abs(q.z_bottom_mm - l.z_bottom_mm) <= 0.01 &&
        q.loops.length === 1 && l.loops.length >= 1 &&
        (() => {
          const qb = q.loops[0]!.segs.reduce(
            (b, sg) => {
              const pts = sg.kind === "line" ? [sg.p1, sg.p2]
                : [{ x: sg.c.x - sg.r, y: sg.c.y - sg.r }, { x: sg.c.x + sg.r, y: sg.c.y + sg.r }];
              for (const pt of pts) {
                b[0] = Math.min(b[0], pt.x); b[1] = Math.min(b[1], pt.y);
                b[2] = Math.max(b[2], pt.x); b[3] = Math.max(b[3], pt.y);
              }
              return b;
            }, [Infinity, Infinity, -Infinity, -Infinity]);
          const lb = l.loops[0]!.segs.reduce(
            (b, sg) => {
              const pts = sg.kind === "line" ? [sg.p1, sg.p2]
                : [{ x: sg.c.x - sg.r, y: sg.c.y - sg.r }, { x: sg.c.x + sg.r, y: sg.c.y + sg.r }];
              for (const pt of pts) {
                b[0] = Math.min(b[0], pt.x); b[1] = Math.min(b[1], pt.y);
                b[2] = Math.max(b[2], pt.x); b[3] = Math.max(b[3], pt.y);
              }
              return b;
            }, [Infinity, Infinity, -Infinity, -Infinity]);
          return qb.every((v, i) => Math.abs(v - lb[i]!) <= 0.05);
        })());
      // Flown island-base roundover(s)
      // (v428islandbasefillet): wall contour matches an
      // island loop of this pocket + floor. Ball-route
      // pockets (no bull-nose record) raise the void
      // floor along each flown ring's own boundary
      // only — outer arc from the floor ring, island
      // arc from each base ring — so a sharp opposite
      // boundary keeps its flat intended floor. A
      // bull-nose record keeps the scalar all-boundary
      // surface (pre-slice form, byte-identical).
      const loopBbox = (loop: (typeof l.loops)[number]): number[] =>
        loop.segs.reduce(
          (b, sg) => {
            const pts = sg.kind === "line" ? [sg.p1, sg.p2]
              : [{ x: sg.c.x - sg.r, y: sg.c.y - sg.r }, { x: sg.c.x + sg.r, y: sg.c.y + sg.r }];
            for (const pt of pts) {
              b[0] = Math.min(b[0]!, pt.x); b[1] = Math.min(b[1]!, pt.y);
              b[2] = Math.max(b[2]!, pt.x); b[3] = Math.max(b[3]!, pt.y);
            }
            return b;
          }, [Infinity, Infinity, -Infinity, -Infinity]);
      const baseRos = loaded.layers.filter((q) =>
        q.operation === "roundover" &&
        q.roundover?.edge === "island_base" &&
        Math.abs(q.z_bottom_mm - l.z_bottom_mm) <= 0.01 &&
        q.loops.length === 1 &&
        l.loops.slice(1).some((isl) =>
          loopBbox(q.loops[0]!).every((v, i) => Math.abs(v - loopBbox(isl)[i]!) <= 0.05)));
      const rc = l.floor_fillet_radius_mm ?? floorRo?.roundover?.radius_mm ?? null;
      let loAt: Float32Array | null = null;
      // Partial concave span (v428partialfloorisland):
      // the arc raises the void floor only along the
      // measured span strip; the sharp remainder keeps
      // its flat intended floor.
      const partialBand = floorRo?.roundover?.partial !== undefined ||
        baseRos.some((q) => q.roundover?.partial !== undefined);
      // A flown pocket_floor ring alone (no island_base
      // ring, no partial) also takes the bands form
      // (v428fullpassh1real): the scalar all-boundary
      // surface raised the arc around a sharp island
      // base too, so the flown flat pocket floor read
      // as a stock_oopsie ring around the island
      // (27.7 mm3 on the floor+island-top e2e). The arc
      // belongs only to the boundary whose ring flew.
      if (l.floor_fillet_radius_mm == null &&
          (baseRos.length || partialBand || floorRo)) {
        const w = vi1 - vi0 + 1;
        loAt = new Float32Array(w * (vj1 - vj0 + 1)).fill(l.z_bottom_mm);
        const bands: { loop: (typeof l.loops)[number]; radius: number;
          partial?: NonNullable<(typeof floorRo)>["roundover"] extends infer R
            ? R extends { partial?: infer P } ? P : never : never }[] = [];
        if (floorRo?.roundover) {
          bands.push({ loop: l.loops[0]!, radius: floorRo.roundover.radius_mm,
            ...(floorRo.roundover.partial
              ? { partial: floorRo.roundover.partial } : {}) });
        }
        for (const q of baseRos) {
          const isl = l.loops.slice(1).find((cand) =>
            loopBbox(q.loops[0]!).every((v, i) => Math.abs(v - loopBbox(cand)[i]!) <= 0.05));
          if (isl && q.roundover) bands.push({ loop: isl, radius: q.roundover.radius_mm,
            ...(q.roundover.partial ? { partial: q.roundover.partial } : {}) });
        }
        const indexes = bands.map((b) => simLoopIndex(b.loop.segs, b.radius));
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            if (!m[j * nx + i]) continue;
            const cx = x0 + (i + 0.5) * pitchMm;
            let lo = l.z_bottom_mm;
            bands.forEach((b, bi) => {
              const coord = b.partial
                ? partialRoundoverSpanCoordMm(b.partial, { x: cx, y: cy })
                : null;
              const d = coord
                ? (coord.inSpan ? Math.max(0, coord.sMm) : Infinity)
                : indexes[bi]?.capped({ x: cx, y: cy }, b.radius) ??
                  distToLoopExact({ x: cx, y: cy }, b.loop);
              if (d < b.radius) {
                const ss = Math.min(b.radius, d + pitchMm * 0.75);
                lo = Math.max(lo, l.z_bottom_mm + b.radius -
                  Math.sqrt(Math.max(0, b.radius * b.radius -
                    (b.radius - ss) * (b.radius - ss))));
              }
            });
            loAt[(j - vj0) * w + (i - vi0)] = lo;
          }
        }
      } else if (rc !== null && Number.isFinite(rc) && rc > 0) {
        loAt = filletLoAtCropped(m, nx, ny, vi0, vi1, vj0, vj1, pitchMm, l.z_bottom_mm, rc);
      }
      const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
      // Trochoidal slot (v428trochoidalslot): the sharp
      // slot corners keep a tool-radius corner residual
      // (corner square minus quarter disc, full depth)
      // the recorded endmill cannot form — decomposed
      // expected-extra, not a failure. Everywhere else
      // the loops + wall finish clear to the floor.
      let trochExpectedExtraAt: Float32Array | undefined;
      if (l.rampentry) {
        // Ramp entry (v428rampentry): the sharp pocket
        // corners keep a tool-radius corner residual
        // (corner square minus quarter disc, full
        // depth) the recorded endmill cannot form —
        // decomposed expected-extra, not a failure.
        // Everywhere else the ramp + rings clear to
        // the floor.
        const rec = l.rampentry;
        const rt = rec.tool_dia_mm / 2;
        const w = vi1 - vi0 + 1;
        trochExpectedExtraAt = new Float32Array(w * (vj1 - vj0 + 1));
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            if (!m[j * nx + i]) continue;
            const cx = x0 + (i + 0.5) * pitchMm;
            for (const r of rec.pockets_mm) {
              const corners: [number, number][] = [
                [r[0] + rt, r[1] + rt], [r[2] - rt, r[1] + rt],
                [r[2] - rt, r[3] - rt], [r[0] + rt, r[3] - rt],
              ];
              const inCorner = corners.some(([qx, qy]) =>
                Math.abs(cx - qx) <= rt && Math.abs(cy - qy) <= rt &&
                Math.hypot(cx - qx, cy - qy) > rt &&
                cx >= r[0] && cx <= r[2] && cy >= r[1] && cy <= r[3]);
              if (inCorner) {
                trochExpectedExtraAt[(j - vj0) * w + (i - vi0)] =
                  rec.pocket_depth_mm;
              }
            }
          }
        }
      }
      if (l.plungeroughing) {
        // Plunge roughing (v428plungeroughing): the
        // sharp pocket corners keep a tool-radius
        // corner residual (corner square minus quarter
        // disc, full depth) the recorded endmill cannot
        // form — decomposed expected-extra, not a
        // failure. Everywhere else the plunge grid +
        // finish clear to the floor.
        const rec = l.plungeroughing;
        const rt = rec.tool_dia_mm / 2;
        const w = vi1 - vi0 + 1;
        trochExpectedExtraAt = new Float32Array(w * (vj1 - vj0 + 1));
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            if (!m[j * nx + i]) continue;
            const cx = x0 + (i + 0.5) * pitchMm;
            for (const r of rec.pockets_mm) {
              const corners: [number, number][] = [
                [r[0] + rt, r[1] + rt], [r[2] - rt, r[1] + rt],
                [r[2] - rt, r[3] - rt], [r[0] + rt, r[3] - rt],
              ];
              const inCorner = corners.some(([qx, qy]) =>
                Math.abs(cx - qx) <= rt && Math.abs(cy - qy) <= rt &&
                Math.hypot(cx - qx, cy - qy) > rt &&
                cx >= r[0] && cx <= r[2] && cy >= r[1] && cy <= r[3]);
              if (inCorner) {
                trochExpectedExtraAt[(j - vj0) * w + (i - vi0)] =
                  rec.pocket_depth_mm;
              }
            }
          }
        }
      }
      if (l.spiralfinish && l.spiralfinish.tool_kind === "ball-nose") {
        // Spiral finish (v428spiralfinish): a recorded
        // ball-nose leaves the measured scallop between
        // spiral passes and the floor/wall corner
        // residual within one ball radius of the wall —
        // decomposed expected-extra, not a failure.
        // Everywhere else the spiral clears to the
        // floor. (Flat endmill: no residual, no cap.)
        const rec = l.spiralfinish;
        const rt = rec.tool_dia_mm / 2;
        const w = vi1 - vi0 + 1;
        trochExpectedExtraAt = new Float32Array(w * (vj1 - vj0 + 1));
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            if (!m[j * nx + i]) continue;
            const cx = x0 + (i + 0.5) * pitchMm;
            for (const [dcx, dcy] of rec.centres_mm) {
              const rho = Math.hypot(cx - dcx, cy - dcy);
              if (rho > rec.radius_mm) continue;
              const dWall = rec.radius_mm - rho;
              // Corner cap = full ball radius within one
              // ball radius of the wall (waterline
              // precedent): the exact residual curve
              // under-caps grid columns at the wall.
              const corner = dWall < rt ? rt : 0;
              trochExpectedExtraAt[(j - vj0) * w + (i - vi0)] =
                Math.max(rec.scallop_mm, corner);
            }
          }
        }
      }
      if (l.flatlandfinish) {
        // Flatland finish (v428flatlandfinish): the
        // sharp flat corners keep a tool-radius
        // corner residual (corner square minus
        // quarter disc, full depth) the recorded tool
        // cannot form; a recorded ball-nose also
        // leaves the measured cusp between raster
        // rows and the floor/wall corner residual
        // within one ball radius of the wall —
        // decomposed expected-extra, not a failure.
        // Everywhere else the raster clears to the
        // floor, walls excluded.
        const rec = l.flatlandfinish;
        const rt = rec.tool_dia_mm / 2;
        const w = vi1 - vi0 + 1;
        trochExpectedExtraAt = new Float32Array(w * (vj1 - vj0 + 1));
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            if (!m[j * nx + i]) continue;
            const cx = x0 + (i + 0.5) * pitchMm;
            for (const r of rec.flats_mm) {
              if (cx < r[0] || cx > r[2] || cy < r[1] || cy > r[3]) {
                continue;
              }
              const corners: [number, number][] = [
                [r[0] + rt, r[1] + rt], [r[2] - rt, r[1] + rt],
                [r[2] - rt, r[3] - rt], [r[0] + rt, r[3] - rt],
              ];
              const inCorner = corners.some(([qx, qy]) =>
                Math.abs(cx - qx) <= rt && Math.abs(cy - qy) <= rt &&
                Math.hypot(cx - qx, cy - qy) > rt);
              let cap = 0;
              if (inCorner) {
                cap = rec.depth_mm;
              } else if (rec.tool_kind === "ball-nose") {
                const dWall = Math.min(
                  cx - r[0], r[2] - cx, cy - r[1], r[3] - cy);
                cap = Math.max(
                  rec.scallop_mm, dWall < rt ? rt : 0);
              }
              const idx = (j - vj0) * w + (i - vi0);
              if (cap > trochExpectedExtraAt[idx]!) {
                trochExpectedExtraAt[idx] = cap;
              }
            }
          }
        }
      }
      if (l.trochoidalslot) {
        const rec = l.trochoidalslot;
        const rt = rec.tool_dia_mm / 2;
        const w = vi1 - vi0 + 1;
        trochExpectedExtraAt = new Float32Array(w * (vj1 - vj0 + 1));
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            if (!m[j * nx + i]) continue;
            const cx = x0 + (i + 0.5) * pitchMm;
            for (const r of rec.slots_mm) {
              const corners: [number, number][] = [
                [r[0] + rt, r[1] + rt], [r[2] - rt, r[1] + rt],
                [r[2] - rt, r[3] - rt], [r[0] + rt, r[3] - rt],
              ];
              const inCorner = corners.some(([qx, qy]) =>
                Math.abs(cx - qx) <= rt && Math.abs(cy - qy) <= rt &&
                Math.hypot(cx - qx, cy - qy) > rt &&
                cx >= r[0] && cx <= r[2] && cy >= r[1] && cy <= r[3]);
              if (inCorner) {
                trochExpectedExtraAt[(j - vj0) * w + (i - vi0)] =
                  rec.slot_depth_mm;
              }
            }
          }
        }
      }
      voids.push({
        mask: cropMask(m, nx, bbox),
        bbox,
        loMm: l.z_bottom_mm,
        hiMm: l.z_top_mm,
        layer: l.layer,
        part: p,
        ...(trochExpectedExtraAt
          ? {
              expectedExtraAt: trochExpectedExtraAt,
              expectedExtraLabel: l.plungeroughing
                ? "plungeroughing pocket corner residual within tool radius"
                : l.rampentry
                ? "rampentry pocket corner residual within tool radius"
                : l.spiralfinish
                  ? "spiralfinish ball-nose scallop / floor-wall corner residual"
                  : l.flatlandfinish
                    ? "flatlandfinish flat corner residual / ball-nose cusp within tool radius"
                    : "trochoidal slot corner residual within tool radius",
            }
          : {}),
        // B3: a planner-skipped layer is skipped whole — its
        // uncut volume is expected-extra, not a failure.
        skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        ...(loAt ? { loAt } : {}),
      });
      // The void's boundary ring is excused (see the edgeAt
      // field doc) — scan the layer's bbox, expanded by one
      // column so the outside ring is included. The even-odd
      // mask's edges are the solid boundaries (outer outline
      // plus island outlines), which is exactly what edgeAt
      // must mark.
      markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
    } else if (l.operation === "vcarve" && l.inlay_role === "male") {
      // Inlay male plug (v428inlaypair): declared separate
      // plug stock — it voids nothing in the female solid.
      continue;
    } else if (l.operation === "vcarve") {
      const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
      // ONE void per layer, even-odd over ALL its closed loops —
      // a skipped loop still voids the solid (see the
      // OverlayVoid doc): the extra its uncut groove leaves is
      // expected-extra, cited by the void's skipped flag, not a
      // failure. The void's floor is the V-groove surface, not
      // the flat: loMap holds the per-column floor
      // vcarveFloorMm(clearance, angle, dia, zTop); loMm is the
      // flat floor (the min entry bottom) for readers that only
      // know the band. Without the sloped floor the groove's
      // sides read as oopsie (any oopsieVol > 0 fails).
      const entry = entries.find((e) => e.layer === l.layer && e.operation === "vcarve");
      const prof = entry ? toolProfileById.get(entry.tool_id) : undefined;
      const loopPtsByLi = l.loops.map((loop) => loopPoints(loop));
      // VCc plug job (v428inlayplugjob): the male outline
      // sits start_depth below the plug top (the part
      // height), so the intended void extends through the
      // cap above the outline AND outside it, where the cone
      // surface rises from z_top at the wall to the plug top
      // one start_depth*tan(angle/2) away (the waste-frame
      // nick is intended, not oopsie). Mask = loops offset by
      // that band (outer out, island in, the overcut parity);
      // loMap below carries the extended surface. Absent the
      // plug flag: the plain groove void, byte-identical.
      const partHeightMm = parts[p]!.heightMm;
      const plugBandMm =
        l.inlay_plug && prof && typeof prof.angleDeg === "number" &&
        partHeightMm > l.z_top_mm
          ? (partHeightMm - l.z_top_mm) *
            Math.tan((prof.angleDeg / 2) * (Math.PI / 180))
          : 0;
      const voidPolys: Pt[][] = [];
      l.loops.forEach((loop, li) => {
        if (!loop.closed) return;
        if (plugBandMm > 0) {
          const depth = l.loops.reduce(
            (n, other, oi) => n + (oi !== li && other.closed &&
              pointInPolygon(loopPtsByLi[li]![0]!.x, loopPtsByLi[li]![0]!.y, loopPtsByLi[oi]!) ? 1 : 0), 0);
          const shifted = offsetLoop(loop, depth % 2 === 1 ? -plugBandMm : plugBandMm);
          voidPolys.push(shifted ? loopPoints({ segs: shifted }) : loopPtsByLi[li]!);
        } else {
          voidPolys.push(loopPtsByLi[li]!);
        }
      });
      const m = fillMask(voidPolys, nx, ny, x0, y0, pitchMm);
      // The void's bbox (expanded by one column), shared by the
      // cropped loMap/mask and the edgeAt scan below.
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const pts of voidPolys) {
        for (const q of pts) {
          minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
          minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
        }
      }
      const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
      const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
      const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
      const bboxW = vi1 - vi0 + 1;
      let loMap: Float32Array | undefined;
      if (prof && typeof prof.angleDeg === "number") {
        // Uncovered columns void nothing (the z_top default) —
        // a masked column always finds its containing loop
        // below (the mask and the containment test use the same
        // polygons); only a boundary column could differ, and
        // those are excused by edgeAt. Cropped to the bbox.
        loMap = new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_top_mm);
        // v426simverifyindex: row crossings (pointInPolygon
        // arithmetic verbatim) + capped-clearance index (the
        // floor saturates at dia/2); null -> exact base scan.
        const capMm = Math.max(prof.diameterMm / 2, plugBandMm);
        const clearIndex = l.loops.map((loop) =>
          simLoopIndex(loop.segs, capMm));
        const tanHalf = Math.tan((prof.angleDeg / 2) * (Math.PI / 180));
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          const crossings = loopPtsByLi.map((pts) => polyRowCrossings(pts, cy));
          for (let i = vi0; i <= vi1; i++) {
            const col = j * nx + i;
            if (!m[col]) continue;
            const cx = x0 + (i + 0.5) * pitchMm;
            const p = { x: cx, y: cy };
            let containing = -1;
            for (let li = 0; li < l.loops.length; li++) {
              const loop = l.loops[li]!;
              if (!loop.closed) continue;
              if (!insideCrossings(crossings[li]!, cx)) continue;
              containing = li;
              break;
            }
            if (containing >= 0) {
              const loop = l.loops[containing]!;
              const clearance = clearIndex[containing]?.capped(p, capMm)
                ?? distToLoopExact(p, loop);
              loMap[(j - vj0) * bboxW + (i - vi0)] = vcarveFloorMm(clearance, prof.angleDeg, prof.diameterMm, l.z_top_mm);
            } else if (plugBandMm > 0 && tanHalf > 0) {
              // Outside the outline, inside the expanded mask:
              // the cone surface rising to the plug top.
              let dist = Infinity;
              for (let li = 0; li < l.loops.length; li++) {
                const loop = l.loops[li]!;
                if (!loop.closed) continue;
                const d = clearIndex[li]?.capped(p, capMm)
                  ?? distToLoopExact(p, loop);
                if (d < dist) dist = d;
              }
              loMap[(j - vj0) * bboxW + (i - vi0)] = Math.min(
                partHeightMm, l.z_top_mm + dist / tanHalf,
              );
            }
          }
        }
      }
      voids.push({
        mask: cropMask(m, nx, bbox),
        bbox,
        loMm: l.z_bottom_mm,
        // Plug void reaches the plug top (cap above the
        // outline is cut away); plain groove void tops at
        // its z_top.
        hiMm: plugBandMm > 0 ? partHeightMm : l.z_top_mm,
        layer: l.layer,
        part: p,
        // B3: a planner-skipped layer is skipped whole (see the
        // pocket branch above).
        skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        ...(loMap ? { loMap } : {}),
      });
      // The void's boundary ring is excused (see the edgeAt
      // field doc) — scan the layer's bbox, expanded by one
      // column so the outside ring is included.
      markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
    } else if (l.operation === "chamfer") {
      // Flown edge chamfer (v428chamferdetect): the solid
      // footprint is the wall outline, so without this void
      // the chamfer wedge above the design plane reads as
      // oopsie/extra. The void is the band outside the top
      // contour within the measured width, floored by the
      // design chamfer surface zTop - d*height/width
      // (loMap). No record = no void: the wedge then fails
      // loudly instead of passing on a guessed surface.
      const rec = l.chamfer;
      if (rec?.partial) {
        // Partial span (v428partialarcchamfer): the void
        // is only the measured span band, floored by the
        // design chamfer surface; the entry/exit feather
        // residual (groove floor above design at reflex
        // terminations) is expected-extra, decomposed and
        // counted, not FAIL. The sharp remainder carries
        // no void — cutting it reads as oopsie. A bottom
        // partial span transformed back to the side-A
        // frame (v428bottompartialchamfer, side_b_sim
        // overlay) carries z_top = height+margin and the
        // void is BELOW the design plane [0, plane]
        // (hiMap), exactly the full bottom chamfer form
        // below: plane = z_top - design, and the feather
        // residual (groove ceiling below the plane) is
        // groove - design in the same arithmetic. In the
        // flipped frame (z_top = stock thickness) the top
        // form applies.
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const loop = l.loops.find((lp, li) => lp.closed && !skipped.has(li));
        if (loop) {
          const geom: PartialChamferGeom = {
            widthMm: rec.width_mm, heightMm: rec.height_mm,
            tipMarginMm: rec.tip_margin_mm,
            angleDeg: rec.included_angle_deg ?? 90,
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
          const axisPts = partialAxisPoints(span, geom, loop, l.z_top_mm);
          const reach = partialGrooveReachMm(geom);
          let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
          for (const q of axisPts) {
            minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
            minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
          }
          const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - reach - pitchMm, maxX + reach + pitchMm);
          const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - reach - pitchMm, maxY + reach + pitchMm);
          const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
          const bboxW = vi1 - vi0 + 1;
          const m = new Uint8Array(nx * ny);
          const bottomVoid =
            rec.edge === "bottom" &&
            l.z_top_mm <= rec.height_mm + rec.tip_margin_mm + 0.01;
          const loMap = new Float32Array(bboxW * (vj1 - vj0 + 1))
            .fill(bottomVoid ? 0 : l.z_top_mm);
          const hiMap = bottomVoid
            ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(0)
            : undefined;
          const expectedExtraAt = new Float32Array(bboxW * (vj1 - vj0 + 1));
          for (let j = vj0; j <= vj1; j++) {
            const cy = y0 + (j + 0.5) * pitchMm;
            for (let i = vi0; i <= vi1; i++) {
              const cx = x0 + (i + 0.5) * pitchMm;
              const p = { x: cx, y: cy };
              const design = partialDesignFloorMm(span, geom, l.z_top_mm, p);
              if (design === null) continue;
              m[j * nx + i] = 1;
              if (bottomVoid) {
                hiMap![(j - vj0) * bboxW + (i - vi0)] = l.z_top_mm - design;
              } else {
                loMap[(j - vj0) * bboxW + (i - vi0)] = design;
              }
              const groove = partialGrooveFloorMm(
                span, geom, loop, l.z_top_mm, p, axisPts,
              );
              expectedExtraAt[(j - vj0) * bboxW + (i - vi0)] =
                Math.max(0, groove - design) + pitchMm;
            }
          }
          voids.push({
            mask: cropMask(m, nx, bbox),
            bbox,
            loMm: bottomVoid ? 0 : l.z_top_mm - rec.height_mm,
            hiMm: bottomVoid ? rec.height_mm : l.z_top_mm,
            layer: l.layer,
            part: p,
            skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
            loMap,
            ...(hiMap ? { hiMap } : {}),
            expectedExtraAt,
            expectedExtraLabel: "partial chamfer entry/exit feather residual",
          });
          markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
        }
      } else if (rec) {
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const loopPtsByLi = l.loops.map((loop) => loopPoints(loop));
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const pts of loopPtsByLi) {
          for (const q of pts) {
            minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
            minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
          }
        }
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - rec.width_mm - pitchMm, maxX + rec.width_mm + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - rec.width_mm - pitchMm, maxY + rec.width_mm + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const m = new Uint8Array(nx * ny);
        // Bottom chamfer transformed back to the side-A
        // frame (v428chamfersideb, side_b_sim overlay):
        // z_top is height+margin, the void is BELOW the
        // design surface [0, height - dw*height/width]
        // (hiMap), not above it. In the flipped frame
        // (z_top = stock thickness) the top form applies.
        const bottomVoid =
          rec.edge === "bottom" &&
          l.z_top_mm <= rec.height_mm + rec.tip_margin_mm + 0.01;
        const loMap = new Float32Array(bboxW * (vj1 - vj0 + 1))
          .fill(bottomVoid ? 0 : l.z_top_mm);
        const hiMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(0)
          : undefined;
        // Mask/floor key on distance to the WALL outline
        // (top contour expanded by the width, mitered): at
        // a convex corner the Euclidean distance to the top
        // contour overstates the inset and the corner wedge
        // would stay solid (oopsie on the flown corner).
        const wallSegsByLi = l.loops.map((loop) =>
          loop.closed ? offsetLoop(loop, rec.ring === "pocket" ? -rec.width_mm : rec.width_mm, { join: "miter" }) : null);
        const distIndex = wallSegsByLi.map((segs) =>
          segs ? simLoopIndex(segs, rec.width_mm) : null);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          const crossings = loopPtsByLi.map((pts) => polyRowCrossings(pts, cy));
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            let inside = false;
            for (let li = 0; li < l.loops.length; li++) {
              if (l.loops[li]!.closed && insideCrossings(crossings[li]!, cx)) {
                inside = true;
                break;
              }
            }
            // Pocket rim: the void band is inside the
            // top-opening contour (v428circularchamfer).
            if (rec.ring === "pocket" ? !inside : inside) continue;
            const p = { x: cx, y: cy };
            let dMin = Infinity;
            for (let li = 0; li < l.loops.length; li++) {
              const loop = l.loops[li]!;
              const wallSegs = wallSegsByLi[li];
              if (!loop.closed || !wallSegs) continue;
              const d = distIndex[li]?.capped(p, rec.width_mm)
                ?? distToLoopExact(p, { ...loop, segs: wallSegs });
              if (d < dMin) dMin = d;
            }
            if (dMin > rec.width_mm) continue;
            m[j * nx + i] = 1;
            if (bottomVoid) {
              hiMap![(j - vj0) * bboxW + (i - vi0)] =
                rec.height_mm - (dMin * rec.height_mm) / rec.width_mm;
            } else {
              loMap[(j - vj0) * bboxW + (i - vi0)] =
                l.z_top_mm - rec.height_mm + (dMin * rec.height_mm) / rec.width_mm;
            }
          }
        }
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: bottomVoid ? 0 : l.z_top_mm - rec.height_mm,
          hiMm: bottomVoid ? rec.height_mm : l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          loMap,
          ...(hiMap ? { hiMap } : {}),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "countersink") {
      // Flown countersink (v428countersinkfly top,
      // v428bottomcountersink bottom/pocket-floor): the
      // cone annulus above the design cone surface is
      // void, else it reads as oopsie/extra. The void is
      // each opening circle's disc floored by the design
      // surface zTop - (topR - r)/tan(semi) (loMap; inside
      // the hole radius the extension reaches the apex,
      // the drill void owns below; a pocket-floor cone's
      // zTop is the pocket floor). A bottom countersink
      // transformed back to the side-A frame (side_b_sim
      // overlay, z_top = apex depth) voids BELOW the
      // design ceiling [0, (topR - r)/tan(semi)] (hiMap).
      // No record = no void: the cone then fails loudly
      // instead of passing on a guessed surface.
      const rec = l.countersink;
      if (rec) {
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const topR = rec.top_dia_mm / 2;
        const tanHalf = Math.tan((rec.included_angle_deg / 2) * (Math.PI / 180));
        const centres = l.loops.map((loop) => {
          const pts = loopPoints(loop);
          let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity;
          for (const q of pts) {
            xLo = Math.min(xLo, q.x); xHi = Math.max(xHi, q.x);
            yLo = Math.min(yLo, q.y); yHi = Math.max(yHi, q.y);
          }
          return { x: (xLo + xHi) / 2, y: (yLo + yHi) / 2 };
        });
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const c of centres) {
          minX = Math.min(minX, c.x - topR); maxX = Math.max(maxX, c.x + topR);
          minY = Math.min(minY, c.y - topR); maxY = Math.max(maxY, c.y + topR);
        }
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const m = new Uint8Array(nx * ny);
        // Bottom / bottom pocket-floor transformed back:
        // z_bottom is the opening plane (bottom face, or
        // pocket floor), z_top opening + apex depth. The
        // void extends to the bottom face: below a pocket
        // floor the V-bit body widens through the pocket
        // air inside the cone disc (the pocket outline's
        // inner wire is that disc, so the pocket void
        // alone does not declare it).
        const bottomVoid =
          (rec.edge === "bottom" &&
            l.z_top_mm <= rec.apex_depth_mm + 0.01) ||
          (rec.edge === "bottom_pocket_floor" &&
            typeof rec.opening_z_mm === "number" &&
            Math.abs(l.z_bottom_mm - rec.opening_z_mm) <= 0.01);
        const loMap = new Float32Array(bboxW * (vj1 - vj0 + 1))
          .fill(bottomVoid ? 0 : l.z_top_mm);
        const hiMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(0)
          : undefined;
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            let best = Infinity;
            for (const c of centres) {
              const r = Math.hypot(cx - c.x, cy - c.y);
              if (r <= topR) {
                best = Math.min(best, l.z_top_mm - (topR - r) / tanHalf);
              }
            }
            if (!Number.isFinite(best)) continue;
            m[j * nx + i] = 1;
            if (bottomVoid) {
              hiMap![(j - vj0) * bboxW + (i - vi0)] =
                l.z_bottom_mm + (l.z_top_mm - best);
            } else {
              loMap[(j - vj0) * bboxW + (i - vi0)] = best;
            }
          }
        }
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: bottomVoid ? 0 : l.z_top_mm - rec.apex_depth_mm,
          hiMm: bottomVoid ? l.z_top_mm : l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          loMap,
          ...(hiMap ? { hiMap } : {}),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "thread_milling") {
      // Thread milling (v428threadmilling top,
      // v428bottomthreadmilling bottom): the declared
      // helical groove envelope (disc to the major
      // radius, one pitch of runout past the thread
      // bottom) from the validated record — never the
      // moves. Top / flipped-frame bottom: floored one
      // pitch below z_top-depth. Bottom transformed back
      // to the side-A frame (z_bottom = start depth from
      // the bottom face, z_top = start+depth ceiling):
      // the envelope is [z_bottom-pitch, z_top+pitch] —
      // the groove rises from the bottom opening, the
      // runout pitch past the thread top into the part.
      // No record = no void: the flown groove then reads
      // as unexpected removal.
      const rec = l.thread_milling;
      if (rec) {
        const bottomVoid =
          (rec.edge === "bottom" ||
            rec.edge === "bottom_pocket_floor") &&
          l.transformed_from_side_b === true;
        const topMm = l.z_top_mm;
        const envelopeBottom = bottomVoid
          ? l.z_bottom_mm - rec.pitch_mm
          : topMm - rec.thread_depth_mm - rec.pitch_mm;
        // hiMm is z_top+pitch in both frames: top runout
        // above the thread top / bottom runout past the
        // design ceiling.
        const majorR = rec.major_dia_mm / 2;
        const centres = l.loops.map((loop) => {
          const pts = loopPoints(loop);
          let xLo = Infinity, xHi = -Infinity, yLo = Infinity, yHi = -Infinity;
          for (const q of pts) {
            xLo = Math.min(xLo, q.x); xHi = Math.max(xHi, q.x);
            yLo = Math.min(yLo, q.y); yHi = Math.max(yHi, q.y);
          }
          return { x: (xLo + xHi) / 2, y: (yLo + yHi) / 2 };
        });
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const c of centres) {
          minX = Math.min(minX, c.x - majorR); maxX = Math.max(maxX, c.x + majorR);
          minY = Math.min(minY, c.y - majorR); maxY = Math.max(maxY, c.y + majorR);
        }
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (centres.some((c) => Math.hypot(cx - c.x, cy - c.y) <= majorR)) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        // The helical ridge: groove floor varies up to
        // one pitch around the circumference at the
        // runout, so material above the envelope floor
        // up to one pitch is the decomposed thread
        // ridge residual, counted not FAIL. Above that
        // cap it is genuine extra (uncut groove).
        const bboxW = vi1 - vi0 + 1;
        const expectedExtraAt = new Float32Array(bboxW * (vj1 - vj0 + 1))
          .fill(rec.pitch_mm);
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: envelopeBottom,
          hiMm: topMm + rec.pitch_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          expectedExtraAt,
          expectedExtraLabel: "thread helical ridge residual",
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "keyhole" || l.operation === "tslot") {
      // Keyhole slot (v428keyholeslot): exactly the
      // validated undercut capsule band from the
      // measured record — never the moves. Top /
      // flipped-frame bottom: [floor, lip underside] =
      // [z_bottom, z_top - lip]. Bottom transformed
      // back to the side-A frame (z_bottom = opening
      // face, z_top = floor ceiling): [lip, floor] =
      // [z_bottom + lip, z_top]. The lip band above the
      // undercut stays intended material, so a traverse
      // that cuts the lip reads gouge/oopsie; the
      // entry/slot opening column is the preceding
      // pocket's void. No record = no void: the flown
      // undercut then reads as unexpected removal.
      const rec = l.operation === "tslot" ? l.tslot : l.keyhole;
      if (rec) {
        const bottomVoid =
          (rec.edge === "bottom" ||
            rec.edge === "bottom_pocket_floor") &&
          l.transformed_from_side_b === true;
        const loMm = bottomVoid
          ? l.z_bottom_mm + rec.lip_thickness_mm
          : l.z_bottom_mm;
        const hiMm = bottomVoid
          ? l.z_top_mm
          : l.z_top_mm - rec.lip_thickness_mm;
        const underR = rec.undercut_width_mm / 2;
        const endMm = l.operation === "tslot" ? (rec as { groove_end_mm: [number, number] }).groove_end_mm : (rec as { slot_end_mm: [number, number] }).slot_end_mm;
        const minX = Math.min(rec.entry_centre_mm[0], endMm[0]) - underR;
        const maxX = Math.max(rec.entry_centre_mm[0], endMm[0]) + underR;
        const minY = Math.min(rec.entry_centre_mm[1], endMm[1]) - underR;
        const maxY = Math.max(rec.entry_centre_mm[1], endMm[1]) + underR;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if ((l.operation === "tslot"
                ? tslotCentrelineDistanceMm(rec as never, cx, cy)
                : keyholeCentrelineDistanceMm(rec as never, cx, cy)) <= underR) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm,
          hiMm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "dovetail") {
      // Dovetail groove (v428dovetailgroove): exactly
      // the validated trapezoid volume from the measured
      // record — never the moves. At centreline distance
      // d the void rises h(d) = min(depth,
      // (floorHalf - d)/tan(wall angle)) above the floor;
      // the angled wall material above that surface
      // stays intended, so a traverse that cuts the wall
      // reads gouge/oopsie. Top / flipped-frame bottom:
      // [z_bottom, z_bottom + h(d)] (hiMap). Bottom
      // transformed back to the side-A frame (z_bottom =
      // opening face, z_top = floor ceiling):
      // [z_top - h(d), z_top] (loMap). The opening column
      // is the preceding pocket's void. No record = no
      // void: the flown groove then reads as unexpected
      // removal.
      const rec = l.dovetail;
      if (rec) {
        const bottomVoid =
          (rec.edge === "bottom" ||
            rec.edge === "bottom_pocket_floor") &&
          l.transformed_from_side_b === true;
        const floorR = rec.floor_width_mm / 2;
        const tanA = Math.tan(rec.wall_angle_deg * Math.PI / 180);
        const minX = Math.min(rec.entry_centre_mm[0], rec.groove_end_mm[0]) - floorR;
        const maxX = Math.max(rec.entry_centre_mm[0], rec.groove_end_mm[0]) + floorR;
        const minY = Math.min(rec.entry_centre_mm[1], rec.groove_end_mm[1]) - floorR;
        const maxY = Math.max(rec.entry_centre_mm[1], rec.groove_end_mm[1]) + floorR;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const m = new Uint8Array(nx * ny);
        const loMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_top_mm)
          : undefined;
        const hiMap = bottomVoid
          ? undefined
          : new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_bottom_mm);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const d = dovetailCentrelineDistanceMm(rec, cx, cy);
            if (d <= floorR) {
              m[j * nx + i] = 1;
              const h = Math.min(rec.depth_mm,
                Math.max(0, (floorR - d) / tanA));
              if (bottomVoid) {
                loMap![(j - vj0) * bboxW + (i - vi0)] = l.z_top_mm - h;
              } else {
                hiMap![(j - vj0) * bboxW + (i - vi0)] =
                  l.z_bottom_mm + h;
              }
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          ...(loMap ? { loMap } : {}),
          ...(hiMap ? { hiMap } : {}),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "fluting") {
      // Fluting groove (v428flutinggroove): exactly
      // the validated channel volume from the measured
      // record — never the moves. At centreline distance
      // d the void surface rises h(d) = R - sqrt(R^2-d^2)
      // above the channel floor (the core-box envelope);
      // the channel wall material below that surface
      // stays intended, so a traverse that cuts the wall
      // reads gouge/oopsie. Top / flipped-frame bottom:
      // void [z_bottom + h(d), z_top] (loMap = channel
      // surface). Bottom transformed back to the side-A
      // frame (z_bottom = opening face, z_top = floor
      // ceiling): void [z_bottom, z_top - h(d)] (hiMap =
      // channel ceiling surface). No record = no
      // void: the flown channel then reads as unexpected
      // removal.
      const rec = l.fluting;
      if (rec) {
        const bottomVoid =
          (rec.edge === "bottom" ||
            rec.edge === "bottom_pocket_floor") &&
          l.transformed_from_side_b === true;
        const halfW = rec.width_mm / 2;
        const minX = Math.min(rec.start_centre_mm[0], rec.end_centre_mm[0]) - halfW;
        const maxX = Math.max(rec.start_centre_mm[0], rec.end_centre_mm[0]) + halfW;
        const minY = Math.min(rec.start_centre_mm[1], rec.end_centre_mm[1]) - halfW;
        const maxY = Math.max(rec.start_centre_mm[1], rec.end_centre_mm[1]) + halfW;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const m = new Uint8Array(nx * ny);
        const loMap = bottomVoid
          ? undefined
          : new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_top_mm);
        const hiMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_bottom_mm)
          : undefined;
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const d = flutingCentrelineDistanceMm(rec, cx, cy);
            if (d <= halfW) {
              m[j * nx + i] = 1;
              const h = rec.radius_mm -
                Math.sqrt(Math.max(0, rec.radius_mm ** 2 - d * d));
              if (bottomVoid) {
                hiMap![(j - vj0) * bboxW + (i - vi0)] = l.z_top_mm - h;
              } else {
                loMap![(j - vj0) * bboxW + (i - vi0)] =
                  l.z_bottom_mm + h;
              }
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          ...(loMap ? { loMap } : {}),
          ...(hiMap ? { hiMap } : {}),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "dado") {
      // Dado groove (v428dadoedge): exactly the
      // validated groove rectangle volume from the
      // measured record — never the moves. Flat floor,
      // vertical walls, stopped corners rounded at the
      // recorded tool radius, through ends extended by
      // the entry extension; the floor/wall material
      // outside that rectangle stays intended, so a
      // pass that cuts a wall reads gouge/oopsie. No
      // record = no void: the flown groove then reads
      // as unexpected removal.
      const rec = l.dado;
      if (rec) {
        const halfW = rec.width_mm / 2;
        const ext = rec.tool_dia_mm / 2 + 4;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - halfW - ext;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + halfW + ext;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - halfW - ext;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + halfW + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (dadoVoidContainsMm(rec, cx, cy)) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "mortise") {
      // Closed mortise (v428mortiseedge): exactly the
      // validated mortise rectangle volume from the
      // measured record — never the moves. Flat floor,
      // four vertical walls, corners rounded at the
      // recorded tool radius; the floor/wall material
      // outside that rectangle stays intended, so a
      // pass that cuts a wall reads gouge/oopsie. No
      // record = no void: the flown mortise then reads
      // as unexpected removal.
      const rec = l.mortise;
      if (rec) {
        const halfW = rec.width_mm / 2;
        const ext = rec.tool_dia_mm / 2 + 4;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - halfW - ext;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + halfW + ext;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - halfW - ext;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + halfW + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (mortiseVoidContainsMm(rec, cx, cy)) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "tenon") {
      // Modeled tenon cheek (v428tenonedge): exactly the
      // validated cheek rectangle volume from the
      // measured record — never the moves. Flat cheek plane,
      // shoulder/tip/side walls, corners rounded at the
      // recorded tool radius; the cheek/shoulder material
      // outside that rectangle stays intended, so a
      // pass that cuts the shoulder/cheek reads gouge/oopsie. No
      // record = no void: the flown cheek then reads
      // as unexpected removal.
      const rec = l.tenon;
      if (rec) {
        const halfW = rec.width_mm / 2;
        const ext = rec.tool_dia_mm / 2 + 4;
        const minX = Math.min(rec.shoulder_mm[0], rec.tip_mm[0]) - halfW - ext;
        const maxX = Math.max(rec.shoulder_mm[0], rec.tip_mm[0]) + halfW + ext;
        const minY = Math.min(rec.shoulder_mm[1], rec.tip_mm[1]) - halfW - ext;
        const maxY = Math.max(rec.shoulder_mm[1], rec.tip_mm[1]) + halfW + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (tenonVoidContainsMm(rec, cx, cy)) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
        // Shoulder corner-relief discs cut through the
        // thickness band below the cheek plane (waste
        // quadrant only, tangent to shoulder/side
        // walls): declare exactly the discs there, so
        // the cleared profile wedge is intended and a
        // relief disc wandering into the shoulder reads
        // gouge/oopsie.
        const rm = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (tenonReliefContainsMm(rec, cx, cy)) {
              rm[j * nx + i] = 1;
            }
          }
        }
        voids.push({
          mask: cropMask(rm, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm - rec.thickness_mm,
          hiMm: l.z_bottom_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(rm, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "biscuit") {
      // Biscuit slot (v428biscuitslot): exactly the
      // validated biscuit rectangle volume from the
      // measured record — never the moves. Flat floor,
      // four vertical walls, corners rounded at the
      // recorded tool radius; the floor/wall material
      // outside that rectangle stays intended, so a
      // pass that cuts a wall reads gouge/oopsie. No
      // record = no void: the flown biscuit then reads
      // as unexpected removal.
      const rec = l.biscuit;
      if (rec) {
        const halfW = rec.width_mm / 2;
        const ext = rec.tool_dia_mm / 2 + 4;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - halfW - ext;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + halfW + ext;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - halfW - ext;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + halfW + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (biscuitVoidContainsMm(rec, cx, cy)) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "hingecup") {
      // Hinge cup (v428hingecup): exactly the
      // validated cup disc volume from the measured
      // record — never the moves. Flat floor,
      // cylindrical wall; the floor/wall material
      // outside that disc stays intended, so a ring
      // that cuts the wall reads gouge/oopsie. No
      // record = no void: the flown cup then reads
      // as unexpected removal.
      const rec = l.hingecup;
      if (rec) {
        const ext = rec.tool_dia_mm / 2 + 4;
        const minX = rec.centre_mm[0] - rec.cup_dia_mm / 2 - ext;
        const maxX = rec.centre_mm[0] + rec.cup_dia_mm / 2 + ext;
        const minY = rec.centre_mm[1] - rec.cup_dia_mm / 2 - ext;
        const maxY = rec.centre_mm[1] + rec.cup_dia_mm / 2 + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (hingecupVoidContainsMm(rec, cx, cy)) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "camlock") {
      // Cam lock (v428camlock): exactly the
      // validated housing disc volume from the measured
      // record — never the moves. Flat floor,
      // cylindrical wall; the floor/wall material
      // outside that disc stays intended, so a ring
      // that cuts the wall reads gouge/oopsie. No
      // record = no void: the flown housing then reads
      // as unexpected removal.
      const rec = l.camlock;
      if (rec) {
        const ext = rec.tool_dia_mm / 2 + 4;
        const minX = rec.centre_mm[0] - rec.housing_dia_mm / 2 - ext;
        const maxX = rec.centre_mm[0] + rec.housing_dia_mm / 2 + ext;
        const minY = rec.centre_mm[1] - rec.housing_dia_mm / 2 - ext;
        const maxY = rec.centre_mm[1] + rec.housing_dia_mm / 2 + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (camlockVoidContainsMm(rec, cx, cy)) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "shelfpin") {
      // Shelf-pin row (v428shelfpin): exactly the
      // validated hole disc volumes from the measured
      // record — never the moves. Flat floors,
      // cylindrical walls; material outside those
      // discs stays intended, so a plunge that wanders
      // reads gouge/oopsie. No record = no void: the
      // flown row then reads as unexpected removal.
      const rec = l.shelfpin;
      if (rec) {
        const ext = rec.tool_dia_mm / 2 + 4;
        const minX = Math.min(...rec.centres_mm.map(([x]) => x)) - rec.hole_dia_mm / 2 - ext;
        const maxX = Math.max(...rec.centres_mm.map(([x]) => x)) + rec.hole_dia_mm / 2 + ext;
        const minY = Math.min(...rec.centres_mm.map(([, y]) => y)) - rec.hole_dia_mm / 2 - ext;
        const maxY = Math.max(...rec.centres_mm.map(([, y]) => y)) + rec.hole_dia_mm / 2 + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (shelfpinVoidContainsMm(rec, cx, cy)) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "foldvgroove") {
      // Fold V-groove (v428foldvgroove): exactly the
      // validated V volume from the measured record —
      // never the moves. At apex distance d the void
      // surface rises h(d) = depth - depthAt(d) above
      // the apex floor (the V-bit cone envelope); the
      // wall/skin material below that surface stays
      // intended, so a traverse that cuts a wall or the
      // hinge skin reads gouge/oopsie. Top / flipped-
      // frame bottom: void [z_bottom + h(d), z_top]
      // (loMap = V surface). Bottom transformed back to
      // the side-A frame (z_bottom = opening face,
      // z_top = apex ceiling): void [z_bottom,
      // z_top - h(d)] (hiMap = V ceiling surface). No
      // record = no void: the flown groove then reads
      // as unexpected removal.
      const rec = l.foldvgroove;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const halfW = rec.width_mm / 2;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - halfW;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + halfW;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - halfW;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + halfW;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const m = new Uint8Array(nx * ny);
        const loMap = bottomVoid
          ? undefined
          : new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_top_mm);
        const hiMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_bottom_mm)
          : undefined;
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const d = foldvgrooveApexDistanceMm(rec, cx, cy);
            if (d <= halfW) {
              m[j * nx + i] = 1;
              const h = rec.depth_mm - foldvgrooveDepthAtMm(rec, d);
              if (bottomVoid) {
                hiMap![(j - vj0) * bboxW + (i - vi0)] = l.z_top_mm - h;
              } else {
                loMap![(j - vj0) * bboxW + (i - vi0)] =
                  l.z_bottom_mm + h;
              }
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          ...(loMap ? { loMap } : {}),
          ...(hiMap ? { hiMap } : {}),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "ventslot") {
      // Vent slot array (v428ventslot): exactly the
      // validated slot capsule volumes from the
      // measured record — never the moves. Through
      // capsules; lands/walls outside those capsules
      // stay intended, so a pass that wanders reads
      // gouge/oopsie. No record = no void: the flown
      // array then reads as unexpected removal.
      const rec = l.ventslot;
      if (rec) {
        const ext = rec.tool_dia_mm / 2 + 4;
        const halfL = rec.slot_length_mm / 2;
        const halfW = rec.slot_width_mm / 2;
        const minX = Math.min(...rec.centres_mm.map(([x]) => x)) -
          (rec.orientation === "x" ? halfL : halfW) - ext;
        const maxX = Math.max(...rec.centres_mm.map(([x]) => x)) +
          (rec.orientation === "x" ? halfL : halfW) + ext;
        const minY = Math.min(...rec.centres_mm.map(([, y]) => y)) -
          (rec.orientation === "x" ? halfW : halfL) - ext;
        const maxY = Math.max(...rec.centres_mm.map(([, y]) => y)) +
          (rec.orientation === "x" ? halfW : halfL) + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (ventslotVoidContainsMm(rec, cx, cy)) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "orringgroove") {
      // O-ring groove (v428orringgroove): exactly the
      // validated annulus volume from the measured
      // record — never the moves. Floor/walls/island
      // outside that annulus stay intended, so a pass
      // that wanders reads gouge/oopsie. No record =
      // no void: the flown groove then reads as
      // unexpected removal.
      const rec = l.orringgroove;
      if (rec) {
        const ext = rec.tool_dia_mm / 2 + 4;
        const minX = rec.centre_mm[0] - rec.outer_radius_mm - ext;
        const maxX = rec.centre_mm[0] + rec.outer_radius_mm + ext;
        const minY = rec.centre_mm[1] - rec.outer_radius_mm - ext;
        const maxY = rec.centre_mm[1] + rec.outer_radius_mm + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (orringgrooveVoidContainsMm(rec, cx, cy)) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "kerfbend") {
      // Kerf bend array (v428kerfbend): exactly the
      // validated slot capsule volumes from the
      // measured record — never the moves. Blind
      // capsules to the measured floor; lands/walls/skin outside those capsules
      // stay intended, so a pass that wanders reads
      // gouge/oopsie. No record = no void: the flown
      // array then reads as unexpected removal.
      const rec = l.kerfbend;
      if (rec) {
        const ext = rec.tool_dia_mm / 2 + 4;
        const halfL = rec.slot_length_mm / 2;
        const halfW = rec.slot_width_mm / 2;
        const minX = Math.min(...rec.centres_mm.map(([x]) => x)) -
          (rec.orientation === "x" ? halfL : halfW) - ext;
        const maxX = Math.max(...rec.centres_mm.map(([x]) => x)) +
          (rec.orientation === "x" ? halfL : halfW) + ext;
        const minY = Math.min(...rec.centres_mm.map(([, y]) => y)) -
          (rec.orientation === "x" ? halfW : halfL) - ext;
        const maxY = Math.max(...rec.centres_mm.map(([, y]) => y)) +
          (rec.orientation === "x" ? halfW : halfL) + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (kerfbendVoidContainsMm(rec, cx, cy)) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "penciltrace") {
      // Pencil trace valley (v428penciltrace): exactly
      // the validated valley volume from the measured
      // record — never the moves. At across offset a
      // the void surface rises h(a) = depth -
      // surfaceDepth(a) above the contact-line floor
      // (walls/fillet); material below that surface
      // stays intended, so a pass cutting a wall reads
      // gouge/oopsie. Top / flipped-frame bottom: void
      // [z_bottom + h(a), z_top] (loMap = valley
      // surface). Bottom transformed back to side-A
      // (z_bottom = opening, z_top = valley ceiling):
      // void [z_bottom, z_top - h(a)] (hiMap).
      // Expected-extra cap: raster scallop leftover
      // between finishing passes, and the stopped
      // end-wall strip within one ball radius of each
      // end (the flat end wall corner the ball cannot
      // form) — decomposed, not a failure. No record =
      // no void: the flown valley then reads as
      // unexpected removal.
      const rec = l.penciltrace;
      if (rec) {
        const bottomVoid = rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const ext = rec.ball_dia_mm / 2 + 4;
        const { ux, uy, vx, vy, length } = penciltraceFrame(rec);
        const halfOpen = rec.opening_width_mm / 2;
        const corners = [
          [rec.start_mm[0] - vx * halfOpen, rec.start_mm[1] - vy * halfOpen],
          [rec.end_mm[0] - vx * halfOpen, rec.end_mm[1] - vy * halfOpen],
          [rec.end_mm[0] + vx * halfOpen, rec.end_mm[1] + vy * halfOpen],
          [rec.start_mm[0] + vx * halfOpen, rec.start_mm[1] + vy * halfOpen],
        ];
        const minX = Math.min(...corners.map(([x]) => x!)) - ext;
        const maxX = Math.max(...corners.map(([x]) => x!)) + ext;
        const minY = Math.min(...corners.map(([, y]) => y!)) - ext;
        const maxY = Math.max(...corners.map(([, y]) => y!)) + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const m = new Uint8Array(nx * ny);
        const loMap = bottomVoid
          ? undefined
          : new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_top_mm);
        const hiMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_bottom_mm)
          : undefined;
        const expectedExtraAt =
          new Float32Array(bboxW * (vj1 - vj0 + 1));
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (!penciltraceVoidContainsMm(rec, cx, cy)) continue;
            m[j * nx + i] = 1;
            const dx = cx - rec.start_mm[0];
            const dy = cy - rec.start_mm[1];
            const along = dx * ux + dy * uy;
            const across = dx * vx + dy * vy;
            const h = rec.depth_mm -
              penciltraceSurfaceDepthMm(rec, across);
            const idx = (j - vj0) * bboxW + (i - vi0);
            if (bottomVoid) {
              hiMap![idx] = l.z_top_mm - h;
            } else {
              loMap![idx] = l.z_bottom_mm + h;
            }
            const endDist = Math.min(along, length - along);
            // Scallop cap: fillet contact-line leftover
            // vs the larger flat-wall scallop between
            // finishing passes.
            const rb = rec.ball_dia_mm / 2;
            const wallScallop = rb - Math.sqrt(Math.max(0,
              rb * rb - (rec.actual_stepover_mm / 2) ** 2));
            expectedExtraAt[idx] = endDist < rb
              ? rec.depth_mm
              : Math.max(rec.raster_leftover_mm, wallScallop);
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          ...(loMap ? { loMap } : {}),
          ...(hiMap ? { hiMap } : {}),
          expectedExtraAt,
          expectedExtraLabel:
            "pencil valley raster scallop / end-wall residual",
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "waterline") {
      // Waterline crater (v428waterline): exactly the
      // validated crater volume from the measured
      // record — never the moves. At radius r the void
      // surface rises h(r) = depth - surfaceDepth(r)
      // above the floor (floor disc + steep wall);
      // material below that surface stays intended, so
      // a contour cutting the wall reads gouge/oopsie.
      // Top / flipped-frame bottom: void
      // [z_bottom + h(r), z_top] (loMap = crater
      // surface). Bottom transformed back to side-A
      // (z_bottom = opening, z_top = crater ceiling):
      // void [z_bottom, z_top - h(r)] (hiMap).
      // Expected-extra cap: waterline scallop between
      // contour levels on the wall, and the ball
      // clearing scallop on the floor disc —
      // decomposed, not a failure. No record = no void:
      // the flown crater then reads as unexpected
      // removal.
      const rec = l.waterline;
      if (rec) {
        const bottomVoid = rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const ext = rec.ball_dia_mm / 2 + 4;
        const minX = rec.centre_mm[0] - rec.opening_radius_mm - ext;
        const maxX = rec.centre_mm[0] + rec.opening_radius_mm + ext;
        const minY = rec.centre_mm[1] - rec.opening_radius_mm - ext;
        const maxY = rec.centre_mm[1] + rec.opening_radius_mm + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const m = new Uint8Array(nx * ny);
        const loMap = bottomVoid
          ? undefined
          : new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_top_mm);
        const hiMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_bottom_mm)
          : undefined;
        const expectedExtraAt =
          new Float32Array(bboxW * (vj1 - vj0 + 1));
        const rb = rec.ball_dia_mm / 2;
        const floorScallop = rb - Math.sqrt(Math.max(0,
          rb * rb - (rec.ball_dia_mm / 4) ** 2));
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (!waterlineVoidContainsMm(rec, cx, cy)) continue;
            m[j * nx + i] = 1;
            const radius = Math.hypot(
              cx - rec.centre_mm[0], cy - rec.centre_mm[1]);
            const h = rec.depth_mm -
              waterlineSurfaceDepthMm(rec, radius);
            const idx = (j - vj0) * bboxW + (i - vi0);
            if (bottomVoid) {
              hiMap![idx] = l.z_top_mm - h;
            } else {
              loMap![idx] = l.z_bottom_mm + h;
            }
            // Wall scallop protrudes normal to the
            // steep wall; as a vertical height cap it
            // reads scallop*tan(phi). The sharp
            // floor/wall corner within one ball radius
            // of the floor radius is the corner residual
            // a ball-nose cannot form (last contour
            // tangent to wall and floor together) —
            // decomposed, not a failure.
            expectedExtraAt[idx] =
              Math.abs(radius - rec.floor_radius_mm) <= rb
                ? rb
                : radius <= rec.floor_radius_mm
                  ? floorScallop
                  : rec.waterline_scallop_mm *
                    Math.tan(rec.wall_angle_deg * Math.PI / 180);
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          ...(loMap ? { loMap } : {}),
          ...(hiMap ? { hiMap } : {}),
          expectedExtraAt,
          expectedExtraLabel:
            "waterline contour scallop / floor-wall corner residual",
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "flowline") {
      // Flowline trough (v428flowline): exactly the
      // validated trough volume from the measured
      // record — never the moves. At across offset a
      // the void surface rises h(a) = depth -
      // surfaceDepth(a) above the trough bottom line;
      // material below that surface stays intended, so
      // a pass cutting the surface/land reads
      // gouge/oopsie. Top / flipped-frame bottom: void
      // [z_bottom + h(a), z_top] (loMap = trough
      // surface). Bottom transformed back to side-A
      // (z_bottom = opening, z_top = trough ceiling):
      // void [z_bottom, z_top - h(a)] (hiMap).
      // Expected-extra cap: flowline scallop between
      // flow passes (verticalized by the surface slope
      // at that offset), and the stopped end-wall strip
      // within one ball radius of each end (the flat
      // end wall corner the ball cannot form) —
      // decomposed, not a failure. No record = no void:
      // the flown trough then reads as unexpected
      // removal.
      const rec = l.flowline;
      if (rec) {
        const bottomVoid = rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const ext = rec.ball_dia_mm / 2 + 4;
        const { ux, uy, vx, vy, length } = flowlineFrame(rec);
        const halfSpan = rec.boundary_span_mm / 2;
        const corners = [
          [rec.start_mm[0] - vx * halfSpan, rec.start_mm[1] - vy * halfSpan],
          [rec.end_mm[0] - vx * halfSpan, rec.end_mm[1] - vy * halfSpan],
          [rec.end_mm[0] + vx * halfSpan, rec.end_mm[1] + vy * halfSpan],
          [rec.start_mm[0] + vx * halfSpan, rec.start_mm[1] + vy * halfSpan],
        ];
        const minX = Math.min(...corners.map(([x]) => x!)) - ext;
        const maxX = Math.max(...corners.map(([x]) => x!)) + ext;
        const minY = Math.min(...corners.map(([, y]) => y!)) - ext;
        const maxY = Math.max(...corners.map(([, y]) => y!)) + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const m = new Uint8Array(nx * ny);
        const loMap = bottomVoid
          ? undefined
          : new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_top_mm);
        const hiMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_bottom_mm)
          : undefined;
        const expectedExtraAt =
          new Float32Array(bboxW * (vj1 - vj0 + 1));
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (!flowlineVoidContainsMm(rec, cx, cy)) continue;
            m[j * nx + i] = 1;
            const dx = cx - rec.start_mm[0];
            const dy = cy - rec.start_mm[1];
            const along = dx * ux + dy * uy;
            const across = dx * vx + dy * vy;
            const h = rec.depth_mm -
              flowlineSurfaceDepthMm(rec, across);
            const idx = (j - vj0) * bboxW + (i - vi0);
            if (bottomVoid) {
              hiMap![idx] = l.z_top_mm - h;
            } else {
              loMap![idx] = l.z_bottom_mm + h;
            }
            const endDist = Math.min(along, length - along);
            const rb = rec.ball_dia_mm / 2;
            // Scallop cusp protrudes normal to the
            // surface; as a vertical height cap at this
            // offset it reads scallop/cos(slope).
            const cosSlope = Math.sqrt(Math.max(0.05,
              1 - (across / rec.radius_mm) ** 2));
            expectedExtraAt[idx] = endDist < rb
              ? rec.depth_mm
              : rec.flowline_scallop_mm / cosSlope;
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          ...(loMap ? { loMap } : {}),
          ...(hiMap ? { hiMap } : {}),
          expectedExtraAt,
          expectedExtraLabel:
            "flowline scallop / end-wall residual",
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "commonline") {
      // Common-line shared edge (v428commonline):
      // exactly the validated kerf capsule from the
      // measured record — never the moves. Tab bridge
      // material is declared via the tab zones below;
      // both part surfaces outside the capsule stay
      // intended, so a pass that wanders into either
      // part reads gouge/oopsie. No record = no void:
      // the flown segment then reads as unexpected
      // removal.
      const rec = l.commonline;
      if (rec) {
        const ext = rec.tool_dia_mm / 2 + 4;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - ext;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + ext;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - ext;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const m = new Uint8Array(nx * ny);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            if (commonlineVoidContainsMm(rec, cx, cy)) {
              m[j * nx + i] = 1;
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "pocketscrew") {
      // Pocket-screw slot (v428pocketscrew): exactly
      // the validated stepped slot volume from the
      // measured record — never the moves. Head
      // rectangle void down to the seat floor plus
      // pilot rectangle void down to the pilot floor
      // (square at the seat step and exit edge, head
      // corners rounded at the recorded tool radius);
      // seat/floor/wall material outside those
      // rectangles stays intended, so a pass that cuts
      // a wall or the seat reads gouge/oopsie. No
      // record = no void: the flown slot then reads as
      // unexpected removal.
      const rec = l.pocketscrew;
      if (rec) {
        const halfW = rec.head_width_mm / 2;
        const ext = rec.tool_dia_mm / 2 + 4 + rec.head_length_mm / 2;
        const xs = [rec.entry_mm[0], rec.seat_mm[0], rec.exit_mm[0]];
        const ys = [rec.entry_mm[1], rec.seat_mm[1], rec.exit_mm[1]];
        const minX = Math.min(...xs) - halfW - ext;
        const maxX = Math.max(...xs) + halfW + ext;
        const minY = Math.min(...ys) - halfW - ext;
        const maxY = Math.max(...ys) + halfW + ext;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const skippedFlag = plannerSkippedLayers.has(l.layer) ||
          l.loops.some((_, li) => skipped.has(li));
        // Head void band: opening face at z_top in the
        // flown frame; transformed back to the side-A
        // frame a bottom slot's opening face is z_bottom.
        const headLo = rec.edge === "bottom" &&
            l.transformed_from_side_b
          ? l.z_bottom_mm
          : l.z_top_mm - rec.head_depth_mm;
        const headHi = rec.edge === "bottom" &&
            l.transformed_from_side_b
          ? l.z_bottom_mm + rec.head_depth_mm
          : l.z_top_mm;
        for (const [contains, loMm, hiMm] of [
          [pocketScrewHeadVoidContainsMm, headLo, headHi],
          [pocketScrewPilotVoidContainsMm, l.z_bottom_mm, l.z_top_mm],
        ] as const) {
          const m = new Uint8Array(nx * ny);
          for (let j = vj0; j <= vj1; j++) {
            const cy = y0 + (j + 0.5) * pitchMm;
            for (let i = vi0; i <= vi1; i++) {
              const cx = x0 + (i + 0.5) * pitchMm;
              if (contains(rec, cx, cy)) {
                m[j * nx + i] = 1;
              }
            }
          }
          voids.push({
            mask: cropMask(m, nx, bbox),
            bbox,
            loMm,
            hiMm,
            layer: l.layer,
            part: p,
            skipped: skippedFlag,
          });
          markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
        }
      }
    } else if (l.operation === "ogee") {
      // Ogee edge (v428ogeeedge, miter corner
      // v428ogeemitercorner): exactly the validated
      // S-curve volume from the measured record — at a
      // miter corner the two adjacent bands union to
      // exactly the modeled corner square (void above
      // the minimum of the two profiles) — never
      // the moves. At inward offset o from the wall
      // outline the void surface rises h(o) (the measured
      // curve height above the wall point); the S surface
      // below it stays intended, so a contour pass that
      // cuts the curve reads gouge/oopsie. Top /
      // flipped-frame bottom: void [z_bottom + h(o),
      // z_top] (loMap = S surface). Bottom transformed
      // back to the side-A frame (z_bottom = bottom face,
      // z_top = wall point): void [z_bottom, z_top - h(o)]
      // (hiMap = S ceiling). No record = no void: the
      // flown edge then reads as unexpected removal.
      const rec = l.ogee;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const m = new Uint8Array(nx * ny);
        const loMap = bottomVoid
          ? undefined
          : new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_top_mm);
        const hiMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_bottom_mm)
          : undefined;
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const proj = ogeeBandProjectionMm(rec, cx, cy);
            if (proj.along >= 0 && proj.along <= rec.span_length_mm &&
                proj.offset >= 0 && proj.offset <= rec.width_mm) {
              m[j * nx + i] = 1;
              const h = ogeeHeightAtOffsetMm(rec, proj.offset);
              if (bottomVoid) {
                hiMap![(j - vj0) * bboxW + (i - vi0)] = l.z_top_mm - h;
              } else {
                loMap![(j - vj0) * bboxW + (i - vi0)] =
                  l.z_bottom_mm + h;
              }
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          ...(loMap ? { loMap } : {}),
          ...(hiMap ? { hiMap } : {}),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "cove") {
      // Cove edge (v428coveedge, miter corner
      // v428covemitercorner): exactly the validated
      // concave curve volume from the measured record — at a
      // miter corner the two adjacent bands union to
      // exactly the modeled corner square (void above
      // the minimum of the two profiles) — never
      // the moves. At inward offset o from the wall
      // outline the void surface rises h(o) (the measured
      // curve height above the wall point); the concave surface
      // below it stays intended, so a contour pass that
      // cuts the curve reads gouge/oopsie. Top /
      // flipped-frame bottom: void [z_bottom + h(o),
      // z_top] (loMap = concave surface). Bottom transformed
      // back to the side-A frame (z_bottom = bottom face,
      // z_top = wall point): void [z_bottom, z_top - h(o)]
      // (hiMap = concave ceiling). No record = no void: the
      // flown edge then reads as unexpected removal.
      const rec = l.cove;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const m = new Uint8Array(nx * ny);
        const loMap = bottomVoid
          ? undefined
          : new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_top_mm);
        const hiMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_bottom_mm)
          : undefined;
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const proj = coveBandProjectionMm(rec, cx, cy);
            if (proj.along >= 0 && proj.along <= rec.span_length_mm &&
                proj.offset >= 0 && proj.offset <= rec.width_mm) {
              m[j * nx + i] = 1;
              const h = coveHeightAtOffsetMm(rec, proj.offset);
              if (bottomVoid) {
                hiMap![(j - vj0) * bboxW + (i - vi0)] = l.z_top_mm - h;
              } else {
                loMap![(j - vj0) * bboxW + (i - vi0)] =
                  l.z_bottom_mm + h;
              }
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          ...(loMap ? { loMap } : {}),
          ...(hiMap ? { hiMap } : {}),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "thumbnail") {
      // Thumbnail edge (v428thumbnailedge, miter
      // corner v428thumbnailmitercorner): exactly the
      // validated thumbnail void volume from the
      // measured record — at a miter corner the two
      // adjacent bands union to exactly the modeled
      // corner square (void above the min profile
      // surface) — never the moves. At inward
      // offset o from the wall outline the void surface
      // rises h(o) (the measured fillet/shoulder/crown
      // profile height above the wall point); the
      // profile surface below it stays intended, so a
      // contour pass that cuts the crown reads
      // gouge/oopsie. Top / flipped-frame bottom: void
      // [z_bottom + h(o), z_top] (loMap = profile
      // surface). Bottom transformed back to the
      // side-A frame (z_bottom = bottom face, z_top =
      // wall point): void [z_bottom, z_top - h(o)]
      // (hiMap = profile ceiling). No record = no
      // void: the flown edge then reads as unexpected
      // removal.
      const rec = l.thumbnail;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const m = new Uint8Array(nx * ny);
        const loMap = bottomVoid
          ? undefined
          : new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_top_mm);
        const hiMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(l.z_bottom_mm)
          : undefined;
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const proj = thumbnailBandProjectionMm(rec, cx, cy);
            if (proj.along >= 0 && proj.along <= rec.span_length_mm &&
                proj.offset >= 0 && proj.offset <= rec.width_mm) {
              m[j * nx + i] = 1;
              const h = thumbnailHeightAtOffsetMm(rec, proj.offset);
              if (bottomVoid) {
                hiMap![(j - vj0) * bboxW + (i - vi0)] = l.z_top_mm - h;
              } else {
                loMap![(j - vj0) * bboxW + (i - vi0)] =
                  l.z_bottom_mm + h;
              }
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          ...(loMap ? { loMap } : {}),
          ...(hiMap ? { hiMap } : {}),
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "astragal") {
      // Astragal edge (v428astragaledge, miter
      // corner v428astragalmitercorner): exactly the
      // validated astragal void volume from the
      // measured record — at a miter corner the two
      // adjacent bands union to exactly the modeled
      // corner square (upper void above the minimum
      // upper surface, bottom-quirk recess below the
      // maximum lower surface) — never the moves. At inward
      // offset o from the wall outline there are TWO
      // voids: above the half-round/top-quirk surface
      // upper(o) and the bottom-quirk recess below
      // lower(o); the half-round material between them
      // stays intended, so a contour pass that cuts
      // the half-round reads gouge/oopsie. Top /
      // flipped-frame bottom (z_bottom = ledge, z_top =
      // face): upper void [z_bottom + upper(o), z_top]
      // (loMap), recess void [z_bottom, z_bottom +
      // lower(o)] (hiMap). Bottom transformed back to
      // the side-A frame (z_bottom = bottom face,
      // z_top = ledge): face void [z_bottom, z_top -
      // upper(o)] (hiMap), recess void [z_top -
      // lower(o), z_top] (loMap). No record = no void:
      // the flown edge then reads as unexpected
      // removal.
      const rec = l.astragal;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const mUpper = new Uint8Array(nx * ny);
        const mRecess = new Uint8Array(nx * ny);
        const upperMap = new Float32Array(
          bboxW * (vj1 - vj0 + 1)).fill(
            bottomVoid ? l.z_bottom_mm : l.z_top_mm);
        const recessMap = new Float32Array(
          bboxW * (vj1 - vj0 + 1)).fill(
            bottomVoid ? l.z_top_mm : l.z_bottom_mm);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const proj = astragalBandProjectionMm(rec, cx, cy);
            if (proj.along >= 0 && proj.along <= rec.span_length_mm &&
                proj.offset >= 0 && proj.offset <= rec.width_mm) {
              mUpper[j * nx + i] = 1;
              const upper = astragalUpperHeightAtOffsetMm(rec, proj.offset);
              upperMap[(j - vj0) * bboxW + (i - vi0)] = bottomVoid
                ? l.z_top_mm - upper
                : l.z_bottom_mm + upper;
              const lower = astragalLowerHeightAtOffsetMm(rec, proj.offset);
              if (lower > 0) {
                mRecess[j * nx + i] = 1;
                recessMap[(j - vj0) * bboxW + (i - vi0)] = bottomVoid
                  ? l.z_top_mm - lower
                  : l.z_bottom_mm + lower;
              }
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const skippedFlag = plannerSkippedLayers.has(l.layer) ||
          l.loops.some((_, li) => skipped.has(li));
        voids.push({
          mask: cropMask(mUpper, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: skippedFlag,
          ...(bottomVoid ? { hiMap: upperMap } : { loMap: upperMap }),
        });
        voids.push({
          mask: cropMask(mRecess, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: skippedFlag,
          ...(bottomVoid ? { loMap: recessMap } : { hiMap: recessMap }),
        });
        markMaskEdges(mUpper, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "ovolo") {
      // Ovolo edge (v428ovoloedge, miter corner
      // v428ovolomitercorner): exactly the
      // validated ovolo void volume from the
      // measured record — at a miter corner the two
      // adjacent bands union to exactly the modeled
      // corner square (upper void above the minimum
      // upper surface, monotonic profile, no lower
      // recess) — never the moves. At inward
      // offset o from the wall outline there is ONE
      // void: above the bottom-fillet/crown/top-fillet
      // surface upper(o) (the monotonic profile has no
      // lower recess; lower(o) is identically 0 and
      // the recess mask stays empty); the crown
      // material below stays intended, so a contour
      // pass that cuts the crown reads gouge/oopsie.
      // Top /
      // flipped-frame bottom (z_bottom = ledge, z_top =
      // face): upper void [z_bottom + upper(o), z_top]
      // (loMap), recess void [z_bottom, z_bottom +
      // lower(o)] (hiMap). Bottom transformed back to
      // the side-A frame (z_bottom = bottom face,
      // z_top = ledge): face void [z_bottom, z_top -
      // upper(o)] (hiMap), recess void [z_top -
      // lower(o), z_top] (loMap). No record = no void:
      // the flown edge then reads as unexpected
      // removal.
      const rec = l.ovolo;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const mUpper = new Uint8Array(nx * ny);
        const mRecess = new Uint8Array(nx * ny);
        const upperMap = new Float32Array(
          bboxW * (vj1 - vj0 + 1)).fill(
            bottomVoid ? l.z_bottom_mm : l.z_top_mm);
        const recessMap = new Float32Array(
          bboxW * (vj1 - vj0 + 1)).fill(
            bottomVoid ? l.z_top_mm : l.z_bottom_mm);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const proj = ovoloBandProjectionMm(rec, cx, cy);
            if (proj.along >= 0 && proj.along <= rec.span_length_mm &&
                proj.offset >= 0 && proj.offset <= rec.width_mm) {
              mUpper[j * nx + i] = 1;
              const upper = ovoloUpperHeightAtOffsetMm(rec, proj.offset);
              upperMap[(j - vj0) * bboxW + (i - vi0)] = bottomVoid
                ? l.z_top_mm - upper
                : l.z_bottom_mm + upper;
              const lower = ovoloLowerHeightAtOffsetMm(rec, proj.offset);
              if (lower > 0) {
                mRecess[j * nx + i] = 1;
                recessMap[(j - vj0) * bboxW + (i - vi0)] = bottomVoid
                  ? l.z_top_mm - lower
                  : l.z_bottom_mm + lower;
              }
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const skippedFlag = plannerSkippedLayers.has(l.layer) ||
          l.loops.some((_, li) => skipped.has(li));
        voids.push({
          mask: cropMask(mUpper, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: skippedFlag,
          ...(bottomVoid ? { hiMap: upperMap } : { loMap: upperMap }),
        });
        voids.push({
          mask: cropMask(mRecess, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: skippedFlag,
          ...(bottomVoid ? { loMap: recessMap } : { hiMap: recessMap }),
        });
        markMaskEdges(mUpper, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "scotia") {
      // Scotia edge (v428scotiaedge, miter corner
      // v428scotiamitercorner): exactly the
      // validated scotia void volume from the
      // measured record — at a miter corner the two
      // adjacent bands union to exactly the modeled
      // corner square (upper void above the minimum
      // upper surface, monotonic profile, no lower
      // recess) — never the moves. At inward
      // offset o from the wall outline there is ONE
      // void: above the bottom-fillet/scoop/top-fillet
      // surface upper(o) (the monotonic profile has no
      // lower recess; lower(o) is identically 0 and
      // the recess mask stays empty); the scoop
      // material below stays intended, so a contour
      // pass that cuts the scoop reads gouge/oopsie.
      // Top /
      // flipped-frame bottom (z_bottom = ledge, z_top =
      // face): upper void [z_bottom + upper(o), z_top]
      // (loMap), recess void [z_bottom, z_bottom +
      // lower(o)] (hiMap). Bottom transformed back to
      // the side-A frame (z_bottom = bottom face,
      // z_top = ledge): face void [z_bottom, z_top -
      // upper(o)] (hiMap), recess void [z_top -
      // lower(o), z_top] (loMap). No record = no void:
      // the flown edge then reads as unexpected
      // removal.
      const rec = l.scotia;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const mUpper = new Uint8Array(nx * ny);
        const mRecess = new Uint8Array(nx * ny);
        const upperMap = new Float32Array(
          bboxW * (vj1 - vj0 + 1)).fill(
            bottomVoid ? l.z_bottom_mm : l.z_top_mm);
        const recessMap = new Float32Array(
          bboxW * (vj1 - vj0 + 1)).fill(
            bottomVoid ? l.z_top_mm : l.z_bottom_mm);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const proj = scotiaBandProjectionMm(rec, cx, cy);
            if (proj.along >= 0 && proj.along <= rec.span_length_mm &&
                proj.offset >= 0 && proj.offset <= rec.width_mm) {
              mUpper[j * nx + i] = 1;
              const upper = scotiaUpperHeightAtOffsetMm(rec, proj.offset);
              upperMap[(j - vj0) * bboxW + (i - vi0)] = bottomVoid
                ? l.z_top_mm - upper
                : l.z_bottom_mm + upper;
              const lower = scotiaLowerHeightAtOffsetMm(rec, proj.offset);
              if (lower > 0) {
                mRecess[j * nx + i] = 1;
                recessMap[(j - vj0) * bboxW + (i - vi0)] = bottomVoid
                  ? l.z_top_mm - lower
                  : l.z_bottom_mm + lower;
              }
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const skippedFlag = plannerSkippedLayers.has(l.layer) ||
          l.loops.some((_, li) => skipped.has(li));
        voids.push({
          mask: cropMask(mUpper, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: skippedFlag,
          ...(bottomVoid ? { hiMap: upperMap } : { loMap: upperMap }),
        });
        voids.push({
          mask: cropMask(mRecess, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: skippedFlag,
          ...(bottomVoid ? { loMap: recessMap } : { hiMap: recessMap }),
        });
        markMaskEdges(mUpper, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "cavetto") {
      // Cavetto edge (v428cavettoedge, miter corner
      // v428cavettomitercorner): exactly the
      // validated cavetto void volume from the
      // measured record — at a miter corner the two
      // adjacent bands union to exactly the modeled
      // corner square (upper void above the minimum
      // upper surface, monotonic profile, no lower
      // recess) — never the moves. At inward
      // offset o from the wall outline there is ONE
      // void: above the bottom-fillet/arc/top-ledge/band
      // surface upper(o) (the monotonic profile has no
      // lower recess; lower(o) is identically 0 and
      // the recess mask stays empty); the arc
      // material below stays intended, so a contour
      // pass that cuts the arc reads gouge/oopsie.
      // Top /
      // flipped-frame bottom (z_bottom = ledge, z_top =
      // face): upper void [z_bottom + upper(o), z_top]
      // (loMap), recess void [z_bottom, z_bottom +
      // lower(o)] (hiMap). Bottom transformed back to
      // the side-A frame (z_bottom = bottom face,
      // z_top = ledge): face void [z_bottom, z_top -
      // upper(o)] (hiMap), recess void [z_top -
      // lower(o), z_top] (loMap). No record = no void:
      // the flown edge then reads as unexpected
      // removal.
      const rec = l.cavetto;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const mUpper = new Uint8Array(nx * ny);
        const mRecess = new Uint8Array(nx * ny);
        const upperMap = new Float32Array(
          bboxW * (vj1 - vj0 + 1)).fill(
            bottomVoid ? l.z_bottom_mm : l.z_top_mm);
        const recessMap = new Float32Array(
          bboxW * (vj1 - vj0 + 1)).fill(
            bottomVoid ? l.z_top_mm : l.z_bottom_mm);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const proj = cavettoBandProjectionMm(rec, cx, cy);
            if (proj.along >= 0 && proj.along <= rec.span_length_mm &&
                proj.offset >= 0 && proj.offset <= rec.width_mm) {
              mUpper[j * nx + i] = 1;
              const upper = cavettoUpperHeightAtOffsetMm(rec, proj.offset);
              upperMap[(j - vj0) * bboxW + (i - vi0)] = bottomVoid
                ? l.z_top_mm - upper
                : l.z_bottom_mm + upper;
              const lower = cavettoLowerHeightAtOffsetMm(rec, proj.offset);
              if (lower > 0) {
                mRecess[j * nx + i] = 1;
                recessMap[(j - vj0) * bboxW + (i - vi0)] = bottomVoid
                  ? l.z_top_mm - lower
                  : l.z_bottom_mm + lower;
              }
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const skippedFlag = plannerSkippedLayers.has(l.layer) ||
          l.loops.some((_, li) => skipped.has(li));
        voids.push({
          mask: cropMask(mUpper, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: skippedFlag,
          ...(bottomVoid ? { hiMap: upperMap } : { loMap: upperMap }),
        });
        voids.push({
          mask: cropMask(mRecess, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: skippedFlag,
          ...(bottomVoid ? { loMap: recessMap } : { hiMap: recessMap }),
        });
        markMaskEdges(mUpper, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "tonguegroove") {
      // Tongue-and-groove edge (v428tonguegrooveedge,
      // corner joint v428tonguegroovecorner): exactly
      // the validated joint void volume from
      // the measured record — never the moves. Inside
      // the band: tongue = two cheek voids, groove =
      // one channel void (tonguegrooveVoidIntervals);
      // at a corner the two adjacent bands union to
      // exactly the modeled corner square;
      // tongue band / groove lips stay intended, so a
      // contour pass cutting them reads gouge/oopsie.
      // Top / flipped-frame bottom (z_bottom = tip
      // plane, z_top = face): interval [a,b] declares
      // [z_bottom+a, z_bottom+b]. Bottom transformed
      // back to side-A frame (z_bottom = bottom face,
      // z_top = tip plane): [z_top-b, z_top-a]. No
      // record = no void: the flown edge then reads
      // as unexpected removal.
      const rec = l.tonguegroove;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const intervals = tonguegrooveVoidIntervalsAtOffsetMm(rec, 0);
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const skippedFlag = plannerSkippedLayers.has(l.layer) ||
          l.loops.some((_, li) => skipped.has(li));
        for (const [a, b] of intervals) {
          const mask = new Uint8Array(nx * ny);
          const loMap = new Float32Array(bboxW * (vj1 - vj0 + 1));
          const hiMap = new Float32Array(bboxW * (vj1 - vj0 + 1));
          const lo = bottomVoid ? l.z_top_mm - b : l.z_bottom_mm + a;
          const hi = bottomVoid ? l.z_top_mm - a : l.z_bottom_mm + b;
          for (let j = vj0; j <= vj1; j++) {
            const cy = y0 + (j + 0.5) * pitchMm;
            for (let i = vi0; i <= vi1; i++) {
              const cx = x0 + (i + 0.5) * pitchMm;
              const proj = tonguegrooveBandProjectionMm(rec, cx, cy);
              if (proj.along >= 0 && proj.along <= rec.span_length_mm &&
                  proj.offset >= 0 && proj.offset <= rec.width_mm) {
                mask[j * nx + i] = 1;
                loMap[(j - vj0) * bboxW + (i - vi0)] = lo;
                hiMap[(j - vj0) * bboxW + (i - vi0)] = hi;
              }
            }
          }
          voids.push({
            mask: cropMask(mask, nx, bbox),
            bbox,
            loMm: l.z_bottom_mm,
            hiMm: l.z_top_mm,
            layer: l.layer,
            part: p,
            skipped: skippedFlag,
            loMap,
            hiMap,
          });
          markMaskEdges(mask, edgeAt, nx, vi0, vi1, vj0, vj1);
        }
      }
    } else if (l.operation === "fingerjoint") {
      // Finger/box edge (v428fingerjointedge,
      // corner joint v428fingerjointcorner): exactly
      // the validated joint void volume from
      // the measured record — never the moves. Inside
      // the band: pins = void bands between/around,
      // sockets = channel voids (fingerjointVoidIntervals);
      // at a corner the two adjacent bands union to
      // exactly the modeled corner square;
      // pins / socket lands stay intended, so a
      // contour pass cutting them reads gouge/oopsie.
      // Top / flipped-frame bottom (z_bottom = tip
      // plane, z_top = face): interval [a,b] declares
      // [z_bottom+a, z_bottom+b]. Bottom transformed
      // back to side-A frame (z_bottom = bottom face,
      // z_top = tip plane): [z_top-b, z_top-a]. No
      // record = no void: the flown edge then reads
      // as unexpected removal.
      const rec = l.fingerjoint;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const intervals = fingerjointVoidIntervalsAtOffsetMm(rec, 0);
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const skippedFlag = plannerSkippedLayers.has(l.layer) ||
          l.loops.some((_, li) => skipped.has(li));
        for (const [a, b] of intervals) {
          const mask = new Uint8Array(nx * ny);
          const loMap = new Float32Array(bboxW * (vj1 - vj0 + 1));
          const hiMap = new Float32Array(bboxW * (vj1 - vj0 + 1));
          const lo = bottomVoid ? l.z_top_mm - b : l.z_bottom_mm + a;
          const hi = bottomVoid ? l.z_top_mm - a : l.z_bottom_mm + b;
          for (let j = vj0; j <= vj1; j++) {
            const cy = y0 + (j + 0.5) * pitchMm;
            for (let i = vi0; i <= vi1; i++) {
              const cx = x0 + (i + 0.5) * pitchMm;
              const proj = fingerjointBandProjectionMm(rec, cx, cy);
              if (proj.along >= 0 && proj.along <= rec.span_length_mm &&
                  proj.offset >= 0 && proj.offset <= rec.width_mm) {
                mask[j * nx + i] = 1;
                loMap[(j - vj0) * bboxW + (i - vi0)] = lo;
                hiMap[(j - vj0) * bboxW + (i - vi0)] = hi;
              }
            }
          }
          voids.push({
            mask: cropMask(mask, nx, bbox),
            bbox,
            loMm: l.z_bottom_mm,
            hiMm: l.z_top_mm,
            layer: l.layer,
            part: p,
            skipped: skippedFlag,
            loMap,
            hiMap,
          });
          markMaskEdges(mask, edgeAt, nx, vi0, vi1, vj0, vj1);
        }
      }
    } else if (l.operation === "halflap") {
      // Half-lap edge (v428halflapedge, corner
      // joint v428halflapcorner): exactly the
      // validated joint void volume from
      // at a corner the two adjacent waste bands
      // union to exactly the modeled corner square
      // (mixed lower+upper: void through);
      // the measured record — never the moves. Inside
      // the band: the lap-depth waste band
      // (halflapVoidIntervals); lap material below
      // it and the board past the shoulder stay
      // intended, so a
      // contour pass cutting them reads gouge/oopsie.
      // Top / flipped-frame bottom (z_bottom = tip
      // plane, z_top = face): interval [a,b] declares
      // [z_bottom+a, z_bottom+b]. Bottom transformed
      // back to side-A frame (z_bottom = bottom face,
      // z_top = tip plane): [z_top-b, z_top-a]. No
      // record = no void: the flown edge then reads
      // as unexpected removal.
      const rec = l.halflap;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const intervals = halflapVoidIntervalsAtOffsetMm(rec, 0);
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const skippedFlag = plannerSkippedLayers.has(l.layer) ||
          l.loops.some((_, li) => skipped.has(li));
        for (const [a, b] of intervals) {
          const mask = new Uint8Array(nx * ny);
          const loMap = new Float32Array(bboxW * (vj1 - vj0 + 1));
          const hiMap = new Float32Array(bboxW * (vj1 - vj0 + 1));
          const lo = bottomVoid ? l.z_top_mm - b : l.z_bottom_mm + a;
          const hi = bottomVoid ? l.z_top_mm - a : l.z_bottom_mm + b;
          for (let j = vj0; j <= vj1; j++) {
            const cy = y0 + (j + 0.5) * pitchMm;
            for (let i = vi0; i <= vi1; i++) {
              const cx = x0 + (i + 0.5) * pitchMm;
              const proj = halflapBandProjectionMm(rec, cx, cy);
              if (proj.along >= 0 && proj.along <= rec.span_length_mm &&
                  proj.offset >= 0 && proj.offset <= rec.width_mm) {
                mask[j * nx + i] = 1;
                loMap[(j - vj0) * bboxW + (i - vi0)] = lo;
                hiMap[(j - vj0) * bboxW + (i - vi0)] = hi;
              }
            }
          }
          voids.push({
            mask: cropMask(mask, nx, bbox),
            bbox,
            loMm: l.z_bottom_mm,
            hiMm: l.z_top_mm,
            layer: l.layer,
            part: p,
            skipped: skippedFlag,
            loMap,
            hiMap,
          });
          markMaskEdges(mask, edgeAt, nx, vi0, vi1, vj0, vj1);
        }
      }
    } else if (l.operation === "rabbet") {
      // Rabbet edge (v428rabbetedge, corner
      // joint v428rabbetedge): exactly the
      // validated joint void volume from
      // at a corner the two adjacent waste bands
      // union to exactly the modeled corner square
      // (mixed top+bottom: void through);
      // the measured record — never the moves. Inside
      // the band: the depth waste band
      // (rabbetVoidIntervals); remaining material below
      // it and the board past the shoulder stay
      // intended, so a
      // contour pass cutting them reads gouge/oopsie.
      // Top / flipped-frame bottom (z_bottom = tip
      // plane, z_top = face): interval [a,b] declares
      // [z_bottom+a, z_bottom+b]. Bottom transformed
      // back to side-A frame (z_bottom = bottom face,
      // z_top = tip plane): [z_top-b, z_top-a]. No
      // record = no void: the flown edge then reads
      // as unexpected removal.
      const rec = l.rabbet;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const intervals = rabbetVoidIntervalsAtOffsetMm(rec, 0);
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const skippedFlag = plannerSkippedLayers.has(l.layer) ||
          l.loops.some((_, li) => skipped.has(li));
        for (const [a, b] of intervals) {
          const mask = new Uint8Array(nx * ny);
          const loMap = new Float32Array(bboxW * (vj1 - vj0 + 1));
          const hiMap = new Float32Array(bboxW * (vj1 - vj0 + 1));
          const lo = bottomVoid ? l.z_top_mm - b : l.z_bottom_mm + a;
          const hi = bottomVoid ? l.z_top_mm - a : l.z_bottom_mm + b;
          for (let j = vj0; j <= vj1; j++) {
            const cy = y0 + (j + 0.5) * pitchMm;
            for (let i = vi0; i <= vi1; i++) {
              const cx = x0 + (i + 0.5) * pitchMm;
              const proj = rabbetBandProjectionMm(rec, cx, cy);
              if (proj.along >= 0 && proj.along <= rec.span_length_mm &&
                  proj.offset >= 0 && proj.offset <= rec.width_mm) {
                mask[j * nx + i] = 1;
                loMap[(j - vj0) * bboxW + (i - vi0)] = lo;
                hiMap[(j - vj0) * bboxW + (i - vi0)] = hi;
              }
            }
          }
          voids.push({
            mask: cropMask(mask, nx, bbox),
            bbox,
            loMm: l.z_bottom_mm,
            hiMm: l.z_top_mm,
            layer: l.layer,
            part: p,
            skipped: skippedFlag,
            loMap,
            hiMap,
          });
          markMaskEdges(mask, edgeAt, nx, vi0, vi1, vj0, vj1);
        }
      }
    } else if (l.operation === "bridle") {
      // Bridle edge (v428bridleedge, corner
      // joint v428bridlecorner): exactly the
      // validated joint void volume from the
      // measured record — at a corner the two
      // adjacent segment voids union to exactly the
      // modeled corner square — never the moves. Inside
      // the band: the cheek/channel bands
      // (bridleVoidIntervals); tenon/lips between/around
      // it and the board past the shoulders stay
      // intended, so a
      // contour pass cutting them reads gouge/oopsie.
      // Top / flipped-frame bottom (z_bottom = tip
      // plane, z_top = face): interval [a,b] declares
      // [z_bottom+a, z_bottom+b]. Bottom transformed
      // back to side-A frame (z_bottom = bottom face,
      // z_top = tip plane): [z_top-b, z_top-a]. No
      // record = no void: the flown edge then reads
      // as unexpected removal.
      const rec = l.bridle;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const intervals = bridleVoidIntervalsAtOffsetMm(rec, 0);
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const skippedFlag = plannerSkippedLayers.has(l.layer) ||
          l.loops.some((_, li) => skipped.has(li));
        for (const [a, b] of intervals) {
          const mask = new Uint8Array(nx * ny);
          const loMap = new Float32Array(bboxW * (vj1 - vj0 + 1));
          const hiMap = new Float32Array(bboxW * (vj1 - vj0 + 1));
          const lo = bottomVoid ? l.z_top_mm - b : l.z_bottom_mm + a;
          const hi = bottomVoid ? l.z_top_mm - a : l.z_bottom_mm + b;
          for (let j = vj0; j <= vj1; j++) {
            const cy = y0 + (j + 0.5) * pitchMm;
            for (let i = vi0; i <= vi1; i++) {
              const cx = x0 + (i + 0.5) * pitchMm;
              const proj = bridleBandProjectionMm(rec, cx, cy);
              if (bridleInSegmentMm(rec, proj.along, proj.offset)) {
                mask[j * nx + i] = 1;
                loMap[(j - vj0) * bboxW + (i - vi0)] = lo;
                hiMap[(j - vj0) * bboxW + (i - vi0)] = hi;
              }
            }
          }
          voids.push({
            mask: cropMask(mask, nx, bbox),
            bbox,
            loMm: l.z_bottom_mm,
            hiMm: l.z_top_mm,
            layer: l.layer,
            part: p,
            skipped: skippedFlag,
            loMap,
            hiMap,
          });
          markMaskEdges(mask, edgeAt, nx, vi0, vi1, vj0, vj1);
        }
      }
    } else if (l.operation === "bead") {
      // Bead edge (v428beadedge, miter corner
      // v428beadmitercorner): exactly the validated
      // bead void volume from the measured record — at a
      // miter corner the two adjacent bands union to
      // exactly the modeled corner square (upper void
      // above the minimum upper surface, lower recess
      // below the maximum lower surface) — never
      // the moves. At inward offset o from the wall
      // outline there are TWO voids: above the bead/quirk
      // surface upper(o) and the recess below the bead
      // lower(o); the bead material between them stays
      // intended, so a contour pass that cuts the bead
      // reads gouge/oopsie. Top / flipped-frame bottom
      // (z_bottom = ledge, z_top = face): upper void
      // [z_bottom + upper(o), z_top] (loMap), recess void
      // [z_bottom, z_bottom + lower(o)] (hiMap). Bottom
      // transformed back to the side-A frame (z_bottom =
      // bottom face, z_top = ledge): face void
      // [z_bottom, z_top - upper(o)] (hiMap), recess void
      // [z_top - lower(o), z_top] (loMap). No record = no
      // void: the flown edge then reads as unexpected
      // removal.
      const rec = l.bead;
      if (rec) {
        const bottomVoid =
          rec.edge === "bottom" &&
          l.transformed_from_side_b === true;
        const minX = Math.min(rec.start_mm[0], rec.end_mm[0]) - rec.width_mm;
        const maxX = Math.max(rec.start_mm[0], rec.end_mm[0]) + rec.width_mm;
        const minY = Math.min(rec.start_mm[1], rec.end_mm[1]) - rec.width_mm;
        const maxY = Math.max(rec.start_mm[1], rec.end_mm[1]) + rec.width_mm;
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const mUpper = new Uint8Array(nx * ny);
        const mRecess = new Uint8Array(nx * ny);
        const upperMap = new Float32Array(
          bboxW * (vj1 - vj0 + 1)).fill(
            bottomVoid ? l.z_bottom_mm : l.z_top_mm);
        const recessMap = new Float32Array(
          bboxW * (vj1 - vj0 + 1)).fill(
            bottomVoid ? l.z_top_mm : l.z_bottom_mm);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const proj = beadBandProjectionMm(rec, cx, cy);
            if (proj.along >= 0 && proj.along <= rec.span_length_mm &&
                proj.offset >= 0 && proj.offset <= rec.width_mm) {
              mUpper[j * nx + i] = 1;
              const upper = beadUpperHeightAtOffsetMm(rec, proj.offset);
              upperMap[(j - vj0) * bboxW + (i - vi0)] = bottomVoid
                ? l.z_top_mm - upper
                : l.z_bottom_mm + upper;
              const lower = beadLowerHeightAtOffsetMm(rec, proj.offset);
              if (lower > 0) {
                mRecess[j * nx + i] = 1;
                recessMap[(j - vj0) * bboxW + (i - vi0)] = bottomVoid
                  ? l.z_top_mm - lower
                  : l.z_bottom_mm + lower;
              }
            }
          }
        }
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const skippedFlag = plannerSkippedLayers.has(l.layer) ||
          l.loops.some((_, li) => skipped.has(li));
        voids.push({
          mask: cropMask(mUpper, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: skippedFlag,
          ...(bottomVoid ? { hiMap: upperMap } : { loMap: upperMap }),
        });
        voids.push({
          mask: cropMask(mRecess, nx, bbox),
          bbox,
          loMm: l.z_bottom_mm,
          hiMm: l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: skippedFlag,
          ...(bottomVoid ? { loMap: recessMap } : { hiMap: recessMap }),
        });
        markMaskEdges(mUpper, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "roundover") {
      // Flown roundover (v428roundoverfly top,
      // v428bottomedgesideb bottom,
      // v428pocketholeroundover pocket-top/hole-edge):
      // void on the wall side of the edge contour to
      // groove reach R+2rb (inside the opening for an
      // internal edge, where it unions with the
      // pocket/drill void). Floor design
      // arc in-band (scallop residual reads extra), ball
      // envelope in waste/ledge band (corner-ledge
      // removal is intended, not oopsie). A bottom
      // roundover transformed back to the side-A frame
      // (z_top = R+rb) voids BELOW the design arc
      // ceiling [0, R-sqrt(R^2-s^2)] with the mirrored
      // ball envelope in the waste band (hiMap). No
      // record = no void, fails loudly.
      const rec = l.roundover;
      if (rec) {
        const skipped = skippedByLayer.get(l.layer) ?? new Set<number>();
        const loopPtsByLi = l.loops.map((loop) => loopPoints(loop));
        const isBit = rec.route === "radius-bit";
        const bandMm = roundoverGrooveReachMm(rec as never) ?? rec.radius_mm;
        const tipDepth = roundoverTipDepthMm(rec as never) ?? rec.radius_mm;
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const pts of loopPtsByLi) {
          for (const q of pts) {
            minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
            minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
          }
        }
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - bandMm - pitchMm, maxX + bandMm + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - bandMm - pitchMm, maxY + bandMm + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const bottomVoid =
          (rec.edge === "bottom" || rec.edge === "bottom_pocket_top" ||
            rec.edge === "bottom_hole") &&
          l.z_top_mm <= tipDepth + 0.01;
        const internalVoid =
          rec.edge === "pocket_top" || rec.edge === "hole" ||
          rec.edge === "bottom_pocket_top" || rec.edge === "bottom_hole" ||
          rec.edge === "pocket_floor";
        const floorVoid = rec.edge === "pocket_floor" || rec.edge === "island_base";
        const m = new Uint8Array(nx * ny);
        const loMap = new Float32Array(bboxW * (vj1 - vj0 + 1))
          .fill(bottomVoid ? 0 : l.z_top_mm);
        const hiMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(0)
          : undefined;
        const expectedExtraAt = new Float32Array(bboxW * (vj1 - vj0 + 1));
        const distIndex = l.loops.map((loop) =>
          loop.closed ? simLoopIndex(loop.segs, bandMm) : null);
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          const crossings = loopPtsByLi.map((pts) => polyRowCrossings(pts, cy));
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            let inside = false;
            for (let li = 0; li < l.loops.length; li++) {
              if (l.loops[li]!.closed && insideCrossings(crossings[li]!, cx)) {
                inside = true;
                break;
              }
            }
            if (rec.edge === "island_top" && inside) {
              // Island top face interior: intended height
              // is the island top, not stock top.
              m[j * nx + i] = 1;
              loMap[(j - vj0) * bboxW + (i - vi0)] = l.z_top_mm;
              // Top-clearing corner wedge near sharp top
              // corners: decomposed corner residual.
              expectedExtraAt[(j - vj0) * bboxW + (i - vi0)] =
                l.loops.some((loop) => loop.segs.some((sg) =>
                  sg.kind === "line" &&
                  Math.hypot(cx - sg.p1.x, cy - sg.p1.y) <
                    rec.radius_mm + (rec.ball_dia_mm ?? 0)))
                  ? rec.radius_mm : rec.scallop_mm;
              continue;
            }
            if (inside !== internalVoid) continue;
            const p = { x: cx, y: cy };
            let dMin = Infinity;
            if (rec.partial) {
              // Partial span: void only around the
              // measured span, sharp remainder stands.
              dMin = partialRoundoverSpanDistanceMm(rec.partial, p);
            } else {
              for (let li = 0; li < l.loops.length; li++) {
                const loop = l.loops[li]!;
                if (!loop.closed) continue;
                const d = distIndex[li]?.capped(p, bandMm)
                  ?? distToLoopExact(p, loop);
                if (d < dMin) dMin = d;
              }
            }
            if (dMin > bandMm) continue;
            // Same horizontal sampling allowance as
            // fillRoundover (near-vertical arc/envelope
            // at s=R): void floor is the surface minimum
            // over +/-0.75 pitch, else sampled columns
            // at the wall tangent read as oopsie.
            const delta = pitchMm * 0.75;
            const envelope = (ss: number, zTop: number): number => isBit
              ? roundoverRadiusBitEnvelopeMm(
                  ss, rec.radius_mm,
                  rec.radius_bit!.radius_mm, rec.radius_bit!.dia_mm, zTop,
                )
              : floorVoid
                ? pocketFloorBallEnvelopeMm(
                    ss, rec.radius_mm, rec.ball_dia_mm ?? 0, rec.passes,
                    zTop - rec.radius_mm,
                  )
                : roundoverBallEnvelopeMm(
                    ss, rec.radius_mm, rec.ball_dia_mm ?? 0, rec.passes, zTop,
                  );
            const surface = (ss: number): number => {
              if (floorVoid) {
                // Concave design arc inward from the wall
                // (z_top = floor+R); ball envelope over
                // the flat floor beyond it.
                return ss <= rec.radius_mm
                  ? l.z_top_mm - Math.sqrt(Math.max(0,
                      rec.radius_mm * rec.radius_mm -
                        (rec.radius_mm - ss) * (rec.radius_mm - ss)))
                  : envelope(ss, l.z_top_mm);
              }
              if (bottomVoid) {
                // Ceiling = tipDepth - flipped-frame floor
                // (flipped face plane at tipDepth: ball
                // R+rb, radius-bit placement tip depth).
                const flippedTop = tipDepth;
                const floor = ss <= rec.radius_mm
                  ? flippedTop - rec.radius_mm +
                    Math.sqrt(Math.max(0, rec.radius_mm * rec.radius_mm - ss * ss))
                  : envelope(ss, flippedTop);
                return flippedTop - floor;
              }
              return ss <= rec.radius_mm
                ? l.z_top_mm - rec.radius_mm +
                  Math.sqrt(Math.max(0, rec.radius_mm * rec.radius_mm - ss * ss))
                : envelope(ss, l.z_top_mm);
            };
            const sLo = surface(Math.max(0, dMin - delta));
            const sHi = surface(dMin + delta);
            if (!Number.isFinite(sLo) || !Number.isFinite(sHi)) continue;
            m[j * nx + i] = 1;
            if (bottomVoid) {
              // Sampling allowance mirrored: ceiling is
              // the surface maximum over +/-0.75 pitch;
              // scallop/sampling residual below it is
              // decomposed expected-extra, not FAIL.
              hiMap![(j - vj0) * bboxW + (i - vi0)] = Math.max(sLo, sHi);
              const cornerResidual = internalVoid && l.loops.some((loop) =>
                loop.segs.some((sg) =>
                  sg.kind === "line" &&
                  Math.hypot(cx - sg.p1.x, cy - sg.p1.y) <
                    rec.radius_mm + bandMm))
                ? rec.radius_mm
                : 0;
              // Bottom partial span
              // (v428bottompartialinternal): termination
              // feather residual near span endpoints +
              // flown envelope standing below the design
              // ceiling, decomposed by name like the top
              // partial leg, mirrored.
              const termResidual = rec.partial &&
                  rec.partial.endpoints_mm.some((e) =>
                    Math.hypot(cx - e[0], cy - e[1]) <
                      rec.radius_mm + (rec.ball_dia_mm ?? 0))
                ? (rec.depth_mm ?? rec.radius_mm)
                : 0;
              const partialEnvResidual = rec.partial
                ? Math.max(0, Math.max(sLo, sHi) -
                    (tipDepth - envelope(dMin, tipDepth)))
                : 0;
              expectedExtraAt[(j - vj0) * bboxW + (i - vi0)] =
                Math.abs(sHi - sLo) + rec.scallop_mm + partialEnvResidual +
                Math.max(cornerResidual, termResidual);
            } else {
              // Concave partial past a termination
              // (v428partialfloorisland): sharp floor
              // stands — void floor is the pocket floor,
              // ball-envelope residual decomposed below.
              const pastTerm = floorVoid && rec.partial &&
                !partialRoundoverSpanCoordMm(rec.partial, p).inSpan;
              const lo = pastTerm
                ? l.z_top_mm - rec.radius_mm
                : Math.min(sLo, sHi);
              loMap[(j - vj0) * bboxW + (i - vi0)] = lo;
              // Internal miter locus leaves a corner-
              // sphere residual (bounded by R) near sharp
              // opening corners — decomposed expected
              // extra, like the scallop residual.
              const cornerResidual = (internalVoid || rec.edge === "island_base" || rec.edge === "island_top") && l.loops.some((loop) =>
                loop.segs.some((sg) =>
                  sg.kind === "line" &&
                  Math.hypot(cx - sg.p1.x, cy - sg.p1.y) <
                    rec.radius_mm + (rec.ball_dia_mm ?? 0)))
                ? rec.radius_mm
                : 0;
              // Partial termination feather residual near
              // span endpoints: the lifted feather + sharp
              // corner wedge can stand the full pocket
              // depth in the endpoint capsule — decomposed
              // by name, bounded by the measured depth.
              const termResidual = rec.partial &&
                  rec.partial.endpoints_mm.some((e) =>
                    Math.hypot(cx - e[0], cy - e[1]) <
                      rec.radius_mm + (rec.ball_dia_mm ?? 0))
                ? (rec.depth_mm ?? rec.radius_mm)
                : 0;
              // Island-top groove envelope beyond the wall
              // stands above the pocket floor (z_top -
              // island height): that residual is the ball
              // groove shape, decomposed like the scallop.
              const grooveResidual = rec.edge === "island_top" &&
                  typeof rec.depth_mm === "number"
                ? Math.max(0, lo - (l.z_top_mm - rec.depth_mm))
                : 0;
              // Partial span: the flown ball envelope
              // stands above the design-arc void floor by
              // envelope(d)-lo (tangent/groove residual of
              // the measured span + plan tool) — decomposed
              // by name, never a guessed allowance.
              const partialEnvResidual = rec.partial
                ? Math.max(0, envelope(dMin, l.z_top_mm) - lo)
                : 0;
              // Past-termination concave feather: envelope
              // above the sharp floor (partialEnvResidual
              // with lo = floor already prices it).
              expectedExtraAt[(j - vj0) * bboxW + (i - vi0)] = Math.max(
                0, sLo - lo + rec.scallop_mm, grooveResidual,
                partialEnvResidual) +
                Math.max(cornerResidual, termResidual);
            }
          }
        }
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: bottomVoid ? 0 : l.z_top_mm - tipDepth,
          hiMm: rec.edge === "island_top" ? topMm : l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer) || l.loops.some((_, li) => skipped.has(li)),
          loMap,
          ...(hiMap ? { hiMap } : {}),
          expectedExtraAt,
          expectedExtraLabel: floorVoid
            ? rec.edge === "island_base"
              ? "roundover island-base scallop residual"
              : "roundover floor-fillet scallop residual"
            : internalVoid
              ? "roundover scallop/corner residual"
            : isBit
              ? "roundover radius-bit sampling residual"
            : "roundover scallop/sampling residual",
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    } else if (l.operation === "engraving") {
      // Modeled engraving groove (v428engraving top,
      // v428bottomengraving bottom): the solid excludes
      // exactly the validated groove — mask = stroke
      // rectangles (square ends), floor = the profile
      // surface (loMap). The flown tool envelope stands
      // above design only at free-end corners (plunge
      // disc tangent to the end wall); that residual is
      // expected-extra, decomposed by name. A bottom
      // groove transformed back to the side-A frame
      // (explicit transformed marker, z_top = depth)
      // voids BELOW the design ceiling [0, ceiling]
      // (hiMap = z_top - design floor at z_top; the
      // corner residual is envelope - design in the
      // same arithmetic). In the flipped frame
      // (z_top = stock thickness) the top form applies.
      // No/hostile record = no void: the cut then reads
      // as oopsie and the verify leg fails it by name —
      // never a guessed groove.
      const rec = l.engraving;
      if (rec) {
        const bottomVoid =
          rec.face === "bottom" && l.transformed_from_side_b === true;
        const halfW = rec.width_mm / 2;
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const stroke of rec.strokes) {
          for (const [x, y] of engravingStrokeSamplePoints(stroke)) {
            minX = Math.min(minX, x - halfW); maxX = Math.max(maxX, x + halfW);
            minY = Math.min(minY, y - halfW); maxY = Math.max(maxY, y + halfW);
          }
        }
        const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
        const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
        const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
        const bboxW = vi1 - vi0 + 1;
        const m = new Uint8Array(nx * ny);
        const loMap = new Float32Array(bboxW * (vj1 - vj0 + 1))
          .fill(bottomVoid ? 0 : l.z_top_mm);
        const hiMap = bottomVoid
          ? new Float32Array(bboxW * (vj1 - vj0 + 1)).fill(0)
          : undefined;
        const expectedExtraAt = new Float32Array(bboxW * (vj1 - vj0 + 1));
        for (let j = vj0; j <= vj1; j++) {
          const cy = y0 + (j + 0.5) * pitchMm;
          for (let i = vi0; i <= vi1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const design = engravingGrooveFloorMm(rec, l.z_top_mm, cx, cy);
            if (design === null) continue;
            m[j * nx + i] = 1;
            if (bottomVoid) {
              hiMap![(j - vj0) * bboxW + (i - vi0)] = l.z_top_mm - design;
            } else {
              loMap[(j - vj0) * bboxW + (i - vi0)] = design;
            }
            const envelope = engravingEnvelopeFloorMm(rec, l.z_top_mm, cx, cy);
            expectedExtraAt[(j - vj0) * bboxW + (i - vi0)] =
              Math.max(0, envelope - design) + pitchMm;
          }
        }
        voids.push({
          mask: cropMask(m, nx, bbox),
          bbox,
          loMm: bottomVoid ? 0 : l.z_top_mm - rec.depth_mm,
          hiMm: bottomVoid ? rec.depth_mm : l.z_top_mm,
          layer: l.layer,
          part: p,
          skipped: plannerSkippedLayers.has(l.layer),
          loMap,
          ...(hiMap ? { hiMap } : {}),
          expectedExtraAt,
          expectedExtraLabel: "engraving free-end corner residual",
        });
        markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
      }
    }
    // Facing layers carry no solid: they remove stock above the
    // part top, which the solid already excludes.
  }
  // Holes: a profile mask that is a strict subset of another
  // profile mask of the same part is a through cutout (a window),
  // not solid (measured 2026-11-29 on machined: the 26x8 mm
  // THROUGH_CUT window sits inside the PROFILE_THRU outline;
  // unioning it into the footprint made the validator demand
  // material the sim correctly cut away — a 938 mm3 oopsie).
  // Dogbone/T-bone relief (v428dogbonerelief): each
  // validated relief disc is declared void over the host
  // layer's Z band — relief material is declared
  // removal, anything beyond the disc still reads as
  // stock_oopsie. A hostile record declares nothing
  // (the verify leg fails it by name; here the overcut
  // stands as oopsie).
  for (const l of loaded.layers) {
    if (!l.dogbone?.record.corners.length) continue;
    const p = partIndex.get(l.part ?? "__single__")!;
    const reliefR = l.dogbone.record.tool_dia_mm / 2;
    const m = new Uint8Array(nx * ny);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const c of l.dogbone.record.corners) {
      minX = Math.min(minX, c.centre_mm[0] - reliefR);
      maxX = Math.max(maxX, c.centre_mm[0] + reliefR);
      minY = Math.min(minY, c.centre_mm[1] - reliefR);
      maxY = Math.max(maxY, c.centre_mm[1] + reliefR);
    }
    const [vi0, vi1] = colsInRange(x0, pitchMm, nx - 1, minX - pitchMm, maxX + pitchMm);
    const [vj0, vj1] = colsInRange(y0, pitchMm, ny - 1, minY - pitchMm, maxY + pitchMm);
    for (let j = vj0; j <= vj1; j++) {
      const cy = y0 + (j + 0.5) * pitchMm;
      for (let i = vi0; i <= vi1; i++) {
        const cx = x0 + (i + 0.5) * pitchMm;
        if (l.dogbone.record.corners.some((c) =>
          Math.hypot(cx - c.centre_mm[0], cy - c.centre_mm[1]) <= reliefR)) {
          m[j * nx + i] = 1;
        }
      }
    }
    const bbox = { i0: vi0, i1: vi1, j0: vj0, j1: vj1 };
    voids.push({
      mask: cropMask(m, nx, bbox),
      bbox,
      loMm: l.z_bottom_mm,
      hiMm: l.z_top_mm,
      layer: l.layer,
      part: p,
      skipped: plannerSkippedLayers.has(l.layer),
    });
    markMaskEdges(m, edgeAt, nx, vi0, vi1, vj0, vj1);
  }
  // The footprint is the outer masks minus the holes; the kerf
  // diameter comes from the outer profiles only (the kerf is the
  // band the profile cut clears outside the outline — the
  // toolpath is offset outward by one radius, so the disc reaches
  // two radii past the outline; per part, a small tool's kerf
  // must not be widened by another part's big tool).
  const holeLayers = new Set<string>();
  for (let a = 0; a < profileMasks.length; a++) {
    for (let b = 0; b < profileMasks.length; b++) {
      if (a === b) continue;
      const A = profileMasks[a]!, B = profileMasks[b]!;
      if (A.part !== B.part) continue;
      let aOnly = false;
      for (let c = 0; c < A.mask.length; c++) {
        if (A.mask[c] && !B.mask[c]) { aOnly = true; break; }
      }
      if (aOnly) continue;
      let bOnly = false;
      for (let c = 0; c < B.mask.length; c++) {
        if (B.mask[c] && !A.mask[c]) { bOnly = true; break; }
      }
      if (bOnly) holeLayers.add(A.layer);
    }
  }
  // Declared overcut (B24) on a profile layer: the solid
  // excludes the declared cut band exactly as a pocket
  // void does — a through-cut hole expands by the overcut
  // into the material, an outer profile shrinks by it.
  // Without this the hole mask is the design outline and
  // a column the overcut disc grazes just outside it
  // reads stock_oopsie (v428stockoopsie: kookabus P02
  // THROUGH_CUT overcut 0.069, web column 0.078 outside
  // the outline cut by the disc, 3 columns past the mask
  // edge — one beyond the boundary-excuse ring). Hole
  // detection above stays on the design masks; a loop
  // the offset degenerates keeps its design shape, so
  // the job fails loudly, never silently.
  for (const pm of profileMasks) {
    const overcut = overcutByLayer.get(pm.layer) ?? 0;
    if (!(overcut > 0)) continue;
    const d = holeLayers.has(pm.layer) ? overcut : -overcut;
    const polys = pm.loops.map((loop) => {
      const shifted = offsetLoop(loop, d);
      return shifted ? loopPoints({ segs: shifted }) : loopPoints(loop);
    });
    pm.mask = fillMask(polys, nx, ny, x0, y0, pitchMm);
  }
  for (const pm of profileMasks) {
    if (holeLayers.has(pm.layer)) continue;
    for (let c = 0; c < pm.mask.length; c++) if (pm.mask[c]) partAt[c] = pm.part + 1;
    // The kerf diameter, from the outer profiles only.
    if (pm.toolR > 0) {
      kerfMm = Math.max(kerfMm, 2 * pm.toolR);
      kerfDiamByPart[pm.part] = Math.max(kerfDiamByPart[pm.part]!, 2 * pm.toolR);
    }
  }
  for (const pm of profileMasks) {
    if (!holeLayers.has(pm.layer)) continue;
    for (let c = 0; c < pm.mask.length; c++) {
      if (pm.mask[c] && partAt[c] === pm.part + 1) partAt[c] = 0;
    }
  }
  // Tenon shoulder fillet wedge (v428tenonedge): a
  // sharp concave shoulder corner cannot be cleared
  // by the round profile disc — the wedge in the
  // waste quadrant square (profile radius along the
  // tongue from the shoulder plane, profile radius
  // out from the side wall, outside the profile disc)
  // stands as the root fillet, intended material of
  // the part (the mortise corner needs relief/hand
  // squaring, named in the tenon flag). Mark exactly
  // those columns footprint so the wedge is neither
  // kerf extra nor a release bridge; cheek/relief
  // voids still declare their cuts inside it.
  for (const l of loaded.layers) {
    if (l.operation !== "tenon" || !l.tenon) continue;
    const p = partIndex.get(l.part ?? "__single__")!;
    const rp = (kerfDiamByPart[p] ?? 0) / 2;
    if (!(rp > 0)) continue;
    const rec = l.tenon;
    const { ux, uy, vx, vy } = tenonFrame(rec);
    const reach = rec.width_mm / 2 + rp;
    const minX = Math.min(rec.shoulder_mm[0], rec.tip_mm[0]) - reach - rp;
    const maxX = Math.max(rec.shoulder_mm[0], rec.tip_mm[0]) + reach + rp;
    const minY = Math.min(rec.shoulder_mm[1], rec.tip_mm[1]) - reach - rp;
    const maxY = Math.max(rec.shoulder_mm[1], rec.tip_mm[1]) + reach + rp;
    const [wi0, wi1] = colsInRange(x0, pitchMm, nx - 1, minX, maxX);
    const [wj0, wj1] = colsInRange(y0, pitchMm, ny - 1, minY, maxY);
    for (let j = wj0; j <= wj1; j++) {
      const cy = y0 + (j + 0.5) * pitchMm;
      for (let i = wi0; i <= wi1; i++) {
        const cx = x0 + (i + 0.5) * pitchMm;
        const along = (cx - rec.shoulder_mm[0]) * ux +
          (cy - rec.shoulder_mm[1]) * uy;
        const across = Math.abs((cx - rec.shoulder_mm[0]) * vx +
          (cy - rec.shoulder_mm[1]) * vy);
        if (along < 0 || along > rp) continue;
        if (across < rec.width_mm / 2 || across > reach) continue;
        // Outside the profile disc (centre at along=rp,
        // across=reach): the wedge the disc cannot reach.
        if (Math.hypot(along - rp, across - reach) <= rp) continue;
        const col = j * nx + i;
        if (partAt[col] === 0) partAt[col] = p + 1;
      }
    }
  }
  // Hole interiors (see the holeAt field doc): every masked
  // column of a hole layer was solid before the removal above
  // (the hole mask is a strict subset of an outer profile mask
  // of the same part), so the hole interior is intended empty.
  // A hole layer with a skipped loop marks its columns skipped
  // (expected-extra, not FAIL — design calibration (2)).
  const holeAt = new Uint8Array(nx * ny);
  const holePartAt = new Uint8Array(nx * ny);
  const holeSkippedAt = new Uint8Array(nx * ny);
  for (const pm of profileMasks) {
    if (!holeLayers.has(pm.layer)) continue;
    const skipped = (skippedByLayer.get(pm.layer)?.size ?? 0) > 0;
    for (let c = 0; c < pm.mask.length; c++) {
      if (!pm.mask[c]) continue;
      holeAt[c] = 1;
      if (!holePartAt[c]) holePartAt[c] = pm.part + 1;
      if (skipped) holeSkippedAt[c] = 1;
    }
  }
  // The footprint boundary ring is excused (see the edgeAt
  // field doc): mark both sides of every partAt change
  // (including a boundary between two parts).
  markMaskEdges(partAt, edgeAt, nx, 0, nx - 1, 0, ny - 1);
  // The profile masks are dead once footprint/holes/holeAt are
  // built (kerf + tabs read loaded.layers/entries) — release
  // them before the kerf/tab construction peaks.
  profileMasks.length = 0;
  gcHint();
  // Kerf band + core band, per part (see the StockOverlay
  // field docs): the EUCLIDEAN band at the profile diameter —
  // the true cut region — and the core at 0.6× the diameter,
  // strictly inside it. The square dilation is only the
  // candidate (a superset); see euclidBand for why it must not
  // be the band itself.
  const kerfAt = new Uint8Array(nx * ny);
  const kerfCoreAt = new Uint8Array(nx * ny);
  const kerfPartAt = new Uint8Array(nx * ny);
  // Per-part kerf scratch, allocated once and reused: partMask
  // + dilate v/out + band + core were five fresh full-grid
  // arrays per part.
  const kerfScratch = {
    partMask: new Uint8Array(nx * ny),
    dilate: { v: new Uint8Array(nx * ny), out: new Uint8Array(nx * ny) },
  };
  for (let p = 0; p < parts.length; p++) {
    const d = kerfDiamByPart[p] ?? 0;
    if (d <= 0) continue;
    // This part's OUTER profile outline, as sampled polylines
    // (one per loop). Hole layers are excluded: the kerf is the
    // band outside the outer profile, and a hole's outline would
    // mark the part's own material as kerf.
    const polys: Pt[][] = [];
    for (const l of loaded.layers) {
      if (l.operation !== "profile") continue;
      if (holeLayers.has(l.layer)) continue;
      if ((partIndex.get(l.part ?? "__single__") ?? -1) !== p) continue;
      for (const loop of l.loops) polys.push(loopPoints(loop));
    }
    if (!polys.length) continue;
    const partMask = kerfScratch.partMask;
    partMask.fill(0);
    for (let c = 0; c < partAt.length; c++) if (partAt[c] === p + 1) partMask[c] = 1;
    const sqBand = dilateMask(partMask, nx, ny, pitchMm, d, kerfScratch.dilate);
    // band reuses the dilate vertical scratch, core reuses
    // partMask (dead after the dilation): three scratch planes
    // total, not five.
    const band = euclidBand(polys, d, nx, ny, x0, y0, pitchMm, sqBand, kerfScratch.dilate.v);
    const core = euclidBand(polys, 0.6 * d, nx, ny, x0, y0, pitchMm, band, partMask);
    for (let c = 0; c < partAt.length; c++) {
      if (partAt[c]) continue;
      if (band[c]) {
        kerfAt[c] = 1;
        if (!kerfPartAt[c]) kerfPartAt[c] = p + 1;
      }
      if (core[c]) kerfCoreAt[c] = 1;
    }
  }

  // Tab zones (design §2.1, §2.4): built from the tabbed
  // operation's MOVES (the lifted runs at tab height — see the
  // tab-spans section above). The declared s_mm positions are
  // the fallback for jobs without moves (inexact for circular
  // profiles: the DXF CIRCLE start-point loss — the moves path
  // is exact). Zones block the flood fill and carry the
  // tab-integrity check.
  const tabAt = new Uint8Array(nx * ny);
  const tabLoAt = new Int16Array(nx * ny).fill(32767);
  const tabHiAt = new Int16Array(nx * ny).fill(-32768);
  const zoneIdAt = new Uint16Array(nx * ny);
  const tabs: TabZone[] = [];
  for (const e of entries) {
    if ((e.operation !== "profile" && e.operation !== "commonline") || !e.tabs) continue;
    const layer = loaded.layers.find((l) => l.layer === e.layer);
    if (!layer) continue;
    const p = partIndex.get(layer.part ?? "__single__") ?? 0;
    const r = toolRadiusById.get(e.tool_id) ?? 0;
    if (r <= 0) continue;
    const thickness = e.tabs.thickness_mm;
    const zBot = e.z_bottom_mm ?? 0;
    // The contour is per loop; cache its sampled points (the
    // fallback's frame, and the moves path's s_mm modulo).
    const contourPts = new Map<number, { pts: Pt[]; cum: number[]; total: number }>();
    const contourFor = (loopIndex: number): { pts: Pt[]; cum: number[]; total: number } | null => {
      const hit = contourPts.get(loopIndex);
      if (hit) return hit;
      const loop = layer.loops[loopIndex];
      if (!loop) return null;
      const pts = loopPoints({ segs: tabContour(loop, r, layer.layer) });
      if (pts.length < 3) return null;
      const { cum, total } = arcLengths(pts);
      if (total <= 0) return null;
      const v = { pts, cum, total };
      contourPts.set(loopIndex, v);
      return v;
    };
    // Primary: the moves' lifted runs.
    const runs = e.moves?.length ? scanTabRuns(e.moves, zBot, thickness, r) : [];
    if (runs.length) {
      let made = 0;
      for (const run of runs) {
        const zoneId = tabs.length + 1;
        // The zone's COLS (the integrity check's min) are the
        // NOMINAL span: the full run's extensions are mostly cut
        // to 0 (the zBot discs cut them), so a min over the full
        // run's core false-fires a destroyed tab. The BLOCKING
        // mask (tabAt) is the FULL run: the remnant's ragged
        // extensions (~24 mm² per tab, measured 2026-11-29) lie
        // outside the nominal span, and the fill must not escape
        // through them. The two markings share the zone id; only
        // the nominal marking records zoneIdAt (the core test).
        const nominalSegs = tabTrimSegs(run.segs, r, r);
        if (!nominalSegs.length) continue;
        const bandLo = Math.max(-32768, Math.floor(zBot * 100));
        const bandHi = Math.min(32767, Math.ceil((zBot + thickness) * 100));
        const cols = markSegZone(nominalSegs, r, nx, ny, x0, y0, pitchMm, partAt, tabAt, tabLoAt, tabHiAt, bandLo, bandHi, zoneIdAt, zoneId, true);
        markSegZone(run.segs, r, nx, ny, x0, y0, pitchMm, partAt, tabAt, tabLoAt, tabHiAt, bandLo, bandHi, zoneIdAt, zoneId, false);
        if (!cols.length) continue;
        const midPt = pointAlongSegs(run.segs, run.nominalStart + run.nominalLen / 2);
        const loop = nearestLoop(layer, midPt);
        // s_mm is the nominal span midpoint's arc position along
        // the generator's contour, modulo its perimeter (the
        // tabbed pass traverses the contour twice — once in the
        // helical lead-in ramp, once in the cut — so the raw
        // contour position runs past one perimeter).
        const c = contourFor(loop);
        const sMm = c
          ? (((run.contourStart + run.nominalStart + run.nominalLen / 2) % c.total) + c.total) % c.total
          : run.contourStart + run.nominalStart + run.nominalLen / 2;
        tabs.push({
          part: p,
          loop,
          sMm,
          thicknessMm: thickness,
          cxMm: midPt.x,
          cyMm: midPt.y,
          cols,
        });
        made++;
      }
      if (made > 0) continue;
    }
    // Fallback: the declared s_mm positions on the generator's
    // contour (tabContour).
    for (const pos of e.tabs.positions) {
      const c = contourFor(pos.loop);
      if (!c) continue;
      const { pts, cum, total } = c;
      const centre = pointAtArc(pts, cum, total, pos.s_mm);
      const half = e.tabs.length_mm / 2;
      // Sampled points whose arc position falls in the nominal
      // span [s - L/2, s + L/2] (wrapped); a disc of radius R
      // around each marks the zone — the discs reach exactly the
      // extended span the tool holds at tab height.
      const inSpan = (s: number): boolean => {
        const t = ((s % total) + total) % total;
        const a = (((pos.s_mm - half) % total) + total) % total;
        const b = (((pos.s_mm + half) % total) + total) % total;
        return a <= b ? t >= a && t <= b : t >= a || t <= b;
      };
      const zoneId = tabs.length + 1;
      const cols: number[] = [];
      for (let k = 0; k < pts.length; k++) {
        if (!inSpan(cum[k]!)) continue;
        const px = pts[k]!.x;
        const py = pts[k]!.y;
        const [i0, i1] = colsInRange(x0, pitchMm, nx - 1, px - r, px + r);
        const [j0, j1] = colsInRange(y0, pitchMm, ny - 1, py - r, py + r);
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            const cx = x0 + (i + 0.5) * pitchMm;
            const cy = y0 + (j + 0.5) * pitchMm;
            if ((cx - px) * (cx - px) + (cy - py) * (cy - py) > r * r) continue;
            const col = j * nx + i;
            if (partAt[col]) continue; // kerf side only
            const bandLo = Math.max(-32768, Math.floor(zBot * 100));
            const bandHi = Math.min(32767, Math.ceil((zBot + thickness) * 100));
            if (bandLo < tabLoAt[col]!) tabLoAt[col] = bandLo;
            if (bandHi > tabHiAt[col]!) tabHiAt[col] = bandHi;
            if (!tabAt[col]) {
              tabAt[col] = 1;
              zoneIdAt[col] = zoneId;
              cols.push(col);
            }
          }
        }
      }
      tabs.push({
        part: p,
        loop: pos.loop,
        sMm: pos.s_mm,
        thicknessMm: e.tabs.thickness_mm,
        cxMm: centre.x,
        cyMm: centre.y,
        cols,
      });
    }
  }
  // Dilate the blocking mask by one column: the zones' own edges
  // carry a column of quantization (the disc's edge vs the column
  // grid — a zone-boundary column at the tab's span edge can fall
  // outside the zone by f32 noise while still filled, and the
  // fill escapes through it). The dilation is kerf-only (never
  // into a footprint, where it would hide a real extra), and it
  // does not touch the zones' cols or zoneIdAt — the integrity
  // min still runs over the nominal zones.
  {
    const dilated = dilateMask(tabAt, nx, ny, pitchMm, pitchMm, kerfScratch.dilate);
    // Propagate the tab band into the dilated ring (union of
    // the 8-neighbours' bands — dilateMask is a square
    // dilation, so diagonal ring columns have no 4-neighbour
    // inside the zone) so the extra excuse stays band-bounded
    // there too — the ring is where the p06 full-height wedge
    // columns sat.
    // Collect the ring bands before writing any (a ring
    // column must not inherit from another ring column), but
    // without copying the full band planes.
    const ring: [number, number, number][] = [];
    for (let c = 0; c < tabAt.length; c++) {
      if (!dilated[c] || tabAt[c] || partAt[c]) continue;
      const i = c % nx, j = (c / nx) | 0;
      let lo = 32767, hi = -32768;
      for (const d of [
        i > 0 ? c - 1 : -1, i + 1 < nx ? c + 1 : -1,
        j > 0 ? c - nx : -1, j + 1 < ny ? c + nx : -1,
        i > 0 && j > 0 ? c - nx - 1 : -1, i + 1 < nx && j > 0 ? c - nx + 1 : -1,
        i > 0 && j + 1 < ny ? c + nx - 1 : -1, i + 1 < nx && j + 1 < ny ? c + nx + 1 : -1,
      ]) {
        if (d < 0 || tabHiAt[d]! <= tabLoAt[d]!) continue;
        if (tabLoAt[d]! < lo) lo = tabLoAt[d]!;
        if (tabHiAt[d]! > hi) hi = tabHiAt[d]!;
      }
      if (hi > lo) ring.push([c, lo, hi]);
    }
    for (const [c, lo, hi] of ring) { tabLoAt[c] = lo; tabHiAt[c] = hi; }
    for (let c = 0; c < tabAt.length; c++) tabAt[c] = partAt[c] ? 0 : dilated[c];
  }
  // V4.15: a finish layer's surface is the part's top over its
  // footprint — the solid there is [0, surface], not [0, H].
  // (The finish layer pushes no void: it has no DXF loops, so a
  // void mask over it would be empty, and a constant [lo, hi]
  // band cannot express a sculpted top anyway.) Sampled at the
  // sim pitch from the shared NURBS evaluator, per-column MIN
  // height — the same value check A's F build uses. A column
  // the sampler leaves null keeps +Infinity (the flat height
  // governs — the sampler's pitch is capped at 0.8x the column
  // pitch, so a null is a hole in the footprint, not an
  // uncovered column; the sim's cut there is guarded by check
  // A's global no-gouge, not by this solid).
  // No finish surface anywhere: topHeights stays empty (the
  // flat height governs everywhere) instead of a full-grid
  // Infinity plane retained through validation.
  const hasFinish = loaded.layers.some((l) => l.operation === "finish" && l.surface !== undefined);
  const topHeights = hasFinish
    ? new Float32Array(nx * ny).fill(Infinity)
    : new Float32Array(0);
  for (const l of loaded.layers) {
    if (l.operation !== "finish" || l.surface === undefined) continue;
    const cols = sampleSurfaceColumns(l.surface.nurbs, l.surface.uv, pitchMm, pitchMm, l.surface.bbox, validateFinishBoundary(l.surface));
    if (cols === null) continue;
    for (let j = 0; j < cols.ny; j++) {
      for (let i = 0; i < cols.nx; i++) {
        const z = cols.heights[j * cols.nx + i];
        if (z === null) continue;
        const gx = Math.floor((cols.x0 + i * cols.pitch - x0) / pitchMm);
        const gy = Math.floor((cols.y0 + j * cols.pitch - y0) / pitchMm);
        if (gx < 0 || gx >= nx || gy < 0 || gy >= ny) continue;
        const idx = gy * nx + gx;
        if (z < topHeights[idx]!) topHeights[idx] = z;
      }
    }
  }
  return { nx, ny, pitchMm, x0, y0, topMm, partAt, edgeAt, parts, voids, kerfAt, kerfCoreAt, kerfPartAt, kerfMm, holeAt, holePartAt, holeSkippedAt, tabAt, tabLoAt, tabHiAt, zoneIdAt, tabs, topHeights };
}

// ---------------------------------------------------------------- classify

/** Overlap length of two intervals (0 when disjoint). */
function overlapLen(a: [number, number], b: [number, number]): number {
  return Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
}

/** Whether a tab zone's below-thickness core columns sever it
 * across its full width — the majority-of-core rule's blind
 * spot (the V4.14 follow-up this build closes). A tab is a
 * bridge from the part to the sheet across the kerf: its width
 * runs along the contour (the span), its length runs radially.
 * A narrow slot cut ALONG the tab (parallel to the contour)
 * that spans the full width divides the zone into an inner
 * strip (touching the part, not the sheet) and an outer strip
 * (touching the sheet, not the part), so no standing path
 * connects part to sheet — the tab is destroyed — while the
 * slot covers only one core row (<50%), so the majority rule
 * passes it. The test is the dual of the majority test: the
 * below core columns contain a connected chain joining the
 * two span-ends of the zone (such a chain divides the zone,
 * so the standing set is split inner/outer). A slot ACROSS
 * the tab (perpendicular to the contour, spanning the radial
 * width) merely narrows it — each side still bridges — and its
 * chain joins the two long edges, not the span-ends, so it
 * does not fire. A graze at the span's end (eight_parts P07:
 * a one-column row at the end) sits in one end region only
 * and does not fire.
 *
 * The span-ends are the extremes of the zone's long axis (the
 * first principal component of the core columns — the chord
 * for a curved tab); the end regions are bands at each
 * extreme. The band width is 2 columns plus 20% of the zone's
 * radial extent (the core's extent along the second principal
 * axis): the 2 columns cover the core's 1-column erosion from
 * the zone, and the 20% covers the chord-tilt spread on a
 * curved tab (a circular tab's slot endpoint can sit
 * ~W·sin(half-angle) inside the chord extreme — ~16% of the
 * radial width for the container's 18° tabs). The cost is
 * that a slot stopping within the band of the span end reads
 * as a sever (a residual bridge that narrow is treated as
 * severed); a zone shorter than the two bands has no
 * meaningful span and the test is skipped. The chain is
 * 8-connected: a diagonal slot still severs (it divides the
 * 4-connected standing set — the digital-topology dual). */
export function tabWidthSpanningSever(
  coreCols: number[],
  belowCore: ReadonlySet<number>,
  nx: number,
  ny: number,
): boolean {
  if (coreCols.length < 2 || belowCore.size === 0) return false;
  // First principal component of the core columns (the zone's
  // long axis — the span direction).
  let mx = 0, my = 0;
  for (const c of coreCols) { mx += c % nx; my += ((c / nx) | 0); }
  mx /= coreCols.length;
  my /= coreCols.length;
  let cxx = 0, cyy = 0, cxy = 0;
  for (const c of coreCols) {
    const dx = (c % nx) - mx;
    const dy = ((c / nx) | 0) - my;
    cxx += dx * dx;
    cyy += dy * dy;
    cxy += dx * dy;
  }
  if (cxx + cyy <= 0) return false;
  const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const ax = Math.cos(theta), ay = Math.sin(theta);
  // Second-axis extent (the radial width) sets the end-band
  // width; projections along the long axis set the extremes.
  let pMin = Infinity, pMax = -Infinity;
  let qMin = Infinity, qMax = -Infinity;
  const proj = new Map<number, number>();
  for (const c of coreCols) {
    const dx = (c % nx) - mx, dy = ((c / nx) | 0) - my;
    const p = dx * ax + dy * ay;
    const q = -dx * ay + dy * ax;
    proj.set(c, p);
    if (p < pMin) pMin = p;
    if (p > pMax) pMax = p;
    if (q < qMin) qMin = q;
    if (q > qMax) qMax = q;
  }
  const margin = Math.max(2, 0.2 * (qMax - qMin));
  if (pMax - pMin <= 2 * margin) return false;
  // BFS over the below core columns, 8-connected, seeded from
  // the start end region; reaching the end region is a sever.
  const seen = new Set<number>();
  const stack: number[] = [];
  for (const c of belowCore) {
    if (proj.get(c)! <= pMin + margin) { seen.add(c); stack.push(c); }
  }
  while (stack.length) {
    const c = stack.pop()!;
    if (proj.get(c)! >= pMax - margin) return true;
    const i = c % nx, j = (c / nx) | 0;
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        if (di === 0 && dj === 0) continue;
        const ni = i + di, nj = j + dj;
        if (ni < 0 || ni >= nx || nj < 0 || nj >= ny) continue;
        const d = nj * nx + ni;
        if (!belowCore.has(d) || seen.has(d)) continue;
        seen.add(d);
        stack.push(d);
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------- validate

/** Whether a post-plan entry names facing / router-table work
 * for a part (design §2.5): the method must say so, and the
 * feature/location must name the part (or name no part at
 * all — a sheet-level facing step). */
export function postPlanNamesFacing(partName: string, postPlan: PostPlanEntry[]): boolean {
  const label = partName.split("__")[0] ?? partName;
  for (const e of postPlan) {
    if (!/facing|router.?table/i.test(e.method)) continue;
    const text = `${e.feature} ${e.location}`;
    if (/P\d+/i.test(text)) {
      if (text.includes(partName) || text.includes(label)) return true;
      continue;
    }
    return true;
  }
  return false;
}

/** The per-column classification + flood fill + verdicts
 * (design §2.3–§2.5). Runs on all tiers through
 * readChunkIntervals; unallocated chunks read as solid stock. */
export function validateStock(
  grid: SimGrid,
  overlay: StockOverlay,
  opts: { postPlan?: PostPlanEntry[]; toleranceMm?: number } = {},
): ValidationSection {
  const { nx, ny, pitchMm, topMm } = overlay;
  const n = nx * ny;
  const tol = opts.toleranceMm ?? (pitchMm + 0.05);
  const postPlan = opts.postPlan ?? [];
  const colArea = pitchMm * pitchMm;
  // Two columns of dexel quantization at every solid boundary:
  // the rasterized outline's chord dip + the disc's edge + the
  // grid alignment leave the grazing ring two columns wide in
  // places (measured 2026-11-29: six full-height kerf columns at
  // r=49.99, two columns from the footprint's rasterized edge,
  // at the tabs' angles). The oopsie/extra/above accumulation
  // excuses a column within two columns of a boundary; a real
  // violation extends inward past the ring, so its interior
  // still counts. (The escape rule uses edgeAt directly with its
  // own neighbour test — the same two-column exclusion.)
  const nearEdge = (col: number): boolean => {
    if (overlay.edgeAt[col]) return true;
    const i = col % nx, j = (col / nx) | 0;
    if (i > 0 && overlay.edgeAt[col - 1]) return true;
    if (i + 1 < nx && overlay.edgeAt[col + 1]) return true;
    if (j > 0 && overlay.edgeAt[col - nx]) return true;
    if (j + 1 < ny && overlay.edgeAt[col + nx]) return true;
    return false;
  };
  const voidsByPart: OverlayVoid[][] = overlay.parts.map(() => []);
  for (const v of overlay.voids) voidsByPart[v.part]!.push(v);

  // Per-column classification (chunk-blocked, over the §11
  // interface — one readChunkIntervals per chunk, then direct
  // SoA plane reads per column).
  // Tier-0-only grid (the common case — container, eight_parts):
  // every column holds at most [0, hi], so intervalCount is
  // fillHi > 0 and fillLo is 0; both planes stay empty.
  const tier0Only = grid.tiers.every((t) => t === 0);
  const intervalCount = tier0Only ? new Uint8Array(0) : new Uint8Array(n);
  const countAt = (col: number): number =>
    tier0Only ? (fillHi[col]! > 0 ? 1 : 0) : intervalCount[col]!;
  const fillLo = tier0Only ? new Float32Array(0) : new Float32Array(n);
  const loAt = (col: number): number => (tier0Only ? 0 : fillLo[col]!);
  const fillHi = new Float32Array(n);
  const oopsieLen = new Float32Array(n);
  const extraLen = new Float32Array(n);
  // No simTop plane: it was fillHi in every path (the sim's max
  // hi, 0 when empty). No oopsieRun plane: the per-part max run
  // is aggregated during classification below. Together with
  // the single marks buffer further down, ~11 B/column of
  // classify planes are gone (container ~173 MB, eight_parts
  // fine grid ~280 MB).
  const oopsieAgg = overlay.parts.map(() => ({ maxRun: 0, count: 0 }));
  fillLo.fill(topMm);
  // Allocation-lean classification (v428heavysuitemem): the
  // per-column sim/solid/runs interval lists live in reused
  // scratch pair buffers, not fresh [number, number][] arrays.
  // The allocating form churned ~3 arrays + tuples per column
  // over the whole grid and the lazy heap peaked at the sum
  // (fingerjoint bottom sheet 360x220 @0.1mm: validateStock
  // classification +1.74 GB RSS, suite OOM-killed solo at
  // 5.3 GB in its bottom e2e). Arithmetic and accumulation
  // order are unchanged — same intervals, same subtraction
  // order, same sums; only the storage is reused.
  let simBuf = new Float64Array(64);
  let solidBuf = new Float64Array(256);
  let runBuf = new Float64Array(256);
  const growPairs = (
    buf: Float64Array<ArrayBuffer>, pairs: number,
  ): Float64Array<ArrayBuffer> => {
    if (pairs * 2 <= buf.length) return buf;
    const next = new Float64Array(Math.max(buf.length * 2, pairs * 2));
    next.set(buf);
    return next;
  };
  // Subtract [a, b] from the runs in runBuf[0..runN), in place,
  // replicating the old splice semantics piece for piece.
  // Returns the new run count; coveredOut[0] accumulates the
  // overlapped length in the old iteration order when given.
  const subtractRuns = (
    runN: number, a: number, b: number, coveredOut: Float64Array | null,
  ): number => {
    for (let r = 0; r < runN; r++) {
      const x = runBuf[2 * r]!, y = runBuf[2 * r + 1]!;
      const ov = Math.max(0, Math.min(y, b) - Math.max(x, a));
      if (ov <= 0) continue;
      if (coveredOut) coveredOut[0] += ov;
      // Pieces: [x, a] when a > x, [b, y] when b < y.
      const left = a > x, right = b < y;
      const nextN = (left ? 1 : 0) + (right ? 1 : 0);
      runBuf = growPairs(runBuf, runN + nextN - 1);
      const delta = nextN - 1;
      if (delta > 0) {
        runBuf.copyWithin(2 * (r + nextN), 2 * (r + 1), 2 * runN);
      } else if (delta < 0) {
        runBuf.copyWithin(2 * r, 2 * (r + 1), 2 * runN);
      }
      let w = r;
      if (left) { runBuf[2 * w] = x; runBuf[2 * w + 1] = a; w++; }
      if (right) { runBuf[2 * w] = b; runBuf[2 * w + 1] = y; w++; }
      runN += delta;
      r += nextN - 1;
    }
    return runN;
  };
  const coveredScratch = new Float64Array(1);
  for (let cy = 0; cy < grid.chunksY; cy++) {
    for (let cx = 0; cx < grid.chunksX; cx++) {
      const iv = readChunkIntervals(grid, cx, cy);
      for (let lc = 0; lc < CHUNK_COLS * CHUNK_COLS; lc++) {
        const i = cx * CHUNK_COLS + (lc % CHUNK_COLS);
        const j = cy * CHUNK_COLS + ((lc / CHUNK_COLS) | 0);
        if (i >= nx || j >= ny) continue;
        const col = j * nx + i;
        // Sim intervals into simBuf (simIntervalsAt's rules:
        // unallocated chunk is solid [0, topMm], tier 0 is
        // [0, hi] when hi > 0, else the live slots in order).
        let simN = 0;
        if (!iv.allocated) {
          simBuf[0] = 0; simBuf[1] = topMm; simN = 1;
        } else if (iv.tier === 0) {
          const hi = iv.planes[0]![lc]!;
          if (hi > 0) { simBuf[0] = 0; simBuf[1] = hi; simN = 1; }
        } else {
          simBuf = growPairs(simBuf, iv.depth);
          for (let s = 0; s < iv.depth; s++) {
            const lo = iv.planes[2 * s]![lc]!;
            const hi = iv.planes[2 * s + 1]![lc]!;
            if (lo <= hi && hi > lo) {
              simBuf[2 * simN] = lo; simBuf[2 * simN + 1] = hi; simN++;
            }
          }
        }
        if (!tier0Only) intervalCount[col] = simN;
        const part = overlay.partAt[col];
        // Solid intervals into solidBuf (solidIntervalsAt's
        // rules: [0, H] minus each covering void in order).
        let solidN = 0;
        if (part) {
          const H = Math.min(
            overlay.parts[part - 1]!.heightMm,
            overlay.topHeights.length ? overlay.topHeights[col]! : Infinity,
          );
          if (H > 0) { solidBuf[0] = 0; solidBuf[1] = H; solidN = 1; }
          for (const v of voidsByPart[part - 1] ?? []) {
            if (!solidN) break;
            if (!voidMaskAt(v, col, overlay.nx, overlay.ny)) continue;
            const vlo = voidLoAt(v, col, overlay.nx, overlay.ny);
            const vhi = voidHiAt(v, col, overlay.nx, overlay.ny);
            // subtractInterval over the solid list, in place:
            // same pieces, same order.
            for (let r = 0; r < solidN; r++) {
              const x = solidBuf[2 * r]!, y = solidBuf[2 * r + 1]!;
              if (vhi <= x || vlo >= y) continue;
              const left = vlo > x, right = vhi < y;
              const nextN = (left ? 1 : 0) + (right ? 1 : 0);
              solidBuf = growPairs(solidBuf, solidN + nextN - 1);
              const delta = nextN - 1;
              if (delta > 0) {
                solidBuf.copyWithin(2 * (r + nextN), 2 * (r + 1), 2 * solidN);
              } else if (delta < 0) {
                solidBuf.copyWithin(2 * r, 2 * (r + 1), 2 * solidN);
              }
              let w = r;
              if (left) { solidBuf[2 * w] = x; solidBuf[2 * w + 1] = vlo; w++; }
              if (right) { solidBuf[2 * w] = vhi; solidBuf[2 * w + 1] = y; w++; }
              solidN += delta;
              r += nextN - 1;
            }
          }
        }
        // An empty sim covers nothing. A column with no solid
        // (sheet, or a hole) needs nothing — skip it. But a
        // footprint column whose solid is entirely gone is the
        // worst oopsie, not a column to skip: the old
        // `if (!sim.length) continue` hid exactly that (the
        // machined window's profile band, cut to 0, never
        // counted — only the tab columns, sim [[0,1]], showed).
        // fillLo/fillHi keep their empty defaults
        // (fillLo topMm, fillHi 0) for an empty sim —
        // the flood fill reads them as an empty interval, and
        // the tab check reads a cut-through tab as destroyed.
        if (simN) {
          let lo = Infinity, hi = -Infinity;
          for (let s = 0; s < simN; s++) {
            lo = Math.min(lo, simBuf[2 * s]!);
            hi = Math.max(hi, simBuf[2 * s + 1]!);
          }
          if (!tier0Only) fillLo[col] = lo;
          fillHi[col] = hi;
        } else if (!solidN) {
          continue;
        }
        // Oopsie: solid length no sim interval covers, in runs
        // ≥ tol (sub-tol slivers are dexel quantization).
        let uncovered = 0;
        let maxRun = 0;
        for (let si = 0; si < solidN; si++) {
          const s0 = solidBuf[2 * si]!, s1 = solidBuf[2 * si + 1]!;
          runBuf[0] = s0; runBuf[1] = s1;
          let runN = 1;
          coveredScratch[0] = 0;
          for (let mi = 0; mi < simN; mi++) {
            runN = subtractRuns(runN, simBuf[2 * mi]!, simBuf[2 * mi + 1]!, coveredScratch);
          }
          uncovered += (s1 - s0) - coveredScratch[0]!;
          for (let r = 0; r < runN; r++) {
            const len = runBuf[2 * r + 1]! - runBuf[2 * r]!;
            if (len >= tol) maxRun = Math.max(maxRun, len);
          }
        }
        // Extra: sim length outside the solid, in portions ≥ tol.
        // In a tab column only the tab band [tabLoAt, tabHiAt]
        // is tab material and excused; stock above (or below)
        // the band is extra exactly as it is tab-less — the
        // blanket isTab drop discarded full-height wedge/slug
        // stock inside the dilated tabAt whole, so counted
        // extra depended on tab presence for identical stock
        // (v426excuseasym, tablesszbot §4.1). The band is
        // subtracted as a union with the solid so a band
        // overlapping solid is never excused twice.
        let extra = 0;
        const tabLo = overlay.tabLoAt[col]! / 100, tabHi = overlay.tabHiAt[col]! / 100;
        const hasBand = overlay.tabAt[col] === 1 && tabHi > tabLo;
        // Kerf waste ring above the part top: a short
        // part's profile (either setup) cuts only the part
        // band [0, part_top]; the sheet ring above it in
        // the kerf band is waste sheet, not extra stock
        // (deferred B profile, kookabus P02/P03 — the ring
        // read as 13k mm3 extra on the synthetic leg).
        const kerfPart = !part && overlay.kerfPartAt[col]
          ? overlay.parts[overlay.kerfPartAt[col]! - 1]
          : undefined;
        const kerfTopLo = kerfPart && kerfPart.heightMm < topMm - tol
          ? kerfPart.heightMm
          : null;
        for (let mi = 0; mi < simN; mi++) {
          const m0 = simBuf[2 * mi]!, m1 = simBuf[2 * mi + 1]!;
          if (!hasBand && kerfTopLo === null) {
            let outside = m1 - m0;
            for (let si = 0; si < solidN; si++) {
              outside -= Math.max(
                0,
                Math.min(m1, solidBuf[2 * si + 1]!) - Math.max(m0, solidBuf[2 * si]!),
              );
            }
            if (outside >= tol) extra += outside;
            continue;
          }
          runBuf[0] = m0; runBuf[1] = m1;
          let runN = 1;
          for (let si = 0; si < solidN; si++) {
            runN = subtractRuns(runN, solidBuf[2 * si]!, solidBuf[2 * si + 1]!, null);
          }
          if (hasBand) runN = subtractRuns(runN, tabLo, tabHi, null);
          if (kerfTopLo !== null) runN = subtractRuns(runN, kerfTopLo, topMm, null);
          let outside = 0;
          for (let r = 0; r < runN; r++) outside += runBuf[2 * r + 1]! - runBuf[2 * r]!;
          if (outside >= tol) extra += outside;
        }
        oopsieLen[col] = uncovered >= tol ? uncovered : 0;
        extraLen[col] = extra;
        // Boundary excuse: a column within two columns of a
        // solid boundary is dexel quantization (see the nearEdge
        // note above) — it contributes no oopsie or extra. Only
        // when there is something to excuse, and only where the
        // extra loop will look: sheet columns outside the kerf
        // carry a full-height extraLen the extra loop ignores,
        // so excusing them would burn the whole grid for nothing.
        // Hole columns are excused the same way (the disc's edge
        // vs the column grid leaves the same fuzz at a hole's
        // boundary) — without it every hole's rim would read as
        // extra.
        if ((oopsieLen[col] > 0 || extraLen[col] > 0) && (part || overlay.kerfAt[col] || overlay.holeAt[col]) && nearEdge(col)) {
          oopsieLen[col] = 0;
          extraLen[col] = 0;
        }
        if (part && oopsieLen[col] > 0) {
          const agg = oopsieAgg[part - 1]!;
          agg.maxRun = Math.max(agg.maxRun, maxRun);
          agg.count++;
        }
      }
    }
  }

  // Flood fill (design §2.4): from each part's filled boundary
  // columns through filled, non-tab columns with Z-overlap,
  // never into another part's solid. Reaching a non-tab column
  // outside every footprint means the part is not released.
  // One marks buffer for every BFS/fill below (oopsie seen,
  // release visited, extra contributing=1 + seen=2), cleared
  // per use — three separate full-grid byte planes before.
  const marks = new Uint8Array(n);
  // BFS stack grows to need (doubling from 64k) instead of a
  // full-grid Int32 plane up front (102 MB on eight_parts).
  let stack = new Int32Array(Math.min(n, 65536));
  const stackPush = (sp: number, col: number): number => {
    if (sp >= stack.length) {
      const next = new Int32Array(Math.min(n, stack.length * 2));
      next.set(stack);
      stack = next;
    }
    stack[sp] = col;
    return sp + 1;
  };
  // Reused neighbour scratch for the BFS/fill loops below
  // (v428heavysuitemem): a fresh 4-array per visited column
  // churned the heap over millions of columns. Order is the
  // old array's: left, right, up, down (-1 off-grid).
  const nbScratch = new Int32Array(4);
  const isBoundary = (col: number, p: number): boolean => {
    const i = col % nx, j = (col / nx) | 0;
    if (i > 0 && overlay.partAt[col - 1] !== p + 1) return true;
    if (i + 1 < nx && overlay.partAt[col + 1] !== p + 1) return true;
    if (j > 0 && overlay.partAt[col - nx] !== p + 1) return true;
    if (j + 1 < ny && overlay.partAt[col + nx] !== p + 1) return true;
    return false;
  };
  // Scratch pair buffers for the multi-interval connectivity
  // path (v428heavysuitemem allocation-lean classification):
  // same intervals columnSim collected, same columnsConnected
  // decision, no per-call arrays.
  const colBufA = new Float64Array(MAX_INTERVALS * 2);
  const colBufB = new Float64Array(MAX_INTERVALS * 2);
  const collectColumn = (col: number, buf: Float64Array): number => {
    let n = 0;
    for (let s = 0; s < MAX_INTERVALS; s++) {
      const [lo, hi] = gridColumnInterval(grid, col, s);
      if (lo <= hi && hi > lo) { buf[2 * n] = lo; buf[2 * n + 1] = hi; n++; }
    }
    return n;
  };
  /** Z-overlap connectivity between two columns: the union
   * spans decide it exactly when both hold at most one
   * interval (the common case); the per-interval lists run
   * only for multi-interval (Tier 2+) columns. */
  const columnsOverlap = (c: number, d: number): boolean => {
    if (countAt(c) <= 1 && countAt(d) <= 1) {
      return overlapLen([loAt(c), fillHi[c]!], [loAt(d), fillHi[d]!]) > 0;
    }
    const na = collectColumn(c, colBufA);
    const nb = collectColumn(d, colBufB);
    if (!na || !nb) return false;
    let aLo = Infinity, aHi = -Infinity, bLo = Infinity, bHi = -Infinity;
    for (let k = 0; k < na; k++) {
      aLo = Math.min(aLo, colBufA[2 * k]!);
      aHi = Math.max(aHi, colBufA[2 * k + 1]!);
    }
    for (let k = 0; k < nb; k++) {
      bLo = Math.min(bLo, colBufB[2 * k]!);
      bHi = Math.max(bHi, colBufB[2 * k + 1]!);
    }
    if (Math.max(aLo, bLo) >= Math.min(aHi, bHi)) return false;
    if (na === 1 && nb === 1) return true;
    for (let a = 0; a < na; a++) {
      for (let b = 0; b < nb; b++) {
        const ov = Math.min(colBufA[2 * a + 1]!, colBufB[2 * b + 1]!) -
          Math.max(colBufA[2 * a]!, colBufB[2 * b]!);
        if (ov > 0) return true;
      }
    }
    return false;
  };

  const partResults: ValidationPartResult[] = [];
  let worst: "pass" | "expected_extra" | "fail" = "pass";
  for (let p = 0; p < overlay.parts.length; p++) {
    const part = overlay.parts[p]!;
    const H = part.heightMm;
    const failures: string[] = [];
    const notes: string[] = [];

    // Oopsie aggregate (from classification) + worst cluster
    // (BFS over oopsie columns).
    // Volume summed in column order (the classification-order
    // aggregate would sum in chunk order — same value to
    // ~1e-12, but the pins are exact).
    let oopsieVol = 0;
    for (let col = 0; col < n; col++) {
      if (overlay.partAt[col] === p + 1 && oopsieLen[col] > 0) {
        oopsieVol += oopsieLen[col] * colArea;
      }
    }
    const oopsieMax = oopsieAgg[p]!.maxRun;
    const oopsieCount = oopsieAgg[p]!.count;
    let worstCluster: [number, number] | null = null;
    if (oopsieCount > 0) {
      const seen = marks;
      seen.fill(0);
      let bestCount = 0, bestSx = 0, bestSy = 0;
      for (let col = 0; col < n; col++) {
        if (overlay.partAt[col] !== p + 1 || !oopsieLen[col] || seen[col]) continue;
        let sp = 0;
        sp = stackPush(sp, col);
        seen[col] = 1;
        let count = 0, sx = 0, sy = 0;
        while (sp > 0) {
          const c = stack[--sp]!;
          count++;
          sx += (c % nx) + 0.5;
          sy += ((c / nx) | 0) + 0.5;
          const i = c % nx, j = (c / nx) | 0;
          nbScratch[0] = i > 0 ? c - 1 : -1;
          nbScratch[1] = i + 1 < nx ? c + 1 : -1;
          nbScratch[2] = j > 0 ? c - nx : -1;
          nbScratch[3] = j + 1 < ny ? c + nx : -1;
          for (let nbi = 0; nbi < 4; nbi++) {
            const d = nbScratch[nbi]!;
            if (d < 0 || seen[d] || overlay.partAt[d] !== p + 1 || !oopsieLen[d]) continue;
            seen[d] = 1;
            sp = stackPush(sp, d);
          }
        }
        if (count > bestCount) {
          bestCount = count;
          bestSx = sx;
          bestSy = sy;
        }
      }
      if (bestCount > 0) {
        worstCluster = [
          Math.round((overlay.x0 + (bestSx / bestCount) * pitchMm) * 1000) / 1000,
          Math.round((overlay.y0 + (bestSy / bestCount) * pitchMm) * 1000) / 1000,
        ];
      }
    }
    if (oopsieVol > 0) {
      failures.push("stock_oopsie");
      notes.push(`oopsie ${oopsieVol.toFixed(1)} mm³ over ${oopsieCount} columns, max depth ${oopsieMax.toFixed(2)} mm`);
    }

    // Release fill.
    const visited = marks;
    visited.fill(0);
    let sp = 0;
    for (let col = 0; col < n; col++) {
      if (overlay.partAt[col] === p + 1 && countAt(col) > 0 && isBoundary(col, p)) {
        visited[col] = 1;
        sp = stackPush(sp, col);
      }
    }
    let released = true;
    let escapeCol = -1;
    while (sp > 0) {
      const c = stack[--sp]!;
      const ci = c % nx, cj = (c / nx) | 0;
      nbScratch[0] = ci > 0 ? c - 1 : -1;
      nbScratch[1] = ci + 1 < nx ? c + 1 : -1;
      nbScratch[2] = cj > 0 ? c - nx : -1;
      nbScratch[3] = cj + 1 < ny ? c + nx : -1;
      for (let nbi = 0; nbi < 4; nbi++) {
        const d = nbScratch[nbi]!;
        if (d < 0 || visited[d] || overlay.tabAt[d]) continue;
        const dp = overlay.partAt[d];
        if (dp !== 0 && dp !== p + 1) continue;
        // Sheet columns are traversable only inside the kerf
        // CORE (strictly inside the true cut region — see the
        // kerfCoreAt field doc). The grazing ring at the outline
        // and the uncut sheet past the tool's reach are not a
        // connection to the sheet; a real skin spans the full
        // kerf width, so it always includes the core.
        if (dp === 0 && !overlay.kerfCoreAt[d]) continue;
        if (!countAt(d)) continue;
        // Waste ring at/above the part top (short part,
        // profile cuts only the part band) is sheet, not
        // an attachment bridge — a skin below the part
        // top still traverses and escapes.
        if (dp === 0 && loAt(d) >= H - tol) continue;
        if (!columnsOverlap(c, d)) continue;
        visited[d] = 1;
        sp = stackPush(sp, d);
        // The escape must be via a column at least two columns
        // from any solid boundary (the column and all four
        // neighbours non-edge): the grazing ring is one to two
        // columns wide — the rasterized outline's chord dip leaves
        // a gap column, so a ring column can sit non-edge — and
        // a skin's interior is far from every boundary.
        if (dp === 0 && released) {
          const ei = d % nx, ej = (d / nx) | 0;
          const clear =
            !overlay.edgeAt[d] &&
            (ei === 0 || !overlay.edgeAt[d - 1]) &&
            (ei + 1 >= nx || !overlay.edgeAt[d + 1]) &&
            (ej === 0 || !overlay.edgeAt[d - nx]) &&
            (ej + 1 >= ny || !overlay.edgeAt[d + nx]);
          if (clear) {
            released = false;
            escapeCol = d;
          }
        }
      }
    }
    // Attachment area: the Z-overlap cross-section where
    // visited extra stock joins the part — restricted to the
    // visited sheet component containing the escape column.
    // The release fill also visits the tangent grazing ring
    // (kerf-core columns at full part height along a straight
    // edge, where the profile disc only touches the outline);
    // that ring cannot itself escape (the edge-clear rule
    // above) and is not part of the bridge, but summing every
    // visited sheet column counted it whenever a bridge
    // existed elsewhere (chunk R: kookabus P02 attachment
    // 1402.4 mm², of which 1381.6 was the top-edge grazing
    // row and 20.8 the hole web that actually escapes).
    let attachment = 0;
    if (!released) {
      // Component of visited sheet columns containing the
      // escape column (sheet-to-sheet adjacency only; the
      // part boundary seeds do not join components).
      const comp = marks;
      // marks currently holds `visited`; snapshot the escape
      // component into a fresh pass over it: 1 = visited,
      // 2 = in escape component.
      let csp = 0;
      if (escapeCol >= 0) {
        comp[escapeCol] = 2;
        csp = stackPush(csp, escapeCol);
        while (csp > 0) {
          const c = stack[--csp]!;
          const ci = c % nx, cj = (c / nx) | 0;
          nbScratch[0] = ci > 0 ? c - 1 : -1;
          nbScratch[1] = ci + 1 < nx ? c + 1 : -1;
          nbScratch[2] = cj > 0 ? c - nx : -1;
          nbScratch[3] = cj + 1 < ny ? c + nx : -1;
          for (let nbi = 0; nbi < 4; nbi++) {
            const d = nbScratch[nbi]!;
            if (d < 0 || comp[d] !== 1 || overlay.partAt[d] !== 0) continue;
            comp[d] = 2;
            csp = stackPush(csp, d);
          }
        }
      }
      for (let col = 0; col < n; col++) {
        if (comp[col] !== 2 || overlay.partAt[col] !== 0) continue;
        const ci = col % nx, cj = (col / nx) | 0;
        nbScratch[0] = ci > 0 ? col - 1 : -1;
        nbScratch[1] = ci + 1 < nx ? col + 1 : -1;
        nbScratch[2] = cj > 0 ? col - nx : -1;
        nbScratch[3] = cj + 1 < ny ? col + nx : -1;
        for (let nbi = 0; nbi < 4; nbi++) {
          const d = nbScratch[nbi]!;
          if (overlay.partAt[d] !== p + 1 || !countAt(d)) continue;
          attachment += pitchMm * overlapLen([loAt(col), fillHi[col]!], [loAt(d), fillHi[d]!]);
        }
      }
      const ex = escapeCol >= 0 ? overlay.x0 + ((escapeCol % nx) + 0.5) * pitchMm : 0;
      const ey = escapeCol >= 0 ? overlay.y0 + (((escapeCol / nx) | 0) + 0.5) * pitchMm : 0;
      failures.push("stock_not_released");
      notes.push(
        `not released: filled path reaches the sheet at (${ex.toFixed(2)}, ${ey.toFixed(2)})` +
        `, attachment ${attachment.toFixed(1)} mm²`,
      );
    }

    // Tab integrity: every declared tab zone must still hold
    // material at (near) the tab thickness. The test is over
    // the zone's CORE columns (all four neighbours in the same
    // zone — see the zoneIdAt field doc); a zone with no core
    // columns (degenerate) falls back to all its columns.
    // The decision is the MAJORITY of the core, not the min:
    // the min false-fires on a graze — eight_parts P07's tab
    // has 395/12,279 core columns (3%) at 0, a one-column row
    // at the span's end nicked by the adjacent z=0 corner
    // arc's disc, while 97% stands at the 1 mm thickness and
    // the tab still holds. A tab cut through (the synthetic
    // case) has its whole core at 0 and still fails. The
    // majority rule has a blind spot the width-spanning test
    // below closes: a narrow slot along the tab spanning its
    // full width severs the bridge while covering <50% of the
    // core (the synthetic sever: 10/30, 33%).
    let tabDestroyed: ValidationPartResult["tab_destroyed"] = null;
    for (let ti = 0; ti < overlay.tabs.length; ti++) {
      const t = overlay.tabs[ti]!;
      if (t.part !== p || !t.cols.length) continue;
      const zid = ti + 1;
      let minTop = Infinity;
      let coreCount = 0;
      let belowCount = 0;
      const coreCols: number[] = [];
      const belowCore = new Set<number>();
      for (const c of t.cols) {
        const i = c % nx, j = (c / nx) | 0;
        const core =
          (i === 0 || overlay.zoneIdAt[c - 1] === zid) &&
          (i + 1 >= nx || overlay.zoneIdAt[c + 1] === zid) &&
          (j === 0 || overlay.zoneIdAt[c - nx] === zid) &&
          (j + 1 >= ny || overlay.zoneIdAt[c + nx] === zid);
        if (!core) continue;
        coreCount++;
        coreCols.push(c);
        minTop = Math.min(minTop, fillHi[c]);
        if (fillHi[c] < t.thicknessMm - tol) { belowCount++; belowCore.add(c); }
      }
      if (coreCount === 0) {
        for (const c of t.cols) {
          coreCols.push(c);
          minTop = Math.min(minTop, fillHi[c]);
          if (fillHi[c] < t.thicknessMm - tol) { belowCount++; belowCore.add(c); }
        }
        coreCount = t.cols.length;
      }
      if (coreCount > 0 && belowCount > coreCount / 2) {
        tabDestroyed = {
          loop: t.loop,
          s_mm: Math.round(t.sMm * 1000) / 1000,
          x_mm: Math.round(t.cxMm * 1000) / 1000,
          y_mm: Math.round(t.cyMm * 1000) / 1000,
        };
        failures.push("stock_tab_destroyed");
        notes.push(`tab destroyed at (${tabDestroyed.x_mm}, ${tabDestroyed.y_mm}): ${belowCount}/${coreCount} core columns below ${t.thicknessMm} mm (min top ${minTop.toFixed(2)} mm)`);
        break;
      }
      // Width-spanning sever (the majority rule's blind spot):
      // a below-thickness chain joining the two span-ends
      // divides the zone inner/outer, so the tab no longer
      // bridges part to sheet — even though the majority of
      // the core still stands.
      if (belowCount > 0 && tabWidthSpanningSever(coreCols, belowCore, nx, ny)) {
        tabDestroyed = {
          loop: t.loop,
          s_mm: Math.round(t.sMm * 1000) / 1000,
          x_mm: Math.round(t.cxMm * 1000) / 1000,
          y_mm: Math.round(t.cyMm * 1000) / 1000,
        };
        failures.push("stock_tab_destroyed");
        notes.push(`tab severed across its full width at (${tabDestroyed.x_mm}, ${tabDestroyed.y_mm}): a below-thickness chain spans the zone end to end (${belowCount}/${coreCount} core columns below ${t.thicknessMm} mm, min top ${minTop.toFixed(2)} mm)`);
        break;
      }
    }

    // Extra stock above the part top (footprint columns only).
    const allowance = Math.max(0, topMm - H);
    let aboveVol = 0;
    let aboveIrregular = false;
    let aboveMax = 0;
    const eatBuckets = new Map<number, number>();
    for (let col = 0; col < n; col++) {
      if (overlay.partAt[col] !== p + 1) continue;
      const eat = fillHi[col] - H;
      if (eat <= tol) continue;
      if (nearEdge(col)) continue; // boundary excuse (two columns)
      aboveVol += eat * colArea;
      aboveMax = Math.max(aboveMax, eat);
      if (part.facing) aboveIrregular = true;
      else if (eat - allowance > tol) aboveIrregular = true;
      const b = Math.round(eat * 10) / 10;
      eatBuckets.set(b, (eatBuckets.get(b) ?? 0) + 1);
    }
    // The MODE eat (the dominant extra level) must be the facing
    // allowance. A uniform layer at a different level — e.g. a
    // single-column bump at 1 mm against a 2 mm allowance — is
    // irregular even though no column exceeds the allowance.
    // (Measured 2026-11-29: the container's max eat is exactly
    // the allowance, and the irregular flag was set purely by
    // below-allowance ramp columns at the boundary — the mode
    // is the allowance, so they do not fire.)
    if (!aboveIrregular && eatBuckets.size) {
      let modeEat = 0, modeCount = 0;
      for (const [b, count] of eatBuckets) {
        if (count > modeCount) { modeCount = count; modeEat = b; }
      }
      if (Math.abs(modeEat - allowance) > tol) aboveIrregular = true;
    }
    if (aboveVol > 0) {
      if (part.facing) {
        failures.push("stock_extra_above");
        notes.push(`extra ${aboveVol.toFixed(1)} mm³ above the part top after facing (max ${aboveMax.toFixed(2)} mm)`);
      } else if (postPlanNamesFacing(part.name, postPlan)) {
        notes.push(`extra ${aboveVol.toFixed(1)} mm³ above the part top — named by the post-processing plan`);
      } else if (aboveIrregular) {
        failures.push("stock_extra_above");
        notes.push(`irregular extra ${aboveVol.toFixed(1)} mm³ above the part top (max ${aboveMax.toFixed(2)} mm, allowance ${allowance.toFixed(2)} mm)`);
      } else {
        // No facing op and a uniform extra exactly the stock
        // excess: the classifier should have emitted a facing
        // layer (the stock is thicker than the part) and did
        // not — the job is incomplete, not excused. (V4.14:
        // the facing allowance no longer excuses uncut stock
        // above the part top; facing is emitted, not
        // outstanding.)
        failures.push("stock_extra_above");
        notes.push(`extra ${aboveVol.toFixed(1)} mm³ above the part top with no facing op (stock ${topMm.toFixed(2)} mm, part top ${H.toFixed(2)} mm — facing missing)`);
      }
    }

    // Remaining footprint-local extra stock (kerf + voids),
    // excluding the above-top portion and skipped-loop voids.
    let extraVol = 0;
    let extraMax = 0;
    let skippedVol = 0;
    let expectedExtraVol = 0;
    let expectedExtraLabel: string | null = null;
    // Columns that contributed to extraVol (for the worst-cluster
    // location below — the extra verdict names no location
    // without it, mirroring oopsie_worst_cluster).
    const extraCols = marks;
    extraCols.fill(0);
    for (let col = 0; col < n; col++) {
      const inFootprint = overlay.partAt[col] === p + 1;
      // A hole column counts for its owning part: the hole is
      // intended empty, so sim stock inside it is extra (the
      // window's uncut web — F10 follow-up). It is neither
      // footprint nor kerf, so the kerf-only rules below (the
      // full-height-outside-core skip, the band-edge excuse)
      // must not apply to it: a full-height web in a hole is
      // the defect, and the hole's boundary fuzz is already
      // excused by the nearEdge rule in the per-column loop.
      const inHole = !inFootprint && overlay.holePartAt[col] === p + 1;
      if (!inFootprint && !overlay.kerfAt[col] && !inHole) continue;
      // A kerf column counts only for its owning part (see the
      // kerfPartAt field doc); a hole column likewise only for
      // its owning part.
      if (!inFootprint && !inHole && overlay.kerfPartAt[col] !== p + 1) continue;
      if (extraLen[col] <= 0) continue;
      // Kerf columns outside the footprint: a full-height
      // column counts only inside the CORE band (the band's
      // outer ring holds legitimate uncut sheet — see the
      // StockOverlay field docs). A partial column anywhere
      // in the band is a genuine partial cut.
      if (!inFootprint && !inHole && fillHi[col] >= topMm - tol && !overlay.kerfCoreAt[col]) continue;
      // Band-edge excuse: a kerf column on the band's outer
      // boundary (a 4-neighbour that is neither footprint nor
      // kerf) is the disc's edge quantization, not a partial
      // cut — the same 1-column fuzz as the solid boundary
      // (measured 2026-11-29: ~40 kerf-band partials per part
      // at 1.1–2.7 mm, all on the band's edge). A real partial
      // cut extends inward past the edge, so its interior still
      // counts.
      if (!inFootprint && !inHole) {
        const i = col % nx, j = (col / nx) | 0;
        const onBandEdge =
          (i === 0 || (!overlay.partAt[col - 1] && !overlay.kerfAt[col - 1])) ||
          (i + 1 >= nx || (!overlay.partAt[col + 1] && !overlay.kerfAt[col + 1])) ||
          (j === 0 || (!overlay.partAt[col - nx] && !overlay.kerfAt[col - nx])) ||
          (j + 1 >= ny || (!overlay.partAt[col + nx] && !overlay.kerfAt[col + nx]));
        if (onBandEdge) continue;
      }
      extraVol += extraLen[col] * colArea;
      extraMax = Math.max(extraMax, extraLen[col]);
      extraCols[col] = 1;
      // Extra inside a skipped loop's void is expected, not a
      // failure — it is still counted in the volume so the user
      // sees it.
      if (inFootprint) {
        for (const v of voidsByPart[p] ?? []) {
          if (v.skipped && voidMaskAt(v, col, nx, ny)) { skippedVol += extraLen[col] * colArea; break; }
          // Roundover residual: extra within the void's
          // per-column scallop/sampling cap is expected.
          if (
            v.expectedExtraAt && voidMaskAt(v, col, nx, ny) &&
            extraLen[col] <= voidExpectedExtraAt(v, col, nx, ny) + tol
          ) {
            expectedExtraVol += extraLen[col] * colArea;
            expectedExtraLabel = v.expectedExtraLabel ?? "expected residual";
            break;
          }
        }
      }
      // Extra inside a skipped hole is expected, not a failure
      // — the same rule (design calibration (2)): the deviation
      // is recorded in toolpaths.skipped, not silent.
      if (inHole && overlay.holeSkippedAt[col]) skippedVol += extraLen[col] * colArea;
    }
    // The above-top extra is inside extraVol (it is sim length
    // outside the solid); subtract it so the remainder is the
    // kerf/void extra only.
    if (process.env.SIM_VALIDATE_DEBUG && extraVol > 0) {
      let x0d = Infinity, x1d = -Infinity, y0d = Infinity, y1d = -Infinity, cnt = 0;
      const byFill = new Map<string, number>();
      for (let col = 0; col < n; col++) {
        if (extraCols[col] !== 1) continue;
        cnt++;
        const cx = overlay.x0 + ((col % nx) + 0.5) * pitchMm;
        const cy = overlay.y0 + (((col / nx) | 0) + 0.5) * pitchMm;
        x0d = Math.min(x0d, cx); x1d = Math.max(x1d, cx);
        y0d = Math.min(y0d, cy); y1d = Math.max(y1d, cy);
        const k = `${fillHi[col]!.toFixed(2)}/${extraLen[col]!.toFixed(2)}`;
        byFill.set(k, (byFill.get(k) ?? 0) + 1);
      }
      console.error(`[debug] extra part ${part.name} cols ${cnt} bbox x${x0d.toFixed(1)}..${x1d.toFixed(1)} y${y0d.toFixed(1)}..${y1d.toFixed(1)} byFillHi/extra ${[...byFill.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).join(" ")}`);
    }
    const extraRemaining = Math.max(
      0, extraVol - aboveVol - skippedVol - expectedExtraVol);
    if (expectedExtraVol > 0) {
      notes.push(
        `extra ${expectedExtraVol.toFixed(1)} mm³ ${expectedExtraLabel} — decomposed, not a failure`);
    }
    if (extraRemaining > 0) {
      failures.push("stock_extra");
      notes.push(`extra ${extraRemaining.toFixed(1)} mm³ in the kerf/voids (max thickness ${extraMax.toFixed(2)} mm)`);
    }
    // Worst extra cluster (BFS over the contributing columns),
    // mirroring the oopsie cluster above.
    let extraWorstCluster: [number, number] | null = null;
    {
      // seen is extraCols value 2 (contributing columns are 1).
      let bestCount = 0, bestSx = 0, bestSy = 0;
      for (let col = 0; col < n; col++) {
        if (extraCols[col] !== 1) continue;
        let sp = 0;
        sp = stackPush(sp, col);
        extraCols[col] = 2;
        let count = 0, sx = 0, sy = 0;
        while (sp > 0) {
          const c = stack[--sp]!;
          count++;
          sx += (c % nx) + 0.5;
          sy += ((c / nx) | 0) + 0.5;
          const i = c % nx, j = (c / nx) | 0;
          nbScratch[0] = i > 0 ? c - 1 : -1;
          nbScratch[1] = i + 1 < nx ? c + 1 : -1;
          nbScratch[2] = j > 0 ? c - nx : -1;
          nbScratch[3] = j + 1 < ny ? c + nx : -1;
          for (let nbi = 0; nbi < 4; nbi++) {
            const d = nbScratch[nbi]!;
            if (d < 0 || extraCols[d] !== 1) continue;
            extraCols[d] = 2;
            sp = stackPush(sp, d);
          }
        }
        if (count > bestCount) {
          bestCount = count;
          bestSx = sx;
          bestSy = sy;
        }
      }
      if (bestCount > 0) {
        extraWorstCluster = [
          Math.round((overlay.x0 + (bestSx / bestCount) * pitchMm) * 1000) / 1000,
          Math.round((overlay.y0 + (bestSy / bestCount) * pitchMm) * 1000) / 1000,
        ];
      }
    }

    const verdict = failures.length > 0
      ? "fail"
      : (skippedVol > 0 || expectedExtraVol > 0 || (aboveVol > 0 && postPlanNamesFacing(part.name, postPlan)))
        ? "expected_extra"
        : "pass";
    if (verdict === "fail") worst = "fail";
    else if (verdict === "expected_extra" && worst === "pass") worst = "expected_extra";
    const r3 = (v: number) => Math.round(v * 1000) / 1000;
    partResults.push({
      part: part.name,
      verdict,
      error: failures[0] ?? null,
      oopsie_volume_mm3: r3(oopsieVol),
      oopsie_max_depth_mm: r3(oopsieMax),
      oopsie_worst_cluster: worstCluster,
      extra_volume_mm3: r3(extraVol),
      extra_kerf_void_mm3: r3(extraRemaining),
      extra_max_thickness_mm: r3(extraMax),
      extra_worst_cluster: extraWorstCluster,
      attachment_area_mm2: r3(attachment),
      released,
      facing_allowance_mm3: 0,
      tab_destroyed: tabDestroyed,
      note: notes.length ? notes.join("; ") : null,
    });
  }

  return {
    ok: worst !== "fail",
    verdict: worst,
    tolerance_mm: Math.round(tol * 1000) / 1000,
    parts: partResults,
  };
}

// ---------------------------------------------------------------- envelope

/** Memory-pressure relief between batch phases: the overlay
 * build's scratch (kerf bands, profile masks) and the
 * envelope's dropped delta log are dead before validation's
 * classify planes allocate, but the runtime's GC does not
 * collect external typed-array memory promptly enough — RSS
 * peaked at the sum of both phases (eight_parts envelope
 * 1924 MB solo). A forced collection at the phase boundary
 * keeps the peak at the larger phase, not the sum. No-op
 * outside Bun. */
export function gcHint(): void {
  (globalThis as { Bun?: { gc?: (force?: boolean) => void } }).Bun?.gc?.(true);
}

/** Read the post-processing plan (manifest.json's
 * post_process), tolerantly — a missing/unreadable manifest
 * means no plan, not an error. */
export function readPostPlan(jobDir: string): PostPlanEntry[] {
  try {
    const m = JSON.parse(readFileSync(join(jobDir, "manifest.json"), "utf-8")) as Record<string, unknown>;
    const list = m["post_process"];
    if (!Array.isArray(list)) return [];
    return list
      .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
      .map((e) => ({
        feature: typeof e["feature"] === "string" ? e["feature"] : "",
        location: typeof e["location"] === "string" ? e["location"] : "",
        method: typeof e["method"] === "string" ? e["method"] : "",
      }));
  } catch {
    return [];
  }
}

/** Run check B on a job whose check A already passed: build the
 * overlay from the loaded geometry + the job's toolpaths, and
 * validate the sim's final interval grid. Returns null when
 * the job carries no toolpaths (nothing to validate against). */
export function validateStockJob(
  jobDir: string,
  prep: PreparedSim,
  simGrid: SimGrid,
  loaded: LoadedJobGeometry,
): ValidationSection | null {
  const job = loaded.job as Record<string, unknown>;
  const tp = job["toolpaths"] as { operations?: unknown[] } | undefined;
  const rawOps = Array.isArray(tp?.operations) ? tp.operations : [];
  if (!rawOps.length) return null;
  return validateStockWithEntries(
    jobDir, prep, simGrid, loaded, validationEntriesFromOps(rawOps));
}

/** The check-B entry shape read off raw toolpath operations
 * (validateStockJob's mapping, shared with the per-sheet
 * check B in sim_verify so both read ops identically). */
export function validationEntriesFromOps(rawOps: unknown[]): ToolpathEntryIn[] {
  return rawOps
    .filter((o): o is Record<string, unknown> => typeof o === "object" && o !== null)
    .map((o) => ({
      layer: typeof o["layer"] === "string" ? o["layer"] : "",
      operation: typeof o["operation"] === "string" ? o["operation"] : "",
      tool_id: typeof o["tool_id"] === "string" ? o["tool_id"] : "",
      tabs: (o["tabs"] as ToolpathEntryIn["tabs"]) ?? null,
      skipped: (o["skipped"] as ToolpathEntryIn["skipped"]) ?? [],
      z_bottom_mm: typeof o["z_bottom_mm"] === "number" ? o["z_bottom_mm"] : undefined,
      moves: Array.isArray(o["moves"]) ? (o["moves"] as ToolpathMoveIn[]) : undefined,
    }));
}

/** Check B with caller-supplied entries + loaded geometry
 * (v428sidebsimverify): the cross-flip verifier transforms
 * side-B layers/entries back into the side-A frame (loops
 * mirrored back, bottom voids as [start, ceiling], tab band
 * at the stock top) and validates its cross-flip interval
 * grid through this same overlay/classifier — one check B,
 * both setups. validateStockJob is the untransformed form. */
export function validateStockWithEntries(
  jobDir: string,
  prep: PreparedSim,
  simGrid: SimGrid,
  loaded: LoadedJobGeometry,
  entries: ToolpathEntryIn[],
): ValidationSection {
  const job = loaded.job as Record<string, unknown>;
  const toolRadiusById = new Map<string, number>();
  for (const [id, t] of prep.tools) toolRadiusById.set(id, t.radiusMm);
  // V-bit profiles for vcarve layers (the void's sloped floor
  // needs the bit's angle + diameter — see buildStockOverlay).
  const toolProfileById = new Map<string, { angleDeg: number | null; diameterMm: number }>();
  for (const [id, t] of prep.tools) toolProfileById.set(id, { angleDeg: t.angleDeg, diameterMm: t.diameterMm });
  // B24 overcut map (layer -> mm/side) from the chosen plan —
  // the same map sim_verify.ts builds for the F-build. A pocket
  // the planner overcut must have its void built from the
  // overcut loops, or the validator reads the deliberate rib
  // shave as oopsie. Pre-B24 plans carry no overcut field
  // (undefined -> 0).
  const overcutByLayer = new Map<string, number>();
  {
    const plan = job["tool_plan"] as
      | { chosen?: unknown; plans?: { id?: unknown; layers?: { layer?: unknown; overcut_mm_per_side?: unknown }[] }[] }
      | undefined;
    const chosenPlan = (plan?.plans ?? []).find((p) => p.id === plan?.chosen);
    for (const l of chosenPlan?.layers ?? []) {
      const o = typeof l.overcut_mm_per_side === "number" ? l.overcut_mm_per_side : 0;
      if (typeof l.layer === "string" && o > 0) overcutByLayer.set(l.layer, o);
    }
  }
  // Part heights: job.parts, or the single-part fallback
  // (geometry.ts normalisation — parts: null → one implicit
  // part at job.z_top).
  const heights = new Map<string, number>();
  const rawParts = job["parts"] as Record<string, unknown>[] | null | undefined;
  if (Array.isArray(rawParts) && rawParts.length) {
    for (const p of rawParts) {
      const name = typeof p["name"] === "string" ? p["name"] : "";
      const h = typeof p["height_mm"] === "number" ? p["height_mm"] : NaN;
      if (name && Number.isFinite(h)) heights.set(name, h);
    }
  } else if (typeof job["z_top"] === "number") {
    heights.set("__single__", job["z_top"]);
  }
  // B3: the chosen plan's skipped layers (pockets no tool
  // admits) — their voids are marked skipped in the overlay,
  // so the uncut volume reads as expected-extra.
  const plannerSkippedLayers = new Set<string>();
  {
    const plan = job["tool_plan"] as
      | { chosen?: unknown; plans?: { id?: unknown; skipped?: { layer?: unknown }[] }[] }
      | undefined;
    const chosenPlan = (plan?.plans ?? []).find((p) => p.id === plan?.chosen);
    for (const s of chosenPlan?.skipped ?? []) {
      if (typeof s.layer === "string") plannerSkippedLayers.add(s.layer);
    }
  }
  const overlay = buildStockOverlay(
    loaded,
    heights,
    simGrid,
    entries,
    toolRadiusById,
    overcutByLayer,
    toolProfileById,
    plannerSkippedLayers,
  );
  gcHint();
  return validateStock(simGrid, overlay, { postPlan: readPostPlan(jobDir) });
}
